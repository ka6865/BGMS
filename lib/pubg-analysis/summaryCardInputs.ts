import { applyCalculationVersionGuard, countPriorCalculationMatches, countPriorPositionCalculationMatches, type SummaryEvidenceInput } from "./aiSummaryCards";
import { buildSummaryCardEvidence } from "./aiSummaryCardEvidence";
import { buildBackupCoachingContext } from "./backupCoaching";
import type { ObservedBenchmark } from "./benchmarkAdapter";
import type { MatchBand } from "./benchmarkLookup";
import { estimateUserTier } from "./benchmarkScore";
import { aggregateMatches, firstObservedNonNegative } from "./matchAggregate";
import { normalizeBenchmarkScore } from "./recentMatchSelection";

// 최근 요약 카드의 입력(경기별 비교 구간, 카드 근거)을 route와 재생 스크립트가 같은 코드로 만든다.

/**
 * 비교 기준을 경기별 구간으로 합칠 때 쓰는 경기 하나의 구간과 가중치.
 * 비율 지표는 사용자 값이 전체 성공/전체 기회라 같은 기회 수로 가중한다. 같은 정의를 쓰려고 aggregateMatches를 한 경기씩 돌린다.
 */
export function matchBenchmarkBand(match: any): MatchBand {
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
