import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { MAP_IDS, MAP_NAMES, MAP_SIZES } from "../lib/pubg-analysis/constants";

type Point = { x: number; y: number };
type ZoneSamples = { points: Point[]; matches: number };
type PlaceSample = { center: [number, number, number]; positions: number; matches: number };

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function derivePlaceCenters(paths: string[]) {
  const seen = new Set<string>();
  const maps = new Map<string, { matches: number; zones: Map<string, ZoneSamples> }>();

  for (const path of paths) {
    const events: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!Array.isArray(events)) throw new Error(`${path}: 원본 텔레메트리 이벤트 배열이 필요합니다`);
    const definition = events.find((event) => event?._T === "LogMatchDefinition");
    const matchId = definition?.MatchId ?? definition?.matchId ?? definition?.match_id;
    if (typeof matchId !== "string" || !matchId) throw new Error(`${path}: 경기 ID가 없습니다`);
    if (seen.has(matchId)) continue;

    const mapId = events.find((event) => event?._T === "LogMatchStart")?.mapName;
    if (typeof mapId !== "string" || !Object.hasOwn(MAP_IDS, mapId)) throw new Error(`${path}: 지원하는 맵 ID가 없습니다`);
    const mapName = MAP_NAMES[mapId];
    const size = MAP_SIZES[MAP_IDS[mapId]];
    const map = maps.get(mapName) ?? { matches: 0, zones: new Map<string, ZoneSamples>() };
    const matchZones = new Set<string>();

    for (const event of events) {
      if (event?._T !== "LogPlayerPosition") continue;
      const { zone, location } = event.character ?? {};
      if (!Array.isArray(zone) || zone.length !== 1 || typeof zone[0] !== "string") continue;
      const id = zone[0].trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,100}$/.test(id)) continue;
      const { x, y } = location ?? {};
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > size || y > size) continue;

      const sample = map.zones.get(id) ?? { points: [], matches: 0 };
      sample.points.push({ x: x / 100, y: y / 100 });
      if (!matchZones.has(id)) sample.matches++;
      matchZones.add(id);
      map.zones.set(id, sample);
    }
    if (matchZones.size === 0) throw new Error(`${path}: 단일 zone 위치 표본이 없습니다`);
    seen.add(matchId);
    map.matches++;
    maps.set(mapName, map);
  }

  return Object.fromEntries([...maps.entries()].sort(([a], [b]) => a.localeCompare(b, "ko")).map(([mapName, map]) => {
    const places: Record<string, PlaceSample> = {};
    const excluded: Record<string, PlaceSample> = {};
    for (const id of [...map.zones.keys()].sort()) {
      const { points, matches } = map.zones.get(id)!;
      const x = median(points.map((point) => point.x).sort((a, b) => a - b));
      const y = median(points.map((point) => point.y).sort((a, b) => a - b));
      const distances = points.map((point) => Math.hypot(point.x - x, point.y - y)).sort((a, b) => a - b);
      const radius = distances[Math.ceil(distances.length * 0.9) - 1];
      const output = Math.round(radius) > 0 && radius <= 1000 ? places : excluded;
      output[id] = { center: [Math.round(x), Math.round(y), Math.round(radius)], positions: points.length, matches };
    }
    return [mapName, { matches: map.matches, places, excluded }] as const;
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (paths.length === 0) throw new Error("사용법: npx tsx scripts/derive_place_centers.ts telemetry.json [telemetry.json ...]");
  console.log(JSON.stringify(await derivePlaceCenters(paths), null, 2));
}
