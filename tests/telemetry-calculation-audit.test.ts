import { describe, expect, it } from 'vitest';
import { filterTelemetryEvents } from '@/lib/pubg-analysis/telemetryContract';
import { createTelemetryAnalyzeCacheEnvelope, parseTelemetryAnalyzeCacheEnvelope } from '@/lib/pubg-analysis/telemetryCacheKey';
import { AnalysisEngine } from '@/lib/pubg-analysis/AnalysisEngine';
import { UtilityHandler } from '@/lib/pubg-analysis/handlers/UtilityHandler';
import { projectTelemetryEvent } from "@/lib/pubg-analysis/telemetryContract";
import { MapReplayHandler } from '@/lib/pubg-analysis/handlers/MapReplayHandler';
import { extractSquadCauseScenes } from '@/lib/pubg-analysis/squadCauseScenes';
import { PositionHandler } from '@/lib/pubg-analysis/handlers/PositionHandler';
import { CombatHandler } from '@/lib/pubg-analysis/handlers/CombatHandler';
import { calcBenchmarkScoreDetails, type MatchTierInput } from '@/lib/pubg-analysis/benchmarkScore';
import { deriveSquadRecoveryStatsFromTimeline } from '@/lib/pubg-analysis/squadRecoveryStats';
import type { TimelineEvent } from '@/lib/pubg-analysis/types';

