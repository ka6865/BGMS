import { describe, expect, it } from "vitest";
import { applySquadEvidencePolicy, listReplacedSquadFields } from "@/lib/pubg-analysis/squadAiEvidence";

// 살리지 않는 것이 맞는 상황이 많아, 소생률은 실제 값이 맞아도 문장에 남기지 않는다.
const STATS = {
  avgIsolation: null, avgTradeLatency: 12409, totalSmokeRescues: 3, totalRevives: 14,
  avgCoverRate: null, totalTeamWipes: null, totalTeammateKnocks: 30, totalTradeKills: 2,
};

const run = (strength: string) =>
  applySquadEvidencePolicy(
    { summary: "", strength, weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [] },
    STATS, null, {}, [], {},
  ) as { strength: string };

describe("소생·연막의 비율과 능력 평가", () => {
  it.each([
    "아군 기절 30회 중 14회 부활 성공률 46.7%, 전체 팀 평균 34.1%로 평균보다 높습니다.",
    "부활 성공률 58.0%로 평균보다 높습니다.",
    "소생 비율이 높습니다.",
    "소생 능력이 우수합니다.",
    "연막 구출 실력이 훌륭합니다.",
  ])("측정값이 맞아도 지운다: %s", (sentence) => {
    expect(run(sentence).strength).toBe("");
  });

  it("횟수만 말하는 문장은 그대로 두고 여러 번 적용해도 같다", () => {
    const once = run("연막 구출 성공 기록이 3회입니다. 아군 기절 30회 중 14회를 살렸습니다. 소생 능력이 우수합니다.");
    expect(once.strength).toBe("연막 구출 성공 기록이 3회입니다. 아군 기절 30회 중 14회를 살렸습니다.");
    expect(run(once.strength).strength).toBe(once.strength);
  });
});

describe("listReplacedSquadFields", () => {
  it("바뀐 칸 이름만 돌려주고 문장 내용은 담지 않는다", () => {
    const raw = { summary: "a", strength: "b", weakness: "", coaching: "", overallOpinion: "c", memberFeedbacks: [{ name: "X", praise: "p", fault: "f", advice: "d" }] };
    const processed = { ...raw, strength: "보류", memberFeedbacks: [{ name: "X", praise: "p", fault: "보류", advice: "d" }] };
    expect(listReplacedSquadFields(raw, processed)).toEqual(["strength", "memberFeedbacks[0].fault"]);
    expect(listReplacedSquadFields(raw, raw)).toEqual([]);
    expect(listReplacedSquadFields(null, undefined)).toEqual([]);
  });
});
