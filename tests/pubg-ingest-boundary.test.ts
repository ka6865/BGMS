import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistMatchAnalysisResult } from "@/lib/pubg-analysis/persistMatchAnalysis";
import { noteDatabaseAvailable } from "@/lib/pubg/databaseCircuitBreaker";
import { buildTelemetryCacheKey, buildTelemetryPlayerKey } from "@/lib/pubg-analysis/telemetryCacheKey.server";
import {
  ANALYSIS_CALCULATION_VERSION, LATEST_SUPPORTED_CALCULATION_VERSION,
  POPULATION_EVIDENCE_VERSION,
  RESULT_VERSION,
  TELEMETRY_VERSION,
} from "@/lib/pubg-analysis/constants";
import { BENCHMARK_FILTER_VERSION } from "@/lib/pubg-analysis/benchmarkLookup";
import { evaluateMatchEligibility } from "@/lib/pubg-analysis/matchEligibility";

const {
  mockCreateClient,
  mockDeleteObjectsFromR2,
  mockDownloadFromR2,
  mockBuildBenchmarkRow,
  mockUploadToR2,
  mockUploadRecoveryObjectToR2,
  mockAnalysisEngine,
  mockAfter,
  mockEngineRun,
  mockFetchTierBenchmarkStats,
  mockFrom,
  mockGlobalBenchmarkMaybeSingle,
  mockHistoryMaybeSingle,
  mockPersistRetainedPerformance,
  mockPersistMatchAnalysis,
  mockProcessedTelemetryAbortSignal,
  mockProcessedTelemetryMaybeSingle,
  mockProcessedTelemetryRetry,
  mockRpc,
  mockReportPubgApiError,
  mockIsR2Configured,
  mockSupabase,
} = vi.hoisted(() => {
  const mockEngineRun = vi.fn();
  const mockDownloadFromR2 = vi.fn().mockResolvedValue(null);
  const mockUploadToR2 = vi.fn().mockResolvedValue(undefined);
  const mockUploadRecoveryObjectToR2 = vi.fn().mockResolvedValue({
    key: "telemetry-map/v61/steam/match-behavior-1/36fc7d6d9379958f66ea1698a7eec0d1/lite.json",
    etag: '"recovery-etag"',
    bodySha256: "a".repeat(64),
  });
  const mockDeleteObjectsFromR2 = vi.fn().mockResolvedValue({
    deletedCount: 1,
    plannedCount: 1,
    blocked: [],
    failed: [],
    dryRun: false,
  });
  const mockBuildBenchmarkRow = vi.fn((input: any) => ({
    match_id: input?.matchId ?? "match-behavior-1",
    platform: input?.platform ?? "steam",
    player_id: input?.playerNickname ?? "playerone",
    game_mode: "squad-fpp",
    match_type: "official",
    tier: "B",
    filter_version: BENCHMARK_FILTER_VERSION,
    population_evidence_version: POPULATION_EVIDENCE_VERSION,
  }));
  const mockAfter = vi.fn();
  const mockIsR2Configured = vi.fn(() => true);
  const mockAnalysisEngine = vi.fn(function MockAnalysisEngine() {
    return { run: mockEngineRun };
  });
  const mockFetchTierBenchmarkStats = vi.fn().mockResolvedValue({});
  const mockProcessedTelemetryMaybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  const mockHistoryMaybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  const mockPersistRetainedPerformance = vi.fn().mockResolvedValue(true);
  const globalBenchmarkFilters: Record<string, unknown> = {};
  const globalBenchmarkSnapshot = Object.fromEntries([
    "damage", "kills", "win_place", "map_name", "counter_latency_ms", "initiative_rate",
    "revive_rate", "is_crossfire", "utility_count", "smoke_count", "frag_count",
    "pressure_index", "enemy_death_distance", "survival_time", "isolation_index",
    "min_dist", "height_diff", "smoke_rate", "trade_rate", "solo_kill_rate",
    "reversal_rate", "duel_win_rate", "trade_latency_ms", "lethal_throw_count",
    "score", "combat_score", "tactical_score", "survival_score", "supp_count",
    "team_wipes", "death_phase", "source",
  ].map((column) => [column, null] as const));
  const mockGlobalBenchmarkMaybeSingle = vi.fn(() => Promise.resolve({
    data: {
      ...globalBenchmarkSnapshot,
      id: 1,
      match_id: globalBenchmarkFilters.match_id ?? "match-behavior-1",
      player_id: globalBenchmarkFilters.player_id ?? "playerone",
      platform: globalBenchmarkFilters.platform ?? "steam",
      game_mode: "squad-fpp",
      match_type: "official",
      tier: "B",
      filter_version: null,
      population_evidence_version: null,
    },
    error: null,
  }));
  const mockProcessedTelemetryAbortSignal = vi.fn();
  const mockProcessedTelemetryRetry = vi.fn();
  const mockRpc = vi.fn<(name: string, params?: unknown) => Promise<any>>((name: string) => Promise.resolve({
    data: name === "claim_telemetry_cache_write" || name === "claim_telemetry_cache_recovery_write"
      ? true
      : name === "finalize_telemetry_cache_recovery"
        ? { ok: true, code: "finalized" }
        : null,
    error: null,
  }));
  const mockFrom = vi.fn((table: string) => {
    if (table === "hotdrop_current_season") {
      const query = {
        select: () => query,
        order: () => query,
        limit: () => query,
        retry: () => query,
        abortSignal: () => query,
        maybeSingle: async () => ({ data: { season: "division.bro.official.pc-2018-42" }, error: null }),
      };
      return query;
    }
    if (table === "global_benchmarks") {
      const query = {
        select: vi.fn(),
        eq: vi.fn(),
        retry: vi.fn(),
        abortSignal: vi.fn(),
        maybeSingle: mockGlobalBenchmarkMaybeSingle,
      };
      query.select.mockReturnValue(query);
      query.eq.mockImplementation((column: string, value: unknown) => {
        globalBenchmarkFilters[column] = value;
        return query;
      });
      query.retry.mockReturnValue(query);
      query.abortSignal.mockReturnValue(query);
      return query;
    }
    if (table === "processed_match_telemetry") {
      const query = {
        select: vi.fn(),
        eq: vi.fn(),
        retry: mockProcessedTelemetryRetry,
        abortSignal: mockProcessedTelemetryAbortSignal,
        maybeSingle: mockProcessedTelemetryMaybeSingle,
        limit: vi.fn(),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.retry.mockReturnValue(query);
      query.abortSignal.mockReturnValue(query);
      query.limit.mockReturnValue(query);
      return query;
    }

    if (table === "pubg_player_matches" || table === "telemetry_map_cache_entries") {
      const query: any = { select: vi.fn(), eq: vi.fn(), limit: vi.fn(), lte: vi.fn(), order: vi.fn(), abortSignal: vi.fn(), maybeSingle: mockHistoryMaybeSingle,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      for (const key of ["select", "eq", "limit", "lte", "order", "abortSignal"]) query[key].mockReturnValue(query);
      return query;
    }

    return { upsert: vi.fn().mockResolvedValue({ error: null }) };
  });
  const mockSupabase = { from: mockFrom, rpc: mockRpc };

  return {
    mockCreateClient: vi.fn(() => mockSupabase),
    mockDeleteObjectsFromR2,
    mockDownloadFromR2,
    mockBuildBenchmarkRow,
    mockUploadToR2,
    mockUploadRecoveryObjectToR2,
    mockAnalysisEngine,
    mockAfter,
    mockEngineRun,
    mockFetchTierBenchmarkStats,
    mockFrom,
    mockGlobalBenchmarkMaybeSingle,
    mockHistoryMaybeSingle,
    mockPersistRetainedPerformance,
    mockPersistMatchAnalysis: vi.fn<(...args: unknown[]) => Promise<PersistMatchAnalysisResult>>(),
    mockProcessedTelemetryAbortSignal,
    mockProcessedTelemetryMaybeSingle,
    mockProcessedTelemetryRetry,
    mockRpc,
    mockReportPubgApiError: vi.fn().mockResolvedValue(undefined),
    mockIsR2Configured,
    mockSupabase,
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

vi.mock("next/cache", () => ({
  unstable_cache: (callback: (...args: unknown[]) => unknown) => callback,
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: mockAfter };
});

vi.mock("@/lib/pubg-analysis/AnalysisEngine", () => ({
  AnalysisEngine: mockAnalysisEngine,
}));

vi.mock("@/lib/pubg-analysis/benchmarkAdapter", () => ({
  adaptBenchmark: vi.fn(() => ({})),
  adaptObservedBenchmark: vi.fn(() => null),
}));

vi.mock("@/lib/pubg-analysis/benchmarkLookup", () => ({
  BENCHMARK_FILTER_VERSION: 8,
  fetchTierBenchmarkStats: mockFetchTierBenchmarkStats,
  isCanonicalBenchmarkTier: (tier: unknown) => typeof tier === "string"
    && ["S+", "S", "A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-"].includes(tier),
}));

vi.mock("@/lib/pubg-analysis/r2Service", () => ({
  deleteObjectsFromR2: mockDeleteObjectsFromR2,
  downloadFromR2: mockDownloadFromR2,
  getPresignedUrlFromR2: vi.fn().mockResolvedValue("https://r2.example/signed"),
  isR2Configured: mockIsR2Configured,
  uploadToR2: mockUploadToR2,
  uploadRecoveryObjectToR2: mockUploadRecoveryObjectToR2,
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/pubg-analysis/pubgApiTracker", () => ({
  trackPubgRateLimit: vi.fn(),
}));

vi.mock("@/lib/pubg-analysis/persistMatchAnalysis", () => ({
  buildBenchmarkRow: mockBuildBenchmarkRow,
  persistMatchAnalysis: mockPersistMatchAnalysis,
}));

vi.mock("@/lib/pubg/retainedPerformance", () => ({
  persistRetainedPerformance: mockPersistRetainedPerformance,
}));

vi.mock("@/lib/pubg/apiHelper", () => ({
  reportPubgApiError: mockReportPubgApiError,
}));

vi.mock("@/lib/pubg/privatePlayers", () => ({
  isPlayerPrivate: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({
  resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null),
}));

import * as matchRoute from "../app/api/pubg/match/route";
import { clearMatchNotFoundCache } from "../lib/pubg/matchNotFoundCache";
import { GET as GET_TELEMETRY } from "../app/api/pubg/telemetry/route";

const { GET } = matchRoute;

const MATCH_ROUTE_PATH = resolve("app/api/pubg/match/route.ts");
const PERSIST_MODULE_PATH = resolve("lib/pubg-analysis/persistMatchAnalysis.ts");
const SCRAPER_PATH = resolve("scripts/scrape_elite.ts");
const DAILY_TASKS_WORKFLOW_PATH = resolve(".github/workflows/daily-tasks.yml");
const SOURCE_ROOTS = ["actions", "app", "components", "hooks", "lib"];
const MATCH_ID = "match-behavior-1";
const NICKNAME = "PlayerOne";
const PLAYER_ID = "account-player-one";
const DEFAULT_TELEMETRY_URL =
  "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json";

afterEach(() => {
  noteDatabaseAvailable();
  clearMatchNotFoundCache();
});

const matchAttr = {
  mapName: "Baltic_Main",
  gameMode: "squad-fpp",
  matchType: "official",
  createdAt: "2026-07-15T00:00:00Z",
  duration: 1200,
};

const participant = {
  id: "participant-1",
  type: "participant",
  attributes: {
    accountId: PLAYER_ID,
    stats: {
      playerId: PLAYER_ID,
      name: NICKNAME,
      damageDealt: 321,
      kills: 3,
      winPlace: 4,
      timeSurvived: 1000,
    },
  },
};

const roster = {
  id: "roster-1",
  type: "roster",
  relationships: { participants: { data: [{ id: participant.id }] } },
};

const analysisResult = {
  calculationVersion: ANALYSIS_CALCULATION_VERSION,
  matchType: "official",
  gameMode: "squad-fpp",
  isValidBenchmark: true,
  stats: { ...participant.attributes.stats },
  tradeStats: { tradeKills: 1 },
  killContribution: { solo: 2 },
  isolationData: { isolationIndex: 1 },
  combatPressure: { pressureIndex: 2, utilityStats: { throwCount: 3 } },
  itemUseSummary: { smokes: 2 },
  duelStats: { duelWinRate: 50 },
  itemUseStats: { lethalThrowCount: 1 },
  benchmark: { tier: "B", score: 50, breakdown: { combat: 20, tactical: 15, survival: 15 } },
  mapData: { events: [] },
};

function collectTypeScriptFiles(path: string): string[] {
  if (!existsSync(path)) return [];

  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = resolve(path, entry.name);
    if (entry.isDirectory()) return collectTypeScriptFiles(entryPath);
    return /\.tsx?$/.test(entry.name) ? [entryPath] : [];
  });
}

function importedNames(file: string, moduleName: string): string[] {
  const source = readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

  return sourceFile.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== moduleName) {
      return [];
    }

    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.map((element) => element.propertyName?.text ?? element.name.text);
  });
}

function importsPersistModule(file: string): boolean {
  const source = readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

  return sourceFile.statements.some((statement) => ts.isImportDeclaration(statement)
    && ts.isStringLiteral(statement.moduleSpecifier)
    && /(?:^|\/)persistMatchAnalysis$/.test(statement.moduleSpecifier.text));
}

function createMatchRequest({
  matchId = MATCH_ID,
  nickname = NICKNAME,
  platform = "steam",
  source = "user",
  force = false,
  host = "localhost",
  scraperToken,
  adminToken,
  recoveryToken,
  secret,
}: {
  matchId?: string;
  nickname?: string;
  platform?: "steam" | "kakao";
  source?: "user" | "scraper";
  force?: boolean;
  host?: string;
  scraperToken?: string;
  adminToken?: string;
  recoveryToken?: string;
  secret?: string;
} = {}) {
  const searchParams = new URLSearchParams({
    matchId,
    nickname,
    platform,
    source,
  });
  if (force) searchParams.set("force", "true");
  if (secret !== undefined) searchParams.set("secret", secret);

  const headers = new Headers();
  if (scraperToken !== undefined) headers.set("Authorization", `Bearer ${scraperToken}`);
  if (adminToken !== undefined) headers.set("X-BGMS-Admin-Token", adminToken);
  if (recoveryToken !== undefined) headers.set("x-benchmark-recovery-token", recoveryToken);

  return new NextRequest(
    `http://${host}/api/pubg/match?${searchParams.toString()}`,
    { headers },
  );
}

function mockPubgMatchResponse({
  upstreamId = MATCH_ID,
  includeAsset = true,
  telemetryUrl = DEFAULT_TELEMETRY_URL,
}: {
  upstreamId?: string | null;
  includeAsset?: boolean;
  telemetryUrl?: string;
} = {}) {
  const data: Record<string, unknown> = { attributes: matchAttr };
  if (upstreamId !== null) data.id = upstreamId;
  const included: any[] = [participant, roster];
  const matchData: Record<string, unknown> = { data, included };
  if (includeAsset) {
    included.push({ id: "asset-1", type: "asset", attributes: { URL: telemetryUrl } });
    data.relationships = { assets: { data: [{ type: "asset", id: "asset-1" }] } };
  }
  const matchResponse = new Response(JSON.stringify(matchData), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  const telemetryResponse = new Response(JSON.stringify(validRecoveryTelemetry()), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  Object.defineProperty(telemetryResponse, "url", { value: telemetryUrl });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(matchResponse)
    .mockResolvedValueOnce(telemetryResponse));
}

function mockRecoveryMatchResponse(
  telemetryBody: unknown,
  options: {
    telemetryStatus?: number;
    telemetryUrl?: string;
    telemetryResponseUrl?: string;
    telemetryBody?: unknown;
    assetRelationshipId?: string | null;
    includedAssetId?: string;
    matchAttributes?: Record<string, unknown>;
  } = {},
) {
  const telemetryUrl = options.telemetryUrl
    ?? "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json";
  const responseBody = options.telemetryBody === undefined ? telemetryBody : options.telemetryBody;
  const telemetryResponse = new Response(
    typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody),
    { status: options.telemetryStatus || 200, headers: { "content-type": "application/json" } },
  );
  Object.defineProperty(telemetryResponse, "url", {
    value: options.telemetryResponseUrl ?? telemetryUrl,
  });
  const includedAssetId = options.includedAssetId ?? "asset-1";
  const assetRelationshipId = options.assetRelationshipId === undefined
    ? includedAssetId
    : options.assetRelationshipId;
  const matchData: Record<string, unknown> = {
    id: MATCH_ID,
    attributes: options.matchAttributes ?? matchAttr,
  };
  const included = [
    participant,
    roster,
    { id: includedAssetId, type: "asset", attributes: { URL: telemetryUrl } },
  ];
  if (assetRelationshipId !== null) {
    matchData.relationships = { assets: { data: [{ type: "asset", id: assetRelationshipId }] } };
  }
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      data: matchData,
      included,
    }), { status: 200, headers: { "content-type": "application/json" } }))
    .mockResolvedValueOnce(telemetryResponse);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function validRecoveryTelemetry(platform: "steam" | "kakao" = "steam") {
  const matchDefinition = platform === "kakao"
    ? `match.bro.official.pc-2018-42.kakao.squad.kakao.2026.07.15.00.${MATCH_ID}`
    : `match.bro.competitive.pc-2018-42.steam.duo.as.2026.07.15.12.${MATCH_ID}`;
  return [
    {
      _T: "LogMatchDefinition",
      MatchId: matchDefinition,
      _D: matchAttr.createdAt,
    },
    { _T: "LogMatchStart", _D: matchAttr.createdAt },
    {
      _T: "LogPlayerAttack",
      _D: "2026-07-15T00:01:00.000Z",
      attacker: { accountId: PLAYER_ID, name: NICKNAME },
      victim: { accountId: "account-enemy", name: "Enemy" },
    },
  ];
}

