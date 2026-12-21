import { describe, expect, it } from "vitest";
import { buildSquadReview, squadContributions } from "@/lib/pubg-analysis/squadReview";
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

describe("팀 장면과 경기별 기여", () => {
  it("실제 장면과 표본을 연결하고 두 팀원의 행동 관계는 질문으로만 제시한다", () => {
    const review = buildSquadReview(matches, names, [scene]);
    const run = (value: typeof source) => applySquadEvidencePolicy(value, {}, null, undefined, profiles, {review, coachingStyle:"spicy", teamMode:"duo"});
    const result = run({...source, summary:"독립운동가 납셨네. 오늘 기록을 봐."});
    expect(result.summary).toBe("오늘 기록을 봐.");
    expect(result.coaching).toContain("에란겔 18:32");
    expect(result.coaching).toContain("우승 3판 중 0판, 비우승 3판 중 3판");
    expect(result.coaching).toContain("기절 최다는 Alpha, 어시스트 최다는 Bravo");
    expect(result.coaching).not.toMatch(/전멸|전원 사망|독립운동가/);
    expect(result.memberFeedbacks[0].praise).toContain("적 기절 12회");
    expect(result.memberFeedbacks[1].praise).toContain("어시스트 12회");
    expect(run(result)).toEqual(result);
    const input = {review, groupKey:"Bravo", nickname:"Alpha", stats:{}, scores:{}, roleProfiles:profiles};
    expect(buildSquadAiCoachingPrompt(input).prompt).toContain("에란겔 18:32");
    expect(buildSquadAiCoachingPrompt({...input, coachingStyle:"mild"}).prompt).not.toContain("에란겔 18:32");
  });
  it("누락, 동률, 소표본과 낮은 신뢰도는 억지로 채우지 않는다", () => {
    const partial = structuredClone(matches);
    partial[0].fullResult.team.pop();
    const review = buildSquadReview(partial, names, [{...scene, confidence:"low"}]);
    expect(review.clip).toBeNull();
    expect(review.comparison).toBe("");
    expect(squadContributions(review).praise.size).toBe(0);
    const result = applySquadEvidencePolicy(source, {}, null, undefined, profiles, {review, coachingStyle:"spicy"});
    expect(result.memberFeedbacks[1].advice).toContain("생존 5분 이상은 5판 중 2판");
    const tie = buildSquadReview(matches, names, []);
    tie.members[0].knocks = tie.members[1].knocks;
    expect(squadContributions(tie).pair).toBe("");
    expect(squadContributions(buildSquadReview(matches.slice(0,2), names, [])).praise.size).toBe(0);
  });
});
