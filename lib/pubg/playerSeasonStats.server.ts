import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlayerStatsResponse } from "@/types/stats-page";
import type { PlayerApiClient } from "./playerApiClient";
import { isRankedPayload, type PlayerModeBuckets } from "./playerPayload";

export function playerSeasonUrl(platform: string, accountId: string, seasonId: string) {
  return `https://api.pubg.com/shards/${platform}/players/${encodeURIComponent(accountId)}/seasons/${encodeURIComponent(seasonId)}`;
}

export function readRankedSeason(api: PlayerApiClient, platform: string, accountId: string, seasonId: string) {
  return api.read(`${playerSeasonUrl(platform, accountId, seasonId)}/ranked`, {
    stage: "ranked", validate: isRankedPayload,
  });
}

type Availability = NonNullable<PlayerStatsResponse["statsAvailability"]>;
type SeasonCache = Record<string, {
  ranked?: PlayerModeBuckets | null;
  normal?: PlayerModeBuckets | null;
  statsAvailability?: Availability;
}>;
type CacheVersion = { updated_at?: string | null; last_seen_at?: string | null };

export function mergePlayerSeasonStats(
  saved: SeasonCache | null | undefined, seasonId: string, availability: Availability,
  buckets: { ranked?: PlayerModeBuckets | null; normal?: PlayerModeBuckets | null },
) {
  return {
    ...saved,
    [seasonId]: {
      ...saved?.[seasonId],
      ...(availability.ranked?.status === "ready" ? { ranked: buckets.ranked } : {}),
      ...(availability.normal?.status === "ready" ? { normal: buckets.normal } : {}),
      statsAvailability: { ...saved?.[seasonId]?.statsAvailability, ...availability },
    },
  };
}

export async function savePartialPlayerCache(
  db: SupabaseClient, row: { id: string; platform: string } & Record<string, unknown>,
  previous: CacheVersion | null, signal?: AbortSignal,
) {
  const table = db.from("pubg_player_cache");
  let write;
  if (previous) {
    // The JSON patch was built from this snapshot and must not overwrite a newer refresh.
    write = table.update(row).eq("id", row.id).eq("platform", row.platform);
    write = previous.updated_at ? write.eq("updated_at", previous.updated_at) : write.is("updated_at", null);
    write = previous.last_seen_at ? write.eq("last_seen_at", previous.last_seen_at) : write.is("last_seen_at", null);
  } else {
    write = table.upsert(row, { onConflict: "id", ignoreDuplicates: true });
  }
  const saved = await (signal ? write.abortSignal(signal) : write).select("id");
  if (saved.error) throw saved.error;
  if (!saved.data?.length) throw new Error("player-cache-write-conflict");
}
