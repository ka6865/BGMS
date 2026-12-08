import { describe, expect, it } from "vitest";
import { sanitizeAiCoachingLanguageText } from "@/lib/pubg-analysis/aiCoachingQuality";
import {
  buildSummaryCards,
  buildSummaryCardComparisonText,
  normalizeSummaryCardFinal,
  parseSummaryCards,
  type SummaryCard,
  type SummaryEvidenceInput,
  type SummaryEvidenceContext,
  withParticle,
} from "@/lib/pubg-analysis/aiSummaryCards";

const context: SummaryEvidenceContext = {
  contextId: "ctx-v2",
  gameMode: "squad-fpp",
  matchType: "official",
  tier: "A",
  userMatchCount: 5,
  benchmarkSampleCount: 12,
  filterVersion: 8,
  populationVersion: 1,
};

function evidence(overrides: Partial<SummaryEvidenceInput> & Pick<SummaryEvidenceInput, "metricId" | "label" | "unit">): SummaryEvidenceInput {
  return {
    benchmarkLabel: "동일 티어 평균",
    userValue: null,
    benchmarkValue: null,
    sampleCount: null,
    ...overrides,
  };
}

function buildFixture(topics: readonly string[] = ["화력", "유틸리티 활용", "포지셔닝"]): SummaryCard[] {
  return buildSummaryCards({
    topics,
    context,
    evidence: [
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "0", benchmarkValue: "0", sampleCount: 12 }),
      evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
      evidence({ metricId: "smoke_opportunity_rate", label: "아군 기절 대비 연막 구출률", unit: "%", userValue: "0%", benchmarkValue: "0%", sampleCount: 12, numerator: 0, denominator: 0 }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "2.5" }),
    ],
  });
}

function providerIssue(card: SummaryCard, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    topicId: card.topicId,
    evidenceIds: [...card.evidenceIds],
    kindOpinion: buildSummaryCardComparisonText(card) || `${card.topic}의 기록이 관측되었습니다.`,
    spicyOpinion: `다음 경기 후 ${card.topic} 기록을 점검하세요.`,
    winner: "kind",
    reason: `${card.topic} 근거`,
    evaluation: `${card.topic} 평가`,
    ...overrides,
  };
}

function providerFinal(cards: SummaryCard[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    signature: "전술가",
    signatureSub: "검증된 이유",
    finalVerdict: "검증된 판정",
    debateIssues: cards.map((card) => providerIssue(card)),
    actionItems: [{ icon: "🎯", title: "다음 목표", desc: "다음 경기 후 근거를 확인하세요." }],
    ...overrides,
  };
}

