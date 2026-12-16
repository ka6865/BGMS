import { applyCalculationVersionGuard, countPriorCalculationMatches, countPriorPositionCalculationMatches, type SummaryEvidenceInput, type RecentPattern } from "./aiSummaryCards";
import { buildSummaryCardEvidence } from "./aiSummaryCardEvidence";
import { buildBackupCoachingContext } from "./backupCoaching";
import type { ObservedBenchmark } from "./benchmarkAdapter";
import type { MatchBand } from "./benchmarkLookup";
import { estimateUserTier } from "./benchmarkScore";
import { hasSupportedCalculation } from "./cacheIdentity";
import { POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "./constants";
import { aggregateMatches, firstObservedNonNegative, isCompetitiveMatch, normalizedMatchMode, readObservedNonNegative } from "./matchAggregate";
import { normalizeBenchmarkScore } from "./recentMatchSelection";

// 최근 요약 카드의 입력(경기 적격성, 모드 묶음, 비교 구간, 카드 근거)을 route와 재생 스크립트가 같은 코드로 만든다.

export function hasCurrentResultVersion(fullResult: any): boolean {
  return typeof fullResult?.v === "number"
    && Number.isFinite(fullResult.v)
    && fullResult.v === RESULT_VERSION
    && hasSupportedCalculation(fullResult);
}

/**
 * 모집단 근거 표시 이전 행은 여러 경기 선택에 쓰지 않는다. RESULT_VERSION 73만으로는 보존 이전 행과 구분되지 않는다.
 * canonical fullResult만 근거로 삼는다(처리 행·R2 래퍼의 표시는 믿지 않는다).
 */
export function hasCompatiblePopulationEvidence(fullResult: Record<string, unknown>): boolean {
  return Number(fullResult.populationEvidenceVersion) === POPULATION_EVIDENCE_VERSION;
}

/** 값이 없으면 0%를 만들지 않는다. 기록된 0은 유지한다. 정수 %로 반올림한다. */
export function calculateBoundedRate(numerator: unknown, denominator: unknown): number | null {
  const safeNumerator = readObservedNonNegative(numerator);
  const safeDenominator = readObservedNonNegative(denominator);
  if (safeNumerator === null || safeDenominator === null || safeDenominator <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((safeNumerator / safeDenominator) * 100)));
}

export function dominantRawMatchMode(matches: readonly any[], fallback: string): string {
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

/** 상위 경기를 solo/duo/squad 계열로 묶고 경기가 가장 많은 계열을 주 모드로 고른다(동률은 묶음 순서). */
export function groupSummaryMatchesByMode<T>(matches: readonly T[]): { groups: Record<string, T[]>; mainModeName: string } {
  const groups: Record<string, T[]> = { solo: [], duo: [], squad: [], "solo-duo": [], "solo-squad": [] };
  matches.forEach((m) => {
    const gm = normalizedMatchMode(m) || "squad";
    if (gm === "solo-squad") groups["solo-squad"].push(m);
    else if (gm === "solo-duo") groups["solo-duo"].push(m);
    else if (gm.includes("solo")) groups.solo.push(m);
    else if (gm.includes("duo")) groups.duo.push(m);
    else groups.squad.push(m);
  });
  const mainModeName = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length)[0];
  return { groups, mainModeName };
}

/** 모드 묶음의 비교 기준 세부 모드(원시 모드 최다)와 매치 유형(과반)을 정한다. */
export function summaryBenchContext(matches: readonly any[], fallbackMode: string): { gameMode: string; matchType: "competitive" | "official" } {
  return {
    gameMode: dominantRawMatchMode(matches, fallbackMode),
    matchType: matches.filter(isCompetitiveMatch).length >= matches.length / 2 ? "competitive" : "official",
  };
}

/**
 * 비교 기준을 경기별 구간으로 합칠 때 쓰는 경기 하나의 구간과 가중치.
 * 비율 지표는 사용자 값이 전체 성공/전체 기회라 같은 기회 수로 가중한다(1:1 승률은 경기별 평균이라 경기 수로 센다). 같은 정의를 쓰려고 aggregateMatches를 한 경기씩 돌린다.
 */
