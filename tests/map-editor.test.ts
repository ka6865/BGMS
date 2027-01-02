// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { crowdedErangel, markerDb } from "./helpers/markerDb";
import { imageMeters, project } from "@/utils/coordinate";

const h = vi.hoisted(() => ({ db: null as any, markers: new Map<string, any>(), click: null as any, toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("react-leaflet", () => {
  const box = ({ children }: any) => createElement("div", null, children);
  return {
    MapContainer: box, TileLayer: () => null, CircleMarker: () => null, Tooltip: () => null,
    Marker: (props: any) => { h.markers.set(props.position.join(), props); return createElement("i", { "data-marker": props.position.join() }); },
    useMap: () => ({ setView() {} }), useMapEvents: (e: any) => { h.click = e.click; },
  };
});
vi.mock("leaflet", () => ({ default: { divIcon: () => ({}) }, CRS: { Simple: {} } }));
const router = { push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => null }));
vi.mock("sonner", () => ({ toast: h.toast }));
const info = { label: "차고", color: "#fff", path: "", iconType: "" };
const settings = { activeCategories: ["Garage", "Esports"], categoryInfoMap: { Garage: info, Esports: { ...info, label: "대회" } } };
vi.mock("@/hooks/useMapSettings", () => ({ useMapSettings: () => settings }));
vi.mock("@/lib/supabase", () => ({ supabase: {
  auth: { getSession: async () => ({ data: { session: { user: { id: "admin" } } } }) },
  from: (table: string) => h.db.from(table),
} }));
import MapEditor from "@/components/map/MapEditor";

vi.stubGlobal("scrollTo", vi.fn());
const api = vi.fn(async (_url: string): Promise<Response> => Response.json(null));
vi.stubGlobal("fetch", api);
afterEach(() => { cleanup(); h.markers.clear(); vi.clearAllMocks(); });
const shown = () => [...document.querySelectorAll("[data-marker]")].map(e => e.getAttribute("data-marker"));
const state = () => JSON.parse(localStorage.getItem("pubg-vehicles")!).map((v: any) => [v.id, v.x, v.y]);
async function open(rows = crowdedErangel()) {
  h.db = markerDb(rows);
  render(createElement(MapEditor));
  await waitFor(() => expect(shown()).toHaveLength(rows.length));
  await waitFor(() => expect(screen.getByTitle<HTMLButtonElement>("현재 맵 마커 전체 삭제").disabled).toBe(false));
}
async function importGarage() {
  // jsdom File에는 text()가 없다.
  const file = Object.assign(new File([], "m.json"), { text: async () => JSON.stringify([{ type: "Garage", x: 4096, y: 4096 }]) });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  await screen.findByText("취소");
}
async function save() {
  fireEvent.click(screen.getByText("지도에 저장하기"));
  fireEvent.click(await screen.findByText("저장"));
}

it("1001개 맵에 ID 없는 마커를 가져와도 기존 행을 덮어쓰지 않는다", async () => {
  await open();
  await importGarage();
  fireEvent.click(screen.getByText("좌표 확인 후 편집에 추가"));
  await save();
  await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
  expect(h.db.writes).toEqual([{ kind: "insert", body: [expect.objectContaining({ id: 101003, x: 4096, y: 4096 })] }]);
  expect(h.db.rows.find((r: any) => r.id === 101001)).toMatchObject({ x: 4196, y: 4032 });
  expect(h.db.rows).toHaveLength(1002);
});

it("지운 마커의 ID를 가져온 마커가 물려받지 않는다", async () => {
  await open();
  act(() => h.markers.get("4032,4196").eventHandlers.contextmenu({ originalEvent: new MouseEvent("contextmenu") }));
  await importGarage();
  fireEvent.click(screen.getByText("좌표 확인 후 편집에 추가"));
  await save();
  await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
  expect(h.db.writes.map((w: any) => w.body?.[0].id ?? w.ids)).toEqual([101003, [101001]]);
});

it("저장 전 대조가 중간에 실패하면 아무것도 쓰지 않는다", async () => {
  await open();
  h.db.reads = 0; h.db.failRead = 2;
  await save();
  await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
  expect(h.db.writes).toEqual([]);
});

it("미리보기 중에는 삭제·이동·추가가 막히고 취소 전후가 같다", async () => {
  await open();
  const before = state();
  await importGarage();
  const marker = h.markers.get("4032,4196");
  expect(marker.draggable).toBe(false);
  act(() => {
    marker.eventHandlers.contextmenu({ originalEvent: new MouseEvent("contextmenu") });
    marker.eventHandlers.dragend({ target: { getLatLng: () => ({ lat: 1, lng: 1 }) } });
    h.click({ latlng: { lat: 5, lng: 5 } });
  });
  const clear = screen.getByTitle<HTMLButtonElement>("현재 맵 마커 전체 삭제");
  expect(clear.disabled).toBe(true);
  fireEvent.click(clear);
  fireEvent.click(screen.getByText("취소"));
  expect(state()).toEqual(before);
  expect(shown()).toHaveLength(1001);
  expect(h.markers.get("4032,4196").draggable).toBe(true);
});

it("이동 저장이 실패한 뒤 새 마커를 지우고 다시 저장하면 새 마커가 남지 않는다", async () => {
  await open([{ id: 101001, type: "Garage", name: "G", x: 4196, y: 4032 }]);
  const drag = (at: string, lng: number) => act(() => h.markers.get(at).eventHandlers.dragend({ target: { getLatLng: () => ({ lat: 4032, lng }) } }));
  await importGarage();
  fireEvent.click(screen.getByText("좌표 확인 후 편집에 추가"));
  drag("4032,4196", 4696);
  h.db.failWrite = "update";
  await save();
  await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
  expect(h.toast.success).not.toHaveBeenCalled();
  h.db.failWrite = "";
  await waitFor(() => expect(h.markers.get("4096,4096").draggable).toBe(true));
  act(() => h.markers.get("4096,4096").eventHandlers.contextmenu({ originalEvent: new MouseEvent("contextmenu") }));
  await save();
  await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
  expect(h.db.rows.map((r: any) => [r.id, r.x])).toEqual([[101001, 4696]]);
});

const spawnPoint = (x: number, y: number, matches: number) => ({ kind: "Esports", x, y, matches, spreadM: 0, vehicles: {} });
const tile = (x: number, y: number) => project({ x, y }, imageMeters("Erangel"));
async function openReview() {
  api.mockResolvedValueOnce(Response.json({ matches: 80, minMatches: 3, from: "2026-12-29", to: "2026-12-30",
    points: [spawnPoint(1000, 1000, 19), spawnPoint(3000, 3000, 7), spawnPoint(5000, 5000, 14)] }));
  const [y, x] = tile(5020, 5000);
  await open([{ id: 102001, type: "Esports", name: "E", x: Math.round(x), y: Math.round(y) }]);
  fireEvent.click(await screen.findByRole("button", { name: /자동 수집 검토 ?3/ }));
}

it("자동 수집 위치를 차례로 승인해 저장하고 검토 중 지도 누르기로 마커가 생기지 않는다", async () => {
  await openReview();
  fireEvent.click(screen.getByText("19경기에서 확인"));
  act(() => h.click({ latlng: { lat: 5, lng: 5 } }));
  fireEvent.click(screen.getByText("여기에 추가"));
  // 승인하면 다음 항목 카드로 넘어간다.
  expect(screen.getByLabelText("자동 수집 항목").textContent).toContain("7경기에서 확인");
  fireEvent.click(screen.getByText("여기에 추가"));
  expect(screen.queryByLabelText("자동 수집 항목")).toBeNull();
  fireEvent.click(screen.getByText("위치 차이 1"));
  fireEvent.click(screen.getByText("14경기에서 확인 · 20m 차이"));
  fireEvent.click(screen.getByText("이 위치로 옮기기"));
  expect(screen.getByText("저장 전 변경: 추가 2 · 이동 1")).toBeTruthy();
  expect(h.db.writes).toEqual([]);
  await save();
  await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
  const round = (x: number, y: number) => tile(x, y).map(Math.round);
  expect(h.db.rows.map((r: any) => [r.id, r.y, r.x])).toEqual([[102001, ...round(5000, 5000)], [102002, ...round(1000, 1000)], [102003, ...round(3000, 3000)]]);
  await screen.findByText("마커 3개 · 바뀐 내용 없음");
});

it("확실한 위치를 한 번에 적용한 뒤 되돌리거나 맵을 바꿀 때 확인하고 버린다", async () => {
  await openReview();
  // 7경기만 확인된 곳은 남겨 두고 추가와 이동을 함께 적용한다.
  fireEvent.click(screen.getByText("확실한 2곳 한 번에 적용"));
  expect(screen.getByText("저장 전 변경: 추가 1 · 이동 1")).toBeTruthy();
  expect(shown()).toEqual([tile(5000, 5000).join(), tile(1000, 1000).join()]);
  expect(screen.getByText("빠진 위치 1")).toBeTruthy();
  fireEvent.click(screen.getByText("미라마"));
  fireEvent.click(screen.getByText("계속 편집"));
  expect(shown()).toHaveLength(2);
  fireEvent.click(screen.getByText("되돌리기"));
  fireEvent.click(screen.getByText("변경 버리기"));
  expect(shown()).toHaveLength(1);
  expect(screen.getByText("빠진 위치 2")).toBeTruthy();
  expect(h.db.writes).toEqual([]);
});

it("기록 없는 기존 마커 옆의 위치는 한 번에 적용하지 않고 카드에서 알린다", async () => {
  api.mockResolvedValueOnce(Response.json({ matches: 80, minMatches: 3, from: "2026-12-29", to: "2026-12-30", points: [spawnPoint(1000, 1000, 19)] }));
  const [y, x] = tile(1074, 1000);
  await open([{ id: 102001, type: "Esports", name: "E", x: Math.round(x), y: Math.round(y) }]);
  fireEvent.click(await screen.findByRole("button", { name: /자동 수집 검토 ?1/ }));
  expect(screen.queryByText(/한 번에 적용/)).toBeNull();
  fireEvent.click(screen.getByText("19경기에서 확인"));
  expect(screen.getByText(/74m 옆에 탑승 기록이 없는 기존 마커/)).toBeTruthy();
});

it("수집 결과가 없거나 조회에 실패해도 편집을 막지 않고 구분해 알린다", async () => {
  api.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await open([{ id: 102001, type: "Esports", name: "E", x: 1, y: 1 }]);
  fireEvent.click(screen.getByText("자동 수집 검토"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByText("다시 불러오기"));
  expect(await screen.findByText(/아직 모인 경기 기록이 없습니다/)).toBeTruthy();
});
