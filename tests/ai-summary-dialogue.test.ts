import { aggregateMatches } from "@/lib/pubg-analysis/matchAggregate";
import { duelCase, initiativeCase, pickSummaryCardScene } from "@/lib/pubg-analysis/aiSummaryScenes";
import { describe, expect, it } from "vitest";
import { buildSummaryCards, normalizeSummaryCardFinal, parseSummaryCards, summaryCardIntensity, summaryCardDebatePlan, type SummaryEvidenceInput } from "@/lib/pubg-analysis/aiSummaryCards";

const context = { contextId: "dialogue", gameMode: "squad", matchType: "competitive", tier: "B", userMatchCount: 5, benchmarkSampleCount: 40, filterVersion: 8, populationVersion: 1 };
const options = { sanitizeText: (value: string) => value, hasUnsupportedMode: () => false };

function metric(metricId: string, label: string, user: number, average: number, unit = ""): SummaryEvidenceInput {
  return { metricId, label, unit, userValue: `${user}${unit}`, userNumericValue: user, benchmarkValue: `${average}${unit}`, benchmarkNumericValue: average, benchmarkLabel: "동일 티어 평균", sampleCount: 40, userMatchCount: 5 };
}

// 화력만 보이는 단순한 카드 묶음. 첫 카드(화력)의 대사를 검사한다.
// damage는 비교 평균 대비 백분율이다. 비교 평균을 400으로 둬서 차이가 최소 의미 차이(20)를 넘게 한다.
function run(damage: number, cell: { spicyOpinion?: string; kindCounter?: string }, average = 400) {
  const cards = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], context, evidence: [metric("damage_average", "평균 화력", Number((damage * average / 100).toFixed(2)), average)] });
  const provider = {
    signature: "화력",
    debateIssues: cards.map((card, index) => ({
      topicId: card.topicId, evidenceIds: card.evidenceIds,
      kindOpinion: "기록을 확인했습니다.",
      spicyOpinion: index === 0 && cell.spicyOpinion ? cell.spicyOpinion : "다음 교전 후 기록을 확인해 봐.",
      ...(index === 0 && cell.kindCounter ? { kindCounter: cell.kindCounter } : {}),
    })),
    actionItems: [],
  };
  const result = normalizeSummaryCardFinal(provider, cards, options)!;
  return { cards, result, card: result.final.cards.find(card => card.topicId === "firepower")! };
}

