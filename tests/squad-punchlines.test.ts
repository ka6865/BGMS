import { describe, expect, it } from "vitest";
import { buildSquadAiCoachingPrompt } from "@/lib/pubg-analysis/squadAiCoachingPrompt";
import { formatSquadPunchlineBlock, toSpicySquadFact, selectSquadMemberPunchlines, squadMemberPraise, selectSquadPunchlines, SQUAD_PUNCHLINE_KIND_LIMIT, SQUAD_PUNCHLINE_LIMIT } from "@/lib/pubg-analysis/squadPunchlines";

// 테스트 입력은 필요한 값만 바꿔 쓰므로 느슨한 타입을 쓴다.
type LooseInput = Record<string, any>;

// 측정 가능한 지표가 모두 있는 팀 입력이다. 테스트마다 필요한 값만 덮어쓴다.
function teamInput(overrides: LooseInput = {}) {
  return {
    stats: {
      avgIsolation: null,
      avgTradeLatency: 15300,
      totalTradeKills: 4,
      totalTeammateKnocks: 10,
      totalRevives: 1,
      totalSmokeRescues: 0,
      avgCoverRate: null,
      totalTeamWipes: null,
    },
    squadGrade: null,
    benchmarkStats: { avgTradeLatency: 10400, avgReviveRate: 17, avgSmokeRate: 3.6, avgIsolation: null, avgTeamWipes: null, sampleCount: 900 },
    matchesSummary: [],
    roleProfiles: [],
    ...overrides,
  };
}

const duoProfiles = [
  { name: "KangHeeSung_", totalKills: 8, totalDamage: 1120, shares: { damage: 73, kill: 67, assist: 50, dbno: 69 } },
  { name: "MiaeQ_Q", totalKills: 4, totalDamage: 420, shares: { damage: 27, kill: 33, assist: 50, dbno: 31 } },
];