export function matchBenchmarkBand(match: any): MatchBand {
  const s = aggregateMatches([match]);
  const contributions = s.killContribFinal ? s.killContribFinal.solo + s.killContribFinal.cleanup + s.killContribFinal.assist : 0;
  return {
    tier: estimateUserTier(normalizeBenchmarkScore(match?.benchmark?.score)),
    weights: {
      avg_initiative_rate: s.totalInitiativeAttempts,
      // 사용자 값이 경기별 승률 평균이라 1:1 교전이 있었던 경기마다 한 번씩 센다.
      avg_duel_win_rate: s.totalDuelWins + s.totalDuelLosses > 0 ? 1 : 0,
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

const BACKUP_OUTCOME_REASON = "복수 처치와 구출이 함께 있어 시간만으로 비교하지 않습니다.";

/**
 * 카드 경기와 비교 기준으로 카드 근거를 만든다. 피해량은 기록이 있는 경기만 평균하고, 계산 버전이 섞이면 해당 비교를 막는다.
 * 백업 시간이 느려 보여도 복수 처치와 소생·연막 구출이 함께 있으면(buildBackupCoachingContext) 시간만으로 약점이 되지 않게 비교값을 뗀다.
 * 주제 선택과 최종 코칭이 같은 근거를 쓰므로 둘 다 시간만으로 비난하지 않는다.
 */
export function buildSummaryCardEvidenceForMatches(cardMatches: readonly any[], benchmark: ObservedBenchmark | null, stats = aggregateMatches([...cardMatches])): SummaryEvidenceInput[] {
  const observedDamage = cardMatches
    .map((match) => firstObservedNonNegative(match?.stats?.processedDamageDealt, match?.stats?.damageDealt))
    .filter((damage): damage is number => damage !== null);
  const evidence = applyCalculationVersionGuard(buildSummaryCardEvidence({
    ...stats,
    // 1:1 승률은 교전이 있었던 경기만 평균하므로 관측 경기 수도 그 경기 수로 센다.
    metricMatchCounts: { ...stats.metricMatchCounts, duel_win_rate: stats.duelRateMatches },
    totalSmokeRescues: stats.totalObservedSmokeRescues,
    totalTeammateKnocks: stats.totalObservedTeammateKnocks,
    totalTradeKills: stats.totalObservedTradeKills,
    avgDamage: observedDamage.length > 0 ? observedDamage.reduce((sum, damage) => sum + damage, 0) / observedDamage.length : null,
  }, benchmark), countPriorCalculationMatches(cardMatches), countPriorPositionCalculationMatches(cardMatches));
  const backup = buildBackupCoachingContext({
    avgBackupLatency: stats.avgBackupLatency,
    totalTradeKills: stats.totalTradeKills,
    totalRevCount: stats.totalRevCount,
    totalSmokeRescues: stats.totalSmokeRescues,
    totalTeamWipes: stats.totalTeamWipes,
    totalTeammateKnocks: stats.totalTeammateKnocks,
    benchmarkTradeLatency: benchmark?.avgTradeLatency,
  });
  if (!backup.measured || !backup.shouldAvoidSlowBackupBlame) return evidence;
  return evidence.map((row) => row.metricId === "backup_latency" && row.benchmarkValue !== null
    ? { ...row, benchmarkValue: null, benchmarkNumericValue: null, sampleCount: null, unavailableReason: BACKUP_OUTCOME_REASON }
    : row);
}

// 상위 경기의 비교 평균과 최근 경기의 관측 횟수를 섞지 않는다. 없는 기록은 분모에서도 제외한다.
export function recentSummaryPattern(matches: readonly any[]): RecentPattern | undefined {
  const survival = matches.map(m => readObservedNonNegative(m?.stats?.timeSurvived)).filter((v): v is number => v !== null);
  const damage = matches.map(m => firstObservedNonNegative(m?.stats?.processedDamageDealt, m?.stats?.damageDealt)).filter((v): v is number => v !== null);
  const duels = matches.map(m => m?.duelStats).filter(d => Number.isInteger(d?.totalDuels) && d.totalDuels >= 3
    && Number.isInteger(d.wins) && d.wins >= 0 && d.wins <= d.totalDuels);
  const patterns = [
    { topicId: "survival", total: survival.length, count: survival.filter(v => v < 300).length, label: "생존 시간이 5분 미만인 경기" },
    { topicId: "firepower", total: damage.length, count: damage.filter(v => v === 0).length, label: "기록된 피해량이 0인 경기" },
    { topicId: "duel", total: duels.length, count: duels.filter(d => d.wins * 2 < d.totalDuels).length, label: "1:1 교전 승률이 절반 미만인 경기" },
  ] as const;
  const repeated = patterns.filter(p => p.total >= 3 && p.count >= 2).sort((a, b) => b.count - a.count)[0];
  if (!repeated) return;
  const scope = repeated.topicId === "duel" ? "1:1 교전이 3회 이상인" : "기록이 확인된";
  return { topicId: repeated.topicId, fact: `최근 같은 조건에서 ${scope} ${repeated.total}경기 중 ${repeated.label}가 ${repeated.count}번 있었습니다.` };
}
