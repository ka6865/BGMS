import { describe, expect, it } from "vitest";
import { replayDay } from "../scripts/holdSpotReplay";
import { recentDates, verifyReplay } from "../scripts/holdSpotRecent";
import { compareTerrainTeams, isHoldoutMatch, pilotRows, terrainBand, terrainContrasts } from "@/lib/hold-spots/pilot";
import maps from "@/lib/hold-spots/maps.json";
import { holdCombat, combatReport } from "@/lib/hold-spots/combat";
import { legacyMatchHolds, matchHolds, measuredMatchHolds, parseGameMode, type HoldWindow } from "@/lib/hold-spots/compute";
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

  it.each(["LogPlayerKillV2", "LogPlayerMakeGroggy", "LogPlayerMakeDBNO", "zeroHealth"])("interrupts a hold after 65 seconds on %s", (kind) => {
    const lobby = source([...pair(1, 30000, 60000, { until: 80 }), ...pair(2, 0, 0, { until: 40 })]);
    const victim = { accountId: "account.1.0", teamId: 1, health: 0, location: { x: 30000, y: 60000 } };
    lobby.events.push(kind === "zeroHealth" ? { _T: "LogPlayerPosition", _D: at(85), character: victim } : { _T: kind, _D: at(85), victim });
    expect(legacyMatchHolds(lobby)?.holds).toHaveLength(1);
    expect(matchHolds(lobby)?.holds).toEqual([]);
  });

  it("requires a new continuous hold after a knock between ticks", () => {
    const lobby = source([...pair(1, 30000, 60000, { until: 100 }), ...pair(2, 0, 0, { until: 40 })]);
    const victim = { accountId: "account.1.0" };
    lobby.events.push({ _T: "LogPlayerMakeGroggy", _D: at(85), victim }, { _T: "LogPlayerRevive", _D: at(89), victim });
    expect(matchHolds(lobby)?.holds).toEqual([]);
  });

  it("counts a hold completed at match end even with only phase 3", () => {
    const lobby = source([...pair(1, 30000, 60000), ...pair(2, 0, 0, { until: 40 })]);
    lobby.events = lobby.events.filter((e) => e.phase !== 4 && (!e.character || e._D >= at(80)));
    lobby.events.push({ _T: "LogPlayerPosition", _D: at(80), character: { accountId: "account.2.0", teamId: 2, health: 100, location: { x: 0, y: 0 } } });
    lobby.events.find((e) => e._T === "LogMatchEnd")._D = at(150);
    expect(legacyMatchHolds(lobby)).toBeNull();
    expect(matchHolds(lobby)?.holds).toEqual([expect.objectContaining({ phase: 3, cell: "1:2" })]);
  });

  it("tracks the original survivors until the next distinct circle and then match end", () => {
    const lobby = source(pair(1, 30000, 60000));
    for (const t of [60, 70, 100]) lobby.events.push({ _T: "LogGameStatePeriodic", _D: at(t),
      gameState: { poisonGasWarningPosition: { x: 1, y: 2 }, poisonGasWarningRadius: t < 100 ? 100 : 50 } });
    for (const i of [0, 1]) lobby.events.push({ _T: "LogPlayerKillV2", _D: at(75 + i * 90), victim: { accountId: "account.1." + i } });
    lobby.events = lobby.events.filter((e) => e.character?.accountId !== "account.1.0" || e._D < at(75));
    expect(pilotRows(lobby.events, () => terrainBand(0, 1))).toMatchObject([
      { phase: 3, type: "builtFlat", remaining: 0.5, final: false },
      { phase: 3, type: "builtFlat", remaining: 0, final: true },
    ]);
  });

  it("keeps moving, split and stale teams out of terrain comparisons", () => {
    const players = [
      ...pair(1, 10000, 10000),
      ...pair(2, 30000, 30000).map((p) => ({ ...p, team: 1 })),
      ...pair(3, 20000, 20000, { until: 40 }),
      ...pair(4, 10000, 10000),
    ];
    const { events } = source(players);
    for (const e of events) if (e.character?.teamId === 4) e.character.isInVehicle = true;
    events.push({ _T: "LogGameStatePeriodic", _D: at(60),
      gameState: { poisonGasWarningPosition: { x: 1, y: 2 }, poisonGasWarningRadius: 100 } });
    expect(pilotRows(events, () => terrainBand(0, 0)).map((r) => r.type).sort()).toEqual(["moving", "split", "stale"]);
    expect(pilotRows(events.filter((e) => e._T !== "LogMatchEnd"), () => terrainBand(0, 0))).toEqual([]);
  });

  it("keeps a death as a loss even after the player returns", () => {
    const { events } = source(pair(1, 30000, 60000));
    events.push({ _T: "LogGameStatePeriodic", _D: at(60),
      gameState: { poisonGasWarningPosition: { x: 1, y: 2 }, poisonGasWarningRadius: 100 } },
    { _T: "LogPlayerKillV2", _D: at(65), victim: { accountId: "account.1.0" } });
    expect(pilotRows(events, () => terrainBand(0, 0))[0].remaining).toBe(0.5);
  });

  it("ignores lobby-only positions and keeps short and interrupted histories separate", () => {
    const { events } = source([...pair(1, 0, 0), ...pair(2, 0, 0)]);
    events.push({ _T: "LogPlayerPosition", _D: at(-10), character: { accountId: "account.left", health: 100, teamId: 3, location: { x: 0, y: 0 } } },
      { _T: "LogGameStatePeriodic", _D: at(60), gameState: { poisonGasWarningPosition: { x: 0, y: 0 }, poisonGasWarningRadius: 100 } });
    const partial = events.filter((e) => !e.character || (e.character.teamId === 1 ? e._D >= at(40) : e._D !== at(40)));
    expect(pilotRows(partial, () => terrainBand(0, 0)).map((r) => r.type).sort()).toEqual(["gap", "short"]);
    expect(pilotRows(partial.filter((e) => e._T !== "LogMatchStart"), () => terrainBand(0, 0))).toEqual([]);
  });

  it("reserves the entire 32 prefix for discovery and keeps holdout independent of list order", () => {
    const ids = ["ff", "32", "00", "33", "31"].map((prefix) => prefix + ID.slice(2));
    expect(ids.filter(isHoldoutMatch)).toEqual([ids[0], ids[3]]);
  });

  it("controls the other terrain variable in all six directional comparisons", () => {
    const bands = [0, 1, 3].flatMap((n) => [-4, 0, 4].map((h) => terrainBand(h, n)));
    expect(terrainBand(3.99, 2)).toEqual({ elevation: "Flat", density: "dense" });
    expect(terrainBand(-3.99, 0)).toEqual({ elevation: "Flat", density: "open" });
    for (const test of Object.values(terrainContrasts)) {
      const pairs = bands.flatMap((a) => bands.filter((b) => test(a, b)).map((b) => ({ a, b })));
      expect(pairs).toHaveLength(3);
      for (const { a, b } of pairs) {
        expect(test(b, a)).toBe(false);
        expect(a.elevation === b.elevation || a.density === b.density).toBe(true);
      }
    }
  });

  it("compares high ground against flat ground only at the same building density", () => {
    const team = (height: number, buildings: number, remaining: number) => ({
      phase: 3, type: "terrain", final: false, remaining, combatReady: remaining,
      comparison: { ...terrainBand(height, buildings), circle: 1, size: 2, standing: 2, radiusRatio: 0.6, health: 85, hasKill: false },
    });
    const rows = [team(4, 2, 0.5), team(0, 1, 0), team(0, 3, 1)];
    expect(compareTerrainTeams(rows, true, terrainContrasts.highFlat)).toMatchObject({ count: 1, difference: -0.5 });
    expect(compareTerrainTeams(rows, true, terrainContrasts.denseSingle)).toMatchObject({ count: 1, difference: 1 });
    expect(compareTerrainTeams(rows, false, terrainContrasts.highLow)).toBeNull();
  });

  it("pairs flat teams once within a circle and checks health and kills separately", () => {
    const comparison = { circle: 10, size: 2, standing: 2, radiusRatio: 0.9, health: 90, hasKill: false };
    const built = { phase: 3, type: "builtFlat", final: false, remaining: 1, combatReady: 1, comparison: { ...comparison, ...terrainBand(0, 1) } };
    const open = { ...built, type: "openFlat", remaining: 0.5, combatReady: 0, comparison: { ...comparison, ...terrainBand(0, 0) } };
    for (const change of [{ circle: 11 }, { size: 3 }, { radiusRatio: 1.01 }, { radiusRatio: 0.6 }]) {
      expect(compareTerrainTeams([built, { ...open, comparison: { ...open.comparison, ...change } }], false)).toBeNull();
    }
    for (const change of [{ health: 60 }, { hasKill: true }, { standing: 1 }]) {
      const rows = [built, { ...open, comparison: { ...open.comparison, ...change } }];
      expect(compareTerrainTeams(rows, false)?.difference).toBe(0.5);
      expect(compareTerrainTeams(rows, true)).toBeNull();
    }
    expect(compareTerrainTeams([built, { ...open, final: true }], false)).toBeNull();
    expect(compareTerrainTeams([built, { ...open, remaining: 0, comparison: { ...open.comparison, radiusRatio: 0.7 } }, open], true))
      .toEqual({ count: 1, difference: 0.5, combatDifference: 1 });
  });

  it("uses only pre-circle kills and positions for pairing and counts subsequent losses", () => {
    const { events } = source([...pair(1, 10000, 10000), ...pair(2, 11000, 10000)]);
    for (const t of [60, 110]) events.push({ _T: "LogGameStatePeriodic", _D: at(t),
      gameState: { poisonGasWarningPosition: { x: 10000, y: 10000 }, poisonGasWarningRadius: t === 60 ? 5000 : 3000 } });
    events.push({ _T: "LogPlayerKillV2", _D: at(70), victim: { accountId: "account.2.0", teamId: 2 }, killer: { teamId: 1 } });
    const terrain = (x: number) => terrainBand(0, x === 100 ? 1 : 0);
    const rows = pilotRows(events, terrain);
    expect(compareTerrainTeams(rows, true)).toEqual({ count: 1, difference: 0.5, combatDifference: 0.5 });
    events.push({ _T: "LogPlayerKillV2", _D: at(40), victim: { accountId: "account.other", teamId: 3 }, killer: { teamId: 1 } });
    expect(compareTerrainTeams(pilotRows(events, terrain), true)).toBeNull();
  });

  it.each(["LogPlayerMakeGroggy", "LogPlayerMakeDBNO"])("keeps a %s victim alive without counting them as combat ready until revive", (kind) => {
    const { events } = source(pair(1, 30000, 60000));
    const victim = { accountId: "account.1.0" };
    for (const e of events) {
      if (e.character?.accountId === victim.accountId && e._D >= at(40) && e._D <= at(100)) e.character.health = 0;
    }
    events.push({ _T: kind, _D: at(35), victim }, { _T: "LogPlayerRevive", _D: at(105), victim });
    for (const t of [60, 100, 140]) events.push({ _T: "LogGameStatePeriodic", _D: at(t),
      gameState: { poisonGasWarningPosition: { x: 1, y: 2 }, poisonGasWarningRadius: 500 - t } });
    expect(pilotRows(events, () => terrainBand(0, 1))).toMatchObject([
      { type: "builtFlat", comparison: { size: 2, standing: 1 }, remaining: 1, combatReady: 0.5 },
      { type: "builtFlat", comparison: { size: 2, standing: 1 }, remaining: 1, combatReady: 1 },
      { comparison: { size: 2, standing: 2 }, final: true },
    ]);
  });

  it("does not revive a dead player from zero health positions or assume an unexplained zero is a knock", () => {
    const { events } = source(pair(1, 30000, 60000));
    const victim = { accountId: "account.1.0" };
    for (const e of events) if (e.character?.accountId === victim.accountId && e._D >= at(40)) e.character.health = 0;
    for (const t of [60, 100]) events.push({ _T: "LogGameStatePeriodic", _D: at(t),
      gameState: { poisonGasWarningPosition: { x: 1, y: 2 }, poisonGasWarningRadius: 500 - t } });
    expect(pilotRows(events, () => terrainBand(0, 1))[0].type).toBe("stale");
    events.push({ _T: "LogPlayerMakeGroggy", _D: at(35), victim }, { _T: "LogPlayerKillV2", _D: at(70), victim });
    expect(pilotRows(events, () => terrainBand(0, 1))).toMatchObject([
      { comparison: { size: 2, standing: 1 }, remaining: 0.5, combatReady: 0.5 },
      { comparison: { size: 1, standing: 1 }, remaining: 1, combatReady: 1 },
    ]);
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
    expect(() => parseDailyFile({ ...file, version: 2 }, file.date)).toThrow();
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
    version: 3 as const, date, matchIds: [],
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

it("attributes outside exchanges through the breaking knock and links delayed kills to that knock", () => {
  const input = source([...pair(1, 500, 500), ...pair(2, 30000, 500)]);
  const [a, , b] = input.events.filter(e => e.character).map(e => e.character);
  const hit = { _T: "LogPlayerTakeDamage", attacker: a, victim: b, damage: 30, damageTypeCategory: "Damage_Gun" };
  const knock = { _T: "LogPlayerMakeGroggy", attacker: a, victim: b, dBNOId: 7, _D: at(101) };
  input.events.push(
    { ...hit, _D: at(89) }, { ...hit, _D: at(90) },
    { ...hit, _D: at(95), damageTypeCategory: "Damage_BlueZone" },
    { ...hit, _D: at(96), victim: { ...b, teamId: 1 } },
    { ...hit, _D: at(97), victim: { ...b, location: a.location } },
    { ...hit, _D: at(98), victim: { ...b, accountId: "ai.bot" } },
    knock, { ...knock, _T: "LogPlayerMakeDBNO" },
    { ...hit, _D: at(102) },
    { _T: "LogPlayerKillV2", _D: at(180), killer: a, victim: b, dBNOId: 7 },
  );
  const windows: HoldWindow[] = [];
  expect(matchHolds(input, windows)).toEqual(matchHolds(input));
  expect(windows[1].until).toBe(101);
  const rows = holdCombat(input.events, windows, maps.Erangel.sizeCm);
  expect(rows[0].before.dealt).toBe(30);
  expect(rows[0].after).toMatchObject({ dealt: 60, knocks: 1, kills: 1 });
  expect(rows[1].after).toMatchObject({ taken: 30, downed: 1, deaths: 1 });
  const report = combatReport([
    ...Array(15).fill({ date: "2026-11-30", rows: [rows[0]] }),
    ...Array(20).fill({ date: "2026-12-01", rows }),
  ]);
  expect(report).toMatchObject({ popular: 1, after: { net: 60 }, other: { net: -30 }, netR: null });
});

describe("sustained hold ranking", () => {
  it("counts combat once per hold including the breaking knock, without storing actors", () => {
    const input = source([...pair(1, 500, 500), ...pair(2, 30000, 500)]);
    const [a, , b] = input.events.filter(e => e.character).map(e => e.character);
    const e = { _T: "LogPlayerMakeGroggy", attacker: a, victim: b, _D: at(110) };
    input.events.push(e, { ...e, _T: "LogPlayerMakeDBNO" }, { ...e, _T: "LogPlayerKillV2", _D: at(111) });
    const match = measuredMatchHolds(input)!;
    const f = emptyDailyFile("2026-12-01");
    addMatch(f, ID, match);
    expect(f.cohorts["Erangel|official|4|tpp"].metrics).toEqual({ "0:0": [1, 150, 1, 0], "1:0": [1, 90, 0, 1] });
    expect(JSON.stringify(f)).not.toContain("account.");
    expect(parseDailyFile(f, f.date)).toBe(f);
    f.cohorts["Erangel|official|4|tpp"].metrics!["1:0"][3] = 2;
    expect(() => parseDailyFile(f, f.date)).toThrow();
  });

  it("caps long holds and excludes late combat and friendly knocks from attacks", () => {
    const input = source([...pair(1, 500, 500), ...pair(2, 30000, 500)]);
    const [a, , b] = input.events.filter(e => e.character).map(e => e.character);
    for (const t of [160, 170, 180, 190]) {
      for (const e of input.events.filter(e => e.character && e._D === at(150))) input.events.push({ ...e, _D: at(t) });
    }
    const e = { _T: "LogPlayerMakeGroggy", attacker: a, victim: b, _D: at(181) };
    input.events.push(e, { ...e, victim: { ...a, accountId: "account.extra" }, _D: at(120) });
    expect(measuredMatchHolds(input)!.holds[0].metrics).toEqual({ seconds: 160, attack: false, loss: true });
  });

  it("normalizes by period volume and removes one-period spikes when repeat data exists", () => {
    const key = "Erangel|official|4|tpp";
    const day = (date: string, matches: number, a: number, b: number, spike: number) => {
      const file = emptyDailyFile(date);
      const cohort: DailyCohort = { matches, cells: {}, cellMatches: {}, metrics: {} };
      for (const [x, n] of [a, b, spike].entries()) {
        if (!n) continue;
        cohort.cells[x + ":0:3:inside"] = [n, 0];
        cohort.cellMatches[x + ":0"] = n;
        cohort.metrics![x + ":0"] = [n, 100 * n, 0, 0];
      }
      file.cohorts[key] = cohort;
      return parseDailyFile(file, date);
    };
    const files = [day("2026-12-02", 20, 6, 9, 0), day("2026-11-20", 100, 30, 20, 80)];
    const build = () => buildPublicHoldSpots(files, "2026-12-30T00:00:00Z").cohorts["Erangel|official|4"].spots;
    // 경기당 30초를 두 번 기록한 칸이 20초·45초를 기록한 칸보다 앞선다.
    expect(build().map(s => s.x)).toEqual([0, 1]);
    files.shift();
    expect(build()[0]).toEqual({ x: 2, y: 0, holds: 80, matches: 80 });
  });

  it("ranks by the lower period's seconds per match and ignores combat counts", () => {
    const day = (date: string, matches: number, n: number) => {
      const file = emptyDailyFile(date);
      file.cohorts["Erangel|official|4|tpp"] = {
        matches, cells: { "1:1:3:inside": [n, 0], "2:2:3:inside": [10, 0], "3:3:3:inside": [10, 0] },
        cellMatches: { "1:1": n, "2:2": 10, "3:3": 10 },
        metrics: { "1:1": [n, n * 100, n, 0], "2:2": [10, 1300, 0, 10], "3:3": [10, 900, 10, 0] },
      };
      return file;
    };
    const files = [day("2026-11-30", 40, 8), day("2026-12-01", 20, 20)];
    const build = () => buildPublicHoldSpots(files, "2026-12-30T00:00:00Z");
    const result = build();
    const spots = result.cohorts["Erangel|official|4"].spots;
    expect(spots.map(s => s.x)).toEqual([2, 3, 1]);
    expect(spots[0].details).toEqual({ averageSeconds: 130, attacks: 0, losses: 20, recentHolds: 10 });
    expect(parsePublicHoldSpots(result)).toBe(result);
    spots[0].details!.attacks = 21;
    expect(() => parsePublicHoldSpots(result)).toThrow();
    delete files[0].cohorts["Erangel|official|4|tpp"].metrics;
    expect(build().cohorts["Erangel|official|4"].spots[0]).toEqual({ x: 1, y: 1, holds: 28, matches: 28 });
  });
});

describe("v2 public collection and private v3 replay", () => {
  it("replays once per match and rejects mixing versions or copying old aggregates", async () => {
    const date = "2026-12-01";
    const input = source([...pair(1, 30000, 60000), ...pair(2, 500000, 500000)]);
    const legacy = emptyDailyFile(date, 2);
    addMatch(legacy, ID, legacyMatchHolds(input)!);
    const { file, failures } = await replayDay(date, [ID], async () => input);
    expect(failures).toEqual({});
    expect(file.cohorts["Erangel|official|4|tpp"].metrics?.["1:2"]).toEqual([1, 150, 0, 0]);
    expect(legacy.cohorts["Erangel|official|4|tpp"].metrics).toBeUndefined();
    expect(() => verifyReplay(legacy, file)).not.toThrow();
    expect(() => verifyReplay(legacy, { ...legacy, version: 3 })).toThrow("metrics");
    expect(() => verifyReplay(legacy, { ...file, matchIds: [ID, ID] })).toThrow("match set");
    const now = at(1);
    expect(buildPublicHoldSpots([legacy], now).version).toBe(2);
    expect(() => buildPublicHoldSpots([legacy, file], now)).toThrow("Mixed");
    expect(() => parseDailyFile(legacy, date, 3)).toThrow();
  });

  it("uses 14 UTC collection dates and reports missing matches", async () => {
    const dates = recentDates(Date.parse("2027-01-04T23:59:59Z"));
    expect(dates).toHaveLength(14);
    expect(dates[0]).toBe("2026-12-22");
    expect(dates[13]).toBe("2027-01-04");
    const result = await replayDay(dates[0], [ID], async () => null);
    expect(result.failures).toEqual({ missing: 1 });
    expect(result.file.matchIds).toEqual([]);
  });
});
