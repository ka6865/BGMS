import { describe, expect, it } from "vitest";
import { buildSquadRecap, squadDamageTrend, type SquadRecapFacts } from "@/lib/pubg-analysis/squadRecap";
import type { SquadReview } from "@/lib/pubg-analysis/squadReview";
import type { SquadCauseScene } from "@/lib/pubg-analysis/squadCauseScenes";
import { extractSquadCauseScenes } from "@/lib/pubg-analysis/squadCauseScenes";
import { hasCompleteReviveLinks } from "@/lib/pubg-analysis/squadLinks";

type Member = SquadReview["members"][number];
type Link = SquadReview["links"][number];
const member = (name: string, extra: Partial<Member> = {}): Member => ({ name,
  repeats: { short: 0, empty: 0, measured: 10, longCount: 0, longDamage: 0 }, highlight: "", knocks: 0, assists: 0, kills: 0, damage: 0,
  revives: 0, played: 10, survived: 10, avgSurvival: 900, ...extra });
const link = (kind: Link["kind"], from: string, to: string, count: number, matches = 10): Link => ({ kind, from, to, count, matches });
const review = (extra: Partial<SquadReview> = {}): SquadReview => ({ members: [member("Alpha"), member("Beta")], clip: null, stories: [], links: [], runnerUp: null, ...extra });
const facts = (extra: Partial<SquadRecapFacts> = {}): SquadRecapFacts => ({ damageTrend: [], revivesComplete: false, ...extra });
const recap = (extra: Parameters<typeof buildSquadRecap>[0] | object, style: "spicy" | "mild" = "spicy", roasts?: { name: string; title: string; stat: string }[]) =>
  buildSquadRecap({ teamMode: "squad", matchCount: 18, review: review(), recapFacts: facts(), ...extra }, { style, roasts });
const row = (value: ReturnType<typeof recap>, title: string) => value?.rows.find(item => item.title === title);

describe("요즘 폼 10판 비교", () => {
  // 최신순: 앞 10판이 최근, 뒤 10판이 직전이다.
  const records = (recent: number, previous: number, count = 20) => Array.from({ length: count }, (_, i) => ({
    match_id: `m${i}`, match_type: "official", damage: i < 10 ? recent : previous }));
  const details = (count: number, damage: (i: number) => number | undefined, from = 0) => Array.from({ length: count }, (_, i) => ({
    matchId: `m${i + from}`, team: [{ name: "Beta", damageDealt: damage(i + from) }] }));
  const trend = (rows: ReturnType<typeof records>, detail: ReturnType<typeof details> = []) => squadDamageTrend(rows, "alpha", ["Alpha", "Beta"], detail);

  it("본인은 기본 전적 20판, 팀원은 상세 20판이 모두 있을 때만 비교한다", () => {
    expect(trend(records(227, 339))).toEqual([{ name: "Alpha", previous: 339, recent: 227, basis: "recorded" }]);
    expect(trend(records(100, 100), details(20, i => i < 10 ? 300 : 200))).toEqual([{ name: "Beta", previous: 200, recent: 300, basis: "detail" }]);
  });
  it("21판째는 쓰지 않고, 미분석을 이전 판으로 채운 상세 20판은 최신 20판으로 보지 않는다", () => {
    expect(trend([...records(300, 200), { match_id: "m20", match_type: "official", damage: 99999 }])[0]).toMatchObject({ previous: 200, recent: 300 });
    expect(trend(records(100, 100, 21), details(20, i => i < 11 ? 300 : 100, 1))).toEqual([]);
  });
  it("판 수 부족, 누락, 비정상 값, 확인되지 않은 경기 유형이면 만들지 않는다", () => {
    expect(trend(records(300, 100, 19))).toEqual([]);
    for (const bad of [{ damage: undefined }, { damage: NaN }, { damage: -1 }, { match_type: "unknown" }, { match_type: undefined }]) {
      const rows: Parameters<typeof squadDamageTrend>[0][number][] = records(300, 100);
      rows[7] = { ...rows[7], ...bad };
      expect(squadDamageTrend(rows, "Alpha", ["Alpha"], []), JSON.stringify(bad)).toEqual([]);
    }
    expect(trend(records(100, 100), details(20, i => i === 3 ? undefined : i < 10 ? 300 : 100))).toEqual([]);
  });
  it("차이가 작으면 숨기고 이전 평균이 0이어도 유한한 값만 낸다", () => {
    expect(trend(records(239, 200))).toEqual([]);
    expect(trend(records(240, 200))).toEqual([]);
    expect(trend(records(250, 200))).toHaveLength(1);
    expect(trend(records(30, 0))).toEqual([]);
    expect(trend(records(0, 0))).toEqual([]);
    expect(trend(records(80, 0))).toEqual([{ name: "Alpha", previous: 0, recent: 80, basis: "recorded" }]);
  });
  it("기준과 방향을 적고 착한맛은 하락을 숨긴다", () => {
    const down = { recapFacts: facts({ damageTrend: [{ name: "Alpha", previous: 339, recent: 227, basis: "recorded" }] }), review: review() };
    expect(row(recap(down), "요즘 폼")?.stat).toMatch(/^평균 피해량 직전 10판 339 → 최근 10판 227 \(기본 전적 기준\)/u);
    expect(recap(down, "mild")).toBeNull();
    const up = { recapFacts: facts({ damageTrend: [{ name: "Beta", previous: 207, recent: 278, basis: "detail" }] }) };
    expect(row(recap(up, "mild"), "요즘 폼")?.stat).toBe("평균 피해량 직전 10판 207 → 최근 10판 278 (상세 분석 기준). 최근 기록이 올라갔습니다.");
  });
});

