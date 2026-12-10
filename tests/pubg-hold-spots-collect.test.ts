import { describe, expect, it } from "vitest";
import maps from "@/lib/hold-spots/maps.json";
import { matchHolds, parseGameMode } from "@/lib/hold-spots/compute";
import { addMatch, emptyDailyFile, evaluateCohort, parseDailyFile, type DailyCohort } from "@/lib/hold-spots/daily";
import { buildPublicHoldSpots, parsePublicHoldSpots, selectHoldSpots } from "@/lib/hold-spots/snapshot";
import { SUPPORTED_MAP_IDS } from "@/lib/map-ids";
import { MAP_IDS, MAP_SIZES } from "@/lib/pubg-analysis/constants";

const START = Date.UTC(2026, 11, 1);
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const ID = "0a211f35-99c9-4919-b5d5-626dc556026c";

type Player = { team: number; account: string; x: number; y: number; downed?: boolean; until?: number };

function source(players: Player[], options: { gameMode?: string; rawMap?: string; places?: Record<number, number>; circle?: { x: number; y: number; r: number } } = {}) {
  const rawMap = options.rawMap ?? "Baltic_Main";
  const events: any[] = [
    { _T: "LogMatchStart", _D: at(0), mapName: rawMap },
    { _T: "LogPhaseChange", _D: at(20), phase: 3 },
    { _T: "LogPhaseChange", _D: at(140), phase: 4 },
    { _T: "LogMatchEnd", _D: at(200) },
  ];
  if (options.circle) {
    events.push({ _T: "LogGameStatePeriodic", _D: at(10), gameState: { poisonGasWarningPosition: { x: options.circle.x, y: options.circle.y }, poisonGasWarningRadius: options.circle.r } });
  }
  for (let t = 20; t <= 150; t += 10) {
    for (const p of players) {
      if (p.until !== undefined && t > p.until) continue;
      events.push({ _T: "LogPlayerPosition", _D: at(t), character: { teamId: p.team, accountId: p.account, health: 100, isDBNO: p.downed ?? false, location: { x: p.x, y: p.y } } });
    }
  }
  const places = options.places ?? {};
  return {
    data: {
      data: { id: ID, attributes: { mapName: rawMap, gameMode: options.gameMode ?? "squad", matchType: "official", createdAt: at(0), isCustomMatch: false } },
      included: players.map((p) => ({ type: "participant", attributes: { stats: { playerId: p.account, winPlace: places[p.team] ?? 10 } } })),
    },
    events,
  };
}

const pair = (team: number, x: number, y: number, extra: Partial<Player> = {}): Player[] =>
  [0, 1].map((member) => ({ team, account: `account.${team}.${member}`, x, y, ...extra }));

describe("hold-spot observations", () => {
  it("keeps the map table aligned with the telemetry dimensions", () => {
    expect(Object.keys(maps)).toEqual([...SUPPORTED_MAP_IDS]);
    for (const map of SUPPORTED_MAP_IDS) {
      expect(maps[map].sizeCm).toBe(MAP_SIZES[map.toLowerCase()]);
      expect(maps[map].rawIds.every((id) => MAP_IDS[id] === map.toLowerCase())).toBe(true);
    }
  });

  it("records one hold per team and cell with phase, zone bucket and top-20% outcome", () => {
    const players = [...pair(1, 30000, 60000), ...pair(2, 500000, 500000)];
    const result = matchHolds(source(players, { places: { 1: 1, 2: 9 }, circle: { x: 30000, y: 60000, r: 100000 } }))!;
    expect(result).toMatchObject({ map: "Erangel", matchType: "official", teamSize: 4, fpp: false });
    expect(result.holds).toEqual([
      { cell: "1:2", phase: 3, bucket: "inside", top: true },
      { cell: "19:19", phase: 3, bucket: "outside", top: false },
    ]);
  });

  it("needs two standing squad members, but one for solo", () => {
    const short = [...pair(1, 30000, 60000, { until: 60 }), ...pair(2, 500000, 500000, { downed: true })];
    expect(matchHolds(source(short))!.holds).toEqual([]);
    const solo = [{ team: 1, account: "account.1", x: 30000, y: 60000 }, { team: 2, account: "account.2", x: 0, y: 0, until: 40 }];
    expect(matchHolds(source(solo, { gameMode: "solo-fpp" }))).toMatchObject({ teamSize: 1, fpp: true, holds: [{ cell: "1:2" }] });
  });

  it("rejects unsupported modes and positions outside the map", () => {
    expect(parseGameMode("squad-fpp")).toEqual({ teamSize: 4, fpp: true });
    expect(parseGameMode("tdm")).toBeNull();
    expect(matchHolds(source(pair(1, 0, 0), { gameMode: "tdm" }))).toBeNull();
    const sanhok = [...pair(1, 409600, 0), ...pair(2, 409599, 409599), ...pair(3, 0, 0, { until: 30 })];
    expect(matchHolds(source(sanhok, { rawMap: "Savage_Main" }))!.holds.map((h) => h.cell)).toEqual(["15:15"]);
  });

  it("skips bot lobbies", () => {
    const players = [...pair(1, 30000, 60000), ...pair(2, 500000, 500000)];
    const lobby = source(players);
    lobby.data.included.push(...Array.from({ length: 2 }, (_, i) => ({ type: "participant", attributes: { stats: { playerId: `ai.${i}`, winPlace: 3 } } })));
    expect(matchHolds(lobby)).toBeNull();
  });
});

