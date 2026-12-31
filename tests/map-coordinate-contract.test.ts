import { describe, expect, it } from "vitest";
import { markerPreview, markerSpace, tileVersions } from "@/lib/markerCoordinates";
import { imageMeters, phasesInMeters, project, unproject } from "@/utils/coordinate";
import { auditMaps, worldMeters } from "@/lib/pubg-analysis/coordinateAudit";
import { checkAnchors } from "@/lib/pubg-analysis/mapAnchors";
import { inferVehicleGroups, isSeatChange } from "@/lib/replay/vehicleGroups";
import { collectMoments } from "@/components/replay/ReplayMoments";
import { metersPerUnit } from "@/lib/replay/replayCamera";
import { elevationAt } from "@/hooks/useTerrain";

it.each(auditMaps)("%s 월드·지도 좌표, 거리, 북서 원점을 보존한다", map => {
  const size = worldMeters(map), scale = imageMeters(map);
  const side = map === "Erangel" ? 8160 : 8192;
  expect(size).toBe(map === "Sanhok" ? 4080 : 8160);
  expect(project({ x: size, y: size / 2 }, scale)).toEqual([8192 - side / 2, side]);
  for (const p of [{ x:0, y:0 }, { x:99.7, y:354.9 }, { x:size, y:size }]) {
    const [lat, lng] = project(p, scale);
    const q = unproject({ lat,lng }, scale);
    expect(Math.hypot(p.x-q.x, p.y-q.y)).toBeLessThan(1e-9);
  }
});

it("지원 목록 밖인 맵을 임의 보정하지 않고 신규 자기장의 단위를 우선한다", () => {
  expect(() => imageMeters("foo")).toThrow();
  expect(imageMeters("사녹")).toBe(imageMeters("Savage_Main"));
  const late = [{ x: 100, y: 400, radius: 500 }];
  expect(phasesInMeters(late, "cm")[0]).toEqual({ x:1, y:4, radius:5 });
  expect(phasesInMeters(late, "m")).toEqual(late);
  expect(phasesInMeters(late, "inches")).toEqual([]);
});

it("사녹의 차량 탑승·좌석 교환은 리플레이 두 칸을 1m로 취급한다", () => {
  const a = { x: 40, y: 40, vehicle: "Uaz", relativeTimeMs: 0 };
  const b = { ...a, x: 49, relativeTimeMs: 100 };
  expect(isSeatChange(a,b,metersPerUnit("사녹"))).toBe(true);
  expect(isSeatChange(a,b,metersPerUnit("Miramar"))).toBe(false);
  const rides = [a,{ ...a, x:55 }].map((p,i) => ({ ...p, type:"ride", name:String(i) }));
  const events = [...rides, ...rides.map(p => ({ ...p, type:"leave",relativeTimeMs:1500 }))];
  const groups = inferVehicleGroups(events,0.5);
  expect(groups.get(rides[0])).toBeTruthy();
  expect(groups.get(rides[0])).toBe(groups.get(rides[1]));
  expect(inferVehicleGroups(events,1).size).toBe(0);
});

it("높이 미로딩과 에란겔 여백은 0을 반환하지 않는다", () => {
  expect(elevationAt(null,"Miramar",1000,1000)).toBeNull();
  expect(elevationAt({} as HTMLImageElement,"Erangel",10,8161)).toBeNull();
});

describe("마커 반입", () => {
  const marker = { layer: "Garage", x:50, y:8192 };
  const doc = { mapId:"Erangel", tileVersion:tileVersions.Erangel, coordinates:markerSpace, markers:[marker] };
  const read = (v: unknown) => markerPreview(v,"Erangel",["Garage"]);
  it("경계 칸을 그대로 두고 규격이 없는 파일은 별도로 표시한다", () => {
    expect(read(doc).markers[0].x).toBe(50);
    expect(read([{ ...marker,type:"Garage" }]).legacy).toBe(true);
  });
  it("다른 축, 타 맵, 손상 파일을 배제한다", () => {
    for (const bad of [{ ...doc,tileVersion:"old" }, { ...doc,mapId:"Miramar" }, { ...doc,coordinates:{ ...markerSpace, yAxis:"south" } },
      ...[{x:-1},{ y:8193 },{x:"12"},{x:NaN},{map_id:"Taego"},{type:"wrong"},{unit:"m"}]
        .map(change => [{ ...marker,type:"Garage",...change }])]) expect(() => read(bad)).toThrow();
  });
});

const points = [[4000,4000],[800,800],[7000,7000],[7000,800],[800,7000]].flatMap(([x,y],k) =>
  [0,1,2,3].map(i => ({ id: k+"-"+i, x:x+i*8, y:y+i*8, tileX:x+i*8+20, tileY:y+i*8+30,
    role:i<2 ? "fit" : "check", uncertaintyM:1, evidence:"fixture" })));
const sample = { map:"Miramar",gameVersion:"test",tileVersion:"test",points };
it("별도 검증점만으로 후보를 평가하고 점이 겹치거나 빠진 경우 개선을 확정하지 않는다", () => {
  expect(() => checkAnchors({ ...sample,points:points.map((p,i) => i===2 ? {...p,x:4001,y:4001} : p) })).toThrow(/겹칩니다/);
  const result = checkAnchors(sample);
  expect(result.candidate).toEqual({ scale:1, ox:-20, oy:-30 });
  expect(result.improves).toBe(true);
  expect(result.results).toHaveLength(10);
  const changed = checkAnchors({ ...sample,points:points.map((p,i)=>i===3?{...p,tileX:p.tileX-100}:p) });
  expect(changed.candidate).toEqual(result.candidate);
  expect(changed.improves).toBe(false);
  expect(checkAnchors({ ...sample,points:points.slice(1) }).candidate).toBeNull();
  expect(() => checkAnchors({ ...sample,points:[...points,points[0]] })).toThrow();
});

