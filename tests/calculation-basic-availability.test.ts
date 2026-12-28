import { ANALYSIS_CALCULATION_VERSION, LATEST_SUPPORTED_CALCULATION_VERSION } from '../lib/pubg-analysis/constants';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { buildCalculationPendingMatch } from '@/lib/pubg-analysis/calculationAvailability';

const { rows, filters, rankingCalls, rankingEntries } = vi.hoisted(() => ({
  rows: [] as any[], filters: [] as [string, unknown][], rankingCalls: [] as any[],
  rankingEntries: {} as Record<string, any[]>,
}));
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn}));
vi.mock('@/lib/pubg/privatePlayers', () => ({ isPlayerPrivate: vi.fn().mockResolvedValue(false) }));
vi.mock('@/lib/pubg/privatePlayerIdentity', () => ({ resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({
  // 구계산 기록의 티어 제외는 SQL(get_pubg_rankings)이 담당하며 calculation-coexistence-scenarios.sql에서 검증한다.
  // 여기서는 RPC가 돌려준 행을 action이 그대로 매핑하는지만 확인한다.
  rpc: (_name: string, args: any) => {
    rankingCalls.push(args);
    return { abortSignal: () => Promise.resolve({ data: {
      entries: rankingEntries[args.p_tab] ?? [],
      generated_at: new Date().toISOString(), cache_hit: false, database_ms: 1,
    }, error: null }) };
  },
  from: (table: string) => {
    const predicates: ((row: any) => boolean)[] = [];
    const chain: any = {
      select: () => chain,
      eq: (key: string, value: unknown) => { filters.push([key, value]); predicates.push(row => row[key] === value); return chain; },
      in: (key: string, values: unknown[]) => { predicates.push(row => values.includes(row[key])); return chain; },
      gte: () => chain, order: () => chain, limit: () => chain,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      then: (resolve: (value: unknown) => unknown) => resolve({
        data: table === 'global_benchmarks' ? rows.filter(row => predicates.every(test => test(row))) : [], error: null,
      }),
    };
    return chain;
  },
}) }));

const row = (player: string, calculation: number | null) => ({
  player_id: player, platform: 'steam', calculation_version: calculation,
  filter_version: 8, population_evidence_version: 1, match_type: 'competitive', game_mode: 'squad',
  damage: 400, kills: 3, tier: 'S', score: 99, trade_rate: 100, counter_latency_ms: 0, eligible_first_reply_latency_ms: 0,
  created_at: new Date().toISOString(), map_name: 'Baltic_Main',
});

beforeEach(() => {
  rows.length = 0; filters.length = 0; rankingCalls.length = 0;
  for (const tab of Object.keys(rankingEntries)) delete rankingEntries[tab];
});

