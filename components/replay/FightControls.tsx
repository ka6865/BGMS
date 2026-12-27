import { FIGHT_LEAD_IN_MS, nextFightSeekMs } from "@/lib/replay/replayEngagements";

import type { ReplayLoop } from "@/lib/replay/replayShortcuts";

export type LoopControls = {
  loopRange: ReplayLoop | null;
  setLoopRange: (range: ReplayLoop | null) => void;
};

export function FightControls({ loopRange, setLoopRange, max, starts, time, seek, speed, formatTime, deathMs, setPlaying, setSpeed }: LoopControls & {
  max: number;
  deathMs?: number;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: number) => void;
  speed: number;
  formatTime: (ms: number) => string;
  starts: number[];
  time: number;
  seek: (ms: number) => void;
}) {
  const next = nextFightSeekMs(starts, time);
  const previous = starts.findLast(start => start < time - 500 * speed && time > 500);
  const style = "min-h-11 min-w-11 px-1 text-[11px] sm:px-2 sm:text-xs sm:[@media(max-height:480px)]:px-1 sm:[@media(max-height:480px)]:text-[11px] text-amber-400 disabled:text-zinc-500 whitespace-nowrap";
  return (
    <div className="flex flex-wrap items-center justify-center">
      <button className={style} disabled={previous === undefined}
        title={previous === undefined ? "이전 교전 없음" : formatTime(Math.max(0, previous - FIGHT_LEAD_IN_MS))}
        onClick={() => previous !== undefined && seek(Math.max(0, previous - FIGHT_LEAD_IN_MS))}>이전 교전</button>
      <button className={style} disabled={next === null} title={next === null ? "다음 교전 없음" : formatTime(next)}
        onClick={() => next !== null && seek(next)}>다음 교전</button>
      {deathMs !== undefined && Number.isFinite(deathMs) && deathMs >= 0 && (
        <button className={style} title={formatTime(deathMs) + " 마지막 사망 15초 전부터 1배속 재생"}
          onClick={() => {
            setSpeed(1);
            seek(Math.max(0, deathMs - 15_000));
            setPlaying(true);
          }}>사망 복기</button>
      )}
      <button className={style} aria-pressed={!!loopRange} disabled={!loopRange && time + 15000 > max}
        title={loopRange ? formatTime(loopRange.start) + "부터 반복 해제" : "현재 위치부터 15초 반복"}
        onClick={() => {
          if (loopRange) return setLoopRange(null);
          seek(time);
          setLoopRange({ start: time, end: time + 15000 });
          setPlaying(true);
        }}>{loopRange ? "반복 해제" : "15초 반복"}</button>
    </div>
  );
}
