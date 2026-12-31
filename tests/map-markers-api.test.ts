import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/maps/[mapId]/markers/route";
import { markerPreview } from "@/lib/markerCoordinates";
import { crowdedErangel, markerDb } from "./helpers/markerDb";

const store = vi.hoisted(() => ({ db: null as any }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => store.db }));

it("기존 마커 응답을 유지하고 tile-v1만 타일 버전과 원래 칸으로 전달한다", async () => {
  const read = (query: string) => GET(new NextRequest("https://example.org/" + query),
    { params: Promise.resolve({ mapId: "Baltic_Main" }) });
  const row = { id: 1, type: "Garage", x: 50, y: 4100 };
  store.db = markerDb([row]);
  const old = await (await read("")).json();
  expect(old.markers[0].x).toBe(0.5);
  expect(old).not.toHaveProperty("tileVersion");
  const current = await (await read("?coordinates=tile-v1")).json();
  expect(markerPreview(current, "Erangel", ["Garage"]).markers[0]).toMatchObject({ x: 50, y: 4100 });
  expect((await read("?coordinates=m")).status).toBe(400);
  store.db = markerDb([{ ...row, x: -1 }]);
  expect((await read("?coordinates=tile-v1")).status).toBe(422);
});

it("1000개를 넘는 마커도 두 응답 형식 모두 빠짐없이 유형 순으로 전달하고 중간 실패는 500으로 끝낸다", async () => {
  const read = (query: string) => GET(new NextRequest("https://example.org/" + query),
    { params: Promise.resolve({ mapId: "Erangel" }) });
  store.db = markerDb(crowdedErangel());
  for (const query of ["", "?coordinates=tile-v1"]) {
    const { markers } = await (await read(query)).json();
    expect(new Set(markers.map((m: any) => m.id)).size).toBe(1001);
    expect(markers.at(-2)).toMatchObject({ id: "101001", layer: "Garage", rawX: 4196, rawY: 4032 });
    expect(markers[0].layer).toBe("Esports");
  }
  expect((await (await read("?layers=Garage")).json()).markers).toHaveLength(2);
  store.db.reads = 0;
  store.db.failRead = 2;
  const failed = await read("?coordinates=tile-v1");
  expect(failed.status).toBe(500);
  expect(await failed.json()).not.toHaveProperty("markers");
});
