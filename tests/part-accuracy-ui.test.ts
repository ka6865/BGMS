// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PartAccuracy from "@/components/meta/PartAccuracy";
import { comboAccuracyRows, partAccuracyRows, weaponAccuracy, type RankerPartAccuracyReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";

afterEach(cleanup);
const comp = "Item_Attach_Weapon_Muzzle_Compensator_C";
const brake = "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C";
const flash = "Item_Attach_Weapon_Muzzle_FlashHider_C";
const suppressor = "Item_Attach_Weapon_Muzzle_Suppressor_C";
const tilted = "Item_Attach_Weapon_Lower_TiltedGrip_C";
const vertical = "Item_Attach_Weapon_Lower_Foregrip_C";
const stock = "Item_Attach_Weapon_Stock_AR_Composite_C";
const report: RankerPartAccuracyReport = { weapon_name: "M416", matches: 12, shots: 4500, hits: 600, parts: [
  { slot: "Muzzle", part: null, shots: 1200, hits: 120, players: 8 },
  { slot: "Muzzle", part: comp, shots: 2000, hits: 260, players: 20 },
  { slot: "Muzzle", part: brake, shots: 1000, hits: 130, players: 9 },
  { slot: "Muzzle", part: flash, shots: 299, hits: 90, players: 9 },
  { slot: "Muzzle", part: suppressor, shots: 1, hits: 0, players: 1 },
  { slot: "Lower", part: null, shots: 4500, hits: 600, players: 30 },
], combinations: [
  { basis: "Muzzle,Lower", parts: [comp, tilted], shots: 1800, hits: 300, players: 12 },
  { basis: "Muzzle,Lower", parts: [comp, vertical], shots: 500, hits: 20, players: 5 },
  { basis: "Muzzle,Lower", parts: [brake, tilted], shots: 1000, hits: 130, players: 9 },
  { basis: "Muzzle,Lower", parts: [brake, null], shots: 400, hits: 50, players: 4 },
  { basis: "Muzzle,Lower", parts: [null, null], shots: 1100, hits: 110, players: 8 },
  { basis: "", parts: [tilted, comp], shots: 1500, hits: 240, players: 10 },
  { basis: "", parts: [stock, tilted, comp], shots: 300, hits: 60, players: 5 },
  { basis: "", parts: [], shots: 1100, hits: 110, players: 8 },
] };
const labels: Record<string, string> = { [comp]: "보정기", [brake]: "제동기", [flash]: "소염기", [suppressor]: "소음기", [tilted]: "틸티드", [vertical]: "수직 손잡이", [stock]: "전술 개머리판" };
const renderView = (value: RankerPartAccuracyReport | undefined) =>
  render(createElement(PartAccuracy, { report: value, weaponName: "M416", patchVersion: "44.2", partLabel: (id: string) => labels[id] ?? id }));

describe("명중률 계산", () => {
  it("무기 평균 대비 차이를 내고, 표본이 부족하면 명중률과 차이를 비운다", () => {
    expect(weaponAccuracy(report)).toBe(13.3);
    expect(weaponAccuracy(undefined)).toBeNull();
    const rows = partAccuracyRows(report, "Muzzle");
    expect(rows.find((row) => row.parts[0] === comp)).toMatchObject({ rate: 13, diff: -0.3 });
    expect(rows.find((row) => row.parts[0] === null)).toMatchObject({ rate: 10, diff: -3.3 });
    expect(rows.find((row) => row.parts[0] === flash)).toMatchObject({ rate: null, diff: null });
  });

  it("수집 단계에서 묶인 기준별 조합만 고르고, 선수·경기 5건 미만은 표본 부족이다", () => {
    const rows = comboAccuracyRows(report, "Muzzle,Lower");
    expect(rows.map((row) => [row.parts, row.shots, row.players, row.rate])).toEqual([
      [[comp, tilted], 1800, 12, 16.7], [[comp, vertical], 500, 5, 4], [[brake, tilted], 1000, 9, 13],
      [[brake, null], 400, 4, null], [[null, null], 1100, 8, 10],
    ]);
    expect(comboAccuracyRows(report, "")).toHaveLength(3);
    expect(comboAccuracyRows(report, "Muzzle,Lower,Stock")).toEqual([]);
    expect(comboAccuracyRows({ ...report, combinations: undefined }, "Muzzle,Lower")).toEqual([]);
  });
});

describe("명중률 UI", () => {
  const rowNames = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getByRole("rowheader").textContent);

  it("파츠별로 정의·평균을 보이고 정렬과 표본 부족을 표시한다", () => {
    renderView(report);
    expect(screen.getByText(/적 플레이어에게 피해를 준 탄/)).toHaveTextContent("이미 기절한 적 명중은 빼며");
    expect(screen.getByText(/선수·경기 5건 미만은 표본 부족/)).toBeVisible();
    expect(within(screen.getByRole("row", { name: /^보정기/ })).getByText("20")).toBeVisible();
    expect(screen.getByText(/경기 12 · 발사 4,500발 · 전체 명중률/)).toHaveTextContent("13.3%");
    expect(rowNames()).toEqual(["보정기", "미장착", "제동기", "소염기", "소음기"]);
    expect(within(screen.getByRole("row", { name: /소염기/ })).getByText("표본 부족")).toBeVisible();
    expect(within(screen.getByRole("row", { name: /^보정기/ })).getByText("−0.3%p")).toBeVisible();
    fireEvent.change(screen.getByLabelText("정렬"), { target: { value: "rate" } });
    expect(rowNames()).toEqual(["보정기", "제동기", "미장착", "소염기", "소음기"]);
    fireEvent.change(screen.getByLabelText("슬롯"), { target: { value: "Stock" } });
    expect(screen.getByText("이 슬롯의 사격 표본이 없습니다.")).toBeVisible();
  });

  it("조합별로 바꿔 총구+손잡이 조합을 비교하고 기준을 바꾸면 선택을 비운다", () => {
    renderView(report);
    fireEvent.click(screen.getByRole("button", { name: "조합별" }));
    expect(rowNames()).toEqual(["보정기 + 틸티드", "총구 없음 + 손잡이 없음", "제동기 + 틸티드", "보정기 + 수직 손잡이", "제동기 + 손잡이 없음"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "보정기 + 틸티드 비교 선택" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "제동기 + 틸티드 비교 선택" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "보정기 + 수직 손잡이 비교 선택" }));
    expect(screen.getByRole("checkbox", { name: "총구 없음 + 손잡이 없음 비교 선택 (최대 3개)" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "제동기 + 손잡이 없음 비교 선택 (표본 부족)" })).toBeDisabled();
    const compare = screen.getByRole("region", { name: /명중률 비교/ });
    expect(compare).toHaveTextContent("16.7%");
    expect(compare.querySelector('[style*="width: 100%"]')).not.toBeNull();
    fireEvent.click(within(compare).getByRole("button", { name: "제동기 + 틸티드 비교에서 빼기" }));
    expect(screen.getByRole("checkbox", { name: "제동기 + 틸티드 비교 선택" })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText("조합 기준"), { target: { value: "" } });
    expect(rowNames()).toContain("보정기 + 틸티드 + 전술 개머리판");
    expect(rowNames()).toContain("파츠 없음");
    expect(screen.getByText(/2~3개 선택하면/)).toBeVisible();
  });

  it("최대 3개 선택 중 같은 값이면 동점을 알리고, 무기 표본이 없으면 빈 상태를 안내한다", () => {
    renderView({ ...report, parts: report.parts.map((part) => part.part === brake ? { ...part, hits: 260, shots: 2000, players: 20 } : part) });
    fireEvent.click(screen.getByRole("checkbox", { name: "보정기 비교 선택" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "제동기 비교 선택" }));
    expect(screen.getByRole("region", { name: /명중률 비교/ })).toHaveTextContent("선택한 항목의 명중률이 같습니다.");
    cleanup();
    renderView(undefined);
    expect(screen.getByText("M416의 명중률 표본이 아직 없습니다.")).toBeVisible();
  });
});
