import { describe, expect, it, vi } from "vitest";
import { collectRankerWeaponLoadouts } from "../scripts/collect_ranker_weapon_loadouts";
import { getTopFiveRankers, summarizeRankerLoadouts } from "../lib/pubg-analysis/rankerWeaponLoadouts";

const rankers = new Set(["account.a", "account.b", "account.c"]);
const participant = (playerId: string, winPlace: number) => ({ type: "participant", attributes: { stats: { playerId, winPlace } } });
const match = {
  data: { id: "match-a", type: "match", attributes: { shardId: "steam", gameMode: "squad", matchType: "competitive", isCustomMatch: false, createdAt: "2026-12-10T12:00:00Z" } },
  included: [participant("account.a", 5), participant("account.b", 1), participant("account.c", 6), participant("account.other", 2)],
};
const timestamp = (second: number) => `2026-12-10T12:00:${String(second).padStart(2, "0")}Z`;
const shot = (player: string, second: number, attachedItems: unknown, itemId = "Item_Weapon_HK416_C") => ({
  _T: "LogPlayerAttack", _D: timestamp(second), attackType: "Weapon",
  attacker: { accountId: player }, weapon: { itemId, attachedItems },
});
const grip = "Item_Attach_Weapon_Lower_ThumbGrip_C";
const sight = "Item_Attach_Weapon_Upper_DotSight_01_C";

describe("ranker weapon loadouts", () => {
  it("matches only Steam squad competitive rankers who placed in the top five on the target KST day", () => {
    expect(getTopFiveRankers(match, "match-a", "2026-12-10", rankers)).toEqual({
      playedAt: match.data.attributes.createdAt, accounts: new Set(["account.a", "account.b"]),
    });
    expect(getTopFiveRankers(match, "wrong-match", "2026-12-10", rankers)).toBeNull();
    expect(getTopFiveRankers(match, "match-a", "2026-12-11", rankers)).toBeNull();
    for (const override of [{ shardId: "kakao" }, { matchType: "official" }, { gameMode: "duo" }, { isCustomMatch: true }]) {
      expect(getTopFiveRankers({ ...match, data: { ...match.data, attributes: { ...match.data.attributes, ...override } } },
        "match-a", "2026-12-10", rankers)).toBeNull();
    }
  });

  it("uses observed late combinations once per ranker and weapon, with the latest shot breaking a tie", () => {
    const events = [
      { _T: "LogMatchDefinition", MatchId: "match.bro.official.pc-test.steam.squad.as.match-a" },
      { _T: "LogPhaseChange", _D: timestamp(20), phase: 4 },
      shot("account.a", 1, []), shot("account.a", 2, []), shot("account.a", 3, []),
      shot("account.a", 22, [sight, grip]), shot("account.a", 23, [grip, sight]),
      shot("account.a", 24, [grip]), shot("account.a", 25, []), shot("account.a", 26, ["unknown"]),
      shot("account.b", 22, [sight]), shot("account.b", 23, [grip, sight], "Item_Weapon_DuncansHK416_C"),
      shot("account.b", 24, []),
      shot("account.b", 25, [], "Item_Weapon_AKM_C"),
      shot("account.b", 25, [], "Item_Weapon_FAMASG2_C"),
      shot("account.c", 24, [grip]),
      shot("account.a", 25, [grip], "Item_Weapon_C4_C"),
    ];
    const top = getTopFiveRankers(match, "match-a", "2026-12-10", rankers)!;
    expect(summarizeRankerLoadouts(events, "match-a", top.accounts)).toEqual([
      { weapon_name: "M416", parts: [grip, sight], votes: 1 },
      { weapon_name: "M416", parts: [], votes: 1 },
      { weapon_name: "AKM", parts: [], votes: 1 },
      { weapon_name: "파마스", parts: [], votes: 1 },
    ]);
    expect(summarizeRankerLoadouts(events.filter(event => event._T !== "LogPhaseChange"), "match-a", top.accounts)).toEqual([]);
    expect(() => summarizeRankerLoadouts(events, "wrong-match", top.accounts)).toThrow("telemetry_match_mismatch");
  });
});

it("collects a shared match and its telemetry only once, counting both eligible rankers in dry-run", async () => {
  vi.setSystemTime(new Date("2026-12-11T08:00:00Z"));
  vi.stubEnv("PUBG_API_KEY", "fixture-key");
  const shared = { type: "match", id: "match-a" };
  const asset = { type: "asset", id: "asset-a" };
  const responses: Record<string, unknown> = {
    "/shards/steam/seasons": { data: [{ id: "season-a", attributes: { isCurrentSeason: true } }] },
    "/shards/pc-as/leaderboards/season-a/squad": {
      data: { type: "leaderboard", attributes: { shardId: "pc-as" } },
      included: ["account.a", "account.b"].map((id, i) => ({ id, type: "player", attributes: { name: id, rank: i + 1 } })),
    },
    "/shards/steam/players": { data: ["account.a", "account.b"].map(id => ({ id, type: "player", relationships: { matches: { data: [shared] } } })) },
    "/shards/steam/matches/match-a": {
      data: { ...match.data, relationships: { assets: { data: [asset] } } },
      included: [...match.included, { ...asset, attributes: { URL: "https://telemetry-cdn.pubg.com/pc-as/asset-a-telemetry.json" } }],
    },
    "/pc-as/asset-a-telemetry.json": [
      { _T: "LogMatchDefinition", MatchId: "match.bro.official.pc-test.steam.squad.as.match-a" },
      { _T: "LogPhaseChange", _D: timestamp(20), phase: 4 },
      shot("account.a", 25, [sight]), shot("account.b", 25, [sight]),
    ],
  };
  const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
    if (new URL(url).pathname.includes("/matches/")) {
      const requestedHeaders = new Headers(options?.headers);
      if (requestedHeaders.get("accept") !== "application/vnd.api+json" || requestedHeaders.has("authorization")) {
        return new Response(null, { status: 415 });
      }
    }
    const body = responses[new URL(url).pathname];
    return body ? Response.json(body) : new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    await expect(collectRankerWeaponLoadouts("2026-12-10", false)).resolves.toMatchObject({
      mode: "dry-run", matchesWithVotes: 1, votes: 2,
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
