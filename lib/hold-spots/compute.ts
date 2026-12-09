import maps from "./maps.json";
import type { SupportedMapId } from "@/lib/map-ids";

export const CELL_METERS = 256;
const FRAME_SECONDS = 10;
const HOLD_SECONDS = 70;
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
export type HoldObservation = { cell: string; phase: number; bucket: ZoneBucket; top: boolean };
export type MatchHolds = {
  map: SupportedMapId;
  matchType: HoldMatchType;
  teamSize: TeamSize;
  fpp: boolean;
  holds: HoldObservation[];
};

export type Sample = { t: number; standing: boolean; cell: string };
export type Circle = { t: number; x: number; y: number; r: number };
export type HoldSource = { data: any; events: any[] };

const MAP_BY_RAW_ID = new Map(Object.entries(maps).flatMap(([name, config]) => config.rawIds.map((raw) => [raw, name as SupportedMapId])));
const CELL_CM = CELL_METERS * 100;

// PUBG 시각은 소수점 7자리까지 오므로 Date.parse 정밀도(ms)로 자른다.
const epoch = (value: string) => Date.parse(value.replace(/(\.\d{3})\d+/, "$1")) / 1000;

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

function gridCell(location: any, sizeCm: number): string | null {
  const x = location?.x;
  const y = location?.y;
  if (![x, y].every((v) => typeof v === "number" && v >= 0 && v < sizeCm)) return null;
  return `${Math.floor(x / CELL_CM)}:${Math.floor(y / CELL_CM)}`;
}

function playerId(actor: any): string | null {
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
): HoldObservation[] {
  let active = new Map<string, number>();
  const resolved = new Set<string>();
  const result: HoldObservation[] = [];
  for (let tick = Math.ceil(phases[0]); tick < Math.ceil(phases[phases.length - 1]); tick += FRAME_SECONDS) {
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
    active = next;
    for (const [key, since] of active) {
      if (tick - since < HOLD_SECONDS || resolved.has(key)) continue;
      resolved.add(key);
      const [teamText, cell] = key.split("|");
      const place = places.get(Number(teamText));
      if (place === undefined) continue;
      // 기준선은 점유를 시작한 페이즈와 그때의 흰 원 위치로 나눈다.
      const phase = FIRST_PHASE + phases.filter((t) => t <= since).length - 1;
      result.push({ cell, phase, bucket: zoneBucket(cell, circles, since), top: place <= topPlace });
    }
  }
  return result;
}

export function matchHolds({ data, events }: HoldSource): MatchHolds | null {
  const attrs = data?.data?.attributes;
  const map = MAP_BY_RAW_ID.get(attrs?.mapName);
  const matchType = attrs?.matchType;
  const mode = parseGameMode(attrs?.gameMode);
  if (!map || !mode || !HOLD_MATCH_TYPES.includes(matchType) || attrs.isCustomMatch || !Array.isArray(events)) return null;
  const sizeCm = maps[map].sizeCm;
  const start = events.find((e) => e?._T === "LogMatchStart");
  if (!start || !events.some((e) => e?._T === "LogMatchEnd")) return null;
  const origin = epoch(start._D);
  if (!(Math.abs(origin - epoch(attrs.createdAt)) <= 2) || MAP_BY_RAW_ID.get(start.mapName ?? attrs.mapName) !== map) return null;

  const tracks = new Map<string, Sample[]>();
  const teams = new Map<number, Set<string>>();
  const teamOf = new Map<string, number>();
  const phaseStarts = new Map<number, number>();
  const circles: Circle[] = [];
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
    } else if (event?._T === "LogPlayerPosition") {
      const actor = event.character ?? {};
      const account = playerId(actor);
      const cell = gridCell(actor.location, sizeCm);
      if (account && cell !== null && Number.isInteger(actor.teamId)) {
        const members = teams.get(actor.teamId) ?? new Set<string>();
        members.add(account);
        teams.set(actor.teamId, members);
        teamOf.set(account, actor.teamId);
        if (actor.isDBNO || (actor.health ?? 0) > 0) {
          const track = tracks.get(account) ?? [];
          track.push({ t: t(), standing: !actor.isDBNO, cell });
          tracks.set(account, track);
        }
      }
    }
  }
  const phaseNumbers = [...phaseStarts.keys()].sort((a, b) => a - b);
  if (phaseNumbers.length < 2 || phaseNumbers.some((p, i) => p !== FIRST_PHASE + i) || teams.size < 2) return null;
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
      tracks, teams, phaseNumbers.map((p) => phaseStarts.get(p)!), circles, places,
      Math.ceil(teamCount * TOP_SHARE), Math.min(2, mode.teamSize),
    ),
  };
}
