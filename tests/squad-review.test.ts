import { describe, expect, it } from "vitest";
import { buildSquadReview, squadContributions, squadMapLabel, squadMildPraise, squadSignature, varyReportTail } from "@/lib/pubg-analysis/squadReview";
import { applySquadEvidencePolicy } from "@/lib/pubg-analysis/squadAiEvidence";
import { buildSquadAiCoachingPrompt } from "@/lib/pubg-analysis/squadAiCoachingPrompt";

const names = ["Alpha", "Bravo"];
const matches = [1,1,1,4,8,9].map(winPlace => ({ winPlace, fullResult: { team: [
  {name:"Alpha", DBNOs:2, assists:1, timeSurvived:1000},
  {name:"Bravo", DBNOs:1, assists:2, timeSurvived:winPlace === 1 ? 1000 : 240},
] }}));
const scene = {type:"team_collapse", confidence:"medium", mapName:"Baltic_Main", displayTime:"18:32"} as const;
const profiles = names.map(name => ({name, records:{ firstDeaths:{count:1, matches:6}, farFromTeam:null, initiative:null }}));
const source = {summary:"", coaching:"", overallOpinion:"", memberFeedbacks:names.map(name => ({name,praise:"",advice:"",fault:""}))};
const squad = ["Alpha", "Bravo", "Charlie", "Delta"];
const member = (name: string, over: Record<string, number | undefined> = {}) =>
  ({name, DBNOs:1, assists:1, kills:2, damageDealt:200, revives:0, timeSurvived:1200, ...over});

