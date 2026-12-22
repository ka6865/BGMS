"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trackEvent } from "@/lib/analytics";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import { buildBasicMatchSummary } from "@/lib/pubg-analysis/matchSummary";
import type { PlayerMatchRecord } from "@/lib/pubg/playerMatches";
import { hasObservedPlayerMatchValues } from "@/lib/pubg/playerMatches";
import { normalizeMatchId } from "@/lib/pubg-analysis/recentMatchSelection";
import { normalizeRecentMatchIds, RECENT_MATCH_LIMIT } from "@/lib/pubg/recentMatches";
import { normalizeDiscoveredMatchIds } from "@/lib/pubg/matchDiscovery";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { parseStatsPlatform } from "@/lib/stats/statsPageModel";
import type {
  PlayerStatsResponse,
  StatsErrorType,
  StatsHistoryStatus,
  StatsMatchFilter,
  StatsMatchModeMeta,
  StatsMode,
  StatsModeAvailability,
  StatsPageStatus,
  StatsPartialReason,
  StatsPartySize,
  StatsPlatform,
  StatsSectionTab,
} from "@/types/stats-page";

const REFRESH_COOLDOWN_MS = 60_000;
const PERFORMANCE_POLL_INTERVAL_MS = 10_000;
const PERFORMANCE_MAX_POLLS = 6;
const PERFORMANCE_PENDING_STATES = new Set(["pending", "running", "retry"]);
const PARTIAL_REASONS: readonly StatsPartialReason[] = [
  "summary_batch_failed",
  "summary_missing",
  "detail_failed",
  "analysis_failed",
  "stats_stale",
  "stats_save_failed",
  "history_discovery_failed",
  "stats_unavailable",
];
const STATS_MODES: readonly StatsMode[] = ["ranked", "normal"];

export interface UseStatsPageControllerOptions {
  initialPlatform?: string;
  initialNickname?: string;
  initialTab?: StatsSectionTab;
  initialGroupKey?: string;
}

export interface StatsSearchRequest {
  nickname?: string;
  platform?: StatsPlatform;
  seasonId?: string;
  forceRefresh?: boolean;
}

export interface StatsPageController {
  status: StatsPageStatus;
  result: PlayerStatsResponse | null;
  error: { type: StatsErrorType; message: string; retryAt?: number } | null;
  suggestedPlayers: readonly { nickname: string; platform: StatsPlatform }[];
  refreshAvailableAt?: number;
  isRefreshCoolingDown: boolean;
  partialReasons: readonly StatsPartialReason[];
  platform: StatsPlatform;
  nickname: string;
  seasonId: string;
  sectionTab: StatsSectionTab;
  groupKey?: string;
  statsMode: StatsMode;
  partySize: StatsPartySize;
  matchFilter: StatsMatchFilter;
  matchSummaries: Record<string, MatchSummaryData>;
  missingMatchIds: ReadonlySet<string>;
  matchModeMeta: Record<string, StatsMatchModeMeta>;
  summaryStatus: "idle" | "loading" | "ready" | "error";
  collectionProgress?: { loaded: number; total: number };
  matchIds: readonly string[];
  /** 가장 최근에 확인한 전체 전적 첫 페이지 ID. 최근 경기 요약 패널이 사용한다. */
  recentMatchIds: readonly string[] | null;
  /** AI 분석 입력. 처음 확인한 목록으로 정하고 이후에는 applyRecentMatchIdsToAi로만 바꾼다. */
  aiMatchIds: readonly string[] | null;
  applyRecentMatchIdsToAi: () => void;
  historyStatus: StatsHistoryStatus;
  historyPage: number;
  historyTotalPages: number;
  historyTotalCount: number;
  setPlatform(value: StatsPlatform): void;
  setNickname(value: string): void;
  setSeasonId(value: string): void;
  setSectionTab(value: StatsSectionTab): void;
  setGroupKey(value?: string): void;
  setStatsMode(value: StatsMode): void;
  setPartySize(value: StatsPartySize): void;
  setMatchFilter(value: StatsMatchFilter): void;
  search(request?: StatsSearchRequest): Promise<PlayerStatsResponse | null>;
  refresh(): Promise<void>;
  retrySummaries(): Promise<void>;
  setHistoryPage(page: number): Promise<void>;
  retryHistory(): Promise<void>;
  onModeDetected(matchId: string, gameMode: string, matchType?: string, mapName?: string): void;
  reportPartial(reason: StatsPartialReason, sourceId: string): void;
  clearPartial(reason: StatsPartialReason, sourceId: string): void;
}

type ControllerError = StatsPageController["error"];
type PartialSources = Map<StatsPartialReason, Set<string>>;

function mergeModeMeta(primary: StatsMatchModeMeta | undefined, fallback?: StatsMatchModeMeta): StatsMatchModeMeta {
  const matchType = primary?.matchType;
  return {
    gameMode: primary?.gameMode || fallback?.gameMode,
    matchType: matchType && matchType.toLowerCase() !== "unknown" ? matchType : fallback?.matchType || matchType,
    mapName: primary?.mapName || fallback?.mapName,
  };
}

function emptyPartialSources(): PartialSources {
  return new Map(PARTIAL_REASONS.map((reason) => [reason, new Set<string>()]));
}

function normalizeSeason(value?: string): string {
  return value && value !== "null" && value !== "undefined" ? value : "";
}

function playerIdentity(platform: StatsPlatform, nickname: string, seasonId: string): string {
  return `${platform}:${nickname.trim().toLowerCase()}:${seasonId}`;
}

function requestIdentity(request: Required<StatsSearchRequest>): string {
  return `${playerIdentity(request.platform, request.nickname, request.seasonId)}:${request.forceRefresh}`;
}

function parseRetryAt(value: string | null, now: number): number {
  if (!value) return now + REFRESH_COOLDOWN_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000;
  const absolute = Date.parse(value);
  return Number.isFinite(absolute) ? Math.max(now, absolute) : now + REFRESH_COOLDOWN_MS;
}

function parseRetryAfterSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseStatsAvailability(value: unknown): Partial<Record<StatsMode, StatsModeAvailability>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const parsed: Partial<Record<StatsMode, StatsModeAvailability>> = {};
  for (const mode of STATS_MODES) {
    const candidate = (value as Record<string, unknown>)[mode];
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const status = (candidate as Record<string, unknown>).status;
    if (status !== "ready" && status !== "stale" && status !== "unavailable") continue;
    const updatedAt = (candidate as Record<string, unknown>).updatedAt;
    parsed[mode] = typeof updatedAt === "string" && updatedAt.trim()
      ? { status, updatedAt: updatedAt.trim() }
      : { status };
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

function isPlayerResponseForRequest(value: unknown, request: Required<StatsSearchRequest>): value is PlayerStatsResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const responseNickname = typeof candidate.nickname === "string" ? normalizeName(candidate.nickname) : "";
  const responsePlatform = parseStatsPlatform(typeof candidate.platform === "string" ? candidate.platform : undefined);
  const responseSeason = typeof candidate.seasonId === "string" ? normalizeSeason(candidate.seasonId) : "";
  return Boolean(
    responseNickname
    && responseNickname === normalizeName(request.nickname)
    && responsePlatform === request.platform
    && candidate.stats
    && typeof candidate.stats === "object"
    && !Array.isArray(candidate.stats)
    && Array.isArray(candidate.recentMatches)
    && (!request.seasonId || responseSeason === request.seasonId),
  );
}

function withRequestTimeout(signal: AbortSignal, timeoutMs = 15_000): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, deadline]);
  const controller = new AbortController();
  const abort = () => {
    controller.abort(signal.aborted ? signal.reason : deadline.reason);
    signal.removeEventListener("abort", abort);
    deadline.removeEventListener("abort", abort);
  };
  if (signal.aborted || deadline.aborted) abort();
  else {
    signal.addEventListener("abort", abort, { once: true });
    deadline.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

function normalizeSuggestions(value: unknown): { nickname: string; platform: StatsPlatform }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const nickname = "nickname" in item && typeof item.nickname === "string" ? item.nickname : "";
    const platform = "platform" in item ? parseStatsPlatform(String(item.platform)) : null;
    return nickname && platform ? [{ nickname, platform }] : [];
  });
}

function normalizeMatchModes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const normalized: Record<string, string> = {};
  for (const [rawId, mode] of Object.entries(value)) {
    if (typeof mode !== "string") continue;
    const matchId = normalizeMatchId(rawId);
    if (matchId && !Object.prototype.hasOwnProperty.call(normalized, matchId)) {
      normalized[matchId] = mode;
    }
  }
  return normalized;
}

function normalizeHistoryRecords(records: readonly PlayerMatchRecord[]): PlayerMatchRecord[] {
  const seen = new Set<string>();
  return records.flatMap((record) => {
    const matchId = normalizeMatchId(record.match_id);
    if (!matchId || seen.has(matchId)) return [];
    seen.add(matchId);
    return [{ ...record, match_id: matchId }];
  });
}

function normalizeSummaryMap(value: unknown): Record<string, MatchSummaryData> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const normalized: Record<string, MatchSummaryData> = {};
  for (const [rawId, summary] of Object.entries(value)) {
    if (!summary || typeof summary !== "object" || Array.isArray(summary)) continue;
    const matchId = normalizeMatchId(rawId)
      ?? normalizeMatchId((summary as { matchId?: unknown }).matchId);
    if (!matchId || Object.prototype.hasOwnProperty.call(normalized, matchId)) continue;
    normalized[matchId] = { ...(summary as MatchSummaryData), matchId };
  }
  return normalized;
}

