import { describe, expect, it } from "vitest";
import { applyMatchMildFriendlyFire, applyMatchSpicyBanmal, applyMatchSpicyJab, matchSpicyJab, summaryCardSpicyJab, SUMMARY_STRONG_JAB_PATTERN, toSummarySpicyBanmal } from "@/lib/pubg-analysis/spicyPunchlines";
import { applyMatchAiEvidencePolicy } from "@/lib/pubg-analysis/matchAiEvidence";
import { findAiCoachingQualityFindings, sanitizeAiCoachingLanguageText } from "@/lib/pubg-analysis/aiCoachingQuality";
import { hasUnsupportedSummaryAdvice, hasUnsupportedSummaryInference } from "@/lib/pubg-analysis/aiSummaryJudgment";
import { applySquadEvidencePolicy } from "@/lib/pubg-analysis/squadAiEvidence";

const base = { matchId: "m1", stats: { processedDamageDealt: 300, timeSurvived: 1200, winPlace: 5, deathType: "byplayer" }, deathPhase: 6, duelStats: { totalDuels: 2, wins: 1 }, teamImpact: { totalTeamDamage: 600, teamDamageShare: 40 }, isolationData: { isolationIndex: 1.2 } };
const cases: Array<[string, any]> = [
  ["early_exit", { ...base, stats: { ...base.stats, timeSurvived: 120 }, deathPhase: 1 }],
  ["duel_losing", { ...base, duelStats: { totalDuels: 6, wins: 1 } }],
  ["quiet_gun", { ...base, stats: { ...base.stats, processedDamageDealt: 40 } }],
  ["far_from_team", { ...base, isolationData: { isolationIndex: 3 } }],
  ["chicken", { ...base, stats: { ...base.stats, winPlace: 1, deathType: "alive" } }],
  ["duel_winning", { ...base, duelStats: { totalDuels: 4, wins: 4 } }],
  ["damage_carry", { ...base, teamImpact: { totalTeamDamage: 900, teamDamageShare: 60 } }],
];