describe("관계", () => {
  it("소생 횟수 차이는 양쪽 횟수로만 말하고, 없는 방향은 전체가 확인된 때만 0회로 쓴다", () => {
    const oneWay = { review: review({ links: [link("revive", "Alpha", "Beta", 5)] }) };
    expect(row(recap({ ...oneWay, recapFacts: facts({ revivesComplete: true }) }), "소생 짝사랑")?.stat).toContain("5 대 0");
    const unknown = recap(oneWay);
    expect(row(unknown, "소생 짝사랑")).toBeUndefined();
    expect(row(unknown, "전담 의료진")?.stat).toBe("관측 10판에서 소생 5회");
    expect(row(recap({ review: review({ links: [link("revive", "Alpha", "Beta", 5), link("revive", "Beta", "Alpha", 2)] }) }), "소생 짝사랑")?.stat).toContain("5 대 2");
    expect(row(recap({ review: review({ links: [link("revive", "Alpha", "Beta", 5), link("revive", "Beta", "Alpha", 3)] }) }), "소생 짝사랑")).toBeUndefined();
    expect(row(recap({ ...oneWay, recapFacts: facts({ revivesComplete: true }) }, "mild"), "소생 짝사랑")).toBeUndefined();
  });
  it("표본이 적거나 공동 1위면 관계를 만들지 않는다", () => {
    for (const links of [[link("focus", "Alpha", "Beta", 2)], [link("focus", "Alpha", "Beta", 9, 4)],
      [link("focus", "Alpha", "Beta", 4), link("focus", "Alpha", "Charlie", 4)], [link("revive", "Alpha", "Beta", 4), link("revive", "Beta", "Alpha", 4)]]) {
      expect(recap({ review: review({ links }) })).toBeNull();
    }
    const input = { review: review({ links: [link("focus", "Alpha", "Beta", 3, 5)] }) };
    expect(recap(input)?.quote).toBe("둘이 취향 참 한결같네. 3번이나 같은 놈을 골랐어.");
    expect(recap(input, "mild")?.quote).toBeNull();
    expect(row(recap(input), "영혼의 듀오")?.stat).toBe("관측 5판에서 5초 안에 같은 적을 맞힌 게 3번");
  });
  it("소생 합계와 개인 기록이 어긋나거나 관측한 판이 없으면 0회를 보장하지 않는다", () => {
    const match = (revives: number, links: unknown) => ({ matchId: "m", fullResult: { team: [{ name: "Alpha", playerId: "a" }, { name: "Beta", playerId: "b" }],
      squadObservation: { status: "observed", teamAccountIds: ["a", "b"], revives, links } } }) as unknown as Parameters<typeof hasCompleteReviveLinks>[0][number];
    const names = ["Alpha", "Beta"];
    expect(hasCompleteReviveLinks([match(2, [["revive", 0, 1, 2]])], names)).toBe(true);
    expect(hasCompleteReviveLinks([match(3, [["revive", 0, 1, 2]])], names)).toBe(false);
    expect(hasCompleteReviveLinks([match(2, [["revive", 0, 9, 2]])], names)).toBe(false);
    expect(hasCompleteReviveLinks([match(0, undefined)], names)).toBe(false);
  });
});

