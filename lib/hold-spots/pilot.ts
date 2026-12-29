import { trackApproaches, type Approach } from "./approach";

// 최초 탐색 200경기의 마지막 ID가 32로 시작했다. 경계 구간 전체를 탐색용으로 남긴다.
export function isHoldoutMatch(id: string) {
  return Number.parseInt(id.slice(0, 2), 16) >= 0x33;
}

type Point = { x: number; y: number };
type Position = Point & { t: number; vehicle: boolean; health: number };
export type Member = { team: number; trail: Position[]; down: boolean; dead?: boolean };
export function terrainBand(relativeHeight: number, buildings: number) {
  return {
    elevation: relativeHeight >= 4 ? "High" : relativeHeight <= -4 ? "Low" : "Flat",
    density: buildings === 0 ? "open" : buildings === 1 ? "single" : "dense",
  } as const;
}

type Band = ReturnType<typeof terrainBand>;
export type Terrain = (x: number, y: number) => Band;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function classify(team: Member[], now: number) {
  const positions = team.map((m) => m.trail.at(-1)!);
  if (positions.some((p) => now - p.t > 15)) return "stale";
  const groups = positions.map((p) => positions.filter((q) => distance(p, q) <= 100));
  const largest = Math.max(...groups.map((g) => g.length));
  const cluster = groups.find((g) => g.length === largest)!;
  if (largest * 2 < team.length || groups.some((g) => g.length === largest && g.some((p) => !cluster.includes(p)))) return "split";
  for (const member of team) {
    const trail = member.trail;
    const last = trail.at(-1)!;
    if (trail[0].t > now - 30) return "short";
    if (trail.some((p, i) => i && p.t - trail[i - 1].t > 15)) return "gap";
    if (trail.some((p) => p.vehicle || distance(p, last) > 50)) return "moving";
  }
  const total = (p: Point) => cluster.reduce((sum, q) => sum + distance(p, q), 0);
  const center = cluster.reduce((a, b) => total(a) <= total(b) ? a : b);
  return center;
}

type Comparison = Band & { circle: number; size: number; standing: number; radiusRatio: number; health: number; hasKill: boolean;
  approach?: { team: number; t: number; movement: Approach["movement"] };
};
export type PilotRow = { phase: number; type: string; final: boolean; remaining: number; combatReady: number; comparison?: Comparison };

// 원 공개 시점에 분모를 고정한다. 재투입된 플레이어는 새 생명으로 취급한다.
export function pilotRows(events: any[], terrain: Terrain, entries?: Approach[]): PilotRow[] {
  // 대기실에서 이탈한 계정의 마지막 위치는 사망 이벤트로 정리되지 않는다.
  const start = Date.parse(events.find((e) => e._T === "LogMatchStart")?._D) / 1000;
  if (!Number.isFinite(start)) return [];
  const tracker = entries ? trackApproaches(terrain) : undefined;
  let activeCircle: { t: number; x: number; y: number; radius: number } | undefined;
  const scoringTeams = new Set<number>();
  const alive = new Map<string, Member>();
  const rows: PilotRow[] = [];
  const pending: { phase: number; type: string; comparison?: Comparison; members: Member[] }[] = [];
  // 다음 원 시점에 값을 확정해야 이후 소생이 앞선 관측에 반영되지 않는다.
  function finishRound(final: boolean) {
    for (const { phase, type, members, comparison } of pending) {
      const survivors = members.filter((m) => !m.dead);
      rows.push({
        phase, type, comparison, final,
        remaining: survivors.length / members.length,
        combatReady: survivors.filter((m) => !m.down).length / members.length,
      });
    }
    pending.length = 0;
  }
  let phase = 0;
  let circle = "";

  const timeline = events.filter((e) => ["LogPhaseChange", "LogGameStatePeriodic", "LogPlayerPosition", "LogPlayerMakeGroggy", "LogPlayerMakeDBNO", "LogPlayerRevive", "LogPlayerKill", "LogPlayerKillV2", "LogMatchEnd"].includes(e._T))
    .map((e) => ({ e, t: Date.parse(e._D) / 1000 })).sort((a, b) => a.t - b.t);
  for (const { e, t } of timeline) {
    if (!(t >= start)) continue;
    tracker?.advance(t, e._T === "LogMatchEnd");
    if (e._T === "LogMatchEnd") {
      tracker?.finishCircle(true);
      if (tracker) entries!.push(...tracker.entries);
      finishRound(true);
      return rows;
    }
    if (e._T === "LogPlayerMakeGroggy" || e._T === "LogPlayerMakeDBNO" || e._T === "LogPlayerRevive") {
      const member = alive.get(e.victim?.accountId);
      if (member) member.down = e._T !== "LogPlayerRevive";
    }
    if (e._T === "LogPhaseChange") phase = e.phase;
    if (e._T === "LogPlayerKillV2" || e._T === "LogPlayerKill") {
      const id = e.victim?.accountId;
      const killer = e.killer?.teamId;
      if (Number.isInteger(killer) && killer !== e.victim?.teamId) scoringTeams.add(killer);
      const member = alive.get(id);
      if (member) member.dead = true;
      alive.delete(id);
    }
    if (e._T === "LogPlayerPosition") {
      const c = e.character;
      if (!c?.accountId?.startsWith("account.") || !Number.isInteger(c.teamId) || !c.location) continue;
      // 사망 후에도 체력 0 위치가 남으므로 기절이 확인된 동안만 사용한다.
      const previous = alive.get(c.accountId);
      if (!(c.health > 0 || (c.health === 0 && previous?.down))) continue;
      const member: Member = previous ?? { team: c.teamId, trail: [], down: false };
      const trail = member.trail;
      trail.push({ x: c.location.x / 100, y: c.location.y / 100, t, health: c.health, vehicle: Boolean(c.isInVehicle || e.vehicle?.vehicleId) });
      while (trail.length > 1 && trail[1].t <= t - 30) trail.shift();
      alive.set(c.accountId, member);
      if (activeCircle) tracker?.observe(member, alive.values(), activeCircle, phase, scoringTeams.has(member.team));
    }
    if (e._T !== "LogGameStatePeriodic") continue;
    const state = e.gameState;
    const pos = state?.poisonGasWarningPosition;
    if (!pos || !(state.poisonGasWarningRadius > 0)) continue;
    const key = [pos.x, pos.y, state.poisonGasWarningRadius].join("|");
    if (circle === key) continue;
    circle = key;
    if (phase < 3) continue;
    tracker?.finishCircle(false);
    activeCircle = { t, x: pos.x / 100, y: pos.y / 100, radius: state.poisonGasWarningRadius / 100 };
    finishRound(false);
    const teams = new Map<number, Member[]>();
    for (const m of alive.values()) {
      const team = teams.get(m.team) ?? [];
      team.push(m);
      teams.set(m.team, team);
    }
    for (const [team, members] of teams) {
      const center = classify(members, t);
      if (typeof center === "string") {
        pending.push({ phase, members, type: center });
        continue;
      }
      const band = terrain(center.x, center.y);
      const comparison = {
        ...band,
        circle: t, size: members.length, standing: members.filter((m) => !m.down).length, hasKill: scoringTeams.has(team),
        radiusRatio: Math.hypot(center.x * 100 - pos.x, center.y * 100 - pos.y) / state.poisonGasWarningRadius,
        health: members.reduce((sum, m) => sum + (m.down ? 0 : m.trail.at(-1)!.health), 0) / members.length,
      };
      const type = (band.density === "open" ? "open" : "built") + band.elevation;
      pending.push({ phase, members, type, comparison });
    }
  }
  return [];
}

