import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { compareOfficialCrates, fetchOfficialCrates, STORED_CRATE_COLUMNS, type OfficialCrateComparison, type StoredCrate } from "../lib/crates/officialCatalog";
import { toKstInputValue } from "../lib/crates/saleStatus";
import { deliverDailyStorageReport } from "./send_daily_storage_report";

const STATE_KEY = "crate_official_notified";
const MESSAGE_LIMIT = 1900;
const ADMIN_URL = "https://bgms.kr/admin/game-data";

export function buildCrateAlertLines(result: OfficialCrateComparison) {
  return [
    ...result.added.map(crate => `🆕 새 상자: ${crate.name} (${crate.itemCount}종)`),
    ...result.changed.map(crate => `✏️ 구성 변경: ${crate.name} · ${crate.differences.slice(0, 3).join(", ")}${crate.differences.length > 3 ? ` 외 ${crate.differences.length - 3}건` : ""}`),
    ...result.missing.map(name => `❓ 확률표에서 빠짐: ${name} (판매 종료인지 확인)`),
    ...result.hiddenButListed.map(name => `👀 숨긴 상자가 확률표에 있음: ${name} (재판매인지 확인)`),
    ...result.endingSoon.map(crate => `⏰ 곧 종료: ${crate.name} (${toKstInputValue(crate.endDate).replace("T", " ")} 자동 숨김)`),
  ];
}

/** 이미 알린 내용은 빼고 새로 생긴 것만 메시지로 만든다. */
export function buildCrateAlert(lines: string[], notified: string[]) {
  const fresh = lines.filter(line => !notified.includes(line));
  if (fresh.length === 0) return null;
  const footer = `\n\n확인: ${ADMIN_URL} → 은신처 상점`;
  const body = `📦 **상자 시뮬레이터 확인 필요**\n${fresh.join("\n")}`;
  const limit = MESSAGE_LIMIT - footer.length;
  return (body.length > limit ? `${body.slice(0, limit - 1)}…` : body) + footer;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (!url || !key || (!webhookUrl && !dryRun)) throw new Error("crate-check-env-missing");

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const [official, stored, state] = await Promise.all([
    fetchOfficialCrates(),
    supabase.from("crate_templates").select(STORED_CRATE_COLUMNS),
    supabase.from("system_settings").select("value").eq("key", STATE_KEY).maybeSingle(),
  ]);
  if (stored.error) throw new Error(stored.error.message);
  if (state.error) throw new Error(state.error.message);

  const lines = buildCrateAlertLines(compareOfficialCrates(official, stored.data as unknown as StoredCrate[]));
  const previous = state.data?.value ?? "";
  const message = buildCrateAlert(lines, previous.split("\n"));
  console.log(message ?? "새로 알릴 내용이 없습니다.");
  if (dryRun) return;

  if (message) await deliverDailyStorageReport(webhookUrl!, message);
  // 전송이 끝난 뒤에만 기록해, 실패하면 다음 실행에서 다시 알린다.
  if (lines.join("\n") !== previous) {
    const { error } = await supabase.from("system_settings").upsert({
      key: STATE_KEY, value: lines.join("\n"), description: "상자 확률표 점검에서 이미 Discord로 알린 내용", updated_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
