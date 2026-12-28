import React from "react";
import { Link2, ArrowLeft, Users, PanelLeftOpen, Zap, LocateFixed, X } from "lucide-react";
import { zoneShrinking } from "@/lib/replay/replay3dHelpers";
import { ZoneState } from "@/types/replay3d";

interface ReplayHUDProps {
  currentTimeMs: number;
  maxTimeMs: number;
  aliveCount: number;
  zones: ZoneState[];
  shareStatus?: string;
  onShare?: () => void;
  onMap?: () => void;
  onBack: () => void;
  formatTime: (ms: number) => string;
  // 모바일 사이드바 토글
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  // 카메라가 따라가는 선수. 없으면 기본 선수를 다시 따라가는 버튼을 보인다.
  canFrameCombat: boolean;
  onFrameScene: (combat: boolean) => void;
  followName: string | null;
  onToggleFollow: () => void;
}

export default function ReplayHUD({
  currentTimeMs,
  aliveCount,
  zones,
  onMap, onShare, shareStatus,
  onBack,
  formatTime,
  isSidebarOpen,
  onToggleSidebar,
  canFrameCombat,
  onFrameScene,
  followName,
  onToggleFollow,
}: ReplayHUDProps) {
  return (
    <div className="absolute left-3 top-3 flex flex-col gap-2 z-10 pointer-events-none sm:left-4 sm:top-4 landscape:[@media(max-height:480px)]:grid landscape:[@media(max-height:480px)]:grid-cols-2 landscape:[@media(max-height:480px)]:top-2">
      {/* 뒤로가기 + 모바일 사이드바 토글 (같은 행) */}
      <div className="flex items-center gap-1">
        <button
          aria-label="이전으로" onClick={onBack}
          className="pointer-events-auto min-w-11 min-h-11 flex items-center gap-1.5 px-3 py-1.5 bg-[#161b22]/95 backdrop-blur border border-[#ff9f0a]/30 hover:border-[#ff9f0a] text-[#ff9f0a] hover:bg-[#ff9f0a] hover:text-[#0d1117] rounded-lg font-bold text-xs transition-all cursor-pointer shadow-lg w-fit"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">이전으로</span>
        </button>

        {onMap && <button onClick={onMap} aria-label="이 장면을 2D로 보기"
          className="pointer-events-auto h-11 w-11 rounded-lg border border-[#444] bg-[#161b22] text-xs font-bold text-[#ff9f0a]">2D</button>}
        {onShare && <button type="button" onClick={onShare} aria-label="3D 장면 링크 복사" title="장면 링크 복사"
          className="pointer-events-auto grid h-11 w-11 place-items-center rounded-lg border border-[#444] bg-[#161b22] text-amber-400 text-xs">
          <span role="status" className={shareStatus ? "" : "sr-only"}>{shareStatus && <><span className="sr-only">장면 링크 복사 결과 </span>{shareStatus}</>}</span>
          {!shareStatus && <Link2 size={17} />}
        </button>}
        {/* 모바일 전용 사이드바 토글 버튼 */}
        <button
          aria-expanded={isSidebarOpen} aria-label="선수 패널"
          onClick={onToggleSidebar}
          title={isSidebarOpen ? "패널 닫기" : "패널 열기"}
          className="pointer-events-auto md:hidden flex items-center justify-center w-11 h-11 bg-[#161b22]/95 backdrop-blur border border-[#30363d] hover:border-[#ff9f0a] text-[#8b949e] hover:text-[#ff9f0a] rounded-lg transition-all cursor-pointer shadow-lg"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>
      </div>

      {/* 현재 재생 시간 + 생존자 수 */}
      <div className="bg-[#161b22]/90 backdrop-blur border border-[#30363d] rounded-lg px-2.5 py-2 flex items-center gap-2.5 sm:px-3 sm:gap-3">
        <div className="flex flex-col">
          <span className="text-[11px] font-bold text-[#8b949e] uppercase tracking-widest">경과</span>
          <span className="text-base sm:text-lg font-mono font-bold text-[#ff9f0a] leading-none">{formatTime(currentTimeMs)}</span>
        </div>
        <div className="w-px h-8 bg-[#30363d]" />
        <div className="flex flex-col">
          <span className="text-[11px] font-bold text-[#8b949e] uppercase tracking-widest">생존</span>
          <div className="flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-[#2ea043]" />
            <span className="text-base sm:text-lg font-mono font-bold text-[#2ea043] leading-none">{aliveCount}</span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onToggleFollow}
        title={followName ? "따라가기 해제" : "선수 따라가기"}
        className="pointer-events-auto inline-flex min-h-11 w-fit max-w-[180px] items-center gap-1.5 rounded-lg border border-[#30363d] bg-[#161b22]/90 px-2.5 py-1.5 text-[11px] font-bold text-[#e6edf3] shadow-lg backdrop-blur transition-colors hover:border-[#ff9f0a]"
      >
        <LocateFixed className={`h-3.5 w-3.5 shrink-0 ${followName ? "text-[#ff9f0a]" : "text-[#8b949e]"}`} />
        <span className="truncate">{followName ?? "선수 따라가기"}</span>
        {followName && <X className="h-3 w-3 shrink-0 text-[#8b949e]" />}
      </button>

      <div className="pointer-events-auto flex rounded-lg bg-zinc-900/95 text-xs">
        <button className="min-h-11 px-2" onClick={() => onFrameScene(false)}>시점 초기화</button>
        <button className="min-h-11 px-2 text-amber-400 disabled:text-zinc-400" disabled={!canFrameCombat}
          title="추적 중인 선수 또는 기본 선수의 최근 15초 명중 상대와 함께 보기" onClick={() => onFrameScene(true)}>교전 시점</button>
      </div>

      {/* 자기장 수축 경고 배지 */}
      {zones.length > 0 &&
        (() => {
          const z1 = zones.findLast((z) => z.t <= currentTimeMs);
          const z2 = zones.find((z) => z.t > currentTimeMs);
          const shrinking = zoneShrinking(z1, z2);
          return shrinking ? (
            <div className="inline-flex items-center gap-1 bg-[#ff3300]/20 border border-[#ff3300]/60 text-[#ff6633] px-3 py-1.5 rounded-lg text-[11px] font-bold animate-pulse">
              <Zap className="w-3 h-3" />
              자기장 수축 중
            </div>
          ) : null;
        })()}
    </div>
  );
}
