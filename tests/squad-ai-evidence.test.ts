import { describe, expect, it } from "vitest";
import { buildSquadReview, varyReportTail } from "@/lib/pubg-analysis/squadReview";
import { sanitizeAiCoachingLanguage } from "@/lib/pubg-analysis/aiCoachingQuality";
import { sanitizeSquadAbilityClaims } from "@/lib/pubg-analysis/squadAiPolicy";
import { applySquadEvidencePolicy } from "@/lib/pubg-analysis/squadAiEvidence";

describe("squad partial evidence prose", () => {
  it("keeps member advice stable across fresh and cached evidence cleanup", () => {
    const source = { memberFeedbacks: [{ name: 'player', praise: '관측된 처치 기록입니다.', fault: '확인할 기록이 부족합니다.', advice: '집중사격을 더 연습하세요.' }] };
    const first = applySquadEvidencePolicy(source, { avgCoverRate: null }, null, { focusFire: null });
    expect(applySquadEvidencePolicy(first, { avgCoverRate: null }, null, { focusFire: null })).toEqual(first);
  });
  it("withholds derived focus-fire evaluation even with a raw rate", () => {
    const result = applySquadEvidencePolicy({ squadGrade: "A", summary: "집중사격이 우수합니다.", coaching: "평균 백업 속도는 5.36초입니다." },
      { avgCoverRate: 0.3, avgTradeLatency: 5360, totalTradeKills: 3 }, null, { focusFire: null });
    expect(result.squadGrade).toBeNull();
    expect(result.summary).toContain("보류");
    expect(result.coaching).toBe("평균 백업 속도는 5.36초입니다.");
  });
  it("does not keep unsupported support-fire judgments introduced by language cleanup", () => {
    const result = applySquadEvidencePolicy(sanitizeAiCoachingLanguage({
      summary: "나머지 팀원들의 화력 지원이 전무합니다.",
      coaching: "지원 사격이 부족합니다. 집중 화력이 부족합니다.",
    }), { avgCoverRate: null }, null);
    expect(result.summary).toContain("보류");
    expect(result.coaching).toContain("보류");
    expect(result.summary).not.toContain("보완이 필요");
  });
  it("keeps real recovery counts but withholds rates without recovery evidence", () => {
    const result = applySquadEvidencePolicy({
      summary: "아군 소생은 3회입니다.", strength: "소생 성공률은 80%입니다.",
      weakness: "연막 구출 능력이 부족합니다.",
    }, { totalRevives: 3, totalSmokeRescues: 0, totalTeammateKnocks: null }, null, { survivalCare: null });
    expect(result.summary).toBe("아군 소생은 3회입니다.");
    expect(result.strength).toBe("");
    expect(result.weakness).toContain("보류");
  });
  it("preserves observed zero and canonical grades", () => {
    const result = applySquadEvidencePolicy({ squadGrade: "S", summary: "연막 구출은 0회입니다.", coaching: "백업 속도는 0초입니다." },
      { totalSmokeRescues: 0, avgTradeLatency: 0, totalTradeKills: 3 }, "B");
    expect(result.squadGrade).toBe("B");
    expect(result.summary).toBe("연막 구출은 0회입니다.");
    expect(result.coaching).toBe("백업 속도는 0초입니다.");
  });
});

