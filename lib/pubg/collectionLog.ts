/**
 * 전적 수집 실패를 Vercel 런타임 로그에서 종류별로 구분하기 위한 한 줄 JSON 로그.
 * 닉네임·계정 ID·경기 ID 같은 식별자는 받지 않는다(필드 타입으로 막는다).
 * 확인 방법은 docs/operations/2026-12-15-stats-collect-stability.md를 따른다.
 */
export type PubgCollectEventKind =
  | "pubg_rate_limited" // PUBG가 429를 돌려준 경우
  | "self_rate_limited" // 우리 잠금·쿨다운으로 거절한 경우
  | "quota_protected" // 잔여 한도 보호로 자동 갱신·복구를 건너뛴 경우
  | "discovery_failed" // 경기 ID를 발견 큐에 기록하지 못한 경우
  | "source_missing" // PUBG에 경기 원본이 없는 경우(404)
  | "save_failed" // 받은 데이터를 DB에 저장하지 못한 경우
  | "history_recovered"; // 비어 있던 발견 큐를 최신 경기 ID로 다시 채운 경우

export interface PubgCollectEventFields {
  route: string;
  platform?: string;
  stage?: string;
  source?: string;
  upstreamStatus?: number | null;
  retryAfterSeconds?: number | null;
  count?: number;
  requestId?: string;
}

export function logPubgCollectEvent(kind: PubgCollectEventKind, fields: PubgCollectEventFields): void {
  const line = JSON.stringify({ event: "pubg_collect", kind, ...fields });
  if (kind === "history_recovered") console.info(line);
  else console.warn(line);
}

/** 발견 큐 워커 요약의 실패 집계(`상태:HTTP`)를 원본 없음·PUBG 429로 나눠 남긴다. */
export function logDiscoveryFailures(route: string, failureCounts: Record<string, number> | undefined, platform?: string): void {
  if (!failureCounts) return;
  let sourceMissing = 0;
  let rateLimited = 0;
  for (const [code, count] of Object.entries(failureCounts)) {
    if (code.startsWith("not_found:")) sourceMissing += count;
    else if (code.startsWith("rate_limited:")) rateLimited += count;
  }
  if (sourceMissing) logPubgCollectEvent("source_missing", { route, platform, stage: "match_ingest", count: sourceMissing });
  if (rateLimited) logPubgCollectEvent("pubg_rate_limited", { route, platform, stage: "match_ingest", upstreamStatus: 429, count: rateLimited });
}
