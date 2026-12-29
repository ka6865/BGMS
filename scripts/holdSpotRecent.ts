import { dailyHoldObjectKey, parseDailyFile, type DailyHoldFile } from "../lib/hold-spots/daily";
import { downloadFromR2, uploadRecoveryObjectToR2 } from "../lib/pubg-analysis/r2Service";

export function recentDates(now: number) {
  return Array.from({ length: 14 }, (_, i) => new Date(now - (13 - i) * 86400000).toISOString().slice(0, 10));
}

export async function existingDay(date: string, version: 2 | 3) {
  const raw = await downloadFromR2(dailyHoldObjectKey(date, version));
  return raw === null ? null : parseDailyFile(JSON.parse(raw), date, version);
}

/** 과거 v2 합계 복사는 금지한다. 재생한 경기와 원본의 ID·모드별 건수만 대조한다. */
export function verifyReplay(original: DailyHoldFile, replay: DailyHoldFile) {
  parseDailyFile(original, original.date, 2);
  parseDailyFile(replay, original.date, 3);
  const ids = new Set(replay.matchIds);
  if (!ids.size || ids.size !== replay.matchIds.length || ids.size !== original.matchIds.length
    || new Set(original.matchIds).size !== ids.size || original.matchIds.some(id => !ids.has(id))) {
    throw new Error("Incomplete replay match set");
  }
  if (Object.keys(replay.cohorts).length !== Object.keys(original.cohorts).length
    || Object.values(replay.cohorts).reduce((n, c) => n + c.matches, 0) !== ids.size) {
    throw new Error("Incomplete replay cohorts");
  }
  for (const [key, cohort] of Object.entries(replay.cohorts)) {
    if (cohort.matches !== original.cohorts[key]?.matches) throw new Error("Replay cohort mismatch");
    const holds = Object.values(cohort.cells).reduce((n, [count]) => n + count, 0);
    const measured = Object.values(cohort.metrics ?? {}).reduce((n, [count]) => n + count, 0);
    if (measured !== holds) throw new Error("Incomplete replay metrics");
  }
}

export async function saveReplay(file: DailyHoldFile) {
  const original = await existingDay(file.date, 2);
  if (!original) throw new Error("Missing v2 source");
  verifyReplay(original, file);
  const key = dailyHoldObjectKey(file.date, 3);
  const body = JSON.stringify(file);
  // If-None-Match: * 로 일별 수집과 경합해도 기존 파일을 교체하지 않는다.
  await uploadRecoveryObjectToR2(key, body);
  if (await downloadFromR2(key) !== body) throw new Error("Replay verification failed");
}