describe("스쿼드 서버 응답 품질", () => {
  it.each(["mild", "spicy"] as const)("평균보다 느린 백업 속도를 강점으로 쓰지 않는다: %s", (coachingStyle) => {
    const strength = "아군 기절 후 백업 속도는 12.67초로 전체 팀 평균 12.20초보다 0.47초 느리지만 빠른 복구가 돋보여.";
    const run = (avgTradeLatency: number) => applySquadEvidencePolicy({ summary: "요약", strength, weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [] },
      { totalTradeKills: 11, avgTradeLatency }, null, undefined, [], { coachingStyle, benchmarkStats: { avgTradeLatency: 12200 } }).strength;
    expect(run(12670)).toBe("");
    expect(run(11000)).not.toBe("");
  });

  const source = { summary: "요약", strength: "", weakness: "", coaching: "", overallOpinion: "요약", memberFeedbacks: [] };
  const performance = { enemyDowns: 12, teamDowns: 25 };

  it.each(["fight_balance_low", "knocks_many", "backup_slow"])("적격 팀 격차가 있으면 빈 약점과 조건부 점검을 채운다: %s", (id) => {
    const stats = id === "fight_balance_low" ? {} : id === "knocks_many"
      ? { totalTeammateKnocks: 30, observedMatchCount: 3 }
      : { totalTradeKills: 5, avgTradeLatency: 15000 };
    const options = { coachingStyle: "spicy", ...(id === "fight_balance_low" ? { performance } : {}), benchmarkStats: { avgTeammateKnocks: 4, avgTradeLatency: 10000 } };
    const once = applySquadEvidencePolicy(source, stats, null, undefined, [], options);
    expect(once.weakness).toMatch(/보다 (?:적어|많아|느려)\./);
    expect(once.coaching).toMatch(/면.*(?:확인|점검)|돌려 봐/);
    expect(applySquadEvidencePolicy(once, stats, null, undefined, [], options)).toEqual(once);
  });

  it.each(["duo", "squad"] as const)("%s 옛 기절 조언과 중복 약점을 새 무승 약점에 맞춘다", teamMode => {
    const options = { teamMode, coachingStyle: "spicy", benchmarkStats: { avgTeammateKnocks: 4 },
      matchesSummary: Array.from({ length: 10 }, () => ({ winPlace: 4 })) };
    const stats = { totalTeammateKnocks: 30, observedMatchCount: 3 };
    const run = (input: typeof source) => applySquadEvidencePolicy(input, stats, null, undefined, [], options);
    const first = run(source);
    expect(first.weakness).toContain("기절");
    const summary = first.weakness.split(". ")[0] + ".";
    for (const input of [{ coaching: first.coaching }, { weakness: "이 팀은 말이지, " + summary }]) {
      const result = run({ ...source, summary, ...input });
      expect(result.weakness).toContain("우승 기록이 0회");
      expect(result.weakness).not.toContain("기절");
      expect(result.coaching).toContain("우승이 없다면");
      expect(run(result)).toEqual(result);
    }
    expect(run({ ...source, summary, coaching: "마지막 장면을 확인해 봐." }).coaching).toBe("마지막 장면을 확인해 봐.");
  });

  it("첫 약점이 요약에 나오면 별도로 확인된 다음 약점을 쓴다", () => {
    const options = { coachingStyle: "spicy", performance, matchesSummary: Array.from({ length: 5 }, () => ({ winPlace: 4 })) };
    const run = (input: typeof source) => applySquadEvidencePolicy(input, {}, null, undefined, [], options);
    const first = run(source);
    const second = run({ ...source, summary: first.weakness });
    expect(second.weakness).not.toBe("");
    expect(second.weakness).not.toBe(first.weakness);
    expect(run(second)).toEqual(second);
  });

  it("서버가 채운 약점 사실은 총평에서 반복하지 않는다", () => {
    const options = { coachingStyle: "spicy", performance };
    const once = applySquadEvidencePolicy(source, {}, null, undefined, [], options);
    expect(once.weakness).toContain("우리 팀이 누운 25번보다 적어");
    expect(once.overallOpinion).not.toContain("우리 팀이 누운 25번보다 적어");
    expect(once.overallOpinion).not.toBe("");
    expect(applySquadEvidencePolicy(once, {}, null, undefined, [], options)).toEqual(once);
  });

  it("우승 0회 약점은 선택기의 최소 5경기 기준을 그대로 따른다", () => {
    for (const count of [4, 5]) {
      const options = { coachingStyle: "spicy", matchesSummary: Array.from({ length: count }, () => ({ winPlace: 4 })) };
      const once = applySquadEvidencePolicy(source, {}, null, undefined, [], options);
      expect(once.weakness).toBe(count === 5 ? "최근 5경기에서 우승 기록이 0회야." : "");
      expect(once.coaching).toBe(count === 5 ? "다음 경기에도 우승이 없다면, 마지막 교전 기록부터 함께 점검해 봐." : "");
      expect(applySquadEvidencePolicy(once, {}, null, undefined, [], options)).toEqual(once);
    }
  });

  it("공백뿐인 칸도 적격 근거로 채우고 이미 있는 코칭은 보존한다", () => {
    const options = { coachingStyle: "spicy", performance };
    const once = applySquadEvidencePolicy({ ...source, weakness: "  ", coaching: " \n " }, {}, null, undefined, [], options);
    expect(once.weakness).toContain("우리 팀이 누운 25번보다 적어");
    expect(once.coaching).toContain("먼저 누운 교전");
    const existing = applySquadEvidencePolicy({ ...source, coaching: "기록을 함께 점검해 봐." }, {}, null, undefined, [], options);
    expect(existing.coaching).toBe("기록을 함께 점검해 봐.");
    expect(applySquadEvidencePolicy(once, {}, null, undefined, [], options)).toEqual(once);
  });

  it("킬 비중만 있으면 기록으로 쓰고 유효한 비중이 없으면 모델 칭찬을 남기지 않는다", () => {
    const profiles = [
      { name: "Kill", totalKills: 5, shares: { damage: null, kill: 50 } },
      { name: "Missing", totalKills: 0, shares: { damage: 101, kill: Number.NaN } },
    ];
    const input = { ...source, memberFeedbacks: profiles.map(({ name }) => ({ name, praise: "팀 화력의 중심이야", fault: "", advice: "" })) };
    const once = applySquadEvidencePolicy(input, {}, null, undefined, profiles, { coachingStyle: "spicy" });
    expect(once.memberFeedbacks[0].praise).toBe("팀 킬 50%를 기록했네.");
    expect(once.memberFeedbacks[1].praise).toBe("");
    expect(applySquadEvidencePolicy(once, {}, null, undefined, profiles, { coachingStyle: "spicy" })).toEqual(once);
  });

  it("후보가 없거나 딜 분배·낮은 구조율·연막 0회만 있으면 약점과 코칭을 비워 둔다", () => {
    for (const stats of [{}, { totalTeammateKnocks: 20, totalRevives: 1, totalSmokeRescues: 0 }]) {
      const profiles = [{ name: "A", shares: { damage: 90 } }, { name: "B", shares: { damage: 10 } }];
      const options = { coachingStyle: "spicy", benchmarkStats: { avgReviveRate: 30, avgSmokeRate: 7 } };
      const once = applySquadEvidencePolicy(source, stats, null, undefined, profiles, options);
      expect(once.weakness).toBe("");
      expect(once.coaching).toBe("");
      expect(applySquadEvidencePolicy(once, stats, null, undefined, profiles, options)).toEqual(once);
    }
  });

  it.each(["spicy", "mild"])("우승만 있어도 중복 제거 뒤 총평에 근거가 남는다: %s", (coachingStyle) => {
    const options = { coachingStyle, matchesSummary: [{ winPlace: 1 }, { winPlace: 1 }, { winPlace: 4 }] };
    const once = applySquadEvidencePolicy({ ...source, overallOpinion: "최근 3경기에서 우승 2회를 기록했습니다." }, {}, null, undefined, [], options);
    expect(once.overallOpinion).toContain("최근 3경기에서 우승 2회");
    expect(once.overallOpinion).not.toBe("기록부는 여기까지야.");
    expect(applySquadEvidencePolicy(once, {}, null, undefined, [], options)).toEqual(once);
  });

  it.each(["spicy", "mild"])("요약·강점에 이미 쓴 사실은 총평에서 반복하지 않는다: %s", (coachingStyle) => {
    const options = { coachingStyle, matchesSummary: [{ winPlace: 2 }, { winPlace: 4 }, { winPlace: 6 }], analyzedMatchCount: 2 };
    const once = applySquadEvidencePolicy({ ...source,
      summary: "최근 3경기에서 우승 기록이 0회입니다.",
      strength: "상세 분석 가능한 2경기 기준 최근 3경기 중 최고 순위는 2위입니다.",
      overallOpinion: "최근 3경기에서 우승 기록이 0회입니다." }, {}, null, undefined, [], options);
    expect(once.strength).toBe("최근 3경기 중 최고 순위는 2위입니다.");
    expect(once.overallOpinion).not.toContain("우승 기록이 0회");
    expect(once.overallOpinion).not.toContain("최고 순위는 2위");
    expect(once.overallOpinion).not.toBe("");
    expect(applySquadEvidencePolicy(once, {}, null, undefined, [], options)).toEqual(once);
  });

  it.each(["spicy", "mild"])("총평 연결은 근거의 방향으로 정한다: %s", (coachingStyle) => {
    for (const [avgTradeLatency, connector] of [[5000, "했고"], [15000, "지만"]] as const) {
      const stats = { avgTradeLatency, totalTradeKills: 5 };
      const options = { coachingStyle, benchmarkStats: { avgTradeLatency: 10000 }, matchesSummary: [{ winPlace: 1 }, { winPlace: 3 }, { winPlace: 5 }] };
      // 약점 칸이 비면 매운맛은 서버가 백업 사실로 채우고 총평에서 뺀다. 여기서는 총평 연결만 보려고 약점을 채워 둔다.
      const once = applySquadEvidencePolicy({ ...source, weakness: "약점", overallOpinion: "백업이 높은 반면 우승 1회를 기록했네." }, stats, null, undefined, [], options);
      expect(once.overallOpinion).toContain(connector);
      expect(once.overallOpinion).not.toContain("반면");
      expect(once.overallOpinion).toContain("백업 속도 평균");
      expect(once.overallOpinion).toContain("우승 1회");
      expect(applySquadEvidencePolicy(once, stats, null, undefined, [], options)).toEqual(once);
    }
  });

  it.each(["spicy", "mild"])("모든 팀원의 칭찬은 실측 비중으로 만들고 낮은 비중은 칭찬 칸을 비운다: %s", (coachingStyle) => {
    const profiles = [
      { name: "Low", totalKills: 2, shares: { damage: 10, kill: 13 } },
      { name: "High", totalKills: 7, shares: { damage: 47, kill: 47 } },
      { name: "Other", totalKills: 6, shares: { damage: 43, kill: 40 } },
    ];
    const input = { ...source, memberFeedbacks: profiles.map(({ name }) => ({ name, praise: "딜 99%·킬 99%로 화력의 한 축을 맡았네", fault: "", advice: "" })) };
    const once = applySquadEvidencePolicy(input, {}, null, undefined, profiles, { coachingStyle });
    expect(once.memberFeedbacks[0].praise).toBe("");
    expect(once.memberFeedbacks[1].praise).toMatch(/47%.*화력/);
    expect(once.memberFeedbacks[2].praise).toBe(coachingStyle === "spicy" ? "팀 딜 43%와 킬 40%를 기록했네." : "팀 딜 43%와 킬 40%를 기록했습니다.");
    for (const member of once.memberFeedbacks.slice(1)) {
      expect(member.praise).not.toContain("99%");
      expect(member.praise).toMatch(/[.!?]$/);
    }
    expect(applySquadEvidencePolicy(once, {}, null, undefined, profiles, { coachingStyle })).toEqual(once);
  });
});

