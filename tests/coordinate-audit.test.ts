import { afterEach, describe, expect, it, vi } from "vitest";
import { auditMaps, comparePoints, imageMeters, replacePoint, project, readCoordinateAudit, worldMeters } from "@/lib/pubg-analysis/coordinateAudit";
import { toCalibratedCoords } from "@/utils/coordinate";
import { metersPerUnit } from "@/lib/replay/replayCamera";

const when = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const start = { _T: "LogMatchStart", mapName: "Desert_Main", _D: when(0) };
const attacker = { accountId: "fake-account", location: { x: 12111, y: 31000 } };
const shot = { _T: "LogPlayerAttack", attackId: 12, attacker, _D: when(10),
  vehicle: { vehicleId: "MortarPawn_C", location: { x: 12100, y: 31000 } } };
const damage = { _T: "LogPlayerTakeDamage", attacker, attackId: 12, _D: when(20),
  damageCauserName: "Mortar_Projectile_C", victim: { location: { x: 12000, y: 50000 } } };
const debris = { character: attacker, _T: "LogObjectDestroy", _D: when(21), damageCauserName: "Mortar_Projectile_C",
  objectLocation: { x: 45000, y: 16000 } };

describe("좌표 교차검증", () => {
  it("본체 좌표와 발사자·공격 ID를 사용하고 파괴물과 드롭을 피해에서 분리한다", () => {
    const audit = readCoordinateAudit([start, damage, shot, debris, { ...debris, character: { accountId: "other" } }, { ...debris, _D: when(90) },
      { ...damage, _T: "LogVehicleDamage", vehicle: { location: { x: 200, y: 300 } } },
      { ...damage, attacker: { accountId: "other" } }, { ...damage, _D: when(5) }, { ...damage, _D: when(71) },
      { _T: "LogItemDrop", character: attacker, _D: when(76) },
      { _T: "LogItemDrop", character: { ...attacker, accountId: "other" }, _D: when(76) }]);
    expect(audit.unmatched).toBe(3);
    const s = audit.shots[0];
    expect(s.origin).toEqual({ x: 121, y: 310 });
    expect(s.hits.map(e => e.kind)).toEqual(["플레이어", "차량"]);
    expect(s.drops).toHaveLength(1);
    expect(s.candidates).toHaveLength(1);
    expect(s.linkable).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("fake-account");
  });
  it("발사자 누락과 공격 ID 중복을 구분한다", () => {
    const { shots } = readCoordinateAudit([start, shot, shot, { ...shot, attacker: {} }, debris]);
    expect(shots.map(s => s.candidates?.length)).toEqual([1, 1, undefined]);
  });
  it("중복 공격, 본체 누락과 경계 밖 위치는 확정하지 않는다", () => {
    const audit = readCoordinateAudit([start, shot, shot, damage,
      { ...shot, vehicle: { vehicleId: "MortarPawn_C" } },
      { ...shot, vehicle: { ...shot.vehicle, location: { x: 816100, y: 1 } } }]);
    expect(audit.shots.every(s => !s.hits.length)).toBe(true);
    expect(audit.shots[0].linkable).toBe(false);
    expect(audit.skipped).toBe(2);
    expect(audit.unmatched).toBe(1);
    expect(() => readCoordinateAudit([start, start])).toThrow();
    expect(() => readCoordinateAudit([start], "Baltic_Main")).toThrow();
    expect(() => readCoordinateAudit([{ ...start, mapName: "Range_Main" }])).toThrow();
  });
  it("같은 거리에서 방향만 다를 때도 점간 오차를 보존한다", () => {
    const v = { origin: { x: 0, y: 0 }, target: { x: 300, y: 0 } };
    expect(comparePoints(v).miss).toBeNull();
    expect(comparePoints({ ...v, observed: { x: 0, y: 300 }, ping: 301 })).toMatchObject({
      planned: 300, actual: 300, miss: Math.hypot(300, 300), pingDelta: -1,
    });
  });
  it.each(auditMaps)("%s 검증점이 리플레이의 북서 기준과 일치한다", map => {
    const p = { x: 1000, y: 1200 }, u = metersPerUnit(map);
    expect(worldMeters(map)).toBe(map === "Sanhok" ? 4080 : 8160);
    const tile = project(p, imageMeters(map));
    const replay = toCalibratedCoords(p.x / u, p.y / u, map);
    expect(tile[0]).toBeCloseTo(replay[0], 9);
    expect(tile[1]).toBeCloseTo(replay[1], 9);
  });
});

