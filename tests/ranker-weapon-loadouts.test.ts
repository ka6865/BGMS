import { describe, expect, it, vi } from "vitest";
import { setTimeout as wait } from "node:timers/promises";
import { collectRankerWeaponLoadouts } from "../scripts/collect_ranker_weapon_loadouts";
import { getPlacedRankers, summarizeRankerComboAccuracy, summarizeRankerLoadouts, summarizeRankerPartAccuracy } from "../lib/pubg-analysis/rankerWeaponLoadouts";

vi.mock("node:timers/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:timers/promises")>(), setTimeout: vi.fn(),
}));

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
  it("matches Steam competitive rankers who placed within the mode cut on the target KST day", () => {
    expect(getPlacedRankers(match, "match-a", "2026-12-10", rankers)).toEqual({
      playedAt: match.data.attributes.createdAt, accounts: new Set(["account.a", "account.b"]),
    });
    expect(getPlacedRankers(match, "wrong-match", "2026-12-10", rankers)).toBeNull();
    expect(getPlacedRankers(match, "match-a", "2026-12-11", rankers)).toBeNull();
    for (const override of [{ shardId: "kakao" }, { matchType: "official" }, { gameMode: "squad-fpp" }, { gameMode: "tdm" }, { isCustomMatch: true }]) {
      expect(getPlacedRankers({ ...match, data: { ...match.data, attributes: { ...match.data.attributes, ...override } } },
        "match-a", "2026-12-10", rankers)).toBeNull();
    }
    const withMode = (gameMode: string, places: number[]) => ({
      data: { ...match.data, attributes: { ...match.data.attributes, gameMode } },
      included: places.map((place, index) => participant(["account.a", "account.b", "account.c"][index], place)),
    });
    expect(getPlacedRankers(withMode("duo", [10, 11, 1]), "match-a", "2026-12-10", rankers)?.accounts)
      .toEqual(new Set(["account.a", "account.c"]));
    expect(getPlacedRankers(withMode("solo", [20, 21, 6]), "match-a", "2026-12-10", rankers)?.accounts)
      .toEqual(new Set(["account.a", "account.c"]));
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
    const top = getPlacedRankers(match, "match-a", "2026-12-10", rankers)!;
    expect(summarizeRankerLoadouts(events, "match-a", top.accounts)).toEqual([
      { weapon_name: "M416", parts: [grip, sight], votes: 1 },
      { weapon_name: "M416", parts: [], votes: 1 },
      { weapon_name: "AKM", parts: [], votes: 1 },
      { weapon_name: "파마스", parts: [], votes: 1 },
    ]);
    expect(summarizeRankerLoadouts(events.filter(event => event._T !== "LogPhaseChange"), "match-a", top.accounts)).toEqual([]);
    expect(() => summarizeRankerLoadouts(events, "wrong-match", top.accounts)).toThrow("telemetry_match_mismatch");
  });

  it("groups magazine and muzzle variants before choosing each player's most-used loadout", () => {
    const events = [
      { _T: "LogMatchDefinition", MatchId: "match.bro.official.pc-test.steam.squad.as.match-a" },
      { _T: "LogPhaseChange", _D: timestamp(20), phase: 4 },
      shot("account.a", 21, [grip, "Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C", "Item_Attach_Weapon_Muzzle_Suppressor_Large_C"]),
      shot("account.a", 22, ["Item_Attach_Weapon_Muzzle_Suppressor_SniperRifle_C", grip, "Item_Attach_Weapon_Magazine_ExtendedQuickDraw_SniperRifle_C"]),
      shot("account.a", 23, [grip, "Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C", "Item_Attach_Weapon_Muzzle_Compensator_Large_C"]),
    ];
    expect(summarizeRankerLoadouts(events, "match-a", rankers)).toEqual([
      { weapon_name: "M416", parts: [grip, "Item_Attach_Weapon_Magazine_ExtendedQuickDraw_C", "Item_Attach_Weapon_Muzzle_Suppressor_C"], votes: 1 },
    ]);
  });
});

