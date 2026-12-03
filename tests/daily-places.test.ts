import { dailyNearbyPlace, dailyPlaceIdAt, dailyPlaceLabel } from "@/lib/learn/dailyPlaces";

describe("dailyPlaceLabel", () => {
  it("translates telemetry zone ids and keeps the first of overlapping zones", () => {
    expect(dailyPlaceLabel("sosnovkamilitarybase")).toBe("소스노브카 군사기지");
    expect(dailyPlaceLabel("truckstop, GDTruckStop")).toBe("트럭 휴게소");
    expect(dailyPlaceLabel("게오르고폴")).toBe("게오르고폴");
    expect(dailyPlaceLabel("unknownzone")).toBe("unknownzone");
    expect(dailyPlaceLabel(" ")).toBeNull();
    expect(dailyPlaceLabel(null)).toBeNull();
  });
});

describe("dailyNearbyPlace", () => {
  it("names a point inside, near, or away from a recorded area", () => {
    expect(dailyNearbyPlace("에란겔", { x: 3636, y: 4069 })).toBe("포친키");
    expect(dailyNearbyPlace("에란겔", { x: 3636 + 172 + 300, y: 4069 })).toBe("포친키 인근");
    expect(dailyNearbyPlace("에란겔", { x: 100, y: 7900 })).toBeNull();
    expect(dailyNearbyPlace("헤이븐", { x: 300, y: 300 })).toBeNull();
    expect(dailyNearbyPlace("에란겔", null)).toBeNull();
  });

  it.each([
    ["사녹", "Bootcamp", 1950, 1946, "부트캠프"],
    ["비켄디", "TrainStation", 4974, 3982, "기차역"],
    ["데스턴", "Lodge", 3835, 4622, "별장"],
    ["비켄디", "lumberyard", 2654, 4388, "lumberyard"],
  ])("%s의 좌표와 zone에서 %s를 표시한다", (mapName, zone, x, y, label) => {
    expect(dailyNearbyPlace(mapName, { x, y })).toBe(label);
    expect(dailyPlaceIdAt(mapName, { x, y })).toBe(zone.toLowerCase());
    expect(dailyPlaceLabel(zone)).toBe(label);
  });

  it("사녹의 지역 반경을 벗어나면 해설에만 인근 이름을 붙인다", () => {
    const point = { x: 1950, y: 1946 - 200 };
    expect(dailyNearbyPlace("사녹", point)).toBe("부트캠프 인근");
    expect(dailyPlaceIdAt("사녹", point)).toBeNull();
  });
});
