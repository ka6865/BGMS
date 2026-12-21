import { summaryInferenceRuleId } from '@/lib/pubg-analysis/aiSummaryJudgment';
import { describe, expect, it } from 'vitest';
import { buildSummaryCardEvidence } from '@/lib/pubg-analysis/aiSummaryCardEvidence';
import { buildSummaryCards, normalizeSummaryCardFinal, parseSummaryCards, type SummaryEvidenceInput } from '@/lib/pubg-analysis/aiSummaryCards';
import { selectSummaryDebateTopics } from '@/lib/pubg-analysis/aiSummaryTopics';

const context = { contextId: 'summary-v37', gameMode: 'squad', matchType: 'competitive', tier: 'B', userMatchCount: 10, benchmarkSampleCount: 40, filterVersion: 8, populationVersion: 1 };
const options = { sanitizeText: (value: string) => value, hasUnsupportedMode: () => false };
const benchmark = { sampleCount: 40, avgDamage: 100, avgPressureIndex: 5.66, avgFirstReplyLatency: 0.94, avgDuelWinRate: 12.5, avgIsolationIndex: 1, metricSampleCounts: { avgDamage: 40, avgPressureIndex: 40, avgFirstReplyLatency: 40, avgDuelWinRate: 40, avgIsolationIndex: 40 } };

function evaluate(rows: SummaryEvidenceInput[], legacy = false) {
  const cards = buildSummaryCards({ topics: ['화력', '교전 주도권', '1:1 결정력'], context, evidence: rows });
  const provider = {
    signature: '화력 장인',
    debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: '이번 지표의 관측 범위를 확인했습니다.', spicyOpinion: '다음 교전 후 관측 기록을 확인해 보세요.', ...(legacy ? { winner: 'invalid', reason: '', evaluation: '다른 모드의 옛 평가' } : {}) })),
    actionItems: [],
    ...(legacy ? { finalVerdict: '', signatureSub: '예전 문장' } : {}),
  };
  const result = normalizeSummaryCardFinal(provider, cards, options)!;
  return { cards, provider, result };
}

function metric(metricId: string, user: number, average: number, unit = '', userMatchCount = 2): SummaryEvidenceInput {
  const label = ({ damage_average: '평균 화력', pressure_index: '평균 압박 지수', reaction_latency: '반격 소요 시간', initiative_rate: '선제 타격 성공률', duel_win_rate: '1:1 교전 승률' } as Record<string, string>)[metricId];
  return { metricId, label, unit, userValue: `${Number(user.toFixed(unit === "%" ? 1 : 2))}${unit}`, userNumericValue: user, benchmarkValue: `${Number(average.toFixed(unit === "%" ? 1 : 2))}${unit}`, benchmarkNumericValue: average, benchmarkLabel: '동일 티어 평균', sampleCount: 40, userMatchCount };
}

