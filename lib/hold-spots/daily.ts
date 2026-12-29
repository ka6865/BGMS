import { HOLD_SECONDS, MAX_COUNTED_SECONDS, HOLD_MATCH_TYPES, TEAM_SIZES, type MatchHolds } from "./compute";
import maps from "./maps.json";

// 칸·페이즈·흰 원 구간별 [점유 수, 상위권 수]. 팀·계정 정보는 남기지 않는다.
export type CellMetrics = [observations: number, seconds: number, attacks: number, losses: number];
export type DailyCohort = { metrics?: Record<string, CellMetrics>; matches: number; cells: Record<string, [number, number]>; cellMatches: Record<string, number> };
export type HoldVersion = 2 | 3;
export type DailyHoldFile = { version: HoldVersion; date: string; matchIds: string[]; cohorts: Record<string, DailyCohort> };

export const dailyHoldObjectKey = (date: string, version: HoldVersion = 3) => `hold-spots/v${version}/daily/${date}.json`;
export const cohortKey = (m: Pick<MatchHolds, "map" | "matchType" | "teamSize" | "fpp">) =>
  `${m.map}|${m.matchType}|${m.teamSize}|${m.fpp ? "fpp" : "tpp"}`;

const COHORT_KEY = new RegExp(`^(${Object.keys(maps).join("|")})\\|(${HOLD_MATCH_TYPES.join("|")})\\|(${Object.values(TEAM_SIZES).join("|")})\\|(fpp|tpp)$`);
const ROW_KEY = /^\d{1,2}:\d{1,2}:\d{1,2}:(inside|edge|outside)$/;
const CELL_KEY = /^\d{1,2}:\d{1,2}$/;
const MATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const emptyDailyFile = (date: string, version: HoldVersion = 3): DailyHoldFile => ({ version, date, matchIds: [], cohorts: {} });

/** 같은 경기는 한 번만 더한다. 더했으면 true. */
export function addMatch(file: DailyHoldFile, matchId: string, match: MatchHolds): boolean {
  if (file.matchIds.includes(matchId)) return false;
  file.matchIds.push(matchId);
  const cohort = (file.cohorts[cohortKey(match)] ??= { matches: 0, cells: {}, cellMatches: {} });
  cohort.matches++;
  for (const hold of match.holds) {
    const row = (cohort.cells[`${hold.cell}:${hold.phase}:${hold.bucket}`] ??= [0, 0]);
    row[0]++;
    row[1] += Number(hold.top);
    if (file.version === 3 && hold.metrics) {
      const cells = cohort.metrics ??= {};
      const totals = cells[hold.cell] ??= [0, 0, 0, 0];
      totals[0]++;
      totals[1] += hold.metrics.seconds;
      totals[2] += Number(hold.metrics.attack);
      totals[3] += Number(hold.metrics.loss);
    }
  }
  for (const cell of new Set(match.holds.map((hold) => hold.cell))) cohort.cellMatches[cell] = (cohort.cellMatches[cell] ?? 0) + 1;
  return true;
}

export function parseDailyFile(value: unknown, date: string, version: HoldVersion = 3): DailyHoldFile {
  if (!isRecord(value) || value.version !== version || value.date !== date || !Array.isArray(value.matchIds)
    || !value.matchIds.every((id) => typeof id === "string" && MATCH_ID.test(id)) || !isRecord(value.cohorts)) {
    throw new Error("Invalid daily hold-spot file");
  }
  for (const [key, cohort] of Object.entries(value.cohorts)) {
    if (!COHORT_KEY.test(key) || !isRecord(cohort) || !count(cohort.matches) || !isRecord(cohort.cells) || !isRecord(cohort.cellMatches)
      || !Object.entries(cohort.cells).every(([k, v]) => ROW_KEY.test(k) && Array.isArray(v) && v.length === 2 && count(v[0]) && count(v[1]) && v[1] <= v[0])
      || !Object.entries(cohort.cellMatches).every(([k, v]) => CELL_KEY.test(k) && count(v) && v <= (cohort.matches as number))) {
      throw new Error("Invalid daily hold-spot cohort");
    }
    if (cohort.metrics !== undefined) {
      if (version === 2) throw new Error("Unexpected v2 hold-spot metrics");
      const holds = new Map<string, number>();
      for (const [row, [n]] of Object.entries(cohort.cells as DailyCohort["cells"])) {
        const cell = row.split(":").slice(0, 2).join(":");
        holds.set(cell, (holds.get(cell) ?? 0) + n);
      }
      if (!isRecord(cohort.metrics) || !Object.entries(cohort.metrics).every(([cell, v]) =>
        CELL_KEY.test(cell) && Array.isArray(v) && v.length === 4 && v.every(count)
        && v[0] > 0 && v[0] <= (holds.get(cell) ?? 0) && v[1] >= HOLD_SECONDS * v[0]
        && v[1] <= MAX_COUNTED_SECONDS * v[0] && v[2] <= v[0] && v[3] <= v[0])) {
        throw new Error("Invalid daily hold-spot metrics");
      }
    }
  }
  return value as DailyHoldFile;
}

