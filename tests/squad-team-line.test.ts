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
  verifySquadTeamLine(line, squadTeamLineMaterials(items, team, style, { matchesSummary: Array(10).fill({ winPlace: 3 }) }), names, style);
const zero = punch("wins_zero", "roast"), slow = punch("backup_slow", "roast", "avgTradeLatency"), high = punch("knock_response_high", "hype", "knockResponse");

describe("AI 한줄평 기록 대조", () => {
  it.each([
    "치킨집 간판만 보고 돌아온 팀이네.",
    "팀원 복수 하나는 끝까지 챙기는 팀이네.",
    "Ace_King 앞에선 상대가 줄줄이 눕네.",
    "Bravo 옆에 누우면 알람이 울리나 보네. 바로 살려 주네.",
    "복수 기다리다 한참 졸겠네.",
  ])("기록이 있는 자연스러운 문장은 그대로 살린다: %s", line => expect(check(line, [zero, slow, high])).toBe(line));

  it.each([
    ["숫자", "치킨까지 10판이면 충분하겠네."], ["한글 수량", "치킨집 앞에서 세 번 넘어졌네."], ["과장", "치킨은 한 번도 구경 못 했네."],
    ["기록에 없는 주제", "연막 하나로 치킨집 문을 열겠네."], ["기록에 없는 행동", "치킨 앞두고 자기장에서 놀고 있네."],
    ["의도", "치킨 욕심이 너무 없는 팀이네."], ["능력", "치킨 앞에서 손가락이 굳었네."], ["재지 않은 태도", "마지막까지 집중해서 치킨은 다음에 먹겠네."], ["비하", "치킨도 못 먹는 한심한 팀이네."],
    ["딜 비중", "치킨은 없는데 딜은 혼자 다 넣네."], ["존댓말", "치킨은 다음 판에 꼭 드세요."], ["상투어", "치킨만 없지 환상의 호흡이네."],
    ["영어", "치킨 대신 GG 치고 나왔네."], ["그림문자", "치킨은 다음 판에 먹자 🍗"], ["근거 없는 칭찬", "분위기 하나는 정말 끝내주는 팀이네."],
    ["반대로 말한 기록", "이 팀 치킨은 이미 먹었네. 축하한다."], ["반대로 말한 속도 기록", "복수가 너무 빨라서 상대가 놀라겠네."],
    ["다른 사람의 기록", "Bravo 앞에선 상대가 줄줄이 눕네."], ["이름이 비슷한 다른 팀원", "Ace 앞에선 상대가 줄줄이 눕네."],
    ["도움을 받은 쪽", "Bravo를 살리느라 다들 바쁘네."], ["두 사람을 묶은 기록", "Ace가 Bravo를 살리느라 바쁘네."],
    ["돈 농담", "치킨값은 다음 판에 받으러 와라."], ["세 문장", "치킨은 없네. 살리긴 잘해. 치킨은 다음에."],
    ["실제 응답: 두 근거와 한글 횟수", "치킨은 겨우 한 번 맛봤지만 소생은 부지런히 했네."], ["실제 응답: 횟수 언급", "소생 횟수랑 우승 횟수가 아주 볼만하네"],
    ["실제 후보: 비하", "Bravo는 소생 셔틀이 따로 없네."], ["이름과 떨어진 라벨", "닉네임 값을 하는 Bravo가 팀원을 살리네."],
    ["두 근거", "치킨은 아직 배달 중인데 서로 살리는 손은 바쁘네."], ["한 판", "치킨은 아직인 한 판이었네. 배고프다."], ["여러 번", "서로 여러 번 살려 주는 팀이네."],
    ["소생에 섞은 적 기절", "서로 살리는 동안 상대가 줄줄이 눕네."], ["닉네임 없는 개인 기록", "상대가 줄줄이 눕는 팀이네. 무섭다."],
    ["짧은 문장", "치킨 없네."],
  ])("%s 문장은 쓰지 않는다", (_, line) => expect(check(line, [zero, slow, high])).toBeNull());

  it.each(["Bravo 저 선수가 기절한 동료들을 다 살려내네.", "Bravo가 누운 팀원을 전부 살리네.", "Bravo가 팀원 모두 일으켜 세우네.", "Bravo는 모든 팀원을 살리는 사람이네.",
    "Bravo가 누운 팀원을 싹 살려 놓네.", "Bravo가 누운 팀원을 다살려 놓네.", "Ace_King 앞에선 상대가 다 눕네."])("전부 해냈다고 단정하면 쓰지 않는다: %s", line => expect(check(line, [])).toBeNull());
  it.each(["Bravo가 누운 팀원을 다시 살려 놓네.", "Bravo 다음엔 누가 팀원 살리냐? 궁금하네.", "Bravo가 살리는 손은 다르네. 인정한다.", "Bravo가 살리면 다 같이 춤추겠네."])("전량 단정이 아닌 말은 막지 않는다: %s", line => expect(check(line, [])).toBe(line));

  it("착한맛은 존댓말과 좋은 기록만 쓰고, 기록이 없거나 값이 없으면 쓰지 않는다", () => {
    expect(check("서로의 복수를 끝까지 챙겨 주는 든든한 팀입니다.", [zero, high], "mild")).toBe("서로의 복수를 끝까지 챙겨 주는 든든한 팀입니다.");
    expect(check("서로의 복수를 끝까지 챙겨 주는 팀이네.", [zero, high], "mild")).toBeNull();
    expect(check("Bravo 님은 누운 팀원을 살리는 알람 시계 같네요.", [], "mild")).toBe("Bravo 님은 누운 팀원을 살리는 알람 시계 같네요.");
    expect(check("Bravo 님을 살리는 손길이 참 따뜻합니다.", [high], "mild")).toBeNull();
    const won = punch("wins_some", "hype");
    expect(check("Bravo 님께서 보여주신 헌신적인 소생 덕분에 치킨의 기쁨을 누릴 수 있었습니다.", [won, high], "mild")).toBeNull();
    expect(check("최근 63경기에서 우승 6회를 기록했습니다.", [won, high], "mild")).toBeNull();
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
    ["높은 교전 손익", punch("fight_balance_high", "hype"), "상대가 줄줄이 눕는 팀이네. 무섭다.", "상대를 못 눕히는 팀이네."],
    ["높은 기절 후 대응", punch("knock_response_high", "hype"), "복수극 하나는 끝까지 챙겨 보는 팀이네.", "복수는 자꾸 다음 화로 넘어가네."],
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
  const card = (output: any) => buildSquadRecap({ teamMode: "squad", matchCount: 10, review: team }, { style: "spicy", teamLine: output.teamLine, overallOpinion: output.overallOpinion, matchesSummary: matches });

  it.each(["duo", "squad"] as const)("%s 순위 누락이나 상세 우승이 있으면 무승 한줄평을 제외한다", teamMode => {
    const input = { summary: "", strength: "", weakness: "", coaching: "", overallOpinion: "", teamLine: line };
    const verify = (games: typeof matches, raw = games, details = games) => applySquadEvidencePolicy(input, {}, null, undefined, [],
      { teamMode, coachingStyle: "spicy", matchesSummary: games, cardEvidence: {
        recordedSummary: { total: raw.length, matches: raw, wins: 0 }, matchesSummary: details } });
    expect(verify(matches.slice(0, 5))).not.toHaveProperty("teamLine");
    expect(verify(matches, [...matches, { matchId: "missing", winPlace: 0 }])).not.toHaveProperty("teamLine");
    expect(verify(matches, matches, [{ matchId: "won", winPlace: 1 }])).not.toHaveProperty("teamLine");
    expect(verify(matches).teamLine).toBe(line);
  });
  it.each([["spicy", "Ace 어시스트는 알람 시계 같네."], ["mild", "Ace 님의 어시스트는 든든한 우산 같습니다."]])("%s 옛 캐시에서 총평 없이 한줄평만 남은 경우", (coachingStyle, value) => {
    const helper = review([member("Ace", { assists: 8 }), member("Bravo")]);
    const input = { summary: "", strength: "", weakness: "", coaching: "", overallOpinion: value, teamLine: value };
    const apply = (raw: typeof input) => applySquadEvidencePolicy(raw, {}, null, undefined, profiles as never,
      { teamMode: "duo", coachingStyle, matchesSummary: matches.slice(0, 3), review: helper });
    const once = apply(input);
    expect(once.teamLine).toBe(value);
    expect(once.overallOpinion).not.toBe(value);
    expect(once.overallOpinion).not.toBe("");
    expect(apply(once)).toEqual(once);
  });
  it("통과한 문장은 카드에만 나오고 캐시를 다시 읽어도 같다", () => {
    const once = run({ teamLines: ["치킨까지 10판이면 충분하겠네.", line, "치킨은 겨우 한 번 봤네."] });
    expect(once).not.toHaveProperty("teamLines");
    expect([once.teamLine, card(once)?.quote]).toEqual([line, line]);
    expect(once.overallOpinion).toBe(run({}).overallOpinion);
    expect(once.overallOpinion).not.toContain(line);
    expect(run({ teamLine: line, overallOpinion: line })).toEqual(once);
    expect(run(once)).toEqual(once);
  });
  it("착한맛 개인 소생·어시스트 후보도 통과하고 캐시를 다시 읽어도 같다", () => {
    const helper = review([member("Ace", { assists: 12 }), member("Ace_King"), member("Bravo", { revives: 6 }), member("Charlie")]);
    const mild = (raw: Record<string, unknown>): any => applySquadEvidencePolicy(
      sanitizeSquadAbilityClaims({ summary: "", strength: "", weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [], ...raw }, "mild"),
      {}, null, undefined, profiles as never, { teamMode: "squad", coachingStyle: "mild", matchesSummary: matches, review: helper });
    for (const value of ["Bravo 님은 누운 팀원을 살리는 알람 시계 같네요.", "Ace 님의 어시스트는 든든한 우산 같습니다."]) {
      const once = mild({ teamLines: [value] });
      expect(once.teamLine).toBe(value);
      expect(once.overallOpinion).not.toContain(value);
      expect(mild(once)).toEqual(once);
    }
  });
  it("경기와 무관한 비유는 후보에서 제외한다", () => {
    for (const word of ["지갑", "아메리카노", "요리사", "숟가락"]) {
      expect(run({ teamLines: [`Ace_King 앞에선 상대가 ${word}처럼 눕네.`] })).not.toHaveProperty("teamLine");
    }
  });
  it("전부 단정한 후보는 건너뛰고 다른 후보를 고르며 캐시를 다시 읽어도 같다", () => {
    const once = run({ teamLines: ["Bravo가 기절한 동료들을 다 살려내네.", "Bravo가 누운 팀원을 다시 살려 놓네.", "Bravo가 팀원을 전부 살리네."] });
    expect(once.teamLine).toBe("Bravo가 누운 팀원을 다시 살려 놓네.");
    expect(run(once)).toEqual(once);
  });
  it("확인된 이름 앞의 닉네임 라벨만 떼고 이름 안의 글자는 남긴다", () => {
    const once = run({ teamLines: ["닉네임 Ace_King 앞에선 상대가 줄줄이 눕네."] });
    expect(once.teamLine).toBe("Ace_King 앞에선 상대가 줄줄이 눕네.");
    expect(run(once)).toEqual(once);
    const odd = review([member("닉네임Ace", { knocks: 14 }), member("Bravo"), member("Charlie")]);
    const verify = (value: string) => verifySquadTeamLine(value, squadTeamLineMaterials([], odd, "spicy"), odd.members.map(m => m.name), "spicy");
    for (const label of ["", "닉네임 "]) expect(verify(`${label}닉네임Ace 앞에선 상대가 줄줄이 눕네.`)).toBe("닉네임Ace 앞에선 상대가 줄줄이 눕네.");
  });
  it("통과한 후보가 여럿이면 순서대로 정한 하나만 남기고 재검증해도 같다", () => {
    const pool = [line, "치킨은 아직 냄새만 맡고 다니네.", "Ace_King 앞에선 상대가 줄줄이 눕네."];
    const once = run({ teamLines: pool });
    expect(pool).toContain(once.teamLine);
    expect(run({ teamLines: pool })).toEqual(once);
    expect(run(once)).toEqual(once);
    expect(pool.filter(value => JSON.stringify(once).includes(value))).toEqual([once.teamLine]);
    for (const value of [[], [null, 3], "문장", {}]) expect(run({ teamLines: value })).toEqual(run({}));
  });
  it("통과하지 못한 문장은 기존 문구로 바꾸고 바뀐 칸으로 남긴다", () => {
    const bad = run({ teamLines: ["치킨까지 10판이면 충분하겠네."] }), none = run({});
    expect(bad).toEqual(none);
    expect(bad).not.toHaveProperty("teamLine");
    expect(bad.overallOpinion).not.toBe("");
    expect(card(bad)?.quote).toBeNull();
    expect(card(bad)?.rows.length).toBeGreaterThan(0);
    expect(run(bad)).toEqual(bad);
    expect(listReplacedSquadFields({ teamLines: ["x"] }, bad)).toContain("teamLines");
  });
  it("다른 칸과 같은 문장이면 총평에서 되풀이하지 않는다", () => {
    expect(run({ summary: line, teamLines: [line] })).not.toHaveProperty("teamLine");
  });
  it("같은 경기면 지시가 같고 새 경기가 쌓이면 방향이 바뀐다", () => {
    const prompt = (count: number, coachingStyle = "spicy") => buildSquadAiCoachingPrompt({ groupKey: "g", stats: {}, roleProfiles: profiles, nickname: "Ace",
      coachingStyle, teamMode: "squad", review: team, matchesSummary: Array.from({ length: count }, (_, i) => ({ matchId: `m${i}`, winPlace: 9 })) }).prompt;
    const section = (text: string) => text.slice(text.indexOf("[한줄평 후보]"));
    const assigned = (text: string, label: string) => [...section(text).matchAll(new RegExp(`- ${label}: (.+)`, "gu"))].map(match => match[1]);
    expect(prompt(10)).toBe(prompt(10));
    expect(new Set(Array.from({ length: 12 }, (_, i) => assigned(prompt(10 + i), "쓰는 방식").join())).size).toBeGreaterThanOrEqual(4);
    // 후보마다 재료와 각도가 다르고 재료에는 숫자가 없다.
    for (const label of ["재료", "쓰는 방식"]) expect(new Set(assigned(prompt(10), label)).size).toBe(3);
    expect(assigned(prompt(10), "재료").join().replaceAll("Ace_King", "")).not.toMatch(/\d/u);
    expect(assigned(prompt(10), "재료").join() + assigned(prompt(10), "꼭 넣을 말").join()).not.toContain("닉네임");
    // 착한맛 재료에는 무승 기록을 넘기지 않는다.
    expect(assigned(prompt(10, "mild"), "재료").join()).not.toContain("못 먹은");
  });
  it("수치를 쓰라는 다른 지시는 한줄평에 적용하지 않고 후보 지시를 맨 끝에 둔다", () => {
    const { prompt, systemInstruction } = buildSquadAiCoachingPrompt({ groupKey: "g", stats: {}, roleProfiles: profiles, nickname: "Ace",
      coachingStyle: "spicy", teamMode: "squad", review: team, matchesSummary: matches });
    expect(prompt.indexOf("in every field except teamLines")).toBeLessThan(prompt.indexOf("[한줄평 후보]"));
    expect(systemInstruction).toContain("teamLines follows only the [한줄평 후보] section");
    expect(prompt).not.toContain("[TEAM LINE]");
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
