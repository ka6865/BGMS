import { expect, it } from "vitest";
import { shouldMarkPlayerDeadFromHealth } from "@/lib/replay/replay3dHelpers";

it("기절 중 0과 소생 전 마지막 0은 사망이 아니다", () => {
  const knock = { groggy: [157687], ends: [213374] };
  for (const time of [167391, 213374, 217371, 170000]) {
    expect(shouldMarkPlayerDeadFromHealth([], [], time, 0, 167391, knock)).toBe(false);
  }
  expect(shouldMarkPlayerDeadFromHealth([], [], 220000, 0, 220000, knock)).toBe(true);
});

import { buildReplayTracks, samplePosition } from "@/lib/replay/replayInterpolation";
it("사망 뒤 위치는 버리고 첫 복귀 좌표로 선을 잇지 않는다", () => {
  const position = (relativeTimeMs: number, x: number) => ({ type: "position", relativeTimeMs, name: "P", x, y: 2 });
  const track = buildReplayTracks([position(0, 1), { type: "kill", victim: "P", victimX: 5, victimY: 6, relativeTimeMs: 10 },
    position(12, 999), { type: "create", name: "P", relativeTimeMs: 20 }, position(30, 900)]).get("p");
  expect(samplePosition(track, 25)?.x).toBe(5);
  expect(track?.at(-1)?.lifeStart).toBe(30);
});
