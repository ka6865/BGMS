import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/pubg/hold-spots/route";
import { SUPPORTED_MAP_IDS } from "@/lib/map-ids";
import { MAP_IDS, MAP_SIZES } from "@/lib/pubg-analysis/constants";
import { downloadFromR2 } from "@/lib/pubg-analysis/r2Service";
import maps from "@/lib/hold-spots/maps.json";
import { mergeCohorts, readCohorts, selectSnapshot, toHoldSpotReplayUnits } from "@/lib/hold-spots/snapshot";

vi.mock("@/lib/pubg-analysis/r2Service", () => ({ downloadFromR2: vi.fn() }));

const data = {
  matches: 8, from: "2026-12-01", to: "2026-12-08", cellMeters: 256, minMatches: 3,
  spots: [{ x: 3968, y: 1920, matches: 4, holds: 5, survived: 4 }],
};

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("hold-spot map snapshots", () => {
  it("matches the seven actual map pages and their telemetry dimensions", () => {
    expect(Object.keys(maps)).toEqual([...SUPPORTED_MAP_IDS]);
    for (const map of SUPPORTED_MAP_IDS) {
      expect(maps[map].sizeCm).toBe(MAP_SIZES[map.toLowerCase()]);
      expect(maps[map].rawIds.every((id) => MAP_IDS[id] === map.toLowerCase())).toBe(true);
    }
    expect(toHoldSpotReplayUnits(3968, "Sanhok")).toBe(7936);
    expect(toHoldSpotReplayUnits(3968, "Erangel")).toBe(3968);
  });

  it("keeps cohorts separate and retains the previous usable data when a refresh is empty or older", () => {
    const thin = { ...data, to: "2026-12-09", spots: [] };
    const older = { ...data, to: "2026-12-07" };
    expect(selectSnapshot({ competitive: thin, official: data })?.mode).toBe("official");
    expect(selectSnapshot({ competitive: data, official: data })?.mode).toBe("competitive");
    expect(mergeCohorts({ competitive: data }, { competitive: thin, official: data }))
      .toEqual({ competitive: data, official: data });
    expect(mergeCohorts({ competitive: data }, { competitive: older })).toEqual({ competitive: data });
    expect(mergeCohorts({ competitive: data }, { competitive: { ...data, matches: 6 } })).toEqual({ competitive: data });
  });

  it("rejects coordinates and impossible counts and strips other archive fields", () => {
    expect(() => readCohorts({ official: { ...data, spots: [{ ...data.spots[0], x: 4096 }] } }, "Sanhok")).toThrow();
    expect(() => readCohorts({ official: { ...data, spots: [{ ...data.spots[0], survived: 6 }] } }, "Sanhok")).toThrow();
    expect(readCohorts({ competitive: { ...data, accountId: "private" }, matchId: "private" }, "Sanhok"))
      .toEqual({ competitive: data });
  });
});

describe("hold-spot map endpoint", () => {
  it("uses the requested supported map and returns only its selected public cohort", async () => {
    vi.stubEnv("CLOUDFLARE_R2_ENDPOINT", "fixture");
    vi.mocked(downloadFromR2).mockResolvedValue(JSON.stringify({ official: data }));
    const response = await GET(new Request("https://example.test/api/pubg/hold-spots?map=sanhok"));
    expect(downloadFromR2).toHaveBeenCalledWith("hold-spots/v1/sanhok.json");
    expect(await response.json()).toEqual({ mode: "official", snapshot: data });
  });

  it("preserves the local Erangel snapshot, reports empty maps, and rejects unknown map IDs", async () => {
    vi.stubEnv("CLOUDFLARE_R2_ENDPOINT", "");
    expect(await (await GET(new Request("https://example.test/api/pubg/hold-spots?map=erangel"))).json())
      .toMatchObject({ mode: "competitive", snapshot: { matches: 61 } });
    expect(await (await GET(new Request("https://example.test/api/pubg/hold-spots?map=rondo"))).json()).toBeNull();
    expect((await GET(new Request("https://example.test/api/pubg/hold-spots?map=unknown"))).status).toBe(400);
  });

  it("keeps usable Erangel markers during empty publications and storage failures", async () => {
    vi.stubEnv("CLOUDFLARE_R2_ENDPOINT", "fixture");
    vi.mocked(downloadFromR2).mockResolvedValueOnce(JSON.stringify({ competitive: { ...data, spots: [] } }));
    const request = new Request("https://example.test/api/pubg/hold-spots?map=erangel");
    expect(await (await GET(request)).json()).toMatchObject({ snapshot: { matches: 61 } });
    vi.mocked(downloadFromR2).mockRejectedValueOnce(new Error("archive failure"));
    expect((await GET(request)).headers.get("Cache-Control")).toBe("no-store");
  });

  it("distinguishes archive failures from a map with no sample", async () => {
    vi.stubEnv("CLOUDFLARE_R2_ENDPOINT", "fixture");
    vi.mocked(downloadFromR2).mockRejectedValue(new Error("archive failure"));
    expect((await GET(new Request("https://example.test/api/pubg/hold-spots?map=taego"))).status).toBe(503);
  });
});
