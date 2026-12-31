// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ map: null as any, panel: null as any }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {} }), useSearchParams: () => null }));
vi.mock("leaflet", () => ({ default: {} }));
vi.mock("@/components/map/MapView", () => ({ default: (p: any) => { h.map = p; return null; } }));
vi.mock("@/components/map/SimulatorPanel", () => ({ SimulatorPanel: (p: any) => { h.panel = p; return null; } }));
vi.mock("@/components/Sidebar", () => ({ default: () => null }));
vi.mock("@/components/map/HomeNotice", () => ({ default: () => null }));
vi.mock("@/components/ads/AdSenseBanner", () => ({ default: () => null }));
import MapShell from "@/components/map/MapShell";

afterEach(() => { cleanup(); localStorage.clear(); });
const point = (lat: number, lng: number) => ({ lat, lng });
function start() {
  render(createElement(MapShell as any, {
    activeMapId: "Miramar", currentMap: { id: "Miramar", label: "미라마" }, bounds: [[0, 0], [8192, 8192]], visibleVehicles: [], icons: {},
    imageHeight: 8192, imageWidth: 8192, isMobile: false, isSidebarOpen: false, filters: {}, onSetSidebarOpen() {}, onToggleFilter() {},
    onGetCount: () => 0, currentUser: null, isAdmin: false, pendingVehicles: [],
  }));
  act(() => h.panel.onClose());
  act(() => { h.map.setFlightPoints([point(1, 1), point(5, 5)]); h.panel.onNextStep(); h.map.setSimulatorPhases([point(3, 3)]); });
  expect([h.panel.activeMode, h.panel.currentStep, h.panel.simulatorPhases.length]).toEqual(["simulate", 1, 1]);
}
const reopened = () => {
  act(() => h.panel.onClose());
  expect([h.panel.activeMode, h.panel.currentStep, h.panel.simulatorPhases, h.panel.flightPointsReady]).toEqual(["simulate", 0, [], false]);
};

it("시뮬레이터를 닫았다 열면 항로·단계·자기장이 모두 처음부터 시작한다", () => {
  start();
  act(() => h.panel.onClose());
  expect(h.panel.activeMode).toBe("none");
  reopened();
});

it("박격포 안내에 동의해 도구를 바꿔도 시뮬레이터 상태가 남지 않는다", () => {
  start();
  if (!screen.queryByText("박격포")) fireEvent.click(screen.getAllByText(/도구/)[0]);
  fireEvent.click(screen.getByText("박격포"));
  fireEvent.click(screen.getByText("확인했습니다, 계속 사용"));
  expect(h.panel.activeMode).toBe("mortar");
  reopened();
});
