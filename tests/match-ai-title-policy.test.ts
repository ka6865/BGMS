import { describe, expect, it } from "vitest";
import { applyMatchAiTitlePolicy, judgeMatchTitleKeywords, toMatchSpicyBanmal } from "@/lib/pubg-analysis/matchAiTitlePolicy";
import { buildMatchAiCoachingPrompt } from "@/lib/pubg-analysis/matchAiCoachingPrompt";

const baseMatch = (overrides: Record<string, unknown> = {}) => ({
  stats: { name: "Tester_01", kills: 1, DBNOs: 1, assists: 0, damageDealt: 183.1289, processedDamageDealt: 150.555, longestKill: 17, winPlace: 9, timeSurvived: 790.4, deathType: "byplayer" },
  badges: [],
  timeline: [{ ts: 1000, type: "KILL", weapon: "M416", distance: 17, isMe: true }],
  combatPressure: { utilityStats: { throwCount: 4, lethalThrowCount: 2, hitCount: 1, accuracyStatus: "observed" } },
  ...overrides,
});

const response = (fields: Record<string, unknown>) => JSON.stringify({
  coach: "매운맛 분석가", signature: "경기 기록 점검", signatureSub: "이유야.", briefFeedback: ["하나야.", "둘이야.", "셋이야."], finalVerdict: "끝이야.", actionItems: [], ...fields,
});

const run = (fields: Record<string, unknown>, match: unknown = baseMatch(), style = "spicy") =>
  JSON.parse(applyMatchAiTitlePolicy(response(fields), match, style));

describe("단일 경기 칭호 키워드 판정", () => {
  it("최장 킬 150m 미만이고 원거리 지정사수 처치가 없으면 저격 계열을 막는다", () => {
    expect(judgeMatchTitleKeywords(baseMatch()).sniper).toBe(false);
    expect(judgeMatchTitleKeywords(baseMatch({ stats: { kills: 1, longestKill: 195 } })).sniper).toBe(true);
    expect(judgeMatchTitleKeywords(baseMatch({ timeline: [{ type: "KNOCK", weapon: "Kar98k", distance: 120, isMe: true }] })).sniper).toBe(true);
    // 근거리 지정사수 처치는 저격으로 보지 않는다.
    expect(judgeMatchTitleKeywords(baseMatch({ timeline: [{ type: "KILL", weapon: "SKS", distance: 22, isMe: true }] })).sniper).toBe(false);
  });

  it("백발백중은 피해형 투척 3회 이상·80% 이상일 때만, 폭파는 적중 30% 이상이거나 투척 처치일 때 허용한다", () => {
    expect(judgeMatchTitleKeywords(baseMatch()).perfect).toBe(false);
    expect(judgeMatchTitleKeywords(baseMatch()).explosive).toBe(true);
    const sharp = baseMatch({ combatPressure: { utilityStats: { lethalThrowCount: 4, hitCount: 4, accuracyStatus: "observed" } } });
    expect(judgeMatchTitleKeywords(sharp).perfect).toBe(true);
    const missing = baseMatch({ combatPressure: { utilityStats: { lethalThrowCount: 4, hitCount: 4, accuracyStatus: "missing" } } });
    expect(judgeMatchTitleKeywords(missing)).toMatchObject({ perfect: false, explosive: false });
  });

  it("생존왕은 생존 시간 상위 20% 이내 백분위가 있을 때만 허용한다 (자기장 피해 배지는 근거가 아니다, 2026-12-06)", () => {
    expect(judgeMatchTitleKeywords(baseMatch()).survivor).toBe(false);
    expect(judgeMatchTitleKeywords(baseMatch(), [{ metric: "survival_time", direction: "top", percent: 12 }]).survivor).toBe(true);
    expect(judgeMatchTitleKeywords(baseMatch(), [{ metric: "survival_time", direction: "top", percent: 35 }]).survivor).toBe(false);
    expect(judgeMatchTitleKeywords(baseMatch({ badges: [{ id: "survivor", name: "생존왕", desc: "자기장 버팀" }] })).survivor).toBe(false);
    expect(judgeMatchTitleKeywords(baseMatch({ badges: [{ id: "zone_damage", name: "자기장 피해 100+", desc: "자기장에서 100 HP 이상의 피해를 받음" }] })).survivor).toBe(false);
  });
});

