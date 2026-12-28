import { FIGHT_LEAD_IN_MS, nextFightSeekMs } from "@/lib/replay/replayEngagements";

import type { ReplayLoop } from "@/lib/replay/replayShortcuts";

export type LoopControls = {
  loopRange: ReplayLoop | null;
  setLoopRange: (range: ReplayLoop | null) => void;
};

export function FightControls({ markers, getMomentMs, loopRange, setLoopRange, max, starts, time, seek, speed, formatTime, deathMs, setPlaying, setSpeed }: LoopControls & {
  markers?: readonly { relativeTimeMs: number; type: string; attacker?: string; attackerName?: string; victim?: string }[];
  getMomentMs: () => number;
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
  const previousAt = (ms: number) => starts.findLast(start => start < ms - 500 * speed && ms > 500);
  const previous = previousAt(time);
  const style = "min-h-11 min-w-11 px-1 text-[11px] sm:px-2 sm:text-xs sm:[@media(max-height:480px)]:px-1 sm:[@media(max-height:480px)]:text-[11px] text-amber-400 disabled:text-zinc-500 whitespace-nowrap";
  return (
    <div className="flex flex-wrap items-center justify-center">
      {!!markers?.length && (
        <select aria-label="사건 목록" value="" className="h-11 w-16 rounded border border-white/20 bg-zinc-900 px-1 text-xs text-amber-400"
          onChange={event => {
            const marker = markers[Number(event.target.value)];
            if (!event.target.value || !marker) return;
            setPlaying(false);
            seek(marker.relativeTimeMs);
          }}>
          <option value="" disabled>사건</option>
          {markers.map((marker, index) => (
            <option key={index} value={index}>
              {formatTime(marker.relativeTimeMs)} {marker.type === "kill" ? "처치" : "기절"} · {marker.attackerName || marker.attacker || "환경"} → {marker.victim || "대상 미상"}
            </option>
          ))}
        </select>
      )}
      <button className={style} disabled={previous === undefined}
        title={previous === undefined ? "이전 교전 없음" : formatTime(Math.max(0, previous - FIGHT_LEAD_IN_MS))}
        onClick={() => {
          const target = previousAt(getMomentMs());
          if (target !== undefined) seek(Math.max(0, target - FIGHT_LEAD_IN_MS));
        }}>이전 교전</button>
      <button className={style} disabled={next === null} title={next === null ? "다음 교전 없음" : formatTime(next)}
        onClick={() => {
          const target = nextFightSeekMs(starts, getMomentMs());
          if (target !== null) seek(target);
        }}>다음 교전</button>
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
          const time = getMomentMs();
          if (time + 15000 > max) return;
          seek(time);
          setLoopRange({ start: time, end: time + 15000 });
          setPlaying(true);
        }}>{loopRange ? "반복 해제" : "15초 반복"}</button>
    </div>
  );
}
