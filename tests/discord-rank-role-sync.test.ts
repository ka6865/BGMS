import { describe, expect, it, vi } from "vitest";
import { CommandBotError } from "@/lib/discord/commandBot";
import { displayRolePolicy, isRankTier, MANAGE_ROLES } from "@/lib/discord/rankRolePolicy";
import { hasDiscordPermission } from "@/lib/discord/guildContext";
import { reconcileRankRoles } from "@/lib/discord/rankRoleSync";

const guild = "100000000000000000";
const user = "100000000000000001";
const botRole = "200000000000000000";
const gold = "300000000000000001";
const platinum = "300000000000000002";
const manual = "300000000000000003";
const elevated = "300000000000000004";
const season = "season-44";
const joined = "2026-12-01T00:00:00.000Z";
const consent = "2026-12-02T00:00:00.000Z";
const joinedAt = Date.parse(joined);
const participant = {
  discord_user_id: user, link_version: "identity", consented_at: consent, rank_roles_consented_at: consent,
  discord_user_links: { pubg_account_id: "account.player", pubg_platform: "steam", pubg_nickname: "Player" },
};
const assignment = (roleId: string, state: "applied" | "pending_add" = "applied") => ({
  role_id: roleId, link_version: participant.link_version, consented_at: consent,
  member_joined_at: joined, season_id: season, state, attempt_id: "36b65caa-9d27-478c-ab75-fcfb78bcd346",
});
const role = (id: string, position: number, permissions = "0", managed = false) => ({ id, position, permissions, managed });
const policy = displayRolePolicy(guild, [
  role(guild, 0), role(botRole, 5, String(MANAGE_ROLES), true), role(gold, 4),
  role(platinum, 5), role(manual, 3), role(elevated, 2, "1"),
], [botRole], new Set());

function fixture() {
  return {
    participant, desiredRole: platinum, season, actualRoles: [gold, manual], joinedAt,
    assignments: [assignment(gold)], policy,
    save: vi.fn().mockResolvedValue(undefined), forget: vi.fn().mockResolvedValue(undefined),
    changeRole: vi.fn().mockResolvedValue(undefined),
    confirmAddition: vi.fn().mockResolvedValue(true),
  };
}