describe("스쿼드 칸 성격 정리 (2026-12-06 운영 사례)", () => {
  const options = { coachingStyle: "spicy", matchesSummary: [{ winPlace: 1 }, { winPlace: 4 }, { winPlace: 6 }] };
  const base = { summary: "요약이야.", strength: "", weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [] };

  it("약점 칸의 칭찬 재료와 코칭 칸의 재료·점수 문장을 빼고 재적용해도 같다", () => {
    const stats = { totalTeammateKnocks: 20, totalSmokeRescues: 2 };
    const once = applySquadEvidencePolicy({ ...base,
      weakness: "최근 3경기에서 우승 1회를 기록했어. 치킨 먹은 기록은 부정할 수가 없네.",
      coaching: "연막 구출 성공 수 2회로 연막 구출 점수 24점인데 더 신중하게 던져 봐." }, stats, null, undefined, [], options);
    expect(once.weakness).toBe("");
    expect(once.coaching).toContain("우승한 판");
    expect(once.coaching).not.toMatch(/점수|24점/);
    expect(applySquadEvidencePolicy(once, stats, null, undefined, [], options)).toEqual(once);
  });

  it("강점 칸의 놀림 재료와 끝맺음 없이 잘린 조각을 뺀다", () => {
    const once = applySquadEvidencePolicy({ ...base,
      strength: "최근 5경기에서 우승 기록이 0회야. 우승 트로피 진열장은 아직 텅 비어 있어. 화력의 49%를 혼자 떠안은 캐리" }, {}, null, undefined, [], { ...options, matchesSummary: [{ winPlace: 4 }, { winPlace: 5 }, { winPlace: 6 }, { winPlace: 7 }, { winPlace: 8 }] });
    expect(once.strength).toBe("");
  });

  it("팀 재료가 있으면 요약 칸의 보류 문구를 재료 사실로 바꾼다", () => {
    const once = applySquadEvidencePolicy({ ...base, summary: "해당 평가는 행동 근거가 부족해 보류합니다." }, {}, null, undefined, [], { ...options, coachingStyle: "mild" });
    expect(once.summary).toBe("최근 3경기에서 우승 1회를 기록했습니다.");
  });
});

