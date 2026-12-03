import { commandBotRequest, getCommandBotMember } from "./commandBot";
import { ADMINISTRATOR, discordPermissions, discordSnowflake } from "./guildContext";

export const MANAGE_ROLES = BigInt(1 << 28);
export const RANK_TIERS = ["Bronze", "Silver", "Gold", "Platinum", "Crystal", "Diamond", "Master", "Survivor"] as const;
export type RankTier = typeof RANK_TIERS[number];

export function isRankTier(tier: unknown): tier is RankTier {
  return RANK_TIERS.some((value) => value === tier);
}

type GuildRole = { id: string; position: number; managed: boolean; permissions: string };

function isGuildRole(role: any): role is GuildRole {
  return discordSnowflake(role?.id) && Number.isSafeInteger(role.position)
    && typeof role.managed === "boolean" && discordPermissions(role.permissions) !== null;
}

function hasHigherRole(roles: GuildRole[], target: GuildRole) {
  return roles.some((role) => role.position > target.position
    || (role.position === target.position && BigInt(role.id) < BigInt(target.id)));
}

export function displayRolePolicy(guildId: string, roles: GuildRole[], botRoles: string[], channelOverrides: Set<string>) {
  const bot = roles.filter((role) => botRoles.includes(role.id));
  const permissionBits = roles.filter((role) => role.id === guildId || botRoles.includes(role.id))
    .reduce((bits, role) => bits | BigInt(role.permissions), BigInt(0));
  if ((permissionBits & (MANAGE_ROLES | ADMINISTRATOR)) === BigInt(0)) throw new Error("rank_roles_bot_missing_permission");
  return {
    known: new Set(roles.map((role) => role.id)),
    display: new Set(roles.filter((role) => role.id !== guildId && !role.managed
      && BigInt(role.permissions) === BigInt(0) && hasHigherRole(bot, role) && !channelOverrides.has(role.id))
      .map((role) => role.id)),
    actorOutranks(roleId: string, actorRoles: string[]) {
      const target = roles.find((role) => role.id === roleId);
      return Boolean(target && hasHigherRole(roles.filter((role) => actorRoles.includes(role.id)), target));
    },
  };
}

export async function loadDisplayRolePolicy(guildId: string, botId: string) {
  if (!discordSnowflake(guildId) || !discordSnowflake(botId)) throw new Error("rank_roles_invalid_context");
  const [roles, bot, channels] = await Promise.all([
    commandBotRequest(`guilds/${guildId}/roles`),
    getCommandBotMember(guildId, botId),
    commandBotRequest(`guilds/${guildId}/channels`),
  ]);
  if (!bot || !Array.isArray(roles) || !roles.every(isGuildRole) || !Array.isArray(channels)) {
    throw new Error("rank_roles_invalid_guild");
  }
  const channelOverrides = new Set<string>();
  for (const channel of channels) {
    if (!Array.isArray(channel?.permission_overwrites)) throw new Error("rank_roles_invalid_channel");
    for (const entry of channel.permission_overwrites) {
      if (entry?.type !== 0) continue;
      const allow = discordPermissions(entry.allow);
      const deny = discordPermissions(entry.deny);
      if (!discordSnowflake(entry.id) || allow === null || deny === null) throw new Error("rank_roles_invalid_overwrite");
      if (allow !== BigInt(0) || deny !== BigInt(0)) channelOverrides.add(entry.id);
    }
  }
  return displayRolePolicy(guildId, roles, bot.roles, channelOverrides);
}