// 고도 비교에서는 건물 수 구간을, 건물 수 비교에서는 고도 구간을 고정한다.
export const terrainContrasts = {
  highFlat: (a: Band, b: Band) => a.density === b.density && a.elevation === "High" && b.elevation === "Flat",
  lowFlat: (a: Band, b: Band) => a.density === b.density && a.elevation === "Low" && b.elevation === "Flat",
  highLow: (a: Band, b: Band) => a.density === b.density && a.elevation === "High" && b.elevation === "Low",
  singleOpen: (a: Band, b: Band) => a.elevation === b.elevation && a.density === "single" && b.density === "open",
  denseOpen: (a: Band, b: Band) => a.elevation === b.elevation && a.density === "dense" && b.density === "open",
  denseSingle: (a: Band, b: Band) => a.elevation === b.elevation && a.density === "dense" && b.density === "single",
};

function builtFlatVsOpen(a: Band, b: Band) {
  return a.elevation === "Flat" && b.elevation === "Flat" && a.density !== "open" && b.density === "open";
}

// 한 경기에서 같은 원의 팀을 상대 거리 차이가 작은 순으로 중복 없이 짝짓는다.
export function compareTerrainTeams(rows: PilotRow[], adjust: boolean, contrast = builtFlatVsOpen) {
  const eligible = rows.filter((r) => !r.final && r.comparison);
  const pairs = [];
  for (const a of eligible) {
    for (const b of eligible) {
      const x = a.comparison;
      const y = b.comparison;
      if (!x || !y || x.circle !== y.circle || !contrast(x, y) || x.size !== y.size || (x.radiusRatio <= 1) !== (y.radiusRatio <= 1)) continue;
      if (x.approach && y.approach && (x.approach.team === y.approach.team ||
        Math.abs(x.approach.t - y.approach.t) > 30 || x.approach.movement !== y.approach.movement)) continue;
      if (adjust && (x.standing !== y.standing || x.hasKill !== y.hasKill || Math.abs(x.health - y.health) > 25)) continue;
      const gap = Math.abs(x.radiusRatio - y.radiusRatio);
      if (gap <= 0.25) pairs.push({ a, b, gap });
    }
  }
  const used = new Set<PilotRow | string>();
  const identity = (r: PilotRow) => r.comparison?.approach ? r.comparison.circle + "|" + r.comparison.approach.team : r;
  let delta = 0;
  let combatDelta = 0;
  for (const { a, b } of pairs.sort((a, b) => a.gap - b.gap)) {
    if (used.has(identity(a)) || used.has(identity(b))) continue;
    used.add(identity(a));
    used.add(identity(b));
    delta += a.remaining - b.remaining;
    combatDelta += a.combatReady - b.combatReady;
  }
  const count = used.size / 2;
  return count ? { count, difference: delta / count, combatDifference: combatDelta / count } : null;
}
