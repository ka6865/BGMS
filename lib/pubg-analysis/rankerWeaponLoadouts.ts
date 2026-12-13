import { kstDate, record } from "../pubg/rankerSource";
import { WEAPON_NAMES } from "./constants";
import { hasMatchingTelemetryDefinition } from "./telemetrySource";
import { categorizeWeapon } from "./weaponMetaBurst";

export const RANKER_LOADOUT_LIMIT = 100;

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

export function summarizeRankerLoadouts(rawEvents: unknown, matchId: string, accounts: ReadonlySet<string>): RankerLoadoutVote[] {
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
  if (!Number.isFinite(lateStart)) return [];

  const samples = new Map<string, { name: string; combinations: Map<string, { parts: string[]; count: number; lastShot: number }> }>();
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
    const key = JSON.stringify([account, name]);
    const sample = samples.get(key) ?? { name, combinations: new Map() };
    samples.set(key, sample);

    const parts = [...new Set(rawParts.map(part => part.replace(partFamilyVariant, "$1_C")))].sort();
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
