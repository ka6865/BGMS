"use client";

import { Fragment } from "react";
import { useEffect, useRef } from "react";
import { ResponsiveAdSlot } from "@/components/ads/ResponsiveAdSlot";
import { MatchCard } from "@/components/stat/MatchCard";
import { buildRepeatKillerOrdinals } from "@/lib/stats/repeatKillerDeaths";
import {
  getStatsFeedSlots,
  statsAdPlacements,
  type AdViewportClass,
  type StatsAdRegistry,
} from "@/lib/ads/statsAdPlacements";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import { normalizeMatchId } from "@/lib/pubg-analysis/recentMatchSelection";
import { normalizeRecentMatchIds } from "@/lib/pubg/recentMatches";
import { filterRenderableMatches } from "@/lib/stats/statsPageModel";
import type {
  StatsMatchFilter,
  StatsMatchModeMeta,
  StatsHistoryStatus,
  StatsPartialReason,
  StatsPlatform,
} from "@/types/stats-page";

export interface MatchFeedProps {
  matchIds: readonly string[];
  summaries: Record<string, MatchSummaryData>;
  missingMatchIds: ReadonlySet<string>;
  matchModeMeta: Record<string, StatsMatchModeMeta>;
  summaryStatus: "idle" | "loading" | "ready" | "error";
  collectionProgress?: { loaded: number; total: number };
  filter: StatsMatchFilter;
  viewportClass: AdViewportClass;
  nickname: string;
  platform: StatsPlatform;
  placements?: StatsAdRegistry;
  onFilterChange(value: StatsMatchFilter): void;
  onRetrySummaries(): void;
  onNicknameClick(name: string): void;
  onModeDetected(matchId: string, gameMode: string, matchType?: string, mapName?: string): void;
  onFailure?(reason: Extract<StatsPartialReason, "detail_failed" | "analysis_failed">, sourceId: string): void;
  onRecovery?(reason: Extract<StatsPartialReason, "detail_failed" | "analysis_failed">, sourceId: string): void;
  historyStatus?: StatsHistoryStatus;
  historyPage?: number;
  historyTotalPages?: number;
  historyTotalCount?: number;
  onPageChange?(page: number): void;
  onRetryHistory?(): void;
}

const FILTERS: readonly { value: StatsMatchFilter; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "normal", label: "일반전" },
  { value: "ranked", label: "경쟁전" },
  { value: "casual", label: "캐주얼" },
  { value: "arcade", label: "아케이드" },
  { value: "tdm", label: "TDM" },
];

const FILTER_LABELS: Record<StatsMatchFilter, string> = Object.fromEntries(
  FILTERS.map((item) => [item.value, item.label]),
) as Record<StatsMatchFilter, string>;

const EMPTY_MESSAGES: Record<StatsMatchFilter, string> = {
  all: "BGMS에 저장된 매치 기록이 없습니다.",
  normal: "BGMS에 저장된 일반전 기록이 없습니다.",
  ranked: "BGMS에 저장된 경쟁전(랭크전) 기록이 없습니다.",
  casual: "BGMS에 저장된 캐주얼 모드 기록이 없습니다.",
  arcade: "BGMS에 저장된 아케이드 기록이 없습니다.",
  tdm: "BGMS에 저장된 팀 데스매치(TDM) 기록이 없습니다.",
};

function overlayModeMeta(summary: MatchSummaryData, meta?: StatsMatchModeMeta): MatchSummaryData {
  if (!meta) return summary;
  return {
    ...summary,
    gameMode: meta.gameMode ?? summary.gameMode,
    matchType: meta.matchType ?? summary.matchType,
    mapName: meta.mapName ?? summary.mapName,
  };
}

function normalizeSummaryMap(summaries: Record<string, MatchSummaryData>): Record<string, MatchSummaryData> {
  const normalized: Record<string, MatchSummaryData> = {};
  for (const [rawId, summary] of Object.entries(summaries)) {
    if (!summary || typeof summary !== "object") continue;
    const matchId = normalizeMatchId(rawId) ?? normalizeMatchId(summary.matchId);
    if (!matchId || Object.prototype.hasOwnProperty.call(normalized, matchId)) continue;
    normalized[matchId] = { ...summary, matchId };
  }
  return normalized;
}

function normalizeModeMetaMap(matchModeMeta: Record<string, StatsMatchModeMeta>): Record<string, StatsMatchModeMeta> {
  const normalized: Record<string, StatsMatchModeMeta> = {};
  for (const [rawId, meta] of Object.entries(matchModeMeta)) {
    const matchId = normalizeMatchId(rawId);
    if (matchId && !Object.prototype.hasOwnProperty.call(normalized, matchId)) normalized[matchId] = meta;
  }
  return normalized;
}

