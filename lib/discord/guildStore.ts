import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getPrivatePlayersList, matchesPrivatePlayer, type PrivatePlayer } from "@/lib/pubg/privatePlayers";
import { isSeasonList, validatedCachedBuckets, type PubgSeason } from "@/lib/pubg/playerPayload";
import type { CachedSeasonRow, SeasonMode } from "./seasonStats";

export const GUILD_MODES = { solo: "솔로", duo: "듀오", squad: "스쿼드" } satisfies Record<SeasonMode, string>;

export function isGuildMode(mode: unknown): mode is SeasonMode {
  return typeof mode === "string" && Object.hasOwn(GUILD_MODES, mode);
}

export function getDiscordServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("discord_service_role_credentials_missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export type GuildParticipant = {
  discord_user_id: string;
  link_version: string;
  consented_at: string;
  rank_roles_consented_at?: string | null;
  discord_user_links: { pubg_account_id: string; pubg_platform: string; pubg_nickname: string };
};

export type GuildPlayerCache = CachedSeasonRow & { id: string; platform: string; nickname: string };

export async function guildParticipants(db: SupabaseClient, guildId: string) {
  const { data, error } = await db.from("discord_guild_participants")
    .select("discord_user_id, link_version, consented_at, rank_roles_consented_at, discord_user_links!inner(pubg_account_id,pubg_platform,pubg_nickname)")
    .eq("guild_id", guildId)
    .returns<GuildParticipant[]>();
  if (error) throw error;
  return data;
}

export async function guildPlayerCaches(db: SupabaseClient, participants: GuildParticipant[]) {
  if (participants.length === 0) return [];
  const { data, error } = await db.from("pubg_player_cache")
    .select("id, platform, nickname, season_stats_data")
    .in("id", [...new Set(participants.map((row) => row.discord_user_links.pubg_account_id))])
    .returns<GuildPlayerCache[]>();
  if (error) throw error;
  return data;
}

export async function currentGuildSeasons(db: SupabaseClient, signal?: AbortSignal): Promise<PubgSeason[]> {
  const query = db.from("pubg_player_cache").select("seasons_list")
    .not("seasons_list", "is", null).neq("seasons_list", "[]")
    .order("updated_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .limit(1);
  const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();
  if (error) throw error;
  return isSeasonList(data?.seasons_list) ? data.seasons_list : [];
}

export function markedCurrentSeason(seasons: PubgSeason[]) {
  const current = seasons.filter((season) => season.attributes?.isCurrentSeason || season.isCurrentSeason);
  return current.length === 1 ? current[0].id : null;
}

export async function currentGuildSeason(db: SupabaseClient): Promise<string | null> {
  return markedCurrentSeason(await currentGuildSeasons(db));
}

export function currentRankedBucket(cache: GuildPlayerCache | undefined, season: string, mode: SeasonMode, now: number) {
  const stats = cache?.season_stats_data?.[season];
  const availability = stats?.statsAvailability?.ranked;
  const updatedAt = Date.parse(availability?.updatedAt);
  if (availability?.status !== "ready" || !Number.isFinite(updatedAt)
    || updatedAt > now || now - updatedAt >= 24 * 60 * 60 * 1000) return null;
  const bucket = validatedCachedBuckets(stats.ranked)?.[mode];
  return bucket && bucket.roundsPlayed > 0 ? bucket : null;
}

export function isGuildPlayerPrivate(list: readonly PrivatePlayer[], participant: GuildParticipant, cache?: GuildPlayerCache) {
  const { pubg_platform: platform, pubg_nickname: nickname, pubg_account_id: id } = participant.discord_user_links;
  return matchesPrivatePlayer(list, platform, nickname, id)
    || Boolean(cache && matchesPrivatePlayer(list, platform, cache.nickname, id));
}

export { getPrivatePlayersList };
