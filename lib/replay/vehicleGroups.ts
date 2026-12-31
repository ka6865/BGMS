import { isAirplane } from "./replay3dHelpers";

type RidePoint = { relativeTimeMs: number; x: number; y: number; vehicle: string };
type Trip = { start: RidePoint; end: RidePoint; samples: object[]; group?: string };

const distance = (a: RidePoint, b: RidePoint) => Math.hypot(a.x - b.x, a.y - b.y);
const valid = (p: RidePoint) => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0);

export function isSeatChange(end: RidePoint, start: RidePoint, unit: number) {
  const gap = start.relativeTimeMs - end.relativeTimeMs;
  return end.vehicle === start.vehicle && gap >= 0 && gap <= 250 && valid(end) && valid(start) && distance(end, start) * unit <= 5;
}

/** 시간순 승하차 기록으로 같은 차종의 동시 이동을 구분한다. 원본 ID와 불완전한 구간은 건드리지 않는다. */
export function inferVehicleGroups(events: readonly any[], unit: number) {
  const active = new Map<string, Trip>();
  const last = new Map<string, Trip>();
  const trips: Trip[] = [];
  for (const e of events) {
    if (!["ride", "position", "leave", "kill", "create"].includes(e?.type)) continue;
    const name = e.type === "kill" ? e.victim : e.name;
    if (typeof name !== "string") continue;
    const key = name.trim().toLowerCase();
    const trip = active.get(key);
    const previous = last.get(key);
    last.delete(key);
    // 좌석 변경 때 같은 장소에서 연달아 발생하는 하차·재탑승은 한 구간으로 본다.
    if (previous && e.type === "ride" && isSeatChange(previous.end, e, unit)) {
      if (e.vehicleUniqueId == null) {
        previous.samples.push(e);
        active.set(key, previous);
      }
      continue;
    }
    if (previous) trips.push(previous);
    if (e.type === "position" && trip && e.vehicleId === trip.start.vehicle && e.vehicleUniqueId == null) {
      trip.samples.push(e);
      continue;
    }
    active.delete(key);
    if (e.vehicleUniqueId != null || !e.vehicle || isAirplane(e.vehicle) || !valid(e)) continue;
    if (e.type === "ride") {
      active.set(key, { start: e, end: e, samples: [e] });
    } else if (e.type === "leave" && trip && trip.start.vehicle === e.vehicle) {
      trip.end = e;
      last.set(key, trip);
    }
  }

  const groups = new Map<object, string>();
  trips.push(...last.values());
  trips.sort((a, b) => a.end.relativeTimeMs - b.end.relativeTimeMs);
  for (const [i, a] of trips.entries()) {
    for (let j = i - 1; j >= 0; j--) {
      const b = trips[j];
      const gap = a.end.relativeTimeMs - b.end.relativeTimeMs;
      if (gap > 1500) break;
      if (a.start.vehicle !== b.start.vehicle || a.start.relativeTimeMs >= b.end.relativeTimeMs ||
          Math.abs(a.start.relativeTimeMs - b.start.relativeTimeMs) > 10000 || distance(a.start, b.start) * unit > 12) continue;
      const apart = distance(a.end, b.end) * unit;
      // 하차 시차 동안 차량이 움직일 수 있는 거리(초속 50m)를 빼고도 멀 때만 분리한다.
      if (apart > 8 && apart <= 12 + gap * 0.05) continue;
      b.group ??= `trip:${j}`;
      if (apart <= 8) {
        a.group = b.group;
        break;
      }
      a.group ??= `trip:${i}`;
    }
  }
  for (const { group, samples } of trips) {
    if (group) for (const sample of samples) groups.set(sample, group);
  }
  return groups;
}
