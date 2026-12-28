import { normalizeBasicMatchStat } from "../pubg/playerMatches";
import type { MatchData } from "@/types/stat";
import type { MatchDeath } from "./matchReport";

const EMPTY_STATS = {
  winPlace: 0,
  kills: 0,
  assists: 0,
  damageDealt: 0,
  timeSurvived: 0,
  DBNOs: 0,
  headshotKills: 0,
  longestKill: 0,
  heals: 0,
  boosts: 0,
  deathType: "",
  walkDistance: 0,
  rideDistance: 0,
  swimDistance: 0,
  revives: 0,
  name: "",
  playerId: ""
};

export type MatchSummaryData = MatchData & {
  isSummary?: boolean;
  /** 분석한 계산식 버전. 이전 기준 점수인지 표시할 때 쓴다. */
  calculationVersion?: number;
  performanceOnly?: boolean;
  performanceHistorical?: boolean;
  performanceState?: import("../pubg/performanceCache").PerformanceState;
  // Separate observed basic values from legacy MatchData placeholder zeroes.
  basicStats?: { DBNOs: number | null; timeSurvived: number | null; travelDistance?: number | null; longestKill?: number | null };
  summarySource?: "processed_match_telemetry" | "pubg_player_matches" | "pubg_match_performance";
  /** 같은 팀의 공개 참가자 닉네임. 관측하지 못하면 없다. */
  teammateNames?: string[];
  /** 분석된 경기의 사망 판정. 우승했거나 분석 전 경기에는 없다. */
  death?: MatchDeath;
};


export function getObservedBasicMatchStat(summary: MatchSummaryData, key: "DBNOs" | "timeSurvived"): number | null {
  const isBasic = summary.summarySource === "pubg_player_matches" && summary.isSummary !== false;
  return normalizeBasicMatchStat(isBasic ? summary.basicStats?.[key] : summary.stats?.[key]);
}

/** 이동 거리(m)·최장 킬 거리(m). 기본 전적은 저장된 관측값만, 분석 결과는 공식 참가자 통계를 쓴다. */
export function getObservedMovementStat(summary: MatchSummaryData, key: "travelDistance" | "longestKill"): number | null {
  const isBasic = summary.summarySource === "pubg_player_matches" && summary.isSummary !== false;
  if (isBasic) return normalizeBasicMatchStat(summary.basicStats?.[key] ?? null);
  if (summary.summarySource !== "processed_match_telemetry") return null;
  const stats = summary.stats as unknown as Record<string, unknown> | undefined;
  if (!stats) return null;
  if (key === "longestKill") {
    const value = stats.longestKill;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? normalizeBasicMatchStat(Math.round(value)) : null;
  }
  const parts = [stats.walkDistance, stats.rideDistance, stats.swimDistance];
  return parts.every(value => typeof value === "number" && Number.isFinite(value) && value >= 0)
    ? normalizeBasicMatchStat(Math.round((parts as number[]).reduce((sum, value) => sum + value, 0))) : null;
}