describe("spicy punchlines", () => {
  const chicken = { ...base, stats: { ...base.stats, winPlace: 1, deathType: "alive" } };

  it("치킨 마무리는 matchId 시드에 따라 세 변형을 고르고 같은 경기에는 같은 문장을 쓴다", () => {
    const variants = new Set(Array.from({ length: 30 }, (_, index) => {
      const data = { ...chicken, matchId: `chicken-${index}` };
      const jab = matchSpicyJab(data);
      expect(matchSpicyJab(data)).toBe(jab);
      const once = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "좋은 화력이었네." }), data);
      expect(applyMatchSpicyJab(once, data)).toBe(once);
      return jab;
    }));
    expect(variants.size).toBe(3);
  });

  it.each(["우승까지 잘 마무리했네.", "이번 판 치킨을 챙겼네.", "치킨은 치킨이지. 결과는 인정.", "치킨 챙긴 판이네. 결과는 인정.", "치킨 먹은 판이니 결과는 인정이야."])("우승 언급과 치킨 변형 뒤에 새 한마디를 누적하지 않는다: %s", (finalVerdict) => {
    const text = JSON.stringify({ finalVerdict });
    expect(applyMatchSpicyJab(text, chicken)).toBe(text);
    expect(applyMatchSpicyJab(applyMatchSpicyJab(text, chicken), chicken)).toBe(text);
  });

  it.each(["치킨 챙긴 판이네. 이건 인정.", "결국 치킨은 네 몫이었네. 이 판은 인정.", "치킨은 치킨이지. 이건 인정.", "치킨 챙긴 판이네. 할 말이 없다.", "치킨 먹은 판엔 토를 달 수가 없지."])("은퇴한 치킨 변형은 다시 읽을 때 지금 한마디로 바뀐다: %s", (finalVerdict) => {
    const once = applyMatchSpicyJab(JSON.stringify({ finalVerdict: `기록을 확인했어. ${finalVerdict}` }), chicken);
    expect(JSON.parse(once).finalVerdict).toBe(`기록을 확인했어. ${matchSpicyJab(chicken)}`);
    expect(JSON.parse(once).finalVerdict).not.toMatch(/네 몫|이건 인정|할 말이 없다|토를 달/u);
    expect(applyMatchSpicyJab(once, chicken)).toBe(once);
  });

  it.each(cases)("단일 경기 %s 한마디는 근거 정책을 다시 거쳐도 그대로 남고 한 번만 붙는다", (_id, match) => {
    const jab = matchSpicyJab(match);
    expect(jab).toBeTruthy();
    const once = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "경기 기록을 확인했습니다." }), match);
    const reread = applyMatchSpicyJab(applyMatchAiEvidencePolicy(sanitizeAiCoachingLanguageText(once), match), match);
    expect(JSON.parse(reread).finalVerdict).toBe(`경기 기록을 확인했습니다. ${jab}`);
    expect(findAiCoachingQualityFindings(jab!, { blockingOnly: true })).toEqual([]);
  });

  it("1:1 인정 한마디는 전승을 뜻하지 않고, 조언으로 끝나는 결론에서는 조언 앞에 들어간다", () => {
    const duel = { ...base, duelStats: { totalDuels: 4, wins: 3 } };
    const jab = matchSpicyJab(duel)!;
    expect(jab).not.toMatch(/족족/u);
    const text = JSON.stringify({ finalVerdict: "초반 교전은 잘 풀었어. 다음 판엔 이동 전에 멈출 지점부터 정해 봐." });
    const once = applyMatchSpicyJab(text, duel);
    expect(JSON.parse(once).finalVerdict).toBe(`초반 교전은 잘 풀었어. ${jab} 다음 판엔 이동 전에 멈출 지점부터 정해 봐.`);
    expect(applyMatchSpicyJab(once, duel)).toBe(once);
    // 조언 한 문장뿐인 결론도 조언으로 끝난다.
    const adviceOnly = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "다음 판엔 교전 중 연막 활용부터 챙겨 봐." }), duel);
    expect(JSON.parse(adviceOnly).finalVerdict).toBe(`${jab} 다음 판엔 교전 중 연막 활용부터 챙겨 봐.`);
  });

  it("다음엔·다음에는으로 시작하는 조언도 조언으로 보고, 캐시에서 조언 뒤에 붙은 한마디를 앞으로 옮긴다 (2026-12-06 운영 사례)", () => {
    const duel = { ...base, duelStats: { totalDuels: 4, wins: 3 } };
    const jab = matchSpicyJab(duel)!;
    for (const advice of ["다음에는 교전 시 확실하게 적을 쓰러뜨리는 것에 집중해 봐.", "교전 능력을 다듬어 다음엔 더 높이 올라가 보자.", "교전 결정력을 좀 더 다듬어 봐."]) {
      const cached = JSON.stringify({ finalVerdict: `이번 판은 화력 기여가 부족했어. ${advice} ${jab}` });
      const fixed = applyMatchSpicyJab(cached, duel);
      expect(JSON.parse(fixed).finalVerdict).toBe(`이번 판은 화력 기여가 부족했어. ${jab} ${advice}`);
      expect(applyMatchSpicyJab(fixed, duel)).toBe(fixed);
    }
    // 사건 서술의 "그다음에"는 조언이 아니어서 한마디는 끝에 붙는다.
    const story = "첫 교전에서 피해를 줬어. 그다음에 상대에게 기절했어.";
    expect(JSON.parse(applyMatchSpicyJab(JSON.stringify({ finalVerdict: story }), duel)).finalVerdict).toBe(`${story} ${jab}`);
    expect(JSON.parse(applyMatchSpicyJab(JSON.stringify({ finalVerdict: `${story} ${jab}` }), duel)).finalVerdict).toBe(`${story} ${jab}`);
  });

  it("캐시에 남은 은퇴 한마디(붙는 족족·팀 딜 돋보기)는 다시 읽을 때 지운다", () => {
    const cached = JSON.stringify({ finalVerdict: "기록을 확인했어. 1:1 붙는 족족 상대를 로비로 돌려보냈네. 이건 인정. 팀 딜 그래프에서 네 몫은 돋보기로 찾아야 보여." });
    const plain = { ...base, matchId: "retired" };
    expect(matchSpicyJab(plain)).toBeNull();
    expect(JSON.parse(applyMatchSpicyJab(cached, plain)).finalVerdict).toBe("기록을 확인했어.");
    // 팀 딜 비중이 낮아도 비중으로 깎아내리는 한마디는 만들지 않는다.
    expect(matchSpicyJab({ ...base, teamImpact: { totalTeamDamage: 900, teamDamageShare: 10 } })).toBeNull();
  });

  it("일찍 쓰러졌어도 블루칩으로 돌아와 우승한 판은 조기 퇴근으로 놀리지 않는다", () => {
    const recalled = { ...base, stats: { ...base.stats, winPlace: 1, timeSurvived: 1455 }, deathPhase: 3,
      timeline: [{ type: "DIED", ts: 690000 }, { type: "RECALL", ts: 900000 }] };
    const jab = matchSpicyJab(recalled);
    expect(jab).toMatch(/블루칩/u);
    // 예전 규칙으로 캐시에 붙은 조기 퇴근 한마디는 지우고 새 한마디로 바꾼다.
    const cached = JSON.stringify({ finalVerdict: "교전 타이밍을 점검해. 낙하산 접고 짐 풀자마자 귀가한 판이었어." });
    expect(JSON.parse(applyMatchSpicyJab(cached, recalled)).finalVerdict).toBe(`교전 타이밍을 점검해. ${jab}`);
    // 재투입 없이 우승만 한 판도 조기 퇴근이 아니라 치킨 인정이다.
    const teamWon = { ...recalled, timeline: [{ type: "DIED", ts: 690000 }] };
    expect(matchSpicyJab(teamWon)).toMatch(/치킨/u);
    expect(matchSpicyJab(teamWon)).not.toMatch(/퇴근|귀가/u);
  });

  it("매운맛 단일 경기의 서버 존댓말 문장 끝을 반말로 맞추고 반말 문장은 그대로 둔다", () => {
    const text = JSON.stringify({
      signatureSub: "생존왕 배지를 기록했습니다.",
      briefFeedback: [
        "1:1 교전은 1회라 결정력을 평가하기에는 표본이 적습니다.",
        "생존 시간은 1200초입니다. 조기 탈락 기준에 해당하지 않습니다.",
        "관측 기록만으로 전방 위치나 교전 의도를 단정할 수 없습니다.",
        "피해형 투척은 2회라 명중률을 판단하기 어렵습니다. 다음 경기에서는 투척 후 피해가 들어갔는지 확인해 보세요.",
        "고립 지수 1.2로 아군과 가까운 대열을 유지했습니다.",
        "12:12 장면에선 72m 거리를 시원하게 뚫어냈잖아.",
      ],
      finalVerdict: "다음 교전에서는 아군의 상태를 확인하고 지원 가능한 상황인지 점검하세요.",
    });
    const out = JSON.parse(applyMatchSpicyBanmal(text));
    expect(out.signatureSub).toBe("생존왕 배지를 기록했어.");
    expect(out.briefFeedback).toEqual([
      "1:1 교전은 1회라 결정력을 평가하기에는 표본이 적어.",
      "생존 시간은 1200초야. 조기 탈락 기준에 해당하지 않아.",
      "관측 기록만으로 전방 위치나 교전 의도를 단정할 수 없어.",
      "피해형 투척은 2회라 명중률을 판단하기 어려워. 다음 경기에서는 투척 후 피해가 들어갔는지 확인해 봐.",
      "고립 지수 1.2로 아군과 가까운 대열을 유지했어.",
      "12:12 장면에선 72m 거리를 시원하게 뚫어냈잖아.",
    ]);
    expect(out.finalVerdict).toBe("다음 교전에서는 아군의 상태를 확인하고 지원 가능한 상황인지 점검해.");
    expect(applyMatchSpicyBanmal(JSON.stringify(out))).toBe(JSON.stringify(out));
  });

  it("못한 점을 먼저 비꼬고, 재료가 없으면 붙이지 않는다", () => {
    expect(matchSpicyJab({ ...base, stats: { ...base.stats, winPlace: 1 }, duelStats: { totalDuels: 6, wins: 1 } })).toMatch(/1:1/);
    expect(matchSpicyJab(base)).toBeNull();
    expect(matchSpicyJab({})).toBeNull();
    expect(applyMatchSpicyJab("not-json", cases[0][1])).toBe("not-json");
  });

  it("요약 한마디는 못 미친 지표를 비꼬고, 모두 평균 이상이면 인정하며, 비교 불가면 붙이지 않는다", () => {
    const ids = ["damage_average", "initiative_rate", "pressure_index", "counter_failure_rate", "reaction_latency", "duel_win_rate", "solo_kill_share", "death_phase", "isolation_average", "backup_latency"];
    for (const id of ids) {
      for (const intensity of ["weak", "mid", "strong"] as const) {
        const variants = new Set(Array.from({ length: 128 }, (_, i) => summaryCardSpicyJab([id], false, `ctx-${i}`, intensity)!));
        expect(variants.size, `${id}:${intensity}`).toBeGreaterThanOrEqual(intensity === "weak" ? 3 : 6);
        for (const jab of variants) {
          expect(jab).toBeTruthy();
          // 지표 이름의 "1:1"·"3초"만 허용하고 측정값 숫자는 쓰지 않는다.
          expect(jab.replace(/1:1|3초/gu, "")).not.toMatch(/\d/u);
          expect(hasUnsupportedSummaryInference(jab) || hasUnsupportedSummaryAdvice(jab)).toBe(false);
          expect(findAiCoachingQualityFindings(jab, { blockingOnly: true })).toEqual([]);
          // 약한 차이에는 센 놀림을 쓰지 않는다.
          if (intensity !== "strong") expect(jab).not.toMatch(SUMMARY_STRONG_JAB_PATTERN);
        }
      }
    }
    // 기절 후 대응은 사실만 보이므로 놀림 문장이 없다.
    expect(summaryCardSpicyJab(["knock_response"], false, "ctx")).toBe(summaryCardSpicyJab(["unknown"], false, "ctx"));
    expect(summaryCardSpicyJab([], true, "ctx")).toMatch(/인정|물러날게|한 표/);
    expect(summaryCardSpicyJab([], false, "ctx")).toBeNull();
  });

  it("요약 매운맛 의견은 문장 끝만 반말로 바꾸고, 다시 적용해도 같다", () => {
    const text = "백업 속도는 비교 평균보다 느립니다. 선제 타격 성공률은 비교 평균과 같습니다. 다음 교전 전에 팀원 위치를 확인하세요. 상대 위치를 확인해 보세요. 마지막 교전을 돌아보세요.";
    const banmal = "백업 속도는 비교 평균보다 느려. 선제 타격 성공률은 비교 평균과 같아. 다음 교전 전에 팀원 위치를 확인해. 상대 위치를 확인해 봐. 마지막 교전을 돌아봐.";
    expect(toSummarySpicyBanmal(text)).toBe(banmal);
    expect(toSummarySpicyBanmal(banmal)).toBe(banmal);
    // 문장 중간의 존댓말 어미는 건드리지 않는다.
    expect(toSummarySpicyBanmal("높습니다만 확인하세요")).toBe("높습니다만 확인해");
  });
});

