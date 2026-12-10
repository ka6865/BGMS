"use client";

import { getObservedBasicMatchStat, getObservedMovementStat } from "@/lib/pubg-analysis/matchSummary";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import { isArcadeBasicOnlyMode } from "@/lib/pubg/arcadeMatchMode";
import { classifyMatchMode } from "@/lib/stats/statsPageModel";
import { getMapDisplayName } from "@/lib/stats/mapDisplayName";
import { estimateUserTier } from "@/lib/pubg-analysis/benchmarkScore";
import { MatchPerformancePanel } from "@/components/stat/matches/MatchPerformancePanel";
import { getWeaponDisplayName } from "@/lib/pubg-analysis/constants";
import { DEATH_TYPE_LABELS, formatMatchClock } from "@/lib/pubg-analysis/matchReportView";

export interface CompactMatchRowProps {
  summary: MatchSummaryData;
  isExpanded: boolean;
  isMobile: boolean;
  onToggle(): void;
  repeatKillerOrdinal?: number;
  onNicknameClick?(nickname: string): void;
}

interface TierPopoverLayout {
  placement: "top" | "bottom";
  maxHeight: number;
}

const MODE_LABELS = {
  ranked: "경쟁전",
  normal: "일반전",
  casual: "캐주얼",
  tdm: "팀 데스매치",
  demolition: "폭파모드",
  ibr: "인텐스 배틀로얄",
  arcade: "아케이드",
  unknown: "확인 중",
  unavailable: "확인 불가",
} as const;

// 치킨은 금색(#2a2414), 상위권은 남색(#18202e), 데스매치 승리는 장미색 불투명 배경으로 표시한다.
// 불투명 값을 써야 행 안의 white/50 이상 작은 글자가 4.5:1 대비를 유지한다(치킨 4.95:1, 상위권 5.09:1).
export function getMatchRowStatus(summary: MatchSummaryData): { label: string; border: string; background: string } {
  const mode = classifyMatchMode(summary);
  if (mode === "tdm" || mode === "demolition") {
    return summary.stats.winPlace === 1
      ? { label: "승리", border: "border-l-rose-400", background: "bg-[#241b1d]" }
      : { label: "패배", border: "border-l-red-400", background: "bg-[#161616]" };
  }
  if (summary.stats.winPlace === 1) return { label: "승리", border: "border-l-amber-400", background: "bg-[#2a2414]" };
  // 기본 전적에서 순위가 null이면 null <= 10이 참이 되므로 관측된 순위만 상위권으로 본다.
  const winPlace = summary.stats.winPlace;
  if (typeof winPlace === "number" && winPlace >= 1 && winPlace <= 10) return { label: "상위권", border: "border-l-blue-400", background: "bg-[#18202e]" };
  if (summary.stats.kills === 0 && summary.stats.damageDealt < 100) {
    return { label: "저성과", border: "border-l-red-400", background: "bg-[#161616]" };
  }
  return { label: "일반", border: "border-l-white/20", background: "bg-[#161616]" };
}

function formatRelativeTime(dateString?: string): string {
  if (!dateString) return "";
  const time = Date.parse(dateString);
  if (!Number.isFinite(time)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (diffSec < 60) return "방금 전";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}일 전`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}달 전`;
  return `${Math.floor(diffMonth / 12)}년 전`;
}

function formatMode(gameMode: string) {
  const mode = gameMode.toLowerCase();
  const perspective = mode.includes("fpp") ? "1인칭" : "3인칭";
  const party = mode.includes("solo") ? "솔로" : mode.includes("duo") ? "듀오" : "스쿼드";
  return `${perspective} ${party}`;
}

