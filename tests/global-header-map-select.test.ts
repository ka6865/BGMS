// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/board", push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ push: nav.push }) }));
vi.mock("@/components/AuthProvider", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/hooks/useRealtimeToast", () => ({ useRealtimeToast: vi.fn() }));
vi.mock("@/components/map/NotificationDropdown", () => ({ default: () => null }));

import GlobalHeader from "@/components/common/GlobalHeader";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it.each([
  ["/maps/miramar", "Miramar"],
  ["/maps/MIRAMAR", "Miramar"],
  ["/maps/unknown", ""],
  ["/maps/miramar/extra", ""],
  ["/board", ""],
])("%s 에서 지도 선택 상자의 값은 '%s' 이다", (pathname, value) => {
  nav.pathname = pathname;
  render(createElement(GlobalHeader));
  expect((screen.getByLabelText("지도 선택") as HTMLSelectElement).value).toBe(value);
});

it("지도를 고르면 해당 지도로 이동한다", () => {
  nav.pathname = "/maps/MIRAMAR";
  render(createElement(GlobalHeader));
  fireEvent.change(screen.getByLabelText("지도 선택"), { target: { value: "Erangel" } });
  expect(nav.push).toHaveBeenCalledWith("/maps/erangel");
});