describe("실데이터 평가에서 나온 문장 보정", () => {
  const oneDuel = { duelStats: { totalDuels: 1, wins: 0 } };

  it("1:1 교전 1회로 성과를 단정하거나 승률을 올리라고 하지 않는다", () => {
    const input = {
      briefFeedback: ["교전 1회 중 1:1 교전 승률 0%를 기록하여 단 한 번의 교전 시도에서 성과를 내지 못했습니다."],
      actionItems: [{ icon: "🎯", title: "1:1 교전 집중", desc: "교전 시 명중률과 승률을 높이기 위해 사격 타이밍을 점검하십시오." }],
    };
    const result = JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify(input), oneDuel));
    expect(result.briefFeedback[0]).toBe("1:1 교전은 1회라 결정력을 평가하기에는 표본이 적습니다.");
    expect(result.actionItems[0]).toEqual({ icon: "🎯", title: "1:1 교전 기록 확인", desc: "다음 교전에서는 1:1 상황이 어떻게 시작되고 끝났는지 확인해 보세요." });
    expect(JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify(result), oneDuel))).toEqual(result);
  });

  it.each([
    "고립 지수 0.35로 양호한 대열 유지를 보였으나 1:1 교전 승률 0%에 그쳤습니다.",
    "다음 경기에서는 교전 승률과 유틸리티 활용도를 보완해야 합니다.",
  ])("1:1 교전 1회의 다른 단정 표현도 보류한다: %s", sentence => {
    const result = JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify({ finalVerdict: sentence, actionItems: [{ icon: "🎯", title: "교전 승률 개선", desc: "1:1 교전 상황에서의 대응력을 높이기 위해 교전 전후의 사격 정확도를 점검하십시오." }] }), oneDuel));
    expect(result.finalVerdict).toBe("1:1 교전은 1회라 결정력을 평가하기에는 표본이 적습니다.");
    expect(result.actionItems[0].title).toBe("1:1 교전 기록 확인");
    const practice = JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify({ actionItems: [{ icon: "🎯", title: "교전 승률 개선", desc: "1:1 교전 상황에서의 대응 능력을 보완하기 위해 사격 연습을 시도하십시오." }] }), oneDuel));
    expect(practice.actionItems[0].title).toBe("1:1 교전 기록 확인");
  });

  it("확인된 모델 오타를 고친다", () => {
    expect(sanitizeAiCoachingLanguageText("다음 교전에서 아들과의 연계 상황도 함께 점검해 보세요.")).toBe("다음 교전에서 아군과의 연계 상황도 함께 점검해 보세요.");
    expect(sanitizeAiCoachingLanguageText("다음 경지에서 거리 유지 상황을 점검해 보세요.")).toBe("다음 경기에서 거리 유지 상황을 점검해 보세요.");
  });
});