describe("시상과 카드", () => {
  const best = (name: string, kills: number) => member(name, { kills, highlight: `이번 18판 최고 기록은 미라마 치킨 판에서 ${kills}킬.` });
  it("주인공은 한 경기 최다 킬이 혼자이고 다른 팀원 기록도 확인될 때만 정한다", () => {
    expect(row(recap({ review: review({ members: [best("Alpha", 8), best("Beta", 5)] }) }), "오늘의 주인공")).toMatchObject({ name: "Alpha", stat: "분석 18판 중 한 경기 최다 킬 · 미라마 치킨 판 8킬" });
    for (const members of [[best("Alpha", 8), best("Beta", 8)], [best("Alpha", 4), best("Beta", 3)], [best("Alpha", 8), member("Beta", { kills: null })], [best("Alpha", 8), member("Beta", { kills: 9 })]]) {
      expect(row(recap({ review: review({ members }) }), "오늘의 주인공")).toBeUndefined();
    }
  });
  it.each([3, 4])("%i인 집중사격은 두 명을 표시하고 기록 후보가 AI 문구보다 우선한다", count => {
    const members = ["Alpha", "Beta", "Gamma", "Delta"].slice(0, count).map(name => member(name));
    const data = { matchCount: 10, review: review({ members, links: [link("focus", "Alpha", "Beta", 5)] }) };
    const options = { style: "spicy" as const, teamLine: "AI 후보" };
    expect(buildSquadRecap(data, options)?.quote).toContain("Alpha · Beta — 둘이");
    const both = { ...data, matchesSummary: Array(10).fill({ winPlace: 5 }) };
    const result = buildSquadRecap(both, options);
    expect(result?.quote).toMatch(/Alpha · Beta|10판 0승/);
    expect(buildSquadRecap(both, options)).toEqual(result);
  });
  it("팀 흑역사는 실제 장면의 사망과 기절을 나눠 적고, 기절 뒤 사망은 한 번만 센다", () => {
    const team = ["Alpha", "Beta", "Gamma"].map(name => ({ name }));
    const event = (ts: number, type: string, victim: string) => ({ ts, type, victim });
    const causeScenes = extractSquadCauseScenes([{ matchId: "m", mapName: "Desert_Main", mapDisplayName: "미라마", fullResult: { team, timeline: [
      event(60_000, "TEAM_KNOCK", "Alpha"), event(65_000, "TEAM_DIED", "Alpha"), event(70_000, "TEAM_KNOCK", "Beta"), event(80_000, "TEAM_KNOCK", "Gamma")] as never } }]);
    expect(recap({ causeScenes })?.quote).toContain("눕는 타이밍");
    const dark = row(recap({ causeScenes }), "팀 흑역사");
    expect(dark).toMatchObject({ name: "미라마 1:00" });
    expect(dark?.stat).toContain("사망 1명, 기절 2명");
    expect(recap({ causeScenes }, "mild")).toBeNull();
    const old = causeScenes.map(scene => ({ ...scene, metricSnapshot: { ...scene.metricSnapshot, collapseDeaths: undefined } })) as SquadCauseScene[];
    expect(recap({ causeScenes: old })).toBeNull();
  });
  it("같은 맵 우승과 20등 이하가 함께 확인된 매운맛에서만 순위 차이를 쓴다", () => {
    const games = (mapName: string, winPlace: number) => ({ matchesSummary: [
      { mapName: "Desert_Main", winPlace: 1 }, { mapName, winPlace }, { mapName: "Unknown", winPlace: 49 },
    ] });
    expect(recap(games("미라마", 20))?.quote).toContain("1등도 하고 20등");
    expect(recap(games("미라마", 19))).toBeNull();
    expect(recap(games("에란겔", 21))).toBeNull();
    expect(recap(games("미라마", 20), "mild")).toBeNull();
  });
  it("10판 이상의 순위가 빠짐없이 확인된 무승 기록에만 쓴다", () => {
    const games = (count: number, first = 3) => ({ matchesSummary: Array.from({ length: count }, (_, i) => ({ winPlace: i ? 2 : first })) });
    expect(recap(games(13))?.quote).toBe("13판 0승. 한 판쯤은 너희가 이겨도 아무도 뭐라 안 해.");
    expect(recap(games(9))).toBeNull();
    expect(recap(games(10, 1))).toBeNull();
    expect(recap(games(10, 0))).toBeNull();
    expect(recap(games(10), "mild")).toBeNull();
    expect(recap({ ...games(10), recordedSummary: { total: 12, matches: games(11).matchesSummary, wins: 0 } })).toBeNull();
  });
  it("착한맛은 불명예상과 비중 농담을 빼고 상 이름을 바꾼다", () => {
    const members = [member("Alpha", { knocks: 12, kills: 8, damage: 150 }), member("Beta", { knocks: 4, kills: 5, damage: 100 }), member("Gamma", { knocks: 3, kills: 2, damage: 50 })];
    const roast = [{ name: "Beta", title: "자연인상", stat: "딜 부족" }];
    const spicy = recap({ review: review({ members }) }, "spicy", roast), mild = recap({ review: review({ members }) }, "mild", roast);
    expect(spicy?.rows.map(r => r.title)).toEqual(["포복 훈련 교관", "인간 저울", "자연인상"]);
    expect(mild?.rows.map(r => r.title)).toEqual(["믿음직한 화력"]);
  });
  it("모든 근거가 있어도 여섯 줄을 넘기지 않고, 자리가 남을 때만 불명예상을 넣는다", () => {
    const members = [best("Alpha", 8), best("Beta", 5)].map((m, i) => ({ ...m, knocks: i ? 4 : 12, assists: i ? 12 : 4, revives: i }));
    const run = (links: Link[]) => recap({ review: review({ members, links }),
      recapFacts: facts({ damageTrend: [{ name: "Alpha", previous: 339, recent: 227, basis: "recorded" }] }),
      causeScenes: [{ type: "team_collapse", confidence: "medium", mapDisplayName: "미라마", displayTime: "1:00", metricSnapshot: { collapseKnocks: 0, collapseDeaths: 2 } }] },
    "spicy", [{ name: "Beta", title: "자연인상", stat: "기록" }]);
    const relations = [link("revive", "Alpha", "Beta", 5), link("focus", "Alpha", "Beta", 6)];
    expect(run(relations)?.rows.map(r => r.title)).toEqual(["오늘의 주인공", "포복 훈련 교관", "전담 의료진", "영혼의 듀오", "요즘 폼", "팀 흑역사"]);
    expect(run(relations.slice(1))?.rows.map(r => r.title)).toEqual(["오늘의 주인공", "포복 훈련 교관", "영혼의 듀오", "요즘 폼", "자연인상", "팀 흑역사"]);
    expect(run([])?.rows).toHaveLength(6);
  });
  it("전체 판수·순위 확인 판수·분석 판수를 따로 담고 같은 입력은 같은 카드를 만든다", () => {
    const matches = [1, 0, 4].map((winPlace, i) => ({ matchId: `m${i}`, playedAt: "", winPlace }));
    const input = { recordedSummary: { windowDays: 14, total: 3, analyzed: 2, wins: 1, matches }, matchCount: 2, squadGrade: "A", review: review({ members: [best("Alpha", 8), best("Beta", 5)] }) };
    const first = recap(input);
    expect(first).toMatchObject({ analyzed: 2, grade: "A", recorded: { days: 14, total: 3, ranked: 2, wins: 1 } });
    expect(first?.quote).toContain("Alpha");
    expect(recap(structuredClone(input))).toEqual(first);
    expect(recap({ review: undefined })).toBeNull();
    expect(recap({})).toBeNull();
  });
});
