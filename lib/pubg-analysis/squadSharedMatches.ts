import type { SupabaseClient } from "@supabase/supabase-js";
import { getValidFullResultForMatch } from "./cacheIdentity";
import { RESULT_VERSION } from "./constants";
import type { SquadPersonalRecord } from "./squadMemberRecords";
import type { RecordedMatch } from "./squadRecordedMatches";
import { normalizeName } from "./utils";

// 같은 팀 경기를 팀원이 분석해 둔 행을 읽는다. 팀원은 경기 당시 닉네임과 계정 ID로 찾는다.
// 비공개 팀원이 있는 경기는 resolveSquadNames가 이미 뺀 목록만 받는다.

// 매치 ID와 닉네임을 함께 보내므로 주소 길이가 넘치지 않게 나눈다.
const CHUNK = 50;

// 같은 팀이면 누가 저장해도 같은 값만 남긴다(2026-12-24 운영 299쌍 확인). 저장한 사람의 개인 지표는 검색한 사람의 것으로 보이지 않게 넣지 않는다.
const TEAM_FIELDS = ["matchId", "v", "platform", "calculationVersion", "populationEvidenceVersion", "createdAt", "gameMode", "matchType",
  "mapName", "totalTeams", "totalPlayers", "botCount", "team", "squadObservation", "squadFocusFire", "timeline"] as const;

type Row = { match_id: string; player_id: string; platform: string; data?: any };
type TeamMatch = Pick<RecordedMatch, "match_id" | "teammates">;
export type SharedMatch = { row: Row; fullResult: Record<string, any>; teamResult: Record<string, any> };

/** 저장 식별자와 버전이 모두 맞는 분석 결과만 돌려준다. */
function validResult(row: Row, platform: string) {
  return getValidFullResultForMatch(row, { matchId: row.match_id, playerId: row.player_id, platform,
    minResultVersion: RESULT_VERSION, requireExactResultVersion: true, requirePopulationEvidence: true, requireSupportedCalculation: true,
  }) as Record<string, any> | null;
}

async function readMateRows(db: SupabaseClient, platform: string, matches: readonly TeamMatch[], columns: string) {
  const mates = new Map<string, { match: TeamMatch; accountId: string }>();
  for (const match of matches) for (const member of match.teammates) {
    mates.set(`${match.match_id}|${normalizeName(member.name)}`, { match, accountId: member.account_id });
  }
  const chunks = Array.from({ length: Math.ceil(matches.length / CHUNK) }, (_, i) => matches.slice(i * CHUNK, (i + 1) * CHUNK));
  const rows = await Promise.all(chunks.map(async chunk => {
    const { data, error } = await db.from("processed_match_telemetry").select(columns).eq("platform", platform)
      .in("match_id", chunk.map(match => match.match_id))
      .in("player_id", [...new Set(chunk.flatMap(match => match.teammates.map(member => normalizeName(member.name))))]);
    // 팀원 기록은 보탬일 뿐이다. 읽지 못하면 검색한 사람의 기록만으로 진행한다.
    if (error) console.warn("[SQUAD-SHARED]", error.message);
    return (data ?? []) as unknown as Row[];
  }));
  // 경기 ID와 이름을 따로 걸러 읽으므로 그 경기의 팀원이 저장한 행만 남긴다.
  return rows.flat().flatMap(row => {
    const mate = mates.get(`${row.match_id}|${row.player_id}`);
    return mate ? [{ row, ...mate }] : [];
  });
}

/** 검색한 사람의 분석이 없는 팀 경기를 팀원이 저장한 분석으로 채운다. 경기마다 한 행만 쓴다. */
export async function loadSharedTeamMatches(db: SupabaseClient, platform: string, account: string,
  matches: readonly RecordedMatch[]): Promise<SharedMatch[]> {
  if (!matches.length) return [];
  const picked = new Map<string, SharedMatch>();
  for (const { row, match } of await readMateRows(db, platform, matches, "match_id, player_id, platform, data, updated_at")) {
    const fullResult = validResult(row, platform);
    if (!fullResult) continue;
    // 저장된 팀 명단의 계정이 검색한 계정과 그 경기 팀원 전원과 같아야 같은 팀의 경기다.
    const ids = (Array.isArray(fullResult.team) ? fullResult.team : []).map((member: any) => member?.accountId || member?.playerId);
    const expected = [account, ...match.teammates.map(member => member.account_id)];
    if (ids.length !== expected.length || !expected.every(id => ids.includes(id))) continue;
    const previous = picked.get(row.match_id);
    if (previous && previous.fullResult.calculationVersion >= fullResult.calculationVersion) continue;
    const { fights, bots, fightTotals } = fullResult.matchReport ?? {};
    picked.set(row.match_id, { row, fullResult, teamResult: {
      ...Object.fromEntries(TEAM_FIELDS.map(key => [key, fullResult[key]])),
      stats: { winPlace: fullResult.stats.winPlace },
      matchReport: fullResult.matchReport ? { fights, bots, ...(fightTotals ? { fightTotals } : {}) } : null,
    } });
  }
  return [...picked.values()];
}

const PERSONAL_COLUMNS = ["match_id", "player_id", "platform", ...["matchId", "v", "platform", "player_id", "calculationVersion",
  "populationEvidenceVersion", "stats", "initiative_rate", "initiativeSampleCount", "deathContext"].map(key => `r_${key}:data->fullResult->${key}`)].join(", ");

/** 팀원 본인이 저장한 행에서 개인 측정값만 읽는다. 경기 ID → 팀원 계정 ID → 측정값. */
export async function loadMatePersonalRecords(db: SupabaseClient, platform: string,
  matches: readonly TeamMatch[]): Promise<Map<string, Map<string, SquadPersonalRecord>>> {
  const result = new Map<string, Map<string, SquadPersonalRecord>>();
  if (!matches.length) return result;
  for (const { row: flat, accountId } of await readMateRows(db, platform, matches, PERSONAL_COLUMNS)) {
    const fields = Object.fromEntries(Object.entries(flat).filter(([key]) => key.startsWith("r_")).map(([key, value]) => [key.slice(2), value]));
    const fullResult = validResult({ ...flat, data: { fullResult: fields } }, platform);
    if (!fullResult) continue;
    const { initiative_rate, initiativeSampleCount, deathContext } = fullResult;
    result.set(flat.match_id, (result.get(flat.match_id) ?? new Map()).set(accountId, { initiative_rate, initiativeSampleCount, deathContext }));
  }
  return result;
}
