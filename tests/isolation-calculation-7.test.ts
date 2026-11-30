import { describe, expect, it } from "vitest";
import { aggregateMatches } from "@/lib/pubg-analysis/matchAggregate";
import { redefinedBenchmarkKeysForMatches } from "@/lib/pubg-analysis/aiSummaryCards";

const match = (calculationVersion: number, isolationData: Record<string, unknown>) => ({
  gameMode: "squad", calculationVersion,
  stats: { winPlace: 10, kills: 0, processedDamageDealt: 0 },
  tradeStats: { enemyTeamWipes: 0 }, teamImpact: { teamDamageShare: 25 },
  isolationData: { isCrossfire: false, ...isolationData },
});

describe("고립 지수 계산 7 집계", () => {
  it("교전·사망 고립은 계산 7 경기만 집계하고 경기 고립 지수는 모두 집계한다", () => {
    // 계산 6의 사망 고립은 경기 평균을 복사한 값이고 교전 고립은 명중 횟수로 가중됐다.
    const result = aggregateMatches([
      match(6, { isolationIndex: 1, combatIsolation: 9, deathIsolation: 1 }),
      match(7, { isolationIndex: 2, combatIsolation: 1, deathIsolation: 5 }),
    ]);
    expect(result.isolationCountFinal).toBe(2);
    expect(result.avgIsolationStr).toBe("1.5");
    expect(result.combatIsolationCountFinal).toBe(1);
    expect(result.deathIsolationCountFinal).toBe(1);
    expect(result.avgDeathIsolationStr).toBe("5.00");
  });

  it("비교 평균 게이트는 지표별 최소 계산 버전으로 키를 뗀다", () => {
    expect(redefinedBenchmarkKeysForMatches([{ calculationVersion: 7 }])).toEqual([]);
    // 계산 6만 있으면 고립 지수만 떼고 최소 아군 거리는 비교한다.
    expect(redefinedBenchmarkKeysForMatches([{ calculationVersion: 6 }, { calculationVersion: 7 }])).toEqual(["avgIsolationIndex"]);
    const withV5 = redefinedBenchmarkKeysForMatches([{ calculationVersion: 5 }]);
    expect(withV5).toContain("avgMinDist");
    expect(withV5).toContain("avgIsolationIndex");
  });
});
