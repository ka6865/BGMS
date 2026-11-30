import { after, NextResponse } from "next/server";
import { APICallError, streamText, Output } from "ai";
import { createGoogle } from "@ai-sdk/google";
import { AI_SUMMARY_CACHE_VERSION, GEMINI_MODELS_TO_TRY, MAP_NAMES, POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "@/lib/pubg-analysis/constants";
import { estimateUserTier } from "@/lib/pubg-analysis/benchmarkScore";
import { dominantTierScope, tierScopeOfMode, type TierScope } from "@/lib/pubg-analysis/tierAveraging";
import { classifyRole, countRoleEvidenceMatches } from "@/lib/pubg-analysis/roleClassifier";
import { ROLE_REFERENCE_VERSION } from "@/lib/pubg-analysis/roleReference";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import {
  adaptObservedBenchmark,
  formatBenchmarkProvenance,
  type ObservedBenchmark,
} from "@/lib/pubg-analysis/benchmarkAdapter";
import { BENCHMARK_FILTER_VERSION, fetchMatchBandBenchmarkStats, type MatchBand } from "@/lib/pubg-analysis/benchmarkLookup";
import { hasSupportedCalculation, getValidFullResultForMatch, isFullResultForPlayerPlatform, normalizePlatform } from "@/lib/pubg-analysis/cacheIdentity";
import { buildBackupCoachingContext } from "@/lib/pubg-analysis/backupCoaching";
import { selectSummaryDebateTopics } from "@/lib/pubg-analysis/aiSummaryTopics";
import { withAuthGuard } from "@/utils/supabase/guard";
import { trackAiFailure, trackAiUsage } from "@/lib/pubg-analysis/aiUsageTracker";
import { sanitizeAiCoachingLanguageText } from "@/lib/pubg-analysis/aiCoachingQuality";
import { sanitizeLegacySummaryJudgment } from "@/lib/pubg-analysis/aiSummaryJudgment";
import {
  hasUnsupportedAiSummaryMode,
  normalizeAiSummaryDebatePayload,
  sanitizeAiSummaryDebateQuestion,
  sanitizeUnsupportedAiSummaryBenchmarkLanguage,
  type CanonicalDebateEvidenceMap,
} from "@/lib/pubg-analysis/aiSummaryDebate";
import { isAiSummaryEligibleMatch } from "@/lib/pubg-analysis/matchEligibility";
import { expiredMatchDetailResponse } from "@/lib/pubg-analysis/matchRetention.server";
import { getMatchDetailRetention, MATCH_DETAIL_RETENTION_DAYS } from "@/lib/pubg-analysis/matchRetention";
import {
  buildBestMatchSelectionKey,
  buildMatchScoreSelectionKey,
  buildMatchSelectionKey,
  normalizeMatchId,
  normalizeBenchmarkScore,
  normalizeObservedBenchmarkScore,
  RECENT_MATCH_SELECTION_VERSION,
  selectBestMatches,
  selectRecentMatches,
  type RecentMatchCandidate,
} from "@/lib/pubg-analysis/recentMatchSelection";
import crypto from "crypto";
import { pickSummaryCardScene } from "@/lib/pubg-analysis/aiSummaryScenes";
import {
  applyCalculationVersionGuard,
  buildSummaryCardComparisonText,
  summaryCardDebatePlan,
  buildSummaryCards,
  selectSummaryCardTopics,
  CALCULATION_5_BENCHMARK_KEYS,
  CALCULATION_6_BENCHMARK_KEYS,
  countPriorCalculationMatches,
  countPriorPositionCalculationMatches,
  normalizeSummaryCardFinal,
  type SummaryCard,
} from "@/lib/pubg-analysis/aiSummaryCards";
import { buildSummaryCardEvidence, MIN_USER_RATE_EVENTS } from "@/lib/pubg-analysis/aiSummaryCardEvidence";
import { blockPrivatePlayer } from "@/lib/pubg/privatePlayerGuard";
import { createAiRouteTimer, formatAiRouteReasons } from "@/lib/pubg-analysis/aiRouteTiming";
import { AI_GENERATION_DISABLED_ERROR_CODE, AI_GENERATION_DISABLED_MESSAGE, isAiGenerationDisabled } from "@/lib/pubg-analysis/aiGenerationSwitch";
import { aggregateMatches, firstObservedNonNegative, isCompetitiveMatch, normalizedMatchMode, readObservedNonNegative } from "@/lib/pubg-analysis/matchAggregate";

export const maxDuration = 60;

// Keep one route-wide deadline below the 60-second platform limit and the
// browser's 55-second safety timer. This clock starts at the beginning of
// POST, so auth, canonical hydration, prompt construction, Gemini, streaming,
// and cache persistence all share the same headroom.
const AI_SUMMARY_ROUTE_TIMEOUT_MS = 50000;
const AI_SUMMARY_TOTAL_TIMEOUT_MS = 18000;
const AI_SUMMARY_MODEL_TIMEOUT_MS = 8000;
// Keep canonical fallback bounded so the route-wide deadline still has room
// for the Gemini stage after missing matches are resolved (or abandoned).
const AI_SUMMARY_FALLBACK_TOTAL_TIMEOUT_MS = 24000;
const AI_SUMMARY_FALLBACK_FETCH_TIMEOUT_MS = 8000;
const AI_SUMMARY_FALLBACK_CONCURRENCY = 2;
const AI_SUMMARY_PROVIDER_ERROR_MESSAGE = "AI summary provider is temporarily unavailable.";
const AI_SUMMARY_PROVIDER_BUSY_REASON = "AI 서버가 혼잡해 해석을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.";
// 부분 완료는 캐시에 저장하지 않고, 같은 선택으로 다시 생성하기 전 대기 시간만 안내한다.
const AI_SUMMARY_PARTIAL_RETRY_AFTER_SECONDS = 5 * 60;
const AI_SUMMARY_RETRY_AFTER_SECONDS = 30;
const AI_SUMMARY_RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

// provider 호출이 HTTP 429(Gemini RESOURCE_EXHAUSTED)로 거절됐는지 판정한다.
// AI SDK는 maxRetries 0에서 APICallError를 그대로 전달하며 statusCode에 HTTP 상태를 담는다.
function isProviderRateLimited(error: unknown): boolean {
  if (APICallError.isInstance(error)) return error.statusCode === 429;
  const record = error as { status?: unknown; message?: unknown } | null;
  return record?.status === 429 || /RESOURCE_EXHAUSTED/.test(String(record?.message ?? ""));
}

type ComposedAbortSignal = {
  signal: AbortSignal;
  cleanup: () => void;
};

function composeAbortSignals(signals: readonly AbortSignal[]): ComposedAbortSignal {
  const activeSignals = signals.filter(Boolean);
  if (activeSignals.length === 0) {
    return { signal: new AbortController().signal, cleanup: () => undefined };
  }
  if (activeSignals.length === 1) {
    return { signal: activeSignals[0], cleanup: () => undefined };
  }
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any(activeSignals), cleanup: () => undefined };
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  activeSignals.forEach((signal) => {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  return {
    signal: controller.signal,
    cleanup: () => activeSignals.forEach((signal) => signal.removeEventListener("abort", abort)),
  };
}

function createAbortPromise(signal: AbortSignal): { promise: Promise<never>; cleanup: () => void } {
  let onAbort: (() => void) | null = null;
  const promise = new Promise<never>((_, reject) => {
    onAbort = () => {
      const abortError = new Error("The operation was aborted.");
      abortError.name = "AbortError";
      reject(abortError);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  return {
    promise,
    cleanup: () => {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    },
  };
}

async function awaitWithAbort<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  const abortPromise = createAbortPromise(signal);
  try {
    return await Promise.race([Promise.resolve(promise), abortPromise.promise]);
  } finally {
    abortPromise.cleanup();
  }
}

function hasCurrentResultVersion(fullResult: any): boolean {
  return typeof fullResult?.v === "number"
    && Number.isFinite(fullResult.v)
    && fullResult.v === RESULT_VERSION
    && hasSupportedCalculation(fullResult);
}

type SummaryDependencyFailure = "unavailable" | "timeout";

function classifySummaryDependencyFailure(error: unknown): SummaryDependencyFailure | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as Record<string, unknown>;
  const status = Number(candidate.status ?? candidate.statusCode ?? candidate.httpStatus);
  const code = String(candidate.code ?? "").toUpperCase();
  const name = String(candidate.name ?? "");
  const message = String(candidate.message ?? candidate.details ?? "");

  if (name === "TimeoutError" || /timeout|timed out/i.test(message) || status === 504) {
    return "timeout";
  }
  if (status >= 500 || /^PGRST\d{3}$/.test(code) || /database|datastore|schema cache|connection|supabase|unavailable/i.test(message)) {
    return "unavailable";
  }
  return null;
}

function summaryDependencyResponse(kind: SummaryDependencyFailure) {
  return NextResponse.json({
    error: kind === "timeout"
      ? "AI summary data store request timed out."
      : "AI summary data store is temporarily unavailable.",
    errorCode: kind === "timeout" ? "PUBG_AI_DATABASE_TIMEOUT" : "PUBG_AI_DATABASE_UNAVAILABLE",
    retryable: true,
  }, { status: kind === "timeout" ? 504 : 503 });
}

type InternalMatchApiTarget = {
  origin: string;
  headers?: Record<string, string>;
};

function vercelDeploymentOrigin(): string | null {
  const deploymentHost = process.env.VERCEL_URL?.trim();
  if (!deploymentHost || deploymentHost.length > 253) return null;

  const vercelHostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+vercel\.app$/i;
  if (!vercelHostPattern.test(deploymentHost)) return null;

  return `https://${deploymentHost.toLowerCase()}`;
}

function internalMatchApiTarget(): InternalMatchApiTarget {
  const isDevelopment = process.env.NODE_ENV === "development";
  const fallbackOrigin = isDevelopment ? "http://localhost:3000" : "https://bgms.kr";

  if (!isDevelopment) {
    const deploymentOrigin = vercelDeploymentOrigin();
    if (deploymentOrigin) {
      const protectionBypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
      return {
        origin: deploymentOrigin,
        ...(protectionBypass
          ? { headers: { "x-vercel-protection-bypass": protectionBypass } }
          : {}),
      };
    }
  }

  const configuredOrigin = process.env.APP_URL?.trim()
    || (!isDevelopment ? process.env.NEXT_PUBLIC_SITE_URL?.trim() : "")
    || fallbackOrigin;

  try {
    const parsed = new URL(configuredOrigin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { origin: fallbackOrigin };
    }
    return { origin: parsed.origin };
  } catch {
    return { origin: fallbackOrigin };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

const EXCLUSION_EVIDENCE_KEYS = [
  "isCustomMatch",
  "is_custom_match",
  "customMatch",
  "custom_match",
  "isEventMode",
  "is_event_mode",
  "eventMode",
  "event_mode",
  "isCustomGame",
  "is_custom_game",
  "isBotMatch",
  "is_bot_match",
  "isBot",
  "is_bot",
  "isAiMatch",
  "is_ai_match",
  "isAI",
  "is_ai",
  "isAiroyale",
  "is_airoyale",
  "bot",
  "ai",
] as const;

const HUMANITY_EVIDENCE_KEYS = ["isHuman", "is_human", "human"] as const;

const DIRECT_EXCLUSION_EVIDENCE_KEYS = [
  ...EXCLUSION_EVIDENCE_KEYS,
  ...HUMANITY_EVIDENCE_KEYS,
] as const;

function evidenceFlagIsTrue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return typeof value === "string" && ["true", "1", "yes", "y"].includes(value.trim().toLowerCase());
}

function evidenceFlagIsFalse(value: unknown): boolean {
  if (value === false || value === 0) return true;
  return typeof value === "string" && ["false", "0", "no", "n"].includes(value.trim().toLowerCase());
}

function mergeExclusionEvidence(...records: Array<Record<string, unknown> | null>): Record<string, unknown> | null {
  const present = records.filter((record): record is Record<string, unknown> => Boolean(record));
  if (present.length === 0) return null;
  const merged = Object.assign({}, ...present);
  for (const key of EXCLUSION_EVIDENCE_KEYS) {
    const values = present.map((record) => record[key]).filter((value) => value !== undefined && value !== null);
    if (values.some(evidenceFlagIsTrue)) merged[key] = true;
    else if (values.length > 0) merged[key] = values[values.length - 1];
  }
  for (const key of HUMANITY_EVIDENCE_KEYS) {
    const values = present.map((record) => record[key]).filter((value) => value !== undefined && value !== null);
    if (values.some(evidenceFlagIsFalse)) merged[key] = false;
    else if (values.length > 0) merged[key] = values[values.length - 1];
  }
  return merged;
}

function pickDirectExclusionEvidence(record: unknown): Record<string, unknown> | null {
  const source = asRecord(record);
  if (!source) return null;
  const selected: Record<string, unknown> = {};
  for (const key of DIRECT_EXCLUSION_EVIDENCE_KEYS) {
    if (source[key] !== undefined && source[key] !== null) selected[key] = source[key];
  }
  return Object.keys(selected).length > 0 ? selected : null;
}

function mergeEvidenceCollection(...values: unknown[]): unknown {
  const present = values.filter((value) => value !== undefined && value !== null);
  if (present.length === 0) return undefined;
  const merged = present.flatMap((value) => Array.isArray(value) ? value : [value]);
  // Preserve every storage layer when telemetry is split between an object
  // and an event array; a lone object keeps the legacy shape.
  return present.length === 1 && !Array.isArray(present[0]) ? present[0] : merged;
}

/**
 * Rows written before the population evidence marker are not safe to use for
 * multi-match selection: RESULT_VERSION 73 alone cannot distinguish them
 * from pre-preservation rows that look official/squad-fpp. New canonical
 * route/engine results carry the marker; unmarked rows are rehydrated and
 * fail closed if that canonical source is unavailable.
 */
function hasCompatiblePopulationEvidence(
  fullResult: Record<string, unknown>,
): boolean {
  // The canonical fullResult is the only authority.  A processed/R2 wrapper
  // can be stale, copied, or populated by a newer ingestion layer and must
  // never bless an unmarked v73 result into the multi-match population.
  return Number(fullResult.populationEvidenceVersion) === POPULATION_EVIDENCE_VERSION;
}

/**
 * 비교 기준을 경기별 구간으로 합칠 때 쓰는 경기 하나의 구간과 가중치.
 * 비율 지표는 사용자 값이 전체 성공/전체 기회라 같은 기회 수로 가중한다. 같은 정의를 쓰려고 aggregateMatches를 한 경기씩 돌린다.
 */
function matchBenchmarkBand(match: any): MatchBand {
  const s = aggregateMatches([match]);
  const contributions = s.killContribFinal ? s.killContribFinal.solo + s.killContribFinal.cleanup + s.killContribFinal.assist : 0;
  return {
    tier: estimateUserTier(normalizeBenchmarkScore(match?.benchmark?.score)),
    weights: {
      avg_initiative_rate: s.totalInitiativeAttempts,
      avg_duel_win_rate: s.totalDuelWins + s.totalDuelLosses,
      avg_trade_rate: s.totalTeammateKnocks,
      avg_smoke_rate: s.totalTeammateKnocks,
      avg_solo_kill_rate: contributions,
      avg_eligible_counter_failure_rate: s.counterObservedMatches,
      // 시간 지표의 사용자 값은 시간이 관측된 경기마다 한 번씩 평균한다.
      avg_trade_latency_ms: s.avgBackupLatency === "측정 불가" ? 0 : 1,
      avg_eligible_first_reply_latency_ms: s.avgMeasuredReactionLatency === "측정 불가" ? 0 : 1,
    },
  };
}

function dominantRawMatchMode(matches: readonly any[], fallback: string): string {
  const counts = new Map<string, number>();
  matches.forEach((match) => {
    const mode = normalizedMatchMode(match);
    if (mode) counts.set(mode, (counts.get(mode) || 0) + 1);
  });
  const dominant = Array.from(counts.entries())
    .sort(([aMode, aCount], [bMode, bCount]) =>
      bCount - aCount || (aMode < bMode ? -1 : aMode > bMode ? 1 : 0))
    .at(0)?.[0];
  return dominant || fallback;
}

/**
 * Serialize the values that actually affect an AI summary without exposing
 * the underlying match payload. Object keys are sorted so equivalent
 * effective inputs produce the same cache identity regardless of insertion
 * order.
 */
function stableCacheSerialize(value: unknown, ancestors: WeakSet<object> = new WeakSet<object>()): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "undefined": return "undefined";
    case "string": return JSON.stringify(value);
    case "boolean": return value ? "true" : "false";
    case "number": return Number.isFinite(value) ? String(value) : `number:${String(value)}`;
    case "bigint": return `bigint:${value.toString()}`;
    case "symbol": return `symbol:${String(value)}`;
    case "function": return "function";
    default: break;
  }

  const objectValue = value as object;
  if (ancestors.has(objectValue)) return "[Circular]";
  ancestors.add(objectValue);

  try {
    if (objectValue instanceof Date) {
      const timestamp = objectValue.getTime();
      return Number.isFinite(timestamp) ? JSON.stringify(objectValue.toISOString()) : "date:Invalid";
    }
    if (Array.isArray(objectValue)) {
      return `[${objectValue.map((entry) => stableCacheSerialize(entry, ancestors)).join(",")}]`;
    }

    const entries = Object.keys(objectValue)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableCacheSerialize((objectValue as Record<string, unknown>)[key], ancestors)}`);
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(objectValue);
  }
}

function buildSummaryCacheHash(input: {
  selectionKey: string;
  bestSelectionKey: string;
  latestScoreSelectionKey: string;
  systemPrompt: string;
  userPrompt: string;
  precomputedVisuals: unknown;
}): string {
  const serializedInput = stableCacheSerialize(input);
  return crypto
    .createHash("sha256")
    .update(AI_SUMMARY_CACHE_VERSION)
    .update(`\nrole-reference:${ROLE_REFERENCE_VERSION}\n`)
    .update(serializedInput)
    .digest("hex");
}

function calculateBoundedRate(numerator: unknown, denominator: unknown): number | null {
  // Missing numerator/denominator values are not an observed zero.  Keep an
  // explicit numeric 0, but do not manufacture a 0% rate from absent
  // telemetry (for example, a match with no duel opportunities).
  const safeNumerator = readObservedNonNegative(numerator);
  const safeDenominator = readObservedNonNegative(denominator);
  if (safeNumerator === null || safeDenominator === null || safeDenominator <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((safeNumerator / safeDenominator) * 100)));
}

function formatBoundedRate(numerator: unknown, denominator: unknown): string {
  const rate = calculateBoundedRate(numerator, denominator);
  return rate === null ? "측정 불가" : `${rate}%`;
}

function formatObservedPercent(value: unknown): string {
  const observed = readObservedNonNegative(value);
  if (observed === null) return "측정 불가";
  return `${Math.max(0, Math.min(100, observed))}%`;
}

function formatObservedMetric(value: unknown, suffix = ""): string {
  const observed = readObservedNonNegative(value);
  return observed === null ? "측정 불가" : `${observed}${suffix}`;
}

function formatObservedCount(value: unknown): string {
  const observed = readObservedNonNegative(value);
  return observed === null ? "측정 불가" : `${observed}회`;
}

function observedVisualValue(value: unknown, round = false): number | string {
  const observed = readObservedNonNegative(value);
  if (observed === null) return "측정 불가";
  return round ? Math.round(observed) : observed;
}

/**
 * 이전 계산 경기가 섞인 입력에서 정의가 바뀐 비교 지표의 비교 평균을 뺀 사본을 돌려준다.
 * 계산 5 지표 평균은 계산 5 이상, 위치 지표 평균은 계산 6 행만 쓰므로 개인 값도 같은 계산 경기만으로 집계돼야 비교할 수 있다.
 */
function withoutRedefinedMetricBenchmark(bench: ObservedBenchmark | null, matches: readonly unknown[]): ObservedBenchmark | null {
  const gatedKeys = [
    ...(countPriorCalculationMatches(matches) > 0 ? CALCULATION_5_BENCHMARK_KEYS : []),
    // 고립 지수·최소 아군 거리 비교 평균은 계산 6 행만 쓰므로 계산 6 이전 경기가 섞이면 같이 뗀다.
    ...(countPriorPositionCalculationMatches(matches) > 0 ? CALCULATION_6_BENCHMARK_KEYS : []),
  ];
  if (!bench || gatedKeys.length === 0) return bench;
  const gated: Record<string, any> = { ...bench };
  for (const key of gatedKeys) delete gated[key];
  for (const field of ["metricSampleCounts", "rawMetricValues"] as const) {
    if (!gated[field]) continue;
    const kept: Record<string, unknown> = { ...gated[field] };
    for (const key of gatedKeys) delete kept[key];
    gated[field] = kept;
  }
  return gated as ObservedBenchmark;
}

export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const timing = createAiRouteTimer({ route: "summary", requestId, startedAt });
  const routeDeadlineAt = startedAt + AI_SUMMARY_ROUTE_TIMEOUT_MS;
  // A Response body can be cancelled independently from request.signal.
  // Bridge that consumer lifecycle into the same route-wide abort graph so
  // Gemini iteration and cache persistence stop when nobody is reading.
  const streamAbortController = new AbortController();
  const routeDeadlineController = new AbortController();
  const routeDeadlineTimer = setTimeout(
    () => routeDeadlineController.abort(),
    AI_SUMMARY_ROUTE_TIMEOUT_MS,
  );
  const routeSignal = composeAbortSignals([
    request.signal,
    routeDeadlineController.signal,
    streamAbortController.signal,
  ]);
  let routeDeadlineCleaned = false;
  let streamOwnsRouteDeadline = false;
  const cleanupRouteDeadline = () => {
    if (routeDeadlineCleaned) return;
    routeDeadlineCleaned = true;
    clearTimeout(routeDeadlineTimer);
    routeSignal.cleanup();
  };
  const isRouteAborted = () => routeSignal.signal.aborted;
  const isStreamCancelled = () => streamAbortController.signal.aborted;
  const retryableAbortResponse = (input: {
    error: string;
    errorCode: string;
    status: number;
  }) => NextResponse.json({
    error: input.error,
    errorCode: input.errorCode,
    retryable: true,
    retryAfterSeconds: AI_SUMMARY_RETRY_AFTER_SECONDS,
  }, { status: input.status });
  const abortResponse = () => {
    if (authenticatedUserId && !request.signal.aborted) recordOutcome({ error: "AI summary request timed out", errorCode: "PUBG_AI_ROUTE_TIMEOUT" });
    return request.signal.aborted
    ? retryableAbortResponse({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      status: 409,
    })
    : retryableAbortResponse({
      error: "AI summary request timed out",
      errorCode: "PUBG_AI_ROUTE_TIMEOUT",
      status: 504,
    });
  };
  let outcomeRecorded = false;
  let selectedModelName = "";
  let providerUsage: { inputTokens?: number; outputTokens?: number } = {};
  // 응답이 끊겨 다른 모델로 다시 생성한 경우, 끊긴 모델과 그 사용량을 결과 기록에 합친다.
  let truncationRetryFrom = "";
  let providerRetryFrom = "";
  let providerRetryError: unknown = null;
  let truncatedUsage: { inputTokens?: number; outputTokens?: number } = {};
  let providerUsageTask: Promise<void> | undefined;
  const recordOutcome = (outcome: {
    status?: "success" | "partial" | "cancelled";
    error?: unknown;
    errorCode?: string;
    errorMessage?: string;
    modelName?: string;
    // 계측 로그의 최종 결과 코드. 생략하면 status, 캐시 적중, errorCode 순으로 정한다.
    timingOutcome?: string;
    reasons?: readonly string[];
    actionDrops?: readonly string[];
  }) => {
    if (outcomeRecorded) return;
    outcomeRecorded = true;
    timing.emit({
      outcome: outcome.timingOutcome
        ?? (outcome.modelName === "gemini-cache" ? "cache_hit" : outcome.status ?? outcome.errorCode ?? "error"),
      reasons: outcome.reasons,
      actionDrops: outcome.actionDrops,
    });
    const context = {
      durationMs: Date.now() - startedAt, requestId, platform: requestedPlatform,
      errorCode: outcome.errorCode,
      errorMessage: outcome.errorMessage ?? (truncationRetryFrom ? `retried_after_truncation: ${truncationRetryFrom}` : undefined),
    };
    const promptTokens = () => (providerUsage.inputTokens ?? 0) + (truncatedUsage.inputTokens ?? 0);
    const completionTokens = () => (providerUsage.outputTokens ?? 0) + (truncatedUsage.outputTokens ?? 0);
    try {
      const task = (async () => {
        // Cancellation can precede the SDK's usage settlement. Bound the wait;
        // a provider that never reports usage must not keep after() alive forever.
        if (outcome.status === "cancelled" && providerUsageTask) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([providerUsageTask, new Promise<void>((resolve) => { timer = setTimeout(resolve, 1000); })]);
          } finally {
            clearTimeout(timer);
          }
        }
        return outcome.error !== undefined
          ? trackAiFailure(authenticatedUserId, "summary", outcome.error, {
            ...context, modelName: selectedModelName,
            promptTokens: promptTokens(), completionTokens: completionTokens(),
          })
          : trackAiUsage(authenticatedUserId, outcome.modelName || selectedModelName || "unknown",
            promptTokens(), completionTokens(), "summary", { ...context, status: outcome.status ?? "success" });
      })().catch(error => { console.error("[AI-SUMMARY] Outcome tracking failed:", error); });
      // Keep the insert alive after the streamed response ends, including failed generations.
      after(task);
    } catch (error) {
      console.error("[AI-SUMMARY] Outcome tracking failed:", error);
    }
  };
  let authenticatedUserId: string | undefined;
  let requestedPlatform = "steam";
  try {
    if (isRouteAborted()) return abortResponse();

    // 🔒 [보안] JWT 인증 가드 — 로그인된 사용자만 AI 요약 실행 허용 (Gemini API 비용 방어)
    const authStartedAt = Date.now();
    const auth = await awaitWithAbort(withAuthGuard(), routeSignal.signal);
    timing.stage("auth", Date.now() - authStartedAt);
    if (auth.error) return auth.error;
    if (isRouteAborted()) return abortResponse();
    const { supabaseAdmin: supabase } = auth;
    authenticatedUserId = auth.user?.id;

    const { matchIds, nickname, platform = "steam", force = false, summaryContractVersion } = await awaitWithAbort(request.json(), routeSignal.signal);
    if (isRouteAborted()) return abortResponse();
    requestedPlatform = String(platform || "steam");
    const lowerNickname = normalizeName(nickname);
    const cachePlatform = normalizePlatform(platform);

    if (!Array.isArray(matchIds) || matchIds.length === 0) {
      recordOutcome({ error: "No matches", errorCode: "invalid_input" });
      return NextResponse.json({ error: "No matches" }, { status: 400 });
    }
    if (!nickname) {
      recordOutcome({ error: "Missing nickname", errorCode: "invalid_input" });
      return NextResponse.json({ error: "Missing nickname" }, { status: 400 });
    }
    const privateGuardStartedAt = Date.now();
    const privateResponse = await blockPrivatePlayer(cachePlatform, nickname, undefined, { lookupUpstream: true });
    timing.stage("privateGuard", Date.now() - privateGuardStartedAt);
    if (privateResponse) return privateResponse;

    // [V45.3] 10개의 유효한 분석 데이터를 확보하기 위해 조회 범위를 25개로 확장 (이벤트/아케이드 필터링 대비)
    const targetMatchIds = matchIds
      .slice(0, 25)
      .map((id: unknown) => id === null || id === undefined ? "" : String(id).trim())
      .filter(Boolean);
    const normalizedTargetMatchIds = targetMatchIds
      .map((id: string) => normalizeMatchId(id))
      .filter((id): id is string => Boolean(id));
    const searchMatchIds = Array.from(new Set([...targetMatchIds, ...normalizedTargetMatchIds])).filter(Boolean);
    const requestedIndexByCanonicalId = new Map<string, number>();
    targetMatchIds.forEach((rawId: string, index: number) => {
      const canonicalId = normalizeMatchId(rawId);
      if (canonicalId && !requestedIndexByCanonicalId.has(canonicalId)) requestedIndexByCanonicalId.set(canonicalId, index);
    });

    let cachedMatches: any[] = [];
    let processedDependencyFailure: SummaryDependencyFailure | null = null;
    const processedStartedAt = Date.now();
    try {
      const processedResult = await awaitWithAbort(supabase.from("processed_match_telemetry")
        .select("match_id, player_id, platform, data")
        .in("match_id", searchMatchIds)
        .eq("platform", cachePlatform)
        .eq("player_id", lowerNickname)
        .abortSignal(routeSignal.signal)
        .limit(searchMatchIds.length || 1), routeSignal.signal);
      cachedMatches = processedResult.data || [];
      if (processedResult.error) {
        processedDependencyFailure = classifySummaryDependencyFailure(processedResult.error);
        console.warn("[AI-SUMMARY] Processed match lookup returned an error:", processedResult.error);
      }
    } catch (dbErr) {
      processedDependencyFailure = classifySummaryDependencyFailure(dbErr);
      console.warn("[AI-SUMMARY] Processed match lookup failed:", dbErr);
    }
    timing.stage("processedLookup", Date.now() - processedStartedAt);

    if (isRouteAborted()) return abortResponse();

    if (processedDependencyFailure) {
      return summaryDependencyResponse(processedDependencyFailure);
    }

    const cachedMap = new Map();
    const cachedResults: any[] = [];
    let staleMatchDetected = false;
    let calculationUpgradePending = false;
    const calculationPendingIds = new Set<string>();
    if (cachedMatches) {
      cachedMatches.forEach(m => {
        // Storage identity is authoritative. A row missing player/platform is
        // a cache miss even when the query predicates were expected to match;
        // never synthesize identity from request values at this boundary.
        const fullResult = getValidFullResultForMatch(m, {
          matchId: m?.match_id,
          playerId: lowerNickname,
          platform: cachePlatform,
          minResultVersion: 0,
        });
        if (fullResult) {
          const storageId = normalizeMatchId(m?.match_id);
          const embeddedId = normalizeMatchId(fullResult.matchId ?? fullResult.match_id ?? fullResult.id);
          if (storageId && embeddedId && storageId !== embeddedId) {
            console.warn(`[AI-SUMMARY] Ignored processed row with mismatched IDs: ${m?.match_id}/${embeddedId}`);
            return;
          }
          const pureId = storageId || embeddedId;
          if (!pureId) return;
          if (!hasCurrentResultVersion(fullResult)) {
            staleMatchDetected = true;
            if (fullResult.v === RESULT_VERSION && !hasSupportedCalculation(fullResult)) { calculationUpgradePending = true; calculationPendingIds.add(pureId); }
            console.warn(`[AI-SUMMARY] Ignored stale processed full result for ${pureId}`);
            return;
          }
          const rowData = m?.data && typeof m.data === "object"
            ? m.data as Record<string, unknown>
            : {};
          const directExclusionEvidence = mergeExclusionEvidence(
            pickDirectExclusionEvidence(m),
            pickDirectExclusionEvidence(rowData),
            pickDirectExclusionEvidence(fullResult),
          );
          const metadataEvidence = mergeEvidenceCollection(
            fullResult.metadataEvidence,
            rowData.metadataEvidence,
            directExclusionEvidence,
          );
          if (!hasCompatiblePopulationEvidence(fullResult)) {
            staleMatchDetected = true;
            console.warn(`[AI-SUMMARY] Ignored unmarked population evidence for ${pureId}`);
            return;
          }
          const fullMatchInfo = asRecord(fullResult.matchInfo);
          const rowMatchInfo = asRecord(rowData.matchInfo);
          const resultInfo = fullMatchInfo || {};
          const storageAttributes: Record<string, unknown> = {};
          // Some legacy processed rows expose match metadata in storage
          // columns rather than inside `data.fullResult`. Keep those values as
          // separate evidence so a conflicting AI/custom/event marker cannot
          // be hidden by a canonical-looking fallback field.
          for (const key of [
            "matchType",
            "match_type",
            "gameMode",
            "game_mode",
            "mapName",
            "map_name",
            "isCustomMatch",
            "is_custom_match",
            "isEventMode",
            "is_event_mode",
            "isCustomGame",
            "is_custom_game",
          ]) {
            if (m?.[key] !== undefined && m?.[key] !== null) storageAttributes[key] = m[key];
          }
          const fullAttributes = asRecord(fullResult.attributes);
          const rowAttributes = asRecord(rowData.attributes);
          const mergedAttributes = mergeExclusionEvidence(
            storageAttributes,
            rowAttributes,
            fullAttributes,
          );
          const normalizedData: Record<string, unknown> = {
            ...fullResult,
            matchId: pureId,
            __selectionRawId: m?.match_id || fullResult.matchId || pureId,
            createdAt: fullResult.createdAt || resultInfo.date || m.created_at || m.updated_at || rowData.createdAt || rowData.created_at,
            matchType: fullResult.matchType || resultInfo.matchType || m.match_type || rowData.matchType || rowData.match_type,
            gameMode: fullResult.gameMode || resultInfo.mode || m.game_mode || rowData.gameMode || rowData.game_mode,
            mapName: fullResult.mapName || resultInfo.mapId || resultInfo.map || m.map_name || rowData.mapName || rowData.map_name,
            ...(mergedAttributes && Object.keys(mergedAttributes).length > 0 ? { attributes: mergedAttributes } : {}),
            // Keep direct row/data exclusion flags as separate eligibility evidence. Do
            // not spread rowData here: fullResult is the validated authority
            // for identity, stats, and canonical payload fields.
            ...(metadataEvidence !== undefined ? { metadataEvidence } : {}),
          };
          // Processed rows from older ingestion versions can keep metadata
          // beside `fullResult`. Merge only the evidence fields required by
          // the shared eligibility boundary; never let row metadata replace
          // the validated canonical identity or statistics.
          const fullMatchAttributes = asRecord(fullResult.matchAttributes);
          const rowMatchAttributes = asRecord(rowData.matchAttributes);
          if (fullMatchAttributes || rowMatchAttributes) {
            normalizedData.matchAttributes = mergeExclusionEvidence(rowMatchAttributes, fullMatchAttributes);
          }
          if (fullMatchInfo || rowMatchInfo) {
            normalizedData.matchInfo = { ...(rowMatchInfo || {}), ...(fullMatchInfo || {}) };
            // A shallow object cannot represent two conflicting `mode` values;
            // retain every layer for the pure evaluator instead of allowing a
            // canonical-looking secondary alias to erase custom/event evidence.
            normalizedData.matchInfoEvidence = [
              ...(rowMatchInfo ? [rowMatchInfo] : []),
              ...(fullMatchInfo ? [fullMatchInfo] : []),
            ];
          }
          const fullTelemetryFlags = asRecord(fullResult.telemetryFlags);
          const rowTelemetryFlags = asRecord(rowData.telemetryFlags);
          if (fullTelemetryFlags || rowTelemetryFlags) {
            normalizedData.telemetryFlags = mergeExclusionEvidence(rowTelemetryFlags, fullTelemetryFlags);
          }
          const mergedTelemetry = mergeEvidenceCollection(
            fullResult.telemetry,
            fullResult.telemetryEvents,
            rowData.telemetry,
            rowData.telemetryEvents,
          );
          if (mergedTelemetry !== undefined) {
            normalizedData.telemetry = mergedTelemetry;
          }
          cachedResults.push(normalizedData);
          cachedMap.set(pureId, normalizedData);
        } else {
          console.warn(`[AI-SUMMARY] Ignored mismatched processed cache row: ${m?.match_id}/${cachePlatform}/${lowerNickname}`);
        }
      });
    }

    const firstRequestedIdByCanonicalId = new Map<string, string>();
    targetMatchIds.forEach((id: string) => {
      const canonicalId = normalizeMatchId(id);
      if (canonicalId && !firstRequestedIdByCanonicalId.has(canonicalId)) {
        firstRequestedIdByCanonicalId.set(canonicalId, id);
      }
    });
    const missingMatchIds = Array.from(firstRequestedIdByCanonicalId.entries())
      .filter(([canonicalId]) => !cachedMap.has(canonicalId) && !calculationPendingIds.has(canonicalId))
      .map(([canonicalId]) => canonicalId);
    const newResultsMap = new Map();
    const fallbackStats = { calls: 0, ok: 0 };
    let fallbackTimedOut = false;
    let fallbackFetchTimedOut = false;
    let expiredFallbackDetected = false;
    let expiredFallbackPlayedAt: string | null = null;
    const firstValue = (...values: unknown[]): unknown => values.find((value) => value !== undefined && value !== null && value !== "");
    const isExpiredMatch = (match: any) => getMatchDetailRetention(
      firstValue(match.createdAt, match.created_at, match.date, match.matchInfo?.date),
    ).status === "expired";
    const countEligibleCanonicalMatches = () => {
      const candidates: RecentMatchCandidate<any>[] = [...cachedResults, ...newResultsMap.values()]
        .filter((match: any) => !isExpiredMatch(match))
        .map((match: any, sourceIndex: number) => {
          const rawId = firstValue(match.__selectionRawId, match.matchId, match.match_id, match.id);
          const canonicalId = normalizeMatchId(rawId);
          return {
            id: typeof rawId === "string" ? rawId : canonicalId,
            createdAt: firstValue(match.createdAt, match.created_at, match.date, match.matchInfo?.date)?.toString() || null,
            matchType: firstValue(match.matchType, match.match_type, match.matchInfo?.matchType)?.toString() || null,
            gameMode: firstValue(match.gameMode, match.game_mode, match.mode, match.matchInfo?.mode)?.toString() || null,
            mapName: firstValue(match.mapName, match.map_name, match.map, match.matchInfo?.mapId, match.matchInfo?.map)?.toString() || null,
            sourceIndex,
            value: match,
          };
        })
        .filter((candidate): candidate is RecentMatchCandidate<any> => Boolean(candidate.id));
      return selectRecentMatches(
        candidates.filter((candidate) => isAiSummaryEligibleMatch(candidate.value)),
        { limit: 10 },
      ).selected.length;
    };

    // The request order is the caller's latest-candidate window.  A complete
    // set of older cached rows must not suppress hydration of a missing ID in
    // that window: without the canonical payload we cannot know whether the
    // requested match belongs in the latest ten or carries a newer timestamp.
    const requestedLatestWindowIds = new Set(
      targetMatchIds
        .slice(0, 10)
        .map((id: string) => normalizeMatchId(id))
        .filter((id): id is string => Boolean(id)),
    );
    const missingRequestedWindow = missingMatchIds.some((id) => requestedLatestWindowIds.has(id));

    if (missingMatchIds.length > 0 && (countEligibleCanonicalMatches() < 10 || missingRequestedWindow)) {
      const internalMatchApi = internalMatchApiTarget();
      const fallbackDeadlineController = new AbortController();
      const fallbackStopController = new AbortController();
      const fallbackStartedAt = Date.now();
      const fallbackBudgetMs = Math.min(
        AI_SUMMARY_FALLBACK_TOTAL_TIMEOUT_MS,
        Math.max(0, routeDeadlineAt - fallbackStartedAt),
      );
      const fallbackDeadlineTimer = setTimeout(
        () => fallbackDeadlineController.abort(),
        fallbackBudgetMs,
      );
      const fallbackSignal = composeAbortSignals([
        routeSignal.signal,
        fallbackDeadlineController.signal,
        fallbackStopController.signal,
      ]);
      const fallbackDeadlineAt = fallbackStartedAt + fallbackBudgetMs;

      const runFallbackFetch = async (id: string): Promise<void> => {
        const remainingMs = fallbackDeadlineAt - Date.now();
        if (remainingMs <= 0 || fallbackSignal.signal.aborted) return;

        fallbackStats.calls += 1;
        const fetchTimeoutController = new AbortController();
        const fetchTimeout = setTimeout(
          () => fetchTimeoutController.abort(),
          Math.min(AI_SUMMARY_FALLBACK_FETCH_TIMEOUT_MS, remainingMs),
        );
        const requestSignal = composeAbortSignals([
          fallbackSignal.signal,
          fetchTimeoutController.signal,
        ]);
        const abortPromise = createAbortPromise(requestSignal.signal);
        try {
          const fetchPromise = (async () => {
            const res = await fetch(
              `${internalMatchApi.origin}/api/pubg/match?matchId=${encodeURIComponent(id)}&nickname=${encodeURIComponent(String(nickname))}&platform=${encodeURIComponent(String(platform))}`,
              {
                cache: 'no-store',
                signal: requestSignal.signal,
                ...(internalMatchApi.headers ? { headers: internalMatchApi.headers } : {}),
              },
            );
            if (!res.ok) {
              if (res.status === 410) {
                const failure = await res.json().catch(() => null);
                if (failure?.errorCode === "PUBG_MATCH_DETAIL_EXPIRED") {
                  expiredFallbackDetected = true;
                  const expiresAtMs = typeof failure.expiresAt === "string" ? Date.parse(failure.expiresAt) : NaN;
                  const playedAt = new Date(expiresAtMs - MATCH_DETAIL_RETENTION_DAYS * 86_400_000);
                  expiredFallbackPlayedAt = Number.isFinite(expiresAtMs) && Number.isFinite(playedAt.getTime())
                    ? playedAt.toISOString()
                    : null;
                }
              }
              if (res.status === 409) {
                const failure = await res.json().catch(() => null);
                const canonicalId = normalizeMatchId(id);
                if (canonicalId && failure?.errorCode === "PUBG_CALCULATION_UPGRADE_REQUIRED") {
                  calculationUpgradePending = true;
                  calculationPendingIds.add(canonicalId);
                }
              }
              return null;
            }
            return await res.json();
          })();
          const data = await Promise.race([fetchPromise, abortPromise.promise]);
          if (requestSignal.signal.aborted || !data) return;

          const fallbackValue = data?.data?.fullResult || data?.fullResult || data;
          const requestedCanonicalId = normalizeMatchId(id);
          const returnedCanonicalId = normalizeMatchId(
            fallbackValue?.matchId
              ?? fallbackValue?.match_id
              ?? fallbackValue?.id
              ?? data?.matchId
              ?? data?.match_id
              ?? data?.id,
          );
          if (!requestedCanonicalId || !returnedCanonicalId || returnedCanonicalId !== requestedCanonicalId) {
            console.warn(`[AI-SUMMARY] Ignored fallback with mismatched ID: requested=${requestedCanonicalId}, returned=${returnedCanonicalId}`);
            return;
          }
          if (fallbackValue?.analysisAvailability === "basic_only"
            && fallbackValue?.analysisUnavailableReason === "calculation_upgrade_required"
            && isFullResultForPlayerPlatform(fallbackValue, lowerNickname, cachePlatform)) {
            calculationUpgradePending = true;
            calculationPendingIds.add(requestedCanonicalId);
            return;
          }
          const validatedFallback = getValidFullResultForMatch({
            match_id: requestedCanonicalId,
            player_id: lowerNickname,
            platform: cachePlatform,
            data: { fullResult: fallbackValue },
          }, {
            matchId: requestedCanonicalId,
            playerId: lowerNickname,
            platform: cachePlatform,
            minResultVersion: 0,
          });
          const normalizedData = validatedFallback
            ? { ...validatedFallback, __selectionRawId: id }
            : null;
          if (!normalizedData || !isFullResultForPlayerPlatform(normalizedData, lowerNickname, cachePlatform)) {
            console.warn(`[AI-SUMMARY] Ignored invalid fallback full result for ${requestedCanonicalId}`);
            return;
          }
          if (!hasCurrentResultVersion(normalizedData)) {
            staleMatchDetected = true;
            if (validatedFallback?.v === RESULT_VERSION && !hasSupportedCalculation(normalizedData)) {
              calculationUpgradePending = true;
              calculationPendingIds.add(requestedCanonicalId);
            }
            console.warn(`[AI-SUMMARY] Ignored stale fallback full result for ${requestedCanonicalId}`);
            return;
          }
          if (!hasCompatiblePopulationEvidence(normalizedData)) {
            staleMatchDetected = true;
            console.warn(`[AI-SUMMARY] Ignored unmarked fallback population evidence for ${requestedCanonicalId}`);
            return;
          }
          if (requestSignal.signal.aborted) return;
          newResultsMap.set(requestedCanonicalId, normalizedData);
          fallbackStats.ok += 1;
        } catch (e) {
          if (fetchTimeoutController.signal.aborted) fallbackFetchTimedOut = true;
          if (!(e instanceof Error && e.name === "AbortError")) {
            console.error(`[AI-SUMMARY] Match fetch failed for ${id}:`, e);
          }
        } finally {
          clearTimeout(fetchTimeout);
          abortPromise.cleanup();
          requestSignal.cleanup();
        }
      };

      try {
        const requiredMissingIds = new Set(
          missingMatchIds.filter((id) => requestedLatestWindowIds.has(id)),
        );
        for (
          let i = 0;
          i < missingMatchIds.length && !fallbackSignal.signal.aborted;
          i += AI_SUMMARY_FALLBACK_CONCURRENCY
        ) {
          // A complete older cache must not suppress hydration of any missing
          // requested-window ID. Probe every required ID before allowing the
          // normal ten-match stop condition to bound optional older work.
          const pendingRequiredIds = missingMatchIds
            .slice(i)
            .some((id) => requiredMissingIds.has(id));
          if (countEligibleCanonicalMatches() >= 10 && !pendingRequiredIds) break;
          if (fallbackDeadlineAt - Date.now() <= 0) {
            fallbackDeadlineController.abort();
            break;
          }
          const batch = missingMatchIds.slice(i, i + AI_SUMMARY_FALLBACK_CONCURRENCY);
          await Promise.all(batch.map((id: string) => runFallbackFetch(id)));
        }
      } finally {
        fallbackTimedOut = fallbackDeadlineController.signal.aborted
          || routeDeadlineController.signal.aborted
          || request.signal.aborted;
        clearTimeout(fallbackDeadlineTimer);
        fallbackSignal.cleanup();
      }
      timing.setStage("canonicalFallback", {
        ms: Date.now() - fallbackStartedAt,
        calls: fallbackStats.calls,
        ok: fallbackStats.ok,
      });
    }

    // Parent cancellation and the route deadline are terminal even when a
    // partial canonical population is already usable. Never proceed into
    // benchmark reads, Gemini, or cache persistence after either signal.
    if (request.signal.aborted) {
      return retryableAbortResponse({
        error: "canonical match analysis is not ready",
        errorCode: "PUBG_AI_CANONICAL_NOT_READY",
        status: 409,
      });
    }
    if (routeDeadlineController.signal.aborted) return abortResponse();

    if (isRouteAborted()) return abortResponse();
    const allMatches = [...cachedResults, ...newResultsMap.values()];
    const expiredMatches = allMatches.filter(isExpiredMatch);
    if (allMatches.length > 0 && expiredMatches.length === allMatches.length) {
      const playedAt = firstValue(expiredMatches[0]?.createdAt, expiredMatches[0]?.created_at,
        expiredMatches[0]?.date, expiredMatches[0]?.matchInfo?.date);
      return expiredMatchDetailResponse(playedAt);
    }
    if (allMatches.length === 0 && expiredFallbackDetected) {
      return expiredMatchDetailResponse(expiredFallbackPlayedAt);
    }
    const rawMatches = allMatches.filter((match: any) => !isExpiredMatch(match));

    // AI/bot rows remain available to detail/replay and are never rejected at
    // ingest. This narrower summary boundary keeps latest10/best5 and their
    // benchmark prompt population human battle-royale only.
    const selectionCandidates: RecentMatchCandidate<any>[] = rawMatches
      .filter((match: any) => isAiSummaryEligibleMatch(match))
      .map((match: any, rawSourceIndex: number) => {
      const rawId = firstValue(match.__selectionRawId, match.matchId, match.match_id, match.id);
      const canonicalId = normalizeMatchId(rawId);
      const requestedIndex = canonicalId ? requestedIndexByCanonicalId.get(canonicalId) : undefined;
      const matchValue = { ...match };
      delete matchValue.__selectionRawId;
      return {
        id: typeof rawId === "string" ? rawId : canonicalId,
        createdAt: firstValue(match.createdAt, match.created_at, match.date, match.matchInfo?.date)?.toString() || null,
        matchType: firstValue(match.matchType, match.match_type, match.matchInfo?.matchType)?.toString() || null,
        gameMode: firstValue(match.gameMode, match.game_mode, match.mode, match.matchInfo?.mode)?.toString() || null,
        mapName: firstValue(match.mapName, match.map_name, match.map, match.matchInfo?.mapId, match.matchInfo?.map)?.toString() || null,
        sourceIndex: requestedIndex === undefined ? rawSourceIndex : requestedIndex,
        value: canonicalId ? { ...matchValue, matchId: canonicalId } : matchValue,
      };
      }).filter((candidate): candidate is RecentMatchCandidate<any> => Boolean(candidate.id));

    const selection = selectRecentMatches(selectionCandidates, {
      limit: 10,
      selectionVersion: RECENT_MATCH_SELECTION_VERSION,
    });

    // A stale canonical row is different from a genuine metadata-only miss:
    // callers must retry after the canonical match analysis reaches the
    // current result version, and no stale payload may reach Gemini. Perform
    // this check after filtering so a stale row plus only excluded current
    // rows cannot silently fall through to a metadata-only response.
    const hasUsableCanonicalSelection = selection.selected.some(({ value }) => (
      isFullResultForPlayerPlatform(value, lowerNickname, cachePlatform)
      && hasCurrentResultVersion(value)
    ));
    if (isRouteAborted()) return abortResponse();
    if (calculationUpgradePending && !hasUsableCanonicalSelection) {
      return NextResponse.json({ error: "새 계산 기준으로 다시 계산이 필요합니다. 기본 전적은 계속 이용할 수 있습니다.", errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED", retryable: false }, { status: 409 });
    }
    if ((staleMatchDetected || fallbackTimedOut || fallbackFetchTimedOut || request.signal.aborted) && !hasUsableCanonicalSelection) {
      return NextResponse.json({
        error: "canonical match analysis is not ready",
        errorCode: "PUBG_AI_CANONICAL_NOT_READY",
        retryable: true,
      }, { status: 409 });
    }

    // A score-aware cache identity cannot be reconstructed from request IDs
    // when the processed table and match endpoint are both unavailable. Do
    // not turn these IDs into score=0 placeholders: that would either miss a
    // valid cache or, if a legacy/partial hash happened to match, return a
    // summary for an unverified best-five population. The existing cache row
    // stores only its hash/result, so there is no safe alias lookup here.
    const metadataOnlySelection = selectionCandidates.length === 0
      && cachedResults.length === 0
      && newResultsMap.size === 0;
    if (metadataOnlySelection) {
      console.warn("[AI-SUMMARY] Match data unavailable; refusing metadata-only cache lookup because best-five score identity cannot be verified");
      if (missingMatchIds.length > 0) {
        return NextResponse.json({
          error: "canonical match analysis is not ready",
          errorCode: "PUBG_AI_CANONICAL_NOT_READY",
          retryable: true,
        }, { status: 409 });
      }
      return NextResponse.json({ error: "유효한 전술 분석 데이터가 없습니다. (매치 데이터를 불러오지 못했습니다.)" }, { status: 400 });
    }

    // `selection.selected` is the canonical latest-valid population. Keep it
    // intact for latest-match/mastery/trend/map/basic metrics, then derive the
    // AI/benchmark population from that set only through the shared pure
    // selector so score ties remain deterministic across all callers.
    const bestMatchCandidates = selectBestMatches(selection.selected);
    const selectedMatches = selection.selected.map(({ value }) => value);
    const bestMatches = bestMatchCandidates.map(({ value }) => value);
    const selectedFullResults = selectedMatches.filter((match: any) => (
      isFullResultForPlayerPlatform(match, lowerNickname, cachePlatform)
      && hasCurrentResultVersion(match)
    ));
    const selectionKey = buildMatchSelectionKey(
      selection.selected.map(({ id }) => id),
      selection.selectionVersion,
    );
    const bestSelectionKey = buildBestMatchSelectionKey(bestMatchCandidates);
    const latestScoreSelectionKey = buildMatchScoreSelectionKey(selection.selected);

    if (selectedMatches.length === 0) {
      return NextResponse.json({ error: "유효한 전술 분석 데이터가 없습니다. (이벤트/아케이드 모드 제외)" }, { status: 400 });
    }

    if (selectedFullResults.length === 0) {
      return NextResponse.json({ error: "유효한 전술 분석 데이터가 없습니다. (매치 결과가 없습니다.)" }, { status: 400 });
    }

    // Keep the two populations explicit: AI/upper-tier comparisons consume
    // only the deterministic best five, while mastery and latest-match/basic
    // visual context continue to aggregate the complete latest-valid ten.
    const summaryStats = aggregateMatches(bestMatches);
    const masteryStats = aggregateMatches(selectedMatches);

    const {
      latestMatchTime, avgBackupLatency, avgMeasuredReactionLatency, userInitiativeRate, avgPressureIndex,
      totalReversalAttempts, totalReversalWins, avgDuelWinRate, totalDuelWins, totalDuelLosses,
      avgDamageImpact, topBadges, goldenTimeAvg, killContribFinal, avgDeathPhase,
      totalTeammateKnocks, totalSuppCount, totalTradeKills, totalRevCount,
      totalBaitCount,
      isolationCountFinal, combatIsolationCountFinal, deathIsolationCountFinal,
      minDistCountFinal, heightDiffCountFinal, teammateCountFinal,
      totalIsolationIndexFinal, totalCombatIso, totalDeathIso, totalMinDist, totalHeightDiff,
      totalCrossfireCount, totalTeammateCountFinal,
      rankedCount, normalCount,
      totalInitiativeAttempts, totalInitiativeSuccess, totalSmokeRescues
    } = masteryStats;

    const groups: Record<string, any[]> = { solo: [], duo: [], squad: [], 'solo-duo': [], 'solo-squad': [] };
    bestMatches.forEach((m: any) => {
      if (!m.matchId && m.id) m.matchId = m.id;
      if (!m.matchId && m.match_id) m.matchId = m.match_id;

      const gm = normalizedMatchMode(m) || "squad";
      if (gm === 'solo-squad') groups['solo-squad'].push(m);
      else if (gm === 'solo-duo') groups['solo-duo'].push(m);
      else if (gm.includes('solo')) groups.solo.push(m);
      else if (gm.includes('duo')) groups.duo.push(m);
      else groups.squad.push(m);
    });
    const mainModeName = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length)[0];
    const mainModeCount = groups[mainModeName].length;
    // Best-match analysis has a hard ceiling of five games. Keep confidence
    // thresholds meaningful for that population instead of retaining the old
    // latest-ten `>= 7` threshold that could never be reached.
    const tierConfidence = mainModeCount >= 5 ? '높음' : mainModeCount >= 3 ? '보통' : '낮음 (데이터 부족)';
    // The AI persona follows the same best-match population as the benchmark
    // and role analysis; mastery/basic visual metrics and mode counts remain
    // all latest-valid ten.
    const isCompetitiveFocus = summaryStats.rankedCount >= summaryStats.normalCount;
    const isSoloSquadFocus = mainModeName.includes('solo-squad') || mainModeName.includes('solo-duo');

    const mapGroups: Record<string, any[]> = {};
    selectedMatches.forEach((m: any) => {
      const mapKey = m.mapName || 'Unknown';
      if (!mapGroups[mapKey]) mapGroups[mapKey] = [];
      mapGroups[mapKey].push(m);
    });
    const mapStatsList = Object.entries(mapGroups)
      .filter(([, matches]) => matches.length >= 2)
      .map(([mapName, matches]) => {
        const s = aggregateMatches(matches);
        return {
          mapName,
          displayName: MAP_NAMES[mapName] || mapName,
          matchCount: matches.length,
          avgDamage: Number.isFinite(s.avgDamage) ? Math.round(s.avgDamage) : 0,
          avgKills: Number.isFinite(s.avgKills) ? Number(s.avgKills.toFixed(1)) : 0,
          avgDeathPhase: s.avgDeathPhase === null
            ? null
            : Number.isFinite(s.avgDeathPhase) ? Number(s.avgDeathPhase.toFixed(1)) : null,
        };
      })
      .sort((a, b) => b.avgDamage - a.avgDamage);
    const mapStatsResult = mapStatsList.length >= 2 ? {
      list: mapStatsList,
      bestMap: mapStatsList[0],
      worstMap: mapStatsList[mapStatsList.length - 1],
    } : null;

    const benchmarkPromptProvenance = formatBenchmarkProvenance();
    const promptLines = [
      `당신들은 PUBG [${isSoloSquadFocus ? '극한의 솔로 챌린저' : (isCompetitiveFocus ? '프로급 경쟁전' : '일반전 전술')}] 분석 데스크의 전문 코치입니다. 전달받은 경기 데이터와 '${benchmarkPromptProvenance}'을 바탕으로 두 관점의 코칭을 제공하십시오.`,
      isSoloSquadFocus
        ? "1. KIND COACH: 혼자 다수를 상대하는 모드의 특성을 고려해, 기록에서 확인되는 강점과 유지할 행동을 따뜻하게 설명하십시오. 측정되지 않은 의도나 역할을 만들어 옹호하지 마십시오."
        : "1. KIND COACH: 기록에서 확인되는 강점과 유지할 행동을 따뜻하게 설명하십시오. 부족한 지표를 임의의 팀 역할로 정당화하지 말고, 근거가 부족하면 판단 범위를 밝혀 주십시오.",
      isSoloSquadFocus
        ? "2. SPICY BOMBER: 혼자 다수를 상대하는 모드에서 기록으로 확인되는 보완점과 다음 경기의 행동 한 가지를 직설적으로 제안하십시오. 확인되지 않은 진입 상황이나 실력 부족을 단정하지 마십시오."
        : `2. SPICY BOMBER: 유저의 지표가 ${benchmarkPromptProvenance}보다 부족한 지표가 확인되면 보완할 행동을 직설적으로 제안하십시오. ${isCompetitiveFocus ? '[경쟁전 룰셋]을 고려해 보완 우선순위를 분명히 제시하십시오.' : '[일반전] 데이터임을 감안해도 개선해야 할 지표를 분명히 제시하십시오.'} 수치 격차를 강하게 말하되 팀원 의도, 팀원 수준, 유저의 심리나 오만은 단정하지 마십시오.`,
      `- [STRICT KOREAN] 모든 응답에서 'DUO', 'SQUAD', 'SOLO', 'Benchmark'와 같은 영문 용어를 절대 사용하지 마십시오. 코치 의견에는 '듀오', '스쿼드', '솔로', '비교 평균'처럼 짧은 한글 표현을 사용하십시오. 입력의 상세 비교 조건은 본문에 복사하지 마십시오.`,
      "- [INTELLIGENT ANALYSIS] 비교 평균보다 높은 성과는 두 코치 모두 인정하십시오. 매운맛 의견도 억지로 단점을 만들지 말고, 확인되는 보완점이 있으면 다음 행동을 제안하십시오.",
      "- [ZERO HALLUCINATION] 숫자를 인용할 때는 제공된 지표·수치·분모를 그대로 사용하고 추정하지 마십시오. 코치 의견은 숫자 나열보다 그 의미를 설명하고, 상세 수치는 근거 행에서 보여주십시오.",
      "- [READABLE COACHING] kindOpinion/spicyOpinion/reason/evaluation은 각각 짧고 완결된 한국어 1~2문장으로 작성하세요. 코치는 관측된 특징과 다음 행동을 말하며, 근거 표를 읽어 주듯 반복하지 마세요. '모드·매치 유형·티어 기준 BGMS 표본 평균', '[모드 duo · 매치 유형 competitive · 티어 B]', '해당 지표 n=36', 'player-match', ID 및 내부 메타데이터를 의견에 출력하지 마세요. 상세 조건·표본 수는 서버 근거 영역에서 제공합니다. 평균과 값이 같으면 부족하다고 단정하지 마세요.",
      "- [UTILITY LOGIC] 연막 사용, 피해형 투척, 구출 연막 시도, 아군 기절 대비 연막 구출률은 서로 다른 기록입니다. 연막 사용만으로 생존·엄폐 목적이나 구출 성공을 단정하지 마세요. 피해형과 비피해형의 차이가 작으면 '대부분', '공격형 시도는 적다' 같은 판단을 하지 마세요. 종류별 횟수로 관측된 구성을 설명하고, 구출 성공이 없더라도 구출 시도까지 없었다고 말하지 마세요. 피해형이 아닌 투척을 적중 실패로 계산하지 마세요.",
      `- [BENCHMARK COMPARISON GUARD] debateIssues의 userStats/benchmarkStats에는 실제로 제공된 ${benchmarkPromptProvenance}가 존재하는 지표만 대조하십시오. 비교 표본이 없거나 개별 지표가 NULL이면 해당 benchmarkStats 행과 비교 문장을 생략하고 값을 추정하지 마십시오. 'Benchmark N/A'나 'N/A'를 출력하는 것을 엄격히 금지합니다. 연막 지표는 분모가 같은 '아군 기절 대비 연막 구출률'과 '${benchmarkPromptProvenance} 기회 대비 평균 연막 구출률'만 1:1 대칭으로 구성하고, '연막 구출률'·'내 연막 구출 성공률'·'내 구출 연막 성공률'처럼 시도 횟수 분모인 라벨은 벤치마크와 비교하지 마십시오. 그 밖에는 1:1 승률, 반격 소요 시간, 백업 속도 등 실제 평균이 명시된 지표만 대조하십시오.`,
      "- [BACKUP OUTCOME LOGIC] 백업 속도는 아군 기절 후 복수 처치까지의 시간입니다. 시간 단독으로 '느린 백업'을 단정하지 말고, 소생·합류·복구에 걸린 시간으로 해석하거나 복구 시간 단축을 지시하지 마십시오.",
      "- [MATCH IMPACT LOGIC] 매치 임팩트가 '하드캐리' 또는 '레전드'인 경기는 단일 경기 하이라이트 성과로 인정하십시오. 낮은 세부 지표를 지적하더라도 판 전체를 실패로 단정하지 말고, 강한 성과와 보완점을 분리하십시오.",
      "- [WIN CONTRIBUTION LOGIC] 1등 자체는 생존 결과입니다. '1등 보너스'라고 표현하지 말고, 화력 캐리/복구 기여/결정적 마무리/승리 기여 근거처럼 행동 기반 근거만 사용하십시오.",
      "- [LOW ISOLATION LOGIC] 고립 지수가 2.0 미만이면 양호한 대열 유지로 해석하십시오. 이 경우 '너무 멀리', '독단적인 플레이', '고립될 위험', '고립 위험이 높다' 같은 표현은 부정문에서도 쓰지 마십시오.",
      "- [TEAM INTENT GUARD] 높은 딜량 비중은 관측된 피해량 분포로만 설명하고 교전 선제성이나 팀원의 행동으로 해석하지 마십시오. 데이터에 명시된 미끼/방치/소생 실패 근거가 없으면 '팀원을 방패', '팀원을 들러리', '팀원을 방치', '혼자 다 해먹', '미끼' 같은 의도 단정 표현을 쓰지 마십시오.",
      "- [TEAM DISMISSAL GUARD] 팀원을 낮춰 부르는 표현은 금지입니다. '팀 지원 지표가 바닥', '나머지 팀원들의 화력 지원이 전무', '팀 전체가 휘청', '존재감이 희미' 대신 '팀 지원 지표 보완', '화력 분담 보완', '교전 기여를 더 선명하게 만들 필요'라고 표현하십시오.",
      "- [OUTPUT SELF CHECK] JSON을 작성한 뒤 signatureSub/finalVerdict/debateIssues/actionItems에 '혼자서 모든 것을 해결', '팀원들의 지원이 부족하다는 방증', '혼자 다 해먹', '팀 민폐', '오만' 같은 표현이 있으면 응답하기 전에 해당 의도 단정을 삭제하고 이 응답에 제공된 주제·지표의 관측 사실로만 다시 쓰십시오. 화력 자료가 없으면 화력이나 교전 주도 평가를 새로 만들지 마십시오.",
      "- [DATA COMPARISON] 수치 대조는 서버 근거 표에서 보여줍니다. 의견에는 숫자 쌍이나 슬래시 비교를 쓰지 마십시오. 비교를 해석할 때는 실제로 제공된 단일 지표 이름과 관계를 명시하십시오. 실제 값이 그 관계를 뒷받침할 때만 '평균 화력은 비교 평균보다 높습니다.', '복수 성공률은 비교 평균보다 낮습니다.', '백업 속도는 비교 평균보다 빠릅니다.', '복수 성공률은 비교 평균과 같습니다.'처럼 한 문장으로 쓰십시오. 나머지 문장은 유지하거나 바꿀 행동을 설명하고 같은 비교를 반복하지 마십시오. 비교 표본이 없으면 유저 기록을 바탕으로 코칭만 제시하십시오.",
      "- debateIssues는 반드시 3개를 작성하고, 각 issue의 userStats/benchmarkStats는 항목명(label)과 값의 단위(%, 회, m 등)가 완벽히 대칭되어야 합니다.",
      "반드시 아래 구조의 JSON 객체로만 응답하세요.",
      "{",
      '  "signature": "칭호", "signatureSub": "이유",',
      '  "finalVerdict": "전술적 정체성과 취약점을 포함한 종합 판정 (2~3문장)",',
      '  "debateIssues": [',
      '    {',
      '      "topic": "주제",',
      '      "question": "질문",',
      '      "spicyOpinion": "매운맛 의견",',
      '      "kindOpinion": "순한맛 의견",',
      '      "winner": "승자 (\"spicy\", \"kind\", \"draw\" 또는 JSON null; 장단점이 함께 확인되면 draw, 판단 근거 부족이면 null)",',
      '      "reason": "근거",',
      '      "evaluation": "종합 평가",',
      '      "userStats": [ { "label": "항목", "value": "값" } ],',
      '      "benchmarkStats": [ { "label": "항목", "value": "값" } ]',
      '    }',
      '  ],',
      '  "actionItems": [ { "icon": "🎯", "title": "목표", "desc": "구체적인 실천 팁" } ]',
      "}"
    ];

    function getGoldenTimePattern(g: any): string {
      if (!g) return "데이터 부족";
      if (g.early > g.mid1 && g.early > g.mid2) return "핫드랍형 (초반 집중)";
      if (g.late > g.early && g.late > g.mid1) return "생존형 (후반 집중)";
      if (g.mid1 + g.mid2 > g.early + g.late) return "중반 교전형";
      return "균형형";
    }

    function selectDebateTopics(stats: any, bench: any): string[] {
      return selectSummaryDebateTopics(stats, bench, {
        userTradeRate: stats ? calculateBoundedRate(stats.totalTradeKills, stats.totalTeammateKnocks) : null,
      });
    }

    let userPrompt = `- 분석 대상: 최근 유효 ${masteryStats.mLen}경기 (랭크 매치: ${masteryStats.rankedCount}판 포함)\n`;
    userPrompt += `- 비교/AI 토론 기준: 최근 유효 ${masteryStats.mLen}경기 중 benchmark.score 내림차순 상위 ${summaryStats.mLen}경기 (동점은 최신 날짜·원본 순서·ID 순)\n`;
    userPrompt += `- 분석 기준: 유저의 최고 기량(Peak Performance)을 바탕으로 잠재력 및 보완점 분석\n`;
    userPrompt += `- 주력 모드: ${mainModeName.toUpperCase()} (신뢰도: ${tierConfidence}, 기반: 상위 ${summaryStats.mLen}판)\n`;
    const impactHighlights = bestMatches
      .filter((match: any) => match.benchmark?.impactScore)
      .slice(0, 3);
    if (impactHighlights.length > 0) {
      userPrompt += `\n### [매치 임팩트 하이라이트]\n`;
      impactHighlights.forEach((match: any, index: number) => {
        const impactReasons = Array.isArray(match.benchmark?.impactReasons) && match.benchmark.impactReasons.length > 0
          ? match.benchmark.impactReasons.slice(0, 3).join(", ")
          : "근거 없음";
        const normalizedScore = normalizeBenchmarkScore(match.benchmark?.score);
        userPrompt += `- ${index + 1}. 전술 안정도 ${normalizedScore}/100, 매치 임팩트 ${match.benchmark.impactScore} (${match.benchmark.impactGrade || "NORMAL"}), 근거: ${impactReasons}\n`;
      });
    }

    // [V58.4] 차량 전투 종합 성과 공급
    const totalVehicleKnocks = (summaryStats.totalLeadShotKnocks || 0) + (summaryStats.totalRidingShotKnocks || 0) + (summaryStats.totalRoadKnocks || 0);
    const totalVehicleKills = (summaryStats.totalLeadShotKills || 0) + (summaryStats.totalRidingShotKills || 0) + (summaryStats.totalRoadKills || 0);
    if (totalVehicleKnocks > 0 || totalVehicleKills > 0) {
      userPrompt += `\n### [차량 전투 성과 (V58.4)] (고정밀 드라이브바이/무빙타겟 헌팅 및 로드킬)\n`;
      userPrompt += `- 리드샷 (무빙 차량 표적 사격): 기절 ${summaryStats.totalLeadShotKnocks || 0}회, 킬 ${summaryStats.totalLeadShotKills || 0}회\n`;
      userPrompt += `- 라이딩샷 (주행 차량 탑승 사격): 기절 ${summaryStats.totalRidingShotKnocks || 0}회, 킬 ${summaryStats.totalRidingShotKills || 0}회\n`;
      userPrompt += `- 로드킬 (차량 충돌): 기절 ${summaryStats.totalRoadKnocks || 0}회, 킬 ${summaryStats.totalRoadKills || 0}회\n`;
      userPrompt += `- 코칭 가이드라인: 이 플레이어는 고난도의 차량 전투 및 로드킬 지표가 뛰어난 플레이어입니다. SPICY BOMBER와 KIND COACH 모두 드라이브바이 사격 성공, 리드샷 결정력, 그리고 로드킬의 전술적 의미를 극찬하거나 보완점으로 강조하여 분석에 웅장하고 미려하게 녹여내야 합니다.\n`;
    }

    if (goldenTimeAvg) {
      const smokeRescueRate = formatBoundedRate(summaryStats.totalSmokeRescues, summaryStats.totalSmokeCount);
      const smokeOpportunityRate = formatBoundedRate(summaryStats.totalSmokeRescues, summaryStats.totalTeammateKnocks);
      userPrompt += `\n### [전술 지표 분석]\n`;
      userPrompt += `- 교전 타이밍(GoldenTime): ${getGoldenTimePattern(summaryStats.goldenTimeAvg)}\n`;
      userPrompt += `- 평균 백업 속도(Trade): ${summaryStats.avgBackupLatency} (아군 기절 시 적 제압 시간)\n`;
      userPrompt += `- 백업 결과 해석: ${buildBackupCoachingContext({
        avgBackupLatency: summaryStats.avgBackupLatency,
        totalTradeKills: summaryStats.totalTradeKills,
        totalRevCount: summaryStats.totalRevCount,
        totalSmokeRescues: summaryStats.totalSmokeRescues,
        totalTeamWipes: summaryStats.totalTeamWipes,
        totalTeammateKnocks: summaryStats.totalTeammateKnocks,
      }).promptLine}\n`;
      userPrompt += `- 반격 소요 시간: ${summaryStats.avgMeasuredReactionLatency} (피격 전 사격을 구분한 교전의 첫 피격부터 해당 상대에게 첫 명중까지), 3초 내 대응 실패: ${summaryStats.counterObservedMatches > 0 ? `${summaryStats.counterFailureMatches}/${summaryStats.counterObservedMatches}경기` : "측정 불가"}\n`;
      userPrompt += `- 유틸리티 활용: 총 투척 ${formatObservedCount(summaryStats.totalUtilityThrows)} (내 연막 ${summaryStats.totalSmokes}회 사용)\n`;
      userPrompt += `- 개인 전술 구출: 내 구출 연막 성공률 ${smokeRescueRate} (구출 연막 시도 ${summaryStats.totalSmokeCount}회, 성공 ${summaryStats.totalSmokeRescues}회), 아군 기절 대비 연막 구출률 ${smokeOpportunityRate}\n`;
    }

    let trendsData = null;
    const matchesForTrend = selectedMatches;
    // Keep the fixed "recent 5 vs previous 5" label truthful. With fewer
    // than ten latest-valid matches there is no full previous-five sample, so
    // omit the trend card rather than implying data that was not collected.
    if (matchesForTrend.length >= 10) {
      const recentMatches = matchesForTrend.slice(0, 5);
      const olderMatches = matchesForTrend.slice(5);
      const recentStats = aggregateMatches(recentMatches);
      const olderStats = aggregateMatches(olderMatches);
      if (recentStats && olderStats) {
        const dmgTrend = Math.round(recentStats.avgDamage - olderStats.avgDamage);
        // 1:1 교전 승률은 계산 5에서 정의가 바뀌었다. 두 창 중 한쪽이라도 이전 계산 경기가 섞이면 창 간 승률 변화는 비교 근거가 아니다.
        const winRateMixed = countPriorCalculationMatches(recentMatches) > 0 || countPriorCalculationMatches(olderMatches) > 0;
        const winTrend = !winRateMixed && recentStats.avgDuelWinRate !== null && olderStats.avgDuelWinRate !== null
          ? Number((recentStats.avgDuelWinRate - olderStats.avgDuelWinRate).toFixed(1))
          : null;
        const status = dmgTrend > 50 ? '📈 실력 상승세' : dmgTrend < -50 ? '📉 컨디션 하락세' : '➡️ 안정권 유지';

        trendsData = {
          dmgTrend,
          winTrend,
          status,
          recent: { damage: Math.floor(recentStats.avgDamage), winRate: winRateMixed ? null : recentStats.avgDuelWinRate },
          older: { damage: Math.floor(olderStats.avgDamage), winRate: winRateMixed ? null : olderStats.avgDuelWinRate }
        };

        userPrompt += `\n### [최근 트렌드 (최근 5판 vs 이전 5판)]\n`;
        userPrompt += `- 딜량 변화: ${Math.floor(olderStats.avgDamage)} → ${Math.floor(recentStats.avgDamage)} (${dmgTrend >= 0 ? '+' : ''}${dmgTrend})\n`;
        if (winRateMixed) {
          userPrompt += `- 교전 승률: 계산 기준이 달라 창 간 변화 비교 보류\n`;
        } else {
          const recentWinRateText = formatObservedPercent(recentStats.avgDuelWinRate);
          const olderWinRateText = formatObservedPercent(olderStats.avgDuelWinRate);
          const winTrendText = winTrend === null
            ? "변화 측정 불가"
            : `${winTrend >= 0 ? '+' : ''}${winTrend}%`;
          userPrompt += `- 교전 승률: ${olderWinRateText} → ${recentWinRateText} (${winTrendText})\n`;
        }
        userPrompt += `- 종합 추세: ${status}\n`;
      }
    }


    let maxMatches = 0;
    let mainUserTier = "C"; // dashboard potential tier from the best-match population
    let mainBench: ObservedBenchmark | null = null;
    let mainBenchContext: { gameMode: string; matchType: string; tier: string } | null = null;
    let finalTierBreakdown: any = null; // overall best-match breakdown for the tier card
    let mainTierScope: TierScope | null = null;
    let mainTierMatchCount = 0;
    const overallGroupScores: any[] = [];

    const modeGroups = Object.entries(groups).filter(([, matches]) => matches.length > 0);
    const groupBenchmarks = new Map<string, Awaited<ReturnType<typeof fetchMatchBandBenchmarkStats>>>();
    const benchmarkTierCache = new Map<string, Promise<any>>();
    const benchmarkFetchStartedAt = Date.now();
    // 모드별 조회는 독립적이다. 동시 조회는 두 개로 제한하고 결과 조립 순서는 유지한다.
    for (let offset = 0; offset < modeGroups.length; offset += 2) {
      await Promise.all(modeGroups.slice(offset, offset + 2).map(async ([mode, matches]) => {
        const gameMode = dominantRawMatchMode(matches, mode);
        const matchType = matches.filter(isCompetitiveMatch).length >= matches.length / 2 ? "competitive" : "official";
        // 경기마다 그 경기 점수 구간과 비교한다. 평균 점수 구간 하나로 비교하면 섞인 경기들이 낮은 구간과 비교돼 차이가 부풀려진다.
        // 카드는 이 모드·유형 경기만 쓰므로 구간도 같은 경기로만 만든다.
        const row = await awaitWithAbort(fetchMatchBandBenchmarkStats(supabase, {
          gameMode, matchType,
          matches: matches
            .filter((match) => normalizedMatchMode(match) === gameMode && (isCompetitiveMatch(match) ? "competitive" : "official") === matchType)
            .map(matchBenchmarkBand),
          signal: routeSignal.signal,
          tierCache: benchmarkTierCache,
        }), routeSignal.signal);
        groupBenchmarks.set(mode, row);
      }));
      if (isRouteAborted()) return abortResponse();
    }
    const benchmarkMs = Date.now() - benchmarkFetchStartedAt;
    for (const [mode, gMatches] of modeGroups) {
      if (isRouteAborted()) return abortResponse();

      // `bestMatches` already contains the canonical telemetry payloads used
      // by selectBestMatches. Keep score and breakdowns on that same source so
      // the score-aware cache key and potential tier cannot diverge from the
      // values shown here. Numeric strings are accepted; zero is meaningful.
      // The total score keeps the selector's explicit zero, while a missing
      // or non-finite display axis stays null so it is not shown as 0.
      const combinedScores = gMatches.map((matchData: any) => {
        const breakdown = matchData?.benchmark?.breakdown;
        return {
          combat: normalizeObservedBenchmarkScore(breakdown?.combat),
          tactical: normalizeObservedBenchmarkScore(breakdown?.tactical),
          survival: normalizeObservedBenchmarkScore(breakdown?.survival),
          score: normalizeBenchmarkScore(matchData?.benchmark?.score),
        };
      });

      const groupScores = combinedScores;
      overallGroupScores.push(...groupScores.map((groupScore: any) => ({ ...groupScore, tierScope: tierScopeOfMode(mode) })));

      const validScores = groupScores.map((s) => normalizeBenchmarkScore(s.score));

      const avgScore = validScores.length > 0 ? validScores.reduce((a, b) => a + b, 0) / validScores.length : 0;

      const compCount = gMatches.filter(isCompetitiveMatch).length;
      const dominantMatchType = compCount >= gMatches.length / 2 ? "competitive" : "official";
      const benchmarkGameMode = dominantRawMatchMode(gMatches, mode);

      const userTier = estimateUserTier(avgScore);
      const rawTierStats = groupBenchmarks.get(mode);
      if (isRouteAborted()) return abortResponse();

      // Expose a benchmark to this route's comparison prompt/visuals only
      // when the row passed the observed sample-count and NULL-metric checks.
      const tierBench = adaptObservedBenchmark(rawTierStats);
      // 이 모드 경기에 이전 계산 경기가 있으면 계산 5 비교 지표는 비교 평균을 붙이지 않는다. 개인 값은 그대로 쓴다.
      const groupPriorCount = countPriorCalculationMatches(gMatches);
      // 비교 구간은 이 모드의 대표 시점·유형 경기로만 만든다. 그룹에 다른 유형 경기가 섞이면 개인 값과 모집단이 어긋나므로 이 프롬프트에는 붙이지 않는다.
      const groupInBenchContext = gMatches.every((match: any) => normalizedMatchMode(match) === benchmarkGameMode
        && (isCompetitiveMatch(match) ? "competitive" : "official") === dominantMatchType);
      const bench = groupInBenchContext ? withoutRedefinedMetricBenchmark(tierBench, gMatches) : null;
      const benchmarkContext = {
        gameMode: benchmarkGameMode,
        matchType: dominantMatchType,
        // 표본이 부족해 티어 계열(A+/A/A-)로 넓힌 비교면 기본 티어로 표기한다.
        tier: rawTierStats && typeof rawTierStats.tier === "string" ? rawTierStats.tier : userTier,
      };
      const benchmarkProvenance = formatBenchmarkProvenance(bench?.sampleCount, benchmarkContext);
      const metricBenchmarkProvenance = (metric: keyof NonNullable<ObservedBenchmark["metricSampleCounts"]>) => (
        formatBenchmarkProvenance(bench?.sampleCount, {
          ...benchmarkContext,
          metricSampleCount: bench?.metricSampleCounts?.[metric],
        })
      );

      if (gMatches.length > maxMatches) {
        maxMatches = gMatches.length;
        mainBench = tierBench;
        mainBenchContext = benchmarkContext;
      }

      // Keep every mode section scoped to that mode's best-match sample. The
      // overall best-five aggregate is used for the shared potential summary,
      // not for per-mode user metrics or coaching topics.
      const gStats = aggregateMatches(gMatches);
      // 카드 근거와 같이, 내 관측이 적은 비율 지표에는 비교 평균을 붙이지 않는다.
      const enoughRateSample = (events: unknown) => Number(events) >= MIN_USER_RATE_EVENTS;
      userPrompt += `### [${mode.toUpperCase()} 모드 분석] (최근 유효 ${selectedMatches.length}판 중 상위 ${bestMatches.length}판 분석; 상위 ${bestMatches.length}판 중 ${gMatches.length}판)\n`;
      userPrompt += `- 유저 티어: ${userTier}\n`;
      userPrompt += `- 비교 표본 출처: ${benchmarkProvenance}\n`;
      if (groupPriorCount > 0) {
        userPrompt += `- [계산 기록] 이전 계산 경기 ${groupPriorCount}판 포함: 계산 5에서 의미가 바뀐 지표(선제 타격, 압박, 1:1 승률, 복수·백업, 반격, 연막 구출, 솔로 킬 비중)는 비교 평균을 붙이지 않았습니다. 해당 지표는 개인 값만 설명하고 비교하지 마세요.\n`;
      }
      userPrompt += `- 평균 화력: ${gStats.avgDamage}${bench?.avgDamage !== undefined ? ` (${metricBenchmarkProvenance("avgDamage")}: 평균 화력 ${bench.avgDamage})` : ""}, 평균 ${gStats.avgKills}킬\n`;
      userPrompt += `- [선제 공격] 선제 타격 성공률: ${formatObservedPercent(gStats.userInitiativeRate)}${bench?.avgInitiativeRate !== undefined && enoughRateSample(gStats.totalInitiativeAttempts) ? ` (${metricBenchmarkProvenance("avgInitiativeRate")}: 선제 타격 성공률 ${bench.avgInitiativeRate}%)` : ""}\n`;
      userPrompt += `- [교전 결정력] 1:1 교전 승률: ${formatObservedPercent(gStats.avgDuelWinRate)}${bench?.avgDuelWinRate !== undefined && enoughRateSample(gStats.totalDuelWins + gStats.totalDuelLosses) ? ` (${metricBenchmarkProvenance("avgDuelWinRate")}: 1:1 교전 승률 ${bench.avgDuelWinRate}%)` : ""}, 승리: ${gStats.totalDuelWins}회, 패배: ${gStats.totalDuelLosses}회, 역전승: ${gStats.totalReversalWins}회\n`;
      userPrompt += `- [교전 압박] 평균 압박 지수: ${formatObservedMetric(gStats.avgPressureIndex)}${bench?.avgPressureIndex !== undefined ? ` (${metricBenchmarkProvenance("avgPressureIndex")}: 압박 지수 ${bench.avgPressureIndex})` : ""}, 최대 교전 거리: ${formatObservedMetric(gStats.totalMaxHitDist, "m")}\n`;
      if (mode !== 'solo') {
        const smokeRescueSuccessRate = formatBoundedRate(gStats.totalSmokeRescues, gStats.totalSmokeCount);
        const smokeRescueOpportunityRate = formatBoundedRate(gStats.totalSmokeRescues, gStats.totalTeammateKnocks);
        const tradeRate = formatBoundedRate(gStats.totalTradeKills, gStats.totalTeammateKnocks);
        const suppRate = formatBoundedRate(gStats.totalObservedSupportKills, gStats.totalObservedTeammateKills);
        userPrompt += `- [팀 내 영향력(딜량/킬 비중)] 적 팀 전멸 기여: ${gStats.totalTeamWipes}회, 화력 집중(점사): ${formatObservedCount(gStats.totalFocusFireCount)}\n`;
        userPrompt += `- [개인 팀플레이 기여] 아군 기절 ${gStats.totalTeammateKnocks}회 → 내가 한 소생: ${gStats.totalRevCount}회, 내가 만든 복수(Trade): ${gStats.totalTradeKills}회 (복수 성공률: ${tradeRate}${bench?.avgTradeRate !== undefined && enoughRateSample(gStats.totalTeammateKnocks) ? ` vs ${metricBenchmarkProvenance("avgTradeRate")}: 복수 성공률 ${bench.avgTradeRate}%` : ""})\n`;
        userPrompt += `- [개인 전술 기여] 아군 처치 지원 비율: ${suppRate}, 미끼: ${gStats.totalBaitCount}회, 내 연막 구출 시도/성공: ${gStats.totalSmokeCount}/${gStats.totalSmokeRescues}회, 내 연막 구출 성공률: ${smokeRescueSuccessRate}, 아군 기절 대비 연막 구출률: ${smokeRescueOpportunityRate}${bench?.avgSmokeRate !== undefined && enoughRateSample(gStats.totalTeammateKnocks) ? ` (${metricBenchmarkProvenance("avgSmokeRate")}: 기회 대비 평균 연막 구출률 ${bench.avgSmokeRate}%)` : ""}, 내 총 연막 사용: ${gStats.totalSmokes}회\n`;
      }
      const counterFailureStr = gStats.counterObservedMatches > 0
        ? `3초 내 대응 실패 ${gStats.counterFailureMatches}/${gStats.counterObservedMatches}경기(${gStats.counterFailureRate}%)${bench?.avgCounterFailureRate !== undefined && enoughRateSample(gStats.counterObservedMatches) ? ` (${metricBenchmarkProvenance("avgCounterFailureRate")}: 3초 내 대응 실패율 ${bench.avgCounterFailureRate}%)` : ""}`
        : "";
      const reactionStr = gStats.counterObservedMatches === 0
        ? "측정 불가 (적격 반격 관측이 없음 — 플레이 성향이나 능력을 추론하지 말 것)"
        : `${gStats.avgMeasuredReactionLatency === "측정 불가" ? "첫 반격 시간 기록 없음(측정 불가)" : `${gStats.avgMeasuredReactionLatency}(피격 전 사격을 구분한 교전의 첫 피격부터 해당 상대에게 첫 명중까지)${bench?.avgFirstReplyLatency !== undefined ? ` (${metricBenchmarkProvenance("avgFirstReplyLatency")}: 반격 소요 시간 ${bench.avgFirstReplyLatency}s)` : ""}`}, ${counterFailureStr}`;
      const backupStr = gStats.avgBackupLatency === "측정 불가"
        ? "측정 불가 (아군 기절 후 복수 교전 샘플 없음 — 이 항목을 언급하거나 추론하지 말 것)"
        : `${gStats.avgBackupLatency}${bench?.avgTradeLatency !== undefined ? ` (${metricBenchmarkProvenance("avgTradeLatency")}: 백업 속도 ${bench.avgTradeLatency}s)` : ""}`;
      const backupContext = buildBackupCoachingContext({
        avgBackupLatency: gStats.avgBackupLatency,
        totalTradeKills: gStats.totalTradeKills,
        totalRevCount: gStats.totalRevCount,
        totalSmokeRescues: gStats.totalSmokeRescues,
        totalTeamWipes: gStats.totalTeamWipes,
        totalTeammateKnocks: gStats.totalTeammateKnocks,
        benchmarkTradeLatency: bench?.avgTradeLatency,
      });
      const smokeOpportunityRate = formatBoundedRate(gStats.totalSmokeRescues, gStats.totalTeammateKnocks);
      const utilityDamageAverage = gStats.avgUtilityEfficiency === null
        ? "측정 불가"
        : String(gStats.avgUtilityEfficiency);
      const utilityLine = `- [유틸리티] 총 투척 ${formatObservedCount(gStats.totalUtilityThrows)}, 피해형 투척 ${formatObservedCount(gStats.totalLethalThrows)}, 피해 적중 ${formatObservedCount(gStats.totalUtilityHits)}, 피해형 투척 딜량 ${utilityDamageAverage} (평균), 연막 ${gStats.totalSmokes}회`;
      userPrompt += `- [반격 기록] 반격 소요 시간: ${reactionStr}, 반격 성공률: ${formatBoundedRate(gStats.totalReversalWins, gStats.totalReversalAttempts)}\n- [백업 속도] 아군 백업 속도: ${backupStr}\n- [백업 결과 해석] ${backupContext.promptLine}\n- [생존 환경] 고립 지수(운영/교전/사망): ${gStats.avgIsolationStr}/${gStats.avgCombatIsolationStr}/${gStats.avgDeathIsolationStr}, 양각 노출 상황: ${formatObservedCount(gStats.totalCrossfireExposureCount)}\n- [거리 관리] 팀원과의 평균 거리: ${gStats.avgMinDistStr}, 평균 고도차: ${gStats.avgHeightDiffStr}, 경기당 평균 거리별 데미지(근/중/원): ${gStats.avgDistanceDamage.short}/${gStats.avgDistanceDamage.mid}/${gStats.avgDistanceDamage.long}\n- [킬 분류] 솔로 킬: ${gStats.killContribFinal.solo}회, 클린업 킬: ${gStats.killContribFinal.cleanup}회 (솔로 비중: ${formatObservedPercent(gStats.soloKillRate)}${bench?.avgSoloKillRate !== undefined ? ` vs ${metricBenchmarkProvenance("avgSoloKillRate")}: 솔로 킬 비중 ${bench.avgSoloKillRate}%` : ""})\n${utilityLine}\n- [운영 패턴] 평균 사망 페이즈: ${formatObservedMetric(gStats.avgDeathPhase)}${bench?.avgDeathPhase !== undefined ? ` (${metricBenchmarkProvenance("avgDeathPhase")}: 사망 페이즈 ${bench.avgDeathPhase})` : ""}, 자기장 누적 피해: ${formatObservedMetric(gStats.avgBluezoneWaste, " HP")}, 엣지(Edge) 플레이: ${formatObservedCount(gStats.totalEdgePlay)}, 진입 지연: ${formatObservedCount(gStats.totalFatalDelay)}\n\n`;
      userPrompt = userPrompt.replace(utilityLine, `- [유틸리티] 총 투척 ${formatObservedCount(gStats.totalUtilityThrows)} (연막 ${gStats.totalSmokes}회, 피해형 ${formatObservedCount(gStats.totalLethalThrows)}, 피해 적중 ${formatObservedCount(gStats.totalUtilityHits)}), 아군 기절 대비 연막 구출률: ${smokeOpportunityRate}${bench?.avgSmokeRate !== undefined && enoughRateSample(gStats.totalTeammateKnocks) ? ` (${metricBenchmarkProvenance("avgSmokeRate")}: 기회 대비 평균 연막 구출률 ${bench.avgSmokeRate}%)` : ""}`);
    }

    timing.stage("benchmark", benchmarkMs);
    const promptStartedAt = Date.now();
    // The UI labels this card as the potential tier of the top five matches.
    // Average the best-five benchmark scores/breakdowns across modes that share
    // a scoring formula. 솔로와 팀은 배점이 달라 경기가 많은 범위만 평균한다.
    // The dominant mode still supplies `mainBench` for benchmark/role context.
    mainTierScope = dominantTierScope(overallGroupScores.map((s) => s.tierScope));
    const scopedGroupScores = overallGroupScores.filter((s) => s.tierScope === mainTierScope);
    mainTierMatchCount = scopedGroupScores.length;
    if (scopedGroupScores.length > 0) {
      // 한 경기라도 축 기록이 없으면 그 축은 평균하지 않고 측정 불가(null)로 둔다.
      const averageAxis = (values: Array<number | null>) => values.some((value) => value === null)
        ? null
        : Number(((values as number[]).reduce((a, b) => a + b, 0) / values.length).toFixed(1));
      const validOverallScores = scopedGroupScores.map((s) => normalizeBenchmarkScore(s.score));
      const overallAvgScore = validOverallScores.length > 0
        ? validOverallScores.reduce((a, b) => a + b, 0) / validOverallScores.length
        : 0;

      finalTierBreakdown = {
        combat: averageAxis(scopedGroupScores.map((s) => s.combat)),
        tactical: averageAxis(scopedGroupScores.map((s) => s.tactical)),
        survival: averageAxis(scopedGroupScores.map((s) => s.survival)),
        total: Number(overallAvgScore.toFixed(1)),
      };
      mainUserTier = estimateUserTier(overallAvgScore);
    }

    const mainModeStats = aggregateMatches(groups[mainModeName] || []);
    const useIdCards = summaryContractVersion === 2;
    // The legacy main-mode group may contain both FPP/TPP or match types.
    // Keep its user population, but never present a narrower benchmark as a
    // comparison for that mixed population in the ID-based contract.
    const mainModeMatches = groups[mainModeName] || [];
    const inBenchContext = (match: any) => normalizedMatchMode(match) === mainBenchContext?.gameMode
      && (isCompetitiveMatch(match) ? "competitive" : "official") === mainBenchContext?.matchType;
    // 카드는 비교 기준과 같은 모드·매치 유형 경기만 쓴다. 섞여 있으면 비교를 버리지 않고 같은 조건 경기로 좁힌다.
    const benchContextMatches = mainBenchContext ? mainModeMatches.filter(inBenchContext) : [];
    const cardMatches = useIdCards && benchContextMatches.length > 0 ? benchContextMatches : mainModeMatches;
    // 장면에 "최근 몇 번째 판"을 붙이기 위한 최근 분석 경기 순서(최신이 1).
    const playedAtMs = (match: any) => Date.parse(String(firstValue(match?.createdAt, match?.created_at, match?.date, match?.matchInfo?.date) ?? "")) || 0;
    const sceneRecentOrder = new Map<string, number>([...selectedMatches]
      .sort((a: any, b: any) => playedAtMs(b) - playedAtMs(a))
      .flatMap((match: any) => typeof match?.matchId === "string" ? [match.matchId] : [])
      .map((matchId, index) => [matchId, index + 1]));
    const sameComparisonContext = Boolean(mainBenchContext) && cardMatches.every(inBenchContext);
    const cardBenchmark = sameComparisonContext ? mainBench : null;
    // 이전 형식(ID 카드 아님)은 대표 모드 경기 전체를 쓰므로, 비교 구간 경기와 같을 때만 비교 평균을 쓴다.
    const legacyBench = mainBenchContext && mainModeMatches.every(inBenchContext) ? mainBench : null;
    const cardStats = cardMatches === mainModeMatches ? mainModeStats : aggregateMatches(cardMatches);
    // 이전 계산 경기가 섞인 계산 5 비교 지표는 비교 평균을 보류한다. 주제 순위도 같은 기준을 써서
    // 계산 정의가 다른 값의 차이로 비교 주제를 고르지 않게 한다.
    const cardPriorCount = countPriorCalculationMatches(cardMatches);
    const topicBench = useIdCards
      ? withoutRedefinedMetricBenchmark(cardBenchmark, cardMatches)
      : withoutRedefinedMetricBenchmark(legacyBench, mainModeMatches);
    // ID 카드는 카드 근거를 먼저 만들고 그 근거로 주제를 고른다(선택과 카드 판정이 같은 기준을 쓴다). 이전 형식은 기존 선택을 유지한다.
    const observedCardDamage = cardMatches
      .map((match) => firstObservedNonNegative(match.stats?.processedDamageDealt, match.stats?.damageDealt))
      .filter((damage): damage is number => damage !== null);
    const cardEvidence = useIdCards ? applyCalculationVersionGuard(buildSummaryCardEvidence({
      ...cardStats,
      totalSmokeRescues: cardStats.totalObservedSmokeRescues,
      totalTeammateKnocks: cardStats.totalObservedTeammateKnocks,
      totalTradeKills: cardStats.totalObservedTradeKills,
      avgDamage: observedCardDamage.length > 0
        ? observedCardDamage.reduce((sum, damage) => sum + damage, 0) / observedCardDamage.length
        : null,
    }, cardBenchmark), cardPriorCount, countPriorPositionCalculationMatches(cardMatches)) : [];
    const autoTopics = useIdCards
      ? selectSummaryCardTopics(cardEvidence, cardMatches.length)
      : selectDebateTopics(mainModeStats, topicBench);
    userPrompt += `\n### [분석 집중 영역 (Debate Issues)]\n반드시 아래 3개 주제를 순서대로 다루어 주십시오:\n${autoTopics.map((t, i) => `${i + 1}. ${t}`).join(', ')}\n`;

    const canonicalDebateEvidence: Record<string, { user: { label: string; value: string }; benchmark: { label: string; value: string } }> = {};
    const addCanonicalEvidence = (
      key: string,
      userLabel: string,
      userValue: unknown,
      benchmarkLabel: string,
      benchmarkValue: unknown,
    ) => {
      if (!(useIdCards ? cardBenchmark : legacyBench) || benchmarkValue === undefined || benchmarkValue === null) return;
      if (typeof benchmarkValue === "number" && !Number.isFinite(benchmarkValue)) return;
      const benchmarkText = String(benchmarkValue).trim();
      if (!benchmarkText) return;
      const userText = String(userValue ?? "").trim();
      if (!userText) return;
      canonicalDebateEvidence[key] = {
        user: { label: userLabel, value: userText },
        benchmark: { label: benchmarkLabel, value: benchmarkText },
      };
    };
    const canonicalStats = useIdCards ? cardStats : mainModeStats;
    const canonicalBench = withoutRedefinedMetricBenchmark(useIdCards ? cardBenchmark : legacyBench, useIdCards ? cardMatches : mainModeMatches);
    const mainTradeRate = calculateBoundedRate(canonicalStats.totalTradeKills, canonicalStats.totalTeammateKnocks);
    const mainSmokeOpportunityRate = calculateBoundedRate(canonicalStats.totalSmokeRescues, canonicalStats.totalTeammateKnocks);
    addCanonicalEvidence("damage_average", "평균 화력", canonicalStats.avgDamage, "동일 티어 평균 화력", canonicalBench?.avgDamage);
    if (typeof canonicalStats.userInitiativeRate === "number" && Number.isFinite(canonicalStats.userInitiativeRate)) {
      addCanonicalEvidence("initiative_rate", "선제 타격 성공률", `${canonicalStats.userInitiativeRate}%`, "동일 티어 평균 선제 타격 성공률", canonicalBench?.avgInitiativeRate === undefined ? undefined : `${canonicalBench.avgInitiativeRate}%`);
    }
    if (typeof canonicalStats.avgDuelWinRate === "number" && Number.isFinite(canonicalStats.avgDuelWinRate)) {
      addCanonicalEvidence("duel_win_rate", "1:1 교전 승률", `${canonicalStats.avgDuelWinRate}%`, "동일 티어 평균 1:1 교전 승률", canonicalBench?.avgDuelWinRate === undefined ? undefined : `${canonicalBench.avgDuelWinRate}%`);
    }
    if (typeof canonicalStats.avgPressureIndex === "number" && Number.isFinite(canonicalStats.avgPressureIndex)) {
      addCanonicalEvidence("pressure_index", "평균 압박 지수", canonicalStats.avgPressureIndex, "동일 티어 평균 압박 지수", canonicalBench?.avgPressureIndex);
    }
    if (mainTradeRate !== null) {
      addCanonicalEvidence("trade_success_rate", "복수 성공률", `${mainTradeRate}%`, "동일 티어 평균 복수 성공률", canonicalBench?.avgTradeRate === undefined ? undefined : `${canonicalBench.avgTradeRate}%`);
    }
    if (mainSmokeOpportunityRate !== null) {
      addCanonicalEvidence("smoke_opportunity_rate", "아군 기절 대비 연막 구출률", `${mainSmokeOpportunityRate}%`, "동일 티어 기회 대비 평균 연막 구출률", canonicalBench?.avgSmokeRate === undefined ? undefined : `${canonicalBench.avgSmokeRate}%`);
    }
    if (canonicalStats.avgMeasuredReactionLatency !== "측정 불가") {
      addCanonicalEvidence("reaction_latency", "반격 소요 시간", canonicalStats.avgMeasuredReactionLatency, "동일 티어 평균 반격 소요 시간", canonicalBench?.avgFirstReplyLatency === undefined ? undefined : `${canonicalBench.avgFirstReplyLatency}s`);
    }
    if (canonicalStats.avgBackupLatency !== "측정 불가") {
      addCanonicalEvidence("backup_latency", "백업 속도", canonicalStats.avgBackupLatency, "동일 티어 평균 백업 속도", canonicalBench?.avgTradeLatency === undefined ? undefined : `${canonicalBench.avgTradeLatency}s`);
    }
    if (typeof canonicalStats.soloKillRate === "number" && Number.isFinite(canonicalStats.soloKillRate)) {
      addCanonicalEvidence("solo_kill_share", "솔로 킬 비중", `${canonicalStats.soloKillRate}%`, "동일 티어 평균 솔로 킬 비중", canonicalBench?.avgSoloKillRate === undefined ? undefined : `${canonicalBench.avgSoloKillRate}%`);
    }
    if (typeof canonicalStats.avgDeathPhase === "number" && Number.isFinite(canonicalStats.avgDeathPhase)) {
      addCanonicalEvidence("death_phase", "평균 사망 페이즈", canonicalStats.avgDeathPhase, "동일 티어 평균 사망 페이즈", canonicalBench?.avgDeathPhase);
    }
    const canonicalEvidence: CanonicalDebateEvidenceMap = canonicalDebateEvidence;
    let serverCards: SummaryCard[] = [];
    const idCanonicalEvidence: Record<string, { user: { label: string; value: string; numericValue?: number }; benchmark: { label: string; value: string; numericValue?: number } }> = {};
    if (useIdCards) {
      // Legacy aggregates default missing damage to zero. Evidence uses
      // observed matches only, including a real recorded zero-damage match (cardEvidence above).
      const evidence = cardEvidence;
      const rawModes = Array.from(new Set(cardMatches.map(normalizedMatchMode))).sort();
      const matchTypes = Array.from(new Set(cardMatches.map((match) => isCompetitiveMatch(match) ? "competitive" : "official"))).sort();
      const contextInput = {
        schemaVersion: 2,
        selectionKey, bestSelectionKey,
        gameMode: rawModes.length === 1 ? rawModes[0] : rawModes.join("/"),
        matchType: matchTypes.length === 1 ? matchTypes[0] : "mixed",
        tier: cardBenchmark ? mainBenchContext?.tier ?? null : null,
        userMatchCount: cardMatches.length,
        benchmarkSampleCount: cardBenchmark?.sampleCount ?? null,
        filterVersion: BENCHMARK_FILTER_VERSION,
        populationVersion: POPULATION_EVIDENCE_VERSION,
        evidence,
      };
      const contextId = crypto.createHash("sha256").update(stableCacheSerialize(contextInput)).digest("hex").slice(0, 20);
      serverCards = buildSummaryCards({ topics: autoTopics, evidence, context: {
        contextId, gameMode: contextInput.gameMode, matchType: contextInput.matchType,
        tier: contextInput.tier, userMatchCount: contextInput.userMatchCount,
        benchmarkSampleCount: contextInput.benchmarkSampleCount,
        filterVersion: contextInput.filterVersion, populationVersion: contextInput.populationVersion,
      } });
      evidence.forEach((row) => {
        if (row.userValue !== null && row.benchmarkValue !== null) {
          idCanonicalEvidence[row.metricId] = { user: { label: row.label, value: row.userValue, numericValue: row.userNumericValue ?? undefined }, benchmark: { label: row.benchmarkLabel, value: row.benchmarkValue, numericValue: row.benchmarkNumericValue ?? undefined } };
        }
      });
      // Replace only the provider output contract; keep the existing coaching
      // safety instructions and score/telemetry calculations.
      const legacySchemaStart = promptLines.indexOf("반드시 아래 구조의 JSON 객체로만 응답하세요.");
      if (legacySchemaStart >= 0) promptLines.splice(legacySchemaStart);
      for (let i = promptLines.length - 1; i >= 0; i--) {
        // These legacy instructions infer outcomes/roles absent from the card
        // evidence or contradict the card-specific measurement contract.
        if (/signatureSub|finalVerdict|winner|evaluation|userStats|benchmarkStats|\[BACKUP OUTCOME LOGIC\]|\[LOW ISOLATION LOGIC\]|\[TEAM INTENT GUARD\]/.test(promptLines[i])) promptLines.splice(i, 1);
      }
      promptLines.push(
        "[ID CARD CONTRACT V2] SERVER_CARD_PLAN_V2가 카드의 유일한 근거입니다. 지정된 topicId 3개를 정확히 한 번씩 반환하고 해당 카드의 evidenceIds만 중복 없이 참조하세요. 제목, 질문, 지표 라벨과 수치는 서버가 표시하므로 생성하지 마세요.",
        "[출력 범위] 칭호, 두 코치 의견, 근거 ID, 행동 제안만 작성하세요. 행동 근거가 없으면 actionItems는 빈 배열로 반환하세요. 근거 설명·평가·승자·결론·칭호 설명은 서버가 결정하므로 출력하지 마세요. 다른 카드의 근거, 다른 모드, 추측한 수치는 사용하지 마세요. 관측값이 없는 카드는 근거 부족을 명시하고 evidenceIds를 빈 배열로 반환하세요.",
        "[말투 정책] 순한 코치 kindOpinion은 존댓말, 매운 코치 spicyOpinion은 반말입니다. 행동 안내 actionItems와 서버가 작성하는 결론·카드 설명은 공통 안내로 존댓말을 사용합니다. 모든 문장은 한국어로만 쓰고 영어 단어를 쓰지 마세요.",
        "[칭호] signature는 대표 강점 지표 하나에 근거한 짧은 명사형 칭호입니다. 강점이 없으면 중립 칭호를 쓰세요. 기록·분석·요약·관측으로 끝나는 서술형이나 문장을 쓰지 마세요. 심리·습관·측정하지 않은 능력과 진입 위치·순서를 뜻하는 전선·돌파·돌입·진입 칭호를 만들지 마세요.",
        "[토론 대사] 카드마다 두 코치가 말을 주고받습니다. 비교 수치와 '비교 평균보다 높다/낮다' 문장은 서버가 앞에 붙이므로 대사에는 숫자, '평균', '비교'를 쓰지 마세요. kindOpinion: 다정 코치의 주장 한 문장. spicyOpinion: 다정 코치 주장을 받아치는 매운 코치의 반말 한두 문장.",
        "[토론 판정] 각 카드의 debate.serverWinner는 서버가 정한 승자입니다. 승자를 바꾸거나 출력하지 마세요. 다정 코치의 재반박은 서버가 씁니다. 불리한 지표가 없는 카드의 spicyOpinion은 이번 관측 범위에서 인정하는 말만 하세요. 트집이 없다거나 완벽하다는 절대 평가를 하지 마세요.",
        "[놀림 강도] debate.roastIntensity가 weak면 가볍게 견제만 하고 관전·로비·다음 생 같은 센 표현을 쓰지 마세요. mid는 분명하게, strong일 때만 세게 놀리세요. 비슷한 수준·관측 부족·통계량 불일치로 판정이 보류된 지표에는 강점·보완·놀림·행동을 만들지 마세요. 의견에 근거 ID를 반복하지 마세요.",
        "[측정 의미] 백업 속도는 아군을 기절시킨 적을 30초 안에 처치한 성공 사례의 평균 시간이며 이동·첫 대응·모든 구조 기회의 시간이 아닙니다. 첫 반격 시간은 피격 전 사격을 구분한 교전의 첫 피격부터 같은 상대에게 첫 명중까지입니다. 인지·반사신경·집중력·판단력·소통·명중률·에임·반동·장전은 측정하지 않습니다. 관측값을 그런 능력 평가로 바꾸지 마세요.",
        "[관측 범위] context.userMatchCount는 선택 경기 수이고 evidence.userMatchCount는 해당 지표 관측 경기 수입니다. 작은 표본과 누락 기록을 전체 기간의 습관·능력·꾸준함으로 확대하지 마세요. serverComparison을 따르고 기준을 새로 만들지 마세요. 연속형 1경기 이하와 개인 합산 1:1 승률은 비교 평가를 보류합니다. 연속형 상대 차이 5% 이하와 비율 차이 3%p 이하는 비슷한 수준입니다. 고립 지수는 낮을수록 팀과 붙어 다닌 것이고 2.0 미만은 양호한 대열입니다. 거리 목표를 새로 만들지 마세요.",
        "[행동 제안] 다음 경기의 상황과 확인 행동을 존댓말 한 문장으로 쓰고 '확인해 보세요' 또는 '점검해 보세요'로 끝내세요. 솔로 킬 비중을 높이려고 혼자 싸우거나 낮은 화력 때문에 교전 참여를 무조건 늘리라고 하지 마세요. 투척 횟수는 사용 기록이며 보유량이 아닙니다. 확인하지 않은 지형·시야·팀원 위치·소생·팀원 화력 분담·실패 원인을 단정하지 마세요.",
        '반드시 JSON 객체만 반환하세요: {"signature":"명사형 칭호","debateIssues":[{"topicId":"지정된 ID","evidenceIds":["지정된 근거 ID"],"kindOpinion":"다정 코치 주장(존댓말)","spicyOpinion":"매운 코치 반박(반말)"}],"actionItems":[{"icon":"target","title":"목표","desc":"존댓말 점검 안내"}]}',
      );
      // The ID contract must have one factual population. The legacy prompt
      // includes latest-ten and best-five/minority-mode aggregates which are
      // useful for visual panels, but are not evidence for these cards.
      userPrompt = `\n### [SERVER_CARD_PLAN_V2]\n${JSON.stringify(serverCards.map((card) => ({
        topicId: card.topicId, topic: card.topic, question: card.question,
        evidenceIds: card.evidenceIds,
        evidence: card.evidence.filter((row) => card.evidenceIds.includes(row.id)),
        context: card.context, serverComparison: buildSummaryCardComparisonText(card),
        debate: summaryCardDebatePlan(card),
      })))}\n### [END_SERVER_CARD_PLAN_V2]\n`;
    }
    const unavailableCards = (reason = "AI 해석을 표시할 수 없습니다.") => serverCards.map((card) => ({ ...card, analysisStatus: "unavailable" as const, analysisReason: reason, winner: null }));
    // tracked는 사용자 응답과 다른 내부 사유를 실패 기록에 남길 때 쓴다.
    const factsOnlyResponse = (
      errorCode = "PUBG_AI_PROVIDER_ERROR",
      error = AI_SUMMARY_PROVIDER_ERROR_MESSAGE,
      retryAfterSeconds = AI_SUMMARY_RETRY_AFTER_SECONDS,
      tracked: { error?: string; errorCode?: string; timingOutcome?: string } = {},
      retryable = true,
    ) => {
      recordOutcome({ error: tracked.error ?? error, errorCode: tracked.errorCode ?? errorCode, timingOutcome: tracked.timingOutcome });
      const records = [
        { type: "visuals", data: precomputedVisuals },
        // 모델 과부하·시간 초과는 원인을 알려 다시 시도하게 한다.
        { type: "cards", data: unavailableCards(errorCode === "PUBG_AI_PROVIDER_ERROR" || errorCode === "PUBG_AI_ROUTE_TIMEOUT" ? AI_SUMMARY_PROVIDER_BUSY_REASON : undefined) },
        { type: "error", error, errorCode, retryable, retryAfterSeconds },
        { type: "done", valid: false, error, errorCode, retryable, retryAfterSeconds },
      ];
      return new Response(records.map((record) => JSON.stringify(record)).join("\n") + "\n", { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
    };
    const normalizeIdFinal = (raw: unknown, onInvalid?: (code: "parse" | "schema", reason: string) => void) => {
      let parsed: unknown;
      try { parsed = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { onInvalid?.("parse", "json_syntax"); return null; }
      return normalizeSummaryCardFinal(parsed, serverCards, {
        onSchemaError: (reason) => onInvalid?.("schema", reason),
        sceneFor: (topicId, winner) => pickSummaryCardScene(topicId, winner, cardMatches, sceneRecentOrder),
        sanitizeText: (value) => sanitizeUnsupportedAiSummaryBenchmarkLanguage(sanitizeAiCoachingLanguageText(value), idCanonicalEvidence, { allowedMode: mainModeName, observedUserMetricKeys: serverCards.flatMap(card => card.evidence.filter(row => row.userValue !== null).map(row => row.metricId)) }),
        sanitizeCardText: (value, card) => {
          const cardEvidence = Object.fromEntries(card.evidence
            .filter((row) => row.status === "comparable" && idCanonicalEvidence[row.metricId])
            .map((row) => [row.metricId, idCanonicalEvidence[row.metricId]]));
          return sanitizeUnsupportedAiSummaryBenchmarkLanguage(sanitizeAiCoachingLanguageText(value), cardEvidence, { allowedMode: mainModeName, observedUserMetricKeys: card.evidence.filter(row => row.userValue !== null).map(row => row.metricId) });
        },
        hasUnsupportedMode: (value) => hasUnsupportedAiSummaryMode(value, mainModeName),
      });
    };
    // Role identity follows the same deterministic score-best-five aggregate
    // as the potential tier. Keep the dominant mode only as context for
    // solo/team role gating; do not discard minority-mode weapon or stat
    // evidence from the role score itself.
    // 역할의 반응 분포는 구 지표 기준이다. 신규 사격 근거 분포가 준비되기 전에는 이 항목을 보류한다.
    // 우승 배지는 선택된 전체 경기(masteryStats) 기준이라 따로 넘긴다. 판정 지표에는 쓰이지 않는다.
    const roleStatsWithDistribution = { ...summaryStats, avgReactionLatency: "측정 불가", modeDistribution: { main: mainModeName }, totalWins: masteryStats.totalWins };
    // 기준 분포는 계산 5 경기로 산출했다(ROLE_REFERENCE_VERSION 2). 선제 타격은 더 이상 보류하지 않는다.
    const roleInfo = classifyRole(roleStatsWithDistribution, mainBench, mainUserTier, {
      pendingReferenceMetrics: ["reactionSec"],
      // 칭호 판정과 같은 점수 상위 경기에서 횟수형 근거가 있었던 경기 수와 기록 완전성
      evidenceMatches: countRoleEvidenceMatches(bestMatches),
    });
    if (!useIdCards) {
      // 확정 칭호는 기존 문구 그대로 둔다(같은 입력의 hash 유지). 기준 미달·기록 부족이면 화면과 같은 판정 설명을 넣어
      // AI가 "균형형"을 성향 확정처럼 쓰지 않게 한다. 이 경우만 legacy 경로 hash가 바뀐다.
      const pendingVerdict = roleInfo.verdict.kind === "confirmed" ? null : roleInfo.verdict;
      // 근거가 한 번뿐인 확정 칭호는 AI가 성향 확정처럼 쓰지 않게 근거량을 함께 적는다. 이 경우만 legacy hash가 바뀐다.
      const thinEvidence = !pendingVerdict && roleInfo.evidenceAmount?.strength === "thin" ? roleInfo.evidenceAmount : null;
      const identityTitle = pendingVerdict ? `없음 (${pendingVerdict.headline})`
        : thinEvidence ? `${roleInfo.title} (근거 적음: ${thinEvidence.lines.join(", ")}. 관측 성향으로만 설명)` : roleInfo.title;
      const identityLabel = pendingVerdict ? pendingVerdict.label : roleInfo.roleLabel;
      const identitySummary = pendingVerdict
        ? [pendingVerdict.detail, pendingVerdict.note, pendingVerdict.observations.length > 0 ? `관측 성향(칭호 아님): ${pendingVerdict.observations.join(", ")}` : ""].filter(Boolean).join(" ")
        : thinEvidence ? `${thinEvidence.note} 이 성향을 확정된 특징이나 실력으로 단정하지 마십시오.` : roleInfo.description;
      userPrompt += `\n### [유저 전술적 정체성]\n- 부여된 칭호: ${identityTitle}\n- 전술 직업군: ${identityLabel}\n- 특징 요약: ${identitySummary}\n- 주요 취약점: ${roleInfo.weakness || "식별된 약점 없음 (완성형)"}\n- 시그니처 무기: ${roleInfo.signatureWeapon} (${roleInfo.signatureWeaponStats?.kills}킬, ${roleInfo.signatureWeaponStats?.dbnos}기절, 사용 일관성: ${roleInfo.signatureWeaponStats?.consistency}%)\n`;
      userPrompt += `\n[INSTRUCTION] 'finalVerdict' 필드에 위 '주요 취약점'에 대한 분석과 전체 토론 내용을 결합하여, 유저에게 깊은 인상을 남길 수 있는 최종 판결문을 작성하십시오.`;
    }

    const reactionTier = (lat: string) => lat === "측정 불가" ? "측정 불가" : "평가 보류";
    // 시각화의 개인 값은 최근 선택 경기(selectedMatches) 기준이라 비교군도 그 경기들의 구간으로 따로 만든다.
    // 대표 시점·유형 밖 경기가 섞이면 개인 값과 모집단이 어긋나므로 비교하지 않는다.
    const visualRaw = mainBenchContext && selectedMatches.length > 0 && selectedMatches.every(inBenchContext)
      ? await awaitWithAbort(fetchMatchBandBenchmarkStats(supabase, {
        gameMode: mainBenchContext.gameMode,
        matchType: mainBenchContext.matchType,
        matches: selectedMatches.map(matchBenchmarkBand),
        signal: routeSignal.signal,
        tierCache: benchmarkTierCache,
      }), routeSignal.signal)
      : null;
    if (isRouteAborted()) return abortResponse();
    const visualBench = withoutRedefinedMetricBenchmark(adaptObservedBenchmark(visualRaw), selectedMatches);
    const visualTier = typeof visualRaw?.tier === "string" ? visualRaw.tier : null;
    const backupContextForVisuals = buildBackupCoachingContext({
      avgBackupLatency,
      totalTradeKills,
      totalRevCount,
      totalSmokeRescues,
      totalTeamWipes: masteryStats.totalTeamWipes,
      totalTeammateKnocks,
      benchmarkTradeLatency: visualBench?.avgTradeLatency,
    });

    const isolationVisual = (
      isolationCountFinal > 0
      || combatIsolationCountFinal > 0
      || deathIsolationCountFinal > 0
      || minDistCountFinal > 0
      || heightDiffCountFinal > 0
      || teammateCountFinal > 0
      || totalCrossfireCount > 0
    ) ? {
      ...(isolationCountFinal > 0 ? {
        isolationIndex: Number((totalIsolationIndexFinal / isolationCountFinal).toFixed(1)),
      } : {}),
      ...(combatIsolationCountFinal > 0 ? {
        combatIsolation: Number((totalCombatIso / combatIsolationCountFinal).toFixed(2)),
      } : {}),
      ...(deathIsolationCountFinal > 0 ? {
        deathIsolation: Number((totalDeathIso / deathIsolationCountFinal).toFixed(2)),
      } : {}),
      ...(minDistCountFinal > 0 ? {
        minDist: Math.round(totalMinDist / minDistCountFinal),
      } : {}),
      ...(heightDiffCountFinal > 0 ? {
        heightDiff: Math.round(totalHeightDiff / heightDiffCountFinal),
      } : {}),
      isCrossfire: totalCrossfireCount > 0,
      ...(teammateCountFinal > 0 ? {
        teammateCount: Math.round(totalTeammateCountFinal / teammateCountFinal),
      } : {}),
      userTier: mainUserTier,
      ...(visualBench?.avgIsolationIndex !== undefined ? { benchmarkIsolationIndex: visualBench.avgIsolationIndex } : {}),
      ...(visualBench?.avgMinDist !== undefined ? { benchmarkMinDist: visualBench.avgMinDist } : {}),
      ...(visualBench && mainBenchContext ? {
        benchmarkScope: {
          gameMode: mainBenchContext.gameMode,
          matchType: mainBenchContext.matchType,
          tier: visualTier ?? mainBenchContext.tier,
          sampleCount: visualBench.sampleCount,
          ...(visualBench.metricSampleCounts ? { metricSampleCounts: visualBench.metricSampleCounts } : {}),
        },
      } : {}),
    } : null;

    const calculationVersions = [...new Set(selectedMatches.map(match => match.calculationVersion))].sort();
    const precomputedVisuals = {
      ...(calculationVersions.length === 1
        ? { calculationVersion: calculationVersions[0] }
        : { calculationVersions }),
      calculationPendingCount: calculationPendingIds.size,
      latestMatchTime, latestMatchCount: selectedMatches.length, bestMatchCount: bestMatches.length,
      counterLatency: avgBackupLatency, reactionLatency: avgMeasuredReactionLatency,
      reactionTier: reactionTier(avgMeasuredReactionLatency), backupTier: backupContextForVisuals.tier, overallTier: mainUserTier, tierScope: mainTierScope, tierMatchCount: mainTierMatchCount, roleInfo,
      ...(visualBench && mainBenchContext ? {
        benchmarkScope: {
          gameMode: mainBenchContext.gameMode,
          matchType: mainBenchContext.matchType,
          tier: visualTier ?? mainBenchContext.tier,
          sampleCount: visualBench.sampleCount,
          ...(visualBench.metricSampleCounts ? { metricSampleCounts: visualBench.metricSampleCounts } : {}),
        },
      } : {}),
      tierBreakdown: finalTierBreakdown,
      initiativeSuccess: formatObservedPercent(userInitiativeRate), pressureIndex: avgPressureIndex,
      reversalRate: formatBoundedRate(totalReversalWins, totalReversalAttempts),
      duelStats: { winRate: formatObservedPercent(avgDuelWinRate), wins: totalDuelWins, losses: totalDuelLosses, reversals: totalReversalWins, reversalAttempts: totalReversalAttempts },
      teamImpact: { damageImpact: observedVisualValue(avgDamageImpact), topBadges },
      goldenTime: goldenTimeAvg, killContrib: killContribFinal, deathPhase: avgDeathPhase,
      bluezoneWaste: observedVisualValue(masteryStats.avgBluezoneWaste, true),
      maxHitDistance: observedVisualValue(masteryStats.totalMaxHitDist),
      focusFireCount: observedVisualValue(masteryStats.totalFocusFireCount),
      crossfireExposureCount: observedVisualValue(masteryStats.totalCrossfireExposureCount),
      edgePlay: observedVisualValue(masteryStats.totalEdgePlay),
      fatalDelay: observedVisualValue(masteryStats.totalFatalDelay),
      utility: {
        totalThrows: observedVisualValue(masteryStats.totalUtilityThrows),
        lethalThrows: observedVisualValue(masteryStats.totalLethalThrows),
        hits: observedVisualValue(masteryStats.totalUtilityHits),
        damage: observedVisualValue(masteryStats.totalUtilityDamage),
        kills: observedVisualValue(masteryStats.totalUtilityKills),
      },
      modeDistribution: { ranked: rankedCount, normal: normalCount, main: rankedCount >= normalCount ? "경쟁전" : "일반전" },
      tactical: {
        suppRate: formatBoundedRate(masteryStats.totalObservedSupportKills, masteryStats.totalObservedTeammateKills),
        tradeRate: formatBoundedRate(totalTradeKills, totalTeammateKnocks),
        smokeRate: formatBoundedRate(masteryStats.totalObservedSmokeRescues, masteryStats.totalObservedRescueSmokes),
        reviveRate: formatBoundedRate(totalRevCount, totalTeammateKnocks),
        counts: {
          knocks: totalTeammateKnocks,
          smokes: masteryStats.totalObservedSmokes,
          rescueSmokes: masteryStats.totalObservedRescueSmokes,
          smokeRescues: masteryStats.totalObservedSmokeRescues,
          revives: totalRevCount,
          trades: totalTradeKills,
          supps: totalSuppCount,
          enemyTeamWipes: masteryStats.totalTeamWipes,
          initiative: { attempts: totalInitiativeAttempts, success: totalInitiativeSuccess }
        },
        baitCount: totalBaitCount, isolation: isolationVisual
      },
      mapStats: mapStatsResult,
      trends: trendsData
    };

    // Remove legacy fields before hashing so the identity matches exactly the
    // visuals that are emitted and persisted below.
    if (precomputedVisuals.roleInfo) {
      const ri = precomputedVisuals.roleInfo as any;
      delete ri.specialMetrics;
      delete ri.luckTrend;
      delete ri.circleLuck;
      delete ri.vehicleMastery;
    }

    // roleInfo.verdict·evidenceAmount는 같은 입력에서 계산하는 화면 설명이며 v2 AI 입력에 들어가지 않는다.
    // 설명 문구만 바뀐 경우 기존 요약 캐시를 다시 생성하지 않도록 hash에서는 제외한다.
    const roleInfoForHash = Object.fromEntries(Object.entries(precomputedVisuals.roleInfo).filter(([key]) => key !== "verdict" && key !== "evidenceAmount"));
    const matchIdsHash = buildSummaryCacheHash({
      selectionKey,
      bestSelectionKey,
      latestScoreSelectionKey,
      systemPrompt: promptLines.join("\n"),
      userPrompt,
      precomputedVisuals: { ...precomputedVisuals, roleInfo: roleInfoForHash },
    });

    // Parse model/cache output strictly before any language sanitizer runs.
    // The old extraction path used jsonrepair and could turn malformed model
    // output into a successful/cacheable response.  Debate evidence is
    // normalized first, then coaching prose is sanitized while stat label and
    // value fields remain byte-for-byte untouched. Benchmark language is
    // guarded per metric so a partial row cannot leak NULL comparisons while
    // an observed metric (for example, damage) remains usable.
    const sanitizeSummaryPayload = (value: unknown): unknown => {
      if (typeof value === "string") {
        const sanitized = sanitizeAiCoachingLanguageText(value);
        return sanitizeUnsupportedAiSummaryBenchmarkLanguage(sanitized, canonicalEvidence, { allowedMode: mainModeName });
      }
      if (Array.isArray(value)) return value.map((item) => sanitizeSummaryPayload(item));
      if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        const sanitizedRecord = Object.fromEntries(
          Object.entries(record).map(([key, item]) => [
            key,
            key === "userStats" || key === "benchmarkStats"
              ? item
              : sanitizeSummaryPayload(item),
          ]),
        );
        if (Array.isArray(record.debateIssues)) {
          const neutralIssue = "검증된 경기 지표를 바탕으로 분석합니다.";
          sanitizedRecord.debateIssues = record.debateIssues.map((issue, issueIndex) => {
              if (!issue || typeof issue !== "object") return sanitizeSummaryPayload(issue);

              const issueRecord = issue as Record<string, unknown>;
              const sanitizedIssue = sanitizeSummaryPayload(issue) as Record<string, unknown>;
              const sanitizedTopic = typeof sanitizedIssue.topic === "string"
                ? sanitizedIssue.topic.trim()
                : "";
              const rawTopicHasForeignMode = typeof issueRecord.topic === "string"
                && hasUnsupportedAiSummaryMode(issueRecord.topic, mainModeName);
              const topic = sanitizedTopic
                && sanitizedTopic !== neutralIssue
                && !rawTopicHasForeignMode
                ? sanitizedTopic
                : autoTopics[issueIndex] || "분석 항목";
              const question = typeof issueRecord.question === "string"
                ? sanitizeAiCoachingLanguageText(issueRecord.question)
                : "";

              if (hasUnsupportedAiSummaryMode(issue, mainModeName)) {
                return {
                  ...sanitizedIssue,
                  topic,
                  question: sanitizeAiSummaryDebateQuestion("", topic),
                  kindOpinion: neutralIssue,
                  spicyOpinion: neutralIssue,
                  reason: neutralIssue,
                  evaluation: neutralIssue,
                  userStats: [],
                  benchmarkStats: [],
                };
              }
              const userStats = sanitizedIssue.userStats;
              const benchmarkStats = sanitizedIssue.benchmarkStats;
              sanitizedIssue.topic = topic;
              sanitizedIssue.question = sanitizeAiSummaryDebateQuestion(
                question,
                topic,
                canonicalEvidence,
                {
                  allowedMode: mainModeName,
                  userStats,
                  benchmarkStats,
                },
              );
              return sanitizedIssue;
            });
        }
        return sanitizedRecord;
      }
      return value;
    };

    const canonicalizeFinalJson = (raw: string): string | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        return null;
      }

      const normalized = normalizeAiSummaryDebatePayload(parsed, {
        canonicalEvidence,
      });
      if (!normalized) return null;
      // 이 함수는 새 응답 저장과 캐시 읽기에 모두 쓰이므로 판단 문자열 정책도 여기서 함께 적용한다.
      return JSON.stringify(sanitizeLegacySummaryJudgment(sanitizeSummaryPayload(normalized)));
    };

    timing.stage("promptBuild", Date.now() - promptStartedAt);
    const cacheStartedAt = Date.now();
    // Cache lookup must happen after every effective prompt/visual/benchmark
    // input is computed, but before requiring a Gemini key or constructing a
    // model. This keeps cache hits usable during key outages.
    if (!force) {
      if (isRouteAborted()) return abortResponse();
      try {
        const { data: cached, error: cacheErr } = await awaitWithAbort(supabase
          .from("player_ai_summary_cache")
          .select("ai_result")
          .eq("player_id", lowerNickname)
          .eq("platform", cachePlatform)
          .eq("match_ids_hash", matchIdsHash)
          .eq("prompt_version", AI_SUMMARY_CACHE_VERSION)
          .abortSignal(routeSignal.signal)
          .maybeSingle(), routeSignal.signal);

        if (isRouteAborted()) return abortResponse();
        if (!cacheErr && cached && cached.ai_result) {
          const cachedData = cached.ai_result as any;
          const cachedFinalCandidate = typeof cachedData.final === "string"
            ? cachedData.final
            : JSON.stringify(cachedData.final ?? "");
          const cachedIdResult = useIdCards ? normalizeIdFinal(cachedData.providerFinal) : null;
          const canonicalCachedFinal = useIdCards
            ? cachedIdResult?.cacheable ? JSON.stringify(cachedIdResult.final) : null
            : typeof cachedFinalCandidate === "string" ? canonicalizeFinalJson(cachedFinalCandidate) : null;
          if (canonicalCachedFinal) {
            timing.setStage("cacheLookup", { ms: Date.now() - cacheStartedAt, result: "hit" });
            recordOutcome({ modelName: "gemini-cache" });
            const encoder = new TextEncoder();
            const stream = new ReadableStream({
              start(controller) {
                // The final debate text is cacheable, but visuals describe the
                // freshly recomputed match/benchmark inputs for this request.
                // Never replay stale cached visuals alongside a valid final.
                controller.enqueue(encoder.encode(JSON.stringify({ type: "visuals", data: precomputedVisuals }) + "\n"));
                if (useIdCards) controller.enqueue(encoder.encode(JSON.stringify({ type: "cards", data: serverCards }) + "\n"));
                controller.enqueue(encoder.encode(JSON.stringify({ type: "final", data: canonicalCachedFinal }) + "\n"));
                controller.enqueue(encoder.encode(JSON.stringify({ type: "done", valid: true }) + "\n"));
                controller.close();
              }
            });
            return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
          }
          // A cache row written with an empty/invalid final payload is not a
          // successful hit. Skip it so the normal Gemini/error path decides
          // what to return, and never expose or persist the malformed JSON.
          console.warn("[AI-SUMMARY] Ignoring malformed summary cache final");
        }
      } catch (dbErr) {
        console.warn("[AI-SUMMARY] Cache lookup failed:", dbErr);
      }
    }

    timing.setStage("cacheLookup", force
      ? { ms: 0, result: "skipped" }
      : { ms: Date.now() - cacheStartedAt, result: "miss" });
    if (isRouteAborted()) return abortResponse();
    // 차단 스위치는 캐시 적중 뒤에 둔다. 적중한 요약은 계속 돌려주고, 새 생성만 막는다.
    if (isAiGenerationDisabled()) {
      if (useIdCards) {
        return factsOnlyResponse(AI_GENERATION_DISABLED_ERROR_CODE, AI_GENERATION_DISABLED_MESSAGE, 0, {
          error: AI_GENERATION_DISABLED_ERROR_CODE,
          timingOutcome: "generation_disabled",
        }, false);
      }
      recordOutcome({ error: AI_GENERATION_DISABLED_ERROR_CODE, errorCode: AI_GENERATION_DISABLED_ERROR_CODE, timingOutcome: "generation_disabled" });
      return NextResponse.json({ error: AI_GENERATION_DISABLED_MESSAGE, errorCode: AI_GENERATION_DISABLED_ERROR_CODE, retryable: false }, { status: 503 });
    }
    const geminiApiKey = process.env.GOOGLE_GEMINI_API_KEY;
    if (!geminiApiKey) {
      if (useIdCards) return factsOnlyResponse(undefined, undefined, undefined, { error: "No API Key", errorCode: "configuration" });
      recordOutcome({ error: "No API Key", errorCode: "configuration" });
      return NextResponse.json({ error: "No API Key" }, { status: 500 });
    }

    // 기본 provider는 GOOGLE_GENERATIVE_AI_API_KEY를 읽으므로 이 route의 키를 명시적으로 넘긴다.
    const googleProvider = createGoogle({ apiKey: geminiApiKey });
    const modelsToTry = GEMINI_MODELS_TO_TRY;
    let streamResult: any = null;
    let providerStreamIterator: AsyncIterator<any> | null = null;
    let prefixText = "";
    let selectedModelAttemptSignalCleanup: (() => void) | null = null;

    const safetySettings = [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
    ];

    const generationStartedAt = Date.now();
    const generationBudgetMs = Math.min(
      AI_SUMMARY_TOTAL_TIMEOUT_MS,
      Math.max(0, routeDeadlineAt - generationStartedAt),
    );
    if (generationBudgetMs <= 0 || isRouteAborted()) return abortResponse();

    const generationDeadlineAt = generationStartedAt + generationBudgetMs;
    const generationDeadlineController = new AbortController();
    const generationDeadlineTimer = setTimeout(
      () => generationDeadlineController.abort(),
      generationBudgetMs,
    );
    const generationSignal = composeAbortSignals([
      routeSignal.signal,
      generationDeadlineController.signal,
    ]);
    const overallSignal = generationSignal.signal;
    let generationSignalCleaned = false;
    const cleanupGeneration = () => {
      if (generationSignalCleaned) return;
      generationSignalCleaned = true;
      clearTimeout(generationDeadlineTimer);
      generationSignal.cleanup();
      selectedModelAttemptSignalCleanup?.();
      selectedModelAttemptSignalCleanup = null;
    };
    let generationTimedOut = false;
    let modelTimeoutObserved = false;
    let providerRateLimited = false;
    // 응답이 시작된 첫 모델을 확정한다. 응답 도중 끊긴 경우 남은 후보로 다시 호출한다.
    const openFirstPart = async (candidates: readonly string[]) => {
      for (const modelName of candidates) {
        const remainingGenerationMs = generationDeadlineAt - Date.now();
        if (remainingGenerationMs <= 0 || overallSignal.aborted || request.signal.aborted) {
          generationTimedOut = true;
          break;
        }

        const modelAttemptStartedAt = Date.now();
        const modelAttemptController = new AbortController();
        const modelAttemptBudgetMs = Math.min(AI_SUMMARY_MODEL_TIMEOUT_MS, remainingGenerationMs);
        let modelAttemptTimedOut = false;
        const modelAttemptTimer = setTimeout(
          () => {
            modelAttemptTimedOut = true;
            modelTimeoutObserved = true;
            modelAttemptController.abort();
          },
          modelAttemptBudgetMs,
        );
        const modelAttemptSignal = composeAbortSignals([
          generationSignal.signal,
          modelAttemptController.signal,
        ]);
        const markModelAttemptTimeout = () => {
          modelAttemptTimedOut = true;
        };
        let preserveModelAttemptSignal = false;
        try {
          const aiSdkResult = streamText({
            model: googleProvider(modelName),
            system: promptLines.join("\n"),
            prompt: userPrompt,
            temperature: 0.75,
            maxOutputTokens: 2500,
            output: Output.json(),
            // 실패 시 같은 모델을 재시도하지 않고 기존처럼 바로 다음 모델로 넘긴다.
            maxRetries: 0,
            // 숫자 timeout은 호출 전체 시간이라 긴 생성을 끊는다. 모델별 제한은 응답 시작까지만
            // modelAttemptSignal로 적용하고, 이후는 전체 생성 예산이 관리한다.
            abortSignal: modelAttemptSignal.signal,
            providerOptions: { google: { safetySettings } },
          });
          modelAttemptController.signal.addEventListener("abort", markModelAttemptTimeout, { once: true });

          // streamText는 provider 오류를 던지지 않고 stream의 error part로 전달한다.
          // 응답 시작(start-step) 전 오류·시간 초과는 기존 SDK의 스트림 생성 실패처럼 다음 모델로 넘기고,
          // 응답이 시작되면 이 모델로 확정해 나머지 part는 응답 스트림에서 읽는다.
          const iterator = aiSdkResult.stream[Symbol.asyncIterator]();
          let started = false;
          let startedText = "";
          while (!started) {
            const nextPromise = iterator.next();
            nextPromise.catch(() => undefined);
            const abortPromise = createAbortPromise(modelAttemptSignal.signal);
            let nextResult: IteratorResult<any>;
            try {
              nextResult = await Promise.race([nextPromise, abortPromise.promise]) as IteratorResult<any>;
            } finally {
              abortPromise.cleanup();
            }
            if (modelAttemptSignal.signal.aborted) {
              iterator.return?.()?.catch(() => undefined);
              throw new Error("AI summary model attempt aborted");
            }
            if (nextResult.done) throw new Error("AI summary provider stream ended before a response");
            const part = nextResult.value;
            if (part?.type === "error") throw part.error ?? new Error("AI summary provider stream failed");
            if (part?.type === "start-step" || part?.type === "text-delta") {
              if (part.type === "text-delta") startedText = String(part.text ?? "");
              started = true;
            }
          }

          streamResult = aiSdkResult;
          providerStreamIterator = iterator;
          prefixText = startedText;
          selectedModelName = modelName;
          timing.attempt({ model: modelName, outcome: "ok", ms: Date.now() - modelAttemptStartedAt });
          preserveModelAttemptSignal = true;
          selectedModelAttemptSignalCleanup = modelAttemptSignal.cleanup;
          providerUsageTask = Promise.resolve(aiSdkResult.usage).then((usage) => { if (streamResult === aiSdkResult) providerUsage = usage; }).catch(() => undefined);
          break;
        } catch (err: any) {
          const errorMessage = String(err?.message || "");
          providerRateLimited ||= isProviderRateLimited(err);
          const providerTimedOut = err?.name === "TimeoutError"
            || /timeout|timed out/i.test(errorMessage);
          const providerAborted = err?.name === "AbortError"
            || /request aborted/i.test(errorMessage);
          if (!overallSignal.aborted && !request.signal.aborted) {
            timing.attempt({
              model: modelName,
              outcome: modelAttemptTimedOut || providerTimedOut || providerAborted
                ? "first_part_timeout"
                : isProviderRateLimited(err) ? "rate_limited" : "provider_error",
              ms: Date.now() - modelAttemptStartedAt,
            });
          }
          if (overallSignal.aborted || request.signal.aborted) {
            generationTimedOut = true;
            streamResult = null;
            break;
          }
          if (modelAttemptTimedOut) {
            modelTimeoutObserved = true;
            streamResult = null;
            console.warn(`[AI-SUMMARY] Model ${modelName} timed out; trying next...`);
            continue;
          }
          if (providerTimedOut || providerAborted) {
            modelTimeoutObserved = true;
            streamResult = null;
            console.warn(`[AI-SUMMARY] Model ${modelName} provider timeout/abort; trying next...`);
            continue;
          }
          console.warn(`[AI-SUMMARY] Model ${modelName} failed (${errorMessage}), trying next...`);
        } finally {
          clearTimeout(modelAttemptTimer);
          modelAttemptController.signal.removeEventListener("abort", markModelAttemptTimeout);
          if (!preserveModelAttemptSignal) modelAttemptSignal.cleanup();
        }
      }
    };
    await openFirstPart(modelsToTry);

    timing.stage("geminiFirstPart", Date.now() - generationStartedAt);
    if (generationTimedOut || isRouteAborted() || (modelTimeoutObserved && !streamResult)) {
      cleanupGeneration();
      // 첫 파트 전에 실패한 경로다. 사유에 모델별 결과를 남겨 스트림 도중 실패와 구분한다.
      if (useIdCards && !isRouteAborted()) return factsOnlyResponse("PUBG_AI_ROUTE_TIMEOUT", "AI 요약 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.", undefined, {
        error: `first_part: ${timing.describeAttempts() || "no_attempt"}`,
        timingOutcome: "first_part_timeout",
      });
      return abortResponse();
    }
    if (!streamResult && providerRateLimited && useIdCards) {
      cleanupGeneration();
      return factsOnlyResponse("PUBG_AI_RATE_LIMITED", "AI 요청이 잠시 몰렸습니다. 1분 후 다시 시도해 주세요.", AI_SUMMARY_RATE_LIMIT_RETRY_AFTER_SECONDS);
    }
    if (!streamResult) cleanupGeneration();

    const encoder = new TextEncoder();
    const response = new Response(new ReadableStream({
      cancel(reason) {
        if (!streamAbortController.signal.aborted) streamAbortController.abort(reason);
      },
      async start(controller) {
        let aiResponseText = "";
        let finishReason: string | null = null;
        let validationFailed = false;
        let validationReasons: string[] = [];
        let diagnosticCode: string | undefined;
        let diagnosticReason: string | undefined;
        try {
          if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");

          // [V45.0] 구형 필드 잔재 강제 제거 (Sanitization)
          if (precomputedVisuals.roleInfo) {
            const ri = precomputedVisuals.roleInfo as any;
            delete ri.specialMetrics;
            delete ri.luckTrend;
            delete ri.circleLuck;
            delete ri.vehicleMastery;
          }

          // 1. 비주얼 데이터 우선 전송
          controller.enqueue(encoder.encode(JSON.stringify({ type: "visuals", data: precomputedVisuals }) + "\n"));
          if (useIdCards) controller.enqueue(encoder.encode(JSON.stringify({ type: "cards", data: serverCards }) + "\n"));

          // 4. Gemini 스트리밍 결과 처리 (모델 확정 단계에서 먼저 읽은 텍스트부터 이어 붙인다)
          while (streamResult && providerStreamIterator) {
            const iterator = providerStreamIterator;
            aiResponseText = prefixText;
            finishReason = null;
            let providerStreamError: unknown = null;

            try {
              while (true) {
                if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");
                const nextPromise = iterator.next();
                // If the route signal wins the race, retain a rejection handler
                // on the SDK iterator so a later provider rejection is observed.
                nextPromise.catch(() => undefined);
                const abortPromise = createAbortPromise(generationSignal.signal);
                let nextResult: IteratorResult<any>;
                try {
                  nextResult = await Promise.race([nextPromise, abortPromise.promise]) as IteratorResult<any>;
                } finally {
                  abortPromise.cleanup();
                }
                if (generationSignal.signal.aborted || isRouteAborted()) {
                  throw new Error("AI summary request was aborted");
                }
                if (nextResult.done) break;
                const part = nextResult.value;
                if (part?.type === "error") throw part.error ?? new Error("AI summary provider stream failed");
                if (part?.type === "text-delta" && typeof part.text === "string") aiResponseText += part.text;
                if (part?.type === "finish-step" && part.usage) providerUsage = part.usage;
                if (part?.type === "finish") {
                  if (typeof part.finishReason === "string") finishReason = part.finishReason;
                  if (part.totalUsage) providerUsage = part.totalUsage;
                }
              }
            } catch (streamErr) {
              // AI 글은 다 모은 뒤 한 번에 보내므로 도중 오류여도 사용자에게 보낸 글이 없다.
              // Gemini 과부하 503은 짧은 글 뒤에도 오므로 provider 오류는 다음 모델로 한 번 넘긴다.
              if (generationSignal.signal.aborted || isRouteAborted() || providerRetryFrom) throw streamErr;
              providerStreamError = streamErr;
            } finally {
              timing.stage("geminiTotal", Date.now() - generationStartedAt);
              if (generationSignal.signal.aborted || isRouteAborted()) {
                try {
                  const returnPromise = iterator.return?.();
                  returnPromise?.catch(() => undefined);
                } catch {
                  // Iterator cleanup is best effort after cancellation.
                }
              }
            }

            if (providerStreamError) {
              providerRetryFrom = selectedModelName;
              providerRetryError = providerStreamError;
              timing.settleLastAttempt(isProviderRateLimited(providerStreamError) ? "rate_limited" : "provider_error");
              console.warn(`[AI-SUMMARY] Model ${providerRetryFrom} stream failed after ${aiResponseText.length} chars (${String((providerStreamError as any)?.message || providerStreamError)}), trying next...`);
              try {
                iterator.return?.()?.catch(() => undefined);
              } catch {
                // 실패한 스트림 정리는 best effort다.
              }
              selectedModelAttemptSignalCleanup?.();
              selectedModelAttemptSignalCleanup = null;
              streamResult = null;
              providerStreamIterator = null;
              aiResponseText = "";
              await openFirstPart(modelsToTry.slice(modelsToTry.findIndex((name) => name === providerRetryFrom) + 1));
              if (!streamResult) throw providerStreamError;
              continue;
            }

            // Gemini가 OTHER로 생성을 중간에 멈추면 JSON이 완성되지 않는다. 다음 후보 모델로 한 번만 다시 생성한다.
            if (finishReason !== "other" || truncationRetryFrom) break;
            truncationRetryFrom = selectedModelName;
            truncatedUsage = providerUsage;
            providerUsage = {};
            timing.settleLastAttempt("truncated");
            selectedModelAttemptSignalCleanup?.();
            selectedModelAttemptSignalCleanup = null;
            streamResult = null;
            providerStreamIterator = null;
            aiResponseText = "";
            await openFirstPart(modelsToTry.slice(modelsToTry.findIndex((name) => name === truncationRetryFrom) + 1));
          }

          if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");
          // 다시 연 모델이 빈 응답으로 끝나면 검증 실패보다 처음 provider 오류가 실제 원인이다.
          if (providerRetryError && !aiResponseText.trim()) throw providerRetryError;

          // [V54.4] 최종 데이터 정제 및 단일 chunk 전송
          // An empty provider stream is an invalid generation. Let the error
          // path emit the neutral provider-error contract and skip persistence.
          const finalResult = aiResponseText;
          const idResult = useIdCards ? normalizeIdFinal(finalResult, (code, reason) => {
            if (streamResult) { diagnosticCode = code; diagnosticReason = reason; }
          }) : null;
          const validJsonString = useIdCards ? idResult ? JSON.stringify(idResult.final) : null : canonicalizeFinalJson(finalResult);
          validationReasons = idResult?.rejectReasons ?? [];

          if (validJsonString) {
            if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");
            // [V54.3] 'chunk' 대신 'final' 타입을 사용하여 데이터 중복 방지
            controller.enqueue(encoder.encode(JSON.stringify({
              type: "final",
              data: validJsonString
            }) + "\n"));

            // 검증된 카드만 부분 완료로 제공하며, 해석이 하나도 없으면 실패한다.
            if (useIdCards && !idResult?.usable) {
              validationFailed = true;
              throw new Error(`AI card interpretation did not pass validation: ${formatAiRouteReasons(validationReasons) || "malformed"}`);
            }
            const partial = useIdCards && !idResult?.cacheable;
            if (partial) console.warn("[AI-SUMMARY] Partial interpretation:", idResult?.rejectReasons.join(","));
            // 모델 대사가 칸 검증을 통과해 실제로 쓰인 비율. 배포 전후 비교용 운영 로그다.
            if (idResult) console.info("[AI-SUMMARY] dialogue_adoption", JSON.stringify({ requestId, ...idResult.dialogueAdoption }));

            // 3. Write to DB Cache
            if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");
            const persistenceSignal = streamResult ? generationSignal.signal : routeSignal.signal;
            const persistStartedAt = Date.now();
            let persistStatus: "ok" | "failed" | "skipped" = partial ? "skipped" : "ok";
            // 부분 완료는 같은 키의 완성본 캐시를 덮어쓰지 않도록 저장하지 않는다.
            if (!partial) try {
              const savePromise = supabase
                .from("player_ai_summary_cache")
                .upsert({
                    player_id: lowerNickname,
                    platform: cachePlatform,
                    match_ids_hash: matchIdsHash,
                    prompt_version: AI_SUMMARY_CACHE_VERSION,
                    ai_result: {
                      visuals: precomputedVisuals,
                      final: validJsonString,
                      ...(useIdCards ? { schemaVersion: 2, providerFinal: finalResult } : {}),
                    },
                    updated_at: new Date().toISOString()
                  }, { onConflict: "player_id,platform,match_ids_hash,prompt_version" })
                .abortSignal(persistenceSignal);
              const saveAbort = createAbortPromise(persistenceSignal);
              let saveResult: { error?: any };
              try {
                saveResult = await Promise.race([savePromise, saveAbort.promise]) as { error?: any };
              } finally {
                saveAbort.cleanup();
              }
              if (isRouteAborted() || persistenceSignal.aborted) throw new Error("AI summary request was aborted");
              const saveErr = saveResult?.error;
              if (saveErr) throw saveErr;
            } catch (saveErr: any) {
              if (isRouteAborted() || persistenceSignal.aborted) throw new Error("AI summary request was aborted");
              persistStatus = "failed";
              console.error("[AI-SUMMARY] Failed to write cache to DB:", saveErr.message || saveErr);
            }
            timing.setStage("persist", { ms: Date.now() - persistStartedAt, status: persistStatus });

            // 3. 완료 신호
            if (isRouteAborted() || generationSignal.signal.aborted) throw new Error("AI summary request was aborted");
            controller.enqueue(encoder.encode(JSON.stringify({ type: "done", valid: true,
              ...(partial ? { partial: true, retryAfterSeconds: AI_SUMMARY_PARTIAL_RETRY_AFTER_SECONDS } : {}),
            }) + "\n"));
            recordOutcome({ status: partial ? "partial" : "success",
              actionDrops: idResult?.actionDropReasons,
              ...(partial ? {
                errorCode: "validation",
                errorMessage: formatAiRouteReasons(idResult?.rejectReasons ?? []),
                reasons: idResult?.rejectReasons,
              } : {}),
            });
          } else {
            validationFailed = useIdCards && Boolean(streamResult);
            if (!diagnosticCode) diagnosticCode = streamResult ? "parse" : "model";
            // 원문 없이 문법/구조 오류, 출력 잘림을 구분한다.
            throw new Error(`${diagnosticCode === "schema" ? `AI response schema invalid: ${diagnosticReason}` : "No valid JSON extracted from AI response"} (length=${aiResponseText.length}, finishReason=${finishReason ?? "unknown"}${truncationRetryFrom ? `, retriedFrom=${truncationRetryFrom}` : ""})`);
          }
        } catch (e: any) {
          // Consumer cancellation already closes the Web Stream. It is normal
          // lifecycle cleanup, not an AI failure and not a place to emit a
          // terminal record into the now-closed controller.
          if (isStreamCancelled() || request.signal.aborted) {
            if (selectedModelName) recordOutcome({ status: "cancelled", errorCode: "cancelled", errorMessage: "Client cancelled AI summary response" });
            return;
          }
          try {
            console.error("[AI-SUMMARY-STREAM-ERROR] Critical failure during stream generation:", e?.message || e);
          } catch {
            // Logging is best effort and must never prevent the terminal record.
          }
          const isAbortFailure = isRouteAborted() || generationSignal.signal.aborted || e?.name === "AbortError";
          const isRateLimited = !isAbortFailure && isProviderRateLimited(e);
          const errorCode = isAbortFailure
            ? request.signal.aborted
              ? "PUBG_AI_CANONICAL_NOT_READY"
              : "PUBG_AI_ROUTE_TIMEOUT"
            : validationFailed ? "PUBG_AI_VALIDATION_FAILED" : isRateLimited ? "PUBG_AI_RATE_LIMITED" : "PUBG_AI_PROVIDER_ERROR";
          const errorMessage = isAbortFailure
            ? request.signal.aborted
              ? "canonical match analysis is not ready"
              : "AI summary request timed out"
            : validationFailed ? "AI 해석의 근거를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요."
              : isRateLimited ? "AI 요청이 잠시 몰렸습니다. 1분 후 다시 시도해 주세요." : AI_SUMMARY_PROVIDER_ERROR_MESSAGE;
          if (selectedModelName) {
            if (isAbortFailure) timing.settleLastAttempt("stream_deadline");
            else if (!validationFailed) timing.settleLastAttempt(isRateLimited ? "rate_limited" : "provider_error");
          }
          // 스트림 도중 데드라인은 같은 PUBG_AI_ROUTE_TIMEOUT 코드라도 사유 접두로 첫 파트 전 실패와 구분한다.
          if (isAbortFailure && !request.signal.aborted) {
            recordOutcome({ error: `stream_deadline: ${selectedModelName || "unselected"}`, errorCode, timingOutcome: "stream_deadline" });
          } else {
            recordOutcome({ error: e, errorCode: diagnosticCode || (validationFailed ? "validation" : errorCode), reasons: validationFailed ? validationReasons : undefined });
          }

          const errorRecord = {
            type: "error",
            error: errorMessage,
            errorCode,
            // 검증 탈락은 생성 결과에 따라 달라지므로 대기 후 다시 생성할 수 있다.
            retryable: true,
            retryAfterSeconds: isRateLimited ? AI_SUMMARY_RATE_LIMIT_RETRY_AFTER_SECONDS : AI_SUMMARY_RETRY_AFTER_SECONDS,
          };
          const doneRecord = {
            type: "done",
            valid: false,
            error: errorMessage,
            errorCode,
            retryable: true,
            retryAfterSeconds: isRateLimited ? AI_SUMMARY_RATE_LIMIT_RETRY_AFTER_SECONDS : AI_SUMMARY_RETRY_AFTER_SECONDS,
          };
          const enqueueRecord = (record: Record<string, unknown>) => {
            try {
              controller.enqueue(encoder.encode(JSON.stringify(record) + "\n"));
            } catch (enqueueError) {
              try {
                console.error("[AI-SUMMARY-STREAM-ERROR] Failed to emit terminal record:", enqueueError);
              } catch {
                // The consumer may already have closed the stream.
              }
            }
          };

          // Always attempt the terminal done record, even if emitting the
          // preceding error record throws or another error handler fails.
          try {
            enqueueRecord(errorRecord);
          } finally {
            enqueueRecord(doneRecord);
          }
        } finally {
          cleanupGeneration();
          cleanupRouteDeadline();
          if (!isStreamCancelled()) {
            try {
              controller.close();
            } catch {
              // The consumer may close the body between the final guard and
              // close(). All producer work is already cleaned up above.
            }
          }
        }
      }
    }), {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Content-Type-Options": "nosniff"
      }
    });
    streamOwnsRouteDeadline = true;
    return response;
  } catch (error: any) {
    if (isRouteAborted()) return abortResponse();
    const dependencyFailure = classifySummaryDependencyFailure(error);
    if (dependencyFailure) return summaryDependencyResponse(dependencyFailure);
    console.error("[AI-SUMMARY] CRITICAL ERROR:", error.message || error);
    recordOutcome({ error });
    return NextResponse.json({ error: "AI 요약을 만들지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  } finally {
    if (!streamOwnsRouteDeadline) cleanupRouteDeadline();
  }
}
