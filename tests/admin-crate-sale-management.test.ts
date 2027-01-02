import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/server/adminGuard", () => ({ requireAdmin: h.admin }));
vi.mock("next/cache", () => ({ revalidateTag: h.revalidate }));
import { GET, PATCH, POST } from "@/app/api/admin/crates/data/route";
import { fromKstInputValue, getCrateSaleStatus, toKstInputValue } from "@/lib/crates/saleStatus";

type Call = { table: string; op: string; payload?: any; filters: unknown[][] };
let calls: Call[];
let results: Record<string, unknown>;
let failOn: string | null;

const supabaseAdmin = {
  from(table: string) {
    const call: Call = { table, op: "select", filters: [] };
    const query: any = {
      single: () => query,
      order: () => query,
      then: (resolve: (value: unknown) => void) => {
        calls.push(call);
        const key = `${table}.${call.op}`;
        if (failOn === key) return resolve({ data: null, error: { message: "timeout" } });
        if (table === "crate_item_assets" && call.op === "select") {
          return resolve({ data: (call.filters[0][2] as string[]).map((asset_key) => ({ id: `id-${asset_key}`, asset_key })), error: null });
        }
        return resolve({ data: results[key] ?? null, error: null });
      },
    };
    for (const op of ["upsert", "update", "delete"]) query[op] = (payload?: unknown) => Object.assign(call, { op, payload }) && query;
    query.select = () => query;
    for (const filter of ["eq", "in", "not"]) query[filter] = (...args: unknown[]) => call.filters.push([filter, ...args]) && query;
    return query;
  },
};

const request = (method: string, body: unknown) => new Request("http://localhost/api/admin/crates/data", { method, body: JSON.stringify(body) });
const item = (key: string, probability: number, rarity: string | undefined = "ELITE") => ({ name: key, asset_key: key, rarity, probability, image_url: `/api/images/crates/${key}.webp` });
const template = { id: "crate-1", name: "옵스큐라", asset_key: "14100083", type: "contraband", active: true, end_date: "2027-02-03T09:00:00+09:00" };

beforeEach(() => {
  calls = [];
  results = {};
  failOn = null;
  h.revalidate.mockReset();
  h.admin.mockReset().mockResolvedValue({ ok: true, supabaseAdmin });
});

describe("상자 판매 상태", () => {
  const now = Date.parse("2027-01-02T12:00:00+09:00");
  it.each([
    [{ active: true, end_date: "2027-02-03T00:00:00+00:00" }, "onSale"],
    [{ active: true, end_date: "2027-01-06T00:00:00+00:00" }, "ending"],
    [{ active: true, end_date: null }, "noEndDate"],
    [{ active: true, end_date: "2027-01-02T03:00:00+00:00" }, "ended"],
    [{ active: false, end_date: null }, "ended"],
  ])("%j → %s", (crate, status) => expect(getCrateSaleStatus(crate, now)).toBe(status));

  it("종료일 입력은 한국 시간으로 보여주고 같은 시각으로 저장한다", () => {
    expect(toKstInputValue("2027-02-03T00:00:00+00:00")).toBe("2027-02-03T09:00");
    expect(Date.parse(fromKstInputValue("2027-02-03T09:00"))).toBe(Date.parse("2027-02-03T00:00:00Z"));
    expect(toKstInputValue(null)).toBe("");
    expect(fromKstInputValue("")).toBe("");
  });
});

