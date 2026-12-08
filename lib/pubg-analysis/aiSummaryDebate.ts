/**
 * Structural validation and pairing for the debate evidence emitted by the
 * multi-match AI summary.  Gemini is instructed to keep the two stat arrays in
 * lockstep, but the renderer must never trust array position as that contract
 * is not enforceable at runtime.
 *
 * This module intentionally has no server, database, or React dependencies so
 * the same matcher can be used at the API boundary and in the client renderer.
 */

export interface DebateStat {
  label: string;
  value: string;
  numericValue?: number;
}

export interface DebateStatPair {
  user: DebateStat;
  benchmark: DebateStat;
}

/**
 * Server-owned evidence for one metric.  The route fills this from the main
 * mode's already-formatted user/benchmark values; provider values are never
 * trusted for the quantitative evidence that reaches the UI.
 */
export type CanonicalDebateEvidenceMap = Readonly<Record<string, DebateStatPair>>;

const COUNT_UNIT = "count";
const UNIT_LESS = "unitless";
type MeasurementDimension = "percentage" | "duration" | "distance" | "count" | "scalar";
type MeasurementUnit = "%" | "ms" | "s" | "m" | typeof COUNT_UNIT | typeof UNIT_LESS;
type Measurement = { dimension: MeasurementDimension; unit: MeasurementUnit; baseValue: number };

const MEASUREMENT_PATTERN = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(%|ms|밀리초|s|secs?|초|m|미터|회|횟수)?$/iu;

/**
 * Canonical metric names.  Aliases are deliberately narrow: only labels that
 * describe the same metric are grouped.  In particular, generic smoke rescue
 * wording is not silently treated as the teammate-knock opportunity rate.
 */
const METRIC_DEFINITIONS: Array<{
  key: string;
  dimension: MeasurementDimension;
  aliases: string[];
}> = [
  { key: "backup_latency", dimension: "duration", aliases: [
    "아군 백업 속도", "백업 속도", "평균 백업 속도",
    "상위권 백업 속도", "동일 티어 백업 속도",
    "상위권 평균 백업 속도", "동일 티어 평균 백업 속도",
  ] },
  { key: "damage_average", dimension: "scalar", aliases: [
    "평균 화력", "평균 딜량", "평균 피해량", "평균 딜", "평균 데미지", "평균 대미지",
    // 카드 주제명을 빌려 쓴 `화력 지표`는 같은 지표다. 단독 `화력`은 일반 표현이라 넣지 않는다.
    "화력 지표",
    "상위권 평균 화력", "상위권 평균 딜량", "상위권 평균 피해량", "상위권 평균 딜", "상위권 평균 데미지", "상위권 평균 대미지",
    "동일 티어 평균 화력", "동일 티어 평균 딜량", "동일 티어 평균 피해량", "동일 티어 평균 딜", "동일 티어 평균 데미지", "동일 티어 평균 대미지",
    "상위권 화력", "상위권 딜량", "상위권 피해량", "상위권 딜", "동일 티어 화력", "동일 티어 딜량", "동일 티어 피해량", "동일 티어 딜",
  ] },
  { key: "initiative_rate", dimension: "percentage", aliases: [
    "선제 타격 성공률", "평균 선제 타격 성공률", "상위권 선제 타격 성공률", "동일 티어 선제 타격 성공률", "상위권 평균 선제 타격 성공률", "동일 티어 평균 선제 타격 성공률",
    "주도권 성공률", "선제 공격 성공률", "평균 주도권 성공률", "평균 선제 공격 성공률",
    "상위권 주도권 성공률", "상위권 선제 공격 성공률",
    "동일 티어 주도권 성공률", "동일 티어 선제 공격 성공률",
    "상위권 평균 주도권 성공률", "상위권 평균 선제 공격 성공률",
    "동일 티어 평균 주도권 성공률", "동일 티어 평균 선제 공격 성공률",
  ] },
  { key: "duel_win_rate", dimension: "percentage", aliases: [
    "1:1 교전 승률", "1:1 승률", "평균 1:1 교전 승률", "평균 1:1 승률",
    // 모델이 `1:1`을 `1대1`로 바꿔 쓰는 경우가 있어 같은 지표로 받는다.
    "1대1 교전 승률", "1대1 승률",
    "상위권 1:1 승률", "동일 티어 1:1 승률", "상위권 1:1 교전 승률", "동일 티어 1:1 교전 승률",
    "상위권 평균 1:1 교전 승률", "동일 티어 평균 1:1 교전 승률",
    "상위권 평균 1:1 승률", "동일 티어 평균 1:1 승률",
    // Prompt prose sometimes decorates the metric instead of using the
    // evidence label verbatim (for example, "1:1 교전에서의 괴물 같은
    // 결정력(79%)"). Keep these aliases explicit and narrow so generic
    // "결정력" wording is not guessed as a duel metric.
    "1:1 교전 결정력", "1:1 교전에서의 결정력", "1:1 교전에서의 괴물 같은 결정력",
    "1:1 교전에서의 괴물같은 결정력",
    "상위권 1:1 교전 결정력", "동일 티어 1:1 교전 결정력",
    "상위권 평균 1:1 교전 결정력", "동일 티어 평균 1:1 교전 결정력",
  ] },
  { key: "pressure_index", dimension: "scalar", aliases: [
    "압박 지수", "평균 압박 지수", "상위권 압박 지수", "동일 티어 압박 지수",
    "압박 지표", "평균 압박 지표",
    "상위권 평균 압박 지수", "동일 티어 평균 압박 지수",
  ] },
  { key: "reaction_latency", dimension: "duration", aliases: [
    "반격 소요 시간", "평균 반격 소요 시간", "상위권 반격 소요 시간", "동일 티어 반격 소요 시간", "상위권 평균 반격 소요 시간", "동일 티어 평균 반격 소요 시간", "첫 반격 명중 간격",
    "대응 사격 속도", "반응 속도", "평균 대응 사격 속도", "평균 반응 속도",
    "상위권 대응 사격 속도", "동일 티어 대응 사격 속도",
    "상위권 평균 대응 사격 속도", "동일 티어 평균 대응 사격 속도",
    "상위권 반응 속도", "동일 티어 반응 속도", "상위권 평균 반응 속도", "동일 티어 평균 반응 속도",
  ] },
  { key: "counter_failure_rate", dimension: "percentage", aliases: [
    "3초 내 대응 실패율", "대응 실패율", "평균 3초 내 대응 실패율",
    "상위권 3초 내 대응 실패율", "동일 티어 3초 내 대응 실패율",
    "상위권 평균 3초 내 대응 실패율", "동일 티어 평균 3초 내 대응 실패율",
  ] },
  { key: "smoke_opportunity_rate", dimension: "percentage", aliases: [
    "아군 기절 대비 연막 구출률", "아군 기절 대비 연막 구출 성공률",
    "아군 기절 대비 평균 연막 구출률", "아군 기절 대비 평균 연막 구출 성공률",
    "상위권 아군 기절 대비 연막 구출률", "상위권 아군 기절 대비 연막 구출 성공률",
    "동일 티어 아군 기절 대비 연막 구출률", "동일 티어 아군 기절 대비 연막 구출 성공률",
    "상위권 기회 대비 평균 연막 구출률", "상위권 기회 대비 평균 연막 구출 성공률",
    "동일 티어 기회 대비 평균 연막 구출률", "동일 티어 기회 대비 평균 연막 구출 성공률",
  ] },
  { key: "trade_success_rate", dimension: "percentage", aliases: [
    "복수 성공률", "트레이드 성공률", "평균 복수 성공률", "평균 트레이드 성공률",
    "상위권 복수 성공률", "동일 티어 복수 성공률", "상위권 평균 복수 성공률", "동일 티어 평균 복수 성공률",
    "상위권 트레이드 성공률", "동일 티어 트레이드 성공률",
    "상위권 평균 트레이드 성공률", "동일 티어 평균 트레이드 성공률",
  ] },
  { key: "solo_kill_share", dimension: "percentage", aliases: [
    "솔로 비중", "솔로 킬 비중", "솔로킬 비중", "평균 솔로 비중", "평균 솔로 킬 비중", "평균 솔로킬 비중",
    "상위권 솔로 비중", "상위권 솔로 킬 비중", "상위권 솔로킬 비중", "동일 티어 솔로 비중", "동일 티어 솔로 킬 비중", "동일 티어 솔로킬 비중",
    "상위권 평균 솔로 비중", "상위권 평균 솔로 킬 비중", "상위권 평균 솔로킬 비중",
    "동일 티어 평균 솔로 비중", "동일 티어 평균 솔로 킬 비중", "동일 티어 평균 솔로킬 비중",
  ] },
  { key: "death_phase", dimension: "scalar", aliases: [
    "사망 페이즈", "평균 사망 페이즈", "상위권 사망 페이즈", "동일 티어 사망 페이즈",
    "상위권 평균 사망 페이즈", "동일 티어 평균 사망 페이즈",
  ] },
];

const METRIC_BY_KEY = new Map(METRIC_DEFINITIONS.map((metric) => [metric.key, metric]));

// The UI/prompt names this debate topic `1:1 결정력`, and Gemini can reuse
// that exact wording in the structured stat arrays. Accept it only while
// pairing those arrays: treating the short topic label as measured prose
// would make the benchmark sanitizer erase a safe card title whenever the
// benchmark itself is unavailable.
const PAIR_ONLY_METRIC_ALIASES = new Map<string, string>([
  ["1:1 결정력", "duel_win_rate"],
  ["평균 1:1 결정력", "duel_win_rate"],
  ["상위권 1:1 결정력", "duel_win_rate"],
  ["동일 티어 1:1 결정력", "duel_win_rate"],
  ["상위권 평균 1:1 결정력", "duel_win_rate"],
  ["동일 티어 평균 1:1 결정력", "duel_win_rate"],
]);

const BENCHMARK_LANGUAGE_PATTERN = /(?:비교\s*평균|비슷한\s*조건\s*평균|동일\s*조건\s*[·ㆍ・.]?\s*동일\s*티어|동일\s*티어|상위권|엘리트|벤치마크|benchmark)/iu;
const NUMERIC_VALUE_PATTERN = /[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(?:%|ms|밀리초|s|secs?|초|m|미터|회|횟수)?/iu;
const NUMERIC_VALUE_SOURCE = "[+-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)\\s*(?:%|ms|밀리초|s|secs?|초|m|미터|회|횟수)?";
const SAFE_UNRELATED_COUNT_PATTERN = /(?:최근|지난)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+))\s*(?:판|경기)/giu;

function normalizeSummaryMode(mode: string): string {
  const normalized = mode.trim().toLocaleLowerCase();
  if (normalized.includes("solo-squad") || normalized.includes("solo_squad")) return "solo-squad";
  if (normalized.includes("solo-duo") || normalized.includes("solo_duo")) return "solo-duo";
  if (normalized.includes("squad") || normalized.includes("스쿼드")) return "squad";
  if (normalized.includes("duo") || normalized.includes("듀오")) return "duo";
  if (normalized.includes("solo") || normalized.includes("솔로")) return "solo";
  return normalized;
}

