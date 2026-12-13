import { kstDate, record } from "../pubg/rankerSource";
import { WEAPON_NAMES } from "./constants";
import { hasMatchingTelemetryDefinition } from "./telemetrySource";
import { categorizeWeapon } from "./weaponMetaBurst";

export const RANKER_LOADOUT_LIMIT = 500;

export type RankerLoadoutVote = { weapon_name: string; parts: string[]; votes: number };
export type RankerLoadoutReport = {
  weapon_name: string;
  sample_count: number;
  combinations: { parts: string[]; votes: number }[];
};

const weaponAliases: Record<string, string> = { duncanshk416: "M416", lunchmeatsak47: "AKM", famasg2: "파마스" };
const partId = /^Item_Attach_Weapon_[A-Za-z0-9_]+_C$/;
// 집계 RPC에도 같은 파츠 종류 규칙을 적용한다.
const partFamilyVariant = /^(Item_Attach_Weapon_(?:Magazine_(?:ExtendedQuickDraw|Extended|QuickDraw)|Muzzle_(?:Compensator|FlashHider|Suppressor)))_(?:Large|Medium|Small|SniperRifle)_C$/;

// 참가 단위 수가 달라도 상위 약 30% 입상이 되도록 모드별 최종 순위 컷을 둔다.
const placementCut: Record<string, number> = { solo: 20, duo: 10, squad: 5 };

export function getPlacedRankers(match: unknown, id: string, day: string, rankers: ReadonlySet<string>) {
  const source = record(match);
  const data = record(source?.data);
  const attr = record(data?.attributes);
  if (data?.type !== "match" || data.id !== id || attr?.shardId !== "steam" || typeof attr.gameMode !== "string"
    || !Object.hasOwn(placementCut, attr.gameMode)
    || attr.matchType !== "competitive" || attr.isCustomMatch !== false || typeof attr.createdAt !== "string"
    || !Number.isFinite(Date.parse(attr.createdAt)) || kstDate(new Date(attr.createdAt)) !== day) return null;

  const cut = placementCut[attr.gameMode as string];
  const accounts = new Set<string>();
  if (!Array.isArray(source?.included)) return null;
  for (const item of source.included) {
    const player = record(item);
    const stats = record(record(player?.attributes)?.stats);
    const id = stats?.playerId;
    const place = stats?.winPlace;
    if (player?.type === "participant" && typeof id === "string" && rankers.has(id)
      && typeof place === "number" && Number.isInteger(place) && place >= 1 && place <= cut) accounts.add(id);
  }
  return accounts.size ? { playedAt: attr.createdAt, accounts } : null;
}

type LateShot = { account: string; name: string; parts: string[]; at: number; attackId: unknown };

// 순위 컷 안의 랭커가 4페이즈 이후 쏜 총기 사격만 고른다. 조합 집계와 명중률 집계가 같은 표본을 쓴다.
function lateRankerShots(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>) {
  if (!Array.isArray(rawEvents) || !hasMatchingTelemetryDefinition(rawEvents, matchId, "steam")) {
    throw new Error("telemetry_match_mismatch");
  }
  const events = rawEvents.map(record);
  let lateStart = Infinity;
  for (const event of events) {
    if (event?._T !== "LogPhaseChange" || event.phase !== 4 || typeof event._D !== "string") continue;
    const at = Date.parse(event._D);
    if (Number.isFinite(at)) lateStart = Math.min(lateStart, at);
  }
  const shots: LateShot[] = [];
  if (!Number.isFinite(lateStart)) return { events, shots };
  for (const event of events) {
    if (event?._T !== "LogPlayerAttack" || event.attackType !== "Weapon" || typeof event._D !== "string") continue;
    const at = Date.parse(event._D);
    const account = record(event.attacker)?.accountId;
    if (!(at >= lateStart) || typeof account !== "string" || !accounts.has(account)) continue;
    const weapon = record(event.weapon);
    const id = weapon?.itemId;
    const rawParts = weapon?.attachedItems;
    if (typeof id !== "string" || !/^Item_Weapon_[A-Za-z0-9_-]+_C$/.test(id)
      || categorizeWeapon(id) === "OTHERS" || !Array.isArray(rawParts)
      || !rawParts.every((part): part is string => typeof part === "string" && partId.test(part))) continue;

    const short = id.slice("Item_Weapon_".length, -2);
    const name = weaponAliases[short.toLowerCase()] ?? WEAPON_NAMES[id] ?? WEAPON_NAMES[short] ?? short;
    const parts = [...new Set(rawParts.map(part => part.replace(partFamilyVariant, "$1_C")))].sort();
    shots.push({ account, name, parts, at, attackId: event.attackId });
  }
  return { events, shots };
}

