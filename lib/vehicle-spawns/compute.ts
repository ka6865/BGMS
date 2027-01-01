import { imageMeters, project } from "@/utils/coordinate";

/** 한 경기에서 아무도 타지 않았던 차량에 처음 탄 위치. 좌표는 월드 m, 북서 원점이다. */
export type FirstRide = { vehicle: string; x: number; y: number; seconds: number };
export type SpawnMatch = { id: string; map: string; type: string; createdAt: string; rides: FirstRide[] };
export type SpawnPoint = { kind: string; x: number; y: number; matches: number; spreadM: number; vehicles: Record<string, number> };
export type SpawnMarker = { id: number; type: string; name: string; x: number; y: number };

const VEHICLES = new Set(["WheeledVehicle", "FlyingVehicle", "FloatingVehicle"]);
// 피해·파괴 기록은 아직 아무도 타지 않은 차에도 남으므로 이전 사용의 근거로 쓰지 않는다.
const USED = new Set(["LogVehicleRide", "LogVehicleLeave", "LogPlayerPosition", "LogPlayerAttack"]);
const REUSE_METERS = 30;
// 보트는 아무도 타지 않아도 물결에 떠밀린다(cm/s).
const DRIFT_SPEED = 50;
/** 같은 지점으로 묶는 반경 */
export const CLUSTER_METERS = 5;
/** 마커와 같은 곳으로 보는 거리 */
export const MARKER_METERS = 50;

/**
 * 원본에 차량 고유 ID가 없어, 같은 차종이 30m 안에서 먼저 쓰인 적이 없는 탑승만 첫 탑승으로 본다.
 * 멈춰 있고 시동이 꺼진 온전한 차만 남겨 옮겨진 차를 줄인다.
 */
export function firstRides(events: readonly any[]): FirstRide[] {
  const start = Date.parse(events.find(e => e?._T === "LogMatchStart")?._D);
  if (!Number.isFinite(start)) throw new Error("match start missing");
  const used = new Map<string, { x: number; y: number }[]>();
  const rides: FirstRide[] = [];
  const uses = events.filter(e => USED.has(e?._T) && VEHICLES.has(e.vehicle?.vehicleType))
    .map(e => ({ e, time: Date.parse(e._D) })).filter(u => u.time >= start).sort((a, b) => a.time - b.time);
  for (const { e, time } of uses) {
    const v = e.vehicle;
    const x = v.location?.x / 100, y = v.location?.y / 100;
    if (!Number.isFinite(x) || !Number.isFinite(y) || typeof v.vehicleId !== "string") continue;
    const before = used.get(v.vehicleId) ?? [];
    if (e._T === "LogVehicleRide" && v.velocity <= (v.vehicleType === "FloatingVehicle" ? DRIFT_SPEED : 0) && v.isEngineOn === false && v.healthPercent === 100
      && !before.some(p => Math.hypot(p.x - x, p.y - y) <= REUSE_METERS)) {
      rides.push({ vehicle: v.vehicleId, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, seconds: Math.round((time - start) / 1000) });
    }
    before.push({ x, y });
    used.set(v.vehicleId, before);
  }
  return rides;
}

/** 차종 코드를 지도 마커 유형으로 나눈다. 전용 마커가 없는 일반 차량은 Land로 둔다. */
export function vehicleKind(id: string): string {
  const key = id.toLowerCase();
  if (key.includes("glider")) return "Glider";
  if (/pg117|aquarail|boat/.test(key)) return "Boat";
  if (key.includes("snowmobile")) return "Snowmobile";
  if (key.includes("porter")) return "Porter";
  if (key.includes("mirado_open_05")) return "GoldenMirado";
  if (key.includes("esports")) return key.includes("mirado") ? "EsportsMirado" : key.includes("pickup") ? "EsportsPickup" : "Esports";
  return "Land";
}

