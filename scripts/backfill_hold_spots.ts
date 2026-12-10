import dotenv from "dotenv";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { matchHolds } from "../lib/hold-spots/compute";
import { addMatch, dailyHoldObjectKey, emptyDailyFile, parseDailyFile, type DailyHoldFile } from "../lib/hold-spots/daily";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";
import { parseSharedTelemetrySource } from "../lib/pubg-analysis/sharedTelemetrySourceContract";

// 일별 수집(samples)이 2026-12-09에 시작해 전날 경기부터 들어 있다. 날짜 파일 간 중복을 피하려고 그 전 경기만 채운다.
const BACKFILL_BEFORE = "2026-12-08";
const PREFIX = "telemetry-source/v1/";
const KEY = /^telemetry-source\/v1\/(steam|kakao)\/([0-9a-f-]{36})\.json$/;
const WORKERS = 8;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function listSourceKeys(): Promise<string[]> {
  const s3 = new S3Client({
    region: "auto",
    endpoint: process.env.CLOUDFLARE_R2_ENDPOINT?.trim(),
    credentials: { accessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim() ?? "", secretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim() ?? "" },
    forcePathStyle: true,
  });
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: process.env.CLOUDFLARE_R2_BUCKET_NAME?.trim(), Prefix: PREFIX, ContinuationToken: token }));
    for (const item of page.Contents ?? []) if (item.Key && KEY.test(item.Key)) keys.push(item.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function downloadWithRetry(key: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await downloadFromR2(key);
    } catch (error) {
      if (attempt >= 4) throw error;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--write" && !/^--env-file=/.test(arg))) throw new Error("Usage: backfill_hold_spots.ts [--write] [--env-file=FILE]");
  const envFile = args.find((arg) => arg.startsWith("--env-file="))?.slice(11);
  if (envFile) dotenv.config({ path: envFile, quiet: true });
  const write = args.includes("--write");

  const keys = await listSourceKeys();
  const days = new Map<string, DailyHoldFile>();
  const stats = { keys: keys.length, added: 0, skipped: 0, recent: 0, failed: 0 };
  let cursor = 0;
  const worker = async () => {
    while (cursor < keys.length) {
      const key = keys[cursor++];
      const [, platform, matchId] = KEY.exec(key)!;
      try {
        const text = await downloadWithRetry(key);
        const source = text === null ? null : parseSharedTelemetrySource(JSON.parse(text), matchId, platform as "steam" | "kakao");
        if (!source) throw new Error("source");
        const date = String(source.matchData.data.attributes.createdAt).slice(0, 10);
        if (date >= BACKFILL_BEFORE) {
          stats.recent++;
          continue;
        }
        const holds = matchHolds({ data: source.matchData, events: source.events });
        const file = days.get(date) ?? emptyDailyFile(date);
        days.set(date, file);
        if (holds && addMatch(file, matchId, holds)) stats.added++;
        else stats.skipped++;
      } catch {
        // 한 파일 실패는 나머지 처리를 막지 않는다. 건수는 요약에 남긴다.
        stats.failed++;
      }
      const done = stats.added + stats.skipped + stats.recent + stats.failed;
      if (done % 500 === 0) console.log(JSON.stringify({ progress: done, of: keys.length }));
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));

  console.log(JSON.stringify({ write, ...stats }));
  const groups: Record<string, number> = {};
  for (const file of days.values()) {
    for (const [key, cohort] of Object.entries(file.cohorts)) {
      const group = key.split("|").slice(0, 3).join("|");
      groups[group] = (groups[group] ?? 0) + cohort.matches;
    }
  }
  for (const [group, matches] of Object.entries(groups).sort()) console.log(JSON.stringify({ cohort: group, matches }));
  console.log(JSON.stringify({ days: [...days.keys()].sort().map((date) => `${date}:${days.get(date)!.matchIds.length}`) }));
  if (stats.keys > 0 && stats.failed > stats.keys / 10) throw new Error("More than 10% of source files failed");

  if (!write) return;
  const targets = [...days.values()].filter((file) => file.matchIds.length > 0);
  // 기존 일별 파일은 덮어쓰지 않는다. 하나라도 있으면 아무것도 올리지 않고 멈춘다.
  for (const file of targets) {
    if (await downloadFromR2(dailyHoldObjectKey(file.date)) !== null) throw new Error(`Daily file already exists for ${file.date}`);
  }
  for (const file of targets) await uploadToR2(dailyHoldObjectKey(file.date), JSON.stringify(parseDailyFile(file, file.date)));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hold-spot backfill failed");
  process.exitCode = 1;
});
