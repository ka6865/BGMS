import { describe, expect, it } from "vitest";
import { buildSummaryCards, selectSummaryCardTopics, summaryCardDebatePlan, type SummaryEvidenceInput } from "@/lib/pubg-analysis/aiSummaryCards";

const row = (metricId: string, label: string, user: number | null, average: number | null, unit = "", extra: Partial<SummaryEvidenceInput> = {}): SummaryEvidenceInput => ({
  metricId, label, unit,
  userValue: user === null ? null : `${user}${unit}`, userNumericValue: user,
  benchmarkValue: average === null ? null : `${average}${unit}`, benchmarkNumericValue: average,
  benchmarkLabel: `동일 티어 평균 ${label}`, sampleCount: average === null ? null : 200, userMatchCount: 5, ...extra,
});
const context = { contextId: "sel", gameMode: "squad", matchType: "official", tier: "B", userMatchCount: 5, benchmarkSampleCount: 200, filterVersion: 8, populationVersion: 1 };

describe("근거 기반 토론 주제 선택", () => {
  it("대표 지표 하나로 점수를 매기고 ② 칸은 ①과 반대 방향을 고른다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 500, 300),                      // 강점, 점수 상한 5
      row("initiative_rate", "선제 타격 성공률", 60, 70, "%", { numerator: 12, denominator: 20 }), // 약점 10%p → 3.3
      row("pressure_index", "평균 압박 지수", 9, 3),                      // 대표 지표가 아니라 점수에 쓰지 않는다
      row("death_phase", "평균 사망 페이즈", 6, 4),                       // 강점 2 → 4
      row("isolation_average", "평균 고립 지수", 1.2, 1.3),               // 최소 의미 차이 이하
    ];
    expect(selectSummaryCardTopics(evidence, 5)).toEqual(["화력", "교전 주도권", "생존 운영"]);
  });

  it("최소 의미 차이 이하인 지표는 후보가 아니고 셋째 칸은 큰 비교가 없으면 관측 주제에 준다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 260, 300),                     // 약점 40 → 2
      row("initiative_rate", "선제 타격 성공률", 80, 70, "%", { numerator: 16, denominator: 20 }), // 강점 → 3.3
      row("death_phase", "평균 사망 페이즈", 4.6, 4),                     // 강점 0.6/0.5 = 1.2 → 셋째 칸 기준(2) 미만
      row("utility_throws", "총 투척 횟수", 12, null, "회"),
    ];
    expect(selectSummaryCardTopics(evidence, 5)).toEqual(["교전 주도권", "화력", "유틸리티 활용"]);
  });

  it("1:1 교전이 5회 이상 관측되면 관측 카드 후보가 되고, 카드에는 비교값·승자가 없다", () => {
    const evidence = [
      row("duel_win_rate", "1:1 교전 승률", 70, 50, "%", { numerator: 7, denominator: 10 }),
      row("solo_kill_share", "솔로 킬 비중", 80, 50, "%", { numerator: 8, denominator: 10 }),
    ];
    const topics = selectSummaryCardTopics(evidence, 5);
    expect(topics[0]).toBe("1:1 결정력");
    const duel = buildSummaryCards({ topics, evidence, context }).find((card) => card.topicId === "duel")!;
    expect(duel.dataStatus).not.toBe("comparable");
    expect(duel.evidence.every((item) => item.benchmarkValue === null)).toBe(true);
    expect(summaryCardDebatePlan(duel).serverWinner).toBeNull();
    // 1:1 교전이 5회 미만이면 후보가 아니다.
    expect(selectSummaryCardTopics([row("duel_win_rate", "1:1 교전 승률", 50, 50, "%", { numerator: 2, denominator: 4 })], 5)).not.toContain("1:1 결정력");
  });

  it("보조 지표는 대표 지표의 승자를 뒤집지 않는다", () => {
    const evidence = [
      row("damage_average", "평균 화력", 400, 300),
      row("kills_average", "평균 킬", 0.5, 3),
    ];
    const [card] = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], evidence, context });
    expect(card.evidence.map((item) => item.metricId)).toEqual(["damage_average", "kills_average"]);
    expect(summaryCardDebatePlan(card).serverWinner).toBe("kind");
  });

  it("비교 근거가 없으면 이전과 같이 포지셔닝·생존 운영부터 채우고, 같은 입력은 같은 결과다", () => {
    const evidence = [row("isolation_average", "평균 고립 지수", 1.4, null), row("death_phase", "평균 사망 페이즈", 4, null)];
    const topics = selectSummaryCardTopics(evidence, 5);
    expect(topics).toEqual(["포지셔닝", "생존 운영", "유틸리티 활용"]);
    expect(selectSummaryCardTopics(evidence, 5)).toEqual(topics);
  });
});