describe("단일 경기 칭호 교체", () => {
  it("근거 없는 저격수 칭호를 서버 칭호로 바꾸고 지운 단어를 가리키는 이유 문장만 뺀다", () => {
    const result = run({ signature: "대치선 저격수", signatureSub: "저격수답게 한 발로 끝냈네. 1킬을 챙겼잖아." });
    expect(result.signature).toBe("화력 기여형 플레이어");
    expect(result.signatureSub).toBe("1킬을 챙겼잖아.");
  });

  it("근거 있는 단어만 남으면 그 칭호를 쓰고, 배지가 있으면 배지 이름을 쓴다", () => {
    expect(run({ signature: "백발백중 폭파 전문가" }).signature).toBe("폭파 전문가");
    const slayer = baseMatch({ stats: { kills: 6, damageDealt: 700 }, badges: [{ id: "slayer", name: "슬레이어", desc: "한 매치에서 5킬 이상 달성" }] });
    expect(run({ signature: "백중세의 저격수" }, slayer).signature).toBe("슬레이어");
  });

  it("0킬 백병전 저격수처럼 근접과 저격이 함께 있으면 둘 다 근거가 있어도 바꾼다", () => {
    const both = baseMatch({ stats: { kills: 3, longestKill: 210, damageDealt: 300 }, timeline: [
      { type: "KILL", weapon: "P90", distance: 5, isMe: true }, { type: "KNOCK", weapon: "P90", distance: 12, isMe: true },
    ] });
    expect(judgeMatchTitleKeywords(both)).toMatchObject({ sniper: true, melee: true });
    expect(run({ signature: "백병전 저격수" }, both).signature).toBe("화력 기여형 플레이어");
    expect(run({ signature: "백병전 스페셜리스트" }, both).signature).toBe("백병전 스페셜리스트");
  });

  it("근거가 있는 칭호는 그대로 두고 재적용해도 결과가 같다", () => {
    const sniper = baseMatch({ stats: { kills: 2, longestKill: 300, damageDealt: 250 } });
    const once = applyMatchAiTitlePolicy(response({ signature: "원거리 저격수" }), sniper, "spicy");
    expect(JSON.parse(once).signature).toBe("원거리 저격수");
    const replaced = applyMatchAiTitlePolicy(response({ signature: "백발백중 저격수", finalVerdict: "표본이 적습니다." }), baseMatch(), "spicy");
    expect(applyMatchAiTitlePolicy(replaced, baseMatch(), "spicy")).toBe(replaced);
  });
});

describe("단일 경기 숫자·말투·영어 정리", () => {
  it("소수점 셋째 자리 이상 숫자를 피해량은 정수, 나머지는 한 자리로 줄인다", () => {
    const result = run({ signatureSub: "공식 피해량 54.16811과 고립 지수 1.23456을 기록했네.", briefFeedback: ["반격 소요 시간은 1.25초야.", "유효 딜량 769.1489야.", "셋이야."] });
    expect(result.signatureSub).toBe("공식 피해량 54과 고립 지수 1.2을 기록했네.");
    expect(result.briefFeedback.slice(0, 2)).toEqual(["반격 소요 시간은 1.25초야.", "유효 딜량 769야."]);
  });

  it("매운맛 결론의 존댓말 끝을 반말로 바꾸고 다정한 코치는 그대로 둔다", () => {
    expect(run({ finalVerdict: "1:1 교전은 2회라 표본이 적습니다. 다음 판엔 먼저 확인해 보세요." }).finalVerdict).toBe("1:1 교전은 2회라 표본이 적어. 다음 판엔 먼저 확인해 봐.");
    expect(run({ finalVerdict: "표본이 적습니다." }, baseMatch(), "mild").finalVerdict).toBe("표본이 적습니다.");
    expect(toMatchSpicyBanmal("측정 불가입니다. 기록은 3킬입니다. 많이 남았습니다. 보완이 필요합니다.")).toBe("측정 불가야. 기록은 3킬이야. 많이 남았어. 보완이 필요해.");
  });

  it("허용 밖 영어 단어가 든 문장을 빼고 닉네임·무기 이름은 남긴다", () => {
    const result = run({
      briefFeedback: ["Tester_01이 M416으로 먼저 쐈어. 근데 timing이 늦었어.", "positioning was bad.", "셋이야."],
      finalVerdict: "Kar98k로 마무리했네.",
    });
    expect(result.briefFeedback[0]).toBe("Tester_01이 M416으로 먼저 쐈어.");
    expect(result.briefFeedback[1]).toBe("이번 경기에서 1킬, 공식 피해량 183을 기록했습니다.");
    expect(result.finalVerdict).toBe("Kar98k로 마무리했네.");
  });
});

