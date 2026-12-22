import { describe, expect, it } from "vitest";
import { buildSquadAiCoachingPrompt } from "@/lib/pubg-analysis/squadAiCoachingPrompt";
import { applySquadEvidencePolicy, listReplacedSquadFields } from "@/lib/pubg-analysis/squadAiEvidence";
import { sanitizeSquadAbilityClaims } from "@/lib/pubg-analysis/squadAiPolicy";
import { buildSquadRecap } from "@/lib/pubg-analysis/squadRecap";
import { squadContributions, squadCountLeader, squadHero, type SquadReview } from "@/lib/pubg-analysis/squadReview";
import { squadTeamLineMaterials, verifySquadTeamLine } from "@/lib/pubg-analysis/squadTeamLine";
import type { SquadPunchline } from "@/lib/pubg-analysis/squadPunchlines";

type Member = SquadReview["members"][number];
const member = (name: string, extra: Partial<Member> = {}): Member => ({ name,
  repeats: { short: 0, empty: 0, measured: 10, longCount: 0, longDamage: 0 }, highlight: "", knocks: 5, assists: 2, kills: 5, damage: 1500,
  revives: 1, played: 10, survived: 10, avgSurvival: 900, ...extra });
const review = (members: Member[]): SquadReview => ({ members, clip: null, stories: [], links: [], runnerUp: null });
const names = ["Ace", "Ace_King", "Bravo", "Charlie"];
const team = review([member("Ace"), member("Ace_King", { knocks: 14 }), member("Bravo", { revives: 6 }), member("Charlie")]);
const punch = (id: string, kind: "roast" | "hype", metric = "wins"): SquadPunchline => ({ id, kind, metric, fact: `${id} 사실입니다.` }) as SquadPunchline;
const check = (line: unknown, items: SquadPunchline[], style: "spicy" | "mild" = "spicy") =>
  verifySquadTeamLine(line, squadTeamLineMaterials(items, team, style), names, style);
const zero = punch("wins_zero", "roast"), slow = punch("trade_rate_low", "roast", "tradeableTradeRate"), high = punch("revive_high", "hype", "reviveRate");

describe("AI 한줄평 기록 대조", () => {
  it.each([
    "치킨집 간판만 보고 돌아온 팀이네.",
    "치킨은 아직 배달 중인데 서로 살리는 손은 바쁘네.",
    "Ace_King 앞에선 상대가 줄줄이 눕네.",
    "Bravo가 살리느라 바쁜데 치킨은 언제 먹냐?",
    "팀원 복수는 자꾸 다음 화로 넘어가네.",
  ])("기록이 있는 자연스러운 문장은 그대로 살린다: %s", line => expect(check(line, [zero, slow, high])).toBe(line));

  it.each([
    ["숫자", "치킨까지 10판이면 충분하겠네."], ["한글 수량", "치킨집 앞에서 세 번 넘어졌네."], ["과장", "치킨은 한 번도 구경 못 했네."],
    ["기록에 없는 주제", "연막 하나로 치킨집 문을 열겠네."], ["기록에 없는 행동", "치킨 앞두고 자기장에서 놀고 있네."],
    ["의도", "치킨 욕심이 너무 없는 팀이네."], ["능력", "치킨 앞에서 손가락이 굳었네."], ["비하", "치킨도 못 먹는 한심한 팀이네."],
    ["딜 비중", "치킨은 없는데 딜은 혼자 다 넣네."], ["존댓말", "치킨은 다음 판에 꼭 드세요."], ["상투어", "치킨만 없지 환상의 호흡이네."],
    ["영어", "치킨 대신 GG 치고 나왔네."], ["그림문자", "치킨은 다음 판에 먹자 🍗"], ["근거 없는 칭찬", "분위기 하나는 정말 끝내주는 팀이네."],
    ["반대로 말한 기록", "이 팀 치킨은 이미 먹었네. 축하한다."], ["없는 속도 기록", "복수가 너무 늦어서 상대가 졸겠네."],
    ["다른 사람의 기록", "Bravo 앞에선 상대가 줄줄이 눕네."], ["이름이 비슷한 다른 팀원", "Ace 앞에선 상대가 줄줄이 눕네."],
    ["도움을 받은 쪽", "Bravo를 살리느라 다들 바쁘네."], ["두 사람을 묶은 기록", "Ace가 Bravo를 살리느라 바쁘네."],
    ["돈 농담", "치킨값은 다음 판에 받으러 와라."], ["세 문장", "치킨은 없네. 살리긴 잘해. 치킨은 다음에."], ["짧은 문장", "치킨 없네."],
  ])("%s 문장은 쓰지 않는다", (_, line) => expect(check(line, [zero, slow, high])).toBeNull());

  it("착한맛은 존댓말과 좋은 기록만 쓰고, 기록이 없거나 값이 없으면 쓰지 않는다", () => {
    expect(check("서로 살려 주는 손이 참 따뜻한 팀입니다.", [zero, high], "mild")).toBe("서로 살려 주는 손이 참 따뜻한 팀입니다.");
    expect(check("서로 살려 주는 손이 참 따뜻하네.", [zero, high], "mild")).toBeNull();
    expect(check("치킨은 아직이지만 곧 만나실 겁니다.", [zero, high], "mild")).toBeNull();
    for (const value of [undefined, null, 3, "", { text: "치킨" }]) expect(check(value, [zero])).toBeNull();
    expect(verifySquadTeamLine("치킨집 간판만 보고 돌아온 팀이네.", [], names, "spicy")).toBeNull();
  });
});

