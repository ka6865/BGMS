import { describe, expect, it } from "vitest";
import { buildLandingStats, type LandingEvent } from "@/lib/hotdrop/landingStats";

const start = Date.parse("2026-07-15T00:00:00Z");
const matchStart = { _T: "LogMatchStart", _D: new Date(start).toISOString() };
const match = { gameMode: "squad-fpp", matchType: "official", mapName: "Baltic_Main" };

function landing(id: string, x: number, y: number, zone: string[] = [], seconds = 60): LandingEvent {
  return {
    _T: "LogParachuteLanding",
    _D: new Date(start + seconds * 1000).toISOString(),
    character: { accountId: id, location: { x: x * 100, y: y * 100 }, zone },
  };
}

function player(id: string, timeSurvived = 240, deathType = "byplayer", winPlace = 7) {
  return { id, attributes: { stats: { playerId: id, timeSurvived, deathType, winPlace } } };
}

describe("핫드랍 착지 추출", () => {
  it("좌표와 다른 첫 zone을 우선하고 재투입 착지와 봇을 제외한다", () => {
    const rows = buildLandingStats([
      matchStart,
      landing("account.a", 3636, 4069, [" School ", "Pochinki"]),
      landing("account.a", 100, 100, ["Georgopol"], 480),
      landing("ai.bot", 100, 100, ["Wiped"]),
    ], match, [{
      attributes: { stats: { rank: 1 } },
      relationships: { participants: { data: [{ id: "account.a" }] } },
    }], [player("account.a"), player("ai.bot")], "kakao");

    expect(rows).toEqual([{
      platform: "kakao", map_name: "erangel", match_type: "official", team_size: 4, perspective: "fpp", poi: "school",
      landings: 1, early_deaths: 1, survival_s_sum: 240, team_place_sum: 1, team_wins: 1, px_sum: 3636, py_sum: 4069,
    }]);
  });

  it("zone이 없으면 반경 안만 지역으로 분류하고 팀 순위와 생존 시간을 누적한다", () => {
    const rows = buildLandingStats([
      matchStart,
      landing("account.a", 3636, 4069),
      landing("account.b", 3637, 4069),
      landing("account.c", 3636 + 172 + 50, 4069),
    ], match, [], [
      player("account.a", 240.001, "byplayer", 7),
      player("account.b", 200, "alive", 1),
      player("account.c", 239.5, "byplayer", 2),
    ], "steam");

    expect(rows).toMatchObject([
      { poi: "pochinki", landings: 2, early_deaths: 0, survival_s_sum: 440, team_place_sum: 8, team_wins: 1 },
      { poi: "open", landings: 1, early_deaths: 1, survival_s_sum: 240, team_place_sum: 2, team_wins: 0 },
    ]);
  });

  it.each([
    ["Savage_Main", "sanhok", "bootcamp", 1950, 1946],
    ["DihorOtok_Main", "vikendi", "trainstation", 4974, 3982],
    ["Kiki_Main", "deston", "lodge", 3835, 4622],
  ])("%s의 zone 없는 착지에 좌표 판정을 적용한다", (mapName, mapSlug, poi, x, y) => {
    const rows = buildLandingStats([
      matchStart,
      landing("account.a", x, y),
      landing("account.b", 10, 10),
      landing("account.c", x, y, ["OtherZone"]),
    ], { ...match, mapName }, [], [player("account.a"), player("account.b"), player("account.c")], "steam");

    expect(rows).toMatchObject([
      { map_name: mapSlug, poi },
      { map_name: mapSlug, poi: "open" },
      { map_name: mapSlug, poi: "otherzone" },
    ]);
  });

  it.each([
    ["solo", 1, "tpp"], ["solo-fpp", 1, "fpp"], ["duo", 2, "tpp"], ["duo-fpp", 2, "fpp"],
    ["squad", 4, "tpp"], ["squad-fpp", 4, "fpp"],
  ])("%s 모드를 팀 크기 %s, 시점 %s로 변환한다", (gameMode, team_size, perspective) => {
    const rows = buildLandingStats([matchStart, landing("account.a", 100, 100)], {
      ...match, gameMode, matchType: "competitive",
    }, [], [player("account.a")], "steam");
    expect(rows).toMatchObject([{ team_size, perspective, match_type: "competitive", poi: "open" }]);
  });

  it.each([
    { gameMode: "tdm" }, { gameMode: "squad-tpp" }, { gameMode: "squad-fpp-war" }, { matchType: "custom" },
    { matchType: "event" }, { matchType: "arcade" }, { matchType: "ranked" }, { matchType: undefined },
    { isCustomMatch: true }, { mapName: "Unknown_Main" },
  ])("비표준 경기 %j의 착지는 제외한다", (overrides) => {
    expect(buildLandingStats([matchStart, landing("account.a", 100, 100)], {
      ...match, ...overrides,
    }, [], [player("account.a")], "steam")).toEqual([]);
  });

  it("경기 시작 로그가 사용자 지정 경기로 표시하면 제외한다", () => {
    expect(buildLandingStats([
      { ...matchStart, isCustomGame: true }, landing("account.a", 100, 100),
    ], match, [], [player("account.a")], "steam")).toEqual([]);
  });

  it.each([
    ["Chimera_Main", "paramo", 3072], ["Summerland_Main", "karakin", 2048], ["Heaven_Main", "haven", 1024],
    ["Savage_Main", "sanhok", 4096],
  ])("%s를 %s로 변환하고 지도 크기 %sm를 적용한다", (mapName, mapSlug, size) => {
    const rows = buildLandingStats([
      matchStart, landing("account.a", size, size), landing("account.b", size + 1, size),
    ], { ...match, mapName }, [], [player("account.a"), player("account.b")], "steam");
    expect(rows).toMatchObject([{ map_name: mapSlug, landings: 1, px_sum: size, py_sum: size }]);
  });
});
