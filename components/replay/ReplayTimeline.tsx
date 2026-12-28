import React from "react";
import { ChevronDown, ChevronUp, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useReplayScrub } from "@/hooks/useReplayScrub";
import { useReplayKeys, REPLAY_SPEEDS } from "@/hooks/useReplayKeys";
import { FIGHT_LEAD_IN_MS, nextFightSeekMs } from "@/lib/replay/replayEngagements";
import { kinds, type Moment } from "./ReplayMoments";
import { SQUAD_COLORS } from "@/lib/replay/squadColors";
import type { LoopControls } from "./FightControls";
import type { PlayerTrajectory } from "@/types/replay3d";

export interface ReplayTimelineProps extends LoopControls {
  getMomentMs: () => number;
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
  players?: PlayerTrajectory[];
  teamNames?: string[];
  formatTime: (ms: number) => string;
  expanded?: boolean;
  moments?: Moment[];
  onFollow?: (name: string) => void;
  onToggle?: React.MouseEventHandler<HTMLButtonElement>;
}

export default function ReplayTimeline(props: ReplayTimelineProps) {
  const { getMomentMs, currentTimeMs, setCurrentTimeMs, maxTimeMs, isPlaying, setIsPlaying,
    playbackSpeed, setPlaybackSpeed, fightStarts, timelineMarkers, players, teamNames, formatTime, onToggle, expanded } = props;
  const scrub = useReplayScrub(maxTimeMs, setIsPlaying, setCurrentTimeMs);
  const togglePlayback = useReplayKeys(props);
  const percent = maxTimeMs ? currentTimeMs / maxTimeMs * 100 : 0;
  const previous = (ms: number) => fightStarts.findLast(t => t < ms - 500 * (isPlaying ? playbackSpeed : 1) && ms > 500);
  return (
    <div data-replay-panel="" className="shrink-0 border-t border-white/10 bg-[#101318] px-3 pb-[max(.4rem,env(safe-area-inset-bottom))] md:px-6">
      <div {...scrub} className="relative flex h-11 items-center focus-within:ring-2 focus-within:ring-amber-400">
        <input type="range" min={0} max={maxTimeMs} value={currentTimeMs}
          data-replay-time="" aria-label="재생 위치" aria-valuetext={formatTime(currentTimeMs)}
          onPointerUp={e => e.currentTarget.blur()}
          onChange={e => { setIsPlaying(false); setCurrentTimeMs(Number(e.target.value)); }}
          className="absolute inset-0 h-full w-full cursor-pointer touch-none appearance-none opacity-0 [&::-webkit-slider-thumb]:w-px [&::-webkit-slider-thumb]:appearance-none [&::-moz-range-thumb]:w-px" />
        <div className="pointer-events-none h-1 w-full rounded bg-[#414954]">
          <div className="h-full rounded bg-amber-400" style={{ width: percent + "%" }} />
        </div>
        {timelineMarkers.map((ev, i) => {
          const ratio = ev.relativeTimeMs / maxTimeMs;
          if (!(ratio >= 0 && ratio <= 1)) return null;
          const attacker = ev.attackerName || ev.attacker;
          const index = teamNames?.indexOf(attacker) ?? -1;
          const color = players?.find(p => p.name === attacker)?.color ?? (ev.type === "groggy" && ev.isTeamVictim
            ? "#a855f7" : index >= 0 ? SQUAD_COLORS[index % SQUAD_COLORS.length] : ev.type === "kill" ? "#ef4444" : "#f97316");
          return <div key={i} data-combat="" data-event-ms={ev.relativeTimeMs}
            title={`${attacker || "환경"} → ${ev.victim || "대상"} (${ev.type === "kill" ? "킬" : "다운"})`}
            className="absolute z-10 h-4 w-1 cursor-pointer rounded-sm border border-black/50 hover:scale-150"
            style={{ left: `min(${ratio * 100}%, calc(100% - 4px))`, backgroundColor: color }} />;
        })}
        {maxTimeMs > 0 && props.moments?.map(({ relativeTimeMs, kind, who }, i) => {
          const [label, , color] = kinds[kind];
          return <div key={kind + i} data-event-ms={relativeTimeMs} title={label + " · " + who}
            className={`absolute top-1 h-2.5 w-1 cursor-pointer rounded-sm bg-current hover:scale-150 ${color}`}
            style={{ left: `min(${relativeTimeMs / maxTimeMs * 100}%, calc(100% - 4px))` }}/>;
        })}
        <div className="pointer-events-none absolute z-20 size-4 -translate-x-1/2 rounded-full border-2 border-zinc-900 bg-amber-400 ring-2 ring-amber-400/30" style={{ left: percent + "%" }} />
      </div>
      <div className="relative flex items-center justify-between text-xs font-bold md:text-sm">
        <div className="font-mono text-amber-400">{formatTime(currentTimeMs)}<span className="hidden text-zinc-400 md:inline"> / {formatTime(maxTimeMs)}</span></div>
        <div className="flex items-center md:absolute md:left-1/2 md:-translate-x-1/2 md:gap-3 [&>button]:grid [&>button]:size-11 [&>button]:place-items-center [&>button:disabled]:opacity-40">
          <button title="이전 교전" disabled={previous(currentTimeMs) === undefined} onClick={() => {
            const t = previous(getMomentMs());
            if (t !== undefined) setCurrentTimeMs(Math.max(0, t - FIGHT_LEAD_IN_MS));
          }}><SkipBack size={18}/><span className="sr-only">이전 교전</span></button>
          <button className="rounded-full bg-amber-400 text-black hover:bg-amber-300" aria-label={isPlaying ? "일시정지" : "재생"} onClick={togglePlayback}>
            {isPlaying ? <Pause size={18} fill="currentColor"/> : <Play size={18} fill="currentColor"/>}
          </button>
          <button title="다음 교전" disabled={nextFightSeekMs(fightStarts, currentTimeMs) === null} onClick={() => {
            const t = nextFightSeekMs(fightStarts, getMomentMs());
            if (t !== null) setCurrentTimeMs(t);
          }}><SkipForward size={18}/><span className="sr-only">다음 교전</span></button>
        </div>
        <div className="flex items-center gap-1 md:gap-4">
          <select aria-label="재생 배속" className="h-11 w-14 rounded-lg bg-[#232830] text-center md:w-20" value={playbackSpeed}
            onChange={e => setPlaybackSpeed(Number(e.target.value))}>
            {REPLAY_SPEEDS.map(s => <option key={s} value={s}>{s}x</option>)}
          </select>
          <button className="hidden h-11 md:block" onClick={() => setCurrentTimeMs(Math.max(0, getMomentMs() - 15000))}>15초 전</button>
          <button aria-expanded={expanded} className="flex h-11 min-w-11 items-center justify-center gap-1 text-amber-400 md:hidden" onClick={onToggle}>
            {expanded ? <>접기 <ChevronDown size={14}/></> : <>분석 <ChevronUp size={14}/></>}
          </button>
        </div>
      </div>
    </div>
  );
}
