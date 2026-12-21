import { describe, expect, it } from "vitest";
import { SquadLinks, summarizeSquadLinks } from "@/lib/pubg-analysis/squadLinks";
import { SquadObservationCollector } from "@/lib/pubg-analysis/squadObservations";
import { SquadFocusFireCollector } from "@/lib/pubg-analysis/squadFocusFire";
import { buildSquadReview, squadContributions } from "@/lib/pubg-analysis/squadReview";

const actor = (accountId:string, x=10000) => ({
  accountId, teamId:accountId === "enemy" ? 2 : 1, health:100, location:{x,y:10000,z:0},
});
const names = ["Charlie", "Alpha", "Bravo"];
function collect(matchId:string, recall=false) {
  const team = new Set(["c","a","b"]);
  const links = new SquadLinks(team);
  const obs = new SquadObservationCollector(team,"squad",links);
  const focus = new SquadFocusFireCollector(team,"squad",5000,links);
  function push(ts:number, _T:string, rest={}) {
    const e = {_T,...rest};
    obs.observe(e,ts);
    focus.observe(e,ts);
  }
  push(0,"LogMatchStart");
  for (const [i,id] of ["c","c","a","b"].entries()) {
    push(10+i,"LogPlayerTakeDamage",{attacker:actor(id),victim:actor("enemy"),damage:10,damageTypeCategory:"Damage_Gun"});
  }
  push(100,"LogPlayerMakeGroggy",{attacker:actor("enemy"),victim:actor("a")});
  for (const attackId of [1,2]) push(200,"LogPlayerUseThrowable",{attackId,attacker:actor("b"), weaponId:"SmokeBomb"});
  push(300,"LogPlayerUseThrowable",{attacker:actor("c",30000),weaponId:"SmokeBomb"});
  push(400,"LogPlayerKillV2",{killer:actor("b"),victim:actor("enemy")});
  for (const ts of [5000,5001]) push(ts,"LogPlayerRevive",{reviver:actor("c"),victim:actor("a")});
  if (recall) push(6000,"LogPlayerRecall",{character:actor("a")});
  push(7000,"LogMatchEnd");
  return {matchId, fullResult:{squadObservation:obs.result(), squadFocusFire:focus.result(),
    team:names.map(name=>({name,playerId:name[0].toLowerCase()}))}};
}
describe("스쿼드 개인 관계",()=>{
  it("연막과 소생 주체를 구분하고 중복 탄환·투척·소생 이벤트는 한 번만 센다",()=>{
    const m=collect("one");
    const links=summarizeSquadLinks([m,m,collect("two",true),{matchId:"old",fullResult:{}}], names);
    expect(links.filter(l=>l.kind==="focus")).toHaveLength(3);
    expect(links).toContainEqual({kind:"focus",from:"Alpha",to:"Charlie",count:1,matches:1});
    expect(links).toContainEqual({kind:"revive",from:"Charlie",to:"Alpha",count:2,matches:2});
    expect(links).toContainEqual({kind:"smoke",from:"Bravo",to:"Alpha",count:2,matches:2});
    expect(links).toContainEqual({kind:"trade",from:"Bravo",to:"Alpha",count:2,matches:2});
    expect(links).toHaveLength(6);
    const review=buildSquadReview([m,collect("two")], names, []);
    const result=squadContributions(review);
    expect(result.pair).toContain("5초");
    expect(result.praise.get("Charlie")).toContain("Alpha 소생 2회");
    expect(JSON.stringify(m.fullResult.squadObservation.links)).not.toContain("enemy");
  });
  it("기존 캐시와 잘못된 신원 및 비호환 집중사격 표본은 제외한다",()=>{
    const m=collect("one");
    m.fullResult.squadFocusFire.windowMs=3000;
    expect(summarizeSquadLinks([m],names).some(l=>l.kind==="focus")).toBe(false);
    expect(summarizeSquadLinks([m],["Alpha","Bravo","Other"])).toEqual([]);
    delete m.fullResult.squadObservation.links;
    expect(summarizeSquadLinks([m],names)).toEqual([]);
  });
});