describe("squad punchline team facts", () => {
  it("picks a backup-slow roast with both measured seconds", () => {
    const picks = selectSquadPunchlines(teamInput());
    const backup = picks.find((item) => item.id === "backup_slow");
    expect(backup).toEqual({
      id: "backup_slow",
      kind: "roast",
      metric: "avgTradeLatency",
      fact: "백업 속도 평균 15.3초, 전체 팀 평균 10.4초로 평균보다 느립니다.",
    });
  });

  it("drops the backup fact when the trade sample is below three kills", () => {
    const picks = selectSquadPunchlines(teamInput({ stats: { ...teamInput().stats, totalTradeKills: 2 } }));
    expect(picks.map((item) => item.id)).not.toContain("backup_slow");
  });

  it("drops the backup fact when the population benchmark is unavailable", () => {
    const picks = selectSquadPunchlines(teamInput({ benchmarkStats: { avgTradeLatency: null, avgReviveRate: 17 } }));
    expect(picks.map((item) => item.id)).not.toContain("backup_slow");
  });

  it("calls a backup inside the 30 percent band neutral", () => {
    // 10400 대비 12000은 1.15배라 기준 1.3배에 못 미친다.
    const picks = selectSquadPunchlines(teamInput({ stats: { ...teamInput().stats, avgTradeLatency: 12000 } }));
    expect(picks.map((item) => item.id)).not.toContain("backup_slow");
    expect(picks.map((item) => item.id)).not.toContain("backup_fast");
  });

  it("marks a fast backup as a hype fact", () => {
    const picks = selectSquadPunchlines(teamInput({ stats: { ...teamInput().stats, avgTradeLatency: 7000 } }));
    expect(picks.find((item) => item.id === "backup_fast")).toMatchObject({ kind: "hype", fact: "백업 속도 평균 7.0초, 전체 팀 평균 10.4초로 평균보다 빠릅니다." });
  });

  it("교전 손익은 양쪽 기절이 10번 이상이고 차이가 뚜렷할 때만 말한다", () => {
    const fight = (enemyDowns: number, teamDowns: number) =>
      selectSquadPunchlines(teamInput({ performance: { enemyDowns, teamDowns } })).find((item) => item.metric === "fightBalance");
    expect(fight(46, 20)).toMatchObject({ id: "fight_balance_high", kind: "hype", fact: "교전에서 적을 눕힌 횟수가 46번으로 우리 팀이 누운 20번보다 많습니다." });
    expect(fight(12, 25)).toMatchObject({ id: "fight_balance_low", kind: "roast", fact: "교전에서 적을 눕힌 횟수가 12번으로 우리 팀이 누운 25번보다 적습니다." });
    expect(fight(11, 10)).toBeUndefined();
    expect(fight(8, 1)).toBeUndefined();
  });

  it("기절 후 대응은 높을 때만 칭찬하고 낮다고 놀리지 않는다", () => {
    const response = (responded: number, assessable: number, teamMode?: "duo") => selectSquadPunchlines(teamInput({
      teamMode, stats: { ...teamInput().stats, knockResponse: { responded, assessable } },
    })).find((item) => item.metric === "knockResponse");
    expect(response(11, 12)).toMatchObject({ id: "knock_response_high", kind: "hype", fact: "손쓸 수 있었던 아군 기절 12번 중 11번을 살리거나 되갚는 데 성공했습니다." });
    // 이전 계산 경기가 섞여 일부 경기만 셌으면 경기 수를 밝힌다.
    expect(selectSquadPunchlines(teamInput({ stats: { ...teamInput().stats, observedMatchCount: 20, knockResponse: { responded: 15, assessable: 16, matchCount: 11 } } }))
      .find((item) => item.metric === "knockResponse")?.fact).toMatch(/^기록이 남은 11경기에서 손쓸 수 있었던 아군 기절 16번 중 15번/);
    // 듀오는 대응이 쉬워 기준이 더 높다.
    expect(response(13, 15)).toBeDefined();
    expect(response(13, 15, "duo")).toBeUndefined();
    expect(response(7, 7)).toBeUndefined();
    expect(response(1, 12)).toBeUndefined();
  });

  it("hypes smoke rescues only when the rate clearly beats the population rate", () => {
    const smoke = (totalSmokeRescues: number | null, totalTeammateKnocks: number, avgSmokeRate: number | null = 7) =>
      selectSquadPunchlines(teamInput({
        stats: { ...teamInput().stats, totalSmokeRescues, totalTeammateKnocks, totalRevives: 3 },
        benchmarkStats: { ...teamInput().benchmarkStats, avgSmokeRate },
      })).find((item) => item.metric === "smokeRescueRate");
    // 40회 중 5회(12.5%)는 평균 7%의 1.3배 이상이고 차이도 3%p 이상이다.
    expect(smoke(5, 40)).toMatchObject({ id: "smoke_rescue_high", kind: "hype", fact: "아군 기절 40회 중 연막 구출 5회로 전체 팀 평균보다 높습니다." });
    // 80회 중 5회(6.3%)는 평균 수준이라 재료가 아니다.
    expect(smoke(5, 80)).toBeUndefined();
    expect(smoke(0, 40)).toBeUndefined();
    expect(smoke(1, 5)).toBeUndefined();
    expect(smoke(5, 40, null)).toBeUndefined();
    expect(smoke(5, 40)?.fact).not.toMatch(/%|비율|률|아꼈|안 쓰|던졌/);
  });

  it("compares knocks per match to the population average", () => {
    const knocks = (totalTeammateKnocks: number, observedMatchCount: number | null, avgTeammateKnocks: number | null = 4.5) =>
      selectSquadPunchlines(teamInput({
        stats: { ...teamInput().stats, totalTeammateKnocks, observedMatchCount },
        benchmarkStats: { ...teamInput().benchmarkStats, avgTeammateKnocks },
      })).find((item) => item.metric === "knocksPerMatch");
    expect(knocks(20, 3)).toMatchObject({ id: "knocks_many", kind: "roast", fact: "팀 경기당 아군 기절 6.7회, 전체 팀 평균 4.5회로 평균보다 많습니다." });
    expect(knocks(24, 10)).toMatchObject({ id: "knocks_few", kind: "hype", fact: "팀 경기당 아군 기절 2.4회, 전체 팀 평균 4.5회로 평균보다 적습니다." });
    expect(knocks(45, 10)).toBeUndefined();
    expect(knocks(20, 2)).toBeUndefined();
    expect(knocks(20, null)).toBeUndefined();
    expect(knocks(20, 3, null)).toBeUndefined();
  });

  it("turns knock facts into banmal for spicy prompts", () => {
    expect(toSpicySquadFact("팀 경기당 아군 기절 6.7회, 전체 팀 평균 4.5회로 평균보다 많습니다.")).toBe("팀 경기당 아군 기절 6.7회, 전체 팀 평균 4.5회로 평균보다 많아.");
    expect(toSpicySquadFact("팀 경기당 아군 기절 2.4회, 전체 팀 평균 4.5회로 평균보다 적습니다.")).toBe("팀 경기당 아군 기절 2.4회, 전체 팀 평균 4.5회로 평균보다 적어.");
  });

  it("never turns a damage share spread into a team fact, even an extreme one", () => {
    const picks = selectSquadPunchlines(teamInput({
      roleProfiles: [{ name: "A", shares: { damage: 95 } }, { name: "B", shares: { damage: 5 } }],
    }));
    expect(picks.map((item) => item.id)).not.toContain("damage_spread");
    expect(JSON.stringify(picks)).not.toContain("비중");
  });

  it("uses win counts only when there are at least five matches for a zero-win roast", () => {
    const five = selectSquadPunchlines(teamInput({ matchesSummary: [5, 9, 12, 14, 20].map((winPlace) => ({ winPlace })) }));
    expect(five.find((item) => item.id === "wins_zero")).toMatchObject({ kind: "roast", fact: "최근 5경기에서 우승 기록이 0회입니다." });
    const four = selectSquadPunchlines(teamInput({ matchesSummary: [5, 9, 12, 14].map((winPlace) => ({ winPlace })) }));
    expect(four.map((item) => item.id)).not.toContain("wins_zero");
  });

  it("hypes wins and treats a top-three finish as a hype only when there was no win", () => {
    const won = selectSquadPunchlines(teamInput({ matchesSummary: [1, 4, 9].map((winPlace) => ({ winPlace })) }));
    expect(won.find((item) => item.id === "wins_some")).toMatchObject({ kind: "hype", fact: "최근 3경기에서 우승 1회를 기록했습니다." });
    expect(won.map((item) => item.id)).not.toContain("best_rank_top");
    const runnerUp = selectSquadPunchlines(teamInput({ matchesSummary: [2, 6, 12, 14, 18].map((winPlace) => ({ winPlace })) }));
    expect(runnerUp.find((item) => item.id === "best_rank_top")).toMatchObject({ kind: "hype", fact: "최근 5경기 중 최고 순위는 2위입니다." });
  });

  it("ignores placements that are missing or not positive integers", () => {
    const picks = selectSquadPunchlines(teamInput({ matchesSummary: [0, null, undefined, 1.5, -2].map((winPlace) => ({ winPlace })) }));
    expect(picks.map((item) => item.id)).not.toContain("wins_zero");
    expect(picks.map((item) => item.id)).not.toContain("wins_some");
    expect(picks.map((item) => item.id)).not.toContain("best_rank_top");
  });

  it("never builds facts from unmeasured isolation, cover, or wipe metrics", () => {
    const picks = selectSquadPunchlines(teamInput({
      stats: { avgIsolation: null, avgCoverRate: null, totalTeamWipes: null, avgTradeLatency: null, totalTradeKills: null },
      benchmarkStats: { avgIsolation: 1.36, avgTeamWipes: 5.33, avgTradeLatency: 10400, avgReviveRate: 17 },
    }));
    expect(picks).toEqual([]);
    const text = JSON.stringify(picks);
    expect(text).not.toMatch(/고립|isolation|엄호|cover|전멸|wipe/i);
  });

  it("returns no facts for empty or malformed input without throwing", () => {
    expect(selectSquadPunchlines({})).toEqual([]);
    expect(selectSquadPunchlines({ stats: { avgTradeLatency: Number.NaN, totalTradeKills: "x" }, benchmarkStats: null })).toEqual([]);
    expect(selectSquadPunchlines({ roleProfiles: [null, {}] as never })).toEqual([]);
  });

  it("selects deterministically, caps the total and each direction", () => {
    const input = teamInput({
      stats: { ...teamInput().stats, totalSmokeRescues: 0, totalTeammateKnocks: 10, totalRevives: 1 },
      squadGrade: "A",
      roleProfiles: duoProfiles,
      matchesSummary: [2, 5, 8, 12, 15].map((winPlace) => ({ winPlace })),
    });
    const first = selectSquadPunchlines(input);
    expect(selectSquadPunchlines(input)).toEqual(first);
    expect(first.length).toBeLessThanOrEqual(SQUAD_PUNCHLINE_LIMIT);
    expect(first.filter((item) => item.kind === "roast").length).toBeLessThanOrEqual(SQUAD_PUNCHLINE_KIND_LIMIT);
    expect(first.filter((item) => item.kind === "hype").length).toBeLessThanOrEqual(SQUAD_PUNCHLINE_KIND_LIMIT);
    expect(first.length).toBeGreaterThanOrEqual(2);
    // 가중치 순서: 백업(0.47) → 우승 0회(0.4) → 최고 순위(0.3). 딜 편차는 놀림 재료가 아니다.
    expect(first.map((item) => item.id)).toEqual(["backup_slow", "wins_zero", "best_rank_top"]);
  });

  it("does not pad the list when only one fact is measurable", () => {
    const picks = selectSquadPunchlines(teamInput({ stats: { ...teamInput().stats, totalTradeKills: 0, avgTradeLatency: null, totalSmokeRescues: null, knockResponse: { responded: 9, assessable: 10 } } }));
    expect(picks.length).toBe(1);
    expect(picks[0].id).toBe("knock_response_high");
  });
});