function summaryModeMarkers(value: string): Set<string> {
  const protectedCompoundModes: Array<{ mode: string; pattern: RegExp }> = [
    { mode: "solo-squad", pattern: /(?:솔로[\s_·ㆍ・/\-]*스쿼드|solo[\s_·ㆍ・/\-]*squad)/giu },
    { mode: "solo-duo", pattern: /(?:솔로[\s_·ㆍ・/\-]*듀오|solo[\s_·ㆍ・/\-]*duo)/giu },
  ];
  const markers = new Set<string>();
  let remaining = value;
  // `solo` is also a telemetry concept (a kill earned without meaningful
  // teammate damage), not only a PUBG queue mode. Protect the explicit
  // metric phrases before scanning prose for foreign-mode markers so a DUO
  // debate about solo kills is not discarded as mixed-mode evidence.
  const soloMetricPatterns = [
    /(?:순수\s*무력\s*)?솔로\s*킬(?!(?:\s*비중)?\s*(?:모드|경기(?!\s*당)|게임(?!\s*당)|매치(?!\s*당)|큐(?:우)?|queue|룰셋))(?:\s*비중)?/giu,
    /솔로\s*비중(?!\s*(?:모드|경기(?!\s*당)|게임(?!\s*당)|매치(?!\s*당)|큐(?:우)?|queue|룰셋))/giu,
    /솔로\s*교전력(?!\s*(?:모드|경기(?!\s*당)|게임(?!\s*당)|매치(?!\s*당)|큐(?:우)?|queue|룰셋))/giu,
    /\bsolo\s+kills?\b(?!(?:\s+share)?\s*(?:mode|queue|game|match|ruleset|모드|큐|게임(?!\s*당)|매치(?!\s*당)|경기(?!\s*당)))(?:\s+share)?/giu,
  ];
  soloMetricPatterns.forEach((pattern) => {
    remaining = remaining.replace(pattern, " ");
  });
  protectedCompoundModes.forEach(({ mode, pattern }) => {
    if (pattern.test(remaining)) markers.add(mode);
    remaining = remaining.replace(pattern, " ");
  });
  if (/(?:스쿼드|squad)/iu.test(remaining)) markers.add("squad");
  if (/(?:듀오|duo)/iu.test(remaining)) markers.add("duo");
  if (/(?:솔로|solo)/iu.test(remaining)) markers.add("solo");
  return markers;
}

/** Return true when any prose field in a payload explicitly names another mode. */
export function hasUnsupportedAiSummaryMode(value: unknown, allowedMode: string): boolean {
  const normalizedAllowedMode = normalizeSummaryMode(allowedMode);
  const visit = (candidate: unknown): boolean => {
    if (typeof candidate === "string") {
      const markers = summaryModeMarkers(candidate);
      return Array.from(markers).some((marker) => marker !== normalizedAllowedMode);
    }
    if (Array.isArray(candidate)) return candidate.some(visit);
    if (candidate && typeof candidate === "object") {
      return Object.values(candidate as Record<string, unknown>).some(visit);
    }
    return false;
  };
  return visit(value);
}

/**
 * A benchmark comparison is only allowed to keep a provider-authored
 * direction when the predicate names a measurable direction and that
 * direction is meaningful for the metric.  Generic quality words such as
 * `좋다` are deliberately not mapped: the sanitizer cannot know whether a
 * higher damage/latency value is favourable from prose alone.
 */
type DirectionPredicate = "generic" | "higher" | "lower" | "faster" | "slower" | null;

const GENERIC_DIRECTION_PATTERN = /(?:좋(?:습니다|다|아요|은|게)|우수(?:합니다|하다|해요)?|뛰어나(?:요|다|습니다)?|better|best)/iu;
const HIGHER_DIRECTION_PATTERN = /(?:더\s*)?(?:높(?:습니다|다|아요|은)|많(?:습니다|다|아요|은)|상회|초과|higher|above|more)/iu;
const LOWER_DIRECTION_PATTERN = /(?:더\s*)?(?:낮(?:습니다|다|아요|은)|적(?:습니다|다|어요|은)|미만|lower|below|less)/iu;
const FASTER_DIRECTION_PATTERN = /(?:더\s*)?(?:빠르(?:습니다|다|어요|은)|신속(?:합니다|하다|해요)?|fast(?:er)?)/iu;
const SLOWER_DIRECTION_PATTERN = /(?:더\s*)?(?:느리(?:습니다|다|어요|은)|slow(?:er)?)/iu;

/** Metrics for which a larger canonical value is a favourable comparison. */
export const AI_SUMMARY_HIGHER_IS_BETTER: Readonly<Record<string, boolean>> = {
  damage_average: true,
  initiative_rate: true,
  duel_win_rate: true,
  pressure_index: true,
  smoke_opportunity_rate: true,
  trade_success_rate: true,
  solo_kill_share: true,
  death_phase: true,
  // 보조 지표. 카드에 함께 보이지만 승자·주제 선택에는 쓰지 않는다(aiSummaryCards AUXILIARY_METRIC_IDS).
  kills_average: true,
  survival_time: true,
  revive_rate: true,
  backup_latency: false,
  reaction_latency: false,
  counter_failure_rate: false,
};

// 사용자 값이 합산 비율이 아니라 경기별 비율의 평균인 지표. 모집단 평균(benchmark_stats_by_tier_v2)도 경기별 비율의 평균이다.
export const PER_MATCH_AVERAGE_RATES: ReadonlySet<string> = new Set(["duel_win_rate"]);

// 제품 정책이며 통계적 유의성 기준이 아님. 비율은 %p, 연속형은 비교 평균 대비 상대 차이를 쓴다.
export const AI_SUMMARY_COMPARISON_POLICY = { relativeGap: 0.05, percentagePointGap: 3, minContinuousMatches: 2, minRateEvents: 5 } as const;

export function summaryComparisonHoldReason(metricId: string, unit: string, userMatchCount?: number, denominator?: number | null): string | null {
  // 1:1 승률은 경기별 승률의 평균이라 연속형처럼 관측 경기 수도 본다.
  if ((unit !== "%" || metricId === "duel_win_rate") && unit !== "회" && userMatchCount !== undefined && userMatchCount < AI_SUMMARY_COMPARISON_POLICY.minContinuousMatches) {
    return `이 지표는 ${userMatchCount}경기만 관측되어 비교 판정을 보류합니다.`;
  }
  if (unit === "%" && denominator != null && denominator < AI_SUMMARY_COMPARISON_POLICY.minRateEvents) {
    return `내 관측이 ${denominator}건이라 비교 평균과 견주지 않습니다.`;
  }
  return null;
}

// 연속형 지표의 최소 의미 차이 하한. 비교 평균이 작으면 5%만으로는 표시 반올림 수준의 차이도 강약으로 읽힌다.
// 주제 선택과 카드 판정이 같은 기준을 써야 선택에서는 비슷한데 카드에서는 강점이 되는 모순이 없다. 편집 기준이며 유의성 검정이 아니다.
// 비율 지표 중 경기별 비율의 평균은 1:1이 한두 번뿐인 경기가 0%·100%로 튀어 차이가 쉽게 커진다. 같은 3%p로 보면
// 거의 모든 요약에서 1:1이 가장 큰 차이가 돼(운영 재생 50건 중 40건) 의미 있는 차이를 넓게 잡는다.
export const SUMMARY_MIN_PERCENTAGE_POINT_GAP: Readonly<Record<string, number>> = {
  duel_win_rate: 10,
};

export const SUMMARY_MIN_ABSOLUTE_GAP: Readonly<Record<string, number>> = {
  damage_average: 20,
  kills_average: 0.3,
  pressure_index: 0.3,
  reaction_latency: 0.1,
  backup_latency: 1,
  isolation_average: 0.2,
  death_phase: 0.5,
  survival_time: 60,
};

/** 이 차이 이하면 비교 평균과 비슷한 수준이다. 비율은 3%p, 연속형은 max(비교 평균의 5%, 지표별 하한). */
export function summaryMinMeaningfulGap(benchmark: number, unit: string, metricId?: string): number {
  if (unit === "%") return (metricId ? SUMMARY_MIN_PERCENTAGE_POINT_GAP[metricId] : undefined) ?? AI_SUMMARY_COMPARISON_POLICY.percentagePointGap;
  return Math.max(Math.abs(benchmark) * AI_SUMMARY_COMPARISON_POLICY.relativeGap, metricId ? SUMMARY_MIN_ABSOLUTE_GAP[metricId] ?? 0 : 0);
}

export function isSummaryComparisonSimilar(user: number, benchmark: number, unit: string, metricId?: string): boolean {
  return Math.abs(user - benchmark) <= summaryMinMeaningfulGap(benchmark, unit, metricId) + 1e-9;
}

