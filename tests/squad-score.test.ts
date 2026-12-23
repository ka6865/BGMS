import { describe, expect, it } from "vitest";
import { computeSquadGrade, computeSquadScores, LEGACY_SQUAD_GRADE_MIN_AXES, LEGACY_SQUAD_SCORE_VERSION, placementPoints, squadScoreAxes, squadScoreVersion } from "@/lib/pubg-analysis/squadScore";

// KangHeeSung_ 4인 파티와 같은 모양이다. 소생 14/30, 백업 12.4초(복수 2건), 연막 3회.
const STATS = { avgTradeLatency: 12409, totalTradeKills: 2, totalRevives: 14, totalTeammateKnocks: 30 };
const base = {
  stats: STATS, smokeRescues: 3, knocks: 30,
  damageShares: [45, 26, 13, 15], placements: [1, 2, 5, 7, 8], matchCount: 5, knockResponse: null,
};

describe("computeSquadScores 이전 기준", () => {
  it("고정 기준값으로 환산하고 표본이 모자란 항목은 비운다", () => {
    expect(computeSquadScores(base)).toEqual({
      knockResponse: null,
      survivalCare: 78, // 46.7% / 60%
      backupSpeed: null, // 복수 2건은 표본 미달
      smokeRescue: 40, // 3/30 = 10% / 25%
      damageBalance: 20, // 최대 45%, 균등 25%에서 25%p 넘으면 0점
      placement: 62, // (100 + 80 + 60 + 35 + 35) / 5
    });
  });

  it("경기 수가 3경기 미만이면 모든 점수를 비운다", () => {
    expect(Object.values(computeSquadScores({ ...base, matchCount: 2 }))).toEqual([null, null, null, null, null, null]);
  });

  it("복수가 3건 이상이면 백업 속도를 점수로 낸다", () => {
    const scores = computeSquadScores({ ...base, stats: { ...STATS, totalTradeKills: 3, avgTradeLatency: 5000 } });
    expect(scores.backupSpeed).toBe(100);
    expect(computeSquadScores({ ...base, stats: { ...STATS, totalTradeKills: 3, avgTradeLatency: 30000 } }).backupSpeed).toBe(0);
  });

  it("딜 분배는 인원수별 균등 비중을 기준으로 한다", () => {
    expect(computeSquadScores({ ...base, damageShares: [25, 25, 25, 25] }).damageBalance).toBe(100);
    expect(computeSquadScores({ ...base, damageShares: [50, 50] }).damageBalance).toBe(100);
    expect(computeSquadScores({ ...base, damageShares: [75, 25] }).damageBalance).toBe(0);
    expect(computeSquadScores({ ...base, damageShares: [60, null, 20, 20] }).damageBalance).toBeNull();
  });

  it("같은 플레이는 다른 팀의 성적과 관계없이 같은 점수다", () => {
    expect(computeSquadScores(base)).toEqual(computeSquadScores({ ...base }));
  });

  it("순위 점수는 구간표를 따른다", () => {
    expect([1, 2, 3, 4, 5, 6, 10, 11, 15, 16].map(placementPoints)).toEqual([100, 80, 80, 60, 60, 35, 35, 15, 15, 0]);
  });
});

describe("computeSquadGrade 이전 기준", () => {
  it("측정된 축의 가중 평균을 개인 티어 경계표로 등급화한다", () => {
    const result = computeSquadGrade(computeSquadScores(base), LEGACY_SQUAD_SCORE_VERSION);
    expect(result.measuredAxes).toBe(4);
    expect(result.totalAxes).toBe(5);
    expect(result.grade).toMatch(/^[SABCD][+-]?$/);
  });

  it("측정된 축이 모자라면 등급을 내지 않는다", () => {
    const scores = { knockResponse: null, survivalCare: 80, backupSpeed: null, smokeRescue: null, damageBalance: 70, placement: null };
    expect(LEGACY_SQUAD_GRADE_MIN_AXES).toBe(3);
    expect(computeSquadGrade(scores, LEGACY_SQUAD_SCORE_VERSION)).toMatchObject({ grade: null, score: null, measuredAxes: 2 });
  });

  it("측정되지 않은 축은 0점이 아니라 가중치에서 빠진다", () => {
    const withMissing = computeSquadGrade({ knockResponse: null, survivalCare: 80, backupSpeed: null, smokeRescue: 80, damageBalance: 80, placement: null }, LEGACY_SQUAD_SCORE_VERSION);
    expect(withMissing.score).toBe(80);
  });
});

describe("기절 후 대응 산식 (버전 2)", () => {
  const withResponse = (credits: number, assessable: number, matchCount = 5) =>
    computeSquadScores({ ...base, knockResponse: { matchCount, assessable, credits } });

  it("대응 기록이 있는 경기가 3경기 이상일 때만 새 산식을 쓰고 두 산식을 섞지 않는다", () => {
    expect(squadScoreVersion(null)).toBe(1);
    expect(squadScoreVersion({ matchCount: 2, assessable: 9, credits: 9 })).toBe(1);
    expect(squadScoreVersion({ matchCount: 3, assessable: 9, credits: 9 })).toBe(2);
    expect(withResponse(9, 10)).toMatchObject({ survivalCare: null, backupSpeed: null, smokeRescue: null, placement: 62, damageBalance: 20 });
    expect(withResponse(9, 10, 2)).toMatchObject({ knockResponse: null, survivalCare: 78 });
  });

  it("비중 40%까지는 바닥 20점, 130%부터 100점이고 사이는 직선이다", () => {
    expect(withResponse(0, 10).knockResponse).toBe(20);
    expect(withResponse(4, 10).knockResponse).toBe(20);
    expect(withResponse(8.5, 10).knockResponse).toBe(60);
    expect(withResponse(13, 10).knockResponse).toBe(100);
    expect(withResponse(15, 10).knockResponse).toBe(100);
  });

  it("평가 대상 기절이 5회 미만이거나 순위가 없으면 등급을 보류한다", () => {
    expect(withResponse(4, 4).knockResponse).toBeNull();
    expect(computeSquadGrade(withResponse(4, 4))).toMatchObject({ grade: null, measuredAxes: 2, totalAxes: 3 });
    expect(computeSquadGrade({ ...withResponse(9, 10), placement: null }).grade).toBeNull();
  });

  it("대응 50%, 순위 35%, 딜 균형 15%로 더하고 딜 균형만 없으면 나머지로 계산한다", () => {
    expect(squadScoreAxes(2).map(({ weight }) => weight)).toEqual([0.5, 0.35, 0.15]);
    expect(computeSquadGrade({ ...withResponse(8.5, 10), placement: 60, damageBalance: 20 }).score).toBe(54);
    expect(computeSquadGrade({ ...withResponse(8.5, 10), placement: 60, damageBalance: null }).score).toBe(60);
  });
});
