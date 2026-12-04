import { getDiscordServiceClient } from "../lib/discord/guildStore";
import { discordSnowflake } from "../lib/discord/guildContext";
import { syncDiscordRankRoles } from "../lib/discord/rankRoleSync";
import { verifyCommandBotIdentity } from "../lib/discord/commandBot";

async function main() {
  const applicationId = process.env.DISCORD_COMMAND_APPLICATION_ID?.trim();
  if (!discordSnowflake(applicationId) || !process.env.DISCORD_COMMAND_BOT_TOKEN?.trim()) {
    throw new Error("rank_role_sync_credentials_missing");
  }
  const botId = await verifyCommandBotIdentity(applicationId);
  const result = await syncDiscordRankRoles(getDiscordServiceClient(), botId);
  console.log("[discord-rank-roles]", JSON.stringify(result));
  if (result.failed || result.rateLimited) process.exitCode = 1;
}

main().catch(() => {
  console.error("[discord-rank-roles] 일일 동기화 실행에 실패했습니다.");
  process.exitCode = 1;
});
