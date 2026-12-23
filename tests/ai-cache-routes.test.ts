import { after } from "next/server";
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { APICallError } from "ai";
import { POST as aiAnalyzePOST } from "../app/api/pubg/ai-analyze/route";
import { POST as aiSummaryPOST } from "../app/api/pubg/ai-summary/route";
import { POST as aiSquadPOST } from "../app/api/pubg/ai-squad/route";
import { LATEST_SUPPORTED_CALCULATION_VERSION, ANALYSIS_CALCULATION_VERSION, AI_SQUAD_CACHE_VERSION, AI_MATCH_PROMPT_VERSION, AI_SUMMARY_CACHE_VERSION, GEMINI_MODELS_TO_TRY, POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "../lib/pubg-analysis/constants";
import { buildMatchAiActionHints } from "../lib/pubg-analysis/matchAiScenes";
import { fetchTierBenchmarkStats } from "../lib/pubg-analysis/benchmarkLookup";
import { SQUAD_SPICY_PASS_LINES } from "../lib/pubg-analysis/squadAiPolicy";
import {
  buildBestMatchSelectionKey,
  buildMatchSelectionKey,
  RECENT_MATCH_SELECTION_VERSION,
} from "../lib/pubg-analysis/recentMatchSelection";
import { AI_CACHE_RETENTION_DAYS, AI_CACHE_TABLES, cleanupExpiredCache } from "../scripts/cleanup_ai_cache";
import crypto from "node:crypto";

// 스쿼드 기본 매운맛은 보류 문장을 넘김 문장으로 바꾼다. 다정한맛의 보류 문장과 함께 확인한다.
const squadWithheldWording = new RegExp(["보류", "오늘은 봐준다.", ...SQUAD_SPICY_PASS_LINES]
  .map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|"));

const roleReferenceState = vi.hoisted(() => ({ version: 1 }));
vi.mock('../lib/pubg-analysis/roleReference', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pubg-analysis/roleReference')>();
  return { ...actual, get ROLE_REFERENCE_VERSION() { return roleReferenceState.version; } };
});
// 기본은 실제 분류기를 그대로 쓴다. 테스트에서만 화면 설명(verdict)이나 제목을 바꿔 hash 계약을 확인한다.
const roleClassifierState = vi.hoisted(() => ({ verdictDetail: null as string | null, title: null as string | null, evidenceNote: null as string | null, optionCalls: [] as unknown[] }));
vi.mock('../lib/pubg-analysis/roleClassifier', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pubg-analysis/roleClassifier')>();
  return {
    ...actual,
    classifyRole: (...args: Parameters<typeof actual.classifyRole>) => {
      // 라우트가 넘긴 판정 옵션(보류 지표 목록 등)을 테스트가 확인할 수 있게 남긴다.
      roleClassifierState.optionCalls.push(args[3]);
      const result = actual.classifyRole(...args);
      if (roleClassifierState.verdictDetail !== null) result.verdict = { ...result.verdict, detail: roleClassifierState.verdictDetail };
      if (roleClassifierState.title !== null) result.title = roleClassifierState.title;
      if (roleClassifierState.evidenceNote !== null) result.evidenceAmount = { strength: 'partial', lines: ['1:1 교전 3승 / 4회'], note: roleClassifierState.evidenceNote };
      return result;
    },
  };
});

const {
  mockWithAuthGuard,
  mockTrackAiUsage,
  mockTrackAiFailure,
  mockGetSquadAnalysisData,
  mockGenerateContentStream,
  mockCreateGoogle,
  mockStreamText,
} = vi.hoisted(() => {
  const mockWithAuthGuard = vi.fn();
  const mockTrackAiUsage = vi.fn();
  const mockTrackAiFailure = vi.fn();
  const mockGetSquadAnalysisData = vi.fn();
  const mockGenerateContentStream = vi.fn();
  // 세 라우트의 AI SDK 스트림을 공통 Gemini 시나리오로 재생한다.
  const mockCreateGoogle = vi.fn((options: { apiKey?: string } = {}) =>
    (modelName: string) => ({ modelName, apiKey: options.apiKey }));
  const mockStreamText = vi.fn((options: any): any => {
    let resolveUsage: (usage: { inputTokens?: number; outputTokens?: number }) => void = () => undefined;
    const usage = new Promise<{ inputTokens?: number; outputTokens?: number }>((resolve) => { resolveUsage = resolve; });
    // AI SDK의 outputTokens는 thinking 토큰을 포함한다.
    let providerIterator: any = null;
    async function* parts() {
      let result: any;
      try {
        result = await mockGenerateContentStream(options.prompt, { signal: options.abortSignal });
      } catch (error) {
        resolveUsage({});
        yield { type: "error", error };
        return;
      }
      Promise.resolve(result?.response)
        .then((response: any) => resolveUsage({
          inputTokens: response?.usageMetadata?.promptTokenCount,
          outputTokens: (response?.usageMetadata?.candidatesTokenCount ?? 0) + (response?.usageMetadata?.thoughtsTokenCount ?? 0),
        }))
        .catch(() => resolveUsage({}));
      yield { type: "start-step" };
      providerIterator = result.stream[Symbol.asyncIterator]();
      while (true) {
        const next = await providerIterator.next();
        if (next.done) break;
        const text = next.value?.text?.();
        if (typeof text === "string") yield { type: "text-delta", text };
      }
      if ((await options.output?.responseFormat)?.schema?.properties?.briefFeedback) {
        yield { type: "finish", finishReason: "stop", totalUsage: await usage };
      }
    }
    const generator = parts();
    // 대기 중인 제너레이터의 return은 안쪽 스트림에 전달되지 않으므로 provider iterator를 직접 닫는다.
    const stream = {
      [Symbol.asyncIterator]() {
        return {
          next: () => generator.next(),
          return: async (value?: unknown) => {
            providerIterator?.return?.();
            generator.return(undefined).catch(() => undefined);
            return { done: true, value };
          },
        };
      },
    };
    return { stream, usage };
  });

  return {
    mockWithAuthGuard,
    mockTrackAiUsage,
    mockTrackAiFailure,
    mockGetSquadAnalysisData,
    mockGenerateContentStream,
    mockCreateGoogle,
    mockStreamText,
  };
});

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: vi.fn((task: Promise<unknown>) => task),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    streamText: mockStreamText,
  };
});

vi.mock("@ai-sdk/google", () => ({
  createGoogle: mockCreateGoogle,
}));

vi.mock("@/utils/supabase/guard", () => ({
  withAuthGuard: mockWithAuthGuard,
}));

vi.mock("@/lib/pubg-analysis/aiUsageTracker", () => ({
  trackAiUsage: mockTrackAiUsage,
  trackAiFailure: mockTrackAiFailure,
}));
vi.mock("@/lib/pubg/privatePlayers", () => ({
  isPlayerPrivate: vi.fn().mockResolvedValue(false),
  getCachedPlayerAccountId: vi.fn().mockResolvedValue(null),
  getPrivatePlayersList: vi.fn().mockResolvedValue([]),
  matchesPrivatePlayer: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({
  resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/pubg-analysis/squadAnalysis", () => ({
  getSquadAnalysisData: mockGetSquadAnalysisData,
}));

function createQueryChain(result: any = { data: null, error: null }) {
  const chain: any = {};
  const createMutationBuilder = () => {
    const mutationBuilder: any = {};
    const mutationPromise = Promise.resolve(result);
    mutationBuilder.abortSignal = vi.fn().mockReturnValue(mutationBuilder);
    mutationBuilder.then = mutationPromise.then.bind(mutationPromise);
    mutationBuilder.catch = mutationPromise.catch.bind(mutationPromise);
    mutationBuilder.finally = mutationPromise.finally.bind(mutationPromise);
    return mutationBuilder;
  };
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.ilike = vi.fn().mockReturnValue(chain);
  chain.in = vi.fn().mockReturnValue(chain);
  chain.or = vi.fn().mockResolvedValue(result);
  chain.order = vi.fn().mockReturnValue(chain);
  chain.abortSignal = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockResolvedValue(result);
  chain.maybeSingle = vi.fn().mockResolvedValue(result);
  chain.upsert = vi.fn().mockImplementation(() => createMutationBuilder());
  return chain;
}

function createSupabaseMock(tables: Record<string, any>) {
  return {
    from: vi.fn((table: string) => {
      const chain = tables[table] ?? (table === "pubg_player_matches" ? createQueryChain({ data: null, error: null }) : null);
      if (!chain) throw new Error(`Unexpected table access: ${table}`);
      return chain;
    }),
  };
}

function createRequest(body: any, extraHeaders: Record<string, string> = {}) {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });
}

