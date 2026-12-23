'use server';
import { LATEST_SUPPORTED_CALCULATION_VERSION, RESULT_VERSION } from "@/lib/pubg-analysis/constants";

import { getPrivatePlayersList, matchesPrivatePlayer } from "@/lib/pubg/privatePlayers";
import { createClient } from '@supabase/supabase-js';
import {
  BENCHMARK_FILTER_VERSION,
  BENCHMARK_POPULATION_EVIDENCE_VERSION,
} from '@/lib/pubg-analysis/benchmarkLookup';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export type GameModeFilter = 'all' | 'squad' | 'duo' | 'solo';
export type MatchTypeFilter = 'all' | 'competitive' | 'official';
export type PerspectiveFilter = 'all' | 'fpp' | 'tpp';

export type RankingEntry = {
  rank: number;
  platform?: "steam" | "kakao";
  player_id: string;
  nickname: string;
  value: number;         // damage | kills | score
  secondary?: number;    // kills (for damage tab) | damage (for kills tab)
  game_mode: string;
  map_name: string;
  tier?: string;
  created_at?: string;
  match_count?: number;
};

// 지난주(한국시간 월~일) 기간. end는 다음 월요일 0시(미포함)이고, 화요일 09:00 KST 이후 확정된다.
export type RankingPeriod = { start: string; end: string; finalized: boolean };

export type RankingQueryResult = {
  data: RankingEntry[];
  hasError: boolean;
  generatedAt?: string;
  period?: RankingPeriod;
  /** 이번 주 결과를 예약 집계가 준비 중이다. 오류가 아니다. */
  pending?: boolean;
  cacheStatus?: 'hit' | 'miss';
  databaseMs?: number;
  aggregationMs?: number;
};

export type RankingApiEntry = Omit<RankingEntry, 'player_id' | 'game_mode' | 'map_name' | 'created_at' | 'match_count'> & {
  label: string;
  playerId: string;
  gameMode: string;
  mapName: string;
  createdAt?: string;
  matchCount?: number;
};

const MAP_NAME_KO: Record<string, string> = {
  Baltic_Main: '에란겔',
  Desert_Main: '미라마',
  Tiger_Main: '태이고',
  Kiki_Main: '데스턴',
  DihorOtok_Main: '비켄디',
  Neon_Main: '론도',
  Summerland_Main: '카라킨',
  Savage_Main: '사녹',
  Chimera_Main: '파라모',
  Heaven_Main: '헤이븐',
  Range_Main: '훈련장',
};

const GAME_MODE_KO: Record<string, string> = {
  squad: '스쿼드',
  'squad-fpp': '스쿼드 FPP',
  duo: '듀오',
  'duo-fpp': '듀오 FPP',
  solo: '솔로',
  'solo-fpp': '솔로 FPP',
};

function logRankingError(scope: string, error: unknown) {
  if (error) {
    console.error(`[RANKINGS] ${scope} query failed`, error);
  }
}

function getModes(filter: GameModeFilter, perspective: PerspectiveFilter): string[] {
  let modes: string[] = [];
  if (filter === 'all') {
    modes = ['solo', 'solo-fpp', 'duo', 'duo-fpp', 'squad', 'squad-fpp'];
  } else if (filter === 'squad') {
    modes = ['squad', 'squad-fpp'];
  } else if (filter === 'duo') {
    modes = ['duo', 'duo-fpp'];
  } else if (filter === 'solo') {
    modes = ['solo', 'solo-fpp'];
  }

  if (perspective === 'fpp') {
    return modes.filter(m => m.endsWith('-fpp'));
  } else if (perspective === 'tpp') {
    return modes.filter(m => !m.endsWith('-fpp'));
  }
  return modes;
}