describe('최근 요약 v37 응답 판정', () => {
  it.each([1, 2])('실제 반격 관측 %s경기로 평가 적격성을 정하고 원수치를 보존한다', count => {
    const rows = buildSummaryCardEvidence({ mLen: 10, avgMeasuredReactionLatency: '2.40s', metricMatchCounts: { reaction_latency: count } }, benchmark);
    const { cards, result } = evaluate(rows);
    const card = result.final.cards[1];
    expect(card.evidence.find(row => row.metricId === 'reaction_latency')).toMatchObject({ userValue: count === 1 ? '2.4s' : '2.40s', userMatchCount: count });
    expect(card.winner).toBe(count === 1 ? null : 'spicy');
    expect(card.spicyOpinion).not.toContain('트집');
    expect(JSON.stringify(result.final.actionItems)).toContain(count === 1 ? '[]' : '반격 소요 시간');
    expect(result.cacheable).toBe(true);
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it.each([
    // 연속형은 max(비교 평균의 5%, 지표별 하한)이 경계다. 화력 하한은 20이라 비교 평균 100에서는 20, 1000에서는 50이다.
    ['damage_average', 101, 100, '', null], ['damage_average', 119, 100, '', null],
    ['damage_average', 120, 100, '', null], ['damage_average', 80, 100, '', null],
    ['damage_average', 120.01, 100, '', 'kind'], ['damage_average', 79.99, 100, '', 'spicy'],
    ['damage_average', 1050, 1000, '', null], ['damage_average', 1050.01, 1000, '', 'kind'],
    ['initiative_rate', 53, 50, '%', null], ['initiative_rate', 47, 50, '%', null],
    ['initiative_rate', 53.01, 50, '%', 'kind'], ['initiative_rate', 46.99, 50, '%', 'spicy'],
    ['damage_average', 100, 100, '', null], ['damage_average', 0, 0, '', null],
    ['damage_average', 1, 0, '', null], ['damage_average', 21, 0, '', 'kind'], ['reaction_latency', 1, 0, 's', 'spicy'],
  ] as const)('%s %s 대 %s%s는 경계 정책에 맞게 판정한다', (id, user, average, unit, winner) => {
    const { cards, result } = evaluate([metric(id, user, average, unit)]);
    const card = result.final.cards.find(item => item.evidence.some(row => row.metricId === id))!;
    expect(card.winner).toBe(winner);
    expect(card.reason).toContain(`${Number(user.toFixed(unit === "%" ? 1 : 2))}${unit}`);
    if (winner === null) {
      expect(result.final.actionItems).toEqual([]);
      expect(card.spicyOpinion).not.toMatch(/인정|다음 교전|버튼|하이라이트/);
    }
    expect(result.cacheable).toBe(true);
    expect(parseSummaryCards(result.final.cards)).not.toBeNull();
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it.each([4, 5])('비율 기회 %s건의 경계에서도 관측값과 분모를 남기고 판정만 보류한다', opportunities => {
    const rows = buildSummaryCardEvidence({ totalInitiativeSuccess: 2, totalInitiativeAttempts: opportunities, metricMatchCounts: { initiative_rate: 1 } }, { sampleCount: 40, avgInitiativeRate: 20, metricSampleCounts: { avgInitiativeRate: 40 } });
    const { cards, result } = evaluate(rows);
    expect(result.final.cards[1].winner).toBe(opportunities === 4 ? null : 'kind');
    expect(result.final.cards[1].reason).toContain(`${opportunities}건 중 2건`);
    expect(result.cacheable).toBe(true);
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('1경기 연속형과 1% 압박 차이만 남아도 정상 보류로 캐시한다', () => {
    const rows = buildSummaryCardEvidence({ mLen: 10, avgDamage: 100, avgPressureIndex: 5.71, avgMeasuredReactionLatency: '2.40s', metricMatchCounts: { damage_average: 1, pressure_index: 4, reaction_latency: 1 } }, benchmark);
    const { cards, result } = evaluate(rows);
    expect(result).toMatchObject({ cacheable: true, usable: true, rejectReasons: [], final: { analysisStatus: 'complete', actionItems: [] } });
    expect(result.final.cards.every(card => card.winner === null)).toBe(true);
    expect(result.final.cards[1].reason).toContain('5.71');
    expect(result.final.cards[1].reason).toContain('비슷한 수준');
    expect(result.final.cards[1].reason).toContain('1경기');
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('1:1 승률은 경기별 승률 평균으로 비교 평균과 견주고 전적을 함께 보인다', () => {
    // 5경기 중 1:1이 있었던 경기의 승률 평균 25%, 합산은 10전 2승(20%). 비교 평균도 경기별 승률의 평균이다.
    const rows = buildSummaryCardEvidence({ totalDuelWins: 2, totalDuelLosses: 8, avgDuelMatchWinRate: 25, metricMatchCounts: { duel_win_rate: 5 } }, benchmark);
    const { cards, result } = evaluate(rows);
    const duel = result.final.cards.find(card => card.topicId === 'duel')!;
    expect(duel.evidence[0]).toMatchObject({ userValue: '25.0%', numerator: 2, denominator: 10, benchmarkValue: '12.5%' });
    expect(duel.reason).toContain('25.0%(5경기 평균, 10전 2승)');
    expect(duel.reason).not.toContain('산식');
    expect(duel.reason).not.toContain('10건 중 2건');
    expect(duel.winner).toBe('kind');
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('1:1 승률은 10%p 이내 차이를 비슷한 수준으로 본다', () => {
    const rows = buildSummaryCardEvidence({ totalDuelWins: 5, totalDuelLosses: 5, avgDuelMatchWinRate: 20, metricMatchCounts: { duel_win_rate: 5 } }, benchmark);
    const duel = evaluate(rows).result.final.cards.find(card => card.topicId === 'duel')!;
    expect(duel.reason).toContain('비슷한 수준');
    expect(duel.winner).toBeNull();
  });

  it.each([
    ['이번엔 차이가 보이지만, 아무것도 못 한 건 아니야.', true],
    ['이번엔 차이가 보이지만, 너무 부족했다고 볼 건 아니야.', true],
    ['1:1에선 아무것도 못 하고 밀렸잖아.', false],
    ['아무것도 못 한 거 아니야?', false],
    ['너무 부족한 거 아니야?', false],
    ['하나도 없지 않냐?', false],
  ])('작은 차이 카드에서 센 표현을 부정한 매운 의견은 남긴다: %s', (spicy, kept) => {
    // 불리하지만 작은 차이: 경기별 평균 0% 대 15%(15%p, 1:1 기준 weak)
    const rows = buildSummaryCardEvidence({ totalDuelWins: 1, totalDuelLosses: 9, avgDuelMatchWinRate: 0, metricMatchCounts: { duel_win_rate: 5 } }, { ...benchmark, avgDuelWinRate: 15 });
    const cards = buildSummaryCards({ topics: ['화력', '교전 주도권', '1:1 결정력'], context, evidence: rows });
    const duelCard = cards.find(card => card.topicId === 'duel')!;
    const provider = {
      signature: '화력 장인',
      debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: '이번 지표의 관측 범위를 확인했습니다.', spicyOpinion: card.topicId === 'duel' ? spicy : '관측 기록을 봤어.' })),
      actionItems: [],
    };
    const result = normalizeSummaryCardFinal(provider, cards, options)!;
    expect(duelCard.dataStatus).toBe('comparable');
    expect(result.final.cards.find(card => card.topicId === 'duel')!.spicyOpinion.includes(spicy)).toBe(kept);
  });

  it('1:1 승률은 한 경기만 관측되거나 전적이 5전 미만이면 비교하지 않는다', () => {
    const oneMatch = buildSummaryCardEvidence({ totalDuelWins: 4, totalDuelLosses: 2, avgDuelMatchWinRate: 66.7, metricMatchCounts: { duel_win_rate: 1 } }, benchmark);
    expect(oneMatch.find(row => row.metricId === 'duel_win_rate')).toMatchObject({ benchmarkValue: null, unavailableReason: '이 지표는 1경기만 관측되어 비교 판정을 보류합니다.' });
    const fewDuels = buildSummaryCardEvidence({ totalDuelWins: 2, totalDuelLosses: 1, avgDuelMatchWinRate: 66.7, metricMatchCounts: { duel_win_rate: 3 } }, benchmark);
    expect(fewDuels.find(row => row.metricId === 'duel_win_rate')).toMatchObject({ benchmarkValue: null, unavailableReason: '내 관측이 3건이라 비교 평균과 견주지 않습니다.' });
  });

  it('유리한 카드의 매운 의견은 범위를 제한해 인정하고 점검은 행동 안내로 넘긴다', () => {
    const { cards, result } = evaluate([metric('damage_average', 150, 100), metric('pressure_index', 8, 5), metric('initiative_rate', 80, 50, '%')]);
    for (const card of result.final.cards.filter(card => card.analysisStatus === 'ready')) {
      expect(card.spicyOpinion).toMatch(/이번 관측/);
      expect(card.spicyOpinion).not.toMatch(/트집|맵게 할 말|다음|점검|보세요|습니다/);
      expect(card.kindOpinion).toMatch(/습니다\.$/);
    }
    expect(JSON.stringify(result.final.actionItems)).toContain('확인해 보세요');
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('같은 카드에 유리한 지표가 있어도 보류된 지표를 겨냥한 행동은 만들지 않는다', () => {
    const { cards, provider } = evaluate([metric('damage_average', 50, 100), metric('pressure_index', 8, 5), metric('reaction_latency', 2.4, 0.94, 's', 1)]);
    const result = normalizeSummaryCardFinal({ ...provider, actionItems: [{ icon: 'target', title: '반격 소요 시간 점검', desc: '다음 교전 후 반격 소요 시간을 확인해 보세요.' }] }, cards, options)!;
    expect(JSON.stringify(result.final.actionItems)).not.toContain('반격 소요 시간');
    expect(JSON.stringify(result.final.actionItems)).toContain('평균 화력');
    expect(result.cacheable).toBe(true);
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('레거시의 버리는 필드는 검증하지 않고 간소한 출력과 같은 결과로 재정규화한다', () => {
    const rows = [metric('damage_average', 150, 100), metric('pressure_index', 3, 5)];
    const fresh = evaluate(rows), cached = evaluate(rows, true);
    expect(cached.result.final).toEqual(fresh.result.final);
    expect(cached.result.cacheable).toBe(true);
    expect(normalizeSummaryCardFinal(cached.result.final, cached.cards, options)?.final).toEqual(cached.result.final);
    expect(String(cached.result.final.finalVerdict).match(/[.!?](?:\s|$)/g)).toHaveLength(1);
    const prose = cached.result.final.cards.flatMap(card => [card.reason, card.evaluation]).join(' ');
    expect(prose).not.toContain('평균·비율만으로');
    expect(String(cached.result.final.finalVerdict)).not.toContain('평균·비율만으로');
    expect(cached.result.final.signatureSub).toContain('관측 2경기: 평균 화력: 150');
  });

  it.each(['관측된 스쿼드 경쟁전 기록', '전적 분석', '평균 화력', '반격 장인'])('칭호 %s 대신 설명과 같은 대표 강점 칭호를 쓴다', signature => {
    const { provider, cards } = evaluate([metric('damage_average', 150, 100)]);
    const final = normalizeSummaryCardFinal({ ...provider, signature }, cards, options)?.final;
    expect(final?.signature).toBe('화력 우위');
    expect(final?.signatureSub).toContain('평균 화력');
  });

  it('고립 지수는 낮을수록 유리하게 판정하지만 대표 강점으로 쓰지 않는다', () => {
    const rows = buildSummaryCardEvidence({ mLen: 3, avgIsolationStr: '0.28', metricMatchCounts: { isolation_average: 3 } }, benchmark);
    const cards = buildSummaryCards({ topics: ['화력', '교전 주도권', '포지셔닝'], context, evidence: rows });
    const provider = { signature: '경기 탐험가', debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: '관측한 기록을 확인했습니다.', spicyOpinion: '다음 교전 전에 팀원 위치를 확인해 보세요.' })), actionItems: [] };
    const result = normalizeSummaryCardFinal(provider, cards, options)!;
    expect(result.final.cards[2].winner).toBe('kind');
    expect(result.final.cards[2].reason).toContain('0.28');
    expect(result.final.cards[2].reason).toContain('비교 평균 1.00');
    expect(result.final.finalVerdict).not.toContain('강점으로');
    expect(result.final.actionItems).toEqual([]);
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it('대표 강점이 없으면 모델이 강점 칭호를 보내도 중립 기본 칭호를 쓴다', () => {
    const { result } = evaluate([metric('damage_average', 104, 100), metric('reaction_latency', 2.4, 0.94, 's', 1)]);
    expect(result.final.signature).toBe('AI 전술 분석');
    expect(result.final.signatureSub).toContain('관측 2경기: 평균 화력: 104');
    expect(result.cacheable).toBe(true);
  });

  it('소표본·미미한 차이·1:1 승률을 비교 주제 후보에서 제외한다', () => {
    const stats = { avgDamage: 104, avgDuelWinRate: 20, avgMeasuredReactionLatency: '2.40s', avgPressureIndex: 5.71, metricMatchCounts: { damage_average: 4, pressure_index: 4, reaction_latency: 1 }, totalUtilityThrows: 5, avgIsolationStr: '1', avgDeathPhase: null };
    const topics = selectSummaryDebateTopics(stats, benchmark, { userTradeRate: null });
    expect(topics).toEqual(['유틸리티 활용', '포지셔닝', '생존 운영']);
  });
});

it('1:1 주제 선정용 보정으로 24.8%p 차이를 작다고 설명하지 않는다', () => {
  const rows = buildSummaryCardEvidence({ totalDuelWins: 4, totalDuelLosses: 4, avgDuelMatchWinRate: 26.7, metricMatchCounts: { duel_win_rate: 3 } }, { ...benchmark, avgDuelWinRate: 51.5 });
  const duel = evaluate(rows).result.final.cards.find(card => card.topicId === 'duel')!;
  expect(duel.winner).toBe('spicy');
  expect(duel.kindOpinion).toContain('3경기');
  expect(duel.kindOpinion).toContain('낮습니다');
  expect(duel.kindOpinion).not.toContain('크지 않은');
});

it('평균에서 모든 교전의 결과나 플레이 성향을 추론하지 않는다', () => {
  const { cards, provider } = evaluate([metric('initiative_rate', 50, 79.5, '%', 5)]);
  for (const line of ['먼저 때리지 못하고 맞기만 하니까 압박도 안 되고 매번 속수무책으로 당하잖아!', '항상 먼저 맞잖아!', '이렇게 소극적으로 하다가 언제 사람 잡을래?', '매번 초반에 누워버리니까 살아남는 꼴을 못 보겠네.']) {
    provider.debateIssues[1].spicyOpinion = line;
    const result = normalizeSummaryCardFinal(provider, cards, options)!;
    expect(result.final.cards[1].spicyOpinion).not.toMatch(/매번|항상|맞기만|소극적/);
    expect(result.final.cards[1].spicyOpinion).toContain('비교 평균보다 낮아');
  }
});

it.each(['survival', 'firepower', 'duel'] as const)('최근 반복된 %s 기록을 총평과 첫 행동에 연결한다', topicId => {
  const { cards, provider } = evaluate([metric('initiative_rate', 50, 79.5, '%', 5), metric('damage_average', 180, 100)]);
  const opts = { ...options, recentPattern: { topicId, fact: '최근 4번 있었습니다.' } };
  const final = normalizeSummaryCardFinal(provider, cards, opts)!.final;
  const actions = final.actionItems as Array<{ desc: string }>;
  expect(actions[0].desc).toContain({ survival: '5분', firepower: '피해량', duel: '1:1' }[topicId]);
  expect(final.finalVerdict).toContain({ survival: '초반 생존', firepower: '첫 피해', duel: '1:1' }[topicId]);
  expect(final.finalVerdict).not.toContain(actions[0].desc);
  expect(actions.length).toBeLessThanOrEqual(3);
  expect(normalizeSummaryCardFinal(final, cards, opts)?.final).toEqual(final);
});

it('반복 점검 권유와 판단 유보를 경기 결과 단정으로 처리하지 않는다', () => {
  for (const line of ['항상 엄폐 위치를 확인해 봐.', '매 경기 사망 시점을 점검해 보세요.', '매번 먼저 맞았다고 단정할 수 없어.']) {
    expect(summaryInferenceRuleId(line)).toBeNull();
  }
});

it('선제 타격 9회 성공을 전면 실패로 과장하거나 화력으로 투척 조언을 하지 않는다', () => {
  const { cards, provider } = evaluate([metric('damage_average', 296, 339, '', 5),
    { ...metric('initiative_rate', 9 / 13 * 100, 75.8, '%', 5), numerator: 9, denominator: 13 }]);
  provider.debateIssues[0].spicyOpinion = '교전 중 투척 무기 활용을 더 적극적으로 찾아봐.';
  provider.debateIssues[1].spicyOpinion = '선제 타격은 실패하고 대응은 늦으니 교전 주도권을 완전히 내주고 있어.';
  const result = normalizeSummaryCardFinal(provider, cards, options)!;
  expect(result.cacheable).toBe(true);
  expect(result.final.cards[1].spicyOpinion).toContain('선제 타격 성공률');
  expect(JSON.stringify(result.final)).not.toMatch(/완전히 내주|투척 무기 활용/);
});

it('압박 지수 우위를 비슷한 선제 타격 성공률까지 확대하지 않는다', () => {
  const { cards, provider } = evaluate([metric('initiative_rate', 84, 82, '%', 5), metric('pressure_index', 6.08, 5.07, '', 5)]);
  provider.debateIssues[1].kindOpinion = '선제 타격 성공률을 비롯해 교전에서 적극적으로 우위를 점하는 모습이 아주 훌륭합니다. 압박 지수가 높습니다.';
  const result = normalizeSummaryCardFinal(provider, cards, options)!;
  expect(result.final.cards[1].kindOpinion).not.toContain('아주 훌륭');
  expect(result.final.cards[1].kindOpinion).toContain('압박');
  expect(result.cacheable).toBe(true);
});