function createAbortableRequest(body: any, signal: AbortSignal) {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

function recentMatchDate(minutesAgo = 1) {
  return new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
}

function createSummaryMatch(matchId = "match-1", overrides: Record<string, any> = {}) {
  return {
    matchId,
    player_id: "player_a",
    platform: "kakao",
    v: RESULT_VERSION,
    calculationVersion: ANALYSIS_CALCULATION_VERSION,
    populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
    createdAt: recentMatchDate(),
    mapName: "Baltic_Main",
    gameMode: "squad",
    matchType: "competitive",
    totalTeams: 16,
    stats: {
      name: "Player_A",
      kills: 2,
      assists: 1,
      DBNOs: 1,
      damageDealt: 320,
      processedDamageDealt: 320,
      winPlace: 4,
      timeSurvived: 1200,
    },
    benchmark: {
      score: 77,
      breakdown: { combat: 78, tactical: 72, survival: 80 },
    },
    tradeStats: {
      teammateKnocks: 1,
      tradeKills: 1,
      suppCount: 1,
      revCount: 1,
      smokeCount: 1,
      smokeRescues: 1,
      reactionLatencyMs: 600,
      tradeLatencyMs: 9000,
    },
    combatPressure: {
      pressureIndex: 2.4,
      utilityStats: { throwCount: 1, hitCount: 1, totalDamage: 40, killCount: 0 },
    },
    teamImpact: { damageImpact: 110, killImpact: 100, teamDamageShare: 40, teamKillShare: 35 },
    duelStats: { wins: 2, losses: 1, reversals: 1, reversalAttempts: 1, duelWinRate: 67 },
    isolationData: { isolationIndex: 1.4, combatIsolation: 1.2, deathIsolation: 1.0, minDist: 12, heightDiff: 3, teammateCount: 3 },
    itemUseSummary: { smokes: 1 },
    itemUseStats: { distanceDamage: { short: 100, mid: 150, long: 70 } },
    goldenTimeDamage: { early: 100, mid1: 120, mid2: 80, late: 20 },
    killContribution: { solo: 1, cleanup: 1, assist: 0 },
    ...overrides,
  };
}

function createValidSummaryFinal(overrides: Record<string, any> = {}): any {
  const issue = (topic: string, extra: Record<string, any> = {}) => ({
    topic,
    question: `${topic}이 충분한가?`,
    spicyOpinion: "수치 기준으로 보완할 지점이 있습니다.",
    kindOpinion: "수치 기준으로 강점을 확인할 수 있습니다.",
    winner: "kind",
    reason: "검증 데이터",
    evaluation: "정상",
    userStats: [],
    benchmarkStats: [],
    ...extra,
  });
  return {
    signature: "테스트 전술가",
    signatureSub: "캐시 안정화 테스트 응답",
    finalVerdict: "검증용 최종 판정입니다.",
    debateIssues: [
      issue("전투력", {
        userStats: [{ label: "평균 화력", value: "320" }],
        benchmarkStats: [{ label: "상위권 평균 화력", value: "300" }],
      }),
      issue("교전 주도권", {
        userStats: [{ label: "주도권 성공률", value: "70%" }],
        benchmarkStats: [{ label: "상위권 선제 공격 성공률", value: "61%" }],
      }),
      issue("1:1 결정력", {
        userStats: [{ label: "1:1 교전 승률", value: "79%" }],
        benchmarkStats: [{ label: "상위권 1:1 승률", value: "61%" }],
      }),
    ],
    actionItems: [{ icon: "target", title: "교전 점검", desc: "다음 교전 전에 상대 위치를 확인해 보십시오." }],
    ...overrides,
  };
}

function createCanonicalAnalyzeRow(
  matchId = "match-1",
  overrides: Record<string, any> = {},
) {
  const fullResult = {
    ...createSummaryMatch(matchId),
    matchId,
    player_id: "player_a",
    platform: "kakao",
    v: RESULT_VERSION,
    calculationVersion: ANALYSIS_CALCULATION_VERSION,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    ...overrides,
  };
  return {
    match_id: matchId,
    player_id: "player_a",
    platform: "kakao",
    data: { fullResult },
  };
}

const canonicalSquadAnalysis = {
  groupKey: "alpha,beta",
  matchCount: 3,
  latestMatchCount: 3,
  bestMatchCount: 3,
  selectedMatchIds: ["match-3", "match-2", "match-1"],
  matchesSummary: [
    { matchId: "match-3", mapName: "Baltic_Main", winPlace: 1, createdAt: recentMatchDate(1) },
    { matchId: "match-2", mapName: "Baltic_Main", winPlace: 2, createdAt: recentMatchDate(2) },
    { matchId: "match-1", mapName: "Baltic_Main", winPlace: 4, createdAt: recentMatchDate(3) },
  ],
  stats: {
    avgIsolation: 1.5,
    avgTradeLatency: 8000,
    totalTradeKills: 4,
    totalSmokeRescues: 2,
    totalRevives: 3,
    avgCoverRate: 0.45,
    totalTeamWipes: 1,
    totalTeammateKnocks: 2,
  },
  scores: { formation: 70, backupSpeed: 75, survivalCare: 80, focusFire: 76, teamWipe: 65 },
  squadGrade: "A",
  roleProfiles: [
    { name: "Player_A", role: "Entry", roleDesc: "진입", avgDamage: 300, avgKills: 2, avgAssists: 1, avgDbnos: 1, shares: { damage: 55, kill: 50, assist: 30, dbno: 50 } },
    { name: "Beta", role: "Support", roleDesc: "지원", avgDamage: 180, avgKills: 1, avgAssists: 2, avgDbnos: 1, shares: { damage: 45, kill: 50, assist: 70, dbno: 50 } },
  ],
  benchmarkStats: { tier: "A", avgIsolation: 1.36, avgTradeLatency: 12143, avgReviveRate: 17, avgSmokeRate: 3.58, avgTeamWipes: 5.33 },
};

function matchOutput(finalVerdict = "총평") {
  return {
    coach: "다정한 코치", signature: "경기 기록 점검", signatureSub: "경기 기록입니다.",
    briefFeedback: ["첫 문장", "둘째 문장", "셋째 문장"], briefFeedbackSceneIds: [null, null, null],
    finalVerdict, actionItems: [],
  };
}

function mockSummaryGeminiResponse(assertPrompt?: (prompt: string) => void) {
  const json = JSON.stringify(createValidSummaryFinal());

  mockGenerateContentStream.mockImplementation(async (prompt: string) => {
    assertPrompt?.(prompt);
    return {
    stream: (async function* () {
      yield { text: () => json };
    })(),
    response: Promise.resolve({
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
    }),
    };
  });
}

function mockSummaryGeminiRawText(text: string, assertPrompt?: (prompt: string) => void) {
  mockGenerateContentStream.mockImplementation(async (prompt: string) => {
    assertPrompt?.(prompt);
    return {
    stream: (async function* () {
      yield { text: () => text };
    })(),
    response: Promise.resolve({
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
    }),
    };
  });
}

function configureSummaryCacheHitForHash(
  summaryCache: any,
  expectedHash: string,
  aiResult: any = {
    visuals: { overallTier: "C" },
    final: JSON.stringify(createValidSummaryFinal({ finalVerdict: "cached" })),
  },
) {
  summaryCache.maybeSingle.mockImplementation(async () => {
    const hashCalls = summaryCache.eq.mock.calls
      .filter(([column]: [string]) => column === "match_ids_hash");
    const requestedHash = hashCalls.at(-1)?.[1];
    return requestedHash === expectedHash
      ? { data: { ai_result: aiResult }, error: null }
      : { data: null, error: null };
  });
}

function parseSummaryNdjson(text: string): Array<{ type: string; data?: any; [key: string]: any }> {
  return text.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

// 스쿼드 route는 AI SDK 스트림으로 응답을 받는다. 호출마다 새 스트림을 만들어 재사용 실패를 막는다.
function mockSquadStreamText(text: string, usageMetadata: Record<string, number> = { promptTokenCount: 10, candidatesTokenCount: 20 }) {
  mockGenerateContentStream.mockImplementation(async () => ({
    stream: (async function* () {
      yield { text: () => text };
    })(),
    response: Promise.resolve({ usageMetadata }),
  }));
}

function mockSquadGeminiJson(json: any) {
  mockSquadStreamText(JSON.stringify(json));
}

describe("AI cache route stabilization", () => {
  beforeEach(() => {
    roleReferenceState.version = 1;
    roleClassifierState.verdictDetail = null;
    roleClassifierState.title = null;
    roleClassifierState.evidenceNote = null;
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected external request in AI route test")));
    vi.stubEnv("GOOGLE_GEMINI_API_KEY", "test-gemini-key");
    mockWithAuthGuard.mockResolvedValue({
      user: { id: "user-1" },
      supabaseAdmin: createSupabaseMock({}),
    });
    mockGetSquadAnalysisData.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("ai-analyze는 forged body 날짜와 캐시를 무시하고 scoped played_at 만료를 먼저 적용한다", async () => {
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("expired-match") , error: null });
    const matchCache = createQueryChain({ data: { ai_result: { text: "must-not-serve" } }, error: null });
    const history = createQueryChain({ data: { played_at: "2026-09-01T00:00:00.000Z" }, error: null });
    const supabase = createSupabaseMock({
      processed_match_telemetry: telemetry,
      match_ai_coaching_cache: matchCache,
      pubg_player_matches: history,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A", platform: "kakao",
      matchData: { matchId: "expired-match", createdAt: new Date().toISOString() },
    }));

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(expect.objectContaining({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false }));
    expect(matchCache.maybeSingle).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(history.eq.mock.calls).toEqual([
      ["match_id", "expired-match"], ["platform", "kakao"], ["player_id", "player_a"],
    ]);
  });

  it("ai-summary는 만료 cache 경기를 제외해 hash와 Gemini 입력을 만들고 전부 만료면 410으로 끝낸다", async () => {
    const expired = createSummaryMatch("expired-summary", {
      createdAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
      stats: { ...createSummaryMatch().stats, damageDealt: 987654, processedDamageDealt: 987654 },
    });
    const recent = createSummaryMatch("recent-summary", {
      createdAt: recentMatchDate(1),
      stats: { ...createSummaryMatch().stats, damageDealt: 123, processedDamageDealt: 123 },
    });
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => { capturedPrompt = prompt; });
    const mixedCache = createQueryChain();
    const mixedTelemetry = createQueryChain({ data: [expired, recent].map((fullResult) => ({
      match_id: fullResult.matchId, player_id: "player_a", platform: "kakao", data: { fullResult },
    })), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: mixedCache,
      processed_match_telemetry: mixedTelemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    }) });

    const mixedResponse = await aiSummaryPOST(createRequest({
      matchIds: [expired.matchId, recent.matchId], nickname: "Player_A", platform: "kakao", force: true,
    }));
    await mixedResponse.text();
    const mixedHash = mixedCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(mixedResponse.status).toBe(200);
    expect(capturedPrompt).toContain("평균 화력: 123");
    expect(capturedPrompt).not.toContain("987654");

    const recentOnlyCache = createQueryChain();
    mockWithAuthGuard.mockResolvedValueOnce({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: recentOnlyCache,
      processed_match_telemetry: createQueryChain({ data: [{
        match_id: recent.matchId, player_id: "player_a", platform: "kakao", data: { fullResult: recent },
      }], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    }) });
    const recentOnlyResponse = await aiSummaryPOST(createRequest({
      matchIds: [recent.matchId], nickname: "Player_A", platform: "kakao", force: true,
    }));
    await recentOnlyResponse.text();
    expect(recentOnlyCache.upsert.mock.calls[0]?.[0]?.match_ids_hash).toBe(mixedHash);

    const expiredCache = createQueryChain();
    const expiredTelemetry = createQueryChain({ data: [{
      match_id: expired.matchId, player_id: "player_a", platform: "kakao", data: { fullResult: expired },
    }], error: null });
    mockWithAuthGuard.mockResolvedValueOnce({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: expiredCache,
      processed_match_telemetry: expiredTelemetry,
    }) });
    mockGenerateContentStream.mockClear();
    const expiredResponse = await aiSummaryPOST(createRequest({
      matchIds: [expired.matchId], nickname: "Player_A", platform: "kakao",
    }));
    expect(expiredResponse.status).toBe(410);
    expect(expiredResponse.headers.get("cache-control")).toBe("no-store");
    expect(await expiredResponse.json()).toMatchObject({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(expiredCache.maybeSingle).not.toHaveBeenCalled();
    expect(expiredCache.upsert).not.toHaveBeenCalled();
  });

  it.each([["expiresAt 누락", null], ["malformed expiresAt", "not-a-date"]])(
    "ai-summary는 match fallback의 만료 410을 재시도 409로 바꾸지 않는다 (%s)", async (_label, expiresAt) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false,
      expiresAt,
    }, { status: 410, headers: { "Cache-Control": "no-store" } }));
    vi.stubGlobal("fetch", fetchMock);
    const summaryCache = createQueryChain();
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: createQueryChain({ data: [], error: null }),
    }) });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["expired-fallback"], nickname: "Player_A", platform: "kakao",
    }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary fallback 개수는 만료된 cache 10경기를 유효 경기로 세지 않는다", async () => {
    const expiredRows = Array.from({ length: 10 }, (_, index) => {
      const matchId = `expired-cache-${index}`;
      const fullResult = createSummaryMatch(matchId, {
        createdAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000 + index * 60_000).toISOString(),
        stats: { ...createSummaryMatch().stats, damageDealt: 987654, processedDamageDealt: 987654 },
        benchmark: { score: 99, impactReasons: [`EXPIRED_CACHE_${index}`] },
      });
      return { match_id: matchId, player_id: "player_a", platform: "kakao", data: { fullResult } };
    });
    const recent = createSummaryMatch("requested-recent", {
      createdAt: recentMatchDate(1),
      stats: { ...createSummaryMatch().stats, damageDealt: 123, processedDamageDealt: 123 },
      benchmark: { score: 80, impactReasons: ["REQUESTED_RECENT_ONLY"], breakdown: { combat: 80, tactical: 80, survival: 80 } },
    });
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => { capturedPrompt = prompt; });
    const fetchMock = vi.fn().mockResolvedValue(Response.json(recent));
    vi.stubGlobal("fetch", fetchMock);
    const summaryCache = createQueryChain();
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: createQueryChain({ data: expiredRows, error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    }) });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [recent.matchId, ...expiredRows.map((row) => row.match_id)],
      nickname: "Player_A", platform: "kakao", force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(recent.matchId);
    expect(capturedPrompt).toContain("평균 화력: 123");
    expect(capturedPrompt).not.toContain("987654");
    expect(records.find((record) => record.type === "visuals")?.data.latestMatchCount).toBe(1);
  });

  it("ai-squad는 expired selectedMatchIds를 Gemini와 cache lookup 전에 차단한다", async () => {
    const expiredSquad = {
      ...canonicalSquadAnalysis,
      matchesSummary: [
        { matchId: "match-2", createdAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString() },
        { matchId: "match-1", createdAt: recentMatchDate(1) },
      ],
    };
    mockGetSquadAnalysisData.mockResolvedValue(expiredSquad);
    const squadCache = createQueryChain();
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      squad_ai_coaching_cache: squadCache,
    }) });

    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false });
    expect(squadCache.maybeSingle).not.toHaveBeenCalled();
    expect(squadCache.upsert).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it.each([2, 3])("ai-analyze는 계산 %s의 실제 버전으로 기존 코칭 캐시를 조회한다", async (calculationVersion) => {
    const matchCache = createQueryChain({
      data: { ai_result: { text: "cached-player-a-analysis" } },
      error: null,
    });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-a", { calculationVersion }),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: {
        matchId: "match-a",
        stats: { kills: 1, assists: 0, DBNOs: 1, damageDealt: 100, winPlace: 10, timeSurvived: 600 },
      },
    }));
    const text = await response.text();

    expect(text).toContain("cached-player-a-analysis");
    expect(matchCache.eq).toHaveBeenCalledWith("match_id", "match-a");
    expect(matchCache.eq).toHaveBeenCalledWith("platform", "kakao");
    expect(matchCache.eq).toHaveBeenCalledWith("player_id", "player_a");
    expect(matchCache.eq).toHaveBeenCalledWith("coaching_style", "spicy");
    expect(matchCache.eq).toHaveBeenCalledWith("prompt_version", `${AI_MATCH_PROMPT_VERSION}.calc${calculationVersion}`);
    expect(telemetry.select).toHaveBeenCalledWith("match_id,player_id,platform,data");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it.each([undefined,1,LATEST_SUPPORTED_CALCULATION_VERSION + 1])('ai-analyze rejects stale calculation %s before reading prose or calling Gemini',async calculationVersion=>{
    const cache=createQueryChain({data:{ai_result:{text:'legacy'}},error:null});
    const telemetry=createQueryChain({data:createCanonicalAnalyzeRow('calc-old',{calculationVersion}),error:null});
    mockWithAuthGuard.mockResolvedValue({user:{id:'user-1'},supabaseAdmin:createSupabaseMock({match_ai_coaching_cache:cache,processed_match_telemetry:telemetry})});
    const response=await aiAnalyzePOST(createRequest({nickname:'Player_A',platform:'kakao',matchData:{matchId:'calc-old'}}));
    expect(response.status).toBe(409);expect(cache.select).not.toHaveBeenCalled();expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });
  it('ai-summary holds old arithmetic without repeatedly fetching known stale matches',async()=>{
    const fetchSpy=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('Unexpected fallback fetch'));
    const telemetry=createQueryChain({data:[createCanonicalAnalyzeRow('calc-old',{calculationVersion:undefined})],error:null});
    mockWithAuthGuard.mockResolvedValue({user:{id:'user-1'},supabaseAdmin:createSupabaseMock({processed_match_telemetry:telemetry})});
    const response=await aiSummaryPOST(createRequest({nickname:'Player_A',platform:'kakao',matchIds:['calc-old']}));
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({errorCode:'PUBG_CALCULATION_UPGRADE_REQUIRED',retryable:false});
    expect(fetchSpy).not.toHaveBeenCalled();expect(mockGenerateContentStream).not.toHaveBeenCalled();fetchSpy.mockRestore();
  });
  it('ai-summary preserves terminal calculation status from the match fallback',async()=>{
    const fetchSpy=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({errorCode:'PUBG_CALCULATION_UPGRADE_REQUIRED',retryable:false}),{status:409}));
    const telemetry=createQueryChain({data:[],error:null});
    mockWithAuthGuard.mockResolvedValue({user:{id:'user-1'},supabaseAdmin:createSupabaseMock({processed_match_telemetry:telemetry})});
    const response=await aiSummaryPOST(createRequest({nickname:'Player_A',platform:'kakao',matchIds:['calc-fallback']}));
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({errorCode:'PUBG_CALCULATION_UPGRADE_REQUIRED',retryable:false});
    expect(fetchSpy).toHaveBeenCalledTimes(1);expect(mockGenerateContentStream).not.toHaveBeenCalled();fetchSpy.mockRestore();
  });
  it('ai-squad does not send basic-only history to Gemini', async () => {
    mockGetSquadAnalysisData.mockResolvedValue({analysisAvailability: 'basic_only', groupKey: 'Teammate_B', basicMatches: []});
    mockWithAuthGuard.mockResolvedValue({user: {id: 'user-1'}, supabaseAdmin: createSupabaseMock({})});
    const response = await aiSquadPOST(createRequest({nickname: 'Player_A', platform: 'steam', groupKey: 'Teammate_B'}));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({errorCode: 'PUBG_CALCULATION_UPGRADE_REQUIRED', retryable: false});
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });
  it('ai-summary withholds a basic-only match fallback without sending it to Gemini', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      matchId: 'calc-fallback', platform: 'kakao', player_id: 'player_a',
      stats: {name: 'Player_A', kills: 2, damageDealt: 300},
      analysisAvailability: 'basic_only', analysisUnavailableReason: 'calculation_upgrade_required',
    }));
    const telemetry = createQueryChain({data: [], error: null});
    mockWithAuthGuard.mockResolvedValue({user: {id: 'user-1'}, supabaseAdmin: createSupabaseMock({processed_match_telemetry: telemetry})});
    const response = await aiSummaryPOST(createRequest({nickname: 'Player_A', platform: 'kakao', matchIds: ['calc-fallback']}));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({errorCode: 'PUBG_CALCULATION_UPGRADE_REQUIRED', retryable: false});
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it("ai-analyze separates corrected calculation results from legacy cached prose", async () => {
    const matchCache=createQueryChain({data:{ai_result:{text:"corrected"}},error:null});
    const row=createCanonicalAnalyzeRow("match-calc", {calculationVersion:ANALYSIS_CALCULATION_VERSION});
    const telemetry=createQueryChain({data:row,error:null});
    mockWithAuthGuard.mockResolvedValue({user:{id:"user-1"},supabaseAdmin:createSupabaseMock({match_ai_coaching_cache:matchCache,processed_match_telemetry:telemetry})});
    const response=await aiAnalyzePOST(createRequest({nickname:"Player_A",platform:"kakao",coachingStyle:"spicy",matchData:{matchId:"match-calc"}}));
    expect(response.status).toBe(200);
    await response.text();
    expect(matchCache.eq).toHaveBeenCalledWith("prompt_version", `${AI_MATCH_PROMPT_VERSION}.calc${ANALYSIS_CALCULATION_VERSION}`);
  });

  it("ai-analyze는 캐시된 단일 경기 코칭의 과한 표현을 순화해서 반환한다", async () => {
    const matchCache = createQueryChain({
      data: { ai_result: { text: "혼자 다 해먹는 화력이고 팀 지원 지표가 바닥입니다." } },
      error: null,
    });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-sanitize-cache"),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: {
        matchId: "match-sanitize-cache",
        stats: { kills: 1, assists: 0, DBNOs: 1, damageDealt: 100, winPlace: 10, timeSurvived: 600 },
      },
    }));
    const text = await response.text();

    expect(text).toContain("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(text).not.toContain("팀 지원 지표 보완이 필요");
    expect(text).not.toContain("혼자 다 해먹");
    expect(text).not.toContain("팀 지원 지표가 바닥");
  });

  it.each([
    { label: "후보 있음과 무근거 제안", candidate: true, actionCandidateId: null, finalVerdict: "교전 기록을 확인해 봐." },
    { label: "잘못된 후보 ID", candidate: true, actionCandidateId: "unknown", finalVerdict: "교전 기록을 확인해 봐." },
    { label: "유효 후보와 무관한 장면", candidate: true, actionCandidateId: "third-party-790000", finalVerdict: "교전 기록을 확인해 봐." },
    { label: "후보 없는 관측 지표 점검", candidate: false, actionCandidateId: "unknown", finalVerdict: "교전 기록을 확인해 봐." },
    { label: "우승 언급", candidate: false, actionCandidateId: null, finalVerdict: "우승까지 잘 마무리했네.", winner: true },
    { label: "치킨 문구", candidate: false, actionCandidateId: null, finalVerdict: "치킨은 치킨이지. 결과는 인정.", winner: true },
    { label: "치킨 마무리 추가", candidate: false, actionCandidateId: null, finalVerdict: "화력 기록이 좋았네.", winner: true },
  ])("ai-analyze는 $label 결과를 신규·원본 캐시·2회 정규화에서 동일하게 반환한다", async ({ candidate, actionCandidateId, finalVerdict, winner }) => {
    const row = createCanonicalAnalyzeRow("match-action-contract", {
      ...(winner ? { stats: { ...createSummaryMatch().stats, winPlace: 1, deathType: "alive" } } : {}),
      timeline: [{ ts: 790_000, type: "DIED", x: 120, y: 340 }],
      ...(candidate ? { matchReport: { death: { type: "thirdParty", timeMs: 790_000, teamsInLastMinute: 2 } } } : {}),
    });
    const raw = JSON.stringify({
      ...matchOutput(finalVerdict), coach: "매운맛 분석가",
      actionItems: [{ icon: "🎯", title: "점검", desc: candidate ? "엄폐한 적을 상대할 때 → 수류탄 궤적을 미리 계산해서 던진다" : "7:15 공식 피해량 320의 교전별 분포를 다음 경기에도 점검한다", actionCandidateId, sceneId: "DIED-1" }],
    });
    mockSummaryGeminiRawText(raw);
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: row, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ match_ai_coaching_cache: matchCache, processed_match_telemetry: telemetry }) });
    const read = async () => {
      const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "spicy", matchData: { matchId: row.match_id } }));
      expect(response.status).toBe(200);
      const chunk = parseSummaryNdjson(await response.text()).find((line) => line.type === "chunk");
      expect(chunk).toBeDefined();
      return chunk!.data as string;
    };
    const fresh = await read();
    expect(matchCache.upsert.mock.calls[0][0].ai_result.text).toBe(fresh);
    const generatedCalls = mockGenerateContentStream.mock.calls.length;
    matchCache.maybeSingle.mockResolvedValue({ data: { ai_result: { text: raw } }, error: null });
    expect(await read()).toBe(fresh);
    matchCache.maybeSingle.mockResolvedValue({ data: { ai_result: { text: fresh } }, error: null });
    expect(await read()).toBe(fresh);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(generatedCalls);
    expect(matchCache.eq).toHaveBeenCalledWith("prompt_version", `${AI_MATCH_PROMPT_VERSION}.calc${ANALYSIS_CALCULATION_VERSION}`);
    const result = JSON.parse(fresh);
    if (candidate) {
      const hint = buildMatchAiActionHints(row.data.fullResult)[0];
      expect(result.actionItems).toEqual([{ icon: "🎯", title: hint.title, desc: hint.text, actionCandidateId: hint.id, sceneId: "DIED-790000" }]);
    } else {
      // 행동 후보가 없으면 모델이 만든 행동 제안은 수치를 인용해도 비운다.
      expect(result.actionItems).toEqual([]);
    }
    if (winner) {
      if (/우승|치킨/u.test(finalVerdict)) expect(result.finalVerdict).toBe(finalVerdict);
      else expect(result.finalVerdict).toContain("치킨");
    }
    expect(result.briefFeedbackSceneIds).toBeUndefined();
  });

  it("ai-analyze는 캐시 응답의 장면 ID를 canonical 타임라인으로 다시 검증한다", async () => {
    const cachedText = JSON.stringify({
      briefFeedback: ["첫 문장", "둘째 문장"], briefFeedbackSceneIds: ["KNOCK-312450", "KNOCK-1"],
      finalVerdict: "총평", actionItems: [{ icon: "t", title: "목표", desc: "2명과 함께 팁", sceneId: "DIED-1" }],
    });
    const matchCache = createQueryChain({ data: { ai_result: { text: cachedText } }, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-scene-cache", { timeline: [{ ts: 312_450, type: "KNOCK", x: 120, y: 340 }] }),
      error: null,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    }) });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-scene-cache" },
    }));
    const chunk = (await response.text()).split("\n").map((line) => line && JSON.parse(line)).find((line) => line?.type === "chunk");
    const parsed = JSON.parse(chunk.data);
    expect(parsed.briefFeedbackSceneIds).toEqual(["KNOCK-312450", null]);
    // 행동 후보가 없는 경기라 모델 행동 제안(가짜 장면 포함)은 비운다.
    expect(parsed.actionItems).toEqual([]);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-analyze는 캐시 응답에서 근거 정책이 바꾼 문장의 장면 ID를 버린다", async () => {
    const timeline = [{ ts: 312_450, type: "KNOCK", x: 120, y: 340 }, { ts: 900_000, type: "DOWNED", x: 200, y: 210 }];
    const cachedText = JSON.stringify({
      briefFeedback: ["무리한 진입이 문제였습니다.", "둘째 문장"], briefFeedbackSceneIds: ["KNOCK-312450", "DOWNED-900000"],
      finalVerdict: "총평",
      actionItems: [
        { icon: "t", title: "지울 항목", desc: "무책임한 플레이였습니다.", sceneId: "KNOCK-312450" },
        { icon: "t", title: "남길 항목", desc: "2명과 함께 팁", sceneId: "DOWNED-900000" },
        { icon: "t", title: "바뀔 항목", desc: "15:00 무리한 진입을 줄이세요.", sceneId: "KNOCK-312450" },
      ],
    });
    const matchCache = createQueryChain({ data: { ai_result: { text: cachedText } }, error: null });
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("match-scene-policy", { timeline }), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    }) });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-scene-policy" },
    }));
    const chunk = (await response.text()).split("\n").map((line) => line && JSON.parse(line)).find((line) => line?.type === "chunk");
    const parsed = JSON.parse(chunk.data);
    // 장면 시각이 있는 문장이 앞으로 온다.
    expect(parsed.briefFeedbackSceneIds).toEqual(["DOWNED-900000", null]);
    // 행동 후보가 없는 경기는 모델이 만든 행동 제안을 모두 비운다.
    expect(parsed.actionItems).toEqual([]);
  });

  it("ai-analyze는 신규 Gemini 단일 경기 코칭도 순화한 뒤 캐시에 저장한다", async () => {
    mockSummaryGeminiRawText(JSON.stringify(matchOutput("혼자 다 해먹는 화력이고 팀 지원 지표가 바닥이며 22.4초는 느린 백업입니다.")));

    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-sanitize-new", {
        mapName: "Baltic_Main",
        gameMode: "squad",
        stats: {
          name: "Player_A",
          kills: 1,
          assists: 0,
          DBNOs: 1,
          damageDealt: 100,
          processedDamageDealt: 100,
          winPlace: 10,
          timeSurvived: 600,
        },
        tradeStats: {
          teammateKnocks: 1,
          tradeKills: 0,
          revCount: 0,
          smokeRescues: 0,
          tradeLatencyMs: 22400,
        },
        combatPressure: {
          utilityStats: { throwCount: 0, lethalThrowCount: 0, hitCount: 0, totalDamage: 0 },
        },
        teamImpact: {},
      }),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: {
        matchId: "match-sanitize-new",
        mapName: "Baltic_Main",
        gameMode: "squad",
        stats: {
          name: "Player_A",
          kills: 1,
          assists: 0,
          DBNOs: 1,
          damageDealt: 100,
          processedDamageDealt: 100,
          winPlace: 10,
          timeSurvived: 600,
        },
        tradeStats: {
          teammateKnocks: 1,
          tradeKills: 0,
          revCount: 0,
          smokeRescues: 0,
          tradeLatencyMs: 22400,
        },
        combatPressure: {
          utilityStats: { throwCount: 0, lethalThrowCount: 0, hitCount: 0, totalDamage: 0 },
        },
        teamImpact: {},
      },
    }));
    const text = await response.text();
    const upsertPayload = matchCache.upsert.mock.calls[0]?.[0];

    expect(text).toContain("해당 평가는 행동 근거가 부족해 보류할게.");
    expect(text).not.toContain("팀 지원 지표 보완이 필요");
    expect(text).not.toContain("백업 지연 위험");
    expect(text).not.toContain("혼자 다 해먹");
    expect(text).not.toContain("팀 지원 지표가 바닥");
    expect(text).not.toContain("느린 백업");
    expect(upsertPayload.ai_result.text).toContain("해당 평가는 행동 근거가 부족해 보류할게.");
    expect(upsertPayload.ai_result.text).not.toContain("백업 지연 위험");
    expect(upsertPayload.ai_result.text).not.toContain("혼자 다 해먹");
  });

  it("ai-analyze는 부모 요청이 stream 중단을 알리면 partial 결과를 캐시에 저장하지 않는다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-analyze-abort"),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const parentController = new AbortController();
    let requestOptions: { signal?: AbortSignal; timeout?: number } | undefined;
    let resolveSecondNext: ((value: IteratorResult<any>) => void) | undefined;
    const iterator = {
      next: vi.fn()
        .mockResolvedValueOnce({ done: false, value: { text: () => "partial coaching" } })
        .mockImplementationOnce(() => new Promise<IteratorResult<any>>((resolve) => {
          resolveSecondNext = resolve;
        })),
      return: vi.fn(async () => ({ done: true, value: undefined })),
      [Symbol.asyncIterator]() {
        return this;
      },
    };
    mockGenerateContentStream.mockImplementation(async (
      _prompt: string,
      options?: { signal?: AbortSignal; timeout?: number },
    ) => {
      requestOptions = options;
      return {
        stream: iterator,
        response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
      };
    });

    const response = await aiAnalyzePOST(createAbortableRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: { matchId: "match-analyze-abort" },
    }, parentController.signal));
    const bodyPromise = response.text().catch(() => "");

    for (let index = 0; index < 100 && iterator.next.mock.calls.length < 2; index += 1) {
      await Promise.resolve();
    }
    expect(iterator.next).toHaveBeenCalledTimes(2);

    parentController.abort();
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    const signalAbortedImmediately = requestOptions?.signal?.aborted === true;
    resolveSecondNext?.({ done: true, value: undefined });
    await bodyPromise;

    expect(requestOptions?.signal).toBeInstanceOf(AbortSignal);
    expect(signalAbortedImmediately).toBe(true);
    expect(iterator.return).toHaveBeenCalled();
    expect(matchCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
  });

  it.each([
    ["잘린 JSON", "{", "parse"],
    ["피드백 개수 오류", JSON.stringify({ ...matchOutput(), briefFeedback: ["하나"] }), "validation"],
    ["행동 필드 누락", JSON.stringify({ ...matchOutput(), actionItems: [{ title: "제목" }] }), "validation"],
  ])("ai-analyze는 %s 응답을 표시하거나 저장하지 않고 실패를 한 번만 기록한다", async (_, raw, errorCode) => {
    const cache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: cache,
      processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow("match-invalid"), error: null }),
    }) });
    mockSummaryGeminiRawText(raw);
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", matchData: { matchId: "match-invalid" } }));
    expect(parseSummaryNdjson(await response.text())).toEqual([expect.objectContaining({ type: "error", retryable: true })]);
    expect(mockStreamText).toHaveBeenCalledTimes(GEMINI_MODELS_TO_TRY.length);
    expect(mockStreamText.mock.calls[0][0]).toMatchObject({ maxRetries: 0, output: { name: "object" } });
    expect(cache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiUsage).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
    expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ errorCode });
  });

  it("ai-analyze는 길이 제한으로 끝난 결과를 버리고 사용량 정보가 없는 다음 모델의 성공도 한 번 기록한다", async () => {
    const cache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: cache,
      processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow("match-length"), error: null }),
    }) });
    mockStreamText.mockImplementationOnce(() => ({
      stream: (async function* () {
        yield { type: "text-delta", text: JSON.stringify(matchOutput("폐기할 내용")) };
        yield { type: "finish-step", finishReason: "length", usage: { inputTokens: 4, outputTokens: 6 } };
      })(),
    })).mockImplementationOnce(() => ({
      stream: (async function* () {
        yield { type: "text-delta", text: JSON.stringify(matchOutput("완성된 총평입니다.")) };
        yield { type: "finish", finishReason: "stop" };
      })(),
    }));
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-length" } }));
    const text = await response.text();
    expect(text).not.toContain("폐기할 내용");
    expect(text).toContain("완성된 총평입니다.");
    expect(cache.upsert).toHaveBeenCalledTimes(1);
    expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", GEMINI_MODELS_TO_TRY[1], 4, 6, "analyze", expect.any(Object));
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
  });

  it("ai-analyze는 실제 SDK에서 Google 구조화 요청과 분할 응답을 처리한다", async () => {
    const sdk = await vi.importActual<typeof import("ai")>("ai");
    const google = await vi.importActual<typeof import("@ai-sdk/google")>("@ai-sdk/google");
    const raw = JSON.stringify(matchOutput());
    const events = [raw.slice(0, 20), raw.slice(20)].map((text, index) => ({
      candidates: [{ content: { parts: [{ text }], role: "model" }, ...(index ? { finishReason: "STOP" } : {}) }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
    }));
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
      events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "Content-Type": "text/event-stream" } },
    ));
    mockCreateGoogle.mockImplementationOnce(() => google.createGoogle({ apiKey: "fixture", fetch }) as any);
    mockStreamText.mockImplementationOnce(sdk.streamText as any);
    const cache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: cache,
      processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow("match-sdk"), error: null }),
    }) });
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-sdk" } }));
    const records = parseSummaryNdjson(await response.text());
    expect(fetch).toHaveBeenCalledTimes(1);
    const config = JSON.parse(String(fetch.mock.calls[0][1]?.body)).generationConfig;
    expect(config.responseMimeType).toBe("application/json");
    expect(config.responseJsonSchema.properties.briefFeedback).toMatchObject({ minItems: 3, maxItems: 3 });
    expect(records.map(record => record.type)).toEqual(["chunk", "done"]);
    expect(JSON.parse(records[0].data).briefFeedback).toEqual(matchOutput().briefFeedback);
    expect(cache.upsert.mock.calls[0][0].ai_result.text).toBe(records[0].data);
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", GEMINI_MODELS_TO_TRY[0], 10, 20, "analyze", expect.any(Object));
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
  });

  it("ai-analyze는 스트림이 응답 도중 끊기면 다음 모델로 다시 만들어 응답한다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("match-stream-break"), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: matchCache, processed_match_telemetry: telemetry,
    }) });
    const iterator = {
      next: vi.fn()
        .mockResolvedValueOnce({ done: false, value: { text: () => "{\"briefFeedback\":" } })
        .mockRejectedValueOnce(new Error("[GoogleGenerativeAI Error]: Failed to parse stream")),
      return: vi.fn(async () => ({ done: true, value: undefined })),
      [Symbol.asyncIterator]() { return this; },
    };
    mockGenerateContentStream.mockResolvedValueOnce({ stream: iterator, response: Promise.resolve({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }) });
    mockGenerateContentStream.mockResolvedValueOnce({
      stream: (async function* () { yield { text: () => JSON.stringify(matchOutput()) }; })(),
      response: Promise.resolve({ usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 2, thoughtsTokenCount: 1 } }),
    });

    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-stream-break" } }));
    const lines = (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));

    expect(response.status).toBe(200);
    expect(lines.find((line) => line.type === "chunk")?.data).toContain("첫 문장");
    expect(lines.at(-1)).toEqual({ type: "done" });
    // 끊긴 첫 모델 다음 모델로 한 번만 다시 만든다.
    expect(mockStreamText.mock.calls.map(([options]) => options.model.modelName)).toEqual(GEMINI_MODELS_TO_TRY.slice(0, 2));
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", "gemini-3.1-flash-lite", 2, 3, "analyze", expect.any(Object));
    expect(matchCache.upsert).toHaveBeenCalledTimes(1);
  });

  it("ai-analyze는 스트림이 끊기고 남은 모델도 모두 실패하면 실패로 기록한다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("match-stream-break-all"), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: matchCache, processed_match_telemetry: telemetry,
    }) });
    const iterator = {
      next: vi.fn().mockRejectedValueOnce(new Error("[GoogleGenerativeAI Error]: Failed to parse stream")),
      return: vi.fn(async () => ({ done: true, value: undefined })),
      [Symbol.asyncIterator]() { return this; },
    };
    mockGenerateContentStream.mockResolvedValueOnce({ stream: iterator, response: Promise.resolve({}) });
    mockGenerateContentStream.mockRejectedValue(new Error("[503 Service Unavailable] high demand"));

    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-stream-break-all" } }));
    const lines = (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));

    // 화면이 혼잡 안내를 띄우도록 원인 코드를 담은 오류 기록으로 끝낸다.
    expect(lines).toContainEqual(expect.objectContaining({ type: "error", errorCode: "PUBG_AI_PROVIDER_ERROR", retryable: true }));
    expect(mockStreamText).toHaveBeenCalledTimes(GEMINI_MODELS_TO_TRY.length);
    expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-analyze는 모든 모델이 응답을 시작하지 못하면 혼잡 코드와 함께 503을 반환한다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("match-all-busy"), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      match_ai_coaching_cache: matchCache, processed_match_telemetry: telemetry,
    }) });
    mockGenerateContentStream.mockRejectedValue(new Error("[503 Service Unavailable] high demand"));

    const pendingLog = new Promise<void>(() => {});
    mockTrackAiFailure.mockReturnValueOnce(pendingLog);
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId: "match-all-busy" } }));

    expect(after).toHaveBeenCalledWith(pendingLog);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_PROVIDER_ERROR", retryable: true });
    expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
  });

  it.each(["slow", "mixed", "deadline"] as const)("ai-analyze 모델 시간 제한과 실패 기록을 구분한다 (%s)", async scenario => {
    vi.useFakeTimers();
    try {
      const matchId = "match-" + scenario;
      const cache = createQueryChain({ data: null, error: null });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
        match_ai_coaching_cache: cache,
        processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow(matchId), error: null }),
      }) });
      mockGenerateContentStream.mockRejectedValue(new Error("Provider unavailable"));
      if (scenario === "mixed") {
        mockGenerateContentStream.mockImplementationOnce(() => new Promise(() => {}));
      } else {
        mockStreamText.mockImplementationOnce(() => ({
          stream: (async function* () {
            yield { type: "start-step" };
            yield { type: "text-delta", text: "{" };
            await new Promise(resolve => setTimeout(resolve, scenario === "slow" ? 30_000 : 45_000));
            yield { type: "text-delta", text: JSON.stringify(matchOutput()).slice(1) };
            yield { type: "finish", finishReason: "stop" };
          })(),
        }));
      }
      const pending = aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", coachingStyle: "mild", matchData: { matchId } }));
      await vi.advanceTimersByTimeAsync(40_100);
      const response = await pending;
      const body = await response.text();
      if (scenario === "mixed") {
        expect(response.status).toBe(504);
        expect(JSON.parse(body).errorCode).toBe("PUBG_AI_ROUTE_TIMEOUT");
      } else if (scenario === "slow") {
        expect(mockStreamText).toHaveBeenCalledTimes(1);
        expect(parseSummaryNdjson(body).at(-1)?.type).toBe("done");
        expect(cache.upsert).toHaveBeenCalledTimes(1);
      } else {
        expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "analyze", expect.anything(),
          expect.objectContaining({ modelName: GEMINI_MODELS_TO_TRY[0], errorCode: "PUBG_AI_ROUTE_TIMEOUT" }));
        expect(cache.upsert).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-analyze는 전체 route deadline에 도달하면 다음 시도를 중단하고 504를 반환한다", async () => {
    vi.useFakeTimers();

    try {
      const matchCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: createCanonicalAnalyzeRow("match-analyze-timeout"),
        error: null,
      });
      const supabase = createSupabaseMock({
        match_ai_coaching_cache: matchCache,
        processed_match_telemetry: telemetry,
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      let requestOptions: { signal?: AbortSignal; timeout?: number } | undefined;
      mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        requestOptions = options;
        return new Promise(() => undefined);
      });

      const responsePromise = aiAnalyzePOST(createRequest({
        nickname: "Player_A",
        platform: "kakao",
        coachingStyle: "spicy",
        matchData: { matchId: "match-analyze-timeout" },
      }));

      for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
        await Promise.resolve();
      }
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(40_100);
      const response = await responsePromise;

      expect(requestOptions?.signal).toBeInstanceOf(AbortSignal);
      expect(requestOptions?.signal?.aborted).toBe(true);
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({
        error: "AI analysis request timed out",
        errorCode: "PUBG_AI_ROUTE_TIMEOUT",
        retryable: true,
      });
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
      expect(matchCache.upsert).not.toHaveBeenCalled();
      expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
      expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ errorCode: "PUBG_AI_ROUTE_TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-analyze는 모델 A의 attempt-local AbortError 뒤 모델 B로 계속해 성공한다", async () => {
    vi.useFakeTimers();

    try {
      const matchCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: createCanonicalAnalyzeRow("match-analyze-model-fallback"),
        error: null,
      });
      const supabase = createSupabaseMock({
        match_ai_coaching_cache: matchCache,
        processed_match_telemetry: telemetry,
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      let modelCall = 0;
      let firstAttemptSignal: AbortSignal | undefined;
      let secondAttemptSignal: AbortSignal | undefined;
      mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        modelCall += 1;
        if (modelCall === 1) {
          firstAttemptSignal = options?.signal;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              const abortError = new DOMException("The operation was aborted.", "AbortError");
              reject(abortError);
            }, { once: true });
          });
        }

        secondAttemptSignal = options?.signal;
        return Promise.resolve({
          stream: (async function* () {
            yield { text: () => JSON.stringify(matchOutput("두 번째 모델의 코칭입니다.")) };
          })(),
          response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
        });
      });

      const responsePromise = aiAnalyzePOST(createRequest({
        nickname: "Player_A",
        platform: "kakao",
        coachingStyle: "spicy",
        matchData: { matchId: "match-analyze-model-fallback" },
      }));

      for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
        await Promise.resolve();
      }
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(25_100);
      const response = await responsePromise;
      const body = await response.text();

      expect(firstAttemptSignal?.aborted).toBe(true);
      expect(secondAttemptSignal?.aborted).toBe(false);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(200);
      expect(body).toContain("두 번째 모델의 코칭");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-analyze는 caller abort 뒤 다음 모델을 시작하지 않고 기존 409를 반환한다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-analyze-caller-abort"),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    let providerSignal: AbortSignal | undefined;
    mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
      providerSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
      });
    });

    const caller = new AbortController();
    const responsePromise = aiAnalyzePOST(createAbortableRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: { matchId: "match-analyze-caller-abort" },
    }, caller.signal));

    for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
      await Promise.resolve();
    }
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

    caller.abort();
    const response = await responsePromise;

    expect(providerSignal?.aborted).toBe(true);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-analyze는 canonical row가 없으면 forged browser matchData를 사용하지 않고 409를 반환한다", async () => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: "match-1", stats: { kills: 9999 }, timeline: ["forged"] },
      nickname: "Player",
      platform: "steam",
      coachingStyle: "spicy",
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-analyze는 validated canonical fullResult만 prompt에 전달한다", async () => {
    mockSummaryGeminiRawText(JSON.stringify(matchOutput()), (prompt) => {
      expect(prompt).toContain("전투: 2킬");
      expect(prompt).not.toContain("9999킬");
      expect(prompt).not.toContain("forged-map");
    });

    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-canonical", {
        mapName: "canonical-map",
        stats: {
          name: "Player_A",
          kills: 2,
          assists: 1,
          DBNOs: 1,
          damageDealt: 240,
          processedDamageDealt: 240,
          winPlace: 3,
          timeSurvived: 900,
        },
      }),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: {
        matchId: "shard:match-canonical",
        mapName: "forged-map",
        stats: { name: "Player_A", kills: 9999 },
        timeline: ["forged"],
      },
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "mild",
    }));

    expect(response.status).toBe(200);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(telemetry.select).toHaveBeenCalledWith("match_id,player_id,platform,data");
    expect(telemetry.eq).toHaveBeenCalledWith("match_id", "match-canonical");
  });

  it.each([
    ["NaN kills", { kills: Number.NaN }],
    ["undefined damage", { damageDealt: undefined, processedDamageDealt: undefined }],
  ])("ai-analyze는 %s canonical base stats를 Gemini prompt에 전달하지 않는다", async (_label, malformedStats) => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow("match-malformed-base-stats", {
        stats: {
          name: "Player_A",
          kills: 2,
          assists: 1,
          DBNOs: 1,
          damageDealt: 240,
          processedDamageDealt: 240,
          winPlace: 3,
          timeSurvived: 900,
          ...malformedStats,
        },
      }),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    mockSummaryGeminiRawText("should not receive malformed base stats", (prompt) => {
      expect(prompt).not.toMatch(/NaN|undefined/);
    });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: "match-malformed-base-stats" },
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["slash", "bad/id"],
    ["space", "bad id"],
    ["too long", "a".repeat(161)],
    ["numeric", 42],
    ["non-string", { value: "match-1" }],
  ])("ai-analyze는 %s match ID를 cache lookup 전에 400으로 거부한다", async (_label, rawMatchId) => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: rawMatchId },
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
    }));

    expect(response.status).toBe(400);
    expect(matchCache.select).not.toHaveBeenCalled();
    expect(telemetry.select).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", null],
    ["mismatched", { ...createCanonicalAnalyzeRow("other-match") }],
    ["stale", { ...createCanonicalAnalyzeRow("match-stale", { v: RESULT_VERSION - 1 }) }],
  ])("ai-analyze는 %s canonical row를 409로 fail-closed한다", async (_label, canonicalRow) => {
    const matchCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: canonicalRow, error: null });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: "match-stale", stats: { kills: 9999 } },
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(matchCache.upsert).not.toHaveBeenCalled();
  });

  it.each(["wild", "SPICY", null])("ai-squad는 지원하지 않는 coachingStyle(%s)을 lookup 전에 거부한다", async (coachingStyle) => {
    const squadCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({ squad_ai_coaching_cache: squadCache });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSquadPOST(createRequest({ groupKey: "group-1", nickname: "Player", platform: "steam", coachingStyle }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_INVALID_COACHING_STYLE" });
    expect(squadCache.select).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-analyze는 지원하지 않는 coachingStyle을 lookup 전에 fail-closed한다", async () => {
    const matchCache = createQueryChain({ data: { ai_result: { text: "cached" } }, error: null });
    const telemetry = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: "match-1" },
      nickname: "Player",
      platform: "steam",
      coachingStyle: "wild",
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_INVALID_COACHING_STYLE" });
    expect(matchCache.select).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it.each([
    ["mild", "mild"],
    ["spicy", "spicy"],
    ["default", undefined],
  ])("ai-analyze는 %s coachingStyle을 캐시 identity에 반영한다", async (_label, coachingStyle) => {
    const matchCache = createQueryChain({ data: { ai_result: { text: "cached-style" } }, error: null });
    const telemetry = createQueryChain({
      data: createCanonicalAnalyzeRow(`match-${_label}`),
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      matchData: { matchId: `match-${_label}` },
      nickname: "Player_A",
      platform: "kakao",
      ...(coachingStyle === undefined ? {} : { coachingStyle }),
    }));
    await response.text();

    expect(response.status).toBe(200);
    expect(matchCache.eq).toHaveBeenCalledWith("coaching_style", coachingStyle ?? "spicy");
    expect(telemetry.select).toHaveBeenCalledWith("match_id,player_id,platform,data");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("닉변 전 상세 분석은 경기 당시 이름으로 검증하고 요약 캐시는 현재 이름으로 저장한다", async () => {
    const {getCachedPlayerAccountId} = await import("@/lib/pubg/privatePlayers");
    vi.mocked(getCachedPlayerAccountId).mockImplementation(async (_, name) => name.toLowerCase() === "renamed" ? "account.mine" : null);
    const row = createCanonicalAnalyzeRow("match-1", {stats:{...createSummaryMatch().stats,playerId:"account.mine"}});
    const history = createQueryChain({data:[{platform:"kakao",match_id:"match-1",player_id:"player_a",account_id:"account.mine",played_at:recentMatchDate()}],error:null});
    const matchCache = createQueryChain({data:{ai_result:{text:"cached-style"}},error:null});
    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({data:row,error:null});
    const db = createSupabaseMock({pubg_player_matches:history,processed_match_telemetry:telemetry,
      match_ai_coaching_cache:matchCache,player_ai_summary_cache:summaryCache,
      global_benchmarks:createQueryChain({data:[],error:null}),benchmark_stats_by_tier_v2:createQueryChain()});
    mockWithAuthGuard.mockResolvedValue({user:{id:"user-1"},supabaseAdmin:db});
    const single = await aiAnalyzePOST(createRequest({nickname:"Renamed",platform:"kakao",matchData:{matchId:"match-1"}}));
    await single.text();
    expect(single.status).toBe(200);
    expect(matchCache.eq).toHaveBeenCalledWith("player_id","player_a");
    telemetry.limit.mockResolvedValue({data:[row],error:null});
    mockSummaryGeminiResponse();
    const response = await aiSummaryPOST(createRequest({nickname:"Renamed",platform:"kakao",matchIds:["match-1"],force:true}));
    expect(await response.text()).toContain('"type":"done"');
    expect(summaryCache.upsert.mock.calls[0]?.[0]?.player_id).toBe("renamed");
  });

  it("ai-summary는 force=true일 때 기존 AI 캐시 조회를 건너뛰고 새 결과를 upsert한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-1",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-1") },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-1"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const text = await response.text();

    expect(text).toContain("\"type\":\"done\"");
    expect(summaryCache.select).not.toHaveBeenCalled();
    expect(summaryCache.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        player_id: "player_a",
        platform: "kakao",
        prompt_version: AI_SUMMARY_CACHE_VERSION,
      }),
      { onConflict: "player_id,platform,match_ids_hash,prompt_version" }
    );
    const persistenceBuilder = summaryCache.upsert.mock.results[0]?.value;
    expect(persistenceBuilder?.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("ai-summary 비교 구간은 카드와 같은 모드·유형 경기에서만 경기별로 만든다", async () => {
    mockSummaryGeminiResponse();
    // 경쟁전 C 2판과 일반전 A 1판: 카드는 경쟁전 2판이므로 일반전 A 구간을 비교군에 넣지 않는다.
    const row = (matchId: string, matchType: string, score: number) => ({
      match_id: matchId, player_id: "player_a", platform: "kakao",
      data: { fullResult: createSummaryMatch(matchId, { matchType, benchmark: { score, tier: null } }) },
    });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: createQueryChain({
        data: [row("band-c-1", "competitive", 22), row("band-c-2", "competitive", 25), row("band-a", "official", 70)],
        error: null,
      }),
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["band-c-1", "band-c-2", "band-a"], nickname: "Player_A", platform: "kakao", force: true,
    }));
    await response.text();

    const tierCalls = tierBenchmarks.eq.mock.calls.filter(([column]: [string]) => column === "tier").map(([, tier]: [string, string]) => tier);
    const typeCalls = tierBenchmarks.eq.mock.calls.filter(([column]: [string]) => column === "match_type").map(([, type]: [string, string]) => type);
    expect(tierCalls).toContain("C");
    expect(tierCalls).not.toContain("A");
    expect(new Set(typeCalls)).toEqual(new Set(["competitive"]));
  });

  it("ai-summary는 생존 환경의 사망 고립 지수에 사망 페이즈를 섞지 않는다", async () => {
    mockSummaryGeminiResponse((prompt) => {
      expect(prompt).toContain("고립 지수(운영/교전/사망): 1.4/1.20/9.90");
      expect(prompt).not.toContain("고립 지수(운영/교전/사망): 1.4/1.20/3");
    });

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "summary-death-isolation",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("summary-death-isolation", {
            deathPhase: 3,
            isolationData: {
              isolationIndex: 1.4,
              combatIsolation: 1.2,
              deathIsolation: 9.9,
              minDist: 12,
              heightDiff: 3,
              teammateCount: 3,
            },
          }),
        },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["summary-death-isolation"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    expect(response.status).toBe(200);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
  });

  it("ai-summary는 모델 A의 attempt-local AbortError 뒤 모델 B로 계속해 성공한다", async () => {
    vi.useFakeTimers();

    try {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{
          match_id: "summary-model-fallback",
          player_id: "player_a",
          platform: "kakao",
          data: { fullResult: createSummaryMatch("summary-model-fallback") },
        }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const validFinal = createValidSummaryFinal({ finalVerdict: "model B summary" });
      let modelCall = 0;
      let firstAttemptSignal: AbortSignal | undefined;
      let secondAttemptSignal: AbortSignal | undefined;
      mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        modelCall += 1;
        if (modelCall === 1) {
          firstAttemptSignal = options?.signal;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted.", "AbortError"));
            }, { once: true });
          });
        }

        secondAttemptSignal = options?.signal;
        return Promise.resolve({
          stream: (async function* () {
            yield { text: () => JSON.stringify(validFinal) };
          })(),
          response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
        });
      });

      const responsePromise = aiSummaryPOST(createRequest({
        matchIds: ["summary-model-fallback"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));

      for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
        await Promise.resolve();
      }
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(8_100);
      const response = await responsePromise;
      const records = parseSummaryNdjson(await response.text());

      expect(firstAttemptSignal?.aborted).toBe(true);
      expect(secondAttemptSignal?.aborted).toBe(false);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(200);
      expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
      expect(records.find((record) => record.type === "final")?.data).toContain("model B summary");
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("ai-summary AI SDK stream contract", () => {
    function setupSummary(matchId: string) {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{ match_id: matchId, player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch(matchId) } }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
      return summaryCache;
    }

    function sdkResult(parts: unknown[], usage: { inputTokens?: number; outputTokens?: number } = {}) {
      return {
        stream: (async function* () {
          yield* parts;
        })(),
        usage: Promise.resolve(usage),
      };
    }

    it("응답 시작 전 error part면 다음 모델로 넘어가고 그 모델의 사용량을 기록한다", async () => {
      const summaryCache = setupSummary("sdk-error-before-start");
      const validFinal = JSON.stringify(createValidSummaryFinal({ finalVerdict: "fallback model summary" }));
      mockStreamText
        .mockImplementationOnce(() => sdkResult([{ type: "start" }, { type: "error", error: new Error("429 quota") }]))
        .mockImplementationOnce(() => sdkResult(
          [{ type: "start" }, { type: "start-step" }, { type: "text-delta", text: validFinal.slice(0, 20) }, { type: "text-delta", text: validFinal.slice(20) }],
          { inputTokens: 11, outputTokens: 22 },
        ));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-error-before-start"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(mockStreamText.mock.calls[0][0].model.modelName).not.toBe(mockStreamText.mock.calls[1][0].model.modelName);
      expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
      expect(records.find((record) => record.type === "final")?.data).toContain("fallback model summary");
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(mockTrackAiUsage).toHaveBeenCalledWith(
        "user-1",
        mockStreamText.mock.calls[1][0].model.modelName,
        11,
        22,
        "summary",
        expect.any(Object),
      ));
    });

    it("start-step 직후 과부하 error part면 글자가 오기 전이므로 다음 모델로 넘어간다", async () => {
      const summaryCache = setupSummary("sdk-error-after-start-step");
      const validFinal = JSON.stringify(createValidSummaryFinal({ finalVerdict: "overload fallback summary" }));
      mockStreamText
        .mockImplementationOnce(() => sdkResult([{ type: "start" }, { type: "start-step" }, { type: "error", error: new Error("This model is currently experiencing high demand.") }]))
        .mockImplementationOnce(() => sdkResult([{ type: "start-step" }, { type: "text-delta", text: validFinal }]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-error-after-start-step"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(records.find((record) => record.type === "final")?.data).toContain("overload fallback summary");
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    });

    it("도중 provider 오류 재시도는 한 번만 하고, 다음 모델도 실패하면 provider 오류로 끝낸다", async () => {
      const summaryCache = setupSummary("sdk-error-after-start-step-twice");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const overloaded = () => sdkResult([{ type: "start-step" }, { type: "error", error: new Error("This model is currently experiencing high demand.") }]);
      mockStreamText.mockImplementationOnce(overloaded).mockImplementationOnce(overloaded);

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-error-after-start-step-twice"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false, errorCode: "PUBG_AI_PROVIDER_ERROR" });
      expect(summaryCache.upsert).not.toHaveBeenCalled();
    });

    it("응답 도중 error part여도 보낸 글이 없으므로 다음 모델로 한 번 넘기고 앞 모델의 글은 버린다", async () => {
      const summaryCache = setupSummary("sdk-error-after-text");
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const validFinal = JSON.stringify(createValidSummaryFinal({ finalVerdict: "mid stream fallback summary" }));
      mockStreamText
        .mockImplementationOnce(() => sdkResult([
          { type: "start-step" },
          { type: "text-delta", text: "{\"signature\":" },
          { type: "error", error: new Error("This model is currently experiencing high demand.") },
        ]))
        .mockImplementationOnce(() => sdkResult([{ type: "start-step" }, { type: "text-delta", text: validFinal }]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-error-after-text"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(records.find((record) => record.type === "final")?.data).toContain("mid stream fallback summary");
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    });

    it("스트림 iterator가 오류를 던져도 다음 모델로 한 번 넘긴다", async () => {
      setupSummary("sdk-throw-after-start");
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const validFinal = JSON.stringify(createValidSummaryFinal({ finalVerdict: "thrown stream fallback summary" }));
      mockStreamText
        .mockImplementationOnce(() => ({
          stream: (async function* () {
            yield { type: "start-step" };
            throw new Error("stream reset");
          })(),
          usage: Promise.resolve({}),
        }))
        .mockImplementationOnce(() => sdkResult([{ type: "start-step" }, { type: "text-delta", text: validFinal }]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-throw-after-start"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(records.find((record) => record.type === "final")?.data).toContain("thrown stream fallback summary");
    });

    it("출력 한도에서 잘린 응답은 길이와 종료 사유를 실패 기록에 남긴다", async () => {
      setupSummary("sdk-truncated");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      mockStreamText.mockImplementationOnce(() => sdkResult([
        { type: "start-step" },
        { type: "text-delta", text: "{\"signature\":\"잘린" },
        { type: "finish", finishReason: "length", totalUsage: { inputTokens: 100, outputTokens: 25 } },
      ]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-truncated"], nickname: "Player_A", platform: "kakao", force: true }));
      await response.text();

      const failure = mockTrackAiFailure.mock.calls.find(([, type]) => type === "summary")?.[2] as Error | undefined;
      expect(failure?.message).toMatch(/No valid JSON extracted from AI response \(length=\d+, finishReason=length\)/);
      expect(mockTrackAiUsage).not.toHaveBeenCalled();
      expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
      expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ errorCode: "parse", promptTokens: 100, completionTokens: 25, modelName: expect.any(String) });
    });

    it("OTHER로 끊긴 응답은 다음 모델로 한 번 다시 생성하고 두 모델의 사용량을 한 기록에 합친다", async () => {
      const summaryCache = setupSummary("sdk-truncated-other");
      const validFinal = JSON.stringify(createValidSummaryFinal({ finalVerdict: "retried model summary" }));
      mockStreamText
        .mockImplementationOnce(() => sdkResult([
          { type: "start-step" },
          { type: "text-delta", text: "{\"cards\":[" },
          { type: "finish", finishReason: "other", totalUsage: { inputTokens: 100, outputTokens: 5 } },
        ]))
        .mockImplementationOnce(() => sdkResult([
          { type: "start-step" },
          { type: "text-delta", text: validFinal },
          { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 90, outputTokens: 40 } },
        ], { inputTokens: 90, outputTokens: 40 }));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-truncated-other"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      const [first, second] = mockStreamText.mock.calls.map((call) => call[0].model.modelName);
      expect(second).not.toBe(first);
      expect(records.find((record) => record.type === "final")?.data).toContain("retried model summary");
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(mockTrackAiUsage).toHaveBeenCalledWith(
        "user-1", second, 190, 45, "summary",
        expect.objectContaining({ status: "success", errorMessage: `retried_after_truncation: ${first}` }),
      ));
      expect(mockTrackAiFailure).not.toHaveBeenCalled();
    });

    it("다시 생성한 모델도 OTHER로 끊기면 한 번만 재시도하고 실패로 기록한다", async () => {
      const summaryCache = setupSummary("sdk-truncated-twice");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const truncated = () => sdkResult([
        { type: "start-step" },
        { type: "text-delta", text: "{\"cards\":[" },
        { type: "finish", finishReason: "other", totalUsage: { inputTokens: 100, outputTokens: 5 } },
      ]);
      mockStreamText.mockImplementationOnce(truncated).mockImplementationOnce(truncated);

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-truncated-twice"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(mockStreamText).toHaveBeenCalledTimes(2);
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false });
      expect(summaryCache.upsert).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mockTrackAiFailure).toHaveBeenCalledTimes(1));
      const failure = mockTrackAiFailure.mock.calls[0][2] as Error;
      expect(failure.message).toMatch(/finishReason=other, retriedFrom=/);
      expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ promptTokens: 200, completionTokens: 10 });
    });

    it("OTHER 이후 모든 재생성 후보가 실패하면 이전 모델 응답을 성공으로 저장하지 않는다", async () => {
      const summaryCache = setupSummary("sdk-retry-open-failed");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mockStreamText.mockImplementationOnce(() => sdkResult([
        { type: "start-step" },
        { type: "text-delta", text: JSON.stringify(createValidSummaryFinal()) },
        { type: "finish", finishReason: "other", totalUsage: { inputTokens: 100, outputTokens: 5 } },
      ]));
      for (let index = 1; index < GEMINI_MODELS_TO_TRY.length; index += 1) {
        mockStreamText.mockImplementationOnce(() => sdkResult([
          { type: "error", error: new Error("provider unavailable") },
        ]));
      }

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-retry-open-failed"], nickname: "Player_A", platform: "kakao", force: true }));
      const records = parseSummaryNdjson(await response.text());

      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false, errorCode: "PUBG_AI_PROVIDER_ERROR" });
      expect(records.some((record) => record.type === "final")).toBe(false);
      expect(summaryCache.upsert).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mockTrackAiFailure).toHaveBeenCalledTimes(1));
      expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ errorCode: "model", promptTokens: 100, completionTokens: 5 });
    });

    it("route의 Gemini 키와 기존 생성 설정을 AI SDK에 그대로 전달한다", async () => {
      setupSummary("sdk-options");
      const validFinal = JSON.stringify(createValidSummaryFinal());
      mockStreamText.mockImplementationOnce(() => sdkResult([{ type: "start-step" }, { type: "text-delta", text: validFinal }]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-options"], nickname: "Player_A", platform: "kakao", force: true }));
      await response.text();

      expect(mockCreateGoogle).toHaveBeenCalledWith({ apiKey: "test-gemini-key" });
      const options = mockStreamText.mock.calls[0][0];
      expect(options).toMatchObject({ temperature: 0.75, maxOutputTokens: 2500, maxRetries: 0, output: { name: "json" } });
      expect(options.timeout).toBeUndefined();
      expect(options.abortSignal).toBeInstanceOf(AbortSignal);
      expect(options.providerOptions.google.safetySettings).toEqual([
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
      ]);
    });

    it("provider 사용량이 없어도 최종 성공을 한 번 기록한다", async () => {
      setupSummary("sdk-no-usage");
      const validFinal = JSON.stringify(createValidSummaryFinal());
      mockStreamText.mockImplementationOnce(() => sdkResult([{ type: "start-step" }, { type: "text-delta", text: validFinal }]));

      const response = await aiSummaryPOST(createRequest({ matchIds: ["sdk-no-usage"], nickname: "Player_A", platform: "kakao", force: true }));
      await response.text();
      await Promise.resolve();

      expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
      expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", expect.any(String), 0, 0, "summary", expect.objectContaining({ status: "success" }));
    });
  });

  it.each([
    ["AbortError", () => new DOMException("The provider aborted this attempt.", "AbortError")],
    ["TimeoutError", () => {
      const error = new Error("The provider timed out this attempt.");
      error.name = "TimeoutError";
      return error;
    }],
  ])("ai-summary는 provider-owned %s를 다음 모델로 넘겨 성공한다", async (_label, createProviderError) => {
    vi.useFakeTimers();

    try {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{
          match_id: "summary-provider-owned-fallback",
          player_id: "player_a",
          platform: "kakao",
          data: { fullResult: createSummaryMatch("summary-provider-owned-fallback") },
        }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const validFinal = createValidSummaryFinal({ finalVerdict: "provider-owned fallback" });
      let modelCall = 0;
      let firstAttemptSignal: AbortSignal | undefined;
      let secondAttemptSignal: AbortSignal | undefined;
      mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        modelCall += 1;
        if (modelCall === 1) {
          firstAttemptSignal = options?.signal;
          return Promise.reject(createProviderError());
        }

        secondAttemptSignal = options?.signal;
        return Promise.resolve({
          stream: (async function* () {
            yield { text: () => JSON.stringify(validFinal) };
          })(),
          response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
        });
      });

      const response = await aiSummaryPOST(createRequest({
        matchIds: ["summary-provider-owned-fallback"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));
      const records = parseSummaryNdjson(await response.text());

      expect(firstAttemptSignal?.aborted).toBe(false);
      expect(secondAttemptSignal?.aborted).toBe(false);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(200);
      expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
      expect(records.find((record) => record.type === "final")?.data).toContain("provider-owned fallback");
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-summary는 caller abort 뒤 다음 모델을 시작하지 않고 기존 409를 반환한다", async () => {
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "summary-caller-abort",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("summary-caller-abort") },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    let providerSignal: AbortSignal | undefined;
    mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
      providerSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
      });
    });

    const caller = new AbortController();
    const responsePromise = aiSummaryPOST(createAbortableRequest({
      matchIds: ["summary-caller-abort"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }, caller.signal));

    for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
      await Promise.resolve();
    }
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

    caller.abort();
    const response = await responsePromise;

    expect(providerSignal?.aborted).toBe(true);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 최신 유효 10개만 집계하고 그 effective ID set으로 hash를 만든다", async () => {
    mockSummaryGeminiResponse((prompt) => {
      expect(prompt).toContain("최근 유효 10경기");
      expect(prompt).toContain("평균 화력: 100");
    });

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: Array.from({ length: 11 }, (_, index) => ({
        match_id: `match-${index}`,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(`match-${index}`, {
            createdAt: new Date(Date.now() - 2 * 86_400_000 + index * 60_000).toISOString(),
            stats: {
              ...createSummaryMatch().stats,
              damageDealt: index === 0 ? 9999 : 100,
              processedDamageDealt: index === 0 ? 9999 : 100,
            },
            benchmark: {
              score: index === 0 ? 100 : 1,
              breakdown: { combat: 50, tactical: 50, survival: 50 },
            },
          }),
        },
      })),
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: Array.from({ length: 11 }, (_, index) => `match-${index}`),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();
    expect(response.status).toBe(200);
    const upsertPayload = summaryCache.upsert.mock.calls[0]?.[0];
    const effectiveIds = Array.from({ length: 10 }, (_, index) => `match-${10 - index}`);
    const selectionKey = buildMatchSelectionKey(effectiveIds, RECENT_MATCH_SELECTION_VERSION);
    const bestSelectionKey = buildBestMatchSelectionKey(effectiveIds.slice(0, 5).map((id) => ({
      id,
      createdAt: null,
      matchType: null,
      gameMode: null,
      mapName: null,
      sourceIndex: 0,
      value: { benchmark: { score: 1 } },
    })));
    const legacyHash = crypto.createHash("sha256").update(`${AI_SUMMARY_CACHE_VERSION}\n${selectionKey}\n${bestSelectionKey}`).digest("hex");
    expect(upsertPayload.match_ids_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(upsertPayload.match_ids_hash).not.toBe(legacyHash);
  });

  it("ai-summary reference-only changes invalidate lookup/save identity without changing metric inputs", async () => {
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({ data: [{match_id:'reference-match',player_id:'player_a',platform:'kakao',
      data:{fullResult:createSummaryMatch('reference-match',{createdAt:recentMatchDate(1)})}}], error:null });
    const supabase=createSupabaseMock({player_ai_summary_cache:summaryCache,processed_match_telemetry:telemetry,
      global_benchmarks:createQueryChain({data:[],error:null}),benchmark_stats_by_tier_v2:createQueryChain()});
    mockWithAuthGuard.mockResolvedValue({user:{id:'user-1'},supabaseAdmin:supabase});
    const request=()=>createRequest({matchIds:['reference-match'],nickname:'Player_A',platform:'kakao'});
    await (await aiSummaryPOST(request())).text();
    const firstHash=summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(firstHash).toMatch(/^[a-f0-9]{64}$/);
    configureSummaryCacheHitForHash(summaryCache,firstHash);
    await (await aiSummaryPOST(request())).text();
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    roleReferenceState.version=2;
    await (await aiSummaryPOST(request())).text();
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
    const secondHash=summaryCache.upsert.mock.calls[1]?.[0]?.match_ids_hash;
    expect(secondHash).toMatch(/^[a-f0-9]{64}$/);
    expect(secondHash).not.toBe(firstHash);
    configureSummaryCacheHitForHash(summaryCache,secondHash);
    await (await aiSummaryPOST(request())).text();
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
  });

  it("ai-summary 칭호 판정 설명(verdict)은 응답에 포함하되 요약 캐시 hash를 바꾸지 않는다", async () => {
    // 경기 시각이 hash 입력이므로 세 번의 요청에 같은 시각을 쓴다.
    const createdAt = recentMatchDate(1);
    const run = async () => {
      mockSummaryGeminiResponse();
      const summaryCache = createQueryChain();
      const telemetry = createQueryChain({ data: [{ match_id: 'verdict-match', player_id: 'player_a', platform: 'kakao',
        data: { fullResult: createSummaryMatch('verdict-match', { createdAt, initiative_rate: 60, initiativeSampleCount: 4 }) } }], error: null });
      mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({
        player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }), benchmark_stats_by_tier_v2: createQueryChain() }) });
      const records = parseSummaryNdjson(await (await aiSummaryPOST(createRequest({ matchIds: ['verdict-match'], nickname: 'Player_A', platform: 'kakao' }))).text());
      const lookupHash = summaryCache.eq.mock.calls.filter(([column]: [string]) => column === 'match_ids_hash').at(-1)?.[1];
      return { lookupHash, saveHash: summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash, visuals: records.find((record) => record.type === 'visuals')?.data };
    };
    const base = await run();
    expect(base.lookupHash).toMatch(/^[a-f0-9]{64}$/);
    expect(base.saveHash).toBe(base.lookupHash);
    expect(base.visuals.roleInfo.verdict).toMatchObject({ matchCount: 1, totalRoles: 12 });
    expect(['confirmed', 'below_threshold', 'insufficient']).toContain(base.visuals.roleInfo.verdict.kind);
    // 반응 분포 보류 지표는 이제 선봉 복합 판정에만 영향을 준다. 선제 시도 4회는 최소 5회 미만이라 기록 부족으로 센다.
    expect(base.visuals.roleInfo.verdict.unjudged.referencePending).toBe(0);
    expect(base.visuals.roleInfo.verdict.unjudged.notEnoughRecords).toBeGreaterThan(0);

    roleClassifierState.verdictDetail = '설명 문구만 바뀐 경우';
    const detailOnly = await run();
    expect(detailOnly.visuals.roleInfo.verdict.detail).toBe('설명 문구만 바뀐 경우');
    expect(detailOnly.lookupHash).toBe(base.lookupHash);
    expect(detailOnly.saveHash).toBe(base.saveHash);

    // 근거량(evidenceAmount)도 화면 설명이라 hash에 넣지 않는다. legacy prompt에 들어가는 thin만 예외다(다음 테스트).
    roleClassifierState.verdictDetail = null;
    roleClassifierState.evidenceNote = '근거량 문구만 바뀐 경우';
    const evidenceOnly = await run();
    expect(evidenceOnly.visuals.roleInfo.evidenceAmount.note).toBe('근거량 문구만 바뀐 경우');
    expect(evidenceOnly.lookupHash).toBe(base.lookupHash);
    roleClassifierState.evidenceNote = null;

    // verdict 외의 칭호 결과는 계속 hash 입력이다.
    roleClassifierState.verdictDetail = null;
    roleClassifierState.title = '다른 칭호';
    const titleChanged = await run();
    expect(titleChanged.lookupHash).not.toBe(base.lookupHash);
  });

  it("ai-summary legacy prompt는 확정 칭호를 그대로 두고 대표 칭호가 없을 때만 화면과 같은 판정 설명을 쓴다", async () => {
    const promptFor = async (overrides: Record<string, any>) => {
      let prompt = '';
      mockSummaryGeminiResponse((value) => { prompt = value; });
      const telemetry = createQueryChain({ data: [{ match_id: 'legacy-role', player_id: 'player_a', platform: 'kakao',
        data: { fullResult: createSummaryMatch('legacy-role', { createdAt: recentMatchDate(1), ...overrides }) } }], error: null });
      mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({
        player_ai_summary_cache: createQueryChain(), processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }), benchmark_stats_by_tier_v2: createQueryChain() }) });
      const records = parseSummaryNdjson(await (await aiSummaryPOST(createRequest({ matchIds: ['legacy-role'], nickname: 'Player_A', platform: 'kakao', force: true }))).text());
      return { prompt, roleInfo: records.find((record) => record.type === 'visuals')?.data?.roleInfo };
    };
    // 거리별 피해와 초반 피해를 중간 수준으로 낮추면 어느 역할도 칭호 기준에 들지 않는다.
    const pending = await promptFor({
      itemUseStats: { distanceDamage: { short: 150, mid: 150, long: 30 } },
      goldenTimeDamage: { early: 40, mid1: 120, mid2: 120, late: 50 },
      combatPressure: { pressureIndex: 2.4, maxHitDist: 300, utilityStats: { throwCount: 1, hitCount: 0, totalDamage: 0, killCount: 0 } },
    });
    expect(pending.roleInfo.primaryRole).toBe('balanced');
    expect(pending.prompt).toContain(`- 부여된 칭호: 없음 (${pending.roleInfo.verdict.headline})`);
    expect(pending.prompt).toContain(pending.roleInfo.verdict.detail);
    expect(pending.prompt).not.toContain('균형형 전술가');
    expect(pending.prompt).not.toContain('여러 상황을 고르게 경험');

    // 아군 기절 3회 중 복수 처치 1회뿐인 복수자 칭호는 근거 적음과 관측 성향 설명을 함께 넣는다.
    const thin = await promptFor({
      tradeStats: { teammateKnocks: 3, tradeKills: 1, suppCount: 0, revCount: 0, smokeCount: 0, smokeRescues: 0, reactionLatencyMs: 600, tradeLatencyMs: 2000 },
      itemUseStats: { distanceDamage: { short: 150, mid: 150, long: 30 } },
      goldenTimeDamage: { early: 40, mid1: 120, mid2: 120, late: 50 },
      combatPressure: { pressureIndex: 2.4, maxHitDist: 300, utilityStats: { throwCount: 1, hitCount: 0, totalDamage: 0, killCount: 0 } },
    });
    expect(thin.roleInfo.primaryRole).toBe('avenger');
    expect(thin.roleInfo.evidenceAmount).toMatchObject({ strength: 'thin', lines: ['복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인'] });
    expect(thin.prompt).toContain(`- 부여된 칭호: ${thin.roleInfo.title} (근거 적음: 복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인. 관측 성향으로만 설명)`);

    // 기본 fixture는 원거리 피해 비중이 높아 저격 유령 칭호가 확정된다.
    const confirmed = await promptFor({});
    expect(confirmed.roleInfo.evidenceAmount.strength).not.toBe('thin');
    expect(confirmed.roleInfo.verdict.kind).toBe('confirmed');
    expect(confirmed.prompt).toContain(`- 부여된 칭호: ${confirmed.roleInfo.title}\n- 전술 직업군: ${confirmed.roleInfo.roleLabel}\n- 특징 요약: ${confirmed.roleInfo.description}\n`);
  });

  it("ai-summary cache hash는 latest10 ID가 같아도 best5 normalized score가 바뀌면 달라진다", async () => {
    const matchIds = Array.from({ length: 6 }, (_, index) => `score-match-${index}`);
    const baseScores = [100, 90, 80, 70, 60, 10];
    const run = async (scores: number[]) => {
      mockSummaryGeminiResponse();
      const summaryCache = createQueryChain();
      const telemetry = createQueryChain({
        data: matchIds.map((matchId, index) => ({
          match_id: matchId,
          player_id: "player_a",
          platform: "kakao",
          data: {
            fullResult: createSummaryMatch(matchId, {
              createdAt: recentMatchDate(index + 1),
              benchmark: { score: scores[index] },
            }),
          },
        })),
        error: null,
      });
      const globalBenchmarks = createQueryChain({ data: [], error: null });
      const tierBenchmarks = createQueryChain({ data: null, error: null });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: globalBenchmarks,
        benchmark_stats_by_tier_v2: tierBenchmarks,
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const response = await aiSummaryPOST(createRequest({
        matchIds,
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));
      await response.text();
      return summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    };

    const firstHash = await run(baseScores);
    const changedScores = [...baseScores];
    changedScores[1] = 91; // same best5 membership/order, changed normalized score
    const secondHash = await run(changedScores);

    expect(firstHash).toMatch(/^[a-f0-9]{64}$/);
    expect(secondHash).toMatch(/^[a-f0-9]{64}$/);
    expect(secondHash).not.toBe(firstHash);
  });

  it("ai-summary cache hash는 best5 밖인 latest10 6~10위 점수 변경도 감지한다", async () => {
    mockSummaryGeminiResponse();

    const matchIds = Array.from({ length: 10 }, (_, index) => `latest-score-${index}`);
    // Source order is oldest→newest, so latest order is 9→0. The top five
    // scores are IDs 9..5; ID 3 is sixth and remains outside best5 after the
    // mutation below.
    const scores = [6, 7, 8, 9, 10, 11, 60, 70, 80, 90];
    const telemetryRows = matchIds.map((matchId, index) => ({
      match_id: matchId,
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch(matchId, {
          createdAt: recentMatchDate(index + 1),
          benchmark: {
            score: scores[index],
            breakdown: { combat: scores[index], tactical: scores[index], survival: scores[index] },
          },
        }),
      },
    }));
    const telemetry = createQueryChain({ data: telemetryRows, error: null });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const firstResponse = await aiSummaryPOST(createRequest({
      matchIds,
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(firstHash).toMatch(/^[a-f0-9]{64}$/);

    configureSummaryCacheHitForHash(summaryCache, firstHash);
    const sixthMatch = telemetryRows.find((row) => row.match_id === "latest-score-3");
    sixthMatch!.data.fullResult.benchmark.score = 10;

    const secondResponse = await aiSummaryPOST(createRequest({
      matchIds,
      nickname: "Player_A",
      platform: "kakao",
    }));
    await secondResponse.text();

    expect(secondResponse.status).toBe(200);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
    expect(summaryCache.upsert).toHaveBeenCalledTimes(2);
  });

  it("ai-summary benchmark query는 UI family와 분리된 최빈 raw mode 및 isCompetitiveMatch 판정을 사용한다", async () => {
    mockSummaryGeminiResponse();

    const specs = [
      { id: "raw-fpp-1", gameMode: "SQUAD-FPP", mode: "RANKED", score: 90 },
      { id: "raw-fpp-2", gameMode: " squad-fpp ", mode: "ranked-fpp", score: 80 },
      { id: "raw-tpp", gameMode: "squad-tpp", mode: "normal", score: 70 },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            gameMode: spec.gameMode,
            matchType: "official",
            matchInfo: { mode: spec.mode },
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: spec.score, breakdown: { combat: spec.score, tactical: spec.score, survival: spec.score } },
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: specs.map((spec) => spec.id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    expect(response.status).toBe(200);
    // Both squad-fpp rows win the raw-mode frequency vote, while ranked and
    // ranked-fpp aliases make the group benchmark query competitive.
    expect(tierBenchmarks.eq).toHaveBeenCalledWith("game_mode", "squad-fpp");
    expect(tierBenchmarks.eq).toHaveBeenCalledWith("match_type", "competitive");
  });

  it("ai-summary invalid createdAt는 시계와 무관한 hash로 동일 payload cache hit을 유지한다", async () => {
    vi.useFakeTimers();
    try {
      mockSummaryGeminiResponse();
      const telemetry = createQueryChain({
        data: [{
          match_id: "invalid-created-at",
          player_id: "player_a",
          platform: "kakao",
          data: { fullResult: createSummaryMatch("invalid-created-at", { createdAt: "not-a-date" }) },
        }],
        error: null,
      });
      const summaryCache = createQueryChain();
      const tierBenchmarks = createQueryChain({ data: null, error: null });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        benchmark_stats_by_tier_v2: tierBenchmarks,
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      vi.setSystemTime(new Date("2026-08-28T00:00:00.000Z"));
      const firstResponse = await aiSummaryPOST(createRequest({
        matchIds: ["invalid-created-at"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));
      await firstResponse.text();
      const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
      expect(firstHash).toMatch(/^[a-f0-9]{64}$/);

      configureSummaryCacheHitForHash(summaryCache, firstHash);
      vi.setSystemTime(new Date("2026-08-29T00:00:00.000Z"));
      const secondResponse = await aiSummaryPOST(createRequest({
        matchIds: ["invalid-created-at"],
        nickname: "Player_A",
        platform: "kakao",
      }));
      await secondResponse.text();

      expect(secondResponse.status).toBe(200);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Gemini 전체 실패는 fallback final 없이 중립 provider error와 terminal done을 보낸다", async () => {
    mockGenerateContentStream.mockRejectedValue(new Error("Gemini unavailable"));

    const telemetry = createQueryChain({
      data: Array.from({ length: 6 }, (_, index) => ({
        match_id: `fallback-best-${index}`,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(`fallback-best-${index}`, {
            createdAt: recentMatchDate(index + 1),
            benchmark: {
              score: index === 0 ? 1 : 100,
              breakdown: { combat: index === 0 ? 1 : 100, tactical: index === 0 ? 1 : 100, survival: index === 0 ? 1 : 100 },
            },
            duelStats: index === 0
              ? { wins: 0, losses: 10, reversals: 0, reversalAttempts: 0, duelWinRate: 0 }
              : { wins: 10, losses: 0, reversals: 0, reversalAttempts: 0, duelWinRate: 100 },
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: Array.from({ length: 6 }, (_, index) => `fallback-best-${index}`),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.map((record) => record.type)).toEqual(["visuals", "error", "done"]);
    expect(records.find((record) => record.type === "final")).toBeUndefined();
    expect(records[1]).toMatchObject({
      error: expect.any(String),
      errorCode: "PUBG_AI_PROVIDER_ERROR",
      retryable: true,
    });
    expect(records[2]).toMatchObject({
      valid: false,
      errorCode: "PUBG_AI_PROVIDER_ERROR",
      retryable: true,
    });
    expect(records[1].error).not.toContain("Gemini unavailable");
    expect(records[2].error).not.toContain("Gemini unavailable");
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary cache identity는 같은 latest10/best5 ID·점수라도 유효 payload 변경을 놓치지 않는다", async () => {
    mockSummaryGeminiResponse();

    const fullResult = createSummaryMatch("identity-payload", {
      createdAt: recentMatchDate(10),
      mapName: "Baltic_Main",
      benchmark: {
        score: 77,
        breakdown: { combat: 78, tactical: 72, survival: 80 },
        impactScore: 77,
        impactReasons: ["초기 근거"],
      },
    });
    const telemetry = createQueryChain({
      data: [{ match_id: "identity-payload", player_id: "player_a", platform: "kakao", data: { fullResult } }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const firstResponse = await aiSummaryPOST(createRequest({
      matchIds: ["identity-payload"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(firstHash).toMatch(/^[a-f0-9]{64}$/);

    configureSummaryCacheHitForHash(summaryCache, firstHash);
    // Keep the canonical ID, latest10 membership, best5 order, and score fixed;
    // mutate only effective telemetry/benchmark fields consumed by the prompt
    // and visuals.
    fullResult.createdAt = recentMatchDate(1);
    fullResult.mapName = "Desert_Main";
    fullResult.stats.processedDamageDealt = 999;
    fullResult.stats.damageDealt = 999;
    fullResult.benchmark.breakdown.combat = 11;
    (fullResult.benchmark as any).impactScore = 120;
    (fullResult.benchmark as any).impactReasons = ["변경된 근거"];

    const secondResponse = await aiSummaryPOST(createRequest({
      matchIds: ["identity-payload"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    await secondResponse.text();

    // Before the payload-aware digest, the old hash matched and this request
    // returned the cached result without invoking Gemini a second time.
    expect(secondResponse.status).toBe(200);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
    expect(summaryCache.upsert).toHaveBeenCalledTimes(2);
  });

  it("ai-summary는 같은 점수여도 실제 계산 버전이 바뀌면 코칭 캐시를 구분한다", async () => {
    mockSummaryGeminiResponse();
    const full = createSummaryMatch("version-hash", { calculationVersion: 2 });
    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({ data: [{ match_id: full.matchId, player_id: "player_a",
      platform: "kakao", data: { fullResult: full } }], error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    }) });
    const request = () => createRequest({ matchIds: [full.matchId], nickname: "Player_A", platform: "kakao", force: true });
    const first = await aiSummaryPOST(request()); await first.text();
    const oldHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(first.status).toBe(200); expect(oldHash).toMatch(/^[a-f0-9]{64}$/);
    full.calculationVersion = 3;
    const next = await aiSummaryPOST(request()); await next.text();
    expect(next.status).toBe(200);
    expect(summaryCache.upsert.mock.calls[1]?.[0]?.match_ids_hash).not.toBe(oldHash);
  });

  it("ai-summary cache identity는 normalized tier benchmark 변경도 반영한다", async () => {
    mockSummaryGeminiResponse();

    const tierRow: Record<string, any> = {
      game_mode: "squad",
      match_type: "competitive",
      tier: "A+",
      match_count: 5,
      avg_damage: 250,
      avg_damage_count: 5,
      avg_kills: 2.5,
      avg_survival_time: 900,
      avg_duel_win_rate: 50,
      avg_initiative_rate: 35,
      avg_trade_rate: 30,
      avg_revive_rate: 30,
      avg_smoke_rate: 40,
      avg_pressure_index: 2,
      avg_team_wipes: 0.2,
      avg_reversal_rate: 15,
      avg_isolation_index: 2.5,
      avg_min_dist: 15,
      avg_counter_latency_ms: 500,
      avg_trade_latency_ms: 12000,
      avg_solo_kill_rate: 50,
      avg_death_phase: 6,
      filter_version: 8,
      population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
    };
    const telemetry = createQueryChain({
      data: [{
        match_id: "identity-tier-benchmark",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("identity-tier-benchmark") },
      }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: tierRow, error: null });
    tierBenchmarks.maybeSingle.mockImplementation(async () => ({ data: tierRow, error: null }));
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const firstResponse = await aiSummaryPOST(createRequest({
      matchIds: ["identity-tier-benchmark"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    expect(firstHash).toMatch(/^[a-f0-9]{64}$/);

    configureSummaryCacheHitForHash(summaryCache, firstHash);
    // The selected match and its best5 score are unchanged. Only the
    // normalized benchmark value used in the comparison prompt changes.
    tierRow.avg_damage = 900;

    const secondResponse = await aiSummaryPOST(createRequest({
      matchIds: ["identity-tier-benchmark"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    await secondResponse.text();

    // Before moving lookup below benchmark normalization, the old ID-only
    // hash returned the cached result before reading the changed tier row.
    expect(secondResponse.status).toBe(200);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
    expect(summaryCache.upsert).toHaveBeenCalledTimes(2);
    // 요청마다 지원 계산 버전(2~8) 수만큼 비교 표본을 조회한다.
    expect(tierBenchmarks.maybeSingle).toHaveBeenCalledTimes(14);
  });

  it("ai-summary 이전 형식(v1) 캐시 응답은 읽을 때 근거 없는 판단 문구를 정리한다", async () => {
    const telemetry = createQueryChain({
      data: [{ match_id: "legacy-cache", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("legacy-cache") } }],
      error: null,
    });
    const legacyFinal = createValidSummaryFinal({
      finalVerdict: "화력 집중력을 보완해야",
      actionItems: [
        { icon: "target", title: "협공 교전 비중 확대", desc: "협공 교전 비중 확대: 아군과 타이밍을 맞춘 집중 타격을 시도하십시오" },
        { icon: "target", title: "투척 활용", desc: "공격형 투척 시도를 늘려 교전 압박력을 높이십시오." },
      ],
    });
    const summaryCache = createQueryChain({
      data: { ai_result: { visuals: { overallTier: "C" }, final: JSON.stringify(legacyFinal) } },
      error: null,
    });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["legacy-cache"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalRecord = records.find((record) => record.type === "final");
    const final = JSON.parse(finalRecord?.data ?? "{}");

    expect(response.status).toBe(200);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(finalRecord?.data).not.toMatch(/타이밍을 맞춘|공격형 투척 시도를 늘려|집중력을 보완/);
    expect(final.finalVerdict).toBe("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(final.actionItems.map((item: { desc: string }) => item.desc)).toEqual([
      "다음 교전 전에 상대 위치와 빠져나올 경로를 확인해 보세요. 팀 모드라면 팀원이 함께 대응할 수 있는지도 확인하세요.",
      "다음 교전에서 투척을 쓸 수 있었던 상황이 있었는지 확인해 보세요.",
    ]);
  });

  it("ai-summary 이전 형식(v1) 새 응답은 저장 전에 근거 없는 판단 문구를 정리한다", async () => {
    const telemetry = createQueryChain({
      data: [{ match_id: "legacy-fresh", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("legacy-fresh") } }],
      error: null,
    });
    const providerFinal = createValidSummaryFinal({
      finalVerdict: "화력 집중력을 보완해야",
      actionItems: [
        { icon: "target", title: "협공 교전 비중 확대", desc: "협공 교전 비중 확대: 아군과 타이밍을 맞춘 집중 타격을 시도하십시오" },
        { icon: "target", title: "투척 활용", desc: "공격형 투척 시도를 늘려 교전 압박력을 높이십시오." },
      ],
    });
    mockGenerateContentStream.mockImplementation(async () => ({
      stream: (async function* () {
        yield { text: () => JSON.stringify(providerFinal) };
      })(),
      response: Promise.resolve({
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
      }),
    }));
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["legacy-fresh"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalRecord = records.find((record) => record.type === "final");
    const saved = summaryCache.upsert.mock.calls[0]?.[0]?.ai_result?.final;

    expect(finalRecord?.data).not.toMatch(/타이밍을 맞춘|공격형 투척 시도를 늘려|집중력을 보완/);
    expect(saved).toBe(finalRecord?.data);
  });

  it("ai-summary cache hit은 Gemini API 키가 없어도 NDJSON을 반환한다", async () => {
    mockSummaryGeminiResponse();

    const telemetry = createQueryChain({
      data: [{
        match_id: "cache-without-key",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("cache-without-key") },
      }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const firstResponse = await aiSummaryPOST(createRequest({
      matchIds: ["cache-without-key"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    configureSummaryCacheHitForHash(summaryCache, firstHash);

    const previousKey = process.env.GOOGLE_GEMINI_API_KEY;
    delete process.env.GOOGLE_GEMINI_API_KEY;
    try {
      const secondResponse = await aiSummaryPOST(createRequest({
        matchIds: ["cache-without-key"],
        nickname: "Player_A",
        platform: "kakao",
      }));
      const records = parseSummaryNdjson(await secondResponse.text());

      expect(secondResponse.status).toBe(200);
      expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    } finally {
      if (previousKey === undefined) delete process.env.GOOGLE_GEMINI_API_KEY;
      else process.env.GOOGLE_GEMINI_API_KEY = previousKey;
    }
  });

  it("ai-summary는 fresh Gemini의 비대칭 debate stats를 정규화한 JSON만 final/cache에 저장한다", async () => {
    const validFinal = createValidSummaryFinal({ finalVerdict: "텍스트 코칭은 유지합니다." });
    validFinal.debateIssues = validFinal.debateIssues.map((issue: any, index: number) => index === 0
      ? {
        ...issue,
        topic: "1:1 결정력",
        question: "질문",
        kindOpinion: "착한맛",
        spicyOpinion: "매운맛",
        userStats: [{ label: "총 투척 횟수", value: "22회" }],
        benchmarkStats: [{ label: "아군 기절 대비 연막 구출률", value: "11%" }],
      }
      : issue);
    mockSummaryGeminiRawText(JSON.stringify(validFinal));

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-normalize-fresh",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-normalize-fresh") },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-normalize-fresh"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const cachedFinal = JSON.parse(summaryCache.upsert.mock.calls[0]?.[0]?.ai_result?.final || "{}");

    expect(response.status).toBe(200);
    expect(finalData.debateIssues[0].userStats).toEqual([]);
    expect(finalData.debateIssues[0].benchmarkStats).toEqual([]);
    expect(cachedFinal.debateIssues[0].userStats).toEqual([]);
    expect(cachedFinal.debateIssues[0].benchmarkStats).toEqual([]);
  });

  it.each([
    ["비 JSON", () => "not-json"],
    ["카드 2개", () => JSON.stringify(createValidSummaryFinal({ debateIssues: createValidSummaryFinal().debateIssues.slice(0, 2) }))],
    ["카드 4개", () => JSON.stringify(createValidSummaryFinal({ debateIssues: [...createValidSummaryFinal().debateIssues, createValidSummaryFinal().debateIssues[0]] }))],
    ["필수 필드 누락", () => JSON.stringify(createValidSummaryFinal({ signature: undefined }))],
  ])("ai-summary는 %s fresh final을 성공/캐시하지 않는다", async (_caseName, providerText) => {
    mockSummaryGeminiRawText(providerText());

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-invalid-final",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-invalid-final") },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-invalid-final"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false });
    expect(records.some((record) => record.type === "error")).toBe(true);
    expect(records.some((record) => record.type === "final")).toBe(false);
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 jsonrepair로 고칠 수 있는 malformed fresh final도 성공/캐시하지 않는다", async () => {
    mockSummaryGeminiRawText('{"finalVerdict":"repairable",}');

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-repairable-final",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-repairable-final") },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-repairable-final"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false });
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 Gemini가 빈 final을 반환하면 fallback 성공/캐시가 아닌 invalid stream으로 종료한다", async () => {
    mockGenerateContentStream.mockImplementation(async () => ({
      stream: (async function* () {
        yield { text: () => "" };
      })(),
      response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
    }));

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-empty-final",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-empty-final") },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-empty-final"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.find((record) => record.type === "done")).toMatchObject({ valid: false });
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 repairable cache final을 hit으로 반환하지 않고 새 Gemini 결과만 저장한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({
      data: {
        ai_result: {
          visuals: { latestMatchCount: 1, bestMatchCount: 1 },
          final: '{"finalVerdict":"repairable cache",}',
        },
      },
      error: null,
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-repairable-cache",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-repairable-cache") },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-repairable-cache"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
  });

  it.each(["", "   ", JSON.stringify({ finalVerdict: "" })])(
    "ai-summary는 empty cache final(%j)을 cache hit으로 취급하지 않는다",
    async (invalidFinal) => {
      mockSummaryGeminiResponse();

      const summaryCache = createQueryChain({
        data: { ai_result: { visuals: {}, final: invalidFinal } },
        error: null,
      });
      const telemetry = createQueryChain({
        data: [{
          match_id: "match-debate-empty-cache",
          player_id: "player_a",
          platform: "kakao",
          data: { fullResult: createSummaryMatch("match-debate-empty-cache") },
        }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const response = await aiSummaryPOST(createRequest({
        matchIds: ["match-debate-empty-cache"],
        nickname: "Player_A",
        platform: "kakao",
      }));
      const records = parseSummaryNdjson(await response.text());

      expect(response.status).toBe(200);
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
      expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    },
  );

  it("ai-summary는 malformed cache final도 정규화한 뒤에만 cache hit으로 반환한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-debate-normalize-cache",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-debate-normalize-cache") },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const firstResponse = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-normalize-cache"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    const malformedStatFinal = createValidSummaryFinal({ finalVerdict: "cached malformed stats" });
    malformedStatFinal.debateIssues[0] = {
      ...malformedStatFinal.debateIssues[0],
      topic: "1:1 결정력",
      question: "검증된 경기 지표를 바탕으로 분석합니다.",
      userStats: [{ label: "총 투척 횟수", value: "22회" }],
      benchmarkStats: [{ label: "아군 기절 대비 연막 구출률", value: "11%" }],
    };
    configureSummaryCacheHitForHash(summaryCache, firstHash, {
      // Deliberately stale: the route must replay only the cached final, while
      // recomputing visuals from the current canonical match payload.
      visuals: { latestMatchCount: 999, bestMatchCount: 999, marker: "stale" },
      final: JSON.stringify(malformedStatFinal),
    });
    mockGenerateContentStream.mockClear();

    const secondResponse = await aiSummaryPOST(createRequest({
      matchIds: ["match-debate-normalize-cache"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const records = parseSummaryNdjson(await secondResponse.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(secondResponse.status).toBe(200);
    expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
    expect(visuals).toMatchObject({ latestMatchCount: 1, bestMatchCount: 1 });
    expect(visuals).not.toHaveProperty("marker");
    expect(finalData.debateIssues[0].question).toBe("1:1 결정력에 대한 두 코치의 평가는?");
    expect(finalData.debateIssues[0].userStats).toEqual([]);
    expect(finalData.debateIssues[0].benchmarkStats).toEqual([]);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-summary는 latest10을 전체 UI에 보존하고 그 안의 best5만 AI/벤치마크에 사용한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const specs = new Map<number, { damage: number; score: number; impact: number }>([
      [0, { damage: 9999, score: 9999, impact: 9999 }], // 11번째 오래된 고득점 매치: latest10에서 제외
      [1, { damage: 10, score: 1, impact: 1 }],
      [2, { damage: 10, score: 1, impact: 2 }],
      [3, { damage: 10, score: 1, impact: 3 }],
      [4, { damage: 10, score: 1, impact: 4 }],
      [5, { damage: 10, score: 1, impact: 5 }],
      [6, { damage: 100, score: 60, impact: 106 }],
      [7, { damage: 200, score: 70, impact: 107 }],
      [8, { damage: 300, score: 80, impact: 108 }],
      [9, { damage: 400, score: 90, impact: 109 }],
      [10, { damage: 500, score: 100, impact: 110 }],
    ]);
    const telemetry = createQueryChain({
      data: Array.from({ length: 11 }, (_, index) => {
        const spec = specs.get(index)!;
        return {
          match_id: `match-${index}`,
          player_id: "player_a",
          platform: "kakao",
          data: {
            fullResult: createSummaryMatch(`match-${index}`, {
              createdAt: new Date(Date.now() - 2 * 86_400_000 + index * 60_000).toISOString(),
              mapName: index % 2 === 0 ? "Baltic_Main" : "Desert_Main",
              stats: {
                ...createSummaryMatch().stats,
                damageDealt: spec.damage,
                processedDamageDealt: spec.damage,
              },
              benchmark: {
                score: spec.score,
                impactScore: spec.impact,
                breakdown: { combat: spec.score, tactical: spec.score, survival: spec.score },
              },
              tradeStats: {
                ...createSummaryMatch().tradeStats,
                enemyTeamWipes: index,
              },
            }),
          },
        };
      }),
      error: null,
    });
    const summaryCache = createQueryChain();
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: Array.from({ length: 11 }, (_, index) => `match-${index}`),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    // The AI comparison average is best5: (500 + 400 + 300 + 200 + 100) / 5.
    expect(capturedPrompt).toContain("평균 화력: 300");
    expect(capturedPrompt).toContain("상위 5판 분석");
    expect(capturedPrompt).toContain("기반: 상위 5판");
    expect(capturedPrompt).toContain("benchmark.score 내림차순");
    expect(capturedPrompt).toContain("신뢰도: 높음");
    expect(capturedPrompt).toContain("매치 임팩트 110");
    expect(capturedPrompt).toContain("매치 임팩트 108");
    expect(capturedPrompt).not.toContain("매치 임팩트 9999");

    // Mastery/basic visuals remain the full latest10, not best5.
    expect(capturedPrompt).toContain("랭크 매치: 10판");
    expect(visuals.tactical.counts.knocks).toBe(10);
    // index 0 is the excluded 11th-oldest match, so latest10 sums 1..10.
    expect(visuals.tactical.counts.enemyTeamWipes).toBe(55);
    expect(visuals.latestMatchCount).toBe(10);
    expect(visuals.bestMatchCount).toBe(5);
    // The dashboard's potential tier/breakdown stays best5-scoped:
    // (60 + 70 + 80 + 90 + 100) / 5 = 80 (A+).
    expect(visuals.tierBreakdown.total).toBe(80);
    expect(visuals.overallTier).toBe("A+");
    expect(visuals.roleInfo.overallTier).toBe(visuals.overallTier);
    expect(visuals.mapStats.list.map((entry: any) => entry.matchCount)).toEqual([5, 5]);
    expect(visuals.trends).toMatchObject({
      recent: { damage: 300 },
      older: { damage: 10 },
      dmgTrend: 290,
    });

    // The cache identity proves the old high-score 11th match was excluded;
    // therefore every best5 candidate is necessarily a member of latest10.
    const upsertPayload = summaryCache.upsert.mock.calls[0]?.[0];
    const latest10Ids = Array.from({ length: 10 }, (_, index) => `match-${10 - index}`);
    const selectionKey = buildMatchSelectionKey(latest10Ids, RECENT_MATCH_SELECTION_VERSION);
    const bestSelectionKey = buildBestMatchSelectionKey(latest10Ids.slice(0, 5).map((id, index) => ({
      id,
      createdAt: null,
      matchType: null,
      gameMode: null,
      mapName: null,
      sourceIndex: index,
      value: { benchmark: { score: 100 - index * 10 } },
    })));
    const legacyHash = crypto.createHash("sha256").update(`${AI_SUMMARY_CACHE_VERSION}\n${selectionKey}\n${bestSelectionKey}`).digest("hex");
    expect(upsertPayload.match_ids_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(upsertPayload.match_ids_hash).not.toBe(legacyHash);
  });

  it("ai-summary prompt는 persisted benchmark score를 0..100으로 정규화한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "prompt-score-boundary",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("prompt-score-boundary", {
            benchmark: {
              score: 101,
              impactScore: 5,
              breakdown: { combat: 101, tactical: 101, survival: 101 },
            },
          }),
        },
      }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["prompt-score-boundary"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("전술 안정도 100/100");
    expect(capturedPrompt).not.toContain("전술 안정도 101/100");
  });

  it.each([undefined, 3])("ai-summary는 기절 분모가 없어도 처치 지원 분모를 독립적으로 사용한다 (%s)", async (teammateKills) => {
    mockSummaryGeminiResponse();
    const telemetry = createQueryChain({
      data: [{
        match_id: "missing-opportunity-denominator",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("missing-opportunity-denominator", {
            tradeStats: {
              ...createSummaryMatch().tradeStats,
              teammateKnocks: undefined,
              teammateKills,
              suppCount: 2,
              tradeKills: 0,
              smokeRescues: 0,
            },
          }),
        },
      }],
      error: null,
    });
    const tierBenchmarks = createQueryChain({
      data: {
        game_mode: "squad",
        match_type: "competitive",
        tier: "B",
        match_count: 5,
        avg_trade_rate: 55,
        avg_trade_rate_count: 5,
        avg_smoke_rate: 45,
        avg_smoke_rate_count: 5,
      },
      error: null,
    });
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["missing-opportunity-denominator"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const visuals = records.find((record) => record.type === "visuals")?.data;
    const evidence = finalData.debateIssues.flatMap((issue: any) => [
      ...(issue.userStats || []),
      ...(issue.benchmarkStats || []),
    ]);

    expect(response.status).toBe(200);
    expect(visuals.tactical.tradeRate).toBe("측정 불가");
    expect(visuals.tactical.suppRate).toBe(teammateKills === undefined ? "측정 불가" : "67%");
    expect(visuals.tactical.reviveRate).toBe("측정 불가");
    expect(evidence.map((stat: any) => stat.label)).not.toContain("복수 성공률");
    expect(evidence.map((stat: any) => stat.label)).not.toContain("아군 기절 대비 연막 구출률");
  });

  it("ai-summary는 10경기 모두 duel 표본이 없으면 prompt·trend·evidence·visual에서 0%를 만들지 않는다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const telemetry = createQueryChain({
      data: Array.from({ length: 10 }, (_, index) => {
        const id = `no-duel-denominator-${index}`;
        return {
          match_id: id,
          player_id: "player_a",
          platform: "kakao",
          data: {
            fullResult: createSummaryMatch(id, {
              createdAt: recentMatchDate(index + 1),
              duelStats: undefined,
            }),
          },
        };
      }),
      error: null,
    });
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: Array.from({ length: 10 }, (_, index) => `no-duel-denominator-${index}`),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const visuals = records.find((record) => record.type === "visuals")?.data;
    const evidence = finalData.debateIssues.flatMap((issue: any) => [
      ...(issue.userStats || []),
      ...(issue.benchmarkStats || []),
    ]);

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("1:1 교전 승률: 측정 불가");
    expect(capturedPrompt).not.toContain("1:1 교전 승률: 0%");
    expect(visuals.duelStats.winRate).toBe("측정 불가");
    expect(visuals.duelStats.winRate).not.toBe("0%");
    expect(visuals.trends?.recent?.winRate ?? null).toBeNull();
    expect(visuals.trends?.older?.winRate ?? null).toBeNull();
    expect(visuals.trends?.winTrend ?? null).toBeNull();
    expect(evidence.map((stat: any) => stat.label)).not.toContain("1:1 교전 승률");
  });

  it("ai-summary는 enemyTeamWipes 숫자 문자열을 합산해 숫자형 visual로 반환한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const telemetry = createQueryChain({
      data: ["2", "3"].map((enemyTeamWipes, index) => ({
        match_id: `string-team-wipe-${index}`,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(`string-team-wipe-${index}`, {
            createdAt: recentMatchDate(index + 1),
            tradeStats: {
              ...createSummaryMatch().tradeStats,
              enemyTeamWipes,
            },
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["string-team-wipe-0", "string-team-wipe-1"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.tactical.counts.enemyTeamWipes).toBe(5);
    expect(typeof visuals.tactical.counts.enemyTeamWipes).toBe("number");
    expect(capturedPrompt).toContain("적 팀 전멸 기여: 5회");
  });

  it("ai-summary는 비유한 telemetry를 finite한 NDJSON/cache visuals로 정규화한다", async () => {
    mockSummaryGeminiResponse();

    const malformed = createSummaryMatch("malformed-visual-numbers", {
      stats: {
        ...createSummaryMatch().stats,
        kills: Number.NaN,
        processedDamageDealt: Number.POSITIVE_INFINITY,
        damageDealt: Number.NaN,
      },
      tradeStats: {
        ...createSummaryMatch().tradeStats,
        teammateKnocks: Number.NaN,
        coverRateSampleCount: Number.POSITIVE_INFINITY,
        tradeLatencyMs: Number.NaN,
        reactionLatencyMs: Number.POSITIVE_INFINITY,
        enemyTeamWipes: "malformed",
      },
      combatPressure: {
        ...createSummaryMatch().combatPressure,
        pressureIndex: Number.POSITIVE_INFINITY,
        maxHitDistance: Number.NaN,
        utilityStats: {
          ...createSummaryMatch().combatPressure.utilityStats,
          throwCount: Number.NaN,
          hitCount: Number.POSITIVE_INFINITY,
          totalDamage: Number.NaN,
        },
      },
      isolationData: {
        ...createSummaryMatch().isolationData,
        isolationIndex: Number.NaN,
        minDist: Number.POSITIVE_INFINITY,
        heightDiff: "malformed",
        teammateCount: undefined,
      },
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "malformed-visual-numbers",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: malformed },
      }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["malformed-visual-numbers"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;
    const cachedVisuals = summaryCache.upsert.mock.calls[0]?.[0]?.ai_result?.visuals;
    let numberCount = 0;
    const assertFiniteNumbers = (value: unknown): void => {
      if (typeof value === "number") {
        numberCount += 1;
        expect(Number.isFinite(value)).toBe(true);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(assertFiniteNumbers);
        return;
      }
      if (value && typeof value === "object") {
        Object.values(value).forEach(assertFiniteNumbers);
      }
    };

    expect(response.status).toBe(200);
    // visuals가 누락되면 재귀 검사가 아무것도 확인하지 않으므로 존재와 캐시 일치를 먼저 고정한다
    expect(visuals).toEqual(expect.objectContaining({ tactical: expect.any(Object), utility: expect.any(Object) }));
    expect(cachedVisuals).toEqual(visuals);
    assertFiniteNumbers(visuals);
    expect(numberCount).toBeGreaterThan(0);
    // 비유한 원본 값은 0 같은 가짜 수치가 아니라 미측정으로 정규화한다
    expect(visuals.pressureIndex).toBeNull();
    expect(visuals.maxHitDistance).toBe("측정 불가");
    expect(visuals.utility).toMatchObject({ totalThrows: "측정 불가", hits: "측정 불가", damage: "측정 불가" });
    expect(JSON.stringify(records)).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("ai-summary debate evidence는 main mode의 canonical 값만 유지하고 provider 숫자를 덮어쓴다", async () => {
    const providerFinal = createValidSummaryFinal({
      debateIssues: [
        {
          ...createValidSummaryFinal().debateIssues[0],
          question: "상위권과 비교했을 때 화력은 충분한가?",
          userStats: [{ label: "평균 화력", value: "999" }],
          benchmarkStats: [{ label: "상위권 평균 화력", value: "999" }],
        },
        {
          ...createValidSummaryFinal().debateIssues[1],
          question: "듀오 상위권 평균 화력 999 대비 평균 화력 888이 높습니다.",
          kindOpinion: "상위권 평균 화력 999 대비 평균 화력 888이 높습니다.",
          userStats: [{ label: "주도권 성공률", value: "999%" }],
          benchmarkStats: [{ label: "상위권 선제 공격 성공률", value: "999%" }],
        },
        createValidSummaryFinal().debateIssues[2],
      ],
    });
    mockSummaryGeminiRawText(JSON.stringify(providerFinal));

    const mainModeBenchmark = {
      game_mode: "squad",
      match_type: "competitive",
      tier: "A+",
      match_count: 5,
      filter_version: 8,
      population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
      avg_damage: 300,
      avg_damage_count: 5,
      avg_initiative_rate: null,
    };
    const minorityModeBenchmark = {
      game_mode: "duo",
      match_type: "competitive",
      tier: "A+",
      match_count: 5,
      filter_version: 8,
      population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
      avg_damage: null,
      avg_initiative_rate: 77,
    };
    const telemetry = createQueryChain({
      data: [
        { id: "duo-evidence-0", mode: "DUO", index: 0 },
        { id: "duo-evidence-1", mode: "DUO", index: 1 },
        { id: "squad-evidence-0", mode: "SQUAD", index: 2 },
        { id: "squad-evidence-1", mode: "SQUAD", index: 3 },
        { id: "squad-evidence-2", mode: "SQUAD", index: 4 },
      ].map(({ id, mode, index }) => ({
        match_id: id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(id, {
            gameMode: mode,
            createdAt: recentMatchDate(index + 1),
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain();
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    tierBenchmarks.maybeSingle.mockImplementation(async () => {
      const modeCalls = tierBenchmarks.eq.mock.calls.filter(([column]: [string]) => column === "game_mode");
      const mode = modeCalls.at(-1)?.[1];
      return { data: mode === "duo" ? minorityModeBenchmark : mainModeBenchmark, error: null };
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["duo-evidence-0", "duo-evidence-1", "squad-evidence-0", "squad-evidence-1", "squad-evidence-2"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");

    expect(response.status).toBe(200);
    expect(finalData.debateIssues[0]).toMatchObject({
      question: "상위권과 비교했을 때 화력은 충분한가?",
      userStats: [{ label: "평균 화력", value: "320" }],
      benchmarkStats: [{ label: "동일 티어 평균 화력", value: "300" }],
    });
    expect(finalData.debateIssues.every((issue: any) => (
      ["kindOpinion", "spicyOpinion", "reason", "evaluation"]
        .every((field) => typeof issue[field] === "string" && issue[field].trim().length > 0)
    ))).toBe(true);
    expect(finalData.debateIssues[1].topic).toBe("교전 주도권");
    expect(finalData.debateIssues[1].question).toBe("교전 주도권에 대한 두 코치의 평가는?");
    expect(finalData.debateIssues[1].kindOpinion).toBe("검증된 경기 지표를 바탕으로 분석합니다.");
    // Initiative is observed only in the minority DUO benchmark row, so it
    // cannot become evidence for the SQUAD main-mode debate.
    expect(finalData.debateIssues[1].userStats).toEqual([]);
    expect(finalData.debateIssues[1].benchmarkStats).toEqual([]);
  });

  it.each([
    ["기존 솔로 킬 표현", "순수 무력 솔로 킬로 교전을 끝내는 강점이 있습니다.", "1:1 결정력", "동일 티어 평균 1:1 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%"],
    ["영문 solo kill", "solo kill share is high.", "1:1 결정력", "동일 티어 평균 1:1 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%"],
    ["게임당 솔로 킬", "솔로 킬 게임당 2회", "1:1 결정력", "동일 티어 평균 1:1 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%", "검증된 경기 지표를 바탕으로 분석합니다."],
    ["매치당 솔로 킬", "솔로 킬 매치당 2회", "1:1 결정력", "동일 티어 평균 1:1 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%", "검증된 경기 지표를 바탕으로 분석합니다."],
    ["평균 피해량", "교전에서 꾸준히 피해를 주고 있습니다.", "평균 피해량", "동일 티어 평균 피해량", "화력", "평균 화력", "320", "300"],
    ["평균 딜", "교전에서 꾸준히 피해를 주고 있습니다.", "평균 딜", "동일 티어 평균 딜", "화력", "평균 화력", "320", "300"],
    ["전각 콜론", "교전을 끝내는 강점이 있습니다.", "1：1 결정력", "동일 티어 평균 1：1 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%"],
    ["1:1 교전 결정력", "교전을 끝내는 강점이 있습니다.", "1:1 교전 결정력", "동일 티어 평균 1:1 교전 결정력", "1:1 결정력", "1:1 교전 승률", "67%", "61%"],
    ["붙여 쓴 솔로킬", "솔로킬로 교전을 끝내는 강점이 있습니다.", "솔로킬 비중", "동일 티어 솔로킬 비중", "1:1 결정력", "솔로 킬 비중", "50%", "40%"],
  ])("ai-summary fresh/cache는 %s 표현을 보존하고 검증된 지표로 교체한다", async (
    _caseName, kindOpinion, userLabel, benchmarkLabel, topic, canonicalLabel, userValue, benchmarkValue, expectedKindOpinion = kindOpinion,
  ) => {
    const providerFinal = createValidSummaryFinal({
      debateIssues: [
        createValidSummaryFinal().debateIssues[0],
        {
          ...createValidSummaryFinal().debateIssues[0],
          kindOpinion: "solo kill share is high. 스쿼드에서 교전을 마무리하세요.",
        },
        {
          ...createValidSummaryFinal().debateIssues[2],
          topic,
          question: `${topic}에 대한 두 코치의 평가는?`,
          kindOpinion,
          spicyOpinion: "솔로 교전력은 강하지만 팀 연계도 함께 다듬어야 합니다.",
          reason: "듀오에서 관측한 교전 결과입니다.",
          evaluation: "1:1 교전 강점을 유지하며 합류 타이밍을 보완하세요.",
          userStats: [{ label: userLabel, value: userValue.endsWith("%") ? "81%" : "999" }],
          benchmarkStats: [{ label: benchmarkLabel, value: benchmarkValue.endsWith("%") ? "62%" : "888" }],
        },
      ],
    });
    mockSummaryGeminiRawText(JSON.stringify(providerFinal));

    const tierBenchmarks = createQueryChain({
      data: {
        game_mode: "duo",
        match_type: "competitive",
        tier: "A+",
        match_count: 5,
        filter_version: 8,
        population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
        avg_damage: 300,
        avg_damage_count: 5,
        avg_solo_kill_rate: 40,
        avg_solo_kill_rate_count: 5,
        avg_duel_win_rate: 61,
        avg_duel_win_rate_count: 5,
      },
      error: null,
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "duo-solo-kill-wording",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("duo-solo-kill-wording", { gameMode: "duo" }),
        },
      }],
      error: null,
    });
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["duo-solo-kill-wording"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const duelIssue = finalData.debateIssues[2];
    // A protected metric phrase must not hide a real foreign mode in another clause.
    expect(finalData.debateIssues[1]).toMatchObject({
      kindOpinion: "검증된 경기 지표를 바탕으로 분석합니다.",
      spicyOpinion: "검증된 경기 지표를 바탕으로 분석합니다.",
      userStats: [],
      benchmarkStats: [],
    });

    expect(response.status).toBe(200);
    expect(duelIssue).toMatchObject({
      topic,
      question: `${topic}에 대한 두 코치의 평가는?`,
      kindOpinion: expectedKindOpinion,
      spicyOpinion: "솔로 교전력은 강하지만 팀 연계도 함께 다듬어야 합니다.",
      userStats: [{ label: canonicalLabel, value: userValue }],
      benchmarkStats: [{ label: `동일 티어 평균 ${canonicalLabel.replace(/^평균 /, "")}`, value: benchmarkValue }],
    });
    // Unverified per-game counts still lose their numeric claim, while the
    // other opinion and canonical evidence survive mode validation.
    expect(duelIssue.spicyOpinion).not.toBe("검증된 경기 지표를 바탕으로 분석합니다.");
    expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
    const cachePayload = summaryCache.upsert.mock.calls[0]?.[0];
    expect(JSON.parse(cachePayload.ai_result.final).debateIssues[2]).toEqual(duelIssue);

    // Replay provider labels and invented numbers to verify cache sanitization,
    // rather than feeding an already normalized result back to the endpoint.
    configureSummaryCacheHitForHash(summaryCache, cachePayload.match_ids_hash, {
      visuals: { latestMatchCount: 1, bestMatchCount: 1 },
      final: JSON.stringify(providerFinal),
    });
    mockGenerateContentStream.mockClear();
    const cacheResponse = await aiSummaryPOST(createRequest({
      matchIds: ["duo-solo-kill-wording"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const cacheRecords = parseSummaryNdjson(await cacheResponse.text());
    const cacheFinal = JSON.parse(cacheRecords.find((record) => record.type === "final")?.data || "{}");
    expect(cacheResponse.status).toBe(200);
    expect(cacheRecords.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
    expect(cacheFinal.debateIssues[2]).toEqual(duelIssue);
    expect(cacheFinal.debateIssues[1]).toEqual(finalData.debateIssues[1]);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
  });

  it("ai-summary 잠재 티어는 배점이 다른 솔로 경기를 팀 경기와 섞지 않는다", async () => {
    mockSummaryGeminiResponse(() => undefined);
    const specs = [
      { id: "squad-1", mode: "SQUAD", score: 30 },
      { id: "squad-2", mode: "SQUAD", score: 30 },
      { id: "squad-3", mode: "SQUAD-FPP", score: 30 },
      { id: "solo-1", mode: "SOLO", score: 95 },
      { id: "solo-2", mode: "SOLO-FPP", score: 95 },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            gameMode: spec.mode,
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: spec.score, breakdown: { combat: spec.score, tactical: spec.score, survival: spec.score } },
          }),
        },
      })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: specs.map((spec) => spec.id), nickname: "Player_A", platform: "kakao", force: true }));
    const visuals = parseSummaryNdjson(await response.text()).find((record) => record.type === "visuals")?.data;

    // 팀 3판(30점)만 평균한다. 솔로 95점 2판을 섞으면 56점(B+)으로 부풀려진다.
    expect(visuals.tierBreakdown).toEqual({ combat: 30, tactical: 30, survival: 30, total: 30 });
    expect(visuals.overallTier).toBe("C+");
    expect(visuals).toMatchObject({ tierScope: "team", tierMatchCount: 3, bestMatchCount: 5 });
    expect(visuals.roleInfo.overallTier).toBe("C+");
  });

  it("ai-summary 잠재 티어 축은 한 경기라도 누락·비유한이면 측정 불가로 두고 실제 0과 총점은 유지한다", async () => {
    mockSummaryGeminiResponse(() => undefined);
    const specs = [
      { id: "axis-1", mode: "SQUAD", score: 40, breakdown: { combat: 20, tactical: 0, survival: 20 } },
      { id: "axis-2", mode: "SQUAD", score: 30, breakdown: { combat: "10", tactical: 0, survival: null } },
      { id: "axis-3", mode: "SQUAD-FPP", score: 20, breakdown: { combat: 15, tactical: 0, survival: "" } },
      { id: "axis-4", mode: "SOLO", score: 95, breakdown: { combat: 50, tactical: Number.NaN, survival: 35 } },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            gameMode: spec.mode,
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: spec.score, breakdown: spec.breakdown },
          }),
        },
      })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: specs.map((spec) => spec.id), nickname: "Player_A", platform: "kakao", force: true }));
    const visuals = parseSummaryNdjson(await response.text()).find((record) => record.type === "visuals")?.data;

    // 팀 3판만 같은 배점이다. 숫자 문자열은 기존처럼 받고, 실제 0은 0으로 평균하며,
    // null·빈 문자열이 섞인 생존 축은 0으로 바꾸지 않는다. 솔로 경기의 NaN은 팀 축에 섞이지 않는다.
    expect(visuals.tierBreakdown).toEqual({ combat: 15, tactical: 0, survival: null, total: 30 });
    expect(visuals).toMatchObject({ tierScope: "team", tierMatchCount: 3 });
    expect(visuals.overallTier).toBe("C+");
  });

  it("ai-summary mixed-mode 분석은 모드별 상위 표본과 전체 best5 잠재 티어를 분리한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const specs = [
      { id: "squad-1", mode: "SQUAD", damage: 100, score: 30, timeline: [] },
      { id: "squad-2", mode: "SQUAD", damage: 200, score: 30, timeline: [] },
      { id: "squad-3", mode: "SQUAD", damage: 300, score: 30, timeline: [] },
      { id: "duo-1", mode: "DUO", damage: 900, score: 80, timeline: [{ type: "KILL", weapon: "WeapM416_C" }] },
      { id: "duo-2", mode: "DUO", damage: 1_100, score: 90, timeline: [{ type: "KILL", weapon: "WeapM416_C" }] },
      { id: "squad-low-score", mode: "SQUAD", damage: 9_999, score: 10 },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            gameMode: spec.mode,
            createdAt: recentMatchDate(index + 1),
            stats: {
              ...createSummaryMatch().stats,
              damageDealt: spec.damage,
              processedDamageDealt: spec.damage,
            },
            benchmark: {
              score: spec.score,
              breakdown: { combat: spec.score, tactical: spec.score, survival: spec.score },
            },
            timeline: spec.timeline,
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain();
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: specs.map((spec) => spec.id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    const duoStart = capturedPrompt.indexOf("### [DUO 모드 분석]");
    const squadStart = capturedPrompt.indexOf("### [SQUAD 모드 분석]");
    expect(duoStart).toBeGreaterThanOrEqual(0);
    expect(squadStart).toBeGreaterThanOrEqual(0);
    const duoSection = capturedPrompt.slice(duoStart, squadStart);
    const squadSection = capturedPrompt.slice(squadStart);

    expect(duoSection).toContain("상위 5판 중 2판");
    expect(duoSection).toContain("평균 화력: 1000");
    expect(squadSection).toContain("상위 5판 중 3판");
    expect(squadSection).toContain("평균 화력: 200");
    expect(duoSection).not.toContain("평균 화력: 200");
    expect(squadSection).not.toContain("평균 화력: 1000");
    expect(capturedPrompt).not.toContain("최근 트렌드 (최근 5판 vs 이전 5판)");
    expect(visuals.trends).toBeNull();

    // The potential card is one top-five aggregate across both modes:
    // (30 + 30 + 30 + 80 + 90) / 5 = 52 (B+), with all three breakdowns
    // averaged over the same five benchmark payloads.
    expect(visuals.tierBreakdown).toEqual({ combat: 52, tactical: 52, survival: 52, total: 52 });
    expect(visuals.overallTier).toBe("B+");
    expect(visuals).toMatchObject({ tierScope: "team", tierMatchCount: 5 });
    expect(visuals.roleInfo.overallTier).toBe(visuals.overallTier);
    expect(visuals.roleInfo.signatureWeapon).toBe("M416");
    // 칭호는 티어 접두어 없이 역할만 표시하고 근거·배지 목록을 함께 보낸다.
    expect(visuals.roleInfo.title).not.toMatch(/^(전설의|숙련된|성장하는|잠재된) /);
    expect(Array.isArray(visuals.roleInfo.evidence)).toBe(true);
    expect(Array.isArray(visuals.roleInfo.badges)).toBe(true);
    expect(visuals.roleInfo.signatureWeaponStats.kills).toBe(2);
  });

  it("ai-summary는 저장된 사용 무기 목록이 비어 있어도 경기별 교전 무기로 주력 무기 배지를 판정한다", async () => {
    mockSummaryGeminiResponse();
    const ids = ["w-1", "w-2", "w-3", "w-4", "w-5"];
    const telemetry = createQueryChain({
      data: ids.map((id, index) => ({
        match_id: id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(id, {
            gameMode: "SQUAD",
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: 50, breakdown: { combat: 50, tactical: 50, survival: 50 } },
            // 운영 데이터처럼 위치 로그 기반 사용 무기 목록은 비어 있다.
            weaponMatchCount: [],
            weaponStats: { WeapM416_C: { damage: 150 } },
            timeline: [
              { type: "KILL", weapon: "WeapM416_C" },
              ...(index < 2 ? [{ type: "KNOCK", weapon: "WeapAK47_C" }] : []),
            ],
          }),
        },
      })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ids, nickname: "Player_A", platform: "kakao", force: true }));
    const visuals = parseSummaryNdjson(await response.text()).find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.roleInfo.signatureWeapon).toBe("M416");
    // 5경기 모두 M416으로 처치했으므로 사용 일관성은 20%(1/5)가 아니라 100%다.
    expect(visuals.roleInfo.signatureWeaponStats).toMatchObject({ kills: 5, consistency: 100, isReliable: true });
    expect(visuals.roleInfo.badges).toContain("M416 주력");
  });

  it("ai-summary는 공백·대소문자와 ranked alias를 경쟁전으로 판정한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const specs = [
      { id: "trimmed-competitive", gameMode: " squad-fpp ", matchType: "  COMPETITIVE  " },
      // Ranked is a match-type alias; the gameMode must still be one of the
      // six explicit battle-royale modes (never inferred from `ranked-fpp`).
      { id: "ranked-alias", gameMode: " squad-fpp ", matchType: " ranked-fpp " },
      { id: "normal-official", gameMode: " squad-fpp ", matchType: " official " },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            gameMode: spec.gameMode,
            matchType: spec.matchType,
            createdAt: recentMatchDate(index + 1),
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: specs.map((spec) => spec.id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("랭크 매치: 2판");
    expect(visuals.modeDistribution).toMatchObject({ ranked: 2, normal: 1 });
  });

  it("ai-summary는 canonical ID가 같은 누락 fallback을 첫 요청 순서대로 한 번만 조회한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const requestedId = url.searchParams.get("matchId");
      const canonicalId = requestedId?.split(":").pop() || "";
      return Promise.resolve(new Response(
        JSON.stringify(createSummaryMatch(canonicalId)),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["shard:duplicate-match", "duplicate-match", "unique-match"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const requestedIds = fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("matchId"));
    expect(requestedIds).toEqual(["duplicate-match", "unique-match"]);
  });

  it("ai-summary fallback은 느린 25개 누락 ID에서 deadline에 도달하면 in-flight 요청을 취소하고 Gemini를 호출하지 않는다", async () => {
    vi.useFakeTimers();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const requestedIds = Array.from({ length: 25 }, (_, index) => `slow-missing-${index}`);
    const abortedIds: string[] = [];
    const callTimes: number[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const matchId = new URL(String(input)).searchParams.get("matchId") || "";
      callTimes.push(Date.now());
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortedIds.push(matchId);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    let response: Response | undefined;
    const responsePromise = aiSummaryPOST(createRequest({
      matchIds: requestedIds,
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    })).then((result) => {
      response = result;
      return result;
    });

    for (let index = 0; index < 100; index += 1) await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(24_100);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(response?.status).toBe(409);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(8);
    expect(callTimes.every((time) => time <= callTimes[0]! + 24_000)).toBe(true);
    expect(abortedIds).toEqual(expect.arrayContaining(requestedIds.slice(0, 2)));
    expect(abortedIds).toHaveLength(fetchMock.mock.calls.length);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();

    // Keep the pending promise observed so a future implementation cannot
    // turn the abort path into an unhandled rejection.
    await responsePromise;
    const callsAtDeadline = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAtDeadline);
  });

  it("ai-summary는 유효한 canonical 매치가 하나 있어도 부모 abort 뒤 fallback/Gemini/upsert를 진행하지 않는다", async () => {
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{ match_id: "cached-canonical", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("cached-canonical") } }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const requestedIds = ["cached-canonical", "hanging-missing-1", "hanging-missing-2", "hanging-missing-3"];
    const parentController = new AbortController();
    const abortedIds: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const matchId = new URL(String(input)).searchParams.get("matchId") || "";
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortedIds.push(matchId);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = aiSummaryPOST(createAbortableRequest({
      matchIds: requestedIds,
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }, parentController.signal));

    for (let index = 0; index < 100 && fetchMock.mock.calls.length < 2; index += 1) {
      await Promise.resolve();
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);

    parentController.abort();
    const response = await responsePromise;
    await response.text();

    expect(response.status).toBe(409);
    expect(abortedIds).toEqual(expect.arrayContaining(["hanging-missing-1", "hanging-missing-2"]));
    expect(abortedIds).toHaveLength(fetchMock.mock.calls.length);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 처리된 매치 조회 중 route deadline이 지나면 실패를 한 번 기록한다", async () => {
    vi.useFakeTimers();
    try {
      const telemetry = createQueryChain();
      telemetry.limit.mockReturnValue(new Promise(() => undefined));
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ processed_match_telemetry: telemetry }) });
      const pending = aiSummaryPOST(createRequest({ matchIds: ["hung-query"], nickname: "Player_A", platform: "kakao" }));
      await vi.advanceTimersByTimeAsync(50_001);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
      expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "summary", expect.anything(), expect.objectContaining({ errorCode: "PUBG_AI_ROUTE_TIMEOUT" }));
      expect(mockTrackAiUsage).not.toHaveBeenCalled();
      expect(mockStreamText).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("ai-summary는 전체 generation deadline에 도달하면 진행 중인 모델 시도를 중단하고 504를 반환한다", async () => {
    vi.useFakeTimers();

    try {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{ match_id: "hanging-gemini", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("hanging-gemini") } }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      let requestOptions: { signal?: AbortSignal; timeout?: number } | undefined;
      mockGenerateContentStream.mockImplementation((_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        requestOptions = options;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            const error = new Error("[GoogleGenerativeAI Error]: Request aborted when fetching https://generativelanguage.googleapis.com");
            error.name = "Error";
            reject(error);
          }, { once: true });
        });
      });

      const responsePromise = aiSummaryPOST(createRequest({
        matchIds: ["hanging-gemini"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));

      for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
        await Promise.resolve();
      }
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
      expect(requestOptions?.signal).toBeInstanceOf(AbortSignal);
      expect(requestOptions?.timeout).toBeUndefined();
      expect(requestOptions?.signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(8_100);
      await vi.advanceTimersByTimeAsync(40_100);
      const response = await responsePromise;
      const responseText = await response.text();

      expect(requestOptions?.signal?.aborted).toBe(true);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(3);
      expect(summaryCache.upsert).not.toHaveBeenCalled();
      expect(response.status).toBe(504);
      expect(responseText).toContain("PUBG_AI_ROUTE_TIMEOUT");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-summary는 Gemini 스트림이 chunk 없이 멈춰도 생성 deadline에 종료하고 성공 캐시를 쓰지 않는다", async () => {
    vi.useFakeTimers();

    try {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{ match_id: "hanging-stream", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("hanging-stream") } }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      let requestOptions: { signal?: AbortSignal; timeout?: number } | undefined;
      let iterator: any;
      mockGenerateContentStream.mockImplementation(async (_prompt: string, options?: { signal?: AbortSignal; timeout?: number }) => {
        requestOptions = options;
        iterator = {
          next: vi.fn(() => new Promise((resolve) => {
            options?.signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true });
          })),
          return: vi.fn(async () => ({ done: true, value: undefined })),
          [Symbol.asyncIterator]() {
            return this;
          },
        };
        return {
          stream: iterator,
          response: Promise.resolve({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } }),
        };
      });

      const response = await aiSummaryPOST(createRequest({
        matchIds: ["hanging-stream"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));
      const bodyPromise = response.text();

      for (let index = 0; index < 10; index += 1) await Promise.resolve();
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
      expect(iterator.next).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(8_100);
      expect(requestOptions?.timeout).toBeUndefined();
      expect(requestOptions?.signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(9_900);
      const body = await bodyPromise;

      expect(requestOptions?.signal).toBeInstanceOf(AbortSignal);
      expect(requestOptions?.signal?.aborted).toBe(true);
      expect(body).toContain("PUBG_AI_ROUTE_TIMEOUT");
      expect(body).not.toContain('"type":"final"');
      expect(parseSummaryNdjson(body).find((record) => record.type === "done")).toMatchObject({
        error: "AI summary request timed out",
        errorCode: "PUBG_AI_ROUTE_TIMEOUT",
        retryable: true,
      });
      expect(summaryCache.upsert).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { contract: 1, transport: "body", usageState: "ready" },
    { contract: 2, transport: "body", usageState: "ready" },
    { contract: 2, transport: "request", usageState: "ready" },
    { contract: 2, transport: "body", usageState: "late" },
    { contract: 2, transport: "body", usageState: "never" },
    { contract: 2, transport: "body", usageState: "rejected" },
  ])("ai-summary 취소 $contract/$transport/$usageState는 확정 사용량을 한 번 기록한다", async ({ contract, transport, usageState }) => {
    if (usageState === "never") vi.useFakeTimers();
    let resolveUsage!: (value: any) => void;
    let rejectUsage!: (error: Error) => void;
    const usage = new Promise((resolve, reject) => { resolveUsage = resolve; rejectUsage = reject; });
    const usageResult = { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 } };
    if (usageState === "ready") resolveUsage(usageResult);
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{ match_id: "cancelled-summary-stream", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("cancelled-summary-stream") } }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    let requestOptions: { signal?: AbortSignal; timeout?: number } | undefined;
    let resolveNext: ((value: IteratorResult<any>) => void) | undefined;
    const iterator = {
      next: vi.fn(() => new Promise<IteratorResult<any>>((resolve) => {
        resolveNext = resolve;
      })),
      return: vi.fn(async () => ({ done: true, value: undefined })),
      [Symbol.asyncIterator]() {
        return this;
      },
    };
    mockGenerateContentStream.mockImplementation(async (
      _prompt: string,
      options?: { signal?: AbortSignal; timeout?: number },
    ) => {
      requestOptions = options;
      return {
        stream: iterator,
        response: usage,
      };
    });

    const abort = new AbortController();
    const response = await aiSummaryPOST(new Request(createRequest({
      matchIds: ["cancelled-summary-stream"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
      summaryContractVersion: contract,
    }), { signal: abort.signal }));
    const reader = response.body!.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain('"type":"visuals"');
    expect(iterator.next).toHaveBeenCalledTimes(1);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    if (transport === "body") await reader.cancel("component unmounted");
    else abort.abort();
    if (usageState === "late") resolveUsage(usageResult);
    if (usageState === "rejected") rejectUsage(new Error("provider cancelled"));
    for (let index = 0; index < 100 && iterator.return.mock.calls.length < 1; index += 1) {
      await Promise.resolve();
    }
    const signalAbortedImmediately = requestOptions?.signal?.aborted === true;
    resolveNext?.({ done: true, value: undefined });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(requestOptions?.signal).toBeInstanceOf(AbortSignal);
    expect(signalAbortedImmediately).toBe(true);
    expect(iterator.return).toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
    if (usageState === "never") await vi.advanceTimersByTimeAsync(1001);
    await vi.waitFor(() => expect(mockTrackAiUsage).toHaveBeenCalledTimes(1));
    const tokensKnown = usageState === "ready" || usageState === "late";
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", expect.any(String), tokensKnown ? 10 : 0, tokensKnown ? 20 : 0, "summary", expect.objectContaining({ status: "cancelled", errorCode: "cancelled" }));
    // A usage result arriving after the bounded wait cannot create a second row.
    if (usageState === "never") resolveUsage(usageResult);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("AI-SUMMARY-STREAM-ERROR");
  });

  it("ai-summary body 취소는 진행 중인 cache upsert signal도 abort한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    let persistenceSignal: AbortSignal | undefined;
    let resolveSave: ((value: { data: null; error: null }) => void) | undefined;
    const pendingSave = new Promise<{ data: null; error: null }>((resolve) => {
      resolveSave = resolve;
    });
    const persistenceBuilder: any = {
      abortSignal: vi.fn((signal: AbortSignal) => {
        persistenceSignal = signal;
        return persistenceBuilder;
      }),
      then: pendingSave.then.bind(pendingSave),
      catch: pendingSave.catch.bind(pendingSave),
      finally: pendingSave.finally.bind(pendingSave),
    };
    summaryCache.upsert.mockReturnValue(persistenceBuilder);
    const telemetry = createQueryChain({
      data: [{ match_id: "cancelled-summary-save", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("cancelled-summary-save") } }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["cancelled-summary-save"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const reader = response.body!.getReader();
    const visualsChunk = await reader.read();
    expect(new TextDecoder().decode(visualsChunk.value)).toContain('"type":"visuals"');

    for (let index = 0; index < 100 && summaryCache.upsert.mock.calls.length < 1; index += 1) {
      await Promise.resolve();
    }
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    expect(persistenceSignal).toBeInstanceOf(AbortSignal);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await reader.cancel("component unmounted during persistence");
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    const signalAbortedImmediately = persistenceSignal?.aborted === true;
    resolveSave?.({ data: null, error: null });
    for (let index = 0; index < 20; index += 1) await Promise.resolve();

    expect(signalAbortedImmediately).toBe(true);
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mockTrackAiUsage).toHaveBeenCalledTimes(1));
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", expect.any(String), 10, 20, "summary", expect.objectContaining({ status: "cancelled", errorCode: "cancelled" }));
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("AI-SUMMARY-STREAM-ERROR");
  });

  it("ai-summary는 AI SDK usage rejection을 소비하고 요약 응답을 유지한다", async () => {
    mockSummaryGeminiResponse();
    // 테스트 shim은 provider response 실패를 usage={}로 바꾸므로, route가 직접 받는 usage를 rejection으로 대체한다.
    // rejection은 route가 usage에 접근할 때 만들어 미리 unhandled로 판정되지 않게 하고, 스스로 catch하지 않는다.
    const usageRejection = new Error("usage rejected");
    const defaultStreamText = mockStreamText.getMockImplementation()!;
    mockStreamText.mockImplementationOnce((options: any) => {
      const result = defaultStreamText(options);
      let usage: Promise<never> | undefined;
      return {
        stream: result.stream,
        get usage() {
          usage ??= Promise.reject(usageRejection);
          return usage;
        },
      };
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({
        data: [{ match_id: "usage-rejection", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("usage-rejection") } }],
        error: null,
      });
      const supabase = createSupabaseMock({
        player_ai_summary_cache: summaryCache,
        processed_match_telemetry: telemetry,
        global_benchmarks: createQueryChain({ data: [], error: null }),
        benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
      });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const response = await aiSummaryPOST(createRequest({
        matchIds: ["usage-rejection"],
        nickname: "Player_A",
        platform: "kakao",
        force: true,
      }));
      const records = parseSummaryNdjson(await response.text());
      for (let index = 0; index < 10; index += 1) await Promise.resolve();

      expect(response.status).toBe(200);
      expect(records.find((record) => record.type === "done")).toMatchObject({ valid: true });
      expect(errorSpy).not.toHaveBeenCalled();
      expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
      expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", expect.any(String), 0, 0, "summary", expect.objectContaining({ status: "success" }));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("ai-summary persistence는 PostgREST abortSignal을 upsert builder에 전달한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{ match_id: "persistence-signal", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("persistence-signal") } }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["persistence-signal"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    const persistenceBuilder = summaryCache.upsert.mock.results[0]?.value;
    expect(persistenceBuilder?.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("ai-summary의 processed/cache select도 route abortSignal을 PostgREST에 전달한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{ match_id: "select-signal", player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch("select-signal") } }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["select-signal"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    await response.text();

    expect(telemetry.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(summaryCache.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("benchmark exact query abort는 grouped fallback을 시작하지 않는다", async () => {
    const controller = new AbortController();
    const benchmarkChain = createQueryChain({ data: null, error: { message: "aborted" } });
    benchmarkChain.maybeSingle.mockImplementation(async () => {
      controller.abort();
      return { data: null, error: { message: "aborted" } };
    });
    const supabase = createSupabaseMock({ benchmark_stats_by_tier_v2: benchmarkChain });

    const result = await fetchTierBenchmarkStats(supabase, {
      gameMode: "squad",
      matchType: "official",
      tier: "A",
      signal: controller.signal,
    } as any);

    expect(result).toBeNull();
    expect(benchmarkChain.abortSignal).toHaveBeenCalledWith(controller.signal);
    expect(benchmarkChain.in).not.toHaveBeenCalled();
    expect(supabase.from).toHaveBeenCalledTimes(1);
  });

  it("ai-summary는 score-aware hash를 복원할 수 없는 metadata-only 요청에서 stale cache를 반환하지 않는다", async () => {
    const summaryCache = createQueryChain({
      data: {
        ai_result: {
          visuals: { overallTier: "S" },
          final: JSON.stringify({ finalVerdict: "stale" }),
        },
      },
      error: null,
    });
    const supabase = createSupabaseMock({ player_ai_summary_cache: summaryCache });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-without-data"],
      nickname: "Player_A",
      platform: "kakao",
    }));

    expect(response.status).toBe(409);
    expect(summaryCache.select).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["old numeric", RESULT_VERSION - 1],
    ["future numeric", RESULT_VERSION + 1],
    ["missing", undefined],
    ["string", String(RESULT_VERSION)],
    ["NaN", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
  ])("ai-summary는 %s processed fullResult를 stale로 fail-closed한다", async (_label, version) => {
    const staleFullResult = createSummaryMatch("match-stale-summary", {
      ...(version === undefined ? { v: undefined } : { v: version }),
      benchmark: {
        score: 9999,
        impactScore: 9999,
        impactReasons: ["STALE_SUMMARY_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{ match_id: "match-stale-summary", player_id: "player_a", platform: "kakao", data: { fullResult: staleFullResult } }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-stale-summary"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body).toEqual({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 preservation marker가 없는 pre-v73/R2 row를 공식 squad로 재해석하지 않는다", async () => {
    mockSummaryGeminiResponse();
    const legacyRow = {
      match_id: "match-legacy-unmarked",
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch("match-legacy-unmarked", {
          populationEvidenceVersion: undefined,
          benchmark: {
            score: 999,
            impactScore: 999,
            impactReasons: ["LEGACY_V73_CONTAMINATION_MARKER"],
            breakdown: { combat: 99, tactical: 99, survival: 99 },
          },
        }),
      },
    };
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [legacyRow], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-legacy-unmarked"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_CANONICAL_NOT_READY" });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 wrapper의 preservation marker로 unmarked canonical fullResult를 축복하지 않는다", async () => {
    mockSummaryGeminiResponse();
    const legacyFullResult = createSummaryMatch("match-wrapper-only-marker", {
      populationEvidenceVersion: undefined,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-wrapper-only-marker",
        player_id: "player_a",
        platform: "kakao",
        data: {
          populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
          fullResult: legacyFullResult,
        },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-wrapper-only-marker"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_CANONICAL_NOT_READY" });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary fallback requires the preservation marker on canonical fullResult itself", async () => {
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const legacyFullResult = createSummaryMatch("match-fallback-wrapper-only-marker", {
      populationEvidenceVersion: undefined,
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: {
        populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
        fullResult: legacyFullResult,
      },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-fallback-wrapper-only-marker"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_CANONICAL_NOT_READY" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 current V73과 stale V72 혼합 시 current만 10→best5 집계에 포함한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const staleFullResult = createSummaryMatch("match-stale-summary", {
      v: RESULT_VERSION - 1,
      createdAt: recentMatchDate(9),
      benchmark: {
        score: 9999,
        impactScore: 9999,
        impactReasons: ["STALE_SUMMARY_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const currentRows = Array.from({ length: 6 }, (_, index) => ({
      match_id: `match-current-${index}`,
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch(`match-current-${index}`, {
          v: RESULT_VERSION,
    calculationVersion: ANALYSIS_CALCULATION_VERSION,
          createdAt: recentMatchDate(index + 1),
          benchmark: {
            score: 60 + index,
            impactScore: 60 + index,
            impactReasons: [`CURRENT_SUMMARY_MARKER_${index}`],
            breakdown: { combat: 60 + index, tactical: 60 + index, survival: 60 + index },
          },
        }),
      },
    }));
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [
        { match_id: "match-stale-summary", player_id: "player_a", platform: "kakao", data: { fullResult: staleFullResult } },
        ...currentRows,
      ],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn().mockResolvedValue(new Response("missing", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-stale-summary", ...currentRows.map((row) => row.match_id)],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(capturedPrompt).not.toContain("STALE_SUMMARY_MARKER");
    expect(capturedPrompt).not.toContain("9999");
    expect(capturedPrompt).toContain("CURRENT_SUMMARY_MARKER_5");
    expect(visuals.tactical.counts.knocks).toBe(6);
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
  });

  it("ai-summary는 공식 matchType이어도 AI/bot gameMode metadata를 latest10·best5 및 Gemini prompt에서 제외한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const humanMatch = createSummaryMatch("match-human-summary", {
      createdAt: recentMatchDate(3),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 70,
        impactScore: 70,
        impactReasons: ["HUMAN_SUMMARY_MARKER"],
        breakdown: { combat: 70, tactical: 70, survival: 70 },
      },
    });
    const aiMatch = createSummaryMatch("match-ai-summary", {
      createdAt: recentMatchDate(4),
      matchType: "official",
      gameMode: "squad-ai",
      benchmark: {
        score: 999,
        impactScore: 999,
        impactReasons: ["AI_SUMMARY_CONTAMINATION_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [
        { match_id: "match-human-summary", player_id: "player_a", platform: "kakao", data: { fullResult: humanMatch } },
        { match_id: "match-ai-summary", player_id: "player_a", platform: "kakao", data: { fullResult: aiMatch } },
      ],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-human-summary", "match-ai-summary"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.latestMatchCount).toBe(1);
    expect(visuals.bestMatchCount).toBe(1);
    expect(capturedPrompt).toContain("HUMAN_SUMMARY_MARKER");
    expect(capturedPrompt).not.toContain("AI_SUMMARY_CONTAMINATION_MARKER");
  });

  it("ai-summary는 row-level bot/human evidence를 보존해 latest10·best5·Gemini·cache identity에서 제외한다", async () => {
    const capturedPrompts: string[] = [];
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompts.push(prompt);
    });

    const humanMatch = createSummaryMatch("match-row-evidence-human", {
      createdAt: recentMatchDate(3),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 70,
        impactScore: 70,
        impactReasons: ["ROW_EVIDENCE_HUMAN_MARKER"],
        breakdown: { combat: 70, tactical: 70, survival: 70 },
      },
    });
    const botMatch = createSummaryMatch("match-row-evidence-bot", {
      createdAt: recentMatchDate(4),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 999,
        impactScore: 999,
        impactReasons: ["ROW_EVIDENCE_BOT_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const row = (fullResult: any, evidence: Record<string, unknown> = {}) => ({
      match_id: fullResult.matchId,
      player_id: "player_a",
      platform: "kakao",
      data: { fullResult, ...evidence },
    });

    const createSummarySupabase = (rows: any[]) => {
      const summaryCache = createQueryChain({ data: null, error: null });
      const telemetry = createQueryChain({ data: rows, error: null });
      const globalBenchmarks = createQueryChain({ data: [], error: null });
      const tierBenchmarks = createQueryChain({ data: null, error: null });
      return {
        supabase: createSupabaseMock({
          player_ai_summary_cache: summaryCache,
          processed_match_telemetry: telemetry,
          global_benchmarks: globalBenchmarks,
          benchmark_stats_by_tier_v2: tierBenchmarks,
        }),
        summaryCache,
      };
    };

    const mixed = createSummarySupabase([
      row(humanMatch),
      row(botMatch, { isBotMatch: true, isHuman: false }),
    ]);
    mockWithAuthGuard.mockResolvedValueOnce({ user: { id: "user-1" }, supabaseAdmin: mixed.supabase });

    const mixedResponse = await aiSummaryPOST(createRequest({
      matchIds: [humanMatch.matchId, botMatch.matchId],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const mixedRecords = parseSummaryNdjson(await mixedResponse.text());
    const mixedVisuals = mixedRecords.find((record) => record.type === "visuals")?.data;
    const mixedHash = mixed.summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;

    const humanOnly = createSummarySupabase([row(humanMatch)]);
    mockWithAuthGuard.mockResolvedValueOnce({ user: { id: "user-1" }, supabaseAdmin: humanOnly.supabase });

    const humanResponse = await aiSummaryPOST(createRequest({
      matchIds: [humanMatch.matchId],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await humanResponse.text();
    const humanHash = humanOnly.summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;

    expect(mixedResponse.status).toBe(200);
    expect(humanResponse.status).toBe(200);
    expect(mixedVisuals).toMatchObject({ latestMatchCount: 1, bestMatchCount: 1 });
    expect(capturedPrompts).toHaveLength(2);
    expect(capturedPrompts[0]).toContain("ROW_EVIDENCE_HUMAN_MARKER");
    expect(capturedPrompts[0]).not.toContain("ROW_EVIDENCE_BOT_MARKER");
    expect(mixedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(humanHash).toMatch(/^[a-f0-9]{64}$/);
    expect(mixedHash).toBe(humanHash);
  });

  it("ai-summary는 cached row와 fullResult의 custom/event/secondary evidence를 합집합으로 판정한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const humanMatch = createSummaryMatch("match-evidence-human", {
      createdAt: recentMatchDate(3),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 70,
        impactScore: 70,
        impactReasons: ["EVIDENCE_HUMAN_MARKER"],
        breakdown: { combat: 70, tactical: 70, survival: 70 },
      },
    });
    const contaminatedFullResult = createSummaryMatch("match-evidence-contaminated", {
      createdAt: recentMatchDate(4),
      matchType: "official",
      gameMode: "squad-fpp",
      matchInfo: { mode: "ranked" },
      attributes: { isCustomMatch: false, isEventMode: false },
      telemetryFlags: { isCustomGame: false, isEventMode: false },
      telemetry: [],
      benchmark: {
        score: 999,
        impactScore: 999,
        impactReasons: ["EVIDENCE_CONTAMINATION_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [
        { match_id: "match-evidence-human", player_id: "player_a", platform: "kakao", data: { fullResult: humanMatch } },
        {
          match_id: "match-evidence-contaminated",
          player_id: "player_a",
          platform: "kakao",
          data: {
            fullResult: contaminatedFullResult,
            attributes: { isCustomMatch: true, isEventMode: true },
            matchInfo: { mode: "normal" },
            telemetry: [{ _T: "LogMatchStart", isCustomGame: true, isEventMode: true }],
            telemetryFlags: { isCustomGame: true, isEventMode: true },
          },
        },
      ],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-evidence-human", "match-evidence-contaminated"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.latestMatchCount).toBe(1);
    expect(visuals.bestMatchCount).toBe(1);
    expect(capturedPrompt).toContain("EVIDENCE_HUMAN_MARKER");
    expect(capturedPrompt).not.toContain("EVIDENCE_CONTAMINATION_MARKER");
  });

  it("ai-summary preserves custom evidence when telemetry is split across an object and an array", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const human = createSummaryMatch("match-mixed-telemetry-human", {
      createdAt: recentMatchDate(3),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 70,
        impactReasons: ["MIXED_TELEMETRY_HUMAN_MARKER"],
        breakdown: { combat: 70, tactical: 70, survival: 70 },
      },
    });
    const contaminated = createSummaryMatch("match-mixed-telemetry-contaminated", {
      createdAt: recentMatchDate(4),
      matchType: "official",
      gameMode: "squad-fpp",
      benchmark: {
        score: 999,
        impactReasons: ["MIXED_TELEMETRY_CONTAMINATION_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
      telemetry: { LogMatchStart: { isCustomGame: true } },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [
        {
          match_id: human.matchId,
          player_id: "player_a",
          platform: "kakao",
          data: { fullResult: human },
        },
        {
          match_id: contaminated.matchId,
          player_id: "player_a",
          platform: "kakao",
          data: {
            fullResult: contaminated,
            telemetry: [{ _T: "LogMatchEnd" }],
          },
        },
      ],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [human.matchId, contaminated.matchId],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.latestMatchCount).toBe(1);
    expect(capturedPrompt).not.toContain("MIXED_TELEMETRY_CONTAMINATION_MARKER");
  });

  it("ai-summary mixed high-score population excludes TDM/custom/event/unknown rows from latest10, best5, prompt, and benchmark mode", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const row = (matchId: string, overrides: Record<string, any>) => ({
      match_id: matchId,
      player_id: "player_a",
      platform: "kakao",
      data: { fullResult: createSummaryMatch(matchId, overrides) },
    });
    const validOfficial = row("mixed-official", {
      createdAt: recentMatchDate(3),
      gameMode: "squad-fpp",
      matchType: "official",
      benchmark: { score: 90, impactReasons: ["MIXED_VALID_OFFICIAL"], breakdown: { combat: 90, tactical: 90, survival: 90 } },
    });
    const validCompetitive = row("mixed-competitive", {
      createdAt: recentMatchDate(4),
      gameMode: "duo-fpp",
      matchType: "competitive",
      benchmark: { score: 80, impactReasons: ["MIXED_VALID_COMPETITIVE"], breakdown: { combat: 80, tactical: 80, survival: 80 } },
    });
    const tdm = row("mixed-tdm", {
      createdAt: recentMatchDate(5),
      gameMode: "tdm",
      matchType: "official",
      mapName: " Italy_TDM_Main ",
      benchmark: { score: 999, impactReasons: ["MIXED_TDM_CONTAMINATION"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const custom = row("mixed-custom", {
      createdAt: recentMatchDate(6),
      gameMode: "squad-fpp",
      matchType: "official",
      attributes: { isCustomMatch: true },
      benchmark: { score: 998, impactReasons: ["MIXED_CUSTOM_CONTAMINATION"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const event = row("mixed-event", {
      createdAt: recentMatchDate(7),
      gameMode: "squad-fpp",
      matchType: "official",
      telemetryFlags: { isEventMode: true },
      benchmark: { score: 997, impactReasons: ["MIXED_EVENT_CONTAMINATION"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const unknown = row("mixed-unknown", {
      createdAt: recentMatchDate(8),
      gameMode: undefined,
      matchType: "official",
      benchmark: { score: 996, impactReasons: ["MIXED_UNKNOWN_CONTAMINATION"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [validOfficial, validCompetitive, tdm, custom, event, unknown],
      error: null,
    });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [validOfficial.match_id, validCompetitive.match_id, tdm.match_id, custom.match_id, event.match_id, unknown.match_id],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.latestMatchCount).toBe(2);
    expect(visuals.bestMatchCount).toBe(2);
    expect(capturedPrompt).not.toMatch(/MIXED_(TDM|CUSTOM|EVENT|UNKNOWN)_CONTAMINATION/);
    expect(tierBenchmarks.eq).toHaveBeenCalledWith("game_mode", expect.stringMatching(/^(squad-fpp|duo-fpp)$/));
    expect(tierBenchmarks.eq).toHaveBeenCalledWith("match_type", expect.stringMatching(/^(official|competitive)$/));
    const benchmarkModes = tierBenchmarks.eq.mock.calls
      .filter(([column]: [string]) => column === "game_mode")
      .map(([, value]: [string, string]) => value);
    const benchmarkTypes = tierBenchmarks.eq.mock.calls
      .filter(([column]: [string]) => column === "match_type")
      .map(([, value]: [string, string]) => value);
    expect(benchmarkModes.length).toBeGreaterThan(0);
    expect(benchmarkModes.every((value: string) => ["squad-fpp", "duo-fpp"].includes(value))).toBe(true);
    expect(benchmarkTypes.length).toBeGreaterThan(0);
    expect(benchmarkTypes.every((value: string) => ["official", "competitive"].includes(value))).toBe(true);
  });

  it("ai-summary isolation aggregation keeps no-position rows unavailable and preserves measured zero", async () => {
    mockSummaryGeminiResponse();
    const missing = {
      match_id: "isolation-missing",
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch("isolation-missing", {
          createdAt: recentMatchDate(3),
          isolationData: { isCrossfire: false },
        }),
      },
    };
    const measured = {
      match_id: "isolation-measured",
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch("isolation-measured", {
          createdAt: recentMatchDate(4),
          isolationData: {
            isolationIndex: 2,
            combatIsolation: 0,
            deathIsolation: 0,
            minDist: 20,
            heightDiff: 4,
            teammateCount: 2,
            isCrossfire: false,
          },
        }),
      },
    };
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [missing, measured], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [missing.match_id, measured.match_id],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.tactical.isolation).toMatchObject({
      isolationIndex: 2,
      minDist: 20,
      heightDiff: 4,
      teammateCount: 2,
    });
    expect(visuals.tactical.isolation.combatIsolation).toBe(0);
    expect(visuals.tactical.isolation.deathIsolation).toBe(0);
  });

  it("ai-summary isolation visuals remain unavailable when every selected row lacks position samples", async () => {
    mockSummaryGeminiResponse();
    const match = {
      match_id: "isolation-all-missing",
      player_id: "player_a",
      platform: "kakao",
      data: { fullResult: createSummaryMatch("isolation-all-missing", { isolationData: { isCrossfire: false } }) },
    };
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [match], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [match.match_id],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.tactical.isolation).toBeNull();
  });

  it("ai-summary impact visuals keep missing/null samples unavailable instead of manufacturing zeroes", async () => {
    mockSummaryGeminiResponse();
    const rows = [
      {
        match_id: "impact-all-missing-1",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("impact-all-missing-1", { teamImpact: {} }),
        },
      },
      {
        match_id: "impact-all-missing-2",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("impact-all-missing-2", {
            teamImpact: { damageImpact: null, teamDamageShare: null, teamKillShare: null },
          }),
        },
      },
    ];
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: rows, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: rows.map((row) => row.match_id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.teamImpact.damageImpact).toBe("측정 불가");
    expect(visuals.teamImpact).not.toHaveProperty("teamDamageShare");
    expect(visuals.teamImpact).not.toHaveProperty("teamKillShare");
  });

  it("ai-summary impact visuals preserve an explicit numeric zero as observed", async () => {
    mockSummaryGeminiResponse();
    const row = {
      match_id: "impact-explicit-zero",
      player_id: "player_a",
      platform: "kakao",
      data: {
        fullResult: createSummaryMatch("impact-explicit-zero", {
          teamImpact: { damageImpact: 0, teamDamageShare: 0, teamKillShare: 0 },
        }),
      },
    };
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [row], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [row.match_id],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.teamImpact.damageImpact).toBe(0);
    expect(visuals.teamImpact).not.toHaveProperty("teamDamageShare");
    expect(visuals.teamImpact).not.toHaveProperty("teamKillShare");
  });

  it("ai-summary impact visuals average each field over its own observed samples", async () => {
    mockSummaryGeminiResponse();
    const rows = [
      {
        match_id: "impact-mixed-1",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("impact-mixed-1", {
            teamImpact: { damageImpact: 120, teamDamageShare: null, teamKillShare: 20 },
          }),
        },
      },
      {
        match_id: "impact-mixed-2",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("impact-mixed-2", {
            teamImpact: { damageImpact: null, teamDamageShare: 40, teamKillShare: undefined },
          }),
        },
      },
      {
        match_id: "impact-mixed-3",
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch("impact-mixed-3", {
            teamImpact: { damageImpact: 60, teamDamageShare: 80, teamKillShare: null },
          }),
        },
      },
    ];
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: rows, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: rows.map((row) => row.match_id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(visuals.teamImpact.damageImpact).toBe(90);
    expect(visuals.teamImpact).not.toHaveProperty("teamDamageShare");
    expect(visuals.teamImpact).not.toHaveProperty("teamKillShare");
  });

  it.each([false, true])("ai-summary는 일부 경기의 유틸리티 관측 누락을 전체 합계로 표시하지 않는다 (누락 먼저: %s)", async (missingFirst) => {
    mockSummaryGeminiResponse();
    const observed = createSummaryMatch("utility-observed", {
      combatPressure: { utilityStats: { throwCount: 8, lethalThrowCount: 5, hitCount: 2, totalDamage: 90, killCount: 1 } },
    });
    const missing = createSummaryMatch("utility-missing", {
      combatPressure: { utilityStats: {} },
      itemUseStats: {},
      // A frag count without a molotov observation cannot establish a lethal total.
      itemUseSummary: { frags: 2 },
    });
    const matches = missingFirst ? [missing, observed] : [observed, missing];
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain({ data: null, error: null }),
      processed_match_telemetry: createQueryChain({ data: matches.map((match) => ({
        match_id: match.matchId, player_id: "player_a", platform: "kakao", data: { fullResult: match },
      })), error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const response = await aiSummaryPOST(createRequest({
      matchIds: matches.map((match) => match.matchId), nickname: "Player_A", platform: "kakao", force: true,
    }));
    const visuals = parseSummaryNdjson(await response.text()).find((record) => record.type === "visuals")?.data;
    expect(response.status).toBe(200);
    expect(visuals.latestMatchCount).toBe(2);
    expect(visuals.utility).toMatchObject({
      totalThrows: "측정 불가", lethalThrows: "측정 불가", hits: "측정 불가", damage: "측정 불가", kills: "측정 불가",
    });
  });

  it("ai-summary는 결측 전투·운영·유틸리티 telemetry를 0으로 제조하지 않고 prompt와 visual을 측정 불가로 유지한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const match = createSummaryMatch("summary-missing-observations", {
      tradeStats: undefined,
      combatPressure: { pressureIndex: null, utilityStats: {} },
      itemUseStats: {},
      itemUseSummary: {},
      bluezoneWaste: undefined,
      edgePlay: undefined,
      zoneStrategy: {},
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "summary-missing-observations",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: match },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["summary-missing-observations"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("최대 교전 거리: 측정 불가");
    expect(capturedPrompt).toContain("화력 집중(점사): 측정 불가");
    expect(capturedPrompt).toContain("양각 노출 상황: 측정 불가");
    expect(capturedPrompt).toContain("자기장 누적 피해: 측정 불가");
    expect(capturedPrompt).toContain("엣지(Edge) 플레이: 측정 불가");
    expect(capturedPrompt).toContain("진입 지연: 측정 불가");
    expect(capturedPrompt).toContain("총 투척 측정 불가");
    expect(capturedPrompt).not.toContain("최대 교전 거리: 0m");
    expect(capturedPrompt).not.toContain("자기장 누적 피해: 0 HP");
    expect(capturedPrompt).not.toContain("총 투척 0회");
    expect(visuals.bluezoneWaste).toBe("측정 불가");
    expect(visuals.maxHitDistance).toBe("측정 불가");
    expect(visuals.focusFireCount).toBe("측정 불가");
    expect(visuals.crossfireExposureCount).toBe("측정 불가");
    expect(visuals.edgePlay).toBe("측정 불가");
    expect(visuals.fatalDelay).toBe("측정 불가");
    expect(visuals.tactical.smokeRate).toBe("측정 불가");
    expect(visuals.tactical.counts).toMatchObject({ smokes: null, rescueSmokes: null, smokeRescues: null });
    expect(visuals.utility).toMatchObject({
      totalThrows: "측정 불가",
      lethalThrows: "측정 불가",
      hits: "측정 불가",
      damage: "측정 불가",
      kills: "측정 불가",
    });
  });

  it("ai-summary는 전투·운영·유틸리티 telemetry의 명시적 0을 관측값으로 보존한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const match = createSummaryMatch("summary-explicit-zero-observations", {
      combatPressure: { pressureIndex: 0, maxHitDistance: 0, utilityStats: {
        throwCount: 0,
        lethalThrowCount: 0,
        hitCount: 0,
        totalDamage: 0,
        killCount: 0,
      } },
      itemUseStats: { focusFireCount: 0, crossfireExposureCount: 0 },
      itemUseSummary: { smokes: 0, frags: 0, molotovs: 0 },
      bluezoneWaste: 0,
      edgePlay: 0,
      zoneStrategy: { edgePlayCount: 0, fatalDelayCount: 0 },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "summary-explicit-zero-observations",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: match },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["summary-explicit-zero-observations"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("최대 교전 거리: 0m");
    expect(capturedPrompt).toContain("화력 집중(점사): 0회");
    expect(capturedPrompt).toContain("양각 노출 상황: 0회");
    expect(capturedPrompt).toContain("자기장 누적 피해: 0 HP");
    expect(capturedPrompt).toContain("엣지(Edge) 플레이: 0회");
    expect(capturedPrompt).toContain("진입 지연: 0회");
    expect(capturedPrompt).toContain("총 투척 0회");
    expect(visuals.bluezoneWaste).toBe(0);
    expect(visuals.maxHitDistance).toBe(0);
    expect(visuals.focusFireCount).toBe(0);
    expect(visuals.crossfireExposureCount).toBe(0);
    expect(visuals.edgePlay).toBe(0);
    expect(visuals.fatalDelay).toBe(0);
    expect(visuals.utility).toMatchObject({
      totalThrows: 0,
      lethalThrows: 0,
      hits: 0,
      damage: 0,
      kills: 0,
    });
  });

  it("ai-summary는 stale row와 selection에서 제외된 current row만 있으면 409로 fail-closed한다", async () => {
    const staleFullResult = createSummaryMatch("match-stale-filtered", {
      v: RESULT_VERSION - 1,
      benchmark: {
        score: 9999,
        impactReasons: ["STALE_FILTERED_MARKER"],
        breakdown: { combat: 99, tactical: 99, survival: 99 },
      },
    });
    const filteredCurrentFullResult = createSummaryMatch("match-current-event", {
      v: RESULT_VERSION,
    calculationVersion: ANALYSIS_CALCULATION_VERSION,
      gameMode: "event",
      benchmark: {
        score: 88,
        impactReasons: ["CURRENT_EVENT_MARKER"],
        breakdown: { combat: 88, tactical: 88, survival: 88 },
      },
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [
        { match_id: "match-stale-filtered", player_id: "player_a", platform: "kakao", data: { fullResult: staleFullResult } },
        { match_id: "match-current-event", player_id: "player_a", platform: "kakao", data: { fullResult: filteredCurrentFullResult } },
      ],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-stale-filtered", "match-current-event"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 오래된 cached 10개가 있어도 요청 최신 match ID를 fallback으로 hydrate한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const oldRows = Array.from({ length: 10 }, (_, index) => {
      const matchId = `match-old-${index}`;
      return {
        match_id: matchId,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(matchId, {
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: 1, impactScore: 1, impactReasons: [`OLD_MARKER_${index}`], breakdown: { combat: 1, tactical: 1, survival: 1 } },
          }),
        },
      };
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: oldRows, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const newest = createSummaryMatch("match-newest", {
      createdAt: recentMatchDate(3),
      benchmark: { score: 99, impactScore: 99, impactReasons: ["REQUESTED_NEWEST_MARKER"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(newest), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-newest", ...oldRows.map((row) => row.match_id)],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("match-newest");
    expect(capturedPrompt).toContain("REQUESTED_NEWEST_MARKER");
    expect(records.find((record) => record.type === "visuals")?.data.latestMatchCount).toBe(10);
  });

  it("ai-summary 필수 보충 조회는 한 건이 밀려도 빈 슬롯을 채우고 동시 두 건을 넘지 않는다", async () => {
    const supabase = createSupabaseMock({
      processed_match_telemetry: createQueryChain({ data: [], error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const ids = ["slow", "second", "third", "fourth"];
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let active = 0;
    let peak = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      const id = new URL(url).searchParams.get("matchId")!;
      started.push(id);
      peak = Math.max(peak, ++active);
      if (id === "slow") await gate;
      else await Promise.resolve();
      active--;
      return new Response(null, { status: 404 });
    });
    const pending = aiSummaryPOST(createRequest({ matchIds: ids, nickname: "Player_A", platform: "kakao", force: true }));
    try {
      await vi.waitFor(() => expect(started).toEqual(ids));
      expect(peak).toBe(2);
    } finally {
      release();
    }
    await pending;
    expect(active).toBe(0);
  });

  it("ai-summary는 요청 최신 창의 첫 fallback이 AI로 제외되어도 뒤의 missing ID를 계속 hydrate한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const oldRows = Array.from({ length: 10 }, (_, index) => {
      const matchId = `match-hydration-old-${index}`;
      return {
        match_id: matchId,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(matchId, {
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: 1, impactScore: 1, impactReasons: [`OLD_HYDRATION_MARKER_${index}`], breakdown: { combat: 1, tactical: 1, survival: 1 } },
          }),
        },
      };
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: oldRows, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const aiExcluded = createSummaryMatch("match-hydration-ai", {
      createdAt: recentMatchDate(3),
      matchType: "airoyale",
      benchmark: { score: 999, impactScore: 999, impactReasons: ["AI_SHOULD_BE_EXCLUDED"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const requestedLater = createSummaryMatch("match-hydration-later", {
      createdAt: recentMatchDate(4),
      benchmark: { score: 99, impactScore: 99, impactReasons: ["REQUESTED_LATER_MARKER"], breakdown: { combat: 99, tactical: 99, survival: 99 } },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(aiExcluded), {
        status: 200,
        headers: { "content-type": "application/json" },
      }))
      .mockImplementationOnce(async (_input, init?: RequestInit) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (init?.signal?.aborted) return new Response("aborted", { status: 499 });
        return new Response(JSON.stringify(requestedLater), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-hydration-ai", "match-hydration-later", ...oldRows.map((row) => row.match_id)],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capturedPrompt).toContain("REQUESTED_LATER_MARKER");
    expect(records.find((record) => record.type === "visuals")?.data.latestMatchCount).toBe(10);
  });

  it("ai-summary는 embedded match ID가 빠진 processed row를 선택·prompt·Gemini에서 제외한다", async () => {
    mockSummaryGeminiResponse();
    const invalidFullResult = createSummaryMatch("match-missing-embedded");
    delete (invalidFullResult as { matchId?: string }).matchId;
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-missing-embedded",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: invalidFullResult },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-missing-embedded"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["player_id", { match_id: "match-missing-storage-player", platform: "kakao" }],
    ["platform", { match_id: "match-missing-storage-platform", player_id: "player_a" }],
  ])("ai-summary는 storage %s가 빠진 processed row를 합성하지 않고 miss로 처리한다", async (_field, storageRow) => {
    mockSummaryGeminiResponse();
    const matchId = storageRow.match_id as string;
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        ...storageRow,
        data: { fullResult: createSummaryMatch(matchId) },
      }],
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: [matchId],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary processed dependency outage는 metadata-only 400 대신 retryable 503을 반환한다", async () => {
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: null,
      error: { code: "PGRST002", status: 503, message: "schema cache unavailable" },
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-db-outage"],
      nickname: "Player_A",
      platform: "kakao",
    }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "AI summary data store is temporarily unavailable.",
      errorCode: "PUBG_AI_DATABASE_UNAVAILABLE",
      retryable: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-summary benchmark dependency outage는 invented defaults 없이 retryable 503을 반환한다", async () => {
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-benchmark-outage",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-benchmark-outage") },
      }],
      error: null,
    });
    const benchmarkChain = createQueryChain({
      data: null,
      error: { code: "PGRST002", status: 503, message: "schema cache unavailable" },
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: benchmarkChain,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-benchmark-outage"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "AI summary data store is temporarily unavailable.",
      errorCode: "PUBG_AI_DATABASE_UNAVAILABLE",
      retryable: true,
    });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 /api/pubg/match fallback의 stale SWR 응답도 Gemini에 전달하지 않는다", async () => {
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fallbackStale = createSummaryMatch("match-fallback-stale", { v: RESULT_VERSION - 1 });
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(fallbackStale),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-fallback-stale"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "canonical match analysis is not ready",
      errorCode: "PUBG_AI_CANONICAL_NOT_READY",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary tier 점수는 global_benchmarks가 아닌 telemetry benchmark의 0·문자열 값을 동일 분모로 평균한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const specs = [
      { id: "zero-score", score: 0, breakdown: { combat: 0, tactical: 0, survival: 0 } },
      { id: "string-score", score: "20", breakdown: { combat: "20", tactical: "30", survival: "40" } },
    ];
    const telemetry = createQueryChain({
      data: specs.map((spec, index) => ({
        match_id: spec.id,
        player_id: "player_a",
        platform: "kakao",
        data: {
          fullResult: createSummaryMatch(spec.id, {
            createdAt: recentMatchDate(index + 1),
            benchmark: { score: spec.score, breakdown: spec.breakdown },
          }),
        },
      })),
      error: null,
    });
    const summaryCache = createQueryChain();
    const globalBenchmarks = createQueryChain({
      data: specs.map((spec) => ({
        match_id: spec.id,
        score: 99,
        combat_score: 99,
        tactical_score: 99,
        survival_score: 99,
      })),
      error: null,
    });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: specs.map((spec) => spec.id),
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const visuals = records.find((record) => record.type === "visuals")?.data;

    expect(response.status).toBe(200);
    expect(capturedPrompt).toContain("평균 화력: 320");
    expect(visuals.tierBreakdown).toEqual({ combat: 10, tactical: 15, survival: 20, total: 10 });
  });

  it("ai-summary는 processed row ID와 embedded fullResult ID가 다르면 row를 무시한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-requested",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-embedded") },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-requested"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 fallback의 returned ID가 requested canonical ID와 다르면 fallback을 무시한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify(createSummaryMatch("match-other")),
      { status: 200, headers: { "content-type": "application/json" } },
    )));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["shard:match-requested"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary fallback은 Host 헤더가 아니라 서버가 설정한 origin만 사용한다", async () => {
    mockSummaryGeminiResponse();

    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://trusted.bgms.test/base/path/");
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(createSummaryMatch("trusted-origin-match")),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["trusted-origin-match"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }, { host: "evil.example:8443" }));

    expect(response.status).toBe(200);
    const nestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(nestedUrl.origin).toBe("https://trusted.bgms.test");
    expect(nestedUrl.pathname).toBe("/api/pubg/match");
  });

  it("ai-summary fallback은 Vercel preview에서 현재 배포 주소와 automation bypass를 사용한다", async () => {
    mockSummaryGeminiResponse();

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_URL", "pubg-map-preview-123.vercel.app");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "test-bypass-secret");
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://bgms.kr");
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(createSummaryMatch("preview-origin-match")),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["preview-origin-match"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }, { host: "evil.example:8443" }));

    expect(response.status).toBe(200);
    const [nestedRequest, nestedOptions] = fetchMock.mock.calls[0] ?? [];
    const nestedUrl = new URL(String(nestedRequest));
    expect(nestedUrl.origin).toBe("https://pubg-map-preview-123.vercel.app");
    expect(nestedUrl.pathname).toBe("/api/pubg/match");
    expect(new Headers(nestedOptions?.headers).get("x-vercel-protection-bypass"))
      .toBe("test-bypass-secret");
  });

  it("ai-summary fallback은 신뢰할 수 없는 VERCEL_URL을 무시하고 bypass 비밀값을 보내지 않는다", async () => {
    mockSummaryGeminiResponse();

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_URL", "evil.example");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "test-bypass-secret");
    vi.stubEnv("APP_URL", "https://trusted.bgms.test/base/path/");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://bgms.kr");
    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(createSummaryMatch("untrusted-origin-match")),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["untrusted-origin-match"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(200);
    const [nestedRequest, nestedOptions] = fetchMock.mock.calls[0] ?? [];
    const nestedUrl = new URL(String(nestedRequest));
    expect(nestedUrl.origin).toBe("https://trusted.bgms.test");
    expect(new Headers(nestedOptions?.headers).has("x-vercel-protection-bypass")).toBe(false);
  });

  it("ai-summary는 fallback 응답에 canonical match ID가 없으면 무시한다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fallbackWithoutId: Record<string, any> = createSummaryMatch("missing-id-fallback");
    delete fallbackWithoutId.matchId;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify(fallbackWithoutId),
      { status: 200, headers: { "content-type": "application/json" } },
    )));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["missing-id-fallback"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary는 stats가 비어 있는 fallback을 full result로 간주하지 않는다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain({ data: null, error: null });
    const telemetry = createQueryChain({ data: [], error: null });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({
        matchId: "match-empty-stats",
        player_id: "player_a",
        platform: "kakao",
        stats: {},
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )));

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-empty-stats"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(409);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary의 force는 누락 매치 하위 요청에 재분석 권한으로 전파하지 않는다", async () => {
    mockSummaryGeminiResponse();

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({ data: [], error: null });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(createSummaryMatch("match-missing")),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-missing"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const nestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(nestedUrl.pathname).toBe("/api/pubg/match");
    expect(nestedUrl.searchParams.get("force")).toBeNull();
  });

  it("ai-summary는 캐시된 최종 리포트의 과한 팀 비난 표현을 순화해서 반환한다", async () => {
    const cachedFinal = JSON.stringify(createValidSummaryFinal({
      signature: "테스트",
      signatureSub: "검증",
      finalVerdict: "혼자 다 해먹는 화력이고 팀 지원 지표가 바닥입니다.",
    }));
    const summaryCache = createQueryChain({
      data: {
        ai_result: {
          visuals: { ok: true },
          final: cachedFinal,
        },
      },
      error: null,
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-cached",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-cached") },
      }],
      error: null,
    });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-cached"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const text = await response.text();

    expect(text).toContain("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(text).not.toContain("팀 지원 지표 보완이 필요");
    expect(text).not.toContain("혼자 다 해먹");
    expect(text).not.toContain("팀 지원 지표가 바닥");
  });

  it("ai-summary는 신규 Gemini 최종 리포트도 순화한 뒤 캐시에 저장한다", async () => {
    mockSummaryGeminiRawText(JSON.stringify(createValidSummaryFinal({
      signature: "테스트",
      signatureSub: "검증",
      finalVerdict: "혼자 다 해먹는 화력이고 팀 지원 지표가 바닥입니다.",
    })));

    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-sanitize-summary",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-sanitize-summary") },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-sanitize-summary"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const text = await response.text();
    const upsertPayload = summaryCache.upsert.mock.calls[0]?.[0];

    expect(text).toContain("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(text).not.toContain("팀 지원 지표 보완이 필요");
    expect(text).not.toContain("혼자 다 해먹");
    expect(text).not.toContain("팀 지원 지표가 바닥");
    expect(upsertPayload.ai_result.final).toContain("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(upsertPayload.ai_result.final).not.toContain("혼자 다 해먹");
  });

  it("ai-summary는 성공한 긴 백업을 느린 백업으로 단정하지 않도록 프롬프트에 결과 맥락을 포함한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const summaryCache = createQueryChain();
    const winningRecoveryMatch = createSummaryMatch("match-win", {
      player_id: "kangheesung_",
      stats: {
        name: "KangHeeSung_",
        kills: 4,
        assists: 1,
        DBNOs: 3,
        damageDealt: 520,
        processedDamageDealt: 520,
        winPlace: 1,
        timeSurvived: 1800,
      },
      tradeStats: {
        teammateKnocks: 1,
        tradeKills: 2,
        suppCount: 1,
        revCount: 1,
        smokeCount: 0,
        smokeRescues: 0,
        reactionLatencyMs: 600,
        tradeLatencyMs: 22000,
        enemyTeamWipes: 1,
      },
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-win",
        player_id: "kangheesung_",
        platform: "kakao",
        data: { fullResult: winningRecoveryMatch },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-win"],
      nickname: "KangHeeSung_",
      platform: "kakao",
      force: true,
    }));
    const text = await response.text();

    expect(text).toContain("\"type\":\"done\"");
    // Assert only after the route has returned. Assertions thrown from the
    // model callback are otherwise swallowed by the route's model fallback.
    expect(capturedPrompt).toContain("22.00s");
    expect(capturedPrompt).toContain("느린 백업이라고 단정하지 말 것");
    expect(capturedPrompt).not.toContain("복구 시간을 줄이는");
    expect(capturedPrompt).toContain("적 제압 2회/전멸 기여 1회와 소생 1회");
    expect(mockGenerateContentStream).toHaveBeenCalled();
  });

  it("ai-summary는 3초 대응 실패 패널티를 실측 반응 시간 평균에서 분리한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const tradeStats = { teammateKnocks: 0, tradeKills: 0, suppCount: 0, revCount: 0, smokeCount: 0, smokeRescues: 0, tradeLatencyMs: null };
    const player = { player_id: "kangheesung_", stats: { name: "KangHeeSung_", kills: 1, damageDealt: 200, processedDamageDealt: 200, winPlace: 5, timeSurvived: 1200 } };
    const measured = createSummaryMatch("match-react", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 90 }, duelStats: { reversalAttempts: 2, firstReplyWithin3sCount: 2, firstReplyLatencySumMs: 1200, firstReplyEvidence:{version:1,eligibleCount:2,alreadyFiringCount:0,unknownCount:0,within3sCount:2,latencySumMs:1200,noReplyCount:0} } });
    const penalty = createSummaryMatch("match-penalty", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 3000 }, duelStats:{firstReplyEvidence:{version:1,eligibleCount:1,alreadyFiringCount:0,unknownCount:0,within3sCount:0,latencySumMs:0,noReplyCount:1}} });
    const telemetry = createQueryChain({
      data: [measured, penalty].map((fullResult) => ({ match_id: fullResult.matchId, player_id: "kangheesung_", platform: "kakao", data: { fullResult } })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ["match-react", "match-penalty"], nickname: "KangHeeSung_", platform: "kakao", force: true }));
    expect(await response.text()).toContain("\"type\":\"done\"");
    expect(capturedPrompt).toContain("0.60s");
    expect(capturedPrompt).toContain("1/2경기");
    expect(capturedPrompt).not.toContain("1.55s");
    expect(capturedPrompt).not.toContain("0.09s");
  });

  it("ai-summary는 비교 view와 같은 player-match 가중치로 평균을 낸다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const tradeStats = { teammateKnocks: 0, tradeKills: 0, suppCount: 0, revCount: 0, smokeCount: 0, smokeRescues: 0, tradeLatencyMs: null };
    const player = { player_id: "kangheesung_", stats: { name: "KangHeeSung_", kills: 1, damageDealt: 200, processedDamageDealt: 200, winPlace: 5, timeSurvived: 1200 } };
    const measured = createSummaryMatch("match-react", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 90 }, duelStats: { reversalAttempts: 2, firstReplyWithin3sCount: 2, firstReplyLatencySumMs: 1200, firstReplyEvidence:{version:1,eligibleCount:2,alreadyFiringCount:0,unknownCount:0,within3sCount:2,latencySumMs:1200,noReplyCount:0} } });
    const penalty = createSummaryMatch("match-penalty", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 3000 }, duelStats:{firstReplyEvidence:{version:1,eligibleCount:1,alreadyFiringCount:0,unknownCount:0,within3sCount:1,latencySumMs:1600,noReplyCount:0}} });
    const telemetry = createQueryChain({
      data: [measured, penalty].map((fullResult) => ({ match_id: fullResult.matchId, player_id: "kangheesung_", platform: "kakao", data: { fullResult } })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ["match-react", "match-penalty"], nickname: "KangHeeSung_", platform: "kakao", force: true }));
    expect(await response.text()).toContain("\"type\":\"done\"");
    expect(capturedPrompt).toContain("1.10s");
    expect(capturedPrompt).toContain("0/2경기");
    expect(capturedPrompt).not.toContain("1.55s");
    expect(capturedPrompt).not.toContain("0.09s");
  });

  it("ai-summary는 연사 중 교전을 시간·실패 분모에서 제외한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });
    const tradeStats = { teammateKnocks: 0, tradeKills: 0, suppCount: 0, revCount: 0, smokeCount: 0, smokeRescues: 0, tradeLatencyMs: null };
    const player = { player_id: "kangheesung_", stats: { name: "KangHeeSung_", kills: 1, damageDealt: 200, processedDamageDealt: 200, winPlace: 5, timeSurvived: 1200 } };
    const measured = createSummaryMatch("match-react", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 3 }, duelStats: { reversalAttempts: 1, firstReplyWithin3sCount: 1, firstReplyLatencySumMs: 3, firstReplyEvidence:{version:1,eligibleCount:0,alreadyFiringCount:1,unknownCount:0,within3sCount:0,latencySumMs:0,noReplyCount:0} } });
    const penalty = createSummaryMatch("match-penalty", { ...player, tradeStats: { ...tradeStats, reactionLatencyMs: 3000 }, duelStats:{firstReplyEvidence:{version:1,eligibleCount:1,alreadyFiringCount:0,unknownCount:0,within3sCount:0,latencySumMs:0,noReplyCount:1}} });
    const telemetry = createQueryChain({
      data: [measured, penalty].map((fullResult) => ({ match_id: fullResult.matchId, player_id: "kangheesung_", platform: "kakao", data: { fullResult } })),
      error: null,
    });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: telemetry,
      global_benchmarks: createQueryChain({ data: [], error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ["match-react", "match-penalty"], nickname: "KangHeeSung_", platform: "kakao", force: true }));
    const text = await response.text();
    expect(text).toContain("\"type\":\"done\"");
    const visuals = text.split("\n").filter(Boolean).map(line=>JSON.parse(line)).find(line=>line.type==="visuals")?.data;
    expect(visuals).toMatchObject({reactionLatency:"측정 불가",reactionTier:"측정 불가"});
    expect(visuals.roleInfo.evidence.join(" ")).not.toMatch(/반응|반격/);
    expect(capturedPrompt).toContain("반격 소요 시간: 측정 불가");
    expect(capturedPrompt).toContain("1/1경기");
    expect(capturedPrompt).not.toContain("0.00s");
    expect(capturedPrompt).not.toContain("1.55s");
    expect(capturedPrompt).not.toContain("0.09s");
  });

  it("ai-summary는 피해형 투척 수를 연막 포함 총 투척 수와 분리해 프롬프트에 전달한다", async () => {
    let capturedPrompt = "";
    mockSummaryGeminiResponse((prompt) => {
      capturedPrompt = prompt;
    });

    const summaryCache = createQueryChain();
    const utilityMatch = createSummaryMatch("match-utility", {
      player_id: "kangheesung_",
      platform: "kakao",
      stats: {
        name: "KangHeeSung_",
        kills: 2,
        assists: 1,
        DBNOs: 1,
        damageDealt: 320,
        processedDamageDealt: 320,
        winPlace: 4,
        timeSurvived: 1200,
      },
      combatPressure: {
        pressureIndex: 2.4,
        utilityStats: {
          throwCount: 12,
          lethalThrowCount: 3,
          hitCount: 1,
          totalDamage: 90,
          killCount: 0,
        },
      },
      itemUseSummary: { frags: 2, molotovs: 1, smokes: 9 },
      itemUseStats: { distanceDamage: { short: 100, mid: 150, long: 70 } },
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-utility",
        player_id: "kangheesung_",
        platform: "kakao",
        data: { fullResult: utilityMatch },
      }],
      error: null,
    });
    const globalBenchmarks = createQueryChain({ data: [], error: null });
    const tierBenchmarks = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      global_benchmarks: globalBenchmarks,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-utility"],
      nickname: "KangHeeSung_",
      platform: "kakao",
      force: true,
    }));
    const text = await response.text();

    expect(text).toContain("\"type\":\"done\"");
    expect(capturedPrompt).toContain("총 투척 12회 (연막 9회, 피해형 3회, 피해 적중 1회)");
    expect(mockGenerateContentStream).toHaveBeenCalled();
  });

  it("ai-summary는 충분한 표본에서도 NULL benchmark metric을 기본값으로 바꾸지 않고 비교 증거를 숨긴다", async () => {
    let capturedPrompt = "";
    const forbiddenComparisonFinal = createValidSummaryFinal({
      signature: "상위권 평균 화력 250 전술가",
      signatureSub: "엘리트 벤치마크 평균 화력 250 대비 강점",
      finalVerdict: "상위권 평균 화력 250보다 낮아 벤치마크 보완이 필요합니다.",
      debateIssues: createValidSummaryFinal().debateIssues.map((issue: any) => ({
        ...issue,
        question: "상위권 평균 화력 250과 비교해 충분한가?",
        spicyOpinion: "엘리트 벤치마크 평균 화력 250보다 낮습니다.",
        kindOpinion: "벤치마크 평균 화력 250 대비 가능성이 있습니다.",
        reason: "상위권 평균 화력 250 대비 차이",
        evaluation: "엘리트 벤치마크 평균 화력 250 평가",
      })),
      actionItems: [{ icon: "target", title: "벤치마크 평균 화력 250 개선", desc: "상위권 평균 화력 250을 따라가세요." }],
    });
    mockSummaryGeminiRawText(JSON.stringify(forbiddenComparisonFinal), (prompt) => {
      capturedPrompt = prompt;
    });

    // 신뢰 marker와 조회 tier·계산 버전을 partial-NULL 대조군과 맞춰 NULL 지표 처리 경로까지 도달하게 한다
    const tierBenchmarks = createQueryChain({
      data: {
        game_mode: "squad",
        match_type: "competitive",
        tier: "A+",
        match_count: 5,
        filter_version: 8,
        population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
        avg_damage: null,
        avg_duel_win_rate: null,
        avg_initiative_rate: null,
        avg_counter_latency_ms: null,
        avg_trade_latency_ms: null,
      },
      error: null,
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-null-benchmark-metric",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-null-benchmark-metric") },
      }],
      error: null,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-null-benchmark-metric"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const focusStart = capturedPrompt.indexOf("### [분석 집중 영역 (Debate Issues)]");
    const focusSection = focusStart >= 0 ? capturedPrompt.slice(focusStart, focusStart + 240) : "";

    expect(response.status).toBe(200);
    expect(capturedPrompt).not.toContain("엘리트");
    expect(capturedPrompt).not.toContain("상위권");
    expect(capturedPrompt).not.toContain("동일 조건·동일 티어 BGMS 분석 표본 평균: 250");
    expect(capturedPrompt).not.toContain("Benchmark: 50");
    expect(focusSection).toContain("유틸리티 활용");
    expect(focusSection).toContain("포지셔닝");
    expect(focusSection).toContain("생존 운영");
    expect(focusSection).not.toContain("화력");
    expect(focusSection).not.toContain("교전 주도권");
    expect(focusSection).not.toContain("12");
    const proseFields = [
      finalData.signature,
      finalData.signatureSub,
      finalData.finalVerdict,
      ...finalData.debateIssues.flatMap((issue: any) => [
        issue.topic,
        issue.question,
        issue.spicyOpinion,
        issue.kindOpinion,
        issue.reason,
        issue.evaluation,
      ]),
      ...finalData.actionItems.flatMap((item: any) => [item.title, item.desc]),
    ].join(" ");
    expect(proseFields).not.toMatch(/상위권|엘리트|벤치마크|benchmark/i);
    expect(proseFields).not.toContain("250");
    expect(finalData.debateIssues.every((issue: any) => issue.benchmarkStats.length === 0)).toBe(true);
  });

  it("ai-summary partial NULL benchmark rows preserve observed damage while stripping unsupported duel prose and evidence", async () => {
    const providerFinal = createValidSummaryFinal({
      signature: "상위권 평균 화력 999 전술가",
      signatureSub: "상위권 평균 화력 999 대비 강점",
      finalVerdict: "상위권 평균 50%의 1:1 승률은 참고할 수 없고, 상위권 평균 화력 999 대비 화력은 좋습니다.",
      debateIssues: [
        {
          ...createValidSummaryFinal().debateIssues[0],
          topic: "화력",
          userStats: [{ label: "평균 화력", value: "999" }],
          benchmarkStats: [{ label: "상위권 평균 화력", value: "999" }],
        },
        {
          ...createValidSummaryFinal().debateIssues[1],
          topic: "1:1 결정력",
          question: "1:1 승률이 상위권 평균 50%보다 높은가?",
          spicyOpinion: "상위권 평균 50%의 1:1 승률과 비교하면 부족합니다.",
          kindOpinion: "상위권 평균 50%의 1:1 승률보다 안정적입니다.",
          reason: "상위권 평균 50%의 1:1 승률 대비 차이",
          evaluation: "상위권 평균 50%의 1:1 승률 평가",
          userStats: [{ label: "1:1 교전 승률", value: "79%" }],
          benchmarkStats: [{ label: "상위권 1:1 승률", value: "50%" }],
        },
        createValidSummaryFinal().debateIssues[2],
      ],
      actionItems: [{ icon: "target", title: "1:1 승률 50% 개선", desc: "상위권 평균 50%를 기준으로 보완하세요." }],
    });
    mockSummaryGeminiRawText(JSON.stringify(providerFinal));

    const tierBenchmarks = createQueryChain({
      data: {
        game_mode: "squad",
        match_type: "competitive",
        tier: "A+",
        match_count: 5,
        filter_version: 8,
        population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION,
        avg_damage: 300,
        avg_damage_count: 5,
        avg_duel_win_rate: null,
        avg_initiative_rate: null,
        avg_counter_latency_ms: null,
        avg_trade_latency_ms: null,
      },
      error: null,
    });
    const telemetry = createQueryChain({
      data: [{
        match_id: "match-partial-null-benchmark",
        player_id: "player_a",
        platform: "kakao",
        data: { fullResult: createSummaryMatch("match-partial-null-benchmark") },
      }],
      error: null,
    });
    const summaryCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: telemetry,
      benchmark_stats_by_tier_v2: tierBenchmarks,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["match-partial-null-benchmark"],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    const records = parseSummaryNdjson(await response.text());
    const finalData = JSON.parse(records.find((record) => record.type === "final")?.data || "{}");
    const cachedFinal = JSON.parse(summaryCache.upsert.mock.calls[0]?.[0]?.ai_result?.final || "{}");
    const proseFields = [
      finalData.signature,
      finalData.signatureSub,
      finalData.finalVerdict,
      ...finalData.debateIssues.flatMap((issue: any) => [
        issue.topic,
        issue.question,
        issue.spicyOpinion,
        issue.kindOpinion,
        issue.reason,
        issue.evaluation,
      ]),
      ...finalData.actionItems.flatMap((item: any) => [item.title, item.desc]),
    ].join(" ");
    const cachedProseFields = [
      cachedFinal.signature,
      cachedFinal.signatureSub,
      cachedFinal.finalVerdict,
      ...cachedFinal.debateIssues.flatMap((issue: any) => [
        issue.topic,
        issue.question,
        issue.spicyOpinion,
        issue.kindOpinion,
        issue.reason,
        issue.evaluation,
      ]),
      ...cachedFinal.actionItems.flatMap((item: any) => [item.title, item.desc]),
    ].join(" ");

    expect(response.status).toBe(200);
    expect(finalData.debateIssues[0]).toMatchObject({
      userStats: [{ label: "평균 화력", value: "320" }],
      benchmarkStats: [{ label: "동일 티어 평균 화력", value: "300" }],
    });
    expect(cachedFinal.debateIssues[0]).toMatchObject({
      userStats: [{ label: "평균 화력", value: "320" }],
      benchmarkStats: [{ label: "동일 티어 평균 화력", value: "300" }],
    });
    expect(proseFields).not.toContain("50%");
    expect(cachedProseFields).not.toContain("50%");
    expect(proseFields).not.toContain("999");
    expect(cachedProseFields).not.toContain("999");
    expect(proseFields).not.toMatch(/(?:상위권|동일\s*티어|엘리트|벤치마크|benchmark).{0,20}(?:1:1|승률)|(?:1:1|승률).{0,20}(?:상위권|동일\s*티어|엘리트|벤치마크|benchmark)/i);
    expect(cachedProseFields).not.toMatch(/(?:상위권|동일\s*티어|엘리트|벤치마크|benchmark).{0,20}(?:1:1|승률)|(?:1:1|승률).{0,20}(?:상위권|동일\s*티어|엘리트|벤치마크|benchmark)/i);
    expect(finalData.debateIssues[1].userStats).toEqual([]);
    expect(finalData.debateIssues[1].benchmarkStats).toEqual([]);
    expect(cachedFinal.debateIssues[1].userStats).toEqual([]);
    expect(cachedFinal.debateIssues[1].benchmarkStats).toEqual([]);

    // Replay the same provider payload through the cache path as well: cache
    // normalization must apply the exact same metric-scoped prose guard.
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    configureSummaryCacheHitForHash(summaryCache, firstHash, {
      visuals: { latestMatchCount: 999, bestMatchCount: 999 },
      final: JSON.stringify(providerFinal),
    });
    mockGenerateContentStream.mockClear();
    const cacheResponse = await aiSummaryPOST(createRequest({
      matchIds: ["match-partial-null-benchmark"],
      nickname: "Player_A",
      platform: "kakao",
    }));
    const cacheRecords = parseSummaryNdjson(await cacheResponse.text());
    const cacheFinal = JSON.parse(cacheRecords.find((record) => record.type === "final")?.data || "{}");
    const cacheProseFields = [
      cacheFinal.signature,
      cacheFinal.signatureSub,
      cacheFinal.finalVerdict,
      ...cacheFinal.debateIssues.flatMap((issue: any) => [
        issue.topic,
        issue.question,
        issue.spicyOpinion,
        issue.kindOpinion,
        issue.reason,
        issue.evaluation,
      ]),
      ...cacheFinal.actionItems.flatMap((item: any) => [item.title, item.desc]),
    ].join(" ");
    expect(cacheResponse.status).toBe(200);
    expect(cacheRecords.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
    expect(cacheProseFields).not.toContain("999");
    expect(cacheProseFields).not.toContain("50%");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-squad는 관측값이 전혀 없으면 모델을 호출하지 않고 재시도 불가 409를 반환한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue({ ...canonicalSquadAnalysis,
      stats: Object.fromEntries(Object.keys(canonicalSquadAnalysis.stats).map(key => [key, null])), squadGrade: null });
    const squadCache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: squadCache }) });
    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_SQUAD_CANONICAL_NOT_READY", retryable: false });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(squadCache.upsert).not.toHaveBeenCalled();
    // AI 호출 전에 막혀도 원인이 사용 기록에 남아야 운영에서 추적할 수 있다.
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "no squad team observations in selected matches",
      expect.objectContaining({ errorCode: "squad_not_ready" }));
  });

  it.each([false, true])("ai-squad는 엄호 미측정 상태에서도 코칭하고 등급은 보류한다 (cache=%s)", async (cached) => {
    const partial = {
      ...canonicalSquadAnalysis,
      stats: { ...canonicalSquadAnalysis.stats, avgCoverRate: null },
      scores: { ...canonicalSquadAnalysis.scores, focusFire: null },
      squadGrade: null,
    };
    mockGetSquadAnalysisData.mockResolvedValue(partial);
    const generated = {
      squadGrade: "S", summary: "백업 반응 속도는 8초입니다.",
      strength: "확인된 복구 기록을 유지하세요.", weakness: "엄호가 부족합니다.",
      coaching: "다음 경기에서도 함께 움직이세요.",
      memberFeedbacks: [{ name: "Player_A", praise: "집중사격이 우수합니다.", fault: "엄호율 0%입니다.", advice: "커버 능력이 부족합니다." }],
      overallOpinion: "전체 평가는 A입니다. 스쿼드 점수는 80점입니다. 종합 등급은 S입니다.",
    };
    mockSquadGeminiJson(generated);
    const squadCache = createQueryChain({ data: cached ? { ai_result: generated } : null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: squadCache }) });
    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.squadGrade).toBeNull();
    expect(json.summary).toBe(generated.summary);
    expect(JSON.stringify(json)).not.toMatch(/엄호가 부족|집중사격이 우수|엄호율 0%|커버 능력이 부족|전체 평가는 A|스쿼드 점수는 80|종합 등급은 S/);
    expect(json.weakness).toMatch(squadWithheldWording);
    if (cached) expect(mockGenerateContentStream).not.toHaveBeenCalled();
    else expect(squadCache.upsert).toHaveBeenCalledWith(expect.objectContaining({ ai_result: expect.objectContaining({ squadGrade: null }) }), expect.anything());
  });

  it.each([false, true])("ai-squad는 팀 전체 지표를 특정 팀원의 행동으로 단정하지 않는다 (cache=%s)", async (cached) => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    const generated = {
      squadGrade: "B", summary: "팀 고립도가 5.6입니다.", strength: "함께 움직이세요.", weakness: "대열 유지가 필요합니다.",
      coaching: "피해량을 확인하세요.", overallOpinion: "다음 교전을 준비하세요.",
      memberFeedbacks: [
        { name: "Player_A", praise: "피해량 비중이 45%입니다.", fault: "팀 전체의 높은 고립도를 유발하는 주원인입니다.", advice: "혼자 앞서 나가서 대열을 깨지 마세요." },
        { name: "Player_B", praise: "후방에서 든든히 지원했습니다.", fault: "혼자 킬을 주워 담는 데 급급합니다.", advice: "명중률을 확인하세요." },
      ],
    };
    mockSquadGeminiJson(generated);
    const squadCache = createQueryChain({ data: cached ? { ai_result: generated } : null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: squadCache }) });
    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.summary).toBe(generated.summary);
    // 매운맛 칭찬은 서버가 측정 비중과 한마디로 확정한다. 모델의 칭찬 문장은 쓰지 않는다.
    expect(json.memberFeedbacks[0].praise).toBe("팀 딜 55%와 킬 50%를 기록했네.");
    expect(json.memberFeedbacks[0].praise).not.toContain(generated.memberFeedbacks[0].praise);
    expect(json.memberFeedbacks[0].fault).toMatch(squadWithheldWording);
    expect(json.memberFeedbacks[0].advice).toMatch(squadWithheldWording);
    expect(json.memberFeedbacks[1].praise).toBe("");
    expect(json.memberFeedbacks[1].fault).toMatch(squadWithheldWording);
    // 측정하지 않은 명중률 평가는 원문 그대로 두지 않고 보류 문장으로 바꾼다.
    expect(json.memberFeedbacks[1].advice).toMatch(squadWithheldWording);
    expect(JSON.stringify(json)).not.toContain("명중률");
    if (cached) expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-squad cache identity separates mixed calculation versions when only a match version changes", async () => {
    const v2v3 = {
      ...canonicalSquadAnalysis,
      matchesSummary: canonicalSquadAnalysis.matchesSummary.map((match, index) => ({
        ...match,
        calculationVersion: index === 0 ? 2 : 3,
      })),
    };
    const v3v3 = {
      ...v2v3,
      matchesSummary: v2v3.matchesSummary.map((match) => ({ ...match, calculationVersion: 3 })),
    };
    mockGetSquadAnalysisData.mockResolvedValueOnce(v2v3).mockResolvedValueOnce(v3v3);
    mockSquadGeminiJson({
      squadGrade: "A", summary: "대열을 유지하세요.", strength: "지원이 이어졌습니다.",
      weakness: "간격을 줄이세요.", coaching: "함께 진입하세요.",
      memberFeedbacks: [{ name: "Player_A", praise: "지원했습니다.", fault: "간격이 벌어졌습니다.", advice: "함께 움직이세요." }],
      overallOpinion: "팀 단위 대응을 이어가세요.",
    });
    const squadCache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: squadCache }) });

    for (let index = 0; index < 2; index += 1) {
      const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
      expect(response.status).toBe(200);
      await response.text();
    }

    const hashes = squadCache.upsert.mock.calls.map(([payload]: [any]) => payload.match_ids_hash);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(hashes[1]).not.toBe(hashes[0]);
  });

  it("ai-squad는 중간에 잘린 응답을 jsonrepair로 닫아도 캐시에 저장하지 않고 사실 응답을 반환한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    // 운영에서 저장됐던 잘린 응답 형태: summary 중간에서 끊기고 나머지 칸이 없다.
    mockSquadStreamText('{"squadGrade": "A", "summary": "상세 분석 가능한 10경기 기준 아군 기절 4');
    const squadCache = createQueryChain({ data: null, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: squadCache }) });

    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam" }));
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({ mode: "facts_only", aiInterpretation: false, reason: "provider" });
    expect(squadCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "Squad AI response JSON invalid", expect.objectContaining({ errorCode: "parse" }));
  });

  it("ai-squad는 Gemini 실패 시 AI 해석 없이 계산된 사실 응답을 반환하고 캐시에 저장하지 않는다", async () => {
    mockGenerateContentStream.mockRejectedValue(new Error("Gemini unavailable"));
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);

    const squadCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      squad_ai_coaching_cache: squadCache,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSquadPOST(createRequest({
      groupKey: "alpha,beta",
      nickname: "Player_A",
      platform: "steam",
      coachingStyle: "mild",
      squadGrade: "A",
      matchIds: ["match-1", "match-2"],
      stats: {
        avgIsolation: 1.5,
        avgTradeLatency: 8000,
        avgCoverRate: 0.45,
        totalSmokeRescues: 2,
        totalRevives: 3,
        totalTeamWipes: 1,
      },
      scores: {
        formation: 70,
        backupSpeed: 75,
        survivalCare: 80,
        focusFire: 76,
        teamWipe: 65,
      },
      roleProfiles: [
        { name: "Player_A", role: "Entry", roleDesc: "진입", avgDamage: 300, avgKills: 2, avgAssists: 1, avgDbnos: 1, shares: { damage: 55, kill: 50, assist: 30, dbno: 50 } },
        { name: "Beta", role: "Support", roleDesc: "지원", avgDamage: 180, avgKills: 1, avgAssists: 2, avgDbnos: 1, shares: { damage: 45, kill: 50, assist: 70, dbno: 50 } },
      ],
    }));
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(json).toMatchObject({ mode: "facts_only", aiInterpretation: false, errorCode: "PUBG_AI_SQUAD_FACTS_ONLY", reason: "provider", retryable: true });
    expect(json.summary).toBeUndefined();
    expect(json.facts).toMatchObject({ groupKey: "alpha,beta", matchCount: 3, stats: canonicalSquadAnalysis.stats });
    expect(squadCache.eq).toHaveBeenCalledWith("player_id", "player_a");
    expect(squadCache.eq).toHaveBeenCalledWith("platform", "steam");
    expect(squadCache.eq).toHaveBeenCalledWith("prompt_version", AI_SQUAD_CACHE_VERSION);
    expect(squadCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "All Gemini models failed to respond", expect.objectContaining({ errorCode: "model" }));
  });

  it("ai-squad는 모델 A의 attempt-local AbortError 뒤 모델 B로 계속해 성공한다", async () => {
    vi.useFakeTimers();

    try {
      mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
      const squadCache = createQueryChain({ data: null, error: null });
      const supabase = createSupabaseMock({ squad_ai_coaching_cache: squadCache });
      mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

      const resultJson = {
        squadGrade: "A",
        summary: "모델 B 스쿼드 요약",
        strength: "model B strength",
        weakness: "model B weakness",
        coaching: "model B coaching",
        memberFeedbacks: [{ name: "Player_A", praise: "좋은 진입", fault: "보완 필요", advice: "팀과 함께 움직이세요" }],
        overallOpinion: "model B overall",
      };
      let modelCall = 0;
      let firstAttemptSignal: AbortSignal | undefined;
      let secondAttemptSignal: AbortSignal | undefined;
      mockGenerateContentStream.mockImplementation((_payload: unknown, options?: { signal?: AbortSignal; timeout?: number }) => {
        modelCall += 1;
        if (modelCall === 1) {
          firstAttemptSignal = options?.signal;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted.", "AbortError"));
            }, { once: true });
          });
        }

        secondAttemptSignal = options?.signal;
        return Promise.resolve({
          stream: (async function* () {
            yield { text: () => JSON.stringify(resultJson) };
          })(),
          response: Promise.resolve({
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
          }),
        });
      });

      const responsePromise = aiSquadPOST(createRequest({
        groupKey: "alpha,beta",
        nickname: "Player_A",
        platform: "steam",
        coachingStyle: "mild",
      }));

      for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
        await Promise.resolve();
      }
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(8_100);
      const response = await responsePromise;
      const json = await response.json();

      expect(firstAttemptSignal?.aborted).toBe(true);
      expect(secondAttemptSignal?.aborted).toBe(false);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(200);
      expect(json).toMatchObject({ squadGrade: "A", summary: "모델 B 스쿼드 요약" });
      expect(squadCache.upsert).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ai-squad는 caller abort 뒤 다음 모델을 시작하지 않고 기존 503를 반환한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    const squadCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({ squad_ai_coaching_cache: squadCache });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    let providerSignal: AbortSignal | undefined;
    mockGenerateContentStream.mockImplementation((_payload: unknown, options?: { signal?: AbortSignal; timeout?: number }) => {
      providerSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
      });
    });

    const caller = new AbortController();
    const responsePromise = aiSquadPOST(createAbortableRequest({
      groupKey: "alpha,beta",
      nickname: "Player_A",
      platform: "steam",
      coachingStyle: "mild",
    }, caller.signal));

    for (let index = 0; index < 100 && mockGenerateContentStream.mock.calls.length < 1; index += 1) {
      await Promise.resolve();
    }
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

    caller.abort();
    const response = await responsePromise;

    expect(providerSignal?.aborted).toBe(true);
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      errorCode: "PUBG_AI_SQUAD_ABORTED",
      retryable: true,
    });
    expect(squadCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-squad는 캐시된 스쿼드 코칭 결과를 순화해서 반환한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    const squadCache = createQueryChain({
      data: {
        ai_result: {
          squadGrade: "A",
          summary: "나머지 팀원들의 화력 지원이 전무합니다.",
          strength: "검증",
          weakness: "존재감이 희미합니다.",
          coaching: "혼자 다 해먹는 구조입니다.",
          memberFeedbacks: [
            { name: "Player_A", praise: "검증", fault: "팀 전체가 휘청거릴 수 있으니 조심하십시오.", advice: "검증" },
          ],
          overallOpinion: "검증",
        },
      },
      error: null,
    });
    const supabase = createSupabaseMock({
      squad_ai_coaching_cache: squadCache,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSquadPOST(createRequest({
      groupKey: "alpha,beta",
      nickname: "Player_A",
      platform: "steam",
      coachingStyle: "spicy",
      squadGrade: "A",
      matchIds: ["match-1", "match-2"],
      stats: {
        avgIsolation: 1.5,
        avgTradeLatency: 8000,
        avgCoverRate: 0.45,
        totalSmokeRescues: 2,
        totalRevives: 3,
        totalTeamWipes: 1,
      },
      scores: {
        formation: 70,
        backupSpeed: 75,
        survivalCare: 80,
        focusFire: 76,
        teamWipe: 65,
      },
      roleProfiles: [
        { name: "Player_A", role: "Entry", roleDesc: "진입", avgDamage: 300, avgKills: 2, avgAssists: 1, avgDbnos: 1, shares: { damage: 55, kill: 50, assist: 30, dbno: 50 } },
      ],
    }));
    const json = await response.json();
    const text = JSON.stringify(json);

    expect(text).not.toContain("다른 팀원들의 화력 지원 보완이 필요");
    expect(text).toMatch(squadWithheldWording);
    expect(text).not.toContain("팀 교전 안정성이 흔들릴 수 있으니");
    expect(text).not.toContain("전무");
    expect(text).not.toContain("존재감이 희미");
    expect(text).not.toContain("혼자 다 해먹");
    expect(text).not.toContain("팀 전체가 휘청");
  });

  it("ai-squad는 신규 Gemini 스쿼드 코칭 결과도 순화해서 캐시에 저장한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    mockSquadGeminiJson({
      squadGrade: "A",
      summary: "나머지 팀원들의 화력 지원이 전무합니다.",
      strength: "검증",
      weakness: "존재감이 희미합니다.",
      coaching: "혼자 다 해먹는 구조입니다.",
      memberFeedbacks: [
        { name: "Player_A", praise: "검증", fault: "팀 전체가 휘청거릴 수 있으니 조심하십시오.", advice: "검증" },
      ],
      overallOpinion: "검증",
    });

    const squadCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      squad_ai_coaching_cache: squadCache,
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSquadPOST(createRequest({
      groupKey: "alpha,beta",
      nickname: "Player_A",
      platform: "steam",
      coachingStyle: "spicy",
      squadGrade: "A",
      matchIds: ["match-1", "match-2"],
      stats: {
        avgIsolation: 1.5,
        avgTradeLatency: 8000,
        avgCoverRate: 0.45,
        totalSmokeRescues: 2,
        totalRevives: 3,
        totalTeamWipes: 1,
      },
      scores: {
        formation: 70,
        backupSpeed: 75,
        survivalCare: 80,
        focusFire: 76,
        teamWipe: 65,
      },
      roleProfiles: [
        { name: "Player_A", role: "Entry", roleDesc: "진입", avgDamage: 300, avgKills: 2, avgAssists: 1, avgDbnos: 1, shares: { damage: 55, kill: 50, assist: 30, dbno: 50 } },
      ],
    }));
    const json = await response.json();
    const text = JSON.stringify(json);
    const upsertPayload = squadCache.upsert.mock.calls[0]?.[0];

    expect(text).not.toContain("다른 팀원들의 화력 지원 보완이 필요");
    expect(text).toMatch(squadWithheldWording);
    expect(text).not.toContain("전무");
    expect(text).not.toContain("존재감이 희미");
    expect(text).not.toContain("혼자 다 해먹");
    // 팀 재료가 있으면 요약의 일반 보류 문구(매운맛 넘김 문장)는 첫 팀 재료 사실로 바뀐다.
    expect(upsertPayload.ai_result.summary).toBe("최근 3경기에서 우승 1회를 기록했어.");
    expect(upsertPayload.ai_result.summary).not.toContain("해당 평가는 행동 근거가 부족해 보류합니다.");
    expect(JSON.stringify(upsertPayload.ai_result)).not.toContain("혼자 다 해먹");
  });
  it("ai-summary v2 excludes incomplete rate pairs and reports each metric's actual match count", async () => {
    const complete = createSummaryMatch('coverage-complete', {
      initiative_rate: 100, initiativeSampleCount: 2,
      duelStats: { wins: 1, losses: 1 },
      combatPressure: { pressureIndex: 2, utilityStats: { throwCount: 10 } },
    });
    const incomplete = createSummaryMatch('coverage-incomplete', {
      initiative_rate: null, initiativeSampleCount: 2,
      duelStats: { wins: 9, losses: null },
      killContribution: { solo: 9 },
      stats: { ...complete.stats, processedDamageDealt: null, damageDealt: null },
      combatPressure: { pressureIndex: null, utilityStats: { throwCount: 10 } },
    });
    const telemetry = createQueryChain({ data: [complete, incomplete].map(fullResult => ({ match_id: fullResult.matchId, player_id: 'player_a', platform: 'kakao', data: { fullResult } })), error: null });
    const tier = createQueryChain({ data: { game_mode: 'squad', match_type: 'competitive', tier: 'A+', match_count: 30, filter_version: 8, population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION, avg_damage: 100, avg_damage_count: 30, avg_initiative_rate: 0, avg_initiative_rate_count: 30, avg_duel_win_rate: 0, avg_duel_win_rate_count: 30, avg_solo_kill_rate: 0, avg_solo_kill_rate_count: 30 }, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: createQueryChain(), processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: tier }) });
    mockSummaryGeminiResponse();
    const response = await aiSummaryPOST(createRequest({ matchIds: [complete.matchId, incomplete.matchId], nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 }));
    const records = parseSummaryNdjson(await response.text());
    const cards = records.find(record => record.type === 'cards')?.data;
    const rows = cards.flatMap((card: any) => card.evidence);
    expect(cards.every((card: any) => card.context.userMatchCount === 2)).toBe(true);
    expect(cards.map((card: any) => card.topicId)).not.toContain('duel');
    expect(cards.map((card: any) => card.topicId)).not.toContain('firepower');
    expect(rows.filter((row: any) => row.status === 'comparable')).toEqual([]);
  });
  it.each(['valid', 'lean', 'unsafe-advice', 'balanced', 'withheld', 'shuffled', 'technical-provenance', 'wrong-reference', 'missing-reference', 'foreign-mode', 'cross-card-prose', 'neutral-opinion', 'invented-match-count', 'malformed-action', 'all-neutral', 'duplicate-topic', 'unknown-topic', 'two-cards', 'non-json'])(
    'ai-summary v2 %s preserves server evidence and validates interpretation/cache separately', async (scenario) => {
      const summaryCache = createQueryChain();
      const telemetry = createQueryChain({ data: ['id-contract', 'id-contract-2'].map(matchId => ({ match_id: matchId, player_id: 'player_a', platform: 'kakao', data: { fullResult: createSummaryMatch(matchId, { deathPhase: 4 }) } })), error: null });
      const tier = createQueryChain({ data: { game_mode: 'squad', match_type: 'competitive', tier: 'A+', match_count: 30, filter_version: 8, population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION, avg_damage: 100, avg_damage_count: 30, avg_trade_rate: 20, avg_trade_rate_count: 30, avg_duel_win_rate: 10, avg_duel_win_rate_count: 30, avg_solo_kill_rate: 40, avg_solo_kill_rate_count: 30 }, error: null });
      mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: tier }) });
      let providerFinal: any;
      mockGenerateContentStream.mockImplementation(async (prompt: string) => {
        const encoded = prompt.split('### [SERVER_CARD_PLAN_V2]\n')[1]?.split('\n### [END_SERVER_CARD_PLAN_V2]')[0];
        const plan = JSON.parse(encoded || '[]');
        expect(plan).toHaveLength(3);
        for (const card of plan) {
          expect(card.evidence.map((row: any) => row.id)).toEqual(card.evidenceIds);
          expect(card.evidence.every((row: any) => row.status !== 'unavailable')).toBe(true);
          expect(typeof card.serverComparison).toBe('string');
        }
        expect(prompt).not.toContain('### [유저 전술적 정체성]');
        expect(prompt).not.toContain('### [SQUAD 모드 분석]');
        const issues = plan.map((card: any) => ({ topicId: card.topicId, evidenceIds: [...card.evidenceIds], kindOpinion: '교전을 마무리하는 강점이 있습니다.', spicyOpinion: '합류 시점을 더 점검하세요.', winner: 'kind', reason: '관측된 기록에 근거합니다.', evaluation: '다음 경기에서 합류를 점검하세요.' }));
        providerFinal = { ...createValidSummaryFinal(), debateIssues: issues };
        if (scenario === 'lean') {
          delete providerFinal.signatureSub;
          delete providerFinal.finalVerdict;
          for (const issue of issues) {
            delete (issue as any).winner;
            delete (issue as any).reason;
            delete (issue as any).evaluation;
          }
          expect(prompt).not.toMatch(/"(?:signatureSub|finalVerdict|winner|reason|evaluation)"\s*:/);
        }
        if (scenario === 'balanced' || scenario === 'withheld') {
          for (const issue of issues) issue.winner = scenario === 'balanced' ? 'draw' : null;
        }
        if (scenario === 'unsafe-advice') {
          issues.find((issue: any) => issue.topicId === 'firepower').spicyOpinion = '교전 참여 빈도를 높여 화력 생산력을 끌어올려야 합니다.';
          providerFinal.actionItems = [{ icon: 'target', title: '교전 점검', desc: '공격 기회를 늘리세요.' }];
        }
        if (scenario === 'malformed-action') providerFinal.actionItems = [{ target: '목표', title: '다음 경기', desc: '상대 위치를 확인하세요.' }];
        if (scenario === 'shuffled') issues.reverse();
        if (scenario === 'technical-provenance') {
          issues.find((issue: any) => issue.topicId === 'firepower').kindOpinion = '평균 화력 320 (모드·매치 유형·티어 기준 BGMS 표본 평균 [모드 squad · 매치 유형 competitive · 티어 A+]; 해당 지표 n=5: 평균 화력 100). 교전 마무리에 집중하세요.';
        }
        if (scenario === 'wrong-reference') issues[0].evidenceIds = ['another-context:damage_average'];
        if (scenario === 'missing-reference') issues[0].evidenceIds = [];
        if (scenario === 'foreign-mode') issues[0].kindOpinion = '듀오에서 교전을 마무리합니다.';
        if (scenario === 'cross-card-prose') issues.find((issue: any) => issue.topicId !== 'firepower').kindOpinion = '평균 화력은 비교 평균보다 높습니다.';
        if (scenario === 'all-neutral') for (const issue of issues) issue.kindOpinion = '검증된 경기 지표를 바탕으로 분석합니다.';
        if (scenario === 'neutral-opinion') issues[0].kindOpinion = '검증된 경기 지표를 바탕으로 분석합니다.';
        if (scenario === 'invented-match-count') issues[0].kindOpinion = '최근 100경기에서 안정적인 플레이를 보여주었습니다.';
        if (scenario === 'duplicate-topic') issues[1].topicId = issues[0].topicId;
        if (scenario === 'unknown-topic') issues[1].topicId = 'invented';
        if (scenario === 'two-cards') issues.pop();
        return { stream: (async function* () { yield { text: () => scenario === 'non-json' ? 'not-json' : JSON.stringify(providerFinal) }; })(), response: Promise.resolve({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }) };
      });
      const requestBody = { matchIds: ['id-contract', 'id-contract-2'], nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 };
      const response = await aiSummaryPOST(createRequest(requestBody));
      const records = parseSummaryNdjson(await response.text());
      expect(response.status).toBe(200);
      const facts = records.find(record => record.type === 'cards')?.data;
      expect(facts).toHaveLength(3);
      const damage = facts.find((card: any) => card.topicId === 'firepower').evidence[0];
      expect(damage).toMatchObject({ metricId: 'damage_average', userValue: '320', benchmarkValue: '100', status: 'comparable' });
      // 중립 의견과 잘못된 행동 제안은 서버 근거·점검으로 대신하므로 완료로 끝난다.
      const partialSuccess = ['wrong-reference', 'missing-reference', 'foreign-mode', 'invented-match-count'].includes(scenario);
      const success = partialSuccess || ['valid', 'lean', 'unsafe-advice', 'balanced', 'withheld', 'shuffled', 'technical-provenance', 'neutral-opinion', 'malformed-action', 'all-neutral', 'cross-card-prose'].includes(scenario);
      expect(records.find(record => record.type === 'done')?.valid).toBe(success);
      if (success) {
        expect(mockTrackAiFailure).not.toHaveBeenCalled();
        expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
        expect(mockTrackAiUsage.mock.calls[0][5]).toMatchObject({ status: partialSuccess ? 'partial' : 'success' });
        if (partialSuccess) expect(mockTrackAiUsage.mock.calls[0][5]).toMatchObject({ errorCode: 'validation', errorMessage: expect.any(String) });
        const final = JSON.parse(records.find(record => record.type === 'final')?.data || '{}');
        expect(final.schemaVersion).toBe(2);
        expect(final.analysisStatus).toBe(partialSuccess ? 'partial' : 'complete');
        if (partialSuccess) {
          expect(records.find(record => record.type === 'done')).toMatchObject({ valid: true, partial: true, retryAfterSeconds: 300 });
          expect(final.cards.some((card: any) => card.analysisStatus === 'ready')).toBe(true);
          expect(final.cards.some((card: any) => card.analysisStatus === 'unavailable' && card.winner === null)).toBe(true);
          expect(records.some(record => record.type === 'error')).toBe(false);
        }
        if (scenario === 'balanced' || scenario === 'withheld') {
          const firepower = final.cards.find((card: any) => card.topicId === 'firepower');
          expect(firepower.winner).toBe('kind'); // 승자는 모델의 draw/null이 아니라 비교 방향(화력 우위)으로 정한다.
          expect(final.debateIssues.find((issue: any) => issue.topic === firepower.topic).winner).toBe(firepower.winner);
        }
        expect(final.cards.map((card: any) => card.topicId)).toEqual(facts.map((card: any) => card.topicId));
        expect(final.cards.map((card: any) => card.evidence)).toEqual(facts.map((card: any) => card.evidence));
        if (scenario === 'unsafe-advice') {
          const card = final.cards.find((card: any) => card.topicId === 'firepower');
          expect(card.winner).toBe('kind');
          expect(card.spicyOpinion).toContain('이번 관측');
          expect(card.spicyOpinion).not.toContain('다음 교전');
          expect(final.actionItems[0].desc).not.toContain('공격 기회를 늘리세요');
          expect(final.actionItems[0].desc).toContain('확인');
        }
        if (scenario === 'malformed-action') expect(JSON.stringify(final.actionItems)).not.toContain('"target":"목표"');
        if (scenario === 'cross-card-prose') {
          // 다른 카드의 화력 비교 문장은 지워지고, 그 카드는 자기 근거로만 채운다.
          for (const card of final.cards.filter((card: any) => card.topicId !== 'firepower')) expect(card.kindOpinion).not.toContain('평균 화력');
        }
        if (scenario === 'neutral-opinion' || scenario === 'all-neutral') {
          // 중립 의견 자리는 서버 비교로 채우고 카드를 숨기지 않는다.
          const firepower = final.cards.find((card: any) => card.topicId === 'firepower');
          expect(firepower).toMatchObject({ analysisStatus: 'ready', winner: 'kind' });
          expect(firepower.kindOpinion.startsWith('평균 화력은 비교 평균보다 높습니다.')).toBe(true);
        }
        if (scenario === 'technical-provenance') {
          const opinion = final.cards.find((card: any) => card.topicId === 'firepower').kindOpinion;
          expect(opinion).not.toMatch(/BGMS|competitive|n=|모드·매치/);
          expect(opinion).toBe('평균 화력은 비교 평균보다 높습니다.');
          expect(opinion).not.toContain('교전 마무리에 집중하세요.');
        }
        if (partialSuccess) {
          // 부분 완료는 같은 키의 완성본을 덮어쓰지 않도록 캐시에 저장하지 않는다.
          expect(summaryCache.upsert).not.toHaveBeenCalled();
          return;
        }
        const payload = summaryCache.upsert.mock.calls[0][0];
        expect(JSON.parse(payload.ai_result.providerFinal)).toEqual(providerFinal);
        expect(payload.ai_result.partialExpiresAt).toBeUndefined();
        // Forged cached server facts must be ignored; reconstruct from current evidence.
        configureSummaryCacheHitForHash(summaryCache, payload.match_ids_hash, { ...payload.ai_result, final: JSON.stringify({ ...final, cards: [] }) });
        mockGenerateContentStream.mockClear();
        const cached = await aiSummaryPOST(createRequest({ ...requestBody, force: false }));
        const cacheRecords = parseSummaryNdjson(await cached.text());
        const cacheFinal = JSON.parse(cacheRecords.find(record => record.type === 'final')?.data || '{}');
        expect(cacheFinal.cards).toEqual(final.cards);
        expect(mockGenerateContentStream).not.toHaveBeenCalled();
        expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
        expect(cacheRecords.find(record => record.type === 'done')).toEqual({ type: 'done', valid: true });
      } else {
        expect(summaryCache.upsert).not.toHaveBeenCalled();
        expect(records.find(record => record.type === 'error')).toMatchObject({ errorCode: 'PUBG_AI_VALIDATION_FAILED', retryable: true, retryAfterSeconds: 30 });
        expect(mockTrackAiUsage).not.toHaveBeenCalled();
        expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
        expect(mockTrackAiFailure.mock.calls[0][3]).toMatchObject({ errorCode: scenario === 'non-json' ? 'parse' : scenario === 'all-neutral' ? 'validation' : 'schema' });
        if (scenario === 'all-neutral') {
          const final = JSON.parse(records.find(record => record.type === 'final')?.data || '{}');
          expect(final.cards.every((card: any) => card.analysisStatus === 'unavailable' && card.winner === null)).toBe(true);
        } else {
          expect(records.some(record => record.type === 'final')).toBe(false);
        }
      }
    },
  );

  it('ai-summary v37은 정상 보류와 빈 행동을 fresh·레거시 cache에서 완료로 유지한다', async () => {
    const summaryCache = createQueryChain();
    const match = createSummaryMatch('summary-held', { deathPhase: 4 });
    const telemetry = createQueryChain({ data: [{ match_id: match.matchId, player_id: 'player_a', platform: 'kakao', data: { fullResult: match } }], error: null });
    const tier = createQueryChain({ data: { game_mode: 'squad', match_type: 'competitive', tier: 'A+', match_count: 40, filter_version: 8, population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION, avg_damage: 100, avg_damage_count: 40 }, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: tier }) });
    mockGenerateContentStream.mockImplementation(async (prompt: string) => {
      const plan = JSON.parse(prompt.split('### [SERVER_CARD_PLAN_V2]\n')[1].split('\n### [END_SERVER_CARD_PLAN_V2]')[0]);
      const provider = { signature: '경기 탐험가', debateIssues: plan.map((card: any) => ({ topicId: card.topicId, evidenceIds: card.evidenceIds, kindOpinion: '관측한 기록의 범위를 확인했습니다.', spicyOpinion: '이번 관측 범위를 확인했어.' })), actionItems: [] };
      return { stream: (async function* () { yield { text: () => JSON.stringify(provider) }; })(), response: Promise.resolve({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }) };
    });
    const request = { matchIds: [match.matchId], nickname: 'Player_A', platform: 'kakao', summaryContractVersion: 2 };
    const fresh = parseSummaryNdjson(await (await aiSummaryPOST(createRequest({ ...request, force: true }))).text());
    const final = JSON.parse(fresh.find(record => record.type === 'final')?.data || '{}');
    expect(final.analysisStatus).toBe('complete');
    expect(final.cards.every((card: any) => card.winner === null)).toBe(true);
    expect(final.actionItems).toEqual([]);
    expect(fresh.find(record => record.type === 'done')).toEqual({ type: 'done', valid: true });
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
    const stored = summaryCache.upsert.mock.calls[0][0];
    const oldProvider = JSON.parse(stored.ai_result.providerFinal);
    oldProvider.signatureSub = '예전 캐시의 칭호 설명';
    oldProvider.finalVerdict = '예전 캐시의 평가';
    for (const issue of oldProvider.debateIssues) Object.assign(issue, { reason: '', evaluation: '', winner: 'old' });
    configureSummaryCacheHitForHash(summaryCache, stored.match_ids_hash, { ...stored.ai_result, providerFinal: JSON.stringify(oldProvider) });
    mockGenerateContentStream.mockClear();
    const cached = parseSummaryNdjson(await (await aiSummaryPOST(createRequest(request))).text());
    expect(JSON.parse(cached.find(record => record.type === 'final')?.data || '{}')).toEqual(final);
    expect(cached.find(record => record.type === 'done')).toEqual({ type: 'done', valid: true });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).toHaveBeenCalledTimes(1);
  });

  it('ai-summary 모드별 benchmark를 최대 두 개씩 병렬 조회한다', async () => {
    const matches = ['solo', 'duo', 'squad'].map((gameMode, index) => createSummaryMatch(`parallel-${index}`, { gameMode }));
    const telemetry = createQueryChain({ data: matches.map(fullResult => ({ match_id: fullResult.matchId, player_id: 'player_a', platform: 'kakao', data: { fullResult } })), error: null });
    const tier = createQueryChain({ data: null, error: null });
    let active = 0, peak = 0;
    tier.maybeSingle.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { data: null, error: null };
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: createQueryChain(), processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: tier }) });
    mockSummaryGeminiResponse();
    const response = await aiSummaryPOST(createRequest({ matchIds: matches.map(match => match.matchId), nickname: 'Player_A', platform: 'kakao', force: true }));
    expect(response.status).toBe(200);
    await response.text();
    expect(peak).toBe(2);
    expect(active).toBe(0);
  });

  it.each(['quota', 'stream-quota', 'sdk-quota', 'timeout'])('ai-summary v2 separates %s from validation failures and preserves facts', async (failure) => {
    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({ data: [{ match_id: 'provider-failure', player_id: 'player_a', platform: 'kakao', data: { fullResult: createSummaryMatch('provider-failure', { deathPhase: 4 }) } }], error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: createQueryChain() }) });
    // sdk-quota는 메시지에 429 표기가 없어도 AI SDK APICallError의 statusCode로 판별하는지 확인한다.
    const providerError = failure === 'sdk-quota'
      ? new APICallError({ message: 'Resource has been exhausted (e.g. check quota).', url: 'https://generativelanguage.googleapis.com', requestBodyValues: {}, statusCode: 429 })
      : Object.assign(new Error(failure === 'timeout' ? 'The provider timed out' : '429 RESOURCE_EXHAUSTED'), { status: failure === 'timeout' ? 504 : 429 });
    if (failure === 'stream-quota') {
      mockGenerateContentStream.mockResolvedValue({ stream: (async function* () { throw providerError; yield; })() });
    } else mockGenerateContentStream.mockRejectedValue(providerError);
    const response = await aiSummaryPOST(createRequest({ matchIds: ['provider-failure'], nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 }));
    const records = parseSummaryNdjson(await response.text());
    expect(records.find(record => record.type === 'cards')?.data).toHaveLength(3);
    expect(records.find(record => record.type === 'done')).toMatchObject({ valid: false, errorCode: failure === 'timeout' ? 'PUBG_AI_ROUTE_TIMEOUT' : 'PUBG_AI_RATE_LIMITED', retryable: true, retryAfterSeconds: failure === 'timeout' ? 30 : 60 });
    expect(summaryCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith('user-1', 'summary', expect.anything(), expect.objectContaining({ errorCode: failure === 'timeout' ? 'PUBG_AI_ROUTE_TIMEOUT' : 'PUBG_AI_RATE_LIMITED' }));
  });

  it('ai-summary v2 preserves user-only facts when provider configuration is unavailable', async () => {
    const summaryCache = createQueryChain();
    const telemetry = createQueryChain({ data: [{ match_id: 'facts-only', player_id: 'player_a', platform: 'kakao', data: { fullResult: createSummaryMatch('facts-only', { deathPhase: 4 }) } }], error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({ player_ai_summary_cache: summaryCache, processed_match_telemetry: telemetry, benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }) }) });
    const previous = process.env.GOOGLE_GEMINI_API_KEY;
    delete process.env.GOOGLE_GEMINI_API_KEY;
    try {
      const response = await aiSummaryPOST(createRequest({ matchIds: ['facts-only'], nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 }));
      const records = parseSummaryNdjson(await response.text());
      const cards = records.find(record => record.type === 'cards')?.data;
      expect(cards).toHaveLength(3);
      expect(records.find(record => record.type === 'visuals')?.data).toMatchObject({ latestMatchCount: 1 });
      expect(cards.every((card: any) => card.analysisStatus === 'unavailable' && card.winner === null)).toBe(true);
      expect(cards.find((card: any) => card.topicId === 'positioning').evidence[0]).toMatchObject({ userValue: '1.4', benchmarkValue: null, status: 'user_only' });
      expect(records.find(record => record.type === 'done')?.valid).toBe(false);
      expect(summaryCache.upsert).not.toHaveBeenCalled();
      expect(mockGenerateContentStream).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_GEMINI_API_KEY;
      else process.env.GOOGLE_GEMINI_API_KEY = previous;
    }
  });

  it.each([
    { values: [null], expected: null },
    { values: [0], expected: '0' },
    { values: [320, null], expected: '320' },
  ])('ai-summary v2 keeps observed damage separate from missing matches: $values', async ({ values }) => {
    const rows = values.map((damage, index) => {
      const match = createSummaryMatch(`observed-${index}`, { deathPhase: 4 });
      delete (match.stats as Partial<typeof match.stats>).processedDamageDealt;
      delete (match.stats as Partial<typeof match.stats>).damageDealt;
      if (damage !== null) match.stats.damageDealt = damage;
      return { match_id: match.matchId, player_id: 'player_a', platform: 'kakao', data: { fullResult: match } };
    });
    const summaryCache = createQueryChain();
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: createQueryChain({ data: rows, error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: { game_mode: 'squad', match_type: 'competitive', tier: 'A+', match_count: 30, filter_version: 8, population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION, avg_damage: 100, avg_damage_count: 30 }, error: null }),
    }) });
    const previous = process.env.GOOGLE_GEMINI_API_KEY;
    delete process.env.GOOGLE_GEMINI_API_KEY;
    try {
      const response = await aiSummaryPOST(createRequest({ matchIds: rows.map(row => row.match_id), nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 }));
      const cards = parseSummaryNdjson(await response.text()).find(record => record.type === 'cards')?.data;
      expect(cards.some((card: any) => card.topicId === 'firepower')).toBe(false);
      expect(cards.every((card: any) => card.context.userMatchCount === values.length)).toBe(true);
      expect(summaryCache.upsert).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_GEMINI_API_KEY;
      else process.env.GOOGLE_GEMINI_API_KEY = previous;
    }
  });

  it('ai-summary v2 narrows a mixed FPP/TPP population to the benchmark context instead of dropping the comparison', async () => {
    const rows = ['squad', 'squad-fpp'].map((gameMode, index) => ({ match_id: `scope-${index}`, player_id: 'player_a', platform: 'kakao', data: { fullResult: createSummaryMatch(`scope-${index}`, { gameMode, deathPhase: 4 }) } }));
    mockWithAuthGuard.mockResolvedValue({ user: { id: 'user-1' }, supabaseAdmin: createSupabaseMock({
      player_ai_summary_cache: createQueryChain(),
      processed_match_telemetry: createQueryChain({ data: rows, error: null }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: { game_mode: 'squad', match_type: 'competitive', tier: 'A+', match_count: 30, filter_version: 8, population_evidence_version: POPULATION_EVIDENCE_VERSION, calculation_version: ANALYSIS_CALCULATION_VERSION, avg_damage: 100, avg_damage_count: 30 }, error: null }),
    }) });
    const previous = process.env.GOOGLE_GEMINI_API_KEY;
    delete process.env.GOOGLE_GEMINI_API_KEY;
    try {
      const response = await aiSummaryPOST(createRequest({ matchIds: rows.map(row => row.match_id), nickname: 'Player_A', platform: 'kakao', force: true, summaryContractVersion: 2 }));
      const cards = parseSummaryNdjson(await response.text()).find(record => record.type === 'cards')?.data;
      expect(cards).toHaveLength(3);
      // 카드는 비교 기준과 같은 모드 경기만 쓰므로 두 모드를 섞어 비교하지 않는다.
      expect(cards.every((card: any) => card.context.userMatchCount === 1 && !card.context.gameMode.includes('/'))).toBe(true);
      expect(cards[0].context).toMatchObject({ gameMode: 'squad', matchType: 'competitive', tier: 'A+', userMatchCount: 1, benchmarkSampleCount: 30 });
      expect(cards.some((card: any) => card.topicId === 'firepower')).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_GEMINI_API_KEY;
      else process.env.GOOGLE_GEMINI_API_KEY = previous;
    }
  });

});

