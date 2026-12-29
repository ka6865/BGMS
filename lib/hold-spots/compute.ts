import maps from "./maps.json";
import type { SupportedMapId } from "@/lib/map-ids";

export const CELL_METERS = 256;
const FRAME_SECONDS = 10;
export const HOLD_SECONDS = 70;
export const OBSERVATION_SECONDS = 90;
export const MAX_COUNTED_SECONDS = HOLD_SECONDS + OBSERVATION_SECONDS;
const MAX_POSITION_AGE = 15;
const FIRST_PHASE = 3;
// 팀 수가 다른 솔로·듀오·스쿼드를 같은 기준으로 비교하려고 상위 20% 팀을 성공으로 본다.
const TOP_SHARE = 0.2;
// 일반전 봇 로비는 봇이 30~65%라 사람 경기와 섞지 않는다. 사람 위주 경기는 10% 이하에 몰려 있다.
const MAX_BOT_SHARE = 0.1;

export const HOLD_MATCH_TYPES = ["competitive", "official"] as const;
export type HoldMatchType = (typeof HOLD_MATCH_TYPES)[number];
export const TEAM_SIZES = { solo: 1, duo: 2, squad: 4 } as const;
export type TeamSize = (typeof TEAM_SIZES)[keyof typeof TEAM_SIZES];

// 흰 원 중심까지 거리 / 흰 원 반지름 기준 구간
export type ZoneBucket = "inside" | "edge" | "outside";
export type HoldMetrics = { seconds: number; attack: boolean; loss: boolean };
export type HoldObservation = { metrics?: HoldMetrics; cell: string; phase: number; bucket: ZoneBucket; top: boolean };
export type MatchHolds = {
  map: SupportedMapId;
  matchType: HoldMatchType;
  teamSize: TeamSize;
  fpp: boolean;
  holds: HoldObservation[];
};

export type HoldWindow = { team: number; cell: string; since: number; confirmed: number; until: number };
export type Sample = { t: number; standing: boolean; cell: string };
export type Circle = { t: number; x: number; y: number; r: number };
export type HoldSource = { data: any; events: any[] };

const MAP_BY_RAW_ID = new Map(Object.entries(maps).flatMap(([name, config]) => config.rawIds.map((raw) => [raw, name as SupportedMapId])));
const CELL_CM = CELL_METERS * 100;

// PUBG 시각은 소수점 7자리까지 오므로 Date.parse 정밀도(ms)로 자른다.
export const epoch = (value: string) => Date.parse(value.replace(/(\.\d{3})\d+/, "$1")) / 1000;

function latest<T extends { t: number }>(track: T[], at: number): T | undefined {
  let lo = 0;
  let hi = track.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].t <= at) lo = mid + 1;
    else hi = mid;
  }
  return track[lo - 1];
}

export function gridCell(location: any, sizeCm: number): string | null {
  const x = location?.x;
  const y = location?.y;
  if (![x, y].every((v) => typeof v === "number" && v >= 0 && v < sizeCm)) return null;
  return `${Math.floor(x / CELL_CM)}:${Math.floor(y / CELL_CM)}`;
}

export function playerId(actor: any): string | null {
  const value = actor?.accountId;
  return typeof value === "string" && value.startsWith("account.") ? value : null;
}

function zoneBucket(cell: string, circles: Circle[], at: number): ZoneBucket {
  const circle = latest(circles, at);
  if (!circle || circle.r <= 0) return "outside";
  const [cx, cy] = cell.split(":").map((v) => (Number(v) + 0.5) * CELL_CM);
  const ratio = Math.hypot(cx - circle.x, cy - circle.y) / circle.r;
  return ratio < 0.8 ? "inside" : ratio <= 1.2 ? "edge" : "outside";
}

export function parseGameMode(gameMode: unknown): { teamSize: TeamSize; fpp: boolean } | null {
  const match = typeof gameMode === "string" ? /^(solo|duo|squad)(-fpp)?$/.exec(gameMode) : null;
  return match ? { teamSize: TEAM_SIZES[match[1] as keyof typeof TEAM_SIZES], fpp: Boolean(match[2]) } : null;
}