describe("스쿼드 총평 보정", () => {
  it("다른 칸 문장을 반복한 총평은 빼고, 대조가 아닌 '~지만'은 문장을 나눈다", () => {
    const spicy = applySquadEvidencePolicy({
      summary: "최근 10경기에서 우승 2회를 기록했습니다. 치킨 먹은 기록은 부정할 수가 없네.",
      strength: "연막 구출 성공 기록이 5회입니다.",
      overallOpinion: "최근 10경기에서 우승 2회를 기록했습니다. 치킨 먹은 기록은 부정할 수가 없네. 연막 구출 성공 기록이 5회입니다.",
    }, {}, null, undefined, [], { coachingStyle: "spicy" }) as any;
    // 반복만 있던 총평은 서버 마무리 한마디만 남고, 다시 적용해도 한 번만 붙는다.
    // 이 입력은 팀 재료가 없어 마무리 한마디 없이 짧은 마감 문장만 남는다.
    expect(spicy.overallOpinion).toBe("기록부는 여기까지야.");
    expect(applySquadEvidencePolicy(spicy, {}, null, undefined, [], { coachingStyle: "spicy" })).toEqual(spicy);
    const mild = applySquadEvidencePolicy({ overallOpinion: "최근 10경기에서 우승 2회를 거두었지만 다음 경기도 기대됩니다." }, {}, null, undefined, [], { coachingStyle: "mild" }) as any;
    expect(mild.overallOpinion).toBe("최근 10경기에서 우승 2회를 기록했습니다. 다음 경기도 기대됩니다.");
    const zero = applySquadEvidencePolicy({ overallOpinion: "최근 10경기에서 우승 0회를 기록했지만 다음 경기도 기대됩니다." }, {}, null, undefined, [], { coachingStyle: "mild" }) as any;
    expect(zero.overallOpinion).toContain("기록했지만");
    const conjunction = applySquadEvidencePolicy({ strength: "최근 10경기에서 우승 2회를 기록했습니다.", overallOpinion: "하지만 최근 10경기에서 우승 2회를 기록했습니다. 다음 경기도 기대됩니다." }, {}, null, undefined, [], { coachingStyle: "mild" }) as any;
    expect(conjunction.overallOpinion).toBe("다음 경기도 기대됩니다.");
    const withheld = applySquadEvidencePolicy({ overallOpinion: "해당 평가는 행동 근거가 부족해 보류합니다." }, {}, null, undefined, [], { coachingStyle: "mild" }) as any;
    expect(withheld.overallOpinion).toBe("다음 경기에서도 지금의 호흡을 이어가 보세요.");
  });
});