describe("한줄평 방향", () => {
  const cases: [string, SquadPunchline, string, string][] = [
    ["우승 있음", punch("wins_some", "hype"), "치킨 맛은 아는 팀이네. 다음엔 포장도 해 와.", "치킨집 간판만 보고 돌아온 팀이네."],
    ["우승 없음", zero, "치킨집 간판만 보고 돌아온 팀이네.", "치킨 맛은 아는 팀이네. 다음엔 포장도 해 와."],
    ["적은 기절", punch("knocks_few", "hype"), "바닥이 이 팀을 좀 서운해하겠네.", "바닥이랑 너무 친한 팀이네."],
    ["많은 기절", punch("knocks_many", "roast"), "바닥이랑 너무 친한 팀이네.", "바닥이 이 팀을 좀 서운해하겠네."],
    ["낮은 복수", slow, "복수는 자꾸 다음 화로 넘어가네.", "복수극 하나는 끝까지 챙겨 보는 팀이네."],
    ["높은 복수", punch("trade_rate_high", "hype"), "복수극 하나는 끝까지 챙겨 보는 팀이네.", "복수는 자꾸 다음 화로 넘어가네."],
    ["빠른 백업", punch("backup_fast", "hype"), "복수 하나는 번개 배송이 맞겠어.", "복수 기다리다 한참 졸겠네."],
    ["느린 백업", punch("backup_slow", "roast"), "복수 기다리다 한참 졸겠네.", "복수 하나는 번개 배송이 맞겠어."],
  ];
  it.each(cases)("%s 기록은 같은 방향의 비유만 통과한다", (_, item, right, wrong) => {
    expect(check(right, [item])).toBe(right);
    expect(check(wrong, [item])).toBeNull();
  });
});

