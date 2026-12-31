import { telemetryImageScale } from "../utils/coordinate";

/** 박격포 최대 사거리(발사각 45도)와 최소 사거리(약 85도). */
const MAX_RANGE_M = 700;
const MIN_RANGE_M = 121;

/**
 * 공용 축척으로 잰 지도 거리를 실제 거리(m)로 바꾼다.
 */
export const trueMapDistance = (mapDistance: number, mapId: string): number =>
  mapDistance / telemetryImageScale(mapId);

export type MortarSolution = {
  horizontalDistance: number;
  distance3D: number;
  /** 게임에서 맞출 조준 거리(m). 사거리를 벗어나면 null이다. */
  setting: number | null;
};

/**
 * 고각 포물선으로 조준 거리를 구한다.
 * @param distance 실제 수평 거리(m)
 * @param deltaH 목표 높이 - 발사 위치 높이(m)
 */
export function solveMortar(distance: number, deltaH: number): MortarSolution {
  const result = {
    horizontalDistance: Math.round(distance),
    distance3D: Math.round(Math.hypot(distance, deltaH)),
  };
  const discriminant = MAX_RANGE_M ** 2 - 2 * MAX_RANGE_M * deltaH - distance ** 2;
  if (distance <= 0 || discriminant < 0) return { ...result, setting: null };

  const tangent = (MAX_RANGE_M + Math.sqrt(discriminant)) / distance;
  const setting = Math.round((2 * MAX_RANGE_M * tangent) / (1 + tangent ** 2));
  // 발사각은 45도 이상만 가능하다. 최대 사거리 쪽은 이 조건이 함께 막는다.
  return { ...result, setting: tangent >= 1 && setting >= MIN_RANGE_M ? setting : null };
}