function directionPredicate(value: string): DirectionPredicate {
  if (FASTER_DIRECTION_PATTERN.test(value)) return "faster";
  if (SLOWER_DIRECTION_PATTERN.test(value)) return "slower";
  if (HIGHER_DIRECTION_PATTERN.test(value)) return "higher";
  if (LOWER_DIRECTION_PATTERN.test(value)) return "lower";
  if (GENERIC_DIRECTION_PATTERN.test(value)) return "generic";
  return null;
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function compactLabel(label: string): string {
  // Whitespace/case normalization is safe for labels. Do not strip
  // punctuation or qualifier text here: doing so would silently turn an
  // unknown label into one of the explicit aliases (for example, `11 승률`
  // into `1:1 승률`) and reintroduce the very fuzzy pairing this boundary is
  // intended to prevent.
  return label
    .toLocaleLowerCase()
    .trim()
    .replace(/\s*[:：]\s*/g, ":")
    .replace(/\s+/g, " ");
}

function metricKey(label: string): string | null {
  const compact = compactLabel(label);
  const pairOnlyKey = PAIR_ONLY_METRIC_ALIASES.get(compact);
  if (pairOnlyKey) return pairOnlyKey;
  for (const metric of METRIC_DEFINITIONS) {
    if (metric.aliases.some((alias) => compactLabel(alias) === compact)) return metric.key;
  }
  // Unknown labels are deliberately not pairable.  An exact match is not
  // enough: Gemini frequently emits generic labels (for example, "항목" or
  // "상위권") whose apparent equality says nothing about the metric.
  return null;
}

function metricKeysInText(value: string): string[] {
  const compact = compactLabel(value);
  return METRIC_DEFINITIONS
    .filter((metric) => metric.aliases.some((alias) => compact.includes(compactLabel(alias))))
    .map((metric) => metric.key);
}

function splitBenchmarkLanguageClauses(value: string): string[] {
  // Gemini tends to place one comparison per comma/conjunction. Splitting at
  // these boundaries lets us remove one unsupported metric while preserving a
  // supported comparison in the same paragraph. Comparison words such as
  // `대비`/`vs` deliberately stay inside one clause: they join the benchmark
  // and user values that must be canonicalized as a pair.
  // Protect decimal points first. Without this guard `5.36s` becomes two
  // clauses (`5.` and `36s`), which drops the benchmark side of a cached
  // comparison before the metric/value validator can canonicalize it.
  const decimalPlaceholder = "\uE000";
  return value
    .replace(/(?<=\d)\.(?=\d)/gu, decimalPlaceholder)
    .split(/(?<=[.!?。！？,，;；])\s*|\s+(?:(?:그리고|및|하지만|다만|반면에)\s+)/iu)
    // A sentence boundary leaves a discourse connector (`다만`, `그리고`,
    // …) at the start of the next clause. It is not part of the metric
    // subject grammar, so remove only that leading connector before the
    // anchored comparison validator runs.
    .map((clause) => clause.replace(/^(?:그리고|및|하지만|다만|반면에)\s+/iu, "").trim())
    .map((clause) => clause.replaceAll(decimalPlaceholder, "."))
    .filter(Boolean);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type ComparisonSide = "user" | "benchmark" | null;

type MetricNumberOccurrence = {
  aliasStart: number;
  aliasEnd: number;
  numberStart: number;
  numberEnd: number;
  side: ComparisonSide;
};

const COMPARISON_BOUNDARY_PATTERN = /(?:대비|비교하면|비교해|vs|보다|그리고|및|하지만|다만|반면에|[,，;；.!?。！？])/giu;
const USER_COMPARISON_MARKER_PATTERN = /(?:내|나의|유저|사용자|현재(?:\s*기록)?)/iu;
const BENCHMARK_DIRECTIONAL_PATTERN = /(?:벤치마크|benchmark|동일\s*조건\s*[·ㆍ・.]?\s*동일\s*티어|동일\s*티어|상위권|엘리트)(?:\s*(?:을|를|에|과|와|보다|대비|기준(?:으로)?))?\s*(?:크게|완전히|상당히|훨씬)?\s*(?:압도(?:합니다|했다|한다|해요)?|미달(?:합니다|했다|한다|해요)?|우위(?:입니다|다|에\s*있습니다?|에\s*있다)?|열위(?:입니다|다|에\s*있습니다?|에\s*있다)?|능가(?:합니다|했다|한다|해요)?|앞서(?:갑니다|갑니다|고|며|있습니다?|있다)?|뒤처져?(?:\s*있습니다?|\s*있다)?)/iu;
const NEUTRAL_BENCHMARK_COMPARISON = "검증된 경기 지표를 바탕으로 분석합니다";
const NEUTRAL_BENCHMARK_SENTENCE = `${NEUTRAL_BENCHMARK_COMPARISON}.`;
const DEBATE_QUESTION_END_PATTERN = /(?:[?？]|(?:인가|일까|할까|했나|있는가|어떤가|충분한가)(?:요)?[.!]?)\s*$/u;

// The route keeps the full benchmark provenance in its prompt for auditability,
// but that audit string is not useful inside a coach sentence.  These patterns
// are deliberately limited to the exact provenance vocabulary emitted by the
// prompt (`BGMS 표본 평균`, its legacy spelling, `player-match 표본`, and the
// per-metric `n=` marker). The mode guard runs before this preparation and
// canonical metric/value validation runs before the final sentence formatting.
const TECHNICAL_PROVENANCE_SOURCE = String.raw`(?:모드\s*[·ㆍ・.]\s*매치\s*유형\s*[·ㆍ・.]\s*티어\s*기준\s*BGMS\s*표본\s*평균|동일\s*조건\s*[·ㆍ・.]\s*동일\s*티어\s*BGMS\s*분석\s*표본\s*평균)`;
const TECHNICAL_PROVENANCE_SCOPE_SOURCE = String.raw`\s*\[\s*모드\s+[^\]\n]{1,160}\]`;
const TECHNICAL_PROVENANCE_METRIC_PREFIX_PATTERN = new RegExp(
  `${TECHNICAL_PROVENANCE_SOURCE}(?:${TECHNICAL_PROVENANCE_SCOPE_SOURCE})?\\s*;?\\s*(?:(?:${NUMERIC_VALUE_SOURCE})\\s*)?player-match\\s*표본(?:\\s*(?:평균|인))?\\s*;?\\s*해당\\s*지표\\s*n\\s*=\\s*\\d+\\s*:\\s*`,
  "giu",
);
const TECHNICAL_PROVENANCE_COUNT_PATTERN = /(?:;\s*)?해당\s*지표\s*n\s*=\s*\d+\s*:\s*/giu;
const TECHNICAL_PROVENANCE_PATTERN = new RegExp(
  `${TECHNICAL_PROVENANCE_SOURCE}(?:${TECHNICAL_PROVENANCE_SCOPE_SOURCE})?\\s*;?`,
  "giu",
);
const TECHNICAL_SAMPLE_PATTERN = new RegExp(
  `(?:${NUMERIC_VALUE_SOURCE}\\s*)?player-match\\s*표본(?:\\s*(?:평균|인))?\\s*(?:${NUMERIC_VALUE_SOURCE})?`,
  "giu",
);
const TECHNICAL_SCOPE_PATTERN = /\[\s*모드\s+[^\]\n]{0,160}매치\s*유형[^\]\n]{0,160}티어[^\]\n]{0,160}\]/giu;
const TECHNICAL_FRIENDLY_MARKER_PATTERN = /(?:\s*동일\s*티어\s*평균)+\s*(?=[,.;:!?)]|$)/giu;
const TECHNICAL_AUDIT_PATTERN = new RegExp(
  `${TECHNICAL_PROVENANCE_SOURCE}|player-match\\s*표본|해당\\s*지표\\s*n\\s*=`,
  "iu",
);

const METRIC_ALIAS_SOURCE = METRIC_DEFINITIONS
  .flatMap((metric) => metric.aliases)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");

function friendlyBenchmarkMetricLabel(label: string): string {
  const base = label.replace(/^(?:(?:상위권|동일\s*티어)\s+)?평균\s+/iu, "");
  return `동일 티어 평균 ${base || label}`;
}

function metricSubjectParticle(label: string): "은" | "는" {
  const last = Array.from(label.trim()).at(-1);
  if (!last) return "은";
  const code = last.charCodeAt(0) - 0xac00;
  // Korean syllables with a final consonant take `은`; particles for labels
  // ending in punctuation/Latin text fall back to the stable `은` form.
  if (code < 0 || code > 0x2ba3) return "은";
  return code % 28 !== 0 ? "은" : "는";
}

const FRIENDLY_COMPARISON_PATTERN = new RegExp(
  `(?:(?:내|나의|유저|사용자)\\s+)?(${METRIC_ALIAS_SOURCE})\\s+(${NUMERIC_VALUE_SOURCE})\\s*(?:로|으로)?\\s*(?:vs\\s*)?동일\\s*티어\\s*(?:평균\\s+)?(${METRIC_ALIAS_SOURCE})\\s+(${NUMERIC_VALUE_SOURCE})(\\s*(?:에서|대비|에|비교\\s*(?:하면|해|시)?))?`,
  "giu",
);
// The formatter below emits this short sentence for a canonical pair.  Keep a
// reversible representation before clause splitting so a cached, already
// sanitized response does not lose the benchmark half at the comma after
// `이며,` on its next pass.
const FRIENDLY_COMPARISON_SENTENCE_PATTERN = new RegExp(
  `(${METRIC_ALIAS_SOURCE})\\s*(?:은|는|이|가)\\s*(${NUMERIC_VALUE_SOURCE})\\s*이며\\s*,?\\s*비교\\s*평균\\s*(?:은|는|이|가)?\\s*(${NUMERIC_VALUE_SOURCE})\\s*입니다`,
  "giu",
);
const DUPLICATE_FRIENDLY_BENCHMARK_PATTERN = new RegExp(
  `(${METRIC_ALIAS_SOURCE})\\s+(${NUMERIC_VALUE_SOURCE})\\s*[.!?。！？]\\s*동일\\s*티어\\s*평균\\s+\\1\\s+\\2\\s*[.!?。！？]`,
  "giu",
);

const TECHNICAL_PROVENANCE_SAMPLE_METRIC_PATTERN = new RegExp(
  `(${METRIC_ALIAS_SOURCE})([^.!?。！？]{0,120}?)${TECHNICAL_PROVENANCE_SOURCE}(?:${TECHNICAL_PROVENANCE_SCOPE_SOURCE})?\\s*;?\\s*(?:(?:${NUMERIC_VALUE_SOURCE})\\s*)?player-match\\s*표본(?:\\s*(?:평균|인))?\\s*(${NUMERIC_VALUE_SOURCE})`,
  "giu",
);

function stripUnbalancedParentheses(value: string): string {
  const characters = Array.from(value);
  const opens: number[] = [];
  const removed = new Set<number>();
  characters.forEach((character, index) => {
    if (character === "(") {
      opens.push(index);
    } else if (character === ")") {
      const openIndex = opens.pop();
      if (openIndex === undefined) removed.add(index);
    }
  });
  opens.forEach((index) => removed.add(index));
  return characters.filter((_character, index) => !removed.has(index)).join("");
}

/**
 * Normalize the shape of a technical comparison before clause splitting. A
 * common legacy response puts the user side in `metric(내 수치 0% vs ... )`;
 * turning that into `내 metric 0% vs ...` lets the existing canonical metric
 * matcher verify both sides instead of dropping the whole comparison at the
 * semicolon inside the audit phrase. This helper only runs when the exact audit
 * vocabulary is present; ordinary parenthesized coaching prose is untouched.
 */
