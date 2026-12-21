import { playerHistory } from "@/lib/pubg/playerHistory.server";
import { readPerformanceCache, readPerformanceStates } from "@/lib/pubg/performanceCache";
import { readRetainedPerformance } from "@/lib/pubg/retainedPerformance";
import { toBattleRoyaleMapId } from "@/lib/stats/mapDisplayName";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { RESULT_VERSION } from "@/lib/pubg-analysis/constants";
import { getLegacyFullResultForHistory, normalizePlatform } from "@/lib/pubg-analysis/cacheIdentity";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { buildMatchSummary, buildBasicMatchSummary } from "@/lib/pubg-analysis/matchSummary";
import { buildPlayerMatchRecordFromParticipant, fetchAndIngestBasicMatchSummaryOutcome } from "@/lib/pubg/playerMatchesIngest";
import { buildPlayerMatchIdentityFilter, hasObservedPlayerMatchValues, upsertPlayerMatches } from "@/lib/pubg/playerMatches";
import { readTeammateNames } from "@/lib/pubg/playerMatchTeammates";
import { normalizeMatchId } from "@/lib/pubg-analysis/recentMatchSelection";
import { normalizeRecentMatchIds, RECENT_MATCH_LIMIT } from "@/lib/pubg/recentMatches";
import { blockPrivatePlayer } from "@/lib/pubg/privatePlayerGuard";
import { resolveCachedPlayerAccountId } from "@/lib/pubg/privatePlayerCache";
import { getPrivatePlayersList } from "@/lib/pubg/privatePlayers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 요청 한 번에 새로 받는 최대 경기 수. 화면이 보내는 최근 경기 수와 같다.
const MATCH_COLLECTION_BATCH = RECENT_MATCH_LIMIT;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

function isAccountId(value: unknown): value is string {
  return typeof value === "string" && /^account\.[A-Za-z0-9_-]+$/.test(value);
}

