import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerClient,
  mockCreateSupabaseAdminClient,
  mockReadPubgCache,
  mockWritePubgCache,
  mockReadSeasonsCache,
  mockWriteSeasonsCache,
  mockClaimForceRefresh,
  mockReportPubgApiError,
  mockIsPlayerPrivate,
  mockTrackPubgRateLimit,
  mockFetch,
  mockRecordBanObservation,
  mockReadBanStatus,
  mockAfter,
  mockReadActivePlayerQuota,
} = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockCreateSupabaseAdminClient: vi.fn(),
  mockReadPubgCache: vi.fn(),
  mockWritePubgCache: vi.fn(),
  mockReadSeasonsCache: vi.fn(),
  mockWriteSeasonsCache: vi.fn(),
  mockClaimForceRefresh: vi.fn(),
  mockReportPubgApiError: vi.fn(),
  mockIsPlayerPrivate: vi.fn(),
  mockTrackPubgRateLimit: vi.fn(),
  mockFetch: vi.fn(),
  mockRecordBanObservation: vi.fn(),
  mockReadBanStatus: vi.fn(),
  mockAfter: vi.fn(),
  mockReadActivePlayerQuota: vi.fn(),
}));

vi.mock("@/lib/pubg/banWatch.server", () => ({
  recordPlayerBanObservation: mockRecordBanObservation,
  readPlayerBanStatus: mockReadBanStatus,
}));

vi.mock("@/lib/server/serviceRoleSupabase.server", () => ({
  createServiceRoleSupabase: mockCreateServerClient,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateSupabaseAdminClient,
}));

vi.mock("@/lib/pubg/responseCache", () => ({
  buildPlayerCacheKey: (platform: string, nickname: string, season: string | null) => (
    `player:${platform}:${nickname.toLowerCase()}:${season || "current"}`
  ),
  buildPlayerRefreshLockKey: (platform: string, nickname: string) => (
    `refresh:${platform.trim().toLowerCase()}:${nickname.trim().toLowerCase()}`
  ),
  claimForceRefresh: mockClaimForceRefresh,
  readPubgCache: mockReadPubgCache,
  writePubgCache: mockWritePubgCache,
  // 시즌 목록 공유 캐시는 비어 있는 것으로 두어 /seasons 조회 경로를 그대로 검증한다.
  readPubgSeasonsCache: mockReadSeasonsCache,
  writePubgSeasonsCache: mockWriteSeasonsCache,
}));

// 캐시 응답 뒤 이력 복구는 after()로 예약만 확인한다(요청 범위 밖에서 실제 after는 예외를 던진다).
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: mockAfter,
}));

vi.mock("@/lib/pubg/playerQuota.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/pubg/playerQuota.server")>(),
  readActivePlayerQuota: mockReadActivePlayerQuota,
}));

vi.mock("@/lib/pubg-analysis/pubgApiTracker", () => ({
  trackPubgRateLimit: mockTrackPubgRateLimit,
}));

vi.mock("@/lib/pubg/apiHelper", () => ({
  reportPubgApiError: mockReportPubgApiError,
}));

vi.mock("@/lib/pubg/privatePlayers", () => ({
  isPlayerPrivate: mockIsPlayerPrivate,
}));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({
  resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null),
}));

type QueryResult = { data: unknown; error: unknown };

function queryChain(result: QueryResult) {
  const chain: Record<string, any> = {};
  for (const method of [
    "select",
    "eq",
    "in",
    "order",
    "limit",
    "range",
    "abortSignal",
    "upsert",
    "is",
    "or",
  ]) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }
  chain.maybeSingle = vi.fn().mockResolvedValue(result);
  chain.single = vi.fn().mockResolvedValue(result);
  // Supabase query builders are thenable. Keeping this behavior in the mock
  // catches accidental `await`/chain regressions without making network calls.
  chain.then = (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) => (
    Promise.resolve(result).then(resolve, reject)
  );
  chain.catch = (reject: (reason: unknown) => unknown) => Promise.resolve(result).catch(reject);
  return chain;
}

function configureSupabase(cacheRow: unknown = null) {
  const playerCache = queryChain({ data: cacheRow, error: null });
  const matchModes = queryChain({ data: [], error: null });
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "pubg_player_cache") return playerCache;
      if (table === "match_master_telemetry") return matchModes;
      throw new Error(`unexpected Supabase table: ${table}`);
    }),
    rpc,
  };
  mockCreateServerClient.mockReturnValue(supabase);

  const adminUpsert = vi.fn().mockResolvedValue({ data: null, error: null });
  const partialQuery = queryChain({ data: [{ id: 'account.fixture1' }], error: null });
  const adminUpdate = vi.fn().mockReturnValue(partialQuery);
  const adminInsert = vi.fn().mockReturnValue(partialQuery);
  const adminFrom = vi.fn((table: string) => {
    if (table !== "pubg_player_cache") throw new Error(`unexpected admin table: ${table}`);
    return { upsert: (data: unknown, options: { ignoreDuplicates?: boolean }) => options?.ignoreDuplicates ? adminInsert(data, options) : adminUpsert(data, options), update: adminUpdate };
  });
  const discoveryRpc = vi.fn<(rpcName: string) => Promise<{ data: unknown; error: unknown }>>((rpcName: string) => {
    if (rpcName === "suggest_similar_players") {
      return Promise.resolve({ data: [], error: null });
    }
    return Promise.resolve({ data: null, error: null });
  });
  mockCreateSupabaseAdminClient.mockReturnValue({ from: adminFrom, rpc: discoveryRpc });

  return { playerCache, matchModes, rpc, adminUpsert, discoveryRpc, adminUpdate, adminInsert, partialQuery };
}

