import { SUPPORTED_MAP_IDS, resolveSupportedMap } from "@/lib/map-ids";
import { firstRides, spawnPoints, vehicleKind, type SpawnMatch, type SpawnPoint } from "./compute";

/** 하루 동안 모은 경기별 첫 탑승 위치. 계정·닉네임은 담지 않는다. */
export type SpawnDay = { version: 1; date: string; matches: SpawnMatch[] };
export type SpawnSummary = { matches: number; minMatches: number; points: SpawnPoint[] };
export type SpawnCandidates = { version: 1; generatedAt: string; from: string; to: string; maps: Record<string, SpawnSummary> };

/** 패치로 위치가 바뀌면 옛 기록이 빠지도록 최근 2주만 쓴다. */
export const SPAWN_DAYS = 14;
export const SPAWN_CANDIDATES_KEY = "vehicle-spawns/v1/candidates.json";
export const spawnDayKey = (date: string) => `vehicle-spawns/v1/daily/${date}.json`;
export const emptySpawnDay = (date: string): SpawnDay => ({ version: 1, date, matches: [] });

/** 일반 차량은 마커를 두지 않으므로 저장하지 않는다. */
export const markedRides = (match: SpawnMatch): SpawnMatch => ({ ...match, rides: match.rides.filter(r => vehicleKind(r.vehicle) !== "Land") });

export function readSpawnMatch(id: string, attrs: any, events: readonly any[]): SpawnMatch {
  const map = resolveSupportedMap(attrs?.mapName);
  if (!map) throw new Error("unsupported map");
  return markedRides({ id, map, type: attrs.matchType, createdAt: attrs.createdAt, rides: firstRides(events) });
}

const isMap = (v: unknown) => (SUPPORTED_MAP_IDS as readonly unknown[]).includes(v);
const isCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

export function parseSpawnDay(value: any, date: string): SpawnDay {
  if (value?.version !== 1 || value.date !== date || !Array.isArray(value.matches) || !value.matches.every((m: any) =>
    typeof m?.id === "string" && isMap(m.map) && Array.isArray(m.rides) && m.rides.every((r: any) =>
      typeof r?.vehicle === "string" && Number.isFinite(r.x) && Number.isFinite(r.y)))) {
    throw new Error("Invalid daily vehicle spawn file");
  }
  return value;
}

/** 경기 수가 늘수록 우연히 겹친 위치도 늘어나므로 기준도 경기 수의 1%까지 함께 올린다. */
export function buildCandidates(days: readonly SpawnDay[], generatedAt: string): SpawnCandidates {
  const matches = [...new Map(days.flatMap(d => d.matches).map(m => [m.id, m])).values()];
  const dates = days.map(d => d.date).sort();
  const maps: SpawnCandidates["maps"] = {};
  for (const map of new Set(matches.map(m => m.map))) {
    const games = matches.filter(m => m.map === map);
    const minMatches = Math.max(3, Math.ceil(games.length / 100));
    maps[map] = { matches: games.length, minMatches, points: spawnPoints(games, minMatches) };
  }
  return { version: 1, generatedAt, from: dates[0], to: dates[dates.length - 1], maps };
}

export function parseCandidates(value: any): SpawnCandidates {
  if (value?.version !== 1 || typeof value.generatedAt !== "string" || typeof value.from !== "string" || typeof value.to !== "string"
    || !value.maps || typeof value.maps !== "object" || !Object.entries<any>(value.maps).every(([map, m]) =>
      isMap(map) && isCount(m?.matches) && isCount(m.minMatches) && Array.isArray(m.points) && m.points.every((p: any) =>
        typeof p?.kind === "string" && Number.isFinite(p.x) && Number.isFinite(p.y) && isCount(p.matches)))) {
    throw new Error("Invalid vehicle spawn candidates");
  }
  return value;
}
