import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), member: vi.fn(), privacy: vi.fn(), refresh: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/discord/commandBot", () => ({ getCommandBotMember: mocks.member }));
vi.mock("@/lib/discord/refreshGuildRankedStats", () => ({ refreshGuildRankedStats: mocks.refresh }));
vi.mock("@/lib/pubg/privatePlayers", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/pubg/privatePlayers")>(),
  getPrivatePlayersList: mocks.privacy,
}));

import { handleGuildLeaderboardCommand, leaderboardRows, formatLeaderboard } from "@/lib/discord/commands/guildLeaderboard";
import { hasDiscordPermission, MANAGE_GUILD } from "@/lib/discord/guildContext";
import type { GuildParticipant, GuildPlayerCache } from "@/lib/discord/guildStore";

const guildId = "20000000000000000";
const userId = "10000000000000000";
const current = "division.bro.official.pc-2018-44";
const previous = "division.bro.official.pc-2018-43";
const now = Date.now();
const fresh = new Date(now - 1000).toISOString();
const old = new Date(now - 86_400_001).toISOString();
const participant = (i: number): GuildParticipant => ({
  discord_user_id: String(100_000 + i).padStart(18, "0"),
  link_version: "version", consented_at: fresh,
  discord_user_links: { pubg_platform: "steam", pubg_account_id: `account.${i}`, pubg_nickname: `Player${i}` },
});
const cache = (i: number, rp: number, season = current, updatedAt = fresh): GuildPlayerCache => ({
  id: `account.${i}`, platform: "steam", nickname: `Player${i}`,
  season_stats_data: { [season]: {
    statsAvailability: { ranked: { status: "ready", updatedAt } },
    ranked: { squad: { roundsPlayed: 3, kills: 2, assists: 1, wins: 0, damageDealt: 3, dBNOs: 0,
      currentTier: { tier: "Bronze" }, currentRankPoint: rp } },
  } },
});
const interaction = (name: string, permissions = "0") => ({
  guild_id: guildId,
  member: { user: { id: userId }, permissions },
  data: { name, options: [{ name: "user", value: "10000000000000001" }] },
});

function query(data: unknown) {
  const result = { data, error: null };
  const chain = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    neq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result), returns: vi.fn().mockReturnThis(),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  mocks.from.mockReturnValueOnce(chain);
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  mocks.privacy.mockResolvedValue([]);
});

describe("guild leaderboard", () => {
  it("validates permission strings without losing bit precision", () => {
    expect(hasDiscordPermission(String((BigInt(1) << BigInt(60)) | MANAGE_GUILD), MANAGE_GUILD)).toBe(true);
    expect(hasDiscordPermission("8", MANAGE_GUILD)).toBe(true);
    for (const invalid of ["+32", "-1", "0x20", 32, "0"]) {
      expect(hasDiscordPermission(invalid, MANAGE_GUILD)).toBe(false);
    }
  });

  it("rejects settings writes without guild management and limits self-consent to the signed caller", async () => {
    expect((await handleGuildLeaderboardCommand(interaction("리더보드설정"))).data.content).toContain("권한");
    expect(mocks.from).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: "joined", error: null });
    await handleGuildLeaderboardCommand(interaction("서버참여"));
    expect(mocks.rpc).toHaveBeenCalledWith("discord_join_guild", { p_guild_id: guildId, p_discord_user_id: userId });
    expect(mocks.refresh.mock.calls.map(([, id]) => id)).toEqual([userId]);
    const withdraw = query(null);
    await handleGuildLeaderboardCommand(interaction("서버철회"));
    expect(withdraw.eq.mock.calls).toEqual([["guild_id", guildId], ["discord_user_id", userId]]);
    const settings = query(null);
    await handleGuildLeaderboardCommand(interaction("리더보드설정", "32"));
    expect(settings.upsert).toHaveBeenCalledWith(expect.objectContaining({
      guild_id: guildId, leaderboard_enabled: true, leaderboard_mode: "squad",
    }));
  });

  it("ranks only valid current-season and configured-mode RP and uses deterministic top-10 competition ranks", () => {
    const players = Array.from({ length: 13 }, (_, index) => participant(index));
    const caches = players.map((_, index) => cache(index, index < 2 ? 3000 : 2000));
    caches[11] = cache(11, 9999, previous);
    caches[12] = cache(12, 9999, current, old);
    const rows = leaderboardRows(players.reverse(), caches, [], current, "squad", now);
    const message = formatLeaderboard(rows, current, "squad", now);
    expect(message.split("\n")).toHaveLength(11);
    expect(message).toContain("**1위** Player0");
    expect(message).toContain("**1위** Player1");
    expect(message).toContain("**3위** Player2");
    expect(message).not.toMatch(/Player1[012]/);
    expect(leaderboardRows(players, caches, [], current, "duo", now)).toEqual([]);
  });

  it("excludes departed, withdrawn and newly private players", async () => {
    const players = [0, 1, 2, 3].map(participant);
    query({ leaderboard_enabled: true, leaderboard_mode: "squad" });
    query(players);
    query({ seasons_list: [{ id: current, isCurrentSeason: true }] });
    query(players.map((_, index) => cache(index, 2000)));
    query([players[0], players[2], players[3]]);
    query({ leaderboard_enabled: true, leaderboard_mode: "squad" });
    mocks.member.mockImplementation(async (_guildId, id) => id === players[0].discord_user_id
      ? null : { joinedAt: now - 10000, roles: [] });
    mocks.privacy.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      platform: "steam", nickname: "OldName", lower_nickname: "oldname", account_id: "account.2", created_at: fresh,
    }]);
    const response = await handleGuildLeaderboardCommand(interaction("리더보드"));
    expect(response.data.flags).toBe(0);
    expect(response.data.content).toContain("Player3");
    expect(response.data.content).not.toMatch(/Player[012]/);
    expect(mocks.member).toHaveBeenCalledWith(guildId, players[0].discord_user_id);
  });

  it("counts only eligible participants with missing or expired records, even when the caller refresh does not save", async () => {
    const players = [0, 1, 2, 3, 4, 5].map(participant);
    const settings = { leaderboard_enabled: true, leaderboard_mode: "squad" };
    query(settings);
    query(players);
    query({ seasons_list: [{ id: current, isCurrentSeason: true }] });
    query([cache(0, 2500), cache(1, 2000, current, old)]);
    query(players.slice(0, 5));
    query(settings);
    mocks.refresh.mockRejectedValue(new Error("refresh unavailable"));
    mocks.member.mockImplementation(async (_guildId, id) => id === players[4].discord_user_id
      ? null : { joinedAt: now - 10000, roles: [] });
    mocks.privacy.mockResolvedValue([{
      platform: "steam", nickname: "Player3", lower_nickname: "player3", created_at: fresh,
    }]);
    const result = await handleGuildLeaderboardCommand(interaction("리더보드"));
    expect(result.data.content).toContain("Player0");
    expect(result.data.content).toContain("최근 기록이 없어 빠진 참여자 2명");
    expect(result.data.content).not.toMatch(/Player[1-5]/);
    expect(mocks.refresh.mock.calls.map(([, id]) => id)).toEqual([userId]);
  });
});