describe("ai summary v2 card catalog", () => {
  it("표시값이 같으면 숨겨진 미세 차이를 일방적 우위로 보지 않는다", () => {
    const cards = buildFixture();
    Object.assign(cards[0].evidence[0], { userValue: "100", benchmarkValue: "100", userNumericValue: 100.004, benchmarkNumericValue: 100.001 });
    const provider = providerFinal(cards);
    (provider.debateIssues as Array<Record<string, unknown>>)[0] = providerIssue(cards[0], { winner: "draw" });
    const result = normalizeSummaryCardFinal(provider, cards, { sanitizeText: text => text, hasUnsupportedMode: () => false });
    expect(result?.final.cards[0].reason).not.toContain("모두 평균보다 유리");
    expect(result?.final.cards[0].reason).toContain("표시 기준으로 비교 평균과 같습니다");
  });
  it("builds deterministic comparisons from observed comparable facts without inferred thresholds", () => {
    const cards = buildSummaryCards({
      topics: ["화력", "교전 주도권", "유틸리티 활용"], context,
      evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "337", benchmarkValue: "296", sampleCount: 12 }),
        evidence({ metricId: "pressure_index", label: "압박 지수", unit: "", userValue: "3.03", benchmarkValue: "3.14", sampleCount: 12 }),
        evidence({ metricId: "reaction_latency", label: "평균 반응 시간", unit: "s", userValue: "0.4초", benchmarkValue: "0.6s", sampleCount: 12 }),
        evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "30회" }),
        evidence({ metricId: "smoke_opportunity_rate", label: "연막 구출률", unit: "%", userValue: "0%", benchmarkValue: "0%", sampleCount: 12, denominator: 0 }),
      ],
    });
    expect(buildSummaryCardComparisonText(cards[0])).toBe("평균 화력은 비교 평균보다 높습니다.");
    expect(buildSummaryCardComparisonText(cards[1])).toBe("압박 지수는 비교 평균과 비슷한 수준입니다. 평균 반응 시간은 비교 평균보다 빠릅니다.");
    expect(buildSummaryCardComparisonText(cards[2])).toBe("");
    expect(buildSummaryCardComparisonText(buildFixture()[0])).toBe("평균 화력은 비교 평균과 같습니다.");
    expect(buildSummaryCardComparisonText(buildFixture()[2])).toBe("");
  });

  it("값 뒤의 과/와를 읽는 소리에 맞춘다 (2026-12-06 운영 사례: 76.4%과, 0.92s과, 5과)", () => {
    const pick = (values: string[]) => values.map(value => `${value}${withParticle(value)}`);
    expect(pick(["76.4%", "0.92s", "5", "9", "2", "4", "3.2회", "150m"])).toEqual(["76.4%와", "0.92s와", "5와", "9와", "2와", "4와", "3.2회와", "150m와"]);
    expect(pick(["0", "1", "3.97", "6", "8", "42점"])).toEqual(["0과", "1과", "3.97과", "6과", "8과", "42점과"]);
    // 실제 근거 문장 호출부도 같은 조사를 쓴다.
    const reasonOf = (benchmarkValue: string, userValue: string) => {
      const cards = buildSummaryCards({ topics: ["화력", "유틸리티 활용", "포지셔닝"], context, evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue, benchmarkValue, sampleCount: 12 }),
        evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "2.5" }),
      ] });
      return normalizeSummaryCardFinal(providerFinal(cards), cards, { sanitizeText: text => text, hasUnsupportedMode: () => false })?.final.cards[0].reason;
    };
    expect(reasonOf("5", "5")).toBe("평균 화력: 5, 비교 평균 5와 같습니다.");
    expect(reasonOf("102", "100")).toMatch(/비교 평균 102와 비슷한 수준입니다\.$/u);
  });

  it("두 배 이상 격차는 배수로 쓰고, 모두 불리한 카드의 다정한 의견은 차이 크기로 나눈다 (2026-12-06 운영 사례)", () => {
    const final = (userValue: string, benchmarkValue: string) => {
      const cards = buildSummaryCards({ topics: ["화력", "유틸리티 활용", "포지셔닝"], context, evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue, benchmarkValue, sampleCount: 12 }),
        evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "2.5" }),
      ] });
      return normalizeSummaryCardFinal(providerFinal(cards), cards, { sanitizeText: text => text, hasUnsupportedMode: () => false })!.final.cards[0];
    };
    expect(final("218.67", "42.82").reason).toBe("평균 화력: 218.67, 비교 평균 42.82의 약 5.1배입니다.");
    expect(final("300", "200").reason).toMatch(/약 50% 높습니다\.$/u);
    const strong = final("100", "400").kindOpinion, weak = final("350", "400").kindOpinion;
    expect(strong).toContain("차이가 커서");
    expect(weak).not.toBe(strong);
    expect(`${strong} ${weak}`).not.toContain("지표는 이번 관측에서 비교 평균에 못 미쳤습니다");
    // 차이 크기 문장은 방향을 말하지 않는다(낮을수록 좋은 시간 지표에도 쓰인다).
    expect(`${strong} ${weak}`).not.toMatch(/따라잡|보태|못 미쳤/u);
    // 표시된 비교 평균이 0이면 배수·백분율을 말하지 않는다.
    expect(final("2", "0").reason).not.toMatch(/배|약 \d+%/u);
  });

  it("owns comparison reasons after validation without promoting a neutral opinion", () => {
    const cards = buildFixture();
    const complete = normalizeSummaryCardFinal(providerFinal(cards, { analysisStatus: "partial" }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(complete).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete" } });
    // reason은 서버가 수치와 차이를 함께 쓴다.
    expect(complete?.final.cards[0].reason).toBe("평균 화력: 0, 비교 평균 0과 같습니다.");

    const issues = cards.map(card => providerIssue(card));
    issues[0].kindOpinion = "검증된 경기 지표를 바탕으로 분석합니다.";
    const neutral = normalizeSummaryCardFinal(providerFinal(cards, { analysisStatus: "complete", debateIssues: issues }), cards, {
      sanitizeText: text => text,
      hasUnsupportedMode: () => false,
    });
    // 중립 의견은 카드를 숨기지 않고 서버 비교로 대신하며, 승자를 만들지 않는다.
    expect(neutral).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete" } });
    expect(neutral?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null, reason: "평균 화력: 0, 비교 평균 0과 같습니다." });
    expect(neutral?.final.cards[0].kindOpinion.startsWith(buildSummaryCardComparisonText(cards[0]))).toBe(true);
    expect(neutral?.final.cards[1].analysisStatus).toBe("ready");
  });

  it.each([
    "고립 지수가 다소 높게 관측됩니다.",
    "팀원과의 거리를 유지하며 안정적인 대열을 형성하려는 노력이 엿보입니다.",
    "평균 고립 지수가 낮아 대열을 안정적으로 유지하고 있습니다.",
    "낮은 고립 지수로 안정적인 대열을 유지하고 있습니다.",
  ])("withholds a user-only isolation judgment without losing other cards: %s", opinion => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[2].kindOpinion = opinion;
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ cacheable: false, usable: true, final: { analysisStatus: "partial" } });
    expect(result?.rejectReasons).toContain("positioning:conclusion");
    expect(result?.final.cards[2]).toMatchObject({ analysisStatus: "unavailable", winner: null, evidence: cards[2].evidence });
    expect(result?.final.cards[0].analysisStatus).toBe("ready");
    const forged = structuredClone(result!.final);
    forged.cards[2] = { ...cards[2], analysisStatus: "ready", kindOpinion: opinion, spicyOpinion: "다음 교전 전에 팀원 위치를 확인하세요.", reason: "관측된 고립 지수를 확인했습니다.", evaluation: "다음 교전에서 점검하세요." };
    expect(parseSummaryCards(forged)).toBeNull();
  });

  it("keeps user-only isolation observations and next-engagement checks usable", () => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[2] = providerIssue(cards[2], {
      kindOpinion: "평균 고립 지수는 2.5로 관측되었습니다.",
      spicyOpinion: "다음 교전 전에 팀원 위치와 함께 대응할 수 있는지 확인해 보세요.",
    });
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete" } });
    // 수치가 든 모델 의견 대신 관측 한계만 쓰고, 수치는 reason에 둔다.
    expect(result?.final.cards[2]).toMatchObject({ analysisStatus: "ready", kindOpinion: "비교 자료가 없어 관측 기록만 확인했습니다.", spicyOpinion: "다음 교전 전에 팀원 위치와 함께 대응할 수 있는지 확인해 봐.", reason: "평균 고립 지수: 2.5, 비교 자료 없음.", winner: null });
    expect(parseSummaryCards(result?.final)).not.toBeNull();
  });

  it.each([
    "고립 지수가 낮다고 단정할 수 없습니다.",
    "고립 지수가 낮다고 판단할 수 없습니다.",
    "고립 지수가 낮다고 평가할 수 없습니다.",
    "고립 지수가 높다고 단정할 수 없습니다.",
    "고립 지수가 낮다는 비교 근거가 없습니다.",
    "고립 지수가 낮다고 판단할 비교 근거가 없습니다.",
    "평균 고립 지수는 2.5로 관측되었습니다. 고립 지수가 낮다고 판단할 수 없습니다.",
  ])("preserves an explicitly withheld user-only isolation judgment: %s", kindOpinion => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[2].kindOpinion = kindOpinion;
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ usable: true, cacheable: true, final: { analysisStatus: "complete" } });
    expect(result?.final.cards[2]).toMatchObject({ analysisStatus: "ready", reason: "평균 고립 지수: 2.5, 비교 자료 없음.", winner: null });
    // 숫자·비교 표현이 없는 판단 보류 문장은 그대로 쓰고, 그 밖에는 관측 한계 문장으로 바꾼다.
    expect([kindOpinion, "비교 자료가 없어 관측 기록만 확인했습니다."]).toContain(result?.final.cards[2].kindOpinion);
    expect(parseSummaryCards(result?.final)).not.toBeNull();
  });

  it.each([
    "고립 지수가 낮다고 판단할 수 없습니다. 고립 지수가 낮아 대열을 안정적으로 유지하고 있습니다.",
    "고립 지수가 낮다는 비교 근거가 없습니다. 고립 지수가 다소 높게 관측됩니다.",
    "고립 지수가 낮다고 단정할 수 없지만 안정적인 대열을 유지하는 노력이 엿보입니다.",
  ])("does not let a withheld judgment shield another unsupported conclusion: %s", kindOpinion => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[2].kindOpinion = kindOpinion;
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ usable: true, cacheable: false });
    expect(result?.final.cards[2].analysisStatus).toBe("unavailable");
    expect(result?.rejectReasons).toContain("positioning:conclusion");
  });

  it("neutralizes titles in a partial result caused by card rejection", () => {
    const cards = buildFixture();
    const provider = providerFinal(cards, { signature: "안정적인 대열의 전략가", signatureSub: "안정적인 대열을 유지합니다." });
    (provider.debateIssues as Array<Record<string, unknown>>)[2].kindOpinion = "고립 지수가 낮아 대열을 안정적으로 유지하고 있습니다.";
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ usable: true, cacheable: false, final: {
      analysisStatus: "partial", signature: "AI 전술 분석", signatureSub: "검증된 경기 지표를 바탕으로 분석합니다.",
    } });
    expect(JSON.stringify(result?.final)).not.toContain("안정적인 대열");
  });

  it("drops only a neutralized action item and fills actions from the weakest metric when none remain", () => {
    const cards = buildSummaryCards({ topics: ["화력", "유틸리티 활용", "포지셔닝"], context, evidence: [
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "200", benchmarkValue: "300", sampleCount: 40 }),
      evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "2.5" }),
    ] });
    const provider = providerFinal(cards, { actionItems: [{ icon: "🎯", title: "다음 목표", desc: "AI 해석을 표시할 수 없습니다." }] });
    const result = normalizeSummaryCardFinal(provider, cards, { sanitizeText: text => text, hasUnsupportedMode: () => false });
    expect(result).toMatchObject({ cacheable: true, final: { analysisStatus: "complete" } });
    expect(result?.rejectReasons).not.toContain("action_items");
    expect(result?.final.actionItems).toEqual([{ icon: "target", title: "평균 화력 점검", desc: "다음 교전이 끝난 뒤 피해를 주기 어려웠던 거리와 상대 위치를 돌아보세요." }]);
    expect(result?.final.cards[0]).toMatchObject({ winner: "spicy", reason: "평균 화력: 200, 비교 평균 300보다 약 33% 낮습니다." });
  });

  it("preserves usable cards while omitting an invented action target and withholding unavailable references", () => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[1].evidenceIds = ["ctx-v2:smoke_opportunity_rate"];
    const unsafeAction = "팀원과의 거리를 2.0 이하로 유지하세요.";
    const safeAction = { icon: "🎯", title: "경기 점검", desc: "다음 교전 전에 팀원의 위치를 확인하세요." };
    const result = normalizeSummaryCardFinal(providerFinal(cards, {
      debateIssues: issues,
      actionItems: [{ icon: "🎯", title: "거리 목표", desc: unsafeAction }, safeAction],
    }), cards, {
      sanitizeText: text => text === unsafeAction ? "검증된 경기 지표를 바탕으로 분석합니다." : text,
      hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ cacheable: false, usable: true, final: { analysisStatus: "partial", actionItems: [safeAction] } });
    // 잘못된 행동 제안은 항목만 빠지고, 카드 근거 위반만 거절 사유로 남는다.
    expect(result?.rejectReasons).toEqual(["utility:evidence"]);
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "unavailable", evidence: cards[1].evidence });
    expect(result?.final.cards[0].analysisStatus).toBe("ready");
    expect(JSON.stringify(result?.final)).not.toContain("2.0");
    expect(parseSummaryCards(result?.final)).not.toBeNull();
  });

  // 칭호 설명과 종합 평가는 서버 문장으로 바뀌므로, 모델 원문의 다른 모드 이름은 결과를 막지 않는다.
  // 칭호에만 다른 모드가 있으면 기본 칭호로 바꾸고 결과는 완료로 둔다(2026-10-30 top_level_mode 부분 완료 2건).
  it.each([
    ["signature", "AI 전술 분석"],
    ["signatureSub", "AI 전술 분석"],
    ["finalVerdict", "AI 전술 분석"],
  ])("keeps a complete result when only discarded or replaced top-level prose names a foreign mode: %s", (field, expectedSignature) => {
    const cards = buildFixture();
    const result = normalizeSummaryCardFinal(providerFinal(cards, { [field]: "foreign-mode 설명" }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: text => typeof text === "string" && text.includes("foreign-mode"),
    });
    expect(result).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete", signature: expectedSignature, signatureSub: expect.stringContaining("관측 5경기:") } });
    expect(result?.rejectReasons).not.toContain("top_level_mode");
    expect(JSON.stringify(result?.final)).not.toContain("foreign-mode");
    expect(parseSummaryCards(result?.final)).not.toBeNull();
  });

  it.each([
    '교전 참여 빈도를 높여야 하는 것은 아닙니다.',
    '교전 참여 빈도를 높여야 할 필요는 없습니다.',
    '교전 참여 빈도를 높여야 한다는 의미는 아닙니다.',
  ])('keeps a valid limitation and its verdict through normalization and cache parsing: %s', kindOpinion => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[0] = providerIssue(cards[0], { kindOpinion });
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(true);
    // 동률 카드에는 강점 표현을 보태지 않고 서버 비교만 쓰며 캐시 검증도 통과한다.
    const expectedKind = buildSummaryCardComparisonText(cards[0]);
    expect(result?.final.cards[0]).toMatchObject({ kindOpinion: expectedKind, winner: null });
    expect(parseSummaryCards(result?.final.cards)?.[0]).toMatchObject({ kindOpinion: expectedKind, winner: null });
  });

  it.each([null, 'kind'])('rebuilds a stale victory verdict for an explicitly or newly withheld card (%s)', winner => {
    const cards = buildFixture();
    const issues = cards.map(card => providerIssue(card));
    issues[0] = providerIssue(cards[0], { winner, kindOpinion: winner === null ? '관측된 기록을 확인합니다.' : '평균 화력이 관측되었습니다. 탁월한 집중력을 보여줍니다.', evaluation: '평균 화력 기록을 확인하세요.' });
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues, finalVerdict: '화력은 착한맛 승입니다.' }), cards, { sanitizeText: text => text, hasUnsupportedMode: () => false });
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0].winner).toBeNull();
    expect(result?.final.finalVerdict).not.toContain('착한맛 승');
    expect(result?.final.finalVerdict).toContain('뚜렷한 강점이나 우선 보완점을 정하지');
    const replay = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues, finalVerdict: '화력은 착한맛 승입니다.' }), cards, { sanitizeText: text => text, hasUnsupportedMode: () => false });
    expect(replay?.final).toEqual(result?.final);
  });

  it('preserves metric coverage across normalization and rejects impossible cached counts', () => {
    const cards = buildFixture();
    cards[0].evidence[0].userMatchCount = 2;
    const normalized = normalizeSummaryCardFinal(providerFinal(cards), cards, { sanitizeText: text => text, hasUnsupportedMode: () => false });
    expect(normalized?.cacheable).toBe(true);
    expect(parseSummaryCards(normalized?.final.cards)?.[0].evidence[0].userMatchCount).toBe(2);
    for (const count of [-1, 1.5, 0, 6]) {
      const invalid = structuredClone(cards);
      invalid[0].evidence[0].userMatchCount = count;
      expect(parseSummaryCards(invalid)).toBeNull();
    }
    expect(parseSummaryCards(buildFixture())).not.toBeNull(); // old cards remain readable without inventing coverage
  });

  it.each(["draw", null])("ignores a provider %s conclusion and keeps the server conclusion through fresh, cached and legacy cards", (winner) => {
    const cards = buildSummaryCards({ topics: ["교전 주도권", "화력", "포지셔닝"], context, evidence: [
      evidence({ metricId: "initiative_rate", label: "주도권 성공률", unit: "%", userValue: "54%", benchmarkValue: "50%", sampleCount: 40 }),
      // 주도권 +4%p(척도 8)와 압박 -13%(척도 -13)의 합이 10 이내라 비등한 무승부다. 압박 차이는 최소 의미 차이 0.3을 넘는다.
      evidence({ metricId: "pressure_index", label: "평균 압박 지수", unit: "", userValue: "2.6", benchmarkValue: "3", sampleCount: 40 }),
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "0", benchmarkValue: "0", sampleCount: 40 }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
    ] });
    const issues = cards.map((card) => providerIssue(card, { winner }));
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: (text) => text, hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(true);
    // 유리·불리 지표가 섞인 카드는 draw, 같은 값만 있는 카드는 null이다.
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: "draw" });
    expect(result?.final.cards[1].winner).toBeNull();
    expect(parseSummaryCards(result?.final)?.[0].winner).toBe("draw");
    expect((result?.final.debateIssues as Array<{ winner: unknown }>)[0].winner).toBe("draw");
    expect((result?.final.debateIssues as Array<{ winner: unknown }>)[1].winner).toBeNull();
  });

  it("uses the card evaluation instead of inventing a kind victory when rebuilding a balanced verdict", () => {
    const cards = buildFixture();
    const issues = cards.map((card) => providerIssue(card, { winner: "draw", evaluation: `${card.topic}의 장점과 한계를 함께 확인했습니다.` }));
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: (text) => text === "검증된 판정" ? "검증된 경기 지표를 바탕으로 분석합니다." : text,
      hasUnsupportedMode: () => false,
    });
    expect(result?.final.finalVerdict).toContain("뚜렷한 강점이나 우선 보완점을 정하지");
    expect(result?.final.finalVerdict).not.toContain("승리");
  });

  it("reports which rule rejected the interpretation", () => {
    const cards = buildFixture();
    const valid = normalizeSummaryCardFinal(providerFinal(cards), cards, { sanitizeText: (text) => text, hasUnsupportedMode: () => false });
    expect(valid?.rejectReasons).toEqual([]);

    const issues = cards.map((card) => providerIssue(card));
    issues[0].kindOpinion = "";
    const fields = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, { sanitizeText: (text) => text, hasUnsupportedMode: () => false });
    expect(fields?.cacheable).toBe(false);
    expect(fields?.rejectReasons).toEqual([`${cards[0].topicId}:fields`]);

    const mode = normalizeSummaryCardFinal(providerFinal(cards), cards, { sanitizeText: (text) => text, hasUnsupportedMode: () => true });
    expect(mode?.rejectReasons).toEqual(expect.arrayContaining([`${cards[0].topicId}:mode`]));
    expect(mode?.rejectReasons).not.toContain("top_level_mode");
  });

  it.each([undefined, "balanced", 0, false])("ignores the removed provider conclusion %s without hiding server evidence", (winner) => {
    const cards = buildFixture();
    const issues = cards.map((card) => providerIssue(card));
    issues[0].winner = winner;
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
      sanitizeText: (text) => text, hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0]).toMatchObject({ winner: null, analysisStatus: "ready", evidence: cards[0].evidence });
  });

  it.each(["draw", null])("keeps evidence and mode guards for a %s conclusion", (winner) => {
    const cards = buildFixture();
    for (const overrides of [
      { evidenceIds: ["other-context:damage_average"] },
      { kindOpinion: "foreign-mode claim" },
    ]) {
      const issues = cards.map((card) => providerIssue(card, { winner }));
      issues[0] = { ...issues[0], ...overrides };
      const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards, {
        sanitizeText: (text) => text, hasUnsupportedMode: (text) => String(text).includes("foreign-mode"),
      });
      expect(result?.cacheable).toBe(false);
      expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "unavailable", winner: null, evidence: cards[0].evidence });
      expect(result?.final.cards[1].analysisStatus).toBe("ready");
    }
  });

  it("removes observed inference regressions while keeping facts and withholding the changed winner", () => {
    const cards = buildFixture();
    const provider = providerFinal(cards, {
      signatureSub: "빠른 기동성을 보여줍니다.",
      finalVerdict: "탁월한 집중력을 보여줍니다.",
    });
    const issue = (provider.debateIssues as Array<Record<string, unknown>>)[0];
    issue.kindOpinion = "평균 화력이 관측되었습니다. 탁월한 집중력을 보여줍니다.";
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (text) => text, hasUnsupportedMode: () => false,
    });
    expect(result?.final.cards[0]).toMatchObject({ kindOpinion: buildSummaryCardComparisonText(cards[0]), winner: null, analysisStatus: "ready", evidence: cards[0].evidence });
    expect(result?.final.signatureSub).not.toContain("기동성");
    expect(result?.final.finalVerdict).not.toContain("집중력");
    expect(parseSummaryCards(result?.final)).not.toBeNull();
    const forged = JSON.parse(JSON.stringify(result?.final));
    forged.cards[0].kindOpinion = issue.kindOpinion;
    expect(parseSummaryCards(forged)).toBeNull();
  });

  it.each([
    // 승자는 모델 선택이 아니라 비교 결과로 정한다: 모두 유리 kind, 섞이면 차이 합이 큰 쪽, 비등하면 draw, 같은 값만 있으면 null.
    { trade: "33%", average: "17%", latency: "5s", latencyAverage: "15s", expected: "kind", mixed: false },
    // 복수 -7%p(척도 -14)보다 백업 67% 빠름(척도 +67)이 커서 다정 승이다.
    { trade: "10%", average: "17%", latency: "5s", latencyAverage: "15s", expected: "kind", mixed: true },
    // 복수 +16%p(척도 +32)와 백업 33% 느림(척도 -33)이 비등하다.
    { trade: "33%", average: "17%", latency: "20s", latencyAverage: "15s", expected: "draw", mixed: true },
    { trade: "17%", average: "17%", latency: "15s", latencyAverage: "15s", expected: null, mixed: false },
  ])("checks a mixed conclusion against outcome and latency directions: %j", ({ trade, average, latency, latencyAverage, expected, mixed }) => {
    const cards = buildSummaryCards({ topics: ["복수 성공률 및 백업", "화력", "포지셔닝"], context, evidence: [
      evidence({ metricId: "trade_success_rate", label: "복수 성공률", unit: "%", userValue: trade, benchmarkValue: average, sampleCount: 12 }),
      evidence({ metricId: "backup_latency", label: "백업 속도", unit: "s", userValue: latency, benchmarkValue: latencyAverage, sampleCount: 4 }),
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "100", sampleCount: 12 }),
    ] });
    const provider = providerFinal(cards, { finalVerdict: "빠른 백업과 복수 성공률 사이의 조율이 필요합니다." });
    (provider.debateIssues as Array<Record<string, unknown>>)[0] = providerIssue(cards[0], {
      winner: "draw", spicyOpinion: "다음 경기에서 교전 연계를 점검하세요.", evaluation: "빠른 백업과 복수 성공률 사이의 조율이 필요합니다.",
    });
    const result = normalizeSummaryCardFinal(provider, cards, { sanitizeText: (text) => text, hasUnsupportedMode: () => false });
    expect(result?.final.cards[0]).toMatchObject({ winner: expected, analysisStatus: "ready", evidence: cards[0].evidence });
    // 매운맛은 불리한 비교와 점검을, 다정한 코치는 유리한 비교만 말한다.
    if (mixed) expect(result?.final.cards[0].spicyOpinion).toMatch(/다음 경기에서 교전 연계를 점검해\.$/u);
    else expect(result?.final.cards[0].spicyOpinion).not.toContain("점검해");
    // 유리한 비교만 남으면 이번 관측 범위에서 인정한다.
    if (expected === "kind" && !mixed) expect(result?.final.cards[0].spicyOpinion).toMatch(/이번 관측.*인정/u);
    expect(result?.final.cards[0].kindOpinion).not.toMatch(/낮습니다|느립니다/u);
    expect(parseSummaryCards(result?.final)).not.toBeNull();
    expect(result?.final.finalVerdict).not.toContain("조율이 필요");
    if (expected === "kind" && !mixed) {
      const forged = JSON.parse(JSON.stringify(result?.final));
      forged.cards[0].winner = "draw";
      expect(parseSummaryCards(forged)).toBeNull();
    }
  });

  it("replaces unsupported aggression advice without hiding observations or claiming a new weakness", () => {
    const cards = buildFixture();
    const source = "교전 참여 빈도를 높여 화력 생산력을 끌어올려야 합니다.";
    const provider = providerFinal(cards, { actionItems: [{ icon: "target", title: "교전 점검", desc: "교전 상황에서 지속적인 피해를 누적할 수 있도록 공격 기회를 늘리세요." }] });
    (provider.debateIssues as Array<Record<string, unknown>>)[0].spicyOpinion = `평균 화력이 관측되었습니다. ${source}`;
    const result = normalizeSummaryCardFinal(provider, cards, { sanitizeText: (text) => text, hasUnsupportedMode: () => false });
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null, evidence: cards[0].evidence });
    expect(result?.final.cards[0].spicyOpinion).not.toContain("평균 화력이 관측되었습니다.");
    expect(result?.final.cards[0].spicyOpinion).not.toContain("참여 빈도를 높여");
    expect(result?.final.cards[0].spicyOpinion).toContain("비교 평균과 같아");
    expect(JSON.stringify(result?.final.actionItems)).not.toContain("공격 기회를 늘리세요");
    expect(result?.cacheable).toBe(true);
    expect(parseSummaryCards(result?.final)).not.toBeNull();
    const forged = JSON.parse(JSON.stringify(result?.final));
    forged.cards[0].spicyOpinion = source;
    expect(parseSummaryCards(forged)).toBeNull();
  });

  it("withholds a disguised-blame opinion without removing server evidence or other cards", () => {
    const cards = buildFixture();
    const provider = providerFinal(cards);
    (provider.debateIssues as Array<Record<string, unknown>>)[1].spicyOpinion = "연막탄 아껴서 국 끓여 먹을 겁니까?";
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: sanitizeAiCoachingLanguageText,
      hasUnsupportedMode: () => false,
    });
    // 비난 문장은 지워지고, 판정 없는 유틸리티 카드라 매운맛 자리는 서버가 관측값과 점검으로 채워 카드를 숨기지 않는다.
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "ready", winner: null, evidence: cards[1].evidence });
    expect(result?.final.cards[1].spicyOpinion).toMatch(/^투척은 4번이야\. /u);
    expect(JSON.stringify(result?.final)).not.toContain("국 끓여");
    expect(result?.final.cards[0].analysisStatus).toBe("ready");
    expect(result?.final.cards[2].analysisStatus).toBe("ready");
    expect(parseSummaryCards(result?.final)).not.toBeNull();
  });

  it.each([
    "연막을 활용한 팀원 구출 능력을 보완해야 합니다.",
    "연막 구출률은 0%입니다.",
    "최근 100경기에서 유틸리티 활용을 점검했습니다.",
    "투척물의 대부분을 연막 등 생존 엄폐용으로 적극 활용했으며 공격형 투척 시도는 적었습니다.",
    "유틸리티 보유량에 비해 구출 연막 활용도가 떨어집니다.",
  ])("holds unobserved utility conclusions while preserving the factual card: %s", (text) => {
    const cards = buildFixture();
    const provider = providerFinal(cards);
    (provider.debateIssues as Array<Record<string, unknown>>)[1].kindOpinion = text;
    const result = normalizeSummaryCardFinal(provider, cards, { sanitizeText: (value) => value, hasUnsupportedMode: () => false });
    expect(result?.cacheable).toBe(false);
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "unavailable", winner: null, evidence: cards[1].evidence });
  });

  it.each(["kind", "spicy"])("holds the decision when only the %s opinion is neutralized", (coach) => {
    const cards = buildFixture();
    const provider = providerFinal(cards);
    const issues = provider.debateIssues as Array<Record<string, unknown>>;
    issues[0][`${coach}Opinion`] = "removed comparison";
    issues[0].winner = coach;
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (text) => text === "removed comparison" ? "검증된 경기 지표를 바탕으로 분석합니다." : text,
      hasUnsupportedMode: () => false,
    });
    // 중립 의견은 서버 비교·점검으로 대신하고, 모델이 고른 승자는 쓰지 않는다(같은 값이라 승자 없음).
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0]).toMatchObject({ winner: null, analysisStatus: "ready", evidence: cards[0].evidence, reason: "평균 화력: 0, 비교 평균 0과 같습니다." });
    expect(result?.final.cards[0].kindOpinion.startsWith(buildSummaryCardComparisonText(cards[0]))).toBe(true);
    expect(parseSummaryCards(result?.final)).not.toBeNull();
    const forged = JSON.parse(JSON.stringify(result?.final));
    forged.cards[0] = { ...cards[0], analysisStatus: "ready", kindOpinion: "유효한 의견", spicyOpinion: "유효한 의견", reason: "근거", evaluation: "평가", winner: coach };
    forged.cards[0][`${coach}Opinion`] = "검증된 경기 지표를 바탕으로 분석합니다.";
    expect(parseSummaryCards(forged)).toBeNull();
  });

  it("rebuilds a detached negative verdict from validated card opinions", () => {
    const cards = buildFixture();
    const source = "검증되지 않은 장점입니다. 다만 구출을 보완하세요.";
    const result = normalizeSummaryCardFinal(providerFinal(cards, { finalVerdict: source }), cards, {
      sanitizeText: (text) => text === source ? "다만 구출을 보완하세요." : text,
      hasUnsupportedMode: () => false,
    });
    expect(result?.final.finalVerdict).toContain("뚜렷한 강점이나 우선 보완점을 정하지");
    // 비교 자료가 없는 카드(포지셔닝)는 종합 평가에서 강점·약점으로 판단하지 않는다.
    expect(result?.final.finalVerdict).not.toContain("포지셔닝");
    expect(result?.final.finalVerdict).not.toContain("다만");
  });

  it("builds stable topic/evidence IDs and preserves zero, user-only, and unavailable states", () => {
    const cards = buildFixture();
    expect(cards.map((card) => card.topicId)).toEqual(["firepower", "utility", "positioning"]);

    const firepower = cards[0];
    expect(firepower.question).toBe("화력은 비슷한 조건 평균과 비교해 어떤가?");
    expect(firepower.dataStatus).toBe("comparable");
    expect(firepower.evidenceIds).toEqual(["ctx-v2:damage_average"]);
    expect(firepower.evidence[0]).toMatchObject({ userValue: "0", benchmarkValue: "0", status: "comparable" });

    const utility = cards[1];
    expect(utility.dataStatus).toBe("user_only");
    expect(utility.question).toBe("유틸리티 활용에 대한 두 코치의 평가는?");
    expect(utility.evidenceIds).toEqual(["ctx-v2:utility_throws"]);
    expect(utility.evidence).toContainEqual(expect.objectContaining({ metricId: "smoke_opportunity_rate", status: "unavailable", userValue: null, benchmarkValue: null }));

    const positioning = cards[2];
    expect(positioning.dataStatus).toBe("user_only");
    expect(positioning.evidenceIds).toEqual(["ctx-v2:isolation_average"]);
  });

  it("does not turn a non-positive denominator into 0% and keeps missing benchmark samples user-only", () => {
    const cards = buildSummaryCards({
      topics: ["유틸리티 활용", "화력", "포지셔닝"],
      context,
      evidence: [
        evidence({ metricId: "smoke_opportunity_rate", label: "아군 기절 대비 연막 구출률", unit: "%", userValue: "0%", benchmarkValue: "0%", sampleCount: 12, numerator: 0, denominator: -1 }),
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "90", sampleCount: 0 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    expect(cards[0]).toMatchObject({ dataStatus: "unavailable", evidenceIds: [] });
    expect(cards[0].evidence[0]).toMatchObject({ status: "unavailable", userValue: null, benchmarkValue: null, denominator: -1 });
    expect(cards[1]).toMatchObject({ dataStatus: "user_only", evidenceIds: ["ctx-v2:damage_average"] });
    expect(cards[1].evidence[0]).toMatchObject({ status: "user_only", userValue: "100", benchmarkValue: null, sampleCount: 0 });
  });

  it("fails closed for inherited topic and metric names without throwing", () => {
    expect(() => buildSummaryCards({
      topics: ["toString", "화력", "포지셔닝"] as unknown as string[],
      context,
      evidence: [evidence({ metricId: "toString", label: "상속된 키", unit: "" })],
    })).not.toThrow();
    expect(buildSummaryCards({
      topics: ["toString", "화력", "포지셔닝"] as unknown as string[],
      context,
      evidence: [evidence({ metricId: "toString", label: "상속된 키", unit: "" })],
    })).toEqual([]);

    const cards = buildFixture();
    const inheritedTopic = providerFinal(cards);
    (inheritedTopic.debateIssues as Array<Record<string, unknown>>)[0].topicId = "__proto__";
    expect(() => normalizeSummaryCardFinal(inheritedTopic, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    })).not.toThrow();
    expect(normalizeSummaryCardFinal(inheritedTopic, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    })).toBeNull();

    const assembled = normalizeSummaryCardFinal(providerFinal(cards), cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    const inheritedCard = JSON.parse(JSON.stringify(assembled?.final)) as { cards: SummaryCard[] };
    inheritedCard.cards[0].topicId = "toString" as SummaryCard["topicId"];
    expect(() => parseSummaryCards(inheritedCard)).not.toThrow();
    expect(parseSummaryCards(inheritedCard)).toBeNull();
  });

  it("rejects a three-card catalog whose contexts are not identical", () => {
    const cards = buildSummaryCards({
      topics: ["교전 주도권", "1:1 결정력", "유틸리티 활용"],
      context,
      evidence: [],
    });
    const mixedCards = cards.map((card, index) => index === 1
      ? { ...card, context: { ...card.context, matchType: "arcade" } }
      : card);
    expect(normalizeSummaryCardFinal(providerFinal(mixedCards), mixedCards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    })).toBeNull();
  });

  it("normalizes shuffled provider cards by exact topic ID and keeps server facts", () => {
    const cards = buildFixture();
    const provider = providerFinal([...cards].reverse());
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: (value) => typeof value === "string" && /foreign-mode/i.test(value),
    });

    expect(result?.cacheable).toBe(true);
    expect(result?.final.schemaVersion).toBe(2);
    expect(result?.final.cards.map((card) => card.topicId)).toEqual(["firepower", "utility", "positioning"]);
    // 평균 화력이 비교 평균과 같아 모델이 kind를 골라도 승자를 정하지 않는다.
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null, dataStatus: "comparable" });
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "ready", winner: null, dataStatus: "user_only" });
    expect(result?.final.cards[1].evidence).toEqual(cards[1].evidence);
    expect(result?.final.debateIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "화력", userStats: [{ label: "평균 화력", value: "0" }], benchmarkStats: [{ label: "동일 티어 평균", value: "0" }] }),
    ]));
  });

  it("does not treat structured solo_kill_share IDs as foreign mode text", () => {
    const cards = buildSummaryCards({
      topics: ["1:1 결정력", "화력", "포지셔닝"],
      context,
      evidence: [
        evidence({ metricId: "solo_kill_share", label: "솔로 킬 비중", unit: "%", userValue: "0%", benchmarkValue: "0%", sampleCount: 12 }),
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "90", sampleCount: 12 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    const result = normalizeSummaryCardFinal(providerFinal(cards), cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: (value) => typeof value === "string" && /(?:solo|foreign)/i.test(value),
    });
    expect(result?.cacheable).toBe(true);
    // 솔로 킬 비중이 비교 평균과 같아 승자를 정하지 않는다.
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null });
  });

  it("normalizes repeated valid provider references without admitting foreign references", () => {
    const cards = buildFixture();
    const raw = providerFinal(cards);
    const issue = (raw.debateIssues as Array<Record<string, unknown>>)[0];
    issue.evidenceIds = [cards[0].evidenceIds[0], cards[0].evidenceIds[0]];
    const options = { sanitizeText: (value: string) => value, hasUnsupportedMode: () => false };
    const result = normalizeSummaryCardFinal(raw, cards, options);
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0].analysisStatus).toBe("ready");
    expect(result?.final.cards[0].evidenceIds).toEqual(cards[0].evidenceIds);
    issue.evidenceIds = [...(issue.evidenceIds as string[]), "foreign:damage_average", "foreign:damage_average"];
    expect(normalizeSummaryCardFinal(raw, cards, options)?.cacheable).toBe(false);
  });

  it("ignores references to the card's own unobserved rows without admitting other invalid references", () => {
    const cards = buildSummaryCards({
      topics: ["화력", "1:1 결정력", "포지셔닝"],
      context,
      evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "90", sampleCount: 12 }),
        evidence({ metricId: "duel_win_rate", label: "1:1 교전 승률", unit: "%", userValue: "0%", benchmarkValue: "46%", sampleCount: 12 }),
        evidence({ metricId: "solo_kill_share", label: "솔로 킬 비중", unit: "%", sampleCount: 12 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    const duel = cards[1];
    expect(duel.evidence.map((row) => row.metricId)).toContain("solo_kill_share");
    expect(duel.evidenceIds).toEqual(["ctx-v2:duel_win_rate"]);
    const raw = providerFinal(cards);
    const issue = (raw.debateIssues as Array<Record<string, unknown>>)[1];
    const options = { sanitizeText: (value: string) => value, hasUnsupportedMode: () => false };

    issue.evidenceIds = ["ctx-v2:duel_win_rate", "ctx-v2:solo_kill_share"];
    const result = normalizeSummaryCardFinal(raw, cards, options);
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "ready", evidenceIds: ["ctx-v2:duel_win_rate"] });

    issue.evidenceIds = ["ctx-v2:solo_kill_share"];
    expect(normalizeSummaryCardFinal(raw, cards, options)?.rejectReasons).toEqual(["duel:evidence"]);
    issue.evidenceIds = ["ctx-v2:duel_win_rate", "ctx-v2:damage_average"];
    expect(normalizeSummaryCardFinal(raw, cards, options)?.rejectReasons).toEqual(["duel:evidence"]);
  });

  it("keeps facts and marks only a card unavailable for invalid references", () => {
    const cards = buildSummaryCards({
      topics: ["화력", "1:1 결정력", "포지셔닝"],
      context,
      evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "90", sampleCount: 12 }),
        evidence({ metricId: "duel_win_rate", label: "1:1 교전 승률", unit: "%", userValue: "75%", benchmarkValue: "50%", sampleCount: 12 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    const invalid = providerFinal(cards);
    (invalid.debateIssues as Array<Record<string, unknown>>)[0].evidenceIds = ["other-context:damage_average"];
    const result = normalizeSummaryCardFinal(invalid, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });

    expect(result?.cacheable).toBe(false);
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "unavailable", winner: null, dataStatus: "comparable" });
    expect(result?.final.cards[0].evidence).toEqual(cards[0].evidence);
    // 1:1 승률은 경기별 승률 평균으로 비교 평균과 견준다.
    expect(result?.final.cards[1]).toMatchObject({ analysisStatus: "ready", winner: "kind" });
  });

  it("rejects malformed card sets, duplicate IDs, and missing evidenceIds strictly", () => {
    const cards = buildFixture();
    expect(normalizeSummaryCardFinal(providerFinal(cards, {
      debateIssues: cards.map((card) => providerIssue(card, { topicId: "firepower" })),
    }), cards, { sanitizeText: (value) => value, hasUnsupportedMode: () => false })).toBeNull();

    const missingRefs = providerFinal(cards);
    delete (missingRefs.debateIssues as Array<Record<string, unknown>>)[0].evidenceIds;
    expect(normalizeSummaryCardFinal(missingRefs, cards, { sanitizeText: (value) => value, hasUnsupportedMode: () => false })).toBeNull();

    expect(parseSummaryCards([])).toBeNull();
    expect(parseSummaryCards({ schemaVersion: 2, cards: [] })).toBeNull();
  });

  it("marks foreign-mode prose and all-neutral sanitized prose unavailable while retaining facts", () => {
    const cards = buildFixture();
    const foreign = providerFinal(cards);
    (foreign.debateIssues as Array<Record<string, unknown>>)[0].kindOpinion = "squad foreign-mode claim";
    const foreignResult = normalizeSummaryCardFinal(foreign, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: (value) => typeof value === "string" && /foreign-mode|squad/i.test(value),
    });
    expect(foreignResult?.cacheable).toBe(false);
    expect(foreignResult?.final.cards[0]).toMatchObject({ analysisStatus: "unavailable", winner: null });
    expect(foreignResult?.final.cards[0].evidence).toEqual(cards[0].evidence);

    const neutral = providerFinal(cards);
    const neutralResult = normalizeSummaryCardFinal(neutral, cards, {
      sanitizeText: () => "검증된 경기 지표를 바탕으로 분석합니다.",
      hasUnsupportedMode: () => false,
    });
    // 모든 의견이 중립으로 지워져도 서버 근거와 점검으로 카드를 채운다. 승자는 만들지 않는다.
    expect(neutralResult?.usable).toBe(true);
    expect(neutralResult?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null, reason: "평균 화력: 0, 비교 평균 0과 같습니다." });
    expect(neutralResult?.final.cards[0].kindOpinion.startsWith(buildSummaryCardComparisonText(cards[0]))).toBe(true);
  });

  it("rejects two neutral coach opinions even when reason and evaluation contain text", () => {
    const cards = buildFixture();
    const provider = providerFinal(cards);
    const issue = (provider.debateIssues as Array<Record<string, unknown>>)[0];
    issue.kindOpinion = "검증된 경기 지표를 바탕으로 분석합니다.";
    issue.spicyOpinion = "AI 해석을 표시할 수 없습니다.";
    issue.reason = "서버가 확인한 근거 설명";
    issue.evaluation = "전술 적용 가능";
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    // 두 의견이 모두 중립이면 모델 문장 대신 서버 비교·근거·평가를 쓴다.
    expect(result?.final.cards[0]).toMatchObject({ analysisStatus: "ready", winner: null, reason: "평균 화력: 0, 비교 평균 0과 같습니다." });
    expect(result?.final.cards[0].spicyOpinion).not.toBe("AI 해석을 표시할 수 없습니다.");
    expect(JSON.stringify(result?.final.cards[0])).not.toContain("서버가 확인한 근거 설명");
    expect(result?.final.cards[0].evidence).toEqual(cards[0].evidence);
  });

  it("keeps an expected unavailable card unavailable without rejecting a usable catalog", () => {
    const cards = buildSummaryCards({
      topics: ["교전 주도권", "화력", "포지셔닝"],
      context,
      evidence: [
        // 화력 차이는 최소 의미 차이(20)를 넘어야 강점으로 판정된다.
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "70", sampleCount: 12 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    const result = normalizeSummaryCardFinal(providerFinal(cards), cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0]).toMatchObject({ dataStatus: "unavailable", analysisStatus: "unavailable", winner: null });
    expect(result?.final.cards[1]).toMatchObject({ dataStatus: "comparable", analysisStatus: "ready", winner: "kind" });
  });

  it("accepts neutral unavailable-copy prose for a no-observation card", () => {
    const cards = buildSummaryCards({
      topics: ["교전 주도권", "화력", "포지셔닝"],
      context,
      evidence: [
        // 화력 차이는 최소 의미 차이(20)를 넘어야 강점으로 판정된다.
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "100", benchmarkValue: "70", sampleCount: 12 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "1.0" }),
      ],
    });
    const provider = providerFinal(cards);
    const unavailableIssue = (provider.debateIssues as Array<Record<string, unknown>>)[0];
    unavailableIssue.kindOpinion = "AI 해석을 표시할 수 없습니다.";
    unavailableIssue.spicyOpinion = "AI 해석을 표시할 수 없습니다.";
    unavailableIssue.reason = "AI 해석을 표시할 수 없습니다.";
    unavailableIssue.evaluation = "AI 해석을 표시할 수 없습니다.";

    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(true);
    expect(result?.final.cards[0]).toMatchObject({ dataStatus: "unavailable", analysisStatus: "unavailable", winner: null });
    expect(result?.final.cards[1]).toMatchObject({ dataStatus: "comparable", analysisStatus: "ready", winner: "kind" });
  });

  it("marks an all-unavailable catalog non-cacheable even with valid neutralized cards", () => {
    const cards = buildSummaryCards({
      topics: ["교전 주도권", "1:1 결정력", "유틸리티 활용"],
      context,
      evidence: [],
    });
    const provider = providerFinal(cards);
    for (const issue of provider.debateIssues as Array<Record<string, unknown>>) {
      issue.kindOpinion = "AI 해석을 표시할 수 없습니다.";
      issue.spicyOpinion = "AI 해석을 표시할 수 없습니다.";
      issue.reason = "AI 해석을 표시할 수 없습니다.";
      issue.evaluation = "AI 해석을 표시할 수 없습니다.";
    }
    const result = normalizeSummaryCardFinal(provider, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    expect(result?.cacheable).toBe(false);
    expect(result?.final.cards.every((card) => card.analysisStatus === "unavailable")).toBe(true);
    expect(result?.usable).toBe(false);
    expect(result?.final.analysisStatus).toBe("partial");
  });

  it("allows a valid action after simple sanitization but rejects empty, neutral, and raw foreign-mode actions", () => {
    const cards = buildFixture();
    const changed = providerFinal(cards);
    (changed.actionItems as Array<Record<string, unknown>>)[0].title = "다음 목표";
    const changedResult = normalizeSummaryCardFinal(changed, cards, {
      sanitizeText: (value) => value === "다음 목표" ? "다음 목표 정리" : value,
      hasUnsupportedMode: () => false,
    });
    expect(changedResult?.cacheable).toBe(true);
    expect(changedResult?.final.actionItems).toEqual([{ icon: "🎯", title: "다음 목표 정리", desc: "다음 경기 후 근거를 확인하세요." }]);

    const neutralAction = providerFinal(cards);
    (neutralAction.actionItems as Array<Record<string, unknown>>)[0].title = "AI 해석을 표시할 수 없습니다.";
    const neutralActionResult = normalizeSummaryCardFinal(neutralAction, cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    // 중립 행동 제안은 항목만 빠진다. 불리한 비교 지표가 없어 서버 제안도 없다.
    expect(neutralActionResult?.cacheable).toBe(true);
    expect(neutralActionResult?.final.actionItems).toEqual([]);
    expect(neutralActionResult?.rejectReasons).not.toContain("action_items");

    const rawForeignAction = providerFinal(cards);
    (rawForeignAction.actionItems as Array<Record<string, unknown>>)[0].title = "foreign-mode 목표";
    const rawForeignResult = normalizeSummaryCardFinal(rawForeignAction, cards, {
      sanitizeText: (value) => value.includes("foreign-mode") ? "안전한 목표" : value,
      hasUnsupportedMode: (value) => typeof value === "string" && value.includes("foreign-mode"),
    });
    // 원문에 다른 모드가 있는 행동 제안은 그 항목만 빠지고 결과는 완료로 캐시한다.
    expect(rawForeignResult?.cacheable).toBe(true);
    expect(rawForeignResult?.final.actionItems).toEqual([]);
    expect(rawForeignResult?.usable).toBe(true);
    expect(rawForeignResult?.rejectReasons).not.toContain("top_level_mode");
    expect(rawForeignResult?.final.signature).toBe("AI 전술 분석");
    expect(JSON.stringify(rawForeignResult?.final)).not.toContain("foreign-mode");
  });

  it("omits sanitized foreign-mode or empty actions while keeping valid cards", () => {
    const cards = buildFixture();
    for (const sanitized of ["", "foreign-mode 조언"]) {
      const result = normalizeSummaryCardFinal(providerFinal(cards), cards, {
        sanitizeText: text => text === "다음 경기 후 근거를 확인하세요." ? sanitized : text,
        hasUnsupportedMode: text => typeof text === "string" && text.includes("foreign-mode"),
      });
      // 지워지거나 다른 모드가 섞인 행동 제안은 항목만 빼고 결과는 완료로 둔다.
      expect(result).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete", actionItems: [] } });
      // 표시할 행동 제안이 없으면 종합 평가도 "아래 행동 제안"을 가리키지 않는다.
      expect(result?.final.finalVerdict).not.toContain("아래 행동 제안");
      expect(result?.rejectReasons).not.toContain("action_items");
      expect(JSON.stringify(result?.final)).not.toContain("foreign-mode");
      expect(result?.final.cards.every(card => card.analysisStatus === "ready")).toBe(true);
    }
  });

  it("fails closed on malformed action arrays even when all cards are otherwise usable", () => {
    const cards = buildFixture();
    for (const actionItems of [undefined, null, {}, "목표"]) {
      expect(normalizeSummaryCardFinal(providerFinal(cards, { actionItems }), cards, {
        sanitizeText: text => text, hasUnsupportedMode: () => false,
      })).toBeNull();
    }
  });

  it("omits malformed action items without losing otherwise valid cards", () => {
    const cards = buildFixture();
    const safeAction = { icon: "🎯", title: "경기 점검", desc: "다음 교전 전에 팀원 위치를 확인하세요." };
    for (const invalidAction of [null, "목표", { icon: "🎯", title: "목표" }, { target: "다음 경기", title: "목표", desc: "팀원을 확인하세요." }]) {
      const result = normalizeSummaryCardFinal(providerFinal(cards, { actionItems: [invalidAction, safeAction] }), cards, {
        sanitizeText: text => text, hasUnsupportedMode: () => false,
      });
      expect(result).toMatchObject({ cacheable: true, usable: true, final: { analysisStatus: "complete", actionItems: [safeAction] } });
      expect(result?.rejectReasons).not.toContain("action_items");
      expect(result?.final.cards.every(card => card.analysisStatus === "ready")).toBe(true);
    }
  });

  it.each(["kind", "spicy", "draw"])("rebuilds an enum-only verdict %s from validated opinions", finalVerdict => {
    const cards = buildSummaryCards({
      topics: ["화력", "교전 주도권", "1:1 결정력"], context,
      evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "337", benchmarkValue: "296", sampleCount: 12 }),
        evidence({ metricId: "pressure_index", label: "압박 지수", unit: "", userValue: "3.03", benchmarkValue: "3.14", sampleCount: 12 }),
        evidence({ metricId: "duel_win_rate", label: "1:1 교전 승률", unit: "%", userValue: "75%", benchmarkValue: "50%", sampleCount: 12 }),
      ],
    });
    const result = normalizeSummaryCardFinal(providerFinal(cards, { finalVerdict }), cards, {
      sanitizeText: text => text, hasUnsupportedMode: () => false,
    });
    expect(result).toMatchObject({ usable: true, cacheable: true, final: { analysisStatus: "complete" } });
    // 종합 평가는 적격인 대표 강점만 쓰고 미미한 차이는 보류한다. 1:1 승률은 경기별 평균이라 비교한다.
    expect(result?.final.finalVerdict).toMatch(/^이번 관측에서 (?:평균 화력|1:1 교전 승률) 지표가 비교 평균보다 유리하게 나타났습니다\.$/u);
    expect(result?.final.finalVerdict).not.toContain("압박 지수");
    expect(result?.final.cards[2].winner).toBe("kind");
    expect(result?.final.finalVerdict).not.toMatch(/^(kind|spicy|draw)$/);
  });

  it("parses assembled cards only when IDs, context, statuses, and display numbers agree", () => {
    const cards = buildFixture();
    const normalized = normalizeSummaryCardFinal(providerFinal(cards), cards, {
      sanitizeText: (value) => value,
      hasUnsupportedMode: () => false,
    });
    expect(normalized).not.toBeNull();
    const parsed = parseSummaryCards(normalized?.final);
    expect(parsed?.map((card) => card.topicId)).toEqual(["firepower", "utility", "positioning"]);

    const malformed = JSON.parse(JSON.stringify(normalized?.final)) as { cards: SummaryCard[] };
    malformed.cards[0].evidence[0].userValue = "NaN";
    expect(parseSummaryCards(malformed)).toBeNull();
    const wrongContext = JSON.parse(JSON.stringify(normalized?.final)) as { cards: SummaryCard[] };
    wrongContext.cards[1].context.contextId = "other";
    expect(parseSummaryCards(wrongContext)).toBeNull();

    const emptyReadyProse = JSON.parse(JSON.stringify(normalized?.final)) as { cards: SummaryCard[] };
    emptyReadyProse.cards[0].kindOpinion = "";
    expect(parseSummaryCards(emptyReadyProse)).toBeNull();

    const neutralReadyProse = JSON.parse(JSON.stringify(normalized?.final)) as { cards: SummaryCard[] };
    neutralReadyProse.cards[0].kindOpinion = "검증된 경기 지표를 바탕으로 분석합니다.";
    neutralReadyProse.cards[0].spicyOpinion = "AI 해석을 표시할 수 없습니다.";
    neutralReadyProse.cards[0].reason = "근거 설명";
    neutralReadyProse.cards[0].evaluation = "평가";
    expect(parseSummaryCards(neutralReadyProse)).toBeNull();
  });
});