export function summarizeRankerLoadouts(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerLoadoutVote[] {
  const { shots } = lateRankerShots(rawEvents, matchId, accounts);
  const samples = new Map<string, { name: string; combinations: Map<string, { parts: string[]; count: number; lastShot: number }> }>();
  for (const { account, name, parts, at } of shots) {
    const key = JSON.stringify([account, name]);
    const sample = samples.get(key) ?? { name, combinations: new Map() };
    samples.set(key, sample);
    const combination = JSON.stringify(parts);
    const observation = sample.combinations.get(combination) ?? { parts, count: 0, lastShot: at };
    observation.count++;
    observation.lastShot = Math.max(observation.lastShot, at);
    sample.combinations.set(combination, observation);
  }

  const result = new Map<string, RankerLoadoutVote>();
  for (const { name, combinations } of samples.values()) {
    const [mostUsed] = [...combinations.values()].sort((a, b) => b.count - a.count || b.lastShot - a.lastShot);
    const key = JSON.stringify([name, mostUsed.parts]);
    const vote = result.get(key) ?? { weapon_name: name, parts: mostUsed.parts, votes: 0 };
    vote.votes++;
    result.set(key, vote);
  }
  return [...result.values()];
}

// 파츠 ID의 네 번째 토큰이 장착 슬롯이다. 슬롯마다 미장착(null)도 하나의 비교 대상으로 센다.
export const PART_ACCURACY_SLOTS = ["Muzzle", "Lower", "Magazine", "Stock", "Upper", "SideRail"] as const;
export type RankerPartAccuracy = { weapon_name: string; slot: string; part: string | null; shots: number; hits: number; players: number };

/**
 * 발사 1건(LogPlayerAttack)마다 같은 attackId로 적 플레이어에게 총기 피해(LogPlayerTakeDamage)를 준 적이 있으면 명중 1건이다.
 * 산탄처럼 한 발에 피해가 여러 번 기록돼도 1건으로 세고, 같은 팀 피해는 제외한다.
 */
function scoredRankerShots(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>) {
  const { events, shots } = lateRankerShots(rawEvents, matchId, accounts);
  const hits = new Set<string>();
  for (const event of events) {
    if (event?._T !== "LogPlayerTakeDamage" || event.damageTypeCategory !== "Damage_Gun") continue;
    const attacker = record(event.attacker);
    const victim = record(event.victim);
    const account = attacker?.accountId;
    if (typeof account !== "string" || !accounts.has(account) || victim?.accountId === account
      || (attacker?.teamId !== undefined && victim?.teamId === attacker.teamId)) continue;
    if (typeof event.attackId === "number") hits.add(`${account}|${event.attackId}`);
  }
  return shots.filter(shot => typeof shot.attackId === "number")
    .map(shot => ({ ...shot, hit: hits.has(`${shot.account}|${shot.attackId}`) ? 1 : 0 }));
}

function tally<T extends object>(rows: Map<string, T & { shots: number; hits: number; accounts: Set<string> }>, key: string, base: T, account: string, hit: number) {
  const row = rows.get(key) ?? { ...base, shots: 0, hits: 0, accounts: new Set<string>() };
  row.shots++;
  row.hits += hit;
  row.accounts.add(account);
  rows.set(key, row);
}
const withPlayers = <T extends { accounts: Set<string> }>(rows: Iterable<T>) => [...rows].map(({ accounts, ...row }) => ({ ...row, players: accounts.size }));

/**
 * 발사 1건(LogPlayerAttack)마다 같은 attackId로 적 플레이어에게 총기 피해(LogPlayerTakeDamage)를 준 적이 있으면 명중 1건이다.
 * 산탄처럼 한 발에 피해가 여러 번 기록돼도 1건으로 세고, 같은 팀 피해는 제외한다.
 */
export function summarizeRankerPartAccuracy(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerPartAccuracy[] {
  const rows = new Map<string, { weapon_name: string; slot: string; part: string | null; shots: number; hits: number; accounts: Set<string> }>();
  for (const shot of scoredRankerShots(rawEvents, matchId, accounts)) {
    for (const slot of PART_ACCURACY_SLOTS as readonly string[]) {
      const part = shot.parts.find(id => id.split("_", 4)[3] === slot) ?? null;
      tally(rows, JSON.stringify([shot.name, slot, part]), { weapon_name: shot.name, slot, part }, shot.account, shot.hit);
    }
  }
  return withPlayers(rows.values());
}

export type RankerComboAccuracy = { weapon_name: string; parts: string[]; shots: number; hits: number; players: number };

/** 사격 당시 장착한 전체 파츠 조합별 발사·명중 수. 화면에서 원하는 슬롯만 남겨 다시 묶는다. */
export function summarizeRankerComboAccuracy(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerComboAccuracy[] {
  const rows = new Map<string, { weapon_name: string; parts: string[]; shots: number; hits: number; accounts: Set<string> }>();
  for (const shot of scoredRankerShots(rawEvents, matchId, accounts)) {
    tally(rows, JSON.stringify([shot.name, shot.parts]), { weapon_name: shot.name, parts: shot.parts }, shot.account, shot.hit);
  }
  return withPlayers(rows.values());
}

export type RankerPartAccuracyReport = {
  weapon_name: string; matches: number; shots: number; hits?: number;
  parts: Omit<RankerPartAccuracy, "weapon_name">[];
  combinations?: Omit<RankerComboAccuracy, "weapon_name">[];
};
// 한 사람의 연사가 표본을 좌우하지 않도록 발사 수와 사용 인원(경기별 합계)을 함께 본다.
export const PART_ACCURACY_MIN_SHOTS = 300;
export const PART_ACCURACY_MIN_PLAYERS = 5;
export type AccuracyRow = { key: string; parts: (string | null)[]; shots: number; hits: number; players: number; rate: number | null; diff: number | null };

const roundRate = (shots: number, hits: number) => Math.round(1000 * hits / shots) / 10;
// 무기 전체 명중률. 사격 1발은 총구 슬롯에 한 번씩 기록되므로 그 합계가 전체 발사·명중이다.
export function weaponAccuracy(report: RankerPartAccuracyReport | undefined): number | null {
  const muzzle = (report?.parts ?? []).filter(part => part.slot === "Muzzle");
  const shots = muzzle.reduce((total, part) => total + part.shots, 0);
  return shots > 0 ? roundRate(shots, muzzle.reduce((total, part) => total + part.hits, 0)) : null;
}

function finish(groups: Map<string, { parts: (string | null)[]; shots: number; hits: number; players: number }>, report: RankerPartAccuracyReport | undefined): AccuracyRow[] {
  const average = weaponAccuracy(report);
  return [...groups].map(([key, row]) => {
    const rate = row.shots >= PART_ACCURACY_MIN_SHOTS && row.players >= PART_ACCURACY_MIN_PLAYERS ? roundRate(row.shots, row.hits) : null;
    return { key, ...row, rate, diff: rate !== null && average !== null ? Math.round(10 * (rate - average)) / 10 : null };
  });
}

/** 슬롯 하나의 파츠별 명중률. 명중률은 % 소수 첫째 자리로 반올림하고 표본이 부족하면 null이다. 차이는 무기 전체 평균 대비 %p. */
export function partAccuracyRows(report: RankerPartAccuracyReport | undefined, slot: string): AccuracyRow[] {
  const groups = new Map<string, { parts: (string | null)[]; shots: number; hits: number; players: number }>();
  for (const part of report?.parts ?? []) {
    if (part.slot === slot && part.shots > 0) groups.set(part.part ?? "none", { parts: [part.part], shots: part.shots, hits: part.hits, players: part.players });
  }
  return finish(groups, report);
}

/**
 * 전체 조합을 고른 슬롯만 남겨 다시 묶는다(빈 슬롯은 null). slots가 비면 전체 조합 그대로다.
 * 사용 인원은 원래 조합별 합이라 다시 묶으면 같은 선수가 중복될 수 있다.
 */
export function comboAccuracyRows(report: RankerPartAccuracyReport | undefined, slots: readonly string[]): AccuracyRow[] {
  const groups = new Map<string, { parts: (string | null)[]; shots: number; hits: number; players: number }>();
  for (const combo of report?.combinations ?? []) {
    if (!(combo.shots > 0)) continue;
    const parts = slots.length ? slots.map(slot => combo.parts.find(id => id.split("_", 4)[3] === slot) ?? null) : combo.parts;
    const key = JSON.stringify(parts);
    const row = groups.get(key) ?? { parts, shots: 0, hits: 0, players: 0 };
    row.shots += combo.shots;
    row.hits += combo.hits;
    row.players += combo.players;
    groups.set(key, row);
  }
  return finish(groups, report);
}
