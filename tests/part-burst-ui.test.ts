// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PartBurst from "@/components/meta/PartBurst";
import type { RankerPartBurstReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";

afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });
const comp = "Item_Attach_Weapon_Muzzle_Compensator_C";
const brake = "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C";
const tilted = "Item_Attach_Weapon_Lower_TiltedGrip_C";
const reports: RankerPartBurstReport[] = [
  { weapon_name: "M416", matches: 40, parts: [
    { slot: "Muzzle", part: comp, band: "near", engagements: 300, damage: 15_000, knocks: 150, players: 30 },
    { slot: "Muzzle", part: comp, band: "far", engagements: 100, damage: 3_000, knocks: 10, players: 10 },
    { slot: "Muzzle", part: brake, band: "near", engagements: 200, damage: 12_000, knocks: 100, players: 20 },
  ], combinations: [
    { basis: "Muzzle,Lower", parts: [comp, tilted], band: "near", engagements: 300, damage: 15_600, knocks: 120, players: 30 },
    { basis: "Muzzle,Lower", parts: [brake, null], band: "near", engagements: 100, damage: 5_000, knocks: 50, players: 10 },
    { basis: "", parts: [tilted, comp], band: "near", engagements: 320, damage: 16_000, knocks: 128, players: 32 },
  ] },
  { weapon_name: "AUG", matches: 50, parts: [
    { slot: "Muzzle", part: comp, band: "near", engagements: 800, damage: 48_000, knocks: 400, players: 60 },
  ] },
];
const renderView = (weaponName = "M416") => render(createElement(PartBurst, {
  reports, weaponName, patchVersion: "44.2", partLabel: (id: string) => ({ [comp]: "보정기", [brake]: "제동기", [tilted]: "틸티드" })[id] ?? id,
}));
const bodyRows = (caption: RegExp) => within(screen.getByRole("table", { name: caption })).getAllByRole("row").slice(1)
  .map(row => [...row.children].map(cell => cell.textContent));

describe("첫 1초 피해 UI", () => {
  it("선택 무기의 파츠별 평균만 보이고, 거리 구간으로 다시 계산한다", () => {
    renderView();
    expect(screen.getByText(/빗나간 초탄도 포함/)).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: /무기별/ })).toBeNull();
    expect(bodyRows(/총구 파츠별/)).toEqual([
      ["보정기", "45.0", "40.0%", "400", "40"],
      ["제동기", "표본 부족", "—비교 불가", "200", "20"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "50m 미만" }));
    expect(bodyRows(/총구 파츠별/)[0]).toEqual(["보정기", "50.0", "50.0%", "300", "30"]);
    fireEvent.click(screen.getByRole("button", { name: "50m 이상" }));
    expect(bodyRows(/총구 파츠별/)).toEqual([["보정기", "표본 부족", "—비교 불가", "100", "10"]]);
    window.scrollTo = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "메타 탭" }));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("meta");
  });

  it("명중률처럼 조합 기준을 골라 조합별 평균을 본다", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "조합별" }));
    expect(bodyRows(/총구 \+ 손잡이 조합별/)).toEqual([
      ["보정기 + 틸티드", "52.0", "40.0%", "300", "30"],
      ["제동기 + 손잡이 없음", "표본 부족", "—비교 불가", "100", "10"],
    ]);
    fireEvent.change(screen.getByRole("combobox", { name: "조합 기준" }), { target: { value: "" } });
    expect(bodyRows(/전체 파츠 조합별/)).toEqual([["보정기 + 틸티드", "50.0", "40.0%", "320", "32"]]);
    fireEvent.change(screen.getByRole("combobox", { name: "조합 기준" }), { target: { value: "Muzzle,Lower,Stock" } });
    expect(screen.getByText("조합별 표본이 아직 없습니다.")).toBeInTheDocument();
  });

  it("연사 무기가 아니거나 표본이 없으면 안내한다", () => {
    renderView("Mk12");
    expect(screen.getByText(/Mk12의 첫 1초 피해 표본이 없습니다/)).toBeInTheDocument();
    cleanup();
    render(createElement(PartBurst, { reports: [], weaponName: "M416", patchVersion: "44.2", partLabel: (id: string) => id }));
    expect(screen.getByRole("status")).toHaveTextContent("이 패치의 첫 1초 피해 표본이 아직 없습니다.");
  });
});
