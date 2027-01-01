import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import maps from "../lib/hold-spots/maps.json";
import { HOLD_MATCH_TYPES, legacyMatchHolds, measuredMatchHolds, parseGameMode } from "../lib/hold-spots/compute";
import { addMatch, dailyHoldObjectKey, emptyDailyFile, parseDailyFile, type HoldVersion } from "../lib/hold-spots/daily";
import { existingDay } from "./holdSpotRecent";
import { readHoldTelemetry } from "./holdSpotReplay";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";
import { resolveSupportedMap } from "../lib/map-ids";
import { firstRides, vehicleKind } from "../lib/vehicle-spawns/compute";
import { emptySpawnDay, parseSpawnDay, spawnDayKey } from "../lib/vehicle-spawns/daily";

const SHARDS = ["steam", "kakao"] as const;
const RAW_MAP_IDS = new Set(Object.values(maps).flatMap((map) => map.rawIds));
const WORKERS = 4;
// samples만 분당 한도 대상이다. 같은 키를 쓰는 다른 작업과 겹쳐도 넘지 않게 간격을 둔다.
const SAMPLE_GAP_MS = 7000;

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

async function batch(date: string, yesterday: string, version: HoldVersion, write: boolean) {
  const today = (write ? await existingDay(date, version) : null) ?? emptyDailyFile(date, version);
  const previous = write ? (await existingDay(yesterday, version))?.matchIds ?? [] : [];
  return { today, previous, known: new Set([...today.matchIds, ...previous]), added: 0 };
}

async function spawnDay(date: string) {
  const raw = await downloadFromR2(spawnDayKey(date));
  return raw === null ? null : parseSpawnDay(JSON.parse(raw), date);
}

async function spawnBatch(date: string, yesterday: string, write: boolean) {
  const today = (write ? await spawnDay(date) : null) ?? emptySpawnDay(date);
  const previous = (write ? await spawnDay(yesterday) : null)?.matches ?? [];
  return { today, known: new Set([...today.matches, ...previous].map((m) => m.id)), added: 0 };
}

async function saveSpawns({ today, added }: Awaited<ReturnType<typeof spawnBatch>>) {
  if (added) await uploadToR2(spawnDayKey(today.date), JSON.stringify(parseSpawnDay(today, today.date)));
}

async function save({ today, added }: Awaited<ReturnType<typeof batch>>) {
  if (!added) return;
  const { date, version } = today;
  await uploadToR2(dailyHoldObjectKey(date, version), JSON.stringify(parseDailyFile(today, date, version)));
}

export async function collectHoldSpots(args: string[]) {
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
  // 두 버전의 저장 성공 여부가 달라도 이미 처리한 경기만 각각 제외한다.
  const current = await batch(date, yesterday, 2, write);
  const next = await batch(date, yesterday, 3, write).catch(() => {
    console.warn("::warning::Unable to read v3 daily data. Continuing v2 only.");
    return null;
  });

  // 전날 v3 저장에 실패한 경기는 오늘로 옮기지 않고 원래 날짜로 복구한다.
  const spawns = await spawnBatch(date, yesterday, write).catch(() => {
    console.warn("::warning::Unable to read vehicle spawn daily data. Continuing hold spots only.");
    return null;
  });
  for (const id of current.previous) {
    next?.known.add(id);
    spawns?.known.add(id);
  }
  const queued = new Set<string>();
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
    for (const id of ids) {
      if (typeof id !== "string" || queued.has(id)) continue;
      if (current.known.has(id) && (!next || next.known.has(id)) && (!spawns || spawns.known.has(id))) continue;
      queued.add(id);
      candidates.push({ shard, id });
    }
  }

  const stats = { candidates: candidates.length, checked: 0, eligible: 0, skipped: 0, failed: 0, v3Failed: 0, spawnFailed: 0 };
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
        const source = await readHoldTelemetry(match, id);
        if (!current.known.has(id)) {
          const holds = legacyMatchHolds(source);
          if (holds && addMatch(current.today, id, holds)) current.added++;
          else stats.skipped++;
        }
        if (next && !next.known.has(id)) {
          try {
            const measured = measuredMatchHolds(source);
            if (measured && addMatch(next.today, id, measured)) next.added++;
          } catch {
            stats.v3Failed++;
          }
        }
        if (spawns && !spawns.known.has(id)) {
          try {
            // 일반 차량은 마커를 두지 않으므로 저장하지 않는다.
            const rides = firstRides(source.events as any[]).filter((r) => vehicleKind(r.vehicle) !== "Land");
            spawns.today.matches.push({ id, map: resolveSupportedMap(attrs.mapName)!, type: attrs.matchType, createdAt: attrs.createdAt, rides });
            spawns.added++;
          } catch {
            stats.spawnFailed++;
          }
        }
      } catch {
        // 한 경기 실패는 다음 경기 수집을 막지 않는다. 건수는 요약에 남긴다.
        stats.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));

  console.log(JSON.stringify({ date, write, ...stats, added: current.added, v3Added: next?.added ?? 0, spawnAdded: spawns?.added ?? 0 }));
  for (const [key, cohort] of Object.entries(current.today.cohorts).sort()) {
    console.log(JSON.stringify({ cohort: key, matches: cohort.matches, rows: Object.keys(cohort.cells).length }));
  }
  if (stats.candidates > 0 && stats.checked === 0) throw new Error("No match could be fetched");
  if (stats.eligible > 0 && stats.failed > stats.eligible / 2) throw new Error("More than half of eligible matches failed");
  if (!write) return;
  await save(current);
  if (stats.v3Failed) console.warn("::warning::Some v3 matches failed. Check v3Failed.");
  if (next) await save(next).catch(() => {
    console.warn("::warning::Unable to save v3. Check v3 before backfilling.");
  });
  if (stats.spawnFailed) console.warn("::warning::Some vehicle spawn matches failed. Check spawnFailed.");
  if (spawns) await saveSpawns(spawns).catch(() => {
    console.warn("::warning::Unable to save vehicle spawns.");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  collectHoldSpots(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "Hold-spot collection failed");
    process.exitCode = 1;
  });
}
