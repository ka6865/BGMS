import { normalizeName } from "./utils";

/**
 * [계산 8] 아군이 기절한 뒤의 대응을 기절마다 한 번만 판정한다(docs/superpowers/specs/2026-12-24-knock-response-design.md).
 * 팀 값과 개인 값을 같은 장부에서 뽑는다. 교전을 해야 했는지, 소생이 안전했는지는 기록에 없어 판정하지 않는다.
 */
export const KNOCK_RESPONSE_VERSION = 1;
// 게임이 주는 판정값이 아니라 계산용 값이다. 거리는 직선이라 벽·층·지형은 반영하지 않는다.
export const RESCUE_RUN_SPEED_MPS = 6.3;
export const REVIVE_DURATION_MS = 10_000;
export const TRADE_CREDIT_WINDOW_MS = 30_000;
export const BOTH_RESPONSE_CREDIT = 1.5;
const POSITION_FRESH_MS = 15_000;
// 먼저 기절한 기록: 앞선 60초 동안 다른 팀원의 기절·사망이 없던 기절, 그 뒤 90초 안에 팀 전원이 쓰러졌는지.
const FIRST_KNOCK_QUIET_MS = 60_000;
const COLLAPSE_WINDOW_MS = 90_000;

export type KnockResponseCounts = {
  /** 이 관점(팀 또는 나)에서 본 아군 기절 수. */
  knocks: number;
  /** 대응 인정 합계. 소생 1, 눕힌 적 처치 1, 같은 기절에서 둘 다 1.5. */
  credits: number;
  /** 대응한 기절 수(중복 없음). */
  responded: number;
  revives: number;
  trades: number;
  both: number;
  /** 개인 관점에서만 쓴다. 내가 서 있을 때 다른 팀원이 해결한 기절. */
  resolvedByTeam: number;
  /** 소생에 필요한 시간을 서서 채울 수 있던 사람이 없던 기절. */
  impossible: number;
  /** 같은 적이 눕힌 뒤쪽 기절에서 그 적을 이미 처치한 기절. */
  alreadyResolved: number;
  noResult: number;
  unmeasured: number;
  /** 평가 대상 = knocks - impossible - alreadyResolved - resolvedByTeam - unmeasured. */
  assessable: number;
};
export type KnockResponse = {
  version: number;
  team: KnockResponseCounts;
  me: KnockResponseCounts | null;
  /** [팀원 순번(teamAccountIds 정렬), 먼저 기절한 횟수, 그 뒤 팀이 모두 쓰러진 횟수] */
  firstKnocks: Array<[member: number, count: number, collapsed: number]>;
};

/** 저장된 경기에서 기절 후 대응을 읽는다. 계산 7 이하처럼 기록이 없거나 값이 맞지 않으면 null. */
export function readKnockResponse(value: unknown): KnockResponseCounts | null {
  if (!value || typeof value !== "object") return null;
  const counts = { ...emptyCounts(), ...(value as Partial<KnockResponseCounts>) };
  const valid = Object.keys(emptyCounts()).every((key) => {
    const item = (value as Record<string, unknown>)[key];
    return typeof item === "number" && Number.isFinite(item) && item >= 0;
  });
  return valid && counts.responded <= counts.assessable ? counts : null;
}

type FriendlyKnock = { ts: number; attacker: string; victim: string };
/** 타임라인의 기절 중 다른 사람이 눕힌 것. 눕힌 쪽이 우리 팀인지는 호출한 쪽이 이름으로 가린다. */
export function timelineKnocks(timeline: unknown): FriendlyKnock[] {
  return (Array.isArray(timeline) ? timeline : []).flatMap((event) => {
    if (event?.type !== "TEAM_KNOCK" && event?.type !== "DOWNED") return [];
    const attacker = normalizeName(String(event.attacker ?? "")), victim = normalizeName(String(event.playerName ?? event.victim ?? ""));
    return attacker && victim && attacker !== victim ? [{ ts: event.ts, attacker, victim }] : [];
  });
}
/** 타임라인 주인(검색한 본인)의 이름. */
export function timelineOwner(timeline: unknown): string {
  const own = (Array.isArray(timeline) ? timeline : []).find((event) => event?.isMe && event.playerName && ["DOWNED", "KNOCK", "KILL", "DIED"].includes(event.type));
  return normalizeName(String(own?.playerName ?? ""));
}
/** 내가 다른 팀원을 눕힌 횟수. */
export const myFriendlyKnocks = (timeline: unknown): number => {
  const me = timelineOwner(timeline);
  return me ? timelineKnocks(timeline).filter((knock) => knock.attacker === me).length : 0;
};