describe("스쿼드 매운맛 마무리", () => {
  it("놀림만 있으면 비꼬고, 칭찬만 있으면 머쓱해하고, 섞이면 양쪽을 인정한다", async () => {
    const { squadSpicyCloser } = await import("@/lib/pubg-analysis/squadPunchlines");
    expect(squadSpicyCloser([{ kind: "roast" }], "a,b")).toMatch(/^(?:기록부가 할 말이 많은|매운맛이 할 일이 많았던|기록부 빨간 줄이)/u);
    // "평균보다 적어" 같은 칭찬 사실 뒤에 "매운맛이 할 일이 많았던"이 붙던 모순을 막는다.
    expect(squadSpicyCloser([{ kind: "hype" }, { kind: "roast" }], "a,b")).toMatch(/^(?:잘한 기록도 놀릴 기록도|칭찬할 건 칭찬했고|이번 기록은 반은 박수|좋은 숫자랑 아픈 숫자가)/u);
    expect(squadSpicyCloser([{ kind: "hype" }], "a,b")).toMatch(/^(?:트집 잡을 데가 없어|칭찬만 하다 끝나는|이번 기록엔 놀릴 거리가 안 보여)/u);
    expect(squadSpicyCloser([], "a,b")).toBeNull();
  });
});

describe("남은 문장 보정", () => {
  it("첫 타격 적중률처럼 측정하지 않는 지표 조언을 점검 문장으로 바꾼다", () => {
    const result = JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify({ actionItems: [{ icon: "🎯", title: "교전 집중", desc: "다음 경기에서는 교전 상황에서 조금 더 여유를 가지고 첫 타격 적중률을 높이는 데 집중해 보세요." }] }), {}));
    expect(result.actionItems[0].desc).toBe("다음 교전에서는 선제 타격 이후 교전 결과를 확인해 보세요.");
  });

  it("에임·집중도처럼 측정하지 않는 능력 점검 제안을 바꾼다", () => {
    const result = JSON.parse(applyMatchAiEvidencePolicy(JSON.stringify({ actionItems: [{ icon: "🎯", title: "교전 점검", desc: "교전 상황에서 생존율을 높이기 위해 첫 반격 타이밍과 에임 집중도를 점검하십시오." }] }), {}));
    expect(result.actionItems[0].desc).toBe("다음 교전에서는 교전이 시작된 위치와 결과를 확인해 보세요.");
  });

  it("수치 뒤 어색한 '~면서' 연결을 '~이고'로 고친다", () => {
    const mild = applySquadEvidencePolicy({ overallOpinion: "최근 10경기 우승 기록이 2회면서 다음 경기도 기대됩니다." }, {}, null, undefined, [], { coachingStyle: "mild" }) as any;
    expect(mild.overallOpinion).toBe("최근 10경기 우승 기록이 2회이고 다음 경기도 기대됩니다.");
  });
});

