import { describe, expect, it, vi } from "vitest";
import { BENCHMARK_FILTER_VERSION, BENCHMARK_POPULATION_EVIDENCE_VERSION, combineMatchBandBenchmarkRows, fetchMatchBandBenchmarkStats } from "@/lib/pubg-analysis/benchmarkLookup";
import { adaptObservedBenchmark } from "@/lib/pubg-analysis/benchmarkAdapter";

const row = (tier: string, matchCount: number, avgDamage: number, extra: Record<string, unknown> = {}) => ({
  tier, game_mode: "squad", match_type: "official", calculation_version: 6, filter_version: BENCHMARK_FILTER_VERSION, population_evidence_version: BENCHMARK_POPULATION_EVIDENCE_VERSION,
  match_count: matchCount, avg_damage: avgDamage, avg_damage_count: matchCount, ...extra,
});

describe("경기별 점수 구간 비교 평균", () => {
  it("구간별 평균을 사용자 경기 수로 가중하고 표본은 구간마다 한 번만 더한다", () => {
    // 운영 사례: 잘한 2판(B+)과 일찍 끝난 3판(C)이 섞이면 평균 점수 구간은 C가 되어 C 평균(42)과 비교됐다.
    const combined = combineMatchBandBenchmarkRows([
      { row: row("B+", 272, 371), matches: 2 },
      { row: row("C", 190, 42), matches: 3 },
    ]);
    expect(combined.avg_damage).toBeCloseTo((371 * 2 + 42 * 3) / 5);
    expect(combined.avg_damage_count).toBe(462);
    expect(combined.match_count).toBe(462);
    expect(combined.tier).toBe("B+/C");
    expect(adaptObservedBenchmark(combined)?.avgDamage).toBe(174);
  });

  it("한 구간이라도 지표나 표본이 없으면 그 지표만 비교하지 않는다", () => {
    const combined = combineMatchBandBenchmarkRows([
      { row: row("B", 255, 246, { avg_trade_latency_ms: 13000, avg_trade_latency_ms_count: 42 }), matches: 1 },
      { row: row("C", 190, 42, { avg_trade_latency_ms: null, avg_trade_latency_ms_count: 0 }), matches: 1 },
    ]);
    expect(combined.avg_damage).toBe(144);
    expect(combined.avg_trade_latency_ms).toBeUndefined();
    expect(adaptObservedBenchmark(combined)?.avgTradeLatency).toBeUndefined();
  });

  it("구간 하나는 원래 행을 그대로 쓰고, 기준이 없는 구간이 있으면 비교하지 않는다", () => {
    const single = row("B", 255, 246);
    expect(combineMatchBandBenchmarkRows([{ row: single, matches: 5 }])).toBe(single);
    expect(combineMatchBandBenchmarkRows([{ row: single, matches: 4 }, { row: null, matches: 1 }])).toBeNull();
    expect(combineMatchBandBenchmarkRows([{ row: single, matches: 4 }, { row: row("D+", 1, 18), matches: 1 }])).toBeNull();
  });

  it("경기 구간마다 기준을 조회해 경기 수로 합친다", async () => {
    const byTier: Record<string, any> = { "A": row("A", 185, 640), "C-": row("C-", 61, 39) };
    // 구간 조회가 병렬이라 호출마다 새 쿼리 객체를 만든다.
    const supabase = { from: vi.fn(() => {
      let tier = "";
      let calculation = 0;
      const query: any = {
        select: vi.fn(() => query),
        eq: vi.fn((column: string, value: any) => {
          if (column === "tier") tier = value;
          if (column === "calculation_version") calculation = value;
          return query;
        }),
        in: vi.fn(() => query),
        maybeSingle: vi.fn(async () => ({ data: calculation === 6 ? byTier[tier] ?? null : null, error: null })),
        limit: vi.fn(async () => ({ data: [], error: null })),
      };
      return query;
    }) };
    const combined = await fetchMatchBandBenchmarkStats(supabase, {
      gameMode: "squad", matchType: "official", matchTiers: ["A", "D-", "C-", "A", "D+"],
    });
    // D 구간 판은 모집단이 비어 있어 C- 구간과 비교한다.
    expect(combined.avg_damage).toBeCloseTo((640 * 2 + 39 * 3) / 5);
    expect(combined.match_count).toBe(246);
  });
});
