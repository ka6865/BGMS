// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
vi.mock("react-leaflet", () => ({ Circle: "circle" }));
import { ZoneRenderer } from "@/components/map/telemetry/ZoneRenderer";

const circle = (mapName: string) => {
  const zone = { relativeTimeMs: 0, blueX: 0, blueY: 0, blueRadius: 100, whiteX: 4080, whiteY: 2040, whiteRadius: 816 };
  const element = ZoneRenderer({ telemetryData: { sampledZones: [zone], currentTimeMs: 0, mapName } }) as any;
  return element.props.children.props;
};

it("안전구역은 중심과 반지름에 같은 지도 이미지 배율을 쓴다", () => {
  const miramar = circle("Miramar");
  expect(miramar.center[1]).toBeCloseTo(4096, 6);
  expect(miramar.radius).toBeCloseTo(819.2, 6);
  expect(circle("Erangel")).toMatchObject({ center: [8192 - 2040, 4080], radius: 816 });
});
