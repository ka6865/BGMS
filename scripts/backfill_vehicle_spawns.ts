/**
 * 꿀자리 일별 파일에 남은 경기 ID로 원본을 다시 받아 최근 14일 차량 첫 탑승 위치를 채운다.
 * 차량 위치 일별 파일만 쓰고 이미 들어 있는 경기는 건너뛰므로 중단된 뒤 다시 실행해도 된다.
 *   npx tsx scripts/backfill_vehicle_spawns.ts [--write] [--seed=시험수집.jsonl] [--max-matches=N] [--env-file=FILE]
 */
import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";
import type { SpawnMatch } from "../lib/vehicle-spawns/compute";
import { emptySpawnDay, markedRides, parseSpawnDay, readSpawnMatch, spawnDayKey } from "../lib/vehicle-spawns/daily";
import { existingDay, recentDates } from "./holdSpotRecent";
import { replaySource } from "./holdSpotReplay";

const WORKERS = 8;
const option = (name: string) => process.argv.slice(2).find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  if (process.argv.slice(2).some((arg) => arg !== "--write" && !/^--(seed|max-matches|env-file)=/.test(arg))) throw new Error("Unknown option");
  const envFile = option("env-file");
  if (envFile) dotenv.config({ path: envFile, quiet: true });
  const write = process.argv.includes("--write");
  const maxMatches = Number(option("max-matches") ?? 10000);
  if (!Number.isInteger(maxMatches) || maxMatches < 1) throw new Error("--max-matches must be a positive integer");
  const apiKey = process.env.PUBG_API_KEY?.trim().split(/\s+/, 1)[0];
  if (!apiKey) throw new Error("Missing PUBG_API_KEY");

  const seedFile = option("seed");
  const seeds: SpawnMatch[] = seedFile ? readFileSync(seedFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  const dates = recentDates(Date.now());
  const files = await Promise.all(dates.map(async (date) => {
    const raw = await downloadFromR2(spawnDayKey(date));
    return raw === null ? emptySpawnDay(date) : parseSpawnDay(JSON.parse(raw), date);
  }));
  const known = new Set(files.flatMap((file) => file.matches.map((m) => m.id)));

  let budget = maxMatches, tried = 0, failed = 0;
  // 원본이 먼저 사라지는 오래된 날부터 채우고 하루가 끝날 때마다 저장한다.
  for (const file of files) {
    const before = file.matches.length;
    for (const seed of seeds) {
      if (!seed.createdAt.startsWith(file.date) || known.has(seed.id)) continue;
      known.add(seed.id);
      file.matches.push(markedRides(seed));
    }
    const seeded = file.matches.length - before;
    const ids = ((await existingDay(file.date, 2))?.matchIds ?? []).filter((id) => !known.has(id)).slice(0, budget);
    budget -= ids.length;
    const stats = { expired: 0, failed: 0 };
    let cursor = 0;
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        try {
          const source = await replaySource(id, apiKey);
          if (!source) { stats.expired++; continue; }
          file.matches.push(readSpawnMatch(id, (source.data as any).data.attributes, source.events as any[]));
          known.add(id);
        } catch {
          stats.failed++;
        }
      }
    }));
    tried += ids.length;
    failed += stats.failed;
    const added = file.matches.length - before;
    if (write && added) await uploadToR2(spawnDayKey(file.date), JSON.stringify(parseSpawnDay(file, file.date)));
    console.log(JSON.stringify({ date: file.date, write, known: before, seeded, tried: ids.length, added, ...stats }));
  }
  if (failed > tried / 2) throw new Error("More than half of matches failed");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Vehicle spawn backfill failed");
  process.exitCode = 1;
});
