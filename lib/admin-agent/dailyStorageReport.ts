export type DailyStorageReportInput = {
  databaseBytes: number;
  databaseLimitBytes: number;
  r2Bytes: number;
  r2LimitBytes: number;
  processedTelemetryRows: number;
  masterTelemetryRows: number;
  benchmarkRows: number;
  scraper: { succeeded: number; skipped: number; failed: number; rateLimited: number } | null;
  metaCollection: MetaCollectionCounts;
  memberSync: MemberSyncCounts;
  runUrl: string;
  stepWarnings?: string[];
};

export type MetaCollectionCounts = {
  /** 최근 24시간에 저장된 무기 메타 표본 행 */
  weaponMetaRows24h: number;
  /** KST 날짜별 랭커 조합 경기 수, 오래된 날짜부터 */
  rankerDays: Array<{ day: string; matches: number; withBurst: number }>;
};

export type MemberSyncRun = {
  candidates: number;
  claimed: number;
  synced: number;
  invalidNicknames: number;
  errors: number;
  newMatches: number;
  recentListErrors: number;
  stoppedReason: string | null;
};

export type MemberSyncCounts = {
  /** PUBG 닉네임을 등록한 회원(플랫폼·닉네임 기준) */
  linked: number;
  /** 최근 30일 안에 접속해 자동 수집 대상인 회원 */
  active30d: number;
  /** 대상 회원 중 최근 3일 안에 자동 수집에 성공한 회원 */
  refreshed3d: number;
  /** 오늘 실행 요약. 수집 단계가 돌지 않았으면 null */
  run: MemberSyncRun | null;
};

const MEMBER_ACTIVE_WINDOW_MS = 30 * 86_400_000;
const MEMBER_REFRESH_WINDOW_MS = 3 * 86_400_000;

/** 자동 수집 후보 RPC와 같은 기준(steam·kakao, 소문자·공백 제거 닉네임)으로 회원 현황을 센다. */
export function countMemberSync(
  profiles: Array<{ pubg_nickname: string | null; pubg_platform: string | null; last_active_at: string | null }>,
  states: Array<{ platform: string; normalized_nickname: string; last_success_at: string | null }>,
  run: MemberSyncRun | null,
  nowMs = Date.now(),
): MemberSyncCounts {
  const lastActive = new Map<string, number>();
  for (const profile of profiles) {
    const platform = profile.pubg_platform?.trim().toLowerCase() ?? "";
    const nickname = profile.pubg_nickname?.trim().toLowerCase() ?? "";
    if (!nickname || (platform !== "steam" && platform !== "kakao")) continue;
    const key = `${platform}:${nickname}`;
    const activeMs = profile.last_active_at ? Date.parse(profile.last_active_at) : Number.NaN;
    lastActive.set(key, Math.max(lastActive.get(key) ?? Number.NEGATIVE_INFINITY, Number.isFinite(activeMs) ? activeMs : Number.NEGATIVE_INFINITY));
  }
  const lastSuccess = new Map(states.map(state => [`${state.platform}:${state.normalized_nickname}`, state.last_success_at ? Date.parse(state.last_success_at) : Number.NaN]));
  let active30d = 0;
  let refreshed3d = 0;
  for (const [key, activeMs] of lastActive) {
    if (nowMs - activeMs > MEMBER_ACTIVE_WINDOW_MS) continue;
    active30d += 1;
    const successMs = lastSuccess.get(key) ?? Number.NaN;
    if (Number.isFinite(successMs) && nowMs - successMs <= MEMBER_REFRESH_WINDOW_MS) refreshed3d += 1;
  }
  return { linked: lastActive.size, active30d, refreshed3d, run };
}

/** User Matches Sync 단계의 sync_summary JSON에서 건수만 꺼낸다. */
export function parseMemberSyncRun(raw: string | undefined): MemberSyncRun | null {
  if (!raw?.trim()) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const count = (key: string) => {
    const value = Number(parsed[key]);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  };
  const stoppedReason = ["rate_limited", "quota_exhausted", "time_budget"].includes(String(parsed.stoppedReason)) ? String(parsed.stoppedReason) : null;
  return {
    candidates: count("candidateCount"),
    claimed: count("claimedCount"),
    synced: count("syncedIdentities"),
    invalidNicknames: count("invalidNicknames"),
    errors: count("networkErrors") + count("upstreamErrors"),
    newMatches: count("newMatches"),
    recentListErrors: count("recentListErrors"),
    stoppedReason,
  };
}

function buildMemberSyncWarnings(run: MemberSyncRun | null): string[] {
  if (!run) return [];
  const warnings: string[] = [];
  const unprocessed = run.candidates - run.claimed;
  if (run.stoppedReason && unprocessed > 0) {
    const cause = run.stoppedReason === "time_budget" ? "시간 상한(15분)" : "PUBG 한도 부족";
    warnings.push(`회원 자동 수집이 ${cause}으로 ${unprocessed}명을 처리하지 못했습니다 · 다음 실행에서 이어서 수집합니다.`);
  }
  if (run.recentListErrors > 0) warnings.push(`전적 화면 최근 경기 목록 갱신 실패 ${run.recentListErrors}건 · 로그를 확인하세요.`);
  return warnings;
}

