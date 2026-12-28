import { describe, expect, it } from "vitest";
import { solveMortar } from "@/lib/mortar";

// 실제 거리(m)를 공용 지도 축척(8192m 계열) 거리로 되돌린다.
const onMap = (meters: number) => (meters * 8192) / 8160;

describe("박격포 조준 거리", () => {
  it("같은 높이면 수평 거리를 그대로 쓰고 맵 실제 크기로 보정한다", () => {
    expect(solveMortar(onMap(300), 0)).toEqual({ horizontalDistance: 300, distance3D: 300, setting: 300 });
    expect(solveMortar(700, 0).horizontalDistance).toBe(697);
  });

  it.each([
    [150, 30, 153], [300, 30, 307], [500, 30, 513], [650, 30, 674],
    [150, -30, 147], [300, -60, 288], [650, -60, 616],
  ])("수평 %dm, 고저차 %dm이면 %dm로 조준한다", (distance, deltaH, setting) => {
    expect(solveMortar(onMap(distance), deltaH).setting).toBe(setting);
  });

  it("구한 조준 거리로 쏜 고각 포물선이 목표 높이를 지난다", () => {
    for (let distance = 150; distance <= 600; distance += 50) {
      for (let deltaH = -60; deltaH <= 60; deltaH += 20) {
        const { setting } = solveMortar(onMap(distance), deltaH);
        expect(setting).not.toBeNull();
        const angle = (Math.PI - Math.asin(setting! / 700)) / 2;
        const a = 1 / (1400 * Math.cos(angle) ** 2);
        const landing = (Math.tan(angle) + Math.sqrt(Math.tan(angle) ** 2 - 4 * a * deltaH)) / (2 * a);
        // 조준 거리를 1m 단위로 반올림한 오차만 허용한다.
        expect(Math.abs(landing - distance)).toBeLessThan(0.7);
      }
    }
  });

  it("사거리를 벗어나면 조준 거리를 내지 않는다", () => {
    expect(solveMortar(onMap(700), 0).setting).toBe(700);
    expect(solveMortar(onMap(702), 0).setting).toBeNull();
    expect(solveMortar(onMap(120), 0).setting).toBeNull();
    expect(solveMortar(onMap(650), 60).setting).toBeNull();
    expect(solveMortar(0, 0).setting).toBeNull();
  });

  it("발사각이 45도보다 낮아야 닿는 내리막 목표는 도달 불가로 본다", () => {
    // 고저차 -52m에서 45도로 쏜 최대 도달 거리는 약 748.6m다.
    expect(solveMortar(onMap(748), -52).setting).toBe(700);
    expect(solveMortar(onMap(749), -52).setting).toBeNull();
    expect(solveMortar(onMap(750), -52).setting).toBeNull();
  });
});
