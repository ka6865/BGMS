import { describe, expect, it } from "vitest";
import { buildSquadAiCoachingPrompt } from "@/lib/pubg-analysis/squadAiCoachingPrompt";
import { applySquadEvidencePolicy } from "@/lib/pubg-analysis/squadAiEvidence";
import {
  isSquadTradeLatencyEvaluable,
  SQUAD_MIN_KNOCKS,
  SQUAD_MIN_TRADE_KILLS,
} from "@/lib/pubg-analysis/squadEvidenceSamples";
import { selectSquadPunchlines } from "@/lib/pubg-analysis/squadPunchlines";

// 듀오 KangHeeSung_ 집계와 같은 모양의 입력이다. 표본 값만 테스트마다 바꾼다.
function stats(overrides: Record<string, unknown> = {}) {
  return {
    avgIsolation: null,
    avgTradeLatency: 15344,
    totalTradeKills: 1,
    totalTeammateKnocks: 9,
    totalRevives: 3,
    totalSmokeRescues: 1,
    avgCoverRate: null,
    totalTeamWipes: null,
    ...overrides,
  };
}

const benchmark = {
  tier: null, scope: "team_population", teamMode: "duo", sampleCount: 540,
  avgIsolation: null, avgTradeLatency: 10400, avgReviveRate: 34.6, avgSmokeRate: 3.9, avgTeamWipes: null,
};

const roleProfiles = [
  { name: "KangHeeSung_", role: "메인 딜러", roleDesc: "주력 화력", avgDamage: 374, avgKills: 2.4, avgAssists: 0.4, avgDbnos: 1.8, totalDamage: 1870, totalKills: 12, shares: { damage: 73, kill: 67, assist: 67, dbno: 69 } },
  { name: "MiaeQ_Q", role: "전술가", roleDesc: "운영", avgDamage: 139, avgKills: 1.2, avgAssists: 0.2, avgDbnos: 0.8, totalDamage: 695, totalKills: 6, shares: { damage: 27, kill: 33, assist: 33, dbno: 31 } },
];

const PERFORMANCE = { matchCount: 5, grade: "B" as const, score: 57, provisional: true, enemyDowns: 21, teamDowns: 14, avgPlace: 6.4, avgPlaceRatio: 0.4, wins: 1, firstDowns: null };

function promptFor(style: "spicy" | "mild", statsOverrides: Record<string, unknown> = {}, performance: typeof PERFORMANCE | null = null) {
  return buildSquadAiCoachingPrompt({
    groupKey: "듀오 · MiaeQ_Q",
    stats: stats(statsOverrides),
    performance,
    roleProfiles,
    nickname: "KangHeeSung_",
    coachingStyle: style,
    squadGrade: null,
    benchmarkStats: benchmark,
    matchCount: 5,
    teamMode: "duo",
    matchesSummary: [3, 8, 12, 20, 5, 9, 14, 2, 18, 11].map((winPlace) => ({ winPlace })),
  });
}

describe("squad sample thresholds", () => {
  it("fixes the trade and knock minimums shared with the punchline selector", () => {
    expect(SQUAD_MIN_TRADE_KILLS).toBe(3);
    expect(SQUAD_MIN_KNOCKS).toBe(5);
  });

  it("treats backup speed as evaluable only with three measured trade kills", () => {
    expect(isSquadTradeLatencyEvaluable(stats({ totalTradeKills: 2 }))).toBe(false);
    expect(isSquadTradeLatencyEvaluable(stats({ totalTradeKills: 3 }))).toBe(true);
    expect(isSquadTradeLatencyEvaluable(stats({ totalTradeKills: null }))).toBe(false);
    expect(isSquadTradeLatencyEvaluable(stats({ totalTradeKills: undefined }))).toBe(false);
    expect(isSquadTradeLatencyEvaluable(stats({ avgTradeLatency: null, totalTradeKills: 5 }))).toBe(false);
  });
});

