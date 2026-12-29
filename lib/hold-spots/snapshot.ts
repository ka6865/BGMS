import type { SupportedMapId } from "@/lib/map-ids";
import { HOLD_SECONDS, MAX_COUNTED_SECONDS, CELL_METERS, HOLD_MATCH_TYPES, TEAM_SIZES, type HoldMatchType, type TeamSize } from "./compute";
import type { DailyHoldFile } from "./daily";
import maps from "./maps.json";

// 공격·손실은 관측 기록으로만 표시한다.
export const PUBLIC_DAYS = 60;
export const MIN_SPOT_MATCHES = 10;
export const MIN_SPOT_HOLDS = 15;
// 맵 칸의 2%만 보여준다(8km 맵 20곳). 작은 맵도 최소 8곳.
const SPOT_SHARE = 0.02;
const MIN_SPOTS = 8;
export const MAX_SPOTS = 20;
const spotLimit = (map: SupportedMapId) => Math.max(MIN_SPOTS, Math.round((maps[map].sizeCm / (CELL_METERS * 100)) ** 2 * SPOT_SHARE));
export const publicHoldObjectKey = (version: 2 | 3) => `hold-spots/v${version}/public.json`;

type SpotDetails = { averageSeconds: number; attacks: number; losses: number; recentHolds: number };
export type HoldSpot = { details?: SpotDetails; x: number; y: number; holds: number; matches: number };
export type HoldSpotSnapshot = { matches: number; from: string; to: string; cellMeters: number; minMatches: number; spots: HoldSpot[] };
export type HoldSpotResponse = { mode: HoldMatchType; teamSize: TeamSize; snapshot: HoldSpotSnapshot } | null;
export type HoldSpotFilter = { size: TeamSize; mode: "auto" | HoldMatchType };
export type PublicHoldSpots = { version: 2 | 3; generatedAt: string; cohorts: Record<string, HoldSpotSnapshot> };

export const publicCohortKey = (map: SupportedMapId, matchType: HoldMatchType, teamSize: TeamSize) => `${map}|${matchType}|${teamSize}`;

