import { getCommandBotMember } from "../commandBot";
import { escapeDiscordMarkdown } from "../embeds";
import { getGuildCaller, guildOption, guildReply, hasDiscordPermission, MANAGE_GUILD } from "../guildContext";
import {
  currentGuildSeason, currentRankedBucket, getDiscordServiceClient, getPrivatePlayersList,
  GUILD_MODES, guildParticipants, guildPlayerCaches, isGuildMode, isGuildPlayerPrivate,
  type GuildParticipant, type GuildPlayerCache,
} from "../guildStore";
import { seasonLabel, type SeasonMode } from "../seasonStats";
import type { PrivatePlayer } from "@/lib/pubg/privatePlayers";

export const GUILD_LEADERBOARD_COMMANDS = ["서버참여", "서버철회", "리더보드", "리더보드설정"];

export function leaderboardRows(
  participants: GuildParticipant[], caches: GuildPlayerCache[], privatePlayers: PrivatePlayer[],
  season: string, mode: SeasonMode, now: number,
) {
  const accounts = new Map(caches.map((cache) => [`${cache.platform}:${cache.id}`, cache]));
  return participants.flatMap((participant) => {
    const link = participant.discord_user_links;
    const cache = accounts.get(`${link.pubg_platform}:${link.pubg_account_id}`);
    if (!cache || isGuildPlayerPrivate(privatePlayers, participant, cache)) return [];
    const bucket = currentRankedBucket(cache, season, mode, now);
    const rp = bucket?.currentRankPoint;
    if (typeof bucket?.currentTier?.tier !== "string" || !bucket.currentTier.tier.trim()
      || typeof rp !== "number" || !Number.isFinite(rp) || rp < 0) return [];
    return [{ participant, nickname: cache.nickname || link.pubg_nickname, rp }];
  }).sort((a, b) => b.rp - a.rp || a.participant.discord_user_id.localeCompare(b.participant.discord_user_id));
}

export function formatLeaderboard(rows: ReturnType<typeof leaderboardRows>, season: string, mode: SeasonMode, now: number) {
  let rank = 0;
  const lines = rows.slice(0, 10).map(({ nickname, rp, participant }, index) => {
    if (index === 0 || rows[index - 1].rp !== rp) rank = index + 1;
    return `**${rank}위** ${escapeDiscordMarkdown(nickname)} (${participant.discord_user_links.pubg_platform.toUpperCase()}) · ${rp.toLocaleString("ko-KR")} RP`;
  });
  return [`**${seasonLabel(season)} 경쟁전 ${GUILD_MODES[mode]} 리더보드** · 집계 <t:${Math.floor(now / 1000)}:f>`, ...lines].join("\n");
}

export async function handleGuildLeaderboardCommand(interaction: any) {
  const caller = getGuildCaller(interaction);
  if (!caller) return guildReply("Discord 서버 안에서 사용할 수 있는 명령어입니다.");
  const { guildId, userId } = caller;
  const name = interaction.data.name;
  try {
    const db = getDiscordServiceClient();
    if (name === "리더보드설정") {
      if (!hasDiscordPermission(caller.permissions, MANAGE_GUILD)) return guildReply("서버 관리 권한이 필요합니다.");
      const mode = guildOption(interaction, "mode") ?? "squad";
      const enabled = guildOption(interaction, "enabled") ?? true;
      if (!isGuildMode(mode) || typeof enabled !== "boolean") return guildReply("올바른 경쟁전 모드와 사용 여부를 선택해 주세요.");
      const { error } = await db.from("discord_guild_settings").upsert({
        guild_id: guildId, leaderboard_enabled: enabled, leaderboard_mode: mode,
        updated_by: userId, updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      return guildReply(`서버 리더보드를 ${enabled ? `경쟁전 ${GUILD_MODES[mode]} 모드로 켰습니다` : "껐습니다"}.`);
    }
    if (name === "서버참여") {
      const { data, error } = await db.rpc("discord_join_guild", { p_guild_id: guildId, p_discord_user_id: userId });
      if (error) throw error;
      if (data === "missing_link") return guildReply("현재 PUBG 계정 ID가 확인된 연동이 필요합니다. `/연동`을 실행해 주세요.");
      if (data === "full") return guildReply("서버 참여 인원이 50명에 도달했습니다.");
      if (data !== "joined") throw new Error("discord_guild_join_failed");
      return guildReply("이 서버의 리더보드 참여에 동의했습니다. PUBG 닉네임과 경쟁전 RP가 서버에 표시될 수 있습니다. `/서버철회`로 철회할 수 있습니다.");
    }
    if (name === "서버철회") {
      const { error } = await db.from("discord_guild_participants").delete().eq("guild_id", guildId).eq("discord_user_id", userId);
      if (error) throw error;
      return guildReply("이 서버의 참여를 철회했습니다.");
    }

    const readSettings = () => db.from("discord_guild_settings")
      .select("leaderboard_enabled, leaderboard_mode").eq("guild_id", guildId).maybeSingle();
    const { data: settings, error } = await readSettings();
    if (error) throw error;
    if (!settings?.leaderboard_enabled || !isGuildMode(settings.leaderboard_mode)) return guildReply("이 서버의 리더보드가 꺼져 있습니다. 서버 관리자가 `/리더보드설정`으로 켤 수 있습니다.");
    const mode = settings.leaderboard_mode;
    const [participants, season, privacy] = await Promise.all([
      guildParticipants(db, guildId), currentGuildSeason(db), getPrivatePlayersList(db),
    ]);
    if (!season) return guildReply("현재 시즌을 확인할 수 있는 저장 전적이 없습니다.");
    const caches = await guildPlayerCaches(db, participants);
    const now = Date.now();
    const candidates = leaderboardRows(participants, caches, privacy, season, mode, now);
    const confirmed = new Map<string, number>();
    for (let index = 0; index < candidates.length && confirmed.size < 10; index += 10) {
      await Promise.all(candidates.slice(index, index + 10).map(async ({ participant }) => {
        const member = await getCommandBotMember(guildId, participant.discord_user_id);
        if (member && member.joinedAt <= Date.parse(participant.consented_at)) {
          confirmed.set(participant.discord_user_id, member.joinedAt);
        }
      }));
    }
    const [latestParticipants, latestPrivacy, latestSettings] = await Promise.all([
      guildParticipants(db, guildId), getPrivatePlayersList(db), readSettings(),
    ]);
    if (latestSettings.error) throw latestSettings.error;
    if (!latestSettings.data?.leaderboard_enabled || latestSettings.data.leaderboard_mode !== mode) {
      return guildReply("리더보드 설정이 바뀌었습니다. 다시 조회해 주세요.");
    }
    const eligible = latestParticipants.filter((participant) => (
      (confirmed.get(participant.discord_user_id) ?? Infinity) <= Date.parse(participant.consented_at)
      && candidates.some((row) => row.participant.discord_user_id === participant.discord_user_id
        && row.participant.link_version === participant.link_version)
    ));
    const rows = leaderboardRows(eligible, caches, latestPrivacy, season, mode, now);
    return rows.length ? guildReply(formatLeaderboard(rows, season, mode, now), true)
      : guildReply("이 서버에 공개 가능한 현재 시즌 경쟁전 기록이 없습니다.");
  } catch {
    return guildReply("서버 리더보드 설정 또는 참여 정보를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
}
