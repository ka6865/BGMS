import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readHistoryIngest: vi.fn(),
  recordDiscoveredMatches: vi.fn(),
  readActivePlayerQuota: vi.fn(),
  blockPrivatePlayer: vi.fn(),
  claimForceRefresh: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/pubg/matchDiscovery.server", () => ({
  readHistoryIngest: mocks.readHistoryIngest,
  recordDiscoveredMatches: mocks.recordDiscoveredMatches,
}));
vi.mock("@/lib/pubg/playerQuota.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/pubg/playerQuota.server")>(),
  readActivePlayerQuota: mocks.readActivePlayerQuota,
}));
vi.mock("@/lib/pubg/privatePlayerGuard", () => ({ blockPrivatePlayer: mocks.blockPrivatePlayer }));
vi.mock("@/lib/pubg/responseCache", () => ({ claimForceRefresh: mocks.claimForceRefresh }));
vi.mock("@/lib/pubg-analysis/pubgApiTracker", () => ({ trackPubgRateLimit: vi.fn() }));

import { recoverMissingHistoryDiscovery } from "@/lib/pubg/historyRecovery.server";

const ACCOUNT = "account.fixture1";

function db(stored: unknown[] = [], error: unknown = null) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "gte"]) chain[method] = vi.fn(() => chain);
  chain.limit = vi.fn().mockResolvedValue({ data: stored, error });
  return { from: vi.fn(() => chain) } as never;
}

function playerResponse(id = ACCOUNT, matches = ["m-new-1", "m-new-2"]) {
  return new Response(JSON.stringify({ data: [{
    type: "player", id,
    attributes: { name: "Renamed_Player", banType: "None", clanId: null },
    relationships: { matches: { data: matches.map((matchId) => ({ type: "match", id: matchId })) } },
  }] }), { status: 200, headers: { "content-type": "application/vnd.api+json" } });
}

const input = { platform: "steam" as const, accountId: ACCOUNT, route: "/test" };

describe("recoverMissingHistoryDiscovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PUBG_API_KEY", "fixture-key");
    vi.stubGlobal("fetch", mocks.fetch);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.readHistoryIngest.mockResolvedValue({ pendingCount: 0, unavailableCount: 1, lastSavedAt: null });
    mocks.readActivePlayerQuota.mockResolvedValue(null);
    mocks.claimForceRefresh.mockResolvedValue(true);
    mocks.blockPrivatePlayer.mockResolvedValue(null);
    mocks.recordDiscoveredMatches.mockImplementation(async () => {
      mocks.readHistoryIngest.mockResolvedValueOnce({ pendingCount: 1 });
    });
    mocks.fetch.mockResolvedValue(playerResponse());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("빈 큐와 빈 저장 이력이면 계정 ID로 최신 경기를 읽어 바뀐 닉네임으로 큐에 넣는다", async () => {
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("queued");
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("filter%5BplayerIds%5D=account.fixture1");
    expect(mocks.blockPrivatePlayer).toHaveBeenCalledWith("steam", "Renamed_Player", ACCOUNT, expect.anything());
    expect(mocks.recordDiscoveredMatches).toHaveBeenCalledWith(
      { platform: "steam", accountId: ACCOUNT, nickname: "Renamed_Player", matchIds: ["m-new-1", "m-new-2"] }, expect.anything());
    expect(mocks.claimForceRefresh).toHaveBeenCalledWith("history-recover:steam:account.fixture1", 21600, expect.anything());
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('"count":1'));
    const lines = [...vi.mocked(console.info).mock.calls, ...vi.mocked(console.warn).mock.calls].map(([line]) => String(line));
    expect(lines.join("\n")).not.toMatch(/account\.fixture1|Renamed_Player|m-new/);
  });

  it("기존 unavailable 경기만 있으면 복구 성공으로 집계하지 않는다", async () => {
    mocks.recordDiscoveredMatches.mockResolvedValueOnce(undefined);
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("not_needed");
    expect(console.info).not.toHaveBeenCalled();
  });

  it.each([
    ["대기열이 남아 있음", () => mocks.readHistoryIngest.mockResolvedValue({ pendingCount: 2, unavailableCount: 0, lastSavedAt: null })],
    ["진행도 RPC를 읽지 못함", () => mocks.readHistoryIngest.mockResolvedValue(null)],
  ])("%s이면 PUBG를 부르지 않는다", async (_label, setup) => {
    setup();
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("not_needed");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("보관 기간 안의 저장 이력이 있으면 복구하지 않는다", async () => {
    await expect(recoverMissingHistoryDiscovery(db([{ match_id: "saved" }]), input)).resolves.toBe("not_needed");
    expect(mocks.claimForceRefresh).not.toHaveBeenCalled();
  });

  it("쿨다운 안의 반복 요청은 PUBG를 다시 부르지 않는다", async () => {
    mocks.claimForceRefresh.mockResolvedValue(false);
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("cooldown");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("자동 복구는 수동 갱신 몫을 남기고, 수동 수집은 한도가 0일 때만 멈춘다", async () => {
    mocks.readActivePlayerQuota.mockResolvedValue({ remaining: 2, resetAtMs: Date.now() + 20_000 });
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("quota_protected");
    expect(mocks.claimForceRefresh).not.toHaveBeenCalled();
    await expect(recoverMissingHistoryDiscovery(db(), { ...input, manual: true })).resolves.toBe("queued");
  });

  it("다른 계정 응답이나 비공개 플레이어는 큐에 넣지 않는다", async () => {
    mocks.fetch.mockResolvedValue(playerResponse("account.other"));
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("account_mismatch");
    mocks.fetch.mockResolvedValue(playerResponse());
    mocks.blockPrivatePlayer.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("private");
    expect(mocks.recordDiscoveredMatches).not.toHaveBeenCalled();
  });

  it("PUBG 429는 비식별 운영 로그로 남기고 실패로 끝낸다", async () => {
    mocks.fetch.mockResolvedValue(new Response("{}", { status: 429, headers: { "content-type": "application/json", "Retry-After": "30" } }));
    await expect(recoverMissingHistoryDiscovery(db(), input)).resolves.toBe("failed");
    const logged = vi.mocked(console.warn).mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(logged).toContainEqual(expect.objectContaining({ event: "pubg_collect", kind: "pubg_rate_limited", upstreamStatus: 429, stage: "history_recovery" }));
    expect(mocks.recordDiscoveredMatches).not.toHaveBeenCalled();
  });
});
