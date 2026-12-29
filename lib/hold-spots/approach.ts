import { CELL_METERS } from "./compute";
import type { Member, PilotRow, Terrain } from "./pilot";

type Circle = { t: number; x: number; y: number; radius: number };
type Center = { x: number; y: number };
const distance = (p: Center, q: Center) => Math.hypot(p.x - q.x, p.y - q.y);
const radius = 150;
const inside = (m: Member, center: Center) => distance(m.trail.at(-1)!, center) <= radius;

export type Approach = {
  movement: "foot" | "vehicle" | "fastVehicle";
  direction: "inward" | "outward";
  speed: number;
  state: "held" | "left" | "lossHeld" | "lossLeft" | "wiped" | "unknown";
  ninety: PilotRow;
  next: PilotRow;
};

type Pending = { result: Approach; center: Center; members: Member[]; deadline: number };

function outcome(row: PilotRow, members: Member[], final: boolean) {
  const survivors = members.filter((m) => !m.dead);
  row.final = final;
  row.remaining = survivors.length / members.length;
  row.combatReady = survivors.filter((m) => !m.down).length / members.length;
  return survivors;
}

// 진입 당시 팀원을 참조한다. 사망 후 재투입된 새 객체는 이전 진입을 복구하지 않는다.
export function trackApproaches(terrain: Terrain) {
  const seen = new Set<string>();
  const entries: Approach[] = [];
  const toCircle: Pending[] = [];
  const toNinety: Pending[] = [];
  let cursor = 0;

  function advance(t: number, end = false) {
    while (cursor < toNinety.length && (end || toNinety[cursor].deadline < t)) {
      const { result, center, members, deadline } = toNinety[cursor++];
      const alive = outcome(result.ninety, members, deadline > t);
      if (!alive.length) result.state = "wiped";
      else if (alive.every((m) => Math.min(t, deadline) - m.trail.at(-1)!.t <= 15)) {
        const held = alive.filter((m) => inside(m, center)).length > alive.length / 2;
        result.state = alive.length === members.length ? (held ? "held" : "left") : (held ? "lossHeld" : "lossLeft");
      }
    }
  }

  function finishCircle(end: boolean) {
    for (const { result, members } of toCircle) outcome(result.next, members, end);
    toCircle.length = 0;
  }

  function observe(mover: Member, roster: Iterable<Member>, circle: Circle, phase: number, hasKill: boolean) {
    const now = mover.trail.at(-1)!;
    const prev = mover.trail.at(-2);
    if (!prev || now.t <= prev.t || now.t - prev.t > 15) return;
    const first = (v: number) => Math.max(0, Math.ceil((v - radius) / CELL_METERS - 0.5));
    const last = (v: number) => Math.min(31, Math.floor((v + radius) / CELL_METERS - 0.5));
    for (let x = first(now.x); x <= last(now.x); x++) {
      for (let y = first(now.y); y <= last(now.y); y++) {
        const center = { x: (x + 0.5) * CELL_METERS, y: (y + 0.5) * CELL_METERS };
        const key = [mover.team, x, y].join("|");
        if (seen.has(key) || distance(prev, center) <= radius || distance(now, center) > radius) continue;
        const members = [...roster].filter((m) => m.team === mover.team);
        if (members.some((m) => now.t - m.trail.at(-1)!.t > 15)) continue;
        // 한 사람의 경계 통과로 과반이 성립해야 한다.
        if (members.filter((m) => inside(m, center)).length !== Math.floor(members.length / 2) + 1) continue;
        seen.add(key);
        const speed = distance(prev, now) / (now.t - prev.t);
        const movement = prev.vehicle || now.vehicle ? (speed >= 15 ? "fastVehicle" : "vehicle") : "foot";
        const band = terrain(center.x, center.y);
        const comparison: NonNullable<PilotRow["comparison"]> = {
          ...band, circle: circle.t, size: members.length, standing: members.filter((m) => !m.down).length,
          health: members.reduce((s, m) => s + (m.down ? 0 : m.trail.at(-1)!.health), 0) / members.length,
          hasKill, radiusRatio: distance(center, circle) / circle.radius,
          approach: { team: mover.team, t: now.t, movement },
        };
        const row = { phase, type: band.density + band.elevation, comparison, final: false, remaining: 0, combatReady: 0 };
        const result: Approach = {
          movement, speed, direction: distance(now, circle) < distance(prev, circle) ? "inward" : "outward",
          state: "unknown", ninety: row, next: { ...row },
        };
        entries.push(result);
        const pending = { result, center, members, deadline: now.t + 90 };
        toNinety.push(pending);
        toCircle.push(pending);
      }
    }
  }

  return { entries, advance, finishCircle, observe };
}
