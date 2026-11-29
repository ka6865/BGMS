import { buildRepeatKillerOrdinals } from "@/lib/stats/repeatKillerDeaths";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";

function match(matchId: string, createdAt: string, killer: string | null, killerIsBot = false): MatchSummaryData {
  return { matchId, createdAt, ...(killer === null ? {} : { death: { killer, killerIsBot } }) } as unknown as MatchSummaryData;
}

describe("같은 상대 반복 사망 순번", () => {
  it("시간 순으로 세고 2번째부터만 표시한다(대소문자 무시, 봇·사망 없음 제외)", () => {
    const ordinals = buildRepeatKillerOrdinals([
      match("m3", "2026-11-03T00:00:00Z", "rival"),
      match("m1", "2026-11-01T00:00:00Z", "Rival"),
      match("m2", "2026-11-02T00:00:00Z", "Other"),
      match("m4", "2026-11-04T00:00:00Z", "Rival"),
      match("m5", "2026-11-05T00:00:00Z", "BotGuy", true),
      match("m6", "2026-11-06T00:00:00Z", "BotGuy", true),
      match("m7", "2026-11-07T00:00:00Z", null),
    ]);
    expect([...ordinals]).toEqual([["m3", 2], ["m4", 3]]);
  });
});
