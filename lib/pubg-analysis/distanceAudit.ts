import { toCalibratedCoords } from "@/utils/coordinate";
import { metersPerUnit } from "../replay/replayCamera";
import { trueMapDistance } from "../mortar";
import type { AuditMap } from "./coordinateAudit";

type Location = { x: number; y: number; z: number };
type Actor = { accountId?: string; location?: Location };
type Damage = { distance?: number; damageTypeCategory?: string };
type Combat = Damage & {
  _T: string; _D?: string; attacker?: Actor; killer?: Actor; victim?: Actor; killerDamageInfo?: Damage;
};

/** from~to(ms) 밖에 기록된 전투는 다른 경기 기록이 섞인 것으로 보고 무효로 센다. */
export function distanceSamples(events: Combat[], map: AuditMap, size: number, from = -Infinity, to = Infinity) {
  const unit = metersPerUnit(map);
  const valid = (p?: Location): p is Location => !!p && [p.x, p.y, p.z].every(Number.isFinite)
    && p.x >= 0 && p.y >= 0 && p.x <= size * 100 && p.y <= size * 100;
  const downs = [];
  const kills: number[] = [];
  let other = 0, invalid = 0, excludedKills = 0;
  for (const e of events) {
    const kill = e?._T === "LogPlayerKillV2";
    if (!kill && e?._T !== "LogPlayerMakeGroggy") continue;
    const damage = kill ? e.killerDamageInfo : e;
    const actor = kill ? e.killer : e.attacker;
    const a = actor?.location, b = e.victim?.location, cm = damage?.distance;
    if (damage?.damageTypeCategory !== "Damage_Gun") {
      if (kill) excludedKills++; else other++;
      continue;
    }
    const time = Date.parse(e._D ?? "");
    if (time < from || time > to || !actor?.accountId || !e.victim?.accountId || actor.accountId === e.victim.accountId ||
        !valid(a) || !valid(b) || typeof cm !== "number" || !Number.isFinite(cm) || cm <= 0) {
      if (kill) excludedKills++; else invalid++;
      continue;
    }
    const distance = cm / 100, dz = (a.z - b.z) / 100;
    const xy = Math.hypot(a.x - b.x, a.y - b.y) / 100;
    const error = (horizontal: number) => Math.abs(Math.hypot(horizontal, dz) - distance);
    // 처치 시점 좌표와 기절 시점 거리가 섞일 수 있어 별도 집계한다.
    if (kill) {
      kills.push(error(xy));
      continue;
    }
    const [y1, x1] = toCalibratedCoords(a.x / 100 / unit, a.y / 100 / unit, map);
    const [y2, x2] = toCalibratedCoords(b.x / 100 / unit, b.y / 100 / unit, map);
    const nominal = Math.hypot(x1 - x2, y1 - y2) * unit;
    const horizontal = trueMapDistance(nominal, map);
    downs.push({ distance, raw: error(xy), nominal: error(nominal), corrected: error(horizontal),
      flat: Math.abs(xy - distance), roundTrip: Math.abs(xy - horizontal) });
  }
  return { downs, kills, other, invalid, excludedKills };
}

export function stats(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const n = values.length;
  return {
    mean: values.reduce((a, b) => a + b, 0) / n,
    median: (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2,
    p95: values[Math.ceil(n * 0.95) - 1], max: values[n - 1],
  };
}

export function summarizeDistances(games: ReturnType<typeof distanceSamples>[]) {
  const rows = games.flatMap(g => g.downs);
  const kills = games.flatMap(g => g.kills);
  const ranges = [0, 50, 100, 200, 400].map((min, i, limits) => {
    const values = rows.filter(r => r.distance >= min && r.distance < (limits[i + 1] ?? Infinity));
    return { min, count: values.length, before: stats(values.map(r => r.nominal)), after: stats(values.map(r => r.corrected)) };
  });
  return {
    games: games.length, count: rows.length, ranges,
    other: games.reduce((n, g) => n + g.other, 0), invalid: games.reduce((n, g) => n + g.invalid, 0),
    excludedKills: games.reduce((n, g) => n + g.excludedKills, 0),
    killCount: kills.length, kill: stats(kills),
    raw: stats(rows.map(r => r.raw)), flat: stats(rows.map(r => r.flat)),
    roundTrip: stats(rows.map(r => r.roundTrip)), before: stats(rows.map(r => r.nominal)),
    after: stats(rows.map(r => r.corrected)),
  };
}
export type DistanceSummary = ReturnType<typeof summarizeDistances>;
