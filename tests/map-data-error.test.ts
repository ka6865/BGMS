// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ error: vi.fn(), read: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: h.error } }));
vi.mock("@/lib/mapMarkers", () => ({ fetchMapMarkers: h.read }));
vi.mock("@/lib/supabase", () => ({ supabase: { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }) } }));
import { useMapData } from "@/hooks/useMapData";

it("마커 조회가 실패하면 화면에 알리고, 이미 떠난 지도의 늦은 응답은 무시한다", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.read.mockRejectedValueOnce(new Error("down"));
  const { result, rerender } = renderHook(({ map }) => useMapData(map, null), { initialProps: { map: "Erangel" } });
  await waitFor(() => expect(h.error).toHaveBeenCalledTimes(1));
  expect(h.error.mock.calls[0][0]).toContain("불러오지 못했습니다");

  let fail: (reason: Error) => void = () => {};
  h.read.mockReturnValueOnce(new Promise((_, no) => { fail = no; })).mockResolvedValueOnce([{ id: 1, map_id: "Taego" }]);
  rerender({ map: "Miramar" });
  rerender({ map: "Taego" });
  fail(new Error("late"));
  await waitFor(() => expect(result.current.dbVehicles).toMatchObject([{ id: 1, mapId: "Taego" }]));
  await waitFor(() => expect(result.current.isDataLoading).toBe(false));
  expect(h.error).toHaveBeenCalledTimes(1);
});
