import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/server/adminGuard", () => ({ requireAdmin: h.admin }));
vi.mock("@/lib/pubg-analysis/r2Service", () => ({ downloadFromR2: h.download }));
import { GET } from "@/app/api/admin/vehicle-spawns/route";

const get = (map = "Rondo") => GET(new Request("http://localhost/api/admin/vehicle-spawns?map=" + map));
const points = [{ kind: "Esports", x: 1, y: 2, matches: 5, spreadM: 0, vehicles: {} }];
const file = { version: 1, generatedAt: "now", from: "2026-12-29", to: "2026-12-30", maps: { Rondo: { matches: 80, minMatches: 3, points } } };

beforeEach(() => {
  h.admin.mockReset().mockResolvedValue({ ok: true });
  h.download.mockReset().mockResolvedValue(JSON.stringify(file));
});

it("관리자가 아니면 저장소를 읽지 않는다", async () => {
  h.admin.mockResolvedValue({ ok: false, error: Response.json({}, { status: 403 }) });
  expect((await get()).status).toBe(403);
  expect(h.download).not.toHaveBeenCalled();
});

it("요청한 맵의 후보와 수집 기간을 캐시하지 않고 돌려준다", async () => {
  const res = await get();
  expect(await res.json()).toEqual({ matches: 80, minMatches: 3, points, from: "2026-12-29", to: "2026-12-30" });
  expect(res.headers.get("cache-control")).toContain("no-store");
});

it("기록 없음과 조회 실패, 잘못된 맵을 구분한다", async () => {
  expect(await (await get("Deston")).json()).toBeNull();
  h.download.mockResolvedValue(null);
  expect(await (await get()).json()).toBeNull();
  h.download.mockResolvedValue("{}");
  expect((await get()).status).toBe(503);
  expect((await get("nowhere")).status).toBe(400);
});
