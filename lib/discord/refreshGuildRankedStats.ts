import type { SupabaseClient } from "@supabase/supabase-js";
import { awaitWithSignal, createPlayerApiClient, playerApiHeaders, PlayerApiError } from "@/lib/pubg/playerApiClient";
import { isSeasonList, selectPlayerModeBuckets } from "@/lib/pubg/playerPayload";
import { blockPrivatePlayer } from "@/lib/pubg/privatePlayerGuard";
import { mergePlayerSeasonStats, readRankedSeason, savePartialPlayerCache } from "@/lib/pubg/playerSeasonStats.server";
import {
  buildPlayerRefreshLockKey, claimForceRefresh, readPubgCache, readPubgSeasonsCache, writePubgCache,
} from "@/lib/pubg/responseCache";
import { currentGuildSeasons, markedCurrentSeason } from "./guildStore";

const HOUR_MS = 60 * 60 * 1000;
const RATE_LIMIT_KEY = "discord:ranked:retry-after";

export async function refreshGuildRankedStats(db: SupabaseClient, userId: string) {
  const signal = AbortSignal.timeout(4_000);
  let seasonId: string | undefined;
  async function refresh() {
    const { data: link, error } = await db.from("discord_user_links")
      .select("pubg_account_id, pubg_platform, pubg_nickname").eq("discord_user_id", userId)
      .abortSignal(signal).maybeSingle();
    if (error || !link || !/^account\.[A-Za-z0-9_-]+$/.test(link.pubg_account_id ?? "")) return;
    const { pubg_platform: platform, pubg_account_id: accountId, pubg_nickname: linkedNickname } = link;
    if (platform !== "steam" && platform !== "kakao") return;

    const { data: previous, error: cacheError } = await db.from("pubg_player_cache")
      .select("nickname, updated_at, last_seen_at, last_season_id, season_stats_data")
      .eq("id", accountId).eq("platform", platform).abortSignal(signal).maybeSingle();
    if (cacheError) return;
    const shared = await readPubgSeasonsCache(platform);
    const seasons = isSeasonList(shared) && markedCurrentSeason(shared)
      ? shared : await currentGuildSeasons(db, signal);
    seasonId = markedCurrentSeason(seasons) ?? undefined;
    if (!seasonId || signal.aborted) return;

    const now = Date.now();
    if (Object.values(previous?.season_stats_data ?? {}).some((season: any) => {
      const updatedAt = Date.parse(season?.statsAvailability?.ranked?.updatedAt);
      return updatedAt <= now && now - updatedAt < HOUR_MS;
    })) return;

    const nickname = previous?.nickname || linkedNickname;
    const [privateResponse, retryAfter] = await Promise.all([
      blockPrivatePlayer(platform, linkedNickname, accountId, { client: db }),
      readPubgCache<number>(RATE_LIMIT_KEY),
    ]);
    if (privateResponse || (retryAfter ?? 0) > Date.now() || signal.aborted) return;
    if (nickname !== linkedNickname && await blockPrivatePlayer(platform, nickname, accountId, { client: db })) return;
    const headers = playerApiHeaders();
    if (headers.Authorization === "Bearer " || signal.aborted
      || !await claimForceRefresh(buildPlayerRefreshLockKey(platform, nickname), undefined, db)
      || signal.aborted) return;

    const api = createPlayerApiClient({ headers, signal, retries: 0 });
    try {
      const ranked = await readRankedSeason(api, platform, accountId, seasonId);
      const updatedAt = new Date().toISOString();
      const { data: currentLink, error: linkError } = await db.from("discord_user_links")
        .select("pubg_account_id, pubg_platform").eq("discord_user_id", userId)
        .abortSignal(signal).maybeSingle();
      if (linkError || currentLink?.pubg_account_id !== accountId || currentLink?.pubg_platform !== platform) return;
      await savePartialPlayerCache(db, {
        id: accountId, platform, last_seen_at: updatedAt, seasons_list: seasons,
        ...(!previous ? { nickname, lower_nickname: nickname.toLowerCase(), updated_at: null } : {}),
        ...(!previous?.last_season_id ? { last_season_id: seasonId } : {}),
        season_stats_data: mergePlayerSeasonStats(previous?.season_stats_data, seasonId,
          { ranked: { status: "ready", updatedAt } },
          { ranked: selectPlayerModeBuckets(ranked.data.attributes.rankedGameModeStats) }),
      }, previous, signal);
    } catch (error) {
      if (error instanceof PlayerApiError && error.upstreamStatus === 429) {
        const seconds = Math.max(1, error.retryAfterSeconds ?? 60);
        await writePubgCache(RATE_LIMIT_KEY, Date.now() + seconds * 1000, Math.ceil(seconds));
      }
    } finally {
      api.dispose();
    }
  }

  // Season/cache/guard outages must also fit inside the command's processing budget.
  await awaitWithSignal(refresh(), signal).catch(() => undefined);
  return seasonId;
}
