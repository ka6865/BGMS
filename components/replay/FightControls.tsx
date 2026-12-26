import { FIGHT_LEAD_IN_MS, nextFightSeekMs } from "@/lib/replay/replayEngagements";

export function FightControls({ starts, time, seek }: {
  starts: number[];
  time: number;
  seek: (ms: number) => void;
}) {
  const next = nextFightSeekMs(starts, time);
  const previous = starts.findLast(start => Math.max(0, start - FIGHT_LEAD_IN_MS) < time - 500);
  const style = "min-h-11 px-2 text-xs text-amber-400 disabled:text-zinc-500 whitespace-nowrap";
  return (
    <div className="flex items-center justify-center">
      <button className={style} disabled={previous === undefined}
        onClick={() => previous !== undefined && seek(Math.max(0, previous - FIGHT_LEAD_IN_MS))}>이전 교전</button>
      <button className={style} disabled={next === null}
        onClick={() => next !== null && seek(next)}>다음 교전</button>
    </div>
  );
}