describe("daily hold-spot files", () => {
  const match = matchHolds(source([...pair(1, 30000, 60000), ...pair(2, 500000, 500000)], { places: { 1: 1, 2: 9 } }))!;

  it("adds each match once and stores only anonymous counts", () => {
    const file = emptyDailyFile("2026-12-01");
    expect(addMatch(file, ID, match)).toBe(true);
    expect(addMatch(file, ID, match)).toBe(false);
    expect(file.cohorts).toEqual({
      "Erangel|official|4|tpp": { matches: 1, cells: { "1:2:3:outside": [1, 1], "19:19:3:outside": [1, 0] }, cellMatches: { "1:2": 1, "19:19": 1 } },
    });
    expect(parseDailyFile(JSON.parse(JSON.stringify(file)), "2026-12-01")).toEqual(file);
  });

  it("rejects malformed or impossible stored rows", () => {
    const file = emptyDailyFile("2026-12-01");
    addMatch(file, ID, match);
    expect(() => parseDailyFile(file, "2026-12-02")).toThrow();
    expect(() => parseDailyFile({ ...file, cohorts: { "Erangel|official|4|tpp": { ...file.cohorts["Erangel|official|4|tpp"], cells: { "1:2:3:outside": [1, 2] } } } }, file.date)).toThrow();
    expect(() => parseDailyFile({ ...file, cohorts: { "Paramo|official|4|tpp": file.cohorts["Erangel|official|4|tpp"] } }, file.date)).toThrow();
  });

  it("scores cells against the phase baseline and checks split-day reproducibility", () => {
    const day = (good: number): DailyCohort => ({
      matches: 10,
      cells: { "1:1:3:inside": [10, good], "2:2:3:inside": [10, 10 - good], "3:3:3:inside": [10, 5], "4:4:3:inside": [10, 5] },
      cellMatches: { "1:1": 10, "2:2": 10, "3:3": 10, "4:4": 10 },
    });
    const result = evaluateCohort([day(9), day(8), day(9), day(8)]);
    expect(result).toMatchObject({ matches: 40, holds: 160, spots: 4, good: 1, bad: 1, liftSplitCells: 4 });
    expect(result.liftSplitR).toBeGreaterThan(0.9);
  });
});

describe("public hold-spot snapshot", () => {
  const cohort = (holds: number, matches: number): DailyCohort => ({
    matches: 30,
    cells: { "3:4:3:inside": [holds, 1], "3:4:4:edge": [holds, 0], "9:9:3:inside": [12, 1] },
    cellMatches: { "3:4": matches, "9:9": 12 },
  });
  const day = (date: string, official: DailyCohort, competitive?: DailyCohort) => ({
    version: 2 as const, date, matchIds: [],
    cohorts: { "Erangel|official|4|tpp": official, "Erangel|official|4|fpp": official, ...(competitive ? { "Erangel|competitive|4|tpp": competitive } : {}) },
  });

  it("ranks cells by holds across days and TPP/FPP, keeping only cells with enough matches", () => {
    const file = buildPublicHoldSpots([day("2026-12-01", cohort(5, 6)), day("2026-12-02", cohort(5, 6), cohort(1, 1))], "2026-12-02T00:00:00Z");
    expect(file.cohorts["Erangel|official|4"]).toMatchObject({ matches: 120, from: "2026-12-01", to: "2026-12-02", spots: [{ x: 3, y: 4, holds: 40, matches: 24 }, { x: 9, y: 9, holds: 48, matches: 48 }].sort((a, b) => b.holds - a.holds) });
    expect(file.cohorts["Erangel|competitive|4"].spots).toEqual([]);
    expect(parsePublicHoldSpots(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(selectHoldSpots(file, "Erangel", { size: 4, mode: "auto" })?.mode).toBe("official");
    expect(selectHoldSpots(file, "Erangel", { size: 4, mode: "competitive" })?.snapshot.matches).toBe(30);
    expect(selectHoldSpots(file, "Erangel", { size: 1, mode: "auto" })).toBeNull();
  });

  it("rejects cells outside the map and impossible counts", () => {
    const file = buildPublicHoldSpots([day("2026-12-01", cohort(10, 10))], "2026-12-01T00:00:00Z");
    const spots = file.cohorts["Erangel|official|4"].spots;
    const withSpot = (spot: object) => ({ ...file, cohorts: { "Erangel|official|4": { ...file.cohorts["Erangel|official|4"], spots: [{ ...spots[0], ...spot }] } } });
    expect(() => parsePublicHoldSpots(withSpot({ x: 32 }))).toThrow();
    expect(() => parsePublicHoldSpots(withSpot({ holds: 1 }))).toThrow();
    expect(() => parsePublicHoldSpots({ ...file, cohorts: { "Paramo|official|4": file.cohorts["Erangel|official|4"] } })).toThrow();
  });
});
