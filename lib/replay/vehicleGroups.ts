import { isAirplane } from "./replay3dHelpers";

type Sample = { name?: string; relativeTimeMs: number; x: number; y: number; type?: string; seatIndex?: number | null };
type RidePoint = Sample & { vehicle: string; vehicleUniqueId?: string | null };
type Trip = { start: RidePoint; end: RidePoint; samples: Sample[]; group?: string };

const distance = (a: Sample, b: Sample) => Math.hypot(a.x - b.x, a.y - b.y);
const valid = (p: Sample) => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0);

// 하차 시차 동안 차량이 움직일 수 있는 거리(초속 50m)를 빼고도 12m보다 멀면 다른 차량이다.
const tooFar = (meters: number, gapMs: number) => meters > 12 + gapMs * 0.05;

/** 같은 차 안의 좌석 이동인지 판정한다. 고유 ID가 다르거나 한쪽에만 있으면 다른 차로 갈아탄 기록으로 본다. */
export function isSeatChange(end: RidePoint, start: RidePoint, unit: number) {
  const gap = start.relativeTimeMs - end.relativeTimeMs;
  if ((end.vehicleUniqueId ?? null) !== (start.vehicleUniqueId ?? null)) return false;
  return end.vehicle === start.vehicle && gap >= 0 && gap <= 250 && valid(end) && valid(start) && distance(end, start) * unit <= 5;
}

/** 같은 좌석을 1초 넘게 함께 차지했다면 다른 차량이다. 자리 바꾸기의 짧은 겹침은 허용한다. */
function seatsConflict(a: Trip, b: Trip) {
  const seats = (trip: Trip) => {
    const rides = trip.samples.filter(s => s.type === "ride");
    return rides.map((s, i) => ({ seat: s.seatIndex, from: s.relativeTimeMs, to: (rides[i + 1] ?? trip.end).relativeTimeMs }));
  };
  const other = seats(b);
  return seats(a).some(p => p.seat != null && other.some(q =>
    p.seat === q.seat && Math.min(p.to, q.to) - Math.max(p.from, q.from) > 1000));
}

/** a의 각 위치를 b의 가장 가까운 시각과 비교해, 한 차량이 낼 수 없는 간격인지 본다. */
function strays(a: Trip, b: Trip, unit: number) {
  const path = b.samples.filter(valid);
  let i = 0;
  return a.samples.some(p => {
    if (!valid(p) || !path.length) return false;
    const gap = (k: number) => Math.abs(path[k].relativeTimeMs - p.relativeTimeMs);
    while (i + 1 < path.length && gap(i + 1) <= gap(i)) i++;
    return tooFar(distance(p, path[i]) * unit, gap(i));
  });
}

// 위치 기록 시각이 서로 달라 한쪽에서만 보이는 간격이 있으므로 양방향으로 비교한다.
const differentCars = (a: Trip, b: Trip, unit: number) => seatsConflict(a, b) || strays(a, b, unit) || strays(b, a, unit);

/** 같은 차종을 10초 안에 12m 이내에서 함께 탔는지 본다. */
const sameStart = (a: Trip, b: Trip, unit: number) => a.start.vehicle === b.start.vehicle &&
  Math.abs(a.start.relativeTimeMs - b.start.relativeTimeMs) <= 10000 && distance(a.start, b.start) * unit <= 12;

/**
 * 시간순 승하차 기록으로 같은 차종의 동시 이동을 구분한다. 원본 ID는 건드리지 않는다.
 * 하차 기록이 없는 구간은 새 그룹을 만들지 않고, 함께 탄 차량이 하나로 좁혀질 때만 그 그룹에 넣는다.
 */
export function inferVehicleGroups(events: readonly any[], unit: number) {
  const active = new Map<string, Trip>();
  const last = new Map<string, Trip>();
  const trips: Trip[] = [];
  const open: Trip[] = [];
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
      previous.samples.push(e);
      active.set(key, previous);
      continue;
    }
    if (previous) trips.push(previous);
    if (e.type === "position" && trip && e.vehicleId === trip.start.vehicle && e.vehicleUniqueId == null) {
      trip.samples.push(e);
      continue;
    }
    active.delete(key);
    if (trip && !(e.type === "leave" && e.vehicleUniqueId == null && e.vehicle === trip.start.vehicle && valid(e))) open.push(trip);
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
  open.push(...active.values());
  // 하차 시각이 같아도 입력 순서에 따라 결과가 달라지지 않게 한다.
  trips.sort((a, b) => a.end.relativeTimeMs - b.end.relativeTimeMs || a.start.relativeTimeMs - b.start.relativeTimeMs ||
    ((a.start.name ?? "") < (b.start.name ?? "") ? -1 : 1));
  for (const [i, a] of trips.entries()) {
    for (let j = i - 1; j >= 0; j--) {
      const b = trips[j];
      const gap = a.end.relativeTimeMs - b.end.relativeTimeMs;
      if (gap > 1500) break;
      if (a.start.relativeTimeMs >= b.end.relativeTimeMs || !sameStart(a, b, unit)) continue;
      const apart = distance(a.end, b.end) * unit;
      // 이미 b와 묶인 동승자 중 한 명과라도 어긋나면 같은 차량으로 합치지 않는다.
      const split = trips.some(t => (t === b || (b.group && t.group === b.group)) && t !== a && differentCars(a, t, unit));
      if (!split && apart > 8 && !tooFar(apart, gap)) continue;
      b.group ??= `trip:${j}`;
      if (!split && apart <= 8) {
        a.group = b.group;
        break;
      }
      a.group ??= `trip:${i}`;
    }
  }
  for (const c of open) {
    c.end = c.samples[c.samples.length - 1] as RidePoint;
    const cars = new Set(trips.filter(t => c.start.relativeTimeMs < t.end.relativeTimeMs && sameStart(c, t, unit)).map(t => t.group ?? t));
    for (const car of cars) {
      if (trips.some(t => (t === car || t.group === car) && differentCars(c, t, unit))) cars.delete(car);
    }
    const [car] = cars;
    if (cars.size === 1 && typeof car === "string") c.group = car;
  }
  for (const { group, samples } of [...trips, ...open]) {
    if (group) for (const sample of samples) groups.set(sample, group);
  }
  return groups;
}
