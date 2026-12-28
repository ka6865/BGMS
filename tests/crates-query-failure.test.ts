import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ results: {} as Record<string, { data: unknown; error: { message: string } | null }>, cached: [] as unknown[] }));

vi.mock("next/cache", () => ({
  unstable_cache: (load: (...args: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const value = await load(...args);
    db.cached.push(value);
    return value;
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      const query = { select: () => query, eq: () => query, order: () => query, then: (resolve: (value: unknown) => void) => resolve(db.results[table]) };
      return query;
    },
  }),
}));

import { getActiveCrates, getCraftableItems } from "@/app/actions/crates";

const failure = { data: null, error: { message: "timeout" } };

describe("뽑기 데이터 조회 실패", () => {
  beforeEach(() => {
    db.cached.length = 0;
    db.results = { crate_templates: { data: [{ id: "a", name: "상자" }], error: null }, crate_item_relations: { data: [], error: null }, craftable_items: failure };
  });

  it.each(["crate_templates", "crate_item_relations"])("%s 조회가 실패하면 빈 결과를 캐시하지 않고 예외를 던진다", async (table) => {
    db.results[table] = failure;
    await expect(getActiveCrates()).rejects.toThrow("timeout");
    expect(db.cached).toEqual([]);
  });

  it("정상 조회는 캐시한다", async () => {
    await expect(getActiveCrates()).resolves.toMatchObject([{ id: "a", items: [] }]);
    expect(db.cached).toHaveLength(1);
  });

  it("제작 아이템 조회 실패는 화면에 빈 목록을 주되 캐시하지 않는다", async () => {
    await expect(getCraftableItems("s")).resolves.toEqual([]);
    expect(db.cached).toEqual([]);
  });
});
