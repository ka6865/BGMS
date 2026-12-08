import { describe, expect, it } from "vitest";
import { aggregateMatches } from "@/lib/pubg-analysis/matchAggregate";
import { buildSummaryCardEvidenceForMatches, matchBenchmarkBand } from "@/lib/pubg-analysis/summaryCardInputs";

const match = (wins: number | null, losses: number | null) => ({
  gameMode: "squad",
  calculationVersion: 7,
  stats: { winPlace: 10, kills: 0, processedDamageDealt: 100 },
  ...(wins === null ? {} : { duelStats: { wins, losses, reversals: 0, reversalAttempts: 0 } }),
});

describe("최근 요약 1:1 승률은 경기별 승률 평균", () => {
  it("1:1이 있었던 경기의 승률만 평균하고 합산 승률과 따로 둔다", () => {
    // 1승 0패(100%), 1승 3패(25%), 0승 0패(교전 없음), 기록 없음
    const stats = aggregateMatches([match(1, 0), match(1, 3), match(0, 0), match(null, null)]);
    expect(stats.avgDuelMatchWinRate).toBeCloseTo(62.5);
    expect(stats.duelRateMatches).toBe(2);
    expect(stats.avgDuelWinRate).toBe(40);
  });

  it("비교 구간은 1:1이 있었던 경기마다 한 번씩 센다", () => {
    expect(matchBenchmarkBand(match(1, 3)).weights?.avg_duel_win_rate).toBe(1);
    expect(matchBenchmarkBand(match(0, 0)).weights?.avg_duel_win_rate).toBe(0);
  });

  it("카드 근거의 관측 경기 수는 1:1이 있었던 경기 수다", () => {
    const rows = buildSummaryCardEvidenceForMatches([match(1, 0), match(1, 3), match(0, 0)], null);
    expect(rows.find((row) => row.metricId === "duel_win_rate")).toMatchObject({ userValue: "62.5%", userMatchCount: 2, numerator: 2, denominator: 5 });
  });
});
