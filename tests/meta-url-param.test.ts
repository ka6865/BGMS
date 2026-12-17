// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { readUrlParam, useUrlParam, writeUrlParam } from "@/components/meta/useUrlParam";

afterEach(() => window.history.replaceState(null, "", "/"));

const tabs = ["weapons", "meta", "loadouts", "vehicles"] as const;

describe("도감·메타 주소 상태", () => {
  it("허용된 값은 읽고, 없거나 허용 밖이면 기본값", () => {
    expect(readUrlParam(new URLSearchParams("tab=loadouts"), "tab", "weapons", tabs)).toBe("loadouts");
    expect(readUrlParam(new URLSearchParams(""), "tab", "weapons", tabs)).toBe("weapons");
    expect(readUrlParam(new URLSearchParams("tab=admin"), "tab", "weapons", tabs)).toBe("weapons");
  });

  it("빈 문자열도 허용 목록에 있으면 그대로 읽는다", () => {
    expect(readUrlParam(new URLSearchParams("basis="), "basis", "Muzzle,Lower", ["Muzzle,Lower", ""])).toBe("");
  });

  it("다른 값은 보존하고 기본값으로 되돌리면 지운다", () => {
    expect(writeUrlParam("?tab=meta&patch=44.2", "weapon", "M416", "ALL")).toBe("?tab=meta&patch=44.2&weapon=M416");
    expect(writeUrlParam("?tab=meta&weapon=M416", "weapon", "ALL", "ALL")).toBe("?tab=meta");
    expect(writeUrlParam("?tab=meta", "tab", "weapons", "weapons")).toBe("");
  });

  it("한 화면에서 바꾼 값이 같은 키를 쓰는 다른 화면과 주소에 함께 반영된다", () => {
    window.history.replaceState(null, "", "/weapons?tab=loadouts");
    const accuracy = renderHook(() => useUrlParam("unit", "parts", ["parts", "combos"] as const));
    const burst = renderHook(() => useUrlParam("unit", "parts", ["parts", "combos"] as const));
    act(() => accuracy.result.current[1]("combos"));
    expect(burst.result.current[0]).toBe("combos");
    expect(window.location.search).toBe("?tab=loadouts&unit=combos");
  });
});
