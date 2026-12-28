import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const { rpc, cache } = vi.hoisted(() => ({ rpc: vi.fn(), cache: new Map<string, unknown>() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }));
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const key = JSON.stringify(args);
    if (cache.has(key)) return cache.get(key);
    const result = await fn(...args);
    cache.set(key, result);
    return result;
  },
}));
beforeEach(() => {
  vi.resetModules(); rpc.mockReset(); cache.clear();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture');
  vi.stubEnv('PUBG_META_PATCH_VERSION','test');
  vi.stubEnv('PUBG_META_PATCH_STARTED_AT','2026-08-12T03:00:00Z');
});
afterEach(() => vi.unstubAllEnvs());
describe('weapon meta aggregate report boundary', () => {
  it('preserves saved metrics and database totals above the REST row cap', async () => {
    rpc.mockResolvedValue({ data: { baselineSource: 'legacy_reference', comparison: [{ weapon_name:'AKM',weapon_category:'AR',period:'pre',player_match_count:1200,active_pick_count:300,total_damage:30000,total_kills:100,total_dbnos:100,sustained_hits:20,burst_sample_count:20 }], burstCollection:{pre:{total:1200,completed:900},post:{total:5000,completed:4000}},dailyWeaponTrend:[],scopePickShares:[],population:{pre:{stored:1200,verified:0,legacy:1200,unclassified:0}} }, error:null });
    const {GET}=await import('../app/api/pubg/meta/route');
    const response=await GET(new NextRequest('http://localhost/api/pubg/meta'));
    const body=await response.json();
    expect(response.status).toBe(200);
    expect(body.baselineSource).toBeUndefined();
    expect(body.weapons[0].pre_patch).toMatchObject({match_count:1200,pick_share:25,avg_damage:100});
    expect(body.burstCollection.post.total).toBe(5000);
    expect(body.weapons[0].post_patch.match_count).toBe(5000);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('get_weapon_meta_patch_report',expect.objectContaining({p_patch_version:null,p_match_type:'all'}));
    expect(response.headers.get('Cache-Control')).toContain('s-maxage=60');
    await GET(new NextRequest('http://localhost/api/pubg/meta'));
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('keeps the historical patch and competitive filter at the database boundary', async () => {
    rpc.mockResolvedValue({data:{comparison:[],baselineSource:'verified',dailyWeaponTrend:[],scopePickShares:[],burstCollection:{pre:{total:0,completed:0},post:{total:0,completed:0}}},error:null});
    const {GET}=await import('../app/api/pubg/meta/route');
    const response=await GET(new NextRequest('http://localhost/api/pubg/meta?patch=42.3&matchType=competitive'));
    expect((await response.json()).weapons).toEqual([]);
    expect(rpc).toHaveBeenCalledWith('get_weapon_meta_patch_report',expect.objectContaining({p_patch_version:'42.3',p_match_type:'competitive'}));
  });
  it('loads the selected patch ranker combinations, part accuracy and first-second damage', async () => {
    const meta = { data: { patchVersion: '44.2', comparison: [] }, error: null };
    const loadouts = [{ weapon_name: 'M416', sample_count: 6, combinations: [{ parts: [], votes: 4 }] }];
    const accuracy = [{ weapon_name: 'M416', matches: 2, shots: 40, parts: [{ slot: 'Muzzle', part: null, shots: 40, hits: 6, players: 2 }] }];
    const burst = [{ weapon_name: 'M416', matches: 2, parts: [{ slot: 'Muzzle', part: null, band: 'near', engagements: 3, damage: 150, knocks: 1, players: 2 }] }];
    rpc.mockResolvedValueOnce(meta).mockResolvedValueOnce({ data: loadouts }).mockResolvedValueOnce({ data: accuracy }).mockResolvedValueOnce({ data: burst })
      .mockResolvedValueOnce(meta).mockResolvedValueOnce(meta);
    const { GET } = await import('../app/api/pubg/meta/route');
    const competitive = await (await GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&matchType=competitive&include=loadouts'))).json();
    expect(competitive.rankerLoadouts).toEqual(loadouts);
    expect(competitive.rankerPartAccuracy).toEqual(accuracy);
    expect(competitive.rankerPartBurst).toEqual(burst);
    expect(rpc).toHaveBeenCalledWith('get_ranker_part_burst_report', { p_patch_version: '44.2', p_ranker_limit: 500 });
    expect(rpc).toHaveBeenCalledWith('get_ranker_weapon_loadout_report', { p_patch_version: '44.2', p_ranker_limit: 500 });
    expect(rpc).toHaveBeenCalledWith('get_ranker_part_accuracy_report', { p_patch_version: '44.2', p_ranker_limit: 500 });
    // 랭커 보고서는 경기 종류와 무관하므로 종류를 바꿔도 다시 조회하지 않는다.
    const all = await (await GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&include=loadouts'))).json();
    expect(all.rankerPartAccuracy).toEqual(accuracy);
    const normal = await (await GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&matchType=official'))).json();
    expect(normal.rankerLoadouts).toBeUndefined();
    expect(normal.rankerPartAccuracy).toBeUndefined();
    expect(normal.rankerPartBurst).toBeUndefined();
    // 웹 메타 탭처럼 include=meta로 요청하면 랭커 조회 없이 비교표만 돌려준다.
    const metaOnly = await (await GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&matchType=competitive&include=meta'))).json();
    expect(metaOnly.rankerLoadouts).toBeUndefined();
    // 배포된 모바일 앱처럼 include 없이 요청하면 예전처럼 랭커 조합을 함께 돌려준다.
    const legacyApp = await (await GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&matchType=competitive'))).json();
    expect(legacyApp.rankerLoadouts).toEqual(loadouts);
    expect(rpc).toHaveBeenCalledTimes(6);
  });
  it('does not cache a failed ranker report and keeps the reports that succeeded', async () => {
    const accuracy = [{ weapon_name: 'M416', matches: 2 }];
    let accuracyFails = true;
    rpc.mockImplementation(async (name: string) => {
      if (name === 'get_weapon_meta_patch_report') return { data: { patchVersion: '44.2', comparison: [] }, error: null };
      if (name === 'get_ranker_part_accuracy_report') return accuracyFails ? { data: null, error: { code: '57014' } } : { data: accuracy, error: null };
      return { data: [], error: null };
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('../app/api/pubg/meta/route');
    const request = () => GET(new NextRequest('http://localhost/api/pubg/meta?patch=44.2&include=loadouts'));
    const failed = await request();
    expect(failed.status).toBe(200);
    expect(failed.headers.get('Cache-Control')).toBe('no-store');
    expect(await failed.json()).toMatchObject({ rankerLoadouts: [], rankerPartAccuracy: null, rankerPartBurst: [] });
    expect(log).toHaveBeenCalledWith('[META API] ranker report query failed', { report: 'get_ranker_part_accuracy_report', code: '57014' });
    accuracyFails = false;
    const recovered = await request();
    expect(recovered.headers.get('Cache-Control')).toContain('s-maxage=60');
    expect((await recovered.json()).rankerPartAccuracy).toEqual(accuracy);
    expect(rpc.mock.calls.filter(([name]) => name === 'get_ranker_weapon_loadout_report')).toHaveLength(1);
    log.mockRestore();
  });
  it('keeps a legacy-only report collecting while the post-patch period is empty', async () => {
    rpc.mockResolvedValue({data:{baselineSource:'legacy_reference',comparison:[{weapon_name:'AKM',weapon_category:'AR',period:'pre',player_match_count:10,active_pick_count:5,total_damage:500}],burstCollection:{pre:{total:10,completed:0},post:{total:0,completed:0}},dailyWeaponTrend:[],scopePickShares:[]},error:null});
    const {GET}=await import('../app/api/pubg/meta/route');
    const body=await (await GET(new NextRequest('http://localhost/api/pubg/meta'))).json();
    expect(body.status).toBe('collecting');
    expect(body.message).toContain('패치 후 표본');
    expect(body.weapons[0].post_patch.match_count).toBe(0);
  });
  it('fails visibly instead of returning a misleading empty success on database errors', async () => {
    rpc.mockResolvedValue({data:null,error:{code:'test'}});
    const {GET}=await import('../app/api/pubg/meta/route');
    const response=await GET(new NextRequest('http://localhost/api/pubg/meta'));
    expect(response.status).toBe(503);
    expect((await response.json()).status).toBe('unavailable');
    expect(response.headers.get('Cache-Control')).toBeNull();
    await GET(new NextRequest('http://localhost/api/pubg/meta'));
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

it('rejects unknown patches without showing an unrelated report',async()=>{
 rpc.mockResolvedValue({data:null,error:{code:'22023'}});
 const {GET}=await import('../app/api/pubg/meta/route');
 const response=await GET(new NextRequest('http://localhost/api/pubg/meta?patch=99.9'));
 expect(response.status).toBe(400);
});
it('shows the scheduled patch without inventing post-patch results',async()=>{
 rpc.mockResolvedValue({data:{patchVersion:'43.1',scheduled:true,comparison:[],patches:[{version:'43.1'}],burstCollection:{pre:{total:12,completed:0},post:{total:0,completed:0}}},error:null});
 const {GET}=await import('../app/api/pubg/meta/route');
 const body=await (await GET(new NextRequest('http://localhost/api/pubg/meta'))).json();
 expect(body.patchVersion).toBe('43.1');
 expect(body.message).toContain('적용 예정');
 expect(body.burstCollection.post.total).toBe(0);
});