describe("2026-12-06 운영 말투·오타 보정", () => {
  it("받침 ㅆ 과거형 존댓말을 반말로 맞춘다", () => {
    const out = JSON.parse(applyMatchSpicyBanmal(JSON.stringify({ briefFeedback: ["우리 팀이 833의 피해를 주며 화력을 보탰습니다."] })));
    expect(out.briefFeedback[0]).toBe("우리 팀이 833의 피해를 주며 화력을 보탰어.");
  });

  it("확인된 모델 오타를 고친다", async () => {
    const { sanitizeAiCoachingLanguageText } = await import("@/lib/pubg-analysis/aiCoachingQuality");
    expect(sanitizeAiCoachingLanguageText("우리 팀이 먼저 사겠했어도 교전 직후 주변 경부터 철저히 해 봐.")).toBe("우리 팀이 먼저 사격했어도 교전 직후 주변 경계부터 철저히 해 봐.");
    expect(sanitizeAiCoachingLanguageText("교전 후 주변 경을 확인해 봐.")).toBe("교전 후 주변 경계를 확인해 봐.");
    expect(sanitizeAiCoachingLanguageText("교전 후 주변 경를 확인해 봐.")).toBe("교전 후 주변 경계를 확인해 봐.");
    expect(sanitizeAiCoachingLanguageText("팀원이 쓰러졌는데 내가 한 소생률은 0%였어.")).toBe("팀원이 쓰러졌는데 내 소생률은 0%였어.");
  });

  it("추측 종결 -나 봐는 조언이 아니어서 한마디가 끝에 붙는다", () => {
    const duel = { ...base, duelStats: { totalDuels: 4, wins: 3 } };
    const jab = matchSpicyJab(duel)!;
    const story = "첫 교전은 이겼어. 이번에는 기절이 먼저였나 봐.";
    expect(JSON.parse(applyMatchSpicyJab(JSON.stringify({ finalVerdict: story }), duel)).finalVerdict).toBe(`${story} ${jab}`);
    const softGuess = "첫 교전은 이겼어. 다음엔 상대가 먼저 쐈나 봐.";
    expect(JSON.parse(applyMatchSpicyJab(JSON.stringify({ finalVerdict: softGuess }), duel)).finalVerdict).toBe(`${softGuess} ${jab}`);
    // "뒤쪽이나 봐"는 권유라 한마디가 앞에 들어간다.
    const suggestion = "첫 교전은 이겼어. 왼쪽 엄폐물 뒤쪽이나 봐.";
    expect(JSON.parse(applyMatchSpicyJab(JSON.stringify({ finalVerdict: suggestion }), duel)).finalVerdict).toBe(`첫 교전은 이겼어. ${jab} 왼쪽 엄폐물 뒤쪽이나 봐.`);
  });

  it("은퇴한 긴 1:1 문장은 지금의 짧은 변형보다 먼저 지워 꼬리가 남지 않는다", () => {
    for (const matchId of ["m1", "m2", "m3", "m4", "m5", "m6"]) {
      const duel = { ...base, matchId, duelStats: { totalDuels: 4, wins: 3 } };
      const once = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "기록을 확인했어. 1:1은 진 것보다 이긴 게 훨씬 많았네. 이건 인정." }), duel);
      expect(JSON.parse(once).finalVerdict).toBe(`기록을 확인했어. ${matchSpicyJab(duel)}`);
      expect(applyMatchSpicyJab(once, duel)).toBe(once);
    }
    const none = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "기록을 확인했어. 1:1 성적표는 자랑해도 되겠어. 이건 인정." }), { ...base, matchId: "none" });
    expect(JSON.parse(none).finalVerdict).toBe("기록을 확인했어.");
  });
});