describe("AI cache cleanup", () => {
  it("새 AI 캐시 테이블 3종을 created_at 기준 30일 보존 정책으로 정리한다", async () => {
    const calls: Array<{ table: string; column: string; cutoff: string }> = [];
    const supabase = {
      from: vi.fn((table: string) => ({
        delete: vi.fn(() => ({
          lt: vi.fn(async (column: string, cutoff: string) => {
            calls.push({ table, column, cutoff });
            return { count: 1, error: null };
          }),
        })),
      })),
    };
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await cleanupExpiredCache(supabase as any, new Date("2026-06-11T00:00:00.000Z"));

    expect(AI_CACHE_RETENTION_DAYS).toBe(30);
    expect(AI_CACHE_TABLES.map((table) => table.name)).toEqual([
      "match_ai_coaching_cache",
      "player_ai_summary_cache",
      "squad_ai_coaching_cache",
    ]);
    expect(calls).toEqual(AI_CACHE_TABLES.map((table) => ({
      table: table.name,
      column: "created_at",
      cutoff: "2026-05-12T00:00:00.000Z",
    })));

    infoSpy.mockRestore();
    errorSpy.mockRestore();
  });
});

describe("audit: weapon attribution from actual summary route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GOOGLE_GEMINI_API_KEY = "test-gemini-key";
  });
  it("enemy knock weapons must not become the player's signature weapon", async () => {
    mockSummaryGeminiResponse();
    const full = createSummaryMatch("audit-weapon", {
      createdAt: recentMatchDate(1),
      weaponStats: { WeapM416_C: { damage: 100 } },
      timeline: [
        { type: "KNOCK", weapon: "WeapM416_C", isMe: true },
        { type: "DOWNED", weapon: "WeapAKM_C", isMe: true },
        { type: "TEAM_KNOCK", weapon: "WeapAKM_C", isMe: false },
      ],
    });
    const telemetry = createQueryChain({ data: [{ match_id: "audit-weapon", player_id: "player_a", platform: "kakao", data: { fullResult: full } }], error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({
      processed_match_telemetry: telemetry,
      player_ai_summary_cache: createQueryChain(),
      global_benchmarks: createQueryChain({data: [], error: null}),
      benchmark_stats_by_tier_v2: createQueryChain({data: null, error: null}),
    }) });
    const response = await aiSummaryPOST(createRequest({ matchIds: ["audit-weapon"], nickname: "Player_A", platform: "kakao", force: true }));
    const visuals = parseSummaryNdjson(await response.text()).find(record => record.type === "visuals")?.data;
    expect(response.status).toBe(200);
    expect(visuals.roleInfo.signatureWeapon).toBe("M416");
    expect(visuals.roleInfo.signatureWeaponStats.dbnos).toBe(1);
  });
});


