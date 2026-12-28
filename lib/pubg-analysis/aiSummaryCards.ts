import { summaryCardSpicyJab, SUMMARY_STRONG_JAB_PATTERN, toSummarySpicyBanmal } from "./spicyPunchlines";
import { AI_SUMMARY_COMPARISON_POLICY, AI_SUMMARY_HIGHER_IS_BETTER, PER_MATCH_AVERAGE_RATES, summaryComparisonHoldReason, isSummaryComparisonSimilar, summaryMinMeaningfulGap } from "./aiSummaryDebate";
import { hasUnsupportedSummaryInference, sanitizeSummaryInferenceText, hasUnsupportedSummaryAdvice, sanitizeSummaryAdviceText, summaryAdviceRuleId, summaryInferenceRuleId } from "./aiSummaryJudgment";
import { COACHING_JUDGMENT_WITHHELD, findDisallowedLatinWords, requiresRescueOpportunityEvidence } from "./aiCoachingQuality";
import { COMBAT_ATTRIBUTION_CALCULATION_VERSION, ISOLATION_NEAREST_CALCULATION_VERSION, POSITION_FRESHNESS_CALCULATION_VERSION } from "./constants";
import type { duelCase, SummaryCardScene } from "./aiSummaryScenes";

/**
 * Server-owned card composition for the v2 AI summary contract.
 *
 * This module intentionally has no framework, database, or provider imports.
 * The route builds the evidence catalog, the provider supplies prose and
 * references, and both the route and browser boundary can validate the same
 * assembled card shape.
 */

export const AI_SUMMARY_CARD_VERSION = 2 as const;

export type SummaryTopicId =
  | "firepower"
  | "initiative"
  | "duel"
  | "trade_backup"
  | "utility"
  | "positioning"
  | "survival";

export type SummaryDataStatus = "comparable" | "user_only" | "unavailable";
export type SummaryAnalysisStatus = "pending" | "ready" | "unavailable";

export interface SummaryEvidence {
  id: string;
  metricId: string;
  label: string;
  userValue: string | null;
  benchmarkValue: string | null;
  /** Unrounded values in the same units as display values; absent on older cards. */
  userNumericValue?: number | null;
  benchmarkNumericValue?: number | null;
  benchmarkLabel: string;
  benchmarkTier?: string;
  unit: string;
  status: SummaryDataStatus;
  unavailableReason?: string;
  sampleCount: number | null;
  /** Matches with complete observations for this metric; absent on older cards. */
  userMatchCount?: number;
  /**
   * Matches in the user population on an older calculation version. Present only
   * on calculation-5 comparison metrics; such a row must never be comparable.
   */
  legacyCalculationMatchCount?: number;
  numerator?: number | null;
  denominator?: number | null;
}

// The public contract intentionally names this input type separately from the
// server-owned output, even though its fields are the same minus id/status.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface SummaryEvidenceInput extends Omit<SummaryEvidence, "id" | "status"> {}

export interface SummaryEvidenceContext {
  contextId: string;
  gameMode: string;
  matchType: string;
  tier: string | null;
  userMatchCount: number;
  benchmarkSampleCount: number | null;
  filterVersion: number;
  populationVersion: number;
}

export interface SummaryCard {
  topicId: SummaryTopicId;
  topic: string;
  question: string;
  debateQuestion?: string;
  evidenceIds: string[];
  evidence: SummaryEvidence[];
  context: SummaryEvidenceContext;
  dataStatus: SummaryDataStatus;
  analysisStatus: SummaryAnalysisStatus;
  analysisReason?: string;
  kindOpinion: string;
  spicyOpinion: string;
  /** 매운맛 반박에 대한 다정 코치의 재반박·인정. 판정이 없는 카드와 이전 캐시에는 없다. */
  counterOpinion?: string;
  /** 판정 방향과 맞는 경기 장면 근거. 서버가 기록에서 고르며 맞는 장면이 없으면 없다. */
  scene?: SummaryCardScene;
  matchCase?: string;
  reason: string;
  evaluation: string;
  winner: "kind" | "spicy" | "draw" | null;
}

export const SUMMARY_TOPIC_DEFINITIONS: Readonly<Record<SummaryTopicId, {
  topic: string;
  metricIds: readonly string[];
  defaultQuestion: string;
}>> = {
  firepower: { topic: "화력", metricIds: ["damage_average", "kills_average"], defaultQuestion: "화력에 대한 두 코치의 평가는?" },
  initiative: { topic: "교전 주도권", metricIds: ["initiative_rate", "pressure_index", "reaction_latency", "counter_failure_rate"], defaultQuestion: "교전 주도권에 대한 두 코치의 평가는?" },
  duel: { topic: "1:1 결정력", metricIds: ["duel_win_rate", "solo_kill_share"], defaultQuestion: "1:1 결정력에 대한 두 코치의 평가는?" },
  trade_backup: { topic: "기절 후 대응", metricIds: ["knock_response", "backup_latency"], defaultQuestion: "기절 후 대응에 대한 두 코치의 평가는?" },
  utility: { topic: "유틸리티 활용", metricIds: ["utility_throws", "utility_smokes", "utility_lethal_throws"], defaultQuestion: "유틸리티 활용에 대한 두 코치의 평가는?" },
  positioning: { topic: "포지셔닝", metricIds: ["isolation_average"], defaultQuestion: "포지셔닝에 대한 두 코치의 평가는?" },
  survival: { topic: "생존 운영", metricIds: ["death_phase", "survival_time"], defaultQuestion: "생존 운영에 대한 두 코치의 평가는?" },
};

type MetricDefinition = {
  topicId: SummaryTopicId;
  unit: string;
};

/**
 * These IDs deliberately match the canonical keys already used by the v1
 * label matcher.  The card contract never resolves a provider label to one of
 * these keys; this table only validates server-owned catalog records.
 */
const METRIC_DEFINITIONS: Readonly<Record<string, MetricDefinition>> = {
  damage_average: { topicId: "firepower", unit: "" },
  kills_average: { topicId: "firepower", unit: "" },
  initiative_rate: { topicId: "initiative", unit: "%" },
  pressure_index: { topicId: "initiative", unit: "" },
  reaction_latency: { topicId: "initiative", unit: "s" },
  counter_failure_rate: { topicId: "initiative", unit: "%" },
  duel_win_rate: { topicId: "duel", unit: "%" },
  solo_kill_share: { topicId: "duel", unit: "%" },
  knock_response: { topicId: "trade_backup", unit: "%" },
  backup_latency: { topicId: "trade_backup", unit: "s" },
  utility_throws: { topicId: "utility", unit: "회" },
  utility_smokes: { topicId: "utility", unit: "회" },
  utility_lethal_throws: { topicId: "utility", unit: "회" },
  isolation_average: { topicId: "positioning", unit: "" },
  death_phase: { topicId: "survival", unit: "" },
  survival_time: { topicId: "survival", unit: "" },
};

/** 대표 지표를 보조하는 지표. 카드 근거에 함께 보이지만 주제 선택·승자·강도·칭호에는 쓰지 않는다. */
export const AUXILIARY_METRIC_IDS: ReadonlySet<string> = new Set(["kills_average", "survival_time", "knock_response"]);

/**
 * 비교 평균과 견주지 않고 관측값만 보이는 지표. 솔로 킬 비중은 높이려면 혼자 싸우라는 말이 되기 쉬워 비교하지 않는다.
 * 1:1 승률은 비교 평균과 같은 경기별 승률 평균으로 바꿔 비교한다(2026-12-09).
 */
export const OBSERVATION_ONLY_METRIC_IDS: ReadonlySet<string> = new Set(["solo_kill_share"]);
const OBSERVATION_ONLY_REASON = "관측 카드라 비교 평균과 견주지 않습니다.";

const TOPIC_ID_BY_LABEL: Readonly<Record<string, SummaryTopicId>> = Object.fromEntries(
  Object.entries(SUMMARY_TOPIC_DEFINITIONS).map(([topicId, definition]) => [definition.topic, topicId as SummaryTopicId]),
) as Record<string, SummaryTopicId>;

/**
 * 계산 5에서 의미가 바뀐 비교 지표(benchmarkLookup.ts CALCULATION_5_REDEFINED_METRICS)에 대응하는 카드 지표.
 * 비교 평균은 계산 5 이상 행만 쓰므로, 개인 값도 계산 5 이상 경기만으로 집계된 때만 비교한다.
 */
export const CALCULATION_5_COMPARISON_METRIC_IDS: ReadonlySet<string> = new Set([
  "initiative_rate",
  "pressure_index",
  "reaction_latency",
  "counter_failure_rate",
  "duel_win_rate",
  "solo_kill_share",
  "backup_latency",
]);

/** 위 지표의 비교 평균 키(ObservedBenchmark, 계산 5에서 의미가 바뀐 지표 전체). 프롬프트 비교 게이트에 쓴다. */
export const CALCULATION_5_BENCHMARK_KEYS: readonly string[] = [
  "avgInitiativeRate",
  "avgPressureIndex",
  "avgFirstReplyLatency",
  "avgCounterFailureRate",
  "avgDuelWinRate",
  "avgSoloKillRate",
  "avgTradeRate",
  "avgTradeLatency",
  "avgSmokeRate",
  "avgReviveRate",
  "avgTeamWipes",
  "avgReversalRate",
  "avgCounterLatency",
];

/** 계산 7에서 의미가 바뀐 위치 지표(benchmarkLookup.ts CALCULATION_7_REDEFINED_METRICS)에 대응하는 카드 지표. */
export const CALCULATION_6_COMPARISON_METRIC_IDS: ReadonlySet<string> = new Set([
  "isolation_average",
]);

/** 계산 6에서 의미가 바뀐 최소 아군 거리의 비교 평균 키. 비교 평균은 계산 6 이상 행만 쓴다. */
export const CALCULATION_6_BENCHMARK_KEYS: readonly string[] = [
  "avgMinDist",
];

/** 계산 7에서 의미가 바뀐 고립 지수의 비교 평균 키. 비교 평균은 계산 7 행만 쓴다. */
export const CALCULATION_7_BENCHMARK_KEYS: readonly string[] = [
  "avgIsolationIndex",
];

/** 계산 버전에 따라 비교 평균을 막을 수 있는 카드 지표인지. */
export function isCalculationGatedMetric(metricId: string): boolean {
  return CALCULATION_5_COMPARISON_METRIC_IDS.has(metricId) || CALCULATION_6_COMPARISON_METRIC_IDS.has(metricId);
}

/**
 * 개인 입력 경기 중 지표 정의가 바뀌기 전 계산(minimum 미만) 경기 수. 버전이 없는 경기도 이전 계산으로 본다(보수적 처리).
 * 기본값은 계산 5 지표 기준이다. 고립 지수는 ISOLATION_NEAREST_CALCULATION_VERSION을 넘긴다.
 */
export function countPriorCalculationMatches(
  matches: readonly unknown[],
  minimum: number = COMBAT_ATTRIBUTION_CALCULATION_VERSION,
): number {
  return matches.filter((match) => !isRecord(match) || !(Number(match.calculationVersion) >= minimum)).length;
}

/** 위치 지표(고립 지수) 기준의 이전 계산 경기 수. 계산 7부터 고립 지수 정의가 같다. */
export function countPriorPositionCalculationMatches(matches: readonly unknown[]): number {
  return countPriorCalculationMatches(matches, ISOLATION_NEAREST_CALCULATION_VERSION);
}

/**
 * 입력 경기에 정의가 바뀌기 전 계산이 섞였을 때 떼야 하는 비교 평균 키.
 * 계산 5 지표는 계산 5 미만, 최소 아군 거리는 계산 6 미만, 고립 지수는 계산 7 미만 경기가 섞이면 뗀다.
 */
export function redefinedBenchmarkKeysForMatches(matches: readonly unknown[]): string[] {
  return [
    ...(countPriorCalculationMatches(matches) > 0 ? CALCULATION_5_BENCHMARK_KEYS : []),
    ...(countPriorCalculationMatches(matches, POSITION_FRESHNESS_CALCULATION_VERSION) > 0 ? CALCULATION_6_BENCHMARK_KEYS : []),
    ...(countPriorPositionCalculationMatches(matches) > 0 ? CALCULATION_7_BENCHMARK_KEYS : []),
  ];
}

/**
 * 이전 계산 경기가 섞인 입력에서 정의가 바뀐 비교 지표의 비교 평균을 떼고, 행에 이전 계산 경기 수를 남긴다.
 * 계산 5 지표는 priorCalculationMatchCount, 위치 지표는 priorPositionMatchCount를 쓴다. 개인 값과 다른 지표의 비교는 그대로 둔다.
 */
export function applyCalculationVersionGuard(
  evidence: readonly SummaryEvidenceInput[],
  priorCalculationMatchCount: number,
  priorPositionMatchCount = 0,
): SummaryEvidenceInput[] {
  return evidence.map((row) => {
    const priorCount = CALCULATION_6_COMPARISON_METRIC_IDS.has(row.metricId)
      ? priorPositionMatchCount
      : CALCULATION_5_COMPARISON_METRIC_IDS.has(row.metricId) ? priorCalculationMatchCount : 0;
    return priorCount > 0
      ? {
        ...row,
        benchmarkValue: null,
        benchmarkNumericValue: null,
        sampleCount: null,
        legacyCalculationMatchCount: priorCount,
      }
      : { ...row };
  });
}

const COMPARISON_QUESTION_SUFFIX = "은 비슷한 조건 평균과 비교해 어떤가?";
const UNAVAILABLE_COPY = "AI 해석을 표시할 수 없습니다.";
const UNAVAILABLE_REASON = "비교 근거가 없어 AI 해석을 제공할 수 없습니다.";
const MISSING_DATA_REASON = "비교에 필요한 데이터가 없습니다.";
const DIVISION_BY_ZERO_REASON = "분모가 없어 측정할 수 없습니다.";
const SAFE_SIGNATURE = "AI 전술 분석";
const SAFE_SIGNATURE_SUB = "검증된 경기 지표를 바탕으로 분석합니다.";
const SAFE_VERDICT = "검증된 경기 지표를 바탕으로 분석합니다.";

