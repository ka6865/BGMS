import { playerHistory } from "@/lib/pubg/playerHistory.server";
import { buildCalculationPendingMatch } from "./calculationAvailability";
import { aggregateSquadObservations, repeatedFirstKnocks, SQUAD_OBSERVATION_VERSION } from './squadObservations';
import { squadDamageBaseline, sumTeamBenchmarkRows, toTeamBenchmarkStats, type TeamBenchmarkRow } from "./teamBenchmark";
import { isTrustedBenchmarkAggregate } from "./benchmarkLookup";
import { aggregateSquadFocusFire } from "./squadFocusFire";
import { SQUAD_ANALYSIS_MATCH_LIMIT } from "./squadAiContract";
import { computeSquadPerformance } from "./squadScore";
import { loadMatePersonalRecords, loadSharedTeamMatches } from "./squadSharedMatches";
import { loadSquadHistory, resolveSquadNames, recentTeamMatchIds, recordedSquadSummary, recordedTeamMatches, withPendingTeamMatches } from "./squadRecordedMatches";
import { createServiceRoleSupabase } from "@/lib/server/serviceRoleSupabase.server";
import {
  extractSquadCauseScenes,
  SquadCauseScene,
  SquadCauseSceneMatchInput
} from "@/lib/pubg-analysis/squadCauseScenes";
import { hasSupportedCalculation, getValidFullResultForMatch, normalizePlatform } from "@/lib/pubg-analysis/cacheIdentity";
import { buildSquadReview } from "./squadReview";
import { hasCompleteReviveLinks } from "./squadLinks";
import { squadDamageTrend } from "./squadRecap";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { buildSquadMemberRecords } from "@/lib/pubg-analysis/squadMemberRecords";
import { evaluateMatchEligibility } from "@/lib/pubg-analysis/matchEligibility";
import {
  selectRecentMatches,
  type RecentMatchCandidate,
} from "@/lib/pubg-analysis/recentMatchSelection";
import { isSupportedAnalysisCalculationVersion, MAP_NAMES, RESULT_VERSION, SUPPORTED_ANALYSIS_CALCULATION_VERSIONS } from "@/lib/pubg-analysis/constants";
import { getMatchDetailRetention } from "@/lib/pubg-analysis/matchRetention";
// Invalid/legacy rows are filtered after hydration. Fetch a bounded window
// larger than the rows we ultimately expose so stale, custom, or
// unmarked entries cannot crowd newer valid matches out of the population.
const SQUAD_ANALYSIS_SOURCE_LIMIT = 100;

type SquadObservationSource = {
  match_id?: string;
  data?: { fullResult?: { squadObservation?: unknown; team?: unknown; createdAt?: unknown } };
};

function squadObservationInput(match: SquadObservationSource) {
  const team = Array.isArray(match.data?.fullResult?.team) ? match.data!.fullResult!.team as Array<Record<string, unknown>> : [];
  return {
    matchId: match.match_id ?? "",
    observation: match.data?.fullResult?.squadObservation as Parameters<typeof aggregateSquadObservations>[0][number]["observation"],
    expectedTeamAccountIds: team.map((member) =>
      [member.accountId, member.playerId].find((value): value is string => typeof value === "string" && Boolean(value.trim())) as string),
  };
}

/** 팀 관측값이 이 경기 하나만으로 유효한지. 팀 지표 집계는 고른 경기가 모두 관측돼야 값을 낸다. */
export function hasObservedSquadMatch(match: SquadObservationSource): boolean {
  return aggregateSquadObservations([squadObservationInput(match)]).status === "observed";
}

/** 상세 보관 기간(14일)이 지나지 않은 경기인지. 경기 시각을 알 수 없으면 기존처럼 만료로 보지 않는다. */
export function isSquadDetailAvailable(match: { data?: { fullResult?: { createdAt?: unknown } } }, now = Date.now()): boolean {
  return getMatchDetailRetention(match.data?.fullResult?.createdAt, now).status !== "expired";
}

