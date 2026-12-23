import { ANALYSIS_CALCULATION_VERSION } from '../lib/pubg-analysis/constants';
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "@/lib/pubg-analysis/constants";
import { buildSquadAiCoachingPrompt } from "@/lib/pubg-analysis/squadAiCoachingPrompt";
import type { SquadObservation } from "@/lib/pubg-analysis/squadObservations";
const { mockCreateClient }=vi.hoisted(()=>({mockCreateClient:vi.fn()}));
vi.mock("@/lib/server/serviceRoleSupabase.server",()=>({createServiceRoleSupabase:mockCreateClient}));
function queryChain(result:any){
  const chain:any={};for(const method of ["select","eq","order","limit","in"])chain[method]=vi.fn().mockReturnValue(chain);
  chain.then=(resolve:any,reject:any)=>Promise.resolve(result).then(resolve,reject);return chain;
}
function configureSquadClient(processed:any,teamBenchmarkRow:any=null,damageRows:any[]=[]){
  const benchmarkChains:any[]=[];
  // 팀 관측 집계(pubg_team_benchmarks)만 허용하고 개인 benchmark 조회는 계속 막는다.
  // 계산 버전별 집계 행을 in()으로 한 번에 읽고 합산한다.
  const teamChain:any={};for(const method of ["select","eq","in"])teamChain[method]=vi.fn().mockReturnValue(teamChain);
  teamChain.then=(resolve:any,reject:any)=>Promise.resolve({data:teamBenchmarkRow?[teamBenchmarkRow]:[],error:null}).then(resolve,reject);
  // 전적 기록(pubg_player_matches)은 같은 조합의 경기 수와 순위만 읽는다. 이 테스트들에서는 기록이 없는 것으로 둔다.
  const recordedChain:any={};for(const method of ["select","eq","in","gte","order","limit"])recordedChain[method]=vi.fn().mockReturnValue(recordedChain);
  recordedChain.then=(resolve:any,reject:any)=>Promise.resolve({data:[],error:null}).then(resolve,reject);
  // 팀원 경기당 피해량 비교 평균은 모드 전체 집계 뷰만 읽는다. 개인 benchmark 행은 읽지 않는다.
  const damageChain=queryChain({data:damageRows,error:null});
  const from=vi.fn((table:string)=>{if(table==='pubg_player_cache')return {select:()=>({eq(){return this;},maybeSingle:async()=>({data:null})})};if(table==='processed_match_telemetry')return processed;if(table==='pubg_team_benchmarks')return teamChain;if(table==='pubg_player_matches')return recordedChain;if(table==='benchmark_stats_by_tier_v2')return damageChain;benchmarkChains.push(table);throw new Error('Personal benchmark must not be queried for a squad');});
  mockCreateClient.mockReturnValue({from});return {from,benchmarkChains,teamChain,damageChain};
}
const observation=(extra:Partial<SquadObservation>={}):SquadObservation=>({version:1,scope:'squad',teamAccountIds:['a','b'],status:'observed',issues:[],knocks:3,revives:1,smokeRescues:0,tradeKills:1,tradeLatencyTotalMs:6000,...extra});
function canonicalRow(index: number, overrides: Record<string, any> = {}) {
  const matchId = `match-${index}`;
  const createdAt = new Date(Date.UTC(2026, 8, 1, 0, 0, 12 - index)).toISOString();
  const fullResult = {
    matchId,
    player_id: "player_a",
    platform: "steam",
    v: RESULT_VERSION,
    calculationVersion: ANALYSIS_CALCULATION_VERSION,
    populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
    createdAt,
    gameMode: "squad-fpp",
    matchType: "official",
    mapName: "Baltic_Main",
    benchmark: { tier: "B", score: index },
    stats: { name: "Player_A", playerId: "a", winPlace: index, damageDealt: index * 100 },
    isolationData: { isolationIndex: 1 + index / 100 },
    tradeStats: { tradeLatencyMs: 7_000 + index, coverRate: 0.4, teammateKnocks: 1 },
    team: [
      { name: "Player_A", playerId: "a", damageDealt: index * 100, kills: index, assists: 0, DBNOs: 1 },
      { name: "Teammate_B", playerId: "b", damageDealt: 100, kills: 1, assists: 1, DBNOs: 0 },
    ],
    ...overrides,
  };
  return {
    match_id: matchId,
    player_id: "player_a",
    platform: "steam",
    updated_at: createdAt,
    data: { fullResult },
  };
}