describe("팀 장면과 경기별 기여", () => {
  it("실제 장면과 표본을 연결하고 두 팀원의 행동 관계는 짧은 미션으로 제시한다", () => {
    const review = buildSquadReview(matches, names, [scene]);
    const run = (value: typeof source) => applySquadEvidencePolicy(value, {}, null, undefined, profiles, {review, coachingStyle:"spicy", teamMode:"duo"});
    const result = run({...source, summary:"독립운동가 납셨네. 오늘 기록을 봐."});
    expect(result.summary).toBe("오늘 기록을 봐.");
    expect(result.coaching).toContain("에란겔 18:32");
    expect(result.coaching).toContain('다음 판은 "Alpha 눕히고 Bravo 마무리" 콤보로 가 보자.');
    // 생존 시간으로 첫 교전·퇴로를 묻는 고정 숙제와 우승/비우승 비교는 쓰지 않는다.
    expect(result.coaching).not.toMatch(/전멸|전원 사망|독립운동가|같은 경로|두 판을 골라|비우승|빠질 길/);
    // 수치는 시상식에 한 번만, 개인 칸에는 별명과 한마디만 둔다.
    expect(result.memberFeedbacks[0].praise).toMatch(/^포복 훈련 교관\. [^\d]+$/);
    expect(result.memberFeedbacks[1].praise).toMatch(/^어시스트 공장장\. [^\d]+$/);
    expect(result.overallOpinion).not.toContain("시상식");
    expect(result).toMatchObject({ awards: [
      {name:"Alpha", title:"포복 훈련 교관", stat:"적 기절 12회 팀 최다"},
      {name:"Bravo", title:"어시스트 공장장", stat:"어시스트 12회 팀 최다"},
    ] });
    expect(run(result)).toEqual(result);
    const input = {review, groupKey:"Bravo", nickname:"Alpha", stats:{}, scores:{}, roleProfiles:profiles};
    expect(buildSquadAiCoachingPrompt(input).prompt).toContain("에란겔 18:32");
    expect(buildSquadAiCoachingPrompt({...input, coachingStyle:"mild"}).prompt).not.toContain("에란겔 18:32");
    // 착한맛은 장면·시상식을 붙이지 않는다.
    const mild = applySquadEvidencePolicy(source, {}, null, undefined, profiles, {review, coachingStyle:"mild", teamMode:"duo"});
    expect(mild).not.toHaveProperty("awards");
    expect(JSON.stringify(mild)).not.toMatch(/에란겔 18:32|시상식|포복 훈련 교관/);
  });
  it("문단 경계는 현재 근거로만 만들고 모델이나 캐시가 넘긴 값은 버린다", () => {
    const review = buildSquadReview(matches, names, [scene]);
    const players = profiles.map((p, i) => ({ ...p, records: { ...p.records,
      initiative: { attempts:34, successes:23, matches:10 }, ...(i === 0 ? { friendlyKnocks: { count:1, matches:10 } } : {}) } }));
    const injected = { ...source, coachingParts:["주입"], memberFeedbacks:source.memberFeedbacks.map(m => ({ ...m, adviceParts:["주입", "주입"] })) };
    const run = (value: typeof source, coachingStyle: "spicy" | "mild", withReview = true) => applySquadEvidencePolicy(value, {}, null, undefined, players,
      { ...(withReview ? { review } : {}), coachingStyle, teamMode:"duo" }) as typeof injected;
    const result = run(injected, "spicy");
    expect(result.coachingParts.length).toBeGreaterThan(1);
    expect(result.coachingParts.join(" ")).toBe(result.coaching);
    expect(result.memberFeedbacks[0].adviceParts).toHaveLength(2);
    expect(result.memberFeedbacks[0].adviceParts.join(" ")).toBe(result.memberFeedbacks[0].advice);
    // 아군 기절 기록이 없는 팀원은 나눌 문단이 없다.
    expect(result.memberFeedbacks[1]).not.toHaveProperty("adviceParts");
    expect(run(result, "spicy")).toEqual(result);
    // 경계가 없던 예전 캐시도 같은 결과가 된다.
    expect(run(source, "spicy")).toEqual(result);
    for (const other of [run(injected, "mild"), run(injected, "spicy", false)]) {
      expect(other).not.toHaveProperty("coachingParts");
      expect(JSON.stringify(other)).not.toContain("주입");
    }
  });
  it("같은 경기 구성은 순서와 캐시 재처리에 무관하고 새 경기에서는 조언 후보가 달라질 수 있다", () => {
    const ids = Array.from({length:10}, (_, i) => `match-${i}`);
    const run = (matches: string[], input = source, successes = 23) => {
      const players = profiles.map((p, i) => ({ ...p, records: { ...p.records,
        initiative: { attempts:34, successes:i ? 5 : successes, matches:10 } } }));
      return applySquadEvidencePolicy(input, {}, null, undefined, players, {
        coachingStyle:"spicy", teamMode:"duo", matchesSummary:matches.map(matchId => ({matchId})),
      });
    };
    const original = run(ids);
    expect(run([...ids].reverse())).toEqual(original);
    expect(run(ids, original)).toEqual(original);
    expect(original.memberFeedbacks[0].advice).toContain("34회 중 23회 성공. 나머지 11회도 먼저 맞히긴 했어.");
    expect(run(ids, source, 34).memberFeedbacks[0].advice).toMatch(/34회 중 34회 성공\. (?!나머지)/);
    const variants = ids.map(id => run([...ids, `new-${id}`], original));
    for (const i of [0, 1]) {
      expect(new Set(variants.map(v => v.memberFeedbacks[i].advice)).size).toBeGreaterThan(1);
    }
  });
  it("한글 맵명으로 저장된 장면도 놓치지 않는다", () => {
    expect(squadMapLabel("Neon_Main")).toBe("론도");
    expect(squadMapLabel("론도")).toBe("론도");
    expect(squadMapLabel("Unknown")).toBeNull();
    expect(buildSquadReview(matches, names, [{...scene, mapName:"에란겔"}]).clip?.fact).toBe("에란겔 18:32 · 30초 안에 전원이 기절 또는 사망");
  });
  it("누락, 동률, 소표본과 낮은 신뢰도는 억지로 채우지 않는다", () => {
    const partial = structuredClone(matches);
    partial[0].fullResult.team.pop();
    const review = buildSquadReview(partial, names, [{...scene, confidence:"low"}]);
    expect(review.clip).toBeNull();
    expect(review.stories).toEqual([]);
    expect(squadContributions(review).praise.size).toBe(0);
    const result = applySquadEvidencePolicy(source, {}, null, undefined, profiles, {review, coachingStyle:"spicy"});
    expect(result.memberFeedbacks[1].advice).toMatch(/^5분 이상 버틴 판은 5판 중 2판, 팀에서 생존 시간이 가장 짧았던 판은 비교 가능한 6판 중 1판\. .+/);
    expect(result.memberFeedbacks[1].advice).not.toMatch(/로비|첫 사망|먼저 죽/);
    expect(result.coaching).toBe("");
    const tie = buildSquadReview(matches, names, []);
    tie.members[0].knocks = tie.members[1].knocks;
    expect(squadContributions(tie).pair).toBe("");
    expect(squadContributions(buildSquadReview(matches.slice(0,2), names, [])).praise.size).toBe(0);
  });
  it("맵별 반전과 흑역사를 실제 경기에서 고르고 원인은 붙이지 않는다", () => {
    const games = [
      ...[1, 1, 3, 4, 12].map(winPlace => ({ matchId:`n${winPlace}`, mapName:"Neon_Main", winPlace, fullResult:{ team:squad.map(n => member(n)) } })),
      ...[15, 9, 20, 6].map((winPlace, i) => ({ matchId:`b${i}`, mapName:"Baltic_Main", winPlace, fullResult:{ team:squad.map(n => member(n, i < 3 && n === "Delta" ? {timeSurvived:[200, 130, 299][i], kills:0} : {})) } })),
      // 한 명의 생존 시간이 없는 판은 5분 미만 비율의 분모에서 빠지고, 정확히 300초는 5분 미만이 아니다.
      { matchId:"b-missing", mapName:"Baltic_Main", winPlace:30, fullResult:{ team:squad.map(n => member(n, n === "Alpha" ? {timeSurvived:undefined as unknown as number} : {timeSurvived:100})) } },
      { matchId:"b-300", mapName:"에란겔", winPlace:25, fullResult:{ team:squad.map(n => member(n, {timeSurvived:300})) } },
    ];
    const review = buildSquadReview(games, squad, []);
    const { stories } = review;
    expect(stories[0]).toBe("론도 5판 중 TOP4 4번, 치킨 2번. 론도만 가면 사람이 바뀌네.");
    expect(stories[1]).toBe("에란겔 5판 중 3판은 누군가 5분도 못 버텼어. 그중 최단 생존 기록은 2분 10초, 그 판 팀 킬 6, 최종 9등. 에란겔 뜨면 낙하산 펴기 전에 보험부터 들어.");
    expect(stories.join(" ")).not.toMatch(/때문|퇴로|첫 교전|첫 탈락|만에|Delta/);
    // 맵 이야기 두 개가 모두 코칭에 나오고, 다시 적용해도 같다.
    const run = (value: typeof source) => applySquadEvidencePolicy(value, {}, null, undefined, [], {review, coachingStyle:"spicy", teamMode:"squad"});
    const result = run(source);
    expect(result.coaching).toContain(stories[0]);
    expect(result.coaching).toContain(varyReportTail(stories[1]));
    expect(result.coaching).not.toContain("보험");
    expect(run(result)).toEqual(result);
    // 맵 이야기가 없으면 최고·최저 경기로 반전을 만든다.
    const mixed = [1, 18, 7].map((winPlace, i) => ({ mapName:["Desert_Main", "Savage_Main", "Tiger_Main"][i], winPlace, fullResult:{ team:squad.map(n => member(n)) } }));
    expect(buildSquadReview(mixed, squad, []).stories).toEqual(["최고 경기는 미라마 1등, 최저는 사녹 18등. 팀 킬은 8 대 8. 같은 팀 맞냐?"]);
    // 순위가 3판이어도 생존 시간이 모두 있는 판이 3판 미만이면 흑역사를 만들지 않는다.
    const thin = [1, 2, 3].map(i => ({ mapName:"Desert_Main", winPlace:10 + i, fullResult:{ team:squad.map(n => member(n, i === 3 && n === "Alpha" ? {timeSurvived:0} : {timeSurvived:100})) } }));
    expect(buildSquadReview(thin, squad, []).stories.join(" ")).not.toContain("5분도 못");
  });
  it("개인별 근거가 있는 별명만 한 번씩 주고 관계 드립은 반복하지 않는다", () => {
    const games = Array.from({length:6}, () => ({ winPlace:5, fullResult:{ team:[
      member("Alpha", {DBNOs:4, kills:3, damageDealt:400}),
      member("Bravo", {assists:3, revives:1}),
      member("Charlie", {kills:2, damageDealt:250, timeSurvived:1500}),
      member("Delta", {revives:2, kills:1, damageDealt:150, timeSurvived:600}),
    ] } }));
    const review = buildSquadReview(games, squad, []);
    review.links.push({kind:"revive", from:"Delta", to:"Bravo", count:3, matches:4}, {kind:"revive", from:"Bravo", to:"Delta", count:2, matches:4});
    const { praise, pair, awards } = squadContributions(review);
    expect(praise.get("Alpha")).toMatch(/^포복 훈련 교관\. [^\d]+$/);
    expect(praise.get("Bravo")).toMatch(/^어시스트 공장장\. /);
    expect(praise.get("Delta")).toMatch(/^전담 구급대원\. /);
    expect(praise.get("Charlie")).toMatch(/^끝까지 살아남기\. [^\d]+$/);
    expect(praise.get("Delta")).toContain("관측 4판 기준");
    // 양쪽 소생이 이미 개인 칭찬에 쓰였으면 팀 화제로 다시 꺼내지 않는다.
    expect(pair).not.toContain("서로");
    expect(awards.map(a => a.stat)).toEqual(["적 기절 24회 팀 최다", "어시스트 18회 팀 최다", "소생 12회 팀 최다", "평균 생존 25분 00초 팀 최장"]);
    expect(new Set(awards.map(a => a.name)).size).toBe(4);
  });
  it("네 명의 관계와 공동 1위 문구가 한 보고서에서 겹치지 않는다", () => {
    const games = Array.from({length:4}, () => ({ fullResult:{ team:squad.map(n => member(n, {assists:n === "Delta" ? 0 : 1, DBNOs:0})) } }));
    const strip = (line: string) => line.replace(/Alpha|Bravo|Charlie|Delta|\d+/g, "#");
    for (const kind of ["revive", "trade", "smoke"] as const) {
      const review = buildSquadReview(games, squad, []);
      review.links = squad.map((from, i) => ({kind, from, to:squad[(i + 1) % 4], count:2, matches:4}));
      const first = squadContributions(review);
      const lines = squad.map(name => first.praise.get(name)!);
      expect(new Set(lines.map(line => strip(line.split("관측")[1]))).size).toBe(4);
      expect(new Set(lines.map(line => strip(line.split("관측")[0]))).size).toBe(first.awards.length + 1);
      expect(lines.join()).not.toMatch(/[{}]/);
      expect(squadContributions(review)).toEqual(first);
    }
  });
  it("기록이 다르면 끝 문장이 달라지고 AI 캐시 키에 쓰는 원문은 바뀌지 않는다", () => {
    for (const fixed of ["두 판 다 네가 한 거 맞지?", "같은 팀 맞냐?"]) {
      const lines = Array.from({length:20}, (_, i) => varyReportTail(`최고 기록 ${i}. ${fixed}`));
      expect(new Set(lines.map(line => line.replace(/^최고 기록 \d+\. /, ""))).size).toBe(4);
      expect(lines.every((line, i) => line.startsWith(`최고 기록 ${i}. `))).toBe(true);
    }
    expect(varyReportTail("론도만 가면 사람이 바뀌네.")).toBe("론도만 가면 사람이 바뀌네.");
  });
  it("별도 특기가 있어도 공동 1위 기록을 남기고 미수상자를 조롱하지 않는다", () => {
    const games = Array.from({length:4}, () => ({fullResult:{team:[
      member("Alpha",{DBNOs:4}), member("Bravo",{revives:3}),
      member("Charlie",{assists:3}), member("Delta",{assists:3}),
    ]}}));
    const review = buildSquadReview(games,squad,[]);
    const {awards,praise} = squadContributions(review);
    expect(awards).toHaveLength(4);
    expect(awards.filter(a => a.stat.includes("어시스트 12회 공동 1위")).map(a=>a.name)).toEqual(["Charlie","Delta"]);
    expect(praise.get("Delta")).toContain("공동 1위");
    review.members[0].assists = null;
    expect(squadContributions(review).awards.some(a => a.stat.includes("어시스트"))).toBe(false);
  });
  it("개인 최고와 0킬 0딜 반전을 구분하고 결측치를 0으로 해석하지 않는다", () => {
    const games = [1,7,12].map((winPlace,i) => ({winPlace,mapName:"론도",fullResult:{team:[
      member("Alpha",{kills:i ? 0 : 5,damageDealt:i ? 0 : 610}),
      member("Bravo",{kills:0,damageDealt:i ? 100 : 421}),
    ]}}));
    const highlights = () => buildSquadReview(games,names,[]).members.map(m=>m.highlight);
    expect(highlights()[0]).toContain("론도 치킨 판에서 5킬");
    expect(highlights()[0]).toContain("론도 7등 판에선 0킬 0딜");
    expect(highlights()[1]).toContain("피해량 421");
    expect(highlights()[1]).not.toContain("0딜");
    games[1].fullResult.team[1].damageDealt = 0;
    expect(highlights().filter(line => line.includes("0킬 0딜"))).toHaveLength(1);
    games[1].fullResult.team.pop();
    expect(highlights()[1]).toBe("");
  });
  it("딜과 킬 비중이 모두 공평하면 인간 저울로 부른다", () => {
    const games = Array.from({length:5}, () => ({ winPlace:3, fullResult:{ team:[
      member("Alpha", {kills:3, damageDealt:300}), member("Bravo", {kills:2, damageDealt:210}),
      member("Charlie", {kills:2, damageDealt:250}), member("Delta", {kills:1, damageDealt:240}),
    ] } }));
    expect(squadContributions(buildSquadReview(games, squad, [])).praise.get("Charlie")).toMatch(/^인간 저울\. [^\d]+$/);
  });
  it("화력 집중 장면은 누가 어느 적을 맞혔는지 단정하지 않는다", () => {
    const clip = buildSquadReview(matches, names, [{...scene, type:"focus_fire_success"}]).clip!;
    expect(clip.fact).toBe("에란겔 18:32 · 10초 안에 서로 다른 적 2명 이상 기절 또는 처치");
    // 장면은 기절·처치 기록만 보므로 총격, 피해, 사람별 분담을 말하지 않는다.
    expect(`${clip.fact} ${clip.question}`).not.toMatch(/총|피해|맞|각자|다들|쐈/);
  });
});