describe("2026-12-09 운영 점검 보정", () => {
  it("차이가 작은 카드에 쓰면 안 되는 센 놀림을 잡는다", () => {
    for (const text of ["연막 활용이 너무 부족해서 아군이 기절했을 때 아무것도 못 하고 있잖아.", "구출이 하나도 없잖아.", "연막을 안 깔면 어떡해."]) {
      expect(SUMMARY_STRONG_JAB_PATTERN.test(text)).toBe(true);
    }
    expect(SUMMARY_STRONG_JAB_PATTERN.test("연막 구출 기록이 살짝 적었네.")).toBe(false);
  });
});

describe("배포 후 코칭 근거 회귀", () => {
  it("팀 순위와 교전 승리, 다음 경기 목표를 구별한다", () => {
    const input = JSON.stringify({ signatureSub: "7킬로 팀 승리에 크게 기여했네.", briefFeedback: ["마지막 교전에서 승리했어.", "다음 판엔 팀 승리에 기여해 봐."] });
    const checked = applyMatchAiEvidencePolicy(input, { stats: { winPlace: 2, kills: 7 } });
    expect(JSON.parse(checked).signatureSub).toContain("2위");
    expect(JSON.parse(checked).briefFeedback).toEqual(JSON.parse(input).briefFeedback);
    expect(applyMatchAiEvidencePolicy(input, { stats: { winPlace: 1 } })).toBe(input);
  });
  it("생존 시간에 맞춰 과거 광탈 문구도 교체한다", () => {
    for (const seconds of [240, 455, 803]) {
      const match = { ...base, stats: { ...base.stats, timeSurvived: seconds }, deathPhase: 3 };
      const text = applyMatchSpicyJab(JSON.stringify({ finalVerdict: "기록을 봐. 낙하산 접고 짐 풀자마자 귀가한 판이었어." }), match);
      expect(text).not.toMatch(/낙하산|자기장 구경/);
      expect(matchSpicyJab(match) === null).toBe(seconds >= 600);
      expect(applyMatchSpicyJab(text, match)).toBe(text);
    }
  });
  it.each(["먼저 때릴 생각은 안 하고 매번 얻어맞기 바쁘잖아.", "의지만 앞서고 결과가 따르지 않아.", "언제까지 뒤에서 구경만 할 거야?"])("기록으로 단정할 수 없는 표현을 제외한다 %s", line => {
    expect(hasUnsupportedSummaryInference(line)).toBe(true);
    expect(applyMatchAiEvidencePolicy(JSON.stringify({ finalVerdict: line }), base)).not.toContain(line);
  });
  it("비교 근거 없는 연막 횟수는 약점으로 쓰지 않는다", () => {
    const result = applySquadEvidencePolicy({ weakness: "연막 구출 성공 수가 3회에 그침. 우승 기록은 0회야." }, { totalSmokeRescues: 3 }, null);
    expect(result.weakness).not.toContain("그침");
    expect(result.weakness).toContain("우승");
  });
});