/** 최근 일별 파일을 맵·경기 종류·팀 규모별로 합쳐 많이 지켜진 칸 순위를 만든다. TPP/FPP는 합친다. */
export function buildPublicHoldSpots(files: DailyHoldFile[], generatedAt: string): PublicHoldSpots {
  const version = files[0]?.version ?? 3;
  const recentFrom = new Date(Date.parse(generatedAt) - (PUBLIC_DAYS / 2 - 1) * 86400000).toISOString().slice(0, 10);
  type Cell = { holds: number; matches: number; observations: number; seconds: number[]; recentHolds: number; attacks: number; losses: number };
  type Group = { matches: number; periods: number[]; from: string; to: string; cells: Map<string, Cell> };
  const groups = new Map<string, Group>();
  for (const file of files) {
    if (file.version !== version) throw new Error("Mixed hold-spot versions");
    for (const [key, cohort] of Object.entries(file.cohorts)) {
      const group = key.split("|").slice(0, 3).join("|");
      const target: Group = groups.get(group) ?? { matches: 0, periods: [0, 0], from: file.date, to: file.date, cells: new Map() };
      const period = Number(file.date >= recentFrom);
      target.matches += cohort.matches;
      target.periods[period] += cohort.matches;
      if (file.date < target.from) target.from = file.date;
      if (file.date > target.to) target.to = file.date;
      for (const [row, [holds]] of Object.entries(cohort.cells)) {
        const cell = row.split(":").slice(0, 2).join(":");
        const c = target.cells.get(cell) ?? { holds: 0, matches: 0, observations: 0, seconds: [0, 0], recentHolds: 0, attacks: 0, losses: 0 };
        c.holds += holds;
        if (period) c.recentHolds += holds;
        target.cells.set(cell, c);
      }
      for (const [cell, matches] of Object.entries(cohort.cellMatches)) {
        const c = target.cells.get(cell);
        if (!c) continue;
        c.matches += matches;
        const metrics = cohort.metrics?.[cell];
        if (metrics) {
          c.observations += metrics[0];
          c.seconds[period] += metrics[1];
          c.attacks += metrics[2];
          c.losses += metrics[3];
        }
      }
      groups.set(group, target);
    }
  }
  const cohorts: Record<string, HoldSpotSnapshot> = {};
  for (const [group, g] of groups) {
    const eligible = [...g.cells].filter(([, c]) => c.matches >= MIN_SPOT_MATCHES && c.holds >= MIN_SPOT_HOLDS);
    // 이전 형식과 혼합됐거나 한 기간밖에 없으면 전체 그룹에 기존 횟수 순위를 적용한다.
    const measured = version === 3 && g.periods.every(n => n >= MIN_SPOT_MATCHES) && eligible.every(([, c]) => c.observations === c.holds);
    const repeated = measured ? eligible.filter(([, c]) => c.seconds.every(s => s > 0)) : [];
    const score = (c: Cell) => repeated.length ? Math.min(c.seconds[0] / g.periods[0], c.seconds[1] / g.periods[1]) : c.holds;
    const spots = (repeated.length ? repeated : eligible)
      .map(([cell, c]) => {
        const [x, y] = cell.split(":").map(Number);
        const spot: HoldSpot = { x, y, holds: c.holds, matches: c.matches };
        if (repeated.length) spot.details = {
          averageSeconds: Math.round((c.seconds[0] + c.seconds[1]) / c.holds),
          recentHolds: c.recentHolds, attacks: c.attacks, losses: c.losses,
        };
        return { spot, score: score(c) };
      })
      .sort((a, b) => b.score - a.score || b.spot.holds - a.spot.holds || a.spot.y - b.spot.y || a.spot.x - b.spot.x)
      .slice(0, spotLimit(group.split("|")[0] as SupportedMapId))
      .map(({ spot }) => spot);
    cohorts[group] = { matches: g.matches, from: g.from, to: g.to, cellMeters: CELL_METERS, minMatches: MIN_SPOT_MATCHES, spots };
  }
  return { version, generatedAt, cohorts };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const COHORT = new RegExp(`^(${Object.keys(maps).join("|")})\\|(${HOLD_MATCH_TYPES.join("|")})\\|(${Object.values(TEAM_SIZES).join("|")})$`);

/** R2에서 읽은 공개 파일을 검증한다. 지도 밖 칸이나 앞뒤가 맞지 않는 숫자는 거부한다. */
export function parsePublicHoldSpots(value: unknown, version: 2 | 3 = 3): PublicHoldSpots {
  if (!isRecord(value) || value.version !== version || typeof value.generatedAt !== "string" || !isRecord(value.cohorts)) throw new Error("Invalid hold-spot file");
  for (const [key, snapshot] of Object.entries(value.cohorts)) {
    const map = COHORT.exec(key)?.[1] as SupportedMapId | undefined;
    if (!map || !isRecord(snapshot)) throw new Error("Invalid hold-spot cohort");
    const lastCell = Math.ceil(maps[map].sizeCm / (CELL_METERS * 100)) - 1;
    const { matches, from, to, cellMeters, minMatches, spots } = snapshot;
    if (!int(matches, 1) || !isDay(from) || !isDay(to) || from > to || cellMeters !== CELL_METERS || !int(minMatches, 1)
      || !Array.isArray(spots) || spots.length > MAX_SPOTS
      || !spots.every((s) => isRecord(s) && int(s.x, 0, lastCell) && int(s.y, 0, lastCell) && int(s.matches, minMatches, matches) && int(s.holds, s.matches as number)
        && (s.details === undefined || (version === 3 && isRecord(s.details)
          && int(s.details.averageSeconds, HOLD_SECONDS, MAX_COUNTED_SECONDS)
          && int(s.details.recentHolds, 1, (s.holds as number) - 1)
          && int(s.details.attacks, 0, s.holds as number) && int(s.details.losses, 0, s.holds as number))))) {
      throw new Error("Invalid hold-spot snapshot");
    }
  }
  return value as PublicHoldSpots;
}

/** 요청한 팀 규모에서 경기 종류를 고른다. 자동이면 경기가 많은 쪽. */
export function selectHoldSpots(file: PublicHoldSpots, map: SupportedMapId, filter: HoldSpotFilter): HoldSpotResponse {
  const modes = filter.mode === "auto" ? HOLD_MATCH_TYPES : [filter.mode];
  let best: HoldSpotResponse = null;
  for (const mode of modes) {
    const snapshot = file.cohorts[publicCohortKey(map, mode, filter.size)];
    if (snapshot && (!best || snapshot.matches > best.snapshot.matches)) best = { mode, teamSize: filter.size, snapshot };
  }
  return best;
}

export function toHoldSpotReplayUnits(meters: number, map: SupportedMapId) {
  return meters * 819200 / maps[map].sizeCm;
}