describe("summary card presentation guards", () => {
  it("never appends neutral boilerplate to a server comparison and does not cache an all-neutral response", () => {
    const cards = buildSummaryCards({ topics: ["화력", "유틸리티 활용", "포지셔닝"], evidence: [
      { metricId: "damage_average", label: "평균 화력", userValue: "300", benchmarkValue: "200", benchmarkLabel: "동일 티어 평균 화력", unit: "", sampleCount: 40, userMatchCount: 3 },
    ], context: { contextId: "ctx-neutral", gameMode: "squad", matchType: "official", tier: "B", userMatchCount: 3, benchmarkSampleCount: 40, filterVersion: 8, populationVersion: 1 } });
    const neutral = "검증된 경기 지표를 바탕으로 분석합니다.";
    const raw = {
      signature: "대치선돌파수", signatureSub: neutral, finalVerdict: neutral, actionItems: [{ icon: "target", title: "교전 점검", desc: "다음 교전 전 상대 위치를 확인해 보세요." }],
      debateIssues: cards.map(card => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: neutral, spicyOpinion: neutral, reason: neutral, evaluation: neutral, winner: null })),
    };
    const result = normalizeSummaryCardFinal(raw, cards, { sanitizeText: value => value, hasUnsupportedMode: () => false })!;
    const firepower = result.final.cards.find(card => card.topicId === "firepower")!;
    expect(firepower.kindOpinion).toBe("평균 화력은 비교 평균보다 높습니다.");
    expect(result.cacheable).toBe(false);
    expect(result.rejectReasons).toContain("all_neutral");
    expect(result.final.signature).toBe("AI 전술 분석");
  });
});