describe("단일 경기 프롬프트 입력", () => {
  it("피해량은 정수로, 칭호 키워드 근거를 함께 넘긴다", () => {
    const { fullPrompt } = buildMatchAiCoachingPrompt({ matchData: { ...baseMatch(), mapName: "에란겔", gameMode: "squad" }, coachingStyle: "spicy" });
    expect(fullPrompt).toContain("공식 피해량 183 / 유효 딜량 151");
    expect(fullPrompt).toContain("생존: 13분 10초");
    expect(fullPrompt).toMatch(/근거 없음\(사용 금지\):[^\n]*저격/u);
    expect(fullPrompt).toMatch(/근거 확인:[^\n]*폭파/u);
  });
});

describe("단일 경기 칭호 하나·문장 정리(운영 출력 사례)", () => {
  const multi = baseMatch({
    stats: { kills: 2, DBNOs: 2, damageDealt: 320, longestKill: 12, winPlace: 2, timeSurvived: 1564, deathType: "byplayer" },
    badges: [{ id: "survivor", name: "생존왕", desc: "자기장에서 100 HP 이상의 피해를 버티며 생존" }],
    timeline: [
      { ts: 1000, type: "KILL", weapon: "M416", distance: 8, isMe: true },
      { ts: 2000, type: "KNOCK", weapon: "M416", distance: 12, isMe: true },
    ],
    combatPressure: { utilityStats: { throwCount: 7, lethalThrowCount: 2, hitCount: 1, accuracyStatus: "observed" } },
  });

  it("근거 있는 칭호 단어가 여럿이면 하나로 줄이고 부제를 그 근거에 맞춘다", () => {
    const out = run({ signature: "폭파·투척 백병전 생존왕", signatureSub: "획득한 생존왕 배지와 피해형 투척 적중률, 근접 교전 기록을 바탕으로 선정했어." }, multi);
    expect(out.signature).toBe("폭파 전문가");
    expect(out.signatureSub).toBe("피해형 투척 2회 중 1회를 맞혔어.");
    // 다시 적용해도 같다.
    expect(JSON.parse(applyMatchAiTitlePolicy(JSON.stringify(out), multi, "spicy"))).toEqual(out);
  });

  it("단어 하나짜리 칭호는 근거가 있으면 그대로 둔다", () => {
    expect(run({ signature: "생존왕", benchmarkPercentiles: [{ metric: "survival_time", direction: "top", percent: 12 }] }, multi).signature).toBe("생존왕");
    // 예전 생존왕 배지만 있는 캐시 칭호는 다시 읽을 때 바뀐다.
    expect(run({ signature: "생존왕" }, multi).signature).not.toBe("생존왕");
  });

  it("중간 백분위에만 기댄 평가는 지우고 수치를 중립 문장으로 남긴다", () => {
    const out = run({ briefFeedback: [
      "12:40 교전에서는 634의 피해를 줬고, BGMS 기록 기준 공식 피해량 상위 50%의 화력을 확실히 보여줬어.",
      "BGMS 기록 기준 공식 피해량 하위 41%, 킬 하위 34%를 기록했잖아, 딜과 킬을 더 쌓아야지.",
      "킬 하위 41%니 더 쌓아야지.",
      "BGMS 기록 기준 공식 피해량 상위 45%, 생존 시간 상위 5%로 오래 버티며 1등을 가져갔잖아.",
      "BGMS 기록 기준 공식 피해량 상위 12%, 생존 시간 상위 5%를 찍었어.",
    ] });
    expect(out.briefFeedback).toEqual([
      "12:40 교전에서는 634의 피해를 줬고, BGMS 기록 기준 공식 피해량은 상위 50%로 중간 수준이었습니다.",
      "BGMS 기록 기준 공식 피해량은 하위 41%, 킬은 하위 34%로 중간 수준이었습니다.",
      "BGMS 기록 기준 킬은 하위 41%로 중간 수준이었습니다.",
      // 강한 백분위(생존 상위 5%)가 평가를 받치면 중간 백분위 표기만 밝힌다.
      "BGMS 기록 기준 공식 피해량 중간 수준인 상위 45%, 생존 시간 상위 5%로 오래 버티며 1등을 가져갔잖아.",
      "BGMS 기록 기준 공식 피해량 상위 12%, 생존 시간 상위 5%를 찍었어.",
    ]);
    expect(JSON.parse(applyMatchAiTitlePolicy(JSON.stringify(out), baseMatch(), "spicy")).briefFeedback).toEqual(out.briefFeedback);
  });

  it("팀 비중을 근거로 한 비난은 실측 팀 비중의 중립 문장으로 바꾸고, 팀 비중이 아니면 건드리지 않는다", () => {
    const match = baseMatch({ teamImpact: { teamDamageShare: 31.6, teamKillShare: 25 } });
    const out = run({ briefFeedback: [
      "사망 페이즈 1에 조기 탈락하면서 팀 내 딜량 비중 18%만 남기고 너무 일찍 끝났잖아.",
      "28:56 교전에서 사망했는데, 유틸리티 정밀에서 총 투척 14회 중 피해형 투척 6회의 피해 적중이 0회였잖아.",
      "팀 딜 비중 50%를 넘지 못했어.",
      "팀 딜 비중 9%로 존재감이 미미했어.",
      "팀 내 딜 비중 9%였고, 존재감은 돋보기로 찾아야 해.",
      "킬 하위 41%니 더 쌓아야지, 팀 딜 비중 9%밖에 안 됐어.",
      "단독 킬 비중 18%밖에 기록하지 못했어.",
      "3:00 교전에서 적 4명을 쓰러뜨렸고, 팀 내 딜량 비중 42%로 화력을 확실하게 부었잖아.",
      "팀 딜 비중 32%를 기록했고, 첫 피격 후 3초 안에 반격하지 못했어.",
      "팀 딜 비중 32%를 기록했고 첫 피격 후 3초 안에 반격하지 못했어.",
      "팀 딜 비중 9%밖에 안 됐고, 팀 킬 비중 8%에 그쳤어.",
      "1:05 교전에서 맞교환이 났고 팀 딜 비중 9%밖에 안 됐어.",
    ] }, match);
    expect(out.briefFeedback).toEqual([
      // 모델이 쓴 수치가 아니라 실측 팀 비중(31.6 → 32)을 쓰고, 연결 어미로 이어진 별개 사실은 남긴다.
      "사망 페이즈 1에 조기 탈락하면서 팀 내 딜량 비중은 32%였습니다. 너무 일찍 끝났잖아.",
      "28:56 교전에서 사망했는데, 투척 기록에서 총 투척 14회 중 피해형 투척 6회의 피해 적중이 0회였잖아.",
      "팀 내 딜량 비중은 32%였습니다.",
      "팀 내 딜량 비중은 32%였습니다.",
      "팀 내 딜량 비중은 32%였습니다.",
      // 비중 비난과 중간 백분위 평가를 한 번에 정리한다.
      "팀 내 딜량 비중은 32%였습니다. BGMS 기록 기준 킬은 하위 41%로 중간 수준이었습니다.",
      "단독 킬 비중 18%밖에 기록하지 못했어.",
      "3:00 교전에서 적 4명을 쓰러뜨렸고, 팀 내 딜량 비중 42%로 화력을 확실하게 부었잖아.",
      // 다른 사건의 부정어는 비중 비난이 아니다.
      "팀 딜 비중 32%를 기록했고, 첫 피격 후 3초 안에 반격하지 못했어.",
      // 쉼표가 없어도 연결 어미 뒤 별개 사건은 비중 비난이 아니다.
      "팀 딜 비중 32%를 기록했고 첫 피격 후 3초 안에 반격하지 못했어.",
      // 비중이 둘이면 각자의 실측 지표로 한 번에 바꾼다.
      "팀 내 딜량 비중은 32%였습니다. 팀 내 킬 비중은 25%였습니다.",
      "1:05 교전에서 맞교환이 났고 팀 내 딜량 비중은 32%였습니다.",
    ]);
    // 새 응답의 첫 출력과 캐시 재적용 결과가 같다.
    expect(JSON.parse(applyMatchAiTitlePolicy(JSON.stringify(out), match, "spicy")).briefFeedback).toEqual(out.briefFeedback);
  });

  it("실측 팀 비중이 없으면 모델 수치와 조롱을 모두 빼고 남는 사실만 둔다", () => {
    const out = run({ briefFeedback: ["팀 딜 비중 9%로 존재감이 미미했어.", "1:05 교전에서 맞교환이 났고, 팀 딜 비중 9%밖에 안 됐어."] });
    expect(out.briefFeedback).toEqual(["팀 내 비중은 측정 기록이 없어 평가하지 않았습니다.", "1:05 교전에서 맞교환이 났어."]);
    expect(JSON.parse(applyMatchAiTitlePolicy(JSON.stringify(out), baseMatch(), "spicy")).briefFeedback).toEqual(out.briefFeedback);
  });
});

