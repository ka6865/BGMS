// 하이트맵 이미지는 지도 타일과 같이 북쪽이 0행(상단)이다.
// Leaflet CRS.Simple 좌표는 lat 8192가 북쪽이므로 행 방향이 반대다.
const MAP_COORDINATE_MAX = 8192;

/** 저장된 텔레메트리 좌표(8km 맵에서 1칸 = 1m)에 곱하면 하이트맵 칸이 된다. 맵 한 변 8160m를 8192칸에 담는다. */
export const TELEMETRY_TO_HEIGHTMAP = 8192 / 8160;

/** 맵 하이트맵 경로. 건물을 뺀 지형만 담은 8비트 흑백 무손실 PNG다. */
export const heightmapUrl = (mapId: string): string => `/assets/map/${mapId}_HeightMap.png`;

/** 하이트맵 화소값(R)을 해발 높이(m)로 바꾼다. 128이 0m이고 한 단계가 2m다. */
export const heightmapElevationMeters = (value: number): number => (value - 128) * 2;

/**
 * 하이트맵 대비 지도 이미지의 배율. 하이트맵은 맵 한 변 8160m를 8192칸에 담는다.
 * 에란겔 이미지만 1칸 = 1m로 그려져 하이트맵보다 작고, 나머지 맵은 하이트맵과 겹친다.
 */
export const mapImageScale = (mapId: string): number => (mapId === "Erangel" ? 8160 / 8192 : 1);

const clampIndex = (value: number, size: number): number =>
  Math.max(0, Math.min(size - 1, value));

/** Leaflet 좌표(lat 8192 = 북쪽)를 하이트맵 픽셀 위치로 변환한다. imageScale은 mapImageScale 값이다. */
export function leafletToHeightmapPixel(
  lat: number,
  lng: number,
  width: number,
  height: number,
  imageScale: number,
): { x: number; y: number } {
  return {
    x: clampIndex(Math.round((lng / imageScale / MAP_COORDINATE_MAX) * width), width),
    y: clampIndex(Math.round(((MAP_COORDINATE_MAX - lat) / imageScale / MAP_COORDINATE_MAX) * height), height),
  };
}

/** Three.js 월드 좌표(-Z = 북쪽)를 하이트맵 픽셀 위치로 변환한다. */
export function threeToHeightmapPixel(
  threeX: number,
  threeZ: number,
  mapSize: number,
  width: number,
  height: number,
): { x: number; y: number } {
  return {
    x: clampIndex(Math.round(((threeX + mapSize / 2) / mapSize) * width), width),
    y: clampIndex(Math.round(((threeZ + mapSize / 2) / mapSize) * height), height),
  };
}

export function packHeightRows(data: Uint8ClampedArray, pixels: Uint8Array, valid: Uint8Array, offset: number) {
  for (let i = 0; i < data.length; i += 4, offset++) {
    pixels[offset] = data[i];
    if (data[i + 3]) valid[offset >> 3] |= 1 << (offset & 7);
  }
}

export function readHeight(data: { pixels: Uint8Array; valid: Uint8Array }, index: number) {
  return data.valid[index >> 3] & (1 << (index & 7)) ? heightmapElevationMeters(data.pixels[index]) : null;
}