// 위치 샘플은 15초가 지나면 현재 위치로 보지 않는다(계산 6). 기본 생성 시각은 표본 시각(200초) 직전이다.
function positionSetup(createdAt=190000, players:readonly (readonly [string,number])[]=[['me',10000],['alpha',30000],['beta',50000],['enemy',20000]]) {
  const names=new Set(['me','alpha','beta']), ids=new Set(['account.me','account.alpha','account.beta']);
  const engine=new AnalysisEngine('me','account.me',names,ids,new Set(),new Set(),'ours');
  const state=(engine as any).state;
  state.hasLanded=true;
  const handler=new PositionHandler(state);
  for (const [name,x] of players) {
    state.teamMapping.set(name,name==='enemy'?'enemy-roster':'ours');
    state.teamMapping.set(`account.${name}`,name==='enemy'?'enemy-roster':'ours');
    handler.handleEvent({_T:'LogPlayerCreate',character:{name,accountId:`account.${name}`,location:{x,y:10000,z:0}}},createdAt,createdAt);
    state.playerLocations.set(`account.${name}`,{x,y:10000,z:0});
  }
  const sample=(name:string,x:number,ts:number)=>handler.handleEvent({_T:'LogPlayerPosition',character:{name,accountId:`account.${name}`,location:{x,y:10000,z:0}}},ts,ts);
  return {state,sample};
}
// 엔진에서는 CombatHandler가 PositionHandler보다 먼저 내 생존 상태를 바꾼다(기절 groggy, 사망 false, 소생·재투입 true).
function lifeAwareHandler(state:any) {
  const handler=new PositionHandler(state);
  const next:Record<string,unknown>={LogPlayerMakeGroggy:'groggy',LogPlayerMakeDBNO:'groggy',LogPlayerKill:false,LogPlayerKillV2:false,LogPlayerRevive:true,LogPlayerCreate:true};
  return {handleEvent:(e:any,ts:number,elapsed:number)=>{
    const actor=e.victim ?? e.character;
    if (actor?.name==='me' && e._T in next) state.playerAliveStatus.set('me',next[e._T]);
    handler.handleEvent(e,ts,elapsed);
  }};
}
describe('telemetry formula audit regressions',()=>{
  it('measures each teammate identity, not the first account in a shared roster',()=>{
    const {state,sample}=positionSetup();sample('me',10000,200000);
    expect(state.isolationData.minDist).toBe(200);
    // 계산 7: 가장 가까운 아군(200m) 기준이다. 아군 평균(300m)이면 6이었다.
    expect(state.isolationData.isolationIndex).toBe(4);
  });
  it('uses the latest position across account/name aliases and excludes a dead teammate',()=>{
    const {state,sample}=positionSetup();
    sample('alpha',60000,199000);
    state.playerAliveStatus.set('beta',false);
    sample('me',10000,200000);
    expect(state.playerLocations.get('account.alpha').x).toBe(60000);
    expect(state.isolationData.minDist).toBe(500);
    // 계산 7 상한은 5다(2 × 500 / 100 = 10).
    expect(state.isolationData.isolationIndex).toBe(5);
  });
  it('does not measure isolation from teammate positions older than 15 seconds',()=>{
    const {state,sample}=positionSetup(0);
    sample('enemy',20000,199000);
    sample('me',10000,200000);
    expect(state.isolationSampleCount).toBe(0);
    expect(state.isolationData.isolationIndex).toBeUndefined();
  });
  it('does not turn an unobserved enemy into a zero isolation sample',()=>{
    const {state,sample}=positionSetup(190000,[['me',10000],['alpha',30000],['beta',50000]]);
    sample('me',10000,200000);
    expect(state.isolationSampleCount).toBe(0);
  });
  it('ignores a stale enemy position but keeps a fresh one',()=>{
    const {state,sample}=positionSetup(0);
    sample('alpha',30000,195000);
    sample('beta',50000,195000);
    sample('me',10000,200000);
    expect(state.isolationSampleCount).toBe(0);
    sample('enemy',20000,203000);
    sample('me',10000,206000);
    expect(state.isolationSampleCount).toBe(1);
    expect(state.isolationData.isolationIndex).toBe(4);
  });
  it('records isolation at each own knock, skips the confirming kill and restarts after a revive',()=>{
    const {state,sample}=positionSetup();
    const handler=lifeAwareHandler(state);
    const me={name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}};
    const enemy={name:'enemy',accountId:'account.enemy',location:{x:20000,y:10000,z:0}};
    sample('me',10000,200000);
    handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:me,attacker:enemy},201000,201000);
    expect(state.dbnoIsolationSamples).toEqual([4]);
    handler.handleEvent({_T:'LogPlayerRevive',victim:me,reviver:{name:'alpha',accountId:'account.alpha',location:{x:12000,y:10000,z:0}}},203000,203000);
    handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:me,attacker:enemy},204000,204000);
    // 소생한 아군이 20m 옆에 있으므로 2 × 20 / 100 = 0.4
    expect(state.dbnoIsolationSamples).toEqual([4,0.4]);
    handler.handleEvent({_T:'LogPlayerKillV2',victim:me,killer:enemy},205000,205000);
    expect(state.dbnoIsolationSamples).toEqual([4,0.4]);
  });
  it('counts combat isolation once per position sample window, not once per hit',()=>{
    const {state,sample}=positionSetup();
    state.gameMode='squad';
    const combat=new CombatHandler(state);
    const hit=(ts:number)=>combat.handleEvent({_T:'LogPlayerTakeDamage',attacker:{name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}},victim:{name:'enemy',accountId:'account.enemy',location:{x:20000,y:10000,z:0}},damage:10,damageTypeCategory:'Damage_Gun'},ts,ts);
    sample('me',10000,200000);
    hit(201000);hit(202000);hit(203000);
    expect(state.combatIsolationCount).toBe(1);
    sample('me',10000,205000);
    hit(206000);
    expect(state.combatIsolationCount).toBe(2);
    expect(state.totalCombatIsolationSum).toBe(8);
  });
  it('counts each life once across knock aliases and duplicate kill events, and restarts after a redeploy',()=>{
    const {state,sample}=positionSetup();
    const handler=lifeAwareHandler(state);
    const me={name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}};
    const enemy={name:'enemy',accountId:'account.enemy',location:{x:20000,y:10000,z:0}};
    sample('me',10000,200000);
    handler.handleEvent({_T:'LogPlayerMakeDBNO',victim:me,attacker:enemy},201000,201000);
    handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:me,attacker:enemy},201000,201000);
    handler.handleEvent({_T:'LogPlayerKill',victim:me,killer:enemy},202000,202000);
    handler.handleEvent({_T:'LogPlayerKillV2',victim:me,killer:enemy},202000,202000);
    expect(state.dbnoIsolationSamples).toEqual([4]);
    handler.handleEvent({_T:'LogPlayerCreate',character:me},203000,203000);
    handler.handleEvent({_T:'LogPlayerKillV2',victim:me,killer:enemy},204000,204000);
    expect(state.dbnoIsolationSamples).toEqual([4,4]);
  });
  it('does not measure a down from an own position older than 15 seconds',()=>{
    const {state,sample}=positionSetup();
    const handler=new PositionHandler(state);
    const enemy={name:'enemy',accountId:'account.enemy',location:{x:20000,y:10000,z:0}};
    sample('me',10000,200000);
    for (const name of ['alpha','beta','enemy']) sample(name,name==='alpha'?30000:name==='beta'?50000:20000,259000);
    handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:{name:'me',accountId:'account.me'},attacker:enemy},260000,260000);
    expect(state.dbnoIsolationSamples).toEqual([]);
  });
  it('does not count a stale isolation sample for a hit long after it',()=>{
    const {state,sample}=positionSetup();
    state.gameMode='squad';
    const combat=new CombatHandler(state);
    sample('me',10000,200000);
    combat.handleEvent({_T:'LogPlayerTakeDamage',attacker:{name:'me',accountId:'account.me'},victim:{name:'enemy',accountId:'account.enemy'},damage:10,damageTypeCategory:'Damage_Gun'},260000,260000);
    expect(state.combatIsolationCount).toBe(0);
  });
  it.each([
    ['LogPlayerCreate',{character:{name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}}}],
    ['LogPlayerRedeploy',{character:{name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}}}],
    ['LogPlayerRedeployBRStart',{character:{name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}}}],
    ['LogPlayerRevive',{reviveType:'BR',victim:{name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}}}],
  ] as const)('starts a new life for down isolation after %s following a death',(type,body)=>{
    const participant=(id:string,name:string)=>({id,type:'participant',attributes:{stats:{name,playerId:`account.${name}`}}});
    const participants=[participant('p-me','me'),participant('p-alpha','alpha'),participant('p-enemy','enemy')];
    const roster=(id:string,ids:string[])=>({id,type:'roster',relationships:{participants:{data:ids.map(pid=>({id:pid,type:'participant'}))}}});
    const rosters=[roster('ours',['p-me','p-alpha']),roster('enemy-roster',['p-enemy'])];
    const at=(seconds:number)=>new Date(Date.UTC(2026,11,1,0,0,seconds)).toISOString();
    const char=(name:string,x:number)=>({name,accountId:`account.${name}`,location:{x,y:10000,z:0}});
    const telemetry=[
      {_T:'LogMatchStart',_D:at(0)},
      ...['me','alpha','enemy'].map((name,i)=>({_T:'LogPlayerCreate',_D:at(1),character:char(name,[10000,30000,20000][i])})),
      {_T:'LogParachuteLanding',_D:at(5),character:char('me',10000)},
      {_T:'LogPlayerKillV2',_D:at(10),victim:char('me',10000),killer:char('enemy',20000)},
      {_T:type,_D:at(30),...body},
      {_T:'LogPlayerPosition',_D:at(31),character:char('alpha',12000)},
      {_T:'LogPlayerPosition',_D:at(31),character:char('enemy',20000)},
      {_T:'LogPlayerMakeGroggy',_D:at(32),victim:char('me',10000),attacker:char('enemy',20000)},
      {_T:'LogMatchEnd',_D:at(40)},
    ];
    const engine=new AnalysisEngine('me','account.me',new Set(['me','alpha']),new Set(['account.me','account.alpha']),new Set(),new Set(),'ours');
    const result:any=engine.run(telemetry as any,{id:'redeploy',createdAt:at(0),gameMode:'squad',matchType:'official'},rosters,participants,{name:'me',damageDealt:0,kills:0,winPlace:10,timeSurvived:40},[],{});
    // 첫 사망 2 × 200 / 100 = 4, 복귀 뒤 기절 2 × 20 / 100 = 0.4
    expect(result.isolationData.deathIsolation).toBeCloseTo(2.2);
  });
  it('does not split one life when my knock event carries only my account ID',()=>{
    const participant=(id:string,name:string)=>({id,type:'participant',attributes:{stats:{name,playerId:`account.${name}`}}});
    const participants=[participant('p-me','me'),participant('p-alpha','alpha'),participant('p-enemy','enemy')];
    const roster=(id:string,ids:string[])=>({id,type:'roster',relationships:{participants:{data:ids.map(pid=>({id:pid,type:'participant'}))}}});
    const rosters=[roster('ours',['p-me','p-alpha']),roster('enemy-roster',['p-enemy'])];
    const at=(seconds:number)=>new Date(Date.UTC(2026,11,1,0,0,seconds)).toISOString();
    const char=(name:string,x:number)=>({name,accountId:`account.${name}`,location:{x,y:10000,z:0}});
    const telemetry=[
      {_T:'LogMatchStart',_D:at(0)},
      ...['me','alpha','enemy'].map((name,i)=>({_T:'LogPlayerCreate',_D:at(1),character:char(name,[10000,30000,20000][i])})),
      {_T:'LogParachuteLanding',_D:at(5),character:char('me',10000)},
      // 기절 좌표는 생성 위치(100m)와 달리 280m다. 아군 300m, 적 200m라 2 × 20 / 80 = 0.5
      {_T:'LogPlayerMakeGroggy',_D:at(10),victim:{accountId:'account.me',location:{x:28000,y:10000,z:0}},attacker:char('enemy',20000)},
      {_T:'LogPlayerPosition',_D:at(12),character:char('alpha',26000)},
      {_T:'LogPlayerPosition',_D:at(12),character:char('enemy',20000)},
      {_T:'LogPlayerKillV2',_D:at(14),victim:char('me',28000),killer:char('enemy',20000)},
      {_T:'LogMatchEnd',_D:at(20)},
    ];
    const engine=new AnalysisEngine('me','account.me',new Set(['me','alpha']),new Set(['account.me','account.alpha']),new Set(),new Set(),'ours');
    const result:any=engine.run(telemetry as any,{id:'id-only-knock',createdAt:at(0),gameMode:'squad',matchType:'official'},rosters,participants,{name:'me',damageDealt:0,kills:0,winPlace:10,timeSurvived:14},[],{});
    // 계정 ID만 있는 기절 좌표로 잰 0.5만 남고, 같은 생명의 확정 사망(아군 20m)은 세지 않는다.
    expect(result.isolationData.deathIsolation).toBe(0.5);
  });
  it('reports death isolation even when the knock precedes the first periodic position sample',()=>{
    const participant=(id:string,name:string)=>({id,type:'participant',attributes:{stats:{name,playerId:`account.${name}`}}});
    const participants=[participant('p-me','me'),participant('p-alpha','alpha'),participant('p-enemy','enemy')];
    const roster=(id:string,ids:string[])=>({id,type:'roster',relationships:{participants:{data:ids.map(pid=>({id:pid,type:'participant'}))}}});
    const rosters=[roster('ours',['p-me','p-alpha']),roster('enemy-roster',['p-enemy'])];
    const at=(seconds:number)=>new Date(Date.UTC(2026,11,1,0,0,seconds)).toISOString();
    const char=(name:string,x:number)=>({name,accountId:`account.${name}`,location:{x,y:10000,z:0}});
    const telemetry=[
      {_T:'LogMatchStart',_D:at(0)},
      ...['me','alpha','enemy'].map((name,i)=>({_T:'LogPlayerCreate',_D:at(1),character:char(name,[10000,30000,20000][i])})),
      {_T:'LogParachuteLanding',_D:at(5),character:char('me',10000)},
      {_T:'LogPlayerMakeGroggy',_D:at(10),victim:char('me',10000),attacker:char('enemy',20000)},
      {_T:'LogPlayerKillV2',_D:at(12),victim:char('me',10000),killer:char('enemy',20000)},
      {_T:'LogMatchEnd',_D:at(20)},
    ];
    const engine=new AnalysisEngine('me','account.me',new Set(['me','alpha']),new Set(['account.me','account.alpha']),new Set(),new Set(),'ours');
    const result:any=engine.run(telemetry as any,{id:'early-knock',createdAt:at(0),gameMode:'squad',matchType:'official'},rosters,participants,{name:'me',damageDealt:0,kills:0,winPlace:10,timeSurvived:12},[],{});
    expect(result.isolationData.isolationIndex).toBeUndefined();
    expect(result.isolationData.deathIsolation).toBe(4);
  });
  it('records a direct kill without a knock and leaves a down without a living teammate unmeasured',()=>{
    const {state,sample}=positionSetup();
    const handler=new PositionHandler(state);
    const me={name:'me',accountId:'account.me',location:{x:10000,y:10000,z:0}};
    const enemy={name:'enemy',accountId:'account.enemy',location:{x:20000,y:10000,z:0}};
    sample('me',10000,200000);
    handler.handleEvent({_T:'LogPlayerKillV2',victim:me,killer:enemy},201000,201000);
    expect(state.dbnoIsolationSamples).toEqual([4]);
    state.playerAliveStatus.set('alpha',false);state.playerAliveStatus.set('beta','groggy');
    handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:me,attacker:enemy},202000,202000);
    expect(state.dbnoIsolationSamples).toEqual([4]);
  });
  it('does not penalize a measured zero-ms response more than a one-ms response',()=>{
    const input={survivalTime:1200,rankPct:.3,initiativeRate:0,counterLatencyMs:0} as MatchTierInput;
    expect(calcBenchmarkScoreDetails(input,false).combat).toBe(calcBenchmarkScoreDetails({...input,counterLatencyMs:1},false).combat);
  });
});
const knock:TimelineEvent={ts:1000,type:'TEAM_KNOCK',victim:'Team-A',x:100,y:100};
const smoke:TimelineEvent={ts:5000,type:'ITEM_USE',weapon:'Smoke Grenade',playerName:'Helper',x:101,y:100};
const revive:TimelineEvent={ts:12000,type:'TEAM_REVIVE',victim:'Team-A',playerName:'Helper'};
describe('squad recovery causal order and distance',()=>{
  it('never attributes a smoke used after the revive as rescue',()=>{
    expect(deriveSquadRecoveryStatsFromTimeline([knock,{...revive,ts:4000},smoke]).squadSmokeRescues).toBe(0);
  });
  it('requires finite locations instead of assuming missing coordinates are near',()=>{
    expect(deriveSquadRecoveryStatsFromTimeline([knock,{...smoke,x:undefined,y:undefined},revive]).squadSmokeRescues).toBeNull();
    expect(deriveSquadRecoveryStatsFromTimeline([knock,{...smoke,x:NaN},revive]).squadSmokeRescues).toBeNull();
  });
  it.each(['Savage_Main','사녹'])('converts 8192 map coordinates to meters on a 4km map (%s)',(mapName)=>{
    const result=deriveSquadRecoveryStatsFromTimeline([knock,{...smoke,x:220},revive], mapName);
    expect(result.squadSmokeRescues).toBe(1);
    expect(result.smokeRescueCandidates[0].smokeDistanceM).toBe(60);
  });
  it('does not confuse names after removing hyphens',()=>{
    expect(deriveSquadRecoveryStatsFromTimeline([knock,smoke,{...revive,victim:'TeamA'}]).squadSmokeRescues).toBe(0);
  });
  it('does not cross a death and a new knock to assign a later revive to the first knock',()=>{
    const result=deriveSquadRecoveryStatsFromTimeline([knock,smoke,{ts:6000,type:'TEAM_DIED',victim:'Team-A'}, {...knock,ts:8000},revive]);
    expect(result.squadSmokeRescues).toBe(0);
  });
});