describe("최근 요약 토론 대사 칸", () => {
  it("차이 크기로 놀림 강도를 정한다", () => {
    const strength = (damage: number) => summaryCardIntensity({ evidence: run(damage, {}).card.evidence }).roast;
    expect(strength(90)).toBe("weak");
    expect(strength(89.9)).toBe("mid");
    expect(strength(75)).toBe("mid");
    expect(strength(60)).toBe("mid");
    expect(strength(59.9)).toBe("strong");
    expect(strength(50)).toBe("strong");
  });

  it("규칙을 지킨 모델 반박을 쓰고 다시 정규화해도 같다", () => {
    const { cards, result, card } = run(75, { spicyOpinion: "다정 코치는 감싸 주겠지만 딜은 더 넣었어야지." });
    expect(card.winner).toBe("spicy");
    expect(card.spicyOpinion).toContain("다정 코치는 감싸 주겠지만 딜은 더 넣었어야지.");
    expect(card.counterOpinion).toBeTruthy();
    expect(result.dialogueAdoption.rebuttal.adopted).toBeGreaterThanOrEqual(1);
    expect(parseSummaryCards(result.final)?.[0].counterOpinion).toBe(card.counterOpinion);
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it.each([
    ["숫자", "딜이 25나 모자랐어."],
    ["비교 문구", "평균보다 한참 낮았어."],
    ["영어", "딜량이 완전 low 했어."],
    ["존댓말", "딜을 더 넣으셔야 합니다."],
  ])("반박에 %s이 있으면 차이 크기에 맞는 서버 한마디로 바꾼다", (_, spicyOpinion) => {
    const { card, result } = run(75, { spicyOpinion });
    expect(card.spicyOpinion).not.toContain(spicyOpinion);
    expect(card.spicyOpinion).toMatch(/^평균 화력은 비교 평균보다 낮아\./u);
    expect(result.dialogueAdoption.dropped.some(reason => reason.startsWith("firepower:rebuttal:"))).toBe(true);
    expect(card.analysisStatus).toBe("ready");
  });

  it("작은 차이에는 센 놀림 대사를 쓰지 않는다", () => {
    const { card, result } = run(90, { spicyOpinion: "딜량은 거의 관전 모드였어." });
    expect(card.spicyOpinion).not.toContain("관전");
    expect(result.dialogueAdoption.dropped).toContain("firepower:rebuttal:intensity");
  });

  it.each([
    "딜량은 거의 관전 모드였어.",
    "화력이 살짝 아쉬운데 조금 더 적극적으로 딜을 채워봐.",
    "화력이 조금 모자라는데, 딜량이 처지면 교전에서 이기기 어렵지.",
    "더 열심히 해봐.",
  ])("중간 격차는 과장하거나 축소하지 않고 다시 읽어도 같은 대사를 쓴다 (%s)", spicyOpinion => {
    const { cards, card, result } = run(296.4 / 339.07 * 100, { spicyOpinion }, 339.07);
    expect(card.kindOpinion).toContain("비교 평균보다 낮습니다");
    expect(card.spicyOpinion).not.toContain(spicyOpinion);
    expect(card.spicyOpinion).toMatch(/딜량|딜 차이/);
    expect(card.spicyOpinion).toContain("거리와 상대 위치");
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it("한 요약에서 같은 반박을 반복하면 뒤 카드는 지표별 대사를 쓴다", () => {
    const cards = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], context, evidence: [
      metric("damage_average", "평균 화력", 300, 400), metric("pressure_index", "평균 압박 지수", 6, 8),
    ] });
    const provider = { signature: "화력", actionItems: [], debateIssues: cards.map((card, index) => ({
      topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.",
      spicyOpinion: index ? "포장지는 내가 뜯을게!" : "포장지는 내가 뜯을게.",
    })) };
    const result = normalizeSummaryCardFinal(provider, cards, options)!;
    expect(result.final.cards[0].spicyOpinion).toContain("포장지는");
    expect(result.final.cards[1].spicyOpinion).not.toContain("포장지는");
    expect(result.dialogueAdoption.dropped).toContain("initiative:rebuttal:duplicate");
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
  });

  it.each(["킬 스틸만 노리는 건 아니지?", "허공에 총알만 뿌리다 빗맞히는 거 아니야?", "상대를 맞추질 못하는데 엿보기만 하면 로비가 집인 줄 알겠네."])("화력만으로 행동을 추측하지 않는다 %s", spicyOpinion => {
    expect(run(50, { spicyOpinion }).card.spicyOpinion).not.toContain(spicyOpinion);
  });

  it("모두 유리한 카드의 반박은 인정할 때만 쓴다", () => {
    expect(run(150, { spicyOpinion: "이번엔 내가 한발 물러날게." }).card.spicyOpinion).toContain("이번엔 내가 한발 물러날게.");
    expect(run(150, { spicyOpinion: "인정 못 해." }).card.spicyOpinion).not.toContain("인정 못 해");
    expect(run(150, { spicyOpinion: "그래도 다음엔 더 잘해야지." }).card.spicyOpinion).not.toContain("그래도 다음엔");
    expect(run(150, { spicyOpinion: "이건 인정할 수밖에 없네." }).card.spicyOpinion).toContain("이건 인정할 수밖에 없네.");
  });

  it("재반박은 모델 대사를 받지 않고 승자와 주제에 맞는 서버 문장을 쓴다", () => {
    // 매운맛 승이면 지적을 인정하고, 다정 승이면 물러서지 않는다.
    const spicyWin = run(50, { kindCounter: "지적하신 부분을 새겨듣고 다음 판에는 꼭 보완하겠습니다." });
    expect(spicyWin.card.winner).toBe("spicy");
    expect(spicyWin.card.counterOpinion).not.toContain("보완하겠습니다");
    expect(spicyWin.card.counterOpinion).toMatch(/인정|맞아요|아쉬웠/u);
    expect(spicyWin.card.counterOpinion).toMatch(/화력|딜|사격/u);
    const kindWin = run(150, { kindCounter: "앞으로도 이 좋은 흐름을 계속 이어가겠습니다." });
    expect(kindWin.card.winner).toBe("kind");
    expect(kindWin.card.counterOpinion).not.toContain("이어가겠습니다");
    expect(kindWin.card.counterOpinion).not.toMatch(/인정|아쉬웠/u);
    expect(kindWin.result.dialogueAdoption.dropped.some(reason => reason.includes(":counter:"))).toBe(false);
    // 판정이 없는 카드에는 재반박이 없다.
    expect(run(100, {}).card.counterOpinion).toBeUndefined();
  });

  it("재반박 서버 문장은 숫자·비교 문구·1인칭 다짐이 없다", () => {
    for (const damage of [40, 60, 160, 200]) {
      for (const contextId of ["a", "b", "c", "d", "e", "f"]) {
        const cards = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], context: { ...context, contextId }, evidence: [metric("damage_average", "평균 화력", damage, 100)] });
        const provider = { signature: "화력", debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: "다음 교전 후 기록을 확인해 봐." })), actionItems: [] };
        for (const card of normalizeSummaryCardFinal(provider, cards, options)!.final.cards) {
          if (!card.counterOpinion) continue;
          expect(card.counterOpinion).not.toMatch(/\d|평균|비교|(?<!좋)겠(?:습니다|어요)/u);
        }
      }
    }
  });

  it("같은 보류 사유는 지표 이름을 묶어 한 번만 쓴다", () => {
    const total = (metricId: string, label: string): SummaryEvidenceInput => ({ metricId, label, unit: "회", userValue: "3회", userNumericValue: 3, benchmarkValue: null, benchmarkNumericValue: null, benchmarkLabel: "동일 티어 평균", sampleCount: null, userMatchCount: 5, unavailableReason: "경기 수에 따라 늘어나는 합계라 비교 평균과 견주지 않습니다." });
    const cards = buildSummaryCards({ topics: ["유틸리티 활용", "화력", "포지셔닝"], context, evidence: [metric("damage_average", "평균 화력", 50, 100), total("utility_throws", "총 투척 횟수"), total("utility_smokes", "연막 사용")] });
    const provider = { signature: "화력", debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: "다음 교전 후 기록을 확인해 봐." })), actionItems: [] };
    const utility = normalizeSummaryCardFinal(provider, cards, options)!.final.cards.find(card => card.topicId === "utility");
    expect(utility?.evaluation).toContain("총 투척 횟수·연막 사용: 경기 수에 따라 늘어나는 합계라 비교 평균과 견주지 않습니다.");
    expect(utility?.evaluation.match(/합계라/gu)).toHaveLength(1);
  });

  it("근거 줄의 보류 사유에 지표 이름을 붙인다", () => {
    const held: SummaryEvidenceInput = { metricId: "counter_failure_rate", label: "3초 내 대응 실패율", unit: "%", userValue: "100%", userNumericValue: 100, benchmarkValue: null, benchmarkNumericValue: null, benchmarkLabel: "동일 티어 평균", sampleCount: null, userMatchCount: 4, numerator: 4, denominator: 4, unavailableReason: "내 관측이 4건이라 비교 평균과 견주지 않습니다." };
    const cards = buildSummaryCards({ topics: ["교전 주도권", "화력", "포지셔닝"], context, evidence: [metric("pressure_index", "평균 압박 지수", 2, 1), held] });
    const provider = { signature: "압박", debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: "다음 교전 후 기록을 확인해 봐." })), actionItems: [] };
    const initiative = normalizeSummaryCardFinal(provider, cards, options)!.final.cards.find(card => card.topicId === "initiative")!;
    expect(initiative.evaluation).toContain("3초 내 대응 실패율: 내 관측이 4건이라 비교 평균과 견주지 않습니다.");
  });
});