const median = (values: number[]) => {
  const v = values.sort((a, b) => a - b), n = v.length;
  return (v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2;
};

/** 서로 다른 경기에서 반복해 나온 위치를 많이 겹친 순서로 묶는다. 한 경기는 한 지점에 한 번만 센다. */
export function spawnPoints(matches: readonly SpawnMatch[], minMatches: number): SpawnPoint[] {
  const byKind = new Map<string, (FirstRide & { match: number })[]>();
  matches.forEach(({ rides }, match) => rides.forEach(r => {
    const kind = vehicleKind(r.vehicle);
    byKind.set(kind, [...(byKind.get(kind) ?? []), { ...r, match }]);
  }));
  const points: SpawnPoint[] = [];
  for (const [kind, all] of byKind) {
    const near = (p: { x: number; y: number }, from: typeof all) => from.filter(r => Math.hypot(r.x - p.x, r.y - p.y) <= CLUSTER_METERS);
    const count = (from: typeof all) => new Set(from.map(r => r.match)).size;
    const free = new Set(all);
    for (const { seed } of all.map(seed => ({ seed, n: count(near(seed, all)) })).filter(s => s.n >= minMatches).sort((a, b) => b.n - a.n)) {
      if (!free.has(seed)) continue;
      const rows = near(seed, [...free]);
      if (count(rows) < minMatches) continue;
      rows.forEach(r => free.delete(r));
      const x = median(rows.map(r => r.x)), y = median(rows.map(r => r.y));
      const vehicles: Record<string, number> = {};
      for (const r of rows) vehicles[r.vehicle] = (vehicles[r.vehicle] ?? 0) + 1;
      points.push({ kind, x, y, matches: count(rows), spreadM: median(rows.map(r => Math.hypot(r.x - x, r.y - y))), vehicles });
    }
  }
  return points.sort((a, b) => b.matches - a.matches);
}

// 경찰차는 전용 차종 코드가 확인되지 않아 비교하지 않는다. 대회용 보트는 원본 차종으로 일반 보트와 구분되지 않는다. 차고는 건물이라 일반 차량 위치로 간접 비교한다.
const MARKER_KINDS: Record<string, string[]> = {
  Garage: ["Land"], Esports: ["Esports"], Boat: ["Boat"], EsportsBoat: ["Boat"], Glider: ["Glider"], Porter: ["Porter"],
  GoldenMirado: ["GoldenMirado"], EsportsMirado: ["EsportsMirado"], EsportsPickup: ["EsportsPickup"],
  Snowmobile: ["Snowmobile"],
};

/** 관측이 없다는 결과는 아무도 타지 않았다는 뜻일 수 있어 마커 오류의 증거로 쓰지 않는다. */
export function compareMarkers(map: string, markers: readonly SpawnMarker[], points: readonly SpawnPoint[]) {
  const unit = imageMeters(map);
  const placed = points.map(point => {
    const [lat, lng] = project(point, unit);
    return { ...point, tileX: lng, tileY: lat };
  });
  const matched = new Set<SpawnPoint>();
  const rows = markers.filter(m => MARKER_KINDS[m.type]).map(m => {
    let best: typeof placed[number] | undefined, meters = Infinity;
    for (const p of placed) {
      if (!MARKER_KINDS[m.type].includes(p.kind)) continue;
      const d = Math.hypot(p.tileX - m.x, p.tileY - m.y) * unit;
      if (d <= MARKER_METERS) matched.add(p);
      if (d < meters) { best = p; meters = d; }
    }
    const seen = best && meters <= MARKER_METERS;
    return { id: m.id, type: m.type, name: m.name, x: m.x, y: m.y, seen: !!seen, nearestM: best ? meters : null,
      ...(seen && { matches: best!.matches, tileX: best!.tileX, tileY: best!.tileY }) };
  });
  // 일반 차량은 지점마다 마커를 두지 않으므로 빠진 마커 후보에서 제외한다.
  return { markers: rows, missing: placed.filter(p => p.kind !== "Land" && !matched.has(p)) };
}
