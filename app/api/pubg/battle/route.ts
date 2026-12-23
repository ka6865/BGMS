import { playerHistory } from "@/lib/pubg/playerHistory.server";
import { ANALYSIS_CALCULATION_VERSION, isSupportedAnalysisCalculationVersion } from "@/lib/pubg-analysis/constants";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { estimateScopedTierFromRows } from "@/lib/pubg-analysis/tierAveraging";
import { normalizePlatform } from "@/lib/pubg-analysis/cacheIdentity";
import {
  BENCHMARK_FILTER_VERSION,
  BENCHMARK_POPULATION_EVIDENCE_VERSION,
} from "@/lib/pubg-analysis/benchmarkLookup";
import { blockPrivatePlayer } from "@/lib/pubg/privatePlayerGuard";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// 비교할 지표 목록
const METRICS = [
  { key: "damage",          label: "평균 딜량",       icon: "💥", unit: "",   higherIsBetter: true },
  { key: "kills",           label: "평균 킬",         icon: "🎯", unit: "킬", higherIsBetter: true },
  { key: "duel_win_rate",   label: "1:1 교전 승률",   icon: "⚔️", unit: "%",  higherIsBetter: true },
  { key: "initiative_rate", label: "선제 타격 성공률",   icon: "🚀", unit: "%",  higherIsBetter: true },
  { key: "reversal_rate",   label: "역전 성공률",     icon: "🔄", unit: "%",  higherIsBetter: true },
  { key: "counter_latency_ms", label: "반격 소요 시간",    icon: "⚡", unit: "s",  higherIsBetter: false },
  // 기절이 많은 팀일수록 커지는 횟수라 우열을 내지 않고 기록만 보여준다. 계산 8 이상 경기에만 있다.
  { key: "knock_response_credits", label: "경기당 기절 후 대응", icon: "🤝", unit: "회", higherIsBetter: true, recordOnly: true },
  { key: "solo_kill_rate",  label: "솔로 킬 비중",    icon: "🔥", unit: "%",  higherIsBetter: true },
  { key: "death_phase",     label: "평균 생존 페이즈", icon: "⏱️", unit: "ph", higherIsBetter: true },
] as const;

type MetricKey = typeof METRICS[number]["key"];

// 계산 8에서 팀 점수의 배점이 바뀌어, 양쪽이 같은 기준의 경기를 이만큼 가졌을 때만 등급을 비교한다.
const TIER_MIN_MATCHES = 5;
function tierRowsPair(rows1: any[], rows2: any[]): { rows1: any[]; rows2: any[]; basis: "current" | "previous" } | null {
  for (const basis of ["current", "previous"] as const) {
    const pick = (rows: any[]) => rows.filter((row) => isSupportedAnalysisCalculationVersion(row.calculation_version)
      && (row.calculation_version >= ANALYSIS_CALCULATION_VERSION) === (basis === "current"));
    const [picked1, picked2] = [pick(rows1), pick(rows2)];
    const count = Math.min(picked1.length, picked2.length);
    if (count >= TIER_MIN_MATCHES) return { rows1: picked1.slice(0, count), rows2: picked2.slice(0, count), basis };
  }
  return null;
}

function calcAvg(data: any[], key: MetricKey): number | null {
  const vals = data
    .map((d) => d[key === "counter_latency_ms" ? "eligible_first_reply_latency_ms" : key])
    .filter((v) => v !== null && v !== undefined && v !== -1 && !isNaN(Number(v)));
  if (vals.length === 0) return null;
  const avg = vals.reduce((a, b) => a + Number(b), 0) / vals.length;
  if (key === "counter_latency_ms") {
    return Number((avg / 1000).toFixed(2));
  }
  return Number(avg.toFixed(1));
}

const MAX_COMPARE_MATCHES = 20;
const VALID_BATTLE_PLATFORMS = new Set(["steam", "kakao"]);

type ResolvedBattlePlayer = {
  nickname: string;
  playerId: string;
  platform: string;
  accountId?: string;
};

// 사용자에게 그대로 보여줘도 되는 입력 오류만 이 클래스로 던진다.
class BattleInputError extends Error {
  readonly publicMessage: string;
  constructor(publicMessage: string) {
    super(publicMessage);
    this.publicMessage = publicMessage;
  }
}

