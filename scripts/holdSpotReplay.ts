import { measuredMatchHolds, type HoldSource } from "../lib/hold-spots/compute";
import { addMatch, emptyDailyFile, parseDailyFile } from "../lib/hold-spots/daily";
import { readTelemetryEvents } from "../lib/pubg/telemetryDownload";
import { hasMatchingTelemetryDefinition, parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "../lib/pubg-analysis/telemetrySource";

const LIMITS = { maxTelemetryCompressedBytes: 60 * 1024 * 1024, maxTelemetryDecompressedBytes: 200 * 1024 * 1024 };

export async function readHoldTelemetry(match: any, id: string): Promise<HoldSource> {
  if (match?.data?.id !== id) throw new Error("match id mismatch");
  const asset = relationshipBoundTelemetryAsset(match);
  if (!asset) throw new Error("asset missing");
  const url = parseOrdinaryTelemetryUrl((asset.asset.attributes as { URL?: unknown } | undefined)?.URL, asset.id);
  const response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: "error" });
  if (!response.ok) throw new Error("telemetry " + response.status);
  const events = await readTelemetryEvents(response, LIMITS);
  if (!hasMatchingTelemetryDefinition(events, id, "steam") && !hasMatchingTelemetryDefinition(events, id, "kakao")) {
    throw new Error("telemetry id mismatch");
  }
  return { data: match, events };
}

export async function replaySource(id: string, apiKey: string): Promise<HoldSource | null> {
  for (const platform of ["steam", "kakao"]) {
    const response = await fetch("https://api.pubg.com/shards/" + platform + "/matches/" + encodeURIComponent(id), {
      headers: { Authorization: "Bearer " + apiKey, Accept: "application/vnd.api+json" },
      signal: AbortSignal.timeout(20000), redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) continue;
      if (response.status === 429) await new Promise(resolve => setTimeout(resolve, 61000));
      throw new Error("match " + response.status);
    }
    return readHoldTelemetry(await response.json(), id);
  }
  return null;
}

export async function replayDay(date: string, ids: string[], load: (id: string) => Promise<HoldSource | null>, workers = 6) {
  const file = emptyDailyFile(date);
  let cursor = 0;
  const failures: Record<string, number> = {};
  const skip = (reason: string) => { failures[reason] = (failures[reason] ?? 0) + 1; };
  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const source = await load(id);
          if (!source) { skip("missing"); break; }
          const match = measuredMatchHolds(source);
          if (!match) skip("ineligible");
          else addMatch(file, id, match);
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (/^match 40[13]$/.test(message)) throw error;
          if (attempt === 2) skip(/^(match|telemetry) \d+$/.test(message) ? message : "failed");
          else await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000));
        }
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  return { file: parseDailyFile(file, date), failures };
}