const hotdropLanding = {
  _T: "LogParachuteLanding",
  _D: "2026-07-15T00:01:00.000Z",
  character: { accountId: PLAYER_ID, location: { x: 10000, y: 20000 }, zone: ["Pochinki"] },
};

function recoveryGlobalBenchmarkRow(overrides: Record<string, unknown> = {}) {
  return {
    damage: null,
    kills: null,
    win_place: null,
    map_name: null,
    counter_latency_ms: null,
    initiative_rate: null,
    revive_rate: null,
    is_crossfire: null,
    utility_count: null,
    smoke_count: null,
    frag_count: null,
    pressure_index: null,
    enemy_death_distance: null,
    survival_time: null,
    isolation_index: null,
    min_dist: null,
    height_diff: null,
    smoke_rate: null,
    trade_rate: null,
    solo_kill_rate: null,
    reversal_rate: null,
    duel_win_rate: null,
    trade_latency_ms: null,
    lethal_throw_count: null,
    score: null,
    combat_score: null,
    tactical_score: null,
    survival_score: null,
    supp_count: null,
    team_wipes: null,
    death_phase: null,
    source: null,
    id: 1,
    match_id: MATCH_ID,
    player_id: NICKNAME.toLowerCase(),
    platform: "steam",
    game_mode: "squad-fpp",
    match_type: "official",
    tier: "B",
    filter_version: null,
    population_evidence_version: null,
    ...overrides,
  };
}