/** 팀이 한 칸에 70초 이상 머문 기록을 (팀, 칸)마다 한 번 남긴다. */
export function collectHolds(
  tracks: Map<string, Sample[]>,
  teams: Map<number, Set<string>>,
  phases: number[],
  circles: Circle[],
  places: Map<number, number>,
  topPlace: number,
  minMembers: number,
  end: number | undefined,
  windows?: HoldWindow[],
): HoldObservation[] {
  let active = new Map<string, number>();
  const open = windows && new Map<string, HoldWindow>();
  const resolved = new Set<string>();
  const result: HoldObservation[] = [];
  // v2 공개판은 기존처럼 마지막 페이즈 시작 직전까지 10초 간격으로만 센다.
  const ticks = new Set<number>();
  const limit = end ?? Math.ceil(phases[phases.length - 1]);
  for (let t = Math.ceil(phases[0]); t < limit; t += FRAME_SECONDS) ticks.add(t);
  if (end !== undefined) {
    ticks.add(end);
    for (const track of tracks.values()) {
      for (const sample of track) if (!sample.standing && sample.t >= phases[0] && sample.t <= end) ticks.add(sample.t);
    }
  }
  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const occupied = new Map<string, number>();
    for (const [team, members] of teams) {
      for (const account of members) {
        const last = latest(tracks.get(account) ?? [], tick);
        if (last?.standing && tick - last.t <= MAX_POSITION_AGE) {
          const key = `${team}|${last.cell}`;
          occupied.set(key, (occupied.get(key) ?? 0) + 1);
        }
      }
    }
    const next = new Map<string, number>();
    for (const [key, count] of occupied) if (count >= minMembers) next.set(key, active.get(key) ?? tick);
    if (open) for (const [key, window] of open) {
      if (next.has(key)) continue;
      window.until = tick;
      open.delete(key);
    }
    active = next;
    for (const [key, since] of active) {
      if (tick - since < HOLD_SECONDS || resolved.has(key)) continue;
      resolved.add(key);
      const [teamText, cell] = key.split("|");
      const place = places.get(Number(teamText));
      if (place === undefined) continue;
      if (windows && open && end !== undefined) {
        const window = { team: Number(teamText), cell, since, confirmed: tick, until: end };
        windows.push(window);
        open.set(key, window);
      }
      // 기준선은 점유를 시작한 페이즈와 그때의 흰 원 위치로 나눈다.
      const phase = FIRST_PHASE + phases.filter((t) => t <= since).length - 1;
      result.push({ cell, phase, bucket: zoneBucket(cell, circles, since), top: place <= topPlace });
    }
  }
  return result;
}

export function matchHolds(source: HoldSource, windows?: HoldWindow[]): MatchHolds | null {
  return computeMatch(source, false, windows);
}

export function legacyMatchHolds(source: HoldSource): MatchHolds | null {
  return computeMatch(source, true);
}

