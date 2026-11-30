// 최근 요약 토론 주제 선택 재생(읽기 전용). 운영 요약 캐시 행의 사용자 경기를 다시 읽어 같은 입력에
// 이전 선택(selectSummaryDebateTopics, 이전 형식·v41 선택)과 근거 기반 선택(selectSummaryCardTopics, v42)을 적용해 분포를 비교한다.
//
// 입력 계약
// - player_ai_summary_cache에서 --since ~ --until(updated_at) 행을 읽는다. 기본은 최근 2일이다.
// - 각 행의 사용자 처리 경기(processed_match_telemetry, created_at <= 요약 updated_at)를 최신순으로 최대 40개 읽고,
//   route와 같은 canonical 검사(hasCurrentResultVersion·hasCompatiblePopulationEvidence)와 선택기
//   (isAiSummaryEligibleMatch → selectRecentMatches 10 → selectBestMatches 5)를 쓴다.
// - route는 검사에 걸린 행을 원본에서 다시 만들어 쓸 수 있지만 재생은 그럴 수 없다. 걸린 행이 최근 선택 구간 안에 있으면
//   그 요약은 운영과 다를 수 있으므로 rehydrationRisk로 따로 세고 분포 통계에서 뺀다.
// - 카드 경기는 route와 같은 groupSummaryMatchesByMode(계열 먼저) → summaryBenchContext(세부 모드·유형)로 정한다.
// - 이전 선택(v41)은 route처럼 정수로 반올림한 복수율(calculateBoundedRate)을 쓴다.
// - reproducible은 같은 근거로 새 선택을 두 번 돌린 결정성 수치이며 운영 일치를 뜻하지 않는다.
// - 비교 기준은 route와 같은 fetchMatchBandBenchmarkStats(경기별 구간)이고, 카드 근거는 buildSummaryCardEvidenceForMatches다.
// 쓰기·외부 AI 호출은 없다. 사용: npm run ai:replay:summary-topics -- --since 2026-11-28T23:21:00Z [--verbose]
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "node:path";
import { buildSummaryCards, CALCULATION_5_BENCHMARK_KEYS, CALCULATION_6_BENCHMARK_KEYS, countPriorCalculationMatches, countPriorPositionCalculationMatches, selectSummaryCardTopics, summaryCardDebatePlan } from "../lib/pubg-analysis/aiSummaryCards";
import { selectSummaryDebateTopics } from "../lib/pubg-analysis/aiSummaryTopics";
import { adaptObservedBenchmark } from "../lib/pubg-analysis/benchmarkAdapter";
import { fetchMatchBandBenchmarkStats } from "../lib/pubg-analysis/benchmarkLookup";
import { aggregateMatches, isCompetitiveMatch, normalizedMatchMode } from "../lib/pubg-analysis/matchAggregate";
import { isAiSummaryEligibleMatch } from "../lib/pubg-analysis/matchEligibility";
import { selectBestMatches, selectRecentMatches } from "../lib/pubg-analysis/recentMatchSelection";
import { buildSummaryCardEvidenceForMatches, calculateBoundedRate, groupSummaryMatchesByMode, hasCompatiblePopulationEvidence, hasCurrentResultVersion, matchBenchmarkBand, summaryBenchContext } from "../lib/pubg-analysis/summaryCardInputs";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config();

const arg = (name: string) => { const index = process.argv.indexOf(`--${name}`); return index >= 0 ? process.argv[index + 1] : undefined; };
const since = arg("since") ?? new Date(Date.now() - 2 * 86_400_000).toISOString();
const until = arg("until") ?? new Date().toISOString();
const verbose = process.argv.includes("--verbose");

function withoutRedefined(bench: any, matches: readonly unknown[]) {
  const keys = [...(countPriorCalculationMatches(matches) > 0 ? CALCULATION_5_BENCHMARK_KEYS : []), ...(countPriorPositionCalculationMatches(matches) > 0 ? CALCULATION_6_BENCHMARK_KEYS : [])];
  if (!bench || keys.length === 0) return bench;
  const gated: any = { ...bench };
  for (const key of keys) delete gated[key];
  for (const field of ["metricSampleCounts", "rawMetricValues"]) if (gated[field]) { gated[field] = { ...gated[field] }; for (const key of keys) delete gated[field][key]; }
  return gated;
}

