"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import type { SquadAward } from "@/lib/pubg-analysis/squadReview";
import type { SquadRecap } from "@/lib/pubg-analysis/squadRecap";
import { useRouter } from "next/navigation";
import {
  Loader2,
  Flame,
  ShieldAlert,
  Award,
  Check,
  ChevronDown,
  ChevronUp,
  Share2,
  Copy,
  Camera,
  Download,
} from "lucide-react";
import dynamic from "next/dynamic";
import { trackEvent } from "@/lib/analytics";
import { useAuth } from "@/components/AuthProvider";
import { useAIStatus, aiManager } from "@/lib/ai-management";
import { toast } from "sonner";
import SquadRecapCard from "./SquadRecapCard";
import SquadCauseScenes, { SquadCauseSceneCardData } from "./SquadCauseScenes";
import { InlineIconLabel } from "@/components/common/InlineIconLabel";
import { hasSquadFeedbackContent } from "@/lib/pubg-analysis/squadAiPolicy";
import { squadScoreAxes, type SquadScoreKey } from "@/lib/pubg-analysis/squadScore";
import type { StatsPlatform } from "@/types/stats-page";

import { createSquadRequestCache, type SquadRequestCache } from "@/lib/stats/squadRequestCache";
import {
  SQUAD_AI_FACTS_ONLY_ERROR_CODE,
  SQUAD_AI_MIN_MATCH_COUNT,
  SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE,
  SQUAD_ANALYSIS_MATCH_LIMIT,
  SQUAD_LIST_MIN_RECORDED_MATCHES,
} from "@/lib/pubg-analysis/squadAiContract";

const Squad2DMap = dynamic(() => import("./Squad2DMap"), { ssr: false });

interface Teammate {
  name: string;
  role: string;
  roleDesc: string;
  avgDamage: number | null;
  avgKills: number | null;
  avgAssists: number | null;
  avgDbnos: number | null;
  totalDamage?: number | null;
  totalKills?: number | null;
  shares: {
    damage: number | null;
    kill: number | null;
    assist: number | null;
    dbno: number | null;
  };
}

interface MatchSummaryItem {
  matchId: string;
  mapName: string;
  mapDisplayName: string;
  winPlace: number;
  createdAt: string;
}

// 축이 5개(이전 기준)일 때 위에서 시계 방향 순서. 축이 3개면 위·오른쪽 아래·왼쪽 아래만 쓴다.
const RADAR_LABEL_CLASSES = [
  "absolute top-0 whitespace-nowrap text-[11px] text-zinc-300 font-semibold",
  "absolute right-0 top-1/3 whitespace-nowrap text-[11px] text-zinc-300 font-semibold text-right",
  "absolute right-6 bottom-4 whitespace-nowrap text-[11px] text-zinc-300 font-semibold",
  "absolute left-6 bottom-4 whitespace-nowrap text-[11px] text-zinc-300 font-semibold",
  "absolute left-0 top-1/3 whitespace-nowrap text-[11px] text-zinc-300 font-semibold text-left",
];

interface SquadAnalysisData {
  calculationPendingMatchCount?: number;
  groupKey: string;
  teamMode?: "duo" | "squad";
  matchCount: number;
  // 함께 뛴 최근 경기 수. 팀 지표는 이 중 상세 분석이 가능한(14일 보관 이내) matchCount경기로 계산한다.
  latestMatchCount?: number;
  matchesSummary: MatchSummaryItem[];
  stats: {
    avgIsolation: number | null;
    avgTradeLatency: number | null;
    totalSmokeRescues: number | null;
    totalRevives: number | null;
    avgCoverRate: number | null;
    totalTeamWipes: number | null;
    totalTeammateKnocks?: number | null;
    totalTradeKills?: number | null;
  };
  scores: Record<SquadScoreKey, number | null>;
  scoreVersion?: number;
  squadGrade: string | null;
  gradeBasis?: { measuredAxes: number; totalAxes: number; score: number | null };
  // 같은 팀원 조합의 최근 전적 기록. 상세 분석이 없는 판도 세므로 분석된 판보다 많을 수 있다.
  recordedSummary?: { windowDays: number; total: number; analyzed: number; wins: number } | null;
  benchmarkStats?: {
    tier: string | null;
    avgIsolation: number | null;
    avgTradeLatency: number | null;
    avgReviveRate: number | null;
    avgSmokeRate: number | null;
    avgTeamWipes: number | null;
    scope?: "team_population";
    sampleCount?: number;
  };
  roleProfiles: Teammate[];
  causeScenes?: SquadCauseSceneCardData[];
}

interface TeammateFeedback {
  name: string;
  praise: string;
  fault: string;
  advice: string;
}

interface AiFeedback {
  squadGrade: string | null;
  summary: string;
  strength: string;
  weakness: string;
  coaching: string;
  memberFeedbacks?: TeammateFeedback[];
  overallOpinion?: string;
  awards?: SquadAward[];
  roasts?: SquadAward[];
  recap?: SquadRecap;
}

type ShareTarget = "report" | "recap";

interface TeamGroup {
  groupKey: string;
  teamMode?: "duo" | "squad";
  members: string[];
  matchCount: number;
  matchIds?: string[];
  pendingMatchIds?: string[];
  recordedMatchCount?: number;
}

// 기록이 상한보다 많으면 미분석 수는 전체가 아니라 최신 경기만 센 값이다.
const pendingScope = (group?: TeamGroup) =>
  (group?.recordedMatchCount ?? 0) > SQUAD_ANALYSIS_MATCH_LIMIT ? `최신 ${SQUAD_ANALYSIS_MATCH_LIMIT}판 중 ` : "";