describe("squad punchline member facts", () => {
  it("gives the duo carry a hype and leaves the below-fair-share member without a praise line", () => {
    const members = selectSquadMemberPunchlines({ roleProfiles: duoProfiles });
    // 듀오 공정 분담 50%의 80%(40%)에 못 미친 27%는 칭찬 칸에 쓰지 않는다.
    expect(members).toEqual([
      { name: "KangHeeSung_", id: "member_damage_carry", kind: "hype", metric: "damageShare", fact: "팀 딜 비중이 73%입니다." },
    ]);
  });

  it("keeps the steady line near fair share and drops it far below (4인 23% 유지, 13% 생략, 18%는 킬 25%로 킬만)", () => {
    const members = selectSquadMemberPunchlines({ roleProfiles: [
      { name: "A", totalKills: 6, shares: { damage: 46, kill: 40 } },
      { name: "B", totalKills: 4, shares: { damage: 23, kill: 27 } },
      { name: "C", totalKills: 3, shares: { damage: 18, kill: 25 } },
      { name: "D", totalKills: 1, shares: { damage: 13, kill: 8 } },
    ] });
    expect(members.map((item) => [item.name, item.id, item.metric])).toEqual([
      ["A", "member_damage_carry", "damageShare"], ["B", "member_steady", "damageShare,killShare"], ["C", "member_steady", "killShare"],
    ]);
  });

  it("gives a low-damage, high-kill member only the kill-share praise and never a roast", () => {
    const members = selectSquadMemberPunchlines({
      roleProfiles: [
        { name: "Solo_A", totalKills: 6, totalDamage: 300, shares: { damage: 5, kill: 60 } },
        { name: "Solo_B", totalKills: 2, totalDamage: 900, shares: { damage: 60, kill: 20 } },
        { name: "Solo_C", totalKills: 1, totalDamage: 400, shares: { damage: 25, kill: 10 } },
        { name: "Solo_D", totalKills: 1, totalDamage: 300, shares: { damage: 10, kill: 10 } },
      ],
    });
    expect(members.find((item) => item.name === "Solo_A")).toMatchObject({
      id: "member_kill_share",
      kind: "hype",
      fact: "팀 킬 비중이 60%입니다.",
    });
    // 다른 팀원 몫 때문에 낮아진 비중은 재료가 아니다. 칭찬할 재료가 없으면 비워 둔다.
    expect(members.find((item) => item.name === "Solo_D")).toBeUndefined();
    expect(members.every((item) => item.kind === "hype")).toBe(true);
  });

  it("does not use kill shares when the team has fewer than five kills", () => {
    const members = selectSquadMemberPunchlines({
      roleProfiles: [
        { name: "A", totalKills: 1, shares: { damage: 5, kill: 100 } },
        { name: "B", totalKills: 1, shares: { damage: 95, kill: 0 } },
      ],
    });
    expect(members.find((item) => item.name === "A")).toBeUndefined();
  });

  it("skips members without measured damage shares and never invents a fact", () => {
    expect(selectSquadMemberPunchlines({ roleProfiles: [{ name: "A", shares: { damage: null, kill: null } }] })).toEqual([]);
    expect(selectSquadMemberPunchlines({ roleProfiles: [] })).toEqual([]);
  });
});

