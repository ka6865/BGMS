import { discordSnowflake } from "./guildContext";

export class CommandBotError extends Error {
  constructor(public readonly status: number, public readonly code: number | undefined) {
    super("discord_command_bot_http");
  }
}

export async function commandBotRequest(path: string, method = "GET", auditReason?: string) {
  const token = process.env.DISCORD_COMMAND_BOT_TOKEN?.trim();
  if (!token) throw new Error("discord_command_bot_credentials_missing");
  let response: Response;
  try {
    response = await fetch(`https://discord.com/api/v10/${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        ...(auditReason ? { "X-Audit-Log-Reason": encodeURIComponent(auditReason) } : {}),
      },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    throw new Error("discord_command_bot_request_failed");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new CommandBotError(response.status, typeof body?.code === "number" ? body.code : undefined);
  }
  return response.status === 204 ? null : await response.json();
}

export async function verifyCommandBotIdentity(applicationId: string) {
  const application = await commandBotRequest("oauth2/applications/@me");
  if (!discordSnowflake(applicationId) || application?.id !== applicationId) throw new Error("discord_command_bot_identity_mismatch");
  if (discordSnowflake(application.bot?.id)) return application.bot.id;
  const bot = await commandBotRequest("users/@me");
  if (bot?.bot !== true || !discordSnowflake(bot?.id)) throw new Error("discord_command_bot_identity_mismatch");
  return bot.id;
}

export async function getCommandBotMember(guildId: string, userId: string) {
  try {
    const member = await commandBotRequest(`guilds/${guildId}/members/${userId}`);
    if (!Array.isArray(member?.roles) || !member.roles.every(discordSnowflake)
      || typeof member.joined_at !== "string" || !Number.isFinite(Date.parse(member.joined_at))) {
      throw new Error("discord_command_bot_member_invalid");
    }
    return { roles: member.roles as string[], joinedAt: Date.parse(member.joined_at) };
  } catch (error) {
    if (error instanceof CommandBotError && error.status === 404 && error.code === 10007) return null;
    throw error;
  }
}
