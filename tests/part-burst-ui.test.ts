// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PartBurst from "@/components/meta/PartBurst";
import type { RankerPartBurstReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";

afterEach(cleanup);
const comp = "Item_Attach_Weapon_Muzzle_Compensator_C";
const brake = "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C";
const reports: RankerPartBurstReport[] = [
  { weapon_name: "M416", matches: 40, parts: [
    { slot: "Muzzle", part: comp, band: "near", engagements: 300, damage: 15_000, knocks: 150, players: 30 },
    { slot: "Muzzle", part: comp, band: "far", engagements: 100, damage: 3_000, knocks: 10, players: 10 },
    { slot: "Muzzle", part: brake, band: "near", engagements: 200, damage: 12_000, knocks: 100, players: 20 },
  ] },
  { weapon_name: "AUG", matches: 50, parts: [
    { slot: "Muzzle", part: comp, band: "near", engagements: 800, damage: 48_000, knocks: 400, players: 60 },
  ] },
];
const renderView = (weaponName = "M416") => render(createElement(PartBurst, {
  reports, weaponName, patchVersion: "44.2", partLabel: (id: string) => ({ [comp]: "보정기", [brake]: "제동기" })[id] ?? id,
}));
const bodyRows = (caption: RegExp) => within(screen.getByRole("table", { name: caption })).getAllByRole("row").slice(1)
  .map(row => [...row.children].map(cell => cell.textContent));

describe("첫 1초 피해 UI", () => {
  it("무기별 순위와 선택 무기의 파츠별 평균을 보이고, 거리 구간으로 다시 계산한다", () => {
    renderView();
    expect(screen.getByText(/빗나간 초탄도 포함/)).toBeInTheDocument();
    expect(bodyRows(/무기별 첫 1초 피해/)).toEqual([
      ["AUG", "60.0", "50.0%", "800", "60"],
      ["M416", "50.0", "43.3%", "600", "60"],
    ]);
    expect(screen.getByRole("row", { current: true })).toHaveTextContent("M416");
    expect(bodyRows(/총구 파츠별/)).toEqual([
      ["보정기", "45.0", "40.0%", "400", "40"],
      ["제동기", "표본 부족", "—비교 불가", "200", "20"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "50m 미만" }));
    expect(bodyRows(/총구 파츠별/)[0]).toEqual(["보정기", "50.0", "50.0%", "300", "30"]);
    fireEvent.click(screen.getByRole("button", { name: "50m 이상" }));
    expect(bodyRows(/무기별/)).toEqual([["M416", "표본 부족", "—비교 불가", "100", "10"]]);
  });

  it("연사 무기가 아니거나 표본이 없으면 안내한다", () => {
    renderView("Mk12");
    expect(screen.getByText(/Mk12의 첫 1초 피해 표본이 없습니다/)).toBeInTheDocument();
    cleanup();
    render(createElement(PartBurst, { reports: [], weaponName: "M416", patchVersion: "44.2", partLabel: (id: string) => id }));
    expect(screen.getByRole("status")).toHaveTextContent("이 패치의 첫 1초 피해 표본이 아직 없습니다.");
  });
});
