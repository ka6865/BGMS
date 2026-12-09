import dotenv from "dotenv";
import { dailyHoldObjectKey, evaluateCohort, parseDailyFile, type DailyCohort } from "../lib/hold-spots/daily";
import { downloadFromR2 } from "../lib/pubg-analysis/r2Service";

// 읽기 전용: 최근 N일 일별 집계로 칸별 점수의 재현성을 점검한다.
async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const envFile = value("env-file");
  if (envFile) dotenv.config({ path: envFile, quiet: true });
  const days = Number(value("days") ?? 14);
  if (!Number.isInteger(days) || days < 2 || days > 60) throw new Error("--days must be 2..60");

  // 지도 공개 단위는 맵·경기 종류·팀 규모이므로 TPP/FPP는 합쳐서 본다.
  const groups = new Map<string, DailyCohort[]>();
  let loaded = 0;
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    const stored = await downloadFromR2(dailyHoldObjectKey(date));
    if (stored === null) continue;
    loaded++;
    const file = parseDailyFile(JSON.parse(stored), date);
    const merged = new Map<string, DailyCohort>();
    for (const [key, cohort] of Object.entries(file.cohorts)) {
      const group = key.split("|").slice(0, 3).join("|");
      const target = merged.get(group) ?? { matches: 0, cells: {}, cellMatches: {} };
      target.matches += cohort.matches;
      for (const [row, [holds, top]] of Object.entries(cohort.cells)) {
        const current = target.cells[row] ?? [0, 0];
        target.cells[row] = [current[0] + holds, current[1] + top];
      }
      for (const [cell, matches] of Object.entries(cohort.cellMatches)) target.cellMatches[cell] = (target.cellMatches[cell] ?? 0) + matches;
      merged.set(group, target);
    }
    for (const [group, cohort] of merged) groups.set(group, [...(groups.get(group) ?? []), cohort]);
  }
  console.log(JSON.stringify({ requestedDays: days, loadedDays: loaded }));
  const fixed = (n: number | null) => (n === null ? "-" : n.toFixed(2));
  console.log("cohort\tdays\tmatches\tholds\tspots\tgood\tbad\tliftR(cells)\tfreqR");
  for (const [group, cohorts] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const r = evaluateCohort(cohorts);
    console.log([group, cohorts.length, r.matches, r.holds, r.spots, r.good, r.bad, `${fixed(r.liftSplitR)}(${r.liftSplitCells})`, fixed(r.frequencySplitR)].join("\t"));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hold-spot evaluation failed");
  process.exitCode = 1;
});
