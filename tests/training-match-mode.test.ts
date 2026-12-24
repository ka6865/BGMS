import { expect, it } from "vitest";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import { getMapDisplayName } from "@/lib/stats/mapDisplayName";
import { selectRecentMatches } from "@/lib/stats/recentMatchOverview";
import { classifyMatchMode } from "@/lib/stats/statsPageModel";

it("훈련장 경기는 일반전으로 분류하지 않고 최근 경기 집계에서 뺀다", () => {
  const training = { matchId: "t", gameMode: "squad", matchType: "trainingroom", mapName: "Range_Main" } as MatchSummaryData;
  const official = { matchId: "o", gameMode: "squad", matchType: "official", mapName: "Baltic_Main" } as MatchSummaryData;
  expect(classifyMatchMode(training)).toBe("arcade");
  expect(classifyMatchMode(official)).toBe("normal");
  const selected = selectRecentMatches({ matchIds: ["t", "o"], summaries: { t: training, o: official }, summaryStatus: "ready" });
  expect(selected.matches.map((match) => match.matchId)).toEqual(["o"]);
  expect(getMapDisplayName("Range_Main")).toBe("훈련장");
});
