import { buildSummaryCardEvidence } from "@/lib/pubg-analysis/aiSummaryCardEvidence";
import { describe, expect, it, vi } from "vitest";
import {
  BENCHMARK_FILTER_VERSION, BENCHMARK_POPULATION_EVIDENCE_VERSION,
  combineMatchBandBenchmarkRows, fetchMatchBandBenchmarkStats,
} from "@/lib/pubg-analysis/benchmarkLookup";
import { adaptObservedBenchmark } from "@/lib/pubg-analysis/benchmarkAdapter";

const row = (tier: string, matchCount: number, avgDamage: number, extra: Record<string, unknown> = {}) => ({
  tier, game_mode: "squad", match_type: "official", calculation_version: 6,
  filter_version: BENCHMARK_FILTER_VERSION, population_evidence_version: BENCHMARK_POPULATION_EVIDENCE_VERSION,
  match_count: matchCount, avg_damage: avgDamage, avg_damage_count: matchCount, ...extra,
});
const band = (r: any, weights: Record<string, number> = {}) => ({ row: r, weights });

describe("경기별 점수 구간 비교 평균", () => {
  it("연속형 지표는 경기 수로 가중하고 표본은 계열마다 한 번만 센다", () => {
    // 운영 사례: 잘한 2판(B+)과 일찍 끝난 3판(C)이 섞이면 평균 점수 구간은 C가 되어 C 평균(42)과 비교됐다.
    const bPlus = row("B+", 272, 371);
    const c = row("C", 190, 42);
    const combined = combineMatchBandBenchmarkRows([band(bPlus), band(bPlus), band(c), band(c), band(c)]);
    expect(combined.avg_damage).toBeCloseTo((371 * 2 + 42 * 3) / 5);
    expect(combined.avg_damage_count).toBe(462);
    expect(combined.tier).toBe("B+/C");
    expect(adaptObservedBenchmark(combined)?.avgDamage).toBe(174);
  });

  it("비율 지표는 기회 수로 가중하고, 기회가 없는 구간은 그 지표에 끼지 않는다", () => {
    // A에서만 교전 10회, C에서는 0회면 비교 승률은 A 승률이어야 한다.
    const a = row("A", 185, 640, { avg_duel_win_rate: 82.8, avg_duel_win_rate_count: 185 });
    const c = row("C", 190, 42, { avg_duel_win_rate: null, avg_duel_win_rate_count: 0 });
    const combined = combineMatchBandBenchmarkRows([
      band(a, { avg_duel_win_rate: 10 }),
      band(c, { avg_duel_win_rate: 0 }),
    ]);
    expect(combined.avg_duel_win_rate).toBeCloseTo(82.8);
    expect(combined.avg_duel_win_rate_count).toBe(185);
    expect(combined.avg_damage).toBeCloseTo((640 + 42) / 2);
  });

  it("기회가 있는 구간에 지표가 없으면 그 지표만 비교하지 않는다", () => {
    const b = row("B", 255, 246, { avg_trade_latency_ms: 13000, avg_trade_latency_ms_count: 42 });
    const c = row("C", 190, 42, { avg_trade_latency_ms: null, avg_trade_latency_ms_count: 0 });
    const combined = combineMatchBandBenchmarkRows([band(b, { avg_trade_latency_ms: 1 }), band(c, { avg_trade_latency_ms: 1 })]);
    expect(combined.avg_damage).toBe(144);
    expect(combined.avg_trade_latency_ms).toBeUndefined();
    expect(adaptObservedBenchmark(combined)?.avgTradeLatency).toBeUndefined();
  });

  it("정확 구간 행과 계열 폴백 행이 겹치면 표본을 더하지 않고 큰 쪽만 센다", () => {
    const exact = row("B+", 10, 371);
    const family = row("B", 25, 250);
    const combined = combineMatchBandBenchmarkRows([band(exact), band(family)]);
    expect(combined.avg_damage_count).toBe(25);
    expect(combined.match_count).toBe(25);
  });

  it("구간 하나는 원래 행을 그대로 쓰고, 기준이 없는 구간이 있으면 비교하지 않는다", () => {
    const single = row("B", 255, 246);
    expect(combineMatchBandBenchmarkRows([band(single), band(single)])).toBe(single);
    expect(combineMatchBandBenchmarkRows([band(single), band(null)])).toBeNull();
    expect(combineMatchBandBenchmarkRows([band(single), band(row("D+", 1, 18))])).toBeNull();
  });

  const supabaseWith = (byTier: Record<string, any>) => ({ from: vi.fn(() => {
    // 구간 조회가 병렬이라 호출마다 새 쿼리 객체를 만든다.
    let tier = "";
    let family: string[] = [];
    let calculation = 0;
    const query: any = {
      select: vi.fn(() => query),
      eq: vi.fn((column: string, value: any) => {
        if (column === "tier") tier = value;
        if (column === "calculation_version") calculation = value;
        return query;
      }),
      in: vi.fn((_: string, tiers: string[]) => { family = tiers; return query; }),
      maybeSingle: vi.fn(async () => ({ data: calculation === 6 ? byTier[tier] ?? null : null, error: null })),
      limit: vi.fn(async () => ({ data: calculation === 6 ? family.map(t => byTier[t]).filter(Boolean) : [], error: null })),
    };
    return query;
  }) });

  it("요약의 점수대가 하나여도 기회가 없는 지표는 제외한다", async () => {
    const result = await fetchMatchBandBenchmarkStats(supabaseWith({ A: row("A", 40, 500, { avg_duel_win_rate: 70, avg_duel_win_rate_count: 40 }) }),
      { gameMode: "squad", perMetric: true, matches: [{ tier: "A", weights: { avg_duel_win_rate: 0 } }] });
    expect(result.avg_duel_win_rate).toBeUndefined();
    expect(result.avg_damage_count).toBe(40);
  });

  it("화력은 정확한 등급을 쓰고 백업 시간만 계열로 확대한다", async () => {
    const rows = {
      S: row("S", 39, 912.359),
      "B+": row("B+", 161, 346.565, { avg_trade_latency_ms: 14000, avg_trade_latency_ms_count: 14 }),
      B: row("B", 176, 226.21, { avg_trade_latency_ms: 11000, avg_trade_latency_ms_count: 11 }),
      "B-": row("B-", 196, 172, { avg_trade_latency_ms: 7000, avg_trade_latency_ms_count: 7 }),
      "C+": row("C+", 199, 105.116),
    };
    const matches = ["S", "B+", "B", "C+", "C+"].map(tier => ({ tier, weights: { avg_trade_latency_ms: tier.startsWith("B") ? 1 : 0 } }));
    const result = await fetchMatchBandBenchmarkStats(supabaseWith(rows), { gameMode: "squad", perMetric: true, matches });
    expect(result.avg_damage).toBeCloseTo(339.07);
    expect(result.avg_damage_count).toBe(575);
    expect(result.avg_trade_latency_ms_count).toBe(32);
    expect(adaptObservedBenchmark(result)?.metricTiers).toMatchObject({ avgDamage: "S/B+/B/C+", avgTradeLatency: "B 계열" });
  });

  it("정확 구간 30건과 계열에 겹치는 표본을 한 번만 세고 계열도 부족하면 보류한다", async () => {
    const matches = [{ tier: "B+" }, { tier: "B" }];
    const read = (n: number) => fetchMatchBandBenchmarkStats(supabaseWith({
      "B+": row("B+", 10, 400), B: row("B", n, 200),
    }), { gameMode: "squad", matches, perMetric: true });
    expect(await read(30)).toMatchObject({ avg_damage: 225, avg_damage_count: 40, metricTiers: { avgDamage: "B 계열/B" } });
    const held = await read(19);
    expect(held.avg_damage).toBeUndefined();
    const evidence = buildSummaryCardEvidence({ mLen: 5, avgDamage: 296 }, adaptObservedBenchmark(held));
    expect(evidence.find(row => row.metricId === "damage_average")?.unavailableReason).toContain("B 계열의 비교 표본이 30경기 미만");
  });

  it("D 구간은 모집단이 없을 때만 C-로 대신한다", async () => {
    const options = { gameMode: "squad", matchType: "official", matches: [{ tier: "A" }, { tier: "D-" }, { tier: "A" }] };
    const fallback = await fetchMatchBandBenchmarkStats(supabaseWith({ "A": row("A", 185, 640), "C-": row("C-", 61, 39) }), options);
    expect(fallback.avg_damage).toBeCloseTo((640 * 2 + 39) / 3);
    expect(fallback.tier).toBe("A/C-");
    expect(await fetchMatchBandBenchmarkStats(supabaseWith({ A: row("A", 185, 640), "C-": row("C-", 61, 39) }),
      { ...options, perMetric: true })).toBeNull();
    const direct = await fetchMatchBandBenchmarkStats(supabaseWith({ "A": row("A", 185, 640), "D-": row("D-", 40, 5), "C-": row("C-", 61, 39) }), options);
    expect(direct.avg_damage).toBeCloseTo((640 * 2 + 5) / 3);
    expect(direct.tier).toBe("A/D-");
  });
});
