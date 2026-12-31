import { expect, it } from "vitest";
import { trueMapDistance } from "@/lib/mortar";
import { metersPerUnit } from "@/lib/replay/replayCamera";
import { phasesInMeters, toCalibratedCoords } from "@/utils/coordinate";

it("작은 자기장과 원점 근처 좌표도 경기 단위로 한 번만 환산한다", () => {
  const phases = phasesInMeters([
    { phase: 0, x: 408000, y: 408000, radius: 582000 },
    { phase: 8, x: 8000, y: 250000, radius: 5000 },
  ]);
  expect(phases[1]).toEqual({ phase: 8, x: 80, y: 2500, radius: 50 });
  expect(phasesInMeters(phases)).toEqual(phases);
});

it.each(["Erangel", "Miramar", "Taego", "Deston", "Rondo", "Vikendi", "Sanhok"])(
  "%s에서 시뮬레이터와 리플레이가 같은 위치를 가리킨다", map => {
    const unit = metersPerUnit(map);
    const scale = trueMapDistance(unit, map);
    const [lat, lng] = toCalibratedCoords(1530 / unit, 1020 / unit, map);
    expect(lng).toBeCloseTo(1530 / scale);
    expect(lat).toBeCloseTo(8192 - 1020 / scale);
  },
);