describe("squad prompt punchline block", () => {
  const promptFor = (coachingStyle: "spicy" | "mild", overrides: LooseInput = {}) => buildSquadAiCoachingPrompt({
    groupKey: "KangHeeSung_",
    stats: { avgIsolation: null, avgTradeLatency: 15300, totalTradeKills: 4, totalTeammateKnocks: 10, totalRevives: 1, totalSmokeRescues: 0, avgCoverRate: null, totalTeamWipes: null },
    roleProfiles: duoProfiles.map((profile) => ({ ...profile, role: "메인 딜러", roleDesc: "주력 화력" })),
    nickname: "KangHeeSung_",
    coachingStyle,
    squadGrade: null,
    benchmarkStats: { avgTradeLatency: 10400, avgReviveRate: 17, avgSmokeRate: 3.6, avgIsolation: null, avgTeamWipes: null, sampleCount: 900, scope: "team_population", teamMode: "duo", tier: null },
    matchCount: 5,
    teamMode: "duo",
    ...overrides,
  });

  it.each(["spicy", "mild"] as const)("puts the measured facts into the user prompt (%s)", (style) => {
    const { prompt } = promptFor(style);
    expect(prompt).toContain("[PUNCHLINE FACTS]");
    // 매운맛은 사실 문장의 끝맺음만 반말로 넘긴다. 숫자와 라벨은 같다.
    expect(prompt).toContain(style === "spicy"
      ? "backup_slow: 백업 속도 평균 15.3초, 전체 팀 평균 10.4초로 평균보다 느려."
      : "backup_slow: 백업 속도 평균 15.3초, 전체 팀 평균 10.4초로 평균보다 느립니다.");
    expect(prompt).not.toContain("damage_spread");
    expect(prompt).toContain(`KangHeeSung_ [hype] member_damage_carry: 팀 딜 비중이 73%${style === "spicy" ? "야" : "입니다"}.`);
  });

  it("states an empty fact list explicitly so the model does not invent numbers", () => {
    const { prompt } = promptFor("spicy", { stats: {}, benchmarkStats: {}, roleProfiles: [] });
    expect(prompt).toContain("측정 가능한 팀 재료가 없습니다.");
    expect(prompt).toContain("측정 가능한 개인 재료가 없습니다.");
  });

  it("lets the spicy persona joke only from the facts and gives pass lines for missing evidence", () => {
    const { systemInstruction } = promptFor("spicy");
    expect(systemInstruction).toContain("[PUNCHLINE FACTS] are the only material");
    expect(systemInstruction).toContain("Copy every number from the facts exactly");
    // 근거 없는 칸은 넘김 문장이 아니라 빈 문자열로 둔다. 화면이 빈 칸을 숨긴다.
    expect(systemInstruction).toContain('output an empty string ("") for that field');
    expect(systemInstruction).not.toContain("이건 기록이 없어서 오늘은 봐준다.");
    expect(systemInstruction).not.toContain("증거 불충분, 이번 판은 무죄 방면.");
    expect(systemInstruction).not.toContain("현재 기록만으로 개인의 약점을 단정하기 어렵습니다.");
    expect(systemInstruction).not.toContain("장부");
  });

  it("keeps the mild persona to praise and advice from the same facts", () => {
    const { systemInstruction } = promptFor("mild");
    expect(systemInstruction).toContain("PUNCHLINE FACTS are for praise and practice advice only");
    expect(systemInstruction).toContain('output an empty string ("")');
    expect(systemInstruction).not.toContain("현재 기록만으로 개인의 약점을 단정하기 어렵습니다.");
    expect(systemInstruction).not.toContain("증거 불충분, 이번 판은 무죄 방면.");
  });

  it("tells both personas that fault and advice are written by the server and records are neutral facts", () => {
    for (const style of ["spicy", "mild"] as const) {
      const { prompt, systemInstruction } = promptFor(style);
      expect(prompt).toContain("[MEASURED OBSERVATIONS]");
      expect(systemInstruction).toContain("Use shares for praise only");
      expect(systemInstruction).toContain('Always output an empty string ("") for both fault and advice');
      expect(systemInstruction).toContain("Individual records are neutral facts");
      expect(systemInstruction).not.toContain("못한 점 후보");
    }
  });
});