type Point = { x: number; y: number; z: number };
type Status = "standing" | "down" | "dead";
type Candidate = { readyAt: number | null; lostAt: number | null; vehicle: boolean };
type Knock = {
  ts: number;
  victim: string;
  enemy: string | null;
  /** 우리 팀이 실수로 눕힌 기절이면 눕힌 팀원. */
  friendlyBy: string | null;
  endTs: number | null;
  outcome: "revived" | "selfRevived" | "died" | "replaced" | null;
  revivedBy: string | null;
  tradedBy: string | null;
  alreadyResolved: boolean;
  first: boolean;
  candidates: Map<string, Candidate>;
};
type Class = "responded" | "impossible" | "alreadyResolved" | "noResult" | "unmeasured";
type TelemetryEvent = Record<string, any>;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const idOf = (actor: any): string | null => [actor?.accountId, actor?.playerId]
  .find((value) => typeof value === "string" && value.trim()) ?? null;
const pointOf = (actor: any): Point | null => {
  const p = actor?.location ?? actor?.loc;
  return p && finite(p.x) && finite(p.y) && finite(p.z) && (p.x !== 0 || p.y !== 0) ? { x: p.x, y: p.y, z: p.z } : null;
};
const RETURN_EVENTS = new Set(["LogPlayerCreate", "LogPlayerRecall", "LogPlayerRecallShip", "LogPlayerRedeploy", "LogPlayerRedeployBRStart", "LogPlayerRedeployBrStart"]);

const emptyCounts = (): KnockResponseCounts => ({ knocks: 0, credits: 0, responded: 0, revives: 0, trades: 0, both: 0,
  resolvedByTeam: 0, impossible: 0, alreadyResolved: 0, noResult: 0, unmeasured: 0, assessable: 0 });

export class KnockResponseCollector {
  private readonly team: string[];
  private readonly status = new Map<string, Status>();
  private readonly positions = new Map<string, { point: Point; ts: number }>();
  private readonly inVehicle = new Set<string>();
  private readonly knocks: Knock[] = [];
  private readonly open = new Map<string, Knock>();
  /** 적별로 아직 살아 있는 동안 눕힌 아군 기절. 가장 최근 것이 처치 인정을 받는다. */
  private readonly byEnemy = new Map<string, Knock[]>();
  private readonly creditedKills = new Set<string>();
  private readonly teamDowns: Array<{ ts: number; victim: string }> = [];
  private readonly lastEnemyDown = new Map<string, number>();
  private readonly pendingCollapse: Knock[] = [];
  private readonly collapsed = new Set<Knock>();
  private started = false;
  private ended = false;

  constructor(teamAccountIds: ReadonlySet<string>, private readonly mode: string, private readonly myAccountId: string | null = null) {
    this.team = [...teamAccountIds].filter((id) => typeof id === "string" && id.trim()).sort();
    for (const id of this.team) this.status.set(id, "standing");
  }

  observe(e: TelemetryEvent, ts: number): void {
    const type = e?._T;
    if (typeof type !== "string" || !finite(ts)) return;
    if (type === "LogMatchStart") { this.started = true; return; }
    if (type === "LogMatchEnd") { this.ended = true; return; }
    if (!this.started || this.ended) return;
    for (const actor of [e.character, e.attacker, e.victim, e.killer, e.reviver]) this.remember(actor, ts);

    if (RETURN_EVENTS.has(type)) this.handleReturn(e, ts);
    else if (type === "LogPlayerMakeGroggy" || type === "LogPlayerMakeDBNO") this.handleKnock(e, ts);
    else if (type === "LogPlayerKill" || type === "LogPlayerKillV2") this.handleKill(e, ts);
    else if (type === "LogPlayerRevive") this.handleRevive(e, ts);
    else if (type === "LogVehicleRide" || type === "LogVehicleLeave") this.handleVehicle(e, type === "LogVehicleRide");
  }

  private remember(actor: any, ts: number) {
    const id = idOf(actor);
    if (!id || !this.status.has(id)) return;
    const point = pointOf(actor);
    if (point) this.positions.set(id, { point, ts });
  }

  private freshPoint(id: string, ts: number): Point | null {
    const position = this.positions.get(id);
    return position && ts - position.ts <= POSITION_FRESH_MS ? position.point : null;
  }

