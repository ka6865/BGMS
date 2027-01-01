import dotenv from "dotenv";
import { SPAWN_CANDIDATES_KEY, SPAWN_DAYS, buildCandidates, parseCandidates, parseSpawnDay, spawnDayKey, type SpawnDay } from "../lib/vehicle-spawns/daily";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";

// 최근 일별 기록으로 관리자 검토용 후보 파일 하나를 만든다. 지도 마커는 바꾸지 않는다. --write 없이는 요약만 출력한다.
async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--write" && !arg.startsWith("--env-file="))) throw new Error("Usage: publish_vehicle_spawns.ts [--write] [--env-file=FILE]");
  const envFile = args.find((arg) => arg.startsWith("--env-file="))?.slice(11);
  if (envFile) dotenv.config({ path: envFile, quiet: true });

  const days: SpawnDay[] = [];
  for (let offset = 0; offset < SPAWN_DAYS; offset++) {
    const date = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    const stored = await downloadFromR2(spawnDayKey(date));
    if (stored !== null) days.push(parseSpawnDay(JSON.parse(stored), date));
  }
  if (!days.length) throw new Error("No daily vehicle spawn files");
  const candidates = parseCandidates(buildCandidates(days, new Date().toISOString()));
  for (const [map, { matches, minMatches, points }] of Object.entries(candidates.maps).sort()) {
    console.log(JSON.stringify({ map, days: days.length, matches, minMatches, points: points.length }));
  }
  if (args.includes("--write")) await uploadToR2(SPAWN_CANDIDATES_KEY, JSON.stringify(candidates));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Vehicle spawn publish failed");
  process.exitCode = 1;
});