describe('calculation rollout preserves official basic records', () => {
  it('does not copy processed damage, grades, prose or nested calculated fields', () => {
    const original = { matchId: 'match', stats: { name: 'Player', playerId: 'account.private', kills: 0, damageDealt: 45.5, processedDamageDealt: 999, winPlace: 2 },
      team: [{name: 'Friend', kills: 2, grade: 'S'}], benchmark: {score: 99}, analysis: 'old', v: 73, calculationVersion: 1 };
    const result = buildCalculationPendingMatch(original);
    expect(result.stats).toMatchObject({kills: 0, damageDealt: 45.5, assists: null});
    expect(result.stats).not.toHaveProperty('processedDamageDealt');
    expect(result.stats).not.toHaveProperty('playerId');
    expect(result.team[0]).not.toHaveProperty('grade');
    for (const key of ['benchmark', 'analysis', 'v', 'calculationVersion']) expect(result).not.toHaveProperty(key);
    expect(original.stats.processedDamageDealt).toBe(999);
  });

  it('maps ungraded official damage and kill entries without inventing a grade', async () => {
    const entry = (value: number, secondary: number) => ({
      platform: 'steam', player_id: 'player', account_id: null, value, secondary, tier: null,
      game_mode: 'squad', map_name: 'Baltic_Main', played_at: new Date().toISOString(), match_count: 1,
    });
    rankingEntries.damage = [entry(400, 3)];
    rankingEntries.kills = [entry(3, 400)];
    rankingEntries.tier = [];
    const { getWeeklyTopDamage, getWeeklyTopKills, getTopTierRanking } = await import('@/actions/rankings');
    expect((await getWeeklyTopDamage()).data[0]).toMatchObject({value: 400, secondary: 3, tier: undefined});
    expect((await getWeeklyTopKills()).data[0]).toMatchObject({value: 3, secondary: 400, tier: undefined});
    expect((await getTopTierRanking()).data).toEqual([]);
    expect(rankingCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ p_tab: 'damage', p_calculation: LATEST_SUPPORTED_CALCULATION_VERSION }),
      expect.objectContaining({ p_tab: 'kills', p_calculation: LATEST_SUPPORTED_CALCULATION_VERSION }),
      expect.objectContaining({ p_tab: 'tier', p_calculation: LATEST_SUPPORTED_CALCULATION_VERSION }),
    ]));
  });

  it('compares basic records while unmeasured tactical results never become zero or draws', async () => {
    rows.push(row('one', null), {...row('two', ANALYSIS_CALCULATION_VERSION), kills: 1});
    const { GET } = await import('@/app/api/pubg/battle/route');
    const response = await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({tier1: null, tier2: null, tacticalComparable: false, withheldCount: 6, score: {nick1: 1, nick2: 0, draw: 1}});
    expect(data.comparisons.find((metric: any) => metric.key === 'knock_response_credits')).toMatchObject({v1: null, v2: null, comparable: false, recordOnly: true});
    expect(data.comparisons.find((metric: any) => metric.key === 'kills')).toMatchObject({v1: 3, v2: 1, comparable: true});
  });

  it('솔로 경기를 섞지 않고 각자 경기가 많은 범위로 티어를 낸다', async () => {
    const scored = (player: string, mode: string, score: number) => ({ ...row(player, ANALYSIS_CALCULATION_VERSION), game_mode: mode, score, tier: null });
    rows.push(
      ...[50, 50, 50].map(score => scored('one', 'squad', score)), scored('one', 'solo', 95), scored('one', 'solo', 95),
      ...[50, 50, 50, 50, 50].map(score => scored('two', 'squad-fpp', score)),
    );
    const { GET } = await import('@/app/api/pubg/battle/route');
    const data = await (await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'))).json();
    expect(data).toMatchObject({ tier1: 'B', tier2: 'B', tierScope1: 'team', tierScope2: 'team', tierMatchCount1: 3, tierMatchCount2: 5, tierScopeMismatch: false });
  });

  it('한 명은 솔로, 한 명은 팀 위주면 티어 비교를 보류한다', async () => {
    const scored = (player: string, mode: string, score: number) => ({ ...row(player, ANALYSIS_CALCULATION_VERSION), game_mode: mode, score, tier: null });
    rows.push(
      ...[90, 90, 90].map(score => scored('one', 'solo-fpp', score)), scored('one', 'squad', 40), scored('one', 'squad', 40),
      ...[40, 40, 40, 40, 40].map(score => scored('two', 'squad', score)),
    );
    const { GET } = await import('@/app/api/pubg/battle/route');
    const data = await (await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'))).json();
    expect(data).toMatchObject({ tier1: null, tier2: null, tierScope1: 'solo', tierScope2: 'team', tierScopeMismatch: true });
  });

  it('기절 후 대응은 기록만 보이고 승패·보류 수에 넣지 않는다', async () => {
    rows.push({ ...row('one', ANALYSIS_CALCULATION_VERSION), knock_response_credits: 3 }, { ...row('two', ANALYSIS_CALCULATION_VERSION), knock_response_credits: 1 });
    const { GET } = await import('@/app/api/pubg/battle/route');
    const data = await (await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'))).json();
    expect(data.comparisons.find((metric: any) => metric.key === 'knock_response_credits')).toMatchObject({ v1: 3, v2: 1, winner: 'draw', recordOnly: true, comparable: false });
    expect(data.comparisons.map((metric: any) => metric.key)).not.toEqual(expect.arrayContaining(['revive_rate']));
    expect(data.score.nick1).toBe(0);
  });

  it('점수 기준이 바뀌기 전후 경기를 섞어 티어를 내지 않는다', async () => {
    const scored = (player: string, calculation: number, count: number) => Array.from({ length: count }, () => ({ ...row(player, calculation), score: 50, tier: null }));
    const { GET } = await import('@/app/api/pubg/battle/route');
    const battle = async () => (await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'))).json();
    const previous = ANALYSIS_CALCULATION_VERSION - 1;
    rows.push(...scored('one', ANALYSIS_CALCULATION_VERSION, 5), ...scored('one', previous, 2), ...scored('two', ANALYSIS_CALCULATION_VERSION, 5));
    expect(await battle()).toMatchObject({ tierBasis: 'current', tier1: 'B', tier2: 'B', tierMatchCount1: 5 });
    // 한쪽만 새 기준 경기가 충분하면 둘 다 이전 기준으로 맞추고, 그것도 모자라면 보류한다.
    rows.length = 0;
    rows.push(...scored('one', ANALYSIS_CALCULATION_VERSION, 3), ...scored('one', previous, 5), ...scored('two', previous, 5));
    expect(await battle()).toMatchObject({ tierBasis: 'previous', tierMatchCount1: 5, tierMatchCount2: 5 });
    rows.length = 0;
    rows.push(...scored('one', ANALYSIS_CALCULATION_VERSION, 5), ...scored('two', previous, 5));
    expect(await battle()).toMatchObject({ tierBasis: null, tier1: null, tier2: null });
  });

  it.each([null, 903])('compares qualified reply %s instead of raw latency', async (qualified) => {
    rows.push({...row('one', ANALYSIS_CALCULATION_VERSION), counter_latency_ms: 3, eligible_first_reply_latency_ms: qualified},
      {...row('two', ANALYSIS_CALCULATION_VERSION), counter_latency_ms: 3, eligible_first_reply_latency_ms: qualified});
    const { GET } = await import('@/app/api/pubg/battle/route');
    const data = await (await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'))).json();
    expect(data.comparisons.find((metric: any) => metric.key === 'counter_latency_ms')).toMatchObject({
      label: '반격 소요 시간', v1: qualified === null ? null : 0.9, v2: qualified === null ? null : 0.9, comparable: qualified !== null,
    });
  });
  it('keeps observed current tactical zero available for comparison', async () => {
    rows.push(row('one', ANALYSIS_CALCULATION_VERSION), row('two', ANALYSIS_CALCULATION_VERSION));
    const { GET } = await import('@/app/api/pubg/battle/route');
    const response = await GET(new Request('http://localhost/api/pubg/battle?nick1=one&nick2=two&platform1=steam&platform2=steam'));
    const data = await response.json();
    expect(data.tacticalComparable).toBe(true);
    expect(data.comparisons.find((metric: any) => metric.key === 'counter_latency_ms')).toMatchObject({v1: 0, v2: 0, comparable: true});
  });
});