describe("스쿼드 칸 성격 정리 리뷰 반영 (PR #548)", () => {
  const recent = [{ winPlace: 1 }, { winPlace: 4 }, { winPlace: 6 }];
  const base = { summary: "", strength: "", weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: [] };

  it("매운맛 넘김 문장으로 바뀐 보류 요약도 팀 재료로 채운다", () => {
    const sanitized = sanitizeAiCoachingLanguage({ ...base, summary: "해당 평가는 행동 근거가 부족해 보류합니다." });
    const once = applySquadEvidencePolicy({ ...sanitized, summary: "이건 기록이 없어서 오늘은 봐준다." }, {}, null, undefined, [], { coachingStyle: "spicy", matchesSummary: recent });
    expect(once.summary).toBe("최근 3경기에서 우승 1회를 기록했어.");
  });

  it.each(["spicy", "mild"])("대조로 이어진 약점 문장은 남긴다: %s", (coachingStyle) => {
    const weakness = "최근 3경기에서 우승 1회를 기록했지만 나머지 두 경기에서는 첫 교전에 탈락했습니다.";
    const once = applySquadEvidencePolicy({ ...base, summary: "요약이야.", weakness }, {}, null, undefined, [], { coachingStyle, matchesSummary: recent });
    expect(once.weakness).toBe(weakness);
  });

  it("요약을 채울 때 상세 분석 범위를 붙인다", () => {
    const matchesSummary = Array.from({ length: 10 }, (_, index) => ({ winPlace: index + 5 }));
    const once = applySquadEvidencePolicy({ ...base, summary: "해당 평가는 행동 근거가 부족해 보류합니다." },
      { totalTeammateKnocks: 12, observedMatchCount: 3 }, null, undefined, [],
      { coachingStyle: "mild", matchesSummary, analyzedMatchCount: 3, benchmarkStats: { avgTeammateKnocks: 1 } });
    expect(once.summary).toBe("최근 10경기 중 상세 분석 가능한 3경기 기준 팀 경기당 아군 기절 4회, 전체 팀 평균 1회로 평균보다 많습니다.");
  });

  it("마침표 없이 끝난 완결 제안은 남기고 캐리 별명 조각만 뺀다", () => {
    const once = applySquadEvidencePolicy({ ...base, summary: "요약이야.", strength: "화력의 49%를 혼자 떠안은 캐리", coaching: "최근 3경기 기록부터 보렴" }, {}, null, undefined, [], { coachingStyle: "spicy", matchesSummary: recent });
    expect(once.strength).toBe("");
    expect(once.coaching).toBe("최근 3경기 기록부터 보렴");
  });
});

it("개인별 관측 범위를 구분하고 약점이 없어도 기록을 복기한다", () => {
  const common = { firstDeaths: { matches: 8, count: 1 }, initiative: null, farFromTeam: null };
  const profiles = [
    { name: "A", records: { ...common, initiative: { attempts: 8, successes: 5, matches: 4 } } },
    { name: "B", records: { ...common, damage: { avg: 180, baseline: 200, matches: 5 } } },
    { name: "C", records: { ...common, damage: { avg: 100, baseline: 200, matches: 4 } } },
  ];
  const input = { coaching: "", weakness: "", memberFeedbacks: profiles.map(({ name }) => ({ name, advice: "", fault: "" })) };
  const options = { coachingStyle: "spicy", matchesSummary: [{ winPlace: 1 }] };
  const once = applySquadEvidencePolicy(input, {}, null, undefined, profiles, options);
  expect(once.coaching).toContain("우승한 판");
  expect(once.memberFeedbacks.map(m => m.fault)).toEqual(["", "", ""]);
  expect(once.memberFeedbacks[0].advice).toContain("8회 중 5회");
  expect(once.memberFeedbacks[1].advice).toContain("5분 이상 생존한 5경기의 평균 피해량은 180");
  expect(once.memberFeedbacks[2].advice).toContain("8경기 중 생존 시간 팀 내 최단은 1회");
  expect(applySquadEvidencePolicy(once, {}, null, undefined, profiles, options)).toEqual(once);
});

it("같은 2인이라도 게임 모드에 맞는 복수 대사만 사용하고 캐시 재처리 시 보존한다", () => {
  const members = [{ name: "A" }, { name: "B" }];
  const stats = { avgTradeLatency: 14000, totalTradeKills: 5 };
  const raw = { summary: "기록 확인.", weakness: "", coaching: "", overallOpinion: "" };
  for (const teamMode of ["duo", "squad"] as const) {
    const options = { coachingStyle: "spicy", teamMode, benchmarkStats: { avgTradeLatency: 10000 } };
    const run = (input: typeof raw) => applySquadEvidencePolicy(input, stats, null, {}, members, options);
    const result = run(raw);
    expect(result.weakness).toContain("14.0초");
    expect(result.weakness).toMatch(teamMode === "duo" ? /둘이|짝꿍/ : /회의|까먹/);
    if (teamMode === "duo") expect(result.coaching).toContain("짝꿍");
    expect(run(result)).toEqual(result);
    expect(run({ ...raw, summary: "듀오 기록입니다. 스쿼드 기록입니다. 4인 합류가 필요합니다." }).summary)
      .toBe(teamMode === "duo" ? "듀오 기록입니다." : "스쿼드 기록입니다.");
  }
});