describe("매운맛 한마디", () => {
  const team = [
    { id: "backup_slow", kind: "roast" as const, metric: "avgTradeLatency", fact: "백업 속도 평균 15.3초, 전체 팀 평균 10.4초로 평균보다 느립니다." },
    { id: "unknown_id", kind: "hype" as const, metric: "x", fact: "알 수 없는 재료입니다." },
  ];
  const members = [
    { name: "A", id: "member_damage_carry", kind: "hype" as const, metric: "damageShare", fact: "팀 딜 비중이 73%입니다." },
    { name: "B", id: "member_low_damage", kind: "roast" as const, metric: "damageShare", fact: "팀 딜 비중은 5%입니다." },
  ];

  it("매운맛은 팀 재료 뒤에 서버가 쓴 한마디를 붙이고, 사실 문장은 끝맺음만 반말로 바꾼다", () => {
    const block = formatSquadPunchlineBlock(team, members, { jabs: true });
    expect(block).toContain("backup_slow: 백업 속도 평균 15.3초, 전체 팀 평균 10.4초로 평균보다 느려. → 한마디: 아군 기절 뒤 복수까지, 이 정도면 기록부도 기다리다 지치겠어.");
    // 개인 재료에는 한마디를 붙이지 않는다. 개인 칭찬은 서버가 따로 쓴다.
    expect(block.split("\n")).toContain("- A [hype] member_damage_carry: 팀 딜 비중이 73%야.");
  });

  it("매운맛 사실 문장은 끝맺음만 반말로 바꾸고, 다시 적용해도 같다", () => {
    const cases: Array<[string, string]> = [
      ["백업 속도 평균 15.3초로 평균보다 빠릅니다.", "백업 속도 평균 15.3초로 평균보다 빨라."],
      ["구조 성공률 25.9%로 평균보다 높습니다.", "구조 성공률 25.9%로 평균보다 높아."],
      ["연막 구출 성공 기록이 5회입니다.", "연막 구출 성공 기록이 5회야."],
      ["최근 7경기 중 최고 순위는 2위입니다.", "최근 7경기 중 최고 순위는 2위야."],
      ["최근 10경기에서 우승 3회를 기록했습니다.", "최근 10경기에서 우승 3회를 기록했어."],
      ["팀 딜 비중이 73%(A)와 27%(B)로 갈렸습니다.", "팀 딜 비중이 73%(A)와 27%(B)로 갈렸어."],
      ["알 수 없는 재료입니다.", "알 수 없는 재료입니다."],
    ];
    for (const [fact, banmal] of cases) {
      expect(toSpicySquadFact(fact)).toBe(banmal);
      expect(toSpicySquadFact(banmal)).toBe(banmal);
    }
  });

  it("한마디가 없는 재료와 낮은 딜 비중에는 붙이지 않는다", () => {
    const block = formatSquadPunchlineBlock(team, members, { jabs: true });
    const lines = block.split("\n");
    expect(lines).toContain("- [hype] unknown_id: 알 수 없는 재료입니다.");
    expect(lines).toContain("- B [roast] member_low_damage: 팀 딜 비중은 5%야.");
  });

  it("옵션이 없으면 한마디 없이 기존 모양 그대로다", () => {
    expect(formatSquadPunchlineBlock(team, members)).not.toContain("한마디");
  });

  it("프롬프트는 매운맛에만 한마디를 싣는다", () => {
    const promptFor = (coachingStyle: "spicy" | "mild") => buildSquadAiCoachingPrompt({
      groupKey: "KangHeeSung_",
      stats: { avgIsolation: null, avgTradeLatency: 15300, totalTradeKills: 4, totalTeammateKnocks: 10, totalRevives: 1, totalSmokeRescues: 0, avgCoverRate: null, totalTeamWipes: null },
      roleProfiles: duoProfiles.map((profile) => ({ ...profile, role: "메인 딜러", roleDesc: "주력 화력" })),
      nickname: "KangHeeSung_",
      coachingStyle,
      squadGrade: null,
      benchmarkStats: { avgTradeLatency: 10400, avgReviveRate: 17, avgSmokeRate: 3.6, avgIsolation: null, avgTeamWipes: null, sampleCount: 900, scope: "team_population", teamMode: "duo", tier: null },
      matchCount: 5,
      teamMode: "duo",
    });
    expect(promptFor("spicy").prompt).toContain("→ 한마디:");
    expect(promptFor("mild").prompt).not.toContain("한마디");
    expect(promptFor("spicy").systemInstruction).toContain("must contain that 한마디");
  });
});

