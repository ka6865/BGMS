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

type LateShot = { account: string; name: string; kind: string; parts: string[]; at: number; attackId: unknown };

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
      || !Array.isArray(rawParts)
      || !rawParts.every((part): part is string => typeof part === "string" && partId.test(part))) continue;

    const kind = categorizeWeapon(id);
    if (kind === "OTHERS") continue;
    const short = id.slice("Item_Weapon_".length, -2);
    const name = weaponAliases[short.toLowerCase()] ?? WEAPON_NAMES[id] ?? WEAPON_NAMES[short] ?? short;
    const parts = [...new Set(rawParts.map(part => part.replace(partFamilyVariant, "$1_C")))].sort();
    shots.push({ account, name, kind, parts, at, attackId: event.attackId });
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
 * 발사 1건(LogPlayerAttack)마다 같은 attackId로 적 플레이어에게 양의 총기 피해(LogPlayerTakeDamage)를 준 적이 있으면 명중 1건이다.
 * 산탄처럼 한 발에 피해가 여러 번 기록돼도 1건으로 센다. players는 경기 안의 고유 선수 수(선수·경기 단위)다.
 */
function scoredRankerShots(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>) {
  const { events, shots } = lateRankerShots(rawEvents, matchId, accounts);
  const hits = new Set<string>();
  for (const event of events) {
    if (event?._T !== "LogPlayerTakeDamage" || event.damageTypeCategory !== "Damage_Gun") continue;
    const attacker = record(event.attacker);
    const victim = record(event.victim);
    const account = attacker?.accountId;
    // 적 플레이어에게 양의 피해를 준 기록만 명중이다. 이미 기절한 적을 맞힌 탄은 피해량 0으로 남아 빠진다.
    if (typeof account !== "string" || !accounts.has(account) || typeof event.attackId !== "number"
      || typeof event.damage !== "number" || !(event.damage > 0)
      || typeof victim?.accountId !== "string" || victim.accountId === account
      || typeof attacker?.teamId !== "number" || typeof victim.teamId !== "number" || victim.teamId === attacker.teamId) continue;
    hits.add(`${account}|${event.attackId}`);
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
 * 발사 1건(LogPlayerAttack)마다 같은 attackId로 적 플레이어에게 양의 총기 피해(LogPlayerTakeDamage)를 준 적이 있으면 명중 1건이다.
 * 산탄처럼 한 발에 피해가 여러 번 기록돼도 1건으로 센다. players는 경기 안의 고유 선수 수(선수·경기 단위)다.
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

// 조합 기준(빈 문자열은 전체 파츠). 경기 안 고유 선수 수가 정확하도록 수집 단계에서 기준별로 묶는다.
export const COMBO_ACCURACY_BASES = ["Muzzle,Lower", "Muzzle,Lower,Stock", ""] as const;
export type RankerComboAccuracy = { weapon_name: string; basis: string; parts: (string | null)[]; shots: number; hits: number; players: number };

/** 기준 슬롯만 남긴 조합별 발사·명중 수(빈 슬롯은 null, 전체 파츠 기준은 장착 파츠 그대로). */
export function summarizeRankerComboAccuracy(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerComboAccuracy[] {
  const rows = new Map<string, { weapon_name: string; basis: string; parts: (string | null)[]; shots: number; hits: number; accounts: Set<string> }>();
  for (const shot of scoredRankerShots(rawEvents, matchId, accounts)) {
    for (const basis of COMBO_ACCURACY_BASES as readonly string[]) {
      const parts = basis ? basis.split(",").map(slot => shot.parts.find(id => id.split("_", 4)[3] === slot) ?? null) : shot.parts;
      tally(rows, JSON.stringify([shot.name, basis, parts]), { weapon_name: shot.name, basis, parts }, shot.account, shot.hit);
    }
  }
  return withPlayers(rows.values());
}

// 첫 1초 피해: 같은 무기로 3초 넘게 쉬지 않고 이어 쏜 사격 묶음(교전)의 첫 발부터 1초 동안 적에게 준 총기 피해.
// 2026-12-14 랭커 경기 40판 연구에서 첫 명중 기준보다 10초 내 기절과의 관계가 고르게 나타나 첫 발사 기준을 쓴다.
export const PART_BURST_GAP_MS = 3_000;
export const PART_BURST_WINDOW_MS = 1_000;
export const PART_BURST_KNOCK_MS = 10_000;
export const PART_BURST_NEAR_METERS = 50;
const PART_BURST_INITIATIVE_MS = 5_000;
// 연사 무기만 집계한다. DMR·SR은 1초에 1~2발이라 한 발 피해량과 같아진다.
export const PART_BURST_KINDS = new Set(["AR", "SMG", "LMG"]);
export type RankerPartBurst = {
  weapon_name: string; slot: string; part: string | null; band: "near" | "far";
  engagements: number; damage: number; knocks: number; players: number;
};

const locationOf = (value: unknown) => {
  const location = record(record(value)?.location);
  const [x, y, z] = [location?.x, location?.y, location?.z];
  return typeof x === "number" && typeof y === "number" && typeof z === "number" ? [x, y, z] : null;
};

/**
 * 교전은 명중이 하나 이상 있고, 차량을 쏘지 않았고, 시작 전 5초 동안 적 플레이어에게 피해를 받지 않은(선제 사격) 묶음만 센다.
 * 피해·적 판정은 명중률과 같다. 기절은 첫 1초에 맞힌 적을 본인이 10초 안에 기절시킨 경우다.
 * 거리 구간은 교전 첫 명중 때 가해자·피해자 거리이며, 묶음의 파츠는 첫 발 기준이다.
 */
type BurstEngagement = { account: string; name: string; parts: string[]; band: "near" | "far"; damage: number; knocked: boolean };

function burstEngagements(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): BurstEngagement[] {
  const { events, shots } = lateRankerShots(rawEvents, matchId, accounts);
  const damageByShot = new Map<string, { damage: number; victim: string; meters: number | null }[]>();
  const attackedAt = new Map<string, number[]>();
  const vehicleShots = new Set<string>();
  const knocks: { attacker: string; victim: string; at: number }[] = [];
  for (const event of events) {
    const attacker = record(event?.attacker);
    const account = attacker?.accountId;
    if (typeof account !== "string" || typeof event?._D !== "string") continue;
    const at = Date.parse(event._D);
    if (event._T === "LogVehicleDamage" && accounts.has(account) && typeof event.attackId === "number") vehicleShots.add(`${account}|${event.attackId}`);
    if (event._T === "LogPlayerMakeGroggy" && accounts.has(account) && typeof record(event.victim)?.accountId === "string") {
      knocks.push({ attacker: account, victim: record(event.victim)!.accountId as string, at });
    }
    if (event._T !== "LogPlayerTakeDamage") continue;
    const victim = record(event.victim);
    if (typeof event.damage !== "number" || !(event.damage > 0) || typeof victim?.accountId !== "string" || victim.accountId === account
      || typeof attacker?.teamId !== "number" || typeof victim.teamId !== "number" || victim.teamId === attacker.teamId) continue;
    if (accounts.has(victim.accountId)) (attackedAt.get(victim.accountId) ?? attackedAt.set(victim.accountId, []).get(victim.accountId)!).push(at);
    if (event.damageTypeCategory !== "Damage_Gun" || !accounts.has(account) || typeof event.attackId !== "number") continue;
    const [from, to] = [locationOf(attacker), locationOf(victim)];
    const meters = from && to ? Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]) / 100 : null;
    const key = `${account}|${event.attackId}`;
    (damageByShot.get(key) ?? damageByShot.set(key, []).get(key)!).push({ damage: event.damage, victim: victim.accountId, meters });
  }

  const engagements: BurstEngagement[] = [];
  const score = (group: LateShot[]) => {
    const [first] = group;
    const account = first.account;
    if (!PART_BURST_KINDS.has(first.kind) || group.some(shot => vehicleShots.has(`${account}|${shot.attackId}`))) return;
    const hits = group.flatMap(shot => damageByShot.get(`${account}|${shot.attackId}`) ?? []);
    if (!hits.length || hits[0].meters === null) return;
    if ((attackedAt.get(account) ?? []).some(at => at >= first.at - PART_BURST_INITIATIVE_MS && at < first.at)) return;
    const opening = group.filter(shot => shot.at < first.at + PART_BURST_WINDOW_MS)
      .flatMap(shot => damageByShot.get(`${account}|${shot.attackId}`) ?? []);
    const victims = new Set(opening.map(hit => hit.victim));
    const knocked = knocks.some(knock => knock.attacker === account && victims.has(knock.victim)
      && knock.at >= first.at && knock.at <= first.at + PART_BURST_KNOCK_MS);
    const damage = opening.reduce((total, hit) => total + hit.damage, 0);
    const band = hits[0].meters < PART_BURST_NEAR_METERS ? "near" : "far";
    engagements.push({ account, name: first.name, parts: first.parts, band, damage, knocked });
  };
  const byAccount = new Map<string, LateShot[]>();
  for (const shot of shots) {
    if (typeof shot.attackId !== "number") continue;
    (byAccount.get(shot.account) ?? byAccount.set(shot.account, []).get(shot.account)!).push(shot);
  }
  for (const list of byAccount.values()) {
    list.sort((a, b) => a.at - b.at);
    let group: LateShot[] = [];
    for (const shot of list) {
      const last = group.at(-1);
      if (last && (shot.at - last.at >= PART_BURST_GAP_MS || shot.name !== group[0].name)) { score(group); group = []; }
      group.push(shot);
    }
    if (group.length) score(group);
  }
  return engagements;
}

function tallyBurst<T extends object>(rows: Map<string, T & { engagements: number; damage: number; knocks: number; accounts: Set<string> }>, key: string, base: T, engagement: BurstEngagement) {
  const row = rows.get(key) ?? { ...base, engagements: 0, damage: 0, knocks: 0, accounts: new Set<string>() };
  row.engagements++;
  row.damage += engagement.damage;
  row.knocks += engagement.knocked ? 1 : 0;
  row.accounts.add(engagement.account);
  rows.set(key, row);
}
const finishBurst = <T extends { accounts: Set<string>; damage: number }>(rows: Iterable<T>) =>
  [...rows].map(({ accounts, damage, ...row }) => ({ ...row, damage: Math.round(damage * 10) / 10, players: accounts.size }));

/** 무기·슬롯·파츠·거리 구간별 첫 1초 피해 교전 합계. 교전 1건은 슬롯마다 한 행에 더한다. */
export function summarizeRankerPartBurst(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerPartBurst[] {
  const rows = new Map<string, { weapon_name: string; slot: string; part: string | null; band: "near" | "far"; engagements: number; damage: number; knocks: number; accounts: Set<string> }>();
  for (const engagement of burstEngagements(rawEvents, matchId, accounts)) {
    for (const slot of PART_ACCURACY_SLOTS as readonly string[]) {
      const part = engagement.parts.find(id => id.split("_", 4)[3] === slot) ?? null;
      tallyBurst(rows, JSON.stringify([engagement.name, slot, part, engagement.band]), { weapon_name: engagement.name, slot, part, band: engagement.band }, engagement);
    }
  }
  return finishBurst(rows.values());
}

export type RankerComboBurst = {
  weapon_name: string; basis: string; parts: (string | null)[]; band: "near" | "far";
  engagements: number; damage: number; knocks: number; players: number;
};

/** 명중률 조합과 같은 기준(COMBO_ACCURACY_BASES)으로 묶은 조합·거리 구간별 첫 1초 피해 교전 합계. */
export function summarizeRankerComboBurst(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerComboBurst[] {
  const rows = new Map<string, { weapon_name: string; basis: string; parts: (string | null)[]; band: "near" | "far"; engagements: number; damage: number; knocks: number; accounts: Set<string> }>();
  for (const engagement of burstEngagements(rawEvents, matchId, accounts)) {
    for (const basis of COMBO_ACCURACY_BASES as readonly string[]) {
      const parts = basis ? basis.split(",").map(slot => engagement.parts.find(id => id.split("_", 4)[3] === slot) ?? null) : engagement.parts;
      tallyBurst(rows, JSON.stringify([engagement.name, basis, parts, engagement.band]), { weapon_name: engagement.name, basis, parts, band: engagement.band }, engagement);
    }
  }
  return finishBurst(rows.values());
}

export type RankerPartAccuracyReport = {
  weapon_name: string; matches: number; shots: number; hits?: number;
  parts: Omit<RankerPartAccuracy, "weapon_name">[];
  combinations?: Omit<RankerComboAccuracy, "weapon_name">[];
};
// 한 사람의 연사가 표본을 좌우하지 않도록 발사 수와 선수·경기 수(경기마다 고유 선수 수의 합)를 함께 본다.
// 고유 선수 ID는 저장하지 않으므로 같은 선수가 여러 경기에 나오면 경기마다 따로 센다.
export const PART_ACCURACY_MIN_SHOTS = 300;
export const PART_ACCURACY_MIN_PLAYER_MATCHES = 5;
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
    const rate = row.shots >= PART_ACCURACY_MIN_SHOTS && row.players >= PART_ACCURACY_MIN_PLAYER_MATCHES ? roundRate(row.shots, row.hits) : null;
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

/** 수집 단계에서 기준별로 묶인 조합을 그대로 돌려준다. */
export function comboAccuracyRows(report: RankerPartAccuracyReport | undefined, basis: string): AccuracyRow[] {
  const groups = new Map<string, { parts: (string | null)[]; shots: number; hits: number; players: number }>();
  for (const combo of report?.combinations ?? []) {
    if (combo.basis === basis && combo.shots > 0) groups.set(JSON.stringify(combo.parts), { parts: combo.parts, shots: combo.shots, hits: combo.hits, players: combo.players });
  }
  return finish(groups, report);
}

export const MERGED_DOT_SIGHT = "merged-dot-sight";
const DOT_SIGHT = /_Upper_(?:DotSight_01|Holosight)_/;
export type LoadoutShare = { key: string; parts: (string | null)[]; shots: number; share: number };

/** 전체 조합을 발사 수로 다시 묶는다. 아무도 쓰지 않은 슬롯은 빼고, 전체 조합 자료가 없으면 null이다. */
export function mergedLoadouts(report: RankerPartAccuracyReport | undefined, { mergeMagazine, mergeDotSight }: { mergeMagazine: boolean; mergeDotSight: boolean }) {
  const combos = (report?.combinations ?? []).filter(combo => combo.basis === "" && combo.shots > 0);
  const total = combos.reduce((sum, combo) => sum + combo.shots, 0);
  if (!total) return null;
  const partIn = (parts: (string | null)[], slot: string) => {
    const part = parts.find(id => id?.split("_", 4)[3] === slot) ?? null;
    return mergeDotSight && part && DOT_SIGHT.test(part) ? MERGED_DOT_SIGHT : part;
  };
  const group = (slots: readonly string[]): LoadoutShare[] => {
    const groups = new Map<string, LoadoutShare>();
    for (const combo of combos) {
      const parts = slots.map(slot => partIn(combo.parts, slot));
      const key = JSON.stringify(parts);
      const row = groups.get(key) ?? { key, parts, shots: 0, share: 0 };
      row.shots += combo.shots;
      row.share = 100 * row.shots / total;
      groups.set(key, row);
    }
    return [...groups.values()].sort((a, b) => b.shots - a.shots);
  };
  const slots = PART_ACCURACY_SLOTS.filter(slot => combos.some(combo => partIn(combo.parts, slot)));
  const comboSlots = slots.filter(slot => !mergeMagazine || slot !== "Magazine");
  return {
    total,
    slots: slots.map(slot => ({ slot, rows: group([slot]) })),
    comboSlots,
    combinations: group(comboSlots),
    hasDotSight: combos.some(combo => combo.parts.some(part => part && DOT_SIGHT.test(part))),
  };
}

export type RankerPartBurstReport = {
  weapon_name: string; matches: number; parts: Omit<RankerPartBurst, "weapon_name">[];
  combinations?: Omit<RankerComboBurst, "weapon_name">[];
};
export type BurstBand = "all" | "near" | "far";
// 2주 랭커 표본으로 주요 무기의 총구·손잡이 비교가 가능한 수준(평균 1초 피해 95% 오차 약 ±3~4)이다.
export const PART_BURST_MIN_ENGAGEMENTS = 300;
export type BurstRow = { key: string; label: string | null; parts: (string | null)[]; engagements: number; players: number; damage: number | null; knockRate: number | null };

function burstRow(key: string, label: string | null, sum: { engagements: number; damage: number; knocks: number; players: number }, parts: (string | null)[] = [label]): BurstRow {
  const enough = sum.engagements >= PART_BURST_MIN_ENGAGEMENTS && sum.players >= PART_ACCURACY_MIN_PLAYER_MATCHES;
  return {
    key, label, parts, engagements: sum.engagements, players: sum.players,
    damage: enough ? Math.round(10 * sum.damage / sum.engagements) / 10 : null,
    knockRate: enough ? roundRate(sum.engagements, sum.knocks) : null,
  };
}

type BurstSum = { engagements: number; damage: number; knocks: number; players: number };
function sumBurst<T extends BurstSum>(parts: T[], keep: (part: T) => boolean, keyOf: (part: T) => string) {
  const sums = new Map<string, { part: T; engagements: number; damage: number; knocks: number; players: number }>();
  for (const part of parts) {
    if (!keep(part) || !(part.engagements > 0)) continue;
    const key = keyOf(part);
    const sum = sums.get(key) ?? { part, engagements: 0, damage: 0, knocks: 0, players: 0 };
    sum.engagements += part.engagements; sum.damage += part.damage; sum.knocks += part.knocks; sum.players += part.players;
    sums.set(key, sum);
  }
  return sums;
}
const inBand = (band: BurstBand) => (part: { band: string }) => band === "all" || part.band === band;

/** 무기별 첫 1초 평균 피해·10초 내 기절률. 교전 1건은 총구 슬롯에 한 번씩 기록되므로 그 합계가 무기 전체다. */
export function weaponBurstRows(reports: RankerPartBurstReport[] | undefined, band: BurstBand): BurstRow[] {
  return (reports ?? []).map(report => {
    const [sum] = sumBurst(report.parts, part => part.slot === "Muzzle" && inBand(band)(part), () => "all").values();
    return burstRow(report.weapon_name, report.weapon_name, sum ?? { engagements: 0, damage: 0, knocks: 0, players: 0 }, []);
  }).filter(row => row.engagements > 0);
}

/** 슬롯 하나의 파츠별 첫 1초 평균 피해. "all"은 두 거리 구간을 합친다. 표본이 부족하면 값이 null이다. */
export function partBurstRows(report: RankerPartBurstReport | undefined, slot: string, band: BurstBand): BurstRow[] {
  return [...sumBurst(report?.parts ?? [], part => part.slot === slot && inBand(band)(part), part => part.part ?? "none")]
    .map(([key, sum]) => burstRow(key, sum.part.part, sum));
}

/** 수집 단계에서 기준별로 묶인 조합의 첫 1초 평균 피해. "all"은 두 거리 구간을 합친다. */
export function comboBurstRows(report: RankerPartBurstReport | undefined, basis: string, band: BurstBand): BurstRow[] {
  return [...sumBurst(report?.combinations ?? [], combo => combo.basis === basis && Array.isArray(combo.parts) && inBand(band)(combo), combo => JSON.stringify(combo.parts))]
    .map(([key, sum]) => burstRow(key, null, sum, sum.part.parts));
}
