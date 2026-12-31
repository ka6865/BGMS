// 2D·3D 리플레이가 함께 쓰는 위치·체력 조회 규칙.
// 위치는 두 관측 사이를 선형 보간하되 긴 공백(재배치 등)은 잇지 않고, 체력은 보간하지 않고 마지막 관측값을 쓴다.
import { inferVehicleGroups } from "./vehicleGroups";
import { MAX_POSITION_INTERPOLATION_GAP_MS } from "@/lib/pubg-analysis/telemetryContract";

export type PositionSample = { lifeStart?: number; death?: boolean; t: number; x: number; y: number; z?: number; health?: number };

type PositionEvent = { victimName?: unknown; damage?: unknown; type?: unknown; name?: unknown; relativeTimeMs?: unknown; x?: unknown; y?: unknown; z?: unknown; health?: unknown };

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function toSample(event: PositionEvent): PositionSample | null {
  if (!isFiniteNumber(event.relativeTimeMs) || !isFiniteNumber(event.x) || !isFiniteNumber(event.y)) return null;
  const sample: PositionSample = { t: event.relativeTimeMs, x: event.x, y: event.y };
  if (isFiniteNumber(event.z)) sample.z = event.z;
  if (isFiniteNumber(event.health)) sample.health = event.health;
  return sample;
}

/** 한 선수의 위치 이벤트 배열을 시간순 표본으로 바꾼다. */
export function toPositionTrack(events: readonly PositionEvent[]): PositionSample[] {
  return events
    .map(toSample)
    .filter((sample): sample is PositionSample => sample !== null)
    .sort((a, b) => a.t - b.t);
}

/** 위치 이벤트를 선수 이름(소문자)별 시간순 표본으로 묶는다. */
export function buildPositionTracks(events: readonly unknown[]): Map<string, PositionSample[]> {
  const tracks = new Map<string, PositionSample[]>();
  for (const raw of events) {
    if (typeof raw !== "object" || raw === null) continue;
    const event = raw as PositionEvent;
    if (event.type !== "position" || typeof event.name !== "string") continue;
    const sample = toSample(event);
    if (!sample) continue;
    const key = event.name.trim().toLowerCase();
    const track = tracks.get(key);
    if (track) track.push(sample);
    else tracks.set(key, [sample]);
  }
  tracks.forEach((track) => track.sort((a, b) => a.t - b.t));
  return tracks;
}

/** 교전·승하차 좌표는 인접한 위치 관측 사이의 평면 이동만 보정한다. */
export function buildReplayTracks(events: readonly unknown[]) {
  const tracks = buildPositionTracks(events);
  tracks.forEach((track, key) => tracks.set(key, track.filter(p => p.x !== 0 || p.y !== 0)));
  const additions = new Map<string, Map<number, PositionSample>>();
  function add(name: unknown, event: PositionEvent) {
    if (typeof name !== "string") return;
    const key = name.trim().toLowerCase();
    const track = tracks.get(key);
    const point = toSample(event);
    if (!track || !point || point.x <= 0 || point.y <= 0 || point.x > 8192 || point.y > 8192) return;
    const { t, x, y } = point;
    const i = lastIndexAtOrBefore(track, t);
    if (i < 0 || !track[i + 1] || track[i].t === t || track[i + 1].t - track[i].t > 15_000) return;
    const points = additions.get(key) ?? new Map<number, PositionSample>();
    points.set(t, { t, x, y });
    additions.set(key, points);
  }
  for (const raw of events) {
    const event = raw as PositionEvent & { vehicle?: string; attackerName?: unknown; attackerX?: unknown; attackerY?: unknown };
    if ((event?.type === "ride" || event?.type === "leave") && !/aircraft|c130/i.test(event.vehicle ?? "")) add(event.name, event);
    if (event?.type !== "damage" || !isFiniteNumber(event.damage) || event.damage <= 0) continue;
    add(event.attackerName, { relativeTimeMs: event.relativeTimeMs, x: event.attackerX, y: event.attackerY });
    add(event.victimName, event);
  }
  additions.forEach((points, key) => {
    const track = tracks.get(key)!;
    track.push(...points.values());
    track.sort((a, b) => a.t - b.t);
  });
  const lifecycle = (events as readonly any[]).filter(e => (e?.type === "create" || e?.type === "kill") &&
    isFiniteNumber(e.relativeTimeMs)).sort((a, b) => a.relativeTimeMs - b.relativeTimeMs);
  for (const event of lifecycle) {
    if (event?.type !== "kill" || typeof event.victim !== "string" || !isFiniteNumber(event.relativeTimeMs)) continue;
    const key = event.victim.trim().toLowerCase();
    const track = tracks.get(key);
    if (!track?.length) continue;
    const t = event.relativeTimeMs;
    const previous = track[lastIndexAtOrBefore(track, t)];
    const valid = isFiniteNumber(event.victimX) && isFiniteNumber(event.victimY) &&
      (event.victimX !== 0 || event.victimY !== 0);
    if (!valid && !previous) continue;
    const death: PositionSample = { t, death: true, health: 0, z: valid && isFiniteNumber(event.victimZ) ? event.victimZ : track.findLast(p => p.t <= t && p.z !== undefined)?.z,
      x: valid ? event.victimX : previous.x, y: valid ? event.victimY : previous.y };
    const create = lifecycle.find(e => e.type === "create" && typeof e.name === "string" && e.name.trim().toLowerCase() === key && e.relativeTimeMs > t) as PositionEvent | undefined;
    const first = isFiniteNumber(create?.relativeTimeMs)
      ? track.find(p => p.t >= Number(create.relativeTimeMs) && p.health !== 0 && !additions.get(key)?.has(p.t))
      : undefined;
    if (first) first.lifeStart = first.t;
    tracks.set(key, [...track.filter(p => p.t < t), death, ...(first ? track.slice(track.indexOf(first)) : [])]);
  }
  return tracks;
}