type PaginationItem = number | "ellipsis";

export function getStatsHistoryPaginationItems(totalPages: number, currentPage: number): PaginationItem[] {
  if (totalPages <= 0) return [];
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);

  const selected = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
  const pages = [...selected]
    .filter((page) => page >= 1 && page <= totalPages)
    .sort((left, right) => left - right);
  const items: PaginationItem[] = [];
  for (const page of pages) {
    if (items.length > 0 && page - Number(items[items.length - 1]) > 1) items.push("ellipsis");
    items.push(page);
  }
  return items;
}

export function MatchFeed({
  matchIds,
  summaries,
  missingMatchIds,
  matchModeMeta,
  summaryStatus,
  collectionProgress,
  filter,
  viewportClass,
  nickname,
  platform,
  placements = statsAdPlacements,
  onFilterChange,
  onRetrySummaries,
  onNicknameClick,
  onModeDetected,
  onFailure,
  onRecovery,
  historyStatus = "idle",
  historyPage = 1,
  historyTotalPages = 0,
  historyTotalCount,
  onPageChange,
  onRetryHistory,
}: MatchFeedProps) {
  const feedRef = useRef<HTMLElement>(null);
  const previousHistoryPageRef = useRef(historyPage);
  const canonicalMatchIds = normalizeRecentMatchIds(matchIds);
  const storedMatchCount = historyTotalCount ?? canonicalMatchIds.length;
  const canonicalMissingMatchIds = new Set(normalizeRecentMatchIds([...missingMatchIds]));
  const unfinishedCount = collectionProgress
    ? Math.max(0, collectionProgress.total - collectionProgress.loaded)
    : canonicalMissingMatchIds.size;
  const canonicalSummaries = normalizeSummaryMap(summaries);
  const canonicalMatchModeMeta = normalizeModeMetaMap(matchModeMeta);
  const availableMatches = canonicalMatchIds.flatMap((matchId) => {
    if (canonicalMissingMatchIds.has(matchId)) return [];
    const value = canonicalSummaries[matchId];
    return value ? [overlayModeMeta(value, canonicalMatchModeMeta[matchId])] : [];
  });
  const renderableMatches = filterRenderableMatches(availableMatches, new Set<string>(), filter);
  const repeatKillerOrdinals = buildRepeatKillerOrdinals(availableMatches);
  const slots = getStatsFeedSlots({
    placements,
    viewportClass,
    renderableMatchCount: renderableMatches.length,
  });
  const emptyMessage = historyTotalPages > 0
    ? `현재 페이지에 ${FILTER_LABELS[filter]} 기록이 없습니다. 다른 페이지도 확인해 보세요.`
    : EMPTY_MESSAGES[filter];

  useEffect(() => {
    if (previousHistoryPageRef.current === historyPage) return;
    previousHistoryPageRef.current = historyPage;
    feedRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [historyPage]);

  return (
    <section ref={feedRef} aria-label="최근 매치" className="min-w-0">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-lg font-black text-white">매치 기록 <span className="text-xs text-white/65">(저장된 전적 {storedMatchCount}경기{historyTotalPages > 1 ? ` · ${historyPage}/${historyTotalPages}페이지` : ""})</span></h3>
        <div role="group" aria-label="매치 유형 필터" className="flex flex-wrap gap-1 rounded-xl bg-white/5 p-1">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={filter === item.value}
              onClick={() => onFilterChange(item.value)}
              className={`min-h-11 whitespace-nowrap rounded-lg px-3 text-xs font-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300 ${filter === item.value ? "bg-indigo-600 text-white" : "text-white/75"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {summaryStatus === "loading" && (
        <p role="status" className="mb-3 text-xs leading-5 text-white/75">{collectionProgress?.total
          ? `전체 ${collectionProgress.total}경기 중 ${collectionProgress.loaded}경기 불러오는 중입니다.`
          : "전적을 수집하는 중입니다."}</p>
      )}

      {(summaryStatus === "error" || (summaryStatus === "ready" && unfinishedCount > 0)) && (
        <div role="alert" className="mb-3 flex flex-col gap-3 rounded-xl sm:flex-row sm:items-center sm:justify-between border border-red-500/20 bg-red-500/10 p-3">
          <span className="text-sm font-bold text-red-200">{unfinishedCount > 0
            ? `${unfinishedCount}경기를 불러오지 못했습니다. 다시 시도해 주세요.`
            : "최근 매치 요약을 불러오지 못했습니다."}</span>
          <button type="button" onClick={onRetrySummaries} className="min-h-11 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-black text-red-100">
            매치 요약 다시 시도
          </button>
        </div>
      )}

      {(summaryStatus === "loading" || historyStatus === "loading") && renderableMatches.length === 0 ? (
        <div role="status" aria-label="최근 매치 요약 로딩" className="space-y-2">
          {Array.from({ length: Math.min(3, canonicalMatchIds.length || 3) }, (_, index) => (
            <div key={index} data-match-skeleton className="h-24 animate-pulse rounded-2xl border border-white/10 bg-white/5" />
          ))}
        </div>
      ) : renderableMatches.length > 0 ? (
        <div className="space-y-2">
          {renderableMatches.map((summary, index) => {
            const sourceId = `match:${summary.matchId}`;
            const afterMatchCount = index + 1;
            const afterSlots = slots.filter((slot) => slot.afterMatchCount === afterMatchCount);
            return (
              <Fragment key={`${platform}:${nickname.trim().toLowerCase()}:${summary.matchId}`}>
                <div data-feed-sequence={summary.matchId}>
                  <MatchCard
                    matchId={summary.matchId}
                    nickname={nickname}
                    platform={platform}
                    isMobile={viewportClass === "mobile"}
                    initialMatchData={summary}
                    repeatKillerOrdinal={repeatKillerOrdinals.get(summary.matchId)}
                    onNicknameClick={onNicknameClick}
                    onModeDetected={onModeDetected}
                    onFailure={(reason) => onFailure?.(reason, sourceId)}
                    onRecovery={(reason) => onRecovery?.(reason, sourceId)}
                  />
                </div>
                {afterSlots.map((slot) => (
                  <div
                    key={slot.placement}
                    className={`stats-feed-ad-sequence stats-ad-slot--${slot.reservationVisibility}`}
                    data-feed-sequence={`ad-${slot.placement}`}
                    data-feed-ad-after={slot.afterMatchCount}
                    data-feed-ad-visibility={slot.reservationVisibility}
                  >
                    <ResponsiveAdSlot
                      placement={slot.placement}
                      viewportClass={viewportClass}
                      renderableMatchCount={renderableMatches.length}
                    />
                  </div>
                ))}
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/5 bg-white/3 p-10 text-center text-xs font-bold text-white/70">
          {emptyMessage}
        </div>
      )}

      {historyStatus === "loading" && (
        <div role="status" aria-label="전적 페이지 로딩" className="mt-4 text-center text-xs font-bold text-white/70">
          {historyTotalPages > 0 ? "페이지 불러오는 중..." : "전적 페이지 정보 불러오는 중..."}
        </div>
      )}

      {historyStatus === "error" && onRetryHistory && (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-center gap-3 rounded-xl border border-red-500/20 bg-red-500/10 p-3">
          <span className="text-xs font-bold text-red-200">저장된 전적 페이지를 불러오지 못했습니다.</span>
          <button type="button" onClick={onRetryHistory} className="min-h-11 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-black text-red-100">
            다시 시도
          </button>
        </div>
      )}

      {onPageChange && historyTotalPages > 1 && (
        <nav aria-label="전적 페이지 이동" className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
          <button
            type="button"
            aria-label="이전 전적 페이지"
            onClick={() => onPageChange(historyPage - 1)}
            disabled={historyStatus === "loading" || historyPage <= 1}
            className="min-h-11 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-black text-white/65 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
          >
            ‹ 이전
          </button>
          <div className="flex items-center gap-1" role="group" aria-label="전적 페이지 목록">
            {getStatsHistoryPaginationItems(historyTotalPages, historyPage).map((item, index) => item === "ellipsis" ? (
              <span key={`ellipsis-${index}`} aria-hidden="true" className="px-1 text-xs font-black text-white/35">…</span>
            ) : (
              <button
                key={item}
                type="button"
                aria-label={`전적 ${item}페이지`}
                aria-current={item === historyPage ? "page" : undefined}
                onClick={() => onPageChange(item)}
                disabled={historyStatus === "loading"}
                className={`min-h-11 min-w-11 rounded-lg px-3 text-xs font-black transition-colors disabled:cursor-wait disabled:opacity-50 ${
                  item === historyPage ? "bg-indigo-600 text-white" : "border border-white/10 bg-white/5 text-white/60 hover:bg-white/10 hover:text-white"
                }`}
              >
                {item}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label="다음 전적 페이지"
            onClick={() => onPageChange(historyPage + 1)}
            disabled={historyStatus === "loading" || historyPage >= historyTotalPages}
            className="min-h-11 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-black text-white/65 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
          >
            다음 ›
          </button>
        </nav>
      )}
    </section>
  );
}