const DISPLAY_VALUE_PATTERN = /^\s*([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+))\s*(%|ms|밀리초|s|secs?|초|m|미터|회|횟수)?\s*$/iu;
const NEUTRAL_TEXTS = new Set([
  COACHING_JUDGMENT_WITHHELD,
  "검증된 경기 지표를 바탕으로 분석합니다.",
  "검증된 경기 지표를 바탕으로 분석합니다",
  UNAVAILABLE_COPY,
  MISSING_DATA_REASON,
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOwnKey<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isSummaryTopicId(value: unknown): value is SummaryTopicId {
  return typeof value === "string" && hasOwnKey(SUMMARY_TOPIC_DEFINITIONS, value);
}

function metricDefinitionForId(metricId: string): MetricDefinition | undefined {
  return hasOwnKey(METRIC_DEFINITIONS, metricId) ? METRIC_DEFINITIONS[metricId] : undefined;
}

function topicDefinitionForId(topicId: unknown): (typeof SUMMARY_TOPIC_DEFINITIONS)[SummaryTopicId] | undefined {
  return isSummaryTopicId(topicId) ? SUMMARY_TOPIC_DEFINITIONS[topicId] : undefined;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value.trim() : null;
}

function finiteNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function finiteNonNegativeInteger(value: unknown): number | null {
  const number = finiteNonNegativeNumber(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

function cloneContext(context: SummaryEvidenceContext): SummaryEvidenceContext {
  return {
    contextId: context.contextId,
    gameMode: context.gameMode,
    matchType: context.matchType,
    tier: context.tier,
    userMatchCount: context.userMatchCount,
    benchmarkSampleCount: context.benchmarkSampleCount,
    filterVersion: context.filterVersion,
    populationVersion: context.populationVersion,
  };
}

function validateContext(value: unknown): SummaryEvidenceContext | null {
  if (!isRecord(value)) return null;
  const contextId = nonEmptyString(value.contextId);
  const gameMode = nonEmptyString(value.gameMode);
  const matchType = nonEmptyString(value.matchType);
  const userMatchCount = finiteNonNegativeInteger(value.userMatchCount);
  const filterVersion = finiteNonNegativeInteger(value.filterVersion);
  const populationVersion = finiteNonNegativeInteger(value.populationVersion);
  if (!contextId || !gameMode || !matchType || userMatchCount === null || filterVersion === null || populationVersion === null) {
    return null;
  }

  const tier = value.tier === null ? null : nonEmptyString(value.tier);
  if (value.tier !== null && !tier) return null;
  const benchmarkSampleCount = value.benchmarkSampleCount === null
    ? null
    : finiteNonNegativeInteger(value.benchmarkSampleCount);
  if (value.benchmarkSampleCount !== null && benchmarkSampleCount === null) return null;

  return {
    contextId,
    gameMode,
    matchType,
    tier,
    userMatchCount,
    benchmarkSampleCount,
    filterVersion,
    populationVersion,
  };
}

function parseDisplayValue(value: string, expectedUnit: string): number | null {
  const match = value.match(DISPLAY_VALUE_PATTERN);
  if (!match) return null;
  const number = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(number) || number < 0) return null;
  const rawUnit = (match[2] || "").toLocaleLowerCase();
  const normalizedUnit = rawUnit === "밀리초" ? "ms"
    : rawUnit === "secs" || rawUnit === "sec" || rawUnit === "초" ? "s"
      : rawUnit === "미터" ? "m"
        : rawUnit === "횟수" ? "회"
          : rawUnit;
  if (normalizedUnit !== expectedUnit) return null;
  if (expectedUnit === "%" && number > 100) return null;
  return number;
}

function rawValueMatchesDisplay(raw: number | null, display: string | null, unit: string): boolean {
  if (raw === null) return display === null;
  if (display === null) return false;
  const displayed = parseDisplayValue(display, unit);
  return displayed !== null && displayed === Number(raw.toFixed(unit === "%" ? 1 : 2));
}

// 입력 단계의 방어선. 정의가 바뀐 비교 지표에 이전 계산 경기가 섞였으면 비교 평균과 표본 수를 버리고 개인 값만 남긴다.
function withCalculationVersionGuard(input: SummaryEvidenceInput): SummaryEvidenceInput | null {
  const priorCount = input.legacyCalculationMatchCount === undefined
    ? 0
    : finiteNonNegativeInteger(input.legacyCalculationMatchCount);
  if (priorCount === null) return null;
  if (priorCount === 0 || !isCalculationGatedMetric(String(input.metricId))) return input;
  return {
    ...input,
    benchmarkValue: null,
    benchmarkNumericValue: null,
    sampleCount: null,
    legacyCalculationMatchCount: priorCount,
  };
}

function normalizeEvidenceInput(
  rawInput: SummaryEvidenceInput,
  contextId: string,
): SummaryEvidence | null {
  if (!isRecord(rawInput)) return null;
  const input = withCalculationVersionGuard(rawInput);
  if (!input) return null;
  const metricId = nonEmptyString(input.metricId);
  const metric = metricId ? metricDefinitionForId(metricId) : undefined;
  const label = nonEmptyString(input.label);
  const benchmarkLabel = optionalString(input.benchmarkLabel);
  const unit = typeof input.unit === "string" ? input.unit.trim() : null;
  if (!metricId || !metric || !label || benchmarkLabel === null || unit === null || unit !== metric.unit) return null;

  const sampleCount = input.sampleCount === null
    ? null
    : finiteNonNegativeInteger(input.sampleCount);
  if (input.sampleCount !== null && sampleCount === null) return null;

  const rawUserValue = input.userValue === null ? null : nonEmptyString(input.userValue);
  const rawBenchmarkValue = input.benchmarkValue === null ? null : nonEmptyString(input.benchmarkValue);
  if (input.userValue !== null && !rawUserValue) return null;
  if (input.benchmarkValue !== null && !rawBenchmarkValue) return null;

  const numerator = input.numerator === null || input.numerator === undefined
    ? null
    : finiteNonNegativeNumber(input.numerator);
  const denominator = input.denominator === null || input.denominator === undefined
    ? null
    : finiteNumber(input.denominator);
  if ((input.numerator !== null && input.numerator !== undefined && numerator === null)
    || (input.denominator !== null && input.denominator !== undefined && denominator === null)) {
    return null;
  }

  for (const key of ["userNumericValue", "benchmarkNumericValue"] as const) {
    const raw = input[key];
    if (raw !== undefined && raw !== null && (typeof raw !== "number" || finiteNonNegativeNumber(raw) === null || (unit === "%" && raw > 100))) return null;
  }
  const userMatchCount = input.userMatchCount === undefined ? undefined : finiteNonNegativeInteger(input.userMatchCount);
  if (userMatchCount === null) return null;
  const id = `${contextId}:${metricId}`;
  const base: SummaryEvidence = {
    id,
    metricId,
    label,
    userValue: rawUserValue,
    benchmarkValue: rawBenchmarkValue,
    benchmarkLabel: benchmarkLabel || "",
    ...(typeof input.benchmarkTier === "string" && input.benchmarkTier ? { benchmarkTier: input.benchmarkTier } : {}),
    unit,
    status: "unavailable",
    sampleCount,
    ...(userMatchCount !== undefined ? { userMatchCount } : {}),
    ...(input.unavailableReason ? { unavailableReason: String(input.unavailableReason).trim() } : {}),
    ...(input.legacyCalculationMatchCount !== undefined ? { legacyCalculationMatchCount: input.legacyCalculationMatchCount } : {}),
    ...(input.userNumericValue !== undefined ? { userNumericValue: input.userNumericValue } : {}),
    ...(input.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: input.benchmarkNumericValue } : {}),
    ...(numerator !== null ? { numerator } : {}),
    ...(denominator !== null ? { denominator } : {}),
  };

  // A zero denominator means there was no opportunity to observe a rate. It
  // must never become a fabricated 0% row, even if the caller sent "0%".
  if (denominator !== null && denominator <= 0) {
    return {
      ...base,
      userValue: null,
      benchmarkValue: null,
      ...(base.userNumericValue !== undefined ? { userNumericValue: null } : {}),
      ...(base.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
      status: "unavailable",
      unavailableReason: base.unavailableReason || DIVISION_BY_ZERO_REASON,
    };
  }

  if (rawUserValue !== null && parseDisplayValue(rawUserValue, metric.unit) === null) {
    return {
      ...base,
      userValue: null,
      benchmarkValue: null,
      ...(base.userNumericValue !== undefined ? { userNumericValue: null } : {}),
      ...(base.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
      status: "unavailable",
      unavailableReason: base.unavailableReason || MISSING_DATA_REASON,
    };
  }
  if (rawBenchmarkValue !== null && parseDisplayValue(rawBenchmarkValue, metric.unit) === null) {
    return {
      ...base,
      userValue: null,
      benchmarkValue: null,
      ...(base.userNumericValue !== undefined ? { userNumericValue: null } : {}),
      ...(base.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
      status: "unavailable",
      unavailableReason: base.unavailableReason || MISSING_DATA_REASON,
    };
  }

  if (rawUserValue === null) {
    return {
      ...base,
      benchmarkValue: null,
      ...(base.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
      status: "unavailable",
      unavailableReason: base.unavailableReason || MISSING_DATA_REASON,
    };
  }
  const holdReason = summaryComparisonHoldReason(metricId, unit, userMatchCount, denominator);
  if (holdReason) {
    return { ...base, benchmarkValue: null, benchmarkNumericValue: null, sampleCount: null, status: "user_only", unavailableReason: holdReason };
  }
  if (rawBenchmarkValue === null) {
    return { ...base, status: "user_only" };
  }
  if (sampleCount === null || sampleCount <= 0) {
    // A missing benchmark cohort does not erase an observed user metric. Keep
    // the card user-only and drop the untrustworthy comparison value.
    return {
      ...base,
      benchmarkValue: null,
      ...(base.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
      status: "user_only",
    };
  }
  return { ...base, status: "comparable" };
}

function topicIdForName(value: unknown): SummaryTopicId | null {
  if (typeof value !== "string") return null;
  const label = value.trim();
  if (!hasOwnKey(TOPIC_ID_BY_LABEL, label)) return null;
  const topicId = TOPIC_ID_BY_LABEL[label];
  return isSummaryTopicId(topicId) ? topicId : null;
}

function topicQuestion(topicId: SummaryTopicId, dataStatus: SummaryDataStatus): string {
  const definition = topicDefinitionForId(topicId);
  if (!definition) return "";
  // 기절 후 대응은 비교하지 않고 백업 속도만 비교한다. 질문이 비교 대상과 어긋나지 않게 한다.
  if (topicId === "trade_backup" && dataStatus === "comparable") return "팀원을 눕힌 적을 잡는 속도는 비슷한 조건 평균과 비교해 어떤가?";
  return dataStatus === "comparable" && topicId !== "utility"
    ? `${definition.topic}${COMPARISON_QUESTION_SUFFIX}`
    : definition.defaultQuestion;
}

const COUNTER_DEBATE = "먼저 맞혔을 때와 먼저 맞았을 때, 어느 쪽이 더 강했을까?";
const PRESSURE_DEBATE = "압박 지수는 높은데 선제 타격 성공률은 낮다면, 주도권을 잡았다고 볼 수 있을까?";
const DEBATE_QUESTIONS: Record<string, readonly [string, string]> = {
  damage_average: ["평균 피해량이 얼마나 앞섰고, 화력을 강점으로 볼 수 있을까?", "평균 피해량은 비슷한 조건의 평균보다 얼마나 낮았을까?"],
  initiative_rate: ["먼저 맞힌 교전에서 승기를 얼마나 잘 잡았을까?", "먼저 맞힌 교전의 성공률은 얼마나 아쉬웠을까?"],
  pressure_index: ["상대를 압박한 정도는 얼마나 돋보였을까?", "교전에서 상대에게 준 압박은 얼마나 부족했을까?"],
  reaction_latency: ["첫 반격까지 걸린 시간은 얼마나 빨랐을까?", "첫 반격까지 얼마나 더 걸렸을까?"],
  counter_failure_rate: ["먼저 맞고도 3초 안에 얼마나 잘 대응했을까?", "먼저 맞고 3초 안에 대응하지 못한 비율은 얼마나 높았을까?"],
  duel_win_rate: ["1:1 교전 승률을 이번 기록의 강점으로 볼 수 있을까?", "1:1 교전 승률은 비교 평균에 얼마나 못 미쳤을까?"],
  backup_latency: ["아군을 눕힌 적을 처치하기까지 얼마나 빨랐을까?", "아군을 눕힌 적을 처치하기까지 얼마나 더 걸렸을까?"],
  isolation_average: ["고립 지수는 비교 평균보다 얼마나 낮았을까?", "고립 지수는 비교 평균보다 얼마나 높았을까?"],
  death_phase: ["평균적으로 자기장 몇 단계까지 버텼을까?", "평균적으로 자기장 몇 단계나 일찍 탈락했을까?"],
};

function initiativeFocus(question?: string) {
  if (!question) return;
  if (question === PRESSURE_DEBATE) return "pressure";
  if (DEBATE_QUESTIONS.reaction_latency.includes(question)) return "reaction_latency";
  if (question === COUNTER_DEBATE || DEBATE_QUESTIONS.counter_failure_rate.includes(question)) return "counter_failure_rate";
}

// 판정에 실제로 쓰인 가장 큰 차이만 논점으로 삼는다. 보조·보류 지표는 제외한다.
function debateQuestion(evidence: SummaryEvidence[]): string | undefined {
  const ranked = evidence.flatMap(row => {
    const gap = favorableGap(row);
    return gap === null ? [] : [{ metric: row.metricId, gap }];
  }).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
  const best = ranked.find(row => row.gap > 0);
  const worst = ranked.find(row => row.gap < 0);
  if (best?.metric === "initiative_rate" && worst?.metric === "counter_failure_rate") return COUNTER_DEBATE;
  if (best?.metric === "pressure_index" && worst?.metric === "initiative_rate") return PRESSURE_DEBATE;
  const winner = serverWinner({ evidence });
  const first = winner === "kind" ? best : winner === "spicy" ? worst : undefined;
  return first && DEBATE_QUESTIONS[first.metric]?.[first.gap > 0 ? 0 : 1];
}

function cloneEvidence(evidence: SummaryEvidence): SummaryEvidence {
  return {
    ...evidence,
    ...(evidence.unavailableReason ? { unavailableReason: evidence.unavailableReason } : {}),
  };
}

function isObservedEvidence(evidence: SummaryEvidence): boolean {
  return evidence.userValue !== null && evidence.status !== "unavailable";
}

function dataStatusForEvidence(evidence: readonly SummaryEvidence[]): SummaryDataStatus {
  if (evidence.some((item) => item.status === "comparable")) return "comparable";
  if (evidence.some(isObservedEvidence)) return "user_only";
  return "unavailable";
}

function evidenceReason(evidence: readonly SummaryEvidence[]): string {
  return evidence.find((item) => item.unavailableReason)?.unavailableReason || MISSING_DATA_REASON;
}

function cloneCard(card: SummaryCard): SummaryCard {
  return {
    ...card,
    evidenceIds: [...card.evidenceIds],
    evidence: card.evidence.map(cloneEvidence),
    context: cloneContext(card.context),
  };
}

function unavailableCard(card: SummaryCard, reason: string): SummaryCard {
  return {
    ...cloneCard(card),
    analysisStatus: "unavailable",
    analysisReason: reason || UNAVAILABLE_REASON,
    kindOpinion: UNAVAILABLE_COPY,
    spicyOpinion: UNAVAILABLE_COPY,
    reason: UNAVAILABLE_COPY,
    evaluation: UNAVAILABLE_COPY,
    winner: null,
  };
}

function validateCardCatalog(cards: readonly SummaryCard[]): SummaryCard[] | null {
  if (!Array.isArray(cards) || cards.length !== 3) return null;
  const seenTopics = new Set<SummaryTopicId>();
  const cloned = cards.map((card) => {
    if (!isRecord(card)) return null;
    const topicId = isSummaryTopicId(card.topicId) ? card.topicId : null;
    if (!topicId || seenTopics.has(topicId)) return null;
    seenTopics.add(topicId);
    const topic = nonEmptyString(card.topic);
    const question = nonEmptyString(card.question);
    const context = validateContext(card.context);
    const evidence = Array.isArray(card.evidence) ? card.evidence : null;
    const evidenceIds = Array.isArray(card.evidenceIds) ? card.evidenceIds : null;
    if (!topic || !question || !context || !evidence || !evidenceIds) return null;
    const copiedEvidence: SummaryEvidence[] = [];
    const evidenceIdSet = new Set<string>();
    for (const rawEvidence of evidence) {
      const normalizedEvidence = validateSummaryEvidence(rawEvidence, topicId, context);
      if (!normalizedEvidence || evidenceIdSet.has(normalizedEvidence.id)) return null;
      evidenceIdSet.add(normalizedEvidence.id);
      copiedEvidence.push(normalizedEvidence);
    }
    const observedIds = copiedEvidence.filter(isObservedEvidence).map((item) => item.id);
    if (evidenceIds.some((id) => typeof id !== "string")
      || new Set(evidenceIds).size !== evidenceIds.length
      || evidenceIds.length !== observedIds.length
      || evidenceIds.some((id) => !observedIds.includes(id))) return null;
    const derivedDataStatus = dataStatusForEvidence(copiedEvidence);
    if (card.dataStatus !== derivedDataStatus) return null;
    const analysisStatus = card.analysisStatus;
    if (analysisStatus !== "pending" && analysisStatus !== "ready" && analysisStatus !== "unavailable") return null;
    const winner = card.winner === null || card.winner === "kind" || card.winner === "spicy" || card.winner === "draw"
      ? card.winner
      : undefined;
    if (winner === undefined || hasUnsupportedMixedWinner(winner, copiedEvidence)) return null;
    if (winner !== null && (derivedDataStatus !== "comparable" || analysisStatus !== "ready")) return null;
    if (derivedDataStatus === "unavailable" && analysisStatus !== "unavailable") return null;
    if (analysisStatus !== "ready" && winner !== null) return null;
    const kindOpinion = typeof card.kindOpinion === "string" ? card.kindOpinion : null;
    const spicyOpinion = typeof card.spicyOpinion === "string" ? card.spicyOpinion : null;
    const reason = typeof card.reason === "string" ? card.reason : null;
    const evaluation = typeof card.evaluation === "string" ? card.evaluation : null;
    if (kindOpinion === null || spicyOpinion === null || reason === null || evaluation === null) return null;
    if (analysisStatus === "ready") {
      if ([kindOpinion, spicyOpinion, reason, evaluation].some((text) => !nonEmptyString(text))) return null;
      if (isNeutralText(kindOpinion) || isNeutralText(spicyOpinion)) return null;
      if ([kindOpinion, spicyOpinion, reason, evaluation].some((text) => hasUnsupportedSummaryInference(text) || hasUnsupportedSummaryAdvice(text) || hasUnsupportedCardConclusion(text, { topicId, context, evidence: copiedEvidence }))) return null;
    }
    const expectedTopic = topicDefinitionForId(topicId)?.topic;
    if (!expectedTopic) return null;
    if (topic !== expectedTopic || question !== topicQuestion(topicId, derivedDataStatus)) return null;
    const focus = card.debateQuestion === undefined ? undefined : debateQuestion(copiedEvidence);

    const analysisReason = card.analysisReason === undefined ? undefined : nonEmptyString(card.analysisReason);
    if (card.analysisReason !== undefined && !analysisReason) return null;
    const rawScene = card.scene as unknown;
    const scene = rawScene === undefined ? undefined
      : isRecord(rawScene) && nonEmptyString(rawScene.matchId) && nonEmptyString(rawScene.clock) && nonEmptyString(rawScene.text)
        ? { matchId: rawScene.matchId as string, clock: rawScene.clock as string, text: rawScene.text as string } : null;
    if (scene === null || (scene && winner === null)) return null;
    const counterOpinion = card.counterOpinion === undefined ? undefined : nonEmptyString(card.counterOpinion);
    if (card.counterOpinion !== undefined && (!counterOpinion || winner === null
      || hasUnsupportedSummaryInference(counterOpinion) || hasUnsupportedSummaryAdvice(counterOpinion))) return null;
    return {
      topicId,
      topic,
      question,
      ...(focus && card.debateQuestion === focus ? { debateQuestion: focus } : {}),
      evidenceIds: [...evidenceIds],
      evidence: copiedEvidence,
      context,
      dataStatus: derivedDataStatus,
      analysisStatus,
      ...(analysisReason ? { analysisReason } : {}),
      kindOpinion,
      spicyOpinion,
      ...(counterOpinion ? { counterOpinion } : {}),
      ...(scene && topicId !== "initiative" ? { scene } : {}),
      ...(winner && focus && focus === card.debateQuestion && (initiativeFocus(focus) || (topicId === "duel" && DEBATE_QUESTIONS.duel_win_rate.includes(focus))) && nonEmptyString(card.matchCase)
        ? { matchCase: card.matchCase as string } : {}),
      reason,
      evaluation,
      winner,
    } satisfies SummaryCard;
  });
  if (cloned.some((card): card is null => card === null)) return null;
  const resolved = cloned as SummaryCard[];
  const contextKey = JSON.stringify(resolved[0].context);
  if (resolved.some((card) => JSON.stringify(card.context) !== contextKey)) return null;
  return resolved;
}

function validateSummaryEvidence(
  value: unknown,
  topicId: SummaryTopicId,
  context: SummaryEvidenceContext,
): SummaryEvidence | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyString(value.id);
  const metricId = nonEmptyString(value.metricId);
  const metric = metricId ? metricDefinitionForId(metricId) : undefined;
  const label = nonEmptyString(value.label);
  const benchmarkLabel = typeof value.benchmarkLabel === "string" ? value.benchmarkLabel.trim() : null;
  const unit = typeof value.unit === "string" ? value.unit.trim() : null;
  const status = value.status;
  const sampleCount = value.sampleCount === null ? null : finiteNonNegativeInteger(value.sampleCount);
  const userValue = value.userValue === null ? null : nonEmptyString(value.userValue);
  const benchmarkValue = value.benchmarkValue === null ? null : nonEmptyString(value.benchmarkValue);
  if (!id || !metricId || !metric || metric.topicId !== topicId || !label || benchmarkLabel === null || unit !== metric.unit
    || (value.sampleCount !== null && sampleCount === null)
    || (value.userValue !== null && !userValue)
    || (value.benchmarkValue !== null && !benchmarkValue)
    || !["comparable", "user_only", "unavailable"].includes(String(status))) return null;
  if (id !== `${context.contextId}:${metricId}`) return null;
  for (const key of ["userNumericValue", "benchmarkNumericValue"] as const) {
    const raw = value[key];
    if (raw !== undefined && raw !== null && (typeof raw !== "number" || finiteNonNegativeNumber(raw) === null || (unit === "%" && raw > 100))) return null;
  }
  if (value.userNumericValue !== undefined
    && !rawValueMatchesDisplay(value.userNumericValue as number | null, userValue, unit)) return null;
  if (value.benchmarkNumericValue !== undefined
    && !rawValueMatchesDisplay(value.benchmarkNumericValue as number | null, benchmarkValue, unit)) return null;
  const userMatchCount = value.userMatchCount === undefined ? undefined : finiteNonNegativeInteger(value.userMatchCount);
  if (userMatchCount === null || (userMatchCount !== undefined && userMatchCount > context.userMatchCount)
    || (userMatchCount === 0 && userValue !== null)) return null;
  const legacyCalculationMatchCount = value.legacyCalculationMatchCount === undefined
    ? undefined
    : finiteNonNegativeInteger(value.legacyCalculationMatchCount);
  if (legacyCalculationMatchCount === null
    || (legacyCalculationMatchCount !== undefined && legacyCalculationMatchCount > context.userMatchCount)) return null;
  const numerator = value.numerator === null || value.numerator === undefined ? null : finiteNonNegativeNumber(value.numerator);
  const denominator = value.denominator === null || value.denominator === undefined ? null : finiteNumber(value.denominator);
  if ((value.numerator !== null && value.numerator !== undefined && numerator === null)
    || (value.denominator !== null && value.denominator !== undefined && denominator === null)) return null;
  // 경기별 평균 비율(1:1 승률)은 합산 건수의 비율과 다를 수 있다. 건수는 전적 표시용이다.
  if (unit === "%" && typeof value.userNumericValue === "number" && !PER_MATCH_AVERAGE_RATES.has(metricId)
    && (numerator !== null || denominator !== null)
    && (numerator === null || denominator === null || denominator <= 0
      || Math.abs(value.userNumericValue - Math.min(100, numerator / denominator * 100)) > 1e-9)) {
    return null;
  }
  if (userValue !== null && parseDisplayValue(userValue, metric.unit) === null) return null;
  if (benchmarkValue !== null && parseDisplayValue(benchmarkValue, metric.unit) === null) return null;
  const derivedStatus: SummaryDataStatus = denominator !== null && denominator <= 0
    ? "unavailable"
    : userValue === null
      ? "unavailable"
      : benchmarkValue === null
        ? "user_only"
        : "comparable";
  if (status !== derivedStatus) return null;
  // 정의가 바뀐 비교 지표는 이전 계산 경기가 섞인 개인 값을 비교 근거로 쓸 수 없다. 비교 행으로 저장된 카드는 거부한다.
  if (legacyCalculationMatchCount && isCalculationGatedMetric(metricId)
    && (status === "comparable" || benchmarkValue !== null)) return null;
  if (derivedStatus === "unavailable" && userValue !== null) return null;
  if (derivedStatus === "comparable" && (sampleCount === null || sampleCount <= 0)) return null;
  if (derivedStatus === "user_only" && benchmarkValue !== null) return null;
  const unavailableReason = value.unavailableReason === undefined ? undefined : nonEmptyString(value.unavailableReason);
  if (value.unavailableReason !== undefined && !unavailableReason) return null;
  return {
    id,
    metricId,
    label,
    userValue,
    benchmarkValue,
    benchmarkLabel,
    ...(typeof value.benchmarkTier === "string" && value.benchmarkTier ? { benchmarkTier: value.benchmarkTier } : {}),
    unit,
    status: derivedStatus,
    ...(unavailableReason ? { unavailableReason } : {}),
    sampleCount,
    ...(userMatchCount !== undefined ? { userMatchCount } : {}),
    ...(legacyCalculationMatchCount !== undefined ? { legacyCalculationMatchCount } : {}),
    ...(value.userNumericValue !== undefined ? { userNumericValue: value.userNumericValue as number | null } : {}),
    ...(value.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: value.benchmarkNumericValue as number | null } : {}),
    ...(numerator !== null ? { numerator } : {}),
    ...(denominator !== null ? { denominator } : {}),
  };
}

// Necessary evidence for "strengths and weaknesses together": a card whose
// known comparisons are all strictly favourable cannot establish a weakness.
// Equal, unknown-direction and genuinely mixed evidence remain model-reviewed.
function hasUnsupportedMixedWinner(winner: SummaryCard["winner"], evidence: readonly SummaryEvidence[]): boolean {
  if (winner !== "draw") return false;
  const comparisons = evidence.filter((row) => row.status === "comparable");
  return comparisons.length > 0 && comparisons.every((row) => {
    const higherIsBetter = AI_SUMMARY_HIGHER_IS_BETTER[row.metricId];
    if (higherIsBetter === undefined || row.userValue === null || row.benchmarkValue === null) return false;
    if (isDisplayedEqual(row)) return false;
    const user = evidenceNumericValue(row, "user");
    const benchmark = evidenceNumericValue(row, "benchmark");
    return user !== null && benchmark !== null && (higherIsBetter ? user - benchmark > 1e-9 : benchmark - user > 1e-9);
  });
}

function isNeutralText(value: string): boolean {
  let remaining = value.trim();
  for (const neutral of NEUTRAL_TEXTS) remaining = remaining.split(neutral).join("");
  return !remaining.trim();
}

// 고립 지수는 유리·불리 방향을 정하지 않으므로 서버 문장 검사(validateBenchmarkDirection)가
// 다루지 않는다. 비교 평균보다 "높다/낮다"고 쓴 문장만 실제 수치와 맞는지 확인한다.
function hasContradictedIsolationClaim(text: string, row: SummaryEvidence): boolean {
  const user = evidenceNumericValue(row, "user");
  const benchmark = evidenceNumericValue(row, "benchmark");
  if (user === null || benchmark === null) return false;
  const equal = isSummaryComparisonSimilar(user, benchmark, row.unit, row.metricId) || isDisplayedEqual(row);
  for (const sentence of text.split(/(?<=[.!?。！？])\s+|\n+/u)) {
    if (!/고립\s*지수/u.test(sentence) || !/(?:비교\s*평균|평균보다|평균\s*대비|동일\s*티어)/u.test(sentence)) continue;
    const claimsHigher = /(?:높(?:습니다|다|아|고|게|은)|상회|초과)/u.test(sentence);
    const claimsLower = /(?:낮(?:습니다|다|아|고|게|은)|하회|미만)/u.test(sentence);
    if (claimsHigher === claimsLower) continue;
    if (equal || (claimsHigher ? user <= benchmark : user >= benchmark)) return true;
  }
  return false;
}

// 한 카드에서 우세한 지표가 있어도 다른 지표의 우열이나 행동 원인까지 입증하지는 않는다.
const OPINION_METRICS: ReadonlyArray<[string, RegExp]> = [
  ["initiative_rate", /선제\s*(?:타격|공격|사격)|선공/u],
  ["pressure_index", /압박/u],
  ["backup_latency", /백업\s*(?:속도|시간)|복수까지|빠르게\s*대응/u],
  ["knock_response", /기절\s*후\s*대응|복수\s*성공|(?:소생|부활|구출)\s*(?:성공\s*)?률|소생\s*성공/u],
  ["reaction_latency", /반격\s*(?:속도|시간|소요)/u],
  ["damage_average", /화력|피해량/u],
  ["duel_win_rate", /1:1\s*교전\s*승률/u],
  ["kills_average", /평균\s*킬/u],
  ["solo_kill_share", /단독\s*마무리\s*비율/u],
  ["death_phase", /사망\s*페이즈/u],
];

function groundedCoachLines(text: string, card: SummaryCard): string {
  return text.split(/(?<=[.!?。！？])\s+|\n+/u).filter(line => {
    if (/단정할 수 없|판단하기 어렵|비교하지 않|비교를 보류/u.test(line)) return true;
    if (/구경만\s*(?:하|했|한)|분주하게\s*움직인|백업\s*도착|합류\s*(?:하는\s*)?동선|주도권을\s*(?:완전히|전부|다)\s*내주/u.test(line)) return false;
    if (card.topicId === "firepower" && /투척|수류탄|연막/u.test(line)) return false;
    const judgement = /우위|우수|훌륭|탁월|잘했|안정적|높|낮|빠르|빠른|빠르게|느리|느린|늦|부족|아쉬|뒤처|앞서|앞섰|뛰어|좋|나쁘/u;
    return OPINION_METRICS.every(([id, pattern]) => {
      if (!pattern.test(line)) return true;
      const row = card.evidence.find(e => e.metricId === id);
      if (id === "initiative_rate" && (row?.numerator ?? 0) > 0 && /(?:선제\s*타격|선공)(?:은|을)?\s*(?:실패하고|못하고|못했)/u.test(line)) return false;
      return !judgement.test(line) || (!!row && isUnfavorable(row) !== null);
    });
  }).join(" ").trim();
}

/**
 * 카드 해석 문장이 걸린 결론 규칙의 식별자("conclusion:<id>")를 돌려준다. 걸리지 않으면 null이다.
 * 검사 순서는 기존 hasUnsupportedCardConclusion과 같다.
 */
function cardConclusionRuleId(text: string, card: Pick<SummaryCard, "topicId" | "context" | "evidence">): string | null {
  // A card's match population is server-owned, just like its metric values.
  const populations = Array.from(text.matchAll(/최근\s*(\d+)\s*(?:개\s*)?(?:판|경기)/gu));
  if (populations.some((match) => Number(match[1]) !== card.context.userMatchCount)) return "conclusion:population_mismatch";
  if (card.topicId === "positioning") {
    const comparable = card.evidence.find((row) => row.metricId === "isolation_average" && row.status === "comparable");
    if (comparable && hasContradictedIsolationClaim(text, comparable)) return "conclusion:isolation_contradiction";
  }
  if (card.topicId === "positioning"
    && !card.evidence.some((row) => row.metricId === "isolation_average" && row.status === "comparable")) {
    for (const sentence of text.split(/(?<=[.!?。！？])\s+|\n+/u)) {
      const conclusions = sentence.matchAll(/고립\s*지수(?:은|는|이|가)?\s*(?:다소\s*)?(?:높(?:게|아|은|습니다|다)|낮(?:게|아|은|습니다|다))|(?:높은|낮은)\s*고립\s*지수|대열[^.!?\n]{0,20}안정적으로\s*유지(?:하고|했|되)|안정적인\s*대열[^.!?\n]{0,25}(?:형성|유지)[^.!?\n]{0,25}(?:노력|엿보|있습니다)/gu);
      for (const conclusion of conclusions) {
        const tail = sentence.slice(conclusion.index + conclusion[0].length);
        if (/^(?:고|는|다고|다는)?\s*(?:(?:단정|판단|평가)할\s*수(?:는)?\s*없(?:습니다|다|어요|음)|(?:(?:단정|판단|평가)할\s*)?비교\s*근거(?:가|는)?\s*없(?:습니다|다|어요|음))[.!?。！？]?\s*$/u.test(tail)) continue;
        return "conclusion:isolation_unmeasured";
      }
    }
  }
  if (card.topicId !== "utility") return null;
  // 연막 구출은 평가하지 않으므로 구출 능력을 말하는 문장은 근거가 없다.
  if (requiresRescueOpportunityEvidence(text)) return "conclusion:rescue_opportunity_missing";
  // Counts establish use, not intent or an adequate frequency. Do not let
  // an old provider/template infer cover purpose or "few offensive throws"
  // from these observations, even when the referenced IDs are valid.
  return /(?:대부분|거의\s*(?:모두|전부)).*(?:연막|생존|엄폐)|(?:공격형|피해형)\s*투척(?:\s*시도)?(?:은|는|이|가)?\s*(?:매우\s*)?(?:적었|적습니다|부족했)|(?:생존|엄폐)(?:\s*(?:및|·|\/)?\s*(?:생존|엄폐))?용으로\s*(?:적극\s*)?(?:활용했|사용했)|보유량에\s*비해/u.test(text)
    ? "conclusion:utility_usage_claim"
    : null;
}

function hasUnsupportedCardConclusion(text: string, card: Pick<SummaryCard, "topicId" | "context" | "evidence">): boolean {
  return cardConclusionRuleId(text, card) !== null;
}

function sanitizeRequiredText(
  value: string,
  sanitizeText: (value: string) => string,
): { value: string; changed: boolean; empty: boolean } {
  try {
    const sanitized = sanitizeSummaryInferenceText(sanitizeSummaryAdviceText(sanitizeText(value)));
    if (typeof sanitized !== "string") return { value: "", changed: true, empty: true };
    const trimmed = sanitized.trim();
    return { value: trimmed, changed: trimmed !== value.trim(), empty: !trimmed };
  } catch {
    return { value: "", changed: true, empty: true };
  }
}

function safeActionItems(
  value: unknown,
  sanitizeText: (value: string) => string,
  hasUnsupportedMode: (value: unknown) => boolean,
): {
  items: Array<{ icon: string; title: string; desc: string }>;
  rejected: boolean;
  // 탈락한 항목의 사유 id(action_items:...). 결과 수용 여부와 무관한 기록용이다.
  dropped: string[];
} | null {
  if (!Array.isArray(value)) return null;
  const rejected = { value: false };
  const items: Array<{ icon: string; title: string; desc: string }> = [];
  const dropped: string[] = [];
  for (const rawItem of value) {
    if (!isRecord(rawItem)) {
      rejected.value = true;
      dropped.push("action_items:shape");
      continue;
    }
    const icon = nonEmptyString(rawItem.icon);
    const title = nonEmptyString(rawItem.title);
    const desc = nonEmptyString(rawItem.desc);
    if (!icon || !title || !desc) {
      rejected.value = true;
      dropped.push("action_items:shape");
      continue;
    }
    let itemRejected = isNeutralText(title) || isNeutralText(desc);
    // 사유는 탈락 판정 순서(모드, 중립, 정제 후 빈 문장)대로 처음 걸린 것을 쓴다.
    let itemReason: string | null = itemRejected ? "action_items:neutral" : null;
    try {
      // Check the provider's original action text as well as the sanitized
      // copy. A sanitizer must not make a foreign-mode action cacheable just
      // because it removed the marker before this validation.
      if (hasUnsupportedMode(title) || hasUnsupportedMode(desc)) {
        itemRejected = true;
        itemReason = itemReason ?? "action_items:mode";
      }
    } catch {
      itemRejected = true;
      itemReason = itemReason ?? "action_items:mode";
    }
    const sanitizedTitle = sanitizeRequiredText(title, sanitizeText);
    const sanitizedDesc = sanitizeRequiredText(desc, sanitizeText);
    if (sanitizedTitle.empty || sanitizedDesc.empty
      || isNeutralText(sanitizedTitle.value) || isNeutralText(sanitizedDesc.value)) {
      itemRejected = true;
      if (!itemReason) {
        const emptyText = sanitizedTitle.empty ? title : desc;
        itemReason = sanitizedTitle.empty || sanitizedDesc.empty
          ? `action_items:${proseRuleId(emptyText)}`
          : "action_items:neutral";
      }
    }
    try {
      if (hasUnsupportedMode(sanitizedTitle.value) || hasUnsupportedMode(sanitizedDesc.value)) {
        itemRejected = true;
        itemReason = itemReason ?? "action_items:mode";
      }
    } catch {
      itemRejected = true;
      itemReason = itemReason ?? "action_items:mode";
    }
    if (itemRejected) {
      rejected.value = true;
      dropped.push(itemReason ?? "action_items:neutral");
      continue;
    }
    items.push({
      icon,
      title: sanitizedTitle.value,
      desc: sanitizedDesc.value,
    });
  }
  return { items, rejected: rejected.value, dropped };
}

/**
 * 원문 문장에 걸린 추론·제안 규칙 id를 돌려준다. 걸린 규칙이 없으면 "empty"다.
 * 정제 뒤 빈 문장이 된 이유를 남길 때만 쓴다.
 */
function proseRuleId(text: string): string {
  return summaryInferenceRuleId(text) ?? summaryAdviceRuleId(text) ?? "empty";
}

export function buildSummaryCards(input: {
  topics: readonly string[];
  evidence: readonly SummaryEvidenceInput[];
  context: SummaryEvidenceContext;
}): SummaryCard[] {
  if (!input || !Array.isArray(input.topics) || input.topics.length !== 3 || !Array.isArray(input.evidence)) {
    return [];
  }
  const context = validateContext(input.context);
  if (!context) return [];

  const topicIds = input.topics.map(topicIdForName);
  if (topicIds.some((topicId): topicId is null => topicId === null)) return [];
  const resolvedTopicIds = topicIds as SummaryTopicId[];
  if (new Set(resolvedTopicIds).size !== resolvedTopicIds.length) return [];

  const evidenceByMetric = new Map<string, SummaryEvidence>();
  for (const rawEvidence of input.evidence) {
    // 캐시·외부 입력에 객체가 아닌 항목이 섞여도 건너뛴다. 타입 좁힘은 원래 입력 타입을 유지한다.
    if (!isRecord(rawEvidence as unknown)) continue;
    const normalized = normalizeEvidenceInput({ ...rawEvidence, userMatchCount: rawEvidence.userMatchCount ?? context.userMatchCount }, context.contextId);
    if (!normalized || (normalized.userMatchCount !== undefined && normalized.userMatchCount > context.userMatchCount)
      || (normalized.userMatchCount === 0 && normalized.userValue !== null)) continue;
    // An ID is scoped to a single metric/context. Keep the first server record
    // and never merge duplicate or denominator-ambiguous rows.
    if (!evidenceByMetric.has(normalized.metricId)) evidenceByMetric.set(normalized.metricId, normalized);
  }

  return resolvedTopicIds.map((topicId) => {
    // `topicIdForName` has already accepted this ID through the own-property
    // guard, so this typed lookup cannot resolve an inherited key.
    const definition = SUMMARY_TOPIC_DEFINITIONS[topicId];
    const topicEvidence = definition.metricIds
      .map((metricId) => evidenceByMetric.get(metricId))
      .filter((item): item is SummaryEvidence => Boolean(item))
      .map(cloneEvidence)
      .map((row) => OBSERVATION_ONLY_METRIC_IDS.has(row.metricId) ? observationOnlyEvidence(row) : row);
    const dataStatus = dataStatusForEvidence(topicEvidence);
    const focus = debateQuestion(topicEvidence);
    const observedIds = topicEvidence.filter(isObservedEvidence).map((item) => item.id);
    const analysisStatus: SummaryAnalysisStatus = dataStatus === "unavailable" ? "unavailable" : "pending";
    return {
      topicId,
      topic: definition.topic,
      question: topicQuestion(topicId, dataStatus),
      ...(focus ? { debateQuestion: focus } : {}),
      evidenceIds: observedIds,
      evidence: topicEvidence,
      context: cloneContext(context),
      dataStatus,
      analysisStatus,
      ...(dataStatus === "unavailable" ? { analysisReason: evidenceReason(topicEvidence) } : {}),
      kindOpinion: "",
      spicyOpinion: "",
      reason: "",
      evaluation: "",
      winner: null,
    } satisfies SummaryCard;
  });
}

/** 관측 카드의 근거는 비교값을 지우고 관측값만 남긴다. 승자·강도·칭호 계산이 이 행을 비교 근거로 쓰지 않는다. */
function observationOnlyEvidence(row: SummaryEvidence): SummaryEvidence {
  if (row.status !== "comparable") return row;
  return {
    ...row, benchmarkValue: null, sampleCount: null, status: "user_only", unavailableReason: OBSERVATION_ONLY_REASON,
    ...(row.benchmarkNumericValue !== undefined ? { benchmarkNumericValue: null } : {}),
  };
}

function evidenceNumericValue(row: SummaryEvidence, side: "user" | "benchmark"): number | null {
  const raw = side === "user" ? row.userNumericValue : row.benchmarkNumericValue;
  if (raw !== undefined) return raw;
  if (side === "user" && row.unit === "%" && row.numerator != null && row.denominator != null && row.denominator > 0) {
    return Math.min(100, row.numerator / row.denominator * 100);
  }
  const display = side === "user" ? row.userValue : row.benchmarkValue;
  return display === null ? null : parseDisplayValue(display, row.unit);
}

/** 값 뒤의 "과/와". 숫자는 읽는 소리(영·일·삼·육·칠·팔은 받침), 단위 기호(%·s·m)는 퍼센트·초·미터로 읽어 받침이 없다. */
export function withParticle(value: string | null): "과" | "와" {
  const last = (value ?? "").trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28 !== 0 ? "과" : "와";
  return "013678".includes(last) && last !== "" ? "과" : "와";
}

export function buildSummaryCardComparisonText(card: Pick<SummaryCard, "evidence">): string {
  return card.evidence.flatMap((row) => {
    if (AUXILIARY_METRIC_IDS.has(row.metricId)) return [];
    if (row.status !== "comparable" || row.userValue === null || row.benchmarkValue === null || !row.sampleCount
      || summaryComparisonHoldReason(row.metricId, row.unit, row.userMatchCount, row.denominator)) return [];
    const user = evidenceNumericValue(row, "user");
    const benchmark = evidenceNumericValue(row, "benchmark");
    if (user === null || benchmark === null) return [];
    const lastCharacter = row.label.charCodeAt(row.label.length - 1);
    const particle = lastCharacter >= 0xac00 && lastCharacter <= 0xd7a3 && (lastCharacter - 0xac00) % 28 === 0 ? "는" : "은";
    if (isDisplayedEqual(row) && Math.abs(user - benchmark) > 1e-9) {
      return [`${row.label}${particle} 표시 기준으로 비교 평균과 같습니다.`];
    }
    if (isSummaryComparisonSimilar(user, benchmark, row.unit, row.metricId) && Math.abs(user - benchmark) > 1e-9) return [`${row.label}${particle} 비교 평균과 비슷한 수준입니다.`];
    const equal = Math.abs(user - benchmark) <= 1e-9;
    const relation = row.unit === "s" ? user < benchmark ? "빠릅니다" : "느립니다" : user > benchmark ? "높습니다" : "낮습니다";
    return [`${row.label}${particle} 비교 평균${equal ? "과 같습니다" : `보다 ${relation}`}.`];
  }).join(" ");
}

function observationScope(card: SummaryCard): string {
  const comparable = card.evidence.filter(row => row.status === "comparable");
  const rows = comparable.length ? comparable : card.evidence.filter(isObservedEvidence);
  const counts = new Set(rows.map(row => row.userMatchCount ?? card.context.userMatchCount));
  const scope = counts.size === 1 ? `${[...counts][0]}경기`
    : rows.map(row => `${row.label} ${row.userMatchCount ?? card.context.userMatchCount}경기`).join(", ");
  const rates = rows.filter(row => row.unit === "%" && row.numerator != null && row.denominator != null && row.denominator > 0)
    .map(row => `${row.label} ${row.denominator}건 중 ${row.numerator}건`);
  return [scope, ...rates].filter(Boolean).join("; ");
}

/**
 * 판정이 없는 카드(1:1 관측 카드, 유틸리티 합계·비슷한 수준 카드)의 두 코치 의견. 비교 평균과 견주지 않고 내 관측값만 말한다.
 * 이전에는 두 코치가 같은 보류 사유("산식이 달라 비교 판정을 보류")만 되풀이해 토론 칸이 비었다. 관측값이 없으면 null이다.
 */
function observationOpinions(card: SummaryCard, comparison: string): { kind: string; spicy: string } | null {
  const row = (metricId: string) => card.evidence.find(item => item.metricId === metricId && isObservedEvidence(item));
  // 표시값만 있는 행도 쓴다(evidenceNumericValue가 표시값에서 수치를 복원한다). 횟수는 0 이상의 정수만 말한다.
  const count = (metricId: string) => {
    const found = row(metricId);
    const value = found ? evidenceNumericValue(found, "user") : null;
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
  };
  // 솔로에는 구출할 아군이 없어 팀 전용 점검 문장 대신 투척 시점 점검을 쓴다.
  const solo = /solo|솔로/iu.test(card.context.gameMode);
  const check = toSummarySpicyBanmal(card.topicId === "utility" && solo
    ? "다음 교전 전에 연막이나 투척물로 막을 수 있던 구간이 있었는지 확인하세요."
    : cardCheck(card.topicId));
  if (card.topicId === "duel") {
    const duel = row("duel_win_rate");
    const total = duel?.denominator, wins = duel?.numerator;
    if (!Number.isInteger(total) || !Number.isInteger(wins) || total! <= 0 || wins! < 0 || wins! > total!) return null;
    const losses = total! - wins!;
    const balance = wins! > losses ? "이긴 교전이 진 교전보다 많았습니다." : wins! < losses ? "진 교전이 이긴 교전보다 많았습니다." : "이긴 교전과 진 교전이 같았습니다.";
    return {
      kind: `1:1 교전 ${total}번 중 ${wins}번을 이겼습니다. ${balance}`,
      spicy: losses === 0 ? `1:1 ${total}번 붙어서 전부 이겼어. 이건 할 말이 없네.` : `1:1 ${total}번 붙어서 ${wins}번 이겼고 ${losses}번 졌어. ${check}`,
    };
  }
  if (card.topicId === "utility") {
    const throws = count("utility_throws"), smokes = count("utility_smokes"), lethal = count("utility_lethal_throws");
    const parts = [["연막", smokes], ["피해형 투척", lethal]]
      .flatMap(([label, value]) => typeof value === "number" ? [[label, value] as const] : []);
    const listed = (unit: string) => parts.map(([label, value]) => `${label} ${value}${unit}`).join(", ");
    const sum = parts.reduce((total, [, value]) => total + value, 0);
    // 세 지표는 따로 집계된다. 부분 합이 전체를 넘으면 "그중"으로 묶지 않고, 0회라고도 말하지 않는다.
    const nested = throws !== null && sum <= throws;
    const none = throws === 0 && sum === 0;
    const fact = none ? "이번 관측에서 투척물 기록이 없었습니다."
      : throws === null ? parts.length ? `${listed("회")}가 기록됐습니다.` : ""
      : !parts.length ? `투척물을 ${throws}회 던졌습니다.`
      : nested ? `투척물을 ${throws}회 던졌고, 그중 ${listed("회")}였습니다.` : `투척물 ${throws}회, ${listed("회")}가 따로 기록됐습니다.`;
    if (!fact) return null;
    const spicyFact = none ? "투척 기록이 없었어."
      : throws === null ? `${listed("번")}이야.`
      : !parts.length ? `투척은 ${throws}번이야.`
      : nested ? `투척 ${throws}번 중 ${listed("번")}이야.` : `투척 ${throws}번, ${listed("번")}이 따로 잡혔어.`;
    return {
      kind: [comparison, fact].filter(Boolean).join(" "),
      spicy: [comparison ? toSummarySpicyBanmal(comparison) : "", spicyFact, check].filter(Boolean).join(" "),
    };
  }
  return null;
}

/**
 * 모두 불리한 카드의 다정한 의견. 차이 크기에 따라 말을 나눈다.
 * 이전에는 차이와 상관없이 "… 지표는 이번 관측에서 비교 평균에 못 미쳤습니다."가 운영 화력 카드 39장에 똑같이 나왔다(2026-12-06).
 */
const PRESSURE_OPENING = "먼저 맞힌 뒤의 성과가 아쉬워도, 상대에게 준 압박까지 깎아내릴 이유는 없죠.";
const DUEL_OPENING = "승률만 보고 왜 졌는지 알 수는 없어요. 처음 피해를 주고받을 때 어디에 있었는지 볼까요?";
const SURVIVAL_OPENING = "그래도 언제 쓰러졌는지와 왜 쓰러졌는지는 따로 봐야 해요.";
// 모델이 자주 넘는 선을 카드 근거 옆에 적는다. 대사 필터(exceedsDebateEvidence)와 같은 기준이다.
const SPICY_GUIDES: Partial<Record<SummaryTopicId, string>> = {
  initiative: "이미 내가 먼저 맞힌 교전만 셉니다. 먼저 맞힌 뒤 성과와 압박의 차이만 비꼬세요. 압박에 준 점수를 마무리 성적에도 줄 수 있는지 다정 코치에게 되물어 보세요.",
  duel: "다정 코치에게 맞대결 결과를 두고 짧고 쉬운 말로 반문하세요. 성적표나 시험에 빗대지 마세요. 패인·승률 추세·선수 행동은 언급하지 마세요.",
  survival: "빠른 퇴장은 서버가 이미 설명합니다. 다정 코치에게 짧은 가정형 농담 하나로만 답하세요. 예를 들어 로비에 오래 있으면 무슨 황당한 일이 생길지 상상하세요. 로비에 간 횟수와 실제 상황은 쓰지 말고 가정형으로만 쓰세요.",
};

function weakKindOpinion(row: SummaryEvidence, intensity: SummaryIntensity | null): string {
  // 1:1은 주제 선정용 차이 보정과 별개로 실제 비교 방향과 표본을 알린다.
  if (row.metricId === "duel_win_rate") {
    const scope = row.userMatchCount ? `관측한 ${row.userMatchCount}경기의 ` : "";
    return `${scope}1:1 평균 승률은 비교 평균보다 낮습니다. ${DUEL_OPENING}`;
  }
  const comparison = buildSummaryCardComparisonText({ evidence: [row] });
  if (row.metricId === "death_phase") return `${comparison} ${SURVIVAL_OPENING}`;
  if (intensity === "weak") return `${comparison} 다음 경기에서도 같은 차이가 나는지 지켜보세요.`;
  if (intensity === "strong") return `${comparison} 차이가 커서 다음 경기에서 가장 먼저 살펴볼 지표입니다.`;
  return `${comparison} 이번 복기에서 짚어볼 만한 차이입니다.`;
}

function cardCheck(topicId: SummaryTopicId): string {
  const checks: Record<SummaryTopicId, string> = {
    firepower: "다음 교전이 끝난 뒤 피해를 주기 어려웠던 구간과 상대 위치를 확인한 시점을 돌아보세요.",
    initiative: "다음 교전 전 상대 위치와 빠져나올 경로를 확인하고, 교전 후 첫 대응 시점을 돌아보세요.",
    duel: "다음 교전이 끝난 뒤 상대 위치를 확인한 시점과 사격을 시작한 시점을 돌아보세요.",
    trade_backup: "아군이 교전할 때 함께 대응할 수 있는지 확인하고, 교전 후 합류가 어려웠던 구간을 돌아보세요.",
    utility: "다음 교전이 끝난 뒤 투척물을 던진 시점과 그 뒤의 교전 결과를 확인하세요.",
    positioning: "다음 교전 전에 팀원 위치와 함께 대응할 수 있는지 확인하세요.",
    survival: "다음 경기 종료 후 마지막 교전의 진입 시점과 빠져나올 경로를 돌아보세요.",
  };
  return checks[topicId];
}

// 비교 가능한 지표 중 비교 평균보다 불리한 방향이면 true, 유리하면 false, 판단할 수 없으면 null.
function isUnfavorable(row: SummaryEvidence): boolean | null {
  // 보조 지표는 수치만 보여 주고 유리·불리를 판정하지 않는다. 승자·강도·대사·행동·칭호가 모두 이 판정을 거치므로 여기서 막는다.
  if (AUXILIARY_METRIC_IDS.has(row.metricId)) return null;
  const isolation = row.metricId === "isolation_average";
  // 고립 지수는 낮을수록 팀과 붙어 다닌 것이다. 프롬프트와 다른 검증 규칙은 방향이 없는 지표로 다루므로 카드 판정에서만 쓴다.
  const higherIsBetter = isolation ? false : AI_SUMMARY_HIGHER_IS_BETTER[row.metricId];
  if (row.status !== "comparable" || higherIsBetter === undefined || summaryComparisonHoldReason(row.metricId, row.unit, row.userMatchCount, row.denominator)) return null;
  const user = evidenceNumericValue(row, "user");
  const benchmark = evidenceNumericValue(row, "benchmark");
  if (user === null || benchmark === null || isSummaryComparisonSimilar(user, benchmark, row.unit, row.metricId) || isDisplayedEqual(row)) return null;
  // 2.0 미만은 평균보다 높아도 양호한 대열로 해석한다(LOW ISOLATION LOGIC).
  if (isolation && user > benchmark && user < ISOLATION_GOOD_FORMATION_MAX) return null;
  return higherIsBetter ? user < benchmark : user > benchmark;
}

const ISOLATION_GOOD_FORMATION_MAX = 2;

// 판정·강도용 차이 척도. 비율 지표는 %p의 2배, 그 밖은 비교 평균 대비 상대 차이(%)를 쓴다.
// 2026-11-24 운영 요약 78건의 차이 분포(하위 25% 15, 중앙 26, 상위 25% 42)로 정했다.
export const SUMMARY_GAP_POLICY = { drawMax: 10, weakBelow: 15, strongAbove: 40 } as const;
export type SummaryIntensity = "weak" | "mid" | "strong";

/** 유리하면 양수, 불리하면 음수인 차이 크기. 판정할 수 없는 지표는 null. */
function favorableGap(row: SummaryEvidence): number | null {
  const unfavorable = isUnfavorable(row);
  if (unfavorable === null) return null;
  const user = evidenceNumericValue(row, "user")!, benchmark = evidenceNumericValue(row, "benchmark")!;
  // 비율은 %p 차이의 두 배를 크기로 쓰되, 의미 있는 차이를 넓게 잡은 지표(1:1 승률)는 그 폭에 맞춰 줄인다.
  const size = row.unit === "%"
    ? Math.abs(user - benchmark) * 2 * AI_SUMMARY_COMPARISON_POLICY.percentagePointGap / summaryMinMeaningfulGap(benchmark, row.unit, row.metricId)
    : Math.abs(user - benchmark) / Math.max(Math.abs(benchmark), 1e-9) * 100;
  return unfavorable ? -size : size;
}

/** 카드의 가장 큰 불리 차이와 가장 큰 유리 차이로 놀림·칭찬 강도를 정한다. */
export function summaryCardIntensity(card: Pick<SummaryCard, "evidence">): { roast: SummaryIntensity | null; praise: SummaryIntensity | null } {
  const gaps = card.evidence.map(favorableGap).filter((gap): gap is number => gap !== null);
  const worst = Math.max(0, ...gaps.filter(gap => gap < 0).map(gap => -gap));
  const best = Math.max(0, ...gaps.filter(gap => gap > 0));
  // 놀림은 단일 지표의 무승부 경계까지 가볍게 한다. 칭찬은 기존 분포 기준을 유지한다.
  const intensity = (size: number, mild: boolean) => !size ? null : mild ? "weak" : size > SUMMARY_GAP_POLICY.strongAbove ? "strong" : "mid";
  return { roast: intensity(worst, worst <= SUMMARY_GAP_POLICY.drawMax), praise: intensity(best, best < SUMMARY_GAP_POLICY.weakBelow) };
}

/** 사용자 값과 비교 평균이 화면 표시 기준으로 같은지. 표시값을 해석할 수 없으면 false. */
function isDisplayedEqual(row: SummaryEvidence): boolean {
  if (row.userValue === null || row.benchmarkValue === null) return false;
  const displayedUser = parseDisplayValue(row.userValue, row.unit);
  return displayedUser !== null && displayedUser === parseDisplayValue(row.benchmarkValue, row.unit);
}

/** 수치와 차이를 함께 쓴 서버 근거 문장. 비교 자료가 없는 관측값은 관측값만 쓴다. */
export function buildSummaryCardFactText(card: SummaryCard): string {
  return card.evidence.flatMap((row) => {
    if (row.userValue === null) return [];
    // 경기별 평균 비율은 합산 건수로 나눈 값이 아니므로 "N건 중 M건" 대신 평균한 경기 수와 전적을 함께 쓴다.
    const counts = row.unit === "%" && row.numerator != null && row.denominator != null && row.denominator > 0
      ? PER_MATCH_AVERAGE_RATES.has(row.metricId) ? `(${row.userMatchCount ?? "?"}경기 평균, ${row.denominator}전 ${row.numerator}승)` : `(${row.denominator}건 중 ${row.numerator}건)`
      : "";
    const holdReason = summaryComparisonHoldReason(row.metricId, row.unit, row.userMatchCount, row.denominator);
    if (holdReason) return [`${row.label}: ${row.userValue}${counts}. ${holdReason}`];
    if (row.status !== "comparable" || row.benchmarkValue === null) return [row.unavailableReason ? `${row.label}: ${row.userValue}${counts}. ${row.unavailableReason}` : `${row.label}: ${row.userValue}${counts}, 비교 자료 없음.`];
    // 보조 지표는 수치만 나란히 보여 주고 높고 낮음을 말하지 않는다.
    if (AUXILIARY_METRIC_IDS.has(row.metricId)) return [`${row.label}: ${row.userValue}${counts}, 비교 평균 ${row.benchmarkValue}.`];
    const user = evidenceNumericValue(row, "user");
    const benchmark = evidenceNumericValue(row, "benchmark");
    if (user === null || benchmark === null) return [];
    if (Math.abs(user - benchmark) <= 1e-9) return [`${row.label}: ${row.userValue}${counts}, 비교 평균 ${row.benchmarkValue}${withParticle(row.benchmarkValue)} 같습니다.`];
    // 화면에 같은 값으로 보이면 내부 정밀도의 작은 차이로 높고 낮음을 말하지 않는다.
    if (isDisplayedEqual(row)) return [`${row.label}: ${row.userValue}${counts}, 표시 기준으로 비교 평균과 같습니다.`];
    if (isSummaryComparisonSimilar(user, benchmark, row.unit, row.metricId)) return [`${row.label}: ${row.userValue}${counts}, 비교 평균 ${row.benchmarkValue}${withParticle(row.benchmarkValue)} 비슷한 수준입니다.`];
    // 비교 평균의 두 배 이상이면 "약 411% 높습니다" 대신 배수로 말한다. 큰 백분율은 과장처럼 읽힌다(2026-12-06 운영 사례).
    // 표시된 비교 평균이 0이면(원시 0.004 → "0") 배수·백분율이 화면 값과 맞지 않아 차이 크기를 말하지 않는다.
    const shownBenchmark = row.benchmarkValue === null ? null : parseDisplayValue(row.benchmarkValue, row.unit);
    const shownZero = shownBenchmark !== null && shownBenchmark <= 0;
    if (row.unit !== "%" && benchmark > 0 && !shownZero && user / benchmark >= 2) {
      return [`${row.label}: ${row.userValue}${counts}, 비교 평균 ${row.benchmarkValue}의 약 ${(Math.round(user / benchmark * 10) / 10).toString()}배입니다.`];
    }
    const relation = row.unit === "s" ? user < benchmark ? "빠릅니다" : "느립니다" : user > benchmark ? "높습니다" : "낮습니다";
    const gap = row.unit === "%" ? `${Math.abs(user - benchmark).toFixed(1)}%p`
      : benchmark > 0 && !shownZero ? `약 ${Math.round(Math.abs(user - benchmark) / benchmark * 100)}%` : "";
    return [`${row.label}: ${row.userValue}${counts}, 비교 평균 ${row.benchmarkValue}보다 ${gap ? `${gap} ` : ""}${relation}.`];
  }).join(" ");
}

// 가장 불리한 비교 지표에 맞춘 다음 경기 점검. 지표가 없으면 주제별 점검을 쓴다.
const METRIC_CHECKS: Readonly<Record<string, string>> = {
  damage_average: "다음 교전이 끝난 뒤 피해를 주기 어려웠던 거리와 상대 위치를 돌아보세요.",
  initiative_rate: "다음 교전 전에는 먼저 사격할 수 있는 각도와 상대 위치를 확인해 보세요.",
  pressure_index: "다음 교전에서는 피해를 준 뒤 같은 상대를 계속 압박할 수 있었는지 돌아보세요.",
  reaction_latency: "다음 경기에서 기습당했을 때 반격 소요 시간을 돌아보세요.",
  counter_failure_rate: "다음 경기에서 기습당한 직후 3초 안에 반격하거나 엄폐할 수 있었는지 확인해 보세요.",
  duel_win_rate: "다음 1:1 교전이 끝난 뒤 먼저 피해를 준 쪽과 엄폐 위치를 돌아보세요.",
  backup_latency: "아군이 기절한 뒤 복수 처치까지 걸린 구간을 다음 경기 후 돌아보세요.",
  isolation_average: "다음 교전 전에 팀원과 함께 대응할 수 있는 거리인지 확인해 보세요.",
  death_phase: "다음 경기 종료 후 마지막 교전의 위치와 자기장 단계를 돌아보세요.",
};

function weakestMetric(card: SummaryCard): SummaryEvidence | null {
  const weak = card.evidence.filter(row => isUnfavorable(row) === true && METRIC_CHECKS[row.metricId]);
  if (!weak.length) return null;
  return weak.reduce((a, b) => (favorableGap(b) ?? 0) < (favorableGap(a) ?? 0) ? b : a);
}

function metricCheck(card: SummaryCard): string {
  const weak = weakestMetric(card);
  return weak ? METRIC_CHECKS[weak.metricId] : cardCheck(card.topicId);
}

// 행동 제안 문장이 다루는 카드 주제. 상대 위치·경로처럼 여러 주제에 흔한 말은 넣지 않는다.
const ACTION_TOPIC_PATTERNS: Readonly<Record<SummaryTopicId, RegExp>> = {
  firepower: /화력|딜량|피해량|교전각|사격각/u,
  initiative: /선제|주도권|반격|대응|압박|먼저\s*사격/u,
  duel: /1\s*[:：]\s*1|일대일|교전\s*승률/u,
  trade_backup: /복수|백업|합류|기절/u,
  utility: /투척|연막|수류탄|유틸/u,
  positioning: /(?:아군|팀원)(?:과|와)?(?:의)?\s*(?:위치|거리)|대열|고립|포지션|이동\s*경로/u,
  survival: /생존|자기장|사망\s*페이즈/u,
};

function actionItemTopics(text: string): SummaryTopicId[] {
  return (Object.keys(ACTION_TOPIC_PATTERNS) as SummaryTopicId[]).filter((topicId) => ACTION_TOPIC_PATTERNS[topicId].test(text));
}

// 행동 제안을 둘 근거가 있는 주제인지. 비교 카드는 평균보다 불리한 지표가 있을 때만, 사용 기록 카드는 점검 대상이다.
// 이번 요약에 없는 주제는 판단하지 않고 유지한다.
function isActionableTopic(readyCards: readonly SummaryCard[], topicId: SummaryTopicId): boolean {
  const card = readyCards.find((candidate) => candidate.topicId === topicId);
  if (!card) return true;
  return card.evidence.some((row) => isUnfavorable(row) === true);
}

// 약점을 전제한 제안 표현. 보완점이 없는 카드에는 쓰지 않는다.
const WEAKNESS_PREMISE = /보완|개선|부족|약점|향상|강화|끌어올|높(?:이(?:세요|기|고|려|도록|는|십시오)|일|여야|여\s)|늘(?:리|릴|려)|줄(?:이|일|여)|더\s*(?:적극|많이|빠르|자주)/u;
const MAINTENANCE_CHECK = "다음 경기에서도 같은 기록이 이어지는지 확인해 보세요.";

// 비교 평균보다 유리한 지표 중 차이가 가장 큰 지표(비율은 %p, 그 밖은 상대 차이).
// 고립 지수는 평균이 작아 상대 차이가 크게 나오므로 대표 강점(칭호·결론)에서는 뺀다.
function strongestMetric(cards: readonly SummaryCard[]): SummaryEvidence | null {
  const strong = cards.flatMap(card => card.evidence.filter(row => isUnfavorable(row) === false && row.metricId !== "isolation_average"));
  if (!strong.length) return null;
  const gap = (row: SummaryEvidence) => {
    const user = evidenceNumericValue(row, "user") ?? 0, benchmark = evidenceNumericValue(row, "benchmark") ?? 0;
    return row.unit === "%" ? Math.abs(user - benchmark) : benchmark > 0 ? Math.abs(user - benchmark) / benchmark * 100 : 0;
  };
  return strong.reduce((a, b) => gap(b) > gap(a) ? b : a);
}

/** 프롬프트에 넘기는 카드별 토론 계획. 승자와 강도는 서버가 정하고 모델은 말투만 맞춘다. */
export function summaryCardDebatePlan(card: SummaryCard): { serverWinner: SummaryCard["winner"]; roastIntensity: SummaryIntensity | null; praiseIntensity: SummaryIntensity | null; kindOpening?: string; spicyGuide?: string } {
  const intensity = summaryCardIntensity(card);
  const winner = card.dataStatus === "comparable" ? serverWinner(card) : null;
  const kindOpening = card.debateQuestion === PRESSURE_DEBATE ? PRESSURE_OPENING
    : winner === "spicy" && card.topicId === "duel" ? DUEL_OPENING
    : winner === "spicy" && card.topicId === "survival" ? SURVIVAL_OPENING : undefined;
  const spicyGuide = card.topicId === "survival" && intensity.roast === "weak"
    ? "생존 차이가 작습니다. 탈락 시점이나 빈도를 과장하지 말고 다정 코치의 설명에 가볍게 반문하세요."
    : SPICY_GUIDES[card.topicId];
  return { serverWinner: winner, roastIntensity: intensity.roast, praiseIntensity: intensity.praise, ...(kindOpening ? { kindOpening, spicyGuide } : {}) };
}

// 유리·불리 지표가 섞이면 차이 크기의 합으로 승자를 정하고, 합이 drawMax 이내로 비등할 때만 무승부다.
function serverWinner(card: Pick<SummaryCard, "evidence">): SummaryCard["winner"] {
  // 보조 지표는 isUnfavorable이 판정하지 않으므로 대표 지표의 판정을 뒤집지 않는다.
  const gaps = card.evidence.map(favorableGap).filter((gap): gap is number => gap !== null);
  if (!gaps.length) return null;
  if (gaps.every(gap => gap > 0)) return "kind";
  if (gaps.every(gap => gap < 0)) return "spicy";
  const total = gaps.reduce((sum, gap) => sum + gap, 0);
  return Math.abs(total) <= SUMMARY_GAP_POLICY.drawMax ? "draw" : total > 0 ? "kind" : "spicy";
}

// 대표 강점 지표별 칭호. 측정한 지표의 이름에서만 나오며 성향·능력을 단정하지 않는다.
const SUMMARY_METRIC_TITLES: Readonly<Record<string, string>> = {
  damage_average: "화력 우위", initiative_rate: "선제 타격", pressure_index: "압박 우위", reaction_latency: "빠른 반격",
  counter_failure_rate: "빠른 대응", solo_kill_share: "교전 마무리", backup_latency: "빠른 백업",
  death_phase: "후반 생존", duel_win_rate: "1:1 우위",
};

const STRONG_PRAISE = /우수|훌륭|뛰어|탁월|안정적|확보|돋보|압도|완벽|잘\s/u;

function conditionalCheckText(text: string, spicy = false): string {
  // 관측 결과나 원인 단정을 섞지 않고, 다음 상황에서 확인할 행동만 채택한다.
  return text.split(/(?<=[.!?。！？])\s+|\n+/u).filter(sentence =>
    !/비교\s*평균|(?:늦어|느려|낮아|높아|부족해|때문에)|(?:확보|조성|보장)하여|가능성이\s*있|역량|실력|능력/u.test(sentence)
    && !/(?:즉시|바로|무조건|반드시)[^.!?\n]{0,25}(?:던|투척|사격|진입|돌진|합류|구출)/u.test(sentence)
    && !/(?:던|투척|사격|진입|돌진|합류|구출)[^.!?\n]{0,20}(?:한\s*뒤|한\s*후|하고\s*나서|하여|해서)/u.test(sentence)
    && /다음|팀\s*모드라면|(?:교전|경기|진입|사격).{0,12}(?:전|후|때|상황)|(?:아군|팀원).{0,25}(?:때|경우|하면|상황)/u.test(sentence)
    && (/(?:(?:확인|점검)(?:해\s*보(?:세요|십시오)|하세요|하십시오)|(?:돌아|살펴)보(?:세요|십시오))[.!?。！？]?$/u.test(sentence.trim())
      || (spicy && /(?:(?:확인|점검)해(?:\s*봐)?|(?:돌아|살펴)봐)[.!?。！？]?$/u.test(sentence.trim())))
  ).join(" ").trim();
}

function cardEvaluation(card: SummaryCard): string {
  // 보류 사유만 나열하면 승부를 가른 지표가 보류된 것처럼 읽히므로 지표 이름을 붙인다. 같은 사유는 지표 이름을 묶어 한 번만 쓴다.
  const labelsByReason = new Map<string, string[]>();
  for (const row of card.evidence) {
    if (!isObservedEvidence(row) || !row.unavailableReason) continue;
    const labels = labelsByReason.get(row.unavailableReason) ?? [];
    if (!labels.includes(row.label)) labels.push(row.label);
    labelsByReason.set(row.unavailableReason, labels);
  }
  const holds = [...labelsByReason].map(([reason, labels]) => `${labels.join("·")}: ${reason}`);
  return `관측 범위: ${observationScope(card)}.${holds.length ? ` ${holds.join(" ")}` : ""}`;
}

export type RecentPattern = { topicId: SummaryTopicId; fact: string };

const RECENT_CHECKS: Partial<Record<SummaryTopicId, { title: string; desc: string; priority: string }>> = {
  survival: {
    priority: "초반 생존을 위해 탈락 직전의 위치부터 짚어 보세요.",
    title: "초반 생존 점검",
    desc: "생존 시간이 5분 미만인 판에서 탈락 직전에 이용할 엄폐물이 있었는지 확인해 보세요.",
  },
  firepower: {
    priority: "첫 피해를 줄 기회가 있었는지부터 살펴보세요.",
    title: "첫 피해 기회 점검",
    desc: "피해량이 0인 판에서 적을 발견하고 사격할 기회가 있었는지 돌아보세요.",
  },
  duel: {
    priority: "1:1 교전에서 첫 피격 직후의 대응을 우선 살펴보세요.",
    title: "1:1 교전 복기",
    desc: "1:1 교전 승률이 절반 미만인 판에서 첫 피격 뒤 다시 숨을 곳이 있었는지 확인해 보세요.",
  },
};

function groundedVerdict(cards: SummaryCard[], recent?: RecentPattern): string {
  const ready = cards.filter(card => card.analysisStatus === "ready");
  const strong = strongestMetric(ready);
  const weak = weakestMetric({ ...ready[0], evidence: ready.flatMap(card => card.evidence) });
  const strength = strong ? `상위 경기에서 돋보인 기록은 ${strong.label}(${strong.userValue})` : "";
  const recentCheck = recent && RECENT_CHECKS[recent.topicId];
  if (ready.length && recentCheck) return [strength && strength + "입니다.", recent?.fact, recentCheck.priority].filter(Boolean).join(" ");
  const check = weak ? `${weak.label} 기록을 돌아볼 때는 ${METRIC_CHECKS[weak.metricId]}` : "";
  if (strong && weak && !recent) {
    const highlight = `${strong.label}(${strong.userValue})`;
    return pickBySeed([
      `상위 경기의 강점은 ${highlight}이며, ${check}`,
      `상위 경기에서 ${highlight} 기록이 돋보였고, 다음 과제는 ${weak.label} 점검이니 ${METRIC_CHECKS[weak.metricId]}`,
      `상위 경기에서는 ${highlight} 기록을 강점으로 살리되, ${weak.label} 개선을 위해 ${METRIC_CHECKS[weak.metricId]}`,
    ], `${highlight}|${weak.metricId}`);
  }
  return [strength && strength + "입니다.", recent?.fact, check].filter(Boolean).join(" ")
    || "이번 관측만으로는 뚜렷한 강점이나 우선 보완점을 정하지 않습니다.";
}

// 모델이 작성하는 두 코치 의견만 오류 검증 대상으로 삼는다.
const PROSE_FIELD_CODES = ["kind", "spicy"] as const;

/** 반박 칸 채택 기록. 모델 대사가 검증을 통과해 실제로 쓰였는지 운영 로그로 확인한다. 재반박은 서버 문장이라 기록하지 않는다. */
type OpinionDefect = "missing" | "null" | "type" | "blank";
function opinionDefect(value: unknown): OpinionDefect | undefined {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (typeof value !== "string") return "type";
  return value.trim() ? undefined : "blank";
}

export interface SummaryDialogueAdoption {
  fieldIssues?: { topicId: SummaryTopicId; kind?: OpinionDefect; spicy?: OpinionDefect; candidate: boolean }[];
  rebuttal: { adopted: number; total: number; recovered?: number };
  dropped: string[];
}

const DIALOGUE_CELL_MAX_LENGTH = 90;
// "아무것도 못 한 건 아니야."처럼 센 표현을 단정형으로 부정한 말은 놀림이 아니다. "…한 거 아니야?"·"없지 않냐?" 같은 반문은 놀림이다.
const NEGATED_AFTER_JAB = /^[^.!?,]{0,10}?(?:건|것은|것도)\s*(?:아니|아냐)/u;
const RHETORICAL_TAIL = /\?|냐|니\s*$/u;
function hasStrongJab(text: string): boolean {
  const pattern = new RegExp(SUMMARY_STRONG_JAB_PATTERN.source, "gu");
  for (const match of text.matchAll(pattern)) {
    const rest = text.slice(match.index! + match[0].length);
    const clause = rest.split(/(?<=[.!?])/u)[0] ?? rest;
    if (!NEGATED_AFTER_JAB.test(rest) || RHETORICAL_TAIL.test(clause)) return true;
  }
  return false;
}
const SPICY_FORMAL_ENDING = /(?:니다|요|십시오|시죠)(?:[.!?。！？]+(?:\s|$)|$)/u;
const SPICY_CONCEDES = /인정|(?:이번엔|이번에는|이건|이번\s*기록은|이번\s*관측에선)\s*(?:내가\s*)?(?:졌어|한\s*발\s*물러날게|할\s*말이?\s*없네)[.!?]?$/u;

type CounterTopicLines = Readonly<Record<"kind" | "spicy", readonly string[]>>;

// 재반박은 서버가 쓴다. 모델은 프롬프트로 막아도 선수 대신 1인칭으로 다짐하는 문장을 대부분 써서(v40 운영 84%) 받지 않는다.
// 다정 승이면 강점을 굳히고, 매운맛 승이면 지적을 인정하고 다음 경기에서 확인할 점을 권한다.
// 승부를 가른 지표가 주제 안에서 달라질 수 있으므로 특정 지표(선제 타격·백업 속도 등)를 전제하는 표현은 쓰지 않는다.
const COUNTER_TOPIC_LINES: Readonly<Record<SummaryTopicId, CounterTopicLines>> = {
  firepower: {
    kind: ["화력 기록은 칭찬해도 됩니다. 코치님도 오늘은 박수부터 치시죠.", "딜량 칸은 가릴 필요가 없네요. 어느 거리에서 피해를 냈는지 보시죠.", "화력은 강점입니다. 다음 판에도 이 흐름이 이어지는지 확인해 보세요."],
    spicy: ["화력이 아쉬웠던 건 맞아요. 그런데 잔소리로도 딜은 안 오릅니다. 첫 유효타가 나온 거리부터 보죠.", "그 지적은 인정해요. 딜량 칸은 봤으니 이제 첫 사격 각도가 어땠는지 보시죠.", "화력 차이는 인정합니다. 놀리는 건 코치님 몫이고, 우리는 피해를 넣기 어려웠던 위치를 찾아보죠."],
  },
  initiative: {
    kind: ["교전 기록은 충분히 내세울 만합니다. 첫 타격 전후를 다시 보시죠.", "이번 교전 지표는 자신 있게 꺼내셔도 됩니다.", "교전 기록이 편을 들어 주네요. 이 흐름을 살려 보시죠."],
    spicy: ["교전 지적은 인정합니다. 해설은 잠깐 멈추고 첫 피격 전후를 보시죠.", "아쉬웠던 건 맞아요. 말싸움에서 이기는 것보다 첫 타격 기회를 찾는 게 먼저죠.", "그 지적은 인정해요. 첫 교전에서 상대를 확인한 시점부터 보죠."],
  },
  duel: {
    kind: ["맞대결 기록이 제 편이네요. 이긴 교전부터 보시죠.", "맞대결은 칭찬할 근거가 있습니다. 첫 사격 위치도 확인해 보세요.", "맞대결 기록은 이번에 점수를 줄 만합니다."],
    spicy: ["맞대결이 아쉬웠던 건 맞아요. 성적표는 안 도망가니 엄폐 위치부터 보시죠.", "지적은 인정합니다. 상대보다 먼저 피해를 줄 수 있었는지 확인해 보세요.", "맞대결 지적은 맞아요. 다음엔 진입 전에 빠질 길이 있었는지 보죠."],
  },
  trade_backup: {
    kind: ["복수 기록은 분명 강점입니다. 같은 상대를 다시 만난 순간을 보시죠.", "복수 기록이 받쳐 주네요. 이 부분은 칭찬해도 됩니다.", "복수 쪽은 기록이 말해 주네요. 잔소리는 잠시 접어 두시죠."],
    spicy: ["복수 기록에 대한 지적은 인정합니다. 드라마 평론은 그만하고 같은 적을 견제할 수 있었는지 보시죠.", "아쉬운 건 맞아요. 동료가 기절한 직후 같은 적이 보였는지부터 봅시다.", "복수 지적은 인정합니다. 다만 구출이 먼저였을 상황도 살펴보세요."],
  },
  utility: {
    kind: ["투척 기록은 칭찬할 만합니다.", "투척 기록은 제 편이네요. 던진 뒤 교전이 어떻게 이어졌는지 보시죠."],
    spicy: ["지적은 인정해요. 던질 기회가 있었던 교전부터 함께 보시죠.", "아쉬운 건 맞아요. 투척물을 꺼낸 시점부터 확인해 보세요."],
  },
  positioning: {
    kind: ["이번 거리 기록은 좋습니다. 팀원 위치를 지도에서 함께 보시죠.", "대열 지표는 제 편이네요. 이동 경로도 확인해 보세요.", "팀 간격은 강점으로 볼 만합니다."],
    spicy: ["거리 지적은 인정해요. 지도를 펴고 서로 도울 수 있는 위치였는지 보죠.", "그 지적은 맞아요. 다음 이동 전에 팀원 간격을 확인해 보세요.", "아쉬운 건 인정합니다. 가장 가까운 팀원과의 거리를 보시죠."],
  },
  survival: {
    kind: ["생존 기록은 점수를 줄 만합니다. 마지막 이동 경로를 확인해 보세요.", "생존 기록이 제 편이네요. 이 흐름을 살려 보시죠.", "생존 쪽은 칭찬해도 됩니다. 마지막 교전 위치를 보시죠."],
    spicy: ["생존 기록이 아쉬웠던 건 맞아요. 퇴장 얘기는 됐고, 마지막 교전에서 빠질 길이 있었는지 보죠.", "생존 지적은 맞아요. 자기장 진입 경로부터 확인해 보세요.", "그 부분은 인정해요. 마지막 교전 전에 엄폐가 있었는지 보시죠."],
  },
};

const COUNTER_DRAW_LINES = ["서로 한 가지씩은 맞는 말이네요. 다음 경기에서 둘 다 확인해 보세요.", "잘한 점과 아쉬운 점이 비슷하게 남았습니다. 다음 경기에서 함께 확인해 보세요.", "이번 주제는 무승부로 두겠습니다. 다음 경기 기록으로 다시 견줘 보세요."];

function counterLines(topicId: SummaryTopicId, winner: "kind" | "spicy" | "draw"): readonly string[] {
  return winner === "draw" ? COUNTER_DRAW_LINES : COUNTER_TOPIC_LINES[topicId][winner];
}

function pickBySeed<T>(items: readonly T[], seed: string): T {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) hash = Math.imul((hash ^ seed.charCodeAt(index)) >>> 0, 0x01000193) >>> 0;
  return items[hash % items.length];
}

// 비교 평균에 못 미쳐도 관측한 성공까지 없던 일로 만들거나, 승률로 독립 교전 능력을 단정할 수 없다.
function exceedsDebateEvidence(card: SummaryCard, text: string): boolean {
  // 같은 조건의 다른 플레이어와 비교한 값으로 시간에 따른 변화는 알 수 없다.
  if (/(?:자꾸|점점|갈수록|계속|꾸준히)\s*(?:떨어|오르|올라|내려|하락|상승|낮아|높아|일찍|늦게)|(?:상승|하락)세/u.test(text)) return true;
  // 집계로 이동 방향, 심리, 명중률이나 다른 사람의 킬을 노린 의도를 추정할 수 없다.
  if (/지갑|정신\s*차리겠|뒷걸음|도망(?:치|가|쳤|갔)|후퇴(?:하|했)|얼어붙|겁먹|쫄았|킬\s*스틸|막타만\s*노|엿보기만|(?:승률|성적)[^.!?]{0,12}(?:깎이|깎여|내리막)/u.test(text)) return true;
  if (card.topicId === "firepower" && /명중률|빗맞|빗나|맞추질?\s*못|못\s*맞[추춰혔]|허공에\s*총알|(?:지키|숨기)만\s*하/u.test(text)) return true;
  if (/눈빛|동네북|앞만\s*보고\s*달|먼저\s*누워|쫓기기만|뒤로\s*갈수록/u.test(text)) return true;
  if (/(?:팀원|동료|아군|우리\s*팀)[^.!?]{0,16}(?:멘탈|탓|때문|못해|못하|못했|실력)|팀\s*운(?!영)/u.test(text)) return true;
  // 다정 코치의 변호를 놀리는 말과 플레이어가 핑계를 댔다고 꾸민 말을 구분한다.
  const playerText = card.topicId === "duel"
    ? text.replace(/(?:다정|착한맛)\s*코치(?:님)?의\s*핑계/gu, "코치의 변호")
    : text;
  if (/맨날|고정\s*코스|근성|핑계|변명|허세|입만\s*살|질질\s*짜|징징|맞다이\s*까|실력\s*(?:이\s*)?(?:부족|없|문제)|상습|이름도\s*못/u.test(playerText)) return true;
  const question = card.debateQuestion;
  if (card.topicId === "initiative") {
    // 선제 타격 분모는 이미 먼저 맞힌 교전이다. 첫 명중 실패나 상대 생사는 알 수 없다.
    if (/(?:선제|첫\s*(?:타격|발|명중)|먼저)[^.!?]{0,16}(?:못\s*맞[히혀혔힌힐힘추춰췄춘출춤]|맞[히추]지\s*못|빗나|줄줄이\s*새)|(?:적|상대)(?:을|를)?\s*살려\s*보/u.test(text)) return true;
    if (/먼저\s*(?:때려|때렸|맞혀|맞히|맞힌|쏘|쐈)[^.!?]{0,26}(?:대응|반격|누우|누워|눕)/u.test(text)) return true;
    if (/먼저\s*때리(?:지|질)\s*못|반격도?\s*못\s*하|(?:먼저\s*맞고|피격)[^.!?]{0,30}(?:누워|눕|죽|사망)/u.test(text)) return true;
    const focus = initiativeFocus(question);
    if ((focus === "pressure" || (question && DEBATE_QUESTIONS.initiative_rate.includes(question)))
      && /반격|먼저\s*맞고|주도권\s*잡았다면서|피격\s*후|첫\s*(?:발|탄)|초탄|먼저\s*맞히는\s*(?:성과|비율|확률|능력)/u.test(text)) return true;
    if ((focus === "reaction_latency" || focus === "counter_failure_rate")
      && /선제|선공|먼저\s*(?:맞히|맞혀|맞힌|때리|때려|때렸|쏘|쐈)/u.test(text)) return true;
  }
  if (card.topicId === "survival") {
    // 사망 페이즈는 팀 내 탈락 순서나 매 경기의 결과를 알려 주지 않는다.
    if (/자주|수시로/u.test(text)) return true;
    if (/자기장[^.!?]{0,16}(?:빨개|붉어|줄기|줄어들|줄지도?\s*않|좁아|(?:한참|한창|아직)\s*남|절반|반도)|(?:방|건물|안전\s*구역)에\s*들어가기(?:도)?\s*전/u.test(text)) return true;
    return /(?:먼저|첫\s*번째|제일\s*빨리)\s*(?:바닥에\s*)?(?:눕|누워|누웠|죽|사망|탈락|쓰러)|자꾸|번번이|매번|매\s*경기|판마다|페이즈마다|때마다|항상|일상|반복|반도\s*못/u.test(text);
  }
  if (card.topicId !== "initiative" && card.topicId !== "duel") return false;
  const succeeded = card.evidence.some(row => row.metricId === "initiative_rate" && (row.numerator ?? 0) > 0);
  return text.split(/[.!?。！？\n]/u).some(sentence => {
    if (card.topicId === "duel") {
      if (/(?:힘싸움|에임|조준|자리\s*선택|피지컬|총싸움)[^.!?]{0,15}(?:에서\s*(?:진|졌|밀)|때문|탓|패인|부족해서)|마주치면\s*고개부터\s*숙/u.test(sentence)) return true;
      if (/(?:매번|번번이|전부|모두|때마다)[^.!?]{0,24}(?:지고|지잖|졌|밀려|밀린|밀렸|패배|퍼\s*줬|내줬)/u.test(sentence)
        && card.evidence.some(row => row.metricId === "duel_win_rate" && (evidenceNumericValue(row, "user") ?? 0) > 0)) return true;
      if (/(?:다|전부|모두)\s*(?:진\s*(?:거|셈|것)|졌|패배)|전패|한\s*번도\s*못\s*이/u.test(sentence)) return true;
      if (/연패|(?:마주치|부딪히|붙)(?:면|기만\s*하면)\s*(?:지고|지는|지기|져|졌|밀리|녹|무릎)|맞대결마다|줄줄이|(?:다|전부|모두)\s*깨(?:져|진|졌)|매번|번번이|교전마다|교전\s*상황마다|계속\s*(?:밀리|밀려|지잖|졌)/u.test(sentence)) return true;
      return /독립적|혼자서|혼자도/u.test(sentence) && /능력|실력/u.test(sentence);
    }
    if (/적극적/u.test(sentence) && /전장/u.test(sentence) && /개입/u.test(sentence)) return true;
    if (succeeded && /(?:다|전부|모두)\s*(?:놓쳤|놓치|놓친|흘렸|흘려|흘리|날려|날렸|못\s*살|실패|졌)/u.test(sentence)) return true;
    return succeeded && /선제|먼저\s*맞/u.test(sentence)
      && /번번이|매번|항상|전부|모두|한\s*번도/u.test(sentence);
  });
}

/**
 * 모델 대사 한 칸의 문제 사유. 통과하면 null.
 * 숫자·비교 문구는 서버 사실 문장이 맡으므로 대사에는 쓰지 않는다.
 */
function dialogueCellIssue(text: string, rules: {
  card: SummaryCard;
  roast: SummaryIntensity | null;
  mustConcede?: boolean;
  sanitized?: boolean;
}): string | null {
  const trimmed = text.trim();
  if (!trimmed || isNeutralText(trimmed)) return "empty";
  if (trimmed.length > DIALOGUE_CELL_MAX_LENGTH) return "length";
  if (/\d/u.test(trimmed.replace(/1:1|3초/gu, ""))) return "number";
  if (/평균|비교|기준치/u.test(trimmed)) return "comparison";
  if (findDisallowedLatinWords(trimmed).length) return "latin";
  if (SPICY_FORMAL_ENDING.test(trimmed)) return "tone";
  if (exceedsDebateEvidence(rules.card, trimmed) || hasUnsupportedSummaryInference(trimmed) || hasUnsupportedSummaryAdvice(trimmed) || cardConclusionRuleId(trimmed, rules.card)) return "judgment";
  if (/사출/u.test(trimmed)) return "wording";
  // 로비·퇴근은 배그에서 흔한 농담이라 중간 차이에서도 쓴다. 투척 카드와 작은 차이에서는 계속 막는다.
  const jabText = rules.roast === "mid" && rules.card.topicId !== "utility" ? trimmed.replace(/로비|퇴근|귀가/gu, "") : trimmed;
  if ((rules.roast !== "strong" || rules.card.topicId === "utility") && hasStrongJab(jabText)) return "intensity";
  if (rules.roast && rules.roast !== "weak" && /살짝|한\s*끗|조금|약간|미미|별\s*차이\s*없/u.test(trimmed)) return "intensity";
  if (rules.roast && /더\s*적극적으로|더\s*열심히|분발해|더\s*노력해/u.test(trimmed)) return "generic";
  if (rules.mustConcede && (!SPICY_CONCEDES.test(trimmed) || /인정(?:하긴|은)?\s*(?:못|안)|인정할\s*수\s*없/u.test(trimmed))) return "direction";
  return null;
}

const DIALOGUE_CELL_MAX_SENTENCES = 2;

// 모델이 자주 쓰는 어려운 말과 속어. 쓰지 말라고 적으면 오히려 더 써서(실호출 12회 중 7회) 쉬운 말로 바꾼다.
function plainSpicyWords(text: string): string {
  // 빈도·범위를 삭제하면 부정문까지 뜻이 달라진다. 어휘만 바꾸고 과장은 판정 단계에서 거른다.
  return text
    .replace(/1대1/gu, "1:1")
    .replace(/사출\s*(?:당했|됐|되었)/gu, "쫓겨났")
    .replace(/사출\s*(?:당해|돼|되어)/gu, "쫓겨나")
    .replace(/사출\s*(?:당하|되)(?=는|고|면|지|니|네|자|기|다|잖)/gu, "쫓겨나")
    .replace(/사출\s*(?:당한|된)/gu, "쫓겨난")
    .replace(/사출\s*(?:당할|될)/gu, "쫓겨날")
    .replace(/맞다이(?=야|라|지|네|니|더|다|고)/gu, "맞대결이")
    .replace(/맞다이는/gu, "맞대결은")
    .replace(/맞다이가/gu, "맞대결이")
    .replace(/맞다이를/gu, "맞대결을")
    .replace(/맞다이(?!\s*까)/gu, "맞대결");
}

// 문장 전체가 근거 검사에서 탈락해도 단독으로 성립하는 주제별 농담은 다시 검사한다.
// 임의의 절을 잘라내면 부정·조건의 의미가 바뀌므로 완결된 표현만 허용한다.
const STANDALONE_JOKES: Partial<Record<SummaryTopicId, RegExp>> = {
  survival: /^(?:이러다(?:가)?)?(?:자기장보다로비화면을더자주보겠어|로비에(?:집을?짓|텐트를?치)겠(?:어|네|다)|메인화면만닳도록구경하겠(?:어|네|다)|퇴장이너무빠른데또이유부터찾고있네)$/u,
  duel: /^(?:또과정타령이네|(?:1:1|맞대결|정면승부)성적(?:표가|이)이모양인데(?:뭘더나눠|분석으로이겨보려고|교전양상을나눠서뭐해))$/u,
  initiative: /^압박만(?:요란하게|거세게|잔뜩)?(?:넣으면|주면|거세면)뭐해$/u,
};

function pickDialogueCell(text: string | null, rules: Parameters<typeof dialogueCellIssue>[1], serverSentences: readonly string[] = []): { value: string | null; issue: string | null; recovered?: boolean } {
  if (!text) return { value: null, issue: "missing" };
  let rest = plainSpicyWords(text.trim());
  for (const prefix of serverSentences) if (prefix && rest.startsWith(prefix)) rest = rest.slice(prefix.length).trim();
  const sentences = rest.split(/(?<=[.!?。！？])\s+|\n+/u).map(sentence => sentence.trim())
    .filter(sentence => sentence && !serverSentences.some(server => server.includes(sentence)));
  if (!sentences.length) return { value: null, issue: "empty" };
  if (sentences.length > DIALOGUE_CELL_MAX_SENTENCES) return { value: null, issue: "length" };
  const block = sentences.join(" ");
  const issue = rules.sanitized ? "sanitized" : dialogueCellIssue(block, rules);
  if (!issue) return { value: block, issue: null };
  const joke = rules.card.topicId === "initiative" && rules.card.debateQuestion !== PRESSURE_DEBATE
    ? undefined : STANDALONE_JOKES[rules.card.topicId];
  if (joke && (rules.roast === "mid" || rules.roast === "strong") && !rules.mustConcede) {
    const parts = sentences.flatMap(sentence => {
      const clauses = sentence.split(/[,，]\s*|(?:인데|는데|지만)\s+(?=메인\s*화면만|이러다)/u);
      // 쉼표 앞이 그 자체로 끝나는 반문일 때만 물음표를 복원한다.
      const first = clauses[0], last = clauses[clauses.length - 1];
      return clauses.length > 1 && /뭐\s*해$|뭘\s*더\s*나눠$/u.test(first) ? [first + "?", last] : [last];
    });
    const value = parts.find(part => joke.test(part.replace(/\s/gu, "").replace(/[.!?。！？]+$/u, "")) && !dialogueCellIssue(part, rules));
    if (value) return { value, issue: null, recovered: true };
  }
  return { value: null, issue };
}

export function normalizeSummaryCardFinal(input: unknown, cards: readonly SummaryCard[], options: {
  sanitizeText: (value: string) => string;
  sanitizeCardText?: (value: string, card: SummaryCard) => string;
  hasUnsupportedMode: (value: unknown) => boolean;
  onSchemaError?: (reason: string) => void;
  recentPattern?: RecentPattern;
  duelCase?: () => ReturnType<typeof duelCase>;
  matchCaseFor?: (focus: NonNullable<ReturnType<typeof initiativeFocus>>) => string | undefined;
  /** 판정이 난 카드에 붙일 경기 장면. 경기 기록을 가진 호출부가 넘긴다. */
  sceneFor?: (topicId: SummaryTopicId, winner: SummaryCard["winner"]) => SummaryCardScene | null;
}): {
  final: Record<string, unknown> & { schemaVersion: 2; cards: SummaryCard[]; analysisStatus: "complete" | "partial" };
  cacheable: boolean;
  usable: boolean;
  rejectReasons: string[];
  // 수용·거부와 무관하게 빠진 행동 제안의 사유 id(action_items:...). 기록용이며 rejectReasons에는 넣지 않는다.
  actionDropReasons: string[];
  dialogueAdoption: SummaryDialogueAdoption;
} | null {
  const malformed = (reason: string) => {
    options?.onSchemaError?.(reason);
    return null;
  };
  const serverCards = validateCardCatalog(cards);
  if (!serverCards || !isRecord(input) || !options || typeof options.sanitizeText !== "function" || typeof options.hasUnsupportedMode !== "function") {
    return malformed("invalid_root_or_catalog");
  }
  const providerSchemaVersion = input.schemaVersion;
  if (providerSchemaVersion !== undefined && providerSchemaVersion !== AI_SUMMARY_CARD_VERSION) return malformed("schema_version");
  const signature = nonEmptyString(input.signature);
  if (!signature) return malformed("top_level_fields");
  const issues = input.schemaVersion === 2 && Array.isArray(input.cards) ? input.cards : input.debateIssues;
  if (!Array.isArray(issues) || issues.length !== serverCards.length) return malformed("debate_issues_count");
  const actionItems = safeActionItems(input.actionItems, options.sanitizeText, options.hasUnsupportedMode);
  if (!actionItems) return malformed("action_items");
  const actionDropReasons: string[] = [...actionItems.dropped];

  let cacheable = true;
  // 어떤 규칙에서 탈락했는지 운영 로그로 구분할 수 있게 사유 코드를 모은다.
  const rejectReasons: string[] = [];
  const reject = (code: string) => {
    cacheable = false;
    if (!rejectReasons.includes(code)) rejectReasons.push(code);
  };
  // 형식이 틀린 행동 제안은 해당 항목만 버린다. 남은 제안이 없으면 서버가 지표별 점검으로 채운다.
  const normalizedSignature = sanitizeRequiredText(signature, options.sanitizeText);
  if (normalizedSignature.empty) reject("top_level_text");

  let safeSignature = normalizedSignature.value || SAFE_SIGNATURE;
  let safeSignatureSub = SAFE_SIGNATURE_SUB;
  let safeVerdict = SAFE_VERDICT;

  const providerByTopic = new Map<SummaryTopicId, Record<string, unknown>>();
  for (const rawIssue of issues) {
    if (!isRecord(rawIssue)) return malformed("issue_object");
    const topicId = rawIssue.topicId;
    if (!isSummaryTopicId(topicId)) return malformed("topic_id");
    if (providerByTopic.has(topicId)) return malformed("duplicate_topic");
    // 실응답에서 두 번째 카드부터 spOpinion으로 축약된 사례. 정식 키가 있으면 항상 우선하고 이후 검증은 동일하다.
    const abbreviated = !Object.hasOwn(rawIssue, "spicyOpinion") && typeof rawIssue.spOpinion === "string";
    providerByTopic.set(topicId, abbreviated ? { ...rawIssue, spicyOpinion: rawIssue.spOpinion } : rawIssue);
  }
  if (providerByTopic.size !== serverCards.length || serverCards.some((card) => !providerByTopic.has(card.topicId))) return malformed("topic_set");
  // `evidenceIds` is part of the provider schema even when a zero-observation
  // card has no references. Missing or non-array references are a malformed
  // final, whereas bad members inside an array are handled per card below.
  if (Array.from(providerByTopic.values()).some((issue) => !Array.isArray(issue.evidenceIds))) return malformed("evidence_ids");

  // 다른 모드 이름 검사는 최종 결과에 남는 모델 문장만 본다. 칭호 설명과 종합 평가는 서버 문장으로
  // 바꾸므로 검사하지 않는다(버릴 문장 때문에 결과 전체를 부분 완료로 만들지 않는다). 행동 제안은
  // safeActionItems가 항목 단위로 빼고, 칭호에 다른 모드가 있으면 기본 칭호만 쓴다.
  let signatureModeRejected = false;
  try {
    signatureModeRejected = [signature, safeSignature].some((text) => options.hasUnsupportedMode(text));
  } catch {
    signatureModeRejected = true;
  }

  let neutralCards = 0;
  const dialogueAdoption: SummaryDialogueAdoption = { rebuttal: { adopted: 0, total: 0 }, dropped: [] };
  const usedRebuttals = new Set<string>();
  const normalizedCards = serverCards.map((serverCard) => {
    const issue = providerByTopic.get(serverCard.topicId);
    if (!issue) return serverCard;
    const kindOpinion = nonEmptyString(issue.kindOpinion) ?? "";
    const spicyOpinion = nonEmptyString(issue.spicyOpinion) ?? "";

    const sanitized = [kindOpinion, spicyOpinion].map((text) => sanitizeRequiredText(text,
      (value) => options.sanitizeCardText ? options.sanitizeCardText(value, serverCard) : options.sanitizeText(value)));
    // Aggregate evidence cannot support behavioural claims. Recover only these
    // removed claims with server facts; arbitrary empty/neutral opinions still fail.
    [kindOpinion, spicyOpinion].forEach((text, index) => {
      if (hasUnsupportedSummaryInference(text) && isNeutralText(sanitized[index].value) && serverCard.dataStatus !== "unavailable") {
        sanitized[index] = { value: index === 1 ? cardCheck(serverCard.topicId)
          : buildSummaryCardComparisonText(serverCard) || `${serverCard.topic}의 사용 기록을 확인했습니다. ${cardCheck(serverCard.topicId)}`, changed: true, empty: false };
      }
    });
    const proseRejected = sanitized.some((item) => item.empty);
    // 사유 id는 필드 이름과 원문에 걸린 규칙으로 만든다(예: "reason:inference:..."). 수용 판정에는 쓰지 않는다.
    const proseReasons = sanitized.flatMap((item, index) => item.empty
      ? [`${serverCard.topicId}:prose:${PROSE_FIELD_CODES[index]}:${proseRuleId([kindOpinion, spicyOpinion][index])}`]
      : []);
    let issueHasForeignMode = false;
    try {
      // Inspect prose only. Topic/metric IDs are structured server
      // references; a key such as `solo_kill_share` must never be mistaken
      // for a foreign SOLO queue marker by the legacy prose guard.
      issueHasForeignMode = [kindOpinion, spicyOpinion, ...sanitized.map((item) => item.value)]
        .some((text) => options.hasUnsupportedMode(text));
    } catch {
      issueHasForeignMode = true;
    }

    const evidenceIds = Array.isArray(issue.evidenceIds) ? issue.evidenceIds : [];
    let referencesValid = true;
    // Repeating an allowed reference adds no evidence. Normalize provider
    // duplicates before checking ownership; unknown IDs still reject the card.
    // 같은 카드의 미관측 근거 행은 서버가 계획에 함께 보여주는 행이라 모델이 참조할 수 있다.
    // 근거로 쓸 수 없을 뿐 다른 카드나 위조 ID가 아니므로 참조 목록에서만 제외한다.
    const unobservedOwnIds = new Set(serverCard.evidence
      .filter((evidence) => !isObservedEvidence(evidence))
      .map((evidence) => evidence.id));
    const referenceValues = [...new Set(evidenceIds)].filter((id) => !unobservedOwnIds.has(id as string));
    if (referencesValid) {
      const uniqueReferences = new Set(referenceValues);
      referencesValid = referenceValues.every((id) => typeof id === "string" && id.trim() !== "")
        && uniqueReferences.size === referenceValues.length;
      const allowedIds = new Set(serverCard.evidenceIds);
      const allEvidenceById = new Map(serverCards.flatMap((card) => card.evidence.map((evidence) => [evidence.id, { card, evidence }] as const)));
      referencesValid = referencesValid && referenceValues.every((id) => {
        if (!allowedIds.has(id)) return false;
        const entry = allEvidenceById.get(id);
        return Boolean(entry && entry.card.context.contextId === serverCard.context.contextId && isObservedEvidence(entry.evidence));
      });
      if (serverCard.dataStatus === "unavailable") referencesValid = referencesValid && referenceValues.length === 0;
      else referencesValid = referencesValid && referenceValues.length > 0;
    }

    const conclusionReasons = [kindOpinion, spicyOpinion].flatMap((text, index) => {
      const ruleId = cardConclusionRuleId(text, serverCard);
      return ruleId ? [`${serverCard.topicId}:conclusion:${PROSE_FIELD_CODES[index]}:${ruleId}`] : [];
    });
    const unsupportedConclusion = conclusionReasons.length > 0;
    // 한쪽 누락도 근거와 남은 의견을 검사한 뒤 진단만 남긴다. 응답·저장 정책은 유지한다.
    if (!kindOpinion || !spicyOpinion) {
      const kind = opinionDefect(issue.kindOpinion);
      const spicy = opinionDefect(issue.spicyOpinion);
      const defect = kind ?? spicy;
      const remaining = sanitized[kind ? 1 : 0];
      const candidate = Boolean(kind) !== Boolean(spicy) && (defect === "missing" || defect === "blank")
        && serverCard.dataStatus === "comparable" && serverWinner(serverCard) !== null
        && referencesValid && !issueHasForeignMode && !unsupportedConclusion
        && !remaining.empty && !remaining.changed && !isNeutralText(remaining.value) && !exceedsDebateEvidence(serverCard, remaining.value);
      (dialogueAdoption.fieldIssues ??= []).push({ topicId: serverCard.topicId, kind, spicy, candidate });
      reject(`${serverCard.topicId}:fields`);
      return unavailableCard(serverCard, "AI 응답의 필수 해석 필드가 유효하지 않습니다.");
    }
    // 중립 의견은 서버 근거와 지표별 점검으로 대신하므로 카드를 숨기지 않는다.
    const rejected = issueHasForeignMode || !referencesValid || proseRejected || unsupportedConclusion;
    if (rejected) {
      const category = issueHasForeignMode ? "mode" : !referencesValid ? "evidence" : proseRejected ? "prose" : "conclusion";
      reject(`${serverCard.topicId}:${category}`);
      // 상세 사유는 기존 코드(topic:prose, topic:conclusion) 뒤에 덧붙인다. 기존 코드 비교는 그대로 통과한다.
      (category === "prose" ? proseReasons : category === "conclusion" ? conclusionReasons : []).forEach(reject);
      return unavailableCard(serverCard, issueHasForeignMode ? "허용되지 않은 게임 모드가 포함되어 AI 해석을 보류했습니다." : unsupportedConclusion ? "경기 범위나 투척 기록으로 확인되지 않는 해석이 있어 판정을 보류했습니다." : UNAVAILABLE_REASON);
    }
    if (serverCard.dataStatus === "unavailable") {
      // Missing observations are an expected server state. Preserve the
      // factual card as unavailable without treating otherwise valid provider
      // prose as a cache rejection. The aggregate all-unavailable case is
      // forced non-cacheable below so it cannot be reported as AI success.
      return unavailableCard(serverCard, UNAVAILABLE_REASON);
    }

    const sanitizedTexts = sanitized.map(item => groundedCoachLines(item.value, serverCard));
    const comparison = buildSummaryCardComparisonText(serverCard);
    const hasUnfavorable = serverCard.evidence.some(row => isUnfavorable(row) === true);
    const hasFavorable = serverCard.evidence.some(row => isUnfavorable(row) === false);
    if (serverWinner(serverCard) !== null && isNeutralText(sanitized[0].value) && isNeutralText(sanitized[1].value)) neutralCards += 1;
    const sideComparison = (unfavorable: boolean) => buildSummaryCardComparisonText({
      ...serverCard, evidence: serverCard.evidence.filter(row => isUnfavorable(row) === unfavorable),
    });
    const kindComparison = sideComparison(false), spicyComparison = sideComparison(true);
    // 순한 의견·행동·결론·설명은 존댓말, 매운 의견은 반말로 쓴다. 유리한 카드는 인정만 맡긴다.
    const weak = weakestMetric(serverCard);
    const hold = serverCard.evidence.find(row => row.userValue !== null && row.unavailableReason);
    const neutralOpinion = comparison || (hold ? `${hold.label}: ${hold.unavailableReason}` : "비교 자료가 없어 관측 기록만 확인했습니다.");
    const providerKind = sanitizedTexts[0].replace(kindComparison, "").trim();
    const kindUsable = hasFavorable && providerKind && !exceedsDebateEvidence(serverCard, providerKind) && !isNeutralText(providerKind) && !sanitized[0].changed
      && !/\d|평균|비교/u.test(providerKind) && !(hasUnfavorable && STRONG_PRAISE.test(providerKind)) && !hasUnsupportedSummaryInference(kindOpinion) && !hasUnsupportedSummaryAdvice(kindOpinion);
    const intensity = summaryCardIntensity(serverCard);
    const pressureDebate = serverCard.debateQuestion === PRESSURE_DEBATE;
    const kindArgument = pressureDebate
      ? PRESSURE_OPENING
      : kindUsable ? providerKind : "";
    sanitizedTexts[0] = [kindComparison, kindArgument].filter(Boolean).join(" ") || (weak ? weakKindOpinion(weak, intensity.roast) : neutralOpinion);
    // 가장 크게 밀린 지표부터 놀린다. 강도는 그 차이 크기로 정한다.
    const spicyJab = pressureDebate ? "압박은 잘 줬지. 근데 상대가 압박감 느꼈다고 알아서 죽어주냐?" : summaryCardSpicyJab(
      serverCard.evidence.filter(row => isUnfavorable(row) === true)
        .sort((a, b) => (favorableGap(a) ?? 0) - (favorableGap(b) ?? 0)).map(row => row.metricId),
      hasFavorable && !hasUnfavorable,
      `${serverCard.context.contextId}:${serverCard.topicId}`,
      hasUnfavorable ? intensity.roast : intensity.praise,
    );
    const winner = serverCard.dataStatus === "comparable" ? serverWinner(serverCard) : null;
    let duel: ReturnType<typeof duelCase>;
    if (winner && serverCard.topicId === "duel" && serverCard.debateQuestion && DEBATE_QUESTIONS.duel_win_rate.includes(serverCard.debateQuestion)) {
      try { duel = options.duelCase?.(); } catch { /* 경기 사례가 없어도 지표 판정은 유지한다. */ }
    }
    const exchange = winner === "spicy" ? duel?.dialogue : undefined;
    // 반박 칸: 판정이 있는 카드에서만 모델 대사를 쓴다. 모두 유리하면 인정하는 대사만 받는다.
    let rebuttal: string | null = null;
    if (winner !== null && !exchange) {
      dialogueAdoption.rebuttal.total += 1;
      const cell = pickDialogueCell(sanitizedTexts[1], {
        card: serverCard, roast: intensity.roast, mustConcede: !hasUnfavorable, sanitized: sanitized[1].changed,
      }, [spicyComparison, kindComparison].filter(Boolean).map(toSummarySpicyBanmal).concat(conditionalCheckText(sanitizedTexts[1], true) || []));
      // 압박과 선제 성과의 대비를 다루는 카드에서 다른 주제의 반박이 끼어들지 않게 한다.
      if (pressureDebate && cell.value && !/압박|선제|먼저 (?:때|맞)/u.test(cell.value)) {
        dialogueAdoption.dropped.push(`${serverCard.topicId}:rebuttal:off_topic`);
      } else {
        const key = cell.value?.replace(/[\s.!?。！？]/gu, "");
        if (key && usedRebuttals.has(key)) {
          dialogueAdoption.dropped.push(`${serverCard.topicId}:rebuttal:duplicate`);
        } else if (cell.value && key) {
          usedRebuttals.add(key);
          rebuttal = cell.value;
          dialogueAdoption.rebuttal.adopted += 1;
          if (cell.recovered) dialogueAdoption.rebuttal.recovered = (dialogueAdoption.rebuttal.recovered ?? 0) + 1;
        } else dialogueAdoption.dropped.push(`${serverCard.topicId}:rebuttal:${cell.issue}`);
      }
    }
    const proposedCheck = conditionalCheckText(sanitizedTexts[1], true);
    const check = exceedsDebateEvidence(serverCard, proposedCheck) ? "" : proposedCheck;
    sanitizedTexts[1] = hasUnfavorable
      ? toSummarySpicyBanmal([spicyComparison, rebuttal ?? spicyJab, check || metricCheck(serverCard)].filter(Boolean).join(" "))
      : hasFavorable ? `${toSummarySpicyBanmal(kindComparison)} ${rebuttal ?? spicyJab}`
        : toSummarySpicyBanmal(serverCard.topicId === "positioning" && !hold
          ? check || cardCheck(serverCard.topicId) : neutralOpinion);
    // 판정이 없는 1:1·유틸리티 카드는 두 코치가 같은 보류 사유를 되풀이하지 않게 관측값 사실과 점검으로 나눈다.
    const observed = !hasFavorable && !hasUnfavorable ? observationOpinions(serverCard, comparison) : null;
    if (observed) {
      sanitizedTexts[0] = observed.kind;
      sanitizedTexts[1] = observed.spicy;
    }
    const reason = buildSummaryCardFactText(serverCard);
    const evaluation = cardEvaluation(serverCard);
    let matchCase = duel?.text;
    let scene: SummaryCardScene | null = null;
    try {
      const focus = initiativeFocus(serverCard.debateQuestion);
      if (winner && focus) matchCase = options.matchCaseFor?.(focus);
      scene = winner !== null && serverCard.topicId !== "initiative" && options.sceneFor ? options.sceneFor(serverCard.topicId, winner) : null;
    } catch {
      // 장면은 보조 근거다. 고르지 못해도 지표 판정은 그대로 쓴다.
      scene = null;
    }
    // 재반박 칸: 승자와 주제를 따라 서버 문장을 쓴다. 다시 정규화해도 같은 문장이 나오게 카드 식별자로 고른다.
    const counterOpinion = exchange ? exchange.counter
      : serverCard.topicId === "duel" && matchCase
      ? "교전 수가 달라도 한 판의 비중은 같아요. 맞붙기 직전 엄폐 위치도 함께 볼까요?"
      : serverCard.debateQuestion === COUNTER_DEBATE
      ? "먼저 맞힌 교전과 기습을 받은 상황은 나눠 보죠. 첫 피해를 받은 뒤 바로 엄폐할 곳이 있었나요?"
      : pressureDebate && matchCase
      ? "먼저 맞힌 교전 수가 같은 두 판인데 결과는 달랐죠. 성공이 더 많았던 판에선 첫 명중 뒤에 어떤 선택을 했을까요?"
      : pressureDebate
      ? "압박은 강점으로 인정하되, 먼저 맞힌 교전이 어떻게 끝났는지 따로 확인해 보죠."
      : winner === "spicy" && serverCard.topicId === "duel"
      ? "승률만으론 조준과 자리 선택 중 어디서 차이가 났는지 모르죠. 맞붙기 전 엄폐까지 몇 걸음이었나요?"
      : winner === "spicy" && serverCard.topicId === "survival" && scene
      ? "이 장면을 조금 앞에서 멈춰 보죠. 사망 직전에 빠져나갈 길이 있었나요?"
      : winner === "spicy" && serverCard.topicId === "firepower" && sanitizedTexts[1].includes("포장지")
      ? "화력 차이는 인정합니다. 포장지는 뜯었으니 이제 첫 유효타가 나온 거리부터 같이 보시죠."
      : winner !== null
      ? pickBySeed(counterLines(serverCard.topicId, winner), `${serverCard.context.contextId}:${serverCard.topicId}:counter`)
      : undefined;
    const readyCard: SummaryCard = {
      ...serverCard,
      analysisStatus: "ready",
      kindOpinion: exchange?.kind ?? sanitizedTexts[0],
      spicyOpinion: exchange?.spicy ?? sanitizedTexts[1],
      ...(counterOpinion ? { counterOpinion } : {}),
      ...(scene ? { scene } : {}),
      ...(matchCase ? { matchCase } : {}),
      reason,
      evaluation,
      // 승패는 모델 선택이 아니라 비교 지표의 차이로 정한다.
      winner,
    };
    return readyCard;
  });

  const readyCards = normalizedCards.filter(card => card.analysisStatus === "ready");
  // 모든 카드에서 두 의견이 중립이면 서버 문장만 남은 결과라 성공으로 캐시하지 않는다.
  const judgedCards = readyCards.filter(card => serverWinner(card) !== null);
  if (judgedCards.length > 0 && neutralCards >= judgedCards.length) reject("all_neutral");
  const recentCheck = options.recentPattern && RECENT_CHECKS[options.recentPattern.topicId];
  const providerActionItems = readyCards.length === 0 ? [] : actionItems.items.flatMap((item) => {
    if (recentCheck && item.title === recentCheck.title && item.desc === recentCheck.desc) return [];
    const desc = conditionalCheckText(item.desc);
    if (!desc || /\d/u.test(item.title)) {
      actionDropReasons.push(desc ? "action_items:title_number" : "action_items:check_text");
      return [];
    }
    // 비교 결과 보완점이 없는 카드(모두 평균 이상이거나 방향이 없는 지표뿐)만 다루는 제안은
    // 약점을 전제한 표현(보완·높이기·줄이기 등)일 때만 뺀다. "유지되는지 확인"처럼 점검만 하는
    // 제안은 남긴다. 다른 카드 주제도 함께 다루면 그대로 유지한다.
    // 보류·미미한 차이만 있는 카드로는 자동 행동을 만들지 않는다. 횟수 기록의 조건부 점검은 유지한다.
    const eligible = (card: SummaryCard) => card.evidence.some(row => isUnfavorable(row) !== null || ((row.unit === "회" || row.metricId === "isolation_average") && isObservedEvidence(row) && !summaryComparisonHoldReason(row.metricId, row.unit, row.userMatchCount, row.denominator)));
    if (!readyCards.some(eligible)) return [];
    const text = `${item.title} ${desc}`;
    const namedRows = readyCards.flatMap(card => card.evidence).filter(row => text.includes(row.label.replace(/^평균 /u, "")));
    if (namedRows.some(row => summaryComparisonHoldReason(row.metricId, row.unit, row.userMatchCount, row.denominator)
      || (row.status === "comparable" && isSummaryComparisonSimilar(evidenceNumericValue(row, "user")!, evidenceNumericValue(row, "benchmark")!, row.unit, row.metricId)))) return [];
    const topics = actionItemTopics(text);
    if (topics.length > 0 && topics.every(topicId => {
      const card = readyCards.find(candidate => candidate.topicId === topicId);
      return card && !eligible(card);
    })) return [];
    if (topics.length > 0 && topics.every((topicId) => !isActionableTopic(readyCards, topicId)) && WEAKNESS_PREMISE.test(text)) {
      actionDropReasons.push("action_items:weakness_premise");
      return [];
    }
    return [{ ...item, desc }];
  });
  const serverActionItems = readyCards
    .map(card => weakestMetric(card))
    .filter((row): row is SummaryEvidence => row !== null)
    .map(row => ({ icon: "target", title: `${row.label} 점검`, desc: METRIC_CHECKS[row.metricId] }));
  // 보완점도 남은 모델 제안도 없으면 가장 앞선 강점 지표의 유지 확인을 하나 둔다.
  const strongest = serverActionItems.length === 0 ? strongestMetric(readyCards) : null;
  if (strongest) serverActionItems.push({ icon: "target", title: `${strongest.label} 유지 확인`, desc: MAINTENANCE_CHECK });
  // 모델 제안이 보완점 카드를 다루지 않으면 그 카드의 서버 점검을 함께 둔다.
  // 순서: 보완점 카드를 다루는 모델 제안 → 다루지 않은 보완점의 서버 점검 → 나머지 모델 제안.
  const weakCards = readyCards.filter(card => weakestMetric(card) !== null);
  const coversWeakCard = (item: { title: string; desc: string }) => actionItemTopics(`${item.title} ${item.desc}`)
    .some(topicId => weakCards.some(card => card.topicId === topicId));
  const coveredTopics = new Set(providerActionItems.flatMap(item => actionItemTopics(`${item.title} ${item.desc}`)));
  const uncoveredWeakItems = weakCards
    .filter(card => !coveredTopics.has(card.topicId))
    .map(card => weakestMetric(card) as SummaryEvidence)
    .map(row => ({ icon: "target", title: `${row.label} 점검`, desc: METRIC_CHECKS[row.metricId] }));
  const rankedActions = providerActionItems.length
    ? [...providerActionItems.filter(coversWeakCard), ...uncoveredWeakItems, ...providerActionItems.filter(item => !coversWeakCard(item))]
    : serverActionItems;
  const normalizedActionItems = (recentCheck && readyCards.length
    ? [{ icon: "target", title: recentCheck.title, desc: recentCheck.desc }, ...rankedActions.filter(item => item.title !== recentCheck.title && item.desc !== recentCheck.desc)]
    : rankedActions).slice(0, 3);
  const finalCards = normalizedCards.map(cloneCard);
  // 칭호는 설명 문장과 같은 대표 지표를 가리켜야 하므로 서버가 고른 대표 강점의 칭호로 확정한다.
  // 대표 강점이 없거나 모델 칭호가 다른 맛·단정 표현으로 거부되면 기본 칭호를 쓴다.
  const titleEvidence = strongestMetric(readyCards);
  safeSignature = titleEvidence && !signatureModeRejected ? SUMMARY_METRIC_TITLES[titleEvidence.metricId] ?? SAFE_SIGNATURE : SAFE_SIGNATURE;
  const representative = titleEvidence ?? readyCards.flatMap(card => card.evidence).find(isObservedEvidence);
  const representativeCard = readyCards.find(card => card.evidence.some(row => row.id === representative?.id));
  safeSignatureSub = representative && representativeCard
    ? `관측 ${representative.userMatchCount ?? representativeCard.context.userMatchCount}경기: ${buildSummaryCardFactText({ ...representativeCard, evidence: [representative] })}`
    : "이번 관측에서 평가할 지표가 충분하지 않습니다.";
  // Include every card, independent of provider winners and card-local praise.
  safeVerdict = groundedVerdict(finalCards, options.recentPattern);
  if (finalCards.every((card) => card.dataStatus === "unavailable")) reject("all_unavailable");
  const usable = finalCards.some((card) => card.analysisStatus === "ready");
  if (!usable && cacheable) reject("all_unavailable");
  if (!cacheable) {
    safeSignature = SAFE_SIGNATURE;
    safeSignatureSub = SAFE_SIGNATURE_SUB;
  }
  const legacyIssues = finalCards.map((card) => {
    const comparableEvidence = card.evidence.filter((evidence) => evidence.status === "comparable" && evidence.userValue !== null && evidence.benchmarkValue !== null);
    return {
      topic: card.topic,
      question: card.question,
      kindOpinion: card.kindOpinion,
      spicyOpinion: card.spicyOpinion,
      winner: card.winner,
      reason: card.reason,
      evaluation: card.evaluation,
      userStats: comparableEvidence.map((evidence) => ({ label: evidence.label, value: evidence.userValue as string })),
      benchmarkStats: comparableEvidence.map((evidence) => ({ label: evidence.benchmarkLabel, value: evidence.benchmarkValue as string })),
    };
  });

  const final = {
    schemaVersion: AI_SUMMARY_CARD_VERSION,
    analysisStatus: cacheable ? "complete" : "partial",
    signature: safeSignature,
    signatureSub: safeSignatureSub,
    finalVerdict: safeVerdict,
    cards: finalCards,
    debateIssues: legacyIssues,
    actionItems: normalizedActionItems,
  } as Record<string, unknown> & { schemaVersion: 2; cards: SummaryCard[]; analysisStatus: "complete" | "partial" };
  return { final, cacheable, usable, rejectReasons, actionDropReasons, dialogueAdoption };
}

// ---- 토론 주제 선택 ----
// 주제마다 대표 지표 하나만 순위에 쓴다. 점수 = |차이| / 최소 의미 차이(카드 판정과 같은 기준), 상한 5.
// 지표 여러 개 중 최댓값을 쓰면 지표가 많은 주제(교전 주도권)가 늘 유리해진다. 편집 우선순위이며 유의성 검정이 아니다.
const SELECTION_SCORE_CAP = 5;
// 셋째 칸은 다음 비교 후보의 점수가 이 값 이상일 때만 비교 주제를 쓰고, 아니면 관측 주제에 자리를 준다.
const OBSERVATION_SLOT_MIN_SCORE = 2;
// 1:1 관측 카드는 1:1 교전이 이만큼 관측돼야 후보다.
const DUEL_OBSERVATION_MIN_EVENTS = 5;
const TOPIC_ORDER: readonly SummaryTopicId[] = ["firepower", "initiative", "trade_backup", "positioning", "survival", "duel", "utility"];
// 비교·관측 후보로 세 칸을 못 채울 때의 순서. 개인 관측만으로 설명할 수 있는 주제를 먼저 두고, 비교가 핵심인 화력·주도권은 뒤로 둔다(이전 선택과 같다).
const FILL_ORDER: readonly SummaryTopicId[] = ["positioning", "survival", "utility", "trade_backup", "initiative", "firepower", "duel"];
const TOPIC_REPRESENTATIVES: Partial<Record<SummaryTopicId, readonly string[]>> = {
  firepower: ["damage_average"],
  initiative: ["initiative_rate", "pressure_index"],
  trade_backup: ["backup_latency"],
  positioning: ["isolation_average"],
  survival: ["death_phase"],
  duel: ["duel_win_rate"],
};

/** 같은 문자열이면 같은 값(FNV-1a). 관측 주제를 사용자마다 고르게 돌리는 데만 쓴다. */
function seededRank(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash ^ value.charCodeAt(index)) >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

type TopicCandidate = { topicId: SummaryTopicId; score: number; favorable: boolean | null; observed: number; evidenceCount: number };

/**
 * 카드 근거(서버 지표)로 토론 주제 3개를 고른다. 같은 근거면 같은 결과다(사용자 이력은 쓰지 않는다).
 * ① 점수 1위 ② 반대 방향(강점↔약점) 중 1위, 없으면 다음 순위 ③ 다음 비교 후보가 충분히 크면 비교, 아니면 관측 주제.
 * 비교 후보가 0~1개면 관측 주제가 빈 칸을 채우고, 그래도 모자라면 근거 부족 카드가 될 주제를 고정 순서로 채운다.
 */
export function selectSummaryCardTopics(evidence: readonly SummaryEvidenceInput[], userMatchCount: number, recent?: RecentPattern): string[] {
  const rows = new Map<string, SummaryEvidence>();
  for (const raw of evidence) {
    if (!isRecord(raw as unknown)) continue;
    const normalized = normalizeEvidenceInput({ ...raw, userMatchCount: raw.userMatchCount ?? userMatchCount }, "topic-selection");
    // 카드에서 비교값을 떼는 관측 전용 지표는 주제 선택·승자 예측에도 쓰지 않는다.
    if (normalized && !rows.has(normalized.metricId)) rows.set(normalized.metricId, OBSERVATION_ONLY_METRIC_IDS.has(normalized.metricId) ? observationOnlyEvidence(normalized) : normalized);
  }
  const order = (topicId: SummaryTopicId) => TOPIC_ORDER.indexOf(topicId);
  const observedOf = (row: SummaryEvidence) => row.unit === "%" ? row.denominator ?? 0 : row.userMatchCount ?? userMatchCount;

  const comparisons: TopicCandidate[] = [];
  for (const topicId of TOPIC_ORDER) {
    for (const metricId of TOPIC_REPRESENTATIVES[topicId] ?? []) {
      const row = rows.get(metricId);
      const unfavorable = row ? isUnfavorable(row) : null;
      if (!row || unfavorable === null) continue;
      const user = evidenceNumericValue(row, "user")!, benchmark = evidenceNumericValue(row, "benchmark")!;
      const score = Math.min(SELECTION_SCORE_CAP, Math.abs(user - benchmark) / summaryMinMeaningfulGap(benchmark, row.unit, row.metricId));
      // 순위는 대표 지표로 매기지만 방향(②칸의 반대 방향)은 카드의 최종 승자로 정한다. 주제 안 다른 지표가 승자를 바꿀 수 있다.
      const winner = serverWinner({ evidence: SUMMARY_TOPIC_DEFINITIONS[topicId].metricIds.map((id) => rows.get(id)).filter((item): item is SummaryEvidence => Boolean(item)) } as SummaryCard);
      const favorable = winner === "kind" ? true : winner === "spicy" ? false : null;
      comparisons.push({ topicId, score, favorable, observed: observedOf(row), evidenceCount: 1 });
      break;
    }
  }
  comparisons.sort((a, b) => b.score - a.score || b.observed - a.observed || order(a.topicId) - order(b.topicId));

  const observedRows = (topicId: SummaryTopicId) => SUMMARY_TOPIC_DEFINITIONS[topicId].metricIds
    .map((metricId) => rows.get(metricId)).filter((row): row is SummaryEvidence => Boolean(row && row.userValue !== null));
  const observations: TopicCandidate[] = [];
  const duelRow = rows.get("duel_win_rate");
  if (duelRow && duelRow.userValue !== null && (duelRow.denominator ?? 0) >= DUEL_OBSERVATION_MIN_EVENTS) {
    observations.push({ topicId: "duel", score: 0, favorable: null, observed: (duelRow.userMatchCount ?? userMatchCount) / Math.max(userMatchCount, 1), evidenceCount: observedRows("duel").length });
  }
  const utilityRows = observedRows("utility");
  if (utilityRows.length > 0) {
    observations.push({ topicId: "utility", score: 0, favorable: null, observed: Math.max(...utilityRows.map((row) => row.userMatchCount ?? userMatchCount)) / Math.max(userMatchCount, 1), evidenceCount: utilityRows.length });
  }
  // 관측 경기 비율이 같으면 근거 행 수로 고르지 않는다. 행이 많은 유틸리티가 늘 이겨 1:1 카드가 한 번도 안 나왔다(운영 재생 29건 중 0건).
  // 대신 이 사용자의 관측값으로 만든 시드로 고른다. 같은 입력이면 같은 결과이고, 사용자마다 관측 주제가 고르게 돈다.
  const seed = [...rows.values()].map((row) => `${row.metricId}=${row.userValue ?? ""}`).join("|");
  const rotation = (topicId: SummaryTopicId) => seededRank(`${seed}#${topicId}`);
  observations.sort((a, b) => b.observed - a.observed || rotation(a.topicId) - rotation(b.topicId) || order(a.topicId) - order(b.topicId));

  const picked: TopicCandidate[] = [];
  const isPicked = (candidate: TopicCandidate) => picked.some((item) => item.topicId === candidate.topicId);
  const take = (candidate: TopicCandidate | undefined) => { if (candidate && !isPicked(candidate) && picked.length < 3) picked.push(candidate); };
  if (comparisons.length >= 2) {
    take(comparisons[0]);
    const first = picked[0].favorable;
    take(comparisons.find((candidate) => !isPicked(candidate) && first !== null && candidate.favorable === !first) ?? comparisons.find((candidate) => !isPicked(candidate)));
    // 첫 두 칸의 강약 균형을 지키고 세 번째에만 반복 기록을 반영한다. 비교 불가 주제를 강제로 만들지 않는다.
    take(comparisons.find(candidate => candidate.topicId === recent?.topicId));
    const nextComparison = comparisons.find((candidate) => !isPicked(candidate));
    const observation = observations.find((candidate) => !isPicked(candidate));
    take(nextComparison && (nextComparison.score >= OBSERVATION_SLOT_MIN_SCORE || !observation) ? nextComparison : observation);
  }
  [...comparisons, ...observations].forEach(take);
  FILL_ORDER.forEach((topicId) => take({ topicId, score: 0, favorable: null, observed: 0, evidenceCount: 0 }));
  return picked.map((candidate) => SUMMARY_TOPIC_DEFINITIONS[candidate.topicId].topic);
}

export function parseSummaryCards(input: unknown): SummaryCard[] | null {
  let candidate: unknown = input;
  if (isRecord(input) && Object.prototype.hasOwnProperty.call(input, "cards")) {
    if (input.schemaVersion !== undefined && input.schemaVersion !== AI_SUMMARY_CARD_VERSION) return null;
    candidate = input.cards;
  }
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  return validateCardCatalog(candidate as SummaryCard[]);
}
