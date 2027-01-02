import { expect, it } from "vitest";
import { compareMarkers, firstRides, isSureSpawn, reviewSpawns, spawnPoints, vehicleKind, type SpawnMatch } from "@/lib/vehicle-spawns/compute";
import { buildCandidates, parseCandidates, parseSpawnDay } from "@/lib/vehicle-spawns/daily";
import { imageMeters, project } from "@/utils/coordinate";

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const start = { _T: "LogMatchStart", _D: at(0) };
const event = (type: string, s: number, x: number, extra = {}) => ({ _T: type, _D: at(s), character: { accountId: "secret", name: "secret" },
  vehicle: { vehicleType: "WheeledVehicle", vehicleId: "Uaz_B_01_C", velocity: 0, isEngineOn: false, healthPercent: 100, location: { x: x * 100, y: 200000 }, ...extra } });
const xs = (events: any[]) => firstRides([...events, start]).map(r => r.x);

it("처음 탄 위치만 남기고 다시 탄 차와 움직였거나 손상된 차를 뺀다", () => {
  const events = [
    event("LogVehicleRide", 60, 1525), event("LogVehicleLeave", 50, 1520),
    event("LogVehicleRide", 10, 1000), event("LogVehicleRide", 11, 1001),
    event("LogVehicleRide", 20, 3000, { velocity: 5 }), event("LogVehicleRide", 21, 3200, { isEngineOn: true }),
    event("LogVehicleRide", 22, 3400, { healthPercent: 80 }), event("LogVehicleRide", 23, 3600, { vehicleType: "TransportAircraft" }),
    event("LogVehicleRide", -5, 3800), event("LogVehicleDamage", 24, 4000), event("LogVehicleRide", 25, 4000),
    event("LogVehicleRide", 26, 1001, { vehicleId: "Dacia_A_01_v2_C" }), event("LogVehicleRide", 27, NaN),
  ];
  expect(xs(events)).toEqual([1000, 4000, 1001]);
  expect(JSON.stringify(firstRides([...events, start]))).not.toContain("secret");
  expect(() => firstRides(events)).toThrow("match start");
  const boat = { vehicleType: "FloatingVehicle", vehicleId: "Boat_PG117_C" };
  expect(xs([event("LogVehicleRide", 1, 100, { ...boat, velocity: 20 }), event("LogVehicleRide", 2, 900, { ...boat, velocity: 200 })])).toEqual([100]);
});

it("차종 코드를 마커 유형으로 나눈다", () => {
  expect(["Uaz_B_01_esports_C", "BP_Mirado_A_03_Esports_C", "BP_PickupTruck_A_esports_C", "BP_Mirado_Open_05_C", "BP_Mirado_A_03_C",
    "BP_Motorglider_C", "BP_Motorglider_Green_C", "Boat_PG117_C", "BP_Porter_C", "BP_Snowmobile_02_C"].map(vehicleKind))
    .toEqual(["Esports", "EsportsMirado", "EsportsPickup", "GoldenMirado", "Land", "Glider", "EsportsGlider", "Boat", "Porter", "Snowmobile"]);
});

const game = (id: number, rides: [string, number, number][]): SpawnMatch =>
  ({ id: String(id), map: "Miramar", type: "official", createdAt: at(0), rides: rides.map(([vehicle, x, y]) => ({ vehicle, x, y, seconds: 1 })) });

it("서로 다른 경기에서 반복된 위치만 지점으로 만들고 입력 순서에 영향받지 않는다", () => {
  const e = "Uaz_B_01_esports_C";
  const games = [game(1, [[e, 1000, 1000], [e, 1002, 1000], [e, 5000, 5000]]), game(2, [[e, 1001, 1000], [e, 5001, 5000]]),
    game(3, [[e, 1000, 1001], ["Uaz_B_01_C", 5000, 5000]])];
  for (const list of [games, [...games].reverse()]) {
    const points = spawnPoints(list, 3);
    expect(points).toMatchObject([{ kind: "Esports", matches: 3, vehicles: { [e]: 4 } }]);
    expect(Math.hypot(points[0].x - 1000, points[0].y - 1000)).toBeLessThan(1.5);
  }
});

it("월드 m를 타일 칸으로 바꿔 마커와 비교하고 관측 없음과 빠진 후보를 구분한다", () => {
  const unit = imageMeters("Miramar");
  const marker = (id: number, type: string, x: number, y: number) => {
    const [lat, lng] = project({ x, y }, unit);
    return { id, type, name: type, x: lng, y: lat };
  };
  const point = (kind: string, x: number) => ({ kind, x, y: 3000, matches: 5, spreadM: 0, vehicles: {} });
  const result = compareMarkers("Miramar",
    [marker(1, "Esports", 7020, 3000), marker(2, "Esports", 4000, 3000), marker(3, "Glider", 7000, 3000), marker(4, "Key", 7000, 3000)],
    [point("Esports", 7000), point("Esports", 1000), point("Land", 2000)]);
  expect(result.markers.map(m => [m.id, m.seen])).toEqual([[1, true], [2, false], [3, false]]);
  expect(result.markers[0].nearestM).toBeCloseTo(20, 6);
  expect(result.markers[2].nearestM).toBeNull();
  expect(result.missing.map(p => p.x)).toEqual([1000]);
});

