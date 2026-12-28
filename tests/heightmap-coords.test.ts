import { describe, expect, it } from "vitest";
import { mapImageScale, packHeightRows, readHeight, heightmapElevationMeters, heightmapUrl, leafletToHeightmapPixel, threeToHeightmapPixel } from "@/lib/heightmapCoords";

describe("heightmap coordinates", () => {
  it("maps Leaflet north (lat 8192) to the top image row", () => {
    expect(leafletToHeightmapPixel(8192, 0, 8192, 8192)).toEqual({ x: 0, y: 0 });
    expect(leafletToHeightmapPixel(0, 8192, 8192, 8192)).toEqual({ x: 8191, y: 8191 });
    expect(leafletToHeightmapPixel(6144, 2048, 4096, 4096)).toEqual({ x: 1024, y: 1024 });
  });

  it("maps Three.js world -Z (north) to the top image row", () => {
    expect(threeToHeightmapPixel(-50, -50, 100, 8192, 8192)).toEqual({ x: 0, y: 0 });
    expect(threeToHeightmapPixel(50, 50, 100, 8192, 8192)).toEqual({ x: 8191, y: 8191 });
    expect(threeToHeightmapPixel(-25, -25, 100, 4096, 4096)).toEqual({ x: 1024, y: 1024 });
  });

  it("reads the same pixel for the same map point in 2D and 3D", () => {
    // 3D 변환식(convertTo3D)은 게임 y=0(북쪽)을 threeZ=-50으로 둔다.
    const gameX = 1500;
    const gameY = 2000;
    const lat = 8192 - gameY;
    const threeX = (gameX / 8192) * 100 - 50;
    const threeZ = (gameY / 8192) * 100 - 50;

    expect(threeToHeightmapPixel(threeX, threeZ, 100, 8192, 8192)).toEqual(
      leafletToHeightmapPixel(lat, gameX, 8192, 8192),
    );
  });

  it("에란겔은 이미지가 작게 그려진 만큼 하이트맵 위치를 넓혀 읽는다", () => {
    const erangel = mapImageScale("Erangel");
    expect(leafletToHeightmapPixel(8192, 0, 8192, 8192, erangel)).toEqual({ x: 0, y: 0 });
    expect(leafletToHeightmapPixel(8192 - 4080, 4080, 8192, 8192, erangel)).toEqual({ x: 4096, y: 4096 });
    expect(leafletToHeightmapPixel(8192 - 2040, 6120, 8192, 8192, erangel)).toEqual({ x: 6144, y: 2048 });
    expect(leafletToHeightmapPixel(4096, 4096, 8192, 8192, mapImageScale("Miramar"))).toEqual({ x: 4096, y: 4096 });
  });

  it("clamps points outside the map to the image edge", () => {
    expect(leafletToHeightmapPixel(9000, -10, 100, 100)).toEqual({ x: 0, y: 0 });
    expect(threeToHeightmapPixel(80, 80, 100, 100, 100)).toEqual({ x: 99, y: 99 });
  });

  it("reads 2m elevation steps from the lossless heightmap PNG", () => {
    expect(heightmapUrl("Erangel")).toBe("/assets/map/Erangel_HeightMap.png");
    expect(heightmapElevationMeters(128)).toBe(0);
    expect(heightmapElevationMeters(178)).toBe(100);
    expect(heightmapElevationMeters(118)).toBe(-20);
  });
});

it("줄 경계를 지나도 0·255와 투명 픽셀을 구분한다", () => {
  const data = { pixels: new Uint8Array(10), valid: new Uint8Array(2) };
  packHeightRows(new Uint8ClampedArray([0,0,0,255,255,0,0,1,88,0,0,0]), data.pixels, data.valid, 7);
  expect([7,8,9].map(i => readHeight(data, i))).toEqual([heightmapElevationMeters(0), heightmapElevationMeters(255), null]);
});