export function useStatsPageController(
  options: UseStatsPageControllerOptions,
): StatsPageController {
  const initialPlatform = parseStatsPlatform(options.initialPlatform) ?? "steam";
  const [baseStatus, setBaseStatus] = useState<StatsPageStatus>("idle");
  const [result, setResultState] = useState<PlayerStatsResponse | null>(null);
  const [error, setError] = useState<ControllerError>(null);
  const [suggestedPlayers, setSuggestedPlayers] = useState<
    { nickname: string; platform: StatsPlatform }[]
  >([]);
  const [refreshAvailableAt, setRefreshAvailableAtState] = useState<number>();
  const [isRefreshCoolingDown, setIsRefreshCoolingDown] = useState(false);
  const [partialSources, setPartialSources] = useState<PartialSources>(emptyPartialSources);
  const [platform, setPlatformState] = useState<StatsPlatform>(initialPlatform);
  const [nickname, setNicknameState] = useState(options.initialNickname ?? "");
  const [seasonId, setSeasonIdState] = useState("");
  const [sectionTab, setSectionTabState] = useState<StatsSectionTab>(options.initialTab ?? "overview");
  const [groupKey, setGroupKey] = useState<string | undefined>(options.initialGroupKey);
  const [statsMode, setStatsMode] = useState<StatsMode>("ranked");
  const [partySize, setPartySize] = useState<StatsPartySize>("squad");
  const [matchFilter, setMatchFilterState] = useState<StatsMatchFilter>("all");
  const [matchSummaries, setMatchSummaries] = useState<Record<string, MatchSummaryData>>({});
  const [missingMatchIds, setMissingMatchIds] = useState<ReadonlySet<string>>(new Set());
  const [matchModeMeta, setMatchModeMeta] = useState<Record<string, StatsMatchModeMeta>>({});
  const [summaryStatus, setSummaryStatus] = useState<StatsPageController["summaryStatus"]>("idle");
  const [collectionProgress, setCollectionProgress] = useState<StatsPageController["collectionProgress"]>();
  const [recentMatchIds, setRecentMatchIds] = useState<readonly string[] | null>(null);
  const [aiMatchIds, setAiMatchIds] = useState<readonly string[] | null>(null);
  const recentMatchIdsRef = useRef<readonly string[] | null>(null);
  const recentConfirmRequestRef = useRef<AbortController | null>(null);
  // 최근 목록 게시와 새 경기 저장의 순서. 저장이 마지막 게시보다 늦으면 수집 후 다시 확인한다.
  const recentSequenceRef = useRef(0);
  const recentPublishedSequenceRef = useRef(0);
  const [historyMatches, setHistoryMatches] = useState<PlayerMatchRecord[]>([]);
  const [historyStatus, setHistoryStatus] = useState<StatsHistoryStatus>("idle");
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyPage, setHistoryPageState] = useState(1);
  const [historyTotalPages, setHistoryTotalPages] = useState(0);
  const [historyTotalCount, setHistoryTotalCount] = useState(0);
  const [historyResponseVersion, setHistoryResponseVersion] = useState(0);
  const [historyVisible, setHistoryVisible] = useState(() => (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  ));

  const platformRef = useRef(platform);
  const nicknameRef = useRef(nickname);
  const seasonIdRef = useRef(seasonId);
  // 사용자가 시즌을 직접 고른 플레이어·시즌. 응답으로 정해진 화면 시즌은 여기에 넣지 않는다.
  const explicitSeasonRef = useRef<string | null>(null);
  const resultRef = useRef<PlayerStatsResponse | null>(null);
  const refreshAvailableAtRef = useRef<number | undefined>(undefined);
  const playerRequestRef = useRef<{ id: number; controller: AbortController } | null>(null);
  const playerRequestIdRef = useRef(0);
  const inFlightPromiseRef = useRef<{
    key: string;
    promise: Promise<PlayerStatsResponse | null>;
  } | null>(null);
  const summaryRequestRef = useRef<{ id: number; controller: AbortController } | null>(null);
  const summaryRequestIdRef = useRef(0);
  const historyRequestRef = useRef<AbortController | null>(null);
  const historyRequestIdRef = useRef(0);
  const historyPollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyPollAttemptRef = useRef(0);
  const historyPollGenerationRef = useRef(0);
  const historyPageRef = useRef(1);
  const matchFilterRef = useRef<StatsMatchFilter>("all");
  const historySummaryIdsRef = useRef(new Set<string>());
  const rateLimitUntilRef = useRef(new Map<string, number>());
  const activeRouteKeyRef = useRef<string | null>(null);

  const setPlatform = useCallback((value: StatsPlatform) => {
    platformRef.current = value;
    setPlatformState(value);
  }, []);

  const setNickname = useCallback((value: string) => {
    nicknameRef.current = value;
    setNicknameState(value);
  }, []);

  const setSeasonId = useCallback((value: string) => {
    const normalized = normalizeSeason(value);
    seasonIdRef.current = normalized;
    setSeasonIdState(normalized);
  }, []);

  const setSectionTab = useCallback((value: StatsSectionTab) => {
    setSectionTabState(value);
  }, []);

  const setResult = useCallback((value: PlayerStatsResponse | null) => {
    resultRef.current = value;
    setResultState(value);
  }, []);

  const setRefreshAvailableAt = useCallback((value?: number) => {
    refreshAvailableAtRef.current = value;
    setRefreshAvailableAtState(value);
    setIsRefreshCoolingDown(Boolean(value && value > Date.now()));
  }, []);

  const reportPartial = useCallback((reason: StatsPartialReason, sourceId: string) => {
    if (!sourceId) return;
    setPartialSources((previous) => {
      const currentSources = previous.get(reason) ?? new Set<string>();
      if (currentSources.has(sourceId)) return previous;
      const next = new Map(previous);
      next.set(reason, new Set(currentSources).add(sourceId));
      return next;
    });
  }, []);

  const clearPartial = useCallback((reason: StatsPartialReason, sourceId: string) => {
    setPartialSources((previous) => {
      const currentSources = previous.get(reason);
      if (!currentSources?.has(sourceId)) return previous;
      const nextSources = new Set(currentSources);
      nextSources.delete(sourceId);
      const next = new Map(previous);
      next.set(reason, nextSources);
      return next;
    });
  }, []);

  const clearAllPartials = useCallback(() => {
    setPartialSources(emptyPartialSources());
  }, []);

  const cancelHistoryPolling = useCallback((resetAttempts = false) => {
    if (historyPollTimeoutRef.current) {
      clearTimeout(historyPollTimeoutRef.current);
      historyPollTimeoutRef.current = null;
    }
    historyPollGenerationRef.current += 1;
    if (resetAttempts) historyPollAttemptRef.current = 0;
  }, []);

  const applyStatsAvailability = useCallback((availability?: PlayerStatsResponse["statsAvailability"]) => {
    for (const mode of STATS_MODES) {
      const sourceId = `player-stats:${mode}`;
      const status = availability?.[mode]?.status;
      if (status === "stale") {
        reportPartial("stats_stale", sourceId);
        clearPartial("stats_unavailable", sourceId);
      } else if (status === "unavailable") {
        reportPartial("stats_unavailable", sourceId);
        clearPartial("stats_stale", sourceId);
      } else {
        clearPartial("stats_stale", sourceId);
        clearPartial("stats_unavailable", sourceId);
      }
    }
  }, [clearPartial, reportPartial]);

  const resetSummaryState = useCallback(() => {
    summaryRequestRef.current?.controller.abort();
    summaryRequestRef.current = null;
    historyRequestRef.current?.abort();
    historyRequestRef.current = null;
    historyRequestIdRef.current += 1;
    cancelHistoryPolling(true);
    historyPageRef.current = 1;
    historySummaryIdsRef.current.clear();
    setHistoryMatches([]);
    recentConfirmRequestRef.current?.abort();
    recentConfirmRequestRef.current = null;
    recentMatchIdsRef.current = null;
    setRecentMatchIds(null);
    setAiMatchIds(null);
    setHistoryStatus("idle");
    setHistoryLoaded(false);
    setHistoryPageState(1);
    setHistoryTotalPages(0);
    setHistoryTotalCount(0);
    setHistoryResponseVersion((version) => version + 1);
    setMatchSummaries({});
    setMissingMatchIds(new Set());
    setMatchModeMeta({});
    setSummaryStatus("idle");
    setCollectionProgress(undefined);
  }, [cancelHistoryPolling]);

  const runSearch = useCallback((
    request: StatsSearchRequest = {},
    preserveRouteTab = false,
  ): Promise<PlayerStatsResponse | null> => {
    const requestedNickname = (request.nickname ?? nicknameRef.current).trim();
    const requestedPlatform = request.platform ?? platformRef.current;
    const requestedSeason = normalizeSeason(request.seasonId ?? seasonIdRef.current);
    const forceRefresh = request.forceRefresh ?? false;
    if (!requestedNickname) return Promise.resolve(null);
    const requestedIdentity = playerIdentity(requestedPlatform, requestedNickname, requestedSeason);
    // 갱신은 직접 고른 시즌만 유지한다. 캐시·빈 시즌 건너뛰기로 정해진 시즌은 서버가 현재 시즌을 다시 고르게 한다.
    const resolved: Required<StatsSearchRequest> = {
      nickname: requestedNickname,
      platform: requestedPlatform,
      seasonId: !forceRefresh || explicitSeasonRef.current === requestedIdentity ? requestedSeason : "",
      forceRefresh,
    };

    const key = requestIdentity(resolved);
    if (inFlightPromiseRef.current?.key === key) {
      return inFlightPromiseRef.current.promise;
    }
    if (inFlightPromiseRef.current && !preserveRouteTab) {
      return Promise.resolve(null);
    }

    const identity = playerIdentity(resolved.platform, resolved.nickname, resolved.seasonId);
    const currentResult = resultRef.current;
    const samePlayer = Boolean(
      currentResult
      && currentResult.platform === resolved.platform
      && currentResult.nickname.toLowerCase() === resolved.nickname.toLowerCase(),
    );
    const retryAt = rateLimitUntilRef.current.get(identity);
    if (retryAt && Date.now() < retryAt) {
      if (preserveRouteTab && currentResult && !samePlayer) {
        setResult(null);
        setRefreshAvailableAt(undefined);
        resetSummaryState();
        clearAllPartials();
      }
      setError({
        type: "rate_limit",
        message: "PUBG API 호출 한도가 일시적으로 초과되었습니다. 약 1분 후 다시 시도해 주세요.",
        retryAt,
      });
      setBaseStatus("error");
      return Promise.resolve(null);
    }

    if (
      resolved.forceRefresh
      && resultRef.current
      && resultRef.current.platform === resolved.platform
      && resultRef.current.nickname.toLowerCase() === resolved.nickname.toLowerCase()
      && refreshAvailableAtRef.current
      && Date.now() < refreshAvailableAtRef.current
    ) {
      return Promise.resolve(null);
    }

    // 일반 조회의 시즌 지정은 드롭다운 선택(또는 그 재시도)이다. 시즌 없는 조회는 직접 선택을 해제한다.
    if (!resolved.forceRefresh) {
      explicitSeasonRef.current = resolved.seasonId ? identity : null;
    }

    playerRequestRef.current?.controller.abort();
    const controller = new AbortController();
    const requestId = ++playerRequestIdRef.current;
    playerRequestRef.current = { id: requestId, controller };

    const preserveResult = Boolean(
      samePlayer
      && (resolved.forceRefresh || resolved.seasonId !== currentResult?.seasonId),
    );

    setError(null);
    setSuggestedPlayers([]);
    if (samePlayer) {
      setPartialSources(previous => {
        const next = emptyPartialSources();
        for (const reason of ["stats_save_failed", "history_discovery_failed"] as const) {
          next.set(reason, new Set(previous.get(reason)));
        }
        return next;
      });
    } else clearAllPartials();
    if (preserveResult) {
      setBaseStatus("refreshing");
    } else {
      setBaseStatus("loading");
      setResult(null);
      setRefreshAvailableAt(undefined);
      resetSummaryState();
    }

    const stale = () => requestId !== playerRequestIdRef.current || controller.signal.aborted;
    const seasonQuery = resolved.seasonId
      ? `&season=${encodeURIComponent(resolved.seasonId)}`
      : "";
    const refreshQuery = resolved.forceRefresh ? "&refresh=true" : "";
    const url = `/api/pubg/player?nickname=${encodeURIComponent(resolved.nickname)}`
      + `&platform=${encodeURIComponent(resolved.platform)}`
      + seasonQuery
      + refreshQuery
      + `&_t=${Date.now()}`;

    const promise = (async () => {
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: withRequestTimeout(controller.signal, 35_000),
        });
        const contentType = response.headers.get("content-type");
        if (!contentType?.includes("application/json")) {
          throw new Error(
            `서버 응답 지연이 발생했습니다. 잠시 후 다시 시도해 주세요. (HTTP ${response.status})`,
          );
        }
        const data = await response.json() as Record<string, unknown>;
        if (stale()) return null;

        const retryAfterSeconds = parseRetryAfterSeconds(data.retryAfterSeconds);
        if (retryAfterSeconds !== null) {
          setRefreshAvailableAt(Date.now() + retryAfterSeconds * 1000);
        }

        if (!response.ok) {
          if (stale()) return null;
          const message = typeof data.error === "string"
            ? data.error
            : `전적 서버 응답이 지연되거나 실패했습니다. 잠시 후 다시 시도해 주세요. (HTTP ${response.status})`;
          let nextError: Exclude<ControllerError, null>;
          if (response.status === 403 || data.code === "PLAYER_PRIVATE") {
            nextError = { type: "private", message: message || `${resolved.nickname}의 프로필은 비공개입니다.` };
          } else if (response.status === 404 || data.code === "PLAYER_NOT_FOUND") {
            nextError = { type: "not_found", message };
            setSuggestedPlayers(normalizeSuggestions(data.suggestions));
          } else if (response.status === 429) {
            const nextRetryAt = parseRetryAt(response.headers.get("Retry-After"), Date.now());
            rateLimitUntilRef.current.set(identity, nextRetryAt);
            nextError = { type: "rate_limit", message, retryAt: nextRetryAt };
          } else {
            nextError = { type: "server", message };
          }
          setError(nextError);
          setBaseStatus("error");
          trackEvent({
            name: "stats_searched",
            params: {
              nickname: resolved.nickname,
              platform: resolved.platform,
              has_data: false,
            },
          });
          return null;
        }

        if (stale()) return null;
        if (!isPlayerResponseForRequest(data, resolved)) {
          throw new Error("전적 서버 응답의 플레이어 또는 시즌 정보가 일치하지 않습니다.");
        }
        const availability = parseStatsAvailability(data.statsAvailability);
        const player = {
          ...data,
          recentMatches: normalizeRecentMatchIds(data.recentMatches as unknown[]),
          collectionMatchIds: normalizeDiscoveredMatchIds(Array.isArray(data.collectionMatchIds) ? data.collectionMatchIds : data.recentMatches as unknown[]),
          matchModes: normalizeMatchModes(data.matchModes),
          statsAvailability: availability,
          ...(retryAfterSeconds === null ? {} : { retryAfterSeconds }),
        } as unknown as PlayerStatsResponse;
        const responsePlatform = parseStatsPlatform(player.platform) ?? resolved.platform;
        const responseSeason = normalizeSeason(player.seasonId);
        setResult(player);
        setPlatform(responsePlatform);
        setNickname("");
        setSeasonId(responseSeason);
        setSuggestedPlayers([]);
        applyStatsAvailability(availability);
        if (player.syncStatus === "save_failed") reportPartial("stats_save_failed", "player-sync");
        else if (player.syncStatus === "saved") clearPartial("stats_save_failed", "player-sync");
        if (player.historyDiscoveryStatus === "failed") reportPartial("history_discovery_failed", "player-sync");
        else if (player.historyDiscoveryStatus === "queued") clearPartial("history_discovery_failed", "player-sync");
        rateLimitUntilRef.current.delete(identity);
        const updatedAt = player.updatedAt ? Date.parse(player.updatedAt) : Number.NaN;
        if (retryAfterSeconds === null) {
          setRefreshAvailableAt(Number.isFinite(updatedAt) ? updatedAt + REFRESH_COOLDOWN_MS : undefined);
        }
        if (!preserveRouteTab) setSectionTab("overview");
        setBaseStatus("ready");
        trackEvent({
          name: "stats_searched",
          params: {
            nickname: player.nickname,
            platform: responsePlatform,
            has_data: true,
            season_id: responseSeason || undefined,
          },
        });
        return player;
      } catch (caught) {
        if (stale()) return null;
        const message = caught && typeof caught === "object" && "name" in caught && caught.name === "TimeoutError"
          ? "전적 조회 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요."
          : caught instanceof Error
          ? caught.message
          : "전적 서버 응답이 지연되거나 실패했습니다. 잠시 후 다시 시도해 주세요.";
        const isRateLimit = message.includes("429") || message.toLowerCase().includes("too many requests");
        const nextError: Exclude<ControllerError, null> = isRateLimit
          ? {
              type: "rate_limit",
              message: "PUBG API 호출 한도가 일시적으로 초과되었습니다. 약 1분 후 다시 시도해 주세요.",
              retryAt: Date.now() + REFRESH_COOLDOWN_MS,
            }
          : { type: "server", message };
        if (nextError.retryAt) rateLimitUntilRef.current.set(identity, nextError.retryAt);
        setError(nextError);
        setBaseStatus("error");
        trackEvent({
          name: "stats_searched",
          params: {
            nickname: resolved.nickname,
            platform: resolved.platform,
            has_data: false,
          },
        });
        return null;
      } finally {
        if (requestId === playerRequestIdRef.current) {
          playerRequestRef.current = null;
          if (inFlightPromiseRef.current?.key === key) {
            inFlightPromiseRef.current = null;
          }
        }
      }
    })();
    inFlightPromiseRef.current = { key, promise };
    return promise;
  }, [
    clearAllPartials,
    resetSummaryState,
    setNickname,
    setPlatform,
    setRefreshAvailableAt,
    setResult,
    setSeasonId,
    setSectionTab,
    applyStatsAvailability,
    reportPartial,
    clearPartial,
  ]);

  const search = useCallback((request?: StatsSearchRequest) => (
    runSearch(request, false)
  ), [runSearch]);

  const applyHistoryRecords = useCallback((incoming: readonly PlayerMatchRecord[]) => {
    const normalizedIncoming = normalizeHistoryRecords(incoming);
    if (!normalizedIncoming.length) return;
    const observed = normalizedIncoming.filter(match => hasObservedPlayerMatchValues(match));
    for (const record of observed) historySummaryIdsRef.current.add(record.match_id);
    const basicSummaries = Object.fromEntries(
      observed.map((record) => [record.match_id, buildBasicMatchSummary(record)]),
    );
    setMatchSummaries((previous) => ({ ...basicSummaries, ...previous }));
    setMissingMatchIds((previous) => {
      if (!previous.size) return previous;
      const next = new Set(previous);
      for (const record of observed) next.delete(record.match_id);
      return next;
    });
    setMatchModeMeta((previous) => {
      const next = { ...previous };
      for (const record of normalizedIncoming) {
        next[record.match_id] = mergeModeMeta(previous[record.match_id], {
          gameMode: record.game_mode,
          matchType: record.match_type,
          mapName: record.map_name,
        });
      }
      return next;
    });
  }, []);

  // 최근 경기 ID를 갱신한다. AI 입력은 처음 한 번만 정하고, 이후 변경은 사용자가 반영할 때까지 보류한다.
  const publishRecentMatchIds = useCallback((ids: readonly string[]) => {
    recentMatchIdsRef.current = ids;
    recentPublishedSequenceRef.current = ++recentSequenceRef.current;
    setRecentMatchIds(ids);
    // 분석할 경기가 아직 없던 경우에는 새 목록을 바로 AI 입력으로 쓴다.
    setAiMatchIds((current) => current && current.length > 0 ? current : ids);
  }, []);

  const loadHistoryPage = useCallback(async (
    player: PlayerStatsResponse,
    page: number,
    options: { isPoll?: boolean; filter?: StatsMatchFilter } = {},
  ): Promise<PlayerMatchRecord[] | null> => {
    const isPoll = options.isPoll === true;
    if (!isPoll) {
      cancelHistoryPolling(true);
      historyPageRef.current = Math.max(1, Math.floor(page));
    }
    historyRequestRef.current?.abort();
    const controller = new AbortController();
    const requestId = ++historyRequestIdRef.current;
    historyRequestRef.current = controller;
    setHistoryStatus("loading");
    const stale = () => controller.signal.aborted || requestId !== historyRequestIdRef.current;

    const requestedFilter = options.filter ?? matchFilterRef.current;
    try {
      const params = new URLSearchParams({
        nickname: player.nickname,
        platform: player.platform,
        page: String(Math.max(1, Math.floor(page))),
        filter: requestedFilter,
      });
      const response = await fetch(`/api/pubg/player/matches?${params.toString()}`, {
        cache: "no-store",
        signal: withRequestTimeout(controller.signal),
      });
      const data = await response.json() as {
        matches?: PlayerMatchRecord[];
        performances?: Record<string, MatchSummaryData["benchmark"]>;
        performanceSummaries?: Record<string, MatchSummaryData>;
        performanceStates?: Record<string, MatchSummaryData["performanceState"]>;
        page?: number;
        totalCount?: number;
        totalPages?: number;
      };
      if (!response.ok) throw new Error("전체 전적을 불러오지 못했습니다.");
      if (stale()) return null;

      const incoming = Array.isArray(data.matches)
        ? normalizeHistoryRecords(data.matches)
        : [];
      applyHistoryRecords(incoming);
      if (data.performances) {
        const scored = normalizeSummaryMap(Object.fromEntries(incoming.filter(r => hasObservedPlayerMatchValues(r) && data.performances?.[r.match_id]).map(r => [r.match_id, { ...buildBasicMatchSummary(r), benchmark: data.performances?.[r.match_id], performanceOnly: true }])));
        setMatchSummaries(previous => ({ ...scored, ...previous, ...Object.fromEntries(Object.entries(scored).filter(([id]) => !previous[id]?.benchmark)) }));
      }
      if (data.performanceSummaries) {
        const retained = normalizeSummaryMap(Object.fromEntries(incoming
          .filter(row => hasObservedPlayerMatchValues(row) && data.performanceSummaries?.[row.match_id])
          .map(row => [row.match_id, { ...data.performanceSummaries![row.match_id],
            // 현재 목록에서 비공개를 거른 이름만 쓰고 이전 이름은 복원하지 않는다.
            teammateNames: row.teammate_names }])));
        setMatchSummaries(previous => ({ ...previous, ...Object.fromEntries(Object.entries(retained)
          .filter(([id]) => previous[id]?.summarySource !== "processed_match_telemetry")) }));
      }
      if (data.performanceStates) setMatchSummaries(previous => Object.fromEntries(Object.entries(previous).map(([id, summary]) => [id, data.performanceStates?.[id] ? { ...summary, performanceState: data.performanceStates[id] } : summary])));
      setHistoryMatches(incoming);
      setHistoryLoaded(true);
      const resolvedPage = data.page && data.page > 0 ? data.page : page;
      // AI 입력은 전체 전적 첫 페이지에 고정하고 페이지·필터 이동에서는 유지한다.
      if (resolvedPage === 1 && requestedFilter === "all") {
        publishRecentMatchIds(normalizeRecentMatchIds(incoming.length ? incoming.map(record => record.match_id) : player.recentMatches));
      }
      historyPageRef.current = resolvedPage;
      setHistoryPageState(resolvedPage);
      setHistoryTotalPages(Math.max(0, data.totalPages ?? 0));
      setHistoryTotalCount(Math.max(0, data.totalCount ?? 0));
      setHistoryResponseVersion((version) => version + 1);
      setHistoryStatus("ready");
      return incoming;
    } catch (caught) {
      if (stale()) return null;
      if (page === 1 && requestedFilter === "all" && recentMatchIdsRef.current === null) publishRecentMatchIds(normalizeRecentMatchIds(player.recentMatches));
      setHistoryStatus("error");
      setHistoryResponseVersion((version) => version + 1);
      return null;
    } finally {
      if (historyRequestRef.current === controller) historyRequestRef.current = null;
    }
  }, [applyHistoryRecords, cancelHistoryPolling, publishRecentMatchIds]);

  const loadSummaries = useCallback((
    player: PlayerStatsResponse,
    requestedIds: readonly string[] = player.recentMatches,
  ): Promise<{ summaryIds: string[]; ingestedMatchIds: string[]; missingMatchIds: string[]; nextMatchIds: string[]; collectionStopped: boolean } | null> => {
    const matchIds = normalizeRecentMatchIds(requestedIds);
    summaryRequestRef.current?.controller.abort();
    const controller = new AbortController();
    const requestId = ++summaryRequestIdRef.current;
    summaryRequestRef.current = { id: requestId, controller };
    clearPartial("summary_batch_failed", "summary-batch");

    if (!matchIds.length) {
      setMatchSummaries({});
      setMissingMatchIds(new Set());
      setMatchModeMeta({});
      setSummaryStatus("idle");
      return Promise.resolve(null);
    }

    setSummaryStatus("loading");
    const stale = () => requestId !== summaryRequestIdRef.current || controller.signal.aborted;
    return (async () => {
      try {
        const response = await fetch("/api/pubg/matches-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            matchIds,
            nickname: player.nickname,
            platform: player.platform,
          }),
          signal: withRequestTimeout(controller.signal),
        });
        const data = await response.json() as {
          summaries?: Record<string, MatchSummaryData>;
          ingestedMatchIds?: string[];
          missingMatchIds?: string[];
          nextMatchIds?: string[];
          collectionStopped?: boolean;
        };
        if (stale()) return null;
        if (!response.ok) throw new Error("최근 매치 요약을 불러오지 못했습니다.");

        const summaries = normalizeSummaryMap(data.summaries);
        const missingIds = new Set(
          normalizeRecentMatchIds(data.missingMatchIds ?? [])
            .filter((id) => !historySummaryIdsRef.current.has(id)),
        );
        const nextMatchIds = normalizeRecentMatchIds(Array.isArray(data.nextMatchIds) ? data.nextMatchIds : [])
          .filter((id) => matchIds.includes(id) && !historySummaryIdsRef.current.has(id));
        const continuation = nextMatchIds.length < matchIds.length ? nextMatchIds : [];
        const nextModeMeta: Record<string, StatsMatchModeMeta> = {};
        for (const [rawMatchId, gameMode] of Object.entries(player.matchModes ?? {})) {
          const matchId = normalizeMatchId(rawMatchId);
          if (matchId) nextModeMeta[matchId] = { gameMode };
        }
        for (const [matchId, summary] of Object.entries(summaries)) {
          const matchInfo = summary.matchInfo as { mode?: string; matchType?: string; mapId?: string } | undefined;
          nextModeMeta[matchId] = {
            gameMode: summary.gameMode || matchInfo?.mode || nextModeMeta[matchId]?.gameMode,
            matchType: summary.matchType || matchInfo?.matchType,
            mapName: summary.mapName || summary.mapId || matchInfo?.mapId,
          };
        }
        setMatchSummaries((previous) => ({ ...previous, ...summaries }));
        setMissingMatchIds((previous) => new Set([
          ...[...previous].filter((id) => !matchIds.includes(id)),
          ...missingIds,
        ]));
        setMatchModeMeta((previous) => {
          const next = { ...previous };
          for (const [id, meta] of Object.entries(nextModeMeta)) next[id] = mergeModeMeta(meta, previous[id]);
          return next;
        });
        const collectionStopped = data.collectionStopped === true;
        setSummaryStatus(collectionStopped ? "error" : "loading");
        if (collectionStopped) reportPartial("summary_batch_failed", "summary-batch");
        if ([...missingIds].some((id) => !continuation.includes(id))) reportPartial("summary_missing", "summary-batch");
        const ingestedMatchIds = normalizeRecentMatchIds(Array.isArray(data.ingestedMatchIds) ? data.ingestedMatchIds : Object.keys(summaries))
          .filter(id => matchIds.includes(id));
        return { summaryIds: Object.keys(summaries), ingestedMatchIds, missingMatchIds: [...missingIds], nextMatchIds: continuation, collectionStopped };
      } catch (caught) {
        if (stale()) return null;
        setSummaryStatus("error");
        reportPartial("summary_batch_failed", "summary-batch");
        return null;
      }
    })();
  }, [clearPartial, reportPartial]);

  const setHistoryPage = useCallback(async (page: number) => {
    const player = resultRef.current;
    if (!player || historyStatus === "loading") return;
    if (page < 1 || (historyTotalPages > 0 && page > historyTotalPages)) return;
    if (page === historyPage && historyLoaded) return;
    await loadHistoryPage(player, page);
  }, [historyLoaded, historyPage, historyStatus, historyTotalPages, loadHistoryPage]);

  const setMatchFilter = useCallback((value: StatsMatchFilter) => {
    if (matchFilterRef.current === value) return;
    matchFilterRef.current = value;
    setMatchFilterState(value);
    const player = resultRef.current;
    if (player && recentMatchIds !== null) void loadHistoryPage(player, 1, { filter: value });
  }, [loadHistoryPage, recentMatchIds]);

  const retryHistory = useCallback(async () => {
    const player = resultRef.current;
    if (!player || historyStatus === "loading") return;
    await loadHistoryPage(player, historyPage);
  }, [historyPage, historyStatus, loadHistoryPage]);

  // 수집이 끝난 뒤 필터·페이지와 무관하게 전체 전적 첫 페이지 ID를 다시 확인한다.
  // 화면의 전적 목록 요청을 중단하거나 덮어쓰지 않으며, 실패하면 기존 목록을 유지한다.
  const confirmRecentMatchIds = useCallback(async (player: PlayerStatsResponse) => {
    recentConfirmRequestRef.current?.abort();
    const controller = new AbortController();
    recentConfirmRequestRef.current = controller;
    try {
      const params = new URLSearchParams({ nickname: player.nickname, platform: player.platform, page: "1", filter: "all" });
      const response = await fetch(`/api/pubg/player/matches?${params.toString()}`, {
        cache: "no-store",
        signal: withRequestTimeout(controller.signal),
      });
      const data = await response.json() as { matches?: PlayerMatchRecord[] };
      if (!response.ok || controller.signal.aborted || resultRef.current !== player) return;
      const incoming = Array.isArray(data.matches) ? normalizeHistoryRecords(data.matches) : [];
      if (incoming.length) publishRecentMatchIds(normalizeRecentMatchIds(incoming.map(record => record.match_id)));
    } catch {
      // 확인 실패는 기존 목록을 유지한다.
    } finally {
      if (recentConfirmRequestRef.current === controller) recentConfirmRequestRef.current = null;
    }
  }, [publishRecentMatchIds]);

  const applyRecentMatchIdsToAi = useCallback(() => {
    if (recentMatchIdsRef.current) setAiMatchIds(recentMatchIdsRef.current);
  }, []);

  const loadRecentRecords = useCallback(async (player: PlayerStatsResponse) => {
    clearPartial("summary_missing", "summary-batch");
    let pending = normalizeDiscoveredMatchIds(player.collectionMatchIds ?? player.recentMatches);
    const collectionIds = new Set(pending);
    const loadedIds = new Set<string>();
    setCollectionProgress({ loaded: 0, total: collectionIds.size });
    // Publish each response independently so basic records never wait for analysis.
    const history = loadHistoryPage(player, 1, { filter: "all" });
    let historyRequestId = historyRequestIdRef.current;
    const summary = loadSummaries(player, pending.slice(0, RECENT_MATCH_LIMIT));
    let summaryRequestId = summaryRequestIdRef.current;
    let [records, batch] = await Promise.all([history, summary]);
    const stale = () => resultRef.current !== player || summaryRequestId !== summaryRequestIdRef.current;
    if (!stale() && historyRequestId === historyRequestIdRef.current && matchFilterRef.current !== "all") {
      const filtered = loadHistoryPage(player, 1);
      historyRequestId = historyRequestIdRef.current;
      records = await filtered;
    }
    for (const record of records ?? []) if (collectionIds.has(record.match_id)) loadedIds.add(record.match_id);
    if (!stale()) setCollectionProgress({ loaded: loadedIds.size, total: collectionIds.size });
    const missingIds = new Set<string>();
    let ingestedSequence = 0;
    while (batch && !stale()) {
      if (batch.ingestedMatchIds.some((id) => !recentMatchIdsRef.current?.includes(id))) ingestedSequence = ++recentSequenceRef.current;
      for (const id of batch.summaryIds) {
        missingIds.delete(id);
        if (collectionIds.has(id) && !batch.missingMatchIds.includes(id)) loadedIds.add(id);
      }
      setCollectionProgress({ loaded: loadedIds.size, total: collectionIds.size });
      for (const id of batch.missingMatchIds) missingIds.add(id);
      // Publish each saved batch without taking over a newer page/filter request.
      if (records && historyRequestId === historyRequestIdRef.current) {
        const storedIds = new Set(records.map((record) => record.match_id));
        if (batch.ingestedMatchIds.some((id) => !storedIds.has(id))) {
          const reload = loadHistoryPage(player, 1);
          historyRequestId = historyRequestIdRef.current;
          records = await reload;
        }
      }
      if (stale()) return;
      if (batch.collectionStopped) break;
      // Each bounded request consumes IDs; only unattempted IDs rejoin the queue.
      pending = [...batch.nextMatchIds, ...pending.slice(RECENT_MATCH_LIMIT)];
      if (!pending.length) break;
      const next = loadSummaries(player, pending.slice(0, RECENT_MATCH_LIMIT));
      summaryRequestId = summaryRequestIdRef.current;
      batch = await next;
    }
    if (!records && !stale() && historyRequestId === historyRequestIdRef.current) {
      await loadHistoryPage(player, historyPageRef.current);
    }
    // 마지막 전체 첫 페이지 게시 뒤에 새 경기를 저장했으면, 필터·페이지와 무관하게 다시 확인한다.
    if (!stale() && ingestedSequence > recentPublishedSequenceRef.current) void confirmRecentMatchIds(player);
    if (batch && !stale()) {
      if (!batch.collectionStopped) setSummaryStatus("ready");
      if ([...missingIds].some((id) => !historySummaryIdsRef.current.has(id))) reportPartial("summary_missing", "summary-batch");
      else clearPartial("summary_missing", "summary-batch");
    }
  }, [clearPartial, confirmRecentMatchIds, loadHistoryPage, loadSummaries, reportPartial]);

  const retrySummaries = useCallback(async () => {
    const player = resultRef.current;
    if (!player || summaryStatus === "loading") return;
    await loadRecentRecords(player);
  }, [loadRecentRecords, summaryStatus]);

  const refresh = useCallback(async () => {
    const player = resultRef.current;
    if (!player) return;
    await search({
      nickname: player.nickname,
      platform: player.platform,
      seasonId: seasonIdRef.current || player.seasonId,
      forceRefresh: true,
    });
  }, [search]);

  const onModeDetected = useCallback((
    matchId: string,
    gameMode: string,
    matchType?: string,
    mapName?: string,
  ) => {
    setMatchModeMeta((previous) => {
      const next = { gameMode, matchType, mapName };
      const current = previous[matchId];
      if (
        current?.gameMode === next.gameMode
        && current.matchType === next.matchType
        && current.mapName === next.mapName
      ) return previous;
      return { ...previous, [matchId]: next };
    });
  }, []);

  useEffect(() => {
    if (!result) return;
    void loadRecentRecords(result);
  }, [loadRecentRecords, result]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      setHistoryVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  const matchIds = useMemo(() => {
    const recent = normalizeRecentMatchIds(result?.recentMatches ?? []);
    if (historyLoaded && (historyTotalCount > 0 || historyPage > 1 || matchFilter !== "all")) {
      return normalizeRecentMatchIds(historyMatches.map((record) => record.match_id));
    }
    return recent;
  }, [historyLoaded, historyMatches, historyPage, historyTotalCount, matchFilter, result]);

  useEffect(() => {
    const performancePending = matchIds.some((id) => (
      PERFORMANCE_PENDING_STATES.has(matchSummaries[id]?.performanceState ?? "")
    ));
    const shouldPoll = performancePending;
    if (!historyVisible || !result || !shouldPoll || historyPollAttemptRef.current >= PERFORMANCE_MAX_POLLS) {
      cancelHistoryPolling(!shouldPoll || !result);
      return;
    }
    if (historyPollTimeoutRef.current) return;

    const player = result;
    const page = historyPageRef.current;
    const generation = historyPollGenerationRef.current;
    const nextAttempt = historyPollAttemptRef.current + 1;
    const timeout = setTimeout(() => {
      if (historyPollTimeoutRef.current !== timeout) return;
      historyPollTimeoutRef.current = null;
      if (generation !== historyPollGenerationRef.current || document.visibilityState === "hidden") return;
      if (resultRef.current !== player || historyPageRef.current !== page) return;
      historyPollAttemptRef.current = nextAttempt;
      void loadHistoryPage(player, page, { isPoll: true });
    }, PERFORMANCE_POLL_INTERVAL_MS);
    historyPollTimeoutRef.current = timeout;

    return () => {
      if (historyPollTimeoutRef.current !== timeout) return;
      clearTimeout(timeout);
      historyPollTimeoutRef.current = null;
      historyPollGenerationRef.current += 1;
    };
  }, [
    cancelHistoryPolling,
    historyMatches,
    matchIds,
    matchSummaries,
    historyResponseVersion,
    historyVisible,
    loadHistoryPage,
    result,
  ]);

  useEffect(() => {
    setSectionTab(options.initialTab ?? "overview");
  }, [options.initialTab, setSectionTab]);

  useEffect(() => {
    // 이전 유저 화면에서 고른 팀을 새 유저의 지정 조합으로 넘기지 않는다.
    setGroupKey(options.initialGroupKey);
  }, [options.initialGroupKey, options.initialNickname, options.initialPlatform]);

  useEffect(() => {
    const routePlatform = parseStatsPlatform(options.initialPlatform) ?? "steam";
    const routeNickname = options.initialNickname?.trim() ?? "";
    if (!routeNickname) {
      if (activeRouteKeyRef.current) {
        playerRequestRef.current?.controller.abort();
        activeRouteKeyRef.current = null;
        setResult(null);
        setError(null);
        setBaseStatus("idle");
        resetSummaryState();
      }
      return;
    }
    const routeKey = `${routePlatform}:${routeNickname.toLowerCase()}`;
    if (activeRouteKeyRef.current === routeKey) return;
    activeRouteKeyRef.current = routeKey;
    setPlatform(routePlatform);
    setNickname(routeNickname);
    setSeasonId("");
    setSectionTab(options.initialTab ?? "overview");
    void runSearch({ nickname: routeNickname, platform: routePlatform, seasonId: "" }, true);
  }, [
    options.initialNickname,
    options.initialPlatform,
    options.initialTab,
    resetSummaryState,
    runSearch,
    setNickname,
    setPlatform,
    setResult,
    setSeasonId,
    setSectionTab,
  ]);

  useEffect(() => {
    if (!refreshAvailableAt || refreshAvailableAt <= Date.now()) return;
    const timeout = window.setTimeout(() => {
      setIsRefreshCoolingDown(false);
    }, refreshAvailableAt - Date.now());
    return () => window.clearTimeout(timeout);
  }, [refreshAvailableAt]);

  useEffect(() => () => {
    playerRequestRef.current?.controller.abort();
    playerRequestIdRef.current += 1;
    playerRequestRef.current = null;
    inFlightPromiseRef.current = null;
    summaryRequestRef.current?.controller.abort();
    summaryRequestIdRef.current += 1;
    summaryRequestRef.current = null;
    historyRequestRef.current?.abort();
    historyRequestRef.current = null;
    cancelHistoryPolling(true);
    activeRouteKeyRef.current = null;
  }, [cancelHistoryPolling]);

  const partialReasons = useMemo(() => PARTIAL_REASONS.filter(
    (reason) => (partialSources.get(reason)?.size ?? 0) > 0,
  ), [partialSources]);
  const status = baseStatus === "ready" && partialReasons.length > 0
    ? "partial"
    : baseStatus;

  return {
    status,
    result,
    error,
    suggestedPlayers,
    refreshAvailableAt,
    isRefreshCoolingDown,
    partialReasons,
    platform,
    nickname,
    seasonId,
    sectionTab,
    groupKey,
    statsMode,
    partySize,
    matchFilter,
    matchSummaries,
    missingMatchIds,
    matchModeMeta,
    summaryStatus,
    collectionProgress,
    matchIds,
    recentMatchIds,
    aiMatchIds,
    applyRecentMatchIdsToAi,
    historyStatus,
    historyPage,
    historyTotalPages,
    historyTotalCount,
    setPlatform,
    setNickname,
    setSeasonId,
    setSectionTab,
    setGroupKey,
    setStatsMode,
    setPartySize,
    setMatchFilter,
    search,
    refresh,
    retrySummaries,
    setHistoryPage,
    retryHistory,
    onModeDetected,
    reportPartial,
    clearPartial,
  };
}
