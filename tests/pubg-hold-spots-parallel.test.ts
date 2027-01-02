import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectHoldSpots } from "../scripts/collect_hold_spots";
import { saveReplay } from "../scripts/holdSpotRecent";
import { emptyDailyFile, type DailyHoldFile } from "@/lib/hold-spots/daily";

const store = vi.hoisted(() => ({ downloadFromR2: vi.fn(), uploadToR2: vi.fn(), uploadRecoveryObjectToR2: vi.fn() }));
vi.mock("@/lib/pubg-analysis/r2Service", () => store);

const id = "ea3e32bc-c513-4541-bebe-8d93e9680bd2";
const date = "2026-12-29";
const v2 = "hold-spots/v2/daily/" + date + ".json";
const v3 = "hold-spots/v3/daily/" + date + ".json";
const spawns = "vehicle-spawns/v1/daily/" + date + ".json";
const now = Date.parse(date + "T00:00:00Z");
const at = (s: number) => new Date(now + 1000 * s).toISOString();
const asset = "https://telemetry-cdn.pubg.com/steam/a-telemetry.json";
const game = {
  data: { id, attributes: { mapName: "Baltic_Main", gameMode: "solo", matchType: "official", createdAt: at(0) },
    relationships: { assets: { data: [{ type: "asset", id: "a" }] } } },
  included: [
    { type: "asset", id: "a", attributes: { URL: asset } },
    ...[1, 2].map(i => ({ type: "participant", attributes: { stats: { playerId: "account." + i, winPlace: i } } })),
  ],
};
const events = [
  { _T: "LogMatchDefinition", MatchId: "match.bro.official.steam." + id },
  { _T: "LogMatchStart", _D: at(0) },
  { _T: "LogPhaseChange", phase: 3, _D: at(10) },
  { _T: "LogPhaseChange", phase: 4, _D: at(100) },
  ...Array.from({ length: 12 }, (_, i) => [1, 2].map(teamId => ({
    _T: "LogPlayerPosition", _D: at(10 + i * 10),
    character: { teamId, accountId: "account." + teamId, location: { x: 30000 * teamId, y: 100 }, health: 100 },
  }))).flat(),
  ...["Uaz_B_01_esports_C", "Uaz_B_01_C"].map(vehicleId => ({ _T: "LogVehicleRide", _D: at(5), character: { accountId: "account.1", name: "secret" },
    vehicle: { vehicleType: "WheeledVehicle", vehicleId, velocity: 0, isEngineOn: false, healthPercent: 100, location: { x: 123400, y: 567800 } } })),
  { _T: "LogMatchEnd", _D: at(121) },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("PUBG_API_KEY", "fixture");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  store.downloadFromR2.mockResolvedValue(null);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/samples")) return Response.json({ data: { relationships: { matches: { data: [{ id }] } } } });
    if (url.endsWith("/matches/" + id)) return Response.json(game);
    if (url === asset) return Response.json(events);
    throw new Error("unexpected request");
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function run() {
  const task = collectHoldSpots(["--write"]);
  await vi.advanceTimersByTimeAsync(7000);
  await task;
}

describe("parallel hold-spot collection", () => {
  it("downloads one telemetry for every daily file, then skips them all on retry", async () => {
    await run();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === asset)).toHaveLength(1);
    const files = new Map(store.uploadToR2.mock.calls.map(([k, body]) => [k, body]));
    expect([...files.keys()]).toEqual([v2, v3, spawns]);
    const legacy = JSON.parse(files.get(v2));
    const next = JSON.parse(files.get(v3));
    expect(legacy.version).toBe(2);
    expect(legacy.cohorts["Erangel|official|1|tpp"].metrics).toBeUndefined();
    expect(next.cohorts["Erangel|official|1|tpp"].metrics["1:0"]).toEqual([1, 111, 0, 0]);
    expect(JSON.parse(files.get(spawns)).matches).toEqual([{ id, map: "Erangel", type: "official", createdAt: at(0),
      rides: [{ vehicle: "Uaz_B_01_esports_C", x: 1234, y: 5678, seconds: 5 }] }]);
    store.downloadFromR2.mockImplementation(async k => files.get(k) ?? null);
    await run();
    expect(store.uploadToR2).toHaveBeenCalledTimes(3);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === asset)).toHaveLength(1);
  });

  it("does not block v2 or overwrite corrupt v3", async () => {
    store.downloadFromR2.mockImplementation(async k => k === v3 ? "invalid" : null);
    await run();
    expect(store.uploadToR2.mock.calls.map(([key]) => key)).toEqual([v2, spawns]);
    expect(console.warn).toHaveBeenCalled();
  });

  it("keeps v2 published data independent of a v3 upload failure", async () => {
    store.uploadToR2.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
    await run();
    expect(store.uploadToR2.mock.calls.map(([key]) => key)).toEqual([v2, v3, spawns]);
    expect(console.warn).toHaveBeenCalled();
  });

  it("keeps hold spots when the vehicle spawn file is corrupt or cannot be saved", async () => {
    store.downloadFromR2.mockImplementation(async k => k === spawns ? "invalid" : null);
    await run();
    expect(store.uploadToR2.mock.calls.map(([key]) => key)).toEqual([v2, v3]);
    store.downloadFromR2.mockResolvedValue(null);
    store.uploadToR2.mockReset().mockImplementation(async k => { if (k === spawns) throw new Error("offline"); });
    await run();
    expect(store.uploadToR2.mock.calls.map(([key]) => key)).toEqual([v2, v3, spawns]);
  });

  it("restores only a missing v3 day using create-only writes and checks its contents", async () => {
    const original: DailyHoldFile = emptyDailyFile(date, 2);
    original.matchIds.push(id);
    original.cohorts["Erangel|official|1|tpp"] = { matches: 1, cells: {}, cellMatches: {} };
    const next: DailyHoldFile = { ...original, version: 3 };
    store.downloadFromR2.mockResolvedValueOnce(JSON.stringify(original)).mockResolvedValueOnce(JSON.stringify(next));
    await saveReplay(next);
    expect(store.uploadRecoveryObjectToR2).toHaveBeenCalledWith(v3, JSON.stringify(next));
    expect(store.uploadToR2).not.toHaveBeenCalled();
    store.downloadFromR2.mockResolvedValueOnce(JSON.stringify(original)).mockResolvedValueOnce("{}");
    await expect(saveReplay(next)).rejects.toThrow("verification failed");
  });
});
