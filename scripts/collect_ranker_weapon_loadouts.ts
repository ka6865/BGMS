import "dotenv/config";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { getPlacedRankers, RANKER_LOADOUT_LIMIT, summarizeRankerComboAccuracy, summarizeRankerLoadouts, summarizeRankerPartAccuracy, summarizeRankerPartBurst, summarizeRankerComboBurst } from "../lib/pubg-analysis/rankerWeaponLoadouts";
import { parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "../lib/pubg-analysis/telemetrySource";
import { getPrivatePlayersList, matchesPrivatePlayer } from "../lib/pubg/privatePlayers";
import { kstDate, parseLeaderboard, previousKstDay, PUBG_BASE, PUBG_RANKED_REGION, pubgHeaders, readJson, record, validDay } from "../lib/pubg/rankerSource";

const MATCH_LIMIT_PER_RANKER = 32;
const MATCH_LOOKUP_CONCURRENCY = 8;

function createPubgReader(headers: Record<string, string>, timeoutMs = 30_000) {
  let resumeAt = 0;
  function onQuotaResponse(response: Response) {
    if (response.status !== 429 && response.headers.get("x-ratelimit-remaining") !== "0") return;
    const now = Date.now();
    const reset = (Number(response.headers.get("x-ratelimit-reset")) || 0) * 1000;
    const retryAfter = (Number(response.headers.get("retry-after")) || 0) * 1000;
    const delay = reset || retryAfter ? Math.max(reset - now, retryAfter, 0) + 1_000 : 61_000;
    resumeAt = now + Math.min(61_000, delay);
  }
  return async (url: string, maxBytes: number) => {
    if (resumeAt > Date.now()) await wait(resumeAt - Date.now());
    try {
      return await readJson(url, headers, maxBytes, timeoutMs, onQuotaResponse);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("upstream_429:")) throw error;
      if (resumeAt > Date.now()) await wait(resumeAt - Date.now());
      return readJson(url, headers, maxBytes, timeoutMs, onQuotaResponse);
    }
  };
}