function prepareAiSummaryBenchmarkProvenance(value: string): string {
  const hasTechnicalAudit = TECHNICAL_AUDIT_PATTERN.test(value);
  const hasFriendlySentence = FRIENDLY_COMPARISON_SENTENCE_PATTERN.test(value);
  FRIENDLY_COMPARISON_SENTENCE_PATTERN.lastIndex = 0;
  if (!hasTechnicalAudit && !hasFriendlySentence) return value;

  let prepared = value;
  // Use the same explicit metric label on both sides while the generic
  // canonicalizer verifies the pair. This representation deliberately avoids
  // a comma, which is one of the clause-splitting boundaries.
  prepared = prepared.replace(
    FRIENDLY_COMPARISON_SENTENCE_PATTERN,
    (_match, metric, userValue, benchmarkValue) => `내 ${metric} ${userValue} vs ${friendlyBenchmarkMetricLabel(metric)} ${benchmarkValue}`,
  );
  if (!hasTechnicalAudit) return prepared;

  if (METRIC_ALIAS_SOURCE) {
    const ownerMetricPattern = new RegExp(
      `(${METRIC_ALIAS_SOURCE})\\s*\\(\\s*(내|나의|유저|사용자)\\s*(?:수치|기록)?\\s*`,
      "giu",
    );
    prepared = prepared.replace(ownerMetricPattern, (_match, metric, owner) => `${owner} ${metric} `);
    const bareMetricPattern = new RegExp(
      `(${METRIC_ALIAS_SOURCE})\\s*\\(\\s*(?=${NUMERIC_VALUE_SOURCE})`,
      "giu",
    );
    prepared = prepared.replace(bareMetricPattern, "$1 ");
  }
  // Older responses put the benchmark number after `player-match 표본인`
  // without repeating its metric label. Copy the already-recognized label into
  // that slot before the generic sample remover runs; the normal canonicalizer
  // then verifies and replaces both values from the server evidence map.
  prepared = prepared.replace(
    TECHNICAL_PROVENANCE_SAMPLE_METRIC_PATTERN,
    (_match, metric, middle, benchmarkValue) => `${metric}${middle}${friendlyBenchmarkMetricLabel(metric)} ${benchmarkValue}`,
  );
  prepared = prepared.replace(TECHNICAL_PROVENANCE_METRIC_PREFIX_PATTERN, "동일 티어 평균 ");
  prepared = prepared.replace(TECHNICAL_PROVENANCE_COUNT_PATTERN, "동일 티어 평균 ");
  prepared = prepared.replace(TECHNICAL_PROVENANCE_PATTERN, "");
  prepared = prepared.replace(TECHNICAL_SAMPLE_PATTERN, "");
  prepared = prepared.replace(TECHNICAL_SCOPE_PATTERN, "");
  prepared = prepared.replace(/\(\s*(?=동일\s*티어\s*평균)/giu, "");
  // The close parenthesis belonged to the removed audit block. Restrict this
  // repair to a sentence/comparison boundary so unrelated grouping remains
  // intact.
  prepared = prepared.replace(/\)\s*(?=(?:비교|대비|보다|[은는이가을를의에와과]|[.!?。！？]|$))/giu, "");
  return prepared;
}

/**
 * Turn audit-only benchmark provenance into a short, readable comparison
 * marker.  This is intentionally a post-validation pass: callers first run
 * the mode, metric identity, canonical-value, and direction checks against the
 * original provider wording.  A foreign marker therefore remains rejected even
 * when it appears inside the provenance bracket.
 */
function sanitizeAiSummaryBenchmarkProvenance(value: string): string {
  let sanitized = value;
  sanitized = sanitized.replace(TECHNICAL_PROVENANCE_METRIC_PREFIX_PATTERN, "동일 티어 평균 ");
  // A cache may contain the per-metric marker without the surrounding prefix,
  // especially when an older clause splitter cut at `;`. Keep the metric and
  // value while removing only the sample-count wording.
  sanitized = sanitized.replace(TECHNICAL_PROVENANCE_COUNT_PATTERN, "동일 티어 평균 ");
  sanitized = sanitized.replace(TECHNICAL_PROVENANCE_PATTERN, "");
  // Detached sample prose carries a provider-owned number with no metric label;
  // validation has already discarded that clause, so remove the audit fragment
  // rather than exposing a bare count in the final sentence.
  sanitized = sanitized.replace(TECHNICAL_SAMPLE_PATTERN, "");
  sanitized = sanitized.replace(TECHNICAL_SCOPE_PATTERN, "");

  const hadAuditWording = sanitized !== value;
  const hasFriendlyComparison = FRIENDLY_COMPARISON_PATTERN.test(sanitized);
  FRIENDLY_COMPARISON_PATTERN.lastIndex = 0;
  if (!hadAuditWording && !hasFriendlyComparison) return value;

  sanitized = sanitized
    .replace(TECHNICAL_FRIENDLY_MARKER_PATTERN, "")
    .replace(/\s*;\s*(?=[,.;:!?)]|$)/gu, "")
    .replace(/\(\s*(?=[,.;:!?]|$)/gu, "")
    .replace(/([.!?])\s*\)/gu, ")$1")
    .replace(/\s+([,.;!?])/gu, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  sanitized = stripUnbalancedParentheses(sanitized)
    .replace(/\s{2,}/g, " ")
    .trim();

  // Make a canonical user↔benchmark pair read as a sentence rather than a
  // metric-label fragment. The values have already been replaced from the
  // server evidence map; this pass only changes particles and connective words.
  sanitized = sanitized.replace(
    FRIENDLY_COMPARISON_PATTERN,
    (_match, metric, userValue, _benchmarkMetric, benchmarkValue, tail = "") => {
      const metricLabel = String(metric).replace(/^(?:(?:내|나의|유저|사용자)\s+)?/iu, "");
      const connective = String(tail).trim();
      // `에서`/`대비`/`비교 시` in a legacy fragment does not add a claim after
      // the two values; discard it so the following advice starts a new sentence.
      return `${metricLabel}${metricSubjectParticle(metricLabel)} ${userValue}이며, 비교 평균은 ${benchmarkValue}입니다${connective ? "." : ""}`;
    },
  );
  // When the provider repeated the same value in a second audit-only clause,
  // retain the first (already canonical) statement and remove the duplicate.
  sanitized = sanitized.replace(DUPLICATE_FRIENDLY_BENCHMARK_PATTERN, "$1 $2.");
  sanitized = sanitized.replace(/입니다\s*(?:에서|대비|에|비교\s*(?:하면|해|시)?)/giu, "입니다");

  // Clause splitting can leave a connective at the end after an audit-only
  // clause is removed. Repair the two common metric forms; fail closed for any
  // other dangling conjunction instead of showing an incomplete sentence.
  sanitized = sanitized.replace(/(\d+(?:[.,]\d+)?\s*(?:%|ms|밀리초|s|secs?|초|m|미터|회|횟수)?)\s*(?:로|으로)\s*$/iu, "$1입니다.");
  sanitized = sanitized.replace(/기록하며\s*$/iu, "기록했습니다.");
  if (/(?:지만|며|고|및|그리고|와|과|대비|보다|vs)\s*$/iu.test(sanitized)) return NEUTRAL_BENCHMARK_SENTENCE;
  if (/(?:로|으로)\s*$/iu.test(sanitized)) return NEUTRAL_BENCHMARK_SENTENCE;
  if (sanitized && !/[.!?。！？]$/u.test(sanitized)) sanitized += ".";
  return sanitized || NEUTRAL_BENCHMARK_SENTENCE;
}

function findNumericToken(value: string, offset: number, leading: boolean): { start: number; end: number } | null {
  const pattern = new RegExp(
    leading
      ? `^\\s*(?:[:：]?\\s*)?(?:이|가|은|는|을|를|의|에|:|：)?\\s*(\\(\\s*${NUMERIC_VALUE_SOURCE}\\s*\\)|${NUMERIC_VALUE_SOURCE})`
      : `(\\(\\s*${NUMERIC_VALUE_SOURCE}\\s*\\)|${NUMERIC_VALUE_SOURCE})\\s*(?:의|에|대비|보다|이|가|은|는|을|를)?\\s*$`,
    "iu",
  );
  const match = value.match(pattern);
  if (!match) return null;

  // NUMERIC_VALUE_SOURCE intentionally allows an optional unit and spacing.
  // Return the parenthesized token as a whole when present so a replacement
  // does not leave a dangling `)` in prose such as `평균 화력(298)`. The
  // surrounding Korean particle is excluded from the replacement range.
  const token = match[1];
  const tokenOffset = match[0].indexOf(token);
  return {
    start: offset + tokenOffset,
    end: offset + tokenOffset + token.length,
  };
}

function comparisonSegmentPrefix(value: string, index: number): string {
  const prefix = value.slice(0, index);
  let boundaryEnd = 0;
  for (const match of prefix.matchAll(COMPARISON_BOUNDARY_PATTERN)) {
    if (match.index !== undefined) boundaryEnd = match.index + match[0].length;
  }
  return prefix.slice(boundaryEnd);
}

function metricNumberOccurrences(clause: string, metric: (typeof METRIC_DEFINITIONS)[number]): MetricNumberOccurrence[] {
  const aliases = metric.aliases
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  if (!aliases) return [];

  const aliasPattern = new RegExp(aliases, "giu");
  const occurrences: MetricNumberOccurrence[] = [];
  for (const match of clause.matchAll(aliasPattern)) {
    const aliasStart = match.index;
    if (aliasStart === undefined) continue;
    const alias = match[0];
    const aliasEnd = aliasStart + alias.length;
    const beforeStart = Math.max(0, aliasStart - 80);
    const before = clause.slice(beforeStart, aliasStart);
    const after = clause.slice(aliasEnd, Math.min(clause.length, aliasEnd + 80));
    const afterNumber = findNumericToken(after, aliasEnd, true);
    const beforeNumber = findNumericToken(before, beforeStart, false);
    const number = afterNumber || beforeNumber;
    if (!number) continue;

    const localPrefix = comparisonSegmentPrefix(clause, aliasStart);
    const side: ComparisonSide = BENCHMARK_LANGUAGE_PATTERN.test(alias)
      || BENCHMARK_LANGUAGE_PATTERN.test(localPrefix)
      ? "benchmark"
      : USER_COMPARISON_MARKER_PATTERN.test(localPrefix)
        ? "user"
        : null;
    occurrences.push({ aliasStart, aliasEnd, numberStart: number.start, numberEnd: number.end, side });
  }
  return occurrences;
}

function numericTokenRanges(value: string): Array<{ start: number; end: number }> {
  const pattern = new RegExp(NUMERIC_VALUE_SOURCE, "giu");
  return Array.from(value.matchAll(pattern))
    .map((match) => {
      const start = match.index ?? -1;
      return start >= 0 ? { start, end: start + match[0].length } : null;
    })
    .filter((range): range is { start: number; end: number } => range !== null);
}

function safeSampleCountRanges(value: string): Array<{ start: number; end: number }> {
  return Array.from(value.matchAll(SAFE_UNRELATED_COUNT_PATTERN))
    .map((match) => {
      const fullStart = match.index ?? -1;
      const token = match[1];
      if (fullStart < 0 || !token) return null;
      const tokenStart = fullStart + match[0].indexOf(token);
      return { start: tokenStart, end: tokenStart + token.length };
    })
    .filter((range): range is { start: number; end: number } => range !== null);
}

function metricNumberRanges(value: string): Array<{ start: number; end: number }> {
  return METRIC_DEFINITIONS.flatMap((metric) => metricNumberOccurrences(value, metric)
    .map(({ numberStart, numberEnd }) => ({ start: numberStart, end: numberEnd })));
}

