import type { Approach } from "../lib/hold-spots/approach";
import sharp from "sharp";
import { heightmapElevationMeters, leafletToHeightmapPixel, mapImageScale } from "../lib/heightmapCoords";
import { toCalibratedCoords } from "../utils/coordinate";
import buildings from "../public/assets/map/Erangel_Buildings.json";
import { combatReport, holdCombat } from "../lib/hold-spots/combat";
import maps from "../lib/hold-spots/maps.json";
import { matchHolds, type HoldWindow } from "../lib/hold-spots/compute";
import { compareTerrainTeams, isHoldoutMatch, pilotRows, terrainBand, terrainContrasts } from "../lib/hold-spots/pilot";
import { parseSharedTelemetrySource } from "../lib/pubg-analysis/sharedTelemetrySourceContract";
import { KEY, listSourceKeys, downloadWithRetry } from "./holdSpotSources";

type MatchDifference = NonNullable<ReturnType<typeof compareTerrainTeams>>;

// 한 경기에서 여러 쌍이 나와도 경기마다 같은 가중치를 준다.
function summarize(matches: MatchDifference[], field: "difference" | "combatDifference") {
  const n = matches.length;
  const pairs = matches.reduce((sum, m) => sum + m.count, 0);
  if (!n) return { pairs, matches: n };
  const mean = matches.reduce((sum, m) => sum + m[field], 0) / n;
  if (n < 30) return { pairs, matches: n, mean, approximate95: null };
  const squared = matches.reduce((sum, m) => sum + (m[field] - mean) ** 2, 0);
  const margin = 1.96 * Math.sqrt(squared / (n * (n - 1)));
  return { pairs, matches: n, mean, approximate95: [mean - margin, mean + margin] };
}