describe("AI 캐시와 제공자 키 장애", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("GOOGLE_GEMINI_API_KEY", ""); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("검증된 단일 경기 캐시는 AI 키 없이 제공한다", async () => {
    const cache = createQueryChain({ data: { ai_result: { text: "cached-player-a-analysis" } }, error: null });
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("cache-no-key"), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ processed_match_telemetry: telemetry, match_ai_coaching_cache: cache }) });
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", matchData: { matchId: "cache-no-key" } }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("cached-player-a-analysis");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("검증된 스쿼드 캐시는 AI 키 없이 제공한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    const cache = createQueryChain({ data: { ai_result: { coaching: "확인된 팀 기록" } }, error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: cache }) });
    const response = await aiSquadPOST(createRequest({ nickname: "Player_A", platform: "kakao", groupKey: "alpha,beta" }));
    expect(response.status).toBe(200);
    expect(cache.maybeSingle).toHaveBeenCalled();
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("유효한 캐시가 없으면 AI 키가 필요하다", async () => {
    const telemetry = createQueryChain({ data: createCanonicalAnalyzeRow("miss-no-key"), error: null });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ processed_match_telemetry: telemetry, match_ai_coaching_cache: createQueryChain() }) });
    const response = await aiAnalyzePOST(createRequest({ nickname: "Player_A", platform: "kakao", matchData: { matchId: "miss-no-key" } }));
    expect(response.status).toBe(500);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });
});