describe("조합 고유 마무리와 문구 반복", () => {
  const review = (over: (name: string, game: number) => { DBNOs?: number; assists?: number; kills?: number; revives?: number }, events: Parameters<typeof buildSquadReview>[2] = [], places = [4, 6, 7, 8]) =>
    buildSquadReview(places.map((winPlace, i) => ({ winPlace, mapName:"론도", fullResult:{ team:squad.map(n => member(n, over(n, i))) } })), squad, events);
  const seeds = Array.from({length:30}, (_, i) => `seed-${i}`);

  it("단독 1위인 기절·소생 기록으로 두 사람을 짝짓고, 한 사람이면 한 사람만 부른다", () => {
    const pair = review(n => n === "Alpha" ? {DBNOs:4} : n === "Bravo" ? {revives:2} : {});
    const solo = review(n => n === "Alpha" ? {DBNOs:4, revives:2} : {});
    for (const style of ["spicy", "mild"] as const) for (const seed of seeds) {
      expect(squadSignature(pair, style, seed)).toMatch(/Alpha.*Bravo/);
      // 어느 팀에나 붙는 말이 아니라 두 사람의 실제 횟수를 담는다.
      expect(squadSignature(pair, style, seed)).toMatch(/16번.*8번/);
      expect(squadSignature(solo, style, seed)).toMatch(/16번.*8번/);
      expect(squadSignature(solo, style, seed)).not.toContain("?.");
      expect(squadSignature(solo, style, seed)).not.toMatch(/Bravo|Charlie|Delta/);
      expect(squadSignature(pair, style, seed)).not.toMatch(/[{}]|undefined/);
    }
  });
  it("두 사람의 최고 판이 있으면 장면을 쓰고, 이름이 같은 판은 한 장면으로 묶지 않는다", () => {
    const at = (alpha: number, bravo: number) => review((n, i) => n === "Alpha" ? {DBNOs:4, kills:i === alpha ? 5 : 1} : n === "Bravo" ? {revives:2, kills:i === bravo ? 4 : 1} : {}, [], [1, 3, 8, 9]);
    for (const style of ["spicy", "mild"] as const) for (const seed of seeds) {
      expect(squadSignature(at(0, 1), style, seed)).toMatch(/Alpha.*론도 치킨 판.*Bravo.*론도 3등 판/);
      // 같은 두 사람이라도 두 판의 결과가 다르면 마지막 말이 달라진다.
      expect(squadSignature(at(1, 0), style, seed)).not.toMatch(/두 번의 치킨|맛집|뭐부터|치킨만 쏙|본편은|우승은 아니어도/);
      expect(squadSignature(at(0, 0), style, seed)).toMatch(/Alpha.*론도 치킨 판.*Bravo.*소생 8번/);
      expect(squadSignature(at(2, 1), style, seed)).toMatch(/16번.*8번/);
    }
  });
  it.each(["spicy", "mild"])("팀 지표가 없어도 조합 기록으로 총평을 쓰고, 그것도 없으면 기존 마무리를 쓴다: %s", (coachingStyle) => {
    const run = (value: typeof source, data: ReturnType<typeof review>) => applySquadEvidencePolicy({...value, overallOpinion:value.overallOpinion || "총평"}, {}, null, undefined, [], {review:data, coachingStyle, teamMode:"duo"});
    const base = review(() => ({}));
    const pair = {...base, links:[], stories:[], members:base.members.slice(0, 2).map((m, i) => ({...m, highlight:"", knocks:i ? 4 : 7, revives:i ? 3 : 0}))};
    const result = run(source, pair);
    expect(result.overallOpinion).toMatch(/Alpha.*7번.*Bravo.*3번/);
    expect(run(result, pair)).toEqual(result);
    const none = {...pair, members:pair.members.map(m => ({...m, knocks:0, revives:0}))};
    expect(run(source, none).overallOpinion).toBe("총평");
    expect(run({...source, overallOpinion:"해당 평가는 행동 근거가 부족해 보류합니다."}, none).overallOpinion)
      .toBe(coachingStyle === "spicy" ? "기록부는 여기까지야." : "다음 경기에서도 지금의 호흡을 이어가 보세요.");
  });
  it("공동 1위는 최다라고 부르지 않고, 4등 밖의 판은 대표작으로 치켜세우지 않는다", () => {
    const tie = (n: string) => n === "Alpha" || n === "Bravo" ? {DBNOs:4, revives:2} : {};
    expect(squadSignature(review(tie), "spicy", "a")).toBeNull();
    expect(squadSignature(review((n, i) => ({...tie(n), kills:n === "Charlie" && i === 0 ? 5 : 1})), "spicy", "a")).toContain("Charlie의 론도 4등 판");
    expect(squadSignature(review((n, i) => ({...tie(n), kills:n === "Charlie" && i === 1 ? 5 : 1})), "spicy", "a")).toBeNull();
    expect(squadSignature(review(n => n === "Alpha" ? {DBNOs:4} : {}), "spicy", "a")).toContain("Alpha");
  });
  it("착한맛은 이겨 낸 장면을 먼저 인정하고 전원이 쓰러진 장면은 꺼내지 않는다", () => {
    const win = review(() => ({}), [{...scene, type:"clutch_recovery"}]);
    expect(squadSignature(win, "mild", "a")).toMatch(/^에란겔 18:32, 여러 아군이 쓰러진 뒤에도 .+입니다\.$/);
    expect(squadSignature(review(() => ({}), [scene]), "mild", "a")).toBeNull();
  });
  it("같은 표본에서 살리고 복수까지 했으면 한 문장으로 묶고, 표본이 다르면 묶지 않는다", () => {
    const base = review(() => ({}));
    const link = {from:"Alpha", to:"Bravo", count:2, matches:4};
    const joined = squadContributions({...base, links:[{...link, kind:"revive"}, {...link, kind:"trade", count:3}]}).praise.get("Alpha")!;
    expect(joined).toContain("Bravo 소생 2회에 Bravo 눕힌 적 30초 안 처치도 3회");
    // 횟수만 알고 순서는 모른다.
    expect(joined).not.toMatch(/살려 놓고|까지|다음|먼저/);
    expect(squadContributions({...base, links:[{...link, kind:"trade", count:3}, {...link, kind:"revive"}]}).praise.get("Alpha")).toBe(joined);
    expect(squadContributions({...base, links:[{...link, kind:"revive"}, {...link, kind:"trade", matches:3}]}).praise.get("Alpha")).not.toContain("전담이네");
  });
  it("별명 없는 팀원과 7킬 이상 기록에만 한마디를 붙이고 착한맛은 도운 기록 하나만 고른다", () => {
    const data = review((n, i) => n === "Alpha" ? {DBNOs:4, kills:i ? 1 : 9} : n === "Bravo" ? {assists:4, revives:2, kills:i ? 1 : 4} : n === "Charlie" ? {kills:i ? 1 : 3} : {});
    const { praise } = squadContributions(data);
    expect(praise.get("Alpha")).toMatch(/9킬\. .+/);
    expect(praise.get("Bravo")).toMatch(/4킬\.$/);
    expect(praise.get("Charlie")).toMatch(/3킬\. .+/);
    const mild = squadMildPraise(data).get("Bravo")!;
    expect(mild).toContain("소생 8회로 팀 최다입니다.");
    expect(mild).not.toMatch(/어시스트| · /);
  });
  it("같은 유형의 장면도 기록이 다르면 다른 말로 받고 금전·보험 농담은 쓰지 않는다", () => {
    const events = seeds.map((_, i) => ({...scene, displayTime:`${i}:10`}));
    const lines = events.map(event => {
      const { clip } = review(() => ({}), [event]);
      return varyReportTail(`${clip!.fact}. ${clip!.question}`).replace(/^.*사망\. /, "");
    });
    expect(new Set(lines).size).toBe(4);
    const all = seeds.flatMap(seed => {
      const names = squad.map(n => n + seed);
      const value = buildSquadReview([4, 6, 7, 8].map(winPlace => ({ winPlace, mapName:"론도", fullResult:{ team:names.map((n, i) => member(n, i === 0 ? {DBNOs:4} : i === 1 ? {assists:4} : i === 2 ? {revives:2, timeSurvived:100} : {})) } })), names, []);
      value.links = names.map((from, i) => ({kind:(["revive", "trade", "focus", "smoke"] as const)[i], from, to:names[(i + 1) % 4], count:2, matches:4}));
      const { praise, pair } = squadContributions(value);
      return [...praise.values(), pair, ...value.stories.map(varyReportTail), squadSignature(value, "spicy", seed)];
    });
    expect(all.join(" ")).not.toMatch(/영수증|보험|정산|청구|장부|더치페이|이자|지분|도장|치킨값/);
  });
});