function TeamPicker({ groups, selected, onSelect }: {
  groups: TeamGroup[];
  selected?: TeamGroup;
  onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = React.useId();
  const picker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  const label = (group: TeamGroup) => (
    <>
      <span className={`shrink-0 rounded-md px-2 py-1 text-xs font-bold ${group.teamMode === "duo" ? "bg-sky-950 text-sky-200" : "bg-violet-950 text-violet-200"}`}>
        {group.teamMode === "duo" ? "듀오" : `스쿼드 ${group.members.length + 1}인`}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block [overflow-wrap:anywhere] text-sm font-semibold leading-5 text-zinc-50">{group.members.join(", ")}</span>
        <span className={`block text-xs leading-5 ${group.pendingMatchIds?.length ? "text-amber-200" : "text-zinc-300"}`}>
          {group.recordedMatchCount ? `14일 기록 ${group.recordedMatchCount}판 · ` : ""}
          {group.matchCount > 0 ? `상세 분석 ${group.matchCount}판` : "상세 분석 필요"}
          {group.pendingMatchIds?.length ? ` · ${pendingScope(group)}미분석 ${group.pendingMatchIds.length}판` : ""}
        </span>
      </span>
    </>
  );
  return (
    <div ref={picker} className="w-full min-w-0 sm:w-96 sm:shrink-0 sm:max-w-[60%]"
      onKeyDown={event => {
        if (open && event.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
      <button type="button" ref={trigger} aria-label={selected ? `팀 선택 · ${selected.members.join(", ")} · ${selected.teamMode === "duo" ? "듀오" : "스쿼드"}` : "팀 선택 · 선택한 팀 없음"}
        aria-expanded={open} aria-controls={listId} value={selected?.groupKey ?? ""}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-zinc-600 bg-zinc-950 px-3 py-2 text-left hover:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400">
        {selected ? label(selected) : <span className="flex-1">팀 선택</span>}
        <ChevronDown aria-hidden className={`h-5 w-5 shrink-0 text-zinc-200 ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={listId} hidden={!open} role="group" aria-label="팀 목록"
        className="mt-2 max-h-[42dvh] divide-y divide-zinc-800 overflow-y-auto overscroll-contain rounded-xl border border-zinc-700 bg-zinc-950 p-1">
        {open && groups.map(group => (
          <button type="button" key={group.groupKey} value={group.groupKey}
            aria-pressed={selected?.groupKey === group.groupKey}
            onClick={() => {
              trigger.current?.focus();
              setOpen(false);
              if (group.groupKey !== selected?.groupKey) onSelect(group.groupKey);
            }}
            className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-inset aria-pressed:bg-violet-900/50">
            {label(group)}
            {selected?.groupKey === group.groupKey && <Check aria-hidden className="h-5 w-5 shrink-0 text-violet-200" />}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface SquadAnalysisPanelProps {
  requestCache?: SquadRequestCache;
  nickname: string;
  platform: StatsPlatform;
  groupKey?: string;
  onGroupKeyChange(value: string): void;
}

function isFiniteNonNegativeMetric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFinitePercentMetric(value: unknown): value is number {
  return isFiniteNonNegativeMetric(value) && value <= 100;
}

function formatObservedMetric(value: unknown, suffix = ""): string {
  return isFiniteNonNegativeMetric(value) ? `${value}${suffix}` : "측정 불가";
}

function formatObservedPercent(value: unknown): string {
  return isFinitePercentMetric(value) ? `${value}%` : "측정 불가";
}

function formatFractionPercent(value: unknown): string {
  if (!isFiniteNonNegativeMetric(value) || value > 1) return "측정 불가";
  return `${Math.round(value * 100)}%`;
}

function formatLatencyMs(value: unknown): string {
  return isFiniteNonNegativeMetric(value) ? `${(value / 1000).toFixed(2)}초` : "측정 불가";
}

function averageObservedMetrics(values: unknown[]): number | null {
  if (values.length === 0 || !values.every(isFiniteNonNegativeMetric)) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

const CALCULATION_UPGRADE_ERROR_CODE = "PUBG_CALCULATION_UPGRADE_REQUIRED";
const CALCULATION_UPGRADE_MESSAGE = "새 계산 기준 확인이 필요한 전적입니다";
const CALCULATION_UPGRADE_DETAIL = "기본 전적은 계속 확인할 수 있습니다. 이 화면에서는 원본 보관 여부나 갱신 진행 상태를 확인할 수 없습니다.";
const CANONICAL_NOT_READY_ERROR_CODE = "PUBG_AI_SQUAD_CANONICAL_NOT_READY";
const CANONICAL_NOT_READY_MESSAGE = "팀 분석 데이터 준비 필요";
// 서버가 안내 문구를 보내지 않은 경우에만 사용한다. 선택 기준은 서버가 정하므로 서버 문구를 우선한다.
const CANONICAL_NOT_READY_DETAIL = "팀 분석 데이터가 있는 최근 경기가 없습니다. 이 팀과 함께한 최근 경기를 상세 분석하면 AI 코칭을 이용할 수 있습니다.";
const TOO_FEW_MATCHES_MESSAGE = "AI 코칭을 만들기에 함께한 경기가 부족합니다";
const TOO_FEW_MATCHES_DETAIL = `${SQUAD_AI_MIN_MATCH_COUNT}경기 이상 함께 플레이하면 분석할 수 있습니다.`;
// 계산된 팀 지표는 화면에 그대로 남고, AI 해석 문장만 빠졌음을 알린다.
const FACTS_ONLY_MESSAGE = "AI 해석을 완료하지 못했습니다. 위의 계산된 팀 지표는 그대로 확인할 수 있습니다.";

function isCalculationUpgradeError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && "errorCode" in error
    && error.errorCode === CALCULATION_UPGRADE_ERROR_CODE,
  );
}

export default function SquadAnalysisPanel({
  requestCache,
  nickname,
  platform,
  groupKey,
  onGroupKeyChange,
}: SquadAnalysisPanelProps) {
  const router = useRouter();
  const { user } = useAuth();
  const [localCache] = useState(createSquadRequestCache);
  const cache = requestCache ?? localCache;
  const cacheScope = user?.id ?? "anonymous";
  const listRequestId = useRef(0);
  const detailRequestId = useRef(0);
  const aiRequest = useRef<{ id: string; controller: AbortController } | null>(null);

  const [groups, setGroups] = useState<TeamGroup[]>([]);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [listError, setListError] = useState<boolean>(false);
  const [listUpgradePending, setListUpgradePending] = useState<boolean>(false);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<boolean>(false);
  const [detailUpgradePending, setDetailUpgradePending] = useState<boolean>(false);
  const [analysisData, setAnalysisData] = useState<SquadAnalysisData | null>(null);
  const selectedGroup = groups.find(group => group.groupKey === groupKey);
  const teamLabel = (selectedGroup?.teamMode ?? analysisData?.teamMode) === "duo" ? "듀오" : "스쿼드";
  const pendingIds: string[] = selectedGroup?.pendingMatchIds ?? [];
  // 최신 경기가 미분석이면 그 자리를 더 오래된 분석 경기로 채운다.
  const usesOlderMatches = pendingIds.length > 0 && (selectedGroup?.matchCount ?? 0) + pendingIds.length > SQUAD_ANALYSIS_MATCH_LIMIT;
  const fillRequest = useRef<AbortController | null>(null);
  const [filling, setFilling] = useState(false);
  const [fillMessage, setFillMessage] = useState("");
  // 팀 비교 기준은 티어가 아니라 같은 모드의 전체 팀 관측 평균이다.
  const teamBenchmarkLabel = analysisData?.benchmarkStats?.scope === "team_population" && analysisData.benchmarkStats.sampleCount
    ? `전체 ${teamLabel} 팀 평균(${analysisData.benchmarkStats.sampleCount.toLocaleString()}경기)`
    : analysisData?.benchmarkStats?.tier ? `${analysisData.benchmarkStats.tier}티어 기준치` : null;
  const teamReviveRate = analysisData && isFiniteNonNegativeMetric(analysisData.stats.totalRevives)
    && isFiniteNonNegativeMetric(analysisData.stats.totalTeammateKnocks) && analysisData.stats.totalTeammateKnocks > 0
    ? Math.round((analysisData.stats.totalRevives / analysisData.stats.totalTeammateKnocks) * 1000) / 10 : null;
  const hasCoverRate = isFiniteNonNegativeMetric(analysisData?.stats.avgCoverRate) && (analysisData?.stats.avgCoverRate ?? 2) <= 1;
  const [basicMatches, setBasicMatches] = useState<Array<{matchId: string; stats: {kills: number | null; damageDealt: number | null; winPlace: number | null}}>>([]);
  
  // AI Coaching States
  const [coachingStyle, setCoachingStyle] = useState<"spicy" | "mild">("spicy");
  const [loadingAi, setLoadingAi] = useState<boolean>(false);
  const { isAnalyzing: isGlobalAnalyzing } = useAIStatus();
  const [aiFeedback, setAiFeedback] = useState<AiFeedback | null>(null);
  const visibleMembers = aiFeedback?.memberFeedbacks?.filter(member =>
    [member.praise, member.fault, member.advice].some(hasSquadFeedbackContent)
  );
  const [aiError, setAiError] = useState<{ message: string; retryable: boolean; errorCode?: string | null; detail?: string | null } | null>(null);
  const aiPreparationPending = aiError?.errorCode === CALCULATION_UPGRADE_ERROR_CODE
    || aiError?.errorCode === CANONICAL_NOT_READY_ERROR_CODE
    || aiError?.errorCode === SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE;
  const aiFactsOnly = aiError?.errorCode === SQUAD_AI_FACTS_ONLY_ERROR_CODE;

  // 2D Map Selected Match State
  const [selectedMapMatchId, setSelectedMapMatchId] = useState<string>("");
  // 2D Map focus time (원인 장면 카드 클릭 시 설정, null이면 기절 이벤트 기준)
  const [selectedFocusTimeMs, setSelectedFocusTimeMs] = useState<number | null>(null);
  // 2D Map Collapse State
  const [showMap, setShowMap] = useState<boolean>(false);

  // 공유 상태 및 Ref
  const resultCardRef = useRef<HTMLDivElement | null>(null);
  const recapCardRef = useRef<HTMLDivElement | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareTarget>("report");
  const [shareBusy, setShareBusy] = useState<"share" | "copy" | "download" | "image" | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);

  useEffect(() => {
    setAiFeedback(null);
    setLoadingAi(false);
    return () => {
      const pending = aiRequest.current;
      aiRequest.current = null;
      pending?.controller.abort();
      if (pending) aiManager.stopAnalysis(pending.id);
    };
  }, [nickname, platform, groupKey, coachingStyle, cache, cacheScope]);

  useEffect(() => {
    setAiError(null);
    setFilling(false);
    setFillMessage("");
    return () => {
      fillRequest.current?.abort();
      fillRequest.current = null;
    };
  }, [nickname, platform, groupKey, cache, cacheScope]);

  useEffect(() => {
    setAiError((previous) => previous?.retryable === false ? previous : null);
  }, [coachingStyle]);

  // 1. Fetch detected squad list on mount
  const fetchSquadGroups = useCallback(async () => {
    const requestId = ++listRequestId.current;
    try {
      setLoadingList(true);
      setListError(false);
      setListUpgradePending(false);
      setGroups([]);
      const data = await cache.get(cacheScope, `/api/pubg/squad-analyze?nickname=${encodeURIComponent(nickname)}&platform=${platform}`);
      if (requestId !== listRequestId.current) return;

      setGroups(Array.isArray(data.groups) ? data.groups : []);
    } catch (err) {
      if (requestId !== listRequestId.current) return;
      console.error("Failed to load squad list:", err);
      if (isCalculationUpgradeError(err)) setListUpgradePending(true);
      else setListError(true);
    } finally {
      if (requestId === listRequestId.current) setLoadingList(false);
    }
  }, [nickname, platform, cache, cacheScope]);

  useEffect(() => {
    void fetchSquadGroups();
    return () => { listRequestId.current += 1; };
  }, [fetchSquadGroups]);

  const firstGroupKey = groups[0]?.groupKey;
  const hasDetails = Boolean(selectedGroup && selectedGroup.matchCount !== 0);

  useEffect(() => {
    // 지정한 조합이 목록에 없으면 다른 팀으로 바꾸지 않고 직접 고르게 한다.
    if (!firstGroupKey || groupKey) return;
    onGroupKeyChange(firstGroupKey);
  }, [firstGroupKey, groupKey, onGroupKeyChange]);

  // 2. Fetch detailed analysis when selected group changes
  const fetchSquadDetails = useCallback(async (refresh = false) => {
    const requestId = ++detailRequestId.current;
    setAnalysisData(null);
    setBasicMatches([]);
    setAiFeedback(null);
    setDetailUpgradePending(false);
    setDetailError(false);
    if (!groupKey || !hasDetails) { setLoadingDetail(false); return; }

    try {
      setLoadingDetail(true);
      setAnalysisData(null);
      setAiFeedback(null);
      const data = await cache.get(cacheScope,
        `/api/pubg/squad-analyze?nickname=${encodeURIComponent(nickname)}&platform=${platform}&groupKey=${encodeURIComponent(groupKey)}`, refresh
      );
      if (requestId !== detailRequestId.current) return;

      if (data.analysisAvailability === "basic_only") {
        setBasicMatches(Array.isArray(data.basicMatches) ? data.basicMatches : []);
        return;
      }
      setAnalysisData(data);
      // GA4 스쿼드 시너지 전술 데이터 로드 완료
      trackEvent({
        name: "squad_synergy_completed",
        params: {
          nickname,
          platform,
          match_count: data.matchCount || 0,
          members_count: data.roleProfiles ? data.roleProfiles.length : 0,
        },
      });
    } catch (err) {
      if (requestId !== detailRequestId.current) return;
      console.error("Failed to load squad details:", err);
      if (isCalculationUpgradeError(err)) setDetailUpgradePending(true);
      else setDetailError(true);
    } finally {
      if (requestId === detailRequestId.current) setLoadingDetail(false);
    }
  }, [groupKey, hasDetails, nickname, platform, cache, cacheScope]);

  useEffect(() => {
    void fetchSquadDetails();
    return () => { detailRequestId.current += 1; };
  }, [fetchSquadDetails]);

  // Sync selected map match ID when analysisData loads
  useEffect(() => {
    if (analysisData?.matchesSummary && analysisData.matchesSummary.length > 0) {
      setSelectedMapMatchId(analysisData.matchesSummary[0].matchId);
    } else {
      setSelectedMapMatchId("");
    }
  }, [analysisData]);

  // 경기 카드와 같은 상세 분석만 요청한다. 실제 반영은 서버가 다시 집계한 목록으로 확인한다.
  const fillDetails = async () => {
    if (fillRequest.current || loadingAi || !pendingIds.length) return;
    if (!user) { router.push("/login"); return; }
    const controller = new AbortController();
    fillRequest.current = controller;
    setFilling(true);
    const targets = pendingIds.slice(0, 4);
    try {
      for (const [index, matchId] of targets.entries()) {
        if (controller.signal.aborted) return;
        setFillMessage(`${targets.length}경기 중 ${index + 1}번째 상세 분석 중`);
        const query = new URLSearchParams({ nickname, platform, matchId });
        try {
          const response = await fetch(`/api/pubg/match?${query}`, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), cache: "no-store",
          });
          await response.arrayBuffer();
          if ([401, 403, 429].includes(response.status)) break;
        } catch {
          // 한 경기 실패해도 다음 경기를 확인한다.
        }
      }
      if (controller.signal.aborted) return;
      setFillMessage("분석 결과를 팀 기록에 반영 중");
      const list = await cache.get(cacheScope, `/api/pubg/squad-analyze?nickname=${encodeURIComponent(nickname)}&platform=${platform}`, true);
      if (controller.signal.aborted) return;
      const next = list.groups.find((group: { groupKey: string }) => group.groupKey === groupKey)
        ?? list.groups.find((group: { teamMode: string; matchIds?: string[] }) =>
          group.teamMode === selectedGroup?.teamMode && group.matchIds?.some(id => targets.includes(id)));
      const added = targets.filter(id => next?.matchIds?.includes(id)).length;
      setGroups(list.groups);
      setFillMessage(added === targets.length ? `${added}경기를 팀 분석에 반영했습니다.`
        : `${targets.length}경기 중 ${added}경기 반영 · 남은 기록은 잠시 후 다시 시도해 주세요.`);
      if (next && next.groupKey !== groupKey) {
        onGroupKeyChange(next.groupKey);
        return;
      }
      if (added) {
        setAiError(null);
        if (hasDetails) await fetchSquadDetails(true);
      }
    } catch {
      if (!controller.signal.aborted) setFillMessage("팀 기록을 갱신하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      if (fillRequest.current === controller) {
        fillRequest.current = null;
        setFilling(false);
      }
    }
  };

  // 3. Request AI squad coaching
  const requestAiCoaching = async () => {
    if (!analysisData) return;
    if (filling || loadingAi || isGlobalAnalyzing || aiError?.retryable === false) return;
    if (!user) {
      toast.error("AI 팀 분석은 로그인 후 이용할 수 있습니다.", {
        action: {
          label: "로그인",
          onClick: () => router.push("/login"),
        },
      });
      return;
    }

    // GA4 이벤트 트래킹: 스쿼드 시너지 분석 시작
    trackEvent({
      name: "feature_consumption",
      params: {
        feature_name: "squad-synergy",
        status: "start"
      }
    });

    const pending = { id: `squad:${crypto.randomUUID()}`, controller: new AbortController() };
    if (!aiManager.startAnalysis(pending.id)) return;
    aiRequest.current = pending;
    try {
      setLoadingAi(true);
      setAiError(null);
      const res = await fetch("/api/pubg/ai-squad", {
        method: "POST",
        signal: pending.controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupKey: analysisData.groupKey,
          nickname,
          platform,
          coachingStyle,
        })
      });
      
      const data = await res.json();
      if (aiRequest.current !== pending) return;
      if (data?.errorCode === SQUAD_AI_FACTS_ONLY_ERROR_CODE) {
        // 200 응답이지만 AI 해석 필드가 없으므로 피드백으로 저장하지 않고 사실 지표만 남긴다.
        setAiError({
          message: typeof data.message === "string" && data.message.trim() ? data.message : FACTS_ONLY_MESSAGE,
          errorCode: SQUAD_AI_FACTS_ONLY_ERROR_CODE,
          retryable: true,
        });
        trackEvent({
          name: "feature_consumption",
          params: { feature_name: "squad-synergy", status: "fail", error_type: SQUAD_AI_FACTS_ONLY_ERROR_CODE },
        });
        return;
      }
      if (!res.ok || !data || data.error) {
        const calculationUpgradePending = data?.errorCode === CALCULATION_UPGRADE_ERROR_CODE;
        const canonicalNotReady = data?.errorCode === CANONICAL_NOT_READY_ERROR_CODE;
        const tooFewMatches = data?.errorCode === SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE;
        setAiError({
          message: calculationUpgradePending
            ? CALCULATION_UPGRADE_MESSAGE
            : canonicalNotReady
              ? CANONICAL_NOT_READY_MESSAGE
              : tooFewMatches
                ? TOO_FEW_MATCHES_MESSAGE
                : res.status === 409
                  ? "코칭에 필요한 경기 지표가 아직 없습니다. 전적 분석이 완료된 뒤 다시 확인해 주세요."
                  : "일시적인 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.",
          errorCode: typeof data?.errorCode === "string" ? data.errorCode : null,
          detail: canonicalNotReady && typeof data?.error === "string" && data.error.trim() ? data.error
            : tooFewMatches ? TOO_FEW_MATCHES_DETAIL : null,
          retryable: !calculationUpgradePending && !canonicalNotReady && !tooFewMatches && data?.retryable !== false && res.status !== 409,
        });
        trackEvent({
          name: "feature_consumption",
          params: {
            feature_name: "squad-synergy",
            status: "fail",
            error_type: typeof data?.errorCode === "string" ? data.errorCode : `http_${res.status}`,
          }
        });
        return;
      }
      setAiFeedback(data);
      
      // [GA4 Analytics] AI 스쿼드 코칭 생성 완료
      trackEvent({
        name: "ai_squad_coaching_requested",
        params: {
          nickname,
          coaching_style: coachingStyle,
          squad_grade: data.squadGrade || analysisData.squadGrade,
        },
      });

      // GA4 이벤트 트래킹: 스쿼드 시너지 분석 성공
      trackEvent({
        name: "feature_consumption",
        params: {
          feature_name: "squad-synergy",
          status: "success"
        }
      });
    } catch (err: any) {
      if (aiRequest.current !== pending) return;
      console.error("AI coaching request failed:", err);
      setAiError({ message: "일시적인 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.", retryable: true });
      
      // GA4 이벤트 트래킹: 스쿼드 시너지 분석 실패
      trackEvent({
        name: "feature_consumption",
        params: {
          feature_name: "squad-synergy",
          status: "fail",
          error_type: err.message || "unknown"
        }
      });
    } finally {
      if (aiRequest.current === pending) {
        aiRequest.current = null;
        setLoadingAi(false);
      }
      aiManager.stopAnalysis(pending.id);
    }
  };

  // 공유 기능 및 유틸리티
  const buildShareUrl = () => {
    if (typeof window === "undefined") return "";
    const url = new URL(`/stats/${platform}/${encodeURIComponent(nickname)}`, window.location.origin);
    url.searchParams.set("tab", "squad");
    if (groupKey) {
      url.searchParams.set("groupKey", groupKey);
    }
    
    //  [추가] GA4 UTM 파라미터 강제 주입 (바이럴 유입 추적)
    url.searchParams.set("utm_source", "user_share");
    url.searchParams.set("utm_medium", "social");
    url.searchParams.set("utm_campaign", "squad_synergy_share");

    return url.toString();
  };

  const clearShareMessageLater = () => {
    window.setTimeout(() => setShareMessage(null), 2500);
  };

  const createShareImageBlob = async (target: ShareTarget) => {
    const card = (target === "recap" ? recapCardRef : resultCardRef).current;
    if (!card) throw new Error("공유할 결과 카드가 없습니다.");
    const { toPng } = await import("html-to-image");
    const dataUrl = await toPng(card, {
      cacheBust: true,
      pixelRatio: target === "recap" ? 3 : 2,
      // 가운데 정렬 여백이 이미지 안으로 밀려 들어가지 않게 한다.
      style: { margin: "0" },
      // 결산 카드는 맛에 따라 카드 자체의 바탕색을 쓴다.
      ...(target === "report" ? { backgroundColor: "#0c0a1f" } : {}),
    });
    const response = await fetch(dataUrl);
    return response.blob();
  };

  const handleCopyLink = async () => {
    try {
      setShareTarget("report");
      setShareBusy("copy");
      await navigator.clipboard.writeText(buildShareUrl());
      trackEvent({ name: "share_clicked", params: { method: "link_copy", page: "squad" } });
      setShareMessage("공유 링크를 복사했어요.");
      clearShareMessageLater();
    } catch {
      setShareMessage("링크 복사에 실패했습니다.");
    } finally {
      setShareBusy(null);
    }
  };

  const handleShareLink = async () => {
    const shareUrl = buildShareUrl();
    try {
      setShareTarget("report");
      setShareBusy("share");
      if (navigator.share) {
        await navigator.share({
          title: `${nickname} AI ${teamLabel} 분석 리포트 | BGMS`,
          url: shareUrl,
        });
        trackEvent({ name: "share_clicked", params: { method: "link_share", page: "squad" } });
        setShareMessage("공유 시트를 열었어요.");
      } else {
        await navigator.clipboard.writeText(shareUrl);
        setShareMessage("공유 기능이 없어 링크를 대신 복사했어요.");
      }
      clearShareMessageLater();
    } catch (error: any) {
      if (error?.name !== "AbortError") {
        setShareMessage("링크 공유에 실패했습니다.");
      }
    } finally {
      setShareBusy(null);
    }
  };

  const imageFileName = (target: ShareTarget) => `bgms-${target === "recap" ? "squad-recap" : "ai-squad"}-${nickname}.png`;

  const handleDownloadImage = async (target: ShareTarget) => {
    try {
      setShareTarget(target);
      setShareBusy("download");
      const blob = await createShareImageBlob(target);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = imageFileName(target);
      link.click();
      URL.revokeObjectURL(url);
      trackEvent({ name: "share_clicked", params: { method: "image_download", page: "squad" } });
      setShareMessage(target === "recap" ? "결산 카드를 저장했어요." : "분석 리포트 이미지를 저장했어요.");
      clearShareMessageLater();
    } catch (err) {
      console.error(err);
      setShareMessage("이미지 저장에 실패했습니다.");
    } finally {
      setShareBusy(null);
    }
  };

  const handleShareImage = async (target: ShareTarget) => {
    try {
      setShareTarget(target);
      setShareBusy("image");
      const blob = await createShareImageBlob(target);
      const file = new File([blob], imageFileName(target), { type: "image/png" });

      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: target === "recap" ? `BGMS ${teamLabel} 결산` : `BGMS AI ${teamLabel} 분석 리포트`,
          text: target === "recap" ? `${nickname}님의 ${teamLabel} 결산 카드` : `${nickname}님의 AI ${teamLabel} 전술 분석 결과`,
          files: [file],
        });
        trackEvent({ name: "share_clicked", params: { method: "image_share", page: "squad" } });
        setShareMessage("이미지 공유 시트를 열었어요.");
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name;
        link.click();
        URL.revokeObjectURL(url);
        setShareMessage("이미지 공유가 지원되지 않아 파일로 저장했어요.");
      }
      clearShareMessageLater();
    } catch (error: any) {
      if (error?.name !== "AbortError") {
        setShareMessage("이미지 공유에 실패했습니다.");
      }
    } finally {
      setShareBusy(null);
    }
  };

  const handleSelectCauseSceneMatch = (matchId: string, anchorMs: number) => {
    setSelectedMapMatchId(matchId);
    setSelectedFocusTimeMs(anchorMs);
    setShowMap(true);
    trackEvent({
      name: "replay_2d_opened",
      params: {
        nickname,
        match_id: matchId
      }
    });
    window.setTimeout(() => {
      document.getElementById("squad-2d-map-feedback")?.scrollIntoView({
        behavior: "smooth",
        block: "start"
      });
    }, 80);
  };

  const scoreAxes = squadScoreAxes(analysisData?.scoreVersion);
  const radarLabelClasses = scoreAxes.length === 3 ? [0, 2, 3].map((index) => RADAR_LABEL_CLASSES[index]) : RADAR_LABEL_CLASSES;
  // 레이더 꼭짓점 좌표. 측정되지 않은 축은 점을 찍지 않고, 측정된 축이 3개 이상일 때만 다각형을 그린다.
  const radarVertex = (index: number, score: number) => {
    const angle = ((index * 360) / scoreAxes.length - 90) * (Math.PI / 180);
    const radius = 80 * (score / 100);
    return { x: 100 + radius * Math.cos(angle), y: 100 + radius * Math.sin(angle) };
  };
  const getRadarPoints = (scores: SquadAnalysisData["scores"]) => {
    const vertices = scoreAxes.flatMap(({ key }, index) => {
      const score = scores[key];
      return isFinitePercentMetric(score) ? [radarVertex(index, score)] : [];
    });
    if (vertices.length < 3) return null;
    return vertices.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  };
  const scoreLabel = (score: number | null, fallback = "측정 불가") => isFinitePercentMetric(score) ? String(score) : fallback;
  const radarPoints = analysisData ? getRadarPoints(analysisData.scores) : null;

  if (loadingList) {
    return (
      <div className="flex h-60 items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-purple-500" />
        <span className="ml-2 text-zinc-400">듀오·스쿼드 기록을 확인하는 중...</span>
      </div>
    );
  }

  if (groups.length === 0) {
    if (listError) {
      return (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-8 text-center">
          <ShieldAlert className="mx-auto mb-2 h-12 w-12 text-red-400" />
          <p className="text-zinc-200">일시적인 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.</p>
          <button
            type="button"
            onClick={() => void fetchSquadGroups()}
            className="mt-4 rounded-lg border border-red-400/30 px-4 py-2 text-xs font-bold text-red-200 transition-colors hover:bg-red-400/10"
          >
            다시 시도
          </button>
        </div>
      );
    }
    if (listUpgradePending) {
      return (
        <div role="status" aria-label="스쿼드 분석에 새 계산 기준 확인 필요" className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-8 text-center">
          <ShieldAlert className="mx-auto h-12 w-12 text-sky-400 mb-2" />
          <p className="text-sky-200 font-semibold">{CALCULATION_UPGRADE_MESSAGE}</p>
          <p className="text-sky-100/70 text-sm mt-2">{CALCULATION_UPGRADE_DETAIL}</p>
        </div>
      );
    }
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-8 text-center">
        <ShieldAlert className="mx-auto h-12 w-12 text-zinc-600 mb-2" />
        <p className="text-zinc-400">저장된 전적 중 분석할 수 있는 듀오·스쿼드 파티 게임 기록이 없습니다.</p>
        <p className="text-zinc-500 text-sm mt-1">솔로 경기와 상세 보관 기간(14일)이 지난 경기는 제외됩니다. 최근 14일 안에 같은 조합으로 {SQUAD_LIST_MIN_RECORDED_MATCHES}판 이상 함께해야 목록에 표시됩니다.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="font-semibold text-zinc-100">팀 시너지 분석</h3>
          <p className="mt-1 break-keep text-xs leading-5 text-zinc-300">팀을 선택하세요. 듀오와 스쿼드는 따로 분석합니다.</p>
        </div>
        <TeamPicker groups={groups} selected={selectedGroup} onSelect={onGroupKeyChange} />
      </div>

      {groupKey && !selectedGroup && (
        <div role="status" className="break-keep rounded-xl border border-amber-400/30 bg-amber-400/5 p-4 text-sm text-amber-100">
          <p className="font-bold">지정한 팀 조합을 목록에서 찾을 수 없습니다</p>
          <p className="mt-1 text-xs leading-5 text-amber-100/80">최근 14일 기록이 {SQUAD_LIST_MIN_RECORDED_MATCHES}판 미만이거나 팀원 닉네임이 바뀌었을 수 있습니다. 위의 팀 선택에서 볼 팀을 골라 주세요.</p>
        </div>
      )}

      {(pendingIds.length > 0 || fillMessage) && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/20 bg-sky-500/5 p-4 text-sm text-sky-100">
          <div className="min-w-0 flex-1 basis-56 break-keep">
            {pendingIds.length > 0 && <>
              <h4 className="font-bold">이 {teamLabel} 조합의 {pendingScope(selectedGroup)}상세 분석이 필요한 경기 {pendingIds.length}판</h4>
              <p className="mt-1 text-xs leading-5 text-sky-100/80">최근 14일 이 조합의 최신 {SQUAD_ANALYSIS_MATCH_LIMIT}경기 중 최대 4판씩 채웁니다. AI 코칭은 팀 지표에 반영된 경기가 {SQUAD_AI_MIN_MATCH_COUNT}판 이상일 때 따로 요청할 수 있습니다.</p>
              {usesOlderMatches && <p className="mt-1 text-xs leading-5 text-amber-200">지금 분석에는 미분석 경기 대신 더 오래된 경기가 들어 있어 최신 {SQUAD_ANALYSIS_MATCH_LIMIT}판 결과와 다를 수 있습니다.</p>}
            </>}
            <p role="status" className="mt-1 text-xs">{fillMessage}</p>
          </div>
          {pendingIds.length > 0 && <button type="button" disabled={filling || loadingAi || loadingDetail} onClick={() => void fillDetails()}
            className="min-h-11 rounded-lg bg-sky-700 px-4 py-2 text-sm font-bold text-white hover:bg-sky-600 disabled:opacity-60">
            {filling ? "반영 중…" : user ? `상세 분석 ${Math.min(4, pendingIds.length)}판 채우기` : "로그인 후 채우기"}
          </button>}
        </section>
      )}

      {loadingDetail && (
        <div className="flex h-60 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-purple-500" />
          <span className="ml-2 text-zinc-400">선택한 {teamLabel} 시너지를 집계 분석 중...</span>
        </div>
      )}

      {detailUpgradePending && !loadingDetail && (
        <div role="status" aria-label="스쿼드 분석에 새 계산 기준 확인 필요" className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-6 text-center">
          <p className="text-sm font-semibold text-sky-200">{CALCULATION_UPGRADE_MESSAGE}</p>
          <p className="mt-2 text-xs text-sky-100/70">{CALCULATION_UPGRADE_DETAIL}</p>
        </div>
      )}

      {detailError && !detailUpgradePending && !loadingDetail && (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-6 text-center">
          <p role="alert" className="text-sm text-red-200">{teamLabel} 데이터를 불러오지 못했습니다. 다시 시도해 주세요.</p>
          <button
            type="button"
            onClick={() => void fetchSquadDetails()}
            className="mt-3 rounded-lg border border-red-400/30 px-4 py-2 text-xs font-bold text-red-200 transition-colors hover:bg-red-400/10"
          >
            다시 시도
          </button>
        </div>
      )}

      {analysisData && (analysisData.calculationPendingMatchCount ?? 0) > 0 && !loadingDetail && (
        <p className="text-xs leading-relaxed text-sky-200">재계산이 필요한 {analysisData.calculationPendingMatchCount}경기는 전술 분석에서 제외했습니다. 아래 평가는 계산이 확인된 경기만 사용합니다.</p>
      )}

      {basicMatches.length > 0 && !loadingDetail && (
        <section aria-label="스쿼드 기본 경기 기록" className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-4">
          <h4 className="text-sm font-bold text-sky-100">함께한 {basicMatches.length}경기</h4>
          <p className="mt-2 text-xs leading-relaxed text-sky-100/70">내 킬·피해량·순위는 확인할 수 있습니다. 팀 전술 지표와 AI 코칭은 새 기준으로 재계산한 뒤 제공됩니다.</p>
          <ul className="mt-3 divide-y divide-white/10">
            {basicMatches.map((match, index) => <li key={match.matchId} className="flex flex-wrap justify-between gap-2 py-3 text-sm text-white/80">
              <span>경기 {index + 1}</span>
              <span>{match.stats.winPlace ?? "—"}위 · {match.stats.kills ?? "—"}킬 · {typeof match.stats.damageDealt === "number" ? Math.round(match.stats.damageDealt) : "—"} 피해</span>
            </li>)}
          </ul>
        </section>
      )}

      {analysisData && !loadingDetail && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {analysisData.recordedSummary && analysisData.recordedSummary.total > 0 && (
            <p className="lg:col-span-12 rounded-lg border border-zinc-800/60 bg-zinc-900/30 px-4 py-3 text-xs leading-relaxed break-keep text-zinc-300">
              최근 {analysisData.recordedSummary.windowDays}일 이 조합 {analysisData.recordedSummary.total}판 중 팀 지표에 사용한 경기는 {analysisData.recordedSummary.analyzed}판입니다. 순위는 기록된 경기 전체에서 확인합니다.
            </p>
          )}
          {/* Left Panel: Synergy Radar Chart & Stats Summary */}
          <div className="lg:col-span-5 rounded-xl border border-zinc-800/60 bg-zinc-900/20 p-5 space-y-6">
            <div className="text-center">
              <h4 className="text-lg font-bold text-zinc-200">협동 시너지 밸런스</h4>
            </div>

            {/* Radar Chart SVG */}
            <div className="relative flex justify-center">
              <svg width="220" height="220" viewBox="0 0 200 200" className="drop-shadow-lg">
                {/* Radial Grid lines (20, 40, 60, 80, 100%) */}
                {[0.2, 0.4, 0.6, 0.8, 1.0].map((scale, index) => {
                  const r = 80 * scale;
                  const pts = scoreAxes.map((_, i) => {
                    const angle = ((i * 360) / scoreAxes.length - 90) * (Math.PI / 180);
                    return `${(100 + r * Math.cos(angle)).toFixed(1)},${(100 + r * Math.sin(angle)).toFixed(1)}`;
                  }).join(" ");
                  return (
                    <polygon
                      key={index}
                      points={pts}
                      fill="none"
                      stroke="rgba(63, 63, 70, 0.35)"
                      strokeWidth="1"
                    />
                  );
                })}

                {/* Central axes */}
                {scoreAxes.map((_, i) => {
                  const angle = ((i * 360) / scoreAxes.length - 90) * (Math.PI / 180);
                  const x = 100 + 80 * Math.cos(angle);
                  const y = 100 + 80 * Math.sin(angle);
                  return (
                    <line
                      key={i}
                      x1="100"
                      y1="100"
                      x2={x}
                      y2={y}
                      stroke="rgba(63, 63, 70, 0.25)"
                      strokeWidth="1"
                    />
                  );
                })}

                {/* Plot Data Polygon */}
                {radarPoints === null ? (
                  <text x="100" y="104" textAnchor="middle" fill="#a1a1aa" fontSize="9">
                    측정 불가
                  </text>
                ) : (
                  <polygon
                    points={radarPoints}
                    fill="rgba(168, 85, 247, 0.2)"
                    stroke="rgba(168, 85, 247, 0.85)"
                    strokeWidth="2"
                  />
                )}

                {/* Data Points */}
                {radarPoints !== null && scoreAxes.map(({ key }, i) => {
                  const score = analysisData.scores[key];
                  if (!isFinitePercentMetric(score)) return null;
                  const { x, y } = radarVertex(i, score);
                  return (
                    <circle
                      key={key}
                      cx={x}
                      cy={y}
                      r="3"
                      fill="#a855f7"
                      stroke="#18181b"
                      strokeWidth="1"
                    />
                  );
                })}
              </svg>
 
              {/* Dynamic Axis Labels */}
              {scoreAxes.map(({ key, label }, i) => (
                <div key={key} className={radarLabelClasses[i]}>{label} ({scoreLabel(analysisData.scores[key], "미측정")})</div>
              ))}
            </div>
 
            {/* Synergy metrics key-value list */}
            <div className="rounded-lg bg-zinc-950/60 p-3.5 space-y-3.5 text-xs border border-zinc-800/40">
              {(() => {
                const normalizedSearchName = nickname.toLowerCase().replace(/[^a-zA-Z0-9_]/g, "");
                const myProfile = analysisData.roleProfiles.find(
                  p => p.name.toLowerCase().replace(/[^a-zA-Z0-9_]/g, "") === normalizedSearchName
                );
                const squadAvgDamage = averageObservedMetrics(analysisData.roleProfiles.map((p) => p.avgDamage));
                const squadAvgKills = averageObservedMetrics(analysisData.roleProfiles.map((p) => p.avgKills));
                const squadAvgKillsText = squadAvgKills === null ? "측정 불가" : `${squadAvgKills.toFixed(1)}킬`;

                return (
                  <>
                    <div className="flex justify-between border-b border-zinc-900 pb-2">
                      <span className="text-zinc-400 font-medium flex items-center gap-1.5">
                        <InlineIconLabel icon="rank">{teamLabel} 협동 등급</InlineIconLabel>
                      </span>
                      <span className="text-purple-400 font-black text-sm tracking-wide bg-purple-500/10 px-2 py-0.5 rounded border border-purple-500/15">
                        {analysisData.squadGrade
                          ? `${analysisData.squadGrade} 등급${analysisData.gradeBasis ? ` · 측정 ${analysisData.gradeBasis.measuredAxes}/${analysisData.gradeBasis.totalAxes}` : ""}`
                          : "등급 보류"}
                      </span>
                    </div>
                    <div className="flex justify-between border-b border-zinc-900 pb-2">
                      <span className="text-zinc-400 font-medium">내 평균 딜량 / 킬</span>
                      <span className="text-purple-300 font-bold">
                        {myProfile
                          ? `${formatObservedMetric(myProfile.avgDamage, "딜")} / ${formatObservedMetric(myProfile.avgKills, "킬")}`
                          : "N/A"}
                      </span>
                    </div>
                    <div className="flex justify-between border-b border-zinc-900 pb-2">
                      <span className="text-zinc-400 font-medium">{teamLabel} 평균 딜량 / 킬</span>
                      <span className="text-zinc-100 font-bold">{formatObservedMetric(squadAvgDamage === null ? null : Math.round(squadAvgDamage), "딜")} / {squadAvgKillsText}</span>
                    </div>
                  </>
                );
              })()}
              
              {isFiniteNonNegativeMetric(analysisData.stats.avgIsolation) && (
              <div className="flex flex-col gap-1 border-b border-zinc-900 pb-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400 font-medium">팀 전체 대열 유지</span>
                  <span className={`font-bold ${analysisData.stats.avgIsolation !== null && analysisData.stats.avgIsolation > 3.5 ? "text-red-400" : "text-zinc-100"}`}>
                    {isFiniteNonNegativeMetric(analysisData.stats.avgIsolation) ? `${analysisData.stats.avgIsolation} (평균)` : "측정 불가"}
                  </span>
                </div>
                {analysisData.benchmarkStats?.tier && (
                  <div className="text-[11px] text-zinc-500 text-right -mt-0.5">
                    {analysisData.benchmarkStats.tier}티어 기준치: {formatObservedMetric(analysisData.benchmarkStats.avgIsolation)} (낮을수록 우수)
                  </div>
                )}
              </div>
              )}

              <div className="flex flex-col gap-1 border-b border-zinc-900 pb-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400 font-medium">아군 기절 후 평균 복수 시간</span>
                  <span className="text-zinc-100 font-bold">
                    {formatLatencyMs(analysisData.stats.avgTradeLatency)}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 leading-relaxed">아군을 기절시킨 적을 다른 팀원이 30초 안에 처치한 기록의 평균입니다. {isFiniteNonNegativeMetric(analysisData.stats.totalTradeKills) ? `확인된 복수 ${analysisData.stats.totalTradeKills}회 기준` : "팀 단위 기록을 확인하지 못해 보류합니다."}</p>
                {teamBenchmarkLabel && analysisData.benchmarkStats && isFiniteNonNegativeMetric(analysisData.benchmarkStats.avgTradeLatency) && (
                  <div className="text-[11px] text-zinc-500 text-right -mt-0.5">
                    {teamBenchmarkLabel}: {formatLatencyMs(analysisData.benchmarkStats.avgTradeLatency)} (빠를수록 우수)
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1 border-b border-zinc-900 pb-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400 font-medium">팀 구출 기록 (연막/소생)</span>
                    <span className="text-zinc-100 font-bold">{formatObservedMetric(analysisData.stats.totalSmokeRescues, "회")} / {formatObservedMetric(analysisData.stats.totalRevives, "회")}</span>
                </div>
                <p className="text-[11px] text-zinc-500 leading-relaxed">{isFiniteNonNegativeMetric(analysisData.stats.totalTeammateKnocks) ? `팀 전체 기절 ${analysisData.stats.totalTeammateKnocks}회에서 확인한 소생 기록입니다.` : "팀 단위 구출 기록이 없어 평가를 보류합니다."} 연막 구출은 주변 투척 후 소생이 이어진 기록이며, 실제 엄폐 효과를 뜻하지 않습니다.</p>
                {teamBenchmarkLabel && analysisData.benchmarkStats && isFinitePercentMetric(analysisData.benchmarkStats.avgReviveRate) && (
                  <div className="text-[11px] text-zinc-500 text-right -mt-0.5">
                    기절 대비 소생 우리 팀 {formatObservedPercent(teamReviveRate)} · {teamBenchmarkLabel} {formatObservedPercent(analysisData.benchmarkStats.avgReviveRate)}
                  </div>
                )}
              </div>

              {hasCoverRate && (
              <div className="flex flex-col gap-1 border-b border-zinc-900 pb-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400 font-medium">평균 아군 집중사격 커버율</span>
                  <span className="text-zinc-100 font-bold">
                    {formatFractionPercent(analysisData.stats.avgCoverRate)}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 text-right -mt-0.5">확인된 동시 교전 참여 기록 기준</div>
              </div>
              )}

              {isFiniteNonNegativeMetric(analysisData.stats.totalTeamWipes) && (
              <div className="flex flex-col gap-1 border-b border-zinc-900 pb-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400 font-medium">팀 전체 전멸 기여</span>
                  <span className="text-purple-300 font-bold">{formatObservedMetric(analysisData.stats.totalTeamWipes, "회 전멸")}</span>
                </div>
                {analysisData.benchmarkStats?.tier && (
                  <div className="text-[11px] text-zinc-500 text-right -mt-0.5">
                    {analysisData.benchmarkStats.tier}티어 기준치: 경기당 평균 {formatObservedMetric(analysisData.benchmarkStats.avgTeamWipes, "회")}
                  </div>
                )}
              </div>
              )}

              {(() => {
                // 아직 집계하지 않는 지표는 줄마다 "측정 불가"를 띄우지 않고 한 줄로 묶는다.
                const pending = [
                  !isFiniteNonNegativeMetric(analysisData.stats.avgIsolation) && "팀 대열 유지",
                  !hasCoverRate && "집중사격 커버율",
                  !isFiniteNonNegativeMetric(analysisData.stats.totalTeamWipes) && "전멸 기여",
                ].filter(Boolean);
                return pending.length > 0 ? (
                  <p className="text-[11px] text-zinc-500 leading-relaxed">아직 집계하지 않는 지표: {pending.join(" · ")} (평가에 반영하지 않음)</p>
                ) : null;
              })()}
            </div>
          </div>
 
          {/* Right Panel: Squad Teammate Cards & Role Profiles */}
          <div className="lg:col-span-7 space-y-4">
            <h5 className="font-bold text-zinc-200 text-sm">팀원 역할 분담 프로필</h5>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {analysisData.roleProfiles.map((p) => (
                <div key={p.name} className="rounded-xl border border-zinc-800/50 bg-zinc-900/10 p-4 space-y-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="font-bold text-zinc-100 text-sm block truncate w-32">{p.name}</span>
                      <div className="flex flex-col text-[11px] text-zinc-400 mt-0.5">
                        <span>
                          평균 {p.avgDamage === null ? "측정 불가" : `${Math.round(p.avgDamage)}딜`} / {p.avgKills === null ? "측정 불가" : `${p.avgKills}킬`}
                        </span>
                        {p.totalDamage !== undefined && p.totalKills !== undefined && (
                          <span className="text-zinc-500 font-medium">총 {formatObservedMetric(typeof p.totalDamage === "number" && Number.isFinite(p.totalDamage) ? Math.round(p.totalDamage) : p.totalDamage, "딜")} / {formatObservedMetric(p.totalKills, "킬")} ({typeof analysisData.latestMatchCount === "number" && analysisData.latestMatchCount > analysisData.matchCount ? `최근 ${analysisData.latestMatchCount}판 중 상세 분석이 가능한 ` : ""}{formatObservedMetric(analysisData.matchCount, "판 누적")})</span>
                        )}
                      </div>
                    </div>
                    <span className="rounded bg-purple-500/15 border border-purple-500/20 px-2 py-0.5 text-xs text-purple-400 font-medium">
                      {p.role}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-300 leading-relaxed min-h-[36px] font-medium">
                    {p.roleDesc}
                  </p>
                  
                  {/* Share Graphs */}
                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between text-zinc-400">
                      <span>딜량 기여</span>
                      <span className="text-zinc-200 font-semibold">{formatObservedPercent(p.shares.damage)}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                      {isFinitePercentMetric(p.shares.damage) && (
                        <div className="h-full bg-purple-500" style={{ width: `${p.shares.damage}%` }} />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {analysisData?.causeScenes && analysisData.causeScenes.length > 0 && (
        <SquadCauseScenes
          scenes={analysisData.causeScenes}
          selectedMatchId={selectedMapMatchId}
          onSelectMatch={handleSelectCauseSceneMatch}
          teamNames={analysisData?.roleProfiles?.map((p) => p.name) || [nickname]}
        />
      )}
 
      {/* AI Coaching Section */}
      {analysisData && (
        <div className="rounded-xl border border-purple-500/10 bg-purple-950/5 p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-purple-500/10 text-purple-400">
                <Flame className="h-5 w-5" />
              </div>
              <div>
                <h4 className="font-bold text-zinc-200">AI {teamLabel} 분석 피드백</h4>
                <p className="text-xs text-zinc-400">{analysisData.matchCount < SQUAD_AI_MIN_MATCH_COUNT
                  ? `팀 지표 ${analysisData.matchCount}/${SQUAD_AI_MIN_MATCH_COUNT}판 · ${pendingIds.length ? "위에서 상세 분석을 채워 주세요." : "같은 조합의 분석 가능한 경기가 더 필요합니다."}`
                  : `현재 ${teamLabel} 지표를 토대로 분석한 Gemini의 협동 보고서입니다.`}</p>
              </div>
            </div>
            
            {/* Tone Toggle & Request Button */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                <button
                  onClick={() => setCoachingStyle("mild")}
                  className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-semibold transition-all ${coachingStyle === "mild" ? "bg-purple-600 text-white" : "text-zinc-400 hover:text-zinc-250"}`}
                >
                  다정한 맛
                </button>
                <button
                  onClick={() => setCoachingStyle("spicy")}
                  className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-semibold transition-all ${coachingStyle === "spicy" ? "bg-purple-600 text-white" : "text-zinc-400 hover:text-zinc-250"}`}
                >
                  매운맛
                </button>
              </div>
              
              <button
                onClick={requestAiCoaching}
                disabled={filling || loadingAi || isGlobalAnalyzing || aiError?.retryable === false}
                className="flex items-center justify-center whitespace-nowrap rounded-lg bg-purple-600 hover:bg-purple-700 px-4 py-2 text-xs font-semibold text-white transition-all disabled:opacity-50"
              >
                {loadingAi ? (
                  <>
                    <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                    분석 중...
                  </>
                ) : "AI 코칭 보고서 생성"}
              </button>
            </div>
          </div>
 
          {!analysisData.squadGrade && (
            <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-4 text-sm leading-relaxed break-keep text-amber-100/90">
              측정된 항목이 부족해 종합 등급은 보류합니다. AI 코칭은 확인된 경기 지표만으로 진행하며, 미측정 값을 0점으로 평가하지 않습니다.
            </p>
          )}
          {aiError && (
            <div role={aiError.errorCode === CANONICAL_NOT_READY_ERROR_CODE || aiError.errorCode === SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE || aiFactsOnly ? "status" : "alert"} className={`rounded-lg border p-4 text-center break-keep ${aiPreparationPending ? "border-sky-500/20 bg-sky-500/5" : aiFactsOnly ? "border-amber-500/20 bg-amber-500/5" : "border-red-500/20 bg-red-500/5"}`}>
              <p className={`text-sm ${aiPreparationPending ? "text-sky-200" : aiFactsOnly ? "text-amber-100" : "text-red-200"}`}>{aiError.message}</p>
              {aiError.errorCode === CALCULATION_UPGRADE_ERROR_CODE ? (
                <p className="mt-2 text-xs text-sky-100/70">{CALCULATION_UPGRADE_DETAIL}</p>
              ) : aiError.errorCode === CANONICAL_NOT_READY_ERROR_CODE ? (
                <p className="mt-2 text-xs leading-relaxed break-keep text-sky-100/70">{aiError.detail || CANONICAL_NOT_READY_DETAIL}</p>
              ) : aiError.errorCode === SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE ? (
                <p className="mt-2 text-xs leading-relaxed break-keep text-sky-100/70">{aiError.detail || TOO_FEW_MATCHES_DETAIL}</p>
              ) : aiError.retryable ? <button
                type="button"
                onClick={requestAiCoaching}
                className={`mt-3 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${aiFactsOnly ? "border-amber-400/30 text-amber-100 hover:bg-amber-400/10" : "border-red-400/30 text-red-200 hover:bg-red-400/10"}`}
              >
                다시 시도
              </button> : null}
            </div>
          )}

          {/* AI Result View */}
          {aiFeedback && (
            <div className="space-y-4 pt-4 border-t border-purple-500/10 break-keep">
              {aiFeedback.recap && (
                <section aria-label={`${teamLabel} 결산 카드`} className="space-y-3">
                  <SquadRecapCard recap={aiFeedback.recap} teamLabel={teamLabel} cardRef={recapCardRef} />
                  <div className="mx-auto grid w-full max-w-[420px] grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleShareImage("recap")}
                      disabled={shareBusy !== null}
                      className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-purple-600 text-sm font-bold text-white hover:bg-purple-700 disabled:opacity-50"
                    >
                      <Share2 size={16} aria-hidden />
                      {shareBusy === "image" && shareTarget === "recap" ? "생성 중..." : "카드 공유"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadImage("recap")}
                      disabled={shareBusy !== null}
                      className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-zinc-600 text-sm font-bold text-zinc-100 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <Download size={16} aria-hidden />
                      {shareBusy === "download" && shareTarget === "recap" ? "저장 중..." : "카드 저장"}
                    </button>
                  </div>
                  <p role="status" className="min-h-5 text-center text-xs font-bold text-emerald-300">{shareTarget === "recap" ? shareMessage : null}</p>
                </section>
              )}

              {/* 캡처 타겟 박스 (resultCardRef) */}
              <div
                ref={resultCardRef}
                className="p-6 rounded-2xl bg-[#0c0a1f] border border-purple-500/20 shadow-xl flex flex-col gap-6"
              >
                <div className="flex flex-col md:grid md:grid-cols-12 gap-6">
                  {/* Grade Shield */}
                  <div className="w-full md:col-span-3 flex flex-col items-center justify-center text-center p-5 rounded-2xl bg-purple-950/15 border border-purple-500/10 h-fit min-w-0 md:min-w-[180px] shrink-0">
                    <span className="text-xs text-purple-400 font-bold tracking-wide">{teamLabel} 등급</span>
                    <div className="relative flex items-center justify-center h-20 w-20 my-3">
                      <Award className="h-16 w-16 text-purple-500" />
                      <span className="absolute text-xl font-black text-white">{aiFeedback.squadGrade || "보류"}</span>
                    </div>
                    <p className="text-xs text-zinc-200 font-semibold max-w-[200px] break-keep text-center leading-relaxed">{aiFeedback.summary}</p>
                  </div>
     
                  {/* Detail Content */}
                  <div className="w-full md:col-span-9 space-y-4 min-w-0">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 empty:hidden">
                      {hasSquadFeedbackContent(aiFeedback.strength) && (
                        <div className={`rounded-lg bg-zinc-950/40 p-4 border border-zinc-800/40 ${hasSquadFeedbackContent(aiFeedback.weakness) ? "" : "sm:col-span-2"}`}>
                          <h5 className="text-xs font-bold text-green-400 mb-1 flex items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-green-400" />
                            {teamLabel} 협동 강점
                          </h5>
                          <p className="text-xs text-zinc-200 leading-relaxed font-medium">{aiFeedback.strength}</p>
                        </div>
                      )}
                      {hasSquadFeedbackContent(aiFeedback.weakness) && (
                        <div className={`rounded-lg bg-zinc-950/40 p-4 border border-zinc-800/40 ${hasSquadFeedbackContent(aiFeedback.strength) ? "" : "sm:col-span-2"}`}>
                          <h5 className="text-xs font-bold text-red-400 mb-1 flex items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
                            {teamLabel} {coachingStyle === "mild" ? "함께 점검할 기록" : "취약점"}
                          </h5>
                          <p className="text-xs text-zinc-200 leading-relaxed font-medium">{aiFeedback.weakness}</p>
                        </div>
                      )}
                    </div>
     
                    {hasSquadFeedbackContent(aiFeedback.coaching) && (
                      <div className="rounded-lg bg-purple-950/10 p-4 border border-purple-500/10">
                        <h5 className="text-xs font-bold text-purple-300 mb-1">
                          <InlineIconLabel icon="info" iconSize={13}>전술적 개선 코칭 제안</InlineIconLabel>
                        </h5>
                        <p className="text-xs text-zinc-100 leading-relaxed font-medium">{aiFeedback.coaching}</p>
                      </div>
                    )}
                  </div>

                  {/* 팀원 개별 피드백 */}
                  {visibleMembers && visibleMembers.length > 0 && (
                    <div className="col-span-12 border-t border-purple-500/10 pt-6 space-y-4">
                      <h5 className="font-bold text-zinc-200 text-xs flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-purple-500" />
                        <InlineIconLabel icon="team" iconSize={13}>팀원 개별 AI 평가 및 피드백</InlineIconLabel>
                      </h5>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {visibleMembers.map((member) => (
                          <div key={member.name} className="rounded-xl border border-zinc-800/50 bg-zinc-950/40 p-4 space-y-3.5 shadow-sm">
                            <div className="flex justify-between items-center border-b border-zinc-900 pb-2">
                              <span className="font-bold text-purple-300 text-xs">{member.name}</span>
                              <span className="text-[11px] bg-purple-500/15 border border-purple-500/20 text-purple-400 font-black px-2 py-0.5 rounded">
                                {String(member.name).toLowerCase().replace(/[^a-zA-Z0-9_]/g, "") === nickname.toLowerCase().replace(/[^a-zA-Z0-9_]/g, "") ? "나" : "팀원"}
                              </span>
                            </div>
                            
                            <div className="space-y-2.5">
                              {/* 칭찬할 점: 칭찬할 재료가 없으면 칸을 만들지 않는다 */}
                              {hasSquadFeedbackContent(member.praise) && (
                                <div className="text-[11px] leading-relaxed">
                                  <div className="font-bold text-green-400 flex items-center gap-1 mb-0.5">
                                    <InlineIconLabel icon="check" iconSize={12}>칭찬할 점</InlineIconLabel>
                                  </div>
                                  <p className="text-zinc-300 pl-1 font-medium">{member.praise}</p>
                                </div>
                              )}

                              {/* 못한 점: 근거가 없어 넘긴 문장뿐이면 칸을 만들지 않는다 */}
                              {hasSquadFeedbackContent(member.fault) && (
                                <div className="text-[11px] leading-relaxed">
                                  <div className="font-bold text-red-400 flex items-center gap-1 mb-0.5">
                                    <InlineIconLabel icon="alert" iconSize={12}>못한 점</InlineIconLabel>
                                  </div>
                                  <p className="text-zinc-300 pl-1 font-medium">{member.fault}</p>
                                </div>
                              )}
                              
                              {/* 피드백 */}
                              {hasSquadFeedbackContent(member.advice) && (
                                <div className="text-[11px] leading-relaxed">
                                  <div className="font-bold text-purple-400 flex items-center gap-1 mb-0.5">
                                    <InlineIconLabel icon="info" iconSize={12}>개인 피드백</InlineIconLabel>
                                  </div>
                                  <p className="text-zinc-300 pl-1 font-medium">{member.advice}</p>
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 팀 전체 총평 */}
                  {aiFeedback.overallOpinion && (
                    <div className="col-span-12 border-t border-purple-500/10 pt-4">
                      <div className="rounded-xl bg-gradient-to-r from-purple-950/20 to-zinc-950/60 p-5 border border-purple-500/15 shadow-md">
                        <h5 className="text-xs font-bold text-purple-300 mb-2 flex items-center gap-2">
                          <Flame className="h-4 w-4 text-purple-400 fill-purple-400/20" />
                          팀 전체 총평 (AI 코치의 한마디)
                        </h5>
                        <p className="text-xs text-zinc-200 leading-relaxed font-semibold">{aiFeedback.overallOpinion}</p>
                      </div>
                    </div>
                  )}

                  {[
                    { title: "오늘의 시상식", items: aiFeedback.awards, icon: Award, color: "text-amber-200", card: "border-amber-200/15 bg-amber-300/5" },
                    { title: "매운맛 불명예 시상식", items: aiFeedback.roasts, icon: Flame, color: "text-orange-300", card: "border-orange-300/20 bg-orange-400/5" },
                  ].map(({ title, items, icon: Icon, color, card }) => items?.length ? (
                    <section key={title} className="col-span-12 min-w-0 border-t border-white/10 pt-5" aria-label={title}>
                      <h5 className={`flex items-center gap-2 text-sm font-bold ${color}`}>
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {title}
                      </h5>
                      <ul className={`mt-3 grid grid-cols-1 gap-3 ${items.length > 1 ? "md:grid-cols-2" : ""}`}>
                        {items.map(award => (
                          <li key={award.name} className={`min-w-0 rounded-xl border p-4 ${card}`}>
                            <p className={`text-xs font-bold ${color}`}>{award.title}</p>
                            <p className="mt-1 text-sm font-bold text-zinc-50 [overflow-wrap:anywhere]">{award.name}</p>
                            <p className="mt-1 text-xs leading-relaxed text-zinc-300">{award.stat}</p>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null)}
                </div>
                
                {/* 브랜딩 워터마크 추가 */}
                <div className="text-center text-[11px] font-black tracking-wide text-purple-400/35 border-t border-purple-500/10 pt-4 mt-2">
                  BGMS AI {teamLabel} 분석 보고서
                </div>
              </div>

              {/* 공유 버튼 그룹 */}
              <div className="rounded-2xl border border-purple-500/10 bg-purple-950/[0.03] p-5 backdrop-blur-xl">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <div className="text-sm font-black text-zinc-200">분석결과 공유하기</div>
                    <div className="text-xs text-zinc-500 mt-1">{teamLabel} 보고서를 링크로 공유하거나, 이미지로 캡처하여 소장할 수 있습니다.</div>
                  </div>
                  {shareMessage && shareTarget === "report" && (
                    <div className="text-xs font-bold text-emerald-400 animate-pulse">{shareMessage}</div>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <button
                    onClick={handleShareLink}
                    disabled={shareBusy !== null}
                    className="h-10 rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 transition-all font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Share2 size={14} />
                    {shareBusy === "share" ? "공유 중..." : "링크 공유"}
                  </button>
                  <button
                    onClick={handleCopyLink}
                    disabled={shareBusy !== null}
                    className="h-10 rounded-xl border border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:bg-zinc-800 transition-all font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Copy size={14} />
                    {shareBusy === "copy" ? "복사 중..." : "링크 복사"}
                  </button>
                  <button
                    onClick={() => handleShareImage("report")}
                    disabled={shareBusy !== null}
                    className="h-10 rounded-xl border border-rose-500/20 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 transition-all font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Camera size={14} />
                    {shareBusy === "image" && shareTarget === "report" ? "생성 중..." : "이미지 공유"}
                  </button>
                  <button
                    onClick={() => handleDownloadImage("report")}
                    disabled={shareBusy !== null}
                    className="h-10 rounded-xl border border-amber-500/20 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 transition-all font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Download size={14} />
                    {shareBusy === "download" && shareTarget === "report" ? "저장 중..." : "이미지 저장"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2D Map Trajectory Section (V3.2) */}
      {analysisData && analysisData.matchesSummary && analysisData.matchesSummary.length > 0 && (
        <div id="squad-2d-map-feedback" className="scroll-mt-24 rounded-xl border border-zinc-800/60 bg-zinc-900/10 p-5 space-y-4">
          <button
            onClick={() => setShowMap(!showMap)}
            className="w-full flex items-center justify-between text-left cursor-pointer group focus:outline-none"
          >
            <div>
              <h4 className="font-bold text-zinc-200 group-hover:text-purple-400 transition-colors flex items-center gap-2 text-sm sm:text-base">
                <InlineIconLabel icon="map" iconSize={16}>교전 동선 2D 맵 피드백</InlineIconLabel>
              </h4>
              <p className="text-xs text-zinc-400 mt-0.5">아군 최초 기절 당시의 대열 배치를 2D 지도로 분석합니다.</p>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-zinc-850 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-400 font-semibold group-hover:border-purple-500 group-hover:text-purple-400 transition-all shrink-0">
              {showMap ? "지도 접기" : "지도 펼치기"}
              {showMap ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </div>
          </button>

          {/* Collapsible Content */}
          {showMap && (
            <div className="space-y-4 pt-4 border-t border-zinc-800/40">
              {/* Match Selector Chips (Scrollable on Mobile) */}
              <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-none whitespace-nowrap -mx-4 px-4 sm:mx-0 sm:px-0">
                {analysisData.matchesSummary.map((m) => (
                  <button
                    key={m.matchId}
                    onClick={() => setSelectedMapMatchId(m.matchId)}
                    className={`inline-block rounded-full px-4 py-1.5 text-xs font-bold transition-all border cursor-pointer ${
                      selectedMapMatchId === m.matchId
                        ? "bg-purple-600 border-purple-500 text-white shadow-md shadow-purple-500/10"
                        : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {m.mapDisplayName} ({m.winPlace}등)
                  </button>
                ))}
              </div>

              {/* 2D Map Component */}
              {selectedMapMatchId && (
                <Squad2DMap
                  key={`${selectedMapMatchId}-${selectedFocusTimeMs ?? "default"}`}
                  matchId={selectedMapMatchId}
                  nickname={nickname}
                  platform={platform}
                  mapName={analysisData.matchesSummary.find((m) => m.matchId === selectedMapMatchId)?.mapName || "Baltic_Main"}
                  focusTimeMs={selectedFocusTimeMs}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