describe("칭호 칸의 보류 문구·지어낸 칭호·칭호 설명 정리 (2026-12-06 운영 사례)", () => {
  const noKeyword = (overrides: Record<string, unknown> = {}) => baseMatch({
    stats: { kills: 0, damageDealt: 0, longestKill: 0 }, timeline: [],
    combatPressure: { utilityStats: { lethalThrowCount: 0, hitCount: 0, accuracyStatus: "observed" } }, ...overrides,
  });

  it("보류 문구나 근거 없는 지어낸 칭호는 서버 칭호와 사실 문장으로 바꾼다", () => {
    const withheld = run({ signature: "해당 평가는 행동 근거가 부족해 보류합니다.", signatureSub: "칭호 근거가 없어 기본 기록으로 채웠어." }, noKeyword());
    expect(withheld.signature).toBe("경기 기록 점검");
    expect(withheld.signatureSub).toBe("이번 경기에서 0킬, 공식 피해량 0을 기록했어.");
    expect(run({ signature: "미라마 무사 통과 대원" }, noKeyword()).signature).toBe("경기 기록 점검");
  });

  it("지어낸 칭호에 근거 있는 칭호가 있으면 그 칭호와 근거 문장을 쓴다", () => {
    const out = run({ signature: "백스테이지 관람객", signatureSub: "전투보다 생존에 집중한 경기였어." }, noKeyword({ stats: { kills: 6, damageDealt: 500 } }));
    expect(out.signature).toBe("슬레이어");
    expect(out.signatureSub).toBe("이번 경기에서 6킬을 기록했어.");
  });

  it("프롬프트 묶음 이름을 그대로 쓴 칭호는 하나로 줄인다", () => {
    const melee = noKeyword({ timeline: [{ type: "KILL", weapon: "P90", distance: 5, isMe: true }, { type: "KNOCK", weapon: "P90", distance: 12, isMe: true }] });
    const out = run({ signature: "백병전·근접·근거리", signatureSub: "근거리 교전과 킬 기록을 바탕으로 백병전·근접·근거리 칭호를 부여했네." }, melee);
    expect(out.signature).toBe("백병전 전문가");
    expect(out.signatureSub).toBe("30m 안에서 처치·기절을 2회 기록했어.");
  });

  it("부제의 칭호 설명 문장만 빼고 재적용해도 결과가 같다", () => {
    const match = noKeyword({ stats: { kills: 5, damageDealt: 400 } });
    const text = applyMatchAiTitlePolicy(response({ signature: "슬레이어", signatureSub: "확인된 칭호 키워드가 없어 기본 칭호가 부여되었어. 5킬을 쓸어 담았잖아." }), match, "spicy");
    expect(JSON.parse(text).signatureSub).toBe("5킬을 쓸어 담았잖아.");
    expect(applyMatchAiTitlePolicy(text, match, "spicy")).toBe(text);
    expect(run({ signature: "슬레이어", signatureSub: "근접 전투 기록을 바탕으로 산정된 칭호야." }, match).signatureSub).toBe("이번 경기에서 5킬을 기록했어.");
  });
});