/** 메타 수집이 멈췄는지 판단한다. 랭커 수집은 하루 늦게 돌기 때문에 가장 오래된 날짜만 본다. */
export function buildMetaCollectionWarnings(counts: MetaCollectionCounts): string[] {
  const warnings: string[] = [];
  if (counts.weaponMetaRows24h === 0) warnings.push("최근 24시간 무기 메타 표본이 0행입니다 · 전적 저장과 벤치마커 수집을 확인하세요.");
  const settledDay = counts.rankerDays[0];
  if (settledDay && settledDay.matches === 0) {
    warnings.push(`랭커 조합 ${settledDay.day} 수집 0경기 · Ranker Weapon Loadouts 실행을 확인하세요.`);
  }
  return warnings;
}

/**
 * continue-on-error 단계의 실패는 워크플로 결과에 드러나지 않으므로 일일 보고에 따로 적는다.
 * 값은 GitHub Actions의 steps.<id>.outcome 과 스크립트 출력값을 그대로 받는다.
 */
export function buildDailyReportStepWarnings(env: Record<string, string | undefined>): string[] {
  const warnings: string[] = [];
  if (env.DATA_QUALITY_AUDIT_OUTCOME === "failure") {
    warnings.push("분석 데이터 품질 감사 실패 · 조회 시간 초과 여부를 로그에서 확인하세요.");
  }
  const mismatchCount = Number(env.DATA_QUALITY_MISMATCH_COUNT);
  if (Number.isInteger(mismatchCount) && mismatchCount > 0) {
    warnings.push(`분석 데이터 식별자 불일치 ${mismatchCount.toLocaleString()}건 · Admin Agent 승인 큐를 확인하세요.`);
  }
  return warnings;
}

export function requireCompleteDailyReportR2Usage(usage: {
  configured: boolean;
  truncated: boolean;
  totalSizeBytes: number;
}): number {
  if (!usage.configured) throw new Error("daily-storage-report-r2-unconfigured");
  if (usage.truncated) throw new Error("daily-storage-report-r2-truncated");
  if (!Number.isFinite(usage.totalSizeBytes) || usage.totalSizeBytes < 0) {
    throw new Error("daily-storage-report-r2-usage-invalid");
  }
  return usage.totalSizeBytes;
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatGigabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024 * 1024))} GB`;
}

function percent(used: number, limit: number): string {
  return `${((used / limit) * 100).toFixed(1)}%`;
}

export function buildDailyStorageReport(input: DailyStorageReportInput): string {
  const scraper = input.scraper
    ? `성공 ${input.scraper.succeeded} · 건너뜀 ${input.scraper.skipped} · 실패 ${input.scraper.failed}${input.scraper.rateLimited ? ` (PUBG 429 ${input.scraper.rateLimited})` : ""}`
    : "실행 요약을 찾지 못함";
  const ranker = input.metaCollection.rankerDays
    .map(({ day, matches, withBurst }) => `${day.slice(5)} ${matches.toLocaleString()}경기(첫 1초 ${withBurst.toLocaleString()})`)
    .join(" · ");
  const { memberSync } = input;
  const memberRun = memberSync.run
    ? `대상 ${memberSync.run.candidates}명 중 성공 ${memberSync.run.synced} · 닉네임 확인 필요 ${memberSync.run.invalidNicknames} · 오류 ${memberSync.run.errors} · 새 경기 ${memberSync.run.newMatches.toLocaleString()}`
    : "실행 요약을 찾지 못함";
  const warnings = [
    ...buildMetaCollectionWarnings(input.metaCollection),
    ...buildMemberSyncWarnings(memberSync.run),
    ...(input.stepWarnings ?? []),
  ];

  return [
    "📦 **[BGMS 일일 데이터 점검]**",
    `DB ${formatMegabytes(input.databaseBytes)} / ${formatGigabytes(input.databaseLimitBytes)} (${percent(input.databaseBytes, input.databaseLimitBytes)}) · R2 ${formatMegabytes(input.r2Bytes)} / ${formatGigabytes(input.r2LimitBytes)} (${percent(input.r2Bytes, input.r2LimitBytes)})`,
    `보존 매치: 분석 ${input.processedTelemetryRows.toLocaleString()} · 원본 ${input.masterTelemetryRows.toLocaleString()} · 벤치마커 ${input.benchmarkRows.toLocaleString()}`,
    `벤치마커 수집: ${scraper}`,
    `회원 자동 수집: ${memberRun}`,
    `회원 현황: 닉네임 등록 ${memberSync.linked}명 · 30일 안에 접속 ${memberSync.active30d}명 · 3일 안에 갱신 ${memberSync.refreshed3d}명`,
    `메타 수집: 무기 표본 ${input.metaCollection.weaponMetaRows24h.toLocaleString()}행(24시간) · 랭커 조합 ${ranker || "기록 없음"}`,
    ...warnings.map(warning => `⚠️ ${warning}`),
    `로그: ${input.runUrl}`,
  ].join("\n");
}