describe("isolation benchmark comparison", () => {
  const isolationCards = (userValue: string, benchmarkValue: string) => buildSummaryCards({
    topics: ["화력", "유틸리티 활용", "포지셔닝"],
    context,
    evidence: [
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "300", benchmarkValue: "300", sampleCount: 93 }),
      evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue, benchmarkValue, sampleCount: 93 }),
    ],
  }).filter((card) => card.topicId === "positioning");
  const allCards = (userValue: string, benchmarkValue: string) => buildSummaryCards({
    topics: ["화력", "유틸리티 활용", "포지셔닝"],
    context,
    evidence: [
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "300", benchmarkValue: "300", sampleCount: 93 }),
      evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "4회" }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue, benchmarkValue, sampleCount: 93 }),
    ],
  });
  const normalize = (userValue: string, benchmarkValue: string, kindOpinion?: string) => {
    const cards = allCards(userValue, benchmarkValue);
    const issues = cards.map((card) => providerIssue(card, card.topicId === "positioning"
      ? { kindOpinion: kindOpinion ?? buildSummaryCardComparisonText(card), winner: null }
      : {}));
    const result = normalizeSummaryCardFinal(providerFinal(cards, { debateIssues: issues }), cards,
      { sanitizeText: (value) => value, hasUnsupportedMode: () => false });
    return { result, positioning: result?.final.cards.find((card) => card.topicId === "positioning") };
  };

  it("marks a positioning card comparable and states the server relation", () => {
    const cards = isolationCards("0.28", "1.09");
    expect(cards[0]).toMatchObject({ dataStatus: "comparable", evidenceIds: ["ctx-v2:isolation_average"] });
    expect(buildSummaryCardComparisonText(cards[0])).toBe("평균 고립 지수는 비교 평균보다 낮습니다.");
    const { positioning } = normalize("0.28", "1.09");
    expect(positioning?.reason).toContain("평균 고립 지수: 0.28, 비교 평균 1.09보다 약 74% 낮습니다.");
    expect(positioning?.reason).not.toContain("비교 자료 없음");
  });

  it("accepts the copied server comparison", () => {
    const { positioning } = normalize("0.28", "1.09");
    expect(positioning?.analysisStatus).toBe("ready");
  });

  it.each([
    ["0.28", "1.09", "평균 고립 지수는 비교 평균보다 높습니다."],
    ["1.50", "1.09", "평균 고립 지수가 동일 티어 평균보다 낮아 대열이 안정적입니다."],
    ["1.09", "1.09", "평균 고립 지수는 비교 평균보다 높습니다."],
  ])("holds a contradicted isolation claim (user %s vs %s): %s", (userValue, benchmarkValue, text) => {
    const { result, positioning } = normalize(userValue, benchmarkValue, text);
    expect(result?.cacheable).toBe(false);
    expect(positioning).toMatchObject({ analysisStatus: "unavailable", winner: null });
  });

  it("does not assign a favourable or unfavourable direction to isolation", () => {
    const { result, positioning } = normalize("1.50", "1.09");
    expect(positioning?.winner).toBeNull();
    const actionItems = (result?.final.actionItems ?? []) as Array<{ desc: string }>;
    expect(actionItems.some((item) => item.desc.includes("팀원과 함께 대응할 수 있는 거리인지"))).toBe(false);
  });
});