describe('personal telemetry counts and score population',()=>{
  it('does not inflate human damage rank with bots using official stats.playerId',()=>{
    const participant=(name:string,id:string,damageDealt:number)=>({attributes:{stats:{name,playerId:id,damageDealt}}});
    const humans=[participant('Other','account.other',500),participant('Me','account.me',100)];
    const bots=Array.from({length:8},(_,i)=>participant(`Bot${i}`,`ai.${i}`,0));
    const run=(participants:any[])=>new AnalysisEngine('Me','account.me',new Set(['me']),new Set(['account.me']),new Set(),new Set(),'ours')
      .run([], {gameMode:'squad'}, [], participants, {name:'Me',damageDealt:100,timeSurvived:1200,winPlace:10}, [], {}).benchmark!.breakdown!.combat;
    expect(run([...humans,...bots])).toBe(run(humans));
  });
  it('tracks simultaneous teammate knocks separately for personal smoke rescue credit',()=>{
    const engine=new AnalysisEngine('me','account.me',new Set(['me','alpha','beta']),new Set(['account.me','account.alpha','account.beta']),new Set(),new Set(),'ours');
    const state=(engine as any).state, handler=new UtilityHandler(state);
    const actor=(name:string,x:number)=>({name,accountId:`account.${name}`,location:{x,y:100,z:0}});
    for(const [name,x] of [['me',100],['alpha',200],['beta',20000]] as const) state.playerLocations.set(name,{x,y:100,z:0});
    state.teammateKnockEvents=[1000,1000];
    for(const name of ['alpha','beta']) {
      state.playerAliveStatus.set(name,'groggy');
      handler.handleEvent({_T:'LogPlayerMakeGroggy',victim:actor(name,200)},1000);
    }
    handler.handleEvent({_T:'LogPlayerUseThrowable',attackId:1,attacker:actor('me',100),weapon:{itemId:'Item_Weapon_SmokeBomb_C'}},2000);
    handler.handleEvent({_T:'LogPlayerRevive',victim:actor('beta',20000)},3000);
    expect(state.totalSmokeRescues).toBe(0);
    handler.handleEvent({_T:'LogPlayerRevive',victim:actor('alpha',200)},4000);
    expect(state.totalSmokeRescues).toBe(1);
  });
});


