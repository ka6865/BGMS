import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { derivePlaceCenters } from "../scripts/derive_place_centers";

it("단일 zone 위치만 반영하고 중앙값, 90% 거리, 1km 상한을 적용한다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bgms-place-centers-"));
  const path = join(dir, "telemetry.json");
  const position = (x: number, zone = [" Bootcamp "]) => ({
    _T: "LogPlayerPosition", character: { zone, location: { x: x * 100, y: 100_000 } },
  });
  try {
    await writeFile(path, JSON.stringify([
      { _T: "LogMatchDefinition", MatchId: "match.test.steam.example" },
      { _T: "LogMatchStart", mapName: "Savage_Main" },
      ...[1000, 1010, 1020, 1030, 1040, 1060, 1070, 1080, 1090, 1400].map((x) => position(x)),
      position(3300, ["Bootcamp", "Banana_01"]),
      position(3300, []),
      position(5000),
      { ...position(3300), _T: "LogParachuteLanding" },
      position(1000, ["wide"]),
      position(4000, ["wide"]),
    ]));

    expect(await derivePlaceCenters([path, path])).toEqual({
      사녹: {
        matches: 1,
        places: { bootcamp: { center: [1050, 1000, 50], positions: 10, matches: 1 } },
        excluded: { wide: { center: [2500, 1000, 1500], positions: 2, matches: 1 } },
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
