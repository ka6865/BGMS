import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { commandBotRequest, CommandBotError, getCommandBotMember } from "./commandBot";
import {
  currentGuildSeason, currentRankedBucket, getPrivatePlayersList, guildParticipants,
  guildPlayerCaches, isGuildMode, isGuildPlayerPrivate, type GuildParticipant,
} from "./guildStore";
import { isRankTier, loadDisplayRolePolicy, type RankTier } from "./rankRolePolicy";

type RoleAssignment = {
  role_id: string;
  link_version: string;
  consented_at: string;
  member_joined_at: string;
  season_id: string;
  attempt_id: string;
  state: "pending_add" | "applied";
};
type RolePolicy = Awaited<ReturnType<typeof loadDisplayRolePolicy>>;

const ASSIGNMENTS = "discord_guild_role_assignments";

function isRateLimited(error: unknown) {
  return error instanceof CommandBotError && error.status === 429;
}

export async function reconcileRankRoles({
  participant, desiredRole, season, actualRoles, joinedAt, assignments, policy, save, forget, changeRole, confirmAddition,
}: {
  participant: GuildParticipant | undefined;
  desiredRole: string | null | undefined;
  season: string | null;
  actualRoles: string[];
  joinedAt: number;
  assignments: RoleAssignment[];
  policy: Pick<RolePolicy, "known" | "display">;
  save: (row: RoleAssignment) => Promise<void>;
  forget: (roleId: string) => Promise<void>;
  changeRole: (roleId: string, method: "PUT" | "DELETE", auditReason?: string) => Promise<void>;
  confirmAddition: (row: RoleAssignment) => Promise<boolean>;
}) {
  const active = participant?.rank_roles_consented_at && Date.parse(participant.rank_roles_consented_at) >= joinedAt
    ? participant : undefined;
  const consent = active?.rank_roles_consented_at;
  // A new guild membership cannot inherit ownership of roles granted during the prior membership.
  const owned = new Map<string, RoleAssignment>();
  let unconfirmed = false;
  for (const row of assignments) {
    if (Date.parse(row.member_joined_at) !== joinedAt || !policy.known.has(row.role_id)) await forget(row.role_id);
    else if (row.state === "pending_add" && actualRoles.includes(row.role_id)) {
      // Role presence alone cannot distinguish a timed-out grant from a manual grant.
      if (!await confirmAddition(row)) {
        unconfirmed = true;
        continue;
      }
      const confirmed = { ...row, state: "applied" as const };
      await save(confirmed);
      owned.set(row.role_id, confirmed);
    } else owned.set(row.role_id, row);
  }

  if (active && consent && desiredRole && season) {
    if (!policy.display.has(desiredRole)) throw new Error("rank_roles_mapping_unsafe");
    const previous = owned.get(desiredRole);
    const alreadyHeld = actualRoles.includes(desiredRole);
    // A pre-existing manual role is never claimed.
    if (!alreadyHeld || previous) {
      const entry = {
        role_id: desiredRole, link_version: active.link_version, consented_at: consent,
        member_joined_at: new Date(joinedAt).toISOString(), season_id: season,
        attempt_id: alreadyHeld && previous ? previous.attempt_id : randomUUID(),
      };
      if (!alreadyHeld) {
        // Record intent before calling Discord so a timeout or failed acknowledgement can be reconciled.
        await save({ ...entry, state: "pending_add" });
        try {
          await changeRole(desiredRole, "PUT", `BGMS rank role ${entry.attempt_id}`);
        } catch (error) {
          if (error instanceof CommandBotError && error.status >= 400 && error.status < 500) await forget(desiredRole);
          throw error;
        }
      }
      if (!previous || !alreadyHeld || previous.state !== "applied" || previous.season_id !== season
        || previous.link_version !== active.link_version || Date.parse(previous.consented_at) !== Date.parse(consent)) {
        await save({ ...entry, state: "applied" });
      }
    }
  }

  for (const [roleId, row] of owned) {
    if (active && roleId === desiredRole) continue;
    if (actualRoles.includes(roleId)) {
      if (active && consent && desiredRole === undefined
        && row.link_version === active.link_version && Date.parse(row.consented_at) === Date.parse(consent)) continue;
      if (!policy.display.has(roleId)) throw new Error("rank_roles_cleanup_unsafe");
      try {
        await changeRole(roleId, "DELETE");
      } catch (error) {
        if (!(error instanceof CommandBotError && error.status === 404
          && (error.code === 10007 || error.code === 10011))) throw error;
      }
    }
    await forget(roleId);
  }
  if (unconfirmed) throw new Error("rank_roles_addition_unconfirmed");
}

async function guildAssignments(db: SupabaseClient, guildId: string) {
  const assignments = new Map<string, RoleAssignment[]>();
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from(ASSIGNMENTS).select("*").eq("guild_id", guildId)
      .order("discord_user_id").order("role_id").range(offset, offset + 499)
      .returns<(RoleAssignment & { discord_user_id: string })[]>();
    if (error) throw error;
    for (const row of data) {
      const existing = assignments.get(row.discord_user_id);
      if (existing) existing.push(row);
      else assignments.set(row.discord_user_id, [row]);
    }
    if (data.length < 500) return assignments;
  }
}

