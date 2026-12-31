import { expect, it } from "vitest";
import { boundedFlightPath, fitFlightPath } from "@/lib/pubg-analysis/flightPath";
import { getDistanceToLineSegment, nearestFlightGuides } from "@/utils/coordinate";

it.each([
  ["Baltic_Main", 8160], ["Miramar", 8160], ["Savage_Main", 4080],
  ["Chimera_Main", 3060], ["Summerland_Main", 2040],
] as const)("%s의 기존 항로와 반대로 찍은 내부 두 점이 같은 선분이 된다", (map, side) => {
  const route = boundedFlightPath(map, [{ x: 0, y: -1000 }, { x: 8192, y: 15384 }]);
  expect(route).toEqual([{ x: 500, y: 0 }, { x: 500 + side / 2, y: side }]);
  expect(boundedFlightPath(map, [{ x: 1000, y: 1000 }, { x: 750, y: 500 }])).toEqual(route?.slice().reverse());
  expect(boundedFlightPath(map, route)).toEqual(route);
});

it("사녹 수평 항로는 구형 lat/lng도 지원하고 첫 점은 선분에서 거리를 잰다", () => {
  expect(boundedFlightPath("Sanhok", [{ lng: 0, lat: 2000 }, { lng: 8192, lat: 2000 }]))
    .toEqual([{ x: 0, y: 2000 }, { x: 4080, y: 2000 }]);
  expect(getDistanceToLineSegment(2040, 2100, 0, 2000, 4080, 2000)).toBe(100);
});

it("수직 및 수직에 가까운 항로도 회귀한다", () => {
  const samples = Array.from({ length: 21 }, (_, i) => ({ x: 1234, y: 100 * i }));
  expect(fitFlightPath("Erangel", samples)).toEqual([{ x: 1234, y: 0 }, { x: 1234, y: 8160 }]);
  const path = fitFlightPath("Sanhok", samples.map(p => ({ ...p, x: p.x + p.y / 100 })));
  expect(path?.[1].x).toBeCloseTo(1274.8);
  expect(fitFlightPath("Sanhok", samples.slice(1))).toBeNull();
  expect(fitFlightPath("Sanhok", samples.fill(samples[0]))).toBeNull();
});

it("길이가 없거나 맵을 지나지 않는 선, 잘못된 값은 제외한다", () => {
  const a = { x: -1, y: 1 };
  for (const b of [a, { x: -1, y: 3 }, { x: 1, y: -1 }, { x: NaN, y: 1 }]) {
    expect(boundedFlightPath("Erangel", [a, b])).toBeNull();
  }
  expect(boundedFlightPath("Range_Main", [a, { x: 10, y: 10 }])).toBeNull();
  expect(boundedFlightPath("Sanhok", null)).toBeNull();
});

it("첫 점에 가까운 안내선 40개만 표시하고 원본 매칭 후보를 보존한다", () => {
  const paths = Array.from({ length: 401 }, (_, y) => [{ x: 0, y }, { x: 4080, y }]);
  const guides = nearestFlightGuides(paths, 2040, 400);
  expect(guides).toEqual(paths.slice(-40).reverse());
  expect(nearestFlightGuides(paths, 2040, 1200)).toEqual([]);
  expect(paths).toHaveLength(401);
});

import { tileFlightPath } from "@/lib/pubg-analysis/flightPath";
import { imageMeters, project } from "@/utils/coordinate";
it("찍은 구간 밖의 차량도 순서와 무관하게 매칭과 같은 경계 항로에서 거리를 잰다", () => {
  const scale = imageMeters("Miramar");
  const pin = (x: number, y: number) => { const [lat, lng] = project({ x, y }, scale); return { lat, lng }; };
  const away = (points: number[][], x: number, y: number) => {
    const [a, b] = tileFlightPath("Miramar", points.map(p => pin(p[0], p[1])), scale)!;
    const v = pin(x, y);
    return getDistanceToLineSegment(v.lng, v.lat, a[1], a[0], b[1], b[0]) * scale;
  };
  const clicks = [[1500, 2000], [2000, 2000]];
  expect(away(clicks, 3500, 2100)).toBeCloseTo(100, 6);
  expect(away([...clicks].reverse(), 3500, 2100)).toBeCloseTo(100, 6);
  expect(away([[2000, 1500], [2000, 2000]], 2100, 3500)).toBeCloseTo(100, 6);
  expect(away([[2000, 2000], [2000, 1500]], 2100, 3500)).toBeCloseTo(100, 6);
  const route = tileFlightPath("Miramar", clicks.map(p => pin(p[0], p[1])), scale)!;
  expect(route[0][1]).toBeCloseTo(0, 6);
  expect(route[1][1]).toBeCloseTo(8192, 6);
  expect(tileFlightPath("Miramar", [pin(1, 1)], scale)).toBeNull();
});
