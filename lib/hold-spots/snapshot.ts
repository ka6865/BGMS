import type { SupportedMapId } from "@/lib/map-ids";
import maps from "./maps.json";

export const HOLD_SPOT_MODES = ["competitive", "official"] as const;
export type HoldSpotMode = (typeof HOLD_SPOT_MODES)[number];
export type HoldSpot = { x: number; y: number; matches: number; holds: number; survived: number };
export type HoldSpotSnapshot = {
  matches: number;
  from: string;
  to: string;
  cellMeters: number;
  minMatches: number;
  spots: HoldSpot[];
};
export type HoldSpotCohorts = Partial<Record<HoldSpotMode, HoldSpotSnapshot>>;
export type HoldSpotResponse = { mode: HoldSpotMode; snapshot: HoldSpotSnapshot } | null;

export const holdSpotObjectKey = (map: SupportedMapId) => `hold-spots/v1/${map.toLowerCase()}.json`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function int(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
}

export function readCohorts(value: unknown, map: SupportedMapId): HoldSpotCohorts {
  if (!isRecord(value)) throw new Error("Invalid hold-spot object");
  const limit = maps[map].sizeCm / 100 - 1;
  const result: HoldSpotCohorts = {};
  for (const mode of HOLD_SPOT_MODES) {
    const snapshot = value[mode];
    if (snapshot === undefined) continue;
    if (!isRecord(snapshot)) throw new Error("Invalid hold-spot snapshot");
    const { matches, from, to, cellMeters, minMatches, spots } = snapshot;
    if (!int(matches, 1) || !isDay(from) || !isDay(to) || from > to || !int(cellMeters, 1, limit)
      || !int(minMatches, 1) || !Array.isArray(spots) || spots.length > 80) {
      throw new Error("Invalid hold-spot metadata");
    }
    const seen = new Set<string>();
    const cleanSpots = spots.map((row: unknown): HoldSpot => {
      if (!isRecord(row)) throw new Error("Invalid hold-spot row");
      const { x, y, matches: games, holds, survived } = row;
      if (!int(x, 0, limit) || !int(y, 0, limit) || !int(games, minMatches, matches)
        || !int(holds, games) || !int(survived, 0, holds) || seen.has(`${x}:${y}`)) {
        throw new Error("Invalid hold-spot counts or position");
      }
      seen.add(`${x}:${y}`);
      return { x, y, matches: games, holds, survived };
    });
    result[mode] = { matches, from, to, cellMeters, minMatches, spots: cleanSpots };
  }
  return result;
}

export function mergeCohorts(previous: HoldSpotCohorts, next: HoldSpotCohorts): HoldSpotCohorts {
  const merged = { ...previous };
  for (const mode of HOLD_SPOT_MODES) {
    const fresh = next[mode];
    const old = previous[mode];
    if (!fresh) continue;
    const isNewer = !old || fresh.to > old.to || (fresh.to === old.to && fresh.matches >= old.matches);
    if (isNewer && (fresh.spots.length > 0 || !old?.spots.length)) {
      merged[mode] = fresh;
    }
  }
  return merged;
}

export function selectSnapshot(cohorts: HoldSpotCohorts): HoldSpotResponse {
  for (const mode of HOLD_SPOT_MODES) {
    const snapshot = cohorts[mode];
    if (snapshot?.spots.length) return { mode, snapshot };
  }
  for (const mode of HOLD_SPOT_MODES) {
    const snapshot = cohorts[mode];
    if (snapshot) return { mode, snapshot };
  }
  return null;
}

export function toHoldSpotReplayUnits(value: number, map: SupportedMapId) {
  return value * 819200 / maps[map].sizeCm;
}
