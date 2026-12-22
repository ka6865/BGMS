import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_SQUAD_CACHE_VERSION, GEMINI_MODELS_TO_TRY } from "@/lib/pubg-analysis/constants";
import { COACHING_JUDGMENT_WITHHELD } from "@/lib/pubg-analysis/aiCoachingQuality";
import { SQUAD_SPICY_PASS_LINES } from "@/lib/pubg-analysis/squadAiPolicy";

const mockAfter = vi.hoisted(() => vi.fn());
vi.mock("next/server", async importOriginal => ({ ...(await importOriginal<typeof import("next/server")>()), after: mockAfter }));

type StreamScript =
  | { kind: "ok"; text: string; usage?: { inputTokens: number; outputTokens: number } | null }
  | { kind: "error"; error: Error }
  | { kind: "error-mid"; partial: string; error: Error }
  | { kind: "error-after-start"; error: Error }
  | { kind: "hang" };

const {
  mockWithAuthGuard,
  mockGetSquadAnalysisData,
  mockTrackAiUsage,
  mockTrackAiFailure,
  mockBlockPrivatePlayer,
  mockStreamText,
  streamScripts,
  streamCalls,
} = vi.hoisted(() => {
  const streamScripts: StreamScript[] = [];
  const streamCalls: Array<{ modelName: string; prompt: string; system: string; abortSignal?: AbortSignal }> = [];
  const mockStreamText = vi.fn((options: any) => {
    streamCalls.push({
      modelName: options.model.modelName,
      prompt: options.prompt,
      system: options.system,
      abortSignal: options.abortSignal,
    });
    const script: StreamScript = streamScripts.shift() ?? { kind: "error", error: new Error("no scripted model response") };
    let resolveUsage: (usage: unknown) => void = () => undefined;
    const usage = new Promise((resolve) => { resolveUsage = resolve; });
    const stream = (async function* () {
      if (script.kind === "error") {
        resolveUsage(undefined);
        yield { type: "error", error: script.error };
        return;
      }
      if (script.kind === "hang") {
        await new Promise(() => undefined);
        return;
      }
      yield { type: "start-step" };
      if (script.kind === "error-after-start") {
        resolveUsage(undefined);
        yield { type: "error", error: script.error };
        return;
      }
      if (script.kind === "error-mid") {
        yield { type: "text-delta", text: script.partial };
        resolveUsage(undefined);
        yield { type: "error", error: script.error };
        return;
      }
      yield { type: "text-delta", text: script.text };
      resolveUsage(script.usage === null ? undefined : script.usage ?? { inputTokens: 1, outputTokens: 1 });
    })();
    return { stream, usage };
  });
  return {
    mockWithAuthGuard: vi.fn(),
    mockGetSquadAnalysisData: vi.fn(),
    mockTrackAiUsage: vi.fn(),
    mockTrackAiFailure: vi.fn(),
    mockBlockPrivatePlayer: vi.fn(),
    mockStreamText,
    streamScripts,
    streamCalls,
  };
});

vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("ai")>()), streamText: mockStreamText }));
vi.mock("@ai-sdk/google", () => ({ createGoogle: () => (modelName: string) => ({ modelName }) }));
vi.mock("@/utils/supabase/guard", () => ({ withAuthGuard: mockWithAuthGuard }));
vi.mock("@/lib/pubg-analysis/squadAnalysis", () => ({ getSquadAnalysisData: mockGetSquadAnalysisData }));
vi.mock("@/lib/pubg-analysis/aiUsageTracker", () => ({ trackAiUsage: mockTrackAiUsage, trackAiFailure: mockTrackAiFailure }));
vi.mock("@/lib/pubg/privatePlayerGuard", () => ({ blockPrivatePlayer: mockBlockPrivatePlayer }));

import { POST as aiSquadPOST } from "@/app/api/pubg/ai-squad/route";