describe("관리자 상자 저장", () => {
  it("관리자가 아니면 DB를 건드리지 않는다", async () => {
    h.admin.mockResolvedValue({ ok: false, error: Response.json({}, { status: 403 }) });
    expect((await PATCH(request("PATCH", { id: "crate-1", active: false }))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("사이트가 읽는 관계 테이블에서 구성품을 보여준다", async () => {
    results["crate_templates.select"] = template;
    results["crate_item_relations.select"] = [
      { id: "r1", drop_type: "base", probability: 1, crate_item_assets: { id: "a1", asset_key: "k1", display_name: "옵스큐라 - Mk12", rarity: "LEGENDARY" } },
      { id: "r2", drop_type: "bonus", probability: 0.1, crate_item_assets: { id: "a2", asset_key: "k2", display_name: "토큰" } },
    ];
    const body = await (await GET(new Request("http://localhost/api/admin/crates/data?id=crate-1"))).json();
    expect(body.items).toMatchObject([{ name: "옵스큐라 - Mk12", rarity: "LEGENDARY", asset_key: "k1" }]);
    expect(body.bonus_items).toMatchObject([{ name: "토큰" }]);
    expect(body.prime_parcel_items).toEqual([]);

    failOn = "crate_item_relations.select";
    expect((await GET(new Request("http://localhost/api/admin/crates/data?id=crate-1"))).status).toBe(500);
  });

  it("구성품을 먼저 저장하고 빠진 항목만 지운다", async () => {
    const res = await POST(request("POST", { template, items: [item("k1", 0.4), item("k2", 0.6)], prime_parcel_items: [], bonus_items: [item("k3", 0.1, "")] }));
    expect(res.status).toBe(200);
    const relations = calls.filter(call => call.table === "crate_item_relations");
    expect(relations.map(call => call.op)).toEqual(["upsert", "delete", "delete", "upsert", "delete"]);
    expect(relations[0].payload).toMatchObject([{ asset_id: "id-k1", drop_type: "base", probability: 0.4 }, { asset_id: "id-k2", probability: 0.6 }]);
    expect(relations[1].filters).toEqual([["eq", "crate_template_id", "crate-1"], ["eq", "drop_type", "base"], ["not", "asset_id", "in", "(id-k1,id-k2)"]]);
    // 등급 없는 행을 따로 보내 함께 쓰는 아이템의 등급이 지워지지 않는다.
    const assets = calls.filter(call => call.table === "crate_item_assets" && call.op === "upsert").map(call => call.payload);
    expect(assets).toHaveLength(2);
    expect(assets[0].every((row: object) => "rarity" in row)).toBe(true);
    expect(assets[1].some((row: object) => "rarity" in row)).toBe(false);
    expect(h.revalidate).toHaveBeenCalledWith("crate-data", "max");
  });

  it("구성품 저장이 실패하면 기존 구성을 지우지 않는다", async () => {
    failOn = "crate_item_relations.upsert";
    expect((await POST(request("POST", { template, items: [item("k1", 1)] }))).status).toBe(500);
    expect(calls.some(call => call.op === "delete")).toBe(false);
  });

  it.each([
    ["합계가 100%가 아닌 노출 상자", { template, items: [item("k1", 0.9)] }, "90.0000%"],
    ["구성품이 없는 노출 상자", { template, items: [] }, "0.0000%"],
    ["같은 구성품 중복", { template, items: [item("k1", 0.5), item("k1", 0.5)] }, "이미 있습니다"],
    ["범위를 벗어난 확률", { template, items: [item("k1", 2)] }, "0보다 크고"],
    ["잘못된 종료일", { template: { ...template, end_date: "내일" }, items: [item("k1", 1)] }, "종료일"],
  ])("%s는 저장하지 않는다", async (_name, body, message) => {
    const res = await POST(request("POST", body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain(message);
    expect(calls).toEqual([]);
  });

  it("숨긴 상자는 합계가 100%가 아니어도 저장할 수 있다", async () => {
    expect((await POST(request("POST", { template: { ...template, active: false }, items: [item("k1", 0.965)] }))).status).toBe(200);
  });
});

describe("상자 노출 전환", () => {
  const patch = (active: unknown) => PATCH(request("PATCH", { id: "crate-1", active }));
  const stored = (end_date: string | null, probability: number) => ({ end_date, crate_item_relations: [{ drop_type: "base", probability }, { drop_type: "bonus", probability: 0.2 }] });

  it("내릴 때는 노출 값만 바꾼다", async () => {
    expect((await patch(false)).status).toBe(200);
    expect(calls).toEqual([{ table: "crate_templates", op: "update", payload: { active: false }, filters: [["eq", "id", "crate-1"]] }]);
    expect(h.revalidate).toHaveBeenCalledOnce();
  });

  it.each([[stored("2020-01-01T00:00:00Z", 1), 400], [stored(null, 0.965), 400], [stored(null, 1), 200]])("올릴 때 종료일과 확률을 확인한다: %j → %i", async (crate, status) => {
    results["crate_templates.select"] = crate;
    expect((await patch(true)).status).toBe(status);
    expect(calls.some(call => call.op === "update")).toBe(status === 200);
  });

  it("잘못된 입력은 거절한다", async () => {
    expect((await patch("false")).status).toBe(400);
    expect(calls).toEqual([]);
  });
});
