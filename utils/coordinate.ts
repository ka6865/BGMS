import { resolveSupportedMap } from "@/lib/map-ids";
import { metersPerUnit } from "@/lib/replay/replayCamera";
import { TELEMETRY_TO_HEIGHTMAP } from "@/lib/heightmapCoords";

/**
 * 저장된 텔레메트리 좌표(8km 맵에서 1칸 = 1m)를 지도 이미지 칸으로 바꾸는 배율.
 * 맵 한 변은 8160m인데 이미지는 이를 8192칸에 그린다. 에란겔 이미지만 1칸 = 1m라 그대로 쓴다.
 * 맵 이름이 없으면 에란겔로 본다.
 */
export const telemetryImageScale = (mapName?: string): number =>
  !mapName || /baltic|erangel|에란겔/i.test(mapName) ? 1 : TELEMETRY_TO_HEIGHTMAP;

/** 텔레메트리 x, y 좌표를 지도 이미지에 맞춰 Leaflet 좌표계 [lat, lng]로 변환한다. 거리 계산에는 쓰지 않는다. */
export function toCalibratedCoords(x: number, y: number, mapName?: string): [number, number] {
  const scale = telemetryImageScale(mapName);
  return [8192 - y * scale, x * scale];
}

/** 구형 경기는 첫 원의 반경으로 단위를 판별한다. 후반의 작은 원도 같은 단위를 쓴다. */
export function phasesInMeters<T extends { x: number; y: number; radius: number }>(phases: T[], unit?: string) {
  if (!Array.isArray(phases) || (unit != null && unit !== "m" && unit !== "cm")) return [];
  if (unit === "m" || (!unit && !(phases[0]?.radius > 8192))) return phases;
  return phases.map(p => ({ ...p, x: p.x / 100, y: p.y / 100, radius: p.radius / 100 }));
}

export const getDistanceToLineSegment = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) => {
  const A = px - x1; const B = py - y1; const C = x2 - x1; const D = y2 - y1;
  const dot = A * C + B * D; const lenSq = C * C + D * D;
  const param = lenSq !== 0 ? dot / lenSq : -1;
  let xx, yy;
  if (param < 0) { xx = x1; yy = y1; }
  else if (param > 1) { xx = x2; yy = y2; }
  else { xx = x1 + param * C; yy = y1 + param * D; }
  const dx = px - xx; const dy = py - yy;
  return Math.sqrt(dx * dx + dy * dy);
};

/** 첫 점 안내선만 거리순으로 제한한다. 두 점 매칭에는 전체 경로를 쓴다. */
export function nearestFlightGuides(paths: { x: number; y: number }[][], x: number, y: number) {
  return paths.map(path => {
    const [a, b] = path;
    return { path, distance: getDistanceToLineSegment(x, y, a.x, a.y, b.x, b.y) };
  }).filter(item => item.distance < 800)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 40)
    .map(item => item.path);
}

/** 월드 m와 표시 타일의 논리 칸 사이에서만 사용한다. */
export function imageMeters(map: string) {
  const id = resolveSupportedMap(map);
  if (!id) throw new Error("지원하지 않는 지도입니다.");
  return metersPerUnit(id) / telemetryImageScale(id);
}

export const project = (p: { x: number; y: number }, scale: number): [number, number] =>
  [8192 - p.y / scale, p.x / scale];

export const unproject = (p: { lat: number; lng: number }, scale: number) =>
  ({ x: p.lng * scale, y: (8192 - p.lat) * scale });
