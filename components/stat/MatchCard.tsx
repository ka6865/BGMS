"use client";

import { useEffect, useRef, useState } from "react";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import type { MatchData } from "@/types/stat";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { isArcadeBasicOnlyMode } from "@/lib/pubg/arcadeMatchMode";
import { classifyMatchMode } from "@/lib/stats/statsPageModel";
import { CompactMatchRow } from "@/components/stat/matches/CompactMatchRow";
import dynamic from "next/dynamic";

const ExpandedMatchDetails = dynamic(
  () => import("@/components/stat/matches/ExpandedMatchDetails").then((mod) => mod.ExpandedMatchDetails),
  { loading: () => <p role="status" className="min-h-24 p-4 text-sm text-white/60">매치 상세 화면을 준비하고 있습니다.</p> },
);
import type { StatsPlatform } from "@/types/stats-page";

export interface MatchCardProps {
  matchId: string;
  nickname: string;
  platform: StatsPlatform;
  isMobile: boolean;
  index?: number;
  initiallyExpanded?: boolean;
  initialMatchData?: MatchSummaryData;
  /** 목록 안에서 이 경기의 처치자에게 몇 번째로 죽었는지. 2 이상일 때만 있다. */
  repeatKillerOrdinal?: number;
  onNicknameClick?(nickname: string): void;
  onModeDetected?(matchId: string, gameMode: string, matchType?: string, mapName?: string): void;
  onFailure?(reason: "detail_failed" | "analysis_failed"): void;
  onRecovery?(reason: "detail_failed" | "analysis_failed"): void;
}

interface MatchCardExpansionState {
  identity: string;
  isExpanded: boolean;
  hasExpandedOnce: boolean;
}

function matchOwnerIdentity(platform: StatsPlatform, nickname: string, matchId: string) {
  return `${platform}:${normalizeName(nickname)}:${matchId}`;
}

export function MatchCard(props: MatchCardProps) {
  const {
    matchId,
    nickname,
    platform,
    initialMatchData,
    onModeDetected,
  } = props;
  const identity = matchOwnerIdentity(platform, nickname, matchId);
  const [expansion, setExpansion] = useState<MatchCardExpansionState>({
    identity,
    isExpanded: props.initiallyExpanded === true,
    hasExpandedOnce: props.initiallyExpanded === true,
  });
  const [detailData, setDetailData] = useState<MatchData | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const deepLinkHandledRef = useRef(false);
  const isCurrent = expansion.identity === identity;
  const isExpanded = isCurrent && expansion.isExpanded;
  const hasExpandedOnce = isCurrent && expansion.hasExpandedOnce;
  const summaryGameMode = initialMatchData?.gameMode || initialMatchData?.matchInfo?.mode || "";
  const summaryMatchType = initialMatchData?.matchType;
  const summaryMapName = initialMatchData?.mapName;
  const hasInitialSummary = Boolean(initialMatchData);
  const basicArcade = isArcadeBasicOnlyMode(classifyMatchMode({
    gameMode: summaryGameMode,
    matchType: summaryMatchType,
    mapName: summaryMapName,
  }));

  useEffect(() => {
    setDetailData(null);
    deepLinkHandledRef.current = false;
  }, [identity]);

  useEffect(() => {
    if (!initialMatchData || deepLinkHandledRef.current || typeof window === "undefined") return;
    const linkedMatchId = new URLSearchParams(window.location.search).get("matchId");
    if (!linkedMatchId || linkedMatchId !== matchId) return;
    deepLinkHandledRef.current = true;
    setExpansion({ identity, isExpanded: true, hasExpandedOnce: true });
    const frame = window.requestAnimationFrame(() => {
      cardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [identity, initialMatchData, matchId]);

  const displaySummary = initialMatchData && detailData
    ? {
        ...(detailData.analysisAvailability === "basic_only" ? {} : initialMatchData),
        ...detailData,
        stats: detailData.stats,
        isSummary: false,
        performanceOnly: detailData.analysisAvailability === "basic_only" && initialMatchData.performanceOnly === true,
        ...(detailData.analysisAvailability === "basic_only" && initialMatchData.performanceOnly
          ? { benchmark: initialMatchData.benchmark, performanceState: initialMatchData.performanceState }
          : {}),
      } as MatchSummaryData
    : initialMatchData;

  useEffect(() => {
    if (!hasInitialSummary) return;
    onModeDetected?.(matchId, summaryGameMode, summaryMatchType, summaryMapName);
  }, [hasInitialSummary, matchId, onModeDetected, summaryGameMode, summaryMapName, summaryMatchType]);

  const handleToggle = () => {
    setExpansion((current) => current.identity === identity
      ? { ...current, isExpanded: !current.isExpanded, hasExpandedOnce: true }
      : { identity, isExpanded: true, hasExpandedOnce: true });
  };

  const expanded = hasExpandedOnce ? (
    <div
      data-testid="expanded-match-details"
      hidden={!isExpanded}
      aria-hidden={!isExpanded}
    >
      {basicArcade ? (
        <p className="rounded-b-2xl border border-t-0 border-white/10 bg-white/5 p-4 text-sm text-white/70">
          이 아케이드 모드는 기본 전적만 제공됩니다.
        </p>
      ) : (
        <ExpandedMatchDetails
          key={identity}
          matchId={matchId}
          nickname={nickname}
          platform={platform}
          summary={initialMatchData}
          onNicknameClick={props.onNicknameClick}
          repeatKillerOrdinal={props.repeatKillerOrdinal}
          onModeDetected={onModeDetected}
          onDetailReady={setDetailData}
          onFailure={props.onFailure}
          onRecovery={props.onRecovery}
        />
      )}
    </div>
  ) : null;

  if (!initialMatchData) {
    return (
      <div ref={cardRef} className="rounded-2xl border border-white/10 bg-[#161616] p-3">
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "매치 상세 접기" : "매치 상세 불러오기"}
          onClick={handleToggle}
          className="min-h-11 w-full rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-black text-white/60"
        >
          {isExpanded ? "매치 상세 접기" : "매치 상세 불러오기"}
        </button>
        {expanded}
      </div>
    );
  }

  return (
    <div ref={cardRef} className="min-w-0" data-match-card-identity={identity}>
      <CompactMatchRow
        summary={displaySummary!}
        isExpanded={isExpanded}
        isMobile={props.isMobile}
        onToggle={handleToggle}
        repeatKillerOrdinal={props.repeatKillerOrdinal}
        onNicknameClick={props.onNicknameClick}
      />
      {expanded}
    </div>
  );
}
