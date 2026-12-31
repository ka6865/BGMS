import { expect, it } from "vitest";
import { awaitingReplayPosition, joinVehicleCluster, sameReplayVehicle, shouldMarkPlayerDeadFromHealth } from "@/lib/replay/replay3dHelpers";

it("기절 중 0과 소생 전 마지막 0은 사망이 아니다", () => {
  const knock = { groggy: [157687], ends: [213374] };
  for (const time of [167391, 213374, 217371, 170000]) {
    expect(shouldMarkPlayerDeadFromHealth([], [], time, 0, 167391, knock)).toBe(false);
  }
  expect(shouldMarkPlayerDeadFromHealth([], [], 220000, 0, 220000, knock)).toBe(true);
});

import { approachDeath, buildReplayTracks, samplePosition } from "@/lib/replay/replayInterpolation";
it("사망 뒤 위치는 버리고 첫 복귀 좌표로 선을 잇지 않는다", () => {
  const position = (relativeTimeMs: number, x: number) => ({ type: "position", relativeTimeMs, name: "P", x, y: 2 });
  const track = buildReplayTracks([position(0, 1), { type: "kill", victim: "P", victimX: 5, victimY: 6, relativeTimeMs: 10 },
    position(12, 999), { type: "create", name: "P", relativeTimeMs: 20 }, position(30, 900)]).get("p");
  expect(samplePosition(track, 25)?.x).toBe(5);
  expect(track?.at(-1)?.lifeStart).toBe(30);
});

it("사망 직전 피격에도 지상 높이를 보존하고 다음 생명까지 보간하지 않는다", () => {
  const track = buildReplayTracks([
    { type: "position", name: "p", relativeTimeMs: 0, x: 1, y: 1, z: 30 },
    { type: "damage", victimName: "p", relativeTimeMs: 2000, x: 3, y: 1, damage: 5 },
    { type: "kill", victim: "p", relativeTimeMs: 8000, victimX: 9, victimY: 1 },
    { type: "position", name: "p", relativeTimeMs: 9000, x: 9, y: 1, z: 31, health: 0 },
    { type: "create", name: "p", relativeTimeMs: 50000 },
    { type: "position", name: "p", relativeTimeMs: 60000, x: 900, y: 1, z: 1000 },
  ]).get("p");
  expect(approachDeath(track, 4000)).toMatchObject({ x: 5, z: 30 });
  expect(samplePosition(track, 8000)?.z).toBe(30);
  expect(approachDeath(track?.filter(p => p.t !== 2000), 4000)?.x).toBe(5);
});

import { buildVehicleTracks, vehicleAt } from "@/lib/replay/replayInterpolation";
it("위치 기록 사이의 짧은 승하차와 사망을 되감아도 재현한다", () => {
  const track = buildVehicleTracks([
    { type: "ride", relativeTimeMs: 100, name: "p", vehicle: "car", vehicleUniqueId: "2" },
    { type: "leave", relativeTimeMs: 150, name: "p" },
    { type: "ride", relativeTimeMs: 200, name: "p", vehicle: "car" },
    { type: "kill", relativeTimeMs: 210, victim: "p" },
  ], 1).get("p");
  expect(vehicleAt(track, 210)?.id).toBeNull();
  expect(vehicleAt(track, 150)?.id).toBeNull();
  expect(vehicleAt(track, 100)?.unique).toBe("2");
  expect(vehicleAt(track, 99)).toBeNull();
});

