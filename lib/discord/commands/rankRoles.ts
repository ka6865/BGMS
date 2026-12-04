import { getGuildCaller, guildOption, guildReply, hasDiscordPermission, ADMINISTRATOR, discordSnowflake } from "../guildContext";
import { getDiscordServiceClient } from "../guildStore";
import { isRankTier, loadDisplayRolePolicy, MANAGE_ROLES } from "../rankRolePolicy";
import { verifyCommandBotIdentity } from "../commandBot";

export const GUILD_RANK_ROLE_COMMANDS = ["랭크역할참여", "랭크역할철회", "랭크역할설정"];

export async function handleRankRoleCommand(interaction: any) {
  const caller = getGuildCaller(interaction);
  if (!caller) return guildReply("Discord 서버 안에서 사용할 수 있는 명령어입니다.");
  const { guildId, userId } = caller;
  const name = interaction.data.name;
  try {
    const db = getDiscordServiceClient();
    if (name === "랭크역할설정") {
      if (!hasDiscordPermission(caller.permissions, MANAGE_ROLES)) return guildReply("역할 관리 권한이 필요합니다.");
      const tier = guildOption(interaction, "tier");
      const role = guildOption(interaction, "role");
      if (!isRankTier(tier) || (role !== undefined && !discordSnowflake(role))) {
        return guildReply("PUBG 티어와 표시용 역할을 확인해 주세요.");
      }
      if (role === undefined) {
        const { error } = await db.from("discord_guild_rank_roles").delete().eq("guild_id", guildId).eq("tier", tier);
        if (error) throw error;
        return guildReply("이 티어의 역할 매핑을 해제했습니다.");
      }
      const botId = await verifyCommandBotIdentity(interaction.application_id);
      const policy = await loadDisplayRolePolicy(guildId, botId);
      const actorRoles: unknown = interaction.member.roles;
      if (!policy.display.has(role) || (!hasDiscordPermission(caller.permissions, ADMINISTRATOR)
        && (!Array.isArray(actorRoles) || !policy.actorOutranks(role, actorRoles)))) {
        return guildReply("봇과 관리자가 관리할 수 있는 위치에 있고 권한과 채널 권한 재정의가 없는 일반 역할을 선택해 주세요.");
      }
      const { error: guildError } = await db.from("discord_guild_settings")
        .upsert({ guild_id: guildId }, { ignoreDuplicates: true });
      if (guildError) throw guildError;
      const { error } = await db.from("discord_guild_rank_roles").upsert({
        guild_id: guildId, tier, role_id: role, updated_by: userId, updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      return guildReply(`${tier} 티어의 표시용 역할을 설정했습니다.`);
    }

    const joining = name === "랭크역할참여";
    const joinedAt = Date.parse(interaction.member?.joined_at);
    if (joining && !Number.isFinite(joinedAt)) return guildReply("현재 Discord 서버 가입 정보를 확인할 수 없습니다.");
    const query = db.from("discord_guild_participants")
      .update({ rank_roles_consented_at: joining ? new Date().toISOString() : null })
      .eq("guild_id", guildId).eq("discord_user_id", userId);
    const { data, error } = await (joining
      ? query.or(`rank_roles_consented_at.is.null,rank_roles_consented_at.lt.${new Date(joinedAt).toISOString()}`)
      : query)
      .select("discord_user_id").maybeSingle();
    if (error) throw error;
    if (!joining) return guildReply("랭크 역할 참여를 철회했습니다. 봇이 부여한 역할은 다음 일일 동기화에서 회수합니다.");
    if (!data) {
      const { data: participant, error: readError } = await db.from("discord_guild_participants")
        .select("rank_roles_consented_at").eq("guild_id", guildId).eq("discord_user_id", userId).maybeSingle();
      if (readError) throw readError;
      if (!participant?.rank_roles_consented_at || Date.parse(participant.rank_roles_consented_at) < joinedAt) {
        return guildReply("먼저 `/서버참여`를 실행해 주세요.");
      }
    }
    return guildReply("이 서버의 랭크 역할 참여에 동의했습니다. 경쟁전 티어가 서버 역할로 표시될 수 있습니다. `/랭크역할철회`로 철회할 수 있습니다.");
  } catch {
    return guildReply("랭크 역할 설정 또는 참여를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
}
