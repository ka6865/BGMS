import type { SupportedMapId } from "@/lib/map-ids";
import { CELL_METERS, HOLD_MATCH_TYPES, TEAM_SIZES, type HoldMatchType, type TeamSize } from "./compute";
import type { DailyHoldFile } from "./daily";
import maps from "./maps.json";

// 칸별 좋음/나쁨(상위권 비율·안전도)은 날짜를 나눠 보면 재현되지 않았다(r<0.3). 재현되는 점유 횟수(r 0.75~0.96)만 공개한다.
export const PUBLIC_DAYS = 60;
export const MIN_SPOT_MATCHES = 10;
export const MIN_SPOT_HOLDS = 15;
// 맵 칸의 2%만 보여준다(8km 맵 20곳). 작은 맵도 최소 8곳.
const SPOT_SHARE = 0.02;
const MIN_SPOTS = 8;
export const MAX_SPOTS = 20;
const spotLimit = (map: SupportedMapId) => Math.max(MIN_SPOTS, Math.round((maps[map].sizeCm / (CELL_METERS * 100)) ** 2 * SPOT_SHARE));
export const PUBLIC_HOLD_SPOTS_KEY = "hold-spots/v2/public.json";

export type HoldSpot = { x: number; y: number; holds: number; matches: number };
export type HoldSpotSnapshot = { matches: number; from: string; to: string; cellMeters: number; minMatches: number; spots: HoldSpot[] };
export type HoldSpotResponse = { mode: HoldMatchType; teamSize: TeamSize; snapshot: HoldSpotSnapshot } | null;
export type HoldSpotFilter = { size: TeamSize; mode: "auto" | HoldMatchType };
export type PublicHoldSpots = { version: 2; generatedAt: string; cohorts: Record<string, HoldSpotSnapshot> };

export const publicCohortKey = (map: SupportedMapId, matchType: HoldMatchType, teamSize: TeamSize) => `${map}|${matchType}|${teamSize}`;

/** 최근 일별 파일을 맵·경기 종류·팀 규모별로 합쳐 많이 지켜진 칸 순위를 만든다. TPP/FPP는 합친다. */
export function buildPublicHoldSpots(files: DailyHoldFile[], generatedAt: string): PublicHoldSpots {
  const groups = new Map<string, { matches: number; from: string; to: string; holds: Map<string, number>; cellMatches: Map<string, number> }>();
  for (const file of files) {
    for (const [key, cohort] of Object.entries(file.cohorts)) {
      const group = key.split("|").slice(0, 3).join("|");
      const target = groups.get(group) ?? { matches: 0, from: file.date, to: file.date, holds: new Map(), cellMatches: new Map() };
      target.matches += cohort.matches;
      if (file.date < target.from) target.from = file.date;
      if (file.date > target.to) target.to = file.date;
      for (const [row, [holds]] of Object.entries(cohort.cells)) {
        const cell = row.split(":").slice(0, 2).join(":");
        target.holds.set(cell, (target.holds.get(cell) ?? 0) + holds);
      }
      for (const [cell, matches] of Object.entries(cohort.cellMatches)) target.cellMatches.set(cell, (target.cellMatches.get(cell) ?? 0) + matches);
      groups.set(group, target);
    }
  }
  const cohorts: Record<string, HoldSpotSnapshot> = {};
  for (const [group, g] of groups) {
    const spots = [...g.holds]
      .map(([cell, holds]) => {
        const [x, y] = cell.split(":").map(Number);
        return { x, y, holds, matches: g.cellMatches.get(cell) ?? 0 };
      })
      .filter((spot) => spot.matches >= MIN_SPOT_MATCHES && spot.holds >= MIN_SPOT_HOLDS)
      .sort((a, b) => b.holds - a.holds || a.y - b.y || a.x - b.x)
      .slice(0, spotLimit(group.split("|")[0] as SupportedMapId));
    cohorts[group] = { matches: g.matches, from: g.from, to: g.to, cellMeters: CELL_METERS, minMatches: MIN_SPOT_MATCHES, spots };
  }
  return { version: 2, generatedAt, cohorts };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const COHORT = new RegExp(`^(${Object.keys(maps).join("|")})\\|(${HOLD_MATCH_TYPES.join("|")})\\|(${Object.values(TEAM_SIZES).join("|")})$`);

/** R2에서 읽은 공개 파일을 검증한다. 지도 밖 칸이나 앞뒤가 맞지 않는 숫자는 거부한다. */
export function parsePublicHoldSpots(value: unknown): PublicHoldSpots {
  if (!isRecord(value) || value.version !== 2 || typeof value.generatedAt !== "string" || !isRecord(value.cohorts)) throw new Error("Invalid hold-spot file");
  for (const [key, snapshot] of Object.entries(value.cohorts)) {
    const map = COHORT.exec(key)?.[1] as SupportedMapId | undefined;
    if (!map || !isRecord(snapshot)) throw new Error("Invalid hold-spot cohort");
    const lastCell = Math.ceil(maps[map].sizeCm / (CELL_METERS * 100)) - 1;
    const { matches, from, to, cellMeters, minMatches, spots } = snapshot;
    if (!int(matches, 1) || !isDay(from) || !isDay(to) || from > to || cellMeters !== CELL_METERS || !int(minMatches, 1)
      || !Array.isArray(spots) || spots.length > MAX_SPOTS
      || !spots.every((s) => isRecord(s) && int(s.x, 0, lastCell) && int(s.y, 0, lastCell) && int(s.matches, minMatches, matches) && int(s.holds, s.matches as number))) {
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