function hasRenderableBasicSummary(summary: ReturnType<typeof buildBasicMatchSummary>): boolean {
  return typeof summary.stats.kills === "number" && Number.isFinite(summary.stats.kills)
    && typeof summary.stats.damageDealt === "number" && Number.isFinite(summary.stats.damageDealt)
    && typeof summary.stats.winPlace === "number" && Number.isFinite(summary.stats.winPlace)
    && summary.stats.winPlace >= 1;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const matchIds = Array.isArray(body.matchIds)
      ? normalizeRecentMatchIds(body.matchIds)
      : [];
    const platform = normalizePlatform(body.platform || "steam");
    const playerId = normalizeName(body.nickname || body.playerId || "");

    if (!playerId || matchIds.length === 0) {
      return NextResponse.json({ summaries: {}, missingMatchIds: matchIds });
    }

    const cachedAccountId = await resolveCachedPlayerAccountId(platform, playerId);
    const accountId = isAccountId(cachedAccountId) ? cachedAccountId : undefined;
    const privateResponse = await blockPrivatePlayer(platform, playerId, accountId, { lookupUpstream: true });
    if (privateResponse) return privateResponse;
    const checkedAccounts = new Set<string>(accountId ? [accountId] : []);
    const checkCachePrivacy = async (cacheAccountId: string | undefined) => {
      if (!cacheAccountId || checkedAccounts.has(cacheAccountId)) return null;
      const response = await blockPrivatePlayer(platform, playerId, cacheAccountId);
      if (!response) checkedAccounts.add(cacheAccountId);
      return response;
    };

    let query = supabase
      .from("pubg_player_matches")
      .select("match_id, player_id, platform, account_id, played_at, game_mode, map_name, kills, damage, win_place, match_type, knocks, survival_time, teammates, travel_distance, longest_kill")
      .eq("platform", platform);
    const identityFilter = buildPlayerMatchIdentityFilter(playerId, accountId);
    query = identityFilter ? query.or(identityFilter) : query.eq("player_id", playerId);
    const { data: playerMatchesData, error: playerMatchesError } = await query.in("match_id", matchIds);
    if (playerMatchesError) {
      console.error("[MATCHES-SUMMARY] player match read failed", playerMatchesError);
      return NextResponse.json({ error: "최근 매치 요약을 불러오지 못했습니다." }, { status: 503 });
    }

    const owner = accountId ? await playerHistory(supabase, platform, playerId, matchIds, accountId, playerMatchesData ?? []) : null;
    // 경기별 계정이 검증된 경우에만 이전 이름의 상세 분석을 조회한다.
    const telemetry = supabase.from("processed_match_telemetry")
      .select("match_id, player_id, platform, data").eq("platform", platform);
    const scoped = owner && owner.aliases.length > 1 ? telemetry.in("player_id", owner.aliases) : telemetry.eq("player_id", playerId);
    const { data: telemetryData, error } = await scoped.in("match_id", matchIds);

    if (error) {
      console.error("[MATCHES-SUMMARY] performance read failed", error);
      return NextResponse.json({ error: "최근 매치 요약을 불러오지 못했습니다." }, { status: 500 });
    }

    const summaries: Record<string, any> = {};
    const cachedRecords = new Map<string, any>();
    const storedIds = new Set<string>();
    const existingMatchIds = new Set<string>();
    const ingestedMatchIds: string[] = [];
    for (const row of telemetryData || []) {
      const matchId = normalizeMatchId(row.match_id);
      if (!matchId || !matchIds.includes(matchId)) continue;
      const historical = owner?.at(matchId) ?? playerId;
      if (historical !== playerId && (row.player_id !== historical || row.platform !== platform)) continue;
      const fullResult = getLegacyFullResultForHistory(row, historical, platform);
      if (!fullResult || fullResult.v !== RESULT_VERSION) continue;
      const embeddedAccountId = fullResult.stats?.playerId;
      if (embeddedAccountId != null && !isAccountId(embeddedAccountId)) continue;
      const resultAccountId = isAccountId(fullResult.stats?.playerId) ? fullResult.stats.playerId : undefined;
      if (accountId && resultAccountId && resultAccountId !== accountId) continue;
      if (historical !== playerId && resultAccountId !== accountId) continue;
      const cachePrivateResponse = await checkCachePrivacy(resultAccountId);
      if (cachePrivateResponse) return cachePrivateResponse;
      const embeddedId = fullResult.matchId || fullResult.match_id;
      if (embeddedId != null && normalizeMatchId(embeddedId) !== matchId) continue;

      const summary = buildMatchSummary(fullResult);
      if (summary) {
        // Legacy fullResult payloads may omit their embedded match ID. The
        // storage row was queried by the canonical ID, so retain it as the
        // authoritative navigation identity for history/detail consumers.
        summary.matchId = matchId;
        summaries[matchId] = summary;
        if (historical !== playerId) continue;
        cachedRecords.set(matchId, {
          // 경기 기록에는 맵 ID를 저장한다. 분석 요약의 mapName은 한글 표시명이라 되돌린다.
          created_at: summary.createdAt, game_mode: summary.gameMode, map_name: toBattleRoyaleMapId(summary.mapName) ?? summary.mapName,
          match_type: summary.matchType, kills: fullResult.stats?.kills, damage: fullResult.stats?.damageDealt,
          win_place: fullResult.stats?.winPlace, knocks: fullResult.stats?.DBNOs,
          survival_time: fullResult.stats?.timeSurvived, account_id: fullResult.stats?.playerId,
        });
      }
    }

    // 2순위: pubg_player_matches (기본 스탯 DB)
    {
      const teammates = await readTeammateNames(supabase, platform, (playerMatchesData || []).flatMap(row => {
        const matchId = normalizeMatchId(row.match_id);
        return matchId ? [{ ...row, match_id: matchId }] : [];
      }));
      for (const row of playerMatchesData || []) {
        const matchId = normalizeMatchId(row.match_id);
        if (!matchId || !matchIds.includes(matchId)) continue;
        if (row.account_id != null && !isAccountId(row.account_id)) continue;
        const rowAccountId = isAccountId(row.account_id) ? row.account_id : undefined;
        if (accountId && rowAccountId && rowAccountId !== accountId) continue;
        const cachePrivateResponse = await checkCachePrivacy(rowAccountId);
        if (cachePrivateResponse) return cachePrivateResponse;
        existingMatchIds.add(matchId);
        if (hasObservedPlayerMatchValues(row)) storedIds.add(matchId);
        if (!summaries[matchId]) {
          const summary = buildBasicMatchSummary({ ...row, match_id: matchId, teammate_names: teammates.get(matchId) });
          if (hasRenderableBasicSummary(summary)) summaries[matchId] = summary;
        }
      }
    }

    // 3순위: match_stats_raw (전적 원본 스탯 DB)
    const stillMissingIds = matchIds.filter((id: string) => !summaries[id]);
    if (stillMissingIds.length > 0) {
      const { data: rawStatsData, error: rawStatsError } = await supabase
        .from("match_stats_raw")
        .select("match_id, player_id, platform, created_at, damage, kills, win_place, game_mode, map_name")
        .eq("platform", platform)
        .eq("player_id", playerId)
        .in("match_id", stillMissingIds);
      if (rawStatsError) {
        console.error("[MATCHES-SUMMARY] raw stats read failed", rawStatsError);
        return NextResponse.json({ error: "최근 매치 요약을 불러오지 못했습니다." }, { status: 503 });
      }

      for (const row of rawStatsData || []) {
        const matchId = normalizeMatchId(row.match_id);
        if (!matchId || !matchIds.includes(matchId) || summaries[matchId]) continue;
        const summary = buildBasicMatchSummary({ ...row, match_id: matchId });
        if (hasRenderableBasicSummary(summary)) summaries[matchId] = summary;
        cachedRecords.set(matchId, row);
      }
    }

    // A summary cache hit does not imply that the paginated basic row exists.
    // Insert absent rows only. Existing incomplete rows remain pending for
    // official collection; ignoreDuplicates cannot repair or acknowledge them.
    const repairs = [...cachedRecords].flatMap(([matchId, row]) => {
      const createdAt = row.created_at;
      if (existingMatchIds.has(matchId) || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))
        || ![row.kills, row.damage, row.win_place].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
        || row.win_place < 1) return [];
      const record = buildPlayerMatchRecordFromParticipant({
        matchId, nickname: playerId, platform, createdAt,
        gameMode: row.game_mode || 'unknown', mapName: row.map_name || 'unknown',
        matchType: row.match_type || 'unknown', kills: row.kills, damage: row.damage,
        winPlace: row.win_place, knocks: row.knocks, survivalTime: row.survival_time,
      });
      if (!hasObservedPlayerMatchValues(record)) return [];
      return [{ ...record, ...(typeof row.account_id === 'string' && /^account\.[A-Za-z0-9_-]+$/.test(row.account_id) ? { account_id: row.account_id } : {}) }];
    });
    if (repairs.length) {
      if (!await upsertPlayerMatches(supabase, repairs, { ignoreDuplicates: true })) {
        return NextResponse.json({ error: '기본 전적을 저장하지 못했습니다.' }, { status: 503 });
      }
      // An ignored conflict is not proof of persistence: another request may
      // have inserted incomplete values or a different account under this key.
      const { data: repairedRows, error: repairReadError } = await supabase
        .from("pubg_player_matches")
        .select("match_id, player_id, platform, account_id, played_at, game_mode, map_name, kills, damage, win_place, match_type")
        .eq("platform", platform)
        .eq("player_id", playerId)
        .in("match_id", repairs.map(record => record.match_id));
      if (repairReadError) return NextResponse.json({ error: '기본 전적 저장 결과를 확인하지 못했습니다.' }, { status: 503 });
      for (const record of repairs) {
        const saved = (repairedRows || []).find(row => normalizeMatchId(row.match_id) === record.match_id
          && hasObservedPlayerMatchValues(row)
          && (!accountId || row.account_id == null || row.account_id === accountId)
          && (!record.account_id || row.account_id === record.account_id));
        if (saved) {
          const cachePrivateResponse = await checkCachePrivacy(isAccountId(saved.account_id) ? saved.account_id : undefined);
          if (cachePrivateResponse) return cachePrivateResponse;
          storedIds.add(record.match_id);
          ingestedMatchIds.push(record.match_id);
        }
      }
    }

    // 최근 경기 한 화면(최대 20개)을 한 번에 병렬로 받는다. /matches는 PUBG 호출 한도에 포함되지 않는다.
    // 입력이 최대 20개라 nextMatchIds는 지금 항상 빈 배열이다. 실패한 경기는 missingMatchIds로 남아 사용자가 다시 시도한다.
    const uningestedIds = matchIds.filter((id: string) => !storedIds.has(id));
    let nextMatchIds: string[] = [];
    let collectionStopped = false;
    if (body.collect !== false && uningestedIds.length > 0) {
      const apiKey = (process.env.PUBG_API_KEY || "").split(" ")[0];
      if (apiKey) {
        // 비공개 목록은 요청당 한 번만 읽는다. 읽기에 실패하면 경기마다 다시 읽어 기존처럼 실패로 닫는다.
        const privatePlayers = await getPrivatePlayersList(supabase).catch(() => undefined);
        const outcomes = await Promise.all(
          uningestedIds.slice(0, MATCH_COLLECTION_BATCH).map((id: string) =>
            fetchAndIngestBasicMatchSummaryOutcome(supabase, id, playerId, platform, apiKey, { signal: request.signal,
              ...(accountId ? { expectedAccountId: accountId } : {}), ...(privatePlayers ? { privatePlayers } : {}) })
          )
        );

        for (const { record } of outcomes) {
          const matchId = normalizeMatchId(record?.match_id);
          if (record && matchId && matchIds.includes(matchId)) {
            storedIds.add(matchId);
            ingestedMatchIds.push(matchId);
            // 방금 수집한 기록의 팀원은 수집 시점에 비공개를 이미 걸렀다.
            if (!summaries[matchId]) summaries[matchId] = buildBasicMatchSummary({ ...record, match_id: matchId,
              teammate_names: record.teammates?.map(teammate => teammate.name).slice(0, 4) });
          }
        }
        collectionStopped = outcomes.some((outcome) => outcome.status === "rate_limited" || outcome.httpStatus === 401 || outcome.httpStatus === 403)
          || outcomes.every((outcome) => outcome.status === "network_error" || outcome.status === "upstream_error");
        if (!request.signal.aborted && !collectionStopped) {
          nextMatchIds = uningestedIds.slice(MATCH_COLLECTION_BATCH);
        }
      } else collectionStopped = true;
    }

    const retained = await readRetainedPerformance(supabase, platform, playerId, matchIds, accountId);
    for (const [id, summary] of Object.entries(retained)) {
      if (summaries[id]?.summarySource === "processed_match_telemetry") continue;
      // 기본 전적은 공식 DB 값을 우선하고, 성과만 보존된 분석에서 보충한다.
      const basic = summaries[id];
      summaries[id] = { ...basic, ...summary, stats: { ...summary.stats,
        ...(basic ? { kills: basic.stats.kills, damageDealt: basic.stats.damageDealt,
          winPlace: basic.stats.winPlace } : {}) } };
    }
    const performances = await readPerformanceCache(supabase, platform, playerId, matchIds, accountId);
    for (const [id, benchmark] of Object.entries(performances)) {
      if (summaries[id] && !summaries[id].benchmark) { summaries[id].benchmark = benchmark; summaries[id].performanceOnly = true; }
    }
    const performanceStates = await readPerformanceStates(supabase, platform, playerId, matchIds, accountId);
    for (const [id, state] of Object.entries(performanceStates)) if (summaries[id]) summaries[id].performanceState = state;
    return NextResponse.json({
      summaries,
      missingMatchIds: matchIds.filter((id: string) => !storedIds.has(id)),
      nextMatchIds,
      collectionStopped,
      ingestedMatchIds,
    }, {headers: {"Cache-Control": "no-store"}});
  } catch (error: unknown) {
    console.error("[MATCHES-SUMMARY] request failed", error);
    return NextResponse.json(
      { error: "최근 매치 요약을 불러오지 못했습니다." },
      { status: 500 }
    );
  }
}
