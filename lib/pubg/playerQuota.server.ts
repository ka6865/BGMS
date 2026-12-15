import type { SupabaseClient } from "@supabase/supabase-js";
import { readLatestQuota } from "./syncRunnerBoundaries";

/**
 * 자동 갱신·이력 복구가 남겨 둘 PUBG 키 잔여 호출 수. 수동 갱신은 이 여유분을 쓸 수 있다.
 * player·seasons·normal·ranked 기본 조회분이다. 추가 조회와 재시도는 별도다.
 */
export const AUTO_REFRESH_QUOTA_RESERVE = 4;

export interface ActivePlayerQuota {
  remaining: number;
  resetAtMs: number;
}

/**
 * 가장 최근 PUBG 한도 헤더 기록을 읽는다. reset이 지났거나 읽기에 실패하면 null(제한 없음)로 본다.
 * /matches와 telemetry 응답에는 한도 헤더가 없어 이 기록에 섞이지 않는다.
 */
export async function readActivePlayerQuota(db: SupabaseClient, nowMs = Date.now()): Promise<ActivePlayerQuota | null> {
  try {
    const quota = await readLatestQuota(db);
    const resetAtMs = Date.parse(quota?.resetAt ?? "");
    if (!quota || !Number.isFinite(resetAtMs) || resetAtMs <= nowMs) return null;
    return { remaining: quota.remaining, resetAtMs };
  } catch {
    return null;
  }
}

export function quotaWaitSeconds(quota: ActivePlayerQuota, nowMs = Date.now()): number {
  return Math.max(1, Math.ceil((quota.resetAtMs - nowMs) / 1000));
}

export function isAutoQuotaProtected(quota: ActivePlayerQuota | null, required = 1): quota is ActivePlayerQuota {
  return quota !== null && quota.remaining < AUTO_REFRESH_QUOTA_RESERVE + required;
}

export function isQuotaExhausted(quota: ActivePlayerQuota | null): quota is ActivePlayerQuota {
  return quota !== null && quota.remaining <= 0;
}