describe("새 재료 문장은 근거 정책을 통과한다", () => {
  it.each([
    "교전에서 적을 눕힌 횟수가 46번으로 우리 팀이 누운 20번보다 많습니다.",
    "손쓸 수 있었던 아군 기절 12번 중 11번을 살리거나 되갚는 데 성공했습니다.",
  ])("%s", async (fact) => {
    const { applySquadEvidencePolicy } = await import("@/lib/pubg-analysis/squadAiEvidence");
    const stats = { avgTradeLatency: 8000, totalTradeKills: 1, totalTeammateKnocks: 30, totalRevives: 10, totalSmokeRescues: 1 };
    const spicy = toSpicySquadFact(fact);
    expect(spicy).toMatch(/(?:많아|성공했어)\.$/);
    expect(applySquadEvidencePolicy({ strength: spicy }, stats, null, {}, [], { coachingStyle: "spicy" }).strength).toBe(spicy);
    expect(applySquadEvidencePolicy({ strength: fact }, stats, null, {}, [], { coachingStyle: "mild" }).strength).toBe(fact);
  });
});

describe("squad steady praise uses only the chosen share", () => {
  it("딜 비중은 낮고 킬 비중이 공정 분담 이상이면 킬 기록만 칭찬한다", () => {
    const members = selectSquadMemberPunchlines({ roleProfiles: [
      { name: "A", totalKills: 4, shares: { damage: 39, kill: 33 } },
      { name: "B", totalKills: 1, shares: { damage: 20, kill: 8 } },
      { name: "C", totalKills: 4, shares: { damage: 13, kill: 33 } },
      { name: "D", totalKills: 3, shares: { damage: 27, kill: 25 } },
    ] });
    const c = members.find((item) => item.name === "C")!;
    expect(c.metric).toBe("killShare");
    expect(squadMemberPraise(c, "spicy", { damage: 13, kill: 33 })).toBe("팀 킬 33%를 기록했네.");
    expect(squadMemberPraise(members.find((item) => item.name === "B")!, "spicy", { damage: 20, kill: 8 })).toBe("팀 딜 20%와 킬 8%를 기록했네.");
  });
});

