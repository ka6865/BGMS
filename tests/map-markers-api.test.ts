import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/maps/[mapId]/markers/route";
import { markerPreview } from "@/lib/markerCoordinates";

const order = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from() { return this; }, select() { return this; }, eq() { return this; }, order,
  }),
}));

it("기존 마커 응답을 유지하고 tile-v1만 타일 버전과 원래 칸으로 전달한다", async () => {
  const read = (query: string) => GET(new NextRequest("https://example.org/" + query),
    { params: Promise.resolve({ mapId: "Baltic_Main" }) });
  const row = { id: 1, type: "Garage", x: 50, y: 4100 };
  order.mockResolvedValue({ data: [row] });
  const old = await (await read("")).json();
  expect(old.markers[0].x).toBe(0.5);
  expect(old).not.toHaveProperty("tileVersion");
  const current = await (await read("?coordinates=tile-v1")).json();
  expect(markerPreview(current, "Erangel", ["Garage"]).markers[0]).toMatchObject({ x: 50, y: 4100 });
  expect((await read("?coordinates=m")).status).toBe(400);
  order.mockResolvedValue({ data: [{ ...row, x: -1 }] });
  expect((await read("?coordinates=tile-v1")).status).toBe(422);
});