describe("최근 요약 토론 장면 근거", () => {
  it("맞대결이 없던 판을 제외하고 합산 승률과 경기별 사례를 구분한다", () => {
    const rows = [[2, 0], [0, 1], [2, 1], [0, 1], [1, 1], [0, 0]].map(([wins, losses], i) =>
      ({ matchId: String(i), duelStats: { wins, losses } }));
    const result = duelCase(rows, new Map(rows.map((m, i) => [m.matchId, i + 1])))?.text;
    expect(result).toContain("5경기");
    expect(result).toContain("9전 5승(55.6%)");
    expect(result).toContain("최근 1번째 판 2승 0패");
    expect(result).toContain("0승 1패");
    expect(duelCase(rows.slice(-2), new Map())).toBeUndefined();
  });
  const order = new Map([["a", 1], ["b", 2], ["c", 3], ["d", 4]]);
  const game = (matchId: string, initiativeSampleCount: number, initiative_rate: number) =>
    ({ matchId, initiativeSampleCount, initiative_rate, stats: { winPlace: 5 } });

  it("시도 수가 같은 두 경기를 최다 시도, 최신 순으로 고르고 순위는 숨긴다", () => {
    const rows = [game("d", 3, 100), game("b", 3, 0), game("a", 3, 67), game("c", 2, 50)];
    const text = initiativeCase("pressure", rows, order, aggregateMatches(rows));
    expect(text).toContain("11번 중 6번");
    expect(text).toContain("최근 1번째 판 2/3회 · 최근 2번째 판 0/3회");
    expect(text).not.toContain("등");
    const partial = [...rows.slice(0, 2), { matchId: "empty" }, { matchId: "zero", initiativeSampleCount: 0 }];
    expect(initiativeCase("pressure", partial, order, aggregateMatches(partial))).toContain("비교한 3경기");
    const tied = [game("a", 1, 0), game("b", 1, 100), game("c", 2, 50), game("d", 2, 50)];
    expect(initiativeCase("pressure", tied, order, aggregateMatches(tied))).toBeUndefined();
    expect(pickSummaryCardScene("initiative", "spicy", rows)).toBeNull();
  });

  it("반격 명중은 교전 수 대신 유효 경기로 집계하고 기존 데이터와 사격 중인 사례를 제외한다", () => {
    const reply = (within3sCount: number) => ({ tradeStats: {}, duelStats: { firstReplyEvidence: {
      version: 1, eligibleCount: 3, noReplyCount: 3 - within3sCount, within3sCount, latencySumMs: within3sCount * 500, unknownCount: 1, alreadyFiringCount: 2,
    } } });
    const rows = [reply(0), reply(2), { ...reply(0), tradeStats: undefined }, { tradeStats: {} }].map((row, i) => ({ ...row, matchId: String(i) }));
    expect(initiativeCase("counter_failure_rate", rows, order, aggregateMatches(rows))).toContain("2경기 중 1경기");
    expect(initiativeCase("reaction_latency", rows, order, aggregateMatches(rows))).toContain("명중한 1경기");
    const allHit = rows.slice(1, 2);
    expect(initiativeCase("counter_failure_rate", allHit, order, aggregateMatches(allHit))).toContain("1경기 모두 피격 후 3초 안에 반격을 명중한 기록이 한 번 이상");
    expect(initiativeCase("reaction_latency", allHit, order, aggregateMatches(allHit))).not.toContain("경기만");
    expect(initiativeCase("reaction_latency", rows.slice(0, 1), order, aggregateMatches(rows.slice(0, 1)))).toBeUndefined();
  });

  it("사망 시각이 같은 팀 경기에서만 위치와 상대 팀 수를 덧붙인다", () => {
    const match = { matchId: "a", gameMode: "squad", timeline: [{ type: "DIED", ts: 100000 }],
      matchReport: { death: { timeMs: 100000, nearestTeammateM: 35, teamsInLastMinute: 2 } } };
    const scene = () => pickSummaryCardScene("survival", "spicy", [match])?.text;
    expect(scene()).toContain("약 35m");
    expect(scene()).toContain("상대 2팀");
    match.gameMode = "solo-fpp";
    expect(scene()).not.toContain("팀");
    match.gameMode = "duo";
    match.matchReport.death.timeMs++;
    expect(scene()).not.toContain("팀");
  });

  it("재투입 대상이 본인이거나 알 수 없으면 장면을 생략하고 팀원만 복귀하면 유지한다", () => {
    const scene = (victim?: string) => pickSummaryCardScene("survival", "spicy", [{ matchId: "a", timeline: [
      { type: "DIED", ts: 10000, playerName: "Player" }, { type: "REDEPLOY", ts: 11000, victim, isMe: true },
    ] }]);
    expect(scene("player")).toBeNull();
    expect(scene()).toBeNull();
    expect(scene("ally")).not.toBeNull();
  });

  it("장면에 최근 몇 번째 판·맵·순위를 붙이고, 재투입된 사망은 경기가 끝난 장면으로 쓰지 않는다", async () => {
    const order = new Map([["m-new", 1], ["m-old", 3]]);
    const matches = [
      { matchId: "m-new", mapName: "Desert_Main", stats: { winPlace: 1 }, timeline: [{ type: "DIED", ts: 300000 }, { type: "RECALL", ts: 420000 }] },
      { matchId: "m-old", mapName: "Baltic_Main", stats: { winPlace: 12 }, timeline: [{ type: "DIED", ts: 600000 }] },
    ];
    expect(pickSummaryCardScene("survival", "spicy", matches, order)?.text).toBe("최근 3번째 판(에란겔, 12등) 10:00에 사망했습니다.");
  });

  it("정규화가 장면을 판정 난 카드에만 붙이고 다시 읽어도 유지한다", () => {
    const cards = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], context, evidence: [metric("damage_average", "평균 화력", 50, 100)] });
    const provider = { signature: "화력", debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: "다음 교전 후 기록을 확인해 봐." })), actionItems: [] };
    const scene = { matchId: "m1", clock: "1:00", text: "에란겔 경기 1:00 교전" };
    const result = normalizeSummaryCardFinal(provider, cards, { ...options, sceneFor: (topicId) => topicId === "firepower" ? scene : null })!;
    const firepower = result.final.cards.find(card => card.topicId === "firepower")!;
    expect(firepower.scene).toEqual(scene);
    expect(result.final.cards.filter(card => card.scene)).toHaveLength(1);
    expect(parseSummaryCards(result.final)?.find(card => card.topicId === "firepower")?.scene).toEqual(scene);
  });
});