async function main() {
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: summaries, error } = await supabase.from("player_ai_summary_cache").select("player_id,platform,updated_at").gte("updated_at", since).lt("updated_at", until);
  if (error) throw error;
  const count = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };
  const result = { since, until, summaries: 0, legacy: {} as Record<string, number>, evidence: {} as Record<string, number>, legacyWinners: {} as Record<string, number>, evidenceWinners: {} as Record<string, number>, legacyCombos: new Set<string>(), evidenceCombos: new Set<string>(), changed: 0, reproducible: 0, unavailableCards: 0, rehydrationRisk: 0 };
  for (const summary of summaries ?? []) {
    const { data: rows, error: rowError } = await supabase.from("processed_match_telemetry").select("match_id,data,created_at")
      .eq("player_id", summary.player_id).eq("platform", summary.platform).lte("created_at", summary.updated_at).order("created_at", { ascending: false }).limit(40);
    if (rowError) throw rowError;
    const loaded = (rows ?? []).map((row: any, index: number) => ({ id: row.match_id, createdAt: row.data?.fullResult?.createdAt ?? row.created_at, sourceIndex: index, value: row.data?.fullResult }))
      .filter((candidate) => candidate.value && isAiSummaryEligibleMatch(candidate.value));
    const isCanonical = (value: any) => hasCurrentResultVersion(value) && hasCompatiblePopulationEvidence(value);
    const candidates = loaded.filter((candidate) => isCanonical(candidate.value));
    const selected = selectRecentMatches(candidates as any, { limit: 10 }).selected;
    const best = selectBestMatches(selected).map(({ value }: any) => value);
    if (best.length === 0) continue;
    // 검사에 걸린 행이 최근 10경기 구간(가장 오래된 선택 경기 이후)에 있으면 route는 그 행을 다시 만들어 넣었을 수 있다.
    const oldestSelected = Math.min(...selected.map((candidate: any) => Date.parse(candidate.createdAt) || 0));
    if (loaded.some((candidate) => !isCanonical(candidate.value) && (selected.length < 10 || (Date.parse(candidate.createdAt) || 0) >= oldestSelected))) {
      result.rehydrationRisk++;
      continue;
    }
    const { groups, mainModeName } = groupSummaryMatchesByMode(best);
    const mainModeMatches = groups[mainModeName];
    const { gameMode, matchType } = summaryBenchContext(mainModeMatches, mainModeName);
    const inContext = (match: any) => normalizedMatchMode(match) === gameMode && (isCompetitiveMatch(match) ? "competitive" : "official") === matchType;
    const contextMatches = mainModeMatches.filter(inContext);
    const cardMatches = contextMatches.length > 0 ? contextMatches : mainModeMatches;
    const raw = await fetchMatchBandBenchmarkStats(supabase, { gameMode, matchType, matches: contextMatches.map(matchBenchmarkBand) });
    const benchmark = contextMatches.length > 0 ? adaptObservedBenchmark(raw) : null;
    const stats = aggregateMatches(cardMatches);
    const evidence = buildSummaryCardEvidenceForMatches(cardMatches, benchmark, stats);
    const legacyTopics = selectSummaryDebateTopics(stats, withoutRedefined(benchmark, cardMatches), {
      userTradeRate: calculateBoundedRate(stats.totalTradeKills, stats.totalTeammateKnocks),
    });
    const evidenceTopics = selectSummaryCardTopics(evidence, cardMatches.length);
    const context = { contextId: "replay", gameMode, matchType, tier: raw?.tier ?? null, userMatchCount: cardMatches.length, benchmarkSampleCount: benchmark?.sampleCount ?? null, filterVersion: 8, populationVersion: 1 };
    result.summaries++;
    if (JSON.stringify(selectSummaryCardTopics(evidence, cardMatches.length)) === JSON.stringify(evidenceTopics)) result.reproducible++;
    if (JSON.stringify(legacyTopics) !== JSON.stringify(evidenceTopics)) result.changed++;
    result.legacyCombos.add([...legacyTopics].sort().join("+"));
    result.evidenceCombos.add([...evidenceTopics].sort().join("+"));
    for (const [topics, tally, winners] of [[legacyTopics, result.legacy, result.legacyWinners], [evidenceTopics, result.evidence, result.evidenceWinners]] as const) {
      buildSummaryCards({ topics, evidence, context }).forEach((card) => {
        count(tally, card.topic);
        count(winners, card.dataStatus === "comparable" ? summaryCardDebatePlan(card).serverWinner ?? "none" : card.dataStatus);
        if (tally === result.evidence && card.dataStatus === "unavailable") result.unavailableCards++;
      });
    }
    if (verbose) console.log(`${legacyTopics.join(",")} -> ${evidenceTopics.join(",")}`);
  }
  console.log(JSON.stringify({ ...result, legacyCombos: result.legacyCombos.size, evidenceCombos: result.evidenceCombos.size }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
