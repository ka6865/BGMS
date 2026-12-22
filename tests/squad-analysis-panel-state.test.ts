// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatsPlatform } from "@/types/stats-page";
import { createSquadRequestCache } from "@/lib/stats/squadRequestCache";
import { aiManager } from "@/lib/ai-management";
import SquadAnalysisPanel from "@/components/stat/SquadAnalysisPanel";

const { authState, routerPush, trackEvent } = vi.hoisted(() => ({
  authState: { user: { id: "fixture-user" } as { id: string } | null },
  routerPush: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
  useSearchParams: () => new URLSearchParams("groupKey=g1"),
}));
vi.mock("next/dynamic", () => ({
  default: () => ({ matchId }: { matchId: string }) => createElement("div", { "data-testid": "squad-map" }, matchId),
}));
vi.mock("@/components/AuthProvider", () => ({ useAuth: () => authState }));
vi.mock("@/components/stat/SquadCauseScenes", () => ({ default: () => null }));
vi.mock("@/lib/analytics", () => ({ trackEvent }));
vi.mock("html-to-image", () => ({ toPng: vi.fn().mockResolvedValue("data:image/png;base64,fixture") }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const groups = [
  { groupKey: "g1", members: ["Alpha", "Bravo"], matchCount: 3 },
  { groupKey: "g2", members: ["Charlie", "Delta"], matchCount: 2 },
];

function detail(groupKey: string) {
  return {
    groupKey,
    matchCount: 1,
    matchesSummary: [{
      matchId: `match-${groupKey}`,
      mapName: "Baltic_Main",
      mapDisplayName: "에란겔",
      winPlace: 2,
      createdAt: "2026-08-01T00:00:00.000Z",
    }],
    stats: {
      avgIsolation: 1.2,
      avgTradeLatency: 1000,
      totalSmokeRescues: 1,
      totalRevives: 1,
      avgCoverRate: 0.5,
      totalTeamWipes: 1,
    },
    scores: { survivalCare: 80, backupSpeed: 81, smokeRescue: 82, damageBalance: 83, placement: 84 },
    squadGrade: "A",
    roleProfiles: [{
      name: "FixturePlayer",
      role: "메인 딜러",
      roleDesc: "fixture role",
      avgDamage: 400,
      avgKills: 3,
      avgAssists: 1,
      avgDbnos: 2,
      shares: { damage: 50, kill: 50, assist: 50, dbno: 50 },
    }],
    causeScenes: [],
  };
}

function detailWithZeroTradeLatency(groupKey: string) {
  return {
    ...detail(groupKey),
    stats: {
      ...detail(groupKey).stats,
      avgTradeLatency: 0,
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPanel(groupKey: string | undefined, onGroupKeyChange = vi.fn()) {
  return render(createElement(SquadAnalysisPanel, {
    nickname: "FixturePlayer",
    platform: "steam" as StatsPlatform,
    groupKey,
    onGroupKeyChange,
  }));
}

describe("SquadAnalysisPanel controlled groupKey", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    routerPush.mockReset();
    trackEvent.mockReset();
    authState.user = { id: "fixture-user" };
    fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pubg/ai-squad") {
        return Promise.resolve(jsonResponse({
          squadGrade: "A",
          summary: "fixture summary",
          strength: "fixture strength",
          weakness: "fixture weakness",
          coaching: "fixture coaching",
        }));
      }
      const parsed = new URL(url, "http://localhost");
      const groupKey = parsed.searchParams.get("groupKey");
      return Promise.resolve(groupKey
        ? jsonResponse(detail(groupKey))
        : jsonResponse({ groups }));
    });
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:fixture"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    window.history.replaceState(null, "", "/stats/steam/FixturePlayer?tab=squad&groupKey=g1");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const listRequests = () => fetchMock.mock.calls.filter(([input]) => {
    const url = String(input);
    return url.startsWith("/api/pubg/squad-analyze?") && !new URL(url, "http://localhost").searchParams.has("groupKey");
  });
  const detailRequests = (groupKey: string) => fetchMock.mock.calls.filter(([input]) => {
    const url = String(input);
    return url.startsWith("/api/pubg/squad-analyze?")
      && new URL(url, "http://localhost").searchParams.get("groupKey") === groupKey;
  });
  const aiRequests = () => fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-squad");

  it("상세 분석은 네 판까지만 요청하고 서버에 집계된 판만 반영한다", async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/pubg/match") {
        calls.push(url.searchParams.get("matchId")!);
        return jsonResponse({});
      }
      if (url.searchParams.has("groupKey")) return jsonResponse(detail("g1"));
      const refreshed = url.searchParams.has("refresh");
      return jsonResponse({ groups: [{ ...groups[0], matchIds: refreshed ? ["a"] : [],
        pendingMatchIds: refreshed ? ["b", "c", "d", "e"] : ["a", "b", "c", "d", "e"] }] });
    });
    renderPanel("g1");
    const start = await screen.findByText("상세 분석 4판 채우기");
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    expect(await screen.findByText(/4경기 중 1경기 반영/)).toBeInTheDocument();
    expect(calls).toEqual(["a", "b", "c", "d"]);
    expect(aiRequests()).toHaveLength(0);
    expect(detailRequests("g1")).toHaveLength(2);
  });

  it("다른 조합으로 변경하면 진행 중인 채우기를 취소한다", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/pubg/match") {
        signal = init.signal!;
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("cancelled"))));
      }
      const key = url.searchParams.get("groupKey");
      return jsonResponse(key ? detail(key) : { groups: [{ ...groups[0], pendingMatchIds: ["a", "b"] }, groups[1]] });
    });
    const view = renderPanel("g1");
    const button = await screen.findByText("상세 분석 2판 채우기");
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(signal).toBeDefined());
    view.rerender(createElement(SquadAnalysisPanel, { nickname: "FixturePlayer", platform: "steam", groupKey: "g2", onGroupKeyChange: vi.fn() }));
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(screen.queryByText(/반영 중…/)).toBeNull();
  });

  it("재계산 대기 그룹도 기본 기록을 표시하며 AI 생성 버튼은 보류한다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const params = new URL(String(input), "http://localhost").searchParams;
      return Promise.resolve(jsonResponse(params.has("groupKey") ? {
        groupKey: "g1", analysisAvailability: "basic_only", analysisUnavailableReason: "calculation_upgrade_required", basicMatches: [{matchId: "pending", stats: {kills: 2, damageDealt: 300, winPlace: 4}}],
      } : {groups}));
    });
    renderPanel("g1");
    expect(await screen.findByRole("region", {name: "스쿼드 기본 경기 기록"})).toBeInTheDocument();
    expect(screen.getByText("4위 · 2킬 · 300 피해")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name: "AI 코칭 보고서 생성"})).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("같은 페이지에서 탭을 다시 열면 목록과 상세 GET을 재사용한다", async () => {
    const requestCache = createSquadRequestCache();
    const props = { nickname: "FixturePlayer", platform: "steam" as StatsPlatform, groupKey: "g1", onGroupKeyChange: vi.fn(), requestCache };
    const first = render(createElement(SquadAnalysisPanel, props));
    await screen.findByText("협동 시너지 밸런스");
    first.unmount();
    const second = render(createElement(SquadAnalysisPanel, props));
    await screen.findByText("협동 시너지 밸런스");
    expect(listRequests()).toHaveLength(1);
    expect(detailRequests("g1")).toHaveLength(1);
    second.rerender(createElement(SquadAnalysisPanel, { ...props, requestCache: createSquadRequestCache() }));
    await waitFor(() => expect(listRequests()).toHaveLength(2));
    await waitFor(() => expect(detailRequests("g1")).toHaveLength(2));
    expect(aiRequests()).toHaveLength(0);
  });

  it("전환 전 팀의 늦은 상세 응답을 무시한다", async () => {
    let resolveOld!: (response: Response) => void;
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input).includes("groupKey=g1")
      ? new Promise<Response>((resolve) => { resolveOld = resolve; }) : normalFetch(input));
    const props = { nickname: "FixturePlayer", platform: "steam" as StatsPlatform, groupKey: "g1", onGroupKeyChange: vi.fn() };
    const view = render(createElement(SquadAnalysisPanel, props));
    await waitFor(() => expect(detailRequests("g1")).toHaveLength(1));
    view.rerender(createElement(SquadAnalysisPanel, { ...props, groupKey: "g2" }));
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: /지도 펼치기/ }));
    expect(screen.getByTestId("squad-map")).toHaveTextContent("match-g2");
    await act(async () => { resolveOld(jsonResponse(detail("g1"))); });
    expect(screen.getByTestId("squad-map")).toHaveTextContent("match-g2");
  });

  it("탭을 닫으면 AI를 취소하고 늦은 완료가 다른 분석의 잠금을 풀지 않는다", async () => {
    let resolveAi!: (response: Response) => void;
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad"
      ? new Promise<Response>((resolve) => { resolveAi = resolve; }) : normalFetch(input));
    const view = renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    const signal = (aiRequests()[0][1] as RequestInit).signal!;
    view.unmount();
    expect(signal.aborted).toBe(true);
    expect(aiManager.startAnalysis("another-analysis")).toBe(true);
    try {
      await act(async () => { resolveAi(jsonResponse({ squadGrade: "A", summary: "old response" })); });
      expect(aiManager.getStatus().activeId).toBe("another-analysis");
    } finally { aiManager.stopAnalysis("another-analysis"); }
  });

  it("엄호 미측정은 등급을 보류하고 측정된 지표로 AI를 요청한다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input).includes("groupKey=g1")
      ? Promise.resolve(jsonResponse({ ...detail("g1"), squadGrade: null, stats: { ...detail("g1").stats, avgCoverRate: null }, scores: { ...detail("g1").scores, focusFire: null } }))
      : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("등급 보류");
    expect(screen.getByText(/아직 집계하지 않는 지표/)).toBeInTheDocument();
    expect(screen.queryByText(/권장 기준치: 30%/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    await screen.findByText("fixture summary");
    expect(aiRequests()).toHaveLength(1);
  });

  it.each([false, true, undefined])("지표 준비 전 409는 준비 상태로 안내하고 맛 변경에도 재시도하지 않는다 (retryable=%s)", async (retryable) => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad"
      ? Promise.resolve(jsonResponse({ errorCode: "PUBG_AI_SQUAD_CANONICAL_NOT_READY", retryable }, 409))
      : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("팀 분석 데이터 준비 필요");
    expect(status).toHaveTextContent("팀 분석 데이터가 있는 최근 경기가 없습니다");
    expect(status).toHaveClass("border-sky-500/20");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("새 계산 기준 확인이 필요한 전적입니다")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 코칭 보고서 생성" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다정한 맛" }));
    expect(screen.getByRole("status")).toHaveTextContent("팀 분석 데이터 준비 필요");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    expect(aiRequests()).toHaveLength(1);
  });

  it("지표 준비 전 409는 서버가 보낸 안내 문구를 그대로 보여준다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad"
      ? Promise.resolve(jsonResponse({ error: "서버가 정한 준비 안내", errorCode: "PUBG_AI_SQUAD_CANONICAL_NOT_READY", retryable: false }, 409))
      : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("서버가 정한 준비 안내");
    expect(status).not.toHaveTextContent("팀 분석 데이터가 있는 최근 경기가 없습니다");
  });

  it("경기 수가 부족하면 409 안내를 보여주고 재시도 없이 생성 버튼을 막는다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad"
      ? Promise.resolve(jsonResponse({ error: "3경기 이상 함께 플레이하면 AI 코칭을 이용할 수 있습니다.", errorCode: "PUBG_SQUAD_TOO_FEW_MATCHES", retryable: false, minMatchCount: 3, matchCount: 2 }, 409))
      : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("AI 코칭을 만들기에 함께한 경기가 부족합니다");
    expect(status).toHaveTextContent("3경기 이상 함께 플레이하면 분석할 수 있습니다.");
    expect(status).toHaveClass("border-sky-500/20");
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 코칭 보고서 생성" })).toBeDisabled();
  });

  it("AI 해석이 빠진 사실 응답은 계산 지표를 남기고 안내와 재시도만 보여준다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    let fail = true;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad" && fail
      ? Promise.resolve(jsonResponse({
        mode: "facts_only",
        aiInterpretation: false,
        errorCode: "PUBG_AI_SQUAD_FACTS_ONLY",
        reason: "timeout",
        message: "AI 해석을 완료하지 못했습니다. 계산된 팀 지표는 그대로 확인할 수 있습니다. 잠시 후 다시 시도해 주세요.",
        retryable: true,
        squadGrade: "A",
        facts: {},
      }))
      : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("AI 해석을 완료하지 못했습니다");
    expect(status).toHaveClass("border-amber-500/20");
    expect(screen.queryByText("fixture summary")).not.toBeInTheDocument();
    expect(screen.getByText("협동 시너지 밸런스")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText("fixture summary");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(aiRequests()).toHaveLength(2);
  });

  it("갱신된 팀 요청 캐시는 준비 안내를 해제하고 관측된 듀오 지표로 코칭을 요청한다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    let ready = false;
    fetchMock.mockImplementation((input) => {
      if (String(input) === "/api/pubg/ai-squad" && !ready) {
        return Promise.resolve(jsonResponse({ errorCode: "PUBG_AI_SQUAD_CANONICAL_NOT_READY", retryable: false }, 409));
      }
      if (String(input).includes("groupKey=g1")) {
        return Promise.resolve(jsonResponse({ ...detail("g1"), teamMode: "duo" }));
      }
      return normalFetch(input);
    });
    const props = { nickname: "FixturePlayer", platform: "steam" as StatsPlatform, groupKey: "g1", onGroupKeyChange: vi.fn(), requestCache: createSquadRequestCache() };
    const view = render(createElement(SquadAnalysisPanel, props));
    await screen.findByText("AI 듀오 분석 피드백");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    await screen.findByRole("status");
    ready = true;
    view.rerender(createElement(SquadAnalysisPanel, { ...props, requestCache: createSquadRequestCache() }));
    await screen.findByText("AI 듀오 분석 피드백");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 코칭 보고서 생성" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    await screen.findByText("fixture summary");
    expect(aiRequests()).toHaveLength(2);
    expect(JSON.parse(String((aiRequests()[1][1] as RequestInit).body))).toEqual({ groupKey: "g1", nickname: "FixturePlayer", platform: "steam", coachingStyle: "spicy" });
  });

  it("서버 일시 장애는 빨간 오류 안내와 수동 재시도를 유지한다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    let fail = true;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad" && fail
      ? Promise.resolve(jsonResponse({ error: "temporary failure" }, 503)) : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    expect(await screen.findByRole("alert")).toHaveClass("border-red-500/20");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText("fixture summary");
    expect(aiRequests()).toHaveLength(2);
  });

  it("비로그인 사용자는 듀오 코칭도 서버에 요청하지 않는다", async () => {
    authState.user = null;
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input).includes("groupKey=g1")
      ? Promise.resolve(jsonResponse({ ...detail("g1"), teamMode: "duo" })) : normalFetch(input));
    renderPanel("g1");
    await screen.findByText("AI 듀오 분석 피드백");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    expect(aiRequests()).toHaveLength(0);
  });

  it("스쿼드 요청 캐시는 계산 지표 업데이트 대기 응답의 오류 메타데이터를 보존한다", async () => {
    const requestCache = createSquadRequestCache();
    fetchMock.mockImplementationOnce(() => Promise.resolve(jsonResponse({
      error: "팀 분석 지표 업데이트 준비 중입니다.",
      errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
      retryable: false,
    }, 409)));

    await expect(requestCache.get("fixture-user", "/api/pubg/squad-analyze?nickname=FixturePlayer&platform=steam"))
      .rejects.toMatchObject({
        status: 409,
        errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
        retryable: false,
      });
  });

  it("스쿼드 목록의 계산 지표 업데이트 대기 409는 기본 전적 안내만 보여주고 재시도하지 않는다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/pubg/squad-analyze" && !parsed.searchParams.has("groupKey")) {
        return Promise.resolve(jsonResponse({
          error: "팀 분석 지표 업데이트 준비 중입니다.",
          errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
          retryable: false,
        }, 409));
      }
      return normalFetch(input);
    });

    renderPanel(undefined);
    expect(await screen.findByRole("status", { name: "스쿼드 분석에 새 계산 기준 확인 필요" })).toBeInTheDocument();
    expect(screen.getByText(/기본 전적은 계속 확인할 수 있습니다/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(listRequests()).toHaveLength(1);
    expect(detailRequests("g1")).toHaveLength(0);
  });

  it("선택된 스쿼드의 계산 지표 업데이트 대기 409는 상세 재시도 없이 안내한다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/pubg/squad-analyze" && parsed.searchParams.get("groupKey") === "g1") {
        return Promise.resolve(jsonResponse({
          error: "팀 분석 지표 업데이트 준비 중입니다.",
          errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
          retryable: false,
        }, 409));
      }
      return normalFetch(input);
    });

    renderPanel("g1");
    expect(await screen.findByRole("status", { name: "스쿼드 분석에 새 계산 기준 확인 필요" })).toBeInTheDocument();
    expect(screen.getByText(/기본 전적은 계속 확인할 수 있습니다/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(detailRequests("g1")).toHaveLength(1);
  });

  it("AI 스쿼드 계산 지표 업데이트 대기 409는 코칭 재시도를 막는다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input) => String(input) === "/api/pubg/ai-squad"
      ? Promise.resolve(jsonResponse({
        error: "팀 분석 지표 업데이트 준비 중입니다.",
        errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
        retryable: false,
      }, 409))
      : normalFetch(input));

    renderPanel("g1");
    await screen.findByText("협동 시너지 밸런스");
    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("새 계산 기준 확인이 필요한 전적입니다");
    expect(screen.getByRole("alert")).toHaveTextContent(/기본 전적은 계속 확인할 수 있습니다/);
    expect(screen.getByRole("button", { name: "AI 코칭 보고서 생성" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(aiRequests()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "다정한 맛" }));
    expect(screen.getByRole("alert")).toHaveTextContent("새 계산 기준 확인이 필요한 전적입니다");
    expect(screen.queryByText("팀 분석 데이터 준비 필요")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 코칭 보고서 생성" })).toBeDisabled();
  });

  it("상세 요청 실패는 오류 안내 후 성공적으로 재시도할 수 있다", async () => {
    const normalFetch = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    let fail = true;
    fetchMock.mockImplementation((input) => String(input).includes("groupKey=g1") && fail
      ? Promise.resolve(jsonResponse({ error: "temporary failure" }, 503)) : normalFetch(input));
    renderPanel("g1");
    expect(await screen.findByRole("alert")).toHaveTextContent("스쿼드 데이터를 불러오지 못했습니다");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText("협동 시너지 밸런스");
    expect(detailRequests("g1")).toHaveLength(2);
    expect(listRequests()).toHaveLength(1);
  });

  it("valid g2를 초기 선택하고 g1 변경에는 상위만 알린 뒤 g1 detail만 추가한다", async () => {
    const onGroupKeyChange = vi.fn();
    const { rerender } = renderPanel("g2", onGroupKeyChange);

    const selector = await screen.findByRole("button", { name: /팀 선택 · Charlie/ });
    expect(selector).toHaveValue("g2");
    await waitFor(() => expect(detailRequests("g2")).toHaveLength(1));
    expect(listRequests()).toHaveLength(1);
    expect(aiRequests()).toHaveLength(0);

    fireEvent.click(selector);
    fireEvent.click(screen.getByRole("button", { name: /Alpha, Bravo/ }));
    expect(onGroupKeyChange).toHaveBeenCalledTimes(1);
    expect(onGroupKeyChange).toHaveBeenCalledWith("g1");
    expect(listRequests()).toHaveLength(1);

    rerender(createElement(SquadAnalysisPanel, {
      nickname: "FixturePlayer",
      platform: "steam" as StatsPlatform,
      groupKey: "g1",
      onGroupKeyChange,
    }));
    await waitFor(() => expect(detailRequests("g1")).toHaveLength(1));
    expect(detailRequests("g2")).toHaveLength(1);
    expect(listRequests()).toHaveLength(1);
  });

  it("두 번째 미분석 조합을 선택하면 첫 팀으로 되돌리지 않고 채우기 버튼을 유지한다", async () => {
    const onChange = vi.fn();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const key = new URL(String(input), "http://localhost").searchParams.get("groupKey");
      return jsonResponse(key ? detail(key) : { groups: [groups[0],
        { ...groups[1], matchCount: 0, pendingMatchIds: ["a", "b"] }] });
    });
    const view = renderPanel("g1", onChange);
    await screen.findByText("협동 시너지 밸런스");
    view.rerender(createElement(SquadAnalysisPanel, {
      nickname: "FixturePlayer", platform: "steam", groupKey: "g2", onGroupKeyChange: onChange,
    }));
    expect(await screen.findByText("상세 분석 2판 채우기")).toBeEnabled();
    expect(onChange).not.toHaveBeenCalled();
    expect(detailRequests("g2")).toHaveLength(0);
    expect(screen.queryByText("협동 시너지 밸런스")).toBeNull();
  });

  // 만료된 조합과 듀오 분리 전 형식처럼 목록에 없는 키는 비슷한 팀으로 추측하지 않는다.
  it.each(["missing", "Alpha, Bravo"])("지정한 조합 %s가 목록에 없으면 다른 팀을 열지 않고 직접 고르게 한다", async (key) => {
    const onGroupKeyChange = vi.fn();
    const view = renderPanel(key, onGroupKeyChange);

    expect(await screen.findByText("지정한 팀 조합을 목록에서 찾을 수 없습니다")).toBeVisible();
    expect(onGroupKeyChange).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listRequests()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "팀 선택 · 선택한 팀 없음" }));
    fireEvent.click(screen.getByRole("button", { name: /Charlie, Delta/ }));
    expect(onGroupKeyChange.mock.calls).toEqual([["g2"]]);
    view.rerender(createElement(SquadAnalysisPanel, { nickname: "FixturePlayer", platform: "steam", groupKey: "g2", onGroupKeyChange }));
    await waitFor(() => expect(detailRequests("g2")).toHaveLength(1));
    expect(screen.queryByText("지정한 팀 조합을 목록에서 찾을 수 없습니다")).toBeNull();
  });

  it("채우기 후 팀원 닉네임이 바뀌어 키가 달라져도 같은 경기의 조합으로 잇는다", async () => {
    const onGroupKeyChange = vi.fn();
    let filled = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/pubg/match") { filled = true; return jsonResponse({}); }
      if (url.searchParams.has("groupKey")) return jsonResponse(detail("g1"));
      return jsonResponse({ groups: [groups[1], filled
        ? { groupKey: "renamed", members: ["AlphaNew", "Bravo"], matchCount: 1, matchIds: ["a"] }
        : { ...groups[0], matchCount: 0, pendingMatchIds: ["a"] }] });
    });
    renderPanel("g1", onGroupKeyChange);
    fireEvent.click(await screen.findByText("상세 분석 1판 채우기"));
    await waitFor(() => expect(onGroupKeyChange.mock.calls).toEqual([["renamed"]]));
  });

  it.each([
    { matchCount: 20, recordedMatchCount: 21, pending: 1, label: "최신 20판 중 미분석 1판", older: true },
    { matchCount: 11, recordedMatchCount: 55, pending: 9, label: "최신 20판 중 미분석 9판", older: false },
    { matchCount: 3, recordedMatchCount: 5, pending: 2, label: "상세 분석 3판 · 미분석 2판", older: false },
    { matchCount: 20, recordedMatchCount: 55, pending: 0, label: "14일 기록 55판 · 상세 분석 20판", older: false },
  ])("기록 $recordedMatchCount판·분석 $matchCount판·미분석 $pending판의 범위와 오래된 경기 포함 여부를 알린다", async ({ matchCount, recordedMatchCount, pending, label, older }) => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => jsonResponse(String(input).includes("groupKey=")
      ? detail("g1") : { groups: [{ ...groups[0], matchCount, recordedMatchCount, pendingMatchIds: Array.from({ length: pending }, (_, i) => `p${i}`) }] }));
    renderPanel("g1");
    expect(await screen.findByRole("button", { name: /팀 선택 · Alpha/ })).toHaveTextContent(label);
    await screen.findByText("협동 시너지 밸런스");
    expect(Boolean(screen.queryByText(/더 오래된 경기가 들어 있어/))).toBe(older);
  });

  it("groupKey가 없으면 첫 g1을 상위에 한 번만 올린다", async () => {
    const onGroupKeyChange = vi.fn();
    renderPanel(undefined, onGroupKeyChange);

    await waitFor(() => expect(onGroupKeyChange).toHaveBeenCalledWith("g1"));
    expect(onGroupKeyChange).toHaveBeenCalledTimes(1);
    expect(listRequests()).toHaveLength(1);
  });

  it("마운트에서 AI POST는 0건이고 CTA payload·share groupKey/UTM·2D 맵을 보존한다", async () => {
    renderPanel("g2");
    await screen.findByText("협동 시너지 밸런스");
    expect(aiRequests()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "AI 코칭 보고서 생성" }));
    await waitFor(() => expect(aiRequests()).toHaveLength(1));
    const aiInit = aiRequests()[0][1] as RequestInit;
    expect(JSON.parse(String(aiInit.body))).toEqual({
      groupKey: "g2",
      nickname: "FixturePlayer",
      platform: "steam",
      coachingStyle: "spicy",
    });

    fireEvent.click(await screen.findByRole("button", { name: /\ub9c1\ud06c \ubcf5\uc0ac/ }));
    const copied = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0];
    const shareUrl = new URL(copied);
    expect(shareUrl.searchParams.get("tab")).toBe("squad");
    expect(shareUrl.searchParams.get("groupKey")).toBe("g2");
    expect(shareUrl.searchParams.get("utm_source")).toBe("user_share");
    expect(shareUrl.searchParams.get("utm_medium")).toBe("social");
    expect(shareUrl.searchParams.get("utm_campaign")).toBe("squad_synergy_share");

    const downloadClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const downloadButton = screen.getByRole("button", { name: /\uc774\ubbf8\uc9c0 \uc800\uc7a5/ });
    await waitFor(() => expect(downloadButton).toBeEnabled());
    fireEvent.click(downloadButton);
    await waitFor(() => expect(downloadClick).toHaveBeenCalledTimes(1));
    const downloadAnchor = downloadClick.mock.instances[0] as HTMLAnchorElement;
    expect(downloadAnchor.download).toBe("bgms-ai-squad-FixturePlayer.png");

    fireEvent.click(screen.getByRole("button", { name: /\uc9c0\ub3c4 \ud3bc\uce58\uae30/ }));
    expect(screen.getByTestId("squad-map")).toHaveTextContent("match-g2");
  });

  it("finite zero trade latency is rendered as measured 0.00초", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pubg/ai-squad") {
        return Promise.resolve(jsonResponse({
          squadGrade: "A",
          summary: "fixture summary",
          strength: "fixture strength",
          weakness: "fixture weakness",
          coaching: "fixture coaching",
        }));
      }
      const parsed = new URL(url, "http://localhost");
      const selectedGroupKey = parsed.searchParams.get("groupKey");
      return Promise.resolve(selectedGroupKey
        ? jsonResponse(detailWithZeroTradeLatency(selectedGroupKey))
        : jsonResponse({ groups }));
    });

    renderPanel("g1");

    await waitFor(() => expect(screen.getByText("0.00초")).toBeInTheDocument());
    expect(screen.queryByText("측정 불가")).not.toBeInTheDocument();
  });

  it("does not render a radar polygon when fewer than three axes are measured", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pubg/ai-squad") {
        return Promise.resolve(jsonResponse({
          squadGrade: "A",
          summary: "fixture summary",
          strength: "fixture strength",
          weakness: "fixture weakness",
          coaching: "fixture coaching",
        }));
      }
      const parsed = new URL(url, "http://localhost");
      const selectedGroupKey = parsed.searchParams.get("groupKey");
      return Promise.resolve(selectedGroupKey
        ? jsonResponse({
            ...detail(selectedGroupKey),
            scores: { survivalCare: 80, backupSpeed: 81, smokeRescue: null, damageBalance: null, placement: null },
          })
        : jsonResponse({ groups }));
    });

    const view = renderPanel("g1");

    await waitFor(() => expect(screen.getByText(/연막 구출 \(미측정\)/)).toBeInTheDocument());
    expect(view.container.querySelector('polygon[stroke="rgba(168, 85, 247, 0.85)"]')).toBeNull();
    expect(view.container.querySelectorAll('circle[fill="#a855f7"]')).toHaveLength(0);
  });

  it("같은 조합의 전적 기록 수와 상세 분석된 판 수를 안내한다", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pubg/ai-squad") {
        return Promise.resolve(jsonResponse({ squadGrade: "A", summary: "s", strength: "s", weakness: "w", coaching: "c" }));
      }
      const parsed = new URL(url, "http://localhost");
      const selectedGroupKey = parsed.searchParams.get("groupKey");
      return Promise.resolve(selectedGroupKey
        ? jsonResponse({
            ...detail(selectedGroupKey),
            recordedSummary: { windowDays: 14, total: 19, analyzed: 6, wins: 2 },
            gradeBasis: { measuredAxes: 4, totalAxes: 5, score: 52.1 },
            squadGrade: "B+",
          })
        : jsonResponse({ groups }));
    });

    renderPanel("g1");

    await waitFor(() => expect(screen.getByText(/최근 14일 이 조합 19판 중 팀 지표에 사용한 경기는 6판/)).toBeInTheDocument());
    expect(screen.queryByText(/상세 분석 .*판 채우기/)).toBeNull();
    expect(screen.getByText(/B\+ 등급 · 측정 4\/5/)).toBeInTheDocument();
  });

  it("renders unavailable role shares without a null percent label or bar width", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pubg/ai-squad") {
        return Promise.resolve(jsonResponse({
          squadGrade: "A",
          summary: "fixture summary",
          strength: "fixture strength",
          weakness: "fixture weakness",
          coaching: "fixture coaching",
        }));
      }
      const parsed = new URL(url, "http://localhost");
      const selectedGroupKey = parsed.searchParams.get("groupKey");
      return Promise.resolve(selectedGroupKey
        ? jsonResponse({
            ...detail(selectedGroupKey),
            roleProfiles: [{
              ...detail(selectedGroupKey).roleProfiles[0],
              shares: { damage: null, kill: 0, assist: null, dbno: 0 },
            }],
          })
        : jsonResponse({ groups }));
    });

    const view = renderPanel("g1");

    await waitFor(() => expect(screen.getByText("딜량 기여")).toBeInTheDocument());
    expect(view.container.textContent).not.toContain("null%");
    expect(view.container.textContent).not.toContain("undefined");
    expect(view.container.textContent).toContain("측정 불가");
    const shareLabel = screen.getByText("딜량 기여").parentElement?.querySelector("span:last-child");
    expect(shareLabel).toHaveTextContent("측정 불가");
    const shareBar = shareLabel?.parentElement?.nextElementSibling?.firstElementChild as HTMLElement | null;
    expect(shareBar?.getAttribute("style") || "").not.toContain("null");
  });
});