describe("판정 없는 관측 카드의 두 코치 의견 (2026-12-06 운영 사례)", () => {
  const observed = (metricId: string, label: string, user: number, unit: string, extra: Partial<SummaryEvidenceInput> = {}): SummaryEvidenceInput => ({
    metricId, label, unit, userValue: `${user}${unit}`, userNumericValue: user,
    benchmarkValue: null, benchmarkNumericValue: null, benchmarkLabel: `동일 티어 평균 ${label}`, sampleCount: null, userMatchCount: 5, ...extra,
  });
  const build = (evidence: SummaryEvidenceInput[], gameMode = "squad") => {
    // 운영 카드처럼 세 주제 모두 관측값이 있게 기본 투척 기록을 둔다. 같은 지표를 넘기면 그 값을 쓴다.
    const base = [observed("utility_throws", "총 투척 횟수", 4, "회")].filter((item) => !evidence.some((row) => row.metricId === item.metricId));
    const cards = buildSummaryCards({ topics: ["1:1 결정력", "유틸리티 활용", "화력"], context: { ...context, gameMode }, evidence: [...evidence, ...base, metric("damage_average", "평균 화력", 300, 400)] });
    const provider = {
      signature: "화력",
      debateIssues: cards.map((card) => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: "다음 교전 후 기록을 확인해 봐." })),
      actionItems: [],
    };
    const result = normalizeSummaryCardFinal(provider, cards, options)!;
    expect(normalizeSummaryCardFinal(result.final, cards, options)?.final).toEqual(result.final);
    return (topicId: string) => result.final.cards.find((card) => card.topicId === topicId)!;
  };

  it("1:1 관측 카드는 보류 사유 대신 승패 기록을 두 말투로 나눠 말한다", () => {
    const card = build([observed("duel_win_rate", "1:1 교전 승률", 15 / 23 * 100, "%", { numerator: 15, denominator: 23, userValue: "65.2%" })])("duel");
    expect(card.winner).toBeNull();
    expect(card.kindOpinion).toBe("1:1 교전 23번 중 15번을 이겼습니다. 이긴 교전이 진 교전보다 많았습니다.");
    expect(card.spicyOpinion).toMatch(/^1:1 23번 붙어서 15번 이겼고 8번 졌어\. /u);
    expect(`${card.kindOpinion} ${card.spicyOpinion}`).not.toContain("보류");
  });

  it("전승이면 매운맛도 인정한다", () => {
    const card = build([observed("duel_win_rate", "1:1 교전 승률", 100, "%", { numerator: 6, denominator: 6 })])("duel");
    expect(card.spicyOpinion).toBe("1:1 6번 붙어서 전부 이겼어. 이건 할 말이 없네.");
  });

  it("합계만 있는 유틸리티 카드는 투척 기록과 점검으로 나눠 말한다", () => {
    const card = build([
      observed("duel_win_rate", "1:1 교전 승률", 50, "%", { numerator: 3, denominator: 6 }),
      observed("utility_throws", "총 투척 횟수", 5, "회"), observed("utility_smokes", "연막 사용", 2, "회"), observed("utility_lethal_throws", "피해형 투척", 3, "회"),
    ])("utility");
    expect(card.winner).toBeNull();
    expect(card.kindOpinion).toBe("투척물을 5회 던졌고, 그중 연막 2회, 피해형 투척 3회였습니다.");
    expect(card.spicyOpinion).toMatch(/^투척 5번 중 연막 2번, 피해형 투척 3번이야\. /u);
    expect(card.spicyOpinion).not.toContain("견주지");
  });

  describe("리뷰 반영 경계", () => {
    const duel = observed("duel_win_rate", "1:1 교전 승률", 50, "%", { numerator: 3, denominator: 6 });

    it("솔로 유틸리티 카드는 아군 구출 점검을 쓰지 않는다", () => {
      const card = build([duel, observed("utility_throws", "총 투척 횟수", 5, "회"), observed("utility_smokes", "연막 사용", 2, "회")], "solo")("utility");
      expect(card.spicyOpinion).not.toMatch(/아군|구출/u);
      expect(card.spicyOpinion).toMatch(/^투척 5번 중 연막 2번이야\. /u);
    });

    it("총 투척이 미측정이어도 따로 측정된 연막·피해형 투척을 말한다", () => {
      const card = build([duel,
        observed("utility_throws", "총 투척 횟수", 0, "회", { userValue: null, userNumericValue: null }),
        observed("utility_smokes", "연막 사용", 3, "회"), observed("utility_lethal_throws", "피해형 투척", 7, "회")])("utility");
      expect(card.kindOpinion).toBe("연막 3회, 피해형 투척 7회가 기록됐습니다.");
      expect(card.spicyOpinion).toMatch(/^연막 3번, 피해형 투척 7번이야\. /u);
    });

    it("표시값만 있는 행도 횟수로 읽는다", () => {
      const card = build([duel,
        observed("utility_throws", "총 투척 횟수", 5, "회", { userNumericValue: undefined }),
        observed("utility_smokes", "연막 사용", 2, "회", { userNumericValue: undefined })])("utility");
      expect(card.kindOpinion).toBe("투척물을 5회 던졌고, 그중 연막 2회였습니다.");
    });

    it("부분 합이 전체를 넘으면 그중으로 묶지 않는다", () => {
      const card = build([duel, observed("utility_throws", "총 투척 횟수", 3, "회"),
        observed("utility_smokes", "연막 사용", 4, "회"), observed("utility_lethal_throws", "피해형 투척", 1, "회")])("utility");
      expect(card.kindOpinion).toBe("투척물 3회, 연막 4회, 피해형 투척 1회가 따로 기록됐습니다.");
      expect(card.spicyOpinion).not.toContain("중 연막");
    });

    it("총 0회인데 부분 기록이 있으면 기록 없음이라고 하지 않고, 매운맛도 그중으로 묶지 않는다", () => {
      const zero = build([duel, observed("utility_throws", "총 투척 횟수", 0, "회"), observed("utility_smokes", "연막 사용", 2, "회")])("utility");
      expect(`${zero.kindOpinion} ${zero.spicyOpinion}`).not.toContain("없었");
      const over = build([duel, observed("utility_throws", "총 투척 횟수", 3, "회"),
        observed("utility_smokes", "연막 사용", 2, "회"), observed("utility_lethal_throws", "피해형 투척", 2, "회")])("utility");
      expect(over.spicyOpinion).toMatch(/^투척 3번, 연막 2번, 피해형 투척 2번이 따로 잡혔어\. /u);
    });

    it("피해형 투척만 관측되면 두 말투 모두 그 횟수를 말한다", () => {
      const card = build([duel,
        observed("utility_throws", "총 투척 횟수", 0, "회", { userValue: null, userNumericValue: null }),
        observed("utility_lethal_throws", "피해형 투척", 7, "회")])("utility");
      expect(card.kindOpinion).toBe("피해형 투척 7회가 기록됐습니다.");
      expect(card.spicyOpinion).toMatch(/^피해형 투척 7번이야\. /u);
    });

    it("정수가 아닌 교전 횟수로는 승패를 말하지 않는다", () => {
      const card = build([observed("duel_win_rate", "1:1 교전 승률", 62.5, "%", { numerator: 2.5, denominator: 4 })])("duel");
      expect(`${card.kindOpinion} ${card.spicyOpinion}`).not.toMatch(/2\.5번|1\.5번/u);
    });
  });
});