  private addCandidate(knock: Knock, mate: string, ts: number) {
    const from = this.freshPoint(mate, ts), to = this.positions.get(knock.victim)?.point ?? null;
    const readyAt = from && to
      ? ts + (Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z) / 100 / RESCUE_RUN_SPEED_MPS) * 1000 + REVIVE_DURATION_MS
      : null;
    knock.candidates.set(mate, { readyAt, lostAt: null, vehicle: this.inVehicle.has(mate) });
  }

  /** 팀원이 다시 서면 아직 끝나지 않은 기절의 소생 후보가 된다. */
  private stand(id: string, ts: number) {
    this.status.set(id, "standing");
    for (const knock of this.open.values()) if (knock.victim !== id) this.addCandidate(knock, id, ts);
  }

  private fall(id: string, status: "down" | "dead", ts: number) {
    if (this.status.get(id) === "standing") {
      this.teamDowns.push({ ts, victim: id });
      for (const knock of this.open.values()) {
        const candidate = knock.candidates.get(id);
        if (candidate && candidate.lostAt === null) candidate.lostAt = ts;
      }
    }
    this.status.set(id, status);
    if (![...this.status.values()].includes("standing")) {
      for (const knock of this.pendingCollapse) if (ts - knock.ts <= COLLAPSE_WINDOW_MS) this.collapsed.add(knock);
      this.pendingCollapse.length = 0;
    }
  }

  private close(victim: string, outcome: NonNullable<Knock["outcome"]>, ts: number, revivedBy: string | null = null) {
    const knock = this.open.get(victim);
    if (!knock) return;
    knock.outcome = outcome; knock.endTs = ts; knock.revivedBy = revivedBy;
    this.open.delete(victim);
  }

  private handleKnock(e: TelemetryEvent, ts: number) {
    const victim = idOf(e.victim), attacker = idOf(e.attacker);
    if (!victim) return;
    if (!this.status.has(victim)) {
      if (attacker && this.status.has(attacker)) this.lastEnemyDown.set(attacker, ts);
      return;
    }
    if (this.status.get(victim) !== "standing") return; // 같은 기절의 별칭 이벤트
    const enemy = attacker && !this.status.has(attacker) ? attacker : null;
    const friendlyBy = attacker && attacker !== victim && this.status.has(attacker) ? attacker : null;
    const mates = this.team.filter((id) => id !== victim && this.status.get(id) === "standing");
    const quiet = !this.teamDowns.some((down) => down.victim !== victim && ts - down.ts <= FIRST_KNOCK_QUIET_MS);
    const traded = ts - (this.lastEnemyDown.get(victim) ?? -Infinity) <= TRADE_CREDIT_WINDOW_MS;
    const knock: Knock = { ts, victim, enemy, friendlyBy, endTs: null, outcome: null, revivedBy: null, tradedBy: null,
      alreadyResolved: false, first: quiet && !traded && !friendlyBy && mates.length > 0, candidates: new Map() };
    this.knocks.push(knock);
    for (const mate of mates) this.addCandidate(knock, mate, ts);
    this.fall(victim, "down", ts);
    this.open.set(victim, knock);
    if (knock.first) this.pendingCollapse.push(knock);
    if (enemy) this.byEnemy.set(enemy, [...(this.byEnemy.get(enemy) ?? []), knock]);
  }

  private handleKill(e: TelemetryEvent, ts: number) {
    const victim = idOf(e.victim), killer = idOf(e.killer);
    if (!victim) return;
    if (this.status.has(victim)) {
      this.close(victim, "died", ts);
      this.fall(victim, "dead", ts);
      return;
    }
    // 처치자 없는 구형 이벤트가 뒤이은 KillV2의 인정을 막지 않게 한다.
    if (!killer || this.creditedKills.has(victim)) return;
    this.creditedKills.add(victim);
    if (this.status.has(killer)) this.lastEnemyDown.set(killer, ts);
    const caused = (this.byEnemy.get(victim) ?? []).filter((knock) => ts - knock.ts < TRADE_CREDIT_WINDOW_MS);
    this.byEnemy.delete(victim);
    const latest = caused[caused.length - 1];
    if (!latest || !this.status.has(killer) || killer === latest.victim) return;
    latest.tradedBy = killer;
    for (const knock of caused) if (knock !== latest) knock.alreadyResolved = true;
  }

  private handleRevive(e: TelemetryEvent, ts: number) {
    const victim = idOf(e.victim), reviver = idOf(e.reviver ?? e.attacker);
    if (!victim) return;
    // 눕힌 적이 살아나면 그 적에 대한 기존 복수 대상은 끝난다(squadObservations와 같은 기준).
    if (!this.status.has(victim)) { this.byEnemy.delete(victim); return; }
    if (this.status.get(victim) !== "down") return;
    const byMate = reviver !== null && reviver !== victim && this.status.has(reviver);
    this.close(victim, byMate ? "revived" : "selfRevived", ts, byMate ? reviver : null);
    this.stand(victim, ts);
  }

  private handleVehicle(e: TelemetryEvent, riding: boolean) {
    const id = idOf(e.character);
    if (!id || !this.status.has(id)) return;
    if (!riding) { this.inVehicle.delete(id); return; }
    this.inVehicle.add(id);
    for (const knock of this.open.values()) {
      const candidate = knock.candidates.get(id);
      if (candidate) candidate.vehicle = true;
    }
  }

  private handleReturn(e: TelemetryEvent, ts: number) {
    const actors = [e.character, e.victim, e.recallingPlayer, e.recalledPlayer,
      ...(Array.isArray(e.characters) ? e.characters : []), ...(Array.isArray(e.recalledPlayers) ? e.recalledPlayers : [])];
    for (const actor of actors) {
      const id = idOf(actor?.character ?? actor);
      if (!id) continue;
      if (!this.status.has(id)) { this.creditedKills.delete(id); this.byEnemy.delete(id); continue; }
      if (this.status.get(id) === "standing") continue;
      this.close(id, "replaced", ts);
      this.stand(id, ts);
    }
  }

  /** 후보가 소생에 필요한 시간을 서서 채울 수 있었는지. null이면 위치를 모르거나 차량을 타서 판정할 수 없다. */
  private canRescue(candidate: Candidate, endTs: number): boolean | null {
    if (candidate.readyAt === null) return null;
    if (candidate.readyAt <= endTs && (candidate.lostAt === null || candidate.readyAt <= candidate.lostAt)) return true;
    // 달리는 속도로는 늦어도 차량으로는 닿을 수 있었다. 실제 소생 오판의 대부분이 이 경우였다.
    return candidate.vehicle ? null : false;
  }

  private classify(knock: Knock, candidates: Candidate[]): Class {
    if (knock.revivedBy || knock.tradedBy) return "responded";
    if (knock.alreadyResolved) return "alreadyResolved";
    if (knock.outcome !== "died" || knock.endTs === null) return "unmeasured";
    // 소생 시간 10초도 못 버텼으면 거리와 관계없이 살릴 수 없었다.
    if (knock.endTs - knock.ts < REVIVE_DURATION_MS) return "impossible";
    const chances = candidates.map((candidate) => this.canRescue(candidate, knock.endTs!));
    if (chances.includes(true)) return "noResult";
    return chances.includes(null) ? "unmeasured" : "impossible";
  }

  private static add(counts: KnockResponseCounts, revived: boolean, traded: boolean, fallback: Class | "resolvedByTeam") {
    counts.knocks++;
    if (revived || traded) {
      counts.responded++;
      if (revived) counts.revives++;
      if (traded) counts.trades++;
      if (revived && traded) counts.both++;
      counts.credits += revived && traded ? BOTH_RESPONSE_CREDIT : 1;
    } else if (fallback !== "responded") counts[fallback]++;
  }

  result(): KnockResponse | null {
    if (!this.started || !this.ended || this.team.length < 2 || !["squad", "squad-fpp", "duo", "duo-fpp"].includes(this.mode)) return null;
    const team = emptyCounts();
    const me = this.myAccountId && this.status.has(this.myAccountId) ? emptyCounts() : null;
    const first = new Map<string, [number, number]>();
    for (const knock of this.knocks) {
      // 우리 팀이 눕힌 기절을 살린 것은 실수를 수습한 것이라 팀 대응에서 뺀다. 개인은 내가 눕힌 것만 빼고, 다른 팀원의 실수를 내가 살린 것은 인정한다.
      if (!knock.friendlyBy) KnockResponseCollector.add(team, Boolean(knock.revivedBy), Boolean(knock.tradedBy), this.classify(knock, [...knock.candidates.values()]));
      if (knock.first) {
        const [count, collapsed] = first.get(knock.victim) ?? [0, 0];
        first.set(knock.victim, [count + 1, collapsed + (this.collapsed.has(knock) ? 1 : 0)]);
      }
      if (!me || knock.victim === this.myAccountId || knock.friendlyBy === this.myAccountId) continue;
      const revived = knock.revivedBy === this.myAccountId, traded = knock.tradedBy === this.myAccountId;
      const mine = knock.candidates.get(this.myAccountId!);
      if (!mine && !revived && !traded) continue; // 내가 서 있지 않던 기절은 내 기회가 아니다.
      KnockResponseCollector.add(me, revived, traded,
        knock.revivedBy || knock.tradedBy ? "resolvedByTeam" : this.classify(knock, mine ? [mine] : []));
    }
    for (const counts of me ? [team, me] : [team]) {
      counts.assessable = counts.responded + counts.noResult;
    }
    return { version: KNOCK_RESPONSE_VERSION, team, me,
      firstKnocks: this.team.flatMap((id, index) => first.has(id) ? [[index, ...first.get(id)!] as [number, number, number]] : []) };
  }
}
