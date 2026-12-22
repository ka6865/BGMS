// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import playerReadyFixture from "./fixtures/stats/player-ready.json";
import summaryReadyFixture from "./fixtures/stats/matches-summary-ready.json";
import type { PlayerStatsResponse } from "@/types/stats-page";

const { trackEventMock } = vi.hoisted(() => ({
  trackEventMock: vi.fn(),
}));

vi.mock("@/lib/analytics", () => ({
  trackEvent: trackEventMock,
}));

import { useStatsPageController } from "@/hooks/useStatsPageController";

const playerReady = playerReadyFixture as PlayerStatsResponse;
const summaryReady = summaryReadyFixture as unknown as {
  summaries: Record<string, unknown>;
  missingMatchIds: string[];
};
const summaryFixture = summaryReady.summaries["match-fixture-1"] as Record<string, unknown>;

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function deferredResponse(body: unknown) {
  let resolve!: () => void;
  let signal: AbortSignal | undefined;
  const promise = new Promise<Response>((done) => {
    resolve = () => done(jsonResponse(body));
  });

  return {
    fetch: (_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal | undefined;
      return promise;
    },
    resolve,
    get signal() {
      return signal;
    },
  };
}

function playerRequests(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([input]) =>
    String(input).startsWith("/api/pubg/player?"),
  );
}