function hasUnsafeUnattachedNumber(clause: string): boolean {
  const attachedRanges = metricNumberRanges(clause);
  const safeSampleRanges = safeSampleCountRanges(clause);
  // `1대1`, `2 대 1` 같은 인원 구도 표기도 `1:1`처럼 측정값이 아닌 교전 이름이다.
  const matchupRanges = Array.from(clause.matchAll(/(?<!\d)[1-4]\s*대\s*[1-4](?![\d.,%])/gu))
    .map((match) => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
  return numericTokenRanges(clause).some(({ start, end }) => {
    // Ratio-style metric labels such as `1:1` contain digits but are not
    // measured values.
    if (clause[start - 1] === ":" || clause[end] === ":") return false;
    // 숫자 토큰은 뒤 공백까지 포함할 수 있으므로 시작 위치로 판정한다.
    if (matchupRanges.some((range) => start >= range.start && start < range.end)) return false;
    const attached = attachedRanges.some((range) => start >= range.start && end <= range.end);
    if (attached) return false;

    // Keep only the exact numeric token in an explicit sample-window phrase
    // (`최근 N판`/`지난 N경기`). Nearby numbers are provider-owned evidence;
    // checking a broad context would let `최근 3판에서 999킬` launder 999.
    const isSafeSampleCount = safeSampleRanges.some((range) => start === range.start && end === range.end);
    return !isSafeSampleCount;
  });
}

function hasUnsafeQuestionNumber(question: string): boolean {
  const safeSampleRanges = safeSampleCountRanges(question);
  return numericTokenRanges(question).some(({ start, end }) => {
    // `1:1` is a metric name, not a provider-authored measurement.
    if (question[start - 1] === ":" || question[end] === ":") return false;
    return !safeSampleRanges.some((range) => start === range.start && end === range.end);
  });
}

function canonicalizeSupportedMetricClause(
  clause: string,
  metricKeyValue: string,
  canonicalEvidence: CanonicalDebateEvidenceMap,
): string | null {
  const metric = METRIC_BY_KEY.get(metricKeyValue);
  const canonical = canonicalEvidence[metricKeyValue];
  if (!metric || !canonical) return null;

  const canonicalUser = toStat(canonical.user);
  const canonicalBenchmark = toStat(canonical.benchmark);
  if (!canonicalUser || !canonicalBenchmark
    || !unitsCompatible(metricKeyValue, canonicalUser.value, canonicalBenchmark.value)) return null;

  const occurrences = metricNumberOccurrences(clause, metric);
  if (occurrences.length === 0) return null;

  const benchmarkOccurrences = occurrences.filter(({ side }) => side === "benchmark");
  const userOccurrences = occurrences.filter(({ side }) => side === "user");
  const unresolvedOccurrences = occurrences.filter(({ side }) => side === null);

  // A comparison normally has one occurrence on each side. If one side has
  // no explicit marker, infer it only when the other side is unambiguous. Any
  // remaining ambiguity fails closed rather than choosing a fabricated value.
  if (benchmarkOccurrences.length > 1 || userOccurrences.length > 1) return null;
  if (unresolvedOccurrences.length > 0) {
    if (unresolvedOccurrences.length === 1 && benchmarkOccurrences.length === 1 && userOccurrences.length === 0) {
      // `상위권 평균 화력 250 대비 평균 화력 320`: the explicit benchmark
      // occurrence identifies the other value as user-owned.
      unresolvedOccurrences[0].side = "user";
    } else if (unresolvedOccurrences.length === 1 && userOccurrences.length === 1 && benchmarkOccurrences.length === 0) {
      // `내 평균 화력 320 대비 평균 화력 250`: the explicit user
      // occurrence identifies the other value as benchmark-owned.
      unresolvedOccurrences[0].side = "benchmark";
    } else if (/(?:대비|비교하면|비교해|vs|보다)/iu.test(clause) && unresolvedOccurrences.length >= 2) {
      // With no explicit side markers, a comparison operator separates the
      // user value from the benchmark value. All occurrences before it are
      // user-side; all after it are benchmark-side.
      const operatorIndex = clause.search(/(?:대비|비교하면|비교해|vs|보다)/iu);
      unresolvedOccurrences.forEach((occurrence) => {
        occurrence.side = occurrence.aliasStart < operatorIndex ? "user" : "benchmark";
      });
    } else {
      // A bare recognized metric (including `내 평균 화력 999`) is a
      // user-owned value unless an explicit benchmark qualifier says
      // otherwise. This also handles two user metrics in a sentence such as
      // `1:1 결정력(79%)과 평균 화력(298)은 벤치마크를...`.
      unresolvedOccurrences.forEach((occurrence) => { occurrence.side = "user"; });
    }
  }

  if (occurrences.some(({ side }) => side === null)) return null;

  const replacements = occurrences.map((occurrence) => {
    const stat = occurrence.side === "benchmark" ? canonicalBenchmark : canonicalUser;
    const start = Math.min(occurrence.aliasStart, occurrence.numberStart);
    const end = Math.max(occurrence.aliasEnd, occurrence.numberEnd);
    const originalNumber = clause.slice(occurrence.numberStart, occurrence.numberEnd).trim();
    const value = originalNumber.startsWith("(")
      ? `${stat.label}(${stat.value})`
      : `${stat.label} ${stat.value}`;
    return { start, end, value };
  });

  // Replace right-to-left so source offsets stay stable. Overlap should only
  // be possible for deliberately ambiguous provider prose; fail closed if it
  // occurs rather than emitting a partially rewritten sentence.
  replacements.sort((a, b) => b.start - a.start);
  for (let index = 1; index < replacements.length; index += 1) {
    if (replacements[index - 1].start < replacements[index].end) return null;
  }
  let result = clause;
  replacements.forEach(({ start, end, value }) => {
    result = `${result.slice(0, start)}${value}${result.slice(end)}`;
  });
  return result.replace(/\s{2,}/g, " ").trim();
}

function validateBenchmarkDirection(
  clause: string,
  metricKeyValue: string,
  canonicalUser: DebateStat,
  canonicalBenchmark: DebateStat,
): boolean {
  const predicate = directionPredicate(clause);
  if (predicate === null) return true;
  // Generic quality predicates (`좋다`, `우수하다`, …) are not tied to a
  // metric's monotonic direction and therefore cannot be proven at this
  // boundary.  Keep comparative prose fail-closed instead of guessing.
  if (predicate === "generic") return false;

  const metric = METRIC_BY_KEY.get(metricKeyValue);
  if (!metric) return false;
  // Validate the provider's statement against the observed numbers, not
  // against whether the metric is desirable when it is high. A lower-than-
  // average result is still a valid fact for a higher-is-better metric and is
  // exactly the comparison the critical coach needs to explain.
  if (AI_SUMMARY_HIGHER_IS_BETTER[metricKeyValue] === undefined) return false;
  const userMeasurement = parseStatMeasurement(canonicalUser);
  const benchmarkMeasurement = parseStatMeasurement(canonicalBenchmark);
  if (!userMeasurement || !benchmarkMeasurement
    || userMeasurement.dimension !== benchmarkMeasurement.dimension) return false;

  const occurrences = metricNumberOccurrences(clause, metric);
  const userOccurrence = occurrences.find(({ side }) => side === "user");
  const benchmarkOccurrence = occurrences.find(({ side }) => side === "benchmark");
  if (!userOccurrence || !benchmarkOccurrence) return false;

  // The predicate normally describes the nearest metric occurrence to its
  // left (`... 내 수치가 높습니다`).  If a provider writes the benchmark as
  // the subject, the same comparison is evaluated in the opposite order.
  const predicateMatch = clause.match(/(?:높|낮|빠르|느리|상회|초과|미만|more|less|above|below|faster|slower|higher|lower)/iu);
  const predicateIndex = predicateMatch?.index ?? -1;
  if (predicateIndex < 0) return false;
  const preceding = occurrences
    .filter(({ aliasEnd }) => aliasEnd <= predicateIndex)
    .sort((a, b) => b.aliasEnd - a.aliasEnd)[0];
  const subjectSide: ComparisonSide = preceding?.side || null;
  if (subjectSide === null) return false;

  const subjectValue = subjectSide === "user" ? userMeasurement.baseValue : benchmarkMeasurement.baseValue;
  const otherValue = subjectSide === "user" ? benchmarkMeasurement.baseValue : userMeasurement.baseValue;
  const epsilon = 1e-9;
  if (Math.abs(subjectValue - otherValue) <= epsilon) return false;

  const higher = subjectValue > otherValue;
  if (predicate === "higher") return higher;
  if (predicate === "lower") return !higher;
  if (predicate === "faster") return metric.dimension === "duration" && !higher;
  if (predicate === "slower") return metric.dimension === "duration" && higher;
  return false;
}

type UnquantifiedComparison = {
  prefix: string;
  metricLabel: string;
  predicate: "higher" | "lower" | "faster" | "slower" | "equal";
  connective: boolean;
  tail: string;
};

/**
 * Parse the deliberately small grammar used for a qualitative comparison.
 * The optional connective form (`...보다 낮으므로 ...`) is normalized into a
 * complete comparison sentence plus an action sentence only after its
 * canonical relation has been checked. Keeping the grammar anchored prevents
 * negation, reversed subjects, and arbitrary benchmark prose from slipping
 * through a substring match.
 */
function parseUnquantifiedComparison(
  clause: string,
  metric: (typeof METRIC_DEFINITIONS)[number],
): UnquantifiedComparison | null {
  const aliases = metric.aliases
    .filter((alias) => !/(?:상위권|동일\s*티어|엘리트)/iu.test(alias))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  if (!aliases) return null;
  // Parse one unmeasured lead-in joined with `과/와/및` (for example,
  // `교전 정리 후 복구 성공과 복수 성공률은 ...`). The lead-in is checked
  // for known metrics, benchmark markers, and numbers so a second unverified
  // condition cannot be hidden before the canonical subject; normalize then
  // drops the lead-in from the rendered sentence.
  const subjectPattern = `^\\s*(?:관측된\\s+)?(?:(.*?(?:(?:\\s+)?(?:과|와|및|그리고))\\s+))?(${aliases})(?:\\s*(?:지표|기록))?(?:\\s+${NUMERIC_VALUE_SOURCE})?\\s*(?:은|는|이|가)\\s*`;
  const trimmed = clause.trim();

  const equality = trimmed.match(new RegExp(
    `${subjectPattern}비교\\s*평균\\s*(?:과|와)\\s*같습니다\\s*[.!?。！？]?$`,
    "iu",
  ));
  if (equality) {
    const prefix = equality[1] || "";
    if (prefix && (metricKeysInText(prefix).length > 0 || BENCHMARK_LANGUAGE_PATTERN.test(prefix) || NUMERIC_VALUE_PATTERN.test(prefix))) return null;
    return { prefix: prefix.trim(), metricLabel: equality[2], predicate: "equal", connective: false, tail: "" };
  }

  // `낮게 확인되었습니다`, `비교 평균에 미치지 못합니다`도 같은 관계 표현으로 받는다.
  // 시간 지표에서 `미치지 못함`은 빠름·느림 어느 쪽인지 모호하므로 받지 않는다.
  const relation = trimmed.match(new RegExp(
    `${subjectPattern}비교\\s*평균\\s*(?:보다\\s*(높습니다|낮습니다|빠릅니다|느립니다|높으므로|낮으므로|빠르므로|느리므로|높으니|낮으니|빠르니|느리니|높지만|낮지만|빠르지만|느리지만|높으나|낮으나|빠르나|느리나|높아|낮아|빨라|느려|(?:높게|낮게|빠르게|느리게)\\s*(?:확인되었습니다|확인됩니다|나타났습니다|나타납니다))|에\\s*(미치지\\s*못(?:합니다|하므로|했으므로|해)))(?=\\s|[.!?。！？,;:]|$)`,
    "iu",
  ));
  if (!relation) return null;
  if (relation[4] && metric.dimension === "duration") return null;

  const prefix = relation[1] || "";
  if (prefix && (metricKeysInText(prefix).length > 0 || BENCHMARK_LANGUAGE_PATTERN.test(prefix) || NUMERIC_VALUE_PATTERN.test(prefix))) return null;

  const predicateWord = relation[3] ? relation[3].toLocaleLowerCase() : "낮으므로";
  const shortfallConnective = relation[4] ? !relation[4].endsWith("합니다") : null;
  const connective = shortfallConnective ?? !predicateWord.endsWith("니다");
  const predicate = predicateWord.startsWith("높")
    ? "higher"
    : predicateWord.startsWith("낮")
      ? "lower"
      : predicateWord.startsWith("빠") || predicateWord.startsWith("빨")
        ? "faster"
        : "slower";
  const tail = trimmed
    .slice(relation[0].length)
    .replace(/^[.!?。！？,;:]\s*/u, "")
    .trim();
  if (!connective && tail) return null;
  return { prefix: prefix.trim(), metricLabel: relation[2], predicate, connective, tail };
}

function normalizeUnquantifiedComparison(
  clause: string,
  metricKeyValue: string,
  canonicalUser: DebateStat,
  canonicalBenchmark: DebateStat,
): string | null {
  const metric = METRIC_BY_KEY.get(metricKeyValue);
  if (!metric) return null;
  const parsed = parseUnquantifiedComparison(clause, metric);
  if (!parsed) return null;

  const userMeasurement = parseStatMeasurement(canonicalUser);
  const benchmarkMeasurement = parseStatMeasurement(canonicalBenchmark);
  if (!userMeasurement || !benchmarkMeasurement || userMeasurement.dimension !== benchmarkMeasurement.dimension) return null;

  const epsilon = 1e-9;
  const difference = userMeasurement.baseValue - benchmarkMeasurement.baseValue;
  const relationIsValid = parsed.predicate === "equal"
    ? Math.abs(difference) <= epsilon
    : Math.abs(difference) > epsilon
      && (parsed.predicate === "higher"
        ? difference > epsilon
        : parsed.predicate === "lower"
          ? difference < -epsilon
          : parsed.predicate === "faster"
            ? metric.dimension === "duration" && difference < -epsilon
      : metric.dimension === "duration" && difference > epsilon);
  if (!relationIsValid) return null;
  if (!parsed.connective && !parsed.prefix) return clause.trim();

  if (parsed.predicate === "equal") {
    const subject = `${parsed.metricLabel}${metricSubjectParticle(parsed.metricLabel)}`;
    return `${subject} 비교 평균과 같습니다.`;
  }

  // A connective action may mention neither another metric nor another
  // comparison. Otherwise two provider claims would be fused into one
  // validated sentence and the second claim could evade its own evidence
  // checks. Numeric tokens are checked by the caller before this helper.
  if (parsed.tail
    && (metricKeysInText(parsed.tail).length > 0 || BENCHMARK_LANGUAGE_PATTERN.test(parsed.tail))) return null;
  const predicateWord = parsed.predicate === "higher"
    ? "높습니다"
    : parsed.predicate === "lower"
      ? "낮습니다"
      : parsed.predicate === "faster"
        ? "빠릅니다"
        : "느립니다";
  const subject = `${parsed.metricLabel}${metricSubjectParticle(parsed.metricLabel)}`;
  const action = parsed.tail ? ` ${parsed.tail}` : "";
  // The lead-in is intentionally discarded: it may contain an unrecognized
  // claim (for example, `복구 성공과`) even though the following metric is
  // verified. Keep only the canonical metric relationship and action.
  return `${subject} 비교 평균보다 ${predicateWord}.${action}`.replace(/\s{2,}/g, " ").trim();
}

// 지표 여러 개를 한 주어로 묶은 비교(`주도권 성공률과 평균 압박 지수는 비교 평균보다
// 낮습니다`)는 지표별 문장으로 나눠 각 관계를 서버 값으로 따로 검증한다. 주어가 지표
// 이름과 정확히 일치하지 않거나 관계가 하나라도 맞지 않으면 문장 전체를 버린다.
function normalizeGroupedUnquantifiedComparison(
  clause: string,
  metricKeys: readonly string[],
  canonicalEvidence: CanonicalDebateEvidenceMap,
): string | null {
  const grouped = clause.trim().match(/^(.+?)\s*(?:은|는|이|가)\s+(비교\s*평균[\s\S]*)$/u);
  if (!grouped) return null;
  const subjects = grouped[1]
    .split(/(?:과|와)\s+|\s*(?:,|및)\s*/u)
    .map((subject) => subject.trim())
    .filter(Boolean);
  if (subjects.length !== metricKeys.length) return null;

  const subjectKeys = subjects.map((subject) => {
    const compact = compactLabel(subject);
    const metric = METRIC_DEFINITIONS.find((definition) => definition.aliases
      .some((alias) => compactLabel(alias) === compact));
    return metric?.key ?? null;
  });
  if (new Set(subjectKeys).size !== metricKeys.length
    || !subjectKeys.every((key) => key !== null && metricKeys.includes(key))) return null;

  const sentences: string[] = [];
  for (const [index, subject] of subjects.entries()) {
    const key = subjectKeys[index] as string;
    const canonical = canonicalEvidence[key];
    const canonicalUser = canonical ? toStat(canonical.user) : null;
    const canonicalBenchmark = canonical ? toStat(canonical.benchmark) : null;
    if (!canonicalUser || !canonicalBenchmark) return null;
    const normalized = normalizeUnquantifiedComparison(
      `${subject}${metricSubjectParticle(subject)} ${grouped[2]}`,
      key,
      canonicalUser,
      canonicalBenchmark,
    );
    if (!normalized) return null;
    // 뒤따르는 행동 문장은 마지막 지표에서 한 번만 남긴다.
    const isLast = index === subjects.length - 1;
    sentences.push(isLast ? normalized : normalized.match(/^[^.]*\./u)?.[0] ?? normalized);
  }
  return sentences.join(" ");
}

/**
 * Remove benchmark comparison prose for metrics that have no server-owned
 * evidence. Provider stat arrays are canonicalized separately, but prose
 * fields can still repeat a NULL benchmark number (for example, "상위권
 * 평균 50%의 1:1 승률"). A global qualifier replacement is insufficient: it
 * leaves the number behind and also erases legitimate observed comparisons
 * for metrics that are present. This helper fails closed per clause/metric.
 */
export function sanitizeUnsupportedAiSummaryBenchmarkLanguage(
  value: string,
  canonicalEvidence: CanonicalDebateEvidenceMap = {},
  options: { allowedMode?: string; observedUserMetricKeys?: readonly string[] } = {},
): string {
  const observedUserKeys = new Set(options.observedUserMetricKeys || []);
  const supportedMetricKeys = new Set(Object.keys(canonicalEvidence));
  const allowedMode = typeof options.allowedMode === "string" ? normalizeSummaryMode(options.allowedMode) : null;
  // Never pre-clean a value that already names another mode. The original
  // wording must remain visible to the guard below so a foreign marker cannot
  // be hidden inside a provenance bracket before it is rejected.
  const sourceHasForeignMode = allowedMode !== null && hasUnsupportedAiSummaryMode(value, allowedMode);
  // Semicolons in an audit block can separate its mode from its numbers.
  // Reject that block before splitting so orphaned sample clauses cannot be
  // rewritten using evidence from the allowed mode.
  if (sourceHasForeignMode && TECHNICAL_AUDIT_PATTERN.test(value)) return NEUTRAL_BENCHMARK_SENTENCE;
  // `A는 비교 평균보다 높고(높으나·높지만) B는 ...`처럼 이어 쓴 비교는 각 관계를 따로 검증할 수 있도록
  // 지표별 문장으로 나눈다. 나눈 문장도 아래의 문장별 검증을 그대로 거친다.
  const splitValue = value.replace(
    /비교\s*평균\s*보다\s*(높|낮|빠르|느리)(?:고|으나|나|지만)(?=\s)/gu,
    (_match, stem: string) => `비교 평균보다 ${{ 높: "높습니다.", 낮: "낮습니다.", 빠르: "빠릅니다.", 느리: "느립니다." }[stem]}`,
  );
  const preparedValue = sourceHasForeignMode ? splitValue : prepareAiSummaryBenchmarkProvenance(splitValue);
  const clauses = splitBenchmarkLanguageClauses(preparedValue);
  const retained: string[] = [];

  clauses.forEach((rawClause) => {
    let clause = rawClause;
    const keys = metricKeysInText(clause);
    const unsupportedKeys = keys.filter((key) => !supportedMetricKeys.has(key));
    const hasBenchmarkLanguage = BENCHMARK_LANGUAGE_PATTERN.test(clause);
    const hasNumericValue = NUMERIC_VALUE_PATTERN.test(clause);

    // Canonical evidence is scoped to the route's primary mode. A minority
    // mode marker next to a metric/benchmark claim must not be rewritten with
    // that primary-mode value. Keep standalone mode labels untouched, but
    // drop any measured/comparative minority-mode clause.
    const hasForeignMode = allowedMode !== null
      && hasUnsupportedAiSummaryMode(clause, allowedMode);
    if (hasForeignMode
      && (hasBenchmarkLanguage || hasNumericValue || keys.length > 0)) return;

    // Unknown metrics and benchmark claims cannot be grounded by the
    // route-owned evidence map. Removing only one phrase can strand its
    // provider number or leave a directional conclusion attached to a
    // supported metric, so fail closed for the whole clause.
    const observedNarrative = !hasBenchmarkLanguage && !hasNumericValue
      && unsupportedKeys.every((key) => observedUserKeys.has(key));
    if ((unsupportedKeys.length > 0 && !observedNarrative) || (hasBenchmarkLanguage && keys.length === 0)) return;

    // A free numeric token must either be attached to a recognized metric or
    // be the explicit sample-window count ("최근 N판"/"지난 N경기"). This is
    // the key guard for mixed clauses such as "평균 화력 320과 비밀 지표
    // 777은 상위권보다...": the supported metric does not launder 777.
    if (hasNumericValue && hasUnsafeUnattachedNumber(clause)) return;

    // Provider prose is not an evidence boundary. For a recognized metric
    // that has server-owned user/benchmark values, rewrite only the number
    // immediately attached to that metric (and its label) with canonical
    // evidence. This preserves unrelated counts in the same sentence while
    // preventing fabricated `999`-style values from reaching fresh or cached
    // summary output. If the provider gives an ambiguous metric comparison,
    // fail closed for that clause instead of guessing which side a number
    // belongs to.
    // `1:1 교전 승률`처럼 이름에 숫자가 있는 지표는 숫자 경로에서 이미 비교 문장을
    // 정규화한다. 정규화된 문장을 다시 파싱하면 행동 문장을 꼬리로 보고 버리므로 한 번만 처리한다.
    let numericComparisonNormalized = false;
    if (hasNumericValue && keys.length > 0) {
      const supportedKeys = keys.filter((key) => supportedMetricKeys.has(key));
      for (const key of supportedKeys) {
        const metric = METRIC_BY_KEY.get(key);
        if (!metric || metricNumberOccurrences(clause, metric).length === 0) continue;
        const canonicalized = canonicalizeSupportedMetricClause(clause, key, canonicalEvidence);
        if (!canonicalized) return;
        clause = canonicalized;
      }

      // A provider may attach an invented number to a qualitative comparison
      // (`평균 화력 999은 비교 평균보다 낮으므로 ...`). Canonicalizing that
      // number is not enough: the relationship itself must still agree with
      // the server pair. Reuse the strict subject/order parser after the
      // number has been replaced; reject ambiguous multi-metric comparisons.
      if (hasBenchmarkLanguage && /비교\s*평균/iu.test(clause)) {
        // `1:1 교전 승률과 솔로 킬 비중은 ...`처럼 이름에 숫자가 있는 지표를 묶은 비교도
        // 지표별 문장으로 나눠 검증한다.
        const groupedNumericComparison = supportedKeys.length > 1 && supportedKeys.length === keys.length
          && supportedKeys.every((key) => {
            const metric = METRIC_BY_KEY.get(key);
            return Boolean(metric && metricNumberOccurrences(clause, metric).length === 0);
          })
          ? normalizeGroupedUnquantifiedComparison(clause, supportedKeys, canonicalEvidence)
          : null;
        if (groupedNumericComparison) {
          retained.push(groupedNumericComparison);
          return;
        }
        if (supportedKeys.length !== 1) return;
        const canonical = canonicalEvidence[supportedKeys[0]];
        const canonicalUser = canonical ? toStat(canonical.user) : null;
        const canonicalBenchmark = canonical ? toStat(canonical.benchmark) : null;
        if (!canonicalUser || !canonicalBenchmark) return;
        const normalizedComparison = normalizeUnquantifiedComparison(
          clause,
          supportedKeys[0],
          canonicalUser,
          canonicalBenchmark,
        );
        if (!normalizedComparison) return;
        clause = normalizedComparison;
        numericComparisonNormalized = true;
      }

      const metricOccurrences = supportedKeys.flatMap((key) => {
        const metric = METRIC_BY_KEY.get(key);
        return metric ? metricNumberOccurrences(clause, metric) : [];
      });
      // A lone benchmark value is not a comparison and gives the provider an
      // opportunity to smuggle a made-up tier claim into otherwise valid
      // prose. Keep only explicit user↔benchmark pairs (or user-only metrics).
      if (hasBenchmarkLanguage
        && metricOccurrences.length > 0
        && metricOccurrences.every(({ side }) => side === "benchmark")
        && !/(?:대비|비교하면|비교해|vs|보다)/iu.test(clause)) return;
    }

    // Benchmark language without an attached, route-owned metric value is a
    // qualitative claim rather than evidence (for example, "평균 화력은
    // 상위권 수준입니다"). Do not let it reach the UI.
    let unquantifiedComparisonAccepted = numericComparisonNormalized;
    if (!unquantifiedComparisonAccepted && hasBenchmarkLanguage && keys.length > 0) {
      const hasAttachedSupportedMetric = keys.some((key) => {
        const metric = METRIC_BY_KEY.get(key);
        return Boolean(metric && metricNumberOccurrences(clause, metric).length > 0);
      });
      if (!hasAttachedSupportedMetric) {
        // V2 keeps numeric values in server-owned evidence rows, so a coach may
        // say `복수 성공률은 비교 평균보다 낮습니다` without repeating
        // them. Permit exactly one recognized metric and a direction that agrees
        // with its canonical pair; generic benchmark praise remains rejected.
        const supportedKeys = keys.filter((key) => supportedMetricKeys.has(key));
        // 쉼표 나열(`A, B와 C는 ...`)은 분리 단계에서 `A,` 조각이 먼저 남는다. 그 조각을
        // 주어 목록에 다시 합쳐 함께 검증해야 검증되지 않은 지표가 비교 문장 앞에 붙지 않는다.
        const previous = retained.at(-1);
        const groupedSource = previous && /[,，]\s*$/u.test(previous) ? `${previous} ${clause}` : clause;
        const groupedKeys = metricKeysInText(groupedSource);
        const groupedComparison = groupedKeys.length > 1 && groupedKeys.every((key) => supportedMetricKeys.has(key))
          ? normalizeGroupedUnquantifiedComparison(groupedSource, groupedKeys, canonicalEvidence)
          : null;
        if (groupedComparison) {
          if (groupedSource !== clause) retained.pop();
          retained.push(groupedComparison);
          return;
        }
        const key = supportedKeys.length === 1 ? supportedKeys[0] : null;
        const canonical = key ? canonicalEvidence[key] : null;
        const canonicalUser = canonical ? toStat(canonical.user) : null;
        const canonicalBenchmark = canonical ? toStat(canonical.benchmark) : null;
        if (!key || !canonicalUser || !canonicalBenchmark) return;
        const normalizedComparison = normalizeUnquantifiedComparison(
          clause,
          key,
          canonicalUser,
          canonicalBenchmark,
        );
        if (!normalizedComparison) return;
        clause = normalizedComparison;
        unquantifiedComparisonAccepted = true;
      }
    }

    // Canonical values do not automatically prove the provider's conclusion
    // about a comparison.  Keep only an explicit, metric-compatible
    // directional predicate whose relation agrees with those values. Generic
    // words such as `좋습니다` are intentionally unprovable and drop the
    // entire clause.
    if (!unquantifiedComparisonAccepted
      && hasBenchmarkLanguage && keys.some((key) => supportedMetricKeys.has(key))) {
      // Strong benchmark predicates such as `벤치마크를 압도합니다` do not
      // carry a measurable threshold. Remove the predicate and retain only
      // the already-canonicalized evidence; a bare neutral sentence is safe.
      if (BENCHMARK_DIRECTIONAL_PATTERN.test(clause)) {
        clause = clause.replace(BENCHMARK_DIRECTIONAL_PATTERN, NEUTRAL_BENCHMARK_COMPARISON);
      }
      const directionalKeys = keys.filter((key) => supportedMetricKeys.has(key));
      for (const key of directionalKeys) {
        const metric = METRIC_BY_KEY.get(key);
        const canonical = canonicalEvidence[key];
        const canonicalUser = canonical ? toStat(canonical.user) : null;
        const canonicalBenchmark = canonical ? toStat(canonical.benchmark) : null;
        if (!metric || !canonicalUser || !canonicalBenchmark) return;
        if (!validateBenchmarkDirection(clause, key, canonicalUser, canonicalBenchmark)) return;
      }
    }

    retained.push(clause);
  });

  const sanitized = retained.join(" ").replace(/\s{2,}/g, " ").trim();
  // normalizeAiSummaryDebatePayload validates non-empty fields before this
  // guard runs. Keep that shape valid even if every clause was unsafe.
  if (!sanitized) return NEUTRAL_BENCHMARK_SENTENCE;
  // Dropping an unsafe clause can leave a comma/semicolon fragment from the
  // preceding provider sentence (for example, `피지컬은 괴물이지만,`). Do
  // not expose that incomplete prose as a coach opinion.
  if (/[,;:]\s*$/u.test(sanitized)) return NEUTRAL_BENCHMARK_SENTENCE;

  // Preserve a foreign-mode marker that survived the per-clause guard (for
  // example, an otherwise standalone mode label).  Cleaning it away would
  // turn an invalid cached/provider phrase into apparently safe prose. Any
  // accepted clause has already passed the checks above, so it is safe to
  // shorten only the audit wording now.
  if (allowedMode !== null && hasUnsupportedAiSummaryMode(sanitized, allowedMode)) return sanitized;
  return sanitizeAiSummaryBenchmarkProvenance(sanitized);
}

/**
 * Debate questions are prompts for the two coaches, not factual conclusions.
 * Preserve a natural, non-numeric question when the issue actually owns a
 * benchmark pair; the general prose sanitizer is deliberately stricter and
 * would otherwise replace useful questions such as "상위권과 비교하면
 * 화력은 충분한가?" with the same generic notice on every card.
 *
 * Questions containing unsafe numbers, another game mode, or a benchmark
 * comparison without issue-level evidence fall back to a topic-specific
 * question. This also repairs already-cached generic notices without trusting
 * any provider-authored measurement.
 */
export function sanitizeAiSummaryDebateQuestion(
  value: string,
  topic: string,
  canonicalEvidence: CanonicalDebateEvidenceMap = {},
  options: { allowedMode?: string; userStats?: unknown; benchmarkStats?: unknown } = {},
): string {
  const normalizedTopic = topic.trim() || "분석 항목";
  const fallback = `${normalizedTopic}에 대한 두 코치의 평가는?`;
  const question = value.trim();
  if (!question) return fallback;

  // The route selects debate topics from this finite list. A provider can
  // still put a different selected topic into the question while leaving the
  // issue topic untouched; recover to the issue-specific question rather than
  // displaying a cross-topic prompt. Keep this guard narrow so free-form,
  // non-topic questions remain valid.
  const knownTopics = ["화력", "교전 주도권", "1:1 결정력", "복수 성공률 및 백업", "유틸리티 활용", "포지셔닝", "생존 운영"];
  const compactQuestion = compactLabel(question);
  const compactTopic = compactLabel(normalizedTopic);
  const isKnownTopic = knownTopics.some((candidate) => compactLabel(candidate) === compactTopic);
  const otherTopicNamed = knownTopics.some((candidate) => (
    compactLabel(candidate) !== compactTopic
      && compactQuestion.includes(compactLabel(candidate))
  ));
  if (isKnownTopic && otherTopicNamed) return fallback;

  if (!DEBATE_QUESTION_END_PATTERN.test(question)) return fallback;
  if (hasUnsafeQuestionNumber(question)) return fallback;
  if (options.allowedMode && hasUnsupportedAiSummaryMode(question, options.allowedMode)) return fallback;

  const issueMetricKeys = new Set(
    matchDebateStatPairs(options.userStats, options.benchmarkStats)
      .map((pair) => metricKey(pair.user.label))
      .filter((key): key is string => key !== null && canonicalEvidence[key] !== undefined),
  );
  const questionMetricKeys = metricKeysInText(question);
  const hasBenchmarkLanguage = BENCHMARK_LANGUAGE_PATTERN.test(question);
  if (hasBenchmarkLanguage && issueMetricKeys.size === 0) return fallback;
  if (questionMetricKeys.some((key) => !issueMetricKeys.has(key))) return fallback;

  const sanitized = sanitizeUnsupportedAiSummaryBenchmarkLanguage(
    question,
    canonicalEvidence,
    { allowedMode: options.allowedMode },
  );
  if (sanitized !== NEUTRAL_BENCHMARK_SENTENCE) return sanitized;

  return question;
}

function parseMeasurement(value: string): Measurement | null {
  const match = value.trim().match(MEASUREMENT_PATTERN);
  if (!match) return null;

  const numericText = match[0]
    .slice(0, match[0].length - (match[1]?.length || 0))
    .trim()
    .replace(/,/g, "");
  const number = Number(numericText);
  if (!Number.isFinite(number)) return null;

  const rawUnit = match[1]?.toLocaleLowerCase();
  let unit: MeasurementUnit = UNIT_LESS;
  if (rawUnit === "%") unit = "%";
  else if (rawUnit === "ms" || rawUnit === "밀리초") unit = "ms";
  else if (rawUnit === "s" || rawUnit === "sec" || rawUnit === "secs" || rawUnit === "초") unit = "s";
  else if (rawUnit === "m" || rawUnit === "미터") unit = "m";
  else if (rawUnit === "회" || rawUnit === "횟수") unit = COUNT_UNIT;
  const dimension: MeasurementDimension = unit === "%"
    ? "percentage"
    : unit === "ms" || unit === "s"
      ? "duration"
      : unit === "m"
        ? "distance"
        : unit === COUNT_UNIT
          ? "count"
          : "scalar";
  const baseValue = unit === "s" ? number * 1000 : number;
  if (!Number.isFinite(baseValue) || baseValue < 0 || (dimension === "percentage" && baseValue > 100)) return null;
  return { dimension, unit, baseValue };
}

function parseStatMeasurement(stat: DebateStat): Measurement | null {
  const parsed = parseMeasurement(stat.value);
  if (!parsed || stat.numericValue === undefined) return parsed;
  if (!Number.isFinite(stat.numericValue) || stat.numericValue < 0 || (parsed.dimension === "percentage" && stat.numericValue > 100)) return null;
  return { ...parsed, baseValue: stat.numericValue * (parsed.unit === "s" ? 1000 : 1) };
}

function unitsCompatible(metricKeyValue: string, userValue: string, benchmarkValue: string): boolean {
  const metric = METRIC_BY_KEY.get(metricKeyValue);
  if (!metric) return false;
  const userMeasurement = parseMeasurement(userValue);
  const benchmarkMeasurement = parseMeasurement(benchmarkValue);
  return userMeasurement !== null
    && benchmarkMeasurement !== null
    && userMeasurement.dimension === metric.dimension
    && benchmarkMeasurement.dimension === metric.dimension;
}

function toStat(value: unknown): DebateStat | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const label = typeof record.label === "string" ? record.label.trim() : "";
  const statValue = text(record.value);
  if (!label || !statValue) return null;
  return { label, value: statValue, ...(typeof record.numericValue === "number" ? { numericValue: record.numericValue } : {}) };
}

