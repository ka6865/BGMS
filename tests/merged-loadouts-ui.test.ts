// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import MergedLoadouts from "@/components/meta/MergedLoadouts";
import { attachmentLabel } from "@/components/meta/WeaponLoadouts";
import { mergedLoadouts, type RankerPartAccuracyReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";

afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });
const id = (name: string) => `Item_Attach_Weapon_${name}_C`;
const combo = (shots: number, ...parts: string[]) => ({ basis: "", parts: parts.map(id), shots, hits: 0, players: 1 });
const report: RankerPartAccuracyReport = { weapon_name: "AUG", matches: 5, shots: 1000, parts: [], combinations: [
  combo(400, "Muzzle_Compensator", "Magazine_ExtendedQuickDraw", "Upper_DotSight_01"),
  combo(300, "Muzzle_AR_MuzzleBrake", "Magazine_Extended", "Upper_Scope3x"),
  combo(200, "Upper_DotSight_01", "Magazine_Extended", "Muzzle_Compensator"),
  combo(60, "Muzzle_Compensator", "Magazine_Extended", "Upper_DualOptic_4x1x"),
  combo(40, "Muzzle_Compensator", "Magazine_Extended", "Upper_Holosight"),
  { basis: "Muzzle,Lower", parts: [id("Muzzle_Compensator"), null], shots: 1000, hits: 0, players: 5 },
] };
const rows = () => within(screen.getByRole("list", { name: "AUG 많이 쓴 조합" })).getAllByRole("listitem").map(row => row.textContent);

it("탄창과 도트·홀로그램만 다른 조합을 합치고, 고르면 나눠 보여 준다", () => {
  render(createElement(MergedLoadouts, { report, weaponName: "AUG", partLabel: attachmentLabel }));
  expect(rows()).toEqual(["1보정기 · 도트·홀로그램64.0%", "2제동기 · 3배율 스코프30.0%", "3보정기 · 하이브리드 스코프6.0%"]);
  // 탄창을 합쳐도 파츠 요약에는 남고, 아무도 쓰지 않은 슬롯은 나오지 않는다.
  expect(screen.getAllByRole("term").map(term => term.textContent)).toEqual(["총구", "탄창", "조준기"]);

  fireEvent.click(within(screen.getByRole("group", { name: "도트·홀로그램" })).getByRole("button", { name: "나눠 보기" }));
  expect(rows()[0]).toBe("1보정기 · 레드 도트 사이트60.0%");
  expect(screen.getByText(/홀로그램 조준기 4.0%/, { selector: "p" })).toBeInTheDocument();

  fireEvent.click(within(screen.getByRole("group", { name: "탄창" })).getByRole("button", { name: "나눠 보기" }));
  expect(rows()).toHaveLength(5);
  expect(rows()[0]).toBe("1보정기 · 대용량 퀵드로우 탄창 · 레드 도트 사이트40.0%");
});

it("전체 조합 자료가 없으면 계산하지 않는다", () => {
  const options = { mergeMagazine: true, mergeDotSight: true };
  expect(mergedLoadouts(undefined, options)).toBeNull();
  expect(mergedLoadouts({ ...report, combinations: report.combinations?.filter(({ basis }) => basis) }, options)).toBeNull();
});