export function CompactMatchRow({ summary, isExpanded, isMobile, onToggle, repeatKillerOrdinal, onNicknameClick }: CompactMatchRowProps) {
  const mode = classifyMatchMode(summary);
  const basicArcade = isArcadeBasicOnlyMode(mode);
  const usesWinLoss = mode === "tdm" || mode === "demolition";
  const knocks = getObservedBasicMatchStat(summary, "DBNOs");
  const survivalSeconds = getObservedBasicMatchStat(summary, "timeSurvived");
  const survivalMinutes = survivalSeconds === null ? null : Math.floor(survivalSeconds / 60);
  const travelDistance = getObservedMovementStat(summary, "travelDistance");
  const longestKill = getObservedMovementStat(summary, "longestKill");
  const teammates = summary.teammateNames ?? [];
  const death = summary.death;
  const deathWeapon = death?.weapon ? `, ${getWeaponDisplayName(death.weapon)}` : "";
  const status = getMatchRowStatus(summary);
  const tier = !basicArcade && summary.benchmark ? estimateUserTier(summary.benchmark.score) : null;
  const performanceLabel = ({ pending: "성과 계산 대기", running: "성과 계산 중", retry: "성과 재시도 대기", unavailable: "성과 계산 불가", excluded: "성과 산정 제외", done: "성과 불러오는 중" } as const)[summary.performanceState ?? "done"];
  const total = summary.totalTeams || summary.totalPlayers || 0;
  const matchDate = (summary as any).playedAt || summary.createdAt || summary.matchInfo?.date || "";
  const playedAtAgo = formatRelativeTime(matchDate);
  const tierRef = useRef<HTMLDivElement>(null);
  const [showTierPopover, setShowTierPopover] = useState(false);
  const [tierPopoverPinned, setTierPopoverPinned] = useState(false);
  const [showTierDetails, setShowTierDetails] = useState(false);
  const [popoverLayout, setPopoverLayout] = useState<TierPopoverLayout>({
    placement: "top",
    maxHeight: 504,
  });
  const tierPopoverId = `match-tier-popover-${summary.matchId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  const closeTierPopover = useCallback(() => {
    setShowTierPopover(false);
    setTierPopoverPinned(false);
    setShowTierDetails(false);
  }, []);

  const updatePopoverLayout = useCallback(() => {
    if (isMobile || !tierRef.current) return;

    const rect = tierRef.current.getBoundingClientRect();
    const gap = 12;
    const viewportPadding = 16;
    const preferredMaxHeight = Math.min(504, Math.max(240, window.innerHeight - viewportPadding * 2));
    const spaceAbove = Math.max(0, rect.top - gap - viewportPadding);
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - gap - viewportPadding);
    const placement = spaceAbove >= preferredMaxHeight || spaceAbove >= spaceBelow ? "top" : "bottom";
    const availableSpace = placement === "top" ? spaceAbove : spaceBelow;

    setPopoverLayout({
      placement,
      maxHeight: Math.max(220, Math.min(preferredMaxHeight, availableSpace)),
    });
  }, [isMobile]);

  useEffect(() => {
    if (!showTierPopover) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!tierRef.current?.contains(event.target as Node)) closeTierPopover();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeTierPopover();
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeTierPopover, showTierPopover]);

  useEffect(() => {
    if (!showTierPopover || !isMobile) return;

    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverscroll = document.body.style.overscrollBehavior;
    const previousHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    document.documentElement.style.overscrollBehavior = "none";

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overscrollBehavior = previousBodyOverscroll;
      document.documentElement.style.overscrollBehavior = previousHtmlOverscroll;
    };
  }, [isMobile, showTierPopover]);

  useEffect(() => {
    if (!showTierPopover || isMobile) return;

    updatePopoverLayout();
    window.addEventListener("resize", updatePopoverLayout);
    window.addEventListener("scroll", updatePopoverLayout, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", updatePopoverLayout);
      window.removeEventListener("scroll", updatePopoverLayout, true);
    };
  }, [isMobile, showTierPopover, updatePopoverLayout]);

  const openTierPopover = () => {
    updatePopoverLayout();
    setShowTierPopover(true);
  };

  return (
    <article
      className={`relative border border-white/10 border-l-4 ${status.background} ${status.border} ${
        isExpanded ? "rounded-t-2xl rounded-b-none border-b-0" : "rounded-2xl"
      } ${showTierPopover ? "z-[1200] overflow-visible" : "overflow-hidden"}`}
      data-compact-match-id={summary.matchId}
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-label={isExpanded ? "매치 상세 접기" : "매치 상세 펼치기"}
        onClick={onToggle}
        className="absolute inset-0 z-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
      />

      <div className="pointer-events-none relative z-10 flex min-h-11 w-full items-center gap-3 p-3 text-left md:gap-4 md:p-4">
        <div className="flex h-12 min-w-[3.5rem] shrink-0 flex-col items-center justify-center rounded-lg border border-white/5 bg-white/5 px-2.5">
          <span className="text-xs font-black text-white/75">{usesWinLoss ? "결과" : "순위"}</span>
          <strong className="my-0.5 text-base font-black leading-none text-white md:text-lg">
            {usesWinLoss ? status.label : `#${summary.stats.winPlace}`}
          </strong>
          {!usesWinLoss && total > 0 && <span className="text-xs text-white/70">/ {total}</span>}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <strong className="truncate text-sm text-white md:text-base">
              {getMapDisplayName(summary.mapName) ?? "맵 정보 없음"}
            </strong>
            <span className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-black ${
              mode === "unknown" || mode === "unavailable"
                ? "border-sky-500/30 bg-sky-500/15 text-sky-200"
                : mode === "casual"
                ? "border-purple-500/30 bg-purple-500/15 text-purple-300"
                : mode === "ranked"
                ? "border-amber-500/30 bg-amber-500/15 text-amber-300"
                : "border-white/10 bg-white/5 text-white/60"
            }`}>
              {MODE_LABELS[mode]}
            </span>
            {mode === "demolition" ? (
              <span className="whitespace-nowrap text-xs font-bold text-white/70">5대5 1인칭</span>
            ) : !basicArcade && (
              <span className="hidden text-xs font-bold text-white/70 sm:inline">{formatMode(summary.gameMode || "")}</span>
            )}
            {playedAtAgo && (
              <time
                dateTime={matchDate}
                className="whitespace-nowrap text-xs font-bold text-white/70"
              >
                · {playedAtAgo}
              </time>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-bold leading-5 text-white/75 md:gap-x-3">
            <span><strong className="text-white">{summary.stats.kills}</strong> 킬</span>
            <span><strong className="text-white">{Math.floor(summary.stats.damageDealt || 0)}</strong> 피해</span>
            <span aria-label={knocks === null ? "기절 정보 없음" : `기절 ${knocks}회`}><strong className="text-white">{knocks ?? "—"}</strong> 기절</span>
            <span aria-label={survivalMinutes === null ? "생존 시간 정보 없음" : `생존 시간 ${survivalMinutes}분`}><strong className="text-white">{survivalMinutes ?? "—"}</strong>{survivalMinutes === null ? " 생존" : "분 생존"}</span>
            {/* 이동 거리·최장 킬은 저장된 경기에서만 표시한다. 좁은 화면은 행 높이를 지키려고 최장 킬을 생략한다. */}
            {travelDistance !== null && (
              <span aria-label={`이동 거리 ${(travelDistance / 1000).toFixed(1)}킬로미터`}><strong className="text-white">{(travelDistance / 1000).toFixed(1)}</strong>km 이동</span>
            )}
            {longestKill !== null && longestKill > 0 && (
              <span className="hidden sm:inline" aria-label={`최장 킬 거리 ${longestKill}미터`}><strong className="text-white">{longestKill}</strong>m 최장 킬</span>
            )}
          </div>
          {death && (
            // 휴대폰에서는 행이 무거워지므로 숨기고, 펼친 경기의 사망 요약으로 보여 준다.
            <p className="mt-1 hidden break-keep text-xs font-normal leading-5 text-white/60 [overflow-wrap:anywhere] sm:block" data-testid="match-row-death">
              <span className="text-red-300">사망 {formatMatchClock(death.timeMs)}</span>
              {` · ${DEATH_TYPE_LABELS[death.type]}`}
              {death.killer && (
                <>
                  {" · "}
                  {/* 봇은 검색할 전적이 없으므로 사람 상대만 링크로 연다. */}
                  {onNicknameClick && !death.killerIsBot ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onNicknameClick(death.killer!);
                      }}
                      aria-label={`${death.killer} 전적 보기`}
                      className="pointer-events-auto relative z-10 font-semibold text-white/85 underline decoration-white/30 underline-offset-2 hover:decoration-white focus-visible:outline-2 focus-visible:outline-indigo-400"
                    >
                      {death.killer}
                    </button>
                  ) : (
                    <span className="font-semibold text-white/85">{death.killer}{death.killerIsBot ? " (봇)" : ""}</span>
                  )}
                  {deathWeapon}
                  {repeatKillerOrdinal && (
                    <span
                      className="ml-1.5 whitespace-nowrap rounded bg-red-500/15 px-1.5 py-0.5 text-red-200"
                      data-testid="match-row-repeat-killer"
                      title={`최근 경기 목록에서 이 상대에게 ${repeatKillerOrdinal}번째 사망`}
                    >
                      이 상대에게 {repeatKillerOrdinal}번째
                    </span>
                  )}
                </>
              )}
            </p>
          )}
          {teammates.length > 0 && (
            <p className="mt-1 truncate text-xs font-bold text-white/70 md:hidden" data-testid="match-row-teammates-inline">
              팀원 {teammates.join(" · ")}
            </p>
          )}
          {(knocks === null || survivalMinutes === null) && (
            <p className="mt-1 text-xs leading-relaxed text-white/70">일부 기본 기록이 저장되지 않은 경기입니다.</p>
          )}
        </div>

        {teammates.length > 0 && (
          <ul className="hidden w-36 shrink-0 flex-col gap-0.5 self-center md:flex" aria-label="함께한 팀원" data-testid="match-row-teammates">
            {teammates.map((name) => (
              <li key={name} className="truncate text-xs font-bold text-white/75">{name}</li>
            ))}
          </ul>
        )}

        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-xs font-black text-white/75">{status.label}</span>
          {tier ? (
            <div
              ref={tierRef}
              className="pointer-events-auto relative"
              onMouseEnter={() => {
                if (!isMobile) openTierPopover();
              }}
              onMouseLeave={() => {
                if (!isMobile && !tierPopoverPinned) closeTierPopover();
              }}
              onFocus={() => {
                if (!isMobile) openTierPopover();
              }}
              onBlur={(event) => {
                if (!isMobile && !tierPopoverPinned && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  closeTierPopover();
                }
              }}
            >
              <button
                type="button"
                aria-expanded={showTierPopover}
                aria-controls={tierPopoverId}
                aria-haspopup="dialog"
                aria-label={`${tier} 티어 근거 ${showTierPopover ? "닫기" : "보기"}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isMobile) {
                    if (showTierPopover) closeTierPopover();
                    else setShowTierPopover(true);
                  } else {
                    if (showTierPopover && tierPopoverPinned) {
                      closeTierPopover();
                    } else {
                      setTierPopoverPinned(true);
                      openTierPopover();
                    }
                  }
                }}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-indigo-500/15 px-2 text-xs font-black text-indigo-300 transition-colors hover:bg-indigo-500/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 md:min-h-8 md:min-w-0"
              >
                {tier}
              </button>

              {showTierPopover && (
                <div
                  id={tierPopoverId}
                  role="dialog"
                  aria-label="티어 근거"
                  data-testid="match-tier-tooltip"
                  onClick={(event) => event.stopPropagation()}
                  style={!isMobile ? { maxHeight: `${popoverLayout.maxHeight}px` } : undefined}
                  className={`${isMobile
                    ? "fixed inset-x-4 bottom-20 max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain"
                    : `absolute right-0 w-[24rem] overflow-y-auto overscroll-contain ${popoverLayout.placement === "top" ? "bottom-full mb-3" : "top-full mt-3"}`
                  } z-[1100] rounded-[1.5rem] border border-white/20 bg-[#0a0a0a] p-2 shadow-[0_20px_50px_rgba(0,0,0,0.9)]`}
                >
                  {isMobile && (
                    <div className="mb-2 flex items-center justify-between px-2 pt-1">
                      <span className="text-xs font-black text-indigo-300">티어 근거</span>
                      <button
                        type="button"
                        aria-label="티어 근거 닫기"
                        onClick={closeTierPopover}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-white/60 active:bg-white/10"
                      >
                        <X size={18} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  {summary.performanceOnly ? (
                    <div className="space-y-2 p-4 text-sm text-white/70">
                      <p className="font-bold text-indigo-300">BGMS 성과 {summary.benchmark!.score.toFixed(1)}점 · {tier}</p>
                      <p>서버에서 계산한 경기 성과입니다. 세부 근거는 경기 상세를 열어 확인할 수 있습니다.</p>
                    </div>
                  ) : <MatchPerformancePanel
                    matchData={summary}
                    isMobile={isMobile}
                    showTierDetails={showTierDetails}
                    onToggleTierDetails={() => setShowTierDetails((current) => !current)}
                  />}
                </div>
              )}
            </div>
          ) : !basicArcade && (
            <span
              aria-label={summary.performanceState ? performanceLabel : "티어 미산정"}
              className="whitespace-nowrap text-xs font-bold text-white/70"
            >
              {summary.performanceState ? performanceLabel : "티어 미산정"}
            </span>
          )}
        </div>
        <ChevronDown
          size={20}
          aria-hidden="true"
          className={`shrink-0 text-white/40 transition-transform ${isExpanded ? "rotate-180" : ""}`}
        />
      </div>
    </article>
  );
}
