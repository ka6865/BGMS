import { describe, expect, it, vi } from "vitest";
import catalog431 from "../data/crates/pubg-43-1.json";
import catalog432 from "../data/crates/pubg-43-2.json";
import catalog441 from "../data/crates/pubg-44-1.json";
import catalog442 from "../data/crates/pubg-44-2.json";
import catalogCurtainCall from "../data/crates/pubg-2027-curtain-call.json";
import { shouldShowcaseCard } from "../app/crates/CrateCards";
import { buildCatalogSql, buildCraftingSql, itemKey, validateCatalog, verifyOfficialHtml, type CrateCatalog } from "../scripts/sync_crates";
import { drawSingleItem } from "../lib/crateUtils";
import type { CrateItem } from "../types/crates";

const catalog = catalog431 as CrateCatalog;

it("44.2의 확률, 전용 재화, 종료 상자와 제작 목록을 반영한다", () => {
  const next = catalog442 as CrateCatalog;
  expect(() => validateCatalog(next)).not.toThrow();
  expect(next.crates.map(crate => crate.items.length)).toEqual([53, 91]);
  expect(next.crates[1]).toMatchObject({ ticketCurrencyCode: "the_squad_ticket", bonusCurrencyCode: "the_squad_token", endDate: "2027-01-06T09:00:00+09:00" });
  expect(next.crafting?.items).toHaveLength(16);
  const sql = buildCatalogSql(next, "data/crates/pubg-44-2.json");
  expect(sql).toContain("'the_squad_ticket', 1, 10, 'the_squad_token', 15, 150");
  expect(sql).toContain("UPDATE public.crate_templates SET active=false");
  expect(buildCraftingSql(next, "data/crates/pubg-44-2.json")).toContain("'2026_the_squad'");
});

it("THE SQUAD 화물은 멤버 세트 도안 6종에 축하 화면을 띄운다", () => {
  const cargo = catalog442.crates.find(crate => crate.name === "THE SQUAD 화물")!;
  expect(cargo.items.filter(shouldShowcaseCard).map(item => item.name)).toEqual([
    "THE SQUAD 안유진 세트 도안",
    "THE SQUAD 가을 세트 도안",
    "THE SQUAD 레이 세트 도안",
    "THE SQUAD 장원영 세트 도안",
    "THE SQUAD 리즈 세트 도안",
    "THE SQUAD 이서 세트 도안",
  ]);
});

describe("2027 커튼콜 옵스큐라 카탈로그", () => {
  const next = catalogCurtainCall as CrateCatalog;
  const obscura = next.crates[0];

  it("공식 62종과 판매 종료일을 담고 아이브 화물을 내린다", () => {
    expect(() => validateCatalog(next)).not.toThrow();
    expect(obscura).toMatchObject({ name: "옵스큐라 - 밀수품 상자", imageId: "14100083", type: "contraband", bonusCurrencyCode: "contraband_scrap", bonusQuantity: 10, endDate: "2027-02-03T09:00:00+09:00" });
    expect(obscura.items).toHaveLength(62);
    expect(obscura.items.find(item => item.name === "옵스큐라 - Mk12")).toMatchObject({ rarity: "LEGENDARY", probability: 0.006 });
    const ive = catalog441.crates[0];
    const sql = buildCatalogSql(next, "data/crates/pubg-2027-curtain-call.json");
    expect(sql).toContain(`UPDATE public.crate_templates SET active=false\nWHERE id IN ('${ive.id}'::uuid);`);
  });

  it("레전더리와 얼티밋 9종에 축하 화면을 띄운다", () => {
    const top = obscura.items.filter(item => ["LEGENDARY", "ULTIMATE"].includes(item.rarity));
    expect(top).toHaveLength(9);
    expect(obscura.items.filter(shouldShowcaseCard)).toEqual(top);
  });

  it("확률표에 남은 종료 상자는 공지 근거가 있을 때만 허용한다", () => {
    const html = "<h2>아이브 화물</h2><table></table>";
    const retired = next.retiredCrates![0];
    expect(() => verifyOfficialHtml({ ...next, crates: [] }, html)).not.toThrow();
    expect(() => verifyOfficialHtml({ ...next, crates: [], retiredCrates: [{ id: retired.id, name: retired.name }] }, html)).toThrow("still on the official page");
  });
});