export async function collectRankerWeaponLoadouts(day: string, apply: boolean, options: { fromDay?: string; maxMatches?: number } = {}) {
  const fromDay = options.fromDay ?? day;
  const maxMatches = options.maxMatches ?? Infinity;
  if (!validDay(day) || !validDay(fromDay) || fromDay > day || day >= kstDate(new Date())) {
    throw new Error("invalid_or_incomplete_kst_day");
  }
  if (options.maxMatches !== undefined && (!Number.isSafeInteger(maxMatches) || maxMatches <= 0)) {
    throw new Error("invalid_max_matches");
  }
  const startsAt = Date.parse(`${fromDay}T00:00:00+09:00`);
  const endsAt = Date.parse(`${day}T00:00:00+09:00`) + 86_400_000;
  const key = process.env.PUBG_API_KEY?.trim().split(/\s+/)[0];
  if (!key) throw new Error("missing_pubg_api_key");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const db = apply && url && serviceKey
    ? createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  if (apply && !db) throw new Error("missing_supabase_service_credentials");
  const privatePlayers = db ? await getPrivatePlayersList(db) : [];
  const headers = pubgHeaders(key);
  const readAuthorized = createPubgReader(headers);
  const readMatch = createPubgReader({ Accept: headers.Accept }, 10_000);

  const seasons = record(await readAuthorized(`${PUBG_BASE}/seasons`, 2_000_000));
  const current = Array.isArray(seasons?.data) && seasons.data.map(record).find(season => record(season?.attributes)?.isCurrentSeason === true);
  if (!current || typeof current.id !== "string") throw new Error("current_season_missing");

  const board = await readAuthorized(`https://api.pubg.com/shards/${PUBG_RANKED_REGION}/leaderboards/${encodeURIComponent(current.id)}/squad`, 5_000_000);
  const candidates = parseLeaderboard(board, RANKER_LOADOUT_LIMIT)
    .filter(({ nickname, accountId, rank }) => rank <= RANKER_LOADOUT_LIMIT && !matchesPrivatePlayer(privatePlayers, "steam", nickname, accountId));
  const observedAt = new Date().toISOString();
  const rankers = new Set(candidates.map(({ accountId }) => accountId));
  const ids = new Set<string>();
  for (let offset = 0; offset < candidates.length; offset += 10) {
    const batch = candidates.slice(offset, offset + 10).map(({ accountId }) => accountId);
    const players = record(await readAuthorized(`${PUBG_BASE}/players?filter[playerIds]=${encodeURIComponent(batch.join(","))}`, 6_000_000));
    if (!Array.isArray(players?.data)) throw new Error("invalid_player_response");
    for (const item of players.data) {
      const player = record(item);
      if (player?.type !== "player" || typeof player.id !== "string" || !rankers.has(player.id)) continue;
      const matches = record(record(player.relationships)?.matches)?.data;
      if (!Array.isArray(matches)) throw new Error("missing_player_match_list");
      for (const ref of matches.slice(0, MATCH_LIMIT_PER_RANKER)) {
        const match = record(ref);
        if (match?.type === "match" && typeof match.id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(match.id)) ids.add(match.id);
      }
    }
  }

  const eligibleMatches = [];
  const matchIds = [...ids];
  for (let offset = 0; offset < matchIds.length; offset += MATCH_LOOKUP_CONCURRENCY) {
    const matches = await Promise.all(matchIds.slice(offset, offset + MATCH_LOOKUP_CONCURRENCY).map(async (id) => {
      try {
        const match = await readMatch(`${PUBG_BASE}/matches/${id}`, 8_000_000);
        const matchData = record(record(match)?.data);
        const createdAt = record(matchData?.attributes)?.createdAt;
        const playedAt = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
        if (!(playedAt >= startsAt && playedAt < endsAt)) return null;
        const eligible = getPlacedRankers(match, id, kstDate(new Date(playedAt)), rankers);
        if (!eligible) return null;
        const binding = relationshipBoundTelemetryAsset(match);
        if (!binding) throw new Error("match_telemetry_asset_missing");
        const telemetryUrl = parseOrdinaryTelemetryUrl(record(binding.asset.attributes)?.URL, binding.id);
        return { id, ...eligible, telemetryUrl };
      } catch (error) {
        if (error instanceof Error && /^upstream_(404|410):/.test(error.message)) return null;
        throw error;
      }
    }));
    eligibleMatches.push(...matches.filter(match => match !== null));
  }

  eligibleMatches.sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt) || a.id.localeCompare(b.id));
  const rows = [];
  for (let offset = 0; offset < eligibleMatches.length && rows.length < maxMatches;) {
    const batch = eligibleMatches.slice(offset, offset + Math.min(6, maxMatches - rows.length));
    offset += batch.length;
    const results = await Promise.all(batch.map(async ({ id, playedAt, accounts, telemetryUrl }) => {
      const events = await readJson(telemetryUrl, {}, 64 * 1024 * 1024);
      const votes = summarizeRankerLoadouts(events, id, accounts);
      return {
        match_id: id, played_at: playedAt, ranker_limit: RANKER_LOADOUT_LIMIT, leaderboard_season: current.id,
        leaderboard_observed_at: observedAt, votes,
        part_accuracy: summarizeRankerPartAccuracy(events, id, accounts), combo_accuracy: summarizeRankerComboAccuracy(events, id, accounts),
        part_burst: summarizeRankerPartBurst(events, id, accounts), combo_burst: summarizeRankerComboBurst(events, id, accounts),
      };
    }));
    rows.push(...results.filter(row => row.votes.length > 0));
  }

  if (db && rows.length) {
    const { error } = await db.from("ranker_weapon_loadout_matches")
      .upsert(rows, { onConflict: "match_id,ranker_limit", ignoreDuplicates: true });
    if (error) throw new Error(`ranker_weapon_loadouts_write:${error.code}`);
  }
  return {
    day, fromDay, rankerLimit: RANKER_LOADOUT_LIMIT, mode: apply ? "apply" : "dry-run", matchesWithVotes: rows.length,
    votes: rows.reduce((count, row) => count + row.votes.reduce((total, vote) => total + vote.votes, 0), 0),
    accuracyRows: rows.reduce((count, row) => count + row.part_accuracy.length, 0),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dayArg = args.find(arg => arg.startsWith("--day="));
  const fromDay = args.find(arg => arg.startsWith("--from-day="))?.slice("--from-day=".length);
  const maxMatchesArg = args.find(arg => arg.startsWith("--max-matches="))?.slice("--max-matches=".length);
  collectRankerWeaponLoadouts(dayArg?.slice("--day=".length) ?? previousKstDay(), args.includes("--apply"), {
    fromDay, maxMatches: maxMatchesArg === undefined ? undefined : Number(maxMatchesArg),
  })
    .then(result => console.log(JSON.stringify(result)))
    .catch((error: unknown) => { console.error(error instanceof Error ? error.message : "collection_failed"); process.exitCode = 1; });
}