/** The database selects each player's best match before applying TOP 30. */
async function readRanking(tab: 'damage' | 'kills' | 'tier', mode: GameModeFilter, perspective: PerspectiveFilter, matchType: MatchTypeFilter): Promise<RankingQueryResult> {
  const params = {
    p_tab: tab, p_modes: getModes(mode, perspective), p_match_type: matchType,
    p_calculation: LATEST_SUPPORTED_CALCULATION_VERSION, p_filter: BENCHMARK_FILTER_VERSION,
    p_population: BENCHMARK_POPULATION_EVIDENCE_VERSION, p_result: RESULT_VERSION,
  };
  try {
    const { data, error } = await supabase.rpc('get_pubg_rankings_cached', params).abortSignal(AbortSignal.timeout(10_000));
    if (error) await queueRankingRefresh(params);
    const period = Number.isFinite(Date.parse(data?.week_start)) && Number.isFinite(Date.parse(data?.week_end))
      ? { start: data.week_start, end: data.week_end, finalized: data.finalized === true } : undefined;
    if (!error && data?.pending === true) return { hasError: false, pending: true, period, data: [] };
    if (error || !Array.isArray(data?.entries) || !Number.isFinite(Date.parse(data.generated_at))) {
      throw error || new Error('Missing ranking response');
    }
    const names = new Map<string, string>();
    const ids = [...new Set<string>(data.entries.map((row: {account_id?:string}) => row.account_id).filter(Boolean))];
    if (ids.length) {
      const { data: players, error: lookupError } = await supabase.from("pubg_player_cache")
        .select("id,platform,nickname").in("id", ids);
      if (lookupError) throw lookupError;
      const privacy = await getPrivatePlayersList(supabase);
      for (const player of players ?? []) {
        if (!player.nickname) continue;
        const hidden = matchesPrivatePlayer(privacy, player.platform, player.nickname, player.id);
        names.set(player.platform + ":" + player.id, hidden ? "" : player.nickname);
      }
    }
    const entries = data.entries.flatMap((row: {platform:string;account_id?:string;player_id:string}) => {
      const nickname = names.get(row.platform + ":" + row.account_id) ?? row.player_id;
      return nickname ? [{...row, nickname}] : [];
    });
    return { hasError: false, generatedAt: data.generated_at, period, cacheStatus: data.cache_hit ? 'hit' : 'miss',
      databaseMs: data.database_ms, aggregationMs: data.aggregation_ms, data: entries.map((row: any, index: number) => ({
      rank: index + 1, platform: row.platform, player_id: row.nickname.toLowerCase(), nickname: row.nickname,
      value: Math.round(row.value), secondary: Math.round(row.secondary), tier: row.tier || undefined,
      game_mode: GAME_MODE_KO[row.game_mode] || row.game_mode,
      map_name: MAP_NAME_KO[row.map_name] || row.map_name || '', created_at: row.played_at,
      match_count: Number(row.match_count),
    })) };
  } catch (error) {
    logRankingError(tab, error);
    return { data: [], hasError: true };
  }
}

// 요청 집계가 시간 제한을 넘긴 조합은 예약 집계가 채우도록 등록한다. 등록 실패는 원래 오류 응답을 바꾸지 않는다.
async function queueRankingRefresh(params: Record<string, unknown>) {
  const { error } = await supabase.rpc('queue_pubg_ranking_refresh', params).abortSignal(AbortSignal.timeout(3_000));
  logRankingError('queue', error);
}

export async function getWeeklyTopDamage(mode: GameModeFilter = 'all', perspective: PerspectiveFilter = 'all', matchType: MatchTypeFilter = 'all'): Promise<RankingQueryResult> {
  return readRanking('damage', mode, perspective, matchType);
}
export async function getWeeklyTopKills(mode: GameModeFilter = 'all', perspective: PerspectiveFilter = 'all', matchType: MatchTypeFilter = 'all'): Promise<RankingQueryResult> {
  return readRanking('kills', mode, perspective, matchType);
}
export async function getTopTierRanking(mode: GameModeFilter = 'all', perspective: PerspectiveFilter = 'all', matchType: MatchTypeFilter = 'all'): Promise<RankingQueryResult> {
  return readRanking('tier', mode, perspective, matchType);
}