export async function syncDiscordRankRoles(db: SupabaseClient, botId: string) {
  const season = await currentGuildSeason(db);
  const now = Date.now();
  const result = { guilds: 0, members: 0, failed: 0, rateLimited: false };
  let cursor = "";
  for (;;) {
    const { data: guilds, error } = await db.from("discord_guild_settings").select("guild_id, leaderboard_mode")
      .gt("guild_id", cursor).order("guild_id").limit(100);
    if (error) throw error;
    if (!guilds.length) return result;

    for (const { guild_id: guildId, leaderboard_mode: mode } of guilds) {
      cursor = guildId;
      try {
        if (!isGuildMode(mode)) throw new Error("rank_roles_mode_invalid");
        const [mappings, assignments] = await Promise.all([
          db.from("discord_guild_rank_roles").select("tier, role_id").eq("guild_id", guildId)
            .returns<{ tier: RankTier; role_id: string }[]>(),
          guildAssignments(db, guildId),
        ]);
        if (mappings.error) throw mappings.error;
        if (!mappings.data.length && assignments.size === 0) continue;
        const roleByTier = new Map(mappings.data.map(({ tier, role_id }) => [tier, role_id]));
        const participants = (await guildParticipants(db, guildId)).filter((row) => row.rank_roles_consented_at);
        const [privacy, caches] = await Promise.all([getPrivatePlayersList(db), season ? guildPlayerCaches(db, participants) : []]);
        const byAccount = new Map(caches.map((cache) => [`${cache.platform}:${cache.id}`, cache]));
        const byUser = new Map(participants.map((participant) => [participant.discord_user_id, participant]));
        const policy = await loadDisplayRolePolicy(guildId, botId);
        result.guilds++;
        for (const userId of new Set([...byUser.keys(), ...assignments.keys()])) {
          try {
            const existing = assignments.get(userId) ?? [];
            let participant = byUser.get(userId);
            const link = participant?.discord_user_links;
            const cache = link && byAccount.get(`${link.pubg_platform}:${link.pubg_account_id}`);
            if (participant && isGuildPlayerPrivate(privacy, participant, cache)) participant = undefined;
            const tier = season && currentRankedBucket(cache, season, mode, now)?.currentTier?.tier;
            const desiredRole = isRankTier(tier) ? roleByTier.get(tier) ?? null : undefined;
            if (!existing.length && (!participant || !desiredRole)) continue;
            const member = await getCommandBotMember(guildId, userId);
            const forget = async (roleId: string) => {
              const { error } = await db.from(ASSIGNMENTS).delete()
                .eq("guild_id", guildId).eq("discord_user_id", userId).eq("role_id", roleId);
              if (error) throw error;
            };

            if (!member) {
              for (const role of existing) await forget(role.role_id);
              continue;
            }

            if (participant) {
              const { data: latest, error: consentError } = await db.from("discord_guild_participants")
                .select("link_version, rank_roles_consented_at").eq("guild_id", guildId).eq("discord_user_id", userId).maybeSingle();
              if (consentError) throw consentError;
              if (latest?.link_version !== participant.link_version
                || latest?.rank_roles_consented_at !== participant.rank_roles_consented_at) participant = undefined;
            }
            await reconcileRankRoles({
              participant, desiredRole, season, actualRoles: member.roles, joinedAt: member.joinedAt,
              assignments: existing, policy, forget,
              save: async (row) => {
                const { error } = await db.from(ASSIGNMENTS).upsert({ guild_id: guildId, discord_user_id: userId, ...row });
                if (error) throw error;
              },
              changeRole: async (roleId, method, reason) => {
                await commandBotRequest(`guilds/${guildId}/members/${userId}/roles/${roleId}`, method, reason);
              },
              confirmAddition: async (row) => {
                const logs = await commandBotRequest(`guilds/${guildId}/audit-logs?action_type=25&user_id=${botId}&limit=100`)
                  .catch((error: unknown) => {
                    if (error instanceof CommandBotError && error.status === 403) return null;
                    throw error;
                  });
                if (!Array.isArray(logs?.audit_log_entries)) return false;
                return logs.audit_log_entries.some((entry: any) => entry?.target_id === userId
                  && entry.user_id === botId && entry.action_type === 25 && entry.reason === `BGMS rank role ${row.attempt_id}`
                  && Array.isArray(entry.changes) && entry.changes.some((change: any) => change?.key === "$add"
                    && Array.isArray(change.new_value) && change.new_value.some((role: any) => role?.id === row.role_id)));
              },
            });
            result.members++;
          } catch (error) {
            if (isRateLimited(error)) throw error;
            result.failed++;
          }
        }
      } catch (error) {
        if (isRateLimited(error)) return { ...result, rateLimited: true };
        result.failed++;
      }
    }
  }
}