describe("squad praise when damage share is very low", () => {
  const four = (target: { damage: number; kill: number }) => selectSquadMemberPunchlines({ roleProfiles: [
    { name: "T", totalKills: 4, shares: target },
    { name: "U", totalKills: 4, shares: { damage: 40, kill: 25 } },
    { name: "V", totalKills: 4, shares: { damage: 30, kill: 25 } },
    { name: "W", totalKills: 4, shares: { damage: 20, kill: 25 } },
  ] }).find((item) => item.name === "T");

  it("딜 10%여도 킬이 공정 분담 이상이면 킬 기록만 칭찬한다", () => {
    const pick = four({ damage: 10, kill: 25 })!;
    expect(pick).toMatchObject({ id: "member_steady", metric: "killShare" });
    expect(squadMemberPraise(pick, "spicy", { damage: 10, kill: 25 })).toBe("팀 킬 25%를 기록했네.");
  });

  it("딜 10%에 킬 몫이 크면 킬 칭찬에 낮은 딜 비중을 붙이지 않는다", () => {
    const pick = four({ damage: 10, kill: 50 })!;
    expect(pick).toMatchObject({ id: "member_kill_share", metric: "killShare" });
    expect(squadMemberPraise(pick, "spicy", { damage: 10, kill: 50 })).not.toMatch(/딜 10%/u);
    expect(squadMemberPraise(pick, "spicy", { damage: 10, kill: 50 })).toMatch(/^팀 킬 50%, /u);
  });
});