describe("PUBG #43.1 crate catalog", () => {
  it("contains all 397 official outcomes in six complete probability pools", () => {
    expect(catalog.crates.map(crate => crate.items.length)).toEqual([52, 93, 55, 53, 91, 53]);
    expect(() => validateCatalog(catalog)).not.toThrow();
    expect(catalog.crates.map(crate => crate.bonusQuantity)).toEqual([10, 15, 10, 10, 1, 10]);
  });

  it("keeps schematic/polymer quantities distinct and out of the event token balance", () => {
    const sukuna = catalog.crates[0];
    const schematics = sukuna.items.filter(item => item.name === "도면");
    expect(schematics.map(item => [item.quantity, Number(item.probability.toFixed(6))])).toEqual([[1, 0.009], [3, 0.003], [5, 0.004]]);
    expect(new Set(schematics.map(itemKey)).size).toBe(3);
    const sql = buildCatalogSql(catalog, "data/crates/pubg-43-1.json");
    expect(sql).toContain("o.probability, 0, false, false");
    expect(sql).toContain("r.drop_type='base'");
    expect(sql).toContain("ON CONFLICT (crate_template_id, asset_id, drop_type)");
  });

  it("uses the real draw function at the boundaries of the 0.6% Sukuna outcome", () => {
    const items = catalog.crates[0].items as unknown as CrateItem[];
    const random = vi.spyOn(Math, "random");
    try {
      random.mockReturnValue(0);
      expect(drawSingleItem(items).name).toBe("양면 스쿠나 - 베릴 M762");
      random.mockReturnValue(0.005999);
      expect(drawSingleItem(items).name).toBe("양면 스쿠나 - 베릴 M762");
      random.mockReturnValue(0.006001);
      expect(drawSingleItem(items).name).toBe("사이코 킬러 - M24");
      random.mockReturnValue(0.999999);
      expect(drawSingleItem(items)).toBe(items.at(-1));
    } finally {
      random.mockRestore();
    }
  });

  it("records source URLs and the corrected Glasya image IDs", () => {
    const glasya = catalog.crates.find(crate => crate.imageId === "14300063")!;
    expect(glasya.items.find(item => item.name === "글라시아 도안")?.imageId).toBe("17000004");
    expect(glasya.items.find(item => item.name === "트러블메이커 헬멧 세트 도안")?.imageId).toBe("13001597");
    for (const image of Object.values(catalog.images)) {
      expect(new URL(image.url).hostname).toBe("cdn.pubgitems.info");
      expect(new URL(image.sourceUrl).hostname).toBe("pubgitems.info");
    }
  });
});

describe("PUBG #43.2 crate catalog", () => {
  const next = catalog432 as CrateCatalog;

  it("adds the Bentley cargo and keeps the three carried-over pools", () => {
    expect(next.crates.map(crate => [crate.name, crate.items.length])).toEqual([
      ["벤틀리 화물", 129], ["플라밍고 플링 - 밀수품 상자", 55], ["상상력 풀가동 - 밀수품 상자", 53], ["글라시아 화물", 91],
    ]);
    expect(() => validateCatalog(next)).not.toThrow();
    const bentley = next.crates[0];
    expect(bentley).toMatchObject({ imageId: "14300065", bonusCurrency: "벤틀리 토큰", bonusQuantity: 15, bonusCurrencyCode: "bentley_token" });
    for (const carried of next.crates.slice(1)) {
      expect(carried).toEqual(catalog.crates.find(crate => crate.id === carried.id));
    }
  });

  it("retires the Jujutsu Kaisen crates without deleting their outcomes", () => {
    const sql = buildCatalogSql(next, "data/crates/pubg-43-2.json");
    expect(next.retiredCrates?.map(crate => crate.name)).toEqual(["양면 스쿠나 - 밀수품 상자", "주술회전 화물"]);
    expect(sql).toContain("UPDATE public.crate_templates SET active=false\nWHERE id IN ('90bc2976-5615-41b2-bba9-4c467b5fb59a'::uuid, 'c6ef3fa9-53e4-444b-b840-02dcf423948b'::uuid);");
    expect(sql).not.toContain("'90bc2976-5615-41b2-bba9-4c467b5fb59a'::uuid, 'pubgitems_");
    expect(() => validateCatalog({ ...next, retiredCrates: [{ id: next.crates[0].id, name: "벤틀리 화물" }] })).toThrow("still listed");
  });

  it("reads official tables by header so the added item type column is skipped", () => {
    const crate = { ...next.crates[1], items: next.crates[1].items.slice(0, 1).map(item => ({ ...item, probability: 1 })) };
    const item = crate.items[0];
    const html = (name: string) => `<h2>${crate.name}</h2><table>
      <tr><th>아이템</th><th>종류</th><th>등급</th><th>획득 수량</th><th>확률</th></tr>
      <tr><td>${name}<hr>스크랩</td><td>무기<hr>-</td><td>에픽<hr>-</td><td>1<hr>10</td><td>100%</td></tr>
      <tr><td>합계</td><td>100.0%</td></tr></table>`;
    const single = { ...next, crates: [crate], retiredCrates: [] };
    expect(item.rarity).toBe("EPIC");
    expect(() => verifyOfficialHtml(single, html(item.name))).not.toThrow();
    expect(() => verifyOfficialHtml(single, html("다른 아이템"))).toThrow("Official row mismatch");
  });

  it("builds the official Bentley crafting list as one replaceable season", () => {
    const crafting = next.crafting!;
    expect(crafting.items).toHaveLength(66);
    expect(crafting.items.filter(item => item.category === "번호판")).toHaveLength(26);
    expect(crafting.items.find(item => item.name === '"플라잉 스퍼 뮬리너 (럭셔리)" 세단 도안')?.tokenCost).toBe(5000);
    const sql = buildCraftingSql(next, "data/crates/pubg-43-2.json");
    expect(sql).toContain("DELETE FROM public.craftable_items WHERE season_key='2026_bentley';");
    expect(sql).toContain("('크레딧 x6000', 200, '재화', 'pubgitems_credit_x6000')");
    expect(sql).toContain("('장인 토큰 x100', 750, '재화', NULL)");
    expect(() => validateCatalog({ ...next, crafting: { ...crafting, items: [...crafting.items, crafting.items[0]] } })).toThrow("Duplicate crafting item");
  });
});