describe('analysis cache projection contract',()=>{
  const identity={matchId:'audit-match',platform:'steam' as const,playerId:'account.me',mode:'lite' as const,telemetryVersion:61};
  const context={mode:'full' as const,teamNames:new Set(['me']),teamAccountIds:new Set(['account.me'])};
  it('rejects an old unmarked cache whose positions may already have been sampled',()=>{
    const envelope=createTelemetryAnalyzeCacheEnvelope(identity,[]);
    const old={...envelope} as any;
    delete old.analyzeFormat;
    expect(parseTelemetryAnalyzeCacheEnvelope(old,identity)).toBeNull();
  });
  it('preserves all analysis positions over cache round trips, while display lite samples once',()=>{
    const raw=Array.from({length:100},(_,i)=>({_T:'LogPlayerPosition',_D:new Date(i*1000).toISOString(),character:{name:'enemy',accountId:'account.enemy',location:{x:i,y:100,z:0}}}));
    const full=filterTelemetryEvents(raw,context);
    const cached=parseTelemetryAnalyzeCacheEnvelope(JSON.parse(JSON.stringify(createTelemetryAnalyzeCacheEnvelope(identity,full))),identity)!;
    const restored=filterTelemetryEvents(cached,context);
    expect(restored).toEqual(full);
    expect(restored).toHaveLength(100);
    expect(filterTelemetryEvents(restored,{...context,mode:'lite'})).toHaveLength(10);
  });
  it('keeps supported throwable identity aliases through field projection',()=>{
    const [event]=filterTelemetryEvents([{_T:'LogPlayerUseThrowable',attack_id:7,projectileId:'p7'}],context);
    expect(event).toMatchObject({attack_id:7,projectileId:'p7'});
  });
});