describe("칭호 근거 문장의 배지 일치 (PR #548 리뷰)", () => {
  it("생존왕으로 바꿀 때 다른 배지 설명을 근거로 쓰지 않는다", () => {
    const match = baseMatch({
      stats: { kills: 2, damageDealt: 50, longestKill: 0 }, timeline: [],
      combatPressure: { utilityStats: { lethalThrowCount: 0, hitCount: 0, accuracyStatus: "observed" } },
      badges: [{ id: "ace", name: "에이스", desc: "벤치마크 대비 150% 이상의 영향력" }, { id: "survivor", name: "생존왕", desc: "자기장 피해 100 이상을 버팀" }],
    });
    const out = run({ signature: "관람객", benchmarkPercentiles: [{ metric: "survival_time", direction: "top", percent: 8 }] }, match);
    expect(out.signature).toBe("생존왕");
    expect(out.signatureSub).toBe("BGMS 기록 기준 생존 시간 상위 8%를 기록했어.");
  });

  it("자기장 피해 배지만 있으면 생존왕도, 배지 이름 칭호도, 배지 획득 문장도 쓰지 않는다 (2026-12-06)", () => {
    for (const badge of [{ id: "survivor", name: "생존왕", desc: "자기장에서 100 HP 이상의 피해를 버티며 생존" }, { id: "zone_damage", name: "자기장 피해 100+", desc: "자기장에서 100 HP 이상의 피해를 받음" }]) {
      const match = baseMatch({ stats: { kills: 1, damageDealt: 50, longestKill: 0 }, timeline: [],
        combatPressure: { utilityStats: { lethalThrowCount: 0, hitCount: 0, accuracyStatus: "observed" } }, badges: [badge] });
      const out = run({ signature: "관람객" }, match);
      expect(out.signature).toBe("경기 기록 점검");
      expect(out.signatureSub).not.toMatch(/배지|생존/u);
      expect(JSON.parse(applyMatchAiTitlePolicy(JSON.stringify(out), match, "spicy"))).toEqual(out);
    }
  });
});