const MIN_BASELINE_HOLDS = 30;
export const SHRINK_HOLDS = 10;
type Cell = { holds: number; top: number; expected: number; matches: number };

/** 페이즈×흰 원 구간 기준선 대비 칸별 상위권 비율. 표본이 얇은 구간은 페이즈, 전체 순으로 넓힌다. */
function scoreCells(cohorts: DailyCohort[], baselineFrom: DailyCohort[] = cohorts): Map<string, Cell> {
  const tally = new Map<string, [number, number]>();
  const bump = (key: string, [holds, top]: [number, number]) => {
    const t = tally.get(key) ?? [0, 0];
    tally.set(key, [t[0] + holds, t[1] + top]);
  };
  for (const cohort of baselineFrom) {
    for (const [key, row] of Object.entries(cohort.cells)) {
      const [, , phase, bucket] = key.split(":");
      bump(`${phase}:${bucket}`, row);
      bump(phase, row);
      bump("", row);
    }
  }
  const rate = (phase: string, bucket: string) => {
    for (const key of [`${phase}:${bucket}`, phase, ""]) {
      const t = tally.get(key);
      if (t && (t[0] >= MIN_BASELINE_HOLDS || key === "")) return t[1] / t[0];
    }
    return 0;
  };
  const cells = new Map<string, Cell>();
  for (const cohort of cohorts) {
    for (const [key, [holds, top]] of Object.entries(cohort.cells)) {
      const [x, y, phase, bucket] = key.split(":");
      const cell = cells.get(`${x}:${y}`) ?? { holds: 0, top: 0, expected: 0, matches: 0 };
      cell.holds += holds;
      cell.top += top;
      cell.expected += holds * rate(phase, bucket);
      cells.set(`${x}:${y}`, cell);
    }
    for (const [key, matches] of Object.entries(cohort.cellMatches)) {
      const cell = cells.get(key);
      if (cell) cell.matches += matches;
    }
  }
  return cells;
}

export const holdLift = (cell: Pick<Cell, "holds" | "top" | "expected">) => (cell.top - cell.expected) / (cell.holds + SHRINK_HOLDS);

export function pearson(xs: number[], ys: number[]): number | null {
  if (xs.length < 3) return null;
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const mx = mean(xs);
  const my = mean(ys);
  const sxy = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0);
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const syy = ys.reduce((a, y) => a + (y - my) ** 2, 0);
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

/**
 * 날짜를 번갈아 두 묶음으로 나눠 칸별 점수가 재현되는지 본다.
 * 공개 기준을 정하기 위한 점검이며, r이 낮으면 지도 표시는 잡음이다.
 */
export function evaluateCohort(days: DailyCohort[], minMatches = 5, minHolds = 8) {
  const all = scoreCells(days);
  const spots = [...all.values()].filter((c) => c.matches >= minMatches && c.holds >= minHolds);
  const lifts = spots.map(holdLift);
  const a = scoreCells(days.filter((_, i) => i % 2 === 0), days);
  const b = scoreCells(days.filter((_, i) => i % 2 === 1), days);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [key, left] of a) {
    const right = b.get(key);
    if (right && left.holds >= 4 && right.holds >= 4) {
      xs.push((left.top - left.expected) / left.holds);
      ys.push((right.top - right.expected) / right.holds);
    }
  }
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  return {
    matches: days.reduce((sum, day) => sum + day.matches, 0),
    holds: [...all.values()].reduce((sum, c) => sum + c.holds, 0),
    spots: spots.length,
    good: lifts.filter((l) => l >= 0.1).length,
    bad: lifts.filter((l) => l <= -0.1).length,
    liftSplitR: pearson(xs, ys),
    liftSplitCells: xs.length,
    frequencySplitR: pearson(keys.map((k) => a.get(k)?.holds ?? 0), keys.map((k) => b.get(k)?.holds ?? 0)),
  };
}
