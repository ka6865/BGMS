import { describe, expect, it } from "vitest";
import { solveMortar, trueMapDistance } from "@/lib/mortar";

describe("박격포 조준 거리", () => {
  it("같은 높이면 수평 거리를 그대로 쓴다", () => {
    expect(solveMortar(300, 0)).toEqual({ horizontalDistance: 300, distance3D: 300, setting: 300 });
  });

  it.each([
    [150, 30, 153], [300, 30, 307], [500, 30, 513], [650, 30, 674],
    [150, -30, 147], [300, -60, 288], [650, -60, 616],
  ])("수평 %dm, 고저차 %dm이면 %dm로 조준한다", (distance, deltaH, setting) => {
    expect(solveMortar(distance, deltaH).setting).toBe(setting);
  });

  it("구한 조준 거리로 쏜 고각 포물선이 목표 높이를 지난다", () => {
    for (let distance = 150; distance <= 600; distance += 50) {
      for (let deltaH = -60; deltaH <= 60; deltaH += 20) {
        const { setting } = solveMortar(distance, deltaH);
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
    expect(solveMortar(700, 0).setting).toBe(700);
    expect(solveMortar(702, 0).setting).toBeNull();
    expect(solveMortar(120, 0).setting).toBeNull();
    expect(solveMortar(650, 60).setting).toBeNull();
    expect(solveMortar(0, 0).setting).toBeNull();
  });

  it("발사각이 45도보다 낮아야 닿는 내리막 목표는 도달 불가로 본다", () => {
    // 고저차 -52m에서 45도로 쏜 최대 도달 거리는 약 748.6m다.
    expect(solveMortar(748, -52).setting).toBe(700);
    expect(solveMortar(749, -52).setting).toBeNull();
    expect(solveMortar(750, -52).setting).toBeNull();
  });
});

describe("지도 거리의 실제 크기 보정", () => {
  it("에란겔 이미지는 1칸이 1m라 그대로 쓴다", () => {
    expect(trueMapDistance(700, "Erangel")).toBeCloseTo(700, 6);
  });

  it.each(["Miramar", "Taego", "Rondo", "Vikendi", "Deston"])("%s 이미지는 8192칸이 8160m다", (mapId) => {
    expect(trueMapDistance(8192, mapId)).toBeCloseTo(8160, 6);
  });
});
