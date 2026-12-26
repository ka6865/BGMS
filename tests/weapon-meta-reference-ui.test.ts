// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import WeaponLoadouts from '../components/meta/WeaponLoadouts';
import WeaponMetaDashboard from '../components/meta/WeaponMetaDashboard';

vi.mock('recharts',async(original)=>({...await original<typeof import('recharts')>(),ResponsiveContainer:({children}:{children:unknown})=>children,LineChart:({data}:{data:unknown})=>createElement('output',{'data-testid':'chart-rows'},JSON.stringify(data))}));
const metric={match_count:100,pick_share:25,avg_damage:100,sustained_hits:2,burst_sample_count:30,burst_available:true,kill_efficiency:10};
const data={success:true,patchVersion:'43.1',patches:[{version:'43.1',startsAt:'2026-09-10T08:30:00Z'},{version:'42.3',startsAt:'2026-08-12T03:00:00Z'}],weapons:[{weapon_name:'AKM',weapon_category:'AR',pre_patch:metric,post_patch:metric}],dailyWeaponTrend:[],scopePickShares:[],burstCollection:{pre:{total:100,completed:80},post:{total:5000,completed:4500}}};
afterEach(()=>{cleanup();vi.unstubAllGlobals();window.history.replaceState(null,"","/");});
it('shows saved metrics directly with patch selection and no provenance controls',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json(data)));
 render(createElement(WeaponMetaDashboard));
 await screen.findByLabelText('패치 선택');
 expect(screen.queryByLabelText('패치 전 자료')).toBeNull();
 expect(screen.queryByText(/현재 검증/)).toBeNull();
 fireEvent.click(screen.getByText('집계 기준과 수집 현황'));
 expect(screen.getByText('4500 / 5000경기 (90%)')).toBeTruthy();

});
it('requests the selected historical patch',async()=>{
 const fetchMock=vi.fn().mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json({...data,patchVersion:'42.3',weapons:[],burstCollection:{pre:{total:0,completed:0},post:{total:5000,completed:4500}}}));
 vi.stubGlobal('fetch',fetchMock);
 render(createElement(WeaponMetaDashboard));
 await screen.findByLabelText('패치 선택');
 fireEvent.change(screen.getByLabelText('패치 선택'),{target:{value:'42.3'}});
 await screen.findByRole('heading', { name: 'PUBG 42.3 무기 메타' });
 expect(fetchMock.mock.calls[1][0]).toContain('patch=42.3');
});
it('offers retry on a failed request instead of silently showing zero',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({success:false,message:'집계 실패'},{status:503})));
 render(createElement(WeaponMetaDashboard));
 expect((await screen.findByRole('alert')).textContent).toContain('집계 실패');
 expect(screen.getByRole('button',{name:'다시 불러오기'})).toBeTruthy();
});

it('does not show a nonexistent post-patch period as a measured zero',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({...data,weapons:[{...data.weapons[0],post_patch:{match_count:0,active_pick_count:0,pick_share:0,avg_damage:0,sustained_hits:0,burst_sample_count:0,burst_available:false,kill_efficiency:0}}],burstCollection:{pre:{total:100,completed:80},post:{total:0,completed:0}}})));
 render(createElement(WeaponMetaDashboard));
 await screen.findByLabelText('패치 선택');
 expect(screen.getAllByText('자료 없음').length).toBeGreaterThan(0);
 expect(document.querySelector('[data-direction]')).toBeNull();
});

it('keeps rare measured damage when rounded pick share is zero',async()=>{
 const rare={...metric,pick_share:0,active_pick_count:1,avg_damage:123};
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({...data,weapons:[{...data.weapons[0],pre_patch:rare,post_patch:rare}]})));
 render(createElement(WeaponMetaDashboard));
 await screen.findByLabelText('패치 선택');
 const list = screen.getByLabelText('무기별 모바일 비교');
 expect(within(list).getAllByText('123 HP')).toHaveLength(2);
 expect(within(list).getAllByText('변동 없음').length).toBeGreaterThan(0);
 expect(screen.queryAllByText('기록 없음')).toHaveLength(0);
});

it('falls back to available weapons when a patch no longer contains the selected gun',async()=>{
 const point={date:'2026-09-09',period:'pre',scope:'category',weapon_name:'ALL',weapon_category:'ALL',player_match_count:100,weapon_pick_count:25};
 const initial={...data,dailyWeaponTrend:[point]};
 const next={...data,patchVersion:'42.3',weapons:[{...data.weapons[0],weapon_name:'M249',weapon_category:'LMG'}],dailyWeaponTrend:[{...point,weapon_name:'LMG',weapon_category:'LMG'}]};
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json(initial)).mockResolvedValueOnce(Response.json(next)));
 render(createElement(WeaponMetaDashboard));
 fireEvent.change(await screen.findByLabelText('무기 분류'),{target:{value:'AR'}});
 fireEvent.change(screen.getByLabelText('차트 무기'),{target:{value:'AKM'}});
 fireEvent.change(screen.getByLabelText('패치 선택'),{target:{value:'42.3'}});
 await screen.findByRole('heading', { name: 'PUBG 42.3 무기 메타' });
 expect((screen.getByLabelText('차트 무기') as HTMLSelectElement).value).toBe('ALL');
 expect((screen.getByLabelText('무기 분류') as HTMLSelectElement).value).toBe('ALL');
 expect(within(screen.getByLabelText('분류별 채용률')).getByText('LMG')).toBeTruthy();
 expect(within(screen.getByLabelText('무기별 모바일 비교')).getByRole('heading', { name: 'M249' })).toBeTruthy();
});

