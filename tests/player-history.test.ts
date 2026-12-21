import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { playerHistory } from "@/lib/pubg/playerHistory.server";
import { buildTelemetryPlayerKey } from "@/lib/pubg-analysis/telemetryCacheKey";

const account = "account.original";
const row = {platform:"steam", player_id:"old", account_id:account, match_id:"m1"};
function db(rows: unknown[], hidden=false) {
  return {from: (table: string) => {
    const q: any = {};
    for (const method of ["select","eq","in","gte","order"]) q[method] = vi.fn(()=>q);
    q.limit = () => ({data:rows});
    q.maybeSingle = () => ({data:table === "pubg_player_cache" ? {id:account} :
      {value:JSON.stringify(hidden ? [{platform:"steam",nickname:"old"}] : [])}});
    return q;
  }} as unknown as SupabaseClient;
}
describe("닉변 경기별 계정 검증",()=>{
  it("매치별 원래 닉네임을 사용하고 다른 플랫폼과 재사용된 닉네임을 제외한다",async()=>{
    const owner=await playerHistory(db([row,{...row,match_id:"m2",player_id:"new"},
      {...row,match_id:"m3",account_id:"account.reused"},{...row,match_id:"m4",platform:"kakao"}]),"steam","New",["m1","m2","m3","m4"]);
    expect(owner.at("m1")).toBe("old");
    expect(["m2","m3","m4"].map(owner.at)).toEqual(["new","new","new"]);
    expect(owner.accepts("m1",{playerId:account})).toBe(true);
    expect(owner.accepts("m1",{playerId:buildTelemetryPlayerKey(account)})).toBe(true);
    expect(owner.accepts("m1",{})).toBe(false);
    expect(owner.accepts("m1",{playerId:account,accountId:"account.other"})).toBe(false);
    expect(owner.accepts("m2",{playerId:"account.other"})).toBe(false);
  });
  it("중복 신원과 비공개 과거 이름은 확장하지 않는다",async()=>{
    expect((await playerHistory(db([row,{...row,player_id:"another"}]),"steam","new","recent")).aliases).toEqual(["new"]);
    expect((await playerHistory(db([row],true),"steam","new","comparison")).aliases).toEqual(["new"]);
  });
});