it("매운맛 약점의 백업 속도는 평균보다 30% 이상 느릴 때만 남긴다", () => {
  const slow = "백업 속도가 전체 팀 평균보다 더 느려.";
  const raw = { summary: "기록 확인.", strength: "", weakness: slow, coaching: "", overallOpinion: "" };
  const run = (input: typeof raw, avgTradeLatency: number, coachingStyle: "spicy" | "mild" = "spicy", performance: { enemyDowns: number; teamDowns: number } | null = null) =>
    applySquadEvidencePolicy(input, { avgTradeLatency, totalTradeKills: 6 }, null, {}, [], {
      coachingStyle, teamMode: "squad", performance, benchmarkStats: { avgTradeLatency: 10000 },
    });
  expect(run(raw, 13000).weakness).toBe(slow);
  const near = run(raw, 12999);
  expect(near.weakness).toBe("");
  expect(run(near, 12999)).toEqual(near);
  // 백업 속도와 무관한 약점과 착한맛은 그대로 두고, 다른 약점이 있으면 그 기록으로 채운다.
  expect(run({ ...raw, weakness: `${slow} 아군 기절이 많았어.` }, 12999).weakness).toBe("아군 기절이 많았어.");
  for (const weakness of ["복수가 평균보다 느려.", "복수가 늦었어. 11.9초나 걸렸어.", slow + " 11.9초나 걸렸어."]) {
    expect(run({ ...raw, weakness }, 11900).weakness).toBe("");
  }
  expect(run({ ...raw, weakness: slow + " 11.9초나 걸렸어. 30초 안에 적을 못 잡았어." }, 11900).weakness).toBe("30초 안에 적을 못 잡았어.");
  const fights = { enemyDowns: 12, teamDowns: 25 };
  const mixed = run({ ...raw, weakness: "백업 속도가 느려서 팀 복수 성공률 앞에선 의리 얘기 잠깐 접자." }, 11900, "spicy", fights);
  expect(mixed.weakness).not.toContain("백업");
  expect(mixed.weakness).toContain("우리 팀이 누운 25번보다 적어");
  expect(run(mixed, 11900, "spicy", fights)).toEqual(mixed);
  expect(run(raw, 12999, "mild").weakness).toBe(slow);
  expect(run(raw, 12999, "spicy", fights).weakness).toContain("우리 팀이 누운 25번보다 적어");
});

describe("매운맛 팀 조합 복기", () => {
  const profiles = [[37,34,0],[21,26,253],[24,26,310],[18,14,265]].map(([damage,kill,avg], i) => ({
    name: "Player" + i, shares: { damage, kill }, totalKills: 5,
    records: { firstDeaths: null, farFromTeam: null,
      initiative: i ? null : { successes: 21, attempts: 30, matches: 9 },
      damage: i ? { avg, matches: 7, baseline: 320 } : null },
  }));
  const stats = { totalRevives: 23, totalTeammateKnocks: 46, knockResponse: { assessable: 40, responded: 37 } };
  const options = { coachingStyle: "spicy", 
    matchesSummary: [1,1,1,3,5,8,9,10,11].map(winPlace => ({ winPlace })) };
  const source = { summary: "", weakness: "", coaching: "", overallOpinion: "", memberFeedbacks: profiles.map(({name}) => ({name, praise:"", fault:"", advice:""})) };
  it("4인 화력과 킬 분담을 구분하고 복기 질문과 캐시 재처리를 검증한다", () => {
    const run = (input: typeof source) => applySquadEvidencePolicy(input, stats, "A-", undefined, profiles, {...options, teamMode:"squad"});
    const result = run(source);
    const members = result.memberFeedbacks;
    expect(members[0].praise).toContain("1.48인분");
    expect(members[0].advice).toContain("나머지 9회");
    expect(members[1].praise).toContain("킬로그");
    expect(members[2].praise).toContain("저울");
    expect(members.every(m => !m.fault)).toBe(true);
    expect(new Set(members.slice(1).map(m => m.advice.split(". ")[1])).size).toBe(3);
    expect(result.overallOpinion).toContain("살리든 갚든 하나는 꼭");
    expect(run(result)).toEqual(result);
  });
  it("듀오에 4인 기준이나 동시 역할 분담을 넣지 않는다", () => {
    const duo = profiles.slice(0,2).map((p,i) => ({...p, shares:{damage:i?39:61,kill:i?25:75}}));
    const result = applySquadEvidencePolicy({...source, memberFeedbacks:source.memberFeedbacks.slice(0,2)}, stats, "A", undefined, duo, {...options,teamMode:"duo"});
    expect(result.overallOpinion).toContain("짝꿍");
    expect(result.coaching).toContain("살리거나 되갚은 장면");
    expect(result.coaching).not.toMatch(/스쿼드|한 명이/);
    expect(result.memberFeedbacks[0].praise).not.toContain("인분");
  });
});

