import dotenv from "dotenv";
import { existingDay, recentDates, saveReplay, verifyReplay } from "./holdSpotRecent";
import { replayDay, replaySource } from "./holdSpotReplay";

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--write" && !arg.startsWith("--env-file="))) {
    throw new Error("Usage: backfill_recent_hold_spots.ts [--write] [--env-file=FILE]");
  }
  const env = args.find(arg => arg.startsWith("--env-file="))?.slice(11);
  if (env) dotenv.config({ path: env, quiet: true });
  const write = args.includes("--write");
  const key = process.env.PUBG_API_KEY?.trim().split(/\s+/)[0];
  if (!key) throw new Error("Missing PUBG_API_KEY");
  const seen = new Set<string>();
  const pending = [];
  for (const date of recentDates(Date.now())) {
    const source = await existingDay(date, 2);
    const target = await existingDay(date, 3);
    if (!source || target) console.log(JSON.stringify({ date, status: target ? "existing" : "no-source" }));
    for (const id of new Set([...(source?.matchIds ?? []), ...(target?.matchIds ?? [])])) {
      if (seen.has(id)) throw new Error("Duplicate match across days");
      seen.add(id);
    }
    if (source?.matchIds.length && !target) pending.push(source);
  }
  for (const source of pending) {
    const { date, matchIds } = source;
    const { file, failures } = await replayDay(date, matchIds, id => replaySource(id, key));
    console.log(JSON.stringify({ date, expected: matchIds.length, measured: file.matchIds.length, failures, write }));
    if (Object.keys(failures).length) {
      process.exitCode = 1;
      continue;
    }
    verifyReplay(source, file);
    if (write) await saveReplay(file);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Recent hold-spot replay failed");
  process.exitCode = 1;
});
