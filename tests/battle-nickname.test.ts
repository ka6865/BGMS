import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/pubg/battle/route";

const history = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/pubg/privatePlayerGuard", () => ({ blockPrivatePlayer: async () => null }));
vi.mock("@/lib/pubg/playerHistory.server", () => ({
  playerHistory: async () => ({ account: "account.one", names: history, aliases: ["new", ...history.values()] }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from(table: string) {
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, limit: () => query,
        data: table === "pubg_player_cache" ? [] : [
          { match_id: "verified", player_id: "old", damage: 100, kills: 1 },
          { match_id: "reused", player_id: "new", damage: 999, kills: 9 },
        ],
      };
      return query;
    },
  }),
}));

it("전적 비교는 계정의 경기 기록이 비어도 닉네임만으로 타인의 표본을 가져오지 않는다", async () => {
  const request = new Request("http://localhost/api/pubg/battle?nick1=new&platform1=steam&nick2=other&platform2=steam");
  expect((await GET(request)).status).toBe(404);
  history.set("verified", "old");
  expect(await (await GET(request)).json()).toMatchObject({ availableMatchCount1: 1, comparisonMatchCount: 1 });
});
