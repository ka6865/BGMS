import { beforeEach, describe, expect, it, vi } from "vitest";

const r2 = vi.hoisted(() => ({ exists: vi.fn(), upload: vi.fn() }));
const admin = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/pubg-analysis/r2Service", () => ({ checkObjectExists: r2.exists, uploadToR2: r2.upload }));
vi.mock("@/lib/server/adminGuard", () => ({ requireAdmin: admin }));
import sharp from "sharp";
import { POST } from "@/app/api/admin/crates/official/route";
import { compareOfficialCrates, fetchOfficialCrates, parseOfficialCrates, type StoredCrate } from "@/lib/crates/officialCatalog";
import { buildCrateDraft } from "@/lib/crates/officialCatalog.server";
import { buildCrateAlert, buildCrateAlertLines } from "@/scripts/check_official_crates";

const row = (name: string, rarity: string, quantity: number, percent: string, bonus = "스크랩") =>
  `<tr><td>${name}<hr>${bonus}</td><td>무기<hr>-</td><td>${rarity}<hr>-</td><td>${quantity}<hr>10</td><td>${percent}</td></tr>`;
const table = (name: string, rows: string) =>
  `<h2>${name}</h2><table><tr><th>아이템</th><th>종류</th><th>등급</th><th>획득 수량</th><th>확률</th></tr>${rows}<tr><td>합계</td><td>100%</td></tr></table>`;
const HTML = table("신규 - 밀수품 상자", row("신규 - Mk12", "레전더리", 1, "0.6%") + row("실버 - UMP", "스페셜", 1, "91.75%") + row("폴리머", "-", 50, "7.65%"))
  + table("행사 화물", row("행사 세트 도안", "엘리트", 1, "100%", "행사 토큰"))
  + table("서바이버 상자", "<tr><td>다른 구조</td></tr>");

const NOW = Date.parse("2027-01-05T12:00:00+09:00");
const stored = (name: string, rows: [string, number][], active = true, end_date: string | null = null): StoredCrate => ({
  name, active, end_date, crate_item_relations: rows.map(([display_name, probability]) => ({ drop_type: "base", probability, crate_item_assets: { display_name } })),
});

beforeEach(() => {
  vi.unstubAllGlobals();
  r2.exists.mockReset().mockResolvedValue(false);
  r2.upload.mockReset().mockResolvedValue(undefined);
});

describe("공식 확률표 비교", () => {
  it("밀수품 상자와 화물만 읽고 확정 보상을 구분한다", () => {
    const crates = parseOfficialCrates(HTML);
    expect(crates.map(crate => [crate.name, crate.items.length])).toEqual([["신규 - 밀수품 상자", 3], ["행사 화물", 1]]);
    expect(crates[0].items[0]).toEqual({ name: "신규 - Mk12", rarity: "LEGENDARY", quantity: 1, probability: 0.006, bonusName: "스크랩", bonusQuantity: 10 });
  });

  it("차단 안내처럼 상자 표가 없는 응답은 오류로 처리한다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<h1>Forbidden</h1>")));
    await expect(fetchOfficialCrates()).rejects.toThrow("no crate tables");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 403 })));
    await expect(fetchOfficialCrates()).rejects.toThrow("403");
  });

  it("새 상자, 바뀐 구성, 빠진 상자, 숨긴 상자, 곧 끝나는 상자를 나눈다", () => {
    const official = parseOfficialCrates(HTML);
    const result = compareOfficialCrates(official, [
      stored("신규 - 밀수품 상자", [["신규 - Mk12", 0.005], ["실버 - UMP", 0.9175], ["옛 아이템", 0.0775]]),
      stored("끝난 화물", [], true, "2027-01-06T09:00:00+09:00"),
      stored("행사 화물", [], false),
    ], NOW);
    expect(result.added).toEqual([]);
    expect(result.changed).toEqual([{ name: "신규 - 밀수품 상자", differences: ["신규 - Mk12 0.5% → 0.6%", "폴리머 x50 추가 (7.65%)", "옛 아이템 빠짐"] }]);
    expect(result.missing).toEqual(["끝난 화물"]);
    expect(result.hiddenButListed).toEqual(["행사 화물"]);
    expect(result.endingSoon.map(crate => crate.name)).toEqual(["끝난 화물"]);
    expect(compareOfficialCrates(official, [], NOW).added).toEqual([{ name: "신규 - 밀수품 상자", itemCount: 3 }, { name: "행사 화물", itemCount: 1 }]);
  });

  it("이미 알린 내용은 다시 보내지 않고 길이를 제한한다", () => {
    const lines = buildCrateAlertLines(compareOfficialCrates(parseOfficialCrates(HTML), [], NOW));
    const message = buildCrateAlert(lines, [lines[0]])!;
    expect(message).toContain("행사 화물");
    expect(message).not.toContain("신규 - 밀수품 상자");
    expect(buildCrateAlert(lines, lines)).toBeNull();
    expect(buildCrateAlert(Array.from({ length: 200 }, (_, index) => `새 상자 ${index} ${"가".repeat(20)}`), [])!.length).toBeLessThanOrEqual(1900);
  });
});

