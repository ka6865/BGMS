import { describe, expect, it } from "vitest";
import { buildSummaryCardComparisonText, buildSummaryCardFactText, buildSummaryCards, selectSummaryCardTopics, summaryCardDebatePlan, type SummaryEvidenceInput } from "@/lib/pubg-analysis/aiSummaryCards";
import { selectSummaryDebateTopics } from "@/lib/pubg-analysis/aiSummaryTopics";
import { recentSummaryPattern, buildSummaryCardEvidenceForMatches, calculateBoundedRate, groupSummaryMatchesByMode, summaryBenchContext } from "@/lib/pubg-analysis/summaryCardInputs";

const row = (metricId: string, label: string, user: number | null, average: number | null, unit = "", extra: Partial<SummaryEvidenceInput> = {}): SummaryEvidenceInput => ({
  metricId, label, unit,
  userValue: user === null ? null : `${user}${unit}`, userNumericValue: user,
  benchmarkValue: average === null ? null : `${average}${unit}`, benchmarkNumericValue: average,
  benchmarkLabel: `동일 티어 평균 ${label}`, sampleCount: average === null ? null : 200, userMatchCount: 5, ...extra,
});
const context = { contextId: "sel", gameMode: "squad", matchType: "official", tier: "B", userMatchCount: 5, benchmarkSampleCount: 200, filterVersion: 8, populationVersion: 1 };