async function resolveBattlePlayer(input: string, requestedPlatform?: string | null): Promise<ResolvedBattlePlayer> {
  const normalizedRequestedPlatform = requestedPlatform ? normalizePlatform(requestedPlatform) : "";
  const normalizedInput = normalizeName(input);

  if (normalizedRequestedPlatform) {
    if (!VALID_BATTLE_PLATFORMS.has(normalizedRequestedPlatform)) {
      throw new BattleInputError(`지원하지 않는 플랫폼입니다: ${requestedPlatform}`);
    }

    const { data } = await supabase
      .from("pubg_player_cache")
      .select("id, nickname, platform")
      .eq("lower_nickname", input.toLowerCase())
      .eq("platform", normalizedRequestedPlatform)
      .order("updated_at", { ascending: false })
      .limit(1);

    return {
      nickname: data?.[0]?.nickname || input,
      playerId: normalizedInput,
      platform: normalizedRequestedPlatform,
      accountId: typeof data?.[0]?.id === "string" ? data[0].id : undefined,
    };
  }

  const { data } = await supabase
    .from("pubg_player_cache")
    .select("id, nickname, platform")
    .eq("lower_nickname", input.toLowerCase())
    .order("updated_at", { ascending: false })
    .limit(8);

  const validRows = (data || []).filter((row: any) => VALID_BATTLE_PLATFORMS.has(normalizePlatform(row.platform)));
  const platforms = Array.from(new Set(validRows.map((row: any) => normalizePlatform(row.platform))));

  if (platforms.length === 1) {
    return {
      nickname: validRows[0]?.nickname || input,
      playerId: normalizedInput,
      platform: platforms[0],
      accountId: typeof validRows[0]?.id === "string" ? validRows[0].id : undefined,
    };
  }

  if (platforms.length > 1) {
    throw new BattleInputError(`'${input}' 닉네임은 여러 플랫폼에 존재합니다. 플랫폼을 선택해 주세요.`);
  }

  throw new BattleInputError(`'${input}' 플랫폼을 확인할 수 없습니다. 전적 검색에서 플랫폼을 먼저 선택해 주세요.`);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawNick1 = searchParams.get("nick1")?.trim() || "";
  const rawNick2 = searchParams.get("nick2")?.trim() || "";
  const matchType = searchParams.get("matchType") || "all";
  const platform1 = searchParams.get("platform1");
  const platform2 = searchParams.get("platform2");

  if (!rawNick1 || !rawNick2) {
    return NextResponse.json({ error: "두 닉네임이 필요합니다." }, { status: 400 });
  }

  let player1: ResolvedBattlePlayer;
  let player2: ResolvedBattlePlayer;

  try {
    [player1, player2] = await Promise.all([
      resolveBattlePlayer(rawNick1, platform1),
      resolveBattlePlayer(rawNick2, platform2)
    ]);
  } catch (error) {
    if (error instanceof BattleInputError) {
      return NextResponse.json({ error: error.publicMessage }, { status: 400 });
    }
    console.error("[battle] 플레이어 확인 실패:", error);
    return NextResponse.json({ error: "플레이어 정보를 확인하지 못했습니다." }, { status: 500 });
  }

  const privateResponses = await Promise.all([
    blockPrivatePlayer(player1.platform, player1.nickname, player1.accountId, player1.accountId ? undefined : { lookupUpstream: true }),
    blockPrivatePlayer(player2.platform, player2.nickname, player2.accountId, player2.accountId ? undefined : { lookupUpstream: true }),
  ]);
  const privateResponse = privateResponses.find((response) => response);
  if (privateResponse) return privateResponse;

  const nick1 = player1.playerId;
  const nick2 = player2.playerId;

  if (nick1 === nick2 && player1.platform === player2.platform) {
    return NextResponse.json({ error: "서로 다른 닉네임을 입력해 주세요." }, { status: 400 });
  }

  const SELECT_COLS = [
    "match_id", "player_id", "calculation_version", "damage", "kills", "initiative_rate", "reversal_rate", "eligible_first_reply_latency_ms", "knock_response_credits",
    "duel_win_rate", "solo_kill_rate", "death_phase", "tier", "score", "game_mode", "created_at", "platform",
  ].join(", ");

  const buildQuery = async (player: ResolvedBattlePlayer) => {
    const owner = await playerHistory(supabase, player.platform, player.playerId, "comparison", player.accountId);
    let q = supabase
      .from("global_benchmarks")
      .select(SELECT_COLS)
      .eq("platform", player.platform)
      .eq("filter_version", BENCHMARK_FILTER_VERSION)
      .eq("population_evidence_version", BENCHMARK_POPULATION_EVIDENCE_VERSION)
      .in("game_mode", ["solo", "solo-fpp", "duo", "duo-fpp", "squad", "squad-fpp"])
      .in("match_type", ["official", "competitive"])
      .order("created_at", { ascending: false })
      .limit(owner.names.size ? 200 : MAX_COMPARE_MATCHES);
    q = owner.aliases.length > 1 ? q.in("player_id", owner.aliases) : q.eq("player_id", player.playerId);

    if (matchType === "official") {
      q = q.eq("match_type", "official");
    } else if (matchType === "competitive") {
      q = q.eq("match_type", "competitive");
    }
    const result = await q;
    if (!owner.account || !result.data) return result;
    const rows = result.data as unknown as {match_id:string; player_id:string}[];
    return {...result, data: rows.filter(row => owner.names.get(row.match_id) === row.player_id).slice(0, MAX_COMPARE_MATCHES)};
  };

  const [r1, r2] = await Promise.all([
    buildQuery(player1),
    buildQuery(player2),
  ]);

  if (!r1.data?.length) {
    return NextResponse.json(
      { error: `'${rawNick1}' (${player1.platform}) 의 분석 데이터가 없습니다. 전적 분석을 먼저 실행해 주세요.` },
      { status: 404 }
    );
  }
  if (!r2.data?.length) {
    return NextResponse.json(
      { error: `'${rawNick2}' (${player2.platform}) 의 분석 데이터가 없습니다. 전적 분석을 먼저 실행해 주세요.` },
      { status: 404 }
    );
  }

  const availableRows1 = r1.data! as any[];
  const availableRows2 = r2.data! as any[];
  const comparisonMatchCount = Math.min(availableRows1.length, availableRows2.length, MAX_COMPARE_MATCHES);
  const rows1 = availableRows1.slice(0, comparisonMatchCount);
  const rows2 = availableRows2.slice(0, comparisonMatchCount);

  // 항목별 평균 계산: 두 플레이어 중 더 적은 분석 경기 수를 기준으로 동일 개수 비교
  // Keep official kills/damage available; compare tactical values only when
  // both complete comparison windows use the current calculation.
  const tacticalComparable = [...rows1, ...rows2].every(row => isSupportedAnalysisCalculationVersion(row.calculation_version));
  const avg1 = Object.fromEntries(METRICS.map((m) => [m.key, calcAvg(rows1, m.key)]));
  const avg2 = Object.fromEntries(METRICS.map((m) => [m.key, calcAvg(rows2, m.key)]));

  // 항목별 승/패 판정
  const comparisons = METRICS.map((m) => {
    const basicMetric = m.key === "damage" || m.key === "kills";
    const v1 = basicMetric || tacticalComparable ? avg1[m.key] as number | null : null;
    const v2 = basicMetric || tacticalComparable ? avg2[m.key] as number | null : null;
    
    let winner: "nick1" | "nick2" | "draw" = "draw";

    if (v1 === null || v2 === null || "recordOnly" in m) {
      winner = "draw";
    } else {
      // 지표별 변별력을 위한 임계값 조정 (무승부 방지)
      let threshold = 0.1; 
      if (m.key === "damage") threshold = 20;
      else if (m.key === "death_phase") threshold = 0.5;
      else if (m.key === "kills") threshold = 0.1;
      else if (m.key === "counter_latency_ms") threshold = 0.15;
      
      const diff = Math.abs(v1 - v2);
      winner = diff < threshold ? "draw" : m.higherIsBetter ? (v1 > v2 ? "nick1" : "nick2") : (v1 < v2 ? "nick1" : "nick2");
    }

    return { ...m, v1, v2, winner, comparable: !("recordOnly" in m) && v1 !== null && v2 !== null };
  });

  // 솔로와 팀은 배점이 달라 각자 경기가 많은 범위로 티어를 내고, 범위가 다르면 비교를 보류한다.
  const tierRows = tacticalComparable ? tierRowsPair(availableRows1, availableRows2) : null;
  const scopedTier1 = tierRows ? estimateScopedTierFromRows(tierRows.rows1) : null;
  const scopedTier2 = tierRows ? estimateScopedTierFromRows(tierRows.rows2) : null;
  const tierScopeMismatch = Boolean(scopedTier1?.scope && scopedTier2?.scope && scopedTier1.scope !== scopedTier2.scope);
  const tier1 = tierScopeMismatch ? null : scopedTier1?.tier ?? null;
  const tier2 = tierScopeMismatch ? null : scopedTier2?.tier ?? null;

  const score = {
    nick1: comparisons.filter((c) => c.winner === "nick1").length,
    nick2: comparisons.filter((c) => c.winner === "nick2").length,
    draw:  comparisons.filter((c) => c.comparable && c.winner === "draw").length,
  };

  const overallWinner =
    score.nick1 > score.nick2 ? player1.nickname :
    score.nick2 > score.nick1 ? player2.nickname : "draw";

  return NextResponse.json({
    nick1: player1.nickname,
    nick2: player2.nickname,
    platform1: player1.platform,
    platform2: player2.platform,
    tier1, tier2,
    tierScope1: scopedTier1?.scope ?? null,
    tierScope2: scopedTier2?.scope ?? null,
    tierMatchCount1: scopedTier1?.matchCount ?? 0,
    tierMatchCount2: scopedTier2?.matchCount ?? 0,
    tierScopeMismatch,
    tierBasis: tierRows?.basis ?? null,
    matchCount1: rows1.length,
    matchCount2: rows2.length,
    availableMatchCount1: availableRows1.length,
    availableMatchCount2: availableRows2.length,
    comparisonMatchCount,
    comparisons,
    tacticalComparable,
    withheldCount: comparisons.filter(c => !c.comparable && !("recordOnly" in c)).length,
    score,
    overallWinner,
  });
}