describe("착한맛 팀 기록 정리", () => {
  const names = ["Alpha", "Bravo", "Charlie"];
  const damage = (avg: number) => ({ firstDeaths: null, farFromTeam: null, initiative: null, damage: { avg, matches: 6, baseline: 340 } });
  const profiles = names.map((name, i) => ({ name, shares: { damage: [60, 25, 15][i], kill: [60, 25, 15][i] }, totalKills: 5, records: damage([300, 136, 250][i]) }));
  const games = Array.from({ length: 4 }, (_, i) => ({ matchId: `m${i}`, mapName: "Baltic_Main", winPlace: i + 2, fullResult: { team: names.map((name, n) => (
    { name, DBNOs: 0, assists: 0, revives: 0, timeSurvived: 1200, kills: n === 0 ? (i === 1 ? 5 : 0) : 1, damageDealt: n === 0 && i !== 1 ? 0 : 200 })) } }));
  const review = { ...buildSquadReview(games, names, []), links: [{ kind: "revive" as const, from: "Bravo", to: "Alpha", count: 2, matches: 4 }] };
  const source = { summary: "", strength: "", weakness: "부활 성공률이 낮습니다.", coaching: "부활 기회를 더 적극적으로 살려보세요.", overallOpinion: "총평",
    memberFeedbacks: names.map(name => ({ name, praise: "모델 칭찬", fault: "모델 지적", advice: "모델 조언" })) };
  const placements = Array.from({ length: 13 }, (_, i) => ({ winPlace: i ? 5 : 1 }));
  const run = (input: typeof source, stats = {}, extra = {}) => applySquadEvidencePolicy(input, stats, null, undefined, profiles,
    { coachingStyle: "mild", teamMode: "squad", review, matchesSummary: placements, analyzedMatchCount: 10, benchmarkStats: { avgTradeLatency: 10000 }, ...extra });

  it("개인 칭찬은 비중이 아니라 최고 경기와 팀원을 도운 기록으로 쓰고 근거가 없으면 비운다", () => {
    const [alpha, bravo, charlie] = run(source).memberFeedbacks;
    expect(alpha.praise).toMatch(/에란겔 3등 판.*5킬.*입니다\.$/u);
    expect(bravo.praise).toMatch(/^관측 4판에서 Alpha 님이 쓰러졌을 때 2번 다시 일으켜 주셨습니다\. .+입니다\.$/u);
    expect(charlie.praise).toBe("");
  });

  it("못한 점 판정 없이 중립 기록 하나와 행동 하나만 권한다", () => {
    const members = run(source).memberFeedbacks;
    expect(members.every(item => item.fault === "")).toBe(true);
    expect(members[1].advice).toMatch(/^5분 이상 생존한 6경기의 경기당 피해량은 136, 같은 모드 평균은 340입니다\. [^.]+보세요\.$/u);
  });

  it.each([
    ["피해량", (i: number) => ({ initiative: null, damage: { avg: [385, 257, 301, 412][i], matches: 12, baseline: 260 } }), /^5분 이상 생존한 12경기의 평균 피해량은 \d+입니다\. ([^.]+보세요\.)$/u],
    ["선제 타격", (i: number) => ({ damage: null, initiative: { attempts: 50, successes: 32 + i * 6, matches: 12 } }), /^선제 타격 성공은 50회 중 \d+회입니다\. (먼저 맞힌 뒤에는 [^.]+보세요\.)$/u],
  ] as const)("네 명 모두 %s 기록이어도 서로 다른 행동 하나씩 권한다", (_, records, pattern) => {
    const four = ["Alpha", "Bravo", "Charlie", "Delta"].map((name, i) => ({ name, records: { firstDeaths: null, farFromTeam: null, ...records(i) } }));
    const apply = (input: typeof source) => applySquadEvidencePolicy(input, {}, null, undefined, four, { coachingStyle: "mild", teamMode: "squad", review });
    const result = apply({ ...source, memberFeedbacks: four.map(({ name }) => ({ name, praise: "", fault: "", advice: "" })) });
    const actions = result.memberFeedbacks.map(item => pattern.exec(item.advice)?.[1]);
    expect(actions.every(Boolean)).toBe(true);
    expect(new Set(actions).size).toBe(4);
    expect(apply(result)).toEqual(result);
  });

  it("기준에 걸린 기록이 없으면 모델이 쓴 약점을 버리고, 있으면 그 기록과 행동 하나만 쓴다", () => {
    expect(run(source).weakness).toBe("");
    expect(run(source).coaching).not.toContain("부활");
    expect(run(source, { avgTradeLatency: 12999, totalTradeKills: 6 }).weakness).toBe("");
    const slow = run({ ...source, summary: "기록 확인." }, { avgTradeLatency: 13000, totalTradeKills: 6 });
    expect(slow.weakness).toContain("백업 속도 평균 13.0초");
    expect(slow.coaching).toBe("아군이 기절하면 쓰러뜨린 적의 위치부터 함께 확인해 보세요.");
    const noWin = run(source, {}, { matchesSummary: placements.map(() => ({ winPlace: 5 })) });
    expect(JSON.stringify(noWin)).not.toMatch(/우승 기록이 0회/u);
  });

  it("상세 분석 범위로 잘못 적은 우승을 전체 경기 기준으로 바로잡는다", () => {
    const result = run({ ...source, summary: "상세 분석 가능한 10경기 기준 우승 1회를 기록했고 아군 기절은 경기당 2.9회입니다.",
      strength: "최근 13경기 중 상세 분석 가능한 10경기 기준 우승 1회를 기록했습니다." });
    expect(result.summary).toBe("최근 13경기에서 우승 1회를 기록했습니다. 최근 13경기 중 상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회입니다.");
    expect(result.strength).toBe("");
    expect(run(result)).toEqual(result);
  });

  it.each([
    ["상세 분석 가능한 10경기 기준 우승 1회입니다.", "최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기 기준 우승 1회를 거뒀습니다.", "최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기에서 우승은 2회였습니다.", "최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기 기준 1회 우승을 차지했습니다.", "최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기 기준 한 번 우승했습니다.", "최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기 기준 우승 1회를 거뒀고 아군 기절은 경기당 2.9회입니다.", "최근 13경기에서 우승 1회를 기록했습니다. 최근 13경기 중 상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회입니다."],
    ["상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회이고 우승은 1회입니다.", "상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회이고 최근 13경기에서 우승 1회입니다."],
    ["상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회이며 최근 13경기에서 우승 1회를 기록했습니다.", "상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회이며 최근 13경기에서 우승 1회를 기록했습니다."],
    ["상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회입니다.", "상세 분석 가능한 10경기 기준 아군 기절은 경기당 2.9회입니다."],
  ])("종결 표현과 위치가 달라도 우승 범위를 바로잡는다: %s", (summary, expected) => {
    const result = run({ ...source, summary });
    expect(result.summary).toBe(expected);
    expect(run(result)).toEqual(result);
  });

  it("요약이 이미 말한 기록은 점검할 기록에서 되풀이하지 않고 행동은 남긴다", () => {
    const stats = { avgTradeLatency: 14000, totalTradeKills: 6 };
    const extra = { matchesSummary: [], analyzedMatchCount: undefined };
    const result = run(source, stats, extra);
    expect(result.summary).toContain("백업 속도 평균 14.0초");
    expect(result.weakness).toBe("");
    expect(result.coaching).toBe("아군이 기절하면 쓰러뜨린 적의 위치부터 함께 확인해 보세요.");
    expect(run(result, stats, extra)).toEqual(result);
    expect(run({ ...source, summary: "기록 확인." }, stats, extra).weakness).toContain("백업 속도 평균 14.0초");
  });
});

