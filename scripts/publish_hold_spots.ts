import dotenv from "dotenv";
import { dailyHoldObjectKey, parseDailyFile, type DailyHoldFile } from "../lib/hold-spots/daily";
import { PUBLIC_DAYS, PUBLIC_HOLD_SPOTS_KEY, buildPublicHoldSpots, parsePublicHoldSpots } from "../lib/hold-spots/snapshot";
import { downloadFromR2, uploadToR2 } from "../lib/pubg-analysis/r2Service";

// 최근 일별 집계로 지도 공개 파일 하나를 만든다. --write 없이는 요약만 출력한다.
async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--write" && !/^--env-file=/.test(arg))) throw new Error("Usage: publish_hold_spots.ts [--write] [--env-file=FILE]");
  const envFile = args.find((arg) => arg.startsWith("--env-file="))?.slice(11);
  if (envFile) dotenv.config({ path: envFile, quiet: true });

  const files: DailyHoldFile[] = [];
  for (let offset = 0; offset < PUBLIC_DAYS; offset++) {
    const date = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    const stored = await downloadFromR2(dailyHoldObjectKey(date));
    if (stored !== null) files.push(parseDailyFile(JSON.parse(stored), date));
  }
  if (files.length === 0) throw new Error("No daily hold-spot files");
  const published = parsePublicHoldSpots(buildPublicHoldSpots(files, new Date().toISOString()));
  console.log(JSON.stringify({ days: files.length, cohorts: Object.keys(published.cohorts).length }));
  for (const [key, snapshot] of Object.entries(published.cohorts).sort()) {
    console.log(JSON.stringify({ cohort: key, matches: snapshot.matches, spots: snapshot.spots.length }));
  }
  if (args.includes("--write")) await uploadToR2(PUBLIC_HOLD_SPOTS_KEY, JSON.stringify(published));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hold-spot publish failed");
  process.exitCode = 1;
});