describe("스쿼드 생성 토큰 추정", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("GOOGLE_GEMINI_API_KEY", "test-key"); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("후보 답변과 thinking 토큰을 함께 기록한다", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(canonicalSquadAnalysis);
    mockSquadStreamText(JSON.stringify({
      squadGrade: "A", summary: "확인된 기록", strength: "관측된 팀 기록입니다.", weakness: "", coaching: "",
      memberFeedbacks: [{ name: "Alpha", praise: "확인된 기록입니다.", fault: "", advice: "" }],
      overallOpinion: "확인된 팀 기록을 점검하세요.",
    }), { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 30 });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: createSupabaseMock({ squad_ai_coaching_cache: createQueryChain() }) });
    const response = await aiSquadPOST(createRequest({ groupKey: "alpha,beta", nickname: "Player_A", platform: "kakao" }));
    expect(response.status).toBe(200);
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", expect.any(String), 10, 50, "squad", expect.any(Object));
  });
});

describe("AI 생성 차단 스위치·계측 로그·선제 지표 보류", () => {
  beforeEach(() => {
    roleReferenceState.version = 1;
    roleClassifierState.verdictDetail = null;
    roleClassifierState.title = null;
    roleClassifierState.evidenceNote = null;
    roleClassifierState.optionCalls = [];
    vi.clearAllMocks();
    process.env.GOOGLE_GEMINI_API_KEY = "test-gemini-key";
    mockWithAuthGuard.mockResolvedValue({
      user: { id: "user-1" },
      supabaseAdmin: createSupabaseMock({}),
    });
    mockGetSquadAnalysisData.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function singleSummaryTelemetry(matchId: string, overrides: Record<string, any> = {}) {
    return createQueryChain({
      data: [{ match_id: matchId, player_id: "player_a", platform: "kakao", data: { fullResult: createSummaryMatch(matchId, overrides) } }],
      error: null,
    });
  }

  it("ai-summary 생성 차단 시 Gemini 없이 사실 카드만 응답하고 캐시에 쓰지 않는다", async () => {
    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "true");
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: singleSummaryTelemetry("switch-miss"),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: ["switch-miss"],
      nickname: "Player_A",
      platform: "kakao",
      summaryContractVersion: 2,
    }));
    const records = parseSummaryNdjson(await response.text());

    expect(response.status).toBe(200);
    expect(records.map((record) => record.type)).toEqual(["visuals", "cards", "error", "done"]);
    expect(records[2]).toMatchObject({ errorCode: "PUBG_AI_GENERATION_DISABLED", retryable: false });
    expect(records[3]).toMatchObject({ valid: false, errorCode: "PUBG_AI_GENERATION_DISABLED", retryable: false });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(summaryCache.upsert).not.toHaveBeenCalled();
  });

  it("ai-summary 생성 차단이어도 기존 요약 캐시 적중은 final을 그대로 돌려준다", async () => {
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: singleSummaryTelemetry("switch-hit"),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });
    const body = { matchIds: ["switch-hit"], nickname: "Player_A", platform: "kakao" };

    const firstResponse = await aiSummaryPOST(createRequest({ ...body, force: true }));
    await firstResponse.text();
    const firstHash = summaryCache.upsert.mock.calls[0]?.[0]?.match_ids_hash;
    configureSummaryCacheHitForHash(summaryCache, firstHash);
    mockGenerateContentStream.mockClear();

    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "true");
    const secondResponse = await aiSummaryPOST(createRequest(body));
    const records = parseSummaryNdjson(await secondResponse.text());

    expect(records.map((record) => record.type)).toEqual(["visuals", "final", "done"]);
    expect(records[2]).toMatchObject({ valid: true });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-analyze 생성 차단 시 캐시가 없으면 Gemini 없이 503과 차단 코드를 반환한다", async () => {
    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "true");
    const matchCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow("switch-analyze"), error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: {
        matchId: "switch-analyze",
        stats: { kills: 1, assists: 0, DBNOs: 1, damageDealt: 100, winPlace: 10, timeSurvived: 600 },
      },
    }));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_GENERATION_DISABLED", retryable: false });
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-analyze 생성 차단이어도 기존 단일 경기 코칭 캐시 적중은 그대로 반환한다", async () => {
    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "true");
    const matchCache = createQueryChain({
      data: { ai_result: { text: "cached-while-disabled" } },
      error: null,
    });
    const supabase = createSupabaseMock({
      match_ai_coaching_cache: matchCache,
      processed_match_telemetry: createQueryChain({ data: createCanonicalAnalyzeRow("switch-analyze-hit"), error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiAnalyzePOST(createRequest({
      nickname: "Player_A",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: {
        matchId: "switch-analyze-hit",
        stats: { kills: 1, assists: 0, DBNOs: 1, damageDealt: 100, winPlace: 10, timeSurvived: 600 },
      },
    }));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("cached-while-disabled");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("ai-summary는 요청 결과마다 단계별 계측 로그 한 줄을 남기고 닉네임을 넣지 않는다", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain({ data: null, error: null });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: singleSummaryTelemetry("timing-ok"),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ["timing-ok"], nickname: "Player_A", platform: "kakao" }));
    await response.text();

    const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"kind":"ai-route-timing"'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("Player_A");
    const timing = JSON.parse(lines[0]);
    expect(timing).toMatchObject({ kind: "ai-route-timing", route: "summary", outcome: "success" });
    expect(timing.requestId).toEqual(expect.any(String));
    expect(Object.keys(timing.stages)).toEqual(expect.arrayContaining([
      "auth", "privateGuard", "processedLookup", "benchmark", "promptBuild", "cacheLookup",
      "geminiFirstPart", "geminiTotal", "persist", "total",
    ]));
    expect(timing.stages.cacheLookup).toEqual({ ms: expect.any(Number), result: "miss" });
    expect(timing.stages.persist).toEqual({ ms: expect.any(Number), status: "ok" });
    expect(timing.attempts).toEqual([{ model: "gemini-3.5-flash-lite", outcome: "ok", ms: expect.any(Number) }]);
    info.mockRestore();
  });

  it("ai-summary 캐시 저장 실패는 console.error로 올리고 계측 로그 persist 상태를 failed로 남긴다", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockSummaryGeminiResponse();
    const summaryCache = createQueryChain({ data: null, error: { message: "summary cache write rejected" } });
    const supabase = createSupabaseMock({
      player_ai_summary_cache: summaryCache,
      processed_match_telemetry: singleSummaryTelemetry("timing-persist-fail"),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({ matchIds: ["timing-persist-fail"], nickname: "Player_A", platform: "kakao", force: true }));
    const records = parseSummaryNdjson(await response.text());

    expect(records.map((record) => record.type)).toContain("done");
    expect(error).toHaveBeenCalledWith("[AI-SUMMARY] Failed to write cache to DB:", "summary cache write rejected");
    const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"kind":"ai-route-timing"'));
    expect(JSON.parse(lines[0]).stages.persist).toMatchObject({ status: "failed" });
    info.mockRestore();
    error.mockRestore();
  });

  it.each([
    [5, ["reactionSec"]],
    [4, ["reactionSec"]],
  ])("ai-summary는 계산 %s 경기가 있어도 반응 시간만 보류하고 선제 타격은 칭호 판정에 쓴다", async (calculationVersion, expectedPending) => {
    mockSummaryGeminiResponse();
    const supabase = createSupabaseMock({
      player_ai_summary_cache: createQueryChain({ data: null, error: null }),
      processed_match_telemetry: singleSummaryTelemetry(`role-calc-${calculationVersion}`, { calculationVersion }),
      benchmark_stats_by_tier_v2: createQueryChain({ data: null, error: null }),
    });
    mockWithAuthGuard.mockResolvedValue({ user: { id: "user-1" }, supabaseAdmin: supabase });

    const response = await aiSummaryPOST(createRequest({
      matchIds: [`role-calc-${calculationVersion}`],
      nickname: "Player_A",
      platform: "kakao",
      force: true,
    }));
    await response.text();

    const options = roleClassifierState.optionCalls.at(-1) as { pendingReferenceMetrics?: string[] } | undefined;
    expect(options?.pendingReferenceMetrics).toEqual(expectedPending);
  });
});
