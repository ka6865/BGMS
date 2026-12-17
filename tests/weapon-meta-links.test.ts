import { describe, expect, it } from "vitest";
import { weaponMetaLinks } from "@/lib/pubg/weaponMetaLinks";

describe("전적 무기 → 메타·파츠 조합 링크", () => {
  it("숙련도 무기 ID를 메타 표본과 같은 무기 이름과 분류로 바꾼다", () => {
    expect(weaponMetaLinks("Item_Weapon_HK416_C")).toEqual({
      meta: "/weapons?tab=meta&category=AR&weapon=M416",
      loadouts: "/weapons?tab=loadouts&weapon=M416",
    });
    expect(weaponMetaLinks("Item_Weapon_BerylM762_C")?.loadouts).toBe(`/weapons?tab=loadouts&weapon=${encodeURIComponent("베릴 M762")}`);
  });

  it("랭커 조합이 없는 무기는 메타 링크만, 메타 집계 밖 무기는 링크 없음", () => {
    expect(weaponMetaLinks("Item_Weapon_Kar98k_C")).toEqual({ meta: "/weapons?tab=meta&category=SR&weapon=Kar98k", loadouts: null });
    expect(weaponMetaLinks("Item_Weapon_Pan_C")).toBeNull();
  });
});