function recentIso(minutesAgo: number) {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

function squadFixture(overrides: Record<string, unknown> = {}) {
  return {
    groupKey: "alpha,beta",
    teamMode: "squad",
    matchCount: 3,
    latestMatchCount: 3,
    bestMatchCount: 3,
    selectedMatchIds: ["match-3", "match-2", "match-1"],
    matchesSummary: [
      { matchId: "match-3", mapName: "Baltic_Main", winPlace: 1, createdAt: recentIso(1) },
      { matchId: "match-2", mapName: "Baltic_Main", winPlace: 2, createdAt: recentIso(2) },
      { matchId: "match-1", mapName: "Baltic_Main", winPlace: 4, createdAt: recentIso(3) },
    ],
    stats: {
      avgIsolation: 1.5,
      avgTradeLatency: 8000,
      // 실제 집계는 백업 속도와 같은 표본을 함께 준다. 표본이 있어야 백업 문장이 평가된다.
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
    ...overrides,
  };
}

function cacheChain(result: { data: unknown; error: unknown } = { data: null, error: null }) {
  const chain: any = {};
  for (const method of ["select", "eq", "abortSignal"]) chain[method] = vi.fn(() => chain);
  chain.maybeSingle = vi.fn(async () => result);
  chain.upsert = vi.fn(() => Promise.resolve({ error: null }));
  return chain;
}

function mockSquadSupabase(cache: ReturnType<typeof cacheChain>) {
  mockWithAuthGuard.mockResolvedValue({
    user: { id: "user-1" },
    supabaseAdmin: { from: vi.fn((table: string) => {
      if (table !== "squad_ai_coaching_cache") throw new Error(`unexpected table ${table}`);
      return cache;
    }) },
  });
}

function squadRequest(body: Record<string, unknown> = {}, signal?: AbortSignal) {
  return new Request("http://localhost/api/pubg/ai-squad", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ groupKey: "alpha,beta", nickname: "Player_A", platform: "steam", coachingStyle: "spicy", ...body }),
    signal,
  });
}

const modelResult = {
  squadGrade: "A",
  summary: "대열을 유지하며 교전 순서를 맞췄습니다.",
  strength: "백업 기록이 안정적입니다.",
  weakness: "간격이 벌어진 구간이 있습니다.",
  coaching: "함께 진입하는 순서를 정하세요.",
  memberFeedbacks: [{ name: "Player_A", praise: "진입을 맡았습니다.", fault: "기록이 부족해 판단을 보류합니다.", advice: "팀과 함께 움직이세요." }],
  overallOpinion: "다음 경기에서도 같은 순서를 이어가세요.",
};

async function waitForStreamCall(count: number) {
  for (let index = 0; index < 200 && streamCalls.length < count; index += 1) await Promise.resolve();
  expect(streamCalls.length).toBeGreaterThanOrEqual(count);
}

