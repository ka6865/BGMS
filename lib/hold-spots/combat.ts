import { epoch, gridCell, playerId, type HoldWindow } from "./compute";
import { pearson } from "./daily";
import { MAX_SPOTS, MIN_SPOT_HOLDS, MIN_SPOT_MATCHES } from "./snapshot";
import { classifyDamageCause, isCombatDamage } from "../pubg-analysis/replayEventKinds";

const counts = () => ({ dealt: 0, taken: 0, knocks: 0, downed: 0, kills: 0, deaths: 0 });

export function holdCombat(events: any[], windows: HoldWindow[], sizeCm: number) {
  const origin = epoch(events.find(e => e?._T === "LogMatchStart")._D);
  const rows = windows.map(w => ({ cell: w.cell, before: counts(), after: counts() }));
  const index = new Map(windows.map((w, i) => [w.team + "|" + w.cell, i]));
  const knocks = new Map<string, any>();
  const killed = new Set<string>();
  for (const event of events) {
    const damage = event?._T === "LogPlayerTakeDamage";
    const kill = event?._T === "LogPlayerKillV2" || event?._T === "LogPlayerKill";
    if (!damage && !kill && event?._T !== "LogPlayerMakeGroggy" && event?._T !== "LogPlayerMakeDBNO") continue;
    const victim = playerId(event.victim);
    if (!victim || typeof event._D !== "string") continue;
    const key = event.dBNOId > 0 ? victim + "|" + event.dBNOId : null;
    let hit = event;
    if (damage) {
      if (!isCombatDamage(event.damage, classifyDamageCause(event.damageTypeCategory, event.damageCauserName))) continue;
    } else if (kill) {
      if (event.isSuicide || killed.has(victim) || !playerId(event.killer)) continue;
      if (key) {
        hit = knocks.get(key);
        if (!hit || playerId(hit.attacker) !== playerId(event.killer)) continue;
      } else if (event.dBNOMaker || (event.finisher && playerId(event.finisher) !== playerId(event.killer))) continue;
      killed.add(victim);
    } else if (key) {
      if (knocks.has(key)) continue;
      knocks.set(key, event);
    }
    const a = kill && !key ? event.killer : hit.attacker;
    const b = hit.victim;
    if (!playerId(a) || playerId(a) === victim || !Number.isInteger(a.teamId) || !Number.isInteger(b.teamId) || a.teamId === b.teamId) continue;
    const from = gridCell(a.location, sizeCm);
    const to = gridCell(b.location, sizeCm);
    if (!from || !to || from === to || (!a.location.x && !a.location.y) || (!b.location.x && !b.location.y)) continue;
    const t = epoch(hit._D) - origin;
    function side(team: number, cell: string) {
      const i = index.get(team + "|" + cell);
      if (i === undefined || !(windows[i].since <= t && t <= windows[i].until)) return;
      return t < windows[i].confirmed ? rows[i].before : rows[i].after;
    }
    const out = side(a.teamId, from);
    const incoming = side(b.teamId, to);
    if (out) out[damage ? "dealt" : kill ? "kills" : "knocks"] += damage ? event.damage : 1;
    if (incoming) incoming[damage ? "taken" : kill ? "deaths" : "downed"] += damage ? event.damage : 1;
  }
  return rows;
}

type Row = ReturnType<typeof holdCombat>[number];
type Game = { date: string; rows: Row[] };

function totals(rows: Row[], period: "before" | "after" = "after") {
  const sum = counts();
  let fights = 0;
  for (const row of rows) {
    const c = row[period];
    if (Object.values(c).some(Boolean)) fights++;
    for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += c[k];
  }
  return { holds: rows.length, fights, ...sum, net: rows.length ? (sum.dealt - sum.taken) / rows.length : null };
}

function cells(games: Game[]) {
  const groups = new Map<string, { rows: Row[]; matches: number }>();
  for (const { rows } of games) {
    const seen = new Set<string>();
    for (const row of rows) {
      const group = groups.get(row.cell) ?? { rows: [], matches: 0 };
      if (!seen.has(row.cell)) group.matches++;
      seen.add(row.cell);
      group.rows.push(row);
      groups.set(row.cell, group);
    }
  }
  return [...groups].map(([cell, g]) => ({ cell, matches: g.matches, ...totals(g.rows) }));
}

export function combatReport(games: Game[]) {
  const train = games.filter(g => g.date < "2026-12-01");
  const test = games.filter(g => g.date >= "2026-12-01");
  const order = (cell: string) => { const [x, y] = cell.split(":").map(Number); return y * 100 + x; };
  const popular = cells(train).filter(c => c.matches >= MIN_SPOT_MATCHES && c.holds >= MIN_SPOT_HOLDS)
    .sort((a, b) => b.holds - a.holds || order(a.cell) - order(b.cell)).slice(0, MAX_SPOTS);
  const later = new Map(cells(test).map(c => [c.cell, c]));
  const pairs = popular.flatMap(a => {
    const b = later.get(a.cell);
    return b && b.matches >= MIN_SPOT_MATCHES ? [{ a, b }] : [];
  });
  const rows = test.flatMap(g => g.rows);
  const chosen = new Set(popular.map(c => c.cell));
  const selected = rows.filter(r => chosen.has(r.cell));
  return {
    train: train.length, test: test.length, popular: popular.length,
    before: totals(selected, "before"), after: totals(selected), other: totals(rows.filter(r => !chosen.has(r.cell))),
    netR: pearson(pairs.map(p => p.a.net!), pairs.map(p => p.b.net!)),
    frequencyR: pearson(pairs.map(p => p.a.holds), pairs.map(p => p.b.net!)), pairs,
  };
}
