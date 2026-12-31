import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildReplayTracks, buildVehicleTracks, samplePosition, vehicleAt } from "@/lib/replay/replayInterpolation";
import { normalizeReplayZoneEvents, sampleReplayZone, zoneShrinking, isGroggyAt, shouldMarkPlayerDeadFromHealth } from "@/lib/replay/replay3dHelpers";

it.each([
  ["solo", 60, 0, 0, 0, 45],
  ["squad", 62, 3, 124, 15, 103],
] as const)("공개 v62 %s의 사건과 경로를 대조한다", (mode, kills, returns, knocked, revived, limit) => {
  const { events }: { events: any[] } = JSON.parse(readFileSync(
    `public/learn/replays/2026-09-22-${mode}.json`, "utf8"));
  // 발사 좌표는 검증에만 쓴다.
  const tracks = buildReplayTracks(events.filter(e => e.type !== "shot"));
  const vehicles = buildVehicleTracks(events, 1);
  const deaths = events.filter(e => e.type === "kill");
  expect(deaths).toHaveLength(kills);
  let gaps = 0, misses = 0, shots = 0;
  for (const e of deaths) {
    const name = e.victim.toLowerCase();
    const track = tracks.get(name);
    expect(samplePosition(track, e.relativeTimeMs)).toMatchObject({ x: e.victimX, y: e.victimY });
    expect(vehicleAt(vehicles.get(name), e.relativeTimeMs)?.id).toBeNull();
    const first = track?.find(p => p.lifeStart && p.t > e.relativeTimeMs);
    if (first) {
      gaps++;
      expect(samplePosition(track, first.t - 1)?.x).toBe(e.victimX);
    }
  }
  expect(gaps).toBe(returns);
  let samples = 0, revives = 0;
  for (const [name, track] of tracks) {
    const times = (type: string) => events.filter(e => e.type === type &&
      (e.victim || e.name)?.toLowerCase() === name).map(e => e.relativeTimeMs);
    const death = times("kill"), create = times("create"), revive = times("revive");
    const knock = { groggy: times("groggy"), ends: [...death, ...create, ...revive] };
    const positions = track.filter(p => p.health !== undefined && !p.death);
    for (const p of positions) {
      if (!isGroggyAt(knock.groggy, knock.ends, p.t)) continue;
      samples++;
      expect(shouldMarkPlayerDeadFromHealth(death, create, p.t, p.health, p.t, knock)).toBe(false);
    }
    for (const t of revive) {
      const p = positions.findLast(point => point.t <= t);
      expect(p).toBeDefined();
      revives++;
      expect(shouldMarkPlayerDeadFromHealth(death, create, t, p?.health, p?.t, knock)).toBe(false);
    }
  }
  expect([samples, revives]).toEqual([knocked, revived]);
  for (const e of events) {
    if (e.type !== "shot" || !e.x || !e.y) continue;
    const track = tracks.get(e.name.toLowerCase());
    if (!track?.length || e.relativeTimeMs < track[0].t || e.relativeTimeMs > track.at(-1)!.t) continue;
    const p = samplePosition(track, e.relativeTimeMs)!;
    shots++;
    if (Math.hypot(p.x - e.x, p.y - e.y) > 10) misses++;
  }
  expect(shots).toBe(mode === "solo" ? 2572 : 4313);
  expect(misses).toBeLessThanOrEqual(limit);
});

it.each([["solo", 8], ["squad", 7]] as const)("공개 %s 경기의 안전구역 발표 전후를 대조한다", (mode, expected) => {
  const { zoneEvents } = JSON.parse(readFileSync(`public/learn/replays/2026-09-22-${mode}.json`, "utf8"));
  const zones = normalizeReplayZoneEvents(zoneEvents);
  expect(sampleReplayZone(zones, zones[0].t - 1)).toMatchObject({ blueRadius: 0, whiteRadius: 0 });
  let changes = 0;
  for (let i = 1; i < zones.length; i++) {
    const before = zones[i - 1], after = zones[i];
    if (before.blueRadius > 0 && after.t > before.t) {
      const halfway = sampleReplayZone(zones, (before.t + after.t) / 2);
      expect(halfway.blueRadius).toBeCloseTo((before.blueRadius + after.blueRadius) / 2);
      expect(zoneShrinking(before, after)).toBe(halfway.blueRadius < before.blueRadius);
    }
    if (before.whiteRadius === after.whiteRadius) continue;
    changes++;
    for (const field of ["whiteX", "whiteY", "whiteRadius"] as const) {
      expect(sampleReplayZone(zones, after.t - 1)[field]).toBe(before[field]);
      expect(sampleReplayZone(zones, after.t)[field]).toBe(after[field]);
    }
  }
  expect(changes).toBe(expected);
});
