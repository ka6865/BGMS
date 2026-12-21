import { readTeammateNames } from "@/lib/pubg/playerMatchTeammates";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getMatchDetailRetention, MATCH_DETAIL_RETENTION_DAYS } from "./matchRetention";
import { normalizeName } from "./utils";

// 전적 기록(pubg_player_matches)은 상세 분석 여부와 상관없이 남는다. 이 조합으로 최근에 몇 판을 했는지 세는 데 쓴다.
const RECORDED_LIMIT = 60;

export type RecordedSquadSummary = {
  windowDays: number;
  // 최근 windowDays일 안에 이 팀원 조합으로 기록된 경기 수
  total: number;
  // 그중 상세 분석이 있어 팀 지표 계산에 쓰인 경기 수
  analyzed: number;
  wins: number;
  matches: Array<{ matchId: string; playedAt: string; winPlace: number }>;
};

const teamModeFamily = (teamMode: "duo" | "squad") => (teamMode === "duo" ? ["duo", "duo-fpp"] : ["squad", "squad-fpp"]);

/**
 * 같은 팀원 조합의 최근 전적 기록을 읽는다. 팀원 목록이 기록되지 않은 오래된 행은 조합을 알 수 없어 세지 않는다.
 * 조회가 실패하면 null이며, 호출한 쪽은 상세 분석 경기만으로 계속한다.
 */
export async function readRecordedSquadMatches(input: {
  supabase: SupabaseClient;
  playerId: string;
  platform: string;
  teamMode: "duo" | "squad";
  teammateNames: readonly string[];
  analyzedMatchIds: ReadonlySet<string>;
  now?: number;
}): Promise<RecordedSquadSummary | null> {
  const now = input.now ?? Date.now();
  const since = new Date(now - MATCH_DETAIL_RETENTION_DAYS * 86_400_000).toISOString();
  const expected = [...new Set(input.teammateNames.map(normalizeName).filter(Boolean))].sort();
  if (expected.length === 0) return null;
  try {
    const { data, error } = await input.supabase
      .from("pubg_player_matches")
      .select("match_id, played_at, win_place, teammates")
      .eq("platform", input.platform)
      .eq("player_id", input.playerId)
      .in("game_mode", teamModeFamily(input.teamMode))
      .gte("played_at", since)
      .order("played_at", { ascending: false })
      .limit(RECORDED_LIMIT);
    if (error || !Array.isArray(data)) return null;
    const matches: RecordedSquadSummary["matches"] = [];
    for (const row of data as Array<Record<string, unknown>>) {
      if (!Array.isArray(row.teammates) || typeof row.match_id !== "string" || typeof row.played_at !== "string") continue;
      const names = [...new Set(row.teammates.map((member: any) => normalizeName(String(member?.name ?? ""))).filter(Boolean))].sort();
      if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) continue;
      const place = Number(row.win_place);
      matches.push({ matchId: row.match_id, playedAt: row.played_at, winPlace: Number.isFinite(place) && place >= 1 ? place : 0 });
    }
    return {
      windowDays: MATCH_DETAIL_RETENTION_DAYS,
      total: matches.length,
      analyzed: matches.filter(match => input.analyzedMatchIds.has(match.matchId)).length,
      wins: matches.filter(match => match.winPlace === 1).length,
      matches,
    };
  } catch {
    return null;
  }
}

// 상세 분석이 아직 없는 조합도 목록에만 노출한다. 점수·AI 입력은 상세 분석 검증을 통과한 경기로만 만든다.
type TeamGroup = { groupKey: string; teamMode: "duo" | "squad"; members: string[]; matchCount: number; matchIds: string[]; pendingMatchIds?: string[] };

export async function withPendingTeamMatches(
  supabase: SupabaseClient, platform: string, playerId: string, groups: TeamGroup[], processed: ReadonlySet<string>,
) {
  const now = Date.now();
  try {
    const { data, error } = await supabase.from("pubg_player_matches")
      .select("match_id, played_at, game_mode, teammates")
      .eq("platform", platform).eq("player_id", playerId)
      .in("game_mode", [...teamModeFamily("duo"), ...teamModeFamily("squad")])
      .gte("played_at", new Date(now - MATCH_DETAIL_RETENTION_DAYS * 86_400_000).toISOString())
      .order("played_at", { ascending: false }).limit(RECORDED_LIMIT);
    if (error || !data) return groups;

    const visible = await readTeammateNames(supabase, platform, data);
    const keyOf = (mode: string, members: string[]) => JSON.stringify([mode, members.map(normalizeName).sort()]);
    const output = groups.map(group => ({ ...group }));
    const byKey = new Map(output.map(group => [keyOf(group.teamMode, group.members), group]));
    const pending = new Map<string, { teamMode: "duo" | "squad"; members: string[]; ids: Set<string> }>();
    for (const row of data) {
      if (!Array.isArray(row.teammates) || typeof row.match_id !== "string" || !row.match_id
        || getMatchDetailRetention(row.played_at, now).status !== "available") continue;
      if (!teamModeFamily("duo").includes(row.game_mode) && !teamModeFamily("squad").includes(row.game_mode)) continue;
      const teamMode = teamModeFamily("duo").includes(row.game_mode) ? "duo" : "squad";
      const members = (visible.get(row.match_id) ?? []).map(name => name.trim()).filter(Boolean);
      const names = new Set(members.map(normalizeName));
      if (!members.length || names.size !== row.teammates.length || names.has(playerId)
        || members.length > (teamMode === "duo" ? 1 : 3)) continue;
      const key = keyOf(teamMode, members);
      const entry = pending.get(key) ?? { teamMode, members, ids: new Set<string>() };
      if (entry.ids.size < 10) entry.ids.add(row.match_id);
      pending.set(key, entry);
    }
    for (const [key, { teamMode, members, ids }] of pending) {
      const pendingMatchIds = [...ids].filter(id => !processed.has(id));
      if (!pendingMatchIds.length) continue;
      const group = byKey.get(key);
      if (group) {
        group.pendingMatchIds = pendingMatchIds;
      } else {
        members.sort((a, b) => normalizeName(a).localeCompare(normalizeName(b)));
        const groupKey = (teamMode === "duo" ? "듀오 · " : "") + members.join(", ");
        output.push({ groupKey, teamMode, members, matchCount: 0, matchIds: [], pendingMatchIds });
      }
    }
    return output;
  } catch {
    return groups;
  }
}
