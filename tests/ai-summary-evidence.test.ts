import { describe, expect, it } from 'vitest';
import { buildSummaryCardEvidence } from '../lib/pubg-analysis/aiSummaryCardEvidence';

it("1:1 비교는 실제 맞대결이 발생한 경기만 센다", () => {
  const row = buildSummaryCardEvidence({ mLen: 5, metricMatchCounts: { duel_win_rate: 5 },
    duelRateMatches: 2, avgDuelMatchWinRate: 50, totalDuelWins: 3, totalDuelLosses: 3 }, null)
    .find(item => item.metricId === 'duel_win_rate');
  expect(row).toMatchObject({ userMatchCount: 2, numerator: 3, denominator: 6 });
});

describe('server summary card evidence', () => {
  it('기절 후 대응은 소생과 눕힌 적 처치를 합친 기록만 보이고 비교 평균을 붙이지 않는다', () => {
    const rows = buildSummaryCardEvidence({ mLen: 5, totalUtilityThrows: 17, totalObservedSmokes: 8, totalLethalThrows: 8,
      knockResponse: { matchCount: 5, assessable: 8, responded: 3, revives: 2, trades: 1, impossible: 1 }, metricMatchCounts: { knock_response: 5 } }, {
      sampleCount: 42, avgSmokeRate: 5.5, avgTradeRate: 14, metricSampleCounts: { avgSmokeRate: 36, avgTradeRate: 36 },
    });
    expect(rows.find(row => row.metricId === 'utility_throws')).toMatchObject({ userValue: '17회', benchmarkValue: null });
    expect(rows.find(row => row.metricId === 'utility_smokes')?.userValue).toBe('8회');
    expect(rows.find(row => row.metricId === 'utility_lethal_throws')?.userValue).toBe('8회');
    expect(rows.find(row => row.metricId === 'knock_response')).toMatchObject({ userValue: '37.5%', benchmarkValue: null, numerator: 3, denominator: 8, unavailableReason: expect.stringContaining('똑같이 세고') });
    // 이전 계산 경기만 있으면 소생 횟수로 추정하지 않고 측정 불가로 둔다.
    expect(buildSummaryCardEvidence({ mLen: 5, knockResponse: null, totalRevCount: 3, totalTeammateKnocks: 5, metricMatchCounts: { knock_response: 0 } }, null)
      .find(row => row.metricId === 'knock_response')?.userValue).toBeNull();
    // 예전 비율은 더 이상 근거로 만들지 않는다.
    expect(rows.map(row => row.metricId)).not.toEqual(expect.arrayContaining([expect.stringMatching(/smoke_opportunity_rate|trade_success_rate|revive_rate/)]));
    // 내 관측이 5건 미만인 비율은 비교 평균과 견주지 않는다.
    expect(buildSummaryCardEvidence({ totalInitiativeAttempts: 4, totalInitiativeSuccess: 0 }, { sampleCount: 42, avgInitiativeRate: 5.5, metricSampleCounts: { avgInitiativeRate: 36 } })
      .find(row => row.metricId === 'initiative_rate')).toMatchObject({ userValue: '0%', benchmarkValue: null, sampleCount: null, unavailableReason: '내 관측이 4건이라 비교 평균과 견주지 않습니다.' });
    expect(buildSummaryCardEvidence({}, null).find(row => row.metricId === 'utility_smokes')?.userValue).toBeNull();
  });
  it('distinguishes missing, partial, and observed zero opportunity records', () => {
    const rows = buildSummaryCardEvidence({
      mLen: 4, avgDamage: 0, totalUtilityThrows: null,
      totalDuelWins: 0, totalDuelLosses: 0, avgDuelWinRate: null,
      knockResponse: { matchCount: 4, assessable: 0, responded: 0, revives: 0, trades: 0, impossible: 0 },
      metricMatchCounts: { damage_average: 1, utility_throws: 3, duel_win_rate: 0, knock_response: 4 },
    }, null);
    expect(rows.find(row => row.metricId === 'damage_average')).toMatchObject({ userValue: '0', userMatchCount: 1 });
    expect(rows.find(row => row.metricId === 'utility_throws')).toMatchObject({ userValue: null, userMatchCount: 3, unavailableReason: '선택된 4경기 중 3경기만 기록이 확인되어 전체 합계·비율을 표시하지 않습니다.' });
    expect(rows.find(row => row.metricId === 'duel_win_rate')).toMatchObject({ userValue: null, userMatchCount: 0, unavailableReason: '이 지표를 측정할 수 있는 기록이 없습니다.' });
    expect(rows.find(row => row.metricId === 'knock_response')).toMatchObject({ userValue: null, userMatchCount: 4, unavailableReason: '해당 지표를 계산할 기회가 관측되지 않았습니다.' });
  });
  it('explains absent successful revenge and kill-composition samples without calling them failures', () => {
    const rows = buildSummaryCardEvidence({
      totalTradeKills: 0, avgBackupLatency: '측정 불가', soloKillRate: null,
      killContribFinal: { solo: 0, cleanup: 0, assist: 0 },
      metricMatchCounts: { backup_latency: 0, solo_kill_share: 4 },
    }, null);
    expect(rows.find(row => row.metricId === 'backup_latency')).toMatchObject({ userValue: null, unavailableReason: '복수 처치 성공 사례가 없어 시간을 계산할 수 없습니다.' });
    expect(rows.find(row => row.metricId === 'solo_kill_share')).toMatchObject({ userValue: null, denominator: 0, unavailableReason: '해당 지표를 계산할 기회가 관측되지 않았습니다.' });
  });
  const stats = { avgDamage: 320, userInitiativeRate: 0, totalInitiativeSuccess: 0, totalInitiativeAttempts: 5, totalTradeKills: 0, totalTeammateKnocks: 0, totalSmokeRescues: 0, avgDuelWinRate: null, totalDuelWins: 0, totalDuelLosses: 0, totalUtilityThrows: 0, avgIsolationStr: '측정 불가', avgDeathPhase: null };
  it('keeps observed zero and unknown user values distinct without a benchmark', () => {
    const rows = buildSummaryCardEvidence(stats, null);
    expect(rows.find(row => row.metricId === 'initiative_rate')?.userValue).toBe('0%');
    expect(rows.find(row => row.metricId === 'utility_throws')?.userValue).toBe('0회');
    expect(rows.find(row => row.metricId === 'isolation_average')?.userValue).toBeNull();
    expect(rows.find(row => row.metricId === 'duel_win_rate')?.userValue).toBeNull();
    expect(rows.every(row => row.benchmarkValue === null)).toBe(true);
  });
  it('never turns absent opportunities or undersampled comparisons into zero evidence', () => {
    const rows = buildSummaryCardEvidence(stats, { sampleCount: 10, avgDamage: 300, metricSampleCounts: { avgDamage: 4 } });
    expect(rows.find(row => row.metricId === 'damage_average')?.benchmarkValue).toBeNull();
    expect(rows.find(row => row.metricId === 'duel_win_rate')).toMatchObject({ userValue: null, denominator: 0 });
    expect(rows.find(row => row.metricId === 'knock_response')?.userValue).toBeNull();
  });
  it('preserves valid benchmark zero and formats rates without floating point tails', () => {
    const rows = buildSummaryCardEvidence(stats, { sampleCount: 40, avgDamage: 0, avgInitiativeRate: 61.2647058823529, metricSampleCounts: { avgDamage: 30, avgInitiativeRate: 30 } });
    expect(rows.find(row => row.metricId === 'damage_average')?.benchmarkValue).toBe('0');
    expect(rows.find(row => row.metricId === 'initiative_rate')).toMatchObject({ benchmarkValue: '61.3%', sampleCount: 30 });
  });
  it('compares isolation with its observed benchmark instead of reporting missing data', () => {
    const rows = buildSummaryCardEvidence({
      ...stats, avgIsolationStr: '0.3', rawMetricValues: { isolation_average: 0.28447955778055906 }, metricMatchCounts: { isolation_average: 3 },
    }, { sampleCount: 94, avgIsolationIndex: 1.09429400386847, metricSampleCounts: { avgIsolationIndex: 93 } });
    const isolation = rows.find(row => row.metricId === 'isolation_average');
    expect(isolation).toMatchObject({ userValue: '0.28', benchmarkValue: '1.09', sampleCount: 93, userMatchCount: 3 });
    expect(isolation).not.toHaveProperty('unavailableReason');
    const small = buildSummaryCardEvidence({ ...stats, avgIsolationStr: '0.3' }, { sampleCount: 94, avgIsolationIndex: 1.09, metricSampleCounts: { avgIsolationIndex: 29 } })
      .find(row => row.metricId === 'isolation_average');
    expect(small).toMatchObject({ benchmarkValue: null, unavailableReason: '비교 표본이 30경기 미만이라 비교하지 않습니다.' });
  });
  it('shows the user value and benchmark with the same decimal places', () => {
    const isolation = buildSummaryCardEvidence({ ...stats, avgIsolationStr: '0.3', rawMetricValues: { isolation_average: 0.28447955778055906 } },
      { sampleCount: 94, avgIsolationIndex: 1.0967741935483886, metricSampleCounts: { avgIsolationIndex: 93 } })
      .find(row => row.metricId === 'isolation_average');
    expect(isolation).toMatchObject({ userValue: '0.28', benchmarkValue: '1.10' });
    const initiative = buildSummaryCardEvidence({ ...stats, totalInitiativeSuccess: 2, totalInitiativeAttempts: 8 },
      { sampleCount: 40, avgInitiativeRate: 14.3, metricSampleCounts: { avgInitiativeRate: 30 } })
      .find(row => row.metricId === 'initiative_rate');
    expect(initiative).toMatchObject({ userValue: '25.0%', benchmarkValue: '14.3%' });
    const userOnly = buildSummaryCardEvidence({ ...stats, totalInitiativeSuccess: 2, totalInitiativeAttempts: 8 }, null)
      .find(row => row.metricId === 'initiative_rate');
    expect(userOnly?.userValue).toBe('25%');
  });
  it('keeps a benchmark under the comparison sample threshold user-only with a reason', () => {
    const rows = buildSummaryCardEvidence(stats, { sampleCount: 40, avgDamage: 300, metricSampleCounts: { avgDamage: 29 } });
    expect(rows.find(row => row.metricId === 'damage_average')).toMatchObject({ benchmarkValue: null, sampleCount: null, unavailableReason: '비교 표본이 30경기 미만이라 비교하지 않습니다.' });
  });
});