describe("strict squad analysis population and scope",()=>{
  // 픽스처 경기는 2026-09-01이다. 상세 보관 기간(14일) 안으로 시계를 고정한다.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-09-02T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(()=>{vi.resetModules();});
  it("filters non-human/non-BR rows, selects latest twenty, and analyzes every observed match within that twenty", async () => {
    const rowsByIndex = new Map(
      Array.from({ length: 12 }, (_, index) => [index + 1, canonicalRow(index + 1)] as const),
    );
    // Deliberately adversarial source order: the database query's arrival
    // order must not become the latest-twenty order.
    const rows = [
      rowsByIndex.get(8),
      rowsByIndex.get(2),
      rowsByIndex.get(12),
      rowsByIndex.get(5),
      rowsByIndex.get(1),
      rowsByIndex.get(11),
      rowsByIndex.get(4),
      rowsByIndex.get(10),
      rowsByIndex.get(3),
      rowsByIndex.get(9),
      rowsByIndex.get(6),
      rowsByIndex.get(7),
      // Same canonical ID as match-5, but an older/lower-quality payload.
      canonicalRow(5, {
        createdAt: "2026-08-01T00:00:00.000Z",
        benchmark: { score: 0 },
        stats: { name: "Player_A", winPlace: 99, damageDealt: 1 },
      }),
      canonicalRow(30, { gameMode: "squad-fpp", matchType: "official", benchmark: { score: 100 } }),
      ...Array.from({ length: 8 }, (_, index) => canonicalRow(index + 13)),
      canonicalRow(31, { gameMode: "squad-fpp", matchType: "official", populationEvidenceVersion: undefined }),
      canonicalRow(32, { gameMode: "squad-fpp", matchType: "tdm" }),
      canonicalRow(33, { gameMode: "squad-fpp", matchType: "custom" }),
      canonicalRow(34, { gameMode: "squad-fpp", isBotMatch: true }),
      canonicalRow(35, { gameMode: "unknown", matchType: "official" }),
    ];

    const processed = queryChain({ data: rows, error: null });
    const { benchmarkChains } = configureSquadClient(processed);
    const { getSquadAnalysisData } = await import("@/lib/pubg-analysis/squadAnalysis");
    const result = await getSquadAnalysisData("Player_A", "steam", "Teammate_B");
    const analysis = result as any;

    expect(analysis.matchesSummary).toHaveLength(20);
    expect(analysis.matchesSummary.map((match: any) => match.matchId)).toEqual(
      Array.from({ length: 20 }, (_, index) => `match-${index + 1}`),
    );
    expect(analysis.matchesSummary.find((match: any) => match.matchId === "match-5")?.winPlace).toBe(5);
    expect([...analysis.selectedMatchIds].sort()).toEqual(
      Array.from({ length: 20 }, (_, index) => `match-${index + 1}`).sort(),
    );
    expect(analysis.selectedMatchIds).not.toContain("match-30");
    expect(analysis.matchCount).toBe(20);
    expect(analysis.bestMatchCount).toBe(20);
    expect(analysis.latestMatchCount).toBe(20);
    expect(processed.limit).toHaveBeenCalledWith(100);
    expect(benchmarkChains).toHaveLength(0);
  });


  it('never substitutes individual legacy fields or benchmarks for team observations',async()=>{
    const row=canonicalRow(1,{isolationData:{isolationIndex:.5},tradeStats:{teammateKnocks:1,revCount:9,smokeRescues:8,tradeLatencyMs:100,enemyTeamWipes:7,coverRate:100,coverRateSampleCount:10}});
    const {from}=configureSquadClient(queryChain({data:[row],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.stats).toEqual({avgIsolation:null,knockResponse: null, avgTradeLatency:null,totalSmokeRescues:null,totalRevives:null,avgCoverRate:null,totalTeamWipes:null,totalTeammateKnocks:null,totalTradeKills:null,observedMatchCount:null,totalTradeableKnocks:null,totalTradeableTradeKills:null});
    expect(Object.values(a.scores)).toEqual([null,null]);expect(a.performance).toBeNull();expect(a.squadGrade).toBeNull();
    expect(Object.values(a.benchmarkStats).every(v=>v===null)).toBe(true);
    expect(from.mock.calls.map(([table]:[string])=>table).filter(table=>table!=='pubg_player_cache'&&table!=='pubg_team_benchmarks'&&table!=='pubg_player_matches'&&table!=='benchmark_stats_by_tier_v2')).toEqual(['processed_match_telemetry']);expect(a.roleProfiles).toHaveLength(2);
  });
  it('compares each member\'s survived-match damage with the trusted mode-wide damage average',async()=>{
    const rows=Array.from({length:6},(_,index)=>canonicalRow(index+1,{team:[
      {name:'Player_A',playerId:'a',damageDealt:400,kills:2,assists:0,DBNOs:1,timeSurvived:1500},
      {name:'Teammate_B',playerId:'b',damageDealt:80,kills:0,assists:1,DBNOs:0,timeSurvived:index===0?120:1400},
    ]}));
    const trusted={game_mode:'squad-fpp',match_type:'official',calculation_version:ANALYSIS_CALCULATION_VERSION,filter_version:8,population_evidence_version:1};
    const {damageChain}=configureSquadClient(queryChain({data:rows,error:null}),null,[
      {...trusted,avg_damage:300,avg_damage_count:150},
      {...trusted,avg_damage:200,avg_damage_count:150},
      // 모집단 근거가 없는 행은 평균에 넣지 않는다.
      {...trusted,population_evidence_version:null,avg_damage:5000,avg_damage_count:1000},
    ]);
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(damageChain.in).toHaveBeenCalledWith('game_mode',['squad-fpp']);
    expect(damageChain.in).toHaveBeenCalledWith('match_type',['official']);
    const byName=Object.fromEntries(a.roleProfiles.map((profile:any)=>[profile.name,profile.records.damage]));
    // 5분 미만 생존 경기(첫 경기)는 Teammate_B의 피해량에서 뺀다.
    expect(byName.Teammate_B).toEqual({avg:80,matches:5,baseline:250});
    expect(byName.Player_A).toEqual({avg:400,matches:6,baseline:250});
  });
  it('weights team trade events and uses the same team recovery denominator',async()=>{
    const rows=[canonicalRow(1,{squadObservation:observation({tradeLatencyTotalMs:2000})}),canonicalRow(2,{squadObservation:observation({knocks:5,revives:2,tradeKills:2,tradeLatencyTotalMs:12000})})];
    configureSquadClient(queryChain({data:rows,error:null}));const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.stats).toMatchObject({avgTradeLatency:4667,totalTeammateKnocks:8,totalRevives:3,totalTradeKills:3,totalSmokeRescues:0});
    expect(a.squadGrade).toBeNull();
    const prompt=buildSquadAiCoachingPrompt({...a,nickname:'Player_A'});
    expect(prompt.squadReportSummary).toContain('4.67초');expect(prompt.squadReportSummary).not.toContain('12000');
  });
  it('keeps measured instant trades and zero observations, but no-opportunity latency is null',async()=>{
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    for(const tradeKills of [0,1]){
      configureSquadClient(queryChain({data:[canonicalRow(1,{squadObservation:observation({tradeKills,tradeLatencyTotalMs:0,revives:0,smokeRescues:0})})],error:null}));
      const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
      expect(a.stats.avgTradeLatency).toBe(tradeKills?0:null);expect(a.stats.totalRevives).toBe(0);
    }
  });
  it.each([undefined,observation({version:0}),observation({status:'missing',issues:['incomplete_match_events']}),observation({teamAccountIds:['a','wrong']})])('never mixes incompatible team observations and analyzes only observed matches (%j)',async bad=>{
    configureSquadClient(queryChain({data:[canonicalRow(1,{squadObservation:observation()}),canonicalRow(2,{squadObservation:bad})],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.selectedMatchIds).toEqual([canonicalRow(1).match_id]);
    expect(a.stats.totalRevives).toBe(1);expect(a.squadObservation.matchCount).toBe(1);
  });
  it('withholds team facts when no selected match has a valid team observation',async()=>{
    configureSquadClient(queryChain({data:[canonicalRow(1,{squadObservation:observation({version:0})}),canonicalRow(2,{squadObservation:undefined})],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.selectedMatchIds).toHaveLength(2);
    expect(a.stats.totalRevives).toBeNull();expect(a.stats.avgTradeLatency).toBeNull();
  });
  it('prefers observed matches over higher-scored matches analyzed before team observation existed',async()=>{
    const rows=[
      canonicalRow(1,{benchmark:{score:20,tier:'C'},squadObservation:observation()}),
      ...[2,3,4,5,6].map(i=>canonicalRow(i,{benchmark:{score:90-i,tier:'A'},squadObservation:observation({status:'unsupported',issues:[]})})),
    ];
    configureSquadClient(queryChain({data:rows,error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.selectedMatchIds).toEqual([canonicalRow(1).match_id]);
    expect(a.stats.totalRevives).toBe(1);
  });
  it('does not need an individual tier to show observed team facts',async()=>{
    configureSquadClient(queryChain({data:[canonicalRow(1,{benchmark:{score:50,tier:'BLAH'},squadObservation:observation()})],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.stats.totalRevives).toBe(1);expect(a.benchmarkStats.tier).toBeNull();
  });
  it.each(['', '  ', 42])('uses valid team accountId when playerId is malformed (%j)',async playerId=>{
    const row=canonicalRow(1,{squadObservation:observation(),
      team:canonicalRow(1).data.fullResult.team.map(member=>({...member,accountId:member.playerId,playerId})),
    });
    configureSquadClient(queryChain({data:[row],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const result:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(result.stats.totalRevives).toBe(1);
  });
  it('reports old squad arithmetic as upgrade pending, not missing match history',async()=>{
    configureSquadClient(queryChain({data:[1,2,3].map(i=>canonicalRow(i,{calculationVersion:undefined})),error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    expect(await getSquadAnalysisData('Player_A','steam')).toMatchObject({groups: [{groupKey: 'Teammate_B', matchCount: 3, calculationPendingMatchCount: 3}]});
  });
  it('keeps pending squad history separate from a current duo result',async()=>{
    configureSquadClient(queryChain({data:[...[1,2,3].map(i=>canonicalRow(i,{calculationVersion:1})),...[4,5,6].map(i=>canonicalRow(i,{gameMode:'duo'}))],error:null}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const result: any = await getSquadAnalysisData('Player_A','steam');
    expect(result.groups).toHaveLength(2);
    expect(result.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({groupKey: 'Teammate_B', teamMode: 'squad', matchCount: 3, calculationPendingMatchCount: 3}),
      expect.objectContaining({groupKey: '듀오 · Teammate_B', teamMode: 'duo', matchCount: 3, calculationPendingMatchCount: 0}),
    ]));
  });
  it('returns basic squad history while excluding old tactical values from the selected group', async () => {
    configureSquadClient(queryChain({data: [canonicalRow(1, {calculationVersion: undefined})], error: null}));
    const {getSquadAnalysisData} = await import('@/lib/pubg-analysis/squadAnalysis');
    const result: any = await getSquadAnalysisData('Player_A', 'steam', 'Teammate_B');
    expect(result).toMatchObject({analysisAvailability: 'basic_only', matchCount: 1, basicMatches: [{stats: {damageDealt: 100, winPlace: 1}}]});
    expect(result).not.toHaveProperty('scores');
    expect(result.basicMatches[0]).not.toHaveProperty('tradeStats');
  });
  it('does not aggregate an old calculation into a current squad observation', async () => {
    configureSquadClient(queryChain({data: [canonicalRow(1, {calculationVersion: undefined, squadObservation: observation({revives: 99})}), canonicalRow(2, {squadObservation: observation()})], error: null}));
    const {getSquadAnalysisData} = await import('@/lib/pubg-analysis/squadAnalysis');
    const result: any = await getSquadAnalysisData('Player_A', 'steam', 'Teammate_B');
    expect(result).toMatchObject({matchCount: 1, calculationPendingMatchCount: 1, stats: {totalRevives: 1}});
  });
  it('uses the team population benchmark of the same calculation and observation version',async()=>{
    const rows=Array.from({length:5},(_,i)=>canonicalRow(i+1,{squadObservation:observation()}));
    const {teamChain}=configureSquadClient(queryChain({data:rows,error:null}),{sample_team_matches:833,knocks:3801,revives:1379,trade_kills:679,trade_latency_total_ms:8327256,smoke_sample_team_matches:833,smoke_knocks:3801,smoke_rescues:120});
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(a.benchmarkStats).toMatchObject({scope:'team_population',teamMode:'squad',sampleCount:833,avgReviveRate:36.3,avgTradeLatency:12300,tier:null});
    expect(teamChain.eq.mock.calls).toEqual(expect.arrayContaining([['team_mode','squad'],['observation_version',1]]));
    expect(teamChain.in.mock.calls).toEqual([['calculation_version',[2,3,4,5,6,7,8]]]);
  });
  it('combines the team benchmark across supported calculation versions when selected matches mix them',async()=>{
    // 팀 관측값(기절·소생·트레이드·연막)은 계산 2~5에서 산식이 같아 섞여도 비교한다.
    const rows=[canonicalRow(1,{squadObservation:observation()}),canonicalRow(2,{squadObservation:observation(),calculationVersion:2})];
    const {teamChain}=configureSquadClient(queryChain({data:rows,error:null}),{sample_team_matches:833,knocks:3801,revives:1379,trade_kills:679,trade_latency_total_ms:8327256,smoke_sample_team_matches:833,smoke_knocks:3801,smoke_rescues:120});
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    const a:any=await getSquadAnalysisData('Player_A','steam','Teammate_B');
    expect(teamChain.in).toHaveBeenCalledTimes(1);
    expect(a.benchmarkStats).toMatchObject({sampleCount:833,avgReviveRate:36.3});
  });
  it('still fails when the canonical processed-record query fails' ,async()=>{
    configureSquadClient(queryChain({data:null,error:{message:'database unavailable'}}));
    const {getSquadAnalysisData}=await import('@/lib/pubg-analysis/squadAnalysis');
    await expect(getSquadAnalysisData('Player_A','steam','Teammate_B')).rejects.toThrow('Database error');
  });
});
