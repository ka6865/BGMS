import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), bot: vi.fn(), roles: vi.fn() }));
vi.mock("@/lib/discord/guildStore", () => ({ getDiscordServiceClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/discord/commandBot", () => ({ verifyCommandBotIdentity: mocks.bot }));
vi.mock("@/lib/discord/rankRolePolicy", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/discord/rankRolePolicy")>(),
  loadDisplayRolePolicy: mocks.roles,
}));

import { handleRankRoleCommand } from "@/lib/discord/commands/rankRoles";

const guild = "100000000000000000";
const user = "100000000000000001";
const bot = "100000000000000002";
const role = "100000000000000003";
const callerRole = "100000000000000004";
const joinedAt = "2026-12-01T00:00:00.000Z";

function command(name: string, permissions: string, value = role) {
  return {
    guild_id: guild, application_id: bot, user: { id: "100000000000000005" },
    member: { user: { id: user }, permissions, joined_at: joinedAt, roles: [callerRole] },
    data: { name, options: [{ name: "tier", value: "Gold" }, { name: "role", value }] },
  };
}

function query(data: unknown = null) {
  const result = { data, error: null };
  const chain = {
    eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  mocks.from.mockReturnValueOnce(chain);
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.bot.mockResolvedValue(bot);
});

describe("rank role commands", () => {
  it("requires role management and live guild policy before writing", async () => {
    expect((await handleRankRoleCommand(command("랭크역할설정", "32"))).data.content).toContain("역할 관리 권한");
    expect(mocks.bot).not.toHaveBeenCalled();
    const outranks = vi.fn().mockReturnValue(false);
    mocks.roles.mockResolvedValue({ display: new Set([role]), actorOutranks: outranks });
    expect((await handleRankRoleCommand(command("랭크역할설정", "268435456"))).data.content).toContain("일반 역할");
    expect(outranks).toHaveBeenCalledWith(role, [callerRole]);
    expect(mocks.from).not.toHaveBeenCalled();

    query();
    const settings = query();
    expect((await handleRankRoleCommand(command("랭크역할설정", "8"))).data.flags).toBe(64);
    expect(mocks.roles).toHaveBeenCalledWith(guild, bot);
    expect(settings.upsert).toHaveBeenCalledWith(expect.objectContaining({ guild_id: guild, tier: "Gold", role_id: role, updated_by: user }));
  });

  it("records and clears role consent for the signed server member only", async () => {
    const grant = query({ discord_user_id: user });
    expect((await handleRankRoleCommand(command("랭크역할참여", "0"))).data.content).toContain("동의했습니다");
    expect(grant.eq.mock.calls).toEqual([["guild_id", guild], ["discord_user_id", user]]);
    expect(grant.update).toHaveBeenCalledWith({ rank_roles_consented_at: expect.any(String) });

    const revoke = query({ discord_user_id: user });
    expect((await handleRankRoleCommand(command("랭크역할철회", "0"))).data.content).toContain("회수합니다");
    expect(revoke.eq.mock.calls).toEqual([["guild_id", guild], ["discord_user_id", user]]);
    expect(revoke.update).toHaveBeenCalledExactlyOnceWith({ rank_roles_consented_at: null });
    expect(mocks.bot).not.toHaveBeenCalled();
  });
});