describe('replay health and recovery scene evidence', () => {
  it.each(['recalledPlayer','recallingPlayer'])('records pending recall for singular %s and excludes the initiator',field=>{
    const {state}=positionSetup();
    new MapReplayHandler(state).handleEvent({_T:'LogPlayerRecall',[field]:{name:'enemy',accountId:'account.enemy',location:{x:100,y:100,z:0}},recaller:{name:'me'}},1000,1000);
    expect(state.mapEvents.at(-1)).toMatchObject({type:'recall_pending',name:'enemy',isTeam:false,relativeTimeMs:1000});
  });
  it('preserves measured zero health in replay positions', () => {
    const {state}=positionSetup();
    new MapReplayHandler(state).handleEvent({_T:'LogPlayerPosition',character:{name:'me',accountId:'account.me',health:0,location:{x:100,y:100,z:0}}},1000,1000);
    expect(state.mapEvents.at(-1).health).toBe(0);
  });
  it.each([
    [knock,{...revive,ts:4000},smoke],
    [knock,{...smoke,x:2000},revive],
    [knock,{...smoke,x:undefined,y:undefined},revive],
    [knock,smoke,{ts:6000,type:'TEAM_DIED',victim:'Team-A'},revive],
  ])('does not describe unrelated smoke as a successful rescue (%#)', (...timeline) => {
    const scenes=extractSquadCauseScenes([{matchId:'audit',mapName:'Baltic_Main',fullResult:{timeline:timeline as TimelineEvent[]}}]);
    expect(scenes.some(scene=>scene.type==='revive_save')).toBe(false);
  });
});

