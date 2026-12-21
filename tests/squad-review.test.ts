import { describe, expect, it } from "vitest";
import { buildSquadReview, squadContributions, squadMapLabel } from "@/lib/pubg-analysis/squadReview";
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
const member = (name: string, over: Record<string, number> = {}) =>
  ({name, DBNOs:1, assists:1, kills:2, damageDealt:200, revives:0, timeSurvived:1200, ...over});

describe("팀 장면과 경기별 기여", () => {
  it("실제 장면과 표본을 연결하고 두 팀원의 행동 관계는 짧은 미션으로 제시한다", () => {
    const review = buildSquadReview(matches, names, [scene]);
    const run = (value: typeof source) => applySquadEvidencePolicy(value, {}, null, undefined, profiles, {review, coachingStyle:"spicy", teamMode:"duo"});
    const result = run({...source, summary:"독립운동가 납셨네. 오늘 기록을 봐."});
    expect(result.summary).toBe("오늘 기록을 봐.");
    expect(result.coaching).toContain("에란겔 18:32");
    expect(result.coaching).toContain("기절 최다 Alpha, 어시스트 최다 Bravo");
    // 생존 시간으로 첫 교전·퇴로를 묻는 고정 숙제와 우승/비우승 비교는 쓰지 않는다.
    expect(result.coaching).not.toMatch(/전멸|전원 사망|독립운동가|같은 경로|두 판을 골라|비우승|빠질 길/);
    expect(result.memberFeedbacks[0].praise).toContain("포복 훈련 교관: 적 기절 12회");
    expect(result.memberFeedbacks[1].praise).toContain("어시스트 12회");
    expect(result.overallOpinion).toContain("오늘의 시상식: 포복 훈련 교관 Alpha, 어시스트 장부 관리인 Bravo.");
    expect(result.overallOpinion.match(/오늘의 시상식/g)).toHaveLength(1);
    expect(run(result)).toEqual(result);
    const input = {review, groupKey:"Bravo", nickname:"Alpha", stats:{}, scores:{}, roleProfiles:profiles};
    expect(buildSquadAiCoachingPrompt(input).prompt).toContain("에란겔 18:32");
    expect(buildSquadAiCoachingPrompt({...input, coachingStyle:"mild"}).prompt).not.toContain("에란겔 18:32");
    // 착한맛은 장면·시상식을 붙이지 않는다.
    const mild = applySquadEvidencePolicy(source, {}, null, undefined, profiles, {review, coachingStyle:"mild", teamMode:"duo"});
    expect(JSON.stringify(mild)).not.toMatch(/에란겔 18:32|시상식|포복 훈련 교관/);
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
    expect(result.memberFeedbacks[1].advice).toBe("5판 중 5분 넘긴 판은 2판, 팀에서 제일 먼저 로비 간 판은 1판. 다음 판 미션: 5분 넘기고 로비는 제일 늦게 가기.");
    expect(result.coaching).toBe("");
    const tie = buildSquadReview(matches, names, []);
    tie.members[0].knocks = tie.members[1].knocks;
    expect(squadContributions(tie).pair).toBe("");
    expect(squadContributions(buildSquadReview(matches.slice(0,2), names, [])).praise.size).toBe(0);
  });
  it("맵별 반전과 흑역사를 실제 경기에서 고르고 원인은 붙이지 않는다", () => {
    const games = [
      ...[1, 1, 3, 4, 12].map(winPlace => ({ mapName:"Neon_Main", winPlace, fullResult:{ team:squad.map(n => member(n)) } })),
      ...[15, 9, 20, 6].map((winPlace, i) => ({ mapName:"Baltic_Main", winPlace, fullResult:{ team:squad.map(n => member(n, i < 3 && n === "Delta" ? {timeSurvived:200} : {})) } })),
    ];
    const { stories } = buildSquadReview(games, squad, []);
    expect(stories[0]).toBe("론도 5판 중 TOP4 4번, 치킨 2번. 론도만 가면 사람이 바뀌네.");
    expect(stories[1]).toContain("에란겔 4판 중 3판은 누군가 5분도 못 버텼어.");
    expect(stories.join(" ")).not.toMatch(/때문|퇴로|첫 교전|Delta/);
    // 맵 이야기가 없으면 최고·최저 경기로 반전을 만든다.
    const mixed = [1, 18, 7].map((winPlace, i) => ({ mapName:["Desert_Main", "Savage_Main", "Tiger_Main"][i], winPlace, fullResult:{ team:squad.map(n => member(n)) } }));
    expect(buildSquadReview(mixed, squad, []).stories).toEqual(["최고 경기는 미라마 1등, 최저는 사녹 18등. 같은 팀 맞냐?"]);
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
    const { praise, pair, ceremony } = squadContributions(review);
    expect(praise.get("Alpha")).toContain("포복 훈련 교관: 적 기절 24회로 팀 최다.");
    expect(praise.get("Bravo")).toContain("어시스트 장부 관리인: 어시스트 18회로 팀 최다.");
    expect(praise.get("Delta")).toContain("전담 구급대원: 소생 12회로 팀 최다.");
    expect(praise.get("Charlie")).toMatch(/^로비 지각생: 평균 생존 25분으로 팀 최장/);
    expect(praise.get("Delta")).toContain("관측 4판 기준");
    // 양쪽 소생이 이미 개인 칭찬에 쓰였으면 팀 화제로 다시 꺼내지 않는다.
    expect(pair).not.toContain("서로");
    expect(ceremony).toBe("오늘의 시상식: 포복 훈련 교관 Alpha, 어시스트 장부 관리인 Bravo, 전담 구급대원 Delta, 로비 지각생 Charlie.");
    const titles = ceremony.match(/(포복 훈련 교관|어시스트 장부 관리인|전담 구급대원|로비 지각생|인간 더치페이)/g)!;
    expect(new Set(titles).size).toBe(titles.length);
  });
  it("딜과 킬 비중이 모두 공평하면 인간 더치페이로 부른다", () => {
    const games = Array.from({length:5}, () => ({ winPlace:3, fullResult:{ team:[
      member("Alpha", {kills:3, damageDealt:300}), member("Bravo", {kills:2, damageDealt:210}),
      member("Charlie", {kills:2, damageDealt:250}), member("Delta", {kills:1, damageDealt:240}),
    ] } }));
    expect(squadContributions(buildSquadReview(games, squad, [])).praise.get("Charlie")).toBe("인간 더치페이: 딜 25%, 킬 25%. 치킨 나눌 때 저울 들고 오는 타입이네.");
  });
});
