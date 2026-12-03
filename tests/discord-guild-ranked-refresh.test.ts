import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const mocks = vi.hoisted(() => ({
  from: vi.fn(), isPrivate: vi.fn(), claim: vi.fn(), cacheRead: vi.fn(), cacheWrite: vi.fn(), seasons: vi.fn(), fetch: vi.fn(),
}));
vi.mock("@/lib/pubg-analysis/pubgApiTracker", () => ({ trackPubgRateLimit: vi.fn() }));
vi.mock("@/lib/pubg/privatePlayerGuard", () => ({ blockPrivatePlayer: mocks.isPrivate }));
vi.mock("@/lib/pubg/responseCache", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/pubg/responseCache")>(),
  claimForceRefresh: mocks.claim, readPubgCache: mocks.cacheRead, writePubgCache: mocks.cacheWrite, readPubgSeasonsCache: mocks.seasons,
}));

import { refreshGuildRankedStats } from "@/lib/discord/refreshGuildRankedStats";

const userId = "10000000000000000";
const current = "division.bro.official.pc-2018-44";
const prior = "division.bro.official.pc-2018-43";
const seasons = [{ id: current, attributes: { isCurrentSeason: true } }, { id: prior }];
const earlier = new Date(Date.now() - 90 * 60 * 1000).toISOString();
const link = { pubg_account_id: "account.caller", pubg_platform: "steam", pubg_nickname: "LinkedName" };
const normal = { solo: { kills: 12 } };
const oldNormalAvailability = { status: "ready", updatedAt: earlier };
const saved = {
  nickname: "CurrentName", updated_at: earlier, last_seen_at: earlier, last_season_id: prior,
  season_stats_data: { [current]: { normal, statsAvailability: { normal: oldNormalAvailability } }, [prior]: { normal } },
};
const ranked = { roundsPlayed: 6, kills: 7, assists: 2, wins: 0, damageDealt: 412, dBNOs: 3, currentRankPoint: 1400 };
const db = { from: mocks.from } as unknown as SupabaseClient;

function query(data: unknown, error: unknown = null) {
  const result = { data, error };
  const chain = {
    eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  mocks.from.mockReturnValueOnce(chain);
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PUBG_API_KEY", "test-token only");
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.seasons.mockResolvedValue(seasons);
  mocks.claim.mockResolvedValue(true);
  mocks.fetch.mockImplementation(async () => Response.json({ data: { attributes: { rankedGameModeStats: { "squad-fpp": ranked } } } }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Discord competitive cache refresh", () => {
  it("looks up only the caller by Discord ID and merges one ranked response without replacing normal or historical stats", async () => {
    const binding = query(link);
    const read = query(saved);
    query(link);
    const write = query([{ id: link.pubg_account_id }]);
    expect(await refreshGuildRankedStats(db, userId)).toBe(current);
    expect(binding.eq.mock.calls).toEqual([["discord_user_id", userId]]);
    expect(read.eq.mock.calls).toEqual([["id", link.pubg_account_id], ["platform", "steam"]]);
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(
      `https://api.pubg.com/shards/steam/players/account.caller/seasons/${current}/ranked`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer test-token" }), redirect: "error" }),
    );
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith("refresh:steam:currentname", undefined, db);
    expect(mocks.isPrivate.mock.calls).toEqual([
      ["steam", "LinkedName", link.pubg_account_id, { client: db }],
      ["steam", "CurrentName", link.pubg_account_id, { client: db }],
    ]);
    expect(write.eq.mock.calls).toEqual([
      ["id", link.pubg_account_id], ["platform", "steam"], ["updated_at", earlier], ["last_seen_at", earlier],
    ]);
    expect(write.update).toHaveBeenCalledExactlyOnceWith({
      id: link.pubg_account_id, platform: "steam", last_seen_at: expect.any(String), seasons_list: seasons,
      season_stats_data: {
        [prior]: { normal },
        [current]: { normal, ranked: { solo: null, duo: null, squad: ranked },
          statsAvailability: { normal: oldNormalAvailability, ranked: { status: "ready", updatedAt: expect.any(String) } } },
      },
    });
  });

  it("skips a recent competitive refresh even when the full profile timestamp is old", async () => {
    query(link);
    query({ ...saved, season_stats_data: { [current]: { statsAvailability: { ranked: { status: "ready", updatedAt: new Date().toISOString() } } } } });
    expect(await refreshGuildRankedStats(db, userId)).toBe(current);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it.each([403, 503])("honors a privacy guard response %s without fetching", async (status) => {
    query(link);
    query(saved);
    mocks.isPrivate.mockResolvedValueOnce(new Response(null, { status }));
    expect(await refreshGuildRankedStats(db, userId)).toBe(current);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([429, 500])("keeps the old cache after API %s and never retries", async (status) => {
    query(link);
    query(saved);
    mocks.fetch.mockResolvedValue(new Response(null, { status, headers: { "Retry-After": "120" } }));
    expect(await refreshGuildRankedStats(db, userId)).toBe(current);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledTimes(2);
    if (status === 429) {
      expect(mocks.cacheWrite).toHaveBeenCalledExactlyOnceWith("discord:ranked:retry-after", expect.any(Number), 120);
      query(link);
      query(saved);
      mocks.cacheRead.mockResolvedValue(Date.now() + 120_000);
      await refreshGuildRankedStats(db, userId);
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
    } else {
      expect(mocks.cacheWrite).not.toHaveBeenCalled();
    }
  });

  it("can create a ranked-only cache from the saved season list and stops when the season is unknown", async () => {
    mocks.seasons.mockResolvedValue(null);
    query(link);
    query(null);
    query({ seasons_list: seasons });
    query(link);
    const write = query([{ id: link.pubg_account_id }]);
    expect(await refreshGuildRankedStats(db, userId)).toBe(current);
    expect(write.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: link.pubg_account_id, platform: "steam", nickname: "LinkedName", updated_at: null, last_season_id: current,
    }), { onConflict: "id", ignoreDuplicates: true });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    query(link);
    query(null);
    query(null);
    expect(await refreshGuildRankedStats(db, userId)).toBeUndefined();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not persist an old account after the caller relinks during the fetch", async () => {
    query(link);
    query(saved);
    query({ ...link, pubg_account_id: "account.relinked" });
    await refreshGuildRankedStats(db, userId);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledTimes(3);
  });

  it("returns within the refresh budget when a cache dependency stalls", async () => {
    const timeout = AbortSignal.timeout;
    const budget = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(20));
    query(link);
    query(saved);
    mocks.seasons.mockReturnValue(new Promise(() => undefined));
    expect(await refreshGuildRankedStats(db, userId)).toBeUndefined();
    expect(budget).toHaveBeenCalledWith(4_000);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