type DebateStatEntry = {
  stat: DebateStat | null;
  metric: string | null;
};

function toStatEntries(value: unknown): DebateStatEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((rawStat) => {
    const record = rawStat && typeof rawStat === "object"
      ? rawStat as Record<string, unknown>
      : null;
    const label = typeof record?.label === "string" ? record.label.trim() : "";
    return {
      stat: toStat(rawStat),
      // Count a known label even when its value is malformed. A duplicate
      // metric must fail closed rather than becoming pairable merely because
      // one duplicate row was filtered out before validation.
      metric: label ? metricKey(label) : null,
    };
  });
}

/**
 * Pair only semantically identical metrics with compatible value units.  The
 * returned order follows userStats, while every benchmark orphan is omitted.
 */
export function matchDebateStatPairs(userStats: unknown, benchmarkStats: unknown): DebateStatPair[] {
  const users = toStatEntries(userStats);
  const benchmarks = toStatEntries(benchmarkStats);
  const duplicateMetricKeys = new Set<string>();
  for (const keys of [users.map(({ metric }) => metric), benchmarks.map(({ metric }) => metric)]) {
    const counts = new Map<string, number>();
    keys.forEach((key) => {
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    });
    counts.forEach((count, key) => {
      if (count > 1) duplicateMetricKeys.add(key);
    });
  }
  const unusedBenchmarkIndexes = new Set(
    benchmarks
      .map((_entry, index) => index)
      .filter((index) => {
        const metric = benchmarks[index].metric;
        return benchmarks[index].stat !== null && metric !== null && !duplicateMetricKeys.has(metric);
      }),
  );
  const pairs: DebateStatPair[] = [];

  users.forEach((userEntry) => {
    const user = userEntry.stat;
    const userMetric = userEntry.metric;
    if (!user || !userMetric || duplicateMetricKeys.has(userMetric)) return;
    const matchIndex = Array.from(unusedBenchmarkIndexes).find((index) => {
      const benchmarkEntry = benchmarks[index];
      const benchmark = benchmarkEntry.stat;
      return benchmark !== null
        && benchmarkEntry.metric === userMetric
        && unitsCompatible(userMetric, user.value, benchmark.value);
    });
    if (matchIndex === undefined) return;
    unusedBenchmarkIndexes.delete(matchIndex);
    const benchmark = benchmarks[matchIndex].stat;
    if (!benchmark) return;
    pairs.push({ user, benchmark });
  });

  return pairs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Normalize one parsed final payload while preserving the documented coaching
 * text fields. Evidence arrays are rewritten to safe, matched pairs and all
 * provider-owned fields outside the contract are dropped.
 */
export interface NormalizeAiSummaryDebateOptions {
  /**
   * Optional server-owned evidence keyed by canonical metric. When supplied,
   * only provider pairs for those metrics survive, and both sides are replaced
   * with the server's exact formatted values. This prevents invented numbers
   * and keeps mixed-mode evidence scoped to the route's main mode.
   */
  canonicalEvidence?: CanonicalDebateEvidenceMap;
}

export function normalizeAiSummaryDebatePayload(
  value: unknown,
  options: NormalizeAiSummaryDebateOptions = {},
): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (typeof value.signature !== "string" || !value.signature.trim()) return null;
  if (typeof value.signatureSub !== "string" || !value.signatureSub.trim()) return null;
  const signature = value.signature.trim();
  const signatureSub = value.signatureSub.trim();
  if (typeof value.finalVerdict !== "string") return null;
  const finalVerdict = value.finalVerdict.trim();
  if (!finalVerdict) return null;

  // The route prompt promises a complete three-way debate. Treat missing,
  // sparse, or partially shaped payloads as invalid rather than allowing the
  // client to render placeholders for data the model never supplied.
  if (!Array.isArray(value.debateIssues) || value.debateIssues.length !== 3) return null;
  if (value.debateIssues.some((issue) => !isRecord(issue))) return null;
  const issueTextFields = ["topic", "question", "kindOpinion", "spicyOpinion", "reason", "evaluation"] as const;
  const normalizedIssues: Record<string, unknown>[] = [];
  for (const rawIssue of value.debateIssues) {
    const issue = rawIssue as Record<string, unknown>;
    const trimmedFields: Record<string, string> = {};
    for (const field of issueTextFields) {
      if (typeof issue[field] !== "string") return null;
      const trimmed = issue[field].trim();
      if (!trimmed) return null;
      trimmedFields[field] = trimmed;
    }
    if (issue.winner !== "kind" && issue.winner !== "spicy" && issue.winner !== "draw" && issue.winner !== null) return null;
    if (!Array.isArray(issue.userStats) || !Array.isArray(issue.benchmarkStats)) return null;

    const matchedPairs = matchDebateStatPairs(issue.userStats, issue.benchmarkStats);
    const canonicalEvidence = options.canonicalEvidence;
    const pairs = canonicalEvidence
      ? matchedPairs.flatMap((pair) => {
        const key = metricKey(pair.user.label);
        if (!key) return [];
        const canonical = canonicalEvidence[key];
        if (!canonical) return [];

        // Validate the route-owned pair as well. This keeps a malformed map
        // from bypassing the same dimensional safeguards as provider data.
        const canonicalUser = toStat(canonical.user);
        const canonicalBenchmark = toStat(canonical.benchmark);
        if (!canonicalUser || !canonicalBenchmark || !unitsCompatible(key, canonicalUser.value, canonicalBenchmark.value)) {
          return [];
        }
        return [{ user: canonicalUser, benchmark: canonicalBenchmark }];
      })
      : matchedPairs;
    normalizedIssues.push({
      topic: trimmedFields.topic,
      question: trimmedFields.question,
      kindOpinion: trimmedFields.kindOpinion,
      spicyOpinion: trimmedFields.spicyOpinion,
      winner: issue.winner,
      reason: trimmedFields.reason,
      evaluation: trimmedFields.evaluation,
      userStats: pairs.map((pair) => pair.user),
      benchmarkStats: pairs.map((pair) => pair.benchmark),
    });
  }

  if (!Array.isArray(value.actionItems) || value.actionItems.length === 0) return null;
  const normalizedActionItems: Record<string, unknown>[] = [];
  for (const rawItem of value.actionItems) {
    if (!isRecord(rawItem)) return null;
    const item = rawItem as Record<string, unknown>;
    const itemFields: Record<string, string> = {};
    for (const field of ["icon", "title", "desc"] as const) {
      if (typeof item[field] !== "string") return null;
      const trimmed = item[field].trim();
      if (!trimmed) return null;
      itemFields[field] = trimmed;
    }
    normalizedActionItems.push(itemFields);
  }

  // Keep only the provider fields that the summary contract defines. In
  // particular, visuals are streamed from the route and arbitrary provider
  // keys must never cross this boundary into the cache or renderer.
  const normalized: Record<string, unknown> = {
    signature,
    signatureSub,
    finalVerdict,
  };
  if (typeof value.weaknessDiagnostic === "string" && value.weaknessDiagnostic.trim()) {
    normalized.weaknessDiagnostic = value.weaknessDiagnostic.trim();
  }
  normalized.debateIssues = normalizedIssues;
  normalized.actionItems = normalizedActionItems;
  return normalized;
}

/**
 * Parse and serialize a canonical final JSON string.  `null` means the input
 * was not an object JSON payload or had an empty finalVerdict and must follow
 * the route's existing error path instead of being sent/cached as success.
 */
export function normalizeAiSummaryFinalJson(input: string): string | null {
  try {
    const parsed = JSON.parse(input) as unknown;
    const normalized = normalizeAiSummaryDebatePayload(parsed);
    return normalized ? JSON.stringify(normalized) : null;
  } catch {
    return null;
  }
}