describe("상자 초안", () => {
  const db = (assets: object[]) => {
    const query: any = { select: () => query, like: () => query, order: () => query, range: async () => ({ data: assets, error: null }) };
    return { from: () => query };
  };
  const site = async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).png().toBuffer();
    return vi.fn(async (url: string) => {
      if (url.endsWith("/boxes/crate")) return new Response('<a href="./crate/14100099-new-crate"><span class="sub">밀수품 상자</span><span class="name">신규</span></a>');
      if (url.endsWith("/boxes/chests")) return new Response('<a href="./chests/14300099-event-cargo"><span class="name">행사 화물</span></a>');
      if (url.endsWith("14100099-new-crate")) return new Response('<a href="/ko/weapons/dmr/12019999-new-mk12"><img>신규 - Mk12</a>');
      if (url.endsWith("14300099-event-cargo")) return new Response('<a href="/ko/boxes/sets/13009999-event">행사 세트<small>도안</small></a>');
      return new Response(new Uint8Array(png));
    });
  };
  const [contraband, cargo] = parseOfficialCrates(HTML);

  it("기존 아이템은 재사용하고 새 이미지만 올린 숨김 초안을 만든다", async () => {
    vi.stubGlobal("fetch", await site());
    const draft: any = await buildCrateDraft(db([{ id: "a1", asset_key: "pubgitems_12010047_x1", display_name: "실버 - UMP", image_url: "/old.webp" }]), contraband, null);
    expect(draft.template).toMatchObject({ name: "신규 - 밀수품 상자", active: false, end_date: "", price_gcoin: 200, asset_key: "14100099", bonus_currency_code: "contraband_scrap", bonus_amount_bundle: 100 });
    expect(draft.items.map((item: any) => [item.name, item.asset_key])).toEqual([["신규 - Mk12", "pubgitems_12019999_x1"], ["실버 - UMP", "pubgitems_12010047_x1"], ["폴리머 x50", "pubgitems_polymers_x50"]]);
    expect(r2.upload.mock.calls.map(call => call[0]).sort()).toEqual(["crates/pubgitems-12019999.webp", "crates/pubgitems-14100099.webp"]);
    expect(draft.warnings).toEqual([]);
  });

  it("화물 도안을 찾고 재화 설정이 필요하다고 알린다", async () => {
    vi.stubGlobal("fetch", await site());
    const draft: any = await buildCrateDraft(db([]), cargo, null);
    expect(draft.items[0].asset_key).toBe("pubgitems_13009999_imprint_x1");
    expect(draft.template).toMatchObject({ type: "loot_crate", bonus_currency_code: null, bonus_amount_single: 10 });
    expect(draft.warnings[0]).toContain("행사 토큰");
  });

  it("아이템 사이트가 실패해도 구성은 채우고 직접 올릴 이미지를 알린다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    const draft: any = await buildCrateDraft(db([]), contraband, null);
    expect(draft.items).toHaveLength(3);
    expect(draft.warnings).toEqual(["상자 이미지를 직접 올려 주세요.", "이미지를 직접 올릴 구성품 2개: 신규 - Mk12, 실버 - UMP"]);
  });

  it("이미 있는 상자는 가격과 종료일을 유지하고 구성만 바꾼다", async () => {
    vi.stubGlobal("fetch", await site());
    const existing = { template: { id: "c1", price_gcoin: 999, end_date: "2027-02-03" }, items: [{ name: "신규 - Mk12", asset_key: "mine", token_count: 7, probability: 0.1 }], prime_parcel_items: [], bonus_items: [{ name: "보너스" }] };
    const draft: any = await buildCrateDraft(db([]), contraband, existing);
    expect(draft.template).toBe(existing.template);
    expect(draft.bonus_items).toBe(existing.bonus_items);
    expect(draft.items[0]).toEqual({ name: "신규 - Mk12", asset_key: "mine", token_count: 7, probability: 0.006 });
  });

  it("관리자가 아니거나 공식 표에 없는 상자는 거절한다", async () => {
    const request = (name: string) => new Request("http://localhost/api/admin/crates/official", { method: "POST", body: JSON.stringify({ name }) });
    const fetchMock = vi.fn(async () => new Response(HTML));
    vi.stubGlobal("fetch", fetchMock);
    admin.mockResolvedValue({ ok: false, error: Response.json({}, { status: 403 }) });
    expect((await POST(request("신규 - 밀수품 상자"))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    admin.mockResolvedValue({ ok: true, supabaseAdmin: db([]) });
    expect((await POST(request("없는 상자"))).status).toBe(404);
    expect(r2.upload).not.toHaveBeenCalled();
  });
});
