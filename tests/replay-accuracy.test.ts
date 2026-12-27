import { expect, it } from "vitest";
import { shouldMarkPlayerDeadFromHealth } from "@/lib/replay/replay3dHelpers";

it("기절 중 0과 소생 전 마지막 0은 사망이 아니다", () => {
  const knock = { groggy: [157687], ends: [213374] };
  for (const time of [167391, 213374, 217371, 170000]) {
    expect(shouldMarkPlayerDeadFromHealth([], [], time, 0, 167391, knock)).toBe(false);
  }
  expect(shouldMarkPlayerDeadFromHealth([], [], 220000, 0, 220000, knock)).toBe(true);
});