function teammateNamesFromTeam(team: unknown, selfName: unknown): string[] | undefined {
  if (!Array.isArray(team)) return undefined;
  const self = typeof selfName === "string" ? selfName.trim().toLowerCase() : "";
  const names = team.flatMap(member => {
    const name = (member as { name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() && name.trim().toLowerCase() !== self ? [name.trim()] : [];
  });
  return names.length ? [...new Set(names)].slice(0, 4) : undefined;
}

export function buildBasicMatchSummary(row: {
  match_id: string;
  player_id: string;
  platform: string;
  played_at?: string | null;
  created_at?: string | null;
  game_mode?: string;
  map_name?: string;
  kills?: number;
  damage?: number;
  win_place?: number;
  match_type?: string;
  knocks?: number | null;
  survival_time?: number | null;
  travel_distance?: number | null;
  longest_kill?: number | null;
  teammate_names?: readonly string[];
}): MatchSummaryData {
  // MatchData is also the legacy full-analysis UI type. Missing basic values
  // are null on the wire rather than invented numeric observations.
  const kills = normalizeBasicMatchStat(row.kills) as number;
  const damage = (typeof row.damage === "number" && Number.isFinite(row.damage)
    && row.damage >= 0 && row.damage <= 2147483647 ? row.damage : null) as number;
  const winPlace = (typeof row.win_place === "number" && row.win_place >= 1
    ? normalizeBasicMatchStat(row.win_place) : null) as number;

  return {
    matchId: row.match_id,
    basicStats: {
      DBNOs: normalizeBasicMatchStat(row.knocks),
      timeSurvived: normalizeBasicMatchStat(row.survival_time),
      travelDistance: normalizeBasicMatchStat(row.travel_distance),
      longestKill: normalizeBasicMatchStat(row.longest_kill),
    },
    ...(row.teammate_names?.length ? { teammateNames: row.teammate_names.filter(name => typeof name === "string" && name).slice(0, 4) } : {}),
    stats: {
      ...EMPTY_STATS,
      winPlace,
      kills,
      DBNOs: normalizeBasicMatchStat(row.knocks) ?? 0,
      timeSurvived: normalizeBasicMatchStat(row.survival_time) ?? 0,
      damageDealt: damage,
      playerId: row.player_id,
    },
    mapName: row.map_name || "",
    mapId: row.map_name || "",
    createdAt: [row.played_at, row.created_at].find(value => typeof value === "string" && Number.isFinite(Date.parse(value))) || "",
    gameMode: row.game_mode || "",
    matchType: row.match_type || "unknown",
    totalTeams: 0,
    totalPlayers: 0,
    team: [],
    totalTeamKills: kills,
    totalTeamDamage: damage,
    killDetails: [],
    dbnoDetails: [],
    badges: [],
    tacticalTimeline: [],
    v: 1,
    isSummary: true,
    summarySource: "pubg_player_matches",
  };
}

export function buildMatchSummary(fullResult: any): MatchSummaryData | null {
  if (!fullResult) return null;
  if (fullResult.matchType === "unavailable" || normalizeBasicMatchStat(fullResult.stats?.kills) === null
    || normalizeBasicMatchStat(fullResult.stats?.damageDealt) === null
    || normalizeBasicMatchStat(fullResult.stats?.winPlace) === null || fullResult.stats.winPlace < 1) return null;

  const stats = {
    ...EMPTY_STATS,
    ...(fullResult.stats || {})
  };

  return {
    matchId: fullResult.matchId || fullResult.match_id || "",
    stats,
    mapName: fullResult.mapName || fullResult.matchInfo?.mapId || fullResult.matchInfo?.map || "",
    mapId: fullResult.mapId || fullResult.matchInfo?.mapId || "",
    createdAt: fullResult.createdAt || fullResult.matchInfo?.date || "",
    gameMode: fullResult.gameMode || fullResult.matchInfo?.mode || "",
    matchType: fullResult.matchType || fullResult.matchInfo?.matchType,
    totalTeams: fullResult.totalTeams,
    totalPlayers: fullResult.totalPlayers,
    team: fullResult.team || [],
    totalTeamKills: fullResult.totalTeamKills || 0,
    totalTeamDamage: fullResult.totalTeamDamage || 0,
    killDetails: [],
    dbnoDetails: [],
    teamImpact: fullResult.teamImpact,
    badges: fullResult.badges || [],
    myRank: fullResult.myRank,
    teamWipeOccurred: fullResult.teamWipeOccurred,
    combatPressure: fullResult.combatPressure,
    tradeStats: fullResult.tradeStats,
    isolationData: fullResult.isolationData,
    initiativeStats: fullResult.initiativeStats,
    eliteBenchmark: fullResult.eliteBenchmark,
    tacticalTimeline: [],
    goldenTimeDamage: fullResult.goldenTimeDamage,
    initiative_rate: fullResult.initiative_rate,
    initiativeSampleCount: fullResult.initiativeSampleCount,
    deathPhase: fullResult.deathPhase,
    edgePlay: fullResult.edgePlay,
    bluezoneWaste: fullResult.bluezoneWaste,
    v: fullResult.v || 0,
    ...(typeof fullResult.calculationVersion === "number" ? { calculationVersion: fullResult.calculationVersion } : {}),
    benchmark: fullResult.benchmark,
    isValidBenchmark: fullResult.isValidBenchmark,
    matchInfo: fullResult.matchInfo,
    itemUseSummary: fullResult.itemUseSummary,
    itemUseStats: fullResult.itemUseStats,
    duelStats: fullResult.duelStats,
    leadShotKills: fullResult.leadShotKills,
    leadShotKnocks: fullResult.leadShotKnocks,
    ridingShotKills: fullResult.ridingShotKills,
    ridingShotKnocks: fullResult.ridingShotKnocks,
    roadKills: fullResult.roadKills,
    roadKnocks: fullResult.roadKnocks,
    teammateNames: teammateNamesFromTeam(fullResult.team, stats.name),
    ...(fullResult.matchReport?.death ? { death: fullResult.matchReport.death } : {}),
    isSummary: true,
    summarySource: "processed_match_telemetry"
  };
}