function jsonResponse(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/vnd.api+json",
      ...headers,
    },
  });
}

function malformedResponse(body: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/vnd.api+json",
      ...headers,
    },
  });
}

function statsBucket(overrides: Record<string, unknown> = {}) {
  return {
    roundsPlayed: 12,
    kills: 4,
    assists: 3,
    wins: 1,
    damageDealt: 420,
    dBNOs: 2,
    ...overrides,
  };
}

function playerPayload() {
  return {
    data: [{
      id: "account.fixture1",
      attributes: { name: "Fixture_Player", banType: "None", clanId: null },
      relationships: { matches: { data: [] } },
    }],
  };
}

function seasonsPayload() {
  return {
    data: [{
      id: "pc-2026-01",
      name: "Season 1",
      attributes: { isCurrentSeason: true },
    }, {
      id: "pc-2025-99",
      name: "Season 99",
      attributes: { isCurrentSeason: false },
    }],
  };
}

function rankedPayload(kills = 8) {
  return {
    data: {
      attributes: {
        rankedGameModeStats: {
          "solo-fpp": statsBucket({ kills }),
          "duo-fpp": statsBucket({ kills: 2 }),
          "squad-fpp": statsBucket({ kills: 3 }),
        },
      },
    },
  };
}

function normalPayload(kills = 5) {
  return {
    data: {
      attributes: {
        gameModeStats: {
          "solo-fpp": statsBucket({ kills }),
          "duo-fpp": statsBucket({ kills: 2 }),
          "squad-fpp": statsBucket({ kills: 3 }),
        },
      },
    },
  };
}

function cachedModeBuckets(kills = 1) {
  return {
    solo: statsBucket({ kills }),
    duo: statsBucket({ kills: 2 }),
    squad: statsBucket({ kills: 3 }),
  };
}

type FetchPlan = Partial<Record<
  "player" | "seasons" | "season" | "ranked" | "mastery",
  Array<Response | Error>
>>;

type FetchCall = { url: string; init?: RequestInit };

function classifyFetch(url: string): keyof FetchPlan {
  if (url.includes("/survival_mastery")) return "mastery";
  // URLSearchParams encodes square brackets in the actual route URL.
  if (url.includes("/players?") && (
    url.includes("filter[playerNames]=") || url.includes("filter%5BplayerNames%5D=")
  )) return "player";
  if (url.endsWith("/seasons")) return "seasons";
  if (url.endsWith("/ranked")) return "ranked";
  if (/\/seasons\/[^/]+$/.test(url)) return "season";
  throw new Error(`unexpected PUBG URL: ${url}`);
}

function installFetch(plan: FetchPlan): FetchCall[] {
  const calls: FetchCall[] = [];
  const queues = new Map<string, Array<Response | Error>>(
    Object.entries(plan).map(([key, values]) => [key, [...(values || [])]]),
  );
  mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = classifyFetch(url);
    const next = queues.get(key)?.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    throw new Error(`no fixture for ${key}: ${url}`);
  });
  return calls;
}

function request(url = "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam", signal?: AbortSignal) {
  return new Request(url, { signal });
}

function playerCalls(calls: FetchCall[]) {
  return calls.filter((call) => call.url.includes("/players?") && (
    call.url.includes("filter[playerNames]=") || call.url.includes("filter%5BplayerNames%5D=")
  ));
}

function staleCacheRow(normal: unknown = cachedModeBuckets(1)): any {
  return {
    id: "account.fixture1",
    nickname: "Fixture_Player",
    lower_nickname: "fixture_player",
    platform: "steam",
    seasons_list: seasonsPayload().data,
    last_season_id: "pc-2026-01",
    season_stats_data: {
      "pc-2026-01": {
        ranked: rankedPayload(1).data.attributes.rankedGameModeStats,
        normal,
      },
    },
    recent_match_ids: [],
    clan_data: null,
    survival_mastery_data: null,
    survival_mastery_updated_at: "2026-08-01T00:00:00.000Z",
    weapon_mastery_data: [],
    ban_type: "None",
    updated_at: "2026-08-01T00:00:00.000Z",
  };
}

async function loadRoute() {
  vi.resetModules();
  return import("../app/api/pubg/player/route");
}