describe("PUBG ingest architecture boundary", () => {
  it("match route는 Vercel 실행 시간을 45초로 제한한다", () => {
    expect(matchRoute.maxDuration).toBe(45);
  });

  it("공개 ingest route를 제공하지 않는다", () => {
    expect(existsSync(resolve("app/api/pubg/ingest/route.ts"))).toBe(false);
  });

  it("제품 코드가 임시 HTTP ingest 경계와 secret/origin 설정을 참조하지 않는다", () => {
    const productFiles = SOURCE_ROOTS
      .flatMap((root) => collectTypeScriptFiles(resolve(root)))
      .map((file) => ({ file, source: readFileSync(file, "utf8") }));

    for (const forbiddenReference of [
      "/api/pubg/ingest",
      "PUBG_INGEST_INTERNAL_SECRET",
      "PUBG_INGEST_INTERNAL_ORIGIN",
      "requestUrl",
      "dispatchIngestRequest",
    ]) {
      const offenders = productFiles
        .filter(({ source }) => source.includes(forbiddenReference))
        .map(({ file }) => file);
      expect(offenders, forbiddenReference).toEqual([]);
    }
  });

  it("TypeScript import 선언 기준으로 persist 모듈 consumer를 match route 하나로 제한한다", () => {
    const consumers = SOURCE_ROOTS
      .flatMap((root) => collectTypeScriptFiles(resolve(root)))
      .filter((file) => file !== PERSIST_MODULE_PATH)
      .filter(importsPersistModule);

    expect(consumers).toEqual([MATCH_ROUTE_PATH]);
    expect(importedNames(
      MATCH_ROUTE_PATH,
      "@/lib/pubg-analysis/persistMatchAnalysis",
    )).toContain("persistMatchAnalysis");
    expect(readFileSync(MATCH_ROUTE_PATH, "utf8")).not.toMatch(/^\s*["']use client["'];?/m);
  });

  it("match·telemetry route가 서버 identity를 API identity로 직접 반환하지 않는다", () => {
    const matchSource = readFileSync(MATCH_ROUTE_PATH, "utf8");
    const telemetrySource = readFileSync(resolve("app/api/pubg/telemetry/route.ts"), "utf8");

    expect(matchSource).toContain("buildTelemetryPublicIdentity(telemetryIdentity)");
    expect(telemetrySource).toContain("identity: cache.payload.identity");
    expect(telemetrySource).not.toMatch(/downloadUrl:\s*(?:cached|cachedResult)\.downloadUrl,\s*identity\s*[,}]/);
  });
});

describe("PUBG match persistence behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-07-16T00:00:00Z"));
    mockHistoryMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockPersistRetainedPerformance.mockResolvedValue(true);
    mockEngineRun.mockReturnValue(analysisResult);
    mockFetchTierBenchmarkStats.mockResolvedValue({});
    mockDownloadFromR2.mockResolvedValue(null);
    mockIsR2Configured.mockReturnValue(true);
    mockPersistMatchAnalysis.mockResolvedValue({ succeeded: [], failures: [] });
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockGlobalBenchmarkMaybeSingle.mockClear();
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_write" || name === "claim_telemetry_cache_recovery_write"
        ? true
        : name === "finalize_telemetry_cache_recovery"
          ? { ok: true, code: "finalized" }
          : name === "release_telemetry_cache_recovery_write"
            ? true
            : null,
      error: null,
    }));
    mockPubgMatchResponse();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("history의 played_at 만료 판정이 캐시 응답보다 먼저 적용된다", async () => {
    mockHistoryMaybeSingle.mockResolvedValue({ data: { played_at: "2026-06-01T00:00:00Z" }, error: null });
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: {
      match_id: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam",
      data: { fullResult: { ...analysisResult, matchId: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam" } },
    }, error: null });
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(expect.objectContaining({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED", retryable: false }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("긴 계산이 14일 경계를 넘으면 최종 replay cache upload를 막고 410을 반환한다", async () => {
    let now = Date.parse("2026-07-16T00:00:00Z");
    vi.mocked(Date.now).mockImplementation(() => now);
    mockHistoryMaybeSingle.mockResolvedValue({ data: { played_at: matchAttr.createdAt }, error: null });
    mockEngineRun.mockImplementation(() => {
      now = Date.parse("2026-08-01T00:00:00Z");
      return analysisResult;
    });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(expect.objectContaining({ errorCode: "PUBG_MATCH_DETAIL_EXPIRED" }));
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockPersistRetainedPerformance).not.toHaveBeenCalled();
  });

  it("정상 분석 결과를 canonical 전체 입력으로 한 번 직접 저장한다", async () => {
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ matchId: MATCH_ID }));
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect(mockPersistRetainedPerformance).toHaveBeenCalledWith(
      mockSupabase,
      expect.objectContaining({ matchId: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam" }),
      { matchId: MATCH_ID, platform: "steam", playerId: NICKNAME.toLowerCase() },
    );
    expect(mockPersistMatchAnalysis).toHaveBeenCalledWith(
      mockSupabase,
      {
        matchId: MATCH_ID,
        playerNickname: NICKNAME.toLowerCase(),
        platform: "steam",
        finalResult: expect.objectContaining({
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: expect.objectContaining({ name: NICKNAME }),
        }),
        matchAttr,
        rawParticipants: [participant],
        source: "user",
        forceBenchmark: false,
      },
    );
  });

  it("신선한 원본의 zone을 응답 뒤에 집계하고 RPC 오류가 분석 응답에 영향을 주지 않는다", async () => {
    const originalRpc = mockRpc.getMockImplementation()!;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let hotdropError: Error | null = null;
    mockRpc.mockImplementation((name, params) => {
      if (name !== "ingest_hotdrop_match") return originalRpc(name, params);
      const reply = Promise.resolve({ error: hotdropError });
      return Object.assign(reply, { retry: () => ({ abortSignal: () => reply }) });
    });

    const events = [...validRecoveryTelemetry(), hotdropLanding];
    mockRecoveryMatchResponse(events);
    const success = await GET(createMatchRequest());
    expect(success.status).toBe(200);
    const successfulBody = await success.json();
    expect(mockRpc).not.toHaveBeenCalledWith("ingest_hotdrop_match", expect.anything());
    expect(mockAfter).toHaveBeenCalledTimes(1);
    await mockAfter.mock.calls[0][0]();
    expect(mockRpc).toHaveBeenCalledWith("ingest_hotdrop_match", {
      match_id: MATCH_ID,
      season: "division.bro.official.pc-2018-42",
      rows: expect.stringContaining('"poi":"pochinki"'),
    });
    const analysisEvents = mockEngineRun.mock.calls[0][0];
    expect(analysisEvents.find((event: { _T: string }) => event._T === "LogParachuteLanding").character).not.toHaveProperty("zone");

    hotdropError = new Error("핫드랍 RPC 오류");
    mockRecoveryMatchResponse(events);
    const failure = await GET(createMatchRequest());
    expect(failure.status).toBe(200);
    await expect(failure.json()).resolves.toEqual(successfulBody);
    expect(mockAfter).toHaveBeenCalledTimes(2);
    await expect(mockAfter.mock.calls[1][0]()).resolves.toBeUndefined();
    expect(warning).toHaveBeenCalledWith("[PUBG hotdrop] 착지 통계 반영 실패", { platform: "steam" });
  });

  it("사용자 지정 경기는 신선한 원본을 받아도 시즌을 조회하거나 착지를 반영하지 않는다", async () => {
    mockRecoveryMatchResponse([
      ...validRecoveryTelemetry().map((event) => event._T === "LogMatchStart"
        ? { ...event, isCustomGame: true }
        : event),
      hotdropLanding,
    ]);
    expect((await GET(createMatchRequest())).status).toBe(200);
    expect(mockAfter).toHaveBeenCalledTimes(1);
    await mockAfter.mock.calls[0][0]();
    expect(mockFrom).not.toHaveBeenCalledWith("hotdrop_current_season");
    expect(mockRpc).not.toHaveBeenCalledWith("ingest_hotdrop_match", expect.anything());
  });

  it("canonical finalResult가 match custom/event evidence를 보존하고 공통 판정기가 소비한다", async () => {
    const telemetryUrl = DEFAULT_TELEMETRY_URL;
    const customMatchAttr = {
      ...matchAttr,
      isCustomMatch: true,
    };
    const telemetryBody = validRecoveryTelemetry().map((event) => event._T === "LogMatchStart"
      ? { ...event, isCustomGame: true, isEventMode: true }
      : event);
    const telemetryResponse = new Response(JSON.stringify(telemetryBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    Object.defineProperty(telemetryResponse, "url", { value: telemetryUrl });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          id: MATCH_ID,
          attributes: customMatchAttr,
          relationships: { assets: { data: [{ type: "asset", id: "asset-1" }] } },
        },
        included: [
          participant,
          roster,
          { id: "asset-1", type: "asset", attributes: { URL: telemetryUrl } },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(telemetryResponse);
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(createMatchRequest());
    expect(response.status).toBe(200);
    const persistInput = mockPersistMatchAnalysis.mock.calls[0]?.[1] as {
      finalResult?: Record<string, unknown>;
      matchAttr?: Record<string, unknown>;
    };
    expect(persistInput.matchAttr).toMatchObject({ isCustomMatch: true });
    expect(persistInput.finalResult).toMatchObject({
      attributes: { isCustomMatch: true },
      telemetryFlags: { isCustomGame: true, isEventMode: true },
    });
    expect(evaluateMatchEligibility(persistInput.finalResult, "ai-summary")).toMatchObject({
      eligible: false,
      reason: "custom_match",
    });
    const telemetryOnly = {
      ...persistInput.finalResult,
      attributes: undefined,
    };
    expect(evaluateMatchEligibility(telemetryOnly, "ai-summary")).toMatchObject({
      eligible: false,
      reason: "custom_match",
    });
  });

  it("route가 분석 대상 player cache를 persist 경로 밖에서 중복 upsert하지 않는다", async () => {
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockFrom).not.toHaveBeenCalledWith("pubg_player_cache");
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
  });

  it("processed telemetry 캐시 조회에 요청 중단 신호를 건다", async () => {
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockProcessedTelemetryRetry).toHaveBeenCalledWith(false);
    expect(mockProcessedTelemetryAbortSignal).toHaveBeenCalledTimes(1);
    expect(mockProcessedTelemetryAbortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("R2 hit 뒤 processed telemetry 조회 장애도 재시도 없이 회로를 연다", async () => {
    const mapCacheEnvelope = JSON.stringify({
      identity: {
        matchId: MATCH_ID,
        platform: "steam",
        playerKey: buildTelemetryPlayerKey(PLAYER_ID),
        mode: "lite",
        telemetryVersion: TELEMETRY_VERSION,
      },
      startTime: matchAttr.createdAt,
      teammates: [],
      teamNames: [NICKNAME],
      events: [],
      zoneEvents: [],
      mapName: matchAttr.mapName,
    });
    // The analyzed-event cache is checked before the map cache. Keep this
    // fixture bound to the map key so its hit cannot be consumed early.
    mockDownloadFromR2.mockImplementation(async (key: string) => (
      key.endsWith("_analyze.json") ? null : mapCacheEnvelope
    ));
    mockProcessedTelemetryMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "PGRST002", message: "schema cache unavailable" },
        status: 503,
      });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(503);
    expect(mockProcessedTelemetryRetry).toHaveBeenCalledTimes(2);
    expect(mockProcessedTelemetryAbortSignal).toHaveBeenCalledTimes(2);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it.each([
    ["mismatch", "match-upstream-other"],
    ["missing", null],
  ])("upstream match data.id %s는 참가자·telemetry·R2·DB 처리 전에 sanitized 400으로 닫힌다", async (_label, upstreamId) => {
    mockPubgMatchResponse({ upstreamId });

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: "PUBG 응답 매치 식별자가 요청과 일치하지 않습니다.",
      errorCode: "PUBG_MATCH_UPSTREAM_IDENTITY_MISMATCH",
      retryable: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockDownloadFromR2.mock.calls.every(([key]) => String(key).startsWith("telemetry-source/"))).toBe(true);
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("match-upstream-other");
  });

  it.each([
    ["storage mismatch", { match_id: "match-other" }],
    ["storage missing", {}],
    ["embedded missing", { match_id: MATCH_ID, data: { fullResult: { ...analysisResult, player_id: NICKNAME.toLowerCase(), platform: "steam", v: RESULT_VERSION } } }],
  ])("processed row %s는 strict match identity miss로 처리하고 새 분석을 실행한다", async (_label, row) => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({
      data: row,
      error: null,
    });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("unmarked current v73 processed row is a cache miss and reanalyzes once", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
  });

  it.each([undefined,1,LATEST_SUPPORTED_CALCULATION_VERSION + 1])('serves only official basic records for outdated arithmetic %s without upstream work',async calculationVersion=>{
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({data:{match_id:MATCH_ID,player_id:NICKNAME.toLowerCase(),platform:'steam',data:{fullResult:{...analysisResult,v:RESULT_VERSION,calculationVersion,populationEvidenceVersion:POPULATION_EVIDENCE_VERSION,matchId:MATCH_ID,player_id:NICKNAME.toLowerCase(),platform:'steam'}}},error:null});
    const response=await GET(createMatchRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({analysisAvailability: 'basic_only', stats: {kills: analysisResult.stats.kills, damageDealt: analysisResult.stats.damageDealt}});
    for (const key of ['benchmark','tradeStats','isolationData','combatPressure','calculationVersion','v','mapData']) expect(body).not.toHaveProperty(key);
    expect(fetch).not.toHaveBeenCalled();expect(mockAnalysisEngine).not.toHaveBeenCalled();expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it.each([2, 3])("marked v73 calculation %s is reused without writes or reanalysis", async (calculationVersion) => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            v: RESULT_VERSION, calculationVersion,
            populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("future processed result versions are not reused as a current cache hit", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            v: RESULT_VERSION + 1,
            populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect((await response.json()).v).toBe(RESULT_VERSION);
  });

  it("unmarked current v73 row bypasses the old analyzed R2 envelope before reanalysis", async () => {
    const telemetryUrl = DEFAULT_TELEMETRY_URL;
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });
    mockDownloadFromR2.mockImplementation(async (key: string) => key.endsWith("_analyze.json")
      ? JSON.stringify({
        identity: {
          matchId: MATCH_ID,
          platform: "steam",
          playerKey: buildTelemetryPlayerKey(PLAYER_ID),
          mode: "lite",
          telemetryVersion: TELEMETRY_VERSION,
        },
        events: [{ attacker: { accountId: PLAYER_ID }, victim: { accountId: "account-enemy" } }],
      })
      : null);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect(mockDownloadFromR2.mock.calls.some(([key]) => String(key).endsWith("_analyze.json"))).toBe(false);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(telemetryUrl);
  });

  it("legacy analyze R2 cache key는 raw nickname 대신 match/platform/account hash identity를 사용한다", async () => {
    mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    const analyzeKey = mockDownloadFromR2.mock.calls
      .map(([key]) => String(key))
      .find((key) => key.endsWith("_analyze.json"));
    expect(analyzeKey).toBe(
      `${buildTelemetryCacheKey({
        matchId: MATCH_ID,
        platform: "steam",
        playerId: PLAYER_ID,
        mode: "lite",
        telemetryVersion: TELEMETRY_VERSION,
      }).replace(/\.json$/, "_analyze.json")}`,
    );
    expect(analyzeKey).not.toContain("PlayerOne");
  });

  it("mismatched analyze R2 envelope is a miss and never reaches AnalysisEngine", async () => {
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2.mockImplementation(async (key: string) => key.endsWith("_analyze.json")
      ? JSON.stringify({
        identity: {
          matchId: "match-other",
          platform: "kakao",
          playerKey: buildTelemetryPlayerKey("other-account"),
          mode: "lite",
          telemetryVersion: TELEMETRY_VERSION,
        },
        events: [{ attacker: { accountId: "other-account" } }],
      })
      : null);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockEngineRun).toHaveBeenCalledTimes(1);
    expect(mockEngineRun.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ _T: "LogPlayerAttack" }),
    ]));
  });

  it("analysis keeps all teammate and enemy positions and preserves them in its cache", async () => {
    const positions = Array.from({length:100}, (_,i) => ({ _T:"LogPlayerPosition", _D:new Date(Date.parse(matchAttr.createdAt)+i*1000).toISOString(), character:{name:"Other",accountId:"account.other",location:{x:i,y:100,z:0}} }));
    mockRecoveryMatchResponse([...validRecoveryTelemetry(), ...positions]);
    const response=await GET(createMatchRequest());
    expect(response.status).toBe(200);
    expect(mockEngineRun.mock.calls[0][0].filter((e:any)=>e._T==="LogPlayerPosition")).toHaveLength(100);
    const write=mockUploadRecoveryObjectToR2.mock.calls.find(([key])=>String(key).startsWith("telemetry-source/"));
    const envelope=JSON.parse(String(write?.[1]));
    expect(envelope).toMatchObject({sourceFormat:1,filterVersion:1});
    expect(envelope.events.filter((e:any)=>e._T==="LogPlayerPosition")).toHaveLength(100);
    expect(mockUploadToR2.mock.calls.every(([key])=>!String(key).endsWith("_analyze.json"))).toBe(true);
    mockEngineRun.mockClear();
    const fetchMock=mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2.mockImplementation(async (key:string)=>key.startsWith("telemetry-source/")?JSON.stringify(envelope):null);
    expect((await GET(createMatchRequest())).status).toBe(200);
    expect(mockEngineRun.mock.calls[0][0].filter((e:any)=>e._T==="LogPlayerPosition")).toHaveLength(100);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockUploadRecoveryObjectToR2).toHaveBeenCalledTimes(1);
  });

  it("공통 원본 보관이 실패해도 검증된 경기의 개인 분석과 지도는 저장한다", async () => {
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockUploadRecoveryObjectToR2.mockRejectedValueOnce(new Error("shared upload unavailable"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const response = await GET(createMatchRequest());
      expect(response.status).toBe(200);
      expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
      expect(mockUploadToR2).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith("[PUBG shared source] retention failed", {
        route: "/api/pubg/match", platform: "steam", matchId: MATCH_ID,
      });
    } finally { warning.mockRestore(); }
  });

  it("같은 경기의 두 플레이어가 공통 원본을 재사용하고 개인 분석은 분리 저장한다", async () => {
    const second = {
      ...participant, id: "participant-2",
      attributes: { accountId: "account.second", stats: { ...participant.attributes.stats, name: "SecondPlayer", playerId: "account.second", damageDealt: 123 } },
    };
    const sharedRoster = { ...roster, relationships: { participants: { data: [{ id: participant.id }, { id: second.id }] } } };
    const metadata = { data: { id: MATCH_ID, attributes: matchAttr }, included: [participant, second, sharedRoster] };
    const events = [...validRecoveryTelemetry(), hotdropLanding, { _T: "LogPlayerPosition", _D: matchAttr.createdAt, character: { name: "SecondPlayer", accountId: "account.second", location: { x: 10, y: 20, z: 0 } } }];
    const { writeSharedTelemetrySource } = await import("@/lib/pubg-analysis/sharedTelemetrySource");
    await writeSharedTelemetrySource(metadata, "steam", events);
    const source = String(mockUploadRecoveryObjectToR2.mock.calls[0][1]);
    mockDownloadFromR2.mockImplementation(async (key: string) => key.startsWith("telemetry-source/") ? source : null);
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);

    expect((await GET(createMatchRequest())).status).toBe(200);
    mockEngineRun.mockReturnValue({ ...analysisResult, stats: second.attributes.stats });
    const response = await GET(createMatchRequest({ nickname: "SecondPlayer" }));
    expect(response.status).toBe(200);
    expect((await response.json()).stats).toMatchObject({ name: "SecondPlayer", damageDealt: 123 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("ingest_hotdrop_match", expect.anything());
    expect(mockUploadRecoveryObjectToR2).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine.mock.calls[1].slice(0, 2)).toEqual(["SecondPlayer", "account.second"]);
    expect(mockPersistMatchAnalysis.mock.calls.map((call) => (call[1] as { playerNickname: string }).playerNickname)).toEqual(["playerone", "secondplayer"]);
    expect(new Set(mockUploadToR2.mock.calls.map((call) => call[0])).size).toBe(2);
  });

  it("일치하는 과거 결과는 PUBG 만료 시 기본 전적을 유지하고 구버전 점수는 숨긴다", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: {
      match_id: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam",
      data: { fullResult: { ...analysisResult, v: RESULT_VERSION - 1, matchId: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam" } },
    }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const response = await GET(createMatchRequest());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ errorCode: "PUBG_MATCH_NOT_FOUND" }));
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });

  it("이전 404 캐시가 이후 확보한 공통 경기 원본을 가리지 않는다", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    expect((await GET(createMatchRequest())).status).toBe(404);
    const { writeSharedTelemetrySource } = await import("@/lib/pubg-analysis/sharedTelemetrySource");
    await writeSharedTelemetrySource({ data: { id: MATCH_ID, attributes: matchAttr }, included: [participant, roster] }, "steam", validRecoveryTelemetry());
    const source = String(mockUploadRecoveryObjectToR2.mock.calls[0][1]);
    mockDownloadFromR2.mockImplementation(async (key: string) => key.startsWith("telemetry-source/") ? source : null);
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await GET(createMatchRequest())).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("R2 공통 원본 조회가 일시 실패해도 만료된 경기의 기본 전적은 유지한다", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: {
      match_id: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam",
      data: { fullResult: { ...analysisResult, v: RESULT_VERSION - 1, matchId: MATCH_ID, player_id: NICKNAME.toLowerCase(), platform: "steam" } },
    }, error: null });
    mockDownloadFromR2.mockRejectedValue(new Error("R2 temporarily unavailable"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const response = await GET(createMatchRequest());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ errorCode: "PUBG_MATCH_NOT_FOUND" }));
    expect(mockEngineRun).not.toHaveBeenCalled();
  });

  it("개인용 full 표식만으로는 일부 이벤트를 경기 공통 원본으로 승격하지 않는다", async () => {
    const partial = { analyzeFormat: 2, projection: "full", identity: {
      matchId: MATCH_ID, platform: "steam", playerKey: buildTelemetryPlayerKey(PLAYER_ID), mode: "lite", telemetryVersion: TELEMETRY_VERSION,
    }, events: [{ _T: "LogPlayerAttack", _D: matchAttr.createdAt, attacker: { name: NICKNAME, accountId: PLAYER_ID } }, hotdropLanding] };
    mockDownloadFromR2.mockImplementation(async (key: string) => key.endsWith("_analyze.json") ? JSON.stringify(partial) : null);
    mockPubgMatchResponse();
    const response = await GET(createMatchRequest());
    expect(response.status).toBe(200);
    expect(mockEngineRun.mock.calls[0][0]).toHaveLength(2);
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("ingest_hotdrop_match", expect.anything());
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockUploadToR2.mock.calls.every(([key]) => !String(key).endsWith("_analyze.json"))).toBe(true);
  });

  it("telemetry lite route samples display positions only after the engine lifecycle filter", async () => {
    const positions = Array.from({length:100}, (_,i) => ({_T:"LogPlayerPosition",_D:new Date(Date.parse(matchAttr.createdAt)+i*1000).toISOString(),character:{name:"Other",accountId:"account.other",location:{x:i,y:100,z:0}}}));
    mockRecoveryMatchResponse([...validRecoveryTelemetry(), ...positions]);
    const response = await GET_TELEMETRY(new Request(`http://localhost/api/pubg/telemetry?matchId=${MATCH_ID}&nickname=${NICKNAME}&platform=steam&mode=lite`));
    expect(response.status).toBe(200);
    expect(mockEngineRun.mock.calls[0][0].filter((event:any)=>event._T==="LogPlayerPosition")).toHaveLength(100);
  });

  it.each(["empty", "other-account", "unknown-event"])("telemetry route rejects %s source without requested player evidence", async (kind) => {
    const definition = validRecoveryTelemetry().filter((event:any)=>event._T==="LogMatchDefinition");
    const extra = kind === "empty" ? [] : [{_T:kind === "unknown-event" ? "UnrecognizedEvent" : "LogPlayerPosition",character:{name:NICKNAME,accountId:kind === "other-account" ? "account.other" : PLAYER_ID,location:{x:100,y:100,z:0}}}];
    mockRecoveryMatchResponse([...definition,...extra]);
    const response = await GET_TELEMETRY(new Request(`http://localhost/api/pubg/telemetry?matchId=${MATCH_ID}&nickname=${NICKNAME}&platform=steam&mode=lite`));
    expect(response.status).toBe(400);
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
  });

  it("telemetry route rejects a cross-match raw definition before cache writes", async () => {
    mockRecoveryMatchResponse(validRecoveryTelemetry().map((event:any)=>event._T==="LogMatchDefinition" ? {...event,MatchId:"match.bro.official.pc-2018-01.steam.squad.kr.2026.07.15.12.other-match"}:event));
    const response=await GET_TELEMETRY(new Request(`http://localhost/api/pubg/telemetry?matchId=${MATCH_ID}&nickname=${NICKNAME}&platform=steam&mode=lite`));
    expect(response.status).toBe(400);
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
  });

  it("malformed analyze R2 JSON is a cache miss and refetches raw telemetry", async () => {
    const telemetryUrl = DEFAULT_TELEMETRY_URL;
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2.mockImplementation(async (key: string) => key.endsWith("_analyze.json")
      ? "{ definitely-not-json"
      : null);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(telemetryUrl);
    expect(mockEngineRun).toHaveBeenCalledTimes(1);
  });

  it("현재 R2 map cache hit과 stale processed row가 함께 있어도 forced reanalysis가 engine·persistence를 실행한다", async () => {
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", "admin-token");
    mockDownloadFromR2.mockResolvedValueOnce(JSON.stringify({
      identity: {
        matchId: MATCH_ID,
        platform: "steam",
        playerKey: buildTelemetryPlayerKey(PLAYER_ID),
        mode: "lite",
        telemetryVersion: TELEMETRY_VERSION,
      },
      startTime: matchAttr.createdAt,
      teammates: [],
      teamNames: [NICKNAME],
      events: [],
      zoneEvents: [],
      mapName: matchAttr.mapName,
    }));
    mockProcessedTelemetryMaybeSingle.mockResolvedValueOnce({
      data: {
        data: {
          fullResult: {
            ...analysisResult,
            v: RESULT_VERSION - 1,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
            mapData: undefined,
          },
        },
      },
      error: null,
    });

    const response = await GET(createMatchRequest({ force: true, adminToken: "admin-token" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.v).toBe(RESULT_VERSION);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledWith(
      mockSupabase,
      expect.objectContaining({
        finalResult: expect.objectContaining({ v: RESULT_VERSION }),
      }),
    );
  });

  it("신규 분석 응답은 raw mapData를 반환하지 않는다", async () => {
    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).not.toHaveProperty("mapData");
    expect(JSON.stringify(body)).not.toContain(PLAYER_ID);
  });

  it("PUBG telemetry asset 다운로드에 요청 중단 신호를 건다", async () => {
    const telemetryUrl = DEFAULT_TELEMETRY_URL;
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(telemetryUrl);
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
  });

  it("분석 엔진에 요청 nickname이 아닌 PUBG canonical nickname을 전달한다", async () => {
    const response = await GET(createMatchRequest({ nickname: NICKNAME.toLowerCase() }));

    expect(response.status).toBe(200);
    expect(mockAnalysisEngine).toHaveBeenCalledWith(
      NICKNAME,
      PLAYER_ID,
      expect.any(Set),
      expect.any(Set),
      expect.any(Set),
      expect.any(Set),
      expect.any(String),
    );
  });

  it.each([
    ["returned failures", () => mockPersistMatchAnalysis.mockResolvedValue({
      succeeded: [],
      failures: [{ taskName: "match_stats_raw", message: "secret payload PlayerOne match-behavior-1 db-message" }],
    })],
    ["Promise reject", () => mockPersistMatchAnalysis.mockRejectedValue(
      new Error("secret payload PlayerOne match-behavior-1 rejected-message"),
    )],
  ])("persist %s에도 match 응답을 성공시키고 민감 정보를 로그에 남기지 않는다", async (_case, arrange) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    arrange();

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ matchId: MATCH_ID }));
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
    const serializedLog = JSON.stringify(consoleError.mock.calls);
    for (const sensitiveValue of [
      "secret",
      "payload",
      NICKNAME,
      NICKNAME.toLowerCase(),
      PLAYER_ID,
      MATCH_ID,
      "db-message",
      "rejected-message",
    ]) {
      expect(serializedLog).not.toContain(sensitiveValue);
    }
    expect(serializedLog).toMatch(/match_stats_raw|파생 통계 저장 중 예외 발생/);
    consoleError.mockRestore();
  });

  it("processed telemetry와 cache lifecycle을 canonical identity RPC로 한 번 finalize한다", async () => {
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ matchId: MATCH_ID }));
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith(
      "finalize_telemetry_cache_write",
      expect.objectContaining({
        p_match_id: MATCH_ID,
        p_platform: "steam",
        p_map_name: "Baltic_Main",
        p_game_mode: "squad-fpp",
        p_processed_platform: "steam",
        p_processed_player_id: NICKNAME.toLowerCase(),
        p_processed_data: {
          fullResult: expect.objectContaining({
            matchId: MATCH_ID,
            platform: "steam",
            player_id: NICKNAME.toLowerCase(),
          }),
        },
      }),
    );
  });

  it("단일 match 분석은 telemetry registry write lease를 한 번 claim한다", async () => {
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(
      "claim_telemetry_cache_write",
      expect.objectContaining({
        p_match_id: MATCH_ID,
        p_platform: "steam",
        p_player_id: PLAYER_ID,
      }),
    );
  });

  it("claim 오류가 발생하면 분석을 시작하지 않는다", async () => {
    mockRpc.mockImplementation(() => Promise.resolve({
      data: null,
      error: { code: "57014", status: 500, message: `statement timeout ${PLAYER_ID}` },
      status: 500,
    }));
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(500);
    expect(mockRpc).toHaveBeenCalledTimes(3);
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      route: "/api/pubg/match",
      status: 500,
      message: "PUBG_MATCH_ANALYSIS_TELEMETRY_CACHE_RESERVE",
      notify: true,
      context: expect.objectContaining({
        failureStage: "analysis:telemetry_cache_reserve",
        errorCode: "PUBG_MATCH_ANALYSIS_TELEMETRY_CACHE_RESERVE",
      }),
    }));
  });

  it("캐시 최종화 재시도 소진에도 민감정보 없이 매치 분석 결과를 반환한다", async () => {
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === "claim_telemetry_cache_write"
      ? { data: true, error: null }
      : {
          data: null,
          error: {
            code: "57014",
            status: 500,
            message: `statement timeout ${PLAYER_ID}`,
          },
          status: 500,
        }));

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual(expect.objectContaining({ matchId: MATCH_ID }));
    expect(mockRpc).toHaveBeenCalledTimes(7);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      route: "/api/pubg/match",
      status: 503,
      message: "PUBG_MATCH_ANALYSIS_TELEMETRY_CACHE_PERSISTENCE",
      notify: true,
      context: expect.objectContaining({
        failureStage: "analysis:telemetry_cache_persistence",
        errorCode: "PUBG_MATCH_ANALYSIS_TELEMETRY_CACHE_PERSISTENCE",
      }),
    }));
    const serializedBody = JSON.stringify(body);
    expect(serializedBody).not.toContain("statement timeout");
    expect(serializedBody).not.toContain(PLAYER_ID);
    const serializedReport = JSON.stringify(mockReportPubgApiError.mock.calls);
    expect(serializedReport).not.toContain("statement timeout");
    expect(serializedReport).not.toContain(PLAYER_ID);
    const reportInput = mockReportPubgApiError.mock.calls.at(-1)?.[0];
    expect(JSON.parse(String(reportInput?.detail))).toEqual({
      operation: "finalize",
      code: "57014",
      status: 500,
      retryCount: 2,
      elapsedMs: expect.any(Number),
    });
  });

  it("캐시 실패 관측이 reject되어도 중복 보고 없이 매치 분석 결과를 반환한다", async () => {
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === "claim_telemetry_cache_write"
      ? { data: true, error: null }
      : { data: null, error: { code: "22023", message: "invalid cache input" }, status: 400 }));
    mockReportPubgApiError.mockRejectedValueOnce(new Error("monitoring unavailable"));

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ matchId: MATCH_ID }));
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
    expect(mockReportPubgApiError).toHaveBeenCalledTimes(1);
  });

  it("비일시적 캐시 최종화 실패는 실제 retry 횟수 0으로 관측한다", async () => {
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === "claim_telemetry_cache_write"
      ? { data: true, error: null }
      : { data: null, error: { code: "22023", message: "invalid cache input" }, status: 400 }));

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledTimes(3);
    const reportInput = mockReportPubgApiError.mock.calls.at(-1)?.[0];
    expect(JSON.parse(String(reportInput?.detail))).toEqual({
      operation: "finalize",
      code: "22023",
      status: 400,
      retryCount: 0,
      elapsedMs: expect.any(Number),
    });
  });

  it("schema cache 장애로 최종화가 실패하면 DB 보고·release·파생 저장을 연쇄 실행하지 않는다", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === "claim_telemetry_cache_write"
      ? { data: true, error: null }
      : {
          data: null,
          error: { code: "PGRST002", message: "schema cache unavailable" },
          status: 503,
        }));

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledTimes(3);
    expect(mockRpc.mock.calls.filter(([name]) => name === "release_telemetry_cache_write")).toHaveLength(1);
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("[MATCH] Supabase unavailable during cache persistence; database circuit opened");
    consoleError.mockRestore();
  });

  it("공개 user 요청은 내부 token 환경변수 없이 source=user로 저장한다", async () => {
    vi.stubEnv("PUBG_SCRAPER_INTERNAL_TOKEN", "");
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", "");

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledWith(
      mockSupabase,
      expect.objectContaining({ source: "user" }),
    );
  });

  it("유효한 scraper Bearer만 source=scraper로 저장한다", async () => {
    vi.stubEnv("PUBG_SCRAPER_INTERNAL_TOKEN", "scraper-token");

    const response = await GET(createMatchRequest({
      source: "scraper",
      scraperToken: "scraper-token",
    }));

    expect(response.status).toBe(200);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledWith(
      mockSupabase,
      expect.objectContaining({ source: "scraper" }),
    );
    // 벤치마크 수집은 전적 화면용 장기 경기 성과를 남기지 않는다.
    expect(mockPersistRetainedPerformance).not.toHaveBeenCalled();
  });
});

