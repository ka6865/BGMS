import dotenv from "dotenv";
import maps from "../lib/hold-spots/maps.json";
import { HOLD_MATCH_TYPES, matchHolds, parseGameMode } from "../lib/hold-spots/compute";
import { addMatch, dailyHoldObjectKey, emptyDailyFile, parseDailyFile, type DailyHoldFile } from "../lib/hold-spots/daily";
import { readTelemetryEvents } from "../lib/pubg/telemetryDownload";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";
import { parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "../lib/pubg-analysis/telemetrySource";

const SHARDS = ["steam", "kakao"] as const;
const RAW_MAP_IDS = new Set(Object.values(maps).flatMap((map) => map.rawIds));
const WORKERS = 4;
// samples만 분당 한도 대상이다. 같은 키를 쓰는 다른 작업과 겹쳐도 넘지 않게 간격을 둔다.
const SAMPLE_GAP_MS = 7000;
const TELEMETRY_LIMITS = { maxTelemetryCompressedBytes: 60 * 1024 * 1024, maxTelemetryDecompressedBytes: 200 * 1024 * 1024 };

function option(name: string): string | undefined {
  return process.argv.slice(2).find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function pubg(apiKey: string, shard: string, path: string) {
  return fetch(`https://api.pubg.com/shards/${shard}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
}

async function readDay(date: string): Promise<DailyHoldFile> {
  const stored = await downloadFromR2(dailyHoldObjectKey(date));
  return stored === null ? emptyDailyFile(date) : parseDailyFile(JSON.parse(stored), date);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--write" && !/^--(max-matches|env-file)=/.test(arg))) {
    throw new Error("Usage: collect_hold_spots.ts [--write] [--max-matches=N] [--env-file=FILE]");
  }
  const envFile = option("env-file");
  if (envFile) dotenv.config({ path: envFile, quiet: true });
  const write = args.includes("--write");
  const maxMatches = Number(option("max-matches") ?? 1200);
  if (!Number.isInteger(maxMatches) || maxMatches < 1 || maxMatches > 5000) throw new Error("--max-matches must be 1..5000");
  const apiKey = process.env.PUBG_API_KEY?.trim().split(/\s+/, 1)[0];
  if (!apiKey) throw new Error("Missing PUBG_API_KEY");

  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  const today = write ? await readDay(date) : emptyDailyFile(date);
  // samples는 최근 24시간 경기라 전날 파일과 겹칠 수 있다.
  const known = new Set([...today.matchIds, ...(write ? (await readDay(yesterday)).matchIds : [])]);

  const candidates: { shard: string; id: string }[] = [];
  for (const [index, shard] of SHARDS.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, SAMPLE_GAP_MS));
    const response = await pubg(apiKey, shard, "/samples");
    if (!response.ok) {
      console.warn(`::warning title=PUBG samples::${shard} samples ${response.status}`);
      continue;
    }
    const body = await response.json();
    const ids: unknown[] = (body?.data?.relationships?.matches?.data ?? []).map((row: any) => row?.id);
    for (const id of ids) if (typeof id === "string" && !known.has(id)) candidates.push({ shard, id });
  }

  const stats = { candidates: candidates.length, checked: 0, eligible: 0, added: 0, skipped: 0, failed: 0 };
  let cursor = 0;
  const worker = async () => {
    while (cursor < candidates.length && stats.eligible < maxMatches) {
      const { shard, id } = candidates[cursor++];
      try {
        const response = await pubg(apiKey, shard, `/matches/${encodeURIComponent(id)}`);
        stats.checked++;
        if (!response.ok) throw new Error(`match ${response.status}`);
        const match = await response.json();
        const attrs = match?.data?.attributes;
        // 텔레메트리를 받기 전에 대상 경기만 고른다.
        if (match?.data?.id !== id || !RAW_MAP_IDS.has(attrs?.mapName) || !parseGameMode(attrs?.gameMode)
          || !HOLD_MATCH_TYPES.includes(attrs?.matchType) || attrs?.isCustomMatch) {
          stats.skipped++;
          continue;
        }
        stats.eligible++;
        const asset = relationshipBoundTelemetryAsset(match);
        if (!asset) throw new Error("asset missing");
        const url = parseOrdinaryTelemetryUrl((asset.asset.attributes as { URL?: unknown } | undefined)?.URL, asset.id);
        const telemetry = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: "error" });
        if (!telemetry.ok) throw new Error(`telemetry ${telemetry.status}`);
        const holds = matchHolds({ data: match, events: await readTelemetryEvents(telemetry, TELEMETRY_LIMITS) });
        if (holds && addMatch(today, id, holds)) stats.added++;
        else stats.skipped++;
      } catch {
        // 한 경기 실패는 다음 경기 수집을 막지 않는다. 건수는 요약에 남긴다.
        stats.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));

  console.log(JSON.stringify({ date, write, ...stats }));
  for (const [key, cohort] of Object.entries(today.cohorts).sort()) {
    console.log(JSON.stringify({ cohort: key, matches: cohort.matches, rows: Object.keys(cohort.cells).length }));
  }
  if (stats.candidates > 0 && stats.checked === 0) throw new Error("No match could be fetched");
  if (stats.eligible > 0 && stats.failed > stats.eligible / 2) throw new Error("More than half of eligible matches failed");
  if (write && stats.added > 0) await uploadToR2(dailyHoldObjectKey(date), JSON.stringify(today));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hold-spot collection failed");
  process.exitCode = 1;
});