it('shows category shares instead of the near-constant overall share by default',async()=>{
 const point={date:'2026-09-09',period:'pre',scope:'category',player_match_count:100};
 const daily=[['ALL',100],['DMR',40],['AR',70]].map(([category,count])=>({...point,weapon_name:category,weapon_category:category,weapon_pick_count:count}));
 const trend=[...daily,{...daily[2],date:'2026-09-10',weapon_pick_count:50}];
 const shares=[['ALL','pre',100],['ALL','post',100],['AR','pre',70],['AR','post',75],['DMR','pre',40]].map(([weapon_category,period,weapon_pick_count])=>({weapon_category,period,weapon_pick_count,player_match_count:100}));
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({...data,weapons:[...data.weapons,{...data.weapons[0],weapon_name:'Mini14',weapon_category:'DMR'}],dailyWeaponTrend:trend,scopePickShares:shares})));
 render(createElement(WeaponMetaDashboard));
 const items=within(await screen.findByLabelText('분류별 채용률')).getAllByRole('listitem');
 expect(items.map(item=>item.textContent)).toEqual([expect.stringMatching(/^AR.*70\.0%.*75\.0%.*\+5\.0%p$/),expect.stringMatching(/^DMR.*40\.0%.*0\.0%.*-40\.0%p$/)]);
 const rows=()=>JSON.parse(screen.getByTestId('chart-rows').textContent!);
 // 9월 10일에는 DMR 행이 없다. 표본은 있으므로 빈칸이 아니라 0%다.
 expect(rows()).toEqual([{label:'09/09',player_match_count:100,AR:70,DMR:40},{label:'09/10',player_match_count:100,AR:50,DMR:0}]);
 fireEvent.change(screen.getByLabelText('무기 분류'),{target:{value:'AR'}});
 expect(screen.queryByLabelText('분류별 채용률')).toBeNull();
 expect(rows().map((row:{weapon_pick_share:number})=>row.weapon_pick_share)).toEqual([70,50]);
 fireEvent.change(screen.getByLabelText('무기 분류'),{target:{value:'DMR'}});
 expect(rows().map((row:{weapon_pick_share:number})=>row.weapon_pick_share)).toEqual([40,0]);
});

it('retries a failed ranker report in the standalone loadout tab', async () => {
 const fetchMock = vi.fn()
  .mockResolvedValueOnce(Response.json({ ...data, rankerLoadouts: null }))
  .mockResolvedValueOnce(Response.json({ ...data, rankerLoadouts: [{ weapon_name: 'AUG', sample_count: 1, combinations: [{ parts: [], votes: 1 }] }] }));
 vi.stubGlobal('fetch', fetchMock);
 render(createElement(WeaponLoadouts));
 expect(await screen.findByRole('alert')).toBeTruthy();
 fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
 expect(await screen.findByRole('table', { name: 'AUG 랭커 파츠 조합' })).toBeTruthy();
 expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/pubg/meta?matchType=competitive&include=loadouts', '/api/pubg/meta?matchType=competitive&include=loadouts']);
});


it('only offers the twelve selected weapons with samples and excludes sniper rifles', async () => {
 const supported = ['AUG', 'M416', '베릴 M762', '뮤턴트', 'Mk12', 'Mk14', 'ACE32', 'MP5K', 'Mini14', 'SLR', '드라구노프', '파마스'];
 const report = (weapon_name: string, sample_count = 1) => ({
  weapon_name, sample_count, combinations: [{ parts: ['Item_Attach_Weapon_Upper_DotSight_01_C'], votes: 1 }],
 });
 const unsupported = [report('P90'), report('M24'), report('Kar98k')];
 const initial = [...unsupported, ...supported.map(name => report(name))];
 const historical = [...unsupported, report('AUG', 0)];
 vi.stubGlobal('fetch', vi.fn()
  .mockResolvedValueOnce(Response.json({ ...data, rankerLoadouts: initial }))
  .mockResolvedValueOnce(Response.json({ ...data, patchVersion: '42.3', rankerLoadouts: historical })));
 render(createElement(WeaponLoadouts));
 const select = await screen.findByLabelText('무기 선택') as HTMLSelectElement;
 expect(Array.from(select.options, option => option.value)).toEqual(supported);
 expect(screen.getByText(/상위 500명/)).toBeTruthy();
 fireEvent.change(select, { target: { value: '파마스' } });
 expect(screen.getByRole('table', { name: '파마스 랭커 파츠 조합' })).toBeTruthy();
 fireEvent.change(screen.getByLabelText('패치 선택'), { target: { value: '42.3' } });
 expect(await screen.findByText('이 패치에서 집계된 파츠 조합이 아직 없습니다.')).toBeTruthy();
 expect(screen.queryByLabelText('무기 선택')).toBeNull();
});
