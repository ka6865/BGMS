import { TELEMETRY_TO_HEIGHTMAP } from "../heightmapCoords";
import { MAP_SIZES } from "./constants";
import { project, unproject } from "@/utils/coordinate";

type Point = { x: number; y: number };
type StoredPoint = Point | { lng: number; lat: number };

/** 북서 원점의 m 좌표. 저장된 두 점과 사용자가 찍은 두 점 모두 같은 경계까지 연장한다. */
export function boundedFlightPath(mapName: string, points?: StoredPoint[] | null): [Point, Point] | null {
  const size = MAP_SIZES[mapName?.toLowerCase().split("_")[0]] / 100 / TELEMETRY_TO_HEIGHTMAP;
  if (!size || !Array.isArray(points) || points.length !== 2 || points.some(p => !p || typeof p !== "object")) return null;
  const [a, b] = points.map(p => "lng" in p ? { x: p.lng, y: p.lat } : p);
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;

  // 직선 a + t(b-a)가 x, y 각각의 경계 안에 있는 t 구간을 교차한다.
  let start = -Infinity, end = Infinity;
  for (const axis of ["x", "y"] as const) {
    const d = b[axis] - a[axis];
    if (!d) {
      if (a[axis] < 0 || a[axis] > size) return null;
      continue;
    }
    const t0 = -a[axis] / d, t1 = (size - a[axis]) / d;
    start = Math.max(start, Math.min(t0, t1));
    end = Math.min(end, Math.max(t0, t1));
  }
  if (!Number.isFinite(start) || start >= end) return null;
  const clamp = (v: number) => Math.max(0, Math.min(size, v));
  const at = (t: number) => ({ x: clamp(a.x + t * (b.x - a.x)), y: clamp(a.y + t * (b.y - a.y)) });
  return [at(start), at(end)];
}

/** 지도에 찍은 두 점을 매칭·표시·차량 필터가 함께 쓰는 경계까지의 [lat, lng] 경로로 바꾼다. */
export function tileFlightPath(mapName: string, clicks: { lat: number; lng: number }[], scale: number) {
  const route = boundedFlightPath(mapName, clicks.map(p => unproject(p, scale)));
  return route && [project(route[0], scale), project(route[1], scale)] as const;
}
export type TileFlightPath = ReturnType<typeof tileFlightPath>;

/** 이동 폭이 큰 축을 기준으로 회귀해 수직 비행도 처리한다. 입력과 출력 모두 m 단위다. */
export function fitFlightPath(mapName: string, points: Point[]) {
  if (points.length <= 20) return null;
  const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  let xx = 0, yy = 0, xy = 0;
  for (const p of points) {
    xx += (p.x - x) ** 2;
    yy += (p.y - y) ** 2;
    xy += (p.x - x) * (p.y - y);
  }
  if (Math.max(xx, yy) < 1e-8) return null;
  const direction = xx >= yy ? { x: 1, y: xy / xx } : { x: xy / yy, y: 1 };
  return boundedFlightPath(mapName, [{ x, y }, { x: x + direction.x, y: y + direction.y }]);
}