describe("근거 기반 토론 주제 선택", () => {
  it("순위는 대표 지표로 매기고 ②칸의 반대 방향은 최종 카드 판정으로 정한다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 500, 300),                                                // 강점, 점수 상한 5
      // 대표 지표(선제)는 약점이지만 압박이 크게 앞서 카드 판정은 kind다. 반대 방향 후보가 아니다.
      row("initiative_rate", "선제 타격 성공률", 60, 70, "%", { numerator: 12, denominator: 20 }),
      row("pressure_index", "평균 압박 지수", 9, 3),
      row("trade_success_rate", "복수 성공률", 20, 30, "%", { numerator: 2, denominator: 10 }),    // 약점 → spicy
      row("death_phase", "평균 사망 페이즈", 3, 4),                                                // 약점 → spicy, 점수 2
      row("isolation_average", "평균 고립 지수", 1.2, 1.3),                                        // 최소 의미 차이 이하
    ];
    const topics = selectSummaryCardTopics(evidence, 5);
    expect(topics).toEqual(["화력", "복수 성공률 및 백업", "교전 주도권"]);
    const winners = buildSummaryCards({ topics, evidence, context }).map((card) => summaryCardDebatePlan(card).serverWinner);
    expect(winners).toEqual(["kind", "spicy", "kind"]);
  });

  it("최소 의미 차이 이하인 지표는 후보가 아니고 셋째 칸은 큰 비교가 없으면 관측 주제에 준다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 260, 300),                     // 약점 40 → 2
      row("initiative_rate", "선제 타격 성공률", 80, 70, "%", { numerator: 16, denominator: 20 }), // 강점 → 3.3
      row("death_phase", "평균 사망 페이즈", 4.6, 4),                     // 강점 0.6/0.5 = 1.2 → 셋째 칸 기준(2) 미만
      row("utility_throws", "총 투척 횟수", 12, null, "회"),
    ];
    expect(selectSummaryCardTopics(evidence, 5)).toEqual(["교전 주도권", "화력", "유틸리티 활용"]);
    const recent = recentSummaryPattern([{}, ...[120, 240, 300, 720].map(timeSurvived => ({ stats: { timeSurvived } }))]);
    expect(recent?.fact).toContain("4경기 중 생존 시간이 5분 미만인 경기가 2번");
    expect(selectSummaryCardTopics(evidence, 5, recent)).toEqual(["교전 주도권", "화력", "생존 운영"]);
  });

  it("1:1 승률은 비교 주제로 뽑히고 솔로 킬 비중만 관측값으로 남는다", () => {
    const evidence = [
      row("duel_win_rate", "1:1 교전 승률", 70, 50, "%", { numerator: 7, denominator: 10 }),
      row("solo_kill_share", "솔로 킬 비중", 80, 50, "%", { numerator: 8, denominator: 10 }),
    ];
    const topics = selectSummaryCardTopics(evidence, 5);
    expect(topics[0]).toBe("1:1 결정력");
    const duel = buildSummaryCards({ topics, evidence, context }).find((card) => card.topicId === "duel")!;
    expect(duel.dataStatus).toBe("comparable");
    expect(duel.evidence.find((item) => item.metricId === "duel_win_rate")?.benchmarkValue).toBe("50%");
    expect(duel.evidence.find((item) => item.metricId === "solo_kill_share")?.benchmarkValue).toBeNull();
    expect(summaryCardDebatePlan(duel).serverWinner).toBe("kind");
    // 1:1 교전이 5회 미만이면 후보가 아니다.
    expect(selectSummaryCardTopics([row("duel_win_rate", "1:1 교전 승률", 50, 50, "%", { numerator: 2, denominator: 4 })], 5)).not.toContain("1:1 결정력");
  });

  it("관측 전용 솔로 킬 비중은 주제 선택의 승자 예측에도 쓰지 않는다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 500, 300),
      row("duel_win_rate", "1:1 교전 승률", 70, 50, "%", { numerator: 7, denominator: 10 }),
      row("solo_kill_share", "솔로 킬 비중", 0, 90, "%", { numerator: 0, denominator: 10 }),
      row("death_phase", "평균 사망 페이즈", 3.4, 4),
    ];
    const withSolo = selectSummaryCardTopics(evidence, 5);
    const withoutSolo = selectSummaryCardTopics(evidence.map((item) => item.metricId === "solo_kill_share" ? { ...item, benchmarkValue: null, benchmarkNumericValue: null, sampleCount: null } : item), 5);
    expect(withSolo).toEqual(withoutSolo);
    expect(withSolo).toContain("생존 운영");
  });

  it("보조 지표는 승자·강도를 뒤집지 않고 근거 문장에서는 수치만 보인다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 400, 300),
      row("kills_average", "평균 킬", 0.5, 3),
    ];
    const [card] = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], evidence, context });
    expect(card.evidence.map((item) => item.metricId)).toEqual(["damage_average", "kills_average"]);
    expect(summaryCardDebatePlan(card)).toMatchObject({ serverWinner: "kind", roastIntensity: null });
    expect(buildSummaryCardFactText(card)).toContain("평균 킬: 0.5, 비교 평균 3.");
    expect(buildSummaryCardComparisonText(card)).not.toContain("평균 킬");
  });

  it("비교 근거가 없으면 이전과 같이 포지셔닝·생존 운영부터 채우고, 같은 입력은 같은 결과다", () => {
    const evidence = [row("isolation_average", "평균 고립 지수", 1.4, null), row("death_phase", "평균 사망 페이즈", 4, null)];
    const topics = selectSummaryCardTopics(evidence, 5);
    expect(topics).toEqual(["포지셔닝", "생존 운영", "유틸리티 활용"]);
    expect(selectSummaryCardTopics(evidence, 5)).toEqual(topics);
  });

  it("복수 처치와 구출이 함께 있으면 느린 백업 시간만으로 약점 후보가 되지 않는다", () => {
    const match = (id: string) => ({ matchId: id, calculationVersion: 6, stats: { damageDealt: 300, kills: 2, timeSurvived: 1500 },
      tradeStats: { tradeKills: 2, teammateKnocks: 4, revCount: 2, smokeRescues: 0, tradeLatencyMs: 24000, enemyTeamWipes: 1 } });
    const benchmark = { sampleCount: 200, avgTradeLatency: 12, metricSampleCounts: { avgTradeLatency: 200 } } as any;
    const evidence = buildSummaryCardEvidenceForMatches([match("a"), match("b"), match("c")], benchmark);
    const backup = evidence.find((item) => item.metricId === "backup_latency")!;
    expect(backup).toMatchObject({ benchmarkValue: null, unavailableReason: "복수 처치와 구출이 함께 있어 시간만으로 비교하지 않습니다." });
    expect(selectSummaryCardTopics(evidence, 3)).not.toContain("복수 성공률 및 백업");
  });

  it("이전 선택 대조군은 route처럼 정수 복수율로 고른다(경계 3%p)", () => {
    // 복수 1/6 = 16.67%, 비교 평균 13.7%: 소수로 넣으면 2.97%p라 비슷함, route의 17%는 3.3%p라 비교 주제가 된다.
    const stats = { totalTradeKills: 1, totalTeammateKnocks: 6, mLen: 5, totalUtilityThrows: 10, avgIsolationStr: "1", avgDeathPhase: 5 };
    const bench = { sampleCount: 200, avgTradeRate: 13.7, metricSampleCounts: { avgTradeRate: 200 } };
    expect(calculateBoundedRate(1, 6)).toBe(17);
    expect(selectSummaryDebateTopics(stats, bench, { userTradeRate: calculateBoundedRate(1, 6) })[0]).toBe("복수 성공률 및 백업");
    expect(selectSummaryDebateTopics(stats, bench, { userTradeRate: 100 / 6 })).not.toContain("복수 성공률 및 백업");
  });

  it("주 모드는 solo/duo/squad 계열로 먼저 묶고 세부 모드는 그 계열 안에서 정한다", () => {
    // 세부 모드 최빈값(duo 2)으로 고르면 듀오가 되지만 route는 squad 계열 3경기를 고른다.
    const matches = [{ gameMode: "duo" }, { gameMode: "duo" }, { gameMode: "squad" }, { gameMode: "squad" }, { gameMode: "squad-fpp" }];
    const { groups, mainModeName } = groupSummaryMatchesByMode(matches);
    expect(mainModeName).toBe("squad");
    expect(summaryBenchContext(groups.squad, mainModeName)).toEqual({ gameMode: "squad", matchType: "official" });
  });
});

it("최근 반복 기록은 측정값만 세며 비교 지표가 없는 주제는 강제로 선택하지 않는다", () => {
  const zeros = [0, 0, 300].map(damageDealt => ({ stats: { damageDealt } }));
  expect(recentSummaryPattern(zeros.slice(0, 2))).toBeUndefined();
  expect(recentSummaryPattern(zeros)?.topicId).toBe("firepower");
  const duel = recentSummaryPattern([1, 1, 2, 3].map(wins => ({ duelStats: { totalDuels: 3, wins } })));
  expect(duel?.topicId).toBe("duel");
  expect(selectSummaryCardTopics([], 5, duel)).toEqual(selectSummaryCardTopics([], 5));
});