it('리플레이 기절 별칭과 재배치·착지·좌석 근거를 구분한다', () => {
  const {state}=positionSetup();
  const handler=new MapReplayHandler(state);
  const victim={name:'enemy',location:{x:100,y:200,z:300}};
  for (const event of [
    {_T:'LogPlayerMakeDBNO',victim,dBNOId:1},
    {_T:'LogPlayerRevive',victim,reviveType:'br'},
    {_T:'LogParachuteLanding',character:victim},
    {_T:'LogVehicleRide',character:victim,vehicle:{seatIndex:0}},
  ]) handler.handleEvent(event,1000,1000);
  expect(state.mapEvents).toMatchObject([
    {type:'groggy',victimZ:3,dBNOId:1}, {type:'create',name:'enemy'},
    {type:'landing',z:3}, {type:'ride',seatIndex:0}
  ]);
});

it('기록된 어시스트만 이름을 연결한다', () => {
  const {state}=positionSetup();
  state.actorNamesById = new Map([['account.a','helper']]);
  new MapReplayHandler(state).handleEvent({_T:'LogPlayerKillV2',victim:{name:'enemy'},assists_AccountId:['account.a','account.b']},1000,1000);
  expect(state.mapEvents.at(-1).assistants.map((a: any) => a.name)).toEqual(['helper',undefined]);
});

