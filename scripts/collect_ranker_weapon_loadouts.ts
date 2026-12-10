import "dotenv/config";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { getTopFiveRankers, summarizeRankerLoadouts } from "../lib/pubg-analysis/rankerWeaponLoadouts";
import { parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "../lib/pubg-analysis/telemetrySource";
import { getPrivatePlayersList, matchesPrivatePlayer } from "../lib/pubg/privatePlayers";
import { kstDate, parseLeaderboard, previousKstDay, PUBG_BASE, PUBG_RANKED_REGION, pubgHeaders, readJson, record, validDay } from "../lib/pubg/rankerSource";

const RANKER_LIMIT = 20;
const MATCH_LIMIT_PER_RANKER = 32;
const MATCH_LOOKUP_CONCURRENCY = 8;

export async function collectRankerWeaponLoadouts(day: string, apply: boolean) {
  if (!validDay(day) || day >= kstDate(new Date())) throw new Error("invalid_or_incomplete_kst_day");
  const key = process.env.PUBG_API_KEY?.trim().split(/\s+/)[0];
  if (!key) throw new Error("missing_pubg_api_key");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const db = apply && url && serviceKey
    ? createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  if (apply && !db) throw new Error("missing_supabase_service_credentials");
  const privatePlayers = db ? await getPrivatePlayersList(db) : [];
  const headers = pubgHeaders(key);

  const seasons = record(await readJson(`${PUBG_BASE}/seasons`, headers, 2_000_000));
  const current = Array.isArray(seasons?.data) && seasons.data.map(record).find(season => record(season?.attributes)?.isCurrentSeason === true);
  if (!current || typeof current.id !== "string") throw new Error("current_season_missing");

  const board = await readJson(`https://api.pubg.com/shards/${PUBG_RANKED_REGION}/leaderboards/${encodeURIComponent(current.id)}/squad`, headers, 5_000_000);
  const candidates = parseLeaderboard(board, RANKER_LIMIT)
    .filter(({ nickname, accountId }) => !matchesPrivatePlayer(privatePlayers, "steam", nickname, accountId));
  const observedAt = new Date().toISOString();
  const rankers = new Set(candidates.map(({ accountId }) => accountId));
  const ids = new Set<string>();
  for (let offset = 0; offset < candidates.length; offset += 10) {
    const batch = candidates.slice(offset, offset + 10).map(({ accountId }) => accountId);
    const players = record(await readJson(`${PUBG_BASE}/players?filter[playerIds]=${encodeURIComponent(batch.join(","))}`, headers, 6_000_000));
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

  const rows = [];
  const matchIds = [...ids];
  for (let offset = 0; offset < matchIds.length; offset += MATCH_LOOKUP_CONCURRENCY) {
    const matches = await Promise.all(matchIds.slice(offset, offset + MATCH_LOOKUP_CONCURRENCY).map(async (id) => {
      try {
        const match = await readJson(`${PUBG_BASE}/matches/${id}`, { Accept: headers.Accept }, 8_000_000, 10_000);
        return { id, match };
      } catch (error) {
        if (error instanceof Error && /^upstream_(404|410):/.test(error.message)) return null;
        throw error;
      }
    }));

    for (const entry of matches) {
      if (!entry) continue;
      const { id, match } = entry;
      const eligible = getTopFiveRankers(match, id, day, rankers);
      if (!eligible) continue;
      const binding = relationshipBoundTelemetryAsset(match);
      if (!binding) throw new Error("match_telemetry_asset_missing");
      const telemetryUrl = parseOrdinaryTelemetryUrl(record(binding.asset.attributes)?.URL, binding.id);
      const events = await readJson(telemetryUrl, {}, 64 * 1024 * 1024);
      const votes = summarizeRankerLoadouts(events, id, eligible.accounts);
      if (votes.length) rows.push({
        match_id: id, played_at: eligible.playedAt, leaderboard_season: current.id,
        leaderboard_observed_at: observedAt, votes,
      });
    }
  }

  if (db && rows.length) {
    const { error } = await db.from("ranker_weapon_loadout_matches")
      .upsert(rows, { onConflict: "match_id", ignoreDuplicates: true });
    if (error) throw new Error(`ranker_weapon_loadouts_write:${error.code}`);
  }
  return {
    day, mode: apply ? "apply" : "dry-run", matchesWithVotes: rows.length,
    votes: rows.reduce((count, row) => count + row.votes.reduce((total, vote) => total + vote.votes, 0), 0),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dayArg = args.find(arg => arg.startsWith("--day="));
  collectRankerWeaponLoadouts(dayArg?.slice("--day=".length) ?? previousKstDay(), args.includes("--apply"))
    .then(result => console.log(JSON.stringify(result)))
    .catch((error: unknown) => { console.error(error instanceof Error ? error.message : "collection_failed"); process.exitCode = 1; });
}
