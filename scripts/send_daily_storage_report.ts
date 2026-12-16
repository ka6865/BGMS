import axios from "axios";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getR2BucketUsage } from "../lib/pubg-analysis/r2Service";
import { getSupabaseDatabaseLimitBytes, R2_FREE_STORAGE_LIMIT_BYTES } from "../lib/admin-agent/storage-limits";
import { buildDailyReportStepWarnings, buildDailyStorageReport, requireCompleteDailyReportR2Usage, type MetaCollectionCounts,
  countMemberSync,
  parseMemberSyncRun,
  type MemberSyncCounts } from "../lib/admin-agent/dailyStorageReport";

export async function deliverDailyStorageReport(webhookUrl: string, message: string) {
  let deliveryUrl: URL;
  try {
    deliveryUrl = new URL(webhookUrl);
  } catch {
    throw new Error("daily-storage-report-discord-url-invalid");
  }
  if (deliveryUrl.protocol !== "https:") throw new Error("daily-storage-report-discord-url-invalid");
  deliveryUrl.searchParams.set("wait", "true");
  let response;
  try {
    response = await axios.post(deliveryUrl.toString(), { content: message, allowed_mentions: { parse: [] } }, {
      timeout: 8_000,
      validateStatus: () => true,
    });
  } catch (error: any) {
    if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT" || /timeout|timed out/i.test(String(error?.message || ""))) {
      throw new Error("daily-storage-report-discord-timeout");
    }
    throw new Error("daily-storage-report-discord-request-failed");
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`daily-storage-report-discord-http-${response.status}`);
  }
  if (typeof response.data?.id !== "string" || !response.data.id) {
    throw new Error("daily-storage-report-discord-receipt-missing");
  }
  return { status: response.status, messageId: response.data.id };
}

function asCount(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** KST 기준 오늘에서 daysAgo일 전 날짜의 [시작, 끝) UTC 시각과 YYYY-MM-DD를 돌려준다. */
function kstDayRange(daysAgo: number, now = Date.now()) {
  const day = new Date(now + KST_OFFSET_MS - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const start = Date.parse(`${day}T00:00:00+09:00`);
  return { day, start: new Date(start).toISOString(), end: new Date(start + 86_400_000).toISOString() };
}

async function fetchMetaCollectionCounts(supabase: SupabaseClient): Promise<MetaCollectionCounts> {
  const since = new Date(Date.now() - 86_400_000).toISOString();
  // 랭커 조합은 다음 날 수집되므로 확정된 2일 전과 어제를 본다.
  const days = [kstDayRange(2), kstDayRange(1)];
  const [weaponMeta, ...rankerResults] = await Promise.all([
    supabase.from("weapon_meta_match_samples").select("id", { count: "exact", head: true }).gte("created_at", since),
    ...days.flatMap(({ start, end }) => [
      supabase.from("ranker_weapon_loadout_matches").select("match_id", { count: "exact", head: true })
        .gte("played_at", start).lt("played_at", end),
      supabase.from("ranker_weapon_loadout_matches").select("match_id", { count: "exact", head: true })
        .gte("played_at", start).lt("played_at", end).neq("part_burst", "[]"),
    ]),
  ]);
  if (weaponMeta.error || rankerResults.some(result => result.error)) {
    throw new Error("daily-storage-report-meta-count-failed");
  }
  return {
    weaponMetaRows24h: weaponMeta.count ?? 0,
    rankerDays: days.map(({ day }, index) => ({
      day,
      matches: rankerResults[index * 2].count ?? 0,
      withBurst: rankerResults[index * 2 + 1].count ?? 0,
    })),
  };
}

async function fetchMemberSyncCounts(supabase: SupabaseClient): Promise<MemberSyncCounts> {
  const [profiles, states] = await Promise.all([
    supabase.from("profiles").select("pubg_nickname, pubg_platform, last_active_at").not("pubg_nickname", "is", null),
    supabase.from("pubg_linked_player_sync_state").select("platform, normalized_nickname, last_success_at"),
  ]);
  if (profiles.error || states.error) throw new Error("daily-storage-report-member-count-failed");
  return countMemberSync(profiles.data ?? [], states.data ?? [], parseMemberSyncRun(process.env.SYNC_SUMMARY));
}

async function main() {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!webhookUrl || !supabaseUrl || !serviceRoleKey) {
    throw new Error("daily-storage-report-required-environment-missing");
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const [databaseResult, processedResult, masterResult, benchmarkResult, r2Usage, metaCollection, memberSync] = await Promise.all([
    supabase.rpc("get_db_size"),
    supabase.from("processed_match_telemetry").select("*", { count: "exact", head: true }),
    supabase.from("match_master_telemetry").select("*", { count: "exact", head: true }),
    supabase.from("global_benchmarks").select("*", { count: "exact", head: true }),
    getR2BucketUsage(),
    fetchMetaCollectionCounts(supabase),
    fetchMemberSyncCounts(supabase),
  ]);
  if (databaseResult.error) throw new Error("daily-storage-report-db-size-failed");
  if (processedResult.error || masterResult.error || benchmarkResult.error) {
    throw new Error("daily-storage-report-match-count-failed");
  }
  const r2Bytes = requireCompleteDailyReportR2Usage(r2Usage);

  const message = buildDailyStorageReport({
    databaseBytes: Number(databaseResult.data),
    databaseLimitBytes: getSupabaseDatabaseLimitBytes(),
    r2Bytes,
    r2LimitBytes: R2_FREE_STORAGE_LIMIT_BYTES,
    processedTelemetryRows: processedResult.count ?? 0,
    masterTelemetryRows: masterResult.count ?? 0,
    benchmarkRows: benchmarkResult.count ?? 0,
    scraper: {
      succeeded: asCount(process.env.SCRAPER_SUCCEEDED),
      skipped: asCount(process.env.SCRAPER_SKIPPED),
      failed: asCount(process.env.SCRAPER_FAILED),
      rateLimited: asCount(process.env.SCRAPER_RATE_LIMITED),
    },
    metaCollection,
    memberSync,
    runUrl: process.env.RUN_URL || "(실행 URL 없음)",
    stepWarnings: buildDailyReportStepWarnings(process.env),
  });

  const receipt = await deliverDailyStorageReport(webhookUrl, message);
  console.log("일일 DB/R2 점검 보고를 Discord에 전송했습니다.", { status: receipt.status, messageId: receipt.messageId });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