it("고립 지수가 낮을 때 평균을 넘겼다고 쓰지 않는다", () => {
  for (let i = 0; i < 30; i++) expect(summaryCardSpicyJab([], true, String(i), "strong")).not.toContain("평균을 크게 넘겼네");
});

it("개인 기록이 충분한 팀원에게만 약점 단정 없이 점검할 장면을 제안한다", () => {
  const profiles = [4, 2].map(matches => ({ name: String(matches), records: { firstDeaths: { count: 1, matches }, initiative: null, farFromTeam: null } }));
  const input = { memberFeedbacks: profiles.map(({name}) => ({ name, fault: "", advice: "", praise: "" })) };
  const result = applySquadEvidencePolicy(input, {}, null, undefined, profiles);
  expect(result.memberFeedbacks[0].fault).toBe("");
  expect(result.memberFeedbacks[0].advice).toContain("4경기 중 생존 시간 팀 내 최단은 1회");
  expect(result.memberFeedbacks[1].advice).toBe("");
  expect(applySquadEvidencePolicy(result, {}, null, undefined, profiles)).toEqual(result);
});

describe("단일 경기 피아식별 한마디", () => {
  const own = { ...base, timeline: [{ type: "KNOCK", isMe: true, playerName: "Me", ts: 1 }, { type: "TEAM_KNOCK", attacker: "me", playerName: "Mate", ts: 2 }] };
  const enemy = { ...base, timeline: [own.timeline[0], { type: "TEAM_KNOCK", attacker: "Enemy", playerName: "Mate", ts: 2 }] };
  const text = JSON.stringify({ finalVerdict: "좋은 화력이었습니다." });
  it("내가 팀원을 눕힌 경기에만 붙이고 다시 적용해도 한 번이다", () => {
    expect(matchSpicyJab(own)).toMatch(/우리 편|피아식별/u);
    expect(matchSpicyJab(enemy) ?? "").not.toMatch(/우리 편|피아식별/u);
    const mild = applyMatchMildFriendlyFire(text, own);
    expect(mild).toContain("우리 편인지");
    expect(applyMatchMildFriendlyFire(mild, own)).toBe(mild);
    expect(applyMatchMildFriendlyFire(text, enemy)).toBe(text);
  });
});
