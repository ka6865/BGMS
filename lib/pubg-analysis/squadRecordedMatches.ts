import type { PlayerHistory } from "@/lib/pubg/playerHistory.server";
import { isPlayerMatchTeammateList, type PlayerMatchTeammate } from "@/lib/pubg/playerMatchTeammateList";
import { getPrivatePlayersList, matchesPrivatePlayer } from "@/lib/pubg/privatePlayers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getMatchDetailRetention, MATCH_DETAIL_RETENTION_DAYS } from "./matchRetention";
import { SQUAD_ANALYSIS_MATCH_LIMIT, SQUAD_LIST_MIN_RECORDED_MATCHES } from "./squadAiContract";
import { normalizeName } from "./utils";

// 전적 기록(pubg_player_matches)은 상세 분석 여부와 상관없이 남는다. 이 조합으로 최근에 몇 판을 했는지 세는 데 쓴다.
const PAGE_SIZE = 500;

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

export type RecordedMatch = {
  match_id: string;
  played_at: string;
  game_mode: string;
  win_place: number;
  match_type?: string;
  damage?: number;
  teammates: PlayerMatchTeammate[];
};

export async function loadSquadHistory(db: SupabaseClient, platform: string, owner: PlayerHistory) {
  const now = Date.now();
  const since = new Date(now - MATCH_DETAIL_RETENTION_DAYS * 86_400_000).toISOString();
  const rows = new Map<string, RecordedMatch>();
  try {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const base = db.from("pubg_player_matches")
        .select("match_id, played_at, game_mode, match_type, win_place, damage, teammates, player_id, account_id")
        .eq("platform", platform);
      const query = (owner.account ? base.eq("account_id", owner.account) : base.eq("player_id", owner.current))
        .in("game_mode", [...teamModeFamily("duo"), ...teamModeFamily("squad")])
        .gte("played_at", since).order("played_at", { ascending: false }).order("match_id");
      const { data, error } = await (offset ? query.range(offset, offset + PAGE_SIZE - 1) : query.limit(PAGE_SIZE));
      if (error || !Array.isArray(data)) return null;
      for (const row of data) {
        if (owner.account && (row.account_id !== owner.account || row.player_id !== owner.at(row.match_id))) continue;
        if (!row.match_id || !isPlayerMatchTeammateList(row.teammates) || !row.teammates.length ||
            getMatchDetailRetention(row.played_at, now).status !== "available") continue;
        rows.set(row.match_id, row);
      }
      if (data.length < PAGE_SIZE) return [...rows.values()];
    }
  } catch {
    return null;
  }
}

type DetailMember = { name: string; playerId?: string; accountId?: string };
type Detail = { data: { fullResult: { team?: DetailMember[]; createdAt?: string } } };

// 플랫폼별 한 번의 조회 안에서만 동작한다. 닉네임이 재사용되면 확인된 최신 소유자에게만 그 표시명을 쓴다.
export async function resolveSquadNames<T extends Detail>(db: SupabaseClient, platform: string, self: string,
  details: T[], history: RecordedMatch[] | null) {
  const latest = new Map<string, { name: string; time: number }>();
  const owners = new Map<string, string>();
  const knownNames = new Set<string>();
  const idOf = (m: DetailMember) => m.accountId || m.playerId || "";
  const observe = (name: string, id: string, time: number) => {
    if (!name || !/^account\.[A-Za-z0-9_-]+$/.test(id) || !Number.isFinite(time)) return;
    knownNames.add(normalizeName(name));
    if ((latest.get(id)?.time ?? -Infinity) < time) latest.set(id, { name, time });
  };
  for (const row of history ?? []) {
    for (const m of row.teammates) observe(m.name, m.account_id, Date.parse(row.played_at));
  }
  for (const { data: { fullResult } } of details) {
    for (const m of fullResult.team ?? []) {
      if (normalizeName(m.name) !== self) observe(m.name, idOf(m), Date.parse(fullResult.createdAt ?? ""));
    }
  }
  if (!latest.size) return { details, history };
  const privacy = await getPrivatePlayersList(db);
  for (const [id, { name, time }] of latest) {
    const key = normalizeName(name);
    const owner = owners.get(key);
    if (!owner || latest.get(owner)!.time < time) owners.set(key, id);
  }
  const resolve = (name: string, id: string) => {
    const display = latest.get(id)?.name ?? name;
    const owner = owners.get(normalizeName(display));
    if ((!latest.has(id) && knownNames.has(normalizeName(name))) || (owner && owner !== id) || normalizeName(display) === self ||
        matchesPrivatePlayer(privacy, platform, name, id) ||
        matchesPrivatePlayer(privacy, platform, display, id)) return null;
    return display;
  };
  const visible = history?.flatMap(row => {
    const teammates = row.teammates.flatMap(m => {
      const name = resolve(m.name, m.account_id);
      return name ? [{ ...m, name }] : [];
    });
    if (new Set(teammates.map(m => normalizeName(m.name))).size !== row.teammates.length) return [];
    return [{...row, teammates}];
  }) ?? null;
  const resolved = details.flatMap(row => {
    const result = row.data.fullResult;
    const original = result.team ?? [];
    const team = original.flatMap(m => {
      if (normalizeName(m.name) === self) return [m];
      const name = resolve(m.name, idOf(m));
      return name ? [{...m, name}] : [];
    });
    if (new Set(team.map(m => normalizeName(m.name))).size !== original.length) return [];
    return [{...row, data: {...row.data, fullResult: {...result, team}}}];
  });
  return { details: resolved, history: visible };
}