it("배지 조건과 교전 내 수치는 보존하고 경기 전체 기록과 끊긴 종결만 고친다", () => {
  const match = baseMatch({ stats: { kills: 6, DBNOs: 4 } });
  const out = run({
    signature: "슬레이어", signatureSub: "공식 피해량 상위 8%와 5킬 달성으로 증명된 슬레이어네.",
    briefFeedback: ["5:29와 7:18 교전에서는 2킬을 올렸는데.", "26:39 교전에서 결국 너까지 사망했는데.", "5킬 이상 달성했는데, 다음엔 7킬을 노려봐."],
    finalVerdict: "이번 경기에서 총 5킬과 3기절을 기록했어. 팀은 10킬을 기록했어.",
  }, match);
  expect(out.signatureSub).toContain("6킬 달성");
  expect(out.briefFeedback).toEqual(["5:29와 7:18 교전에서는 2킬을 올렸어.", "26:39 교전에서 결국 너까지 사망했어.", "5킬 이상 달성했는데, 다음엔 7킬을 노려봐."]);
  expect(out.finalVerdict).toBe("이번 경기에서 총 6킬과 4기절을 기록했어. 팀은 10킬을 기록했어.");
  expect(run(out, match)).toEqual(out);
  expect(run({ briefFeedback: ["적을 잡아냈는데.", "그때 사망했는데?"] }, match, "mild").briefFeedback).toEqual(["적을 잡아냈습니다.", "그때 사망했는데?"]);
});

it("낮은 피해량에도 생존 시간이 확인되면 구체적인 제목을 쓴다", () => {
  const match = baseMatch({ stats: { timeSurvived: 199, damageDealt: 0, kills: 0 }, timeline: [], combatPressure: {} });
  const out = run({ signature: "관람객" }, match);
  expect(out.signature).toContain("3분 19초");
  expect(run(out, match)).toEqual(out);
});

it("배지 하한, 팀 합계, 가정, 부분 기록은 본인 합계로 덮지 않는다", () => {
  for (const signatureSub of ["5킬 이상 달성", "우리 팀은 9킬을 기록했어.", "5킬을 더 기록하면", "원거리에서 2킬을 기록했어.", "평균 1.5킬을 기록했어."]) {
    expect(run({ signatureSub }, baseMatch({ stats: { kills: 6 } })).signatureSub).toBe(signatureSub);
  }
});

it("무기별·시간대별 처치를 경기 전체 합계로 바꾸지 않는다", () => {
  const match = baseMatch({ stats: { kills: 6, DBNOs: 4 } });
  const fields = {
    signature: "슬레이어",
    signatureSub: "수류탄으로 2킬을 기록했어.",
    finalVerdict: "이번 경기에서 초반에 1킬을 올렸어.",
    briefFeedback: ["이번 판에 차량으로 1킬과 2기절을 기록했어.", "이번 경기에서 5킬을 기록했어."],
  };
  const out = run(fields, match);
  expect(out.signatureSub).toBe(fields.signatureSub);
  expect(out.finalVerdict).toBe(fields.finalVerdict);
  expect(out.briefFeedback).toEqual([fields.briefFeedback[0], "이번 경기에서 6킬을 기록했어."]);
  expect(run(out, match)).toEqual(out);
});