/**
 * 팀 지표·AI 코칭에 쓸 후보를 고른다. 상세 보관 기간이 지난 경기는 스쿼드 분석에 쓰지 않는다.
 * 보관 기간이 남은 경기 중 팀 관측이 있는 경기가 있으면 관측된 경기만 쓴다. 관측 이전에 분석된 경기가 섞이면 팀 지표가 모두 빈다.
 */
export function selectSquadAnalysisCandidates<T extends { value: SquadObservationSource }>(candidates: readonly T[], now = Date.now()): T[] {
  const pool = candidates.filter((candidate) => isSquadDetailAvailable(candidate.value, now));
  const observed = pool.filter((candidate) => hasObservedSquadMatch(candidate.value));
  return observed.length > 0 ? observed : pool;
}

export async function getSquadAnalysisData(nickname: string, platform: string = "steam", groupKey?: string | null) {
  // normalizeName: 소문자 + trim만 수행, 특수문자(-. 등) 제거 없음 → DB player_id와 정합성 보장
  const lowerNickname = normalizeName(nickname);
  const cachePlatform = normalizePlatform(platform);
  const supabase = createServiceRoleSupabase();

  const owner = await playerHistory(supabase, cachePlatform, lowerNickname, "recent");
  const playerDetails = () => {
    const base = supabase
      .from("processed_match_telemetry")
      .select("match_id, player_id, platform, data, updated_at")
      .eq("platform", cachePlatform);
    return owner.aliases.length > 1 ? base.in("player_id", owner.aliases) : base.eq("player_id", lowerNickname);
  };
  const telemetry = playerDetails()
    .order("updated_at", { ascending: false })
    .limit(SQUAD_ANALYSIS_SOURCE_LIMIT);
  const [{ data: matchData, error: dbError }, records] = await Promise.all([
    telemetry, loadSquadHistory(supabase, cachePlatform, owner),
  ]);

  if (dbError) {
    console.error("[SQUAD-DB-ERROR]", dbError);
    throw new Error("Database error occurred.");
  }

  const eligibilityOf = (m: any, fullResult: Record<string, any>) => evaluateMatchEligibility({
    ...fullResult,
    ...m,
    // Preserve storage-side metadata as separate evidence.  A canonical
    // looking nested result must not hide a TDM/custom/AI marker on the
    // row itself.
    ...(m?.data && typeof m.data === "object" ? m.data : {}),
    metadataEvidence: [m, m?.data, fullResult].filter(Boolean),
  }, "ai");
  const validDetails = (rows: any[]) => rows
    .flatMap((m: any, sourceIndex: number) => {
      const historical = owner.at(m?.match_id);
      const fullResult = getValidFullResultForMatch(m, {
        matchId: m?.match_id,
        playerId: historical,
        platform: cachePlatform,
        minResultVersion: RESULT_VERSION,
        requirePopulationEvidence: true,
        requireExactResultVersion: true,
      });
      if (!fullResult || !owner.accepts(m.match_id, fullResult.stats)) return [];
      const team = Array.isArray(fullResult.team) ? fullResult.team : [];
      const renamed = historical !== lowerNickname;
      if (renamed && !team.some(member => normalizeName(member.name) === historical &&
          (member.playerId || member.accountId) === owner.account)) return [];
      const eligibility = eligibilityOf(m, fullResult);
      if (!eligibility.eligible) return [];
      return [{
        ...m,
        originalTeam: team,
        __sourceIndex: sourceIndex,
        __calculationPending: !hasSupportedCalculation(fullResult),
        __eligibility: eligibility,
        data: {
          ...(m.data || {}),
          fullResult: !renamed ? fullResult : {...fullResult, team: team.map(member =>
            (member.playerId || member.accountId) === owner.account ? {...member, name:nickname} : member)},
        },
      }];
    }) as any[];
  const validMatchData = validDetails(matchData || []);

  // 듀오와 스쿼드는 같은 팀원이어도 협동 조건이 달라 따로 묶는다.
  const teamModeOf = (m: any): "duo" | "squad" | null => {
    const mode = m.__eligibility?.mode;
    if (mode === "squad" || mode === "squad-fpp") return "squad";
    if (mode === "duo" || mode === "duo-fpp") return "duo";
    return null;
  };
  // 상세 보관 기간이 지난 경기는 그룹 목록과 모든 집계에서 뺀다. 만료 경기로만 이뤄진 그룹은 목록에 나타나지 않는다.
  let eligibleMatches = validMatchData.filter((m) => teamModeOf(m) !== null && isSquadDetailAvailable(m));

  let { details: squadMatches, history } = await resolveSquadNames(supabase, cachePlatform, lowerNickname, eligibleMatches, records);

  // 여러 조합을 많이 한 유저는 전체 최신 상한에 이 조합의 경기가 밀릴 수 있다. 상한에 닿았을 때만 조합의 최신 경기를 ID로 더 읽는다.
  if (history && matchData?.length === SQUAD_ANALYSIS_SOURCE_LIMIT) {
    const loaded = new Set(matchData.map(row => row.match_id));
    const missing = [...new Set(recentTeamMatchIds(history, lowerNickname, groupKey))].filter(id => !loaded.has(id));
    const extra: any[] = [];
    for (let offset = 0; offset < missing.length; offset += SQUAD_ANALYSIS_SOURCE_LIMIT) {
      const { data, error } = await playerDetails().in("match_id", missing.slice(offset, offset + SQUAD_ANALYSIS_SOURCE_LIMIT));
      if (error) {
        console.error("[SQUAD-DB-ERROR]", error);
        throw new Error("Database error occurred.");
      }
      extra.push(...(data ?? []));
    }
    if (extra.length) {
      const added = validDetails(extra).filter((m) => teamModeOf(m) !== null && isSquadDetailAvailable(m));
      ({ details: squadMatches, history } = await resolveSquadNames(supabase, cachePlatform, lowerNickname, (eligibleMatches = [...eligibleMatches, ...added]), records));
    }
  }

  // 검색한 사람의 분석이 없는 경기는 팀원이 저장한 같은 팀의 분석으로 채운다. 계정을 확인하지 못하면 채우지 않는다.
  // 닉네임은 경기 당시 이름으로 저장되므로 이름을 바꾸기 전의 전적 기록(records)으로 찾는다.
  const recordById = new Map((records ?? []).map(record => [record.match_id, record]));
  if (owner.account && history) {
    const own = new Set(squadMatches.map(match => match.match_id));
    const shared = (await loadSharedTeamMatches(supabase, cachePlatform, owner.account,
      [...new Set(recentTeamMatchIds(history, lowerNickname, groupKey))].flatMap(id => own.has(id) ? [] : recordById.get(id) ?? []))).flatMap(({ row, fullResult, teamResult }) => {
      const eligibility = eligibilityOf(row, fullResult);
      if (!eligibility.eligible) return [];
      return [{ ...row, originalTeam: teamResult.team, __calculationPending: false, __eligibility: eligibility,
        data: { fullResult: { ...teamResult, team: teamResult.team.map((member: any) =>
          (member.accountId || member.playerId) === owner.account ? { ...member, name: nickname } : member) } } }];
    }).filter((m: any) => teamModeOf(m) !== null && isSquadDetailAvailable(m));
    if (shared.length) {
      ({ details: squadMatches, history } = await resolveSquadNames(supabase, cachePlatform, lowerNickname, [...eligibleMatches, ...shared], records));
    }
  }

  if (validMatchData.length === 0 && squadMatches.length === 0 && groupKey) {
    return {
      message: "No match records found. Please search and analyze matches first.",
      groups: []
    };
  }

  const groupMap = new Map<string, {
    teamMode: "duo" | "squad";
    matches: any[];
    memberNamesByKey: Map<string, string>;
  }>();

  squadMatches.forEach(m => {
    const fullResult = m.data?.fullResult;
    const team = fullResult.team || [];
    const teammateNameMap = new Map<string, string>();
    team.forEach((t: any) => {
      const name = String(t.name || "").trim();
      const normalized = normalizeName(name);
      if (!name || !normalized || normalized === lowerNickname) return;
      if (!teammateNameMap.has(normalized)) {
        teammateNameMap.set(normalized, name);
      }
    });
    const teammates = Array.from(teammateNameMap.values()).sort((a: string, b: string) => a.localeCompare(b));

    if (teammates.length === 0) return;

    const teamMode = teamModeOf(m)!;
    // 기존 스쿼드 그룹 키는 그대로 두고 듀오만 접두어로 구분한다.
    const normalizedKey = `${teamMode === "duo" ? "duo|" : ""}${Array.from(teammateNameMap.keys()).sort().join(",")}`;
    const existing = groupMap.get(normalizedKey);
    if (existing) {
      existing.matches.push(m);
      teammateNameMap.forEach((displayName, normalizedName) => {
        if (!existing.memberNamesByKey.has(normalizedName)) {
          existing.memberNamesByKey.set(normalizedName, displayName);
        }
      });
    } else {
      groupMap.set(normalizedKey, {
        teamMode,
        matches: [m],
        memberNamesByKey: teammateNameMap
      });
    }
  });

  const selectCandidates = (matches: any[]): RecentMatchCandidate<any>[] => matches.map((match, sourceIndex) => {
    const fullResult = match.data?.fullResult || {};
    const matchInfo = fullResult.matchInfo && typeof fullResult.matchInfo === "object"
      ? fullResult.matchInfo
      : {};
    const first = (...values: unknown[]) => values.find((value) => value !== undefined && value !== null && value !== "");
    const rawId = first(match.match_id, fullResult.matchId, fullResult.match_id, fullResult.id);
    // The shared best-match selector reads `candidate.value.benchmark.score`.
    // Storage rows keep the canonical benchmark nested under
    // `data.fullResult`; expose a shallow selector-only view so score ranking
    // sees that canonical value without mutating the DB row or dropping its
    // data for downstream aggregation.
    const selectorValue = {
      ...match,
      benchmark: fullResult.benchmark,
    };
    return {
      id: typeof rawId === "string" ? rawId : String(rawId ?? ""),
      createdAt: String(first(fullResult.createdAt, matchInfo.date, match.updated_at) || "") || null,
      matchType: String(first(fullResult.matchType, fullResult.match_type, matchInfo.matchType, match.match_type) || "") || null,
      gameMode: String(first(fullResult.gameMode, fullResult.game_mode, matchInfo.gameMode, matchInfo.mode, match.game_mode) || "") || null,
      mapName: String(first(fullResult.mapName, fullResult.map_name, matchInfo.mapName, matchInfo.mapId, match.map_name) || "") || null,
      sourceIndex: Number.isFinite(match.__sourceIndex) ? match.__sourceIndex : sourceIndex,
      value: selectorValue,
    };
  });

  const selectedGroupMatches = new Map<string, any[]>();
  const bestGroupMatches = new Map<string, any[]>();
  const displayGroupKey = (value: { teamMode: "duo" | "squad"; memberNamesByKey: Map<string, string> }) => {
    const names = Array.from(value.memberNamesByKey.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, displayName]) => displayName)
      .join(", ");
    return value.teamMode === "duo" ? `듀오 · ${names}` : names;
  };
  const groups = Array.from(groupMap.entries()).map(([normalizedKey, value]) => {
    const latestSelection = selectRecentMatches(selectCandidates(value.matches), { limit: SQUAD_ANALYSIS_MATCH_LIMIT });
    const latestMatches = latestSelection.selected.map((candidate) => candidate.value);
    const supportedCandidates = latestSelection.selected.filter(candidate => !candidate.value.__calculationPending);
    const bestMatches = selectSquadAnalysisCandidates(supportedCandidates).map((candidate) => candidate.value);
    selectedGroupMatches.set(normalizedKey, latestMatches);
    bestGroupMatches.set(normalizedKey, bestMatches);
    return {
    groupKey: displayGroupKey(value),
    teamMode: value.teamMode,
    matchCount: latestMatches.length,
    calculationPendingMatchCount: latestMatches.filter(match => match.__calculationPending).length,
    matchIds: latestMatches.map((match) => match.match_id),
    members: Array.from(value.memberNamesByKey.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, displayName]) => displayName)
    };
  }).sort((a, b) => b.matchCount - a.matchCount);

  if (!groupKey) {
    return { groups: withPendingTeamMatches(history, lowerNickname, groups,
      new Set(squadMatches.map(match => match.match_id))) };
  }

  const selectedGroup = groups.find(g => g.groupKey === groupKey);
  if (!selectedGroup) {
    throw new Error("Selected squad group not found.");
  }

  const normalizedGroupKey = Array.from(groupMap.entries())
    .find(([, value]) => displayGroupKey(value) === groupKey)?.[0];
  if (!normalizedGroupKey) throw new Error("Selected squad group not found.");
  const allTargetMatches = selectedGroupMatches.get(normalizedGroupKey) || [];
  const targetMatches = allTargetMatches.filter(match => !match.__calculationPending);
  if (targetMatches.length === 0) {
    return {
      groupKey, groups, analysisAvailability: "basic_only" as const,
      analysisUnavailableReason: "calculation_upgrade_required" as const,
      matchCount: allTargetMatches.length,
      basicMatches: allTargetMatches.map(match => buildCalculationPendingMatch({ ...match.data.fullResult, matchId: match.match_id })),
    };
  }
  const analysisMatches = bestGroupMatches.get(normalizedGroupKey) || [];
  const matchCount = analysisMatches.length;

  // 팀 관측 비교 기준은 지원하는 계산 버전(2·3·4)의 집계를 합쳐 쓴다. 팀 관측값의 산식은 버전과 무관하다.
  // 선택 경기에 지원하지 않는 계산 버전이 섞이거나 조회가 실패하면 비교를 보류한다.
  const calculationVersions = new Set(analysisMatches.map(match => match.data?.fullResult?.calculationVersion));
  const loadTeamBenchmark = async () => {
    if (!calculationVersions.size || ![...calculationVersions].every(isSupportedAnalysisCalculationVersion)) return null;
    const { data: benchmarkRows, error: benchmarkError } = await supabase
      .from("pubg_team_benchmarks")
      // 잡을 수 있었던 기절 열은 migration 적용 전에도 조회가 실패하지 않도록 *로 읽는다.
      .select("*")
      .eq("team_mode", selectedGroup.teamMode)
      .in("calculation_version", [...SUPPORTED_ANALYSIS_CALCULATION_VERSIONS])
      .eq("observation_version", SQUAD_OBSERVATION_VERSION);
    if (benchmarkError) console.warn("[SQUAD-TEAM-BENCHMARK]", benchmarkError.message);
    else return toTeamBenchmarkStats(
      sumTeamBenchmarkRows(Array.isArray(benchmarkRows) ? benchmarkRows as TeamBenchmarkRow[] : []),
      selectedGroup.teamMode,
    );
    return null;
  };
  const squadObservation = aggregateSquadObservations(analysisMatches.map(squadObservationInput));

  // 팀원 경기당 피해량 비교 평균. 조회가 실패하거나 표본이 모자라면 피해량 기록을 만들지 않고 나머지 분석은 그대로 진행한다.
  const damageCombos = [...new Map(analysisMatches.flatMap((match): Array<[string, { gameMode: string; matchType: string }]> => {
    const { mode, matchType } = match.__eligibility ?? {};
    return mode && matchType ? [[`${mode}|${matchType}`, { gameMode: mode, matchType }]] : [];
  })).values()];
  const loadDamageBaseline = async () => {
    // 모드·경기 유형을 모르는 경기가 하나라도 있으면 그 경기의 비교 기준을 정할 수 없어 쓰지 않는다.
    if (!damageCombos.length || !analysisMatches.every(match => match.__eligibility?.mode && match.__eligibility?.matchType)) return null;
    try {
      const { data: damageRows, error: damageError } = await supabase
        .from("benchmark_stats_by_tier_v2")
        .select("game_mode, match_type, calculation_version, filter_version, population_evidence_version, avg_damage, avg_damage_count")
        .in("game_mode", [...new Set(damageCombos.map(combo => combo.gameMode))])
        .in("match_type", [...new Set(damageCombos.map(combo => combo.matchType))])
        .in("calculation_version", [...SUPPORTED_ANALYSIS_CALCULATION_VERSIONS]);
      if (damageError) console.warn("[SQUAD-DAMAGE-BASELINE]", damageError.message);
      else return squadDamageBaseline((damageRows ?? []).filter(isTrustedBenchmarkAggregate), damageCombos);
    } catch (error) {
      console.warn("[SQUAD-DAMAGE-BASELINE]", (error as Error)?.message || error);
    }
    return null;
  };

  const teamMatches = analysisMatches.map(match => ({ match_id: match.match_id as string,
    teammates: (match.originalTeam as any[]).map(member => ({ name: String(member.name ?? ""), account_id: member.accountId || member.playerId }))
      .filter(member => member.name && member.account_id && member.account_id !== owner.account) }));
  const [teamBenchmark, damageBaseline, mateRecords] = await Promise.all([loadTeamBenchmark(), loadDamageBaseline(),
    owner.account ? loadMatePersonalRecords(supabase, cachePlatform, teamMatches) : null]);
  const recordedSummary = recordedSquadSummary(history, selectedGroup.teamMode, selectedGroup.members,
    new Set(analysisMatches.map(match => match.match_id)));

  const memberNameByKey = new Map<string, string>();
  const addSquadMember = (name: string) => {
    const displayName = String(name || "").trim();
    const normalizedName = normalizeName(displayName);
    if (!displayName || !normalizedName) return;
    if (!memberNameByKey.has(normalizedName)) {
      memberNameByKey.set(normalizedName, displayName);
    }
  };

  addSquadMember(nickname);
  selectedGroup.members.forEach(addSquadMember);
  const squadMemberKeys = Array.from(memberNameByKey.keys());

  const playerAccumStats: Record<string, { damage: number; kills: number; assists: number; dbnos: number }> = {};
  squadMemberKeys.forEach(key => {
    playerAccumStats[key] = { damage: 0, kills: 0, assists: 0, dbnos: 0 };
  });


  analysisMatches.forEach(m => {
    const data = m.data || {};
    const fullResult = data.fullResult || {};
    const team = fullResult.team || [];
    team.forEach((t: any) => {
      const matchingMemberKey = squadMemberKeys.find(memberKey => memberKey === normalizeName(t.name));
      if (matchingMemberKey) {
        playerAccumStats[matchingMemberKey].damage += t.damageDealt || 0;
        playerAccumStats[matchingMemberKey].kills += t.kills || 0;
        playerAccumStats[matchingMemberKey].assists += t.assists || 0;
        playerAccumStats[matchingMemberKey].dbnos += t.DBNOs || 0;
      }
    });
  });


  const totalStats = { damage: 0, kills: 0, assists: 0, dbnos: 0 };
  squadMemberKeys.forEach(key => {
    const stats = playerAccumStats[key];
    totalStats.damage += stats.damage;
    totalStats.kills += stats.kills;
    totalStats.assists += stats.assists;
    totalStats.dbnos += stats.dbnos;
  });

  let maxDamageName = "";
  let maxDamageValue = -1;
  let maxDbnoName = "";
  let maxDbnoValue = -1;
  let maxKillName = "";
  let maxKillValue = -1;
  let maxAssistName = "";
  let maxAssistValue = -1;

  squadMemberKeys.forEach(key => {
    const name = memberNameByKey.get(key) || key;
    const stats = playerAccumStats[key];
    if (stats.damage > maxDamageValue) {
      maxDamageValue = stats.damage;
      maxDamageName = name;
    }
    if (stats.dbnos > maxDbnoValue) {
      maxDbnoValue = stats.dbnos;
      maxDbnoName = name;
    }
    if (stats.kills > maxKillValue) {
      maxKillValue = stats.kills;
      maxKillName = name;
    }
    if (stats.assists > maxAssistValue) {
      maxAssistValue = stats.assists;
      maxAssistName = name;
    }
  });

  const memberRecords = buildSquadMemberRecords({
    matches: analysisMatches.map(match => ({
      team: match.data?.fullResult?.team,
      initiative_rate: match.data?.fullResult?.initiative_rate,
      initiativeSampleCount: match.data?.fullResult?.initiativeSampleCount,
      deathContext: match.data?.fullResult?.deathContext,
      timeline: match.data?.fullResult?.timeline,
      mates: new Map((match.data?.fullResult?.team ?? []).flatMap((member: any) => {
        const record = mateRecords?.get(match.match_id)?.get(member.accountId || member.playerId);
        return record ? [[normalizeName(member.name), record] as const] : [];
      })),
    })),
    memberKeys: squadMemberKeys,
    selfKey: normalizeName(nickname),
    keyOf: normalizeName,
    damageBaseline,
  });

  const observationInputs = analysisMatches.map(squadObservationInput);
  const firstKnocksByAccount = repeatedFirstKnocks(observationInputs.map(input => input.observation));
  const firstKnocksByKey = new Map(analysisMatches.flatMap(match => (match.data?.fullResult?.team ?? []).flatMap((member: any) => {
    const record = firstKnocksByAccount.get(member.accountId ?? member.playerId);
    return record ? [[normalizeName(member.name), record] as const] : [];
  })));

  const roleProfiles = squadMemberKeys.map(key => {
    const name = memberNameByKey.get(key) || key;
    const stats = playerAccumStats[key];
    const shares = {
      damage: totalStats.damage > 0 ? Math.round((stats.damage / totalStats.damage) * 100) : null,
      kill: totalStats.kills > 0 ? Math.round((stats.kills / totalStats.kills) * 100) : null,
      assist: totalStats.assists > 0 ? Math.round((stats.assists / totalStats.assists) * 100) : null,
      dbno: totalStats.dbnos > 0 ? Math.round((stats.dbnos / totalStats.dbnos) * 100) : null
    };

    let role = "전술가";
    let roleDesc = "균형 잡힌 전투 지표를 유지하며 팀의 운영을 돕는 전략가입니다.";

    const deviations = [
      { key: "메인 딜러", val: shares.damage, desc: "팀의 주력 화력을 담당하며 가장 높은 딜량 지분을 보유합니다.", isLeader: maxDamageName === name },
      { key: "선봉장", val: shares.dbno, desc: "교전 시 먼저 적을 기절시켜 전투의 포문을 여는 돌격대장입니다.", isLeader: maxDbnoName === name },
      { key: "해결사", val: shares.kill, desc: "기절한 적을 확실하게 마무리하거나 교전을 승리로 결정짓는 종결자입니다.", isLeader: maxKillName === name },
      { key: "지원가", val: shares.assist, desc: "아군의 전투를 보조하고 뛰어난 어시스트 기여도를 보여주는 서포터입니다.", isLeader: maxAssistName === name }
    ];

    const leaderCategories = deviations.filter(d => d.isLeader && d.val !== null);

    if (leaderCategories.length > 0) {
      const bestCategory = leaderCategories.sort((a, b) => (b.val ?? -Infinity) - (a.val ?? -Infinity))[0];
      role = bestCategory.key;
      roleDesc = bestCategory.desc;
    }

    return {
      name,
      role,
      roleDesc,
      avgDamage: matchCount > 0 ? Math.round(stats.damage / matchCount) : null,
      avgKills: matchCount > 0 ? Number((stats.kills / matchCount).toFixed(1)) : null,
      avgAssists: matchCount > 0 ? Number((stats.assists / matchCount).toFixed(1)) : null,
      avgDbnos: matchCount > 0 ? Number((stats.dbnos / matchCount).toFixed(1)) : null,
      totalDamage: stats.damage,
      totalKills: stats.kills,
      shares,
      records: memberRecords.get(key) ?? null,
      firstKnocks: firstKnocksByKey.get(key) ?? null
    };
  });

  const teamStats = {
    avgIsolation: null,
    avgTradeLatency: squadObservation.avgTradeLatency === null ? null : Math.round(squadObservation.avgTradeLatency),
    totalSmokeRescues: squadObservation.smokeRescues,
    totalRevives: squadObservation.revives,
    avgCoverRate: null,
    totalTeamWipes: null,
    totalTeammateKnocks: squadObservation.knocks,
    observedMatchCount: squadObservation.status === "observed" ? squadObservation.matchCount : null,
    totalTradeableKnocks: squadObservation.eligibleKnocks,
    totalTradeableTradeKills: squadObservation.eligibleTradeKills,
    totalTradeKills: squadObservation.tradeKills,
    knockResponse: squadObservation.knockResponse,
  };
  const { performance, scores } = computeSquadPerformance(analysisMatches.map(match => {
    const { stats, totalTeams, matchReport } = match.data?.fullResult ?? {};
    return { winPlace: stats?.winPlace, totalTeams, matchReport };
  }));

  const matchesSummary = targetMatches.map(m => {
    const fullResult = (m.data as any)?.fullResult || {};
    const mapName = fullResult.mapName || "Unknown";
    const stats = fullResult.stats || {};
    const winPlace = stats.winPlace || 0;
    return {
      matchId: m.match_id,
      calculationVersion: fullResult.calculationVersion,
      mapName,
      mapDisplayName: MAP_NAMES[mapName] || mapName,
      winPlace,
      createdAt: fullResult.createdAt || m.updated_at
    };
  }).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const causeSceneInputs: SquadCauseSceneMatchInput[] = analysisMatches.map(m => {
    const fullResult = (m.data as any)?.fullResult || {};
    const mapName = fullResult.mapName || "Unknown";
    return {
      matchId: m.match_id,
      calculationVersion: fullResult.calculationVersion,
      mapName,
      mapDisplayName: MAP_NAMES[mapName] || mapName,
      winPlace: fullResult.stats?.winPlace || 0,
      createdAt: fullResult.createdAt || m.updated_at,
      fullResult
    };
  });

  // 장면의 닉네임은 해당 경기 타임라인과 일치해야 한다.
  const causeScenes: SquadCauseScene[] = extractSquadCauseScenes(causeSceneInputs.map((input, i) =>
    analysisMatches[i].originalTeam ? {...input, fullResult: {...input.fullResult, team: analysisMatches[i].originalTeam}} : input), {
    maxScenes: 5,
    benchmarkTradeLatencyMs: null
  });

  return {
    groupKey,
    teamMode: selectedGroup.teamMode,
    // `matchCount`는 팀 지표·역할·AI에 쓰는 경기 수다. 같은 조합의 최신 20경기 중 상세 보관 기간(14일)이 남고 팀 관측이 있는 경기를 모두 쓴다.
    // 그보다 많은 최근 경기가 있으면 `latestMatchCount`로 구분한다.
    matchCount,
    latestMatchCount: targetMatches.length,
    calculationPendingMatchCount: allTargetMatches.length - targetMatches.length,
    bestMatchCount: analysisMatches.length,
    matchesSummary,
    recordedSummary,
    selectedMatchIds: analysisMatches.map((match) => match.match_id),
    focusFireObservation: aggregateSquadFocusFire(analysisMatches.map((match) => ({
      matchId: match.match_id, observation: match.data?.fullResult?.squadFocusFire,
    }))),
    squadObservation,
    stats: teamStats,
    scores,
    performance,
    squadGrade: performance?.grade ?? null,
    roleProfiles,
    causeScenes,
    review: buildSquadReview(causeSceneInputs, roleProfiles.map(profile => profile.name), causeScenes),
    recapFacts: {
      damageTrend: history ? squadDamageTrend(recordedTeamMatches(history, selectedGroup.teamMode, selectedGroup.members), nickname,
        roleProfiles.map(profile => profile.name), causeSceneInputs.map(input => ({ matchId: input.matchId, team: input.fullResult.team }))) : [],
      revivesComplete: hasCompleteReviveLinks(causeSceneInputs, roleProfiles.map(profile => profile.name)),
    },
    benchmarkStats: teamBenchmark ?? {
      tier: null,
      avgIsolation: null,
      avgTradeLatency: null,
      avgReviveRate: null,
      avgSmokeRate: null,
      avgTeammateKnocks: null,
      avgTradeableTradeRate: null,
      avgTeamWipes: null,
    }
  };
}