describe("rank role sync", () => {
  it("requires a permission-free manageable display role and rejects role channel overrides", () => {
    const aboveBot = "100000000000000002";
    const override = "300000000000000005";
    const view = displayRolePolicy(guild, [
      role(guild, 0), role(botRole, 5, String(MANAGE_ROLES), true), role(aboveBot, 5),
      role(gold, 4), role(override, 4), role(elevated, 4, "8"), role(manual, 4, "0", true),
    ], [botRole], new Set([override]));
    expect(view.display).toEqual(new Set([gold]));
    expect(view.actorOutranks(gold, [aboveBot])).toBe(true);
    expect(view.actorOutranks(aboveBot, [gold])).toBe(false);
    expect(hasDiscordPermission("8", MANAGE_ROLES)).toBe(true);
    expect(hasDiscordPermission("32", MANAGE_ROLES)).toBe(false);
    expect(isRankTier("Crystal")).toBe(true);
    expect(isRankTier("Unranked")).toBe(false);
  });

  it("adds the desired role before removing a prior bot assignment and leaves manual roles alone", async () => {
    const input = fixture();
    await reconcileRankRoles(input);
    expect(input.save.mock.calls).toEqual([
      [{ ...assignment(platinum, "pending_add"), attempt_id: expect.any(String) }],
      [{ ...assignment(platinum), attempt_id: expect.any(String) }],
    ]);
    expect(input.changeRole.mock.calls).toEqual([[platinum, "PUT", expect.stringMatching(/^BGMS rank role /)], [gold, "DELETE"]]);
    expect(input.forget).toHaveBeenCalledExactlyOnceWith(gold);
    expect(input.save.mock.invocationCallOrder[0]).toBeLessThan(input.changeRole.mock.invocationCallOrder[0]);
  });

  it("uses the recorded intent after an ambiguous addition and converges after a failed removal", async () => {
    const first = fixture();
    first.changeRole.mockRejectedValueOnce(new Error("timeout"));
    await expect(reconcileRankRoles(first)).rejects.toThrow("timeout");
    expect(first.save).toHaveBeenCalledExactlyOnceWith({ ...assignment(platinum, "pending_add"), attempt_id: expect.any(String) });
    expect(first.forget).not.toHaveBeenCalled();

    const second = { ...fixture(), actualRoles: [gold, platinum, manual], assignments: [assignment(gold), assignment(platinum, "pending_add")] };
    second.changeRole.mockRejectedValueOnce(new Error("delete failed"));
    await expect(reconcileRankRoles(second)).rejects.toThrow("delete failed");
    expect(second.save).toHaveBeenCalledExactlyOnceWith(assignment(platinum));
    expect(second.confirmAddition).toHaveBeenCalledExactlyOnceWith(assignment(platinum, "pending_add"));
    expect(second.changeRole).toHaveBeenCalledExactlyOnceWith(gold, "DELETE");
    expect(second.forget).not.toHaveBeenCalled();

    const third = { ...fixture(), actualRoles: [gold, platinum, manual], assignments: [assignment(gold), assignment(platinum)] };
    await reconcileRankRoles(third);
    expect(third.save).not.toHaveBeenCalled();
    expect(third.changeRole).toHaveBeenCalledExactlyOnceWith(gold, "DELETE");

    const settled = { ...fixture(), actualRoles: [platinum, manual], assignments: [assignment(platinum)] };
    await reconcileRankRoles(settled);
    expect(settled.changeRole).not.toHaveBeenCalled();
    expect(settled.save).not.toHaveBeenCalled();
  });

  it("does not claim a manually assigned matching role or a definitely rejected addition", async () => {
    const input = { ...fixture(), actualRoles: [gold, platinum] };
    await reconcileRankRoles(input);
    expect(input.save).not.toHaveBeenCalled();
    expect(input.changeRole).toHaveBeenCalledExactlyOnceWith(gold, "DELETE");
    const failure = fixture();
    failure.changeRole.mockRejectedValueOnce(new CommandBotError(403, 50013));
    await expect(reconcileRankRoles(failure)).rejects.toBeInstanceOf(CommandBotError);
    expect(failure.forget).toHaveBeenCalledExactlyOnceWith(platinum);
  });

  it("leaves an ambiguous role untouched while cleaning up confirmed bot roles", async () => {
    const input = {
      ...fixture(), participant: undefined,
      actualRoles: [gold, platinum], assignments: [assignment(gold), assignment(platinum, "pending_add")],
    };
    input.confirmAddition.mockResolvedValue(false);
    await expect(reconcileRankRoles(input)).rejects.toThrow("rank_roles_addition_unconfirmed");
    expect(input.changeRole).toHaveBeenCalledExactlyOnceWith(gold, "DELETE");
    expect(input.forget).toHaveBeenCalledExactlyOnceWith(gold);
  });

  it("holds existing roles when current rank is unknown and reclaims only recorded roles on withdrawal", async () => {
    const stale = { ...fixture(), desiredRole: undefined };
    await reconcileRankRoles(stale);
    expect(stale.changeRole).not.toHaveBeenCalled();
    expect(stale.forget).not.toHaveBeenCalled();
    await reconcileRankRoles({ ...stale, participant: undefined });
    expect(stale.changeRole).toHaveBeenCalledExactlyOnceWith(gold, "DELETE");
    expect(stale.forget).toHaveBeenCalledExactlyOnceWith(gold);
  });

  it("keeps a role which has gained permissions and never removes an assignment from a prior membership", async () => {
    const unsafe = { ...fixture(), participant: undefined, actualRoles: [elevated], assignments: [assignment(elevated)] };
    await expect(reconcileRankRoles(unsafe)).rejects.toThrow("rank_roles_cleanup_unsafe");
    expect(unsafe.changeRole).not.toHaveBeenCalled();
    expect(unsafe.forget).not.toHaveBeenCalled();

    const rejoined = { ...fixture(), participant: undefined, joinedAt: joinedAt + 1000 };
    await reconcileRankRoles(rejoined);
    expect(rejoined.changeRole).not.toHaveBeenCalled();
    expect(rejoined.forget).toHaveBeenCalledExactlyOnceWith(gold);
  });
});