it("지점 하나는 마커 하나와만 짝짓고 옮긴 뒤에는 검토 목록에서 사라진다", () => {
  const unit = imageMeters("Rondo");
  const tile = (x: number) => { const [y, lng] = project({ x, y: 3000 }, unit); return { x: lng, y }; };
  const point = (kind: string, x: number, matches = 5) => ({ kind, x, y: 3000, matches, spreadM: 0, vehicles: {} });
  const marker = (id: number, type: string, x: number) => ({ id, type, name: type, ...tile(x) });
  const points = [point("Esports", 1000), point("Esports", 1030), point("EsportsGlider", 5000), point("Boat", 7000), point("Boat", 7008, 4), point("Land", 100)];
  const markers = [marker(1, "Esports", 1010), marker(2, "EsportsGlider", 5160), marker(3, "Boat", 7001), marker(4, "Glider", 5000), marker(5, "Garage", 100)];
  const review = reviewSpawns("Rondo", markers, points);
  // 30m 옆의 다른 지점은 빠진 위치로 남고, 8m 옆으로 나뉜 보트는 세지 않는다.
  expect(review.map(r => [r.group, r.type, r.markerId, r.meters && Math.round(r.meters)])).toEqual([
    ["missing", "Esports", undefined, undefined], ["moved", "Esports", 1, 10], ["moved", "EsportsGlider", 2, 160], ["unseen", "Glider", 4, undefined]]);
  expect(review[0].x).toBeCloseTo(tile(1030).x);
  const applied = [...markers.map(m => ({ ...m, ...(review.find(r => r.group === "moved" && r.markerId === m.id) ?? {}), id: m.id })),
    { id: 9, type: "Esports", name: "", x: Math.round(review[0].x), y: Math.round(review[0].y) }];
  expect(reviewSpawns("Rondo", applied, points).map(r => r.group)).toEqual(["unseen"]);
});

it("여러 날을 합칠 때 같은 경기는 한 번만 세고 경기 수에 맞춰 기준을 올린다", () => {
  const e = "Uaz_B_01_esports_C";
  const day = (date: string, from: number, n: number) => ({ version: 1 as const, date,
    matches: Array.from({ length: n }, (_, i) => game(from + i, from + i < 4 ? [[e, 1000, 1000], [e, 3000, 3000]] : [[e, 1000, 1000]])) });
  const few = buildCandidates([day("2026-12-30", 2, 3), day("2026-12-29", 0, 3)], "now");
  expect(few).toMatchObject({ from: "2026-12-29", to: "2026-12-30", maps: { Miramar: { matches: 5, minMatches: 3 } } });
  expect(few.maps.Miramar.points.map(p => p.matches)).toEqual([5, 4]);
  const many = buildCandidates([day("2026-12-30", 0, 500)], "now").maps.Miramar;
  expect([many.minMatches, many.points.length]).toEqual([5, 1]);
  expect(parseCandidates(JSON.parse(JSON.stringify(few)))).toEqual(few);
  expect(() => parseCandidates({ ...few, maps: { Nowhere: few.maps.Miramar } })).toThrow();
  expect(() => parseSpawnDay(day("2026-12-30", 0, 1), "2026-12-29")).toThrow();
});

it("충분히 반복되고 가까운 위치만 한 번에 적용하고 보트와 먼 이동은 사람이 확인하게 남긴다", () => {
  const item = { key: "", group: "moved" as const, type: "Esports", x: 0, y: 0, matches: 20, meters: 50 };
  expect(isSureSpawn(item, 10)).toBe(true);
  for (const change of [{ matches: 19 }, { meters: 51 }, { type: "EsportsBoat" }, { group: "unseen" as const }]) expect(isSureSpawn({ ...item, ...change }, 10)).toBe(false);
  expect(isSureSpawn({ ...item, matches: 9 }, 3)).toBe(false);
});

it("기록 없는 같은 종류 마커가 150m 안에 있는 추가는 한 번에 적용하지 않는다", () => {
  const point = { kind: "Esports", x: 3000, y: 3000, matches: 30, spreadM: 0, vehicles: {} };
  const review = (type: string, x: number) => {
    const [lat, lng] = project({ x, y: 3000 }, imageMeters("Rondo"));
    return reviewSpawns("Rondo", [{ id: 1, type, name: "", x: lng, y: lat }], [point])[0];
  };
  const near = review("Esports", 3074);
  expect([near.group, Math.round(near.nearUnseenM!), isSureSpawn(near, 3)]).toEqual(["missing", 74, false]);
  for (const other of [review("Esports", 3160), review("Glider", 3074), reviewSpawns("Rondo", [], [point])[0]]) {
    expect([other.group, "nearUnseenM" in other, isSureSpawn(other, 3)]).toEqual(["missing", false, true]);
  }
});