function computeMatch({ data, events }: HoldSource, legacy: boolean, windows?: HoldWindow[]): MatchHolds | null {
  const attrs = data?.data?.attributes;
  const map = MAP_BY_RAW_ID.get(attrs?.mapName);
  const matchType = attrs?.matchType;
  const mode = parseGameMode(attrs?.gameMode);
  if (!map || !mode || !HOLD_MATCH_TYPES.includes(matchType) || attrs.isCustomMatch || !Array.isArray(events)) return null;
  const sizeCm = maps[map].sizeCm;
  const start = events.find((e) => e?._T === "LogMatchStart");
  const finish = events.find((e) => e?._T === "LogMatchEnd");
  if (!start || !finish || (!legacy && !finish._D)) return null;
  const origin = epoch(start._D);
  const end = legacy ? undefined : epoch(finish._D) - origin;
  if (!(Math.abs(origin - epoch(attrs.createdAt)) <= 2) || MAP_BY_RAW_ID.get(start.mapName ?? attrs.mapName) !== map) return null;

  const tracks = new Map<string, Sample[]>();
  const teams = new Map<number, Set<string>>();
  const teamOf = new Map<string, number>();
  const phaseStarts = new Map<number, number>();
  const circles: Circle[] = [];
  const knocked = new Set<string>();
  for (const event of events) {
    const t = () => epoch(event._D) - origin;
    if (event?._T === "LogPhaseChange" && Number.isInteger(event.phase) && event.phase >= FIRST_PHASE) {
      phaseStarts.set(event.phase, Math.min(phaseStarts.get(event.phase) ?? Infinity, t()));
    } else if (event?._T === "LogGameStatePeriodic") {
      // poisonGasWarning이 다음 안전 구역(흰 원)이다.
      const gs = event.gameState;
      if (gs?.poisonGasWarningPosition && gs.poisonGasWarningRadius > 0) {
        circles.push({ t: t(), x: gs.poisonGasWarningPosition.x, y: gs.poisonGasWarningPosition.y, r: gs.poisonGasWarningRadius });
      }
    } else if (!legacy && event?.victim && ["LogPlayerKillV2", "LogPlayerKill", "LogPlayerMakeGroggy", "LogPlayerMakeDBNO", "LogPlayerRevive"].includes(event._T)) {
      const account = playerId(event.victim);
      if (!account) continue;
      if (event._T === "LogPlayerMakeGroggy" || event._T === "LogPlayerMakeDBNO") knocked.add(account);
      else knocked.delete(account);
      if (event._T !== "LogPlayerRevive") tracks.get(account)?.push({ t: t(), standing: false, cell: "" });
    } else if (event?._T === "LogPlayerPosition") {
      const actor = event.character ?? {};
      const account = playerId(actor);
      const cell = gridCell(actor.location, sizeCm);
      if (account && cell !== null && Number.isInteger(actor.teamId)) {
        const members = teams.get(actor.teamId) ?? new Set<string>();
        members.add(account);
        teams.set(actor.teamId, members);
        teamOf.set(account, actor.teamId);
        if (legacy && !actor.isDBNO && !((actor.health ?? 0) > 0)) continue;
        const track = tracks.get(account) ?? [];
        const standing = legacy ? !actor.isDBNO : actor.health > 0 && !actor.isDBNO && !knocked.has(account);
        track.push({ t: t(), standing, cell });
        tracks.set(account, track);
      }
    }
  }
  const phaseNumbers = [...phaseStarts.keys()].sort((a, b) => a - b);
  if (phaseNumbers.length < (legacy ? 2 : 1) || phaseNumbers.some((p, i) => p !== FIRST_PHASE + i) || teams.size < 2) return null;
  const phases = phaseNumbers.map((p) => phaseStarts.get(p)!);
  if (end !== undefined && !phases.every((t, i) => t >= 0 && t < end && (!i || t > phases[i - 1]))) return null;
  for (const track of tracks.values()) track.sort((a, b) => a.t - b.t);
  circles.sort((a, b) => a.t - b.t);

  const places = new Map<number, number>();
  let teamCount = 0;
  let participants = 0;
  let bots = 0;
  for (const row of Array.isArray(data.included) ? data.included : []) {
    const stats = row?.type === "participant" ? row.attributes?.stats : null;
    if (!stats) continue;
    participants++;
    if (!String(stats.playerId).startsWith("account.")) bots++;
    if (!Number.isInteger(stats.winPlace) || stats.winPlace <= 0) continue;
    teamCount = Math.max(teamCount, stats.winPlace);
    const team = teamOf.get(stats.playerId);
    if (team !== undefined) places.set(team, stats.winPlace);
  }
  if (teamCount < 2 || bots > participants * MAX_BOT_SHARE) return null;
  return {
    map, matchType, ...mode,
    holds: collectHolds(
      tracks, teams, phases, circles, places,
      Math.ceil(teamCount * TOP_SHARE), Math.min(2, mode.teamSize), end, windows,
    ),
  };
}

/** 수집 전용. 확정 직후 첫 90초 동안 점유 칸에서 발생한 사건을 점유당 한 번만 센다. */
export function measuredMatchHolds(source: HoldSource): MatchHolds | null {
  const windows: HoldWindow[] = [];
  const match = matchHolds(source, windows);
  if (!match || !windows.length) return match;
  const origin = epoch(source.events.find(e => e?._T === "LogMatchStart")._D);
  const size = maps[match.map].sizeCm;
  const byTeamCell = new Map(windows.map((w, i) => {
    const metrics: HoldMetrics = {
      seconds: Math.min(MAX_COUNTED_SECONDS, Math.floor(w.until - w.since)),
      attack: false, loss: false,
    };
    match.holds[i].metrics = metrics;
    return [w.team + "|" + w.cell, { w, metrics }];
  }));
  function mark(actor: any, time: number, field: "attack" | "loss") {
    if (!Number.isInteger(actor?.teamId)) return;
    const entry = byTeamCell.get(actor.teamId + "|" + gridCell(actor.location, size));
    if (!entry) return;
    const { w, metrics } = entry;
    if (time >= w.confirmed && time <= Math.min(w.until, w.confirmed + OBSERVATION_SECONDS)) metrics[field] = true;
  }
  for (const e of source.events) {
    const knock = e?._T === "LogPlayerMakeGroggy" || e?._T === "LogPlayerMakeDBNO";
    if (!knock && e?._T !== "LogPlayerKillV2" && e?._T !== "LogPlayerKill") continue;
    if (!playerId(e.victim) || typeof e._D !== "string") continue;
    const time = epoch(e._D) - origin;
    mark(e.victim, time, "loss");
    if (knock && playerId(e.attacker) && Number.isInteger(e.victim.teamId) && e.attacker.teamId !== e.victim.teamId) {
      mark(e.attacker, time, "attack");
    }
  }
  return match;
}
