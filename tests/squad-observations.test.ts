import { describe, expect, it } from 'vitest';
import { SquadObservationCollector, aggregateSquadObservations, repeatedFirstKnocks } from '@/lib/pubg-analysis/squadObservations';
const actor=(accountId:string,x=10000)=>({accountId,location:{x,y:10000,z:0}});
const team=new Set(['a','b','c','d']);
const event=(_T:string,fields:Record<string,unknown>={})=>({_T,...fields});
const knock=(attacker='enemy',victim='a')=>event('LogPlayerMakeGroggy',{attacker:actor(attacker),victim:actor(victim)});
const kill=(victim='enemy',killer='b')=>event('LogPlayerKillV2',{killer:actor(killer),victim:actor(victim)});
function collect(events:Array<[number,Record<string,unknown>]>){
  const c=new SquadObservationCollector(team,'squad');c.observe(event('LogMatchStart'),0);
  events.forEach(([ts,e])=>c.observe(e,ts));c.observe(event('LogMatchEnd'),100000);return c.result();
}
describe('team observations independent of requester',()=>{
  it('observes a duo team with the same rules',()=>{
    const c=new SquadObservationCollector(new Set(['a','b']),'duo');c.observe(event('LogMatchStart'),0);
    c.observe(knock(),1000);c.observe(kill(),3000);c.observe(event('LogMatchEnd'),100000);
    expect(c.result()).toMatchObject({status:'observed',knocks:1,tradeKills:1,tradeLatencyTotalMs:2000});
  });
  it('counts all team knocks and only trades against the same knocker, once per life',()=>{
    const result=collect([[1000,knock()],[1001,knock()],[2000,kill('other')],[3000,kill()],[3001,{...kill(),_T:'LogPlayerKill'}]]);
    expect(result).toMatchObject({scope:'squad',status:'observed',knocks:1,tradeKills:1,tradeLatencyTotalMs:2000});
  });
  it.each([0,29999,30000])('uses the exclusive 30s trade boundary (%s)',delay=>{
    expect(collect([[1000,knock()],[1000+delay,kill()]]).tradeKills).toBe(delay<30000?1:0);
  });
  it('counts only enemy knocks within 100m as tradeable and credits trades to them',()=>{
    // 기본 actor는 같은 위치라 0m다. 공격자를 200m(20000cm) 떨어뜨리면 잡을 수 있었던 기절이 아니다.
    const far=event('LogPlayerMakeGroggy',{attacker:actor('sniper',30000),victim:actor('c')});
    const zone=event('LogPlayerMakeGroggy',{victim:actor('d'),damageTypeCategory:'Damage_BlueZone'});
    const result=collect([[1000,knock()],[1500,far],[1600,zone],[3000,kill()],[4000,kill('sniper')]]);
    expect(result).toMatchObject({knocks:3,tradeKills:2,eligibleKnocks:1,eligibleTradeKills:1});
  });
  it('falls back to the event distance and holds tradeable counts without any distance',()=>{
    const bare=(distance?:number)=>event('LogPlayerMakeGroggy',{attacker:{accountId:'enemy'},victim:{accountId:'a'},...(distance===undefined?{}:{distance})});
    expect(collect([[1000,bare(9000)],[2000,kill()]])).toMatchObject({eligibleKnocks:1,eligibleTradeKills:1});
    expect(collect([[1000,bare(15000)],[2000,kill()]])).toMatchObject({tradeKills:1,eligibleKnocks:0,eligibleTradeKills:0});
    expect(collect([[1000,bare()],[2000,kill()]])).toMatchObject({status:'observed',tradeKills:1,eligibleKnocks:null,eligibleTradeKills:null});
  });
  it('does not call a self-kill after revival a teammate trade',()=>{
    const result=collect([[1000,knock()],[2000,event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')})],[3000,kill('enemy','a')]]);
    expect(result).toMatchObject({revives:1,tradeKills:0});
  });
  it('uses team knocks for recovery and preserves smoke timing/distance/life identity',()=>{
    const smoke=event('LogPlayerUseThrowable',{attacker:actor('b'),weapon:{itemId:'Item_Weapon_SmokeBomb_C'},attackId:1});
    const revive=event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')});
    expect(collect([[1000,knock()],[2000,smoke],[3000,revive],[3001,revive]])).toMatchObject({knocks:1,revives:1,smokeRescues:1});
    expect(collect([[1000,knock()],[2000,revive],[3000,smoke]])).toMatchObject({revives:1,smokeRescues:0});
    expect(collect([[1000,knock()],[2000,{...smoke,attacker:actor('b',30000)}],[3000,revive]])).toMatchObject({smokeRescues:0});
  });
  it('holds smoke attribution when the relevant distance is missing',()=>{
    const result=collect([[1000,knock()],[2000,event('LogPlayerUseThrowable',{attacker:{accountId:'b'},weapon:{itemId:'SmokeBomb'}})],[3000,event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')})]]);
    expect(result).toMatchObject({status:'observed',knocks:1,revives:1,smokeRescues:null});
  });
  it('does not attach a later life revive to a previous knock',()=>{
    const result=collect([[1000,knock()],[2000,kill('a','enemy')],[3000,event('LogPlayerRedeployBRStart',{characters:[{character:actor('a')}]})],[4000,knock()],[5000,event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')})]]);
    expect(result).toMatchObject({knocks:2,revives:1});
  });
  it.each(['recallingPlayer', 'recalledPlayer'])('resets the returned life from singular %s, without resetting the recaller', field=>{
    const result=collect([[1000,knock()],[1500,knock('other','c')],[2000,kill('a','enemy')],[3000,event('LogPlayerRecall',{[field]:actor('a'),recaller:actor('c')})],[4000,knock()],[5000,event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')})],[6000,event('LogPlayerRevive',{victim:actor('c'),reviver:actor('d')})]]);
    expect(result).toMatchObject({status:'observed',knocks:3,revives:2});
  });
  it('accepts the canonical playerId actor alias including an empty accountId',()=>{
    const alias=(playerId:string)=>({playerId,accountId:''});
    expect(collect([[1000,event('LogPlayerMakeGroggy',{attacker:alias('enemy'),victim:alias('a')})],[2000,event('LogPlayerRevive',{victim:alias('a'),reviver:alias('b')})],[3000,event('LogPlayerKillV2',{killer:alias('b'),victim:alias('enemy')})]])).toMatchObject({status:'observed',knocks:1,revives:1,tradeKills:1,tradeLatencyTotalMs:2000});
  });
  it('holds a revive without its knock instead of reporting an observed zero',()=>{
    expect(collect([[1000,event('LogPlayerRevive',{victim:actor('a'),reviver:actor('b')})]])).toMatchObject({status:'missing',knocks:null,issues:['missing_knock_for_revive']});
  });
  it('withholds incomplete telemetry but preserves complete observed zeros',()=>{
    const c=new SquadObservationCollector(team,'squad');c.observe(event('LogMatchStart'),0);c.observe(knock(),1000);
    expect(c.result()).toMatchObject({status:'missing',knocks:null});
    expect(collect([])).toMatchObject({status:'observed',knocks:0,revives:0,tradeKills:0});
  });
  it('aggregates latency by event count, deduplicates matches, holds old/mixed/wrong-team records',()=>{
    const a=collect([[1000,knock()],[3000,kill()]]);
    const b=collect([[1000,knock()],[5000,kill()],[6000,knock('other','c')],[14000,kill('other')]]);
    const rows=[{matchId:'1',observation:a},{matchId:'2',observation:b}];
    expect(aggregateSquadObservations([...rows,rows[0]])).toMatchObject({knocks:3,tradeKills:3,avgTradeLatency:14000/3});
    for(const bad of [undefined,{...b,version:0},{...b,teamAccountIds:['a','b','c','outsider']}])
      expect(aggregateSquadObservations([rows[0],{matchId:'2',observation:bad}])).toMatchObject({status:'missing',knocks:null,avgTradeLatency:null});
  });
});
describe('tradeable knock aggregation',()=>{
  const base={version:1,scope:'squad' as const,teamAccountIds:['a','b'],status:'observed' as const,issues:[],knocks:6,revives:2,smokeRescues:0,tradeKills:2,tradeLatencyTotalMs:20000};
  it('sums tradeable knocks only over matches that recorded them',()=>{
    const result=aggregateSquadObservations([
      {matchId:'m1',observation:{...base,eligibleKnocks:4,eligibleTradeKills:1}},
      {matchId:'m2',observation:base},
    ]);
    expect(result).toMatchObject({status:'observed',matchCount:2,knocks:12,eligibleMatchCount:1,eligibleKnocks:4,eligibleTradeKills:1});
    expect(aggregateSquadObservations([{matchId:'m2',observation:base}])).toMatchObject({eligibleMatchCount:0,eligibleKnocks:null});
  });
  it('sums knock responses only over matches that recorded them',()=>{
    const response={knocks:6,credits:3.5,responded:3,revives:2,trades:2,both:1,resolvedByTeam:0,impossible:2,alreadyResolved:0,noResult:1,unmeasured:0,assessable:4};
    const rows=[{matchId:'m1',observation:{...base,knockResponse:response}},{matchId:'m2',observation:{...base,knockResponse:response}},{matchId:'m3',observation:base}];
    expect(aggregateSquadObservations(rows).knockResponse).toEqual({matchCount:2,credits:7,assessable:8,responded:6,revives:4,trades:4,both:2,impossible:4});
    expect(aggregateSquadObservations([rows[2]]).knockResponse).toBeNull();
    expect(aggregateSquadObservations([{matchId:'m1',observation:{...base,knockResponse:{...response,credits:9}}}]).knockResponse).toBeNull();
  });
  it('rejects tradeable counts that exceed their parents',()=>{
    expect(aggregateSquadObservations([{matchId:'m1',observation:{...base,eligibleKnocks:7,eligibleTradeKills:0}}]).status).toBe('missing');
    expect(aggregateSquadObservations([{matchId:'m1',observation:{...base,eligibleKnocks:4,eligibleTradeKills:3}}]).status).toBe('missing');
  });
});

describe('반복해서 먼저 기절한 기록',()=>{
  const match=(firstKnocks?:Array<[number,number,number]>)=>({...collect([]),...(firstKnocks?{firstKnocks}:{})});
  it('5판·5번·팀 무너짐 3번·균등 몫의 1.3배를 모두 넘을 때만 횟수를 낸다',()=>{
    const repeated=Array.from({length:5},(_,i)=>match(i<3?[[0,1,1]]:[[0,1,0]]));
    expect([...repeatedFirstKnocks(repeated)]).toEqual([['a',{matchCount:5,count:5,collapsed:3}]]);
    expect(repeatedFirstKnocks(repeated.slice(0,4)).size).toBe(0);
    // 팀이 무너진 적이 적으면 말하지 않는다.
    expect(repeatedFirstKnocks([...repeated.slice(0,2),match([[0,1,0]]),match([[0,1,0]]),match([[0,1,0]])]).size).toBe(0);
    // 모두 비슷하게 먼저 눕는 팀은 한 사람을 집지 않는다.
    expect(repeatedFirstKnocks(Array.from({length:5},()=>match([[0,1,1],[1,1,1],[2,1,1],[3,1,1]]))).size).toBe(0);
    // 이전 계산 경기는 판수로 세지 않는다.
    expect(repeatedFirstKnocks([...repeated.slice(0,4),match(),match()]).size).toBe(0);
  });
});