describe("AI squad route stability", () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    streamScripts.length = 0;
    streamCalls.length = 0;
    vi.stubEnv("GOOGLE_GEMINI_API_KEY", "test-key");
    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "");
    mockBlockPrivatePlayer.mockResolvedValue(null);
    mockGetSquadAnalysisData.mockResolvedValue(squadFixture());
    infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("사용량 저장이 끝나기 전에 결과를 캐시하고 응답하되 저장 작업은 after로 유지한다", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mockTrackAiUsage.mockReturnValueOnce(gate);
    streamScripts.push({ kind: "ok", text: JSON.stringify(modelResult) });
    const cache = cacheChain();
    mockSquadSupabase(cache);
    const pending = aiSquadPOST(squadRequest());
    try {
      await vi.waitFor(() => expect(cache.upsert).toHaveBeenCalledTimes(1));
      expect((await pending).status).toBe(200);
      expect(mockAfter).toHaveBeenCalledTimes(1);
      expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    await mockAfter.mock.calls[0][0];
  });

  it("결산 카드는 응답에만 붙이고 AI 캐시와 캐시 키를 바꾸지 않는다", async () => {
    const member = (name: string, kills: number) => ({ name, repeats: { short: 0, empty: 0, measured: 3, longCount: 0, longDamage: 0 },
      highlight: `이번 3판 최고 기록은 에란겔 치킨 판에서 ${kills}킬.`, knocks: 0, assists: 0, kills, damage: 900, revives: 0, played: 3, survived: 3, avgSurvival: 900 });
    const review = { members: [member("Player_A", 8), member("Beta", 5)], clip: null, stories: [], links: [], runnerUp: null };
    const base = squadFixture({ review });
    const run = async (recapFacts: unknown, cachedResult: unknown = null) => {
      mockGetSquadAnalysisData.mockResolvedValue({ ...base, recapFacts });
      const cache = cacheChain({ data: cachedResult ? { ai_result: cachedResult } : null, error: null });
      mockSquadSupabase(cache);
      const body = await (await aiSquadPOST(squadRequest())).json();
      return { body, saved: cache.upsert.mock.calls[0]?.[0], hash: cache.eq.mock.calls.find(([column]: [string]) => column === "match_ids_hash")[1] };
    };
    streamScripts.push({ kind: "ok", text: JSON.stringify(modelResult) });
    const fresh = await run({ damageTrend: [], revivesComplete: false });
    expect(fresh.body.recap.rows[0]).toMatchObject({ title: "오늘의 주인공", name: "Player_A" });
    expect(fresh.saved.ai_result).not.toHaveProperty("recap");
    const hit = await run({ damageTrend: [], revivesComplete: false }, fresh.saved.ai_result);
    expect(hit.body).toEqual(fresh.body);
    const changed = await run({ damageTrend: [{ name: "Beta", previous: 100, recent: 200, basis: "detail" }], revivesComplete: true }, fresh.saved.ai_result);
    expect(changed.hash).toBe(fresh.hash);
    expect(changed.body.recap.rows.map((row: { title: string }) => row.title)).toContain("인간 패치노트");
    expect(streamCalls).toHaveLength(1);
  });

  it("moves to the next model when the first model fails before its response starts, then persists the second model's result", async () => {
    streamScripts.push({ kind: "error", error: new Error("gemini unavailable") }, {
      kind: "ok", text: JSON.stringify(modelResult), usage: { inputTokens: 12, outputTokens: 34 },
    });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const response = await aiSquadPOST(squadRequest());
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({ squadGrade: "A", summary: modelResult.summary });
    expect(streamCalls.map(call => call.modelName)).toEqual(GEMINI_MODELS_TO_TRY.slice(0, 2));
    expect(cache.upsert).toHaveBeenCalledTimes(1);
    expect(cache.upsert.mock.calls[0][0]).toMatchObject({ prompt_version: AI_SQUAD_CACHE_VERSION });
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", GEMINI_MODELS_TO_TRY[1], 12, 34, "squad", expect.any(Object));
  });

  it("start-step 직후 과부하 error part면 다음 모델로 넘어간다", async () => {
    streamScripts.push({ kind: "error-after-start", error: new Error("This model is currently experiencing high demand.") }, {
      kind: "ok", text: JSON.stringify(modelResult),
    });
    mockSquadSupabase(cacheChain());

    const response = await aiSquadPOST(squadRequest());
    const json = await response.json();

    expect(json).toMatchObject({ summary: modelResult.summary });
    expect(streamCalls.map(call => call.modelName)).toEqual(GEMINI_MODELS_TO_TRY.slice(0, 2));
  });

  it.each(["spicy", "mild"] as const)("새 응답과 캐시 두 번 읽기의 약점·총평·개인 칭찬이 같다 (%s)", async (coachingStyle) => {
    const profiles = [
      { name: "Player_A", totalKills: 2, shares: { damage: 10, kill: 13 }, records: null },
      { name: "Beta", totalKills: 7, shares: { damage: 47, kill: 47 }, records: null },
      { name: "Gamma", totalKills: 3, shares: { damage: 23, kill: 20 }, records: null },
      { name: "Delta", totalKills: 3, shares: { damage: 20, kill: 20 }, records: null },
    ];
    for (const scenario of ["gap", "none", "wins", "same", "opposite"]) {
      const stats = { avgIsolation: 1.5, ...(scenario === "gap" ? { totalTradeableKnocks: 20, totalTradeableTradeKills: 2 }
        : scenario === "same" || scenario === "opposite" ? { avgTradeLatency: scenario === "same" ? 5000 : 15000, totalTradeKills: 5 } : {}) };
      const fixture = squadFixture({
        stats, scores: {}, squadGrade: null, roleProfiles: profiles,
        benchmarkStats: { avgTradeableTradeRate: 30, avgTradeLatency: 10000 },
        recordedSummary: { matches: Array.from({ length: scenario === "gap" || scenario === "none" ? 3 : 5 }, (_, index) => ({ matchId: `recorded-${index}`, winPlace: scenario === "wins" ? 1 : scenario === "same" || scenario === "opposite" ? (index === 0 ? 1 : 4) : 4 })) },
      });
      mockGetSquadAnalysisData.mockResolvedValue(fixture);
      const generated = { ...modelResult, summary: "기록 요약", strength: "", weakness: "", coaching: "", overallOpinion: "기록 요약",
        memberFeedbacks: profiles.map(({ name }) => ({ name, praise: "딜 99%·킬 99%로 화력의 한 축을 맡았네", fault: "", advice: "" })) };
      streamScripts.push({ kind: "ok", text: JSON.stringify(generated) });
      const freshCache = cacheChain();
      mockSquadSupabase(freshCache);
      const response = await aiSquadPOST(squadRequest({ coachingStyle }));
      expect(response.status).toBe(200);
      const fresh = await response.json();
      expect(freshCache.upsert.mock.calls[0][0].ai_result).toEqual(fresh);
      // 낮은 비중은 칭찬할 재료가 아니라 칭찬 칸을 비운다.
      expect(fresh.memberFeedbacks[0].praise).toBe("");
      expect(fresh.memberFeedbacks[2].praise).toBe(coachingStyle === "spicy" ? "팀 딜 23%와 킬 20%를 기록했네." : "팀 딜 23%와 킬 20%를 기록했습니다.");
      expect(fresh.memberFeedbacks[1].praise).toMatch(/47%.*화력/);
      if (scenario === "gap" && coachingStyle === "spicy") {
        expect(fresh.weakness).toContain("복수 성공률 10%");
        expect(fresh.coaching).toMatch(/면.*점검/);
      } else if (scenario === "opposite" && coachingStyle === "spicy") {
        expect(fresh.weakness).toContain("평균보다 느려.");
        expect(fresh.coaching).toMatch(/면.*확인/);
      } else {
        expect(fresh.weakness).toBe("");
        if (scenario === "wins") expect(fresh.coaching).toContain("우승한 판");
        else if (scenario === "same") expect(fresh.coaching).toContain("복수 처치");
        else expect(fresh.coaching).toBe("");
      }
      if (scenario === "wins") expect(fresh.overallOpinion).toContain("최근 5경기에서 우승 5회");
      if (scenario === "opposite" && coachingStyle === "spicy") {
        // 서버가 약점 칸에 쓴 느린 백업 사실은 총평에서 다시 말하지 않는다.
        expect(fresh.overallOpinion).not.toContain("평균보다 느려");
        expect(fresh.overallOpinion).toContain("우승 1회");
      } else if (scenario === "same" || scenario === "opposite") {
        expect(fresh.overallOpinion).toMatch(scenario === "same" ? /(?:했|빨랐)고/ : /지만/);
        // 우승 수와 기준이 달라 보이지 않게 전체 경기 수를 함께 밝힌다.
        expect(fresh.overallOpinion).toContain("최근 5경기 중 상세 분석 가능한 3경기 기준");
      }
      if (scenario === "none" && coachingStyle === "spicy") expect(fresh.overallOpinion).toBe("기록부는 여기까지야.");
      const callsAfterFresh = streamCalls.length;
      for (let read = 0; read < 2; read += 1) {
        const cached = cacheChain({ data: { ai_result: read === 0 ? generated : fresh }, error: null });
        mockSquadSupabase(cached);
        const hit = await aiSquadPOST(squadRequest({ coachingStyle }));
        expect(hit.status).toBe(200);
        expect(await hit.json()).toEqual(fresh);
        expect(cached.upsert).not.toHaveBeenCalled();
      }
      expect(streamCalls).toHaveLength(callsAfterFresh);
    }
  });

  it("treats a first-part timeout as a model failure and gives the next model the same first-part budget", async () => {
    vi.useFakeTimers();
    streamScripts.push({ kind: "hang" }, { kind: "ok", text: JSON.stringify(modelResult) });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const responsePromise = aiSquadPOST(squadRequest());
    await waitForStreamCall(1);
    const firstSignal = streamCalls[0].abortSignal;
    await vi.advanceTimersByTimeAsync(8_100);
    const response = await responsePromise;

    expect(firstSignal?.aborted).toBe(true);
    expect(response.status).toBe(200);
    expect(streamCalls.map(call => call.modelName)).toEqual(GEMINI_MODELS_TO_TRY.slice(0, 2));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("스트림 도중 오류가 나면 부분 응답을 버리고 다음 모델의 완성본만 저장한다", async () => {
    streamScripts.push({ kind: "error-mid", partial: "{\"squadGrade\":\"A\",", error: new Error("stream reset") }, {
      kind: "ok", text: JSON.stringify(modelResult),
    });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const response = await aiSquadPOST(squadRequest());
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({ squadGrade: "A", summary: modelResult.summary });
    expect(streamCalls.map(call => call.modelName)).toEqual(GEMINI_MODELS_TO_TRY.slice(0, 2));
    expect(cache.upsert).toHaveBeenCalledTimes(1);
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", GEMINI_MODELS_TO_TRY[1], 1, 1, "squad", expect.any(Object));
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
  });

  it("모든 모델이 도중에 끊기면 부분 결과를 저장하지 않고 사실만 반환한다", async () => {
    for (const model of GEMINI_MODELS_TO_TRY) streamScripts.push({ kind: "error-mid", partial: "{", error: new Error(model) });
    const cache = cacheChain();
    mockSquadSupabase(cache);
    const json = await (await aiSquadPOST(squadRequest())).json();
    expect(json).toMatchObject({ mode: "facts_only", aiInterpretation: false, errorCode: "PUBG_AI_SQUAD_FACTS_ONLY", reason: "provider", retryable: true });
    expect(streamCalls).toHaveLength(GEMINI_MODELS_TO_TRY.length);
    expect(cache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "All Gemini models failed to respond", expect.objectContaining({ errorCode: "model" }));
  });

  it("returns facts-only with reason timeout and records a timeout code when every model misses its first part", async () => {
    vi.useFakeTimers();
    for (let index = 0; index < GEMINI_MODELS_TO_TRY.length; index += 1) streamScripts.push({ kind: "hang" });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const responsePromise = aiSquadPOST(squadRequest());
    await waitForStreamCall(1);
    await vi.advanceTimersByTimeAsync(31_000);
    const response = await responsePromise;

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "facts_only", reason: "timeout", errorCode: "PUBG_AI_SQUAD_FACTS_ONLY" });
    expect(streamCalls).toHaveLength(GEMINI_MODELS_TO_TRY.length);
    expect(cache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "Squad Gemini models timed out", expect.objectContaining({ errorCode: "timeout" }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses to call any model below three matches and never reads the cache for that case", async () => {
    mockGetSquadAnalysisData.mockResolvedValue(squadFixture({
      matchCount: 2,
      selectedMatchIds: ["match-2", "match-1"],
      matchesSummary: [
        { matchId: "match-2", mapName: "Baltic_Main", winPlace: 2, createdAt: recentIso(1) },
        { matchId: "match-1", mapName: "Baltic_Main", winPlace: 4, createdAt: recentIso(2) },
      ],
    }));
    const cache = cacheChain({ data: { ai_result: modelResult }, error: null });
    mockSquadSupabase(cache);

    const response = await aiSquadPOST(squadRequest());

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_SQUAD_TOO_FEW_MATCHES", retryable: false, minMatchCount: 3, matchCount: 2 });
    expect(streamCalls).toHaveLength(0);
    expect(cache.maybeSingle).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "squad matches below the AI minimum", expect.objectContaining({ errorCode: "too_few_matches" }));
  });

  it("generates with exactly three matches", async () => {
    streamScripts.push({ kind: "ok", text: JSON.stringify(modelResult) });
    mockSquadSupabase(cacheChain());

    const response = await aiSquadPOST(squadRequest());

    expect(response.status).toBe(200);
    expect(streamCalls).toHaveLength(1);
  });

  it("records a generated result with zero tokens when the provider omits usage", async () => {
    streamScripts.push({ kind: "ok", text: JSON.stringify(modelResult), usage: null });
    mockSquadSupabase(cacheChain());

    const response = await aiSquadPOST(squadRequest());

    expect(response.status).toBe(200);
    expect(mockTrackAiUsage).toHaveBeenCalledTimes(1);
    expect(mockTrackAiUsage).toHaveBeenCalledWith("user-1", GEMINI_MODELS_TO_TRY[0], 0, 0, "squad", expect.any(Object));
    expect(mockTrackAiFailure).not.toHaveBeenCalled();
  });

  it("with the operator switch on, serves a cache hit but calls no model on a miss", async () => {
    vi.stubEnv("PUBG_AI_GENERATION_DISABLED", "true");
    const hitCache = cacheChain({ data: { ai_result: modelResult }, error: null });
    mockSquadSupabase(hitCache);
    const hit = await aiSquadPOST(squadRequest());
    expect(hit.status).toBe(200);
    expect(await hit.json()).toMatchObject({ squadGrade: "A" });
    expect(streamCalls).toHaveLength(0);

    const missCache = cacheChain();
    mockSquadSupabase(missCache);
    const miss = await aiSquadPOST(squadRequest());
    expect(miss.status).toBe(200);
    expect(await miss.json()).toMatchObject({ mode: "facts_only", reason: "disabled", errorCode: "PUBG_AI_SQUAD_FACTS_ONLY" });
    expect(streamCalls).toHaveLength(0);
    expect(missCache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "AI generation is disabled by operator switch", expect.objectContaining({ errorCode: "generation_disabled" }));
  });

  it("applies the squad ability guard to cached results and strips unmeasured shooting or brain claims", async () => {
    const cached = {
      ...modelResult,
      summary: "팀 기여가 큽니다. 에임이 좋습니다. 백업 반응 속도는 8초입니다.",
      memberFeedbacks: [{ name: "Player_A", praise: "뇌 빼고 배그함? 손가락 압수 마렵다.", fault: "기록이 부족해 판단을 보류합니다.", advice: "명중률을 올리세요." }],
    };
    mockSquadSupabase(cacheChain({ data: { ai_result: cached }, error: null }));

    const response = await aiSquadPOST(squadRequest());
    const text = JSON.stringify(await response.json());

    expect(response.status).toBe(200);
    expect(text).not.toMatch(/에임|명중률|뇌|손가락/);
    expect(text).toContain("팀 기여가 큽니다.");
    expect(text).toContain("백업 반응 속도는 8초입니다.");
    // 기본 매운맛은 보류 문장을 넘김 문장으로 바꾼다.
    expect(text).not.toContain(COACHING_JUDGMENT_WITHHELD);
    expect(SQUAD_SPICY_PASS_LINES.some((line) => text.includes(line))).toBe(true);
    expect(streamCalls).toHaveLength(0);

    // 다정한맛은 기존 보류 문장을 그대로 쓴다.
    mockSquadSupabase(cacheChain({ data: { ai_result: cached }, error: null }));
    const mildResponse = await aiSquadPOST(squadRequest({ coachingStyle: "mild" }));
    const mildText = JSON.stringify(await mildResponse.json());
    expect(mildResponse.status).toBe(200);
    expect(mildText).toContain(COACHING_JUDGMENT_WITHHELD);
    expect(SQUAD_SPICY_PASS_LINES.some((line) => mildText.includes(line))).toBe(false);
    expect(streamCalls).toHaveLength(0);
  });

  it("applies the same ability guard to freshly generated results before they are cached", async () => {
    streamScripts.push({ kind: "ok", text: JSON.stringify({ ...modelResult, weakness: "집중력이 떨어져 실수가 많습니다. 간격이 벌어졌습니다." }) });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const response = await aiSquadPOST(squadRequest());
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.weakness).toBe("간격이 벌어졌습니다.");
    expect(cache.upsert.mock.calls[0][0].ai_result.weakness).toBe("간격이 벌어졌습니다.");
  });

  it("stops an in-flight model call when the caller aborts and returns the aborted contract without caching", async () => {
    streamScripts.push({ kind: "hang" });
    const cache = cacheChain();
    mockSquadSupabase(cache);
    const controller = new AbortController();

    const responsePromise = aiSquadPOST(squadRequest({}, controller.signal));
    await waitForStreamCall(1);
    controller.abort();
    const response = await responsePromise;

    expect(streamCalls[0].abortSignal?.aborted).toBe(true);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ errorCode: "PUBG_AI_SQUAD_ABORTED", retryable: true });
    expect(streamCalls).toHaveLength(1);
    expect(cache.upsert).not.toHaveBeenCalled();
  });

  it("returns facts-only when the model output is not parseable JSON and does not cache it", async () => {
    streamScripts.push({ kind: "ok", text: "" , usage: { inputTokens: 5, outputTokens: 0 } });
    const cache = cacheChain();
    mockSquadSupabase(cache);

    const response = await aiSquadPOST(squadRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "facts_only", reason: "provider" });
    expect(cache.upsert).not.toHaveBeenCalled();
    expect(mockTrackAiUsage).not.toHaveBeenCalled();
    expect(mockTrackAiFailure).toHaveBeenCalledTimes(1);
    expect(mockTrackAiFailure).toHaveBeenCalledWith("user-1", "squad", "Squad AI response JSON invalid", expect.objectContaining({
      errorCode: "parse",
      modelName: GEMINI_MODELS_TO_TRY[0],
      promptTokens: 5,
      completionTokens: 0,
    }));
  });

  it("emits one structured timing line with the agreed keys and no identifiers", async () => {
    streamScripts.push({ kind: "error", error: new Error("gemini unavailable") }, { kind: "ok", text: JSON.stringify(modelResult) });
    mockSquadSupabase(cacheChain());

    await aiSquadPOST(squadRequest());

    const lines = (infoSpy.mock.calls as unknown[][])
      .map(call => String(call[0]))
      .filter((line: string) => line.includes("ai-route-timing"));
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]);
    expect(record).toMatchObject({ kind: "ai-route-timing", route: "squad", outcome: "generated" });
    expect(typeof record.requestId).toBe("string");
    expect(Object.keys(record.stages).sort()).toEqual(["auth", "cacheLookup", "dataLoad", "geminiFirstPart", "geminiTotal", "persist", "total"].sort());
    expect(record.attempts).toEqual([
      expect.objectContaining({ model: GEMINI_MODELS_TO_TRY[0], outcome: "error" }),
      expect.objectContaining({ model: GEMINI_MODELS_TO_TRY[1], outcome: "selected" }),
    ]);
    expect(lines[0]).not.toContain("Player_A");
    expect(lines[0]).not.toContain("alpha,beta");
    expect(lines[0]).not.toContain("steam");
  });
});