it("구형 차량은 가까운 동승자와 수송기만 합친다", () => {
  const car = { vehicleId: "UAZ" }, plane = { vehicleId: "C130" };
  const p = { x: 1, y: 1 }, far = { x: 200, y: 1 };
  expect(sameReplayVehicle(car, car, p, p, 1)).toBe(true);
  expect(sameReplayVehicle(car, car, p, far, 1)).toBe(false);
  // 3D 묶음 한계 0.8은 저장 좌표 65.28칸이다. 2D도 같은 경계를 쓴다.
  expect(sameReplayVehicle(car, car, p, { x: 1 + 65.2, y: 1 }, 1)).toBe(true);
  expect(sameReplayVehicle(car, car, p, { x: 1 + 65.4, y: 1 }, 1)).toBe(false);
  expect(sameReplayVehicle(plane, plane, p, far, 1)).toBe(true);
  expect(sameReplayVehicle({vehicleUniqueId:"1"}, {vehicleUniqueId:"2"}, p, p, 1)).toBe(false);
});

import { telemetryImageScale, toCalibratedCoords } from "@/utils/coordinate";
import { mapImageScale, TELEMETRY_TO_HEIGHTMAP } from "@/lib/heightmapCoords";
it.each(["Miramar", "Desert_Main", "미라마", "Taego", "Rondo", "Deston", "Vikendi", "Sanhok"])("%s 좌표는 맵 끝 8160m가 이미지 끝 8192칸에 놓인다", map => {
  expect(toCalibratedCoords(0, 0, map)).toEqual([8192, 0]);
  const [lat, lng] = toCalibratedCoords(8160, 4080, map);
  expect(lng).toBeCloseTo(8192, 6);
  expect(lat).toBeCloseTo(4096, 6);
});

it.each(["Erangel", "Baltic_Main", "에란겔", undefined])("%s 이미지는 1칸이 1m라 좌표를 그대로 쓴다", map => {
  expect(toCalibratedCoords(5664, 2497, map)).toEqual([8192 - 2497, 5664]);
});

it("에란겔 이미지 배율은 2D 좌표와 지형 조회에서 서로 맞는다", () => {
  for (const map of ["Erangel", "Miramar"]) {
    expect(telemetryImageScale(map)).toBeCloseTo(TELEMETRY_TO_HEIGHTMAP * mapImageScale(map), 12);
  }
});

it("승하차와 공격 시점의 좌표를 적용하고 수송기 순간 이동은 제외한다", () => {
  const player = { name: "p", y: 1 };
  const track = buildReplayTracks([
    { ...player, type: "position", relativeTimeMs: 0, x: 1 },
    { ...player, type: "ride", relativeTimeMs: 100, x: 9, vehicle: "UAZ" },
    { ...player, type: "leave", relativeTimeMs: 300, x: 31, vehicle: "UAZ" },
    { type: "damage", relativeTimeMs: 400, attackerName: "P", attackerX: 32, attackerY: 1, damage: 2 },
    { ...player, type: "ride", relativeTimeMs: 500, x: 5000, vehicle: "C130" },
    { ...player, type: "position", relativeTimeMs: 1000, x: 33 },
  ]).get("p");
  expect(track?.map(p => p.x)).toEqual([1, 9, 31, 32, 33]);
});

import { readReplayView, replayViewUrl, setReplayMoment, parseReplayStartMs } from "@/lib/pubg-analysis/replay3dRequest";
it.each([null, "Miramar"])("화면 전환 %s에서 경기와 추적 대상을 구분한다", map => {
  const url = new URL(replayViewUrl(map, "abc", "A", "steam", 15345, 8, "B&2"), "https://example.test");
  expect(url.searchParams.get(map ? "playback" : "matchId")).toBe("abc");
  expect(parseReplayStartMs(url.searchParams.get("t"))).toBe(15345);
  expect(url.searchParams.get("follow")).toBe("B&2");
  expect(url.searchParams.get("speed")).toBe("8");
});

it("이어 보기에서 처음 URL보다 현재 추적 선수를 우선한다", () => {
  const params = new URLSearchParams("follow=A&speed=2");
  setReplayMoment(params, 15001, 4, "B");
  expect(Object.fromEntries(params)).toEqual({follow:"B",speed:"4",t:"15.001"});
  setReplayMoment(params, 15001, 4, null);
  expect(params.get("follow")).toBe("");
});