/** timeMs 이하인 마지막 표본의 위치. 없으면 -1. */
function lastIndexAtOrBefore(track: readonly { t: number }[], timeMs: number): number {
  let low = 0;
  let high = track.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (track[mid].t <= timeMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/**
 * timeMs의 위치. 첫 표본 이전은 첫 위치, 마지막 이후는 마지막 위치를 쓴다.
 * 두 표본 간격이 gapLimitMs를 넘으면 순간이동으로 보고 이전 위치에 머문다.
 */
export function samplePosition(
  track: readonly PositionSample[] | undefined,
  timeMs: number,
  gapLimitMs = MAX_POSITION_INTERPOLATION_GAP_MS,
): { x: number; y: number; z?: number } | null {
  if (!track || track.length === 0) return null;
  const index = lastIndexAtOrBefore(track, timeMs);
  if (index < 0) return { x: track[0].x, y: track[0].y, z: track[0].z };
  const previous = track[index];
  const next = track[index + 1];
  if (previous.death || !next || next.lifeStart !== undefined || next.t === previous.t || next.t - previous.t > gapLimitMs) {
    return { x: previous.x, y: previous.y, z: previous.z };
  }
  const ratio = (timeMs - previous.t) / (next.t - previous.t);
  const z = isFiniteNumber(previous.z) && isFiniteNumber(next.z) ? previous.z + (next.z - previous.z) * ratio : previous.z;
  return {
    x: previous.x + (next.x - previous.x) * ratio,
    y: previous.y + (next.y - previous.y) * ratio,
    z,
  };
}

/** timeMs 시점까지 마지막으로 관측된 체력. 체력 값이 없으면 null. */
export function sampleHealth(track: readonly PositionSample[] | undefined, timeMs: number): number | null {
  if (!track || track.length === 0) return null;
  const index = Math.max(0, lastIndexAtOrBefore(track, timeMs));
  for (let i = index; i >= 0; i--) {
    if (isFiniteNumber(track[i].health)) return track[i].health as number;
  }
  return null;
}

/**
 * 경기 시작 뒤 위치 기록이 있는 실제 참가자 이름(소문자). 대기실에서 나간 선수나
 * 분석기가 만든 가상 이름("Unknown", "환경/자연사" 등)은 위치가 없어 빠진다.
 */
export function collectMatchPlayerNames(events: readonly unknown[]): Set<string> {
  const names = new Set<string>();
  buildPositionTracks(events).forEach((track, name) => {
    if (track.some((sample) => sample.t >= 0)) names.add(name);
  });
  return names;
}

/** 추가 표본이 없는 구간은 기존 3D 곡선을 유지한다. */
export function sampleCombatSegment(track: readonly PositionSample[] | undefined, start: number, end: number, time: number) {
  if (!track || end - start > 15_000) return null;
  const index = lastIndexAtOrBefore(track, start);
  if (index < 0 || track[index].t !== start || !track[index + 1] || track[index + 1].t >= end) return null;
  return samplePosition(track, time);
}

export function approachDeath(track: readonly PositionSample[] | undefined, time: number) {
  if (!track) return null;
  const i = lastIndexAtOrBefore(track, time);
  if (i < 0 || !track[i + 1]?.death) return null;
  const point = samplePosition(track, time);
  return point && { ...point, z: point.z ?? track[i + 1].z };
}

export type VehicleSample = { t: number; id: string | null; unique: string | null };

export function buildVehicleTracks(events: readonly any[], unit: number) {
  const groups = inferVehicleGroups(events, unit);
  const tracks = new Map<string, VehicleSample[]>();
  for (const e of events) {
    if (!["ride", "leave", "position", "kill", "create"].includes(e?.type) || !isFiniteNumber(e.relativeTimeMs)) continue;
    const name = e.type === "kill" ? e.victim : e.name;
    if (typeof name !== "string") continue;
    const key = name.trim().toLowerCase();
    const track = tracks.get(key) ?? [];
    const id = e.type === "position" ? e.vehicleId : e.type === "ride" ? e.vehicle : null;
    track.push({ t: e.relativeTimeMs, id: id || null, unique: id && e.vehicleUniqueId != null ? String(e.vehicleUniqueId) : groups.get(e) ?? null });
    tracks.set(key, track);
  }
  tracks.forEach(track => track.sort((a, b) => a.t - b.t));
  return tracks;
}

export function vehicleAt(track: readonly VehicleSample[] | undefined, time: number) {
  return track?.[lastIndexAtOrBefore(track, time)] ?? null;
}
