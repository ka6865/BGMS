import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { resolveMapIdFromSlug, SUPPORTED_MAP_IDS, type SupportedMapId } from "../lib/map-ids";
import maps from "../lib/hold-spots/maps.json";
import { HOLD_SPOT_MODES, holdSpotObjectKey, mergeCohorts, readCohorts, type HoldSpotMode } from "../lib/hold-spots/snapshot";
import { getMatchDetailRetention, MATCH_DETAIL_RETENTION_DAYS } from "../lib/pubg-analysis/matchRetention";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";
import { buildSharedTelemetrySourceKey, createSharedTelemetrySource, parseSharedTelemetrySource } from "../lib/pubg-analysis/sharedTelemetrySourceContract";
import { hasMatchingTelemetryDefinition, parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "../lib/pubg-analysis/telemetrySource";
import type { TelemetryPlatform } from "../lib/pubg-analysis/telemetryIdentity";

type Candidate = { match_id: string; platform: TelemetryPlatform };
const MAX_OFFICIAL_REQUESTS = 24;
const OFFICIAL_MATCH_TARGET = 15;
const execFile = promisify(execFileCallback);
const MAX_CANDIDATES = 120;
const TARGET_ARCHIVES = 35;
const BATCH_SIZE = 6;

function credentials(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

async function collect(
  db: SupabaseClient, dir: string, map: SupportedMapId, mode: HoldSpotMode, now: number,
) {
  const { data, error } = await db.from("pubg_player_matches").select("match_id,platform")
    .in("map_name", [map, map.toLowerCase(), ...maps[map].rawIds])
    .in("game_mode", ["squad", "squad-fpp"]).in("platform", ["steam", "kakao"])
    .eq("match_type", mode)
    .gte("played_at", new Date(now - MATCH_DETAIL_RETENTION_DAYS * 86400000).toISOString())
    .lte("played_at", new Date(now).toISOString())
    .order("played_at", { ascending: false }).order("match_id")
    .limit(1000).abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(`Candidate query failed for ${map}/${mode} (${error.code})`);

  const rows: Candidate[] = data ?? [];
  const unique = [...new Map(rows.map((row) => [`${row.platform}:${row.match_id}`, row])).values()]
    .slice(0, MAX_CANDIDATES);
  let retained = 0;
  let checked = 0;
  const missing: Candidate[] = [];
  while (checked < unique.length && retained < TARGET_ARCHIVES) {
    const batch = unique.slice(checked, checked + Math.min(BATCH_SIZE, TARGET_ARCHIVES - retained));
    const results = await Promise.allSettled(batch.map(async ({ match_id, platform }) => {
      const key = buildSharedTelemetrySourceKey(match_id, platform);
      const raw = await downloadFromR2(key);
      if (raw === null) return "missing";
      const archive = parseSharedTelemetrySource(JSON.parse(raw), match_id, platform);
      if (!archive) throw new Error(`Invalid shared archive for ${map}/${mode}`);
      const attrs = archive.matchData.data.attributes;
      if (!maps[map].rawIds.includes(attrs.mapName) || attrs.matchType !== mode
        || !["squad", "squad-fpp"].includes(attrs.gameMode) || attrs.isCustomMatch
        || getMatchDetailRetention(attrs.createdAt, now).status !== "available") return false;
      await writeFile(join(dir, `${platform}-${match_id}.json`), raw, { mode: 0o600 });
      return true;
    }));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") throw result.reason;
      if (result.value === "missing") missing.push(batch[index]);
      if (result.value === true) retained++;
    }
    checked += batch.length;
  }
  return { map, mode, candidates: unique.length, checked, retained, missing };
}

async function collectMissing(
  dir: string, apiKey: string, now: number, groups: Awaited<ReturnType<typeof collect>>[],
) {
  let requests = 0;
  let rateLimited = false;
  const missing = groups.filter((group) => group.retained < OFFICIAL_MATCH_TARGET && group.missing.length > 0)
    .sort((a, b) => a.retained - b.retained);
  for (const { map, mode, missing: candidates } of missing) {
    if (requests >= MAX_OFFICIAL_REQUESTS || rateLimited) break;
    let retrieved = 0;
    for (const { match_id, platform } of candidates.slice(0, Math.min(8, MAX_OFFICIAL_REQUESTS - requests))) {
      requests++;
      let archive: ReturnType<typeof createSharedTelemetrySource>;
      try {
        const info = await fetch(`https://api.pubg.com/shards/${platform}/matches/${match_id}`, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" },
          signal: AbortSignal.timeout(10000), redirect: "error",
        });
        if (info.status === 429 || info.headers.get("x-ratelimit-remaining") === "0") {
          rateLimited = true;
          break;
        }
        if (!info.ok) continue;
        const match = await info.json();
        const attrs = match.data?.attributes;
        if (match.data?.id !== match_id || !maps[map].rawIds.includes(attrs?.mapName)
          || attrs.matchType !== mode || !["squad", "squad-fpp"].includes(attrs.gameMode) || attrs.isCustomMatch
          || getMatchDetailRetention(attrs.createdAt, now).status !== "available") continue;
        const asset = relationshipBoundTelemetryAsset(match);
        if (!asset) continue;
        const url = (asset.asset.attributes as { URL?: unknown } | undefined)?.URL;
        const raw = await fetch(parseOrdinaryTelemetryUrl(url, asset.id), {
          signal: AbortSignal.timeout(25000), redirect: "error",
        });
        if (!raw.ok) continue;
        const events = await raw.json();
        if (!hasMatchingTelemetryDefinition(events, match_id, platform)) continue;
        archive = createSharedTelemetrySource(match, platform, events);
      } catch {
        // 다른 경기의 보관본 집계를 이어서 처리할 수 있다.
        continue;
      }
      await writeFile(join(dir, `${platform}-${match_id}.json`), JSON.stringify(archive), { mode: 0o600 });
      retrieved++;
    }
    console.log(JSON.stringify({ map, mode, officialFallback: retrieved }));
  }
  console.log(JSON.stringify({ officialRequests: requests, rateLimited }));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--publish" && !arg.startsWith("--source-dir=") && !arg.startsWith("--env-file="))) {
    throw new Error("Usage: refresh_pubg_hold_spots.ts [--source-dir=DIR | --publish] [--env-file=FILE]");
  }
  const localSources = args.find((arg) => arg.startsWith("--source-dir="))?.slice("--source-dir=".length);
  const envFile = args.find((arg) => arg.startsWith("--env-file="))?.slice("--env-file=".length);
  const publish = args.includes("--publish");
  if (publish && localSources) throw new Error("Local sources are dry-run only");
  if (envFile) dotenv.config({ path: envFile, quiet: true });
  const temp = localSources ? undefined : await mkdtemp(join(tmpdir(), "bgms-hold-spots-"));
  const dir = localSources ?? temp!;
  try {
    if (temp) {
      const db = createClient(credentials("NEXT_PUBLIC_SUPABASE_URL"), credentials("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      for (const name of ["CLOUDFLARE_R2_ENDPOINT", "CLOUDFLARE_R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_BUCKET_NAME"]) {
        credentials(name);
      }
      const now = Date.now();
      const groups = [];
      for (const map of SUPPORTED_MAP_IDS) {
        for (const mode of HOLD_SPOT_MODES) {
          const group = await collect(db, dir, map, mode, now);
          groups.push(group);
          console.log(JSON.stringify({
            map, mode, candidates: group.candidates, checked: group.checked, retained: group.retained,
          }));
        }
      }
      const apiKey = process.env.PUBG_API_KEY?.trim().split(/\s+/, 1)[0];
      if (apiKey) await collectMissing(dir, apiKey, now, groups);
    }

    const paths = (await readdir(dir)).filter((name) => /\.json(?:\.gz)?$/.test(name)).sort().map((name) => join(dir, name));
    const { stdout } = await execFile("python3", [
      "scripts/build_pubg_hold_spots.py", "--all-maps", ...(paths.length ? ["--source", ...paths] : []),
    ]);
    const snapshots = JSON.parse(stdout) as Record<string, unknown>;
    const ready = new Map<SupportedMapId, ReturnType<typeof readCohorts>>();
    for (const [name, value] of Object.entries(snapshots)) {
      const map = resolveMapIdFromSlug(name);
      if (!map || map !== name) throw new Error("Unexpected map in snapshot");
      ready.set(map, readCohorts(value, map));
    }
    for (const map of SUPPORTED_MAP_IDS) {
      const cohorts = ready.get(map) ?? {};
      console.log(JSON.stringify({ map, cohorts: HOLD_SPOT_MODES.map((mode) => ({
        mode, matches: cohorts[mode]?.matches ?? 0, spots: cohorts[mode]?.spots.length ?? 0,
      })) }));
      if (!publish || Object.keys(cohorts).length === 0) continue;
      const key = holdSpotObjectKey(map);
      const stored = await downloadFromR2(key);
      const previous = stored === null ? {} : readCohorts(JSON.parse(stored), map);
      const merged = mergeCohorts(previous, cohorts);
      if (JSON.stringify(merged) !== JSON.stringify(previous)) await uploadToR2(key, JSON.stringify(merged));
    }
    console.log(publish ? "Hold-spot refresh complete" : "Hold-spot dry run complete");
  } finally {
    if (temp) {
      for (const name of await readdir(temp)) await unlink(join(temp, name));
      await rmdir(temp);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hold-spot refresh failed");
  process.exitCode = 1;
});