describe("summary prose grounded in card evidence", () => {
  // 2026-10-29 MiaeQ_Q 요약: 화력은 평균보다 높고, 고립 지수는 방향 없는 비교, 유틸리티는 사용 기록만 있다.
  const miaeqCards = () => buildSummaryCards({
    topics: ["포지셔닝", "화력", "유틸리티 활용"],
    context,
    evidence: [
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "0.27", benchmarkValue: "1.02", sampleCount: 101 }),
      // 운영 사례는 231.33 대 220.10이었지만 차이 11은 최소 의미 차이(20) 이하라 이제 비슷한 수준이다. 강점 경로를 보려고 값을 키웠다.
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "251.33", benchmarkValue: "220.10", sampleCount: 104 }),
      evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "20회" }),
    ],
  });
  const normalizeWith = (cards: SummaryCard[], overrides: Record<string, unknown> = {}, issueOverrides: Partial<Record<string, Record<string, unknown>>> = {}) =>
    normalizeSummaryCardFinal(providerFinal(cards, {
      debateIssues: cards.map((card) => providerIssue(card, { winner: null, ...(issueOverrides[card.topicId] ?? {}) })),
      ...overrides,
    }), cards, { sanitizeText: (value) => value, hasUnsupportedMode: () => false });

  it.each([
    "다음 교전에서는 명중률과 탄약 관리를 철저히 점검해 보세요.",
    "다음 교전 전에 에임과 반동 제어를 점검해 보세요.",
    "다음 경기에서 헤드샷 비율을 확인해 보세요.",
  ])("replaces a spicy check about an unmeasured shooting metric with the server check: %s", (spicyOpinion) => {
    const cards = miaeqCards();
    const result = normalizeWith(cards, {}, { firepower: { spicyOpinion } });
    const firepower = result?.final.cards.find((card) => card.topicId === "firepower");
    expect(firepower?.analysisStatus).toBe("ready");
    expect(firepower?.spicyOpinion).not.toMatch(/명중률|탄약|에임|반동|헤드샷/u);
    expect(JSON.stringify(result?.final)).not.toMatch(/명중률|탄약|에임|반동|헤드샷/u);
  });

  it("drops an action item about an unmeasured shooting metric", () => {
    const cards = miaeqCards();
    const result = normalizeWith(cards, { actionItems: [
      { icon: "target", title: "사격 점검", desc: "다음 교전에서 탄약 관리를 점검해 보세요." },
      { icon: "target", title: "유틸리티 활용 점검", desc: "다음 교전 상황에서 투척물 사용 타이밍을 점검해 보세요." },
    ] });
    const actionItems = (result?.final.actionItems ?? []) as Array<{ title: string; desc: string }>;
    expect(actionItems.map((item) => item.title)).toEqual(["유틸리티 활용 점검"]);
  });

  it("keeps neutral checks on a card without a weakness but drops weakness-premised ones", () => {
    const cards = miaeqCards();
    const result = normalizeWith(cards, { actionItems: [
      // 2026-10-29 23:30 MiaeQ_Q 실제 모델 제안(보완점 없는 카드의 점검)
      { icon: "target", title: "거리 유지 점검", desc: "다음 경기에서 아군과의 거리가 적절하게 유지되는지 확인해 보세요." },
      { icon: "target", title: "화력 보완", desc: "다음 교전에서 화력을 높일 방법을 점검해 보세요." },
      { icon: "target", title: "유틸리티 활용 점검", desc: "다음 교전 상황에서 투척물 사용 타이밍을 점검해 보세요." },
    ] });
    const actionItems = (result?.final.actionItems ?? []) as Array<{ title: string }>;
    expect(actionItems.map((item) => item.title)).toEqual(["거리 유지 점검", "유틸리티 활용 점검"]);
  });

  it("adds a maintenance check for the strongest metric when every provider action was dropped", () => {
    const cards = miaeqCards();
    const result = normalizeWith(cards, { actionItems: [
      { icon: "target", title: "화력 보완", desc: "다음 교전에서 화력을 높일 방법을 점검해 보세요." },
    ] });
    expect(result?.final.actionItems).toEqual([
      { icon: "target", title: "평균 화력 유지 확인", desc: "다음 경기에서도 같은 기록이 이어지는지 확인해 보세요." },
    ]);
    expect(result?.final.finalVerdict).not.toContain("경기별 일관성");
  });

  it("keeps an action item for a card whose comparison is unfavourable", () => {
    const cards = buildSummaryCards({
      topics: ["화력", "포지셔닝", "유틸리티 활용"],
      context,
      evidence: [
        evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "435.67", benchmarkValue: "599.39", sampleCount: 94 }),
        evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "0.28", benchmarkValue: "1.10", sampleCount: 93 }),
        evidence({ metricId: "utility_throws", label: "총 투척 횟수", unit: "회", userValue: "23회" }),
      ],
    });
    const result = normalizeWith(cards, { actionItems: [
      { icon: "target", title: "화력 보완", desc: "다음 교전 전에 아군과 교전각을 맞추는 방식을 점검해 보세요." },
    ] });
    const actionItems = (result?.final.actionItems ?? []) as Array<{ title: string }>;
    expect(actionItems.map((item) => item.title)).toEqual(["화력 보완"]);
  });

  it("keeps an action item that names no card topic", () => {
    const cards = miaeqCards();
    const result = normalizeWith(cards, { actionItems: [
      { icon: "target", title: "다음 경기 점검", desc: "다음 경기 종료 후 마지막 교전 상황을 돌아보세요." },
    ] });
    expect(((result?.final.actionItems ?? []) as unknown[]).length).toBe(1);
  });
});