describe("매운맛 반복 부진과 불명예 시상식", () => {
  const games = (short: number, empty: number, second = 0) => Array.from({length:10}, (_,i) => ({
    winPlace:i < second ? 2 : 8,
    fullResult:{team:[member("Alpha", {timeSurvived:i < short ? 179 : 180, kills:i < empty ? 0 : 1, damageDealt:i < empty ? 0 : 40}),member("Bravo")]},
  }));
  const report = (rows: ReturnType<typeof games>, style = "spicy", input = source) =>
    applySquadEvidencePolicy(input, {}, null, undefined, profiles, {review:buildSquadReview(rows,names,[]),coachingStyle:style});
  it("반복과 강한 지적 경계, 180초, 누락과 0킬 0딜을 구분한다", () => {
    expect(report(games(3,3)).memberFeedbacks[0].fault).toBe("");
    // 불명예상은 4판 이상이면서 60% 이상일 때만 준다. 경기 수가 늘어도 횟수만으로 주지 않는다.
    for (const count of [4, 5]) {
      expect(report(games(count,0)).memberFeedbacks[0].fault).toContain(`10판 중 ${count}판은 생존 3분 미만`);
      expect(report(games(count,0))).not.toHaveProperty("roasts");
      expect(report(games(0,count))).not.toHaveProperty("roasts");
    }
    expect(report(games(3,3).slice(0,5))).not.toHaveProperty("roasts");
    const short = report(games(6,0));
    expect(short.roasts?.[0].title).toBe("낙하산 전문가");
    const rows = games(0,6);
    expect(report(rows).roasts?.[0].title).toBe("총기 상태 S급");
    rows[0].fullResult.team[0].damageDealt = NaN;
    expect(report(rows).roasts).toBeUndefined();
    rows.splice(4);
    expect(report(rows).memberFeedbacks[0].fault).toBe("");
  });
  it("부진 두 가지와 준우승이 겹쳐도 개인상은 하나만 주고 착한맛과 캐시를 분리한다", () => {
    const rows = games(6,5,3);
    const first = report(rows);
    expect(first.roasts?.map(a=>a.title)).toEqual(["낙하산 전문가","치킨 냄새만 맡은 상"]);
    expect(first.memberFeedbacks[0].fault).toMatch(/3분 미만.*0킬 0딜/);
    expect(first.memberFeedbacks[0].advice).toContain("핑");
    expect(report(rows,"spicy",first)).toEqual(first);
    expect(report(rows,"mild",first)).not.toHaveProperty("roasts");
    expect(report(games(0,0,2),"spicy",first)).not.toHaveProperty("roasts");
  });
  it("강한 지적은 반복이 뚜렷한 개인 기록에만 적용한다", () => {
    const rows = games(0,0);
    rows.forEach(row => {row.fullResult.team[0].timeSurvived = 600;});
    const run = (record: Partial<import("@/lib/pubg-analysis/squadMemberRecords").SquadMemberRecords>) =>
      applySquadEvidencePolicy(source, {}, null, undefined, [{name:"Alpha", records:{...profiles[0].records,...record}},profiles[1]],
        {review:buildSquadReview(rows,names,[]),coachingStyle:"spicy"});
    expect(run({firstDeaths:{matches:10,count:6}}).roasts?.[0].title).toBe("최단 생존 챔피언");
    expect(run({farFromTeam:{count:3,measured:5}}).roasts?.[0].title).toBe("전국 일주상");
    expect(run({initiative:{successes:3,attempts:12,matches:2}}).roasts).toBeUndefined();
    expect(run({initiative:{successes:3,attempts:12,matches:3}}).roasts?.[0].title).toBe("선빵 후근심상");
    expect(run({damage:{matches:10,avg:40,baseline:300}}).roasts?.[0].title).toBe("자연인상");
    const low = run({firstDeaths:{matches:10,count:4},damage:{matches:10,avg:40,baseline:100}});
    expect(low.roasts).toBeUndefined();
    expect(low.memberFeedbacks[0].fault).toMatch(/10판 중 4판.*평균 딜 40/);
  });
});
