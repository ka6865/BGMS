/** Replay consumers share timestamp ordering; never mutate cached input arrays. */
export function orderedReplayEvents<T>(events: readonly T[]): T[] {
  const time = (event: any): number => event?.relativeTimeMs;
  return events.filter(event => Number.isFinite(time(event))).sort((a,b) => time(a)-time(b));
}

/** 정지 장면은 직전 600ms, 재생 중에는 화면에서 최소 0.5초에 해당하는 범위를 조회한다. */
export function hitWindowMs(playing: boolean, speed = 1): number {
  return playing ? Math.max(600, speed * 500) : 600;
}

/** 시간순 사건에서 현재 시각을 포함하는 마지막 인덱스. 같은 시각의 사건도 모두 포함한다. */
export function lastReplayEvent(events: readonly { relativeTimeMs: number }[], time: number): number {
  let low = 0, high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid].relativeTimeMs <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function replayPlayerStatus(events: readonly any[], playerName: string, timeMs: number): 'normal'|'groggy'|'dead' {
  const name = playerName.trim().toLowerCase();
  let status: 'normal'|'groggy'|'dead' = 'normal';
  let latest = -Infinity;
  for (const event of events) {
    if (!Number.isFinite(event?.relativeTimeMs) || event.relativeTimeMs > timeMs || event.relativeTimeMs < latest) continue;
    const actor = event.type === 'create' ? event.name : event.victim;
    if (typeof actor !== 'string' || actor.trim().toLowerCase() !== name) continue;
    if (event.type === 'kill') status = 'dead';
    else if (event.type === 'groggy') status = 'groggy';
    else if (event.type === 'revive' || event.type === 'create') status = 'normal';
    else continue;
    latest = event.relativeTimeMs;
  }
  return status;
}

export const finiteReplayPoint = (x: unknown,y: unknown): boolean =>
  typeof x==='number' && Number.isFinite(x) && typeof y==='number' && Number.isFinite(y);

/** 사망 뒤 처음 온 소생은 복귀로 처리한다. 요청만으로는 생존을 바꾸지 않는다. */
export function replayLifeEvents(events: readonly unknown[]) {
  const dead = new Set<string>();
  return orderedReplayEvents(events).map((event: any) => {
    const name = event.type === "create" ? event.name : event.victim;
    if (typeof name !== "string" || !name.trim()) return event;
    const key = name.trim().toLowerCase();
    if (event.type === "kill") dead.add(key);
    if (event.type === "create") dead.delete(key);
    if (event.type === "revive" && dead.delete(key)) {
      return { ...event, type: "create", name, teamId: event.victimTeamId ?? event.teamId,
        isTeam: event.isTeamVictim, accountId: event.victimAccountId };
    }
    return event;
  });
}
