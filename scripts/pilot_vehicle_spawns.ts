/**
 * 최근 경기에서 차량 첫 탑승 위치를 모아 지도 마커와 비교하는 시험 수집.
 * PUBG API와 공개 마커를 읽기만 하고 결과는 로컬 폴더에만 쓴다. DB·R2에는 쓰지 않는다.
 *   npx tsx scripts/pilot_vehicle_spawns.ts --per-map=60 --out=tmp/vehicle-spawns
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { fetchMapMarkers } from "../lib/mapMarkers";
import { resolveSupportedMap } from "../lib/map-ids";
import { compareMarkers, firstRides, spawnPoints, type SpawnMatch } from "../lib/vehicle-spawns/compute";
import { readHoldTelemetry } from "./holdSpotReplay";

const option = (name: string, fallback: string) =>
  process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const WORKERS = 6;

async function main() {
  dotenv.config({ path: option("env", ".env.local"), quiet: true });
  const perMap = Number(option("per-map", "60")), minMatches = Number(option("min-matches", "3")), minutes = Number(option("minutes", "15"));
  if (![perMap, minMatches, minutes].every(n => Number.isInteger(n) && n > 0)) throw new Error("Options must be positive integers");
  const out = option("out", "tmp/vehicle-spawns");
  const apiKey = process.env.PUBG_API_KEY?.trim();
  if (!apiKey) throw new Error("PUBG_API_KEY is required");
  const pubg = (shard: string, path: string) => fetch(`https://api.pubg.com/shards/${shard}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" }, signal: AbortSignal.timeout(15000), redirect: "error",
  });

  mkdirSync(out, { recursive: true });
  const file = join(out, "matches.jsonl");
  const matches: SpawnMatch[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  const known = new Set(matches.map(m => m.id));
  const counts: Record<string, number> = {};
  for (const m of matches) counts[m.map] = (counts[m.map] ?? 0) + 1;

  const queue: { shard: string; id: string }[] = [];
  for (const shard of ["steam", "kakao"]) {
    const response = await pubg(shard, "/samples");
    if (!response.ok) throw new Error(`samples ${response.status}`);
    const body = await response.json();
    for (const { id } of body.data?.relationships?.matches?.data ?? []) if (!known.has(id)) queue.push({ shard, id });
  }

  const stats = { checked: 0, skipped: 0, failed: 0, added: 0 };
  const deadline = Date.now() + minutes * 60000;
  let cursor = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (cursor < queue.length && Date.now() < deadline) {
      const { shard, id } = queue[cursor++];
      try {
        const response = await pubg(shard, `/matches/${id}`);
        stats.checked++;
        if (!response.ok) throw new Error(`match ${response.status}`);
        const match = await response.json();
        const attrs = match?.data?.attributes;
        const map = resolveSupportedMap(attrs?.mapName);
        if (!map || !["official", "competitive"].includes(attrs.matchType) || attrs.isCustomMatch || (counts[map] ?? 0) >= perMap) {
          stats.skipped++;
          continue;
        }
        // 동시에 받는 경기까지 세어 맵별 상한을 넘지 않게 한다.
        counts[map] = (counts[map] ?? 0) + 1;
        try {
          const { events } = await readHoldTelemetry(match, id);
          const row: SpawnMatch = { id, map, type: attrs.matchType, createdAt: attrs.createdAt, rides: firstRides(events as any[]) };
          appendFileSync(file, JSON.stringify(row) + "\n");
          matches.push(row);
          stats.added++;
        } catch (error) {
          counts[map]--;
          throw error;
        }
      } catch {
        stats.failed++;
      }
    }
  }));
  console.log(JSON.stringify({ ...stats, counts }));

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const db = url && anon ? createClient(url, anon) : null;
  const report: Record<string, unknown> = {};
  for (const map of Object.keys(counts).sort()) {
    const games = matches.filter(m => m.map === map);
    const points = spawnPoints(games, minMatches);
    const compared = compareMarkers(map, db ? await fetchMapMarkers(db, map) : [], points);
    report[map] = { matches: games.length, points, ...compared };
    const summary: Record<string, { markers: number; seen: number; missing: number }> = {};
    const row = (kind: string) => summary[kind] ??= { markers: 0, seen: 0, missing: 0 };
    for (const m of compared.markers) { row(m.type).markers++; row(m.type).seen += Number(m.seen); }
    for (const p of compared.missing) row(p.kind).missing++;
    console.log(JSON.stringify({ map, matches: games.length, rides: games.reduce((n, g) => n + g.rides.length, 0), points: points.length, summary }));
  }
  writeFileSync(join(out, "report.json"), JSON.stringify({ minMatches, markersCompared: !!db, maps: report }, null, 2));
  if (stats.checked && stats.failed > stats.checked / 2) throw new Error("More than half of matches failed");
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Vehicle spawn pilot failed"); process.exitCode = 1; });
