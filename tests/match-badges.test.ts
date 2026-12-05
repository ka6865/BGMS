import { describe, expect, it } from "vitest";
import { isFactBadge, normalizeMatchBadges, ZONE_DAMAGE_BADGE } from "@/lib/pubg-analysis/matchBadges";

describe("경기 배지 정리 (2026-12-06 생존왕 배지 점검)", () => {
  it("예전 생존왕 배지를 자기장 피해 사실 배지로 바꾸고 다른 배지는 그대로 둔다", () => {
    const ace = { id: "ace", name: "에이스", desc: "벤치마크 대비 150% 이상의 영향력" };
    const out = normalizeMatchBadges([ace, { id: "survivor", name: "생존왕", desc: "자기장에서 100 HP 이상의 피해를 버티며 생존" }]);
    expect(out).toEqual([ace, ZONE_DAMAGE_BADGE]);
    expect(normalizeMatchBadges(out)).toEqual(out);
    expect(normalizeMatchBadges(null)).toBeNull();
  });

  it("자기장 피해 배지는 칭찬이 아닌 사실 배지다", () => {
    expect(isFactBadge(ZONE_DAMAGE_BADGE)).toBe(true);
    expect(isFactBadge({ id: "survivor" })).toBe(true);
    expect(isFactBadge({ id: "slayer" })).toBe(false);
  });
});