describe("PUBG match query boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-07-16T00:00:00Z"));
    mockHistoryMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockEngineRun.mockReturnValue(analysisResult);
    mockFetchTierBenchmarkStats.mockResolvedValue({});
    mockIsR2Configured.mockReturnValue(true);
    mockDownloadFromR2.mockResolvedValue(null);
    mockPersistMatchAnalysis.mockResolvedValue({ succeeded: [], failures: [] });
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_write" || name === "claim_telemetry_cache_recovery_write"
        ? true
        : name === "finalize_telemetry_cache_recovery"
          ? { ok: true, code: "finalized" }
          : name === "release_telemetry_cache_recovery_write"
            ? true
            : null,
      error: null,
    }));
    mockPubgMatchResponse();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["shard-prefixed", "shard:match-1"],
    ["slash", "bad/id"],
    ["space", "bad id"],
    ["empty", ""],
    ["too long", "a".repeat(161)],
  ])("non-canonical matchId (%s)는 DB·PUBG·R2·mock 경계 전에 400으로 거부한다", async (_label, matchId) => {
    const response = await GET(createMatchRequest({ matchId }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "유효한 matchId 파라미터가 필요합니다.",
      errorCode: "PUBG_MATCH_INVALID_ID",
      retryable: false,
    });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(mockDownloadFromR2).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
  });

  it.each([
    ["mismatch", "match-other-upstream"],
    ["missing", null],
  ])("telemetry upstream data.id %s는 asset fetch/R2/DB persistence 전에 sanitized 400으로 닫힌다", async (_label, upstreamId) => {
    const telemetryUrl = "https://telemetry.example/upstream-identity.json";
    const included: any[] = [participant, roster, {
      id: "asset-1",
      type: "asset",
      attributes: { URL: telemetryUrl },
    }];
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: upstreamId === null
        ? { attributes: matchAttr }
        : { id: upstreamId, attributes: matchAttr },
      included,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET_TELEMETRY(new Request(
      `http://localhost/api/pubg/telemetry?matchId=${MATCH_ID}&nickname=${NICKNAME}&platform=steam&mode=lite`,
    ));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: "PUBG 응답 매치 식별자가 요청과 일치하지 않습니다.",
      errorCode: "PUBG_MATCH_UPSTREAM_IDENTITY_MISMATCH",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockDownloadFromR2.mock.calls.every(([key]) => String(key).startsWith("telemetry-source/"))).toBe(true);
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("match-other-upstream");
  });

  it("ordinary detail fails closed without a relationship-bound telemetry asset", async () => {
    // The match response contains participants/rosters only.  The route must
    // not infer an arbitrary included asset or continue with an empty event
    // list, because the basic match summary remains the only safe result.
    mockPubgMatchResponse({ includeAsset: false });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "PUBG_MATCH_TELEMETRY_UNAVAILABLE",
      retryable: false,
    });
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("claim_telemetry_cache_write", expect.anything());
  });

  it.each([
    ["empty", []],
    ["irrelevant allow-list events", [{ _T: "LogUnknownEvent", attacker: { accountId: PLAYER_ID } }]],
  ] as const)("ordinary detail rejects %s canonical telemetry before analysis or writes", async (_label, telemetryBody) => {
    mockRecoveryMatchResponse(telemetryBody);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "PUBG_MATCH_TELEMETRY_UNAVAILABLE",
      retryable: false,
    });
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("claim_telemetry_cache_write", expect.anything());
  });

  it.each([
    ["mismatched match definition", [
      { _T: "LogMatchDefinition", MatchId: "match.bro.competitive.pc-2018-42.steam.duo.as.2026.07.15.12.other-match" },
      { _T: "LogMatchStart", _D: matchAttr.createdAt },
      { _T: "LogPlayerAttack", attacker: { accountId: PLAYER_ID, name: NICKNAME } },
    ]],
    ["missing requested account evidence", [
      ...validRecoveryTelemetry().filter((event) => event._T !== "LogPlayerAttack"),
      { _T: "LogPlayerAttack", attacker: { accountId: "account-other", name: "Other" } },
    ]],
  ] as const)("ordinary detail rejects %s telemetry identity before analysis or writes", async (_label, telemetryBody) => {
    mockRecoveryMatchResponse(telemetryBody);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "PUBG_MATCH_TELEMETRY_UNAVAILABLE",
      retryable: false,
    });
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("claim_telemetry_cache_write", expect.anything());
  });

  it("a valid relationship-bound telemetry asset still produces the current v73 analysis", async () => {
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION,
      matchId: MATCH_ID,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockEngineRun).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
  });

  it("an analyzed envelope without requested-account evidence is a miss and refetches canonical telemetry", async () => {
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2.mockImplementation(async (key: string) => key.endsWith("_analyze.json")
      ? JSON.stringify({
        identity: {
          matchId: MATCH_ID,
          platform: "steam",
          playerKey: buildTelemetryPlayerKey(PLAYER_ID),
          mode: "lite",
          telemetryVersion: TELEMETRY_VERSION,
        },
        events: [{
          _T: "LogPlayerAttack",
          attacker: { accountId: "account-other" },
          victim: { accountId: "account-enemy" },
        }],
      })
      : null);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toContain("telemetry-cdn.pubg.com");
    expect(mockEngineRun).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).toHaveBeenCalledTimes(1);
  });

  it("gold simulation IDs do not bypass request validation or leave a scratch-file hook", async () => {
    const source = readFileSync(MATCH_ROUTE_PATH, "utf8");
    expect(source).not.toContain("match-gold-simulation-1234");
    expect(source).not.toContain("scratch/mock_gold_match_data.json");
    expect(existsSync(resolve("app/test-matchcard/page.tsx"))).toBe(false);

    const response = await GET(createMatchRequest({
      matchId: "match-gold-simulation-1234",
      nickname: "not-in-the-match",
    }));

    expect(response.status).not.toBe(200);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it.each([
    ["platform", "xbox"],
    ["source", "external"],
  ])("허용되지 않은 %s를 저장 처리 전 400으로 거부한다", async (key, value) => {
    const response = await GET(new NextRequest(
      `http://localhost/api/pubg/match?matchId=match-1&nickname=PlayerOne&${key}=${value}`,
    ));

    expect(response.status).toBe(400);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
  });

  it.each([
    ["scraper token 환경변수 누락", undefined, undefined, 503],
    ["scraper token 환경변수 공백", "   ", undefined, 503],
    ["scraper Authorization 누락", "scraper-token", undefined, 403],
    ["scraper Authorization 불일치", "scraper-token", "wrong-token", 403],
  ])("%s 시 PUBG API·DB 진입 전 거부한다", async (_case, envToken, headerToken, status) => {
    vi.stubEnv("PUBG_SCRAPER_INTERNAL_TOKEN", envToken ?? "");

    const response = await GET(createMatchRequest({
      source: "scraper",
      scraperToken: headerToken,
    }));

    expect(response.status).toBe(status);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
  });

  it.each([
    ["admin token 환경변수 누락", undefined, undefined, 503],
    ["admin token 환경변수 공백", "   ", undefined, 503],
    ["admin header 누락", "admin-token", undefined, 403],
    ["admin header 불일치", "admin-token", "wrong-token", 403],
  ])("force %s 시 캐시·PUBG API·DB 진입 전 거부한다", async (_case, envToken, headerToken, status) => {
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", envToken ?? "");

    const response = await GET(createMatchRequest({ force: true, adminToken: headerToken }));

    expect(response.status).toBe(status);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("scraper+force는 scraper와 admin scope 두 header를 모두 요구한다", async () => {
    vi.stubEnv("PUBG_SCRAPER_INTERNAL_TOKEN", "scraper-token");
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", "admin-token");

    const onlyScraper = await GET(createMatchRequest({
      source: "scraper",
      force: true,
      scraperToken: "scraper-token",
    }));
    expect(onlyScraper.status).toBe(403);

    vi.clearAllMocks();
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_write" ? true : null,
      error: null,
    }));
    mockPubgMatchResponse();
    const onlyAdmin = await GET(createMatchRequest({
      source: "scraper",
      force: true,
      adminToken: "admin-token",
    }));
    expect(onlyAdmin.status).toBe(403);

    expect(mockFrom).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("scraper+force의 두 scope가 유효하면 캐시를 우회하고 scraper로 저장한다", async () => {
    vi.stubEnv("PUBG_SCRAPER_INTERNAL_TOKEN", "scraper-token");
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", "admin-token");

    const response = await GET(createMatchRequest({
      source: "scraper",
      force: true,
      scraperToken: "scraper-token",
      adminToken: "admin-token",
    }));

    expect(response.status).toBe(200);
    expect(mockProcessedTelemetryMaybeSingle).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).toHaveBeenCalledWith(
      mockSupabase,
      expect.objectContaining({ source: "scraper" }),
    );
  });

  it("유효한 admin header는 캐시를 우회하고 query secret은 권한을 부여하지 않는다", async () => {
    vi.stubEnv("ADMIN_REVALIDATE_TOKEN", "admin-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        data: {
          fullResult: {
            v: 72,
            stats: { name: NICKNAME },
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
            cached: true,
          },
        },
      },
      error: null,
    });

    const querySecretResponse = await GET(createMatchRequest({ force: true, secret: "admin-token" }));
    expect(querySecretResponse.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_write" ? true : null,
      error: null,
    }));
    mockPubgMatchResponse();
    const headerResponse = await GET(createMatchRequest({ force: true, adminToken: "admin-token" }));
    expect(headerResponse.status).toBe(200);
    expect(mockProcessedTelemetryMaybeSingle).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalled();
  });

  it("PUBG API 예외의 player·match·error 원문을 운영 보고에 남기지 않는다", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(
      new Error(`private-error ${NICKNAME} ${PLAYER_ID} ${MATCH_ID}`),
    ));

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "매치 데이터를 처리할 수 없습니다.",
      errorCode: "PUBG_MATCH_UNKNOWN",
      retryable: true,
    });
    expect(mockReportPubgApiError).toHaveBeenCalledTimes(1);
    const serializedReport = JSON.stringify(mockReportPubgApiError.mock.calls);
    for (const sensitiveValue of ["private-error", NICKNAME, PLAYER_ID, MATCH_ID]) {
      expect(serializedReport).not.toContain(sensitiveValue);
    }
  });

  it("찾을 수 없는 PUBG 매치를 404와 구조화 오류 컨텍스트로 반환한다", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "PUBG에서 해당 매치 데이터를 더 이상 제공하지 않습니다. 저장된 기본 전적은 계속 확인할 수 있습니다.",
      errorCode: "PUBG_MATCH_NOT_FOUND",
      retryable: false,
    });
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      route: "/api/pubg/match",
      status: 404,
      message: "PUBG_MATCH_NOT_FOUND",
      notify: false,
      context: expect.objectContaining({ failureStage: "match_fetch", upstreamStatus: 404 }),
    }));

    const secondResponse = await GET(createMatchRequest());
    expect(secondResponse.status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockReportPubgApiError).toHaveBeenCalledTimes(1);
  });

  it.each([72, 71])("R2 미설정에서 v%s stale 분석 캐시는 성공 응답으로 제공하지 않는다", async (version) => {
    mockIsR2Configured.mockReturnValue(false);
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            mapData: undefined,
            v: version,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "텔레메트리 캐시 저장소를 사용할 수 없습니다.",
    });
    // This row has no trusted date, so official match metadata is checked first.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });

  it("R2 미설정·cache miss면 외부 호출과 engine 전에 503으로 차단한다", async () => {
    mockIsR2Configured.mockReturnValue(false);

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "텔레메트리 캐시 저장소를 사용할 수 없습니다.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("telemetry route는 신뢰할 날짜를 확인한 뒤 R2 미설정이면 503을 반환한다", async () => {
    mockIsR2Configured.mockReturnValue(false);

    const response = await GET_TELEMETRY(new Request(
      `http://localhost/api/pubg/telemetry?matchId=${MATCH_ID}&nickname=${NICKNAME}&platform=steam&mode=lite`,
    ));

    expect(response.status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("stale response remains readable while background failure uses fixed operational reporting", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: {
          fullResult: {
            ...analysisResult,
            v: 71,
            matchId: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          },
        },
      },
      error: null,
    });
    mockEngineRun.mockImplementation(() => {
      throw new Error(`background private ${NICKNAME} ${PLAYER_ID} ${MATCH_ID}`);
    });
    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      v: RESULT_VERSION - 2,
      matchId: MATCH_ID,
    });
    expect(mockAfter).toHaveBeenCalledTimes(1);
    const backgroundWork = mockAfter.mock.calls[0]?.[0];
    expect(backgroundWork).toEqual(expect.any(Function));
    await backgroundWork();
    expect(mockReportPubgApiError).toHaveBeenCalledWith({
      route: "/api/pubg/match/revalidate",
      status: 500,
      message: "Background match reanalysis failed",
      detail: "Sanitized background error",
    });
    const serializedReport = JSON.stringify(mockReportPubgApiError.mock.calls);
    for (const sensitiveValue of ["background private", NICKNAME, PLAYER_ID, MATCH_ID]) {
      expect(serializedReport).not.toContain(sensitiveValue);
    }
  });

  it("stale v72 returns its cached tactical response while scheduling background reanalysis", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      v: RESULT_VERSION - 1,
      matchId: MATCH_ID,
    });
    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("stale comparisons without evidence are sanitized without discarding team shares or relative-independent badges", async () => {
    const staleFullResult = {
      ...analysisResult,
      v: RESULT_VERSION - 1,
      matchId: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      teamImpact: {
        damageImpact: 180,
        killImpact: 240,
        teamDamageShare: 66,
        teamKillShare: 75,
        totalTeamDamage: 900,
        totalTeamKills: 4,
      },
      badges: [
        { id: "ace", name: "에이스", desc: "벤치마크 대비 150% 이상의 영향력" },
        { id: "survivor", name: "생존왕", desc: "자기장에서 100 HP 이상의 피해를 버티며 생존" },
      ],
      eliteBenchmark: {
        avgDamage: 250,
        avgKills: 2,
        sampleCount: 10,
      },
    };
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: staleFullResult },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      v: RESULT_VERSION - 1,
      matchId: MATCH_ID,
      stats: expect.objectContaining({ name: NICKNAME, kills: 3 }),
      teamImpact: expect.objectContaining({
        damageImpact: null,
        killImpact: null,
        teamDamageShare: 66,
        teamKillShare: 75,
      }),
      badges: [{ id: "survivor", name: "생존왕", desc: "자기장에서 100 HP 이상의 피해를 버티며 생존" }],
    });
    expect(body).not.toHaveProperty("eliteBenchmark");
    expect(body).not.toHaveProperty("mapData");
    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("stale comparisons with valid per-metric evidence keep the observed comparison fields", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          teamImpact: { damageImpact: 180, killImpact: 240, teamDamageShare: 66, teamKillShare: 75 },
          badges: [{ id: "ace", name: "에이스" }, { id: "survivor", name: "생존왕" }],
          eliteBenchmark: {
            sampleCount: 10,
            avgDamage: 250,
            avgKills: 2,
            metricSampleCounts: { avgDamage: 10, avgKills: 10 },
          },
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.teamImpact).toMatchObject({ damageImpact: 180, killImpact: 240 });
    expect(body.badges).toEqual([{ id: "ace", name: "에이스" }, { id: "survivor", name: "생존왕" }]);
    expect(body.eliteBenchmark).toMatchObject({
      sampleCount: 10,
      avgDamage: 250,
      avgKills: 2,
      metricSampleCounts: { avgDamage: 10, avgKills: 10 },
    });
  });

  it("stale comparisons ignore fabricated direct benchmark count aliases", async () => {
    const staleFullResult = {
      ...analysisResult,
      v: RESULT_VERSION - 1,
      matchId: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      teamImpact: { damageImpact: 180, killImpact: 240, teamDamageShare: 66, teamKillShare: 75 },
      badges: [{ id: "ace", name: "에이스" }, { id: "survivor", name: "생존왕" }],
      eliteBenchmark: {
        sampleCount: 10,
        avgDamage: 250,
        avgKills: 2,
        avgDamageCount: 10,
        avgKillsCount: 10,
      },
    };
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: staleFullResult },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.teamImpact).toMatchObject({ damageImpact: null, killImpact: null });
    expect(body.badges).toEqual([{ id: "survivor", name: "생존왕" }]);
    expect(body).not.toHaveProperty("eliteBenchmark");
    expect(body.sampleParticipants).toEqual([]);
    expect(body.stats.playerId).toBe(buildTelemetryPlayerKey(PLAYER_ID));
    expect(staleFullResult.teamImpact.damageImpact).toBe(180);
    expect(staleFullResult.badges).toHaveLength(2);
    expect(staleFullResult.eliteBenchmark).toHaveProperty("avgDamageCount", 10);
  });

  it("stale comparisons treat zero benchmark denominators as unavailable", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          teamImpact: { damageImpact: 180, killImpact: 240, teamDamageShare: 66, teamKillShare: 75 },
          badges: [{ id: "ace", name: "에이스" }, { id: "survivor", name: "생존왕" }],
          eliteBenchmark: {
            sampleCount: 10,
            avgDamage: 0,
            avgKills: 0,
            metricSampleCounts: { avgDamage: 10, avgKills: 10 },
          },
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.teamImpact).toMatchObject({ damageImpact: null, killImpact: null });
    expect(body.badges).toEqual([{ id: "survivor", name: "생존왕" }]);
    expect(body).not.toHaveProperty("eliteBenchmark");
  });

  it("loopback recovery gate enables synchronous v72 reanalysis only with exact token", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    // The deployed v72 row may expose the new SQL column explicitly as NULL;
    // this is equivalent to an omitted marker for local recovery preflight.
    mockGlobalBenchmarkMaybeSingle.mockResolvedValueOnce({
      data: recoveryGlobalBenchmarkRow({ calculation_version: null }),
      error: null,
    });
    mockRecoveryMatchResponse([...validRecoveryTelemetry(), hotdropLanding]);

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(200);
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("ingest_hotdrop_match", expect.anything());
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockBuildBenchmarkRow).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith(
      "finalize_telemetry_cache_recovery",
      expect.objectContaining({
        p_processed_guard: expect.objectContaining({
          matchId: MATCH_ID,
          playerId: NICKNAME.toLowerCase(),
          platform: "steam",
          resultVersion: RESULT_VERSION - 1,
          accountId: PLAYER_ID,
        }),
        p_benchmark_guard: expect.objectContaining({
          id: 1,
          matchId: MATCH_ID,
          playerId: NICKNAME.toLowerCase(),
          platform: "steam",
          filterVersion: null,
          populationEvidenceVersion: null,
        }),
        p_rows: expect.objectContaining({
          master: expect.objectContaining({
            match_id: MATCH_ID,
            telemetry_version: TELEMETRY_VERSION,
          }),
          processed: expect.objectContaining({
            match_id: MATCH_ID,
            player_id: NICKNAME.toLowerCase(),
            platform: "steam",
          }),
          benchmark: expect.objectContaining({
            match_id: MATCH_ID,
            filter_version: BENCHMARK_FILTER_VERSION,
            population_evidence_version: POPULATION_EVIDENCE_VERSION,
          }),
        }),
      }),
    );
    const finalizeArgs = (mockRpc.mock.calls as unknown as Array<[string, any]>).find(
      ([name]) => name === "finalize_telemetry_cache_recovery",
    )?.[1];
    expect(finalizeArgs?.p_benchmark_guard).not.toHaveProperty("calculationVersion");
    const uploadCall = mockUploadRecoveryObjectToR2.mock.invocationCallOrder[0];
    const finalizeCall = mockRpc.mock.invocationCallOrder[
      mockRpc.mock.calls.findIndex(([name]) => name === "finalize_telemetry_cache_recovery")
    ];
    expect(uploadCall).toBeLessThan(finalizeCall);
    expect((await response.json()).v).toBe(RESULT_VERSION);
  });

  it("recovery master row keeps the canonical upstream map id when the result uses a localized name", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockEngineRun.mockReturnValueOnce({ ...analysisResult, mapName: "태이고" });
    mockRecoveryMatchResponse(validRecoveryTelemetry(), {
      matchAttributes: { ...matchAttr, mapName: "Tiger_Main" },
    });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));
    const finalizeCall = (mockRpc.mock.calls as unknown as Array<[string, any]>).find(
      ([name]) => name === "finalize_telemetry_cache_recovery",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      mapName: "태이고",
      matchInfo: { map: "태이고", mapId: "taego" },
    });
    expect(finalizeCall?.[1]?.p_rows?.master).toMatchObject({
      map_name: "Tiger_Main",
    });
  });

  it("recovery finalization failure leaves the uploaded object and lease for reconciliation", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === "finalize_telemetry_cache_recovery"
        ? { data: { ok: false, code: "processed_guard_mismatch" }, error: null }
        : {
            data: name === "claim_telemetry_cache_recovery_write" ? true : null,
            error: null,
          },
    ));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBeGreaterThanOrEqual(400);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    const uploadedKey = mockUploadRecoveryObjectToR2.mock.calls[0]?.[0];
    expect(uploadedKey).toEqual(expect.stringContaining("telemetry-map/"));
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery rejects before upload and releases only its owned lease", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    // Recovery must exercise the ineligible-row branch; the hoisted default
    // mock is inferred as non-null, so keep this one-shot null explicit.
    mockBuildBenchmarkRow.mockReturnValueOnce(null as any);
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_recovery_write" ? true : null,
      error: null,
    }));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
  });

  it.each([
    ["credentials missing", new Error("r2-credentials-missing")],
    ["plain 412 status", { status: 412 }],
    ["metadata 412 status", { $metadata: { httpStatusCode: 412 } }],
    ["PreconditionFailed name", { name: "PreconditionFailed" }],
    ["PreconditionFailed code", { code: "PreconditionFailed" }],
    ["PreconditionFailed Code", { Code: "PreconditionFailed" }],
  ])("recovery upload rejection preserves the lease for reconciliation (%s)", async (_label, uploadError) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockUploadRecoveryObjectToR2.mockRejectedValueOnce(uploadError);
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_recovery_write" ? true : null,
      error: null,
    }));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).toHaveBeenCalledTimes(1);
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith(
      "release_telemetry_cache_recovery_write",
      expect.anything(),
    );
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("finalize_telemetry_cache_recovery", expect.anything());
  });

  it.each([
    ["ambiguous upload", "COMPENSATION_FAILED"],
  ])("recovery upload rejection leaves object and lease for reconciliation (%s)", async (
    _label,
    expectedSuffix,
  ) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockUploadRecoveryObjectToR2.mockRejectedValueOnce(new Error("upload response lost"));
    mockRpc.mockImplementation((name: string) => {
      if (name === "claim_telemetry_cache_recovery_write") {
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: `BENCHMARK_RECOVERY_${expectedSuffix}`,
      retryable: false,
    });
    const uploadedKey = mockUploadRecoveryObjectToR2.mock.calls[0]?.[0];
    expect(uploadedKey).toEqual(expect.stringContaining("telemetry-map/"));
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("finalize_telemetry_cache_recovery", expect.anything());
  });

  it("recovery compensates a known SQLSTATE rollback without retrying the RPC", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockRpc.mockImplementation((name: string) => {
      if (name === "finalize_telemetry_cache_recovery") {
        return Promise.resolve({ data: null, error: { code: "23505" }, status: 409 });
      }
      return Promise.resolve({
        data: name === "claim_telemetry_cache_recovery_write" ? true : null,
        error: null,
      });
    });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockRpc.mock.calls.filter(([name]) => name === "finalize_telemetry_cache_recovery")).toHaveLength(1);
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery leaves object and lease pending when a concurrent writer changes ownership", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockRpc.mockImplementation((name: string) => {
      if (name === "finalize_telemetry_cache_recovery") {
        return Promise.resolve({ data: { ok: false, code: "benchmark_guard_mismatch" }, error: null });
      }
      if (name === "claim_telemetry_cache_recovery_write") {
        return Promise.resolve({ data: true, error: null });
      }
      if (name === "release_telemetry_cache_recovery_write") {
        return Promise.resolve({ data: null, error: { code: "release_failed" }, status: 503 });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery retries an ambiguous RPC response and does not compensate an already-committed state", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    let finalizeCalls = 0;
    mockRpc.mockImplementation((name: string) => {
      if (name === "finalize_telemetry_cache_recovery") {
        finalizeCalls += 1;
        return finalizeCalls === 1
          ? Promise.reject(new Error("response lost after commit"))
          : Promise.resolve({ data: { ok: true, code: "already_finalized" }, error: null });
      }
      return Promise.resolve({
        data: name === "claim_telemetry_cache_recovery_write" ? true : null,
        error: null,
      });
    });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(200);
    expect(finalizeCalls).toBe(2);
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery refuses a future/current global benchmark marker before telemetry, reservation, or persistence", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockGlobalBenchmarkMaybeSingle.mockResolvedValueOnce({
      data: recoveryGlobalBenchmarkRow({
        filter_version: BENCHMARK_FILTER_VERSION,
        population_evidence_version: POPULATION_EVIDENCE_VERSION,
      }),
      error: null,
    });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery refuses a non-null calculation marker before telemetry fetch, engine, or R2 upload", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockGlobalBenchmarkMaybeSingle.mockResolvedValueOnce({
      data: recoveryGlobalBenchmarkRow({
        calculation_version: ANALYSIS_CALCULATION_VERSION,
      }),
      error: null,
    });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
      retryable: false,
    });
    // The only fetch is the route's canonical match metadata request. The
    // original telemetry asset must not be fetched after the marker preflight.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery rebinds the global legacy marker after reservation and stops on a concurrent advance", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockGlobalBenchmarkMaybeSingle
      .mockResolvedValueOnce({ data: recoveryGlobalBenchmarkRow(), error: null })
      .mockResolvedValueOnce({
        data: recoveryGlobalBenchmarkRow({
          filter_version: BENCHMARK_FILTER_VERSION - 1,
          population_evidence_version: null,
        }),
        error: null,
      });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("claim_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
  });

  it("recovery rejects a v72 account mismatch against the upstream participant before reservation or analysis", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    const mismatchedV72 = {
      match_id: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      data: { fullResult: {
        ...analysisResult,
        v: RESULT_VERSION - 1,
        matchId: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        stats: { ...analysisResult.stats, playerId: "account-not-upstream" },
      } },
    };
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: mismatchedV72, error: null });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
      retryable: false,
    });
    // Only the upstream match request occurs; the telemetry asset fetch and
    // every reservation/engine/R2/DB persistence side effect are untouched.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery requires account identity evidence in telemetry even when the nickname matches", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    const telemetryWithoutAccount = [
      ...validRecoveryTelemetry().slice(0, 2),
      {
        _T: "LogPlayerAttack",
        _D: "2026-07-15T00:01:00.000Z",
        attacker: { name: NICKNAME },
        victim: { name: "Enemy" },
      },
    ];
    const fetchMock = mockRecoveryMatchResponse(telemetryWithoutAccount);

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_TELEMETRY_INVALID",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery stops before claiming when the deterministic v61 target already exists", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2.mockResolvedValue("existing-v61-target");

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_TARGET_EXISTS",
      retryable: false,
    });
    expect(mockDownloadFromR2).toHaveBeenCalledTimes(1);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("claimed recovery preserves a post-claim target-exists 409 after one successful exact release", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("existing-v61-target");
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_recovery_write"
        ? true
        : name === "release_telemetry_cache_recovery_write"
          ? true
          : null,
      error: null,
    }));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_TARGET_EXISTS",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockRpc.mock.calls.filter(([name]) => name === "release_telemetry_cache_recovery_write"))
      .toHaveLength(1);
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it("claimed recovery releases its exact lease when the post-claim R2 read fails", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("r2 read unavailable"));
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_recovery_write"
        ? true
        : name === "release_telemetry_cache_recovery_write"
          ? true
          : null,
      error: null,
    }));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("finalize_telemetry_cache_recovery", expect.anything());
    expect(mockRpc.mock.calls.filter(([name]) => (
      name === "release_telemetry_cache_recovery_write"
    ))).toHaveLength(1);
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it.each([
    ["no-op release", { data: false, error: null }],
    ["release error", { data: null, error: { code: "release_failed" }, status: 503 }],
  ])("claimed recovery maps a pre-upload R2 read rejection with %s to compensation failure", async (_label, releaseResult) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("r2 read unavailable"));
    mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === "claim_telemetry_cache_recovery_write"
        ? { data: true, error: null }
        : name === "release_telemetry_cache_recovery_write"
          ? releaseResult
          : { data: null, error: null },
    ));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("finalize_telemetry_cache_recovery", expect.anything());
    expect(mockRpc.mock.calls.filter(([name]) => name === "release_telemetry_cache_recovery_write"))
      .toHaveLength(1);
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it.each([
    ["false", { data: false, error: null }],
    ["error", { data: null, error: { code: "release_failed" }, status: 503 }],
  ])("claimed recovery maps a post-claim target-exists release %s to compensation failure", async (_label, releaseResult) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockDownloadFromR2
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("existing-v61-target");
    mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === "claim_telemetry_cache_recovery_write"
        ? { data: true, error: null }
        : name === "release_telemetry_cache_recovery_write"
          ? releaseResult
          : { data: null, error: null },
    ));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockRpc.mock.calls.filter(([name]) => name === "release_telemetry_cache_recovery_write"))
      .toHaveLength(1);
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it("claimed recovery preserves a generic pre-upload benchmark error after successful exact release", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
          stats: { ...analysisResult.stats, playerId: PLAYER_ID },
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    mockBuildBenchmarkRow.mockReturnValueOnce(null as any);
    mockRpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "claim_telemetry_cache_recovery_write"
        ? true
        : name === "release_telemetry_cache_recovery_write"
          ? true
          : null,
      error: null,
    }));

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
      retryable: false,
    });
    expect(mockUploadRecoveryObjectToR2).not.toHaveBeenCalled();
    expect(mockRpc.mock.calls.filter(([name]) => name === "release_telemetry_cache_recovery_write"))
      .toHaveLength(1);
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it("claimed recovery rechecks the canonical row before engine, R2, or persistence side effects", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    const v72 = {
      match_id: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      data: { fullResult: {
        ...analysisResult,
        v: RESULT_VERSION - 1,
        matchId: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
      } },
    };
    const v73 = {
      ...v72,
      data: { fullResult: {
        ...v72.data.fullResult,
        v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION,
        populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
      } },
    };
    // Cached gate, GET freshness, pre-claim freshness all observe v72. The
    // post-claim read observes v73 and must release without running the
    // analysis engine or writing R2.
    mockProcessedTelemetryMaybeSingle
      .mockResolvedValueOnce({ data: v72, error: null })
      .mockResolvedValueOnce({ data: v72, error: null })
      .mockResolvedValueOnce({ data: v72, error: null })
      .mockResolvedValueOnce({ data: v73, error: null });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("claim_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
  });

  it("recovery rechecks v72 after benchmark lookup before engine, R2, or persistence side effects", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    const sharedFullResult: Record<string, unknown> = {
      ...analysisResult,
      v: RESULT_VERSION - 1,
      matchId: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
    };
    const sharedProcessedRow = {
      match_id: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      data: { fullResult: sharedFullResult },
    };
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: sharedProcessedRow, error: null });
    // Model another worker finalizing v73 while the route awaits the
    // benchmark lookup. The final recovery read must reject before any
    // AnalysisEngine, R2, or persistence work begins.
    mockFetchTierBenchmarkStats.mockImplementation(async () => {
      const fullResult = sharedProcessedRow.data.fullResult;
      fullResult.v = RESULT_VERSION;
      fullResult.populationEvidenceVersion = POPULATION_EVIDENCE_VERSION;
      return {};
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
      retryable: false,
    });
    expect(mockFetchTierBenchmarkStats).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
  });

  it("recovery accepts the current Kakao telemetry asset shape and binds its MatchId", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "kakao",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "kakao",
        } },
      },
      error: null,
    });
    const telemetryUrl = "https://telemetry-cdn.pubg.com/bluehole-pubg/kakao/2026/07/15/12/45/asset-1-telemetry.json";
    mockRecoveryMatchResponse(validRecoveryTelemetry("kakao"), { telemetryUrl });

    const response = await GET(createMatchRequest({
      platform: "kakao",
      recoveryToken: "canary-token",
    }));

    expect(response.status).toBe(200);
    expect(mockAnalysisEngine).toHaveBeenCalledTimes(1);
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockBuildBenchmarkRow).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith(
      "finalize_telemetry_cache_recovery",
      expect.objectContaining({
        p_platform: "kakao",
        p_processed_guard: expect.objectContaining({ platform: "kakao" }),
      }),
    );
  });

  it("recovery gate ignores non-loopback origins even with flag and token", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest({ host: "preview.example.com", recoveryToken: "canary-token" }));

    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("recovery gate rejects an inexact token and keeps the background boundary", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest({ recoveryToken: "wrong-token" }));

    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it.each([
    ["disabled flag", "false", "canary-token"],
    ["missing server token", "true", "canary-token"],
  ])("recovery header with %s fails closed before PUBG, after, or engine work", async (_label, flag, headerToken) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", flag);
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", _label === "missing server token" ? "" : "canary-token");
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest({ recoveryToken: headerToken }));

    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("an authorized recovery header only enables synchronous reanalysis for immediately previous v72", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 2,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it.each([
    ["no asset", undefined, {}],
    ["404 telemetry", [], { telemetryStatus: 404 }],
    ["empty array", [], {}],
    ["irrelevant events", [{ _T: "LogUnknown", attacker: { accountId: PLAYER_ID } }], {}],
  ])("recovery rejects %s telemetry before engine, DB, or R2 marker", async (_label, payload, options) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    if (_label === "no asset") {
      mockPubgMatchResponse({ includeAsset: false });
    } else {
      mockRecoveryMatchResponse(payload, options);
    }

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBeGreaterThanOrEqual(400);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: expect.stringMatching(/^BENCHMARK_RECOVERY_/),
      retryable: false,
    });
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockEngineRun).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["non-https", "http://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["untrusted host", "https://evil.example/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["private address", "https://127.0.0.1/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["explicit default port", "https://telemetry-cdn.pubg.com:443/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["encoded path", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset%2D1-telemetry.json"],
    ["extra path segment", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1/asset-1-telemetry.json"],
    ["repeated path separator", "https://telemetry-cdn.pubg.com/bluehole-pubg//steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["dot path segment", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/./asset-1-telemetry.json"],
    ["trailing path separator", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json/"],
    ["one-digit hour", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/1/45/asset-1-telemetry.json"],
    ["three-digit hour", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/123/45/asset-1-telemetry.json"],
    ["hour out of range", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/24/00/asset-1-telemetry.json"],
    ["one-digit minute", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/5/asset-1-telemetry.json"],
    ["minute out of range", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/60/asset-1-telemetry.json"],
    ["unrelated telemetry filename", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/other-telemetry.json"],
    ["query marker", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json?"],
    ["hash marker", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json#"],
    ["invalid path", "https://telemetry-cdn.pubg.com/not-telemetry.json"],
    ["empty asset URL", ""],
  ] as const)("recovery rejects %s telemetry asset URL before the telemetry fetch", async (_label, telemetryUrl) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
    });
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry(), { telemetryUrl });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: expect.stringMatching(/^BENCHMARK_RECOVERY_TELEMETRY_(?:INVALID|REQUIRED)$/),
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
  });

  it.each([
    ["empty", ""],
    ["redirected host", "https://evil.example/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
    ["same-host wrong path", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/other-telemetry.json"],
    ["same-host query", "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json?cache=1"],
    ["explicit default port", "https://telemetry-cdn.pubg.com:443/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json"],
  ] as const)("recovery rejects telemetry response with %s final URL", async (_label, telemetryResponseUrl) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
    });
    const telemetryUrl = "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/asset-1-telemetry.json";
    const fetchMock = mockRecoveryMatchResponse(validRecoveryTelemetry(), { telemetryUrl, telemetryResponseUrl });

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_TELEMETRY_INVALID",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ redirect: "error" });
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
  });

  it.each([
    ["missing asset relationship", { assetRelationshipId: null }],
    ["mismatched asset relationship", { assetRelationshipId: "asset-other" }],
    ["malformed asset filename", { telemetryUrl: "https://telemetry-cdn.pubg.com/bluehole-pubg/steam/2026/07/15/12/45/not-telemetry.json" }],
    ["wrong MatchId prefix/platform", { telemetryBody: validRecoveryTelemetry("kakao") }],
    ["wrong telemetry match", { telemetryBody: [
      { _T: "LogMatchDefinition", MatchId: "match-other" },
      { _T: "LogMatchStart", _D: matchAttr.createdAt },
      { _T: "LogPlayerAttack", attacker: { accountId: PLAYER_ID, name: NICKNAME } },
    ] }],
  ] as const)("recovery binds %s to the requested match and canonical asset", async (_label, options) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
    });
    const telemetryBody = "telemetryBody" in options ? options.telemetryBody : validRecoveryTelemetry();
    const fetchMock = mockRecoveryMatchResponse(telemetryBody, options);

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: expect.stringMatching(/^BENCHMARK_RECOVERY_TELEMETRY_(?:INVALID|REQUIRED)$/),
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(
      "telemetryBody" in options ? 2 : 1,
    );
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery rejects an extra canonical MatchDefinition instead of accepting a valid target among mixed identities", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    const telemetryBody = [
      ...validRecoveryTelemetry(),
      {
        _T: "LogMatchDefinition",
        MatchId: "match.bro.competitive.pc-2018-42.steam.duo.as.2026.07.15.12.other-match",
      },
    ];
    const fetchMock = mockRecoveryMatchResponse(telemetryBody);

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_TELEMETRY_INVALID",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
  });

  it("recovery rejects a canonical telemetry event with no target identity evidence", async () => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse([
      { _T: "LogMatchStart", _D: matchAttr.createdAt },
      { _T: "LogPlayerAttack", attacker: { accountId: "account-other" }, victim: { accountId: "account-enemy" } },
    ]);

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockUploadToR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["returned failure", "BENCHMARK_RECOVERY_COMPENSATION_FAILED", () => mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === "finalize_telemetry_cache_recovery"
        ? { data: { ok: false, code: "benchmark_guard_mismatch" }, error: null }
        : { data: name === "claim_telemetry_cache_recovery_write" ? true : null, error: null },
    ))],
    ["Promise reject", "BENCHMARK_RECOVERY_RECONCILIATION_FAILED", () => mockRpc.mockImplementation((name: string) => (
      name === "finalize_telemetry_cache_recovery"
        ? Promise.reject(new Error("finalize rejected"))
        : Promise.resolve({ data: name === "claim_telemetry_cache_recovery_write" ? true : null, error: null })
    ))],
  ])("authorized recovery turns atomic finalization %s into a non-2xx response", async (_label, expectedErrorCode, arrange) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: {
        match_id: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
        data: { fullResult: {
          ...analysisResult,
          v: RESULT_VERSION - 1,
          matchId: MATCH_ID,
          player_id: NICKNAME.toLowerCase(),
          platform: "steam",
        } },
      },
      error: null,
    });
    mockRecoveryMatchResponse(validRecoveryTelemetry());
    arrange();

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBeGreaterThanOrEqual(400);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: expectedErrorCode,
      retryable: false,
    });
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockPersistMatchAnalysis).not.toHaveBeenCalled();
    expect(mockDeleteObjectsFromR2).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_recovery_write", expect.anything());
    expect(mockRpc).not.toHaveBeenCalledWith("release_telemetry_cache_write", expect.anything());
  });

  it.each([
    ["missing", null],
    ["current marked", { v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION, populationEvidenceVersion: POPULATION_EVIDENCE_VERSION }],
    ["current unmarked", { v: RESULT_VERSION }],
  ])("authorized recovery header rejects %s cached evidence before PUBG/background/engine work", async (_label, versionFields) => {
    vi.stubEnv("BENCHMARK_RECOVERY_SYNC_STALE", "true");
    vi.stubEnv("BENCHMARK_RECOVERY_TOKEN", "canary-token");
    const cachedData = versionFields === null ? null : {
      match_id: MATCH_ID,
      player_id: NICKNAME.toLowerCase(),
      platform: "steam",
      data: { fullResult: {
        ...analysisResult,
        ...versionFields,
        matchId: MATCH_ID,
        player_id: NICKNAME.toLowerCase(),
        platform: "steam",
      } },
    };
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({ data: cachedData, error: null });
    mockPubgMatchResponse();

    const response = await GET(createMatchRequest({ recoveryToken: "canary-token" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      errorCode: "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockAnalysisEngine).not.toHaveBeenCalled();
  });

  it("production background 분기는 Next.js after만 사용한다", () => {
    const source = readFileSync(MATCH_ROUTE_PATH, "utf8");

    expect(source).toMatch(/import\s*\{[^}]*after[^}]*\}\s*from\s*["']next\/server["']/);
    expect(source).toContain("after(async () =>");
    expect(source).not.toContain("request.waitUntil");
  });

  it("Supabase schema cache 장애는 DB 로깅 없이 503으로 빠르게 차단하고 잠시 회로를 연다", async () => {
    mockProcessedTelemetryMaybeSingle.mockResolvedValue({
      data: null,
      error: { code: "PGRST002", message: "schema cache unavailable" },
      status: 503,
    });

    const firstResponse = await GET(createMatchRequest());

    expect(firstResponse.status).toBe(503);
    expect(firstResponse.headers.get("retry-after")).toBe("30");
    expect(fetch).not.toHaveBeenCalled();
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
    expect(mockProcessedTelemetryMaybeSingle).toHaveBeenCalledTimes(1);

    const secondResponse = await GET(createMatchRequest());

    expect(secondResponse.status).toBe(503);
    expect(mockProcessedTelemetryMaybeSingle).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("elite scraper caller contract", () => {
  it("daily scraper job은 내부 scraper와 admin 재검증 secret을 모두 전달한다", () => {
    const workflow = readFileSync(DAILY_TASKS_WORKFLOW_PATH, "utf8");
    const scraperStep = workflow.slice(
      workflow.indexOf("- name: Run Smart Scraper"),
      workflow.indexOf("- name: Extract Bluezone Statistics"),
    );

    expect(scraperStep).toContain("PUBG_SCRAPER_INTERNAL_TOKEN: ${{ secrets.PUBG_SCRAPER_INTERNAL_TOKEN }}");
    expect(scraperStep).toContain("ADMIN_REVALIDATE_TOKEN: ${{ secrets.ADMIN_REVALIDATE_TOKEN }}");
  });

  it("query token을 사용하지 않고 벤치마커 경기를 scraper Bearer로 호출한다", () => {
    const source = readFileSync(SCRAPER_PATH, "utf8");

    expect(source).not.toContain("secret=");
    expect(source).toContain("PUBG_SCRAPER_INTERNAL_TOKEN");
    expect(source).toContain("ADMIN_REVALIDATE_TOKEN");
    expect(source).toMatch(/PUBG_SCRAPER_INTERNAL_TOKEN\?\.trim\(\)/);
    expect(source).toMatch(/ADMIN_REVALIDATE_TOKEN\?\.trim\(\)/);
    // 명단 밖 참가자 샘플링은 정리 대상에서 빠지므로 호출 경로가 하나여야 한다.
    expect(source.match(/source=scraper/g)).toHaveLength(1);
    expect(source).toMatch(/Authorization:\s*`Bearer \$\{PUBG_SCRAPER_INTERNAL_TOKEN\}`/);
    expect(source).toMatch(/X-BGMS-Admin-Token/);
    expect(source).toContain("describeScraperRequestFailure");
    expect(source).toContain("스크래퍼 요청 실패");
    expect(source).toContain("스크래퍼 실행 요약");
    expect(source).not.toMatch(/console\.(?:log|error)\([^\n]*(?:nickname|matchId|sampleName|apiErr\.response|error\.message)/);
  });

  it("match route가 query secret을 읽지 않고 non-empty header token만 검증한다", () => {
    const source = readFileSync(MATCH_ROUTE_PATH, "utf8");

    expect(source).not.toMatch(/searchParams\.get\(["']secret["']\)/);
    expect(source).toContain("PUBG_SCRAPER_INTERNAL_TOKEN");
    expect(source).toContain("X-BGMS-Admin-Token");
    expect(source).toContain("timingSafeEqual");
  });
});