function summarizeContrast(base: MatchDifference[], strict: MatchDifference[]) {
  return {
    matched: summarize(base, "difference"), adjusted: summarize(strict, "difference"),
    matchedCombat: summarize(base, "combatDifference"), adjustedCombat: summarize(strict, "combatDifference"),
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--holdout")) throw new Error("Expected --holdout or no arguments");
  const holdout = args.includes("--holdout");
  const { data, info } = await sharp("public/assets/map/Erangel_HeightMap.png").greyscale().raw().toBuffer({ resolveWithObject: true });
  function height(x: number, y: number) {
    const p = leafletToHeightmapPixel(8192 - y, x, info.width, info.height, mapImageScale("Erangel"));
    return heightmapElevationMeters(data[info.channels * (p.y * info.width + p.x)]);
  }
  function terrain(rawX: number, rawY: number) {
    const [lat, x] = toCalibratedCoords(rawX, rawY, "Erangel");
    const y = 8192 - lat;
    let nearby = 0;
    for (const [bx, by] of buildings.buildings) {
      if ((bx - x) ** 2 + (by - y) ** 2 <= 2500) nearby++;
      if (nearby === 2) break;
    }
    let mean = 0;
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      mean += height(x + 100 * Math.cos(angle), y + 100 * Math.sin(angle)) / 8;
    }
    const delta = height(x, y) - mean;
    return terrainBand(delta, nearby);
  }
  const keys = (await listSourceKeys())
    .filter((key) => isHoldoutMatch(KEY.exec(key)![2]) === holdout)
    .sort((a, b) => a.slice(-41).localeCompare(b.slice(-41)));
  const games: Parameters<typeof combatReport>[0] = [];
  const seen = new Set<string>();
  const stats = { checked: 0, failed: 0, eligible: 0, missing: 0, matches: 0, holds: 0, from: "9999", to: "" };
  const matched: MatchDifference[] = [];
  const adjusted: MatchDifference[] = [];
  const tests = holdout ? { lowFlat: terrainContrasts.lowFlat, denseOpen: terrainContrasts.denseOpen } : terrainContrasts;
  const approachStats: Record<string, {
    n: number; speed: number; early90: number; earlyNext: number; at90: number; alive90: number; ready90: number;
    atNext: number; aliveNext: number; readyNext: number; states: Record<string, number>;
  }> = {};
  const contrasts = Object.entries(tests).map(([name, test]) => ({
    name, test, base: [] as MatchDifference[], strict: [] as MatchDifference[],
    early: [] as MatchDifference[], late: [] as MatchDifference[],
    ninety: [] as MatchDifference[], next: [] as MatchDifference[],
  }));
  const bands: Record<string, { n: number; remaining: number; ready: number }> = {};
  const counts: Record<string, number> = {};
  const combat = { observations: 0, downAtStart: 0, remaining: 0, ready: 0 };
  const phases: Record<string, { n: number; full: number; sum: number; square: number }> = {};
  const limit = holdout ? Infinity : 200;
  for (let i = 0; i < keys.length && stats.matches < limit; i += 6) {
    const batch = await Promise.all(keys.slice(i, i + 6).map(async (key) => {
      const [, platform, id] = KEY.exec(key)!;
      const raw = await downloadWithRetry(key);
      if (!raw) return null;
      const value = JSON.parse(raw);
      const attrs = value.matchData?.data?.attributes;
      if (!["Baltic_Main", "Erangel_Main"].includes(attrs?.mapName) || attrs.gameMode !== "squad" || attrs.matchType !== "official" || attrs.isCustomMatch) return false;
      return parseSharedTelemetrySource(value, id, platform as "steam" | "kakao");
    }));
    for (const source of batch) {
      if (stats.matches === limit) break;
      stats.checked++;
      if (source === null) stats.failed++;
      if (!source || seen.has(source.matchId)) continue;
      seen.add(source.matchId);
      const input = { data: source.matchData, events: source.events };
      const windows: HoldWindow[] = [];
      const result = matchHolds(input, holdout ? windows : undefined);
      if (!result) continue;
      stats.eligible++;
      const date = source.matchData.data.attributes.createdAt.slice(0, 10);
      if (holdout) games.push({ date, rows: holdCombat(source.events, windows, maps[result.map].sizeCm) });
      const entries: Approach[] = [];
      const rows = pilotRows(source.events, terrain, holdout ? entries : undefined);
      if (!rows.length) { stats.missing++; continue; }
      if (date < stats.from) stats.from = date;
      if (date > stats.to) stats.to = date;
      stats.matches++;
      stats.holds += result.holds.length;
      const base = compareTerrainTeams(rows, false);
      const strict = compareTerrainTeams(rows, true);
      if (base) matched.push(base);
      if (strict) adjusted.push(strict);
      for (const entry of entries) {
        for (const key of ["all", entry.movement, entry.direction, entry.ninety.type]) {
          const group = approachStats[key] ??= {
            n: 0, speed: 0, early90: 0, earlyNext: 0, at90: 0, alive90: 0, ready90: 0, atNext: 0, aliveNext: 0, readyNext: 0, states: {},
          };
          group.n++;
          group.speed += entry.speed;
          if (entry.ninety.final) group.early90 += entry.ninety.remaining;
          else {
            group.at90++;
            group.alive90 += entry.ninety.remaining;
            group.ready90 += entry.ninety.combatReady;
            group.states[entry.state] = (group.states[entry.state] ?? 0) + 1;
          }
          if (entry.next.final) group.earlyNext += entry.next.remaining;
          else {
            group.atNext++;
            group.aliveNext += entry.next.remaining;
            group.readyNext += entry.next.combatReady;
          }
        }
      }
      const ninety = entries.map((e) => e.ninety);
      const next = entries.map((e) => e.next);
      for (const contrast of contrasts) {
        if (holdout) {
          const after90 = compareTerrainTeams(ninety, true, contrast.test);
          const afterCircle = compareTerrainTeams(next, true, contrast.test);
          if (after90) contrast.ninety.push(after90);
          if (afterCircle) contrast.next.push(afterCircle);
        }
        const basic = compareTerrainTeams(rows, false, contrast.test);
        const controlled = compareTerrainTeams(rows, true, contrast.test);
        if (basic) contrast.base.push(basic);
        if (controlled) {
          contrast.strict.push(controlled);
          if (holdout) {
            const period = date < "2026-12-01" ? contrast.early : contrast.late;
            period.push(controlled);
          }
        }
      }
      for (const { type, phase, remaining, combatReady, final, comparison } of rows) {
        counts[type] = (counts[type] ?? 0) + 1;
        if (!comparison) continue;
        if (!final) {
          const band = bands[comparison.density + comparison.elevation] ??= { n: 0, remaining: 0, ready: 0 };
          band.n++;
          band.remaining += remaining;
          band.ready += combatReady;
          combat.observations++;
          combat.downAtStart += Number(comparison.standing < comparison.size);
          combat.remaining += remaining;
          combat.ready += combatReady;
        }
        const group = phases[final ? "final" : phase] ??= { n: 0, full: 0, sum: 0, square: 0 };
        group.n++;
        group.full += Number(remaining === 1);
        group.sum += remaining;
        group.square += remaining ** 2;
      }
    }
    if (i % 120 === 0) console.log({ ...stats, counts });
  }
  console.log(JSON.stringify({
    stats, counts, phases, combat, bands,
    holdout, approachStats,
    ...(holdout && { holdCombat: combatReport(games) }),
    approachComparisons: Object.fromEntries(contrasts.map(({ name, ninety, next }) => [name, {
      ninety: summarize(ninety, "difference"), next: summarize(next, "difference"),
      ninetyCombat: summarize(ninety, "combatDifference"), nextCombat: summarize(next, "combatDifference"),
    }])),
    contrasts: Object.fromEntries(contrasts.map(({ name, base, strict, early, late }) => [name, {
      ...summarizeContrast(base, strict),
      ...(holdout && { early: summarize(early, "difference"), late: summarize(late, "difference") }),
    }])),
    ...summarizeContrast(matched, adjusted),
  }));
  if (stats.matches < 200 || (holdout && stats.failed > 0)) process.exitCode = 1;
}

main().catch(() => { console.error("Hold-spot pilot failed"); process.exitCode = 1; });