describe("기록에 맞춘 토론 질문", () => {
  it("보조 킬 지표로 화력의 판정을 바꾸지 않고 구버전·변조 질문은 기본 질문으로 표시한다", () => {
    const cards = buildSummaryCards({ topics: ["화력", "교전 주도권", "포지셔닝"], context, evidence: [
      metric("damage_average", "평균 화력", 250, 400), metric("kills_average", "평균 킬", 10, 1),
    ] });
    expect(cards[0].debateQuestion).toContain("낮았을까");
    expect(parseSummaryCards(cards)?.[0].debateQuestion).toBe(cards[0].debateQuestion);
    for (const debateQuestion of [undefined, "근거 없는 질문"]) {
      const parsed = parseSummaryCards([{ ...cards[0], debateQuestion }, ...cards.slice(1)]);
      expect(parsed?.[0].question).toBe(cards[0].question);
      expect(parsed?.[0].debateQuestion).toBeUndefined();
    }
  });

  it("엇갈리는 지표는 판정 방향을 우선하고 무승부는 중립 질문으로 둔다", () => {
    const card = (seconds: number) => buildSummaryCards({ topics: ["교전 주도권", "화력", "포지셔닝"], context, evidence: [
      { ...metric("initiative_rate", "선제 타격 성공률", 80, 60, "%"), numerator: 8, denominator: 10 },
      metric("pressure_index", "평균 압박 지수", 2.1, 3),
      metric("reaction_latency", "반격 시간", seconds, 1, "s"),
    ] })[0];
    expect(card(1.3).debateQuestion).toMatch(/부족|더 걸렸/);
    expect(card(1)).not.toHaveProperty("debateQuestion");
  });

  it("다정 코치도 압박과 승률로 태도나 개인 능력을 단정하지 않는다", () => {
    const cards = buildSummaryCards({ topics: ["교전 주도권", "1:1 결정력", "화력"], context, evidence: [
      metric("pressure_index", "평균 압박 지수", 4, 3),
      { ...metric("duel_win_rate", "1:1 교전 승률", 75, 50, "%"), numerator: 15, denominator: 20 },
    ] });
    const result = normalizeSummaryCardFinal({ signature: "압박", actionItems: [], debateIssues: cards.map(card => ({
      topicId: card.topicId, evidenceIds: card.evidenceIds, spicyOpinion: "이번 기록은 인정할게.",
      kindOpinion: card.topicId === "initiative" ? "전장에 적극적으로 개입했습니다." : "혼자서도 싸울 수 있는 실력이 증명됐습니다.",
    })) }, cards, options)!;
    for (const card of result.final.cards.slice(0, 2)) {
      expect(card.winner).toBe("kind");
      expect(card.kindOpinion).not.toMatch(/개입|실력/u);
    }
  });

  it.each([
    "다음 교전 후 기록을 확인해 봐.",
    "압박만 넣고 정작 선제 타격은 번번이 실패하고 있잖아.",
    "압박하면 뭐해, 번번이 선제 타격에 실패하는데.",
    "압박은 잘 줬어도 선제 타격은 한 번도 성공 못 했네.",
    "압박은 높아도 먼저 맞힌 교전은 모두 졌잖아.",
    "압박만 주고 실속은 다 놓쳤는데 그 숫자가 무슨 소용이야?",
    "맞고 나서 멍하니 서 있던 건 어쩔 거야?",
  ])("압박 우위와 선제 열세에 맞지 않는 반박을 대체한다: %s", spicyOpinion => {
    const cards = buildSummaryCards({ topics: ["교전 주도권", "화력", "포지셔닝"], context, evidence: [
      { ...metric("initiative_rate", "선제 타격 성공률", 60, 70, "%"), numerator: 6, denominator: 10 },
      metric("pressure_index", "평균 압박 지수", 3.6, 3),
    ] });
    expect(cards[0].debateQuestion).toContain("압박 지수는 높은데");
    const result = normalizeSummaryCardFinal({ signature: "압박", actionItems: [], debateIssues: cards.map(card => ({
      topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion: card.topicId === "initiative" ? spicyOpinion : "다음 교전 후 기록을 확인해 봐.",
    })) }, cards, options)!;
    const card = result.final.cards[0];
    expect(card.spicyOpinion).toContain("압박감");
    expect(card.counterOpinion).toContain("먼저 맞힌 교전");
    expect(parseSummaryCards(result.final)).not.toBeNull();
  });
});

