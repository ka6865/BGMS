import { WEAPON_NAMES } from "@/lib/pubg-analysis/constants";
import { categorizeWeapon } from "@/lib/pubg-analysis/weaponMetaBurst";

// 랭커 파츠 조합 탭에서 고를 수 있는 무기. 메타 표본의 weapon_name과 같은 표기를 쓴다.
export const RANKER_LOADOUT_WEAPONS = new Set([
  "AUG", "M416", "베릴 M762", "뮤턴트", "Mk12", "Mk14", "ACE32", "MP5K",
  "Mini14", "SLR", "드라구노프", "파마스",
]);

// 전적 숙련도 무기 ID(Item_Weapon_*_C)를 메타·파츠 조합 화면 주소로 바꾼다. 메타 집계 대상이 아니면 null.
export function weaponMetaLinks(weaponId: string): { meta: string; loadouts: string | null } | null {
  const category = categorizeWeapon(weaponId);
  const names = WEAPON_NAMES as Record<string, string>;
  const name = names[weaponId.replace(/^Item_Weapon_/, "Weap")] ?? names[weaponId];
  if (category === "OTHERS" || !name) return null;
  const weapon = encodeURIComponent(name);
  return {
    meta: `/weapons?tab=meta&category=${category}&weapon=${weapon}`,
    loadouts: RANKER_LOADOUT_WEAPONS.has(name) ? `/weapons?tab=loadouts&weapon=${weapon}` : null,
  };
}
