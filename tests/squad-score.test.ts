import { describe, expect, it } from "vitest";
import type { MatchFight, MatchFightDown } from "@/lib/pubg-analysis/matchReport";
import { computeSquadPerformance, squadGradeOf, squadPlacePoints, type SquadScoreMatch } from "@/lib/pubg-analysis/squadScore";

const fight = (enemyDowns: number, teamDowns: number, extra: Partial<MatchFight> = {}): MatchFight => ({
  startMs: 0, endMs: 1, opponentTeamIds: [2], opponents: ["Enemy"], dealt: 0, taken: 0, enemyDowns, teamDowns, openedBy: "us", outcome: "traded", ...extra,
});
const match = (winPlace: number, fights: MatchFight[], extra: Record<string, unknown> = {}, totalTeams = 16): SquadScoreMatch =>
  ({ winPlace, totalTeams, matchReport: { fights, bots: ["BotA"], ...extra } });
const repeat = (count: number, item: SquadScoreMatch) => Array.from({ length: count }, () => item);
const down = (side: "us" | "them", isBot?: true): MatchFightDown => ({ timeMs: 0, side, fate: null, ...(isBot ? { isBot } : {}) });

describe("squadPlacePoints", () => {
  it("16팀 기준으로 환산하고 구간 사이는 직선으로 잇는다", () => {
    expect([1, 2.5, 4.5, 8, 13, 16].map((place) => squadPlacePoints(place, 16))).toEqual([100, 80, 60, 35, 15, 0]);
    expect(squadPlacePoints(9, 32)).toBe(squadPlacePoints(4.5, 16));
    // 팀이 많아도 우승은 100점이고, 2등은 우승보다 낮다.
    expect(squadPlacePoints(1, 30)).toBe(100);
    expect(squadPlacePoints(2, 16)).toBeLessThan(100);
    expect(squadPlacePoints(16, 16)).toBe(0);
  });
});

describe("computeSquadPerformance", () => {
  it("교전 손익과 순위를 반반으로 더하고 적은 경기는 보통 점수로 당긴다", () => {
    // 손익 (12+4)/(12+4+8) = 66.7% → 90.5점, 순위 1·4위 평균 (100+65)/2 = 82.5점, 원점수 86.5 → (86.5*4+112)/6 = 76
    const result = computeSquadPerformance([...repeat(2, match(1, [fight(3, 1)])), ...repeat(2, match(4, [fight(3, 1)]))]);
    expect(result.scores).toEqual({ fightBalance: 90, placement: 83 });
    expect(result.performance).toMatchObject({ matchCount: 4, grade: "A", score: 76, provisional: true, enemyDowns: 12, teamDowns: 4, avgPlace: 2.5, wins: 2, firstDowns: null });
  });

  it("3경기 미만이거나 기록이 빠진 경기뿐이면 등급을 내지 않는다", () => {
    const empty = { performance: null, scores: { fightBalance: null, placement: null } };
    expect(computeSquadPerformance(repeat(2, match(1, [fight(3, 0)])))).toEqual(empty);
    expect(computeSquadPerformance([...repeat(2, match(1, [])), { winPlace: 1, totalTeams: 16, matchReport: null }, match(0, []), { ...match(1, []), totalTeams: undefined }])).toEqual(empty);
  });

  it("5경기까지만 임시이고, 숨어서 한 명만 눕힌 팀은 손익 만점을 받지 못한다", () => {
    expect(computeSquadPerformance(repeat(5, match(5, [fight(2, 2)]))).performance?.provisional).toBe(true);
    expect(computeSquadPerformance(repeat(6, match(5, [fight(2, 2)]))).performance?.provisional).toBe(false);
    expect(computeSquadPerformance([match(5, [fight(1, 0)]), match(5, []), match(5, [])]).scores.fightBalance).toBeLessThan(70);
  });

  it("봇만 상대한 교전은 빼고, 버전 5부터는 잘리지 않은 합계를 쓴다", () => {
    const bots = fight(4, 0, { opponents: ["bota"] });
    expect(computeSquadPerformance(repeat(3, match(5, [bots, fight(1, 2)]))).performance).toMatchObject({ enemyDowns: 3, teamDowns: 6 });
    expect(computeSquadPerformance(repeat(3, match(5, [fight(1, 2)], { fightTotals: { enemyDowns: 5, teamDowns: 4 } }))).performance).toMatchObject({ enemyDowns: 15, teamDowns: 12 });
  });

  it("먼저 쓰러진 쪽과 그 교전의 우세를 세고, 봇 기절과 동률은 우세로 보지 않는다", () => {
    const fights = [
      fight(2, 1, { downs: [down("us"), down("them"), down("them")] }),
      fight(2, 1, { downs: [down("them", true), down("us"), down("them")] }),
      fight(1, 0, { downs: [down("them")] }),
      fight(0, 0, { downs: [] }),
    ];
    const v5 = match(5, fights, { fightTotals: { enemyDowns: 4, teamDowns: 2 } });
    expect(computeSquadPerformance([v5, v5, match(5, [fight(1, 1)])]).performance?.firstDowns).toEqual({ matchCount: 2, us: 4, usAhead: 2, them: 2, themAhead: 2 });
  });

  it("등급 경계는 78·66·50·38점이다", () => {
    expect([78, 77, 66, 65, 50, 49, 38, 37, 0].map(squadGradeOf)).toEqual(["S", "A", "A", "B", "B", "C", "C", "D", "D"]);
  });
});