describe("선제 성과와 반격, 교전 승률과 사망 순서를 구분하는 토론", () => {
  const cards = buildSummaryCards({ topics: ["교전 주도권", "1:1 결정력", "생존 운영"], context, evidence: [
    { ...metric("initiative_rate", "선제 타격 성공률", 60, 70, "%"), numerator: 6, denominator: 10 },
    metric("pressure_index", "평균 압박 지수", 3.6, 3),
    metric("duel_win_rate", "1:1 교전 승률", 43, 60, "%"),
    metric("death_phase", "평균 사망 페이즈", 4.6, 5.24),
  ] });
  const provider = { signature: "압박", actionItems: [], debateIssues: cards.map((card, i) => ({
    topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.",
    spicyOpinion: [
      "압박은 강해도 선제 타격이 처지는데 반격 타이밍부터 다시 배워야겠어.",
      "교전 상황마다 계속 밀려나는데 언제까지 근성 타령만 할 거야?",
      "살아남는 페이즈가 이 모양인데 매번 먼저 눕는 이유가 다 있지.",
    ][i],
  })) };
  const withCases = { ...options, matchCaseFor: () => "최근 두 경기의 선제 타격 기록",
    sceneFor: (id: string) => id === "survival" ? { matchId: "a", clock: "6:49", text: "6:49에 사망했습니다." } : null };

  it("서버가 고른 두 경기로만 1:1 공방을 구성하고 다시 읽어도 유지한다", () => {
    const games = [
      { matchId: "a", mapName: "Desert_Main", duelStats: { wins: 2, losses: 0 } },
      { matchId: "b", mapName: "에란겔", duelStats: { wins: 0, losses: 1 } },
    ];
    const order = new Map([["a", 4], ["b", 8]]);
    const settings = { ...options, duelCase: () => duelCase(games, order) };
    const { final } = normalizeSummaryCardFinal(provider, cards, settings)!;
    const duel = final.cards[1];
    expect(duel.kindOpinion).toContain("미라마에서는 1:1로 2번 싸워서 전부 이겼어요");
    expect(duel.spicyOpinion).toBe("미라마 얘기만 하면 에란겔에서 진 건 없던 일이 돼?");
    expect(duel.counterOpinion).toContain("에란겔에서는 미라마");
    expect(parseSummaryCards(final)?.[1].matchCase).toContain("3전 2승");
    expect(normalizeSummaryCardFinal(final, cards, settings)?.final.cards[1]).toEqual(duel);
    games[0].mapName = "Baltic_Main";
    expect(duelCase(games, order)?.dialogue?.spicy).toContain("최근 8번째 판");
    expect(duelCase(games, new Map())?.dialogue).toBeUndefined();
    games[1].duelStats = { wins: 1, losses: 1 };
    expect(duelCase(games, order)?.dialogue).toBeUndefined();
  });

  it("spOpinion만 온 경우에도 정식 대사와 같은 검증을 거치고 명시된 빈 값은 덮지 않는다", () => {
    const { spicyOpinion, ...issue } = provider.debateIssues[1];
    const check = (fields: Record<string, unknown>) => normalizeSummaryCardFinal({
      ...provider, debateIssues: provider.debateIssues.map((row, i) => i === 1 ? { ...issue, ...fields } : row),
    }, cards, options)!.final.cards[1];
    expect(check({ spOpinion: spicyOpinion })).toEqual(check({ spicyOpinion }));
    expect(check({ spOpinion: "전부 다 진 거지." }).spicyOpinion).not.toContain("다 진 거지");
    expect(check({ spOpinion: spicyOpinion, spicyOpinion: "" }).analysisStatus).toBe("unavailable");
    expect(check({ spOpinion: spicyOpinion, evidenceIds: ["foreign"] }).analysisStatus).toBe("unavailable");
  });

  it("선제 성공과 피격 후 반격 실패가 겹치면 다른 상황으로 다룬다", () => {
    const rows = buildSummaryCards({ topics: ["교전 주도권", "1:1 결정력", "생존 운영"], context, evidence: [
      { ...metric("initiative_rate", "선제 타격 성공률", 100, 76, "%"), numerator: 6, denominator: 6 },
      { ...metric("counter_failure_rate", "3초 내 대응 실패율", 100, 84, "%"), numerator: 5, denominator: 5 },
    ] });
    expect(rows[0].debateQuestion).toContain("먼저 맞았을 때");
  });

  it("표시한 경기 사례만 재반박에 연결하고 동일 응답을 다시 읽어도 유지한다", () => {
    const result = normalizeSummaryCardFinal(provider, cards, withCases)!.final;
    const [pressure, duel, survival] = result.cards;
    for (const card of result.cards) {
      const { kindOpening, spicyGuide } = summaryCardDebatePlan(card);
      expect(spicyGuide).toBeTruthy();
      expect(kindOpening).toBeTruthy();
      expect(card.kindOpinion).toContain(kindOpening);
    }
    expect(pressure.kindOpinion).toContain("상대에게 준 압박");
    expect(pressure.spicyOpinion).toContain("압박감");
    expect(pressure.counterOpinion).toContain("두 판");
    expect(duel.counterOpinion).toContain("엄폐");
    expect(survival.counterOpinion).toContain("이 장면");
    for (const card of result.cards) expect(card.spicyOpinion).not.toMatch(/반격 타이밍|근성|계속 밀려|먼저 눕/);
    expect(parseSummaryCards(result)?.map(c => c.counterOpinion)).toEqual(result.cards.map(c => c.counterOpinion));
    const again = normalizeSummaryCardFinal(result, cards, withCases)!.final;
    expect(again.cards.map(c => c.counterOpinion)).toEqual(result.cards.map(c => c.counterOpinion));
  });

  it.each(["교전 승률이 자꾸 떨어지는데 언제까지 좋게만 볼 거야?", "승률이 갈수록 낮아지네.", "승률이 하락세잖아."])("비교를 시계열로 해석한 대사를 버린다: %s", spicyOpinion => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === "duel" ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards[1].winner).toBe("spicy");
    expect(result.final.cards[1].spicyOpinion).not.toContain(spicyOpinion);
  });

  it.each([
    ["survival", "자기장 반도 못 가고 로비로 사출당하는 게 순식간이네, 이러다 로비에 집 짓겠어.", "이러다 로비에 집 짓겠어."],
    ["survival", "매번 먼저 눕잖아. 이러다 로비에 텐트 치겠어.", "이러다 로비에 텐트 치겠어."],
    ["survival", "항상 먼저 눕네. 비싼 돈 주고 산 게임인데 메인 화면만 닳도록 구경하겠어.", "메인 화면만 닳도록 구경하겠어."],
    ["duel", "1대1 성적표가 이 모양인데 교전 양상을 나눠서 뭐 해? 그냥 맞대결마다 밀린 거지.", "1:1 성적표가 이 모양인데 교전 양상을 나눠서 뭐 해?"],
    ["duel", "맞붙을 때마다 지잖아. 맞대결 성적이 이 모양인데 분석으로 이겨보려고?", "맞대결 성적이 이 모양인데 분석으로 이겨보려고?"],
    ["initiative", "압박만 잔뜩 넣으면 뭐 해? 정작 먼저 맞히는 성과는 아래인데.", "압박만 잔뜩 넣으면 뭐 해?"],
    ["initiative", "압박만 거세면 뭐 해, 첫발 명중 싸움에서 밀려놓고 멋진 척하기는.", "압박만 거세면 뭐 해?"],
    ["initiative", "압박만 잔뜩 넣으면 뭐 해, 정작 먼저 맞히는 타격은 죄다 흘리고 다녔는데.", "압박만 잔뜩 넣으면 뭐 해?"],
    ["initiative", "압박만 주면 뭐 해? 먼저 못 맞힌 게 문제잖아.", "압박만 주면 뭐 해?"],
  ])("%s 과장을 버리고 단독으로 성립하는 농담만 살린다: %s", (topicId, spicyOpinion, joke) => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    const card = result.final.cards.find(c => c.topicId === topicId)!;
    expect(card.spicyOpinion).toContain(joke);
    expect(card.spicyOpinion).not.toMatch(/반도 못|매번|항상|비싼 돈|때마다|못 맞힌|첫발|맞히는 성과|죄다/);
    expect(result.dialogueAdoption.rebuttal.recovered).toBe(1);
    const again = normalizeSummaryCardFinal(result.final, cards, options)!;
    expect(again.final.cards.find(c => c.topicId === topicId)?.spicyOpinion).toBe(card.spicyOpinion);
  });

  it("생존 차이가 작거나 유리하면 과장 뒤 로비 농담을 복구하지 않는다", () => {
    for (const phase of [4.72, 4.9, 7]) {
      const sample = buildSummaryCards({ topics: ["교전 주도권", "1:1 결정력", "생존 운영"], context, evidence: [
        metric("death_phase", "평균 사망 페이즈", phase, 5.24),
      ] });
      if (phase === 4.72) expect(summaryCardDebatePlan(sample[2])).toMatchObject({ roastIntensity: "weak", spicyGuide: expect.stringContaining("가볍게") });
      const debateIssues = sample.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds,
        kindOpinion: "기록을 확인했습니다.", spicyOpinion: "매번 먼저 눕잖아. 이러다 로비에 집 짓겠어." }));
      const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, sample, options)!;
      expect(result.final.cards[2].spicyOpinion).not.toContain("로비에 집");
      expect(result.dialogueAdoption.rebuttal.recovered).toBeUndefined();
    }
  });

  it.each([
    ["survival", "매번 먼저 눕잖아. 이러다 로비에 집 짓겠어, 라고 하면 안 되지."],
    ["survival", "항상 먼저 눕잖아, 이러다 로비에 집 짓겠어도 괜찮아?"],
    ["duel", "매번 지잖아. 이러다 로비에 텐트 치겠어."],
    ["duel", "너는 핑계만 대는 거야?"],
    ["duel", "맨날 일대일 싸움에서 구멍이 뚫리는데 무슨 원인을 찾아."],
    ["duel", "다정 코치 핑계 대지 마."],
    ["duel", "다정 코치, 핑계만 대는 애 편들지 마."],
    ["duel", "다정 코치는 핑계 대는 버릇부터 고치라는데?"],
    ["survival", "팀원 멘탈이 약해서 졌잖아."],
  ])("%s 부정문·다른 주제·플레이어 탓은 복구하지 않는다", (topicId, spicyOpinion) => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards.find(c => c.topicId === topicId)?.spicyOpinion).not.toMatch(/집 짓|텐트|핑계|맨날|팀원 멘탈/);
    expect(result.dialogueAdoption.rebuttal.recovered).toBeUndefined();
  });

  it.each([
    ["initiative", "압박은 잔뜩 넣어놓고 선제 타격을 못 맞혀서 적을 살려보내면 무슨 소용이야?"],
    ["initiative", "압박은 좋은데 먼저 맞히지 못했잖아."],
    ["initiative", "압박만 넣고 먼저 못 맞힌 게 문제잖아."],
    ["initiative", "선제 타격을 못 맞힐 거면 압박은 왜 줘?"],
    ["initiative", "선제 타격을 못 맞춘 거잖아."],
    ["survival", "자기장 한창 남았는데 짐 싸?"],
    ["survival", "자기장이 아직 남았는데 로비로 가냐?"],
    ["survival", "자기장 줄지도 않았는데 로비행이야?"],
    ["initiative", "압박만 요란하고 첫 타격은 줄줄이 새는데?"],
    ["initiative", "먼저 맞히고도 상대를 살려 보냈잖아."],
    ["duel", "그냥 힘싸움에서 진 게 팩트인데."],
    ["duel", "에임이 부족해서 진 거잖아."],
    ["survival", "자기장 빨개지기도 전에 로비로 사출당하는 걸 뭘 더 따져."],
    ["survival", "자기장이 한참 남았는데 벌써 누워버리면 의미가 있나?"],
    ["survival", "매번 일찍 죽는 건 아니잖아?"],
    ["survival", "자기장 반도 못 가고 로비로 사출당하네."],
    ["survival", "매번 일찍 로비로 사출되는 건 어떻게 설명할 건데?"],
  ])("%s 근거가 없거나 고치면 뜻이 바뀌는 문장은 통째로 대체한다: %s", (topicId, spicyOpinion) => {
    const render = (text: string) => {
      const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion: text } : row);
      return normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!.final.cards.find(card => card.topicId === topicId)!;
    };
    const card = render(spicyOpinion);
    expect(card.analysisStatus).toBe("ready");
    // 기존 조언 필터가 다른 점검 행동을 붙일 수 있으므로 반박 본문을 비교한다.
    expect(card.spicyOpinion.split(" 다음 ")[0]).toBe(render("비교 평균을 확인하세요.").spicyOpinion.split(" 다음 ")[0]);
  });

  it.each([
    ["initiative", "선제 타격은 왜 다 흘려보낸 거야?"],
    ["initiative", "마무리를 못 해서 기회를 다 날려버리면 무슨 소용이야?"],
    ["initiative", "마무리를 못 지어서 킬로그에 이름도 못 올리는데."],
    ["survival", "일찌감치 로비로 쫓겨나는 게 상습적이네."],
    ["duel", "일대일에서 무너진 건 실력 부족이야."],
    ["duel", "정면 승부 다 깨져놓고 무슨 분석 타령이야?"],
    ["duel", "지갑부터 털려봐야 정신 차리겠네."],
    ["survival", "로비로 출근 도장을 너무 자주 찍는 거 아니야?"],
    ["survival", "로비에서 상품권이라도 주나 봐요?"],
    ["duel", "승률이 자꾸 깎이는데 언제까지 과정을 탓할래."],
    ["duel", "왜 자꾸 뒷걸음질 치는 거야?"],
    ["duel", "교전 양상을 나눠서 뭐 해, 그냥 다 진 거지."],
    ["initiative", "맞기 바빠서 반격도 못 하고 얼어붙었잖아."],
    ["survival", "로비로 너무 자주 출근 도장 찍는 거 아니야."],
    ["duel", "맞대결만 하면 질질 짜는 거 아니야?"],
    ["duel", "정면 승부는 매번 이 모양이야?"],
    ["duel", "마주치면 지고 보는데 과정 탓만 하면 뭐 해?"],
    ["duel", "정면 승부 성적이 뼈아픈데 자꾸 다른 데로 시선 돌리지 마시죠."],
    ["survival", "페이즈가 바뀔 때마다 일찍 집에 가기 바빴잖아."],
    ["duel", "그냥 부딪힐 때마다 밀린 거지."],
    ["survival", "로비 사출이 이르네."],
    ["duel", "맞다이 까면 이 모양이야?"],
    ["duel", "마주치기만 하면 무릎 꿇는 게 현실이잖아?"],
    ["survival", "퇴장하는 게 일상인데 무슨 원인 분석이야?"],
    ["survival", "자기장 반도 못 가고 무슨 원인 분석이야?"],
  ])("%s 평균으로 모든 판을 단정한 대사를 버린다: %s", (topicId, spicyOpinion) => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards.find(card => card.topicId === topicId)?.spicyOpinion).not.toContain(spicyOpinion);
  });

  it.each([
    ["survival", "일찍 로비로 사출되는데 무슨 원인 분석이야?", "일찍 로비로 쫓겨나는데 무슨 원인 분석이야?"],
    ["survival", "벌써 로비로 사출당하는 중인데 이유부터 찾아?", "벌써 로비로 쫓겨나는 중인데 이유부터 찾아?"],
    ["survival", "로비로 사출되었는데 원인부터 찾아?", "로비로 쫓겨났는데 원인부터 찾아?"],
    ["survival", "벌써 로비로 사출돼서 짐 싸는 거야?", "벌써 로비로 쫓겨나서 짐 싸는 거야?"],
    ["survival", "이렇게 빨리 사출됐는데 이유부터 찾아?", "이렇게 빨리 쫓겨났는데 이유부터 찾아?"],
    ["duel", "이게 맞다이야?", "이게 맞대결이야?"],
    ["duel", "맞다이라 그런 거야?", "맞대결이라 그런 거야?"],
    ["duel", "맞다이는 성적표를 안 보냐?", "맞대결은 성적표를 안 보냐?"],
    ["duel", "맞다이 성적이 이런데 무슨 분석이야?", "맞대결 성적이 이런데 무슨 분석이야?"],
  ])("%s 어려운 말과 속어를 쉬운 말로 바꾼다: %s", (topicId, spicyOpinion, plain) => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards.find(card => card.topicId === topicId)?.spicyOpinion).toContain(plain);
  });

  it.each([
    ["duel", "다정 코치의 핑계가 승률을 올려 주냐?"],
    ["duel", "정면 승부 성적이 처지는데 무슨 교전 분석이야?"],
    ["survival", "벌써 로비행인데 이유부터 찾고 있어?"],
    ["survival", "남들 싸우는데 혼자 퇴근 준비야?"],
    ["initiative", "압박은 좋은데 먼저 맞히고도 끝맺음을 못 내면 무슨 소용이야?"],
  ])("%s 근거 안에서 받아친 대사는 그대로 쓴다: %s", (topicId, spicyOpinion) => {
    const debateIssues = provider.debateIssues.map(row => row.topicId === topicId ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards.find(card => card.topicId === topicId)?.spicyOpinion).toContain(spicyOpinion);
  });

  it.each([
    [metric("initiative_rate", "선제 타격 성공률", 40, 70, "%"), "선제 타격이 그 모양이면 반격부터 다시 배워야지."],
    [metric("reaction_latency", "반격 소요 시간", 2, 1, "s"), "먼저 맞혀 놓고 왜 뒤가 비어?"],
    [metric("counter_failure_rate", "3초 내 대응 실패율", 80, 20, "%"), "먼저 때려놓고 대응을 못 해서 누우면 무슨 소용이야."],
    [metric("counter_failure_rate", "3초 내 대응 실패율", 80, 20, "%"), "선제 타격을 이렇게 놓치면 누가 겁먹겠어?"],
  ] as const)("단일 논점과 반대되는 반박을 제외한다: %s", (row, spicyOpinion) => {
    const single = buildSummaryCards({ topics: ["교전 주도권", "1:1 결정력", "생존 운영"], context, evidence: [row] });
    const debateIssues = single.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: "기록을 확인했습니다.", spicyOpinion }));
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, single, options)!;
    expect(result.final.cards[0].winner).toBe("spicy");
    expect(result.final.cards[0].spicyOpinion).not.toContain(spicyOpinion);
  });

  it.each([
    [1, "맞붙을 때마다 지고 있잖아."], [1, "맞대결은 매번 지고 끝나네."], [1, "맞대결은 전부 상대한테 퍼 줬네."],
    [2, "먼저 바닥에 눕는 게 특기야?"], [2, "번번이 일찍 퇴장이네."], [2, "갈수록 일찍 눕고 있네."],
  ] as const)("한 판도 이기지 못했다거나 매번 먼저 탈락했다고 단정하지 않는다: %s %s", (index, spicyOpinion) => {
    const debateIssues = provider.debateIssues.map((row, i) => i === index ? { ...row, spicyOpinion } : row);
    const result = normalizeSummaryCardFinal({ ...provider, debateIssues }, cards, options)!;
    expect(result.final.cards[index].winner).toBe("spicy");
    expect(result.final.cards[index].spicyOpinion).not.toContain(spicyOpinion);
  });

  it("경기 사례가 없으면 특정 장면이나 두 판을 언급하지 않는다", () => {
    const result = normalizeSummaryCardFinal(provider, cards, options)!.final;
    for (const card of result.cards) expect(card.counterOpinion).not.toMatch(/두 판|이 장면/);
  });
});
