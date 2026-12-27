import { FightControls, type LoopControls } from "@/components/replay/FightControls";
import { useReplayKeys, REPLAY_SPEEDS } from "@/hooks/useReplayKeys";
import React from "react";
import { Play, Pause, RotateCcw } from "lucide-react";
import { PlayerTrajectory } from "@/types/replay3d";

interface ReplayTimelineProps extends LoopControls {
  currentTimeMs: number;
  setCurrentTimeMs: (t: number) => void;
  maxTimeMs: number;
  isPlaying: boolean;
  setIsPlaying: (p: boolean) => void;
  playbackSpeed: number;
  setPlaybackSpeed: (s: number) => void;
  deathMs?: number;
  fightStarts: number[];
  timelineMarkers: any[];
  players: PlayerTrajectory[];
  formatTime: (ms: number) => string;
}

export default function ReplayTimeline({
  currentTimeMs,
  setCurrentTimeMs,
  maxTimeMs,
  isPlaying,
  setIsPlaying,
  playbackSpeed,
  setPlaybackSpeed,
  loopRange, setLoopRange,
  deathMs,
  fightStarts,
  timelineMarkers,
  players,
  formatTime
}: ReplayTimelineProps) {
  useReplayKeys({ isPlaying, currentTimeMs, maxTimeMs, setIsPlaying, setCurrentTimeMs });
  return (
    <div className="absolute bottom-0 left-0 right-0 bg-[#161b22]/96 backdrop-blur-md border-t border-[#30363d] z-10 select-none pb-[max(0.25rem,env(safe-area-inset-bottom))] md:pb-0 touch-none">
      
      {/* 킬/기절 이벤트 마커가 있는 타임라인 트랙 */}
      <div
        className="relative w-full h-7 bg-[#0d1117] cursor-pointer"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setIsPlaying(false);
          setCurrentTimeMs(((e.clientX - rect.left) / rect.width) * maxTimeMs);
        }}
        onTouchStart={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setIsPlaying(false);
          const touchX = e.touches[0].clientX;
          setCurrentTimeMs(((touchX - rect.left) / rect.width) * maxTimeMs);
        }}
        onTouchMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setIsPlaying(false);
          const touchX = e.touches[0].clientX;
          setCurrentTimeMs(Math.max(0, Math.min(maxTimeMs, ((touchX - rect.left) / rect.width) * maxTimeMs)));
        }}
      >
        {/* 진행 바 */}
        <div
          className="absolute top-0 left-0 h-full bg-[#ff9f0a]/30 pointer-events-none"
          style={{ width: `${maxTimeMs > 0 ? (currentTimeMs / maxTimeMs) * 100 : 0}%` }}
        />
        {/* 현재 위치 커서 */}
        <div
          className="absolute top-0 w-0.5 h-full bg-[#ff9f0a] pointer-events-none z-10"
          style={{ left: `${maxTimeMs > 0 ? (currentTimeMs / maxTimeMs) * 100 : 0}%` }}
        />
        {/* 이벤트 마커 */}
        {timelineMarkers.map((ev, i) => {
          const ratio = maxTimeMs > 0 ? ev.relativeTimeMs / maxTimeMs : 0;
          if (ratio < 0 || ratio > 1) return null;
          const isKill = ev.type === "kill";
          const attackerPlayer = players.find(p => p.name === ev.attackerName || p.name === ev.attacker);
          const markerColor = attackerPlayer ? attackerPlayer.color : (isKill ? "#ef4444" : "#f97316");
          return (
            <div
              key={`marker-${i}`}
              title={`${ev.attackerName || ev.attacker || "?"} → ${ev.victim ?? "?"} (${isKill ? "킬" : "기절"})`}
              onClick={(e) => {
                e.stopPropagation();
                setCurrentTimeMs(ev.relativeTimeMs);
              }}
              className="absolute top-1/2 -translate-y-1/2 cursor-pointer hover:scale-125 transition-transform z-20"
              style={{
                left: `${ratio * 100}%`,
                width: isKill ? "4px" : "3px",
                height: isKill ? "16px" : "10px",
                backgroundColor: markerColor,
                borderRadius: "1px",
                boxShadow: `0 0 4px ${markerColor}`,
              }}
            />
          );
        })}
      </div>

      <FightControls loopRange={loopRange} setLoopRange={setLoopRange} max={maxTimeMs} setSpeed={setPlaybackSpeed} deathMs={deathMs} setPlaying={setIsPlaying} speed={isPlaying ? playbackSpeed : 1} formatTime={formatTime} starts={fightStarts} time={currentTimeMs} seek={setCurrentTimeMs} />
      {/* 컨트롤 바 (모바일 반응형 2-row 최적화) */}
      <div className="px-3 py-1 flex flex-col md:flex-row md:items-center justify-between gap-0 bg-[#161b22]/98 sm:px-4 md:py-2.5 md:gap-3">
        {/* 1. 슬라이더 (모바일에선 1열 풀 배치로 넉넉하게 스크러빙) */}
        <div className="w-full md:flex-1 order-1 md:order-2 min-w-0 px-1 md:px-4">
          <input
            data-replay-time="" aria-label="재생 위치" aria-valuetext={formatTime(currentTimeMs)}
            onPointerUp={e => e.currentTarget.blur()}
            type="range"
            min={0}
            max={maxTimeMs}
            value={currentTimeMs}
            onChange={(e) => {
              setIsPlaying(false);
              setCurrentTimeMs(Number(e.target.value));
            }}
            className="block w-full accent-[#ff9f0a] h-11 cursor-pointer"
          />
        </div>

        {/* 2. 조작부 그룹 (모바일에선 2열 하단 가로 분배 배치) */}
        <div className="w-full md:w-auto flex items-center justify-between gap-2.5 order-2 md:order-1 shrink-0">
          {/* 재생 버튼 & 리셋 */}
          <div className="flex items-center gap-2">
            <button
              aria-label={isPlaying ? "일시정지" : "재생"}
              onClick={() => {
                if (!isPlaying && currentTimeMs >= maxTimeMs) setCurrentTimeMs(0);
                setIsPlaying(!isPlaying);
              }}
              className="w-11 h-11 flex items-center justify-center bg-[#ff9f0a] hover:bg-[#e08b00] active:scale-95 text-[#0d1117] rounded-full transition-all cursor-pointer shadow-lg"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              aria-label="처음으로"
              onClick={() => {
                setIsPlaying(false);
                setCurrentTimeMs(0);
              }}
              className="w-11 h-11 flex items-center justify-center bg-[#21262d] hover:bg-[#30363d] border border-[#30363d] rounded-full text-[#e6edf3] transition-all cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 시간 표시 */}
          <div className="font-mono text-[11px] sm:text-xs md:text-sm font-bold whitespace-nowrap">
            <span className="text-[#ff9f0a]">{formatTime(currentTimeMs)}</span>
            <span className="text-[#484f58] mx-1">/</span>
            <span className="text-[#8b949e]">{formatTime(maxTimeMs)}</span>
          </div>

          {/* 배속 선택 */}
          <select
            aria-label="재생 배속"
            value={playbackSpeed}
            onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
            className="min-h-11 bg-[#21262d] text-[#ff9f0a] text-[11px] font-bold border border-[#30363d] rounded-lg px-2 py-2 md:py-1.5 outline-none cursor-pointer"
          >
            {REPLAY_SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}x
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}