it("피해 기록의 좌표 누락과 실제 0을 저장 후에도 구분한다", () => {
  const {state} = positionSetup();
  const handler = new MapReplayHandler(state);
  for (const location of [undefined, { x: 0, y: 0, z: 0 }]) {
    handler.handleEvent({ _T: "LogPlayerTakeDamage", damage: 25, damageTypeCategory: "Damage_Gun",
      attacker: { name: "me", location }, victim: { name: "enemy" } }, 1000, 1000);
  }
  const [missing, origin] = JSON.parse(JSON.stringify(state.mapEvents));
  expect(missing).toMatchObject({ type: "damage", damage: 25, cause: "gun" });
  for (const key of ["x", "y", "z", "attackerX", "attackerY", "attackerZ"]) expect(missing).not.toHaveProperty(key);
  expect(origin).toMatchObject({ attackerX: 0, attackerY: 0, attackerZ: 0 });
});

it.each([undefined, 0, -250])('공유 원본에서 위치 및 사망 높이 %s를 구별한다', z => {
  const { state } = positionSetup();
  const handler = new MapReplayHandler(state);
  const actor = { name: 'me', location: { x: 100, y: 100, z } };
  handler.handleEvent(projectTelemetryEvent({ _T: 'LogPlayerPosition', character: actor }), 1000, 1000);
  handler.handleEvent(projectTelemetryEvent({ _T: 'LogPlayerKillV2', victim: actor }), 2000, 2000);
  const meters = z == null ? undefined : z / 100;
  expect(state.mapEvents[0].z).toBe(meters);
  expect(state.mapEvents[1].victimZ).toBe(meters);
});

