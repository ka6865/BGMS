import { afterEach, beforeEach, expect, it, vi } from "vitest";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pubg-analysis/r2Service", () => ({ downloadFromR2: download }));

afterEach(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("PUBG_HOLD_SPOTS_PUBLIC_VERSION", undefined);
  download.mockReset();
});

async function fetchSpots() {
  const { GET } = await import("@/app/api/pubg/hold-spots/route");
  return GET(new Request("http://localhost/api/pubg/hold-spots?map=erangel"));
}

const snapshot = (version: number) => JSON.stringify({
  version, generatedAt: "2026-12-29T00:00:00Z",
  cohorts: { "Erangel|official|4": { matches: 20, from: "2026-12-01", to: "2026-12-28", cellMeters: 256, minMatches: 10, spots: [] } },
});

it("keeps using only v2 without a manual version change", async () => {
  download.mockResolvedValueOnce(snapshot(2));
  expect(await (await fetchSpots()).json()).toMatchObject({ snapshot: { matches: 20 } });
  expect(download.mock.calls).toEqual([["hold-spots/v2/public.json"]]);
});

it("never merges previous snapshots into v3", async () => {
  vi.stubEnv("PUBG_HOLD_SPOTS_PUBLIC_VERSION", "3");
  download.mockResolvedValueOnce(snapshot(3));
  expect(await (await fetchSpots()).json()).toMatchObject({ mode: "official" });
  expect(download.mock.calls).toEqual([["hold-spots/v3/public.json"]]);
});

it("rejects v2 data under a v3 key", async () => {
  vi.stubEnv("PUBG_HOLD_SPOTS_PUBLIC_VERSION", "3");
  download.mockResolvedValueOnce(snapshot(2));
  expect((await fetchSpots()).status).toBe(503);
  expect(download.mock.calls).toEqual([["hold-spots/v3/public.json"]]);
});
