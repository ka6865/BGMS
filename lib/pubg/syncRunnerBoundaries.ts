import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeDiscoveredMatchIds } from "./matchDiscovery";
import type {
  FetchRecentMatchIdsResult,
  SyncQuotaStatus,
  SyncRunSummary,
  SyncRunnerDependencies,
} from "./syncRunnerTypes";
import {
  readPubgRateLimitHeaders,
  type PubgFetchImpl,
  type PubgRateLimitHeaderSnapshot,
} from "./playerMatchesIngest";
import type { SyncCandidateUser } from "./userSyncHelper";

export async function fetchRecentMatchIds(
  candidate: SyncCandidateUser,
  apiKey: string,
  fetchImpl: PubgFetchImpl,
  timeoutMs: number,
): Promise<FetchRecentMatchIdsResult> {
  try {
    const response = await fetchImpl(
      `https://api.pubg.com/shards/${candidate.platform}/players?filter[playerNames]=${encodeURIComponent(candidate.displayNickname)}`,
      {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" },
        signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
      },
    );
    const rateLimitHeaders = readPubgRateLimitHeaders(response.headers);
    if (!response.ok) return { status: response.status, matchIds: [], rateLimitHeaders };

    let data: any;
    try {
      data = await response.json();
    } catch (error) {
      return {
        status: 500,
        matchIds: [],
        rateLimitHeaders,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const player = data?.data?.find((entry: {id?: string; attributes?: {name?: string}}) =>
      entry.attributes?.name?.toLowerCase() === candidate.displayNickname.toLowerCase());
    if (!player || !/^account\.[A-Za-z0-9_-]+$/.test(player.id ?? "")) return { status: 404, matchIds: [], rateLimitHeaders };
    const matchIds = (player.relationships?.matches?.data || [])
      .map((match: any) => String(match.id || ""))
      .filter(Boolean);
    return { status: 200, matchIds, rateLimitHeaders, accountId: player.id, nickname: player.attributes.name };
  } catch (error) {
    return {
      status: 0,
      matchIds: [],
      rateLimitHeaders: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function readExistingMatchIds(
  supabase: SupabaseClient,
  candidate: SyncCandidateUser,
  matchIds: string[],
  accountId?: string,
): Promise<string[]> {
  if (matchIds.length === 0) return [];
  const { data, error } = await supabase
    .from("pubg_player_matches")
    .select("match_id")
    .eq("player_id", candidate.normalizedNickname)
    .eq("platform", candidate.platform)
    .in("match_id", matchIds);
  if (error) throw error;
  const existing = (data || [])
    .map((row: { match_id?: unknown }) => String(row.match_id || ""))
    .filter(Boolean);
  if (!accountId) return existing;
  if (!/^account\.[A-Za-z0-9_-]+$/.test(accountId)) throw new Error('match-discovery-invalid-scope');
  const excluded: string[] = [];
  for (let offset = 0; offset < matchIds.length; offset += 250) {
    const {data: unavailable, error: unavailableError} = await supabase.from('pubg_player_match_discovery')
      .select('match_id').eq('platform', candidate.platform).eq('account_id', accountId)
      .eq('state', 'unavailable').in('match_id', matchIds.slice(offset, offset + 250));
    if (unavailableError) throw unavailableError;
    excluded.push(...(unavailable ?? []).map(row => row.match_id));
  }
  return [...new Set([...existing, ...excluded])];
}

export async function readLatestQuota(supabase: SupabaseClient): Promise<SyncQuotaStatus | null> {
  const { data, error } = await supabase
    .from("pubg_api_status")
    .select("remaining, reset_at")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const remaining = Number(data.remaining);
  if (!Number.isFinite(remaining)) return null;
  return {
    remaining,
    resetAt: typeof data.reset_at === "string" ? data.reset_at : null,
  };
}

export async function recordRateLimit(
  summary: SyncRunSummary,
  headers: PubgRateLimitHeaderSnapshot | null,
  source: "player" | "match",
  tracker?: SyncRunnerDependencies["trackRateLimit"],
): Promise<void> {
  if (!headers) return;
  if (source === "player") summary.playerRateLimitHeaders.push(headers);
  else summary.matchRateLimitHeaders.push(headers);
  if (!tracker) return;
  try {
    await tracker(headers, source);
  } catch {
    summary.rateLimitTrackingErrors += 1;
  }
}

export async function persistRateLimitSnapshot(
  supabase: SupabaseClient,
  headers: PubgRateLimitHeaderSnapshot,
): Promise<void> {
  if (headers.limit === null || headers.remaining === null || headers.resetAt === null) return;
  const { error } = await supabase.from("pubg_api_status").insert({
    api_limit: headers.limit,
    remaining: headers.remaining,
    reset_at: headers.resetAt,
  });
  if (error) throw error;
}

export function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// 전적 화면은 캐시의 최근 경기 목록을 읽으므로 자동 수집도 같은 목록을 갱신한다.
// 시즌 통계는 다시 받지 않았으므로 updated_at은 그대로 둔다.
export async function updateCachedRecentMatchIds(
  supabase: SupabaseClient,
  platform: string,
  accountId: string,
  matchIds: string[],
): Promise<void> {
  const { error } = await supabase
    .from("pubg_player_cache")
    .update({ recent_match_ids: normalizeDiscoveredMatchIds(matchIds) })
    .eq("id", accountId)
    .eq("platform", platform);
  if (error) throw error;
}