const mocks = vi.hoisted(() => ({ auth: vi.fn(), role: vi.fn() }));
vi.mock("@/utils/supabase/guard", () => ({ withAuthGuard: mocks.auth }));
vi.mock("@/lib/admin-agent/logging", () => ({ verifyAdminRole: mocks.role }));
import { POST } from "@/app/api/admin/coordinates/route";

const request = (id = "sample") => new Request("http://local/api/admin/coordinates", {
  method: "POST", body: JSON.stringify({ platform: "steam", matchId: id }),
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("인증 및 역할 확인, 요청 검증이 끝나기 전에는 외부 조회를 하지 않는다", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  mocks.auth.mockResolvedValueOnce({ error: new Response(null, { status: 401 }) }).mockResolvedValue({ user: { id: "admin" } });
  mocks.role.mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValue(null);
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(403);
  expect((await POST(request("../other"))).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

it("공식 경기와 원본의 관계를 확인하고 비식별 결과만 응답한다", async () => {
  mocks.auth.mockResolvedValue({ user: { id: "admin" } });
  mocks.role.mockResolvedValue(null);
  vi.stubEnv("PUBG_API_KEY", "fixture-test-key");
  const match = { data: { id: "sample", attributes: { createdAt: new Date().toISOString(), mapName: "Desert_Main" },
    relationships: { assets: { data: [{ id: "asset", type: "asset" }] } } },
    included: [{ type: "asset", id: "asset", attributes: { URL: "https://telemetry-cdn.pubg.com/a/asset-telemetry.json" } }] };
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  for (const id of ["different", "sample"]) {
    fetcher.mockResolvedValueOnce(Response.json(match)).mockResolvedValueOnce(Response.json([
      { _T: "LogMatchDefinition", MatchId: "match.steam." + id }, start, shot, damage,
    ]));
    const result = await POST(request());
    expect(result.status).toBe(id === "sample" ? 200 : 502);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.text()).not.toContain("fake-account");
  }
  expect(fetcher.mock.calls[1][1].headers).toBeUndefined();
});

import { auditCsv } from "@/app/admin/coordinates/report";
it("출발·목표 변경 시 이전 핑과 관측점을 지우고 CSV에서는 미측정과 0을 구분한다", () => {
  const p = { x: 2, y: 3 };
  const row = { origin: p, target: p, observed: p, setting: 200, ping: 0 };
  expect(replacePoint(row, "origin", p)).toEqual({ origin: p });
  expect(replacePoint(row, "target", p)).toEqual({ origin: p, target: p });
  const [header, data] = auditCsv([{ ...row, source: "수동", map: "Erangel", height: null, predicted: null }]).split("\r\n");
  const cols = header.split(",");
  const values = data.split(",");
  expect(values).toHaveLength(cols.length);
  expect(values[cols.indexOf("연결피해수")]).toBe("");
  expect(values[cols.indexOf("표시핑_m")]).toBe("0");
  expect(values[cols.indexOf("설정상태")]).toBe("자료 없음");
});

import snapshot from "@/app/admin/coordinates/distance-snapshot.json";
import { distanceSamples, summarizeDistances } from "@/lib/pubg-analysis/distanceAudit";

const shooter = { accountId: "a", location: { x: 100, y: 150, z: 0 } };
const victim = { accountId: "b", location: { x: 3100, y: 150, z: 4000 } };
const down = { _T: "LogPlayerMakeGroggy", distance: 5000, damageTypeCategory: "Damage_Gun", attacker: shooter, victim };

it.each(auditMaps)("%s 총기 기절은 cm와 높이차를 반영하고 경계 거리를 한 번만 센다", map => {
  const s = summarizeDistances([distanceSamples([down], map, worldMeters(map))]);
  expect(s.after?.max).toBeCloseTo(0, 9);
  expect(s.flat?.mean).toBe(20);
  expect(s.roundTrip?.max).toBeCloseTo(0, 9);
  expect(s.ranges.map(r => r.count)).toEqual([0,1,0,0,0]);
  expect(s.ranges[0].after).toBeNull();
  expect(s.before!.mean > 0.01).toBe(map !== "Erangel");
});

it("처치와 기절을 분리하고 고도 누락, 본인 피해, 비총기, 잘못된 값을 제외한다", () => {
  const s = readCoordinateAudit([start, down,
    { ...down, victim: shooter }, { ...down, distance: -1 }, { ...down, distance: "5000" },
    { ...down, victim: { ...victim, location: { x: 3100, y: 150 } } },
    { ...down, damageTypeCategory: "Damage_Explosion" },
    { _T: "LogPlayerKillV2", killer: shooter, victim, killerDamageInfo: { distance: 6000, damageTypeCategory: "Damage_Gun" } },
  ]).distances;
  expect(s).toMatchObject({ count: 1, invalid: 4, other: 1, killCount: 1, kill: { p95: 10 } });
  expect(s.after!.max).toBeLessThan(1e-9);
});

it("여러 경기의 백분위는 개별 표본에서 계산하고 저장된 전장 합계가 일치한다", () => {
  const group = (n: number) => distanceSamples(Array.from({ length:n }, (_,i) => ({ ...down, distance: 5000 + i * 100 })), "Erangel", 8160);
  const s = summarizeDistances([group(19), group(1)]);
  expect(s.raw).toMatchObject({ p95: 17, median: 8.5, max: 18 });
  for (const key of ["count", "games", "other", "invalid", "killCount", "excludedKills"] as const) {
    expect(snapshot.all[key]).toBe(auditMaps.reduce((n,m) => n + snapshot[m][key], 0));
  }
  for (const m of auditMaps) {
    expect(snapshot[m].ranges.reduce((n,r) => n+r.count,0)).toBe(snapshot[m].count);
  }
});

import { auditDistanceFiles } from "@/lib/pubg-analysis/coordinateAudit";
it("원본 일괄 검증은 경기 ID 중복과 잘못된 파일을 제외하고 전장별로 집계한다", async () => {
  const file = (id: string, mapName: string) => new File([JSON.stringify([
    { _T: "LogMatchDefinition", MatchId: "match.steam." + id }, { ...start, mapName }, down,
  ])], "test.json");
  const a = file("a", "Desert_Main");
  const result = await auditDistanceFiles([a, a, file("b", "Tiger_Main"), new File(["{"], "bad.json")]);
  expect(result).toMatchObject({ duplicates: 1, failed: 1, snapshot: {
    all: { games: 2, count: 2 }, Miramar: { count: 1 }, Taego: { count: 1 }, Erangel: { count: 0, after: null },
  } });
  await expect(auditDistanceFiles([file("", "Desert_Main")])).rejects.toThrow();
});

it("단일 파일도 경기 정의가 둘 이상이면 표본을 합치지 않고 거부한다", () => {
  const def = (id: string) => ({ _T: "LogMatchDefinition", MatchId: "match.steam." + id });
  const off = { ...down, distance: 25000 };
  expect(() => readCoordinateAudit([def("a"), def("b"), start, down, off])).toThrow("여러 개");
  expect(readCoordinateAudit([def("a"), start, down]).distances).toMatchObject({ games: 1, count: 1 });
});

it("경기 시작 전과 종료 후의 전투는 단일·일괄 검증 모두 거리 통계에서 제외한다", async () => {
  const kill = { _T: "LogPlayerKillV2", killer: shooter, victim, killerDamageInfo: { distance: 5000, damageTypeCategory: "Damage_Gun" } };
  const off = { ...down, distance: 25000 };
  const events = [{ _T: "LogMatchDefinition", MatchId: "match.steam.a" }, start, { ...off, _D: when(-1) },
    { ...down, _D: when(0) }, { ...down, _D: when(30) }, { _T: "LogMatchEnd", _D: when(30) },
    { ...off, _D: when(31) }, { ...kill, _D: when(31) }];
  const expected = { count: 2, invalid: 2, killCount: 0, excludedKills: 1 };
  const single = readCoordinateAudit(events).distances;
  expect(single).toMatchObject(expected);
  expect(single.raw!.max).toBeLessThan(1e-9);
  const { snapshot: all } = await auditDistanceFiles([new File([JSON.stringify(events)], "a.json")]);
  expect(all.Miramar).toMatchObject(expected);
  // 종료 기록이 없는 원본은 시작 시각만 확인한다.
  expect(readCoordinateAudit(events.filter(e => e._T !== "LogMatchEnd")).distances).toMatchObject({ count: 3, invalid: 1 });
});
