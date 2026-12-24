// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { CARGO_DROP_DURATION_MS, useCratesState } from "@/app/crates/useCratesState";
import type { CrateTemplate } from "@/types/crates";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));

function crate(id: string, overrides: Partial<CrateTemplate> = {}): CrateTemplate {
  return {
    id, name: id, asset_key: id, normalized_name: id, r2_key: "", type: "loot_crate",
    price_gcoin: 250, bundle_price_gcoin: 2500, bonus_currency_code: `${id}_token`,
    bonus_amount_single: 15, bonus_amount_bundle: 150, image_url: "", description: "",
    items: [{
      id: `${id}-reward`, name: `${id} reward`, asset_key: `${id}-reward`, normalized_name: "", r2_key: "",
      rarity: "COMMON", probability: 1, image_url: "", is_prime_parcel: false, token_count: 0,
    }],
    prime_parcel_items: [], bonus_items: [],
    ...overrides,
  } as CrateTemplate;
}

function setup(crates: CrateTemplate[], id = crates[0].id) {
  return renderHook(({ selected }) => useCratesState({ initialCrates: crates, selectedCrateId: selected }), {
    initialProps: { selected: id },
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("useCratesState 보너스 토큰", () => {
  it.each([
    ["one", { bonus_amount_single: 0 }, 0],
    ["ten", { bonus_amount_bundle: 0 }, 0],
    ["one", { bonus_amount_single: null }, 10],
    ["ten", { bonus_amount_bundle: null }, 100],
    ["one", {}, 15],
  ] as const)("직접 개봉(%s)은 설정값 %j를 보존한다", (mode, overrides, expected) => {
    const { result } = setup([crate("A", overrides as Partial<CrateTemplate>)]);
    act(() => result.current.handleChargeGCoin(10_000, 0));

    act(() => result.current.handleOpenLootCrateDirect(mode, "gcoin"));

    expect(result.current.tokens).toBe(expected);
  });
});

it("전용 화물 티켓 구매·제작·사용은 쿠폰과 다른 화물에서 독립한다", () => {
  vi.setSystemTime(new Date("2026-12-02T12:00:00+09:00"));
  const { result, rerender } = setup([crate("squad", { ticket_currency_code: "the_squad_ticket", bonus_currency_code: "the_squad_token" }), crate("ive")]);
  act(() => { result.current.setCoupons(20); result.current.handleBuyCrateTickets(1); result.current.setTokens(200); });
  act(() => result.current.handleCraftItem({ name: "THE SQUAD 화물 티켓", tokenCost: 200, category: "재화", rarity: "COMMON", asset_key: null, image_url: "" }));
  expect(result.current.inventoryCrates.squad).toBe(2);
  act(() => result.current.handleOpenLootCrateDirect("one", "ticket"));
  expect(result.current.inventoryCrates.squad).toBe(1);
  expect(result.current.coupons).toBe(20);
  expect(result.current.tokens).toBe(15);
  rerender({ selected: "ive" });
  expect(result.current.tokens).toBe(0);
  expect(result.current.inventoryCrates.ive).toBe(0);
  rerender({ selected: "squad" });
  expect(result.current.tokens).toBe(15);
});

it("THE SQUAD 티켓 제작만 판매 종료 시 먼저 중단한다", () => {
  vi.setSystemTime(new Date("2027-01-06T09:00:00+09:00"));
  const { result } = setup([crate("squad", { bonus_currency_code: "the_squad_token" })]);
  act(() => result.current.setTokens(400));
  let crafted = true;
  act(() => { crafted = result.current.handleCraftItem({ name: "THE SQUAD 화물 티켓", tokenCost: 200, category: "재화", rarity: "COMMON", asset_key: null, image_url: "" }); });
  expect(crafted).toBe(false);
  expect(result.current.tokens).toBe(400);
  act(() => { crafted = result.current.handleCraftItem({ name: "크레딧 x6000", tokenCost: 200, category: "재화", rarity: "COMMON", asset_key: null, image_url: "" }); });
  expect(crafted).toBe(true);
  expect(result.current.tokens).toBe(200);
});

describe("상자 전환 전 정산", () => {
  it("개봉 후 공개하지 않은 카드는 전환 전에 정산하면 보상이 남는다", () => {
    const { result, rerender } = setup([crate("A"), crate("B")]);
    act(() => result.current.setInventoryCrates({ A: 1, B: 0 }));
    act(() => result.current.handleOpenInventoryCrates("one"));
    act(() => vi.advanceTimersByTime(CARGO_DROP_DURATION_MS));
    expect(result.current.revealedCards).toEqual([false]);

    // CratesClient의 상자 버튼은 전환 직전에 collectRemainingCards를 호출한다.
    act(() => result.current.collectRemainingCards());
    rerender({ selected: "B" });

    expect(result.current.drawnCards).toEqual([]);
    expect(result.current.obtainedSkins).toEqual({ "A-reward": 1 });
    expect(result.current.history).toHaveLength(1);
    expect(result.current.stats.commonCount).toBe(1);
  });
});

it("G코인이 부족하면 상자를 열지 않고 충전 창을 연다", () => {
  const { result } = setup([crate("A")]);
  expect(result.current.isChargeModalOpen).toBe(false);
  act(() => result.current.handleOpenLootCrateDirect("one", "gcoin"));
  expect(result.current.isChargeModalOpen).toBe(true);
  expect(result.current.tokens).toBe(0);
});