describe("squad prompt backup gate", () => {
  it.each(["spicy", "mild"] as const)("omits the backup numbers and comparison when the sample is short (%s)", (style) => {
    const { prompt, systemInstruction } = promptFor(style, { totalTradeKills: 1 });
    for (const text of [prompt, systemInstruction]) {
      expect(text).not.toContain("15.34");
      expect(text).not.toContain("10.40");
      expect(text).not.toContain("15.3초");
      expect(text).not.toContain("10.4초");
    }
    expect(prompt).toContain("표본 부족으로 백업 속도는 평가하지 않음 (복수 1건, 3건 이상 필요)");
    expect(prompt).toContain("- 전체 팀 평균 백업 속도: 표본 부족으로 비교하지 않음");
    expect(systemInstruction).toContain("Backup speed is NOT evaluable for this squad (fewer than 3 measured trade kills).");
  });

  it.each(["spicy", "mild"] as const)("includes the backup numbers and comparison when the sample is sufficient (%s)", (style) => {
    const { prompt, systemInstruction } = promptFor(style, { totalTradeKills: 3 });
    expect(prompt).toContain("15.34초");
    expect(prompt).toContain("10.40초");
    expect(prompt).toContain("- 전체 팀 평균 백업 속도: 10.40초 (우리 팀 평균: 15.34초)");
    expect(systemInstruction).not.toContain("NOT evaluable for this squad (fewer than 3 measured trade kills)");
  });

  it("uses the same threshold as the punchline selector, so a short sample is absent from both", () => {
    const short = promptFor("spicy", { totalTradeKills: SQUAD_MIN_TRADE_KILLS - 1 });
    const enough = promptFor("spicy", { totalTradeKills: SQUAD_MIN_TRADE_KILLS });
    expect(short.prompt).not.toContain("백업 속도 평균");
    expect(enough.prompt).toContain("15.34초");
    const picks = selectSquadPunchlines({
      stats: stats({ totalTradeKills: SQUAD_MIN_TRADE_KILLS - 1 }), benchmarkStats: benchmark, roleProfiles, matchesSummary: [],
    });
    expect(picks.map((item) => item.id)).not.toContain("backup_slow");
  });
});

describe("팀 성적과 기절 후 대응 재료", () => {
  it.each(["spicy", "mild"] as const)("비율과 전체 평균 비교 없이 횟수만 넘긴다 (%s)", (style) => {
    const { prompt, systemInstruction } = promptFor(style, { totalTeammateKnocks: 12, totalRevives: 4, totalSmokeRescues: 3,
      knockResponse: { matchCount: 5, assessable: 10, responded: 7, revives: 4, trades: 4, both: 1, impossible: 2 } }, PERFORMANCE);
    expect(prompt).toContain("- 팀 성적: B 등급, 57점 (경기가 적어 임시)");
    expect(prompt).toContain("적을 눕힌 횟수 21번, 우리 팀이 누운 횟수 14번");
    expect(prompt).toContain("- 순위: 5경기 평균 6.4위, 우승 1회");
    expect(prompt).toContain("손쓸 수 있었던 아군 기절 10번 중 7번 대응 (살림 4번, 눕힌 적을 잡음 4번");
    expect(prompt).not.toMatch(/34\.6%|3\.9%|부활 성공률|복수 성공률|구출률|딜 균형|소생 점수/);
    expect(systemInstruction).toContain("Never state or derive a revive, rescue, smoke-rescue or trade success rate");
  });

  it("기록이 없으면 평가하지 않음으로 적는다", () => {
    const { prompt } = promptFor("spicy");
    expect(prompt).toContain("- 등급을 낼 만큼 기록이 없어 평가하지 않음");
    expect(prompt).toContain("- 기록 없음. 평가하지 않음");
  });
});

describe("squad evidence backup gate", () => {
  const emptyScores = { survivalCare: null };
  it("withholds a backup sentence with a short trade sample, even when the value is present", () => {
    const result = applySquadEvidencePolicy({ summary: "백업 속도는 15.34초입니다." }, stats({ totalTradeKills: 1 }), null, emptyScores, [], { coachingStyle: "mild" });
    expect(result.summary).not.toContain("15.34");
    expect(result.summary).toContain("보류");
  });

  it("keeps the same backup sentence when the trade sample is enough, and spicy uses the pass wording", () => {
    const mild = applySquadEvidencePolicy({ summary: "백업 속도는 15.34초입니다." }, stats({ totalTradeKills: 3 }), null, emptyScores, [], { coachingStyle: "mild" });
    expect(mild.summary).toBe("백업 속도는 15.34초입니다.");
    const spicy = applySquadEvidencePolicy({ summary: "백업 속도는 15.34초입니다." }, stats({ totalTradeKills: 1 }), null, emptyScores, [], { coachingStyle: "spicy" });
    expect(spicy.summary).toBe("백업 속도 기록이 없어서 오늘은 봐준다.");
  });
});