it("캐시된 답변에 남은 예전 한마디를 지금 문구로 바꾸고 다시 읽어도 같다", () => {
  const input = { summary: "최근 10경기에서 우승 2회를 기록했어. 치킨 회식 영수증은 확실하네.", strength: "", weakness: "", coaching: "", overallOpinion: "총평" };
  const run = (value: typeof input, coachingStyle: string) => applySquadEvidencePolicy(value, {}, null, undefined, [], { coachingStyle, teamMode: "squad" });
  const result = run(input, "spicy");
  expect(result.summary).toBe("최근 10경기에서 우승 2회를 기록했어. 치킨 회식은 말로만 한 게 아니네.");
  expect(run(result, "spicy")).toEqual(result);
});

describe("매운맛 약점과 맵 이야기 중복", () => {
  const story = "에란겔 6판 중 4판은 누군가 5분도 못 버텼어. 그중 최단 생존 기록은 3분 27초, 그 판 팀 킬 6, 최종 12등. 에란겔 뜨면 낙하산 펴기 전에 보험부터 들어.";
  const review = { ...buildSquadReview([], [], []), stories: [story] };
  const run = (input: { weakness: string; coaching?: string }, stats = {}) => applySquadEvidencePolicy({ summary: "기록 확인.", strength: "", coaching: "", overallOpinion: "", ...input },
    stats, null, undefined, [], { coachingStyle: "spicy", teamMode: "squad", review, benchmarkStats: { avgTradeLatency: 10000 } });

  it.each([
    "에란겔 6판 중 4판은 누군가 5분도 못 버텼고 최단 생존 기록은 3분 27초였어. 낙하산 펴기 전에 보험부터 들어.",
    "에란겔 6판 중 4판은 누군가 5분도 못 버텼어.",
    "에란겔 6판 중 4판이 5분 미만이었어.",
  ])("코칭의 서버 이야기를 되풀이한 약점은 뺀다: %s", (weakness) => {
    const result = run({ weakness });
    expect(result.weakness).toBe("");
    expect(result.coaching).toBe(varyReportTail(story));
    expect(run(result)).toEqual(result);
  });

  it("겹친 문장만 빼고 남은 약점은 지킨다", () => {
    const result = run({ weakness: "에란겔 6판 중 4판은 누군가 5분도 못 버텼어. 아군 기절은 경기당 3.1회였어." });
    expect(result.weakness).toBe("아군 기절은 경기당 3.1회였어.");
    expect(run(result)).toEqual(result);
  });

  it("뺀 자리는 기준에 걸린 다른 팀 기록으로 채운다", () => {
    const stats = { avgTradeLatency: 14000, totalTradeKills: 6 };
    const result = run({ weakness: "에란겔 6판 중 4판은 누군가 5분도 못 버텼어." }, stats);
    expect(result.weakness).toContain("14.0초");
    expect(result.coaching).toBe(varyReportTail(story));
    expect(run(result, stats)).toEqual(result);
  });

  it("요약을 채운 팀 기록은 약점에서 되풀이하지 않아 캐시를 다시 읽어도 농담만 남지 않는다", () => {
    const stats = {};
    const apply = (input: { summary: string; weakness: string; coaching: string }) => applySquadEvidencePolicy({ strength: "", overallOpinion: "", ...input }, stats, null, undefined, [],
      { coachingStyle: "spicy", teamMode: "squad", performance: { enemyDowns: 12, teamDowns: 25 } });
    const result = apply({ summary: "", weakness: "", coaching: "" });
    expect(result.summary).toContain("우리 팀이 누운 25번보다 적어");
    expect(result.weakness).toBe("");
    expect(result.coaching).toContain("먼저 누운 교전");
    expect(apply(result)).toEqual(result);
    expect(apply({ summary: "기록 확인.", weakness: "", coaching: "" }).weakness).toContain("우리 팀이 누운 25번보다 적어");
  });

  it.each([
    "미라마 6판 중 4판은 누군가 5분도 못 버텼어.",
    "에란겔 6판 중 3판은 누군가 5분도 못 버텼어.",
    "에란겔 6판 중 4판은 TOP10에도 들지 못했고 평균 순위는 17등이었어.",
    "에란겔 6판 중 4판은 아군 기절이 먼저 나왔어.",
    "에란겔에서는 초반 교전 뒤 순위가 낮았어.",
  ])("맵·숫자·내용이 다른 약점은 남긴다: %s", (weakness) => {
    expect(run({ weakness }).weakness).toBe(weakness);
  });
});

