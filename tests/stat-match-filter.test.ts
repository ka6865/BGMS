import { describe, expect, it } from "vitest";
import { classifyMatchMode, filterRenderableMatches } from "@/lib/stats/statsPageModel";
import { isAiOrBotMatch } from "@/lib/pubg-analysis/matchEligibility";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";

const matches: MatchSummaryData[] = [
  {
    matchId: "ranked-1",
    gameMode: "squad-fpp",
    matchType: "competitive",
    mapName: "Baltic_Main",
  },
  {
    matchId: "casual-1",
    gameMode: "squad",
    matchType: "airoyale",
    mapName: "Baltic_Main",
  },
  {
    matchId: "tdm-1",
    gameMode: "squad-fpp",
    matchType: "official",
    mapName: "PillarCompound_Main",
  },
  {
    matchId: "normal-1",
    gameMode: "duo",
    matchType: "official",
    mapName: "Desert_Main",
  },
  {
    matchId: "missing-1",
    gameMode: "squad-fpp",
    matchType: "competitive",
    mapName: "Baltic_Main",
  },
] as MatchSummaryData[];

describe("recent match classification and filtering", () => {
  it("treats competitive matchType as ranked even when gameMode has no ranked marker", () => {
    expect(classifyMatchMode({ gameMode: "squad-fpp", matchType: "competitive" })).toBe("ranked");
  });

  it("does not label an unresolved historical match type as normal", () => {
    expect(classifyMatchMode({ gameMode: "squad-fpp", matchType: "unknown" })).toBe("unknown");
    expect(classifyMatchMode({ gameMode: "squad-fpp", matchType: "unavailable" })).toBe("unavailable");
  });

  it("classifies airoyale and ai-match matchType as casual", () => {
    expect(classifyMatchMode({ gameMode: "squad", matchType: "airoyale" })).toBe("casual");
    expect(classifyMatchMode({ gameMode: "squad-ai", matchType: "official" })).toBe("casual");
  });

  it.each([
    ["ranked-ai", "official"],
    ["tdm-ai", "official"],
    ["squad-bot", "official"],
  ])("classifies %s as casual before ranked/TDM precedence", (gameMode, matchType) => {
    expect(classifyMatchMode({ gameMode, matchType })).toBe("casual");
  });

  it.each([
    ["AI", true],
    ["ai-match", true],
    ["aimatch", true],
    ["AIROYale", true],
    ["bot", true],
    ["bot-match", true],
    ["BotMatch", true],
    ["notairoyale", false],
    ["robotic", false],
  ])("recognizes concrete AI/bot label variant %s without substring false positives", (label, expected) => {
    expect(isAiOrBotMatch({ gameMode: label })).toBe(expected);
  });

  it("uses known TDM map names when the game mode is recorded as a normal squad mode", () => {
    expect(classifyMatchMode({ gameMode: "tdm", matchType: "official" })).toBe("tdm");
    expect(classifyMatchMode({ gameMode: "squad-fpp", matchType: "official", mapName: "PillarCompound_Main" })).toBe("tdm");
    expect(classifyMatchMode({ gameMode: " squad-fpp ", matchType: "official", mapName: "  italy_tdm_main " })).toBe("tdm");
  });

  it.each([
    ["mordor-fpp", "event", "Paradise_M_Main", "demolition"],
    ["mordor-fpp", "event", "Hacienda_M_Main", "demolition"],
    ["squad-fpp", "official", "  PARADISE_M_MAIN ", "demolition"],
    ["ibr", "event", "Neon_Main", "ibr"],
    ["tdm", "arcade", "DihorOtok_Main", "tdm"],
    ["future-mode", "event", "Tiger_Main", "arcade"],
    ["squad", "official", "Neon_Main", "normal"],
    ["squad-fpp", "competitive", "DihorOtok_Main", "ranked"],
    ["squad-fpp", "official", "Tiger_Main", "normal"],
    ["tdm-ai", "event", "Tiger_Main", "casual"],
  ])("uses mode/type evidence for %s / %s / %s", (gameMode, matchType, mapName, expected) => {
    expect(classifyMatchMode({ gameMode, matchType, mapName })).toBe(expected);
  });

  it("includes arcade subtypes in the arcade filter and keeps the TDM shortcut", () => {
    const demolition = { ...matches[3], matchId: "demolition", gameMode: "mordor-fpp", matchType: "event", mapName: "Paradise_M_Main" };
    const intense = { ...matches[3], matchId: "ibr", gameMode: "ibr", matchType: "event", mapName: "Neon_Main" };
    const ready = [...matches, demolition, intense];
    expect(filterRenderableMatches(ready, ["missing-1"], "arcade").map(match => match.matchId)).toEqual(["tdm-1", "demolition", "ibr"]);
    expect(filterRenderableMatches(ready, ["missing-1"], "tdm").map(match => match.matchId)).toEqual(["tdm-1"]);
    expect(filterRenderableMatches(ready, ["missing-1"], "normal").map(match => match.matchId)).toEqual(["casual-1", "normal-1"]);
  });

  it("filters by classified mode and never renders missing summaries", () => {
    expect(filterRenderableMatches(matches, ["missing-1"], "ranked").map((match) => match.matchId)).toEqual(["ranked-1"]);
    expect(filterRenderableMatches(matches, ["missing-1"], "tdm").map((match) => match.matchId)).toEqual(["tdm-1"]);
    expect(filterRenderableMatches(matches, ["missing-1"], "casual").map((match) => match.matchId)).toEqual(["casual-1"]);
    expect(filterRenderableMatches(matches, ["missing-1"], "normal").map((match) => match.matchId)).toEqual(["casual-1", "normal-1"]);
  });
});