describe("useStatsPageController", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    trackEventMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("route identity가 바뀌면 이전 요청을 abort하고 늦은 응답을 무시한다", async () => {
    const playerA = { ...playerReady, nickname: "A", recentMatches: [] };
    const playerB = { ...playerReady, nickname: "B", recentMatches: [] };
    const first = deferredResponse(playerA);
    const second = deferredResponse(playerB);
    fetchMock
      .mockImplementationOnce(first.fetch)
      .mockImplementationOnce(second.fetch);

    const controller = renderHook(
      ({ initialNickname, initialPlatform }) => useStatsPageController({
        initialNickname,
        initialPlatform,
      }),
      { initialProps: { initialNickname: "A", initialPlatform: "steam" } },
    );
    await waitFor(() => expect(playerRequests(fetchMock)).toHaveLength(1));

    act(() => controller.result.current.setGroupKey("A의 팀"));
    expect(controller.result.current.groupKey).toBe("A의 팀");
    controller.rerender({ initialNickname: "B", initialPlatform: "steam" });
    await waitFor(() => expect(playerRequests(fetchMock)).toHaveLength(2));
    expect(first.signal?.aborted).toBe(true);
    // A에서 고른 팀이 남으면 B 화면에 없는 조합이라는 안내가 잘못 뜬다.
    expect(controller.result.current.groupKey).toBeUndefined();

    await act(async () => second.resolve());
    await waitFor(() => expect(controller.result.current.result?.nickname).toBe("B"));
    await act(async () => first.resolve());

    expect(controller.result.current.result?.nickname).toBe("B");
    expect(trackEventMock).toHaveBeenCalledTimes(1);
  });

  it("StrictMode effect replay는 중단된 초기 route 요청을 안전하게 교체해 완료한다", async () => {
    const first = deferredResponse({ ...playerReady, recentMatches: [] });
    const second = deferredResponse({ ...playerReady, recentMatches: [] });
    fetchMock
      .mockImplementationOnce(first.fetch)
      .mockImplementationOnce(second.fetch);

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }), {
      reactStrictMode: true,
    });

    await waitFor(() => expect(playerRequests(fetchMock)).toHaveLength(2));
    expect(first.signal?.aborted).toBe(true);
    expect(second.signal?.aborted).toBe(false);

    await act(async () => second.resolve());
    await waitFor(() => expect(result.current.result?.nickname).toBe("FixturePlayer"));
    expect(result.current.status).toBe("ready");
    expect(trackEventMock).toHaveBeenCalledTimes(1);
  });

  it("갱신 실패는 기존 결과와 탭을 유지한다", async () => {
    const stalePlayer = { ...playerReady, updatedAt: "2026-08-08T00:00:00.000Z" };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/pubg/matches-summary")) {
        return Promise.resolve(jsonResponse(summaryReady));
      }
      if (playerRequests(fetchMock).length === 1) {
        return Promise.resolve(jsonResponse(stalePlayer));
      }
      return Promise.resolve(jsonResponse({ error: "fail" }, 500));
    });
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
      initialTab: "squad",
    }));
    await waitFor(() => expect(result.current.result?.nickname).toBe("FixturePlayer"));
    expect(result.current.sectionTab).toBe("squad");

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.result?.nickname).toBe("FixturePlayer");
    expect(result.current.sectionTab).toBe("squad");
    expect(result.current.error?.type).toBe("server");
  });

  it("부분 stale 응답은 기존 전적을 유지하고 partial과 서버 재시도 쿨다운을 표시한다", async () => {
    let playerAttempt = 0;
    const stalePlayer: PlayerStatsResponse = {
      ...playerReady,
      statsAvailability: {
        ranked: { status: "stale", updatedAt: "2026-08-09T00:00:00.000Z" },
        normal: { status: "ready", updatedAt: "2026-08-10T00:00:00.000Z" },
      },
      retryAfterSeconds: 45,
    };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      if (url.startsWith("/api/pubg/player/matches")) {
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      }
      playerAttempt += 1;
      return Promise.resolve(jsonResponse(playerAttempt === 1 ? playerReady : stalePlayer));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.result?.nickname).toBe("FixturePlayer"));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.result?.nickname).toBe("FixturePlayer");
    expect(result.current.result?.statsAvailability?.ranked?.status).toBe("stale");
    expect(result.current.status).toBe("partial");
    expect(result.current.partialReasons).toContain("stats_stale");
    expect(result.current.refreshAvailableAt).toBeGreaterThan(Date.now() + 40_000);
    expect(result.current.refreshAvailableAt).toBeLessThan(Date.now() + 46_000);
    expect(result.current.isRefreshCoolingDown).toBe(true);
  });

  it.each([
    { syncStatus: "save_failed", historyDiscoveryStatus: "queued", reason: "stats_save_failed" },
    { syncStatus: "saved", historyDiscoveryStatus: "failed", reason: "history_discovery_failed" },
  ] as const)("HTTP 200 응답도 $reason 상태를 표시하고 재갱신 성공 시 해제한다", async (failure) => {
    let mode: "failed" | "cached" | "saved" = "failed";
    const updatedAt = "2026-08-08T00:00:00.000Z";
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) return Promise.resolve(jsonResponse({matches: [], page: 1, totalPages: 0}));
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      return Promise.resolve(jsonResponse({
        ...playerReady, recentMatches: [], updatedAt,
        statsAvailability: {ranked: {status: "ready"}, normal: {status: "ready"}},
        ...(mode === "failed" ? failure : mode === "cached"
          ? {syncStatus: "cached", historyDiscoveryStatus: "unknown"}
          : {syncStatus: "saved", historyDiscoveryStatus: "queued"}),
      }));
    });
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer", initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.status).toBe("partial"));
    expect(result.current.partialReasons).toContain(failure.reason);
    expect(result.current.result?.updatedAt).toBe(updatedAt);
    mode = "cached";
    await act(async () => { await result.current.search({nickname: "FixturePlayer", platform: "steam"}); });
    expect(result.current.status).toBe("partial");
    expect(result.current.partialReasons).toContain(failure.reason);
    mode = "saved";
    await act(async () => { await result.current.refresh(); });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.partialReasons).not.toContain(failure.reason);
  });

  it("force refresh가 다른 시즌 응답을 반환하면 기존 시즌 전적과 metadata를 섞지 않는다", async () => {
    let playerAttempt = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      if (url.startsWith("/api/pubg/player/matches")) {
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      }
      playerAttempt += 1;
      return Promise.resolve(jsonResponse(playerAttempt <= 2
        ? playerReady
        : {
          ...playerReady,
          seasonId: "season-other",
          statsAvailability: { ranked: { status: "stale", updatedAt: "2026-08-09T00:00:00.000Z" } },
        }));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.result?.seasonId).toBe(playerReady.seasonId));
    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam", seasonId: playerReady.seasonId });
    });

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.result?.seasonId).toBe(playerReady.seasonId);
    expect(result.current.result?.statsAvailability).toBeUndefined();
    expect(result.current.status).toBe("error");
    expect(result.current.error?.type).toBe("server");
    expect(result.current.partialReasons).not.toContain("stats_stale");
  });

  it("응답으로 정해진 시즌은 갱신 때 붙이지 않아 서버가 새 현재 시즌을 고르게 한다", async () => {
    const newSeasonId = "division.bro.official.pc-2026-09";
    let playerAttempt = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      if (url.startsWith("/api/pubg/player/matches")) {
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      }
      playerAttempt += 1;
      return Promise.resolve(jsonResponse(playerAttempt === 1
        ? playerReady
        : {
          ...playerReady,
          seasonId: newSeasonId,
          seasons: [{ id: newSeasonId, name: "Season 9" }, ...playerReady.seasons],
          updatedAt: new Date().toISOString(),
        }));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.result?.seasonId).toBe(playerReady.seasonId));
    expect(result.current.seasonId).toBe(playerReady.seasonId);

    await act(async () => {
      await result.current.refresh();
    });

    const refreshUrl = String(playerRequests(fetchMock).at(-1)?.[0]);
    expect(refreshUrl).toContain("refresh=true");
    expect(refreshUrl).not.toContain("season=");
    expect(result.current.result?.seasonId).toBe(newSeasonId);
    expect(result.current.seasonId).toBe(newSeasonId);
    expect(result.current.status).toBe("ready");
  });

  it("직접 고른 시즌은 갱신 때 유지하고 시즌 없는 재검색은 그 선택을 해제한다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      if (url.startsWith("/api/pubg/player/matches")) {
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      }
      const season = new URL(url, "http://localhost").searchParams.get("season");
      return Promise.resolve(jsonResponse({
        ...playerReady,
        seasonId: season ?? playerReady.seasonId,
        updatedAt: "2026-08-08T00:00:00.000Z",
      }));
    });
    const previousSeasonId = playerReady.seasons[1].id;

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.result?.seasonId).toBe(playerReady.seasonId));

    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam", seasonId: previousSeasonId });
    });
    await act(async () => {
      await result.current.refresh();
    });
    const explicitRefreshUrl = String(playerRequests(fetchMock).at(-1)?.[0]);
    expect(explicitRefreshUrl).toContain("refresh=true");
    expect(explicitRefreshUrl).toContain(`season=${encodeURIComponent(previousSeasonId)}`);
    expect(result.current.seasonId).toBe(previousSeasonId);

    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam", seasonId: "" });
    });
    await act(async () => {
      await result.current.refresh();
    });
    const defaultRefreshUrl = String(playerRequests(fetchMock).at(-1)?.[0]);
    expect(defaultRefreshUrl).toContain("refresh=true");
    expect(defaultRefreshUrl).not.toContain("season=");
  });

  it("명시 시즌 갱신 응답에 seasonId가 없으면 기존 시즌 전적을 유지한다", async () => {
    let playerAttempt = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      if (url.startsWith("/api/pubg/player/matches")) {
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      }
      playerAttempt += 1;
      return Promise.resolve(jsonResponse(playerAttempt <= 2
        ? playerReady
        : { ...playerReady, seasonId: "", statsAvailability: { ranked: { status: "stale" } } }));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.result?.seasonId).toBe(playerReady.seasonId));
    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam", seasonId: playerReady.seasonId });
    });

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.result?.seasonId).toBe(playerReady.seasonId);
    expect(result.current.result?.statsAvailability).toBeUndefined();
    expect(result.current.status).toBe("error");
    expect(result.current.error?.type).toBe("server");
    expect(result.current.partialReasons).not.toContain("stats_stale");
  });

  it("summary batch 실패는 프로필을 유지하고 재시도 가능한 partial로 둔다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/pubg/matches-summary")) {
        return Promise.resolve(jsonResponse({ error: "summary fail" }, 500));
      }
      return Promise.resolve(jsonResponse(playerReady));
    });
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => expect(result.current.status).toBe("partial"));
    expect(result.current.partialReasons).toContain("summary_batch_failed");
    expect(result.current.summaryStatus).toBe("error");
    expect(result.current.result?.nickname).toBe("FixturePlayer");
  });

  it("summary retry는 batch partial을 지우고 매치 요약을 복구한다", async () => {
    let summaryAttempts = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/pubg/matches-summary")) {
        summaryAttempts += 1;
        return Promise.resolve(summaryAttempts === 1
          ? jsonResponse({ error: "summary fail" }, 500)
          : jsonResponse(summaryReady));
      }
      return Promise.resolve(jsonResponse(playerReady));
    });
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("error"));

    await act(async () => {
      await result.current.retrySummaries();
    });

    expect(result.current.summaryStatus).toBe("ready");
    expect(result.current.partialReasons).not.toContain("summary_batch_failed");
    expect(result.current.matchSummaries["match-fixture-1"]?.matchId).toBe("match-fixture-1");
  });

  it("summary missing을 partial과 source-aware mode metadata로 보존한다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/pubg/matches-summary")) {
        return Promise.resolve(jsonResponse({
          summaries: summaryReady.summaries,
          missingMatchIds: ["match-missing"],
        }));
      }
      return Promise.resolve(jsonResponse({
        ...playerReady,
        recentMatches: ["match-fixture-1", "match-missing"],
      }));
    });
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(result.current.missingMatchIds).toEqual(new Set(["match-missing"]));
    expect(result.current.partialReasons).toContain("summary_missing");
    expect(result.current.matchModeMeta["match-fixture-1"]).toMatchObject({
      gameMode: "squad-fpp",
      matchType: "official",
      mapName: "Baltic_Main",
    });
  });

  it("loads numbered cached match pages without another player API request", async () => {
    let historyCalls = 0;
    const historyRequests: URL[] = [];
    const historyRecord = (matchId: string, playedAt: string) => ({
      player_id: "fixtureplayer",
      platform: "steam",
      match_id: matchId,
      played_at: playedAt,
      game_mode: "squad-fpp",
      map_name: "Baltic_Main",
      kills: 2,
      damage: 240,
      win_place: 4,
      match_type: "competitive",
    });
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) {
        const requestUrl = new URL(url, "http://localhost");
        historyRequests.push(requestUrl);
        const page = Number(requestUrl.searchParams.get("page") || "1");
        historyCalls += 1;
        return Promise.resolve(jsonResponse({
          matches: [historyRecord(`history-${page}`, `2026-08-1${8 - page}T00:00:00Z`)],
          page,
          pageSize: 20,
          totalCount: 41,
          totalPages: 3,
        }));
      }
      if (url.startsWith("/api/pubg/matches-summary")) {
        return Promise.resolve(jsonResponse(summaryReady));
      }
      return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["old-profile-match"] }));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => {
      expect(result.current.result?.nickname).toBe("FixturePlayer");
      expect(result.current.historyPage).toBe(1);
      expect(result.current.historyTotalPages).toBe(3);
      expect(result.current.historyTotalCount).toBe(41);
    });
    expect(result.current.matchIds).toContain("history-1");
    expect(result.current.recentMatchIds).toEqual(["history-1"]);
    expect(result.current.matchSummaries["history-1"]?.isSummary).toBe(true);

    await act(async () => {
      await result.current.setHistoryPage(2);
    });
    await waitFor(() => expect(result.current.historyPage).toBe(2));
    expect(result.current.matchIds).not.toContain("history-1");
    expect(result.current.matchIds).toContain("history-2");
    expect(result.current.matchSummaries["history-2"]?.isSummary).toBe(true);
    expect(historyCalls).toBe(2);
    expect(result.current.recentMatchIds).toEqual(["history-1"]);

    act(() => result.current.setMatchFilter("ranked"));
    await waitFor(() => {
      expect(historyCalls).toBe(3);
      expect(result.current.historyPage).toBe(1);
    });
    expect(result.current.recentMatchIds).toEqual(["history-1"]);
    expect(historyRequests[2].searchParams.get("filter")).toBe("ranked");
    expect(historyRequests[2].searchParams.get("page")).toBe("1");
    expect(playerRequests(fetchMock)).toHaveLength(1);
  });

  it("waits for the latest unfiltered history even if a filter is selected during loading", async () => {
    const record = {player_id:"fixtureplayer",platform:"steam",match_id:"latest-history",played_at:"2026-10-26T00:00:00Z",game_mode:"duo",map_name:"Tiger_Main",kills:0,damage:106,win_place:26,match_type:"competitive"};
    const pendingHistory = deferredResponse({matches:[record],page:1,totalCount:1,totalPages:1});
    fetchMock.mockImplementation((input: RequestInfo | URL, init?:RequestInit) => {
      const url=String(input);
      if(url.startsWith("/api/pubg/player/matches")) {
        if(new URL(url,"http://localhost").searchParams.get("filter")==="all") return pendingHistory.fetch(input,init);
        return Promise.resolve(jsonResponse({matches:[],page:1,totalCount:0,totalPages:0}));
      }
      if(url.startsWith("/api/pubg/matches-summary")) return Promise.resolve(jsonResponse(summaryReady));
      return Promise.resolve(jsonResponse({...playerReady,recentMatches:["stale-profile-match"]}));
    });
    const {result}=renderHook(()=>useStatsPageController({initialNickname:"FixturePlayer",initialPlatform:"steam"}));
    await waitFor(()=>expect(result.current.result).not.toBeNull());
    expect(result.current.recentMatchIds).toBeNull();
    act(()=>result.current.setMatchFilter("ranked"));
    expect(pendingHistory.signal?.aborted).toBe(false);
    await act(async()=>pendingHistory.resolve());
    await waitFor(()=>expect(result.current.historyStatus).toBe("ready"));
    expect(result.current.recentMatchIds).toEqual(["latest-history"]);
    expect(result.current.recentMatchIds).not.toContain("stale-profile-match");
  });

  it("404 추천과 반환 platform을 별도 상태로 보존한다", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      error: "not found",
      code: "PLAYER_NOT_FOUND",
      suggestions: [{ nickname: "FixtureAlt", platform: "kakao" }],
    }, 404));
    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "MissingPlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => expect(result.current.error?.type).toBe("not_found"));
    expect(result.current.suggestedPlayers).toEqual([
      { nickname: "FixtureAlt", platform: "kakao" },
    ]);
  });

  it("429 Retry-After 동안 같은 identity만 재요청을 차단한다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-10T00:00:00.000Z"));
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "slow down" }, 429, { "Retry-After": "30" }))
      .mockResolvedValueOnce(jsonResponse({ ...playerReady, nickname: "Other", recentMatches: [] }));
    const { result } = renderHook(() => useStatsPageController({}));

    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam" });
    });
    expect(result.current.error).toMatchObject({
      type: "rate_limit",
      retryAt: Date.parse("2026-08-10T00:00:30.000Z"),
    });

    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam" });
    });
    expect(playerRequests(fetchMock)).toHaveLength(1);

    await act(async () => {
      await result.current.search({ nickname: "Other", platform: "steam" });
    });
    expect(playerRequests(fetchMock)).toHaveLength(2);
    expect(result.current.result?.nickname).toBe("Other");
  });

  it("A 429 뒤 B 성공 후 retryAt 전에 A route로 돌아가면 B 상태를 비우고 A 요청만 막는다", async () => {
    const playerB = {
      ...playerReady,
      nickname: "PlayerB",
      updatedAt: new Date().toISOString(),
    };
    let playerAttempt = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/pubg/matches-summary")) {
        return Promise.resolve(jsonResponse(summaryReady));
      }
      playerAttempt += 1;
      return Promise.resolve(playerAttempt === 1
        ? jsonResponse({ error: "slow down" }, 429, { "Retry-After": "60" })
        : jsonResponse(playerB));
    });

    const controller = renderHook(
      ({ initialNickname }) => useStatsPageController({
        initialNickname,
        initialPlatform: "steam",
      }),
      { initialProps: { initialNickname: "PlayerA" } },
    );
    await waitFor(() => expect(controller.result.current.error?.type).toBe("rate_limit"));

    controller.rerender({ initialNickname: "PlayerB" });
    await waitFor(() => expect(controller.result.current.summaryStatus).toBe("ready"));
    expect(controller.result.current.result?.nickname).toBe("PlayerB");
    expect(controller.result.current.matchSummaries["match-fixture-1"]).toBeDefined();
    expect(controller.result.current.isRefreshCoolingDown).toBe(true);

    controller.rerender({ initialNickname: "PlayerA" });
    await waitFor(() => expect(controller.result.current.error?.type).toBe("rate_limit"));

    expect(playerRequests(fetchMock)).toHaveLength(2);
    expect(controller.result.current.result).toBeNull();
    expect(controller.result.current.matchSummaries).toEqual({});
    expect(controller.result.current.missingMatchIds).toEqual(new Set());
    expect(controller.result.current.summaryStatus).toBe("idle");
    expect(controller.result.current.refreshAvailableAt).toBeUndefined();
    expect(controller.result.current.isRefreshCoolingDown).toBe(false);
    expect(controller.result.current.seasonId).toBe("");

    await act(async () => {
      await controller.result.current.search({ nickname: "PlayerA", platform: "steam" });
    });
    expect(playerRequests(fetchMock)).toHaveLength(2);
    expect(controller.result.current.error?.type).toBe("rate_limit");
  });

  it("한 행의 복구가 다른 행의 같은 partial reason을 지우지 않는다", () => {
    const { result } = renderHook(() => useStatsPageController({}));

    act(() => {
      result.current.reportPartial("detail_failed", "match:a");
      result.current.reportPartial("detail_failed", "match:b");
    });
    act(() => result.current.clearPartial("detail_failed", "match:a"));

    expect(result.current.partialReasons).toContain("detail_failed");
    act(() => result.current.clearPartial("detail_failed", "match:b"));
    expect(result.current.partialReasons).not.toContain("detail_failed");
  });

  it("성공 후 60초 동안 같은 player의 강제갱신을 막는다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-10T00:00:00.000Z"));
    fetchMock.mockResolvedValue(jsonResponse({ ...playerReady, recentMatches: [] }));
    const { result } = renderHook(() => useStatsPageController({}));

    await act(async () => {
      await result.current.search({ nickname: "FixturePlayer", platform: "steam" });
    });
    expect(result.current.isRefreshCoolingDown).toBe(true);

    await act(async () => {
      await result.current.refresh();
    });
    expect(playerRequests(fetchMock).filter(([input]) => String(input).includes("refresh=true"))).toHaveLength(0);

    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.isRefreshCoolingDown).toBe(false);
  });

  it("같은 진행 중 요청은 동일 Promise를 반환하고 빈 nickname은 요청하지 않는다", async () => {
    const pending = deferredResponse({ ...playerReady, recentMatches: [] });
    fetchMock.mockImplementation(pending.fetch);
    const { result } = renderHook(() => useStatsPageController({}));
    let first!: Promise<PlayerStatsResponse | null>;
    let second!: Promise<PlayerStatsResponse | null>;

    act(() => {
      first = result.current.search({ nickname: "FixturePlayer", platform: "steam" });
      second = result.current.search({ nickname: "FixturePlayer", platform: "steam" });
    });
    expect(first).toBe(second);
    expect(playerRequests(fetchMock)).toHaveLength(1);

    await act(async () => pending.resolve());
    await act(async () => {
      await result.current.search({ nickname: "   ", platform: "steam" });
    });
    expect(playerRequests(fetchMock)).toHaveLength(1);
  });

  it("로딩 중 사용자 검색은 다른 요청으로 교체하지 않는다", async () => {
    const pending = deferredResponse({ ...playerReady, recentMatches: [] });
    fetchMock.mockImplementation(pending.fetch);
    const { result } = renderHook(() => useStatsPageController({}));
    let first!: Promise<PlayerStatsResponse | null>;
    let blocked!: Promise<PlayerStatsResponse | null>;

    act(() => {
      first = result.current.search({ nickname: "FixturePlayer", platform: "steam" });
      blocked = result.current.search({ nickname: "OtherPlayer", platform: "steam" });
    });

    expect(playerRequests(fetchMock)).toHaveLength(1);
    expect(pending.signal?.aborted).toBe(false);
    await expect(blocked).resolves.toBeNull();
    await act(async () => pending.resolve());
    await expect(first).resolves.toMatchObject({ nickname: "FixturePlayer" });
  });

  it.each([true, false])("기본 목록과 요약을 병렬로 표시하고 분석값을 유지한다 (목록 먼저: %s)", async (historyFirst) => {
    const record = { match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "squad-fpp", match_type: "unknown", map_name: "Baltic_Main", kills: 2, damage: 240, win_place: 4 };
    const history = deferredResponse({ matches: [record], page: 1, totalPages: 1 });
    const summary = deferredResponse(summaryReady);
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: [record.match_id] }));
      if (url === "/api/pubg/matches-summary") return summary.fetch(input, init);
      return history.fetch(input, init);
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => (historyFirst ? history : summary).resolve());
    await waitFor(() => expect(result.current.matchSummaries[record.match_id]?.stats.kills).toBe(historyFirst ? 2 : 4));
    expect(historyFirst ? result.current.summaryStatus : result.current.historyStatus).toBe("loading");
    await act(async () => (historyFirst ? summary : history).resolve());
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(result.current.matchSummaries[record.match_id]?.stats.assists).toBe(1);
    expect(result.current.matchModeMeta[record.match_id]?.matchType).toBe("official");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    [true, "pubg_match_performance"], [false, "pubg_match_performance"],
    [true, "processed_match_telemetry"], [false, "processed_match_telemetry"],
  ] as const)("성과 요약을 합쳐도 팀원과 분석값을 유지한다 (목록 먼저: %s, 요약: %s)", async (historyFirst, summarySource) => {
    const teammates = ["TeammateA", "TeammateB", "TeammateC"];
    const benchmark = { score: 88, tier: "A", breakdown: { combat: 30, tactical: 30, survival: 28 } };
    const record = { match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "squad", match_type: "official", map_name: "Tiger_Main", kills: 4, damage: 420, win_place: 3, teammate_names: teammates };
    const retained = { ...summaryFixture, benchmark, summarySource: "pubg_match_performance", stats: { ...(summaryFixture.stats as object), assists: 7 } };
    const history = deferredResponse({ matches: [record], performanceSummaries: { [record.match_id]: retained }, page: 1, totalPages: 1 });
    const summary = deferredResponse({ summaries: { [record.match_id]: { ...summaryFixture, benchmark, summarySource, teammateNames: teammates } }, missingMatchIds: [] });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: [record.match_id] }));
      return url === "/api/pubg/matches-summary" ? summary.fetch(input, init) : history.fetch(input, init);
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => (historyFirst ? history : summary).resolve());
    await waitFor(() => expect(result.current.matchSummaries[record.match_id]).toBeDefined());
    await act(async () => (historyFirst ? summary : history).resolve());
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    const match = result.current.matchSummaries[record.match_id];
    expect(match.teammateNames).toEqual(teammates);
    expect(match.benchmark).toEqual(benchmark);
    expect(match.stats.assists).toBe(!historyFirst && summarySource === "pubg_match_performance" ? 7 : 1);
    expect(match.summarySource).toBe(summarySource);
  });

  it("목록을 다시 읽으면 현재 응답에서 제외된 팀원 이름을 복원하지 않는다", async () => {
    const record = { match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "duo", match_type: "official", map_name: "Tiger_Main", kills: 4, damage: 420, win_place: 3 };
    let historyCalls = 0;
    fetchMock.mockImplementation((input) => {
      if (String(input).startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: [] }));
      historyCalls += 1;
      return Promise.resolve(jsonResponse({
        matches: [{ ...record, ...(historyCalls === 1 ? { teammate_names: ["VisibleTeammate"] } : {}) }],
        performanceSummaries: { [record.match_id]: { ...summaryFixture, summarySource: "pubg_match_performance", teammateNames: ["OldTeammate"] } },
        page: 1, totalPages: 1,
      }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.historyStatus).toBe("ready"));
    expect(result.current.matchSummaries[record.match_id].teammateNames).toEqual(["VisibleTeammate"]);
    await act(async () => { await result.current.retryHistory(); });
    expect(result.current.matchSummaries[record.match_id].teammateNames).toBeUndefined();
    expect(historyCalls).toBe(2);
  });

  it.each([true, false])("요약에 모드 정보가 없어도 기본 전적의 모드와 맵을 유지한다 (목록 먼저: %s)", async (historyFirst) => {
    const history = deferredResponse({ matches: [{ match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "duo", match_type: "competitive", map_name: "Tiger_Main", kills: 4, damage: 420, win_place: 3 }], page: 1, totalPages: 1 });
    const summary = deferredResponse({ summaries: { "match-fixture-1": { ...summaryReadyFixture.summaries["match-fixture-1"], gameMode: undefined, matchType: undefined, mapName: undefined, mapId: undefined } }, missingMatchIds: [] });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, matchModes: {}, recentMatches: ["match-fixture-1"] }));
      return url === "/api/pubg/matches-summary" ? summary.fetch(input, init) : history.fetch(input, init);
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => (historyFirst ? history : summary).resolve());
    await act(async () => (historyFirst ? summary : history).resolve());
    expect(result.current.matchModeMeta["match-fixture-1"]).toEqual({ gameMode: "duo", matchType: "competitive", mapName: "Tiger_Main" });
    expect(result.current.matchSummaries["match-fixture-1"].stats.assists).toBe(1);
  });

  it("새 플레이어로 이동한 뒤 이전 목록의 네트워크 실패를 무시한다", async () => {
    let rejectHistory!: (reason: Error) => void;
    const pendingHistory = new Promise<Response>((_, reject) => { rejectHistory = reject; });
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) {
        const name = new URL(url, "http://localhost").searchParams.get("nickname");
        return Promise.resolve(jsonResponse({ ...playerReady, nickname: name, recentMatches: [] }));
      }
      if (url.includes("nickname=A")) return pendingHistory;
      return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
    });
    const hook = renderHook(({ name }) => useStatsPageController({ initialNickname: name, initialPlatform: "steam" }), { initialProps: { name: "A" } });
    await waitFor(() => expect(hook.result.current.historyStatus).toBe("loading"));
    hook.rerender({ name: "B" });
    await waitFor(() => expect(hook.result.current.result?.nickname).toBe("B"));
    await waitFor(() => expect(hook.result.current.historyStatus).toBe("ready"));
    await act(async () => rejectHistory(new Error("late network failure")));
    expect(hook.result.current.historyStatus).toBe("ready");
  });

  it.each([false, true])("요약이 새 경기를 복구하면 현재 1페이지에 한해 페이지 정보를 갱신한다 (다른 페이지 이동: %s)", async (movePage) => {
    const summary = deferredResponse(summaryReady);
    let historyCalls = 0;
    const record = (id: string) => ({ match_id: id, player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", map_name: "Baltic_Main", game_mode: "squad-fpp", match_type: "official", kills: 2, damage: 200, win_place: 5 });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["match-fixture-1"] }));
      if (url === "/api/pubg/matches-summary") return summary.fetch(input, init);
      historyCalls += 1;
      const page = Number(new URL(url, "http://localhost").searchParams.get("page"));
      return Promise.resolve(jsonResponse({ matches: [record(page === 2 ? "page-two" : historyCalls === 1 ? "older" : "match-fixture-1")], page, totalPages: historyCalls === 1 ? 2 : 3 }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.historyStatus).toBe("ready"));
    expect(result.current.summaryStatus).toBe("loading");
    if (movePage) await act(async () => { await result.current.setHistoryPage(2); });
    await act(async () => summary.resolve());
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    // 다른 페이지로 이동하면 배치 재조회를 하지 않으므로, 수집 후 AI 입력 확인 조회만 별도로 한 번 한다.
    await waitFor(() => expect(historyCalls).toBe(movePage ? 3 : 2));
    expect(result.current.historyPage).toBe(movePage ? 2 : 1);
    expect(result.current.historyTotalPages).toBe(3);
    expect(result.current.matchIds).toContain(movePage ? "page-two" : "match-fixture-1");
  });

  it("요약의 누락 응답이 늦게 도착해도 먼저 받은 기본 전적을 숨기지 않는다", async () => {
    const summary = deferredResponse({ summaries: {}, missingMatchIds: ["match-fixture-1"] });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["match-fixture-1"] }));
      if (url === "/api/pubg/matches-summary") return summary.fetch(input, init);
      return Promise.resolve(jsonResponse({ matches: [{ match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", map_name: "Baltic_Main", game_mode: "squad-fpp", kills: 2, damage: 200, win_place: 3 }], page: 1, totalPages: 1 }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.historyStatus).toBe("ready"));
    await act(async () => summary.resolve());
    expect(result.current.missingMatchIds.size).toBe(0);
    expect(result.current.matchSummaries["match-fixture-1"].stats.kills).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])("수집 결과를 5판씩 게시하고 실패 경기를 건너뛰어 최대 20판을 확인한다 (페이지 이동: %s)", async (movePage) => {
    const ids = Array.from({ length: 20 }, (_, index) => `progress-${index}`);
    const requested: string[][] = [];
    const saved = new Set<string>();
    const second = deferredResponse({
      summaries: Object.fromEntries(ids.slice(5, 10).map((id) => [id, { ...summaryFixture, matchId: id }])),
      missingMatchIds: ids.slice(10), nextMatchIds: ids.slice(10),
    });
    const record = (id: string) => ({ match_id: id, player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", map_name: "Baltic_Main", game_mode: "squad-fpp", match_type: "official", kills: 2, damage: 200, win_place: 5 });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids }));
      if (url === "/api/pubg/matches-summary") {
        const pending = JSON.parse(String(init?.body)).matchIds as string[];
        requested.push(pending);
        if (requested.length === 2) return second.fetch(input, init);
        const batch = pending.slice(0, 5).filter((id) => id !== ids[1]);
        batch.forEach((id) => saved.add(id));
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(batch.map((id) => [id, { ...summaryFixture, matchId: id }])),
          missingMatchIds: pending.filter((id) => !saved.has(id)), nextMatchIds: pending.slice(5),
        }));
      }
      const page = Number(new URL(url, "http://localhost").searchParams.get("page"));
      return Promise.resolve(jsonResponse({
        matches: page === 2 ? [record("older-page-two")] : ids.filter((id) => saved.has(id)).map(record),
        page, totalPages: 2, totalCount: saved.size,
      }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(requested).toHaveLength(2));
    expect(result.current.matchIds).toHaveLength(4);
    expect(result.current.summaryStatus).toBe("loading");
    if (movePage) await act(async () => { await result.current.setHistoryPage(2); });
    ids.slice(5, 10).forEach((id) => saved.add(id));
    await act(async () => second.resolve());
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(requested).toEqual([ids, ids.slice(5), ids.slice(10), ids.slice(15)]);
    expect(Object.keys(result.current.matchSummaries)).toHaveLength(movePage ? 20 : 19);
    expect(result.current.missingMatchIds).toEqual(new Set([ids[1]]));
    expect(result.current.partialReasons).toContain("summary_missing");
    expect(result.current.historyPage).toBe(movePage ? 2 : 1);
    expect(result.current.matchIds).toEqual(movePage ? ["older-page-two"] : ids.filter((id) => id !== ids[1]));
  });

  it("14일치 45판을 끝까지 확인하되 저장된 경기와 실패한 경기는 다시 조회하지 않는다", async () => {
    const ids = Array.from({ length: 45 }, (_, index) => `all-${index}`);
    const initiallySaved = [ids[0], ids[7], ids[20], ids[44]];
    const saved = new Set(initiallySaved);
    const fetched: string[] = [];
    const requested: string[][] = [];
    const record = (id: string) => ({ match_id: id, player_id: "fixtureplayer", platform: "steam", kills: 2, damage: 200, win_place: 5 });
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({
        ...playerReady, recentMatches: ids.slice(0, 20), collectionMatchIds: [...ids, `shard:${ids[40]}`],
      }));
      if (url === "/api/pubg/matches-summary") {
        const pending = JSON.parse(String(init?.body)).matchIds as string[];
        requested.push(pending);
        const missing = pending.filter((id) => !saved.has(id));
        fetched.push(...missing.slice(0, 5));
        missing.slice(0, 5).filter((id) => id !== ids[1]).forEach((id) => saved.add(id));
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(pending.filter((id) => saved.has(id)).map((id) => [id, { ...summaryFixture, matchId: id }])),
          missingMatchIds: pending.filter((id) => !saved.has(id)), nextMatchIds: missing.slice(5),
        }));
      }
      return Promise.resolve(jsonResponse({
        matches: ids.filter((id) => saved.has(id)).slice(0, 20).map(record), page: 1,
        totalPages: Math.ceil(saved.size / 20), totalCount: saved.size,
      }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(requested.length).toBeGreaterThan(4);
    expect(requested.every((batch) => batch.length <= 20)).toBe(true);
    expect(fetched).toEqual(ids.filter((id) => !initiallySaved.includes(id)));
    expect(saved.size).toBe(44);
    expect(result.current.historyTotalCount).toBe(44);
    expect(result.current.historyTotalPages).toBe(3);
    expect(result.current.matchIds).toHaveLength(20);
    expect(result.current.missingMatchIds).toEqual(new Set([ids[1]]));
  });

  it.each([false, true])("수집 후 실패한 목록을 복구하고 저장된 경기만 확인할 때 중복 조회하지 않는다 (기존 저장: %s)", async (alreadySaved) => {
    const ids = Array.from({ length: 60 }, (_, i) => `repair-${i}`);
    const saved = new Set(alreadySaved ? ids : []);
    let historyCalls = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids.slice(0, 20), collectionMatchIds: ids }));
      if (url === "/api/pubg/matches-summary") {
        const pending = JSON.parse(String(init?.body)).matchIds as string[];
        const ingestedMatchIds = pending.filter(id => !saved.has(id)).slice(0, 5);
        ingestedMatchIds.forEach(id => saved.add(id));
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(pending.filter(id => saved.has(id)).map(id => [id, { ...summaryFixture, matchId: id }])),
          missingMatchIds: pending.filter(id => !saved.has(id)), nextMatchIds: pending.filter(id => !saved.has(id)), ingestedMatchIds,
        }));
      }
      historyCalls += 1;
      if (!alreadySaved && historyCalls === 1) return Promise.resolve(jsonResponse({ error: "temporary" }, 503));
      return Promise.resolve(jsonResponse({ matches: ids.filter(id => saved.has(id)).slice(0, 20).map(match_id => ({ match_id, player_id: "fixtureplayer", platform: "steam", kills: 2, damage: 200, win_place: 5 })), page: 1, totalCount: saved.size, totalPages: Math.ceil(saved.size / 20) }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(result.current.historyStatus).toBe("ready");
    expect(result.current.historyTotalCount).toBe(60);
    expect(result.current.collectionProgress).toEqual({ loaded: 60, total: 60 });
    expect(historyCalls).toBe(alreadySaved ? 1 : 2);
  });

  it("플레이어 조회가 시간 초과되면 로딩을 끝내고 다음 검색을 허용한다", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    try {
      fetchMock.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      })).mockResolvedValue(jsonResponse({ ...playerReady, recentMatches: [] }));
      const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
      expect(timeout).toHaveBeenCalledWith(35_000);
      await act(async () => deadline.abort(new DOMException("deadline exceeded", "TimeoutError")));
      await waitFor(() => expect(result.current.status).toBe("error"));
      expect(result.current.error?.message).toContain("시간");
      timeout.mockRestore();
      await act(async () => { await result.current.search({ nickname: "FixturePlayer" }); });
      expect(result.current.result?.nickname).toBe("FixturePlayer");
    } finally { timeout.mockRestore(); }
  });

  it("수집 완료 뒤 필터와 무관하게 전체 첫 페이지를 다시 확인하고 AI 입력은 반영 전까지 유지한다", async () => {
    const rec = (match_id: string, game_mode = "squad") => ({ player_id: "fixtureplayer", platform: "steam", match_id, played_at: "2026-10-26T00:00:00Z", game_mode, map_name: "Tiger_Main", kills: 0, damage: 100, win_place: 5, match_type: "official" });
    const saved = ["old1"];
    const historyRequests: URL[] = [];
    let historySignals: Array<AbortSignal | undefined> = [];
    const summary = deferredResponse({ summaries: { new1: { ...summaryFixture, matchId: "new1" } }, missingMatchIds: [], ingestedMatchIds: ["new1"], nextMatchIds: [] });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) {
        const requestUrl = new URL(url, "http://localhost");
        historyRequests.push(requestUrl);
        historySignals.push(init?.signal as AbortSignal | undefined);
        const filter = requestUrl.searchParams.get("filter");
        const matches = filter === "ranked" ? [rec("ranked-only")] : saved.map((id) => rec(id));
        return Promise.resolve(jsonResponse({ matches, page: 1, totalCount: matches.length, totalPages: 1 }));
      }
      if (url === "/api/pubg/matches-summary") return summary.fetch(input, init).then((response) => { saved.unshift("new1"); return response; });
      return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["new1", "old1"], collectionMatchIds: ["new1", "old1"] }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.aiMatchIds).toEqual(["old1"]));
    act(() => result.current.setMatchFilter("ranked"));
    await waitFor(() => expect(result.current.matchIds).toEqual(["ranked-only"]));
    historySignals = [];
    await act(async () => summary.resolve());
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    await waitFor(() => expect(result.current.recentMatchIds).toEqual(["new1", "old1"]));

    const confirm = historyRequests.at(-1)!;
    expect(confirm.searchParams.get("filter")).toBe("all");
    expect(confirm.searchParams.get("page")).toBe("1");
    expect(historySignals.every((signal) => !signal?.aborted)).toBe(true);
    // 화면 목록과 필터는 그대로 두고, 진행 중일 수 있는 AI 입력은 사용자가 반영할 때까지 유지한다.
    expect(result.current.matchFilter).toBe("ranked");
    expect(result.current.matchIds).toEqual(["ranked-only"]);
    expect(result.current.aiMatchIds).toEqual(["old1"]);

    act(() => result.current.applyRecentMatchIdsToAi());
    expect(result.current.aiMatchIds).toEqual(["new1", "old1"]);
  });

  it("전체 필터 재조회가 수집 중 목록을 바꿔도 AI 입력은 처음 목록을 유지한다", async () => {
    const rec = (match_id: string) => ({ player_id: "fixtureplayer", platform: "steam", match_id, played_at: "2026-10-26T00:00:00Z", game_mode: "squad", map_name: "Tiger_Main", kills: 0, damage: 100, win_place: 5, match_type: "official" });
    const saved = ["old1"];
    let historyCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) {
        historyCalls += 1;
        return Promise.resolve(jsonResponse({ matches: saved.map(rec), page: 1, totalCount: saved.length, totalPages: 1 }));
      }
      if (url === "/api/pubg/matches-summary") {
        saved.unshift("new1");
        return Promise.resolve(jsonResponse({ summaries: { new1: { ...summaryFixture, matchId: "new1" } }, missingMatchIds: [], ingestedMatchIds: ["new1"], nextMatchIds: [] }));
      }
      return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["new1", "old1"] }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    await waitFor(() => expect(result.current.recentMatchIds).toEqual(["new1", "old1"]));
    expect(result.current.aiMatchIds).toEqual(["old1"]);
    // 같은 배치의 전체 목록 재조회로 반영됐으므로 별도 확인 조회를 추가하지 않는다.
    expect(historyCalls).toBe(2);
  });

  it.each([
    ["confirm failure", 503],
    ["empty confirm", 200],
  ] as const)("수집 후 확인이 실패하거나 비어 있으면 기존 목록을 유지한다 (%s)", async (_label, confirmStatus) => {
    const rec = (match_id: string) => ({ player_id: "fixtureplayer", platform: "steam", match_id, played_at: "2026-10-26T00:00:00Z", game_mode: "squad", map_name: "Tiger_Main", kills: 0, damage: 100, win_place: 5, match_type: "official" });
    let historyCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) {
        historyCalls += 1;
        const filter = new URL(url, "http://localhost").searchParams.get("filter");
        if (historyCalls > 2 && filter === "all") return Promise.resolve(jsonResponse(confirmStatus === 200 ? { matches: [], page: 1, totalPages: 0 } : { error: "down" }, confirmStatus));
        return Promise.resolve(jsonResponse({ matches: filter === "ranked" ? [] : [rec("old1")], page: 1, totalCount: 1, totalPages: 1 }));
      }
      if (url === "/api/pubg/matches-summary") return Promise.resolve(jsonResponse({ summaries: { new1: { ...summaryFixture, matchId: "new1" } }, missingMatchIds: [], ingestedMatchIds: ["new1"], nextMatchIds: [], collectionStopped: false }));
      return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["new1", "old1"] }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.aiMatchIds).toEqual(["old1"]));
    act(() => result.current.setMatchFilter("ranked"));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    await waitFor(() => expect(historyCalls).toBeGreaterThanOrEqual(3));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.recentMatchIds).toEqual(["old1"]);
    expect(result.current.aiMatchIds).toEqual(["old1"]);
  });

  it("수집 중단 응답도 저장한 새 경기가 있으면 수집 후 확인을 한다", async () => {
    const rec = (match_id: string) => ({ player_id: "fixtureplayer", platform: "steam", match_id, played_at: "2026-10-26T00:00:00Z", game_mode: "squad", map_name: "Tiger_Main", kills: 0, damage: 100, win_place: 5, match_type: "official" });
    const saved = ["old1"];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player/matches")) {
        const filter = new URL(url, "http://localhost").searchParams.get("filter");
        const matches = filter === "ranked" ? [] : saved.map(rec);
        return Promise.resolve(jsonResponse({ matches, page: 1, totalCount: matches.length, totalPages: 1 }));
      }
      if (url === "/api/pubg/matches-summary") {
        saved.unshift("new1");
        return Promise.resolve(jsonResponse({ summaries: { new1: { ...summaryFixture, matchId: "new1" } }, missingMatchIds: ["new2"], ingestedMatchIds: ["new1"], nextMatchIds: [], collectionStopped: true }));
      }
      return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ["new2", "new1", "old1"] }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.aiMatchIds).toEqual(["old1"]));
    act(() => result.current.setMatchFilter("ranked"));
    await waitFor(() => expect(result.current.recentMatchIds).toEqual(["new1", "old1"]));
    // 저장되지 않은 new2는 확정 목록에 넣지 않는다.
    expect(result.current.recentMatchIds).not.toContain("new2");
    expect(result.current.aiMatchIds).toEqual(["old1"]);
  });

  it("계정을 바꾸면 이전 계정의 수집 후 확인 응답을 무시한다", async () => {
    const rec = (match_id: string) => ({ player_id: "fixtureplayer", platform: "steam", match_id, played_at: "2026-10-26T00:00:00Z", game_mode: "squad", map_name: "Tiger_Main", kills: 0, damage: 100, win_place: 5, match_type: "official" });
    let confirmA: ReturnType<typeof deferredResponse> | null = null;
    const summaryA = deferredResponse({ summaries: {}, missingMatchIds: [], ingestedMatchIds: ["a-new"], nextMatchIds: [] });
    let historyCallsA = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const requestUrl = new URL(url, "http://localhost");
      const nickname = requestUrl.searchParams.get("nickname") ?? "";
      if (url.startsWith("/api/pubg/player/matches")) {
        if (nickname === "A") {
          historyCallsA += 1;
          const filter = requestUrl.searchParams.get("filter");
          if (historyCallsA > 2 && filter === "all") {
            confirmA = deferredResponse({ matches: [rec("a-new"), rec("a-old")], page: 1, totalCount: 2, totalPages: 1 });
            return confirmA.fetch(input, init);
          }
          return Promise.resolve(jsonResponse({ matches: filter === "ranked" ? [] : [rec("a-old")], page: 1, totalCount: 1, totalPages: 1 }));
        }
        return Promise.resolve(jsonResponse({ matches: [rec("b-1")], page: 1, totalCount: 1, totalPages: 1 }));
      }
      if (url === "/api/pubg/matches-summary") {
        const ids = JSON.parse(String(init?.body)).matchIds as string[];
        if (ids.includes("a-new")) return summaryA.fetch(input, init);
        return Promise.resolve(jsonResponse({ summaries: {}, missingMatchIds: [], ingestedMatchIds: [], nextMatchIds: [] }));
      }
      return Promise.resolve(jsonResponse({ ...playerReady, nickname, recentMatches: nickname === "A" ? ["a-new", "a-old"] : ["b-1"] }));
    });
    const hook = renderHook(({ nickname }) => useStatsPageController({ initialNickname: nickname, initialPlatform: "steam" }), { initialProps: { nickname: "A" } });
    await waitFor(() => expect(hook.result.current.aiMatchIds).toEqual(["a-old"]));
    act(() => hook.result.current.setMatchFilter("ranked"));
    await waitFor(() => expect(hook.result.current.historyStatus).toBe("ready"));
    await act(async () => summaryA.resolve());
    await waitFor(() => expect(confirmA).not.toBeNull());
    hook.rerender({ nickname: "B" });
    await waitFor(() => expect(hook.result.current.aiMatchIds).toEqual(["b-1"]));
    expect(confirmA!.signal?.aborted).toBe(true);
    await act(async () => confirmA!.resolve());
    expect(hook.result.current.recentMatchIds).toEqual(["b-1"]);
    expect(hook.result.current.aiMatchIds).toEqual(["b-1"]);
  });

  it("요약 캐시가 있어도 기본 전적이 없는 후속 경기 수집을 계속한다", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `cached-${i}`);
    const saved = new Set<string>();
    const batches: string[][] = [];
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids }));
      if (url === "/api/pubg/matches-summary") {
        const pending = JSON.parse(String(init?.body)).matchIds as string[];
        batches.push(pending);
        const ingestedMatchIds = pending.slice(0, 5);
        ingestedMatchIds.forEach(id => saved.add(id));
        return Promise.resolve(jsonResponse({ summaries: Object.fromEntries(pending.map(id => [id, { ...summaryFixture, matchId: id }])), missingMatchIds: pending.slice(5), ingestedMatchIds, nextMatchIds: pending.slice(5) }));
      }
      return Promise.resolve(jsonResponse({ matches: [...saved].map(match_id => ({ match_id, platform: "steam", player_id: "fixtureplayer", kills: 1, damage: 100, win_place: 5 })), totalCount: saved.size, totalPages: 1, page: 1 }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(batches).toEqual([ids, ids.slice(5)]);
    expect(result.current.historyTotalCount).toBe(10);
  });

  it("서버가 수집 중단을 알려주면 20판 밖의 대기 기록도 요청하지 않고 저장 결과를 유지한다", async () => {
    const ids = Array.from({ length: 45 }, (_, index) => `stopped-${index}`);
    let summaryCalls = 0;
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids.slice(0, 20), collectionMatchIds: ids }));
      if (url === "/api/pubg/matches-summary") {
        summaryCalls += 1;
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(ids.slice(0, 3).map((id) => [id, { ...summaryFixture, matchId: id }])),
          missingMatchIds: ids.slice(3, 20), nextMatchIds: [], collectionStopped: true,
        }));
      }
      return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("error"));
    expect(summaryCalls).toBe(1);
    expect(Object.keys(result.current.matchSummaries)).toHaveLength(3);
    expect(result.current.partialReasons).toContain("summary_batch_failed");
  });

  it.each([false, true])("후속 수집이 실패하거나 화면을 떠나도 앞서 수집한 기록을 보존하고 추가 요청을 멈춘다 (화면 종료: %s)", async (unmount) => {
    const ids = Array.from({ length: 45 }, (_, index) => `partial-${index}`);
    const second = deferredResponse({ error: "offline" });
    let summaryCalls = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids.slice(0, 20), collectionMatchIds: ids }));
      if (url === "/api/pubg/matches-summary") {
        summaryCalls += 1;
        if (summaryCalls === 2) return second.fetch(input, init).then(async (response) => jsonResponse(await response.json(), 503));
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(ids.slice(0, 5).map((id) => [id, { ...summaryFixture, matchId: id }])),
          missingMatchIds: ids.slice(5), nextMatchIds: ids.slice(5),
        }));
      }
      return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
    });
    const hook = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(summaryCalls).toBe(2));
    if (unmount) hook.unmount();
    await act(async () => second.resolve());
    if (unmount) expect(second.signal?.aborted).toBe(true);
    else {
      await waitFor(() => expect(hook.result.current.summaryStatus).toBe("error"));
      expect(Object.keys(hook.result.current.matchSummaries)).toHaveLength(5);
    }
    expect(summaryCalls).toBe(2);
  });

  it.each([0, 1])("잘못된 continuation도 입력 ID를 모두 소비하면 종료하고 같은 목록을 반복하지 않는다 (제거 수: %s)", async (removed) => {
    const ids = Array.from({ length: 20 }, (_, index) => `bounded-${index}`);
    let summaryCalls = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({ ...playerReady, recentMatches: ids }));
      if (url === "/api/pubg/matches-summary") {
        summaryCalls += 1;
        const pending = JSON.parse(String(init?.body)).matchIds;
        return Promise.resolve(jsonResponse({ summaries: {}, missingMatchIds: pending, nextMatchIds: pending.slice(removed) }));
      }
      return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
    });
    const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(summaryCalls).toBe(removed ? 20 : 1);
    expect(result.current.missingMatchIds.size).toBe(20);
  });

  it.each([
    ["summary", true], ["history", true], ["summary", false], ["history", false],
  ] as const)("요청의 시간 제한이 끝나면 로딩을 종료하고 오류를 표시한다 (%s, native any: %s)", async (kind, nativeAny) => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
    if (!nativeAny) Object.defineProperty(AbortSignal, "any", { ...any, value: undefined });
    try {
      fetchMock.mockImplementation((input, init) => {
        const url = String(input);
        if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse(playerReady));
        const isSummary = url === "/api/pubg/matches-summary";
        if ((kind === "summary") === isSummary) return new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) { reject(init.signal.reason); return; }
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
        if (isSummary) return Promise.resolve(jsonResponse({ summaries: { "match-fixture-1": summaryFixture }, missingMatchIds: [] }));
        return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
      });
      const { result } = renderHook(() => useStatsPageController({ initialNickname: "FixturePlayer", initialPlatform: "steam" }));
      await waitFor(() => expect(kind === "summary" ? result.current.summaryStatus : result.current.historyStatus).toBe("loading"));
      expect(timeout).toHaveBeenCalledWith(15_000);
      await act(async () => deadline.abort(new DOMException("deadline exceeded", "TimeoutError")));
      await waitFor(() => expect(kind === "summary" ? result.current.summaryStatus : result.current.historyStatus).toBe("error"));
      if (kind === "summary") expect(result.current.partialReasons).toContain("summary_batch_failed");
      else expect(result.current.matchSummaries["match-fixture-1"]).toBeDefined();
    } finally {
      Object.defineProperty(AbortSignal, "any", any);
      timeout.mockRestore();
    }
  });

  it("불완전한 DB 이력을 가짜 통계 요약으로 표시하지 않고 경기 ID는 유지한다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) return Promise.resolve(jsonResponse({...playerReady, recentMatches: []}));
      if (url.startsWith("/api/pubg/player/matches")) return Promise.resolve(jsonResponse({
        matches: [{match_id: "incomplete-history", player_id: "fixtureplayer", platform: "steam",
          played_at: "2026-08-10T00:00:00Z", game_mode: "squad-fpp", map_name: "Baltic_Main",
          kills: 0, damage: null, win_place: 0, match_type: "official"}],
        performances: {"incomplete-history": {score: 100}}, page: 1, totalPages: 1, totalCount: 1,
      }));
      return Promise.resolve(jsonResponse({summaries: {}, missingMatchIds: [], nextMatchIds: []}));
    });
    const { result } = renderHook(() => useStatsPageController({initialNickname: "FixturePlayer", initialPlatform: "steam"}));
    await waitFor(() => expect(result.current.historyStatus).toBe("ready"));
    expect(result.current.matchIds).toContain("incomplete-history");
    expect(result.current.matchSummaries["incomplete-history"]).toBeUndefined();
    expect(result.current.historyTotalCount).toBe(1);
  });

  it("전적 갱신 시 DB 미반영 최신 매치가 1페이지 matchIds에 즉시 노출되고 요약/히스토리가 동기화된다", async () => {
    const initialPlayer = {
      ...playerReady,
      recentMatches: ["match-fixture-1"],
    };
    const refreshedPlayer = {
      ...playerReady,
      recentMatches: ["match-new-live", "match-fixture-1"],
      updatedAt: "2026-08-11T00:00:00.000Z",
    };
    let playerRequestCount = 0;
    let summaryRequestedMatchIds: string[] = [];

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) {
        playerRequestCount += 1;
        return Promise.resolve(jsonResponse(playerRequestCount === 1 ? initialPlayer : refreshedPlayer));
      }
      if (url.startsWith("/api/pubg/matches-summary")) {
        if (init?.body) {
          const body = JSON.parse(String(init.body));
          summaryRequestedMatchIds = body.matchIds || [];
        }
        return Promise.resolve(jsonResponse({
          summaries: {
           ...summaryReady.summaries,
           "match-new-live": {
             matchId: "match-new-live",
             isSummary: true,
             gameMode: "squad-fpp",
             matchType: "official",
             mapName: "Baltic_Main",
             stats: {
               kills: 5,
               damageDealt: 600,
               winPlace: 1,
             },
           },
         },
         missingMatchIds: [],
       }));
     }
      if (url.startsWith("/api/pubg/player/matches")) {
        // DB에는 playerRequestCount가 2일 때 새 매치가 ingest되어 반환된다고 가정
        const matches = playerRequestCount === 1
          ? [{ match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "squad-fpp", map_name: "Baltic_Main", kills: 2, damage: 240, win_place: 4, match_type: "competitive" }]
          : [
              { match_id: "match-new-live", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-11T00:00:00Z", game_mode: "squad-fpp", map_name: "Baltic_Main", kills: 5, damage: 600, win_place: 1, match_type: "official" },
              { match_id: "match-fixture-1", player_id: "fixtureplayer", platform: "steam", played_at: "2026-08-10T00:00:00Z", game_mode: "squad-fpp", map_name: "Baltic_Main", kills: 2, damage: 240, win_place: 4, match_type: "competitive" },
            ];
        return Promise.resolve(jsonResponse({
          matches,
          page: 1,
          pageSize: 20,
          totalCount: matches.length,
          totalPages: 1,
        }));
      }
      return Promise.resolve(jsonResponse({ error: "not found" }, 404));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => {
      expect(result.current.result?.nickname).toBe("FixturePlayer");
      expect(result.current.matchIds).toEqual(["match-fixture-1"]);
    });

    // 전적 갱신(forceRefresh) 트리거
    await act(async () => {
      await result.current.search({
        nickname: "FixturePlayer",
        platform: "steam",
        forceRefresh: true,
      });
    });

   await waitFor(() => {
     expect(result.current.matchIds[0]).toBe("match-new-live");
     expect(result.current.matchSummaries["match-new-live"]?.stats?.kills).toBe(5);
   });
   expect(summaryRequestedMatchIds).toContain("match-new-live");
 });

  it("shard alias를 summary 요청 전에 canonical dedupe하고 20개 최신 순서를 보존한다", async () => {
    const rawIds = [
      "shard:duplicate-match",
      "duplicate-match",
      ...Array.from({ length: 19 }, (_, index) => `match-${index}`),
    ];
    const expectedIds = [
      "duplicate-match",
      ...Array.from({ length: 19 }, (_, index) => `match-${index}`),
    ];
    let requestedIds: string[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/player?")) {
        return Promise.resolve(jsonResponse({
          ...playerReady,
          recentMatches: rawIds,
          matchModes: { "shard:duplicate-match": "squad-fpp" },
        }));
      }
      if (url === "/api/pubg/matches-summary") {
        requestedIds = JSON.parse(String(init?.body)).matchIds;
        return Promise.resolve(jsonResponse({
          summaries: Object.fromEntries(requestedIds.map((matchId) => [matchId, {
            ...summaryFixture,
            matchId,
          }])),
          missingMatchIds: [],
        }));
      }
      return Promise.resolve(jsonResponse({ matches: [], page: 1, totalPages: 0 }));
    });

    const { result } = renderHook(() => useStatsPageController({
      initialNickname: "FixturePlayer",
      initialPlatform: "steam",
    }));

    await waitFor(() => expect(result.current.summaryStatus).toBe("ready"));
    expect(requestedIds).toEqual(expectedIds);
    expect(result.current.matchIds).toEqual(expectedIds);
    expect(result.current.matchSummaries["duplicate-match"]?.matchId).toBe("duplicate-match");
  });
});