it("시작 수송기는 첫 관측 거리가 멀어도 한 대로 그린다", () => {
  const a = { name: "A", vehicleId: "DummyTransportAircraft_C", x: 0, z: 3 };
  const clusters = [joinVehicleCluster([], a).cluster];
  expect(joinVehicleCluster(clusters, { ...a, name: "B", x: 10 }).seat).toBe(1);
  expect(joinVehicleCluster(clusters, { ...a, name: "C", x: 10, vehicleId: "RedeployAircraft_C" }).seat).toBe(0);
});

import { canFollowPosition } from "@/lib/replay/replayCamera";
it("복귀 대기 중에는 카메라와 시야 기준 좌표가 없다", () => {
  expect(canFollowPosition({isDead:false, awaitingPosition:true})).toBe(false);
  expect(canFollowPosition({isDead:true})).toBe(false);
  expect(canFollowPosition({isDead:false})).toBe(true);
});

it("위치 보기와 교전 시점이 복귀 이전 좌표를 사용하지 않는다", () => {
  const player = { name:"p", color:"red", waypoints:[], deathTimes:[1,5], redeployTimes:[2,6],
    track:[{t:4, x:3, y:3, lifeStart:4}] };
  expect([1,2,3,4,5,6,2].map(t => awaitingReplayPosition(player,t)))
    .toEqual([false,true,true,false,false,true,true]);
});

it("첫 좌표가 오기 전에는 미래 위치를 미리 그리지 않는다", () => {
  const player = { name: "p", color: "red", waypoints: [{ t: 741, x: 5, y: 8, z: 1200 }] };
  expect([0, 741, 740].map(t => awaitingReplayPosition(player, t))).toEqual([true, false, true]);
});

it.each([null, "Erangel"])("모드 전환 시 자유 시점과 유효한 반복·필터를 보존한다 %s", map => {
  const view = { center: { lat: 4200, lng: 3100 }, hidden: ["A&B", "C"], zone: false, loop: { start: 5000, end: 20000 } };
  const query = (follow: string | null) => new URL(replayViewUrl(map, "m", "n", "steam", 7900, 2, follow, view), "https://example.test").search;
  expect(readReplayView(query(null), 21000)).toEqual(view);
  expect(readReplayView(query("C"), 21000).center).toBeUndefined();
  expect(readReplayView(query(null), 19000).loop).toBeNull();
  expect(readReplayView("follow=&center=,9000&loop=0&t=16", 50000)).toEqual({ hidden: [], zone: true, loop: null });
});

it("추적 선수는 복원과 공유에서 대소문자가 달라도 숨기지 않는다", () => {
  expect(readReplayView("follow=Me&hide=me&hide=Enemy", 1000).hidden).toEqual(["Enemy"]);
  const params = new URLSearchParams();
  setReplayMoment(params, 10, 1, "Me", { hidden: ["ME", "A"], loop:null, zone:true });
  expect(params.getAll("hide")).toEqual(["A"]);
});

it("차량 ID가 있거나 하차가 누락되거나 하차 거리가 모호하면 임의로 구분하지 않는다", () => {
  const rides = ["a", "b", "c", "d"].map(name => ({
    type: "ride", relativeTimeMs: 0, name, vehicle: "Urus", x: 10, y: 10,
  }));
  const tracks = buildVehicleTracks([
    ...rides,
    { type: "position", relativeTimeMs: 500, name: "d", vehicleId: "Urus", vehicleUniqueId: "real" },
    { ...rides[0], type: "leave", relativeTimeMs: 2000, x: 100 },
    { ...rides[3], type: "leave", relativeTimeMs: 2000, x: 200 },
    { ...rides[1], type: "leave", relativeTimeMs: 3000, x: 130 },
  ], 1);
  for (const name of ["a", "b", "c"]) expect(vehicleAt(tracks.get(name), 1000)?.unique).toBeNull();
  expect(vehicleAt(tracks.get("d"), 1000)?.unique).toBe("real");
});
