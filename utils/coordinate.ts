import { TELEMETRY_TO_HEIGHTMAP } from "@/lib/heightmapCoords";

/**
 * 저장된 텔레메트리 좌표(8km 맵에서 1칸 = 1m)를 지도 이미지 칸으로 바꾸는 배율.
 * 맵 한 변은 8160m인데 이미지는 이를 8192칸에 그린다. 에란겔 이미지만 1칸 = 1m라 그대로 쓴다.
 * 맵 이름이 없으면 에란겔로 본다.
 */
export const telemetryImageScale = (mapName?: string): number =>
  !mapName || /baltic|erangel|에란겔/i.test(mapName) ? 1 : TELEMETRY_TO_HEIGHTMAP;

/** 텔레메트리 x, y 좌표를 지도 이미지에 맞춰 Leaflet 좌표계 [lat, lng]로 변환한다. 거리 계산에는 쓰지 않는다. */
export function toCalibratedCoords(x: number, y: number, mapName?: string): [number, number] {
  const scale = telemetryImageScale(mapName);
  return [8192 - y * scale, x * scale];
}
