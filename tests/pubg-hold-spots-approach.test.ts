import { expect, it } from "vitest";
import { compareTerrainTeams, pilotRows, terrainBand } from "@/lib/hold-spots/pilot";
import type { Approach } from "@/lib/hold-spots/approach";

const at = (t: number) => new Date(t * 1000).toISOString();
const victim = (id: number) => ({ accountId: "account." + id, teamId: 1 });
const position = (t: number, id: number, x: number, vehicle = false) => ({
  _T: "LogPlayerPosition", _D: at(t),
  character: { ...victim(id), health: 100, location: { x: x * 100, y: 12800 }, isInVehicle: vehicle },
});
const kill = (t: number, id: number) => ({ _T: "LogPlayerKillV2", _D: at(t), victim: victim(id) });
const circle = (t: number) => ({
  _T: "LogGameStatePeriodic", _D: at(t),
  gameState: { poisonGasWarningPosition: { x: 12800, y: 12800 }, poisonGasWarningRadius: 100000 - t },
});
function run(events: object[], end = 140) {
  const entries: Approach[] = [];
  pilotRows([
    { _T: "LogMatchStart", _D: at(0) }, { _T: "LogPhaseChange", _D: at(2), phase: 3 },
    circle(3), ...events, { _T: "LogMatchEnd", _D: at(end) },
  ], () => terrainBand(0, 0), entries);
  return entries;
}

const approach = [position(5, 1, 310), position(5, 2, 310), position(10, 1, 250), position(10, 2, 250)];

it("requires an observed crossing by a majority, not a loss, stale trace or initial presence", () => {
  expect(run([...approach.slice(0, 3), kill(11, 2)])).toEqual([]);
  expect(run([position(5, 1, 310), position(21, 1, 250)])).toEqual([]);
  expect(run([position(10, 1, 125)])).toEqual([]);
});

it("includes wipes, freezes next-circle survivors and ignores re-entry after a death", () => {
  const entries = run([...approach, kill(12, 1), circle(20), kill(26, 2), position(45, 1, 310), position(50, 1, 250)]);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ state: "wiped", next: { remaining: 0.5, final: false }, ninety: { remaining: 0, final: false } });
});

it("separates passing through, unknown location, early end and death after the deadline", () => {
  const entry = [position(5, 1, 310, true), position(10, 1, 128, true)];
  expect(run([...entry, position(100, 1, 310), kill(101, 1)])[0]).toMatchObject({
    movement: "fastVehicle", state: "left", ninety: { remaining: 1 }, next: { final: true },
  });
  expect(run(entry)[0].state).toBe("unknown");
  expect(run(entry, 99)[0].ninety.final).toBe(true);
  expect(run([...entry, position(96, 1, 128)], 100)[0].state).toBe("held");
});

it("distinguishes loss with and without staying and includes a knock in the survivor count", () => {
  for (const x of [128, 310]) {
    const entry = run([...approach, kill(20, 1), position(96, 2, x),
      { _T: "LogPlayerMakeGroggy", _D: at(97), victim: victim(2) }])[0];
    expect(entry.state).toBe(x === 128 ? "lossHeld" : "lossLeft");
    expect(entry.ninety).toMatchObject({ remaining: 0.5, combatReady: 0 });
  }
});

it("matches different teams once per circle with the same movement and within 30 seconds", () => {
  const { ninety } = run(approach)[0];
  const make = (team: number, t: number, movement: Approach["movement"] = "foot") => ({
    ...ninety, comparison: { ...ninety.comparison!, ...terrainBand(0, 2), approach: { team, t, movement } },
  });
  expect(compareTerrainTeams([ninety, make(1, 12), make(2, 41), make(3, 10, "vehicle")], true)).toBeNull();
  expect(compareTerrainTeams([ninety, { ...ninety }, make(2, 40), make(3, 20)], true)?.count).toBe(1);
});