describe("AI 한줄평 보고서와 카드 연결", () => {
  const line = "치킨집 간판만 보고 돌아온 팀이네.";
  const matches = Array.from({ length: 10 }, (_, i) => ({ matchId: `m${i}`, winPlace: 9 }));
  const profiles = names.map(name => ({ name, shares: {}, records: null }));
  const run = (raw: Record<string, unknown>, coachingStyle = "spicy"): any => applySquadEvidencePolicy(
    sanitizeSquadAbilityClaims({ summary: "", strength: "", weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [], ...raw }, coachingStyle),
    {}, null, undefined, profiles as never, { teamMode: "squad", coachingStyle, matchesSummary: matches, review: team });
  const card = (output: any) => buildSquadRecap({ teamMode: "squad", matchCount: 10, review: team }, { style: "spicy", teamLine: output.teamLine, matchesSummary: matches });

  it("통과한 문장은 총평과 카드에 그대로 나오고 캐시를 다시 읽어도 같다", () => {
    const once = run({ teamLine: line });
    expect([once.overallOpinion, once.teamLine, card(once)?.quote]).toEqual([line, line, line]);
    expect(run(once)).toEqual(once);
  });
  it("통과하지 못한 문장은 기존 문구로 바꾸고 바뀐 칸으로 남긴다", () => {
    const bad = run({ teamLine: "치킨까지 10판이면 충분하겠네." }), none = run({});
    expect(bad).toEqual(none);
    expect(bad).not.toHaveProperty("teamLine");
    expect(bad.overallOpinion).not.toBe("");
    expect(card(bad)?.quote).not.toContain("10판이면");
    expect(run(bad)).toEqual(bad);
    expect(listReplacedSquadFields({ teamLine: "x" }, bad)).toContain("teamLine");
  });
  it("다른 칸과 같은 문장이면 총평에서 되풀이하지 않는다", () => {
    expect(run({ summary: line, teamLine: line })).not.toHaveProperty("teamLine");
  });
  it("같은 경기면 지시가 같고 새 경기가 쌓이면 방향이 바뀐다", () => {
    const prompt = (count: number, coachingStyle = "spicy") => buildSquadAiCoachingPrompt({ groupKey: "g", stats: {}, scores: {}, roleProfiles: profiles, nickname: "Ace",
      coachingStyle, teamMode: "squad", review: team, matchesSummary: Array.from({ length: count }, (_, i) => ({ matchId: `m${i}`, winPlace: 9 })) }).prompt;
    const angle = (text: string) => /Angle for this team: (.+)/u.exec(text)?.[1];
    expect(prompt(10)).toBe(prompt(10));
    expect(new Set(Array.from({ length: 12 }, (_, i) => angle(prompt(10 + i)))).size).toBeGreaterThanOrEqual(4);
    // 착한맛 재료에는 무승 기록을 넘기지 않는다.
    const section = (text: string) => text.slice(text.indexOf("[TEAM LINE]"), text.indexOf("Angle for this team"));
    expect(section(prompt(10))).toContain("우승 기록이 0회");
    expect(section(prompt(10, "mild"))).not.toContain("우승 기록이 0회");
  });
});

describe("억지 수상 방지", () => {
  it("한 번 차이, 드문 기록, 공동 1위는 단독 1위로 부르지 않는다", () => {
    const lead = (a: number, b: number, played = 10) => squadCountLeader([member("Ace", { knocks: a, played }), member("Bravo", { knocks: b, played })], "knocks")?.name;
    expect(lead(8, 7)).toBeUndefined();
    expect(lead(8, 5, 20)).toBeUndefined();
    expect(lead(33, 31, 20)).toBeUndefined();
    expect(lead(8, 8)).toBeUndefined();
    expect(lead(9, 5)).toBe("Ace");
  });
  it("소생이 한 번 많다고 구급대원이라 부르지 않는다", () => {
    const awards = (a: number) => squadContributions(review([member("Ace", { revives: a }), member("Bravo", { revives: 3 })])).awards.map(item => item.title);
    expect(awards(4)).not.toContain("전담 구급대원");
    expect(awards(5)).toContain("전담 구급대원");
  });
  it("다섯 킬이 안 되거나 공동이면 주인공이 없고 하위권 세 킬에는 한마디를 붙이지 않는다", () => {
    const best = (rank: string, kills: number) => `이번 10판 최고 기록은 태이고 ${rank} 판에서 ${kills}킬.`;
    const pair = (a: string, b: string) => [member("Ace", { highlight: a }), member("Bravo", { highlight: b })];
    expect(squadHero(pair(best("2등", 4), best("9등", 3)))).toBeNull();
    expect(squadHero(pair(best("2등", 6), best("9등", 6)))).toBeNull();
    expect(squadHero(pair(best("2등", 6), best("9등", 3)))).toMatchObject({ name: "Ace", kills: 6 });
    const praise = squadContributions(review(pair(best("17등", 3), best("2등", 3)))).praise;
    expect(praise.get("Ace")).toBe(best("17등", 3));
    expect(praise.get("Bravo")!.length).toBeGreaterThan(best("2등", 3).length);
  });
  it("소생 관계가 한 번 차이면 한 쌍만 골라 부르지 않는다", () => {
    const titles = (second: number) => buildSquadRecap({ teamMode: "squad", matchCount: 10, review: { ...team, links: [
      { kind: "revive", from: "Ace", to: "Bravo", count: 5, matches: 10 }, { kind: "revive", from: "Charlie", to: "Bravo", count: second, matches: 10 }] } }, { style: "spicy" })?.rows.map(row => row.title);
    expect(titles(4)).not.toContain("전담 의료진");
    expect(titles(3)).toContain("전담 의료진");
  });
});
