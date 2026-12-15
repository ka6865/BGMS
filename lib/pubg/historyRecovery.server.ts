import type { SupabaseClient } from "@supabase/supabase-js";
import { logPubgCollectEvent } from "./collectionLog";
import { readHistoryIngest, recordDiscoveredMatches } from "./matchDiscovery.server";
import { createPlayerApiClient, playerApiHeaders, PlayerApiError } from "./playerApiClient";
import { isPlayerPayload, playerPayloadIssue } from "./playerPayload";
import { isAutoQuotaProtected, isQuotaExhausted, quotaWaitSeconds, readActivePlayerQuota } from "./playerQuota.server";
import { blockPrivatePlayer } from "./privatePlayerGuard";
import { claimForceRefresh } from "./responseCache";

// 같은 계정의 복구 시도 간격. 복구해도 큐가 비면(모두 unavailable 등) 이 간격 안에서는 다시 PUBG를 부르지 않는다.
const HISTORY_RECOVERY_COOLDOWN_SECONDS = 6 * 60 * 60;
// PUBG가 경기 원본을 보관하는 기간. 이보다 오래된 저장 기록은 복구 여부 판단에 쓰지 않는다.
const MATCH_SOURCE_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

export type HistoryRecoveryResult =
  | "queued" | "not_needed" | "quota_protected" | "cooldown"
  | "account_mismatch" | "private" | "no_matches" | "failed";

/**
 * 프로필은 있지만 발견 대기열이 비어 있고 PUBG 보관 기간 안의 저장 이력도 없을 때,
 * 계정 ID로 최신 플레이어 정보를 다시 읽어 계정·비공개 여부를 확인한 뒤 최신 경기 ID만 큐에 넣는다.
 * record_pubg_match_discovery는 이미 있는 행(saved·unavailable)을 되살리지 않으므로 중복·무한 재시도가 없다.
 */
export async function recoverMissingHistoryDiscovery(
  db: SupabaseClient,
  input: { platform: "steam" | "kakao"; accountId: string; route: string; manual?: boolean },
  signal: AbortSignal = AbortSignal.timeout(8_000),
): Promise<HistoryRecoveryResult> {
  const { platform, accountId, route } = input;
  if (!/^account\.[A-Za-z0-9_-]+$/.test(accountId)) return "not_needed";
  const ingest = await readHistoryIngest(db, platform, accountId);
  if (!ingest || ingest.pendingCount > 0) return "not_needed";

  const { data: stored, error: storedError } = await db.from("pubg_player_matches")
    .select("match_id")
    .eq("platform", platform)
    .eq("account_id", accountId)
    .gte("played_at", new Date(Date.now() - MATCH_SOURCE_RETENTION_MS).toISOString())
    .limit(1);
  if (storedError) return "failed";
  if (stored?.length) return "not_needed";

  // 자동 복구는 수동 갱신 몫을 남기고, 사용자가 직접 누른 수집은 한도가 0일 때만 멈춘다.
  const quota = await readActivePlayerQuota(db);
  if (input.manual ? isQuotaExhausted(quota) : isAutoQuotaProtected(quota)) {
    logPubgCollectEvent("quota_protected", { route, platform, stage: "history_recovery", retryAfterSeconds: quotaWaitSeconds(quota!) });
    return "quota_protected";
  }
  if (!await claimForceRefresh(`history-recover:${platform}:${accountId}`, HISTORY_RECOVERY_COOLDOWN_SECONDS, db)) return "cooldown";

  const api = createPlayerApiClient({ headers: playerApiHeaders(), signal, totalTimeoutMs: 8_000, retries: 0 });
  let payload;
  try {
    const url = new URL(`https://api.pubg.com/shards/${platform}/players`);
    url.searchParams.set("filter[playerIds]", accountId);
    payload = await api.read(url.toString(), { stage: "history_recovery", validate: isPlayerPayload, invalidShapeReason: playerPayloadIssue });
  } catch (error) {
    const failure = error instanceof PlayerApiError ? error : null;
    if (failure?.upstreamStatus === 429) {
      logPubgCollectEvent("pubg_rate_limited", { route, platform, stage: "history_recovery", upstreamStatus: 429, retryAfterSeconds: failure.retryAfterSeconds });
    } else if (failure?.upstreamStatus === 404) {
      return "account_mismatch";
    }
    return "failed";
  } finally {
    api.dispose();
  }

  const record = payload.data.find((player) => player.id === accountId);
  if (!record) return "account_mismatch";
  // 레지스트리 장애(503)도 차단으로 보고 복구하지 않는다.
  if (await blockPrivatePlayer(platform, record.attributes.name, accountId, { client: db })) return "private";
  const matchIds = record.relationships.matches.data.map((match) => match.id);
  if (!matchIds.length) return "no_matches";
  try {
    await recordDiscoveredMatches({ platform, accountId, nickname: record.attributes.name, matchIds }, db);
  } catch {
    logPubgCollectEvent("discovery_failed", { route, platform, stage: "history_recovery" });
    return "failed";
  }
  const progress = await readHistoryIngest(db, platform, accountId);
  if (!progress) return "failed";
  if (!progress.pendingCount) return "not_needed";
  logPubgCollectEvent("history_recovered", { route, platform, stage: "history_recovery", count: progress.pendingCount });
  return "queued";
}