it("구버전 타일의 기준점은 수치를 계산하되 현행 타일과 다르다고 표시한다", () => {
  expect(checkAnchors(sample)).toMatchObject({ improves: true, tileMatches: false, currentTile: tileVersions.Miramar });
  expect(checkAnchors({ ...sample, tileVersion: tileVersions.Miramar }).tileMatches).toBe(true);
});

describe("사녹 구형 차량 구분", () => {
  const rider = (name: string, seatIndex: number | undefined, xs: number[], leave = 40000): any[] => [
    { type: "ride", name, seatIndex, vehicle: "Uaz", relativeTimeMs: 0, x: xs[0], y: 2000 },
    { type: "position", name, vehicleId: "Uaz", relativeTimeMs: 13000, x: xs[1], y: 2000 },
    { type: "leave", name, seatIndex, vehicle: "Uaz", relativeTimeMs: leave, x: xs[2], y: 2000 },
  ];
  const groupsOf = (...riders: any[][]) => {
    const groups = inferVehicleGroups(riders.flat().sort((a, b) => a.relativeTimeMs - b.relativeTimeMs), 0.5);
    return riders.map(r => groups.get(r[1]));
  };
  it.each([
    ["좌석과 궤적", 0, 1520], ["좌석", 0, 1200], ["궤적", undefined, 1520],
  ] as const)("%s이 어긋난 두 운전자를 나눈다", (_, seat, x) => {
    const [a, b] = groupsOf(rider("a", seat, [1000, 1200, 2200]), rider("b", seat, [1010, x, 2214]));
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });
  it("동승자는 자기 운전자와 묶고 다른 차와 섞지 않는다", () => {
    const [a, b, c] = groupsOf(rider("a", 0, [1000, 1200, 2200]), rider("b", 0, [1010, 1520, 2214], 40100),
      rider("c", 1, [1002, 1202, 2204], 40200));
    expect(c).toBe(a);
    expect(b).not.toBe(a);
  });
  it("위치 기록 시각이 어긋나도 입력 순서와 관계없이 두 차량으로 나눈다", () => {
    const at = (type: string, name: string, s: number, x: number, seatIndex = name === "a" ? 0 : 1) =>
      ({ type, name, seatIndex, vehicle: "Uaz", vehicleId: "Uaz", relativeTimeMs: s * 1000, x, y: 2000 });
    const a = [at("ride", "a", 0, 1000), at("position", "a", 13, 1850), at("leave", "a", 40, 2100)];
    const b = [at("ride", "b", 0, 1010), at("position", "b", 9, 1450), at("position", "b", 18, 1310), at("leave", "b", 40, 2114)];
    for (const [p, q] of [groupsOf(a, b), groupsOf(b, a)]) {
      expect(p).toBeTruthy();
      expect(q).toBeTruthy();
      expect(p).not.toBe(q);
    }
  });
  it("하차 기록이 없는 동승자는 후보 차량이 하나일 때만 묶는다", () => {
    const a = rider("a", 0, [1000, 1200, 2200]), b = rider("b", 0, [1010, 1520, 2220], 41000);
    const c = rider("c", 1, [1002, 1202, 0]).slice(0, 2);
    const [ga, gb, gc] = groupsOf(a, b, c);
    expect(ga).toBeTruthy();
    expect(gb).not.toBe(ga);
    expect(gc).toBe(ga);
    expect(groupsOf(c, b, a)[0]).toBe(groupsOf(c, b, a)[2]);
    // 두 운전자의 좌석만 겹치고 궤적이 같으면 어느 차인지 정할 수 없다.
    const [d, e, f] = groupsOf(a, rider("b", 0, [1010, 1200, 2220], 41000), c);
    expect(d).not.toBe(e);
    expect(f).toBeUndefined();
    // 운전자와 같은 좌석을 차지한 탑승자는 그 차의 동승자가 아니다.
    expect(groupsOf(a, b, rider("c", 0, [1002, 1202, 0]).slice(0, 2))[2]).toBeUndefined();
    expect(groupsOf(a, c)).toEqual([undefined, undefined]);
  });
  it("자리를 맞바꾼 동승자는 같은 차량으로 유지한다", () => {
    const swap = (name: string, from: number, to: number) => {
      const [ride, position, leave] = rider(name, from, [1000, 1200, 2200]);
      return [ride, position,
        { ...leave, relativeTimeMs: 20000, x: 1500 }, { ...ride, seatIndex: to, relativeTimeMs: 20100, x: 1501 },
        { ...leave, seatIndex: to }];
    };
    const [a, b] = groupsOf(swap("a", 0, 1), swap("b", 1, 0));
    expect(a).toBeTruthy();
    expect(b).toBe(a);
  });
  it("새 차량에만 고유 ID가 있으면 하차와 탑승을 모두 남긴다", () => {
    const base = { name: "a", isTeam: true, seatIndex: 0, vehicle: "Uaz", y: 2000 };
    const leave = { ...base, type: "leave", relativeTimeMs: 1000, x: 1000 };
    const ride = { ...base, type: "ride", relativeTimeMs: 1200, x: 1008 };
    const kinds = (...events: any[]) => collectMoments(events, [], 5000, 0.5).map(m => m.kind);
    expect(kinds(leave, { ...ride, vehicleUniqueId: "7" })).toEqual(["leave", "ride"]);
    expect(kinds({ ...leave, vehicleUniqueId: "7" }, { ...ride, vehicleUniqueId: "7" })).toEqual([]);
    expect(kinds(leave, { ...ride, seatIndex: 1 })).toEqual([]);
  });
});