describe("강점·약점 분류와 작은 차이의 과찬", () => {
  const stats = { totalTeammateKnocks: 79, totalRevives: 30, observedMatchCount: 17, avgTradeLatency: 11690, totalTradeKills: 12 };
  const benchmarkStats = { avgReviveRate: 33.8, avgTradeLatency: 12200 };
  const run = (input: { summary?: string; strength?: string; weakness?: string }, coachingStyle: string, extra = {}, scores?: Record<string, unknown>) =>
    applySquadEvidencePolicy({ summary: "기록 확인.", strength: "", weakness: "", coaching: "", overallOpinion: "", ...input },
      { ...stats, ...extra }, null, scores, [], { coachingStyle, teamMode: "squad", benchmarkStats });

  it.each([
    "상세 분석 가능한 17경기 기준 아군 기절 79회 중 30회 부활로 전체 팀 평균 부활 성공률 33.8% 대비 38%를 기록했어.",
    "소생률은 38%였어.",
    "구조 성공률이 전체 팀 평균보다 낮아.",
    "아군 기절 79회 중 30회만 살렸어.",
    "부활 성공률 38%를 기록했지만 아직 부족해.",
  ])("소생 기록은 약점에 쓰지 않는다: %s", (sentence) => {
    const result = run({ weakness: `${sentence} 평균 순위는 17등이었어.` }, "spicy");
    expect(result.weakness).toBe("평균 순위는 17등이었어.");
    expect(run(result, "spicy")).toEqual(result);
    expect(run({ weakness: sentence }, "spicy").weakness).toBe("");
  });

  it.each([
    "소생률은 38%였지만 복수 성공률은 5%로 낮아.",
    "아군 기절은 경기당 4.6회였어.",
    "선타 기회를 3번이나 못 살렸어.",
  ])("다른 지표를 말하는 약점은 남긴다: %s", (weakness) => {
    expect(run({ weakness }, "spicy").weakness).toBe(weakness);
  });

  it("뺀 소생 문장 자리는 기준에 걸린 다른 팀 기록으로 채운다", () => {
    const slow = { avgTradeLatency: 17000 };
    const result = run({ weakness: "소생률은 38%였어." }, "spicy", slow);
    expect(result.weakness).toContain("17.0초");
    expect(run(result, "spicy", slow)).toEqual(result);
  });

  it.each(["mild", "spicy"])("보류 문구만 남은 강점은 비우고 사실이 있으면 남긴다: %s", (style) => {
    const withheld = style === "mild" ? "아군 소생 평가는 근거가 부족해 보류합니다." : "아군 소생 기록이 없어서 오늘은 봐준다.";
    const result = run({ strength: withheld }, style);
    expect(result.strength).toBe("");
    expect(run(result, style)).toEqual(result);
    expect(run({ strength: `전멸 기여는 3회입니다. ${withheld}` }, style, { totalTeamWipes: 3 }).strength).toContain("전멸 기여는 3회입니다.");
  });

  it("작은 백업 속도 차이를 우수함으로 단정하지 않고 측정값만 남긴다", () => {
    const summary = "상세 분석 가능한 17경기 기준 우리 팀은 전체 팀 평균보다 0.51초 빠른 11.69초의 백업 속도를 보이며 우수한 협동력을 증명했습니다.";
    const result = run({ summary }, "mild");
    expect(result.summary).toBe("상세 분석 가능한 17경기 기준 백업 속도 평균은 11.69초, 전체 팀 평균은 12.20초입니다.");
    expect(run(result, "mild")).toEqual(result);
    // 평가 없는 사실, 기준을 넘는 차이, 매운맛은 그대로 둔다.
    const plain = "백업 속도는 11.69초로 전체 팀 평균보다 0.51초 빠릅니다.";
    expect(run({ summary: plain }, "mild").summary).toBe(plain);
    expect(run({ summary }, "mild", { avgTradeLatency: 9000 }).summary).toBe(summary);
    expect(run({ summary }, "spicy").summary).toBe(summary);
  });
});

describe("우승 범위와 한마디 문장 경계", () => {
  const matchesSummary = Array.from({ length: 47 }, (_, i) => ({ matchId: `m${i}`, winPlace: i ? 9 : 1 }));
  const apply = (summary: string, coachingStyle: "spicy" | "mild") => applySquadEvidencePolicy(
    sanitizeSquadAbilityClaims({ summary, strength: "", weakness: "", coaching: "", overallOpinion: "총평", memberFeedbacks: [] }, coachingStyle),
    {}, null, undefined, [], { teamMode: "duo", coachingStyle, matchesSummary, analyzedMatchCount: 20 });
  const jab = "둘이 치킨 맛은 봤네. 인정.";
  it.each([
    ["라벨이 있는 원문", "상세 분석 가능한 20경기 기준, 최근 47경기에서 우승 1회를 기록했어 → 한마디: "],
    ["라벨이 지워진 기존 캐시", "상세 분석 가능한 20경기 기준, 최근 47경기에서 우승 1회를 기록했어 "],
    ["조사와 쉼표", "최근 47경기 중 상세 분석 가능한 20경기 기준으로, 최근 47경기에서 우승 1회를 기록했어. → 한마디: "],
  ])("%s에서 전체 경기 범위만 남기고 문장을 나눈다", (_, lead) => {
    for (const style of ["spicy", "mild"] as const) {
      const once = apply(lead + jab, style);
      expect(once.summary).toBe(`최근 47경기에서 우승 1회를 기록했어. ${jab}`);
      expect(apply(once.summary, style).summary).toBe(once.summary);
    }
  });
  it("이어 쓴 문장과 다른 지표의 상세 범위는 바꾸지 않는다", () => {
    for (const summary of [`최근 47경기에서 우승 1회를 기록했는데 ${jab}`, "상세 분석 가능한 20경기 기준, 적 기절 23회를 기록했어."]) {
      expect(apply(summary, "spicy").summary).toBe(summary);
    }
  });
});
