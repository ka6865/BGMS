import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerClient,
  mockReadPubgCache,
  mockWritePubgCache,
  mockFetch,
  mockAfter,
} = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockReadPubgCache: vi.fn(),
  mockWritePubgCache: vi.fn(),
  mockFetch: vi.fn(),
  mockAfter: vi.fn(),
}));

vi.mock("@/lib/server/serviceRoleSupabase.server", () => ({
  createServiceRoleSupabase: mockCreateServerClient,
}));

vi.mock("@/lib/pubg/responseCache", () => ({
  buildPlayerCacheKey: (platform: string, nickname: string, season: string | null) =>
    `player:${platform}:${nickname.toLowerCase()}:${season || "current"}`,
  buildPlayerRefreshLockKey: (platform: string, nickname: string) =>
    `refresh:${platform.trim().toLowerCase()}:${nickname.trim().toLowerCase()}`,
  claimForceRefresh: vi.fn(),
  readPubgCache: mockReadPubgCache,
  writePubgCache: mockWritePubgCache,
  // 시즌 목록 공유 캐시는 비어 있는 것으로 두어 /seasons 조회 경로를 그대로 검증한다.
  readPubgSeasonsCache: vi.fn().mockResolvedValue(null),
  writePubgSeasonsCache: vi.fn().mockResolvedValue(undefined),
}));

// 캐시 응답 뒤 이력 복구는 after()로 예약만 확인한다(요청 범위 밖에서 실제 after는 예외를 던진다).
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: mockAfter,
}));

vi.mock("@/lib/pubg-analysis/pubgApiTracker", () => ({
  trackPubgRateLimit: vi.fn(),
}));

vi.mock("@/lib/pubg/apiHelper", () => ({
  reportPubgApiError: vi.fn(),
}));

vi.mock("@/lib/pubg/banWatch.server", () => ({
  readPlayerBanStatus: vi.fn().mockResolvedValue(null),
  recordPlayerBanObservation: vi.fn(),
}));

vi.mock("@/lib/pubg/privatePlayers", () => ({
  isPlayerPrivate: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({
  resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null),
}));

describe("player route non-force cache boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadPubgCache.mockResolvedValue(null);
    mockWritePubgCache.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", mockFetch);
  });

  it("reads the saved player instead of a stale legacy response cache and normalizes shard aliases", async () => {
    mockReadPubgCache.mockResolvedValue({
      accountId: "account.fixture1",
      nickname: "Fixture_Player",
      platform: "steam",
      seasonId: "pc-2026-02",
      seasons: [],
      stats: { ranked: null, normal: null },
      recentMatches: ["before-refresh"],
      matchModes: {},
    });
    const playerQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: {
        id: "account.fixture1", nickname: "Fixture_Player", platform: "steam", search_count: 1,
        last_season_id: "pc-2026-02", recent_match_ids: ["shard:newest", "newest", "older"],
      }, error: null }),
    };
    const telemetryQuery = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ data: [
        { match_id: "shard:newest", game_mode: "squad-fpp" },
        { match_id: "newest", game_mode: "duo-fpp" },
        { match_id: "older", game_mode: "solo-fpp" },
      ], error: null }),
    };
    mockCreateServerClient.mockReturnValue({
      from: vi.fn((table: string) => table === "pubg_player_cache" ? playerQuery : telemetryQuery),
    });

    const route = await import("../app/api/pubg/player/route");
    const response = await route.GET(new Request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam",
    ));

    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      recentMatches: ["newest", "older"],
      matchModes: { "newest": "squad-fpp", older: "solo-fpp" },
    }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockReadPubgCache).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("does not call PUBG when mastery is stale and an explicit season is absent", async () => {
    const cacheRow = {
      id: "account.fixture1",
      search_count: 1,
      nickname: "Fixture_Player",
      lower_nickname: "fixture_player",
      platform: "steam",
      seasons_list: [{ id: "pc-2026-02", name: "Season 2", attributes: { isCurrentSeason: true } }],
      last_season_id: "pc-2026-02",
      season_stats_data: {
        "pc-2026-02": { ranked: { roundsPlayed: 4 }, normal: null },
      },
      recent_match_ids: [],
      match_master_telemetry: [],
      clan_data: null,
      survival_mastery_data: { level: 7, xp: 12 },
      survival_mastery_updated_at: "2020-01-01T00:00:00.000Z",
      weapon_mastery_data: [],
      ban_type: "None",
      updated_at: "2026-08-18T00:00:00.000Z",
    };
    const playerQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: cacheRow, error: null }),
    };
    const telemetryQuery = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    mockCreateServerClient.mockReturnValue({
      from: vi.fn((table: string) => table === "pubg_player_cache" ? playerQuery : telemetryQuery),
    });
    mockFetch.mockImplementation(() => {
      throw new Error("PUBG must not be called for a cached non-force player");
    });

    const route = await import("../app/api/pubg/player/route");
    const response = await route.GET(new Request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=pc-2026-missing",
    ));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      nickname: "Fixture_Player",
      seasonId: "pc-2026-missing",
      seasonStatsCached: false,
      stats: { ranked: null, normal: null },
      survivalMastery: { level: 7, xp: 12 },
    }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });
});