describe("action items cover cards with a weakness", () => {
  // 2026-10-30 00:38 KangHeeSung_ 요약: 화력·생존 운영이 평균보다 불리하고 고립 지수는 방향 없는 비교.
  const khsCards = () => buildSummaryCards({
    topics: ["화력", "포지셔닝", "생존 운영"],
    context,
    evidence: [
      evidence({ metricId: "damage_average", label: "평균 화력", unit: "", userValue: "435.67", benchmarkValue: "599.39", sampleCount: 94 }),
      evidence({ metricId: "isolation_average", label: "평균 고립 지수", unit: "", userValue: "0.28", benchmarkValue: "1.10", sampleCount: 93 }),
      // 운영 사례 6.00 대 6.35(차이 0.35)는 최소 의미 차이 0.5 이하라 이제 비슷한 수준이다. 약점 경로를 보려고 값을 낮췄다.
      evidence({ metricId: "death_phase", label: "평균 사망 페이즈", unit: "", userValue: "5.60", benchmarkValue: "6.35", sampleCount: 94 }),
    ],
  });
  const run = (actionItems: unknown[]) => {
    const cards = khsCards();
    return normalizeSummaryCardFinal(providerFinal(cards, {
      debateIssues: cards.map((card) => providerIssue(card, { winner: null })),
      actionItems,
    }), cards, { sanitizeText: (value) => value, hasUnsupportedMode: () => false });
  };
  const titles = (result: ReturnType<typeof run>) => ((result?.final.actionItems ?? []) as Array<{ title: string }>).map((item) => item.title);

  it("adds server checks for weak cards the provider actions did not cover", () => {
    const result = run([{ icon: "target", title: "교전 거리 점검", desc: "다음 교전에서 아군과의 위치와 지원 가능 거리를 확인해 보세요." }]);
    expect(titles(result)).toEqual(["평균 화력 점검", "평균 사망 페이즈 점검", "교전 거리 점검"]);
    expect(result?.final.finalVerdict).not.toContain("경기별 일관성");
  });

  it("does not duplicate a weak card the provider already covers and keeps that action first", () => {
    const result = run([
      { icon: "target", title: "교전 거리 점검", desc: "다음 교전에서 아군과의 위치와 지원 가능 거리를 확인해 보세요." },
      { icon: "target", title: "화력 보완", desc: "다음 교전 전에 아군과 교전각을 맞추는 방식을 점검해 보세요." },
    ]);
    expect(titles(result)).toEqual(["화력 보완", "평균 사망 페이즈 점검", "교전 거리 점검"]);
  });

  it("keeps at most three actions", () => {
    const result = run([
      { icon: "target", title: "교전 거리 점검", desc: "다음 교전에서 아군과의 위치와 지원 가능 거리를 확인해 보세요." },
      { icon: "target", title: "대열 점검", desc: "다음 이동 경로에서 대열이 유지되는지 확인해 보세요." },
    ]);
    expect(titles(result)).toEqual(["평균 화력 점검", "평균 사망 페이즈 점검", "교전 거리 점검"]);
  });
});