/** 같은 모드·같은 팀원 조합의 전적 기록만 순서(최신순)대로 남긴다. */
export function recordedTeamMatches(rows: RecordedMatch[], mode: "duo" | "squad", members: string[]): RecordedMatch[] {
  const expected = JSON.stringify(members.map(normalizeName).sort());
  return rows.filter(row => teamModeFamily(mode).includes(row.game_mode)
    && JSON.stringify(row.teammates.map(m => normalizeName(m.name)).sort()) === expected);
}

export function recordedSquadSummary(rows: RecordedMatch[] | null, mode: "duo" | "squad",
  members: string[], analyzedIds: ReadonlySet<string>): RecordedSquadSummary | null {
  if (!rows) return null;
  const matches = recordedTeamMatches(rows, mode, members)
    .map(row => ({
      matchId: row.match_id, playedAt: row.played_at,
      winPlace: Number.isInteger(row.win_place) && row.win_place > 0 ? row.win_place : 0,
    }));
  return { windowDays: MATCH_DETAIL_RETENTION_DAYS, total: matches.length, matches,
    analyzed: matches.filter(m => analyzedIds.has(m.matchId)).length,
    wins: matches.filter(m => m.winPlace === 1).length };
}

// 상세 분석이 아직 없는 조합도 목록에만 노출한다. 점수·AI 입력은 상세 분석 검증을 통과한 경기로만 만든다.
type TeamGroup = { groupKey: string; teamMode: "duo" | "squad"; members: string[]; matchCount: number; matchIds: string[]; pendingMatchIds?: string[]; recordedMatchCount?: number };

const teamKey = (mode: string, members: string[]) => JSON.stringify([mode, members.map(normalizeName).sort()]);

/** 전적 기록을 같은 조합끼리 묶는다. 경기 ID는 기록 순서(최신순)를 유지한다. */
function recordedTeams(data: RecordedMatch[], playerId: string) {
  const teams = new Map<string, { teamMode: "duo" | "squad"; members: string[]; ids: Set<string> }>();
  for (const row of data) {
    if (!teamModeFamily("duo").includes(row.game_mode) && !teamModeFamily("squad").includes(row.game_mode)) continue;
    const teamMode = teamModeFamily("duo").includes(row.game_mode) ? "duo" : "squad";
    const members = row.teammates.map(m => m.name.trim()).filter(Boolean);
    const names = new Set(members.map(normalizeName));
    if (!members.length || names.size !== row.teammates.length || names.has(playerId)
      || members.length > (teamMode === "duo" ? 1 : 3)) continue;
    const key = teamKey(teamMode, members);
    const entry = teams.get(key) ?? { teamMode, members, ids: new Set<string>() };
    entry.ids.add(row.match_id);
    teams.set(key, entry);
  }
  return teams;
}

const groupKeyOf = (teamMode: "duo" | "squad", members: string[]) => (teamMode === "duo" ? "듀오 · " : "")
  + [...members].sort((a, b) => normalizeName(a).localeCompare(normalizeName(b))).join(", ");

/** 목록에 나올 조합(groupKey가 있으면 그 조합)의 최신 경기 ID. 상세 조회 상한에 밀린 경기를 따로 읽을 때 쓴다. */
export function recentTeamMatchIds(data: RecordedMatch[], playerId: string, groupKey?: string | null): string[] {
  return [...recordedTeams(data, playerId).values()]
    .filter(({ teamMode, members, ids }) => groupKey
      ? normalizeName(groupKeyOf(teamMode, members)) === normalizeName(groupKey)
      : ids.size >= SQUAD_LIST_MIN_RECORDED_MATCHES)
    .flatMap(({ ids }) => [...ids].slice(0, SQUAD_ANALYSIS_MATCH_LIMIT));
}

export function withPendingTeamMatches(data: RecordedMatch[] | null, playerId: string,
  groups: TeamGroup[], processed: ReadonlySet<string>) {
  // 전적 기록을 읽지 못하면 몇 판을 함께했는지 알 수 없으므로 목록에서 빼지 않는다.
  if (!data) return groups;
  const teams = recordedTeams(data, playerId);
  const output: TeamGroup[] = groups.map(group => ({ ...group,
    recordedMatchCount: new Set([...group.matchIds, ...(teams.get(teamKey(group.teamMode, group.members))?.ids ?? [])]).size }));
  const byKey = new Map(output.map(group => [teamKey(group.teamMode, group.members), group]));
  for (const [key, { teamMode, members, ids }] of teams) {
    const pendingMatchIds = [...ids].slice(0, SQUAD_ANALYSIS_MATCH_LIMIT).filter(id => !processed.has(id));
    if (!pendingMatchIds.length) continue;
    const group = byKey.get(key);
    if (group) {
      group.pendingMatchIds = pendingMatchIds;
    } else {
      members.sort((a, b) => normalizeName(a).localeCompare(normalizeName(b)));
      output.push({ groupKey: groupKeyOf(teamMode, members), teamMode, members, matchCount: 0, matchIds: [], pendingMatchIds, recordedMatchCount: ids.size });
    }
  }
  return output.filter(group => group.recordedMatchCount! >= SQUAD_LIST_MIN_RECORDED_MATCHES);
}