it.each([
  { label: "deduplicates a shared single-day match and includes rank 500", options: {}, playerFailures: 0, matchFailures: 0 },
  { label: "retries once on rate limits and respects the date range cap", options: { fromDay: "2026-12-09", maxMatches: 1 }, playerFailures: 1, matchFailures: 1 },
  { label: "fails after the match retry is rate limited again", options: {}, playerFailures: 0, matchFailures: 2 },
])("$label", async ({ options, playerFailures, matchFailures }) => {
  vi.setSystemTime(new Date("2026-12-11T08:00:00Z"));
  vi.stubEnv("PUBG_API_KEY", "fixture-key");
  const shared = { type: "match", id: "match-a" };
  const old = { type: "match", id: "match-old" };
  const asset = { type: "asset", id: "asset-a" };
  const responses: Record<string, unknown> = {
    "/shards/steam/seasons": { data: [{ id: "season-a", attributes: { isCurrentSeason: true } }] },
    "/shards/pc-as/leaderboards/season-a/squad": {
      data: { type: "leaderboard", attributes: { shardId: "pc-as" } },
      included: ["account.a", "account.b", "account.other"].map((id, i) => ({ id, type: "player", attributes: { name: id, rank: 499 + i } })),
    },
    "/shards/steam/players": { data: ["account.a", "account.b"].map(id => ({ id, type: "player", relationships: { matches: { data: [old, shared] } } })) },
    "/shards/steam/matches/match-a": {
      data: { ...match.data, relationships: { assets: { data: [asset] } } },
      included: [...match.included, { ...asset, attributes: { URL: "https://telemetry-cdn.pubg.com/pc-as/asset-a-telemetry.json" } }],
    },
    "/shards/steam/matches/match-old": {
      data: { ...match.data, id: old.id, attributes: { ...match.data.attributes, createdAt: "2026-12-09T12:00:00Z" },
        relationships: { assets: { data: [{ type: "asset", id: "asset-old" }] } } },
      included: [...match.included, { type: "asset", id: "asset-old", attributes: { URL: "https://telemetry-cdn.pubg.com/pc-as/asset-old-telemetry.json" } }],
    },
    "/pc-as/asset-a-telemetry.json": [
      { _T: "LogMatchDefinition", MatchId: "match.bro.official.pc-test.steam.squad.as.match-a" },
      { _T: "LogPhaseChange", _D: timestamp(20), phase: 4 },
      shot("account.a", 25, [sight]), shot("account.b", 25, [sight]), shot("account.other", 25, [sight]),
    ],
  };
  vi.mocked(wait).mockClear();
  let playersRequested = 0;
  let newestMatchRequested = 0;
  const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.includes("/matches/")) {
      const requestedHeaders = new Headers(options?.headers);
      if (requestedHeaders.get("accept") !== "application/vnd.api+json" || requestedHeaders.has("authorization")) {
        return new Response(null, { status: 415 });
      }
    }
    if ((path.endsWith("/players") && ++playersRequested <= playerFailures)
      || (path.endsWith("/matches/match-a") && ++newestMatchRequested <= matchFailures)) {
      return new Response(null, { status: 429, headers: { "x-ratelimit-reset": String(Date.now() / 1000) } });
    }
    const body = responses[path];
    return body ? Response.json(body) : new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    const collection = collectRankerWeaponLoadouts("2026-12-10", false, options);
    if (matchFailures === 2) {
      await expect(collection).rejects.toThrow("upstream_429:/shards/steam/matches/match-a");
    } else {
      await expect(collection).resolves.toMatchObject({
        mode: "dry-run", rankerLimit: 500, matchesWithVotes: 1, votes: 2,
      });
    }
    expect(playersRequested).toBe(1 + playerFailures);
    expect(newestMatchRequested).toBe(matchFailures ? 2 : 1);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/matches/match-old"))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("-telemetry.json")).map(([url]) => url))
      .toEqual(matchFailures === 2 ? [] : ["https://telemetry-cdn.pubg.com/pc-as/asset-a-telemetry.json"]);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

describe("ranker part accuracy", () => {
  const attack = (player: string, second: number, attackId: number, attachedItems: string[]) => ({ ...shot(player, second, attachedItems), attackId, attacker: { accountId: player, teamId: 1 } });
  const enemy = { accountId: "account.enemy", teamId: 2 };
  const damage = (player: string, attackId: number, overrides: Record<string, unknown> = {}) => ({
    _T: "LogPlayerTakeDamage", _D: timestamp(30), attackId, damageTypeCategory: "Damage_Gun", damage: 12,
    attacker: { accountId: player, teamId: 1 }, victim: enemy, ...overrides,
  });
  const compensator = "Item_Attach_Weapon_Muzzle_Compensator_Large_C";
  const canonicalCompensator = "Item_Attach_Weapon_Muzzle_Compensator_C";
  const header = [
    { _T: "LogMatchDefinition", MatchId: "match.bro.official.pc-test.steam.squad.as.match-a" },
    { _T: "LogPhaseChange", _D: timestamp(20), phase: 4 },
  ];

  it("counts a late shot as a hit only when it dealt positive damage to a fully identified enemy", () => {
    const events = [...header,
      attack("account.a", 10, 1, [compensator]),
      ...[2, 3, 4, 5, 6, 7, 8, 9].map(id => attack("account.a", 21 + id, id, [compensator, grip])),
      attack("account.b", 24, 10, []), attack("account.other", 25, 11, []),
      damage("account.a", 1),
      damage("account.a", 2), damage("account.a", 2), damage("account.a", 2, { damage: 0 }),
      damage("account.a", 3, { victim: { accountId: "account.mate", teamId: 1 } }),
      damage("account.a", 4, { damageTypeCategory: "Damage_Melee" }),
      damage("account.a", 5, { damage: 0 }),
      damage("account.a", 6, { damage: undefined }),
      damage("account.a", 7, { victim: { accountId: "account.enemy" } }),
      damage("account.a", 8, { attacker: { accountId: "account.a" } }),
      damage("account.a", 9, { victim: { teamId: 2 } }),
      damage("account.b", 10), damage("account.other", 11),
    ];
    const rows = summarizeRankerPartAccuracy(events, "match-a", rankers);
    const find = (slot: string, part: string | null) => rows.find(row => row.weapon_name === "M416" && row.slot === slot && row.part === part);
    // 2번 탄만 명중(산탄처럼 피해가 여러 번이어도 1건). 0·누락 피해, 같은 팀, 팀·피해자 정보 누락은 명중이 아니다.
    expect(find("Muzzle", canonicalCompensator)).toEqual({ weapon_name: "M416", slot: "Muzzle", part: canonicalCompensator, shots: 8, hits: 1, players: 1 });
    expect(find("Muzzle", null)).toMatchObject({ shots: 1, hits: 1, players: 1 });
    expect(find("Lower", grip)).toMatchObject({ shots: 8, hits: 1, players: 1 });
    expect(rows.filter(row => row.slot === "Muzzle").reduce((total, row) => total + row.shots, 0)).toBe(9);
    expect(() => summarizeRankerPartAccuracy(events, "wrong-match", rankers)).toThrow("telemetry_match_mismatch");
  });

  it("groups combinations per basis during collection so one player counts once per match", () => {
    const events = [...header,
      attack("account.a", 21, 1, [compensator, grip]),
      attack("account.a", 22, 2, [compensator, grip, sight]),
      attack("account.a", 23, 3, [compensator]),
      attack("account.b", 24, 4, [compensator, grip]),
      damage("account.a", 2), damage("account.b", 4),
    ];
    const rows = summarizeRankerComboAccuracy(events, "match-a", rankers);
    const find = (basis: string, parts: (string | null)[]) => rows.find(row => row.basis === basis && JSON.stringify(row.parts) === JSON.stringify(parts));
    // account.a가 경기 중 조준기를 바꿔도 총구+손잡이 기준에서는 한 번만 센다.
    expect(find("Muzzle,Lower", [canonicalCompensator, grip])).toEqual({ weapon_name: "M416", basis: "Muzzle,Lower", parts: [canonicalCompensator, grip], shots: 3, hits: 2, players: 2 });
    expect(find("Muzzle,Lower", [canonicalCompensator, null])).toMatchObject({ shots: 1, hits: 0, players: 1 });
    expect(find("Muzzle,Lower,Stock", [canonicalCompensator, grip, null])).toMatchObject({ shots: 3, players: 2 });
    expect(find("", [grip, canonicalCompensator])).toMatchObject({ shots: 2, hits: 1, players: 2 });
    expect(find("", [grip, canonicalCompensator, sight])).toMatchObject({ shots: 1, hits: 1, players: 1 });
    // 같은 선수가 다른 경기에서 다시 나오면 선수·경기 단위로 따로 센다(고유 선수 ID는 저장하지 않는다).
    const second = summarizeRankerComboAccuracy(events.map(event => event._T === "LogMatchDefinition" ? { ...event, MatchId: "match.bro.official.pc-test.steam.squad.as.match-b" } : event), "match-b", rankers);
    expect(second.find(row => row.basis === "Muzzle,Lower" && row.parts[1] === grip)?.players).toBe(2);
  });
});