it('빈 차량 객체와 좌석 0, 블루칩 요청·재투입·소생을 구분한다', () => {
  const { state } = positionSetup();
  const handler = new MapReplayHandler(state);
  const actor = { name: 'me', accountId: 'a', vehicle: { vehicleId: 'car', vehicleUniqueId: 33, seatIndex: 0 } };
  const events = [
    { _T: 'LogPlayerPosition', character: actor, vehicle: {} },
    { _T: 'LogVehicleRide', character: actor, vehicle: {} },
    { _T: 'LogPlayerRecall', recalledPlayers: [{ character: actor }] },
    { _T: 'LogPlayerRevive', victim: actor, reviveType: 'bluechip' },
    { _T: 'LogPlayerRevive', victim: actor },
  ];
  events.forEach((e, i) => handler.handleEvent(projectTelemetryEvent(e), i, i));
  expect(state.mapEvents).toMatchObject([
    { type: 'position', vehicleId: 'car', vehicleUniqueId: '33' },
    { type: 'ride', vehicle: 'car', seatIndex: 0, vehicleUniqueId: '33' },
    { type: 'recall_pending', name: 'me' }, { type: 'create', name: 'me' }, { type: 'revive' },
  ]);
});

it('동일한 처치자일 때만 마무리 무기를 대신 쓴다', () => {
  const { state } = positionSetup();
  const handler = new MapReplayHandler(state);
  for (const accountId of ['a', 'b']) handler.handleEvent({ _T: 'LogPlayerKillV2', victim: { name: 'v' },
    killer: { accountId: 'a' }, finisher: { accountId }, finishDamageInfo: { damageCauserName: 'gun' } }, 0, 0);
  expect(state.mapEvents.map((e: any) => e.weapon)).toEqual(['gun', '']);
});

it('lite 리플레이는 본인 선사망 후에도 팀 전멸 뒤 30초까지 수집한다', () => {
  const actor = (name: string) => ({ name, accountId: 'account.' + name, location: { x:100, y:200, z:0 } });
  const enemy = actor('enemy');
  const event = (ms:number, _T:string, fields = {}) => ({ _T, _D:new Date(1700000000000 + ms).toISOString(), ...fields });
  const events = [event(0,'LogMatchStart'), event(10000,'LogPlayerKill',{victim:actor('me'), killer:enemy}),
    event(50000,'LogPlayerKill',{victim:actor('mate'), killer:enemy}),
    ...[55000,80000,80001].map(t => event(t,'LogPlayerPosition',{character:enemy}))];
  const engine = new AnalysisEngine('me','account.me',new Set(['me','mate']),new Set(['account.me','account.mate']),new Set(),new Set(),'ours','lite');
  const data = engine.run(events,{mapName:'Baltic_Main',gameMode:'duo'},[],[],{name:'me',kills:0,damageDealt:0,winPlace:2},[],{avg_damage:200}).mapData!;
  expect(data.events.filter(e => e.type === 'position').map(e => e.relativeTimeMs)).toEqual([55000,80000]);
});

it.each(["full", "lite"])("엔진의 %s 종료 시각은 full에서만 내보낸다", mode => {
  const engine = new AnalysisEngine('me','account.me',new Set(['me']),new Set(['account.me']),new Set(),new Set(),'ours',mode);
  const data = engine.run([{ _T:'LogMatchStart', _D:'2026-01-01T00:00:00Z' },
    { _T:'LogMatchEnd', _D:'2026-01-01T00:01:02Z' }], {mapName:'Baltic_Main',gameMode:'solo'},[],[],
    {name:'me',kills:0,damageDealt:0,winPlace:2},[],{avg_damage:200}).mapData!;
  expect(data.matchEndMs).toBe(mode === "full" ? 62000 : undefined);
});
