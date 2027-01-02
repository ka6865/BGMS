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
// 고정 글라이더는 맵마다 두 곳뿐이라 마커가 멀리 어긋나 있어도 같은 것으로 짝짓는다.
const FIXED_GLIDER_METERS = 200;
/** 운영 지도에서 추가 위치 54~140m 옆에 기록 없는 마커가 남아 있어 잡은 값이다. */
const OLD_MARKER_METERS = 150;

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
  // 초록 글라이더는 모든 맵에서 정해진 자리에만 나왔다.
  if (key.includes("glider")) return key.includes("green") ? "EsportsGlider" : "Glider";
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
    const rows = byKind.get(kind) ?? [];
    rows.push({ ...r, match });
    byKind.set(kind, rows);
  }));
  const points: SpawnPoint[] = [];
  for (const [kind, all] of byKind) {
    // shortcut: 모든 쌍을 비교해 2주치(약 1.3만 경기)에 30초쯤 걸린다. 기간을 늘리면 격자로 나눈다.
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
  Garage: ["Land"], Esports: ["Esports"], Boat: ["Boat"], EsportsBoat: ["Boat"], Glider: ["Glider"], EsportsGlider: ["EsportsGlider"], Porter: ["Porter"],
  GoldenMirado: ["GoldenMirado"], EsportsMirado: ["EsportsMirado"], EsportsPickup: ["EsportsPickup"],
  Snowmobile: ["Snowmobile"],
};

/**
 * 관측 지점 하나는 가장 가까운 마커 하나와만 짝짓고, 짝지은 지점의 위치만 돌려준다.
 * 관측이 없다는 결과는 아무도 타지 않았다는 뜻일 수 있어 마커 오류의 증거로 쓰지 않는다.
 */
export function compareMarkers(map: string, markers: readonly SpawnMarker[], points: readonly SpawnPoint[]) {
  const unit = imageMeters(map);
  const placed = points.map(point => {
    const [lat, lng] = project(point, unit);
    return { ...point, tileX: lng, tileY: lat };
  });
  const compared = markers.filter(m => MARKER_KINDS[m.type]);
  const pairs = compared.flatMap(m => placed.filter(p => MARKER_KINDS[m.type].includes(p.kind))
    .map(p => ({ m, p, meters: Math.hypot(p.tileX - m.x, p.tileY - m.y) * unit }))).sort((a, b) => a.meters - b.meters);
  const nearest = new Map<number, number>(), match = new Map<number, typeof placed[number]>();
  const covered = new Set<SpawnPoint>();
  for (const { m, p, meters } of pairs) {
    if (!nearest.has(m.id)) nearest.set(m.id, meters);
    // 물결에 떠밀려 둘로 나뉜 보트 지점을 새 위치로 세지 않는다.
    if (meters <= CLUSTER_METERS * 2 && match.has(m.id)) covered.add(p);
    if (meters > reach(m.type) || match.has(m.id) || covered.has(p)) continue;
    match.set(m.id, p);
    covered.add(p);
  }
  const rows = compared.map(m => {
    const p = match.get(m.id), nearestM = nearest.get(m.id) ?? null;
    return { id: m.id, type: m.type, name: m.name, x: m.x, y: m.y, seen: nearestM !== null && nearestM <= reach(m.type), nearestM,
      ...(p && { matches: p.matches, tileX: p.tileX, tileY: p.tileY }) };
  });
  // 일반 차량은 지점마다 마커를 두지 않으므로 빠진 마커 후보에서 제외한다.
  return { markers: rows, missing: placed.filter(p => p.kind !== "Land" && !covered.has(p)) };
}

const reach = (type: string) => type === "EsportsGlider" ? FIXED_GLIDER_METERS : MARKER_METERS;

/** x, y는 타일 칸이다. moved는 마커를 옮길 위치, unseen은 현재 마커 위치를 담는다. nearUnseenM은 빠진 위치 근처의 기록 없는 같은 종류 마커까지 거리다. */
export type SpawnReview = { key: string; group: "missing" | "moved" | "unseen"; type: string; x: number; y: number; matches?: number; meters?: number; markerId?: number; nearUnseenM?: number };

/** 관리자가 하나씩 확인할 목록. 차고는 건물이라 차량 위치로 판단하지 않는다. */
export function reviewSpawns(map: string, markers: readonly SpawnMarker[], points: readonly SpawnPoint[]): SpawnReview[] {
  const compared = compareMarkers(map, markers.filter(m => m.type !== "Garage"), points);
  const unseen = compared.markers.filter(m => !m.seen);
  return [
    ...compared.missing.map(p => {
      const nearUnseenM = Math.min(...unseen.filter(m => MARKER_KINDS[m.type].includes(p.kind)).map(m => Math.hypot(p.tileX - m.x, p.tileY - m.y) * imageMeters(map)));
      return { key: `${p.kind}:${p.x}:${p.y}`, group: "missing" as const, type: p.kind, x: p.tileX, y: p.tileY, matches: p.matches, ...(nearUnseenM <= OLD_MARKER_METERS && { nearUnseenM }) };
    }),
    ...compared.markers.flatMap((m): SpawnReview[] => {
      const row = { key: `marker:${m.id}`, type: m.type, markerId: m.id };
      if (!m.seen) return [{ ...row, group: "unseen", x: m.x, y: m.y }];
      if (m.tileX === undefined || m.tileY === undefined) return [];
      const meters = Math.hypot(m.tileX - m.x, m.tileY - m.y) * imageMeters(map);
      return meters > CLUSTER_METERS ? [{ ...row, group: "moved", x: m.tileX, y: m.tileY, matches: m.matches, meters }] : [];
    }).sort((a, b) => (b.matches ?? 0) - (a.matches ?? 0)),
  ];
}

/**
 * 지도를 하나씩 보지 않고 적용해도 되는 항목.
 * 보트는 물결에 떠밀리고 대회용과 일반을 구분하지 못하며, 멀리 떨어진 마커는 짝이 틀렸을 수 있어 사람이 확인한다.
 * 기록 없는 마커 근처에 추가하면 같은 차량이 둘로 보일 수 있어 역시 사람이 확인한다.
 */
export const isSureSpawn = (item: SpawnReview, minMatches: number) =>
  item.group !== "unseen" && item.nearUnseenM === undefined && !item.type.includes("Boat") && (item.meters ?? 0) <= MARKER_METERS && (item.matches ?? 0) >= Math.max(10, minMatches * 2);