describe("PUBG #44.1 IVE cargo catalog", () => {
  const ive = catalog441 as CrateCatalog;

  it("adds the IVE cargo with all 93 official outcomes", () => {
    expect(() => validateCatalog(ive)).not.toThrow();
    const crate = ive.crates[0];
    expect(crate).toMatchObject({ name: "아이브 화물", imageId: "14300066", bonusCurrency: "아이브 토큰", bonusQuantity: 15, bonusCurrencyCode: "ive_token" });
    expect(crate.items).toHaveLength(93);
    expect(crate.items.filter(item => item.name === "크레딧").map(item => [item.quantity, item.rarity])).toEqual([[1000, "COMMON"], [2000, "COMMON"], [3000, "COMMON"]]);
    expect(crate.items.filter(item => item.rarity === "LEGENDARY")).toHaveLength(7);
  });

  it("adds the Cutie Pie contraband crate with all 53 official outcomes", () => {
    const crate = ive.crates[1];
    expect(crate).toMatchObject({ name: "큐티 파이 - 밀수품 상자", imageId: "14100081", type: "contraband", bonusCurrency: "스크랩", bonusQuantity: 10, bonusCurrencyCode: "contraband_scrap" });
    expect(crate.items).toHaveLength(53);
    expect(crate.items.filter(item => item.name === "폴리머").map(item => item.quantity)).toEqual([200, 100, 50]);
    expect(crate.items.find(item => item.name === "큐티 파이 - 미니14 (핑크 화이트)")).toMatchObject({ rarity: "ULTIMATE", probability: 0.004 });
  });

  it("builds the official IVE crafting list on its own token season", () => {
    const crafting = ive.crafting!;
    expect(crafting).toMatchObject({ seasonKey: "2026_ive", tokenCode: "ive_token" });
    expect(ive.crates[0].bonusCurrencyCode).toBe(crafting.tokenCode);
    expect(crafting.items).toHaveLength(18);
    expect(crafting.items.slice(0, 6).every(item => item.tokenCost === 2000)).toBe(true);
    expect(crafting.items.filter(item => item.name.includes("이모트")).map(item => item.tokenCost)).toEqual([500, 500, 500, 500]);
    expect(crafting.items.find(item => item.name === "아이브 화물 티켓")).toMatchObject({ tokenCost: 200, grantsCrateTicket: true });
    const sql = buildCraftingSql(ive, "data/crates/pubg-44-1.json");
    expect(sql).toContain("DELETE FROM public.craftable_items WHERE season_key='2026_ive';");
    expect(sql).toContain("('아이브 안유진 세트 도안', 2000, '세트', 'pubgitems_13001683_imprint_x1')");
    expect(sql).toContain("('크레딧 x6000', 200, '재화', 'pubgitems_credit_x6000')");
  });

  it("replaces only the new templates and leaves other crates untouched", () => {
    const sql = buildCatalogSql(ive, "data/crates/pubg-44-1.json");
    expect(sql).toContain("'아이브 화물', 'loot_crate'");
    expect(sql).not.toContain("UPDATE public.crate_templates SET active=false");
    expect(ive.crates.map(crate => crate.id)).not.toContain(catalog432.crates[0].id);
  });
});
