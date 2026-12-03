export const ADMINISTRATOR = BigInt(1 << 3);
export const MANAGE_GUILD = BigInt(1 << 5);

export function discordSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{17,20}$/.test(value);
}

export function discordPermissions(value: unknown): bigint | null {
  return typeof value === "string" && /^[0-9]{1,20}$/.test(value) ? BigInt(value) : null;
}

export function hasDiscordPermission(value: unknown, permission: bigint): boolean {
  const permissions = discordPermissions(value);
  return permissions !== null && (permissions & (ADMINISTRATOR | permission)) !== BigInt(0);
}

export function getGuildCaller(interaction: {
  guild_id?: unknown;
  member?: { user?: { id?: unknown }; permissions?: unknown };
}) {
  const guildId = interaction.guild_id;
  const userId = interaction.member?.user?.id;
  return discordSnowflake(guildId) && discordSnowflake(userId)
    ? { guildId, userId, permissions: interaction.member?.permissions }
    : null;
}

export function guildOption(interaction: any, name: string): unknown {
  const options: unknown = interaction.data?.options;
  return Array.isArray(options) ? options.find((option) => option?.name === name)?.value : undefined;
}

export function guildReply(content: string, publicReply = false) {
  return { type: 4, data: { content, flags: publicReply ? 0 : 64 } };
}