describe("player route recovery contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PUBG_API_KEY", "fixture-api-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-service-role");
    mockReadBanStatus.mockResolvedValue(null);
    mockRecordBanObservation.mockResolvedValue({ code: "recorded" });
    mockReadPubgCache.mockResolvedValue(null);
    mockWritePubgCache.mockResolvedValue(undefined);
    mockReadSeasonsCache.mockResolvedValue(null);
    mockWriteSeasonsCache.mockResolvedValue(undefined);
    mockClaimForceRefresh.mockResolvedValue(true);
    mockReadActivePlayerQuota.mockResolvedValue(null);
    mockReportPubgApiError.mockResolvedValue(undefined);
    mockIsPlayerPrivate.mockResolvedValue(false);
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses the ban observation time on cached profiles without recording a new check", async () => {
    configureSupabase(staleCacheRow());
    mockReadBanStatus.mockResolvedValue({ status: "permanent", rawType: "PermanentBan", checkedAt: "2026-09-10T00:00:00Z" });
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ banStatus: "permanent", banCheckedAt: "2026-09-10T00:00:00Z" });
    expect(mockRecordBanObservation).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("does not fabricate an observation timestamp if the new store is unavailable", async () => {
    configureSupabase(staleCacheRow());
    mockReadBanStatus.mockRejectedValue(new Error("migration unavailable"));
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body.banCheckedAt).toBeUndefined();
    expect(mockRecordBanObservation).not.toHaveBeenCalled();
  });

  it.each([
    ["일반 캐시", "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam", 0],
    ["명시 시즌 캐시", "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=pc-2026-01", null],
    ["자동 갱신 잠금 충돌 캐시", "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto", 0],
  ])("%s 성공 응답은 미검색 캐시에 최초 조회를 조건부 기록한다", async (_path, url, searchCount) => {
    const cacheRow = { ...staleCacheRow(), search_count: searchCount };
    if (url.includes("refresh=auto")) {
      cacheRow.updated_at = "2026-01-01T00:00:00.000Z";
      cacheRow.last_seen_at = "2026-01-01T00:00:00.000Z";
      mockClaimForceRefresh.mockResolvedValue(false);
    }
    const { adminUpdate, partialQuery } = configureSupabase(cacheRow);
    const { GET } = await loadRoute();

    const response = await GET(request(url));

    expect(response.status).toBe(200);
    expect(adminUpdate).toHaveBeenCalledTimes(1);
    expect(adminUpdate).toHaveBeenCalledWith({ search_count: 1 });
    expect(partialQuery.eq).toHaveBeenCalledWith("id", "account.fixture1");
    expect(partialQuery.eq).toHaveBeenCalledWith("platform", "steam");
    expect(partialQuery.or).toHaveBeenCalledWith("search_count.is.null,search_count.eq.0");
    expect(adminUpdate.mock.calls[0][0]).not.toHaveProperty("updated_at");
    expect(adminUpdate.mock.calls[0][0]).not.toHaveProperty("last_seen_at");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["일반 캐시", "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam"],
    ["명시 시즌 캐시", "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=pc-2026-01"],
  ])("%s는 이미 검색된 계정에 추가 저장하지 않는다", async (_path, url) => {
    const { adminUpdate } = configureSupabase({ ...staleCacheRow(), search_count: 4 });
    const { GET } = await loadRoute();

    const response = await GET(request(url));

    expect(response.status).toBe(200);
    expect(adminUpdate).not.toHaveBeenCalled();
  });

  it("미검색 캐시 계정의 private 차단은 search_count를 기록하지 않는다", async () => {
    mockIsPlayerPrivate.mockResolvedValue(true);
    const { adminUpdate } = configureSupabase({ ...staleCacheRow(), search_count: 0 });
    const { GET } = await loadRoute();

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(adminUpdate).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each(["error", "rejected"])("최초 조회 기록 저장 %s는 503으로 fail-closed 처리한다", async (failure) => {
    const { partialQuery, adminUpdate } = configureSupabase({ ...staleCacheRow(), search_count: 0 });
    if (failure === "error") {
      partialQuery.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "store offline" } }).then(resolve);
    } else {
      partialQuery.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => (
        Promise.reject(new Error("store offline")).then(resolve, reject)
      );
    }
    const { GET } = await loadRoute();

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({ code: "PLAYER_UPSTREAM_UNAVAILABLE", retryable: true });
    expect(response.headers.get("retry-after")).toBe("30");
    expect(adminUpdate).toHaveBeenCalledWith({ search_count: 1 });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("keeps missing upstream ban types unknown when persistence fails", async () => {
    configureSupabase();
    const player = playerPayload();
    delete (player.data[0].attributes as { banType?: string }).banType;
    mockRecordBanObservation.mockRejectedValue(new Error("store offline"));
    installFetch({ player: [jsonResponse(player)], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const response = await GET(request());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ banType: "Unknown", banStatus: "unknown", banCheckedAt: expect.any(String) });
    expect(mockRecordBanObservation).toHaveBeenCalledWith(expect.objectContaining({ accountId: "account.fixture1", banType: "Unknown" }));
  });

  it("시즌 목록은 플랫폼별 공유 캐시를 먼저 쓰고, 받아 온 목록은 공유 캐시에 저장한다", async () => {
    configureSupabase();
    mockReadSeasonsCache.mockResolvedValue(seasonsPayload().data);
    const cachedCalls = installFetch({ player: [jsonResponse(playerPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const cached = await GET(request());
    expect(cached.status).toBe(200);
    expect((await cached.json()).syncStatus).toBe("saved");
    expect(cachedCalls.some((call) => call.url.endsWith("/seasons"))).toBe(false);
    expect(mockReadSeasonsCache).toHaveBeenCalledWith("steam");
    expect(mockWriteSeasonsCache).not.toHaveBeenCalled();

    mockReadSeasonsCache.mockResolvedValue(null);
    configureSupabase();
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    expect((await (await loadRoute()).GET(request())).status).toBe(200);
    expect(mockWriteSeasonsCache).toHaveBeenCalledWith("steam", expect.arrayContaining([expect.objectContaining({ id: "pc-2026-01" })]));
  });

  it("강제 갱신이 상류 오류로 실패하면 남은 갱신 잠금(60초)에 맞춰 다시 시도 시간을 알린다", async () => {
    configureSupabase(staleCacheRow());
    installFetch({ player: [jsonResponse({}, 503), jsonResponse({}, 503)] });
    const { GET } = await loadRoute();
    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect((await response.json()).retryAfterSeconds).toBe(60);
    // 갱신이 아닌 첫 검색 실패는 잠금이 없으므로 기존 30초를 유지한다.
    configureSupabase();
    installFetch({ player: [jsonResponse({}, 503), jsonResponse({}, 503)] });
    const plain = await (await loadRoute()).GET(request());
    expect(plain.headers.get("Retry-After")).toBe("30");
    expect((await plain.json()).retryAfterSeconds).toBeUndefined();
  });

  it.each([false, true])('preserves 99 IDs before partial season failure (discovery fails=%s)', async (failDiscovery) => {
    const { discoveryRpc, adminUpsert } = configureSupabase();
    if (failDiscovery) discoveryRpc.mockResolvedValue({ data:null, error:{message:'offline'} });
    const player = playerPayload();
    const ids=Array.from({length:99},(_,i)=>`match-${i}`);
    player.data[0].relationships.matches.data=ids.map(id=>({id})) as never[];
    installFetch({player:[jsonResponse(player)],seasons:[jsonResponse(seasonsPayload())],
      season:[jsonResponse({},503),jsonResponse({},503)],ranked:[jsonResponse(rankedPayload())],mastery:[jsonResponse({},404)]});
    const {GET}=await loadRoute();
    const response=await GET(request()); const body=await response.json();
    expect(response.status).toBe(200);
    expect(discoveryRpc).toHaveBeenCalledWith('record_pubg_match_discovery',expect.objectContaining({p_match_ids:ids,p_account_id:'account.fixture1'}));
    expect(body.recentMatches).toHaveLength(20);
    expect(body.collectionMatchIds).toEqual(ids);
    expect(body.historyDiscoveryStatus).toBe(failDiscovery ? "failed" : "queued");
    expect(body.syncStatus).toBe("partial");
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it.each([
    ["empty", malformedResponse("", 200)],
    ["truncated", malformedResponse('{"data":[', 200)],
  ])("recovers one transient %s player payload and writes only the complete response", async (_label, invalidFirst) => {
    const { adminUpsert } = configureSupabase();
    const calls = installFetch({
      player: [invalidFirst, jsonResponse(playerPayload())],
      seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())],
      ranked: [jsonResponse(rankedPayload(8))],
      mastery: [jsonResponse({}, 404)],
    });
    const route = await loadRoute();

    const response = await route.GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.nickname).toBe("Fixture_Player");
    expect(body.stats.ranked.solo).toMatchObject({ kills: 8 });
    expect(body.stats.normal.solo).toMatchObject({ kills: 5 });
    expect(body.statsAvailability).toMatchObject({
      ranked: { status: "ready" },
      normal: { status: "ready" },
    });
    expect(body.updatedAt).toEqual(expect.any(String));
    expect(playerCalls(calls)).toHaveLength(2);
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
    expect(adminUpsert).toHaveBeenCalledTimes(1);
    expect(adminUpsert.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      updated_at: expect.any(String),
      season_stats_data: expect.any(Object),
    }));
    expect(mockWritePubgCache).not.toHaveBeenCalled();
    expect(adminUpsert.mock.calls[0]?.[0].updated_at).toBe(body.updatedAt);
  });

  it.each([0, 3, 45])("waits for the save and serves the same refreshed records on default and explicit-season reloads (%s matches)", async (matchCount) => {
    const { adminUpsert, playerCache } = configureSupabase({
      ...staleCacheRow(), recent_match_ids: Array.from({ length: 20 }, (_, index) => `older-match-${index}`),
    });
    mockReadPubgCache.mockResolvedValue({
      accountId: "account.fixture1", nickname: "Fixture_Player", platform: "steam",
      seasonId: "pc-2026-01", stats: { ranked: cachedModeBuckets(1), normal: cachedModeBuckets(1) },
      recentMatches: ["before-refresh"],
    });
    let finishWrite!: () => void;
    const writeCompleted = new Promise<void>((resolve) => { finishWrite = resolve; });
    adminUpsert.mockImplementation(async (savedRow) => {
      await writeCompleted;
      playerCache.maybeSingle.mockResolvedValue({ data: savedRow, error: null });
      return { data: null, error: null };
    });
    const player = playerPayload();
    const ids = Array.from({ length: matchCount }, (_, index) => `new-match-${index}`);
    player.data[0].relationships.matches.data = ids.map((id) => ({ id })) as never[];
    installFetch({ player: [jsonResponse(player)], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload(7))], ranked: [jsonResponse(rankedPayload(9))], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    let responded = false;
    const refreshed = GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=pc-2026-01&refresh=true",
    )).then((response) => { responded = true; return response; });
    try {
      await vi.waitFor(() => expect(adminUpsert).toHaveBeenCalledTimes(1));
      expect(responded).toBe(false);
    } finally {
      finishWrite();
    }
    const refreshResponse = await refreshed;
    expect(refreshResponse.status).toBe(200);
    const body = await refreshResponse.json();
    expect(body.recentMatches).toEqual(ids.slice(0, 20));
    expect(body.collectionMatchIds).toEqual(ids);
    for (const seasonQuery of ["", "&season=pc-2026-01"]) {
      const response = await GET(request(
        `http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam${seasonQuery}`,
      ));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        seasonId: body.seasonId, stats: body.stats, recentMatches: ids.slice(0, 20), collectionMatchIds: ids, updatedAt: body.updatedAt,
      });
    }
    expect(mockReadPubgCache).not.toHaveBeenCalled();
    expect(adminUpsert.mock.calls[0][0].recent_match_ids).toEqual(ids);
    expect(mockWritePubgCache).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  it.each(["error", "rejected"])("does not report a successful refresh when saving fails (%s)", async (failure) => {
    const { adminUpsert } = configureSupabase(staleCacheRow());
    if (failure === "error") adminUpsert.mockResolvedValue({ data: null, error: { message: "store offline" } });
    else adminUpsert.mockRejectedValue(new Error("store offline"));
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const response = await GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true",
    ));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      syncStatus: "save_failed",
      // A failed DB acknowledgement must not make fresh upstream data look
      // durable: the prior stored timestamp remains the only sync timestamp.
      updatedAt: "2026-08-01T00:00:00.000Z",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, "player_id_missing"],
    [false, "player_id_missing"],
    [true, "player_privacy_protected"],
  ])("비공개 보호 표시가 %s인 ID 누락 응답의 사유를 기록하고 캐시를 보존한다", async (privacyProtected, issue) => {
    const { adminUpsert, adminUpdate, discoveryRpc } = configureSupabase(staleCacheRow());
    const player = playerPayload();
    Reflect.deleteProperty(player.data[0], "id");
    Object.assign(player.data[0].attributes, { isPrivacyProtected: privacyProtected });
    installFetch({ player: [jsonResponse(player, 200, { "content-type": "application/json" })] });
    const { GET } = await loadRoute();
    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));

    expect(response.status).toBe(503);
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({
        failureStage: "player",
        errorCode: "invalid_shape",
        upstreamStatus: 200,
        contentType: "application/json",
        responseBytes: new TextEncoder().encode(JSON.stringify(player)).byteLength,
        validationIssue: issue,
        source: "player_refresh",
      }),
    }));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(adminUpdate).not.toHaveBeenCalled();
    expect(discoveryRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["player_matches_missing", { assets: { data: [] } }],
    ["player_matches_not_array", { matches: { data: null } }],
    ["player_match_id_missing", { matches: { data: [{}] } }],
  ])("records %s without accepting unverified history or replacing the cache", async (issue, relationships) => {
    const { adminUpsert, adminUpdate, discoveryRpc } = configureSupabase(staleCacheRow());
    const player = playerPayload();
    player.data[0].relationships = relationships as never;
    installFetch({ player: [jsonResponse(player)] });
    const { GET } = await loadRoute();
    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    expect(response.status).toBe(503);
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.stringContaining(`"validationIssue":"${issue}"`),
    }));
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(adminUpdate).not.toHaveBeenCalled();
    expect(discoveryRpc).not.toHaveBeenCalled();
  });

  it("refresh=auto는 15분 지난 DB 전적만 같은 lock으로 갱신한다", async () => {
    const cacheRow = staleCacheRow();
    cacheRow.updated_at = "2026-01-01T00:00:00.000Z";
    const { adminUpsert, discoveryRpc } = configureSupabase(cacheRow);
    const player = playerPayload();
    player.data[0].relationships.matches.data = [{ id: "match-newest" }] as never[];
    installFetch({ player: [jsonResponse(player)], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();

    const response = await GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto",
    ));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mockClaimForceRefresh).toHaveBeenCalledWith("refresh:steam:fixture_player");
    expect(body).toMatchObject({
      syncStatus: "saved",
      historyDiscoveryStatus: "queued",
      retryAfterSeconds: 60,
    });
    expect(adminUpsert).toHaveBeenCalledWith(expect.objectContaining({
      recent_match_ids: ["match-newest"], updated_at: body.updatedAt,
    }), { onConflict: "id" });
    expect(discoveryRpc).toHaveBeenCalledWith("record_pubg_match_discovery", expect.objectContaining({
      p_match_ids: ["match-newest"],
    }));
  });

  it("refresh=auto는 15분 이내 DB 전적과 lock 충돌에서 기존 값을 cached로 반환한다", async () => {
    const fresh = staleCacheRow();
    fresh.updated_at = new Date().toISOString();
    fresh.season_stats_data["pc-2026-01"].statsAvailability = {
      ranked: { status: "ready" }, normal: { status: "ready" },
    };
    configureSupabase(fresh);
    const { GET } = await loadRoute();
    const freshResponse = await GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto",
    ));
    expect(freshResponse.status).toBe(200);
    expect((await freshResponse.json()).syncStatus).toBe("cached");
    expect(mockClaimForceRefresh).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();

    const stale = staleCacheRow();
    stale.updated_at = "2026-01-01T00:00:00.000Z";
    stale.last_seen_at = "2026-01-01T00:00:00.000Z";
    configureSupabase(stale);
    mockClaimForceRefresh.mockResolvedValue(false);
    const collisionResponse = await GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto",
    ));
    expect(collisionResponse.status).toBe(200);
    const collisionBody = await collisionResponse.json();
    expect(collisionBody).toMatchObject({
      syncStatus: "partial",
      retryAfterSeconds: 60,
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("수동 갱신이 웹·앱 공용 잠금과 겹치면 PUBG를 다시 부르지 않고 저장된 전적과 대기 시간을 준다", async () => {
    configureSupabase(staleCacheRow());
    mockClaimForceRefresh.mockResolvedValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { GET } = await loadRoute();

    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accountId: "account.fixture1", retryAfterSeconds: 60 });
    expect(mockClaimForceRefresh).toHaveBeenCalledWith("refresh:steam:fixture_player");
    expect(mockFetch).not.toHaveBeenCalled();
    const logged = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(logged).toContainEqual(expect.objectContaining({ event: "pubg_collect", kind: "self_rate_limited", source: "player_refresh" }));
    expect(JSON.stringify(logged)).not.toMatch(/Fixture_Player|account\.fixture1/i);
    warn.mockRestore();
  });

  it("저장된 전적이 없는 수동 갱신의 잠금 충돌은 기존 429 계약을 유지한다", async () => {
    configureSupabase(null);
    mockClaimForceRefresh.mockResolvedValue(false);
    const { GET } = await loadRoute();
    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("refresh=auto는 PUBG 잔여 한도가 수동 갱신 몫 이하이면 reset까지 저장된 값을 준다", async () => {
    const cacheRow = staleCacheRow();
    cacheRow.updated_at = "2026-01-01T00:00:00.000Z";
    configureSupabase(cacheRow);
    mockReadActivePlayerQuota.mockResolvedValue({ remaining: 3, resetAtMs: Date.now() + 42_000 });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { GET } = await loadRoute();

    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(41);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(42);
    expect(mockClaimForceRefresh).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    vi.mocked(console.warn).mockRestore();
  });

  it.each([5, 7, 8])("캐시가 없는 자동 갱신도 잔여 %i회에서 한도와 잠금을 검사한다", async (remaining) => {
    configureSupabase(null);
    mockReadActivePlayerQuota.mockResolvedValue({ remaining, resetAtMs: Date.now() + 30_000 });
    mockClaimForceRefresh.mockResolvedValue(false);
    const { GET } = await loadRoute();
    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto"));
    expect(response.status).toBe(429);
    expect(mockClaimForceRefresh).toHaveBeenCalledTimes(remaining === 8 ? 1 : 0);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("수동 갱신은 여유분을 쓰되 잔여 한도가 0이면 PUBG를 부르지 않고 reset까지 429를 준다", async () => {
    configureSupabase(staleCacheRow());
    mockReadActivePlayerQuota.mockResolvedValue({ remaining: 2, resetAtMs: Date.now() + 30_000 });
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const allowed = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    expect(allowed.status).toBe(200);
    expect(mockFetch).toHaveBeenCalled();

    mockFetch.mockClear();
    mockClaimForceRefresh.mockClear();
    mockReadActivePlayerQuota.mockResolvedValue({ remaining: 0, resetAtMs: Date.now() + 30_000 });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const blocked = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ code: "PLAYER_RATE_LIMITED", retryable: true });
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(29);
    expect(mockClaimForceRefresh).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    vi.mocked(console.warn).mockRestore();
  });

  it("캐시 응답은 비어 있는 발견 큐 복구를 응답 뒤로 예약한다", async () => {
    const fresh = staleCacheRow();
    fresh.updated_at = new Date().toISOString();
    configureSupabase(fresh);
    const { GET } = await loadRoute();
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("refresh=auto는 방금 저장된 부분 전적도 다시 갱신한다", async () => {
    const partial = staleCacheRow();
    partial.updated_at = new Date().toISOString();
    partial.season_stats_data["pc-2026-01"].statsAvailability = {
      ranked: { status: "ready" }, normal: { status: "unavailable" },
    };
    configureSupabase(partial);
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();

    const response = await GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=auto",
    ));

    expect(response.status).toBe(200);
    expect(mockClaimForceRefresh).toHaveBeenCalledWith("refresh:steam:fixture_player");
    expect((await response.json()).syncStatus).toBe("saved");
  });

  it("신규 부분 저장은 updatedAt을 만들지 않고 partial 상태로 남긴다", async () => {
    const { adminInsert } = configureSupabase();
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ error: "normal unavailable" }, 503)], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.syncStatus).toBe("partial");
    expect(body.updatedAt).toBeUndefined();
    expect(adminInsert).toHaveBeenCalledWith(expect.objectContaining({ updated_at: null }), { onConflict: "id", ignoreDuplicates: true });
  });

  it("경기 분석이 만든 닉네임 매핑 행은 저장된 전적으로 보지 않고 일반 검색에서 PUBG를 조회한다", async () => {
    const { adminUpsert } = configureSupabase({
      id: "account.fixture1",
      nickname: "Fixture_Player",
      lower_nickname: "fixture_player",
      platform: "steam",
      updated_at: null,
      search_count: 0,
      season_stats_data: null,
      seasons_list: null,
      last_season_id: null,
      recent_match_ids: null,
    });
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockFetch).toHaveBeenCalled();
    expect(mockClaimForceRefresh).not.toHaveBeenCalled();
    expect(body).toMatchObject({ seasonId: "pc-2026-01", syncStatus: "saved" });
    expect(adminUpsert).toHaveBeenCalledWith(expect.objectContaining({
      last_season_id: "pc-2026-01", updated_at: body.updatedAt,
    }), { onConflict: "id" });
  });

  it("시즌 없는 강제 갱신은 캐시의 지난 시즌 대신 현재 시즌을 다시 고른다", async () => {
    const cacheRow = staleCacheRow();
    cacheRow.last_season_id = "pc-2025-99";
    cacheRow.season_stats_data = { "pc-2025-99": cacheRow.season_stats_data["pc-2026-01"] };
    configureSupabase(cacheRow);
    const calls = installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();

    const response = await GET(request("http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.seasonId).toBe("pc-2026-01");
    expect(calls.some((call) => call.url.includes("/seasons/pc-2026-01"))).toBe(true);
    expect(calls.some((call) => call.url.includes("/seasons/pc-2025-99"))).toBe(false);
  });

  it("현재 시즌 일반전이 비어도 경쟁전 기록이 있으면 유지하고 경쟁전을 한 번만 조회한다", async () => {
    const { adminUpsert } = configureSupabase();
    const calls = installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ data: { attributes: { gameModeStats: {} } } })],
      ranked: [jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ seasonId: "pc-2026-01", syncStatus: "saved", stats: { ranked: { solo: { roundsPlayed: 12 } } } });
    expect(calls.filter(({ url }) => classifyFetch(url) === "ranked")).toHaveLength(1);
    expect(calls.some(({ url }) => url.includes("/seasons/pc-2025-99"))).toBe(false);
    expect(adminUpsert).toHaveBeenCalledWith(expect.objectContaining({ last_season_id: "pc-2026-01" }), { onConflict: "id" });
  });

  it.each(["normal", "ranked"])("두 모드가 빈 현재 시즌에서 이전 시즌의 %s 기록을 찾는다", async (mode) => {
    configureSupabase();
    const emptyNormal = { data: { attributes: { gameModeStats: { "squad-fpp": statsBucket({ roundsPlayed: 0 }) } } } };
    const emptyRanked = { data: { attributes: { rankedGameModeStats: {} } } };
    // 공유 캐시는 현재 시즌이 첫 항목이라는 보장이 없고 미래 시즌도 포함할 수 있다.
    mockReadSeasonsCache.mockResolvedValue([
      { id: "pc-2027-01" }, seasonsPayload().data[1], seasonsPayload().data[0], { id: "pc-2024-99" },
    ]);
    const calls = installFetch({ player: [jsonResponse(playerPayload())],
      season: [jsonResponse(emptyNormal), jsonResponse(mode === "normal" ? normalPayload() : emptyNormal)],
      ranked: [jsonResponse(emptyRanked), jsonResponse(rankedPayload())], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ seasonId: "pc-2025-99", syncStatus: "saved" });
    expect(calls.filter(({ url }) => classifyFetch(url) === "ranked")).toHaveLength(2);
    expect(calls.filter(({ url }) => classifyFetch(url) === "season").map(({ url }) => url.split("/").pop())).toEqual(["pc-2026-01", "pc-2025-99"]);
  });

  it("이전 후보 세 시즌도 두 모드가 비면 현재 시즌을 유지하고 조회를 재사용한다", async () => {
    configureSupabase();
    mockReadSeasonsCache.mockResolvedValue([
      { id: "pc-2018-44", isCurrentSeason: true },
      ...[40, 41, 42, 43].map((number) => ({ id: `pc-2018-${number}` })),
    ]);
    const calls = installFetch({ player: [jsonResponse(playerPayload())],
      season: Array.from({ length: 4 }, () => jsonResponse({ data: { attributes: { gameModeStats: {} } } })),
      ranked: Array.from({ length: 4 }, () => jsonResponse({ data: { attributes: { rankedGameModeStats: {} } } })),
      mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ seasonId: "pc-2018-44", syncStatus: "saved" });
    expect(calls.filter(({ url }) => classifyFetch(url) === "ranked")).toHaveLength(4);
    expect(calls.filter(({ url }) => classifyFetch(url) === "season").map(({ url }) => url.split("/").pop())).toEqual([
      "pc-2018-44", "pc-2018-43", "pc-2018-42", "pc-2018-41",
    ]);
    expect(calls.some(({ url }) => url.includes("/seasons/pc-2018-40"))).toBe(false);
  });

  it("현재 시즌 경쟁전 조회 실패는 빈 기록으로 취급하거나 다시 요청하지 않는다", async () => {
    configureSupabase();
    const calls = installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ data: { attributes: { gameModeStats: {} } } })],
      ranked: [jsonResponse({}, 429)], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ seasonId: "pc-2026-01", statsAvailability: { ranked: { status: "unavailable" }, normal: { status: "ready" } } });
    expect(calls.filter(({ url }) => classifyFetch(url) === "ranked")).toHaveLength(1);
    expect(calls.some(({ url }) => url.includes("/seasons/pc-2025-99"))).toBe(false);
  });

  it("returns 503 for a repeated malformed player payload instead of misclassifying it as not found", async () => {
    const { adminUpsert } = configureSupabase();
    installFetch({
      player: [malformedResponse('{"data":[', 200), malformedResponse('{"data":', 200)],
    });
    const route = await loadRoute();

    const response = await route.GET(request());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toEqual(expect.objectContaining({ error: expect.any(String) }));
    expect(body.code).not.toBe("PLAYER_NOT_FOUND");
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      route: "/api/pubg/player",
      status: 503,
    }));
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it("saves successful ranked stats and preserves stale normal stats with a version guard", async () => {
    const cacheRow = staleCacheRow();
    const { adminUpsert, adminUpdate } = configureSupabase(cacheRow);
    const calls = installFetch({
      player: [jsonResponse(playerPayload())],
      seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ error: "normal unavailable" }, 503)],
      ranked: [jsonResponse(rankedPayload(9))],
      mastery: [jsonResponse({}, 404)],
    });
    const route = await loadRoute();

    const response = await route.GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true",
    ));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.stats.ranked.solo).toMatchObject({ kills: 9 });
    expect(body.stats.normal.solo).toMatchObject({ kills: 1 });
    expect(body.statsAvailability.ranked).toMatchObject({ status: "ready" });
    expect(body.statsAvailability.normal).toMatchObject({
      status: "stale",
      updatedAt: "2026-08-01T00:00:00.000Z",
    });
    const savedSeason = adminUpdate.mock.calls[0][0].season_stats_data[body.seasonId];
    expect(savedSeason.ranked.solo.kills).toBe(9);
    expect(savedSeason.normal).toEqual(cacheRow.season_stats_data['pc-2026-01'].normal);
    expect(playerCalls(calls)).toHaveLength(1);
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it('keeps newly discovered IDs and successful normal stats on reload after ranked fails', async () => {
    const old = { ...staleCacheRow(), recent_match_ids: ['old'], last_seen_at: '2026-08-01T00:00:00.000Z' };
    const { adminUpdate, partialQuery, playerCache } = configureSupabase(old);
    adminUpdate.mockImplementation((saved) => {
      playerCache.maybeSingle.mockResolvedValue({ data: { ...old, ...saved }, error: null });
      return partialQuery;
    });
    const player = playerPayload();
    const ids = Array.from({ length: 45 }, (_, i) => `new-${i}`);
    player.data[0].relationships.matches.data = ids.map(id => ({ id })) as never[];
    installFetch({ player: [jsonResponse(player)], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload(9))], ranked: [jsonResponse({}, 503), jsonResponse({}, 503)], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const refreshed = await GET(request('http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=pc-2026-01&refresh=true'));
    expect(refreshed.status).toBe(200);
    const body = await (await GET(request())).json();
    expect(body.collectionMatchIds).toEqual(ids);
    expect(body.stats.normal.solo.kills).toBe(9);
    expect(body.statsAvailability.ranked.status).toBe('unavailable');
    expect(body.updatedAt).toBe(old.updated_at);
    expect(partialQuery.eq).toHaveBeenCalledWith('updated_at', old.updated_at);
    expect(partialQuery.eq).toHaveBeenCalledWith('last_seen_at', old.last_seen_at);
  });

  it('rejects a partial save if a concurrent refresh has changed the stored version', async () => {
    const { partialQuery, adminUpsert } = configureSupabase(staleCacheRow());
    partialQuery.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
    installFetch({ player: [jsonResponse(playerPayload())], seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse(normalPayload())], ranked: [jsonResponse({}, 503), jsonResponse({}, 503)], mastery: [jsonResponse({}, 404)] });
    const { GET } = await loadRoute();
    const response = await GET(request('http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true'));
    expect(response.status).toBe(200);
    expect((await response.json()).syncStatus).toBe('save_failed');
    expect(adminUpsert).not.toHaveBeenCalled();
  });

  it("saves successful ranked stats without fabricating unavailable normal stats", async () => {
    const { adminUpsert, adminInsert } = configureSupabase();
    installFetch({
      player: [jsonResponse(playerPayload())],
      seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ error: "normal unavailable" }, 503)],
      ranked: [jsonResponse(rankedPayload(9))],
      mastery: [jsonResponse({}, 404)],
    });
    const route = await loadRoute();

    const response = await route.GET(request(
      "http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&refresh=true",
    ));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.stats.ranked.solo).toMatchObject({ kills: 9 });
    expect(body.stats.normal).toBeNull();
    expect(body.statsAvailability.normal).toMatchObject({ status: "unavailable" });
    expect(adminInsert).toHaveBeenCalledWith(expect.objectContaining({ season_stats_data: expect.objectContaining({ [body.seasonId]: expect.objectContaining({ ranked: expect.objectContaining({ solo: expect.objectContaining({ kills: 9 }) }) }) }) }), { onConflict: 'id', ignoreDuplicates: true });
    expect(adminInsert.mock.calls[0][0].season_stats_data[body.seasonId].normal).toBeUndefined();
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it("keeps an explicitly requested season on stats failure and never probes another season", async () => {
    const { adminUpsert } = configureSupabase(staleCacheRow());
    const calls = installFetch({
      player: [jsonResponse(playerPayload())],
      seasons: [jsonResponse(seasonsPayload())],
      season: [jsonResponse({ error: "explicit season unavailable" }, 503)],
      ranked: [jsonResponse({ error: "explicit season unavailable" }, 503)],
      mastery: [jsonResponse({}, 404)],
    });
    const route = await loadRoute();
    const explicitSeason = "pc-2026-explicit";

    const response = await route.GET(request(
      `http://localhost/api/pubg/player?nickname=Fixture_Player&platform=steam&season=${explicitSeason}&refresh=true`,
    ));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.seasonId).toBe(explicitSeason);
    expect(body.statsAvailability.ranked).toMatchObject({ status: "unavailable" });
    expect(body.statsAvailability.normal).toMatchObject({ status: "unavailable" });
    expect(calls.some(({ url }) => url.includes("/seasons/pc-2026-01"))).toBe(false);
    expect(calls.some(({ url }) => url.includes("/seasons/pc-2025-99"))).toBe(false);
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it("preserves the player-not-found contract for a genuine 404 identity response", async () => {
    const { adminUpsert, discoveryRpc } = configureSupabase();
    installFetch({
      player: [jsonResponse({ errors: [{ status: "404", title: "Not Found" }] }, 404)],
    });
    const route = await loadRoute();

    const response = await route.GET(request());
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual(expect.objectContaining({ code: "PLAYER_NOT_FOUND" }));
    expect(discoveryRpc).toHaveBeenCalledWith("suggest_similar_players", expect.any(Object));
    expect(mockReportPubgApiError).not.toHaveBeenCalled();
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it("returns Retry-After seconds for a player rate-limit response", async () => {
    const { adminUpsert } = configureSupabase();
    installFetch({
      player: [jsonResponse({ errors: [{ status: "429", title: "Too Many Requests" }] }, 429, {
        "retry-after": "37",
      })],
    });
    const route = await loadRoute();

    const response = await route.GET(request());
    const body = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(body).toEqual(expect.objectContaining({
      code: "PLAYER_RATE_LIMITED",
      retryable: true,
    }));
    expect(mockReportPubgApiError).toHaveBeenCalledWith(expect.objectContaining({
      status: 429,
      context: expect.objectContaining({ upstreamStatus: 429 }),
    }));
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });

  it("propagates a client abort to the in-flight upstream request and leaves caches untouched", async () => {
    const { adminUpsert } = configureSupabase();
    let upstreamSignal: AbortSignal | null | undefined;
    mockFetch.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      upstreamSignal = init?.signal;
      if (upstreamSignal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      return new Promise<Response>((_resolve, reject) => {
        upstreamSignal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
      });
    });
    const route = await loadRoute();
    const controller = new AbortController();
    const responsePromise = route.GET(request(undefined, controller.signal));

    for (let attempt = 0; attempt < 30 && !upstreamSignal; attempt += 1) {
      await Promise.resolve();
    }
    expect(upstreamSignal).toBeDefined();
    controller.abort();
    const response = await responsePromise;

    expect(upstreamSignal?.aborted).toBe(true);
    expect([499, 503]).toContain(response.status);
    expect(adminUpsert).not.toHaveBeenCalled();
    expect(mockWritePubgCache).not.toHaveBeenCalled();
  });
});
