// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";
import type { MatchData } from "@/types/stat";
import detailReadyFixture from "./fixtures/stats/match-detail-ready.json";
import summaryReady from "./fixtures/stats/matches-summary-ready.json";

const { aiStart, aiStop, mockPush, trackEvent } = vi.hoisted(() => ({
  aiStart: vi.fn(() => true),
  aiStop: vi.fn(),
  mockPush: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
// These tests exercise detail state synchronously; real chunk loading is browser-tested.
vi.mock("next/dynamic", () => ({
  default: (loader: () => unknown) => loader.toString().includes("ExpandedMatchDetails")
    ? (props: React.ComponentProps<typeof ExpandedMatchDetails>) => createElement(ExpandedMatchDetails, props)
    : () => null,
}));
vi.mock("@/components/common/BgmsIcon", () => ({
  BgmsIcon: () => createElement("span", { "aria-hidden": true }),
}));
vi.mock("@/components/stat/MatchTimeline", () => ({ MatchTimeline: () => null }));
vi.mock("@/lib/ai-management", () => ({
  useAIStatus: () => ({ isAnalyzing: false }),
  aiManager: { startAnalysis: aiStart, stopAnalysis: aiStop },
}));
vi.mock("@/components/AuthProvider", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { ExpandedMatchDetails } from "@/components/stat/matches/ExpandedMatchDetails";

import { MatchCard } from "@/components/stat/MatchCard";

const baseSummary = summaryReady.summaries["match-fixture-1"] as MatchSummaryData;
const baseDetail = detailReadyFixture as MatchData;
const TEST_NOW = Date.parse("2026-08-10T12:00:00.000Z");

function summary(matchId = "match-detail-1", nickname = "PlayerOne"): MatchSummaryData {
  return {
    ...baseSummary,
    matchId,
    stats: { ...baseSummary.stats, name: nickname },
  };
}

function summaryWithTierEvidence(matchId = "match-detail-1", nickname = "PlayerOne"): MatchSummaryData {
  return {
    ...summary(matchId, nickname),
    benchmark: baseDetail.benchmark,
    teamImpact: baseDetail.teamImpact,
    badges: baseDetail.badges,
    myRank: baseDetail.myRank,
    tradeStats: baseDetail.tradeStats,
    isolationData: baseDetail.isolationData,
    initiative_rate: baseDetail.initiative_rate,
    initiativeSampleCount: baseDetail.initiativeSampleCount,
    deathPhase: baseDetail.deathPhase,
    duelStats: baseDetail.duelStats,
    totalTeams: baseDetail.totalTeams,
    totalPlayers: baseDetail.totalPlayers,
    totalTeamDamage: baseDetail.totalTeamDamage,
  };
}

function detail(matchId = "match-detail-1", nickname = "PlayerOne"): MatchData {
  return {
    ...baseDetail,
    matchId,
    stats: { ...baseDetail.stats, name: nickname },
    team: baseDetail.team.map((member, index) => index === 0 ? { ...member, name: nickname } : member),
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function aiResponse(finalVerdict: string, trailingNewline = true) {
  const payload = JSON.stringify({
    coach: "SPICY BOMBER",
    signature: "전술 fixture",
    signatureSub: "fixture summary",
    briefFeedback: ["첫 번째 코칭"],
    finalVerdict,
    actionItems: [],
  });
  const body = `${JSON.stringify({ type: "chunk", data: payload })}\n${JSON.stringify({ type: "done" })}${trailingNewline ? "\n" : ""}`;
  return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

function aiErrorResponse(input: {
  status: number;
  error: string;
  errorCode?: string;
  retryable?: boolean;
}) {
  return new Response(JSON.stringify(input), {
    status: input.status,
    headers: { "Content-Type": "application/json" },
  });
}

function aiStreamResponse(lines: readonly unknown[]) {
  return new Response(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

function renderCard(overrides: {
  matchId?: string;
  nickname?: string;
  platform?: "steam" | "kakao";
  isMobile?: boolean;
  initialMatchData?: MatchSummaryData;
  onFailure?: (reason: "detail_failed" | "analysis_failed") => void;
  onRecovery?: (reason: "detail_failed" | "analysis_failed") => void;
  onNicknameClick?: (nickname: string) => void;
  onModeDetected?: (matchId: string, gameMode: string, matchType?: string, mapName?: string) => void;
} = {}) {
  const matchId = overrides.matchId ?? "match-detail-1";
  const nickname = overrides.nickname ?? "PlayerOne";
  return render(createElement(MatchCard, {
    matchId,
    nickname,
    platform: overrides.platform ?? "steam",
    isMobile: overrides.isMobile ?? false,
    initialMatchData: overrides.initialMatchData ?? summary(matchId, nickname),
    onFailure: overrides.onFailure,
    onRecovery: overrides.onRecovery,
    onNicknameClick: overrides.onNicknameClick,
    onModeDetected: overrides.onModeDetected,
  }));
}

async function flushMicrotasks(iterations = 10) {
  for (let index = 0; index < iterations; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function openAiPanel() {
  fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
  await screen.findByText("AI 코칭");
  fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
}

function aiSuccessEvents() {
  return trackEvent.mock.calls.filter(([event]) => (
    event?.name === "feature_consumption" && event.params?.feature_name === "ai-coaching" && event.params?.status === "success"
  ));
}

describe("MatchCard isolated detail state", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(TEST_NOW);
    mockPush.mockReset();
    trackEvent.mockReset();
    aiStart.mockReset();
    aiStart.mockReturnValue(true);
    aiStop.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("HTTP detail 실패는 compact 요약을 유지하고 명시적 retry 성공만 같은 source를 recovery한다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse({ error: "detail unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse(detail()));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ onFailure, onRecovery });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(await screen.findByText("상세 분석 저장소가 일시적으로 불안정합니다. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.getByText("에란겔")).toBeVisible();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith("detail_failed");

    fireEvent.click(screen.getByRole("button", { name: "상세 다시 시도" }));
    await screen.findByText("팀원 · 경기 전체");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onRecovery).toHaveBeenCalledTimes(1);
    expect(onRecovery).toHaveBeenCalledWith("detail_failed");
  });

  it("계산 지표 업데이트 대기 409는 기본 요약을 유지하고 상세 재시도를 노출하지 않는다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({
      error: "분석 지표 업데이트 준비 중입니다.",
      errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
      retryable: false,
    }, 409)));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ onFailure, onRecovery });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(await screen.findByText("새 계산 기준 확인이 필요한 전적입니다")).toBeInTheDocument();
    expect(screen.getByText(/기본 전적은 계속 확인할 수 있습니다/)).toBeInTheDocument();
    expect(screen.getByText("에란겔")).toBeVisible();
    expect(screen.queryByRole("button", { name: "상세 다시 시도" })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalledWith("detail_failed");
    expect(onRecovery).toHaveBeenCalledWith("detail_failed");

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 접기" }));
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("PUBG가 매치를 제공하지 않으면 기간 만료 안내를 보여주고 같은 매치를 재호출하지 않는다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({
      error: "PUBG에서 해당 매치 데이터를 더 이상 제공하지 않습니다.",
      errorCode: "PUBG_MATCH_NOT_FOUND",
    }, 404)));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ matchId: "match-expired-not-found", onFailure, onRecovery });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(await screen.findByText("PUBG에서 해당 매치 데이터를 더 이상 제공하지 않습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "상세 다시 시도" })).not.toBeInTheDocument();
    expect(onFailure).not.toHaveBeenCalled();
    expect(onRecovery).toHaveBeenCalledWith("detail_failed");

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 접기" }));
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("14일 만료 요약은 상세 요청과 AI·리플레이 진입을 막고 저장된 성과와 기본 전적을 보존한다", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const historicalSummary = {
      ...summaryWithTierEvidence("match-retained-1"),
      createdAt: "2026-07-20T12:00:00.000Z",
      summarySource: "pubg_match_performance" as const,
      performanceHistorical: true,
      stats: { ...summaryWithTierEvidence().stats, assists: 0 },
    };
    renderCard({ matchId: "match-retained-1", initialMatchData: historicalSummary });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));

    expect(await screen.findByTestId("match-detail-expired")).toBeVisible();
    expect(screen.getByText(/이전 계산 기준으로 산출된 결과입니다/)).toBeInTheDocument();
    const basicStats = within(screen.getByLabelText("기본 경기 기록"));
    expect(basicStats.getByText("어시스트").nextElementSibling).toHaveTextContent("0");
    expect(screen.getByText(/안정도 .* \/ 100/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "상세 다시 시도" })).not.toBeInTheDocument();
    expect(screen.queryByText("AI 코칭")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("기본 summary의 placeholder 어시스트 0은 미측정으로 표시한다", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const basicSummary = {
      ...summary("match-basic-placeholder"),
      createdAt: "2026-07-20T12:00:00.000Z",
      summarySource: "pubg_player_matches" as const,
      stats: { ...summary().stats, assists: 0 },
    };
    renderCard({ matchId: "match-basic-placeholder", initialMatchData: basicSummary });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    const basicStats = within(await screen.findByLabelText("기본 경기 기록"));
    expect(basicStats.getByText("어시스트").nextElementSibling).toHaveTextContent("기록 없음");
  });

  it("날짜가 불확실해도 서버의 명시적 410 만료 코드를 카드 만료 상태로 표시한다", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({
      error: "상세 분석과 리플레이 제공 기간이 만료되었습니다.",
      errorCode: "PUBG_MATCH_DETAIL_EXPIRED",
      retryable: false,
      expiresAt: "2026-07-20T12:00:00.000Z",
    }, 410)));
    vi.stubGlobal("fetch", fetchMock);
    const uncertainSummary = { ...summary("match-retention-410"), createdAt: "" };
    renderCard({ matchId: "match-retention-410", initialMatchData: uncertainSummary });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));

    expect(await screen.findByTestId("match-detail-expired")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "상세 다시 시도" })).not.toBeInTheDocument();
  });

  it("상세 매치 요청 중에는 빈 어두운 영역 대신 로딩 안내를 표시한다", async () => {
    let resolveDetail!: (response: Response) => void;
    const detailRequest = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    vi.stubGlobal("fetch", vi.fn(() => detailRequest));
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));

    expect(await screen.findByRole("status", { name: "매치 상세 불러오는 중" })).toBeVisible();
    expect(screen.getByText("매치 상세를 불러오는 중")).toBeVisible();

    resolveDetail(jsonResponse(detail()));
    await screen.findByText("팀원 · 경기 전체");
  });

  it("detail URL은 특수문자·공백·유니코드 nickname을 하나의 query parameter로 보존한다", async () => {
    const specialNickname = "A&B ?# 한글";
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail("match-detail-1", specialNickname)));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ nickname: specialNickname });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");

    const detailCall = fetchMock.mock.calls.find(([input]) => String(input).startsWith("/api/pubg/match?"));
    const detailUrl = new URL(String(detailCall?.[0]), "http://localhost");
    expect(detailUrl.searchParams.get("nickname")).toBe(specialNickname);
    expect(detailUrl.searchParams.get("matchId")).toBe("match-detail-1");
    expect(detailUrl.searchParams.get("platform")).toBe("steam");
  });

  it("non-canonical detail match ID는 fetch 전에 거부한다", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ matchId: "shard:match-detail-1" });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(await screen.findByText("상세 정보를 불러오지 못했습니다")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("summary와 full detail 모두 gameMode+matchType+mapName 전체 metadata를 전달한다", async () => {
    const onModeDetected = vi.fn();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(detail()))));
    renderCard({ onModeDetected });

    expect(onModeDetected).toHaveBeenCalledWith(
      "match-detail-1",
      baseSummary.gameMode,
      baseSummary.matchType,
      baseSummary.mapName,
    );
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");
    expect(onModeDetected).toHaveBeenLastCalledWith(
      "match-detail-1",
      "squad-fpp",
      "competitive",
      "Baltic_Main",
    );
  });

  it("AI 등급 배지는 매치 상세를 펼치거나 detail API를 호출하지 않고 근거만 연다", () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ initialMatchData: summaryWithTierEvidence() });

    const detailButton = screen.getByRole("button", { name: "매치 상세 펼치기" });
    const tierButton = screen.getByRole("button", { name: /티어 근거 보기/ });
    expect(tierButton).not.toHaveAccessibleName(/AI/);
    expect(tierButton).toHaveTextContent(/^[A-Z][+-]?$/);
    fireEvent.click(tierButton);

    expect(screen.getByRole("region", { name: "매치 성과 및 티어 근거" })).toBeVisible();
    expect(screen.getByRole("dialog", { name: "티어 근거" })).toBeVisible();
    expect(detailButton).toHaveAttribute("aria-expanded", "false");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("기본 요약의 결과 상태와 티어 미산정을 구분하고 상세 티어를 헤더에 반영한다", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(detail())));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ initialMatchData: summary() });

    expect(screen.getByText("티어 미산정")).toBeVisible();
    expect(screen.getByText("상위권")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");

    expect(screen.queryByText("티어 미산정")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "S 티어 근거 보기" })).toBeVisible();
  });

  it("PC에서 AI 등급 배지를 클릭하면 포인터가 떠나도 팝오버를 유지하고 바깥 클릭으로 닫는다", () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ initialMatchData: summaryWithTierEvidence() });

    const badge = screen.getByRole("button", { name: /티어 근거 보기/ });
    expect(badge).not.toHaveAccessibleName(/AI/);
    fireEvent.click(badge);
    expect(screen.getByTestId("match-tier-tooltip")).toBeVisible();

    fireEvent.mouseLeave(badge.parentElement!);
    expect(screen.getByTestId("match-tier-tooltip")).toBeVisible();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("match-tier-tooltip")).not.toBeInTheDocument();
  });

  it("상세 성공 뒤 팀·무기·지도·AI·2D/3D replay 계약을 보존하고 티어 근거는 배지로만 연다", async () => {
    const onNicknameClick = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") return Promise.resolve(aiResponse("final fixture verdict"));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard({
      platform: "kakao",
      onNicknameClick,
      initialMatchData: summaryWithTierEvidence(),
    });

    expect(screen.queryByRole("region", { name: "매치 성과 및 티어 근거" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByTestId("expanded-match-details");
    await screen.findByText("팀원 · 경기 전체");
    expect(screen.queryByRole("region", { name: "매치 성과 및 티어 근거" })).not.toBeInTheDocument();
    expect(screen.queryByText("티어 산정 근거")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /티어 근거 보기/ }));
    expect(screen.getByRole("region", { name: "매치 성과 및 티어 근거" })).toBeVisible();
    expect(screen.getByText("티어 산정 근거")).toBeInTheDocument();
    expect(screen.getByText("팀 66.3%")).toBeInTheDocument();
    expect(screen.getByText("화력 담당")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "전투 점수" })).toHaveAttribute("aria-valuenow", "34");
    expect(screen.getByRole("progressbar", { name: "전술 점수" })).toHaveAttribute("aria-valuenow", "27");
    expect(screen.getByRole("progressbar", { name: "생존 점수" })).toHaveAttribute("aria-valuenow", "21");
    expect(screen.getByText("87 · 캐리 (CARRY)")).toBeInTheDocument();
    expect(screen.getByText("화력 기여")).toBeInTheDocument();
    expect(screen.getByText("다음 S+ 티어까지 8점")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "다음 S+ 티어 진행도" })).toHaveAttribute("aria-valuenow", "82");
    const combatEvidence = screen.getByRole("region", { name: "전투 근거" });
    expect(within(combatEvidence).getByText("딜량 순위")).toBeInTheDocument();
    expect(within(combatEvidence).getByText("#2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /무기 기록/ }));
    expect(screen.getByText("내 무기 상세 스탯")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /팀원/ }));
    fireEvent.click(screen.getAllByText("SquadMate").at(-1)!);
    expect(onNicknameClick).toHaveBeenCalledWith("SquadMate");

    fireEvent.click(screen.getByRole("button", { name: /경기 흐름/ }));
    fireEvent.click(screen.getByRole("button", { name: /지도와 전체 이벤트 보기/ }));
    expect(screen.getByTestId("match-tactical-map")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    expect(await screen.findByText(/final fixture verdict/)).toBeInTheDocument();
    const aiCall = fetchMock.mock.calls.find(([input]) => String(input) === "/api/pubg/ai-analyze");
    expect(JSON.parse(String((aiCall?.[1] as RequestInit).body))).toMatchObject({
      nickname: "PlayerOne",
      platform: "kakao",
      coachingStyle: "spicy",
      matchData: { matchId: "match-detail-1" },
    });

    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(screen.getByRole("button", { name: "리플레이 분석" }));
    expect(screen.getByTestId("match-replay-action")).toHaveClass("pt-4", "md:pt-5");
    fireEvent.click(screen.getByRole("button", { name: /3D 전술 리플레이/ }));
    expect(openSpy).toHaveBeenLastCalledWith(
      "/replay/3d?matchId=match-detail-1&nickname=PlayerOne&platform=kakao", "_blank", "noopener",
    );
    fireEvent.click(screen.getByRole("button", { name: "리플레이 분석" }));
    fireEvent.click(screen.getByRole("button", { name: /2D 맵 리플레이/ }));
    expect(openSpy).toHaveBeenLastCalledWith(
      "/maps/Erangel?playback=match-detail-1&nickname=PlayerOne&platform=kakao&playedAt=2026-08-09T12%3A00%3A00.000Z", "_blank", "noopener",
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("사녹 경기는 2D 리플레이 링크를 열고 3D 버튼을 비활성화한다", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse({ ...detail(), mapName: "Savage_Main" }))));
    renderCard({ platform: "kakao", initialMatchData: summaryWithTierEvidence() });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");
    fireEvent.click(screen.getByRole("button", { name: "리플레이 분석" }));

    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    expect(screen.getByRole("button", { name: /3D 전술 리플레이/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /2D 맵 리플레이/ }));
    expect(openSpy).toHaveBeenCalledWith(
      "/maps/Sanhok?playback=match-detail-1&nickname=PlayerOne&platform=kakao&playedAt=2026-08-09T12%3A00%3A00.000Z", "_blank", "noopener",
    );
  });

  it("2D 리플레이가 지원되지 않는 맵은 /maps 404로 이동하지 않고 버튼을 막는다", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse({ ...detail(), mapName: "Chimera_Main" }))));
    renderCard({ platform: "kakao", initialMatchData: summaryWithTierEvidence() });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");
    fireEvent.click(screen.getByRole("button", { name: "리플레이 분석" }));

    const replay2D = screen.getByRole("button", { name: /2D 맵 리플레이/ });
    expect(replay2D).toBeDisabled();
    fireEvent.click(replay2D);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("모바일 상세은 티어 근거를 자동 노출하지 않고 티어 배지 탭 뒤에만 연다", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(detail()))));
    renderCard({ isMobile: true, initialMatchData: summaryWithTierEvidence() });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");
    expect(screen.queryByRole("region", { name: "매치 성과 및 티어 근거" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /티어 근거 보기/ }));
    expect(screen.getByRole("region", { name: "매치 성과 및 티어 근거" })).toBeVisible();
    expect(screen.getByText("팀 66.3%")).toBeInTheDocument();

    const openButton = screen.getByRole("button", { name: "상세 근거 보기" });
    expect(openButton).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "전투 근거" })).not.toBeInTheDocument();

    fireEvent.click(openButton);
    expect(screen.getByRole("button", { name: "상세 근거 접기" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "전투 근거" })).toBeInTheDocument();
  });

  it("collapse는 진행 중 AI를 abort하지 않고 mounted state/final verdict를 보존한다", async () => {
    let resolveAi!: (response: Response) => void;
    const pendingAi = new Promise<Response>((resolve) => { resolveAi = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") return pendingAi;
      throw new Error(`Unexpected request: ${url} ${String(init)}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("AI 코칭");
    fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1));
    const aiCall = fetchMock.mock.calls.find(([input]) => String(input) === "/api/pubg/ai-analyze")!;
    const signal = (aiCall[1] as RequestInit).signal as AbortSignal;

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 접기" }));
    expect(screen.getByTestId("expanded-match-details")).not.toBeVisible();
    expect(screen.getByTestId("expanded-match-details")).toHaveAttribute("aria-hidden", "true");
    expect(signal.aborted).toBe(false);

    await act(async () => resolveAi(aiResponse("retained AI verdict")));
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    expect(await screen.findByText(/retained AI verdict/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /AI 코칭/ })).toHaveAttribute("aria-expanded", "true");
    expect(fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/pubg/match?"))).toHaveLength(1);
  });

  it("AI HTTP failure와 성공 retry는 analysis partial만 같은 행에서 report/recover한다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    let aiAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        aiAttempt += 1;
        return Promise.resolve(aiAttempt === 1
          ? new Response("analysis failed", { status: 503 })
          : aiResponse("recovered AI verdict"));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ onFailure, onRecovery });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("AI 코칭");
    fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await waitFor(() => expect(onFailure).toHaveBeenCalledWith("analysis_failed"));
    expect(onFailure).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    expect(await screen.findByText(/recovered AI verdict/)).toBeInTheDocument();
    expect(onRecovery.mock.calls.filter(([reason]) => reason === "analysis_failed")).toHaveLength(1);
  });

  it("retryable AI 504도 자동 재호출하지 않고 명시적 재시도를 기다린다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    let aiAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        aiAttempt += 1;
        return Promise.resolve(aiAttempt === 1
          ? aiErrorResponse({
              status: 504,
              error: "AI analysis request timed out",
              errorCode: "PUBG_AI_ROUTE_TIMEOUT",
              retryable: true,
            })
          : aiResponse("recovered 504 verdict"));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ onFailure, onRecovery });

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledWith("analysis_failed");
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" })).toBeInTheDocument();
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
  });

  it("retryable AI 409 canonical-not-ready도 자동 재호출하지 않는다", async () => {
    let aiAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        aiAttempt += 1;
        return Promise.resolve(aiAttempt === 1
          ? aiErrorResponse({
              status: 409,
              error: "canonical match analysis is not ready",
              errorCode: "PUBG_AI_CANONICAL_NOT_READY",
              retryable: true,
            })
          : aiResponse("recovered 409 verdict"));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
  });

  it("비재시도 AI 오류는 응답 error/errorCode를 보존한 최종 실패로 끝나고 재호출하지 않는다", async () => {
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        return Promise.resolve(aiErrorResponse({
          status: 400,
          error: "invalid coaching style",
          errorCode: "PUBG_AI_INVALID_COACHING_STYLE",
          retryable: false,
        }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard({ onFailure, onRecovery });

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(screen.getByRole("alert", { name: "AI 분석 실패" })).toHaveTextContent("invalid coaching style");
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
  });

  it("AI 계산 지표 업데이트 대기 409는 자동 재시도와 시작 CTA를 막는다", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        return Promise.resolve(aiErrorResponse({
          status: 409,
          error: "분석 지표 업데이트 준비 중입니다.",
          errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED",
          retryable: false,
        }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();

    expect(screen.getByRole("alert", { name: "AI 분석 실패" })).toHaveTextContent("새 계산 기준 확인이 필요한 전적입니다");
    expect(screen.getByRole("alert", { name: "AI 분석 실패" })).toHaveTextContent(/기본 전적은 계속 확인할 수 있습니다/);
    expect(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" })).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
  });

  it("스트림 error+done(valid:false)는 자동 재호출하지 않고 실패를 남긴다", async () => {
    let aiAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        aiAttempt += 1;
        return Promise.resolve(aiAttempt === 1
          ? aiStreamResponse([
              {
                type: "error",
                error: "AI analysis request timed out",
                errorCode: "PUBG_AI_ROUTE_TIMEOUT",
                retryable: true,
              },
              {
                type: "done",
                valid: false,
                error: "AI analysis request timed out",
                errorCode: "PUBG_AI_ROUTE_TIMEOUT",
                retryable: true,
              },
            ])
          : aiResponse("recovered streamed verdict"));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    renderCard({ onFailure, onRecovery });

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledWith("analysis_failed");
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);
  });

  it.each([
    ["empty", new Response(null, { status: 200, headers: { "Content-Type": "application/x-ndjson" } })],
    ["chunk-no-done", aiStreamResponse([{ type: "chunk", data: "truncated analysis" }])],
    ["malformed-only", new Response("{not-json}\n", { status: 200, headers: { "Content-Type": "application/x-ndjson" } })],
  ])("%s stream은 성공으로 처리하지 않고 자동 재호출하지 않는다", async (label, firstResponse) => {
    let aiAttempt = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") {
        aiAttempt += 1;
        return Promise.resolve(aiAttempt === 1 ? firstResponse : aiResponse(`recovered ${label} verdict`));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onFailure = vi.fn();
    const onRecovery = vi.fn();
    renderCard({ onFailure, onRecovery });

    await openAiPanel();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledWith("analysis_failed");
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    await flushMicrotasks();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(onRecovery).not.toHaveBeenCalledWith("analysis_failed");
    expect(aiSuccessEvents()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
  });

  it("NDJSON trailing buffer의 chunk+done은 정상 성공으로 처리한다", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse(detail()));
      if (url === "/api/pubg/ai-analyze") return Promise.resolve(aiResponse("trailing buffer verdict", false));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    await openAiPanel();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await waitFor(() => expect(screen.getByText(/trailing buffer verdict/)).toBeInTheDocument());
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pubg/ai-analyze")).toHaveLength(1);
    expect(aiSuccessEvents()).toHaveLength(1);
    // 단일 경기 별명은 이번 경기 기준이며 최근 요약 칭호와 다를 수 있다고 함께 알린다.
    expect(screen.getByText("전술 fixture")).toBeInTheDocument();
    expect(screen.getByTestId("match-signature-scope")).toHaveTextContent("이번 한 경기 기록으로 붙인 별명입니다. 최근 경기 요약의 칭호와 다를 수 있습니다.");
  });

  it("same match A→B AI owner는 composite identity이며 late A finally가 B lock을 해제하지 않는다", async () => {
    let resolveAiA!: (response: Response) => void;
    let resolveAiB!: (response: Response) => void;
    const aiA = new Promise<Response>((resolve) => { resolveAiA = resolve; });
    const aiB = new Promise<Response>((resolve) => { resolveAiB = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) {
        const target = url.includes("nickname=PlayerA") ? "PlayerA" : "PlayerB";
        return Promise.resolve(jsonResponse(detail("same-match", target)));
      }
      if (url === "/api/pubg/ai-analyze") {
        const body = JSON.parse(String(init?.body)) as { nickname: string };
        return body.nickname === "PlayerA" ? aiA : aiB;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = render(createElement(MatchCard, {
      matchId: "same-match",
      nickname: "PlayerA",
      platform: "steam",
      isMobile: false,
      initialMatchData: summary("same-match", "PlayerA"),
    }));
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("AI 코칭");
    fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    const aiCallA = await waitFor(() => fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/api/pubg/ai-analyze" && String(init?.body).includes("PlayerA"),
    ));
    const signalA = (aiCallA?.[1] as RequestInit).signal as AbortSignal;

    view.rerender(createElement(MatchCard, {
      matchId: "same-match",
      nickname: "PlayerB",
      platform: "kakao",
      isMobile: false,
      initialMatchData: summary("same-match", "PlayerB"),
    }));
    expect(signalA.aborted).toBe(true);
    expect(aiStop).toHaveBeenCalledWith("steam:playera:same-match");

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("AI 코칭");
    fireEvent.click(screen.getByRole("button", { name: /AI 코칭/ }));
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await waitFor(() => expect(aiStart).toHaveBeenCalledWith("kakao:playerb:same-match"));

    await act(async () => resolveAiA(aiResponse("stale A verdict")));
    expect(aiStop.mock.calls.filter(([owner]) => owner === "kakao:playerb:same-match")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" })).toBeDisabled();

    await act(async () => resolveAiB(aiResponse("fresh B verdict")));
    expect(await screen.findByText(/fresh B verdict/)).toBeInTheDocument();
    expect(screen.queryByText(/stale A verdict/)).not.toBeInTheDocument();
  });

  it("platform+nickname+matchId identity 전환은 A를 abort하고 late A가 B ready/partial을 덮지 않는다", async () => {
    let resolveA!: (response: Response) => void;
    const responseA = new Promise<Response>((resolve) => { resolveA = resolve; });
    const onFailure = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = String(input);
      if (url.includes("nickname=PlayerA")) return responseA;
      if (url.includes("nickname=PlayerB")) return Promise.resolve(jsonResponse(detail("same-match", "PlayerB")));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = render(createElement(MatchCard, {
      matchId: "same-match",
      nickname: "PlayerA",
      platform: "steam",
      isMobile: false,
      initialMatchData: summary("same-match", "PlayerA"),
      onFailure,
    }));
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signalA = (fetchMock.mock.calls[0]?.[1] as RequestInit).signal as AbortSignal;

    view.rerender(createElement(MatchCard, {
      matchId: "same-match",
      nickname: "PlayerB",
      platform: "kakao",
      isMobile: false,
      initialMatchData: summary("same-match", "PlayerB"),
      onFailure,
    }));
    expect(signalA.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByText("팀원 · 경기 전체");

    resolveA(jsonResponse(detail("same-match", "PlayerA")));
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByRole("button", { name: /팀원 · 경기 전체/ }));
    expect(screen.getByText("PlayerB")).toBeInTheDocument();
    expect(screen.queryByText("PlayerA")).not.toBeInTheDocument();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("상세 request는 unmount에서 abort되고 abort 자체는 partial failure가 아니다", async () => {
    const onFailure = vi.fn();
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const view = renderCard({ onFailure });

    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = (fetchMock.mock.calls[0]?.[1] as RequestInit).signal as AbortSignal;
    view.unmount();

    expect(signal.aborted).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
  });
});


describe("재계산 대기 경기의 기본 기록", () => {
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-08-10T12:00:00.000Z")); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it("기본 기록과 리플레이 링크를 표시하고 이전 전술 평가나 AI 호출을 노출하지 않는다", async () => {
    const {buildCalculationPendingMatch} = await import("@/lib/pubg-analysis/calculationAvailability");
    const basic = {
      ...buildCalculationPendingMatch({...detail(), platform: "steam", player_id: "playerone"}),
      createdAt: "2020-01-01T00:00:00.000Z",
    };
    const fetcher = vi.fn().mockResolvedValue(jsonResponse(basic));
    vi.stubGlobal("fetch", fetcher);
    render(createElement(ExpandedMatchDetails, {
      matchId: "match-detail-1",
      nickname: "PlayerOne",
      platform: "steam",
      summary: { ...summary(), createdAt: "2026-08-09T12:00:00.000Z" },
    }));
    const panel = await screen.findByTestId("match-basic-only");
    expect(within(panel).getByText("기본 경기 기록")).toBeInTheDocument();
    expect(within(panel).getByText("피해량")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", {name: /AI/})).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(within(panel).getByRole("button", {name: "2D 리플레이 열기"}));
    expect(openSpy).toHaveBeenCalledWith(expect.stringContaining("playback=match-detail-1"), "_blank", "noopener");
  });
});

describe("상세 기록의 결측과 실제 0", () => {
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(TEST_NOW); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([undefined, null, NaN, 0])("개인·팀원 수치 %s를 0과 구분한다", async (value) => {
    const data = detail();
    Object.assign(data.stats, { headshotKills: value, assists: value, DBNOs: value, timeSurvived: value });
    data.team = [Object.assign({ ...data.team[0], name: "MissingTeammate" }, {
      kills: value, assists: value, DBNOs: value, damageDealt: value,
    })];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    await screen.findByRole("button", { name: /팀원 · 경기 전체/ });
    const missing = value == null || Number.isNaN(value);
    const statGrid = screen.getByRole("group", { name: "경기 주요 지표" });
    for (const label of ["헤드샷", "어시스트", "기절", "생존시간"]) {
      expect(within(statGrid).getByText(label).parentElement?.lastElementChild).toHaveTextContent(
        missing ? "—" : label === "생존시간" ? "0분" : "0",
      );
    }
    fireEvent.click(screen.getByRole("button", { name: /팀원 · 경기 전체/ }));
    for (const label of ["킬", "어시스트", "기절", "피해량"]) {
      expect(screen.getAllByText(label).at(-1)?.parentElement?.lastElementChild).toHaveTextContent(missing ? "—" : "0");
    }
  });

  it("기본 요약의 호환용 0 대신 관측값을 초기 렌더에 표시한다", async () => {
    const { buildBasicMatchSummary } = await import("@/lib/pubg-analysis/matchSummary");
    for (const observed of [null, 0]) {
      const basic = buildBasicMatchSummary({
        match_id: "match-detail-1", player_id: "playerone", platform: "steam",
        played_at: "2026-08-09T12:00:00.000Z", kills: 0, damage: 0, win_place: 5,
        knocks: observed, survival_time: observed,
      });
      const html = renderToStaticMarkup(createElement(ExpandedMatchDetails, {
        matchId: basic.matchId, nickname: "PlayerOne", platform: "steam", summary: basic,
      }));
      const container = document.createElement("div");
      container.innerHTML = html;
      for (const label of ["헤드샷", "어시스트", "기절", "생존시간"]) {
        const cell = within(within(container).getByRole("group", { name: "경기 주요 지표" })).getByText(label).parentElement?.lastElementChild;
        expect(cell).toHaveTextContent(observed === null || label === "헤드샷" || label === "어시스트"
          ? "—" : label === "생존시간" ? "0분" : "0");
      }
    }
  });

  it("중복 팀원 합산에서도 결측을 0으로 만들지 않는다", async () => {
    const data = detail();
    data.team = [undefined, 0].map(value => Object.assign({ ...data.team[0], name: "SameTeammate" }, {
      kills: value, assists: value, DBNOs: value, damageDealt: value,
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(data)));
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "매치 상세 펼치기" }));
    fireEvent.click(await screen.findByRole("button", { name: /팀원 · 경기 전체/ }));
    for (const label of ["킬", "어시스트", "기절", "피해량"]) {
      expect(screen.getAllByText(label).at(-1)?.parentElement?.lastElementChild).toHaveTextContent("—");
    }
  });
});

describe("AI 코칭 장면 칩", () => {
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(TEST_NOW); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("칩을 누르면 접힌 경기 흐름과 미니맵을 열고 그 장면을 선택한다", async () => {
    const knock = { ts: 312_450, type: "KNOCK", weapon: "M416", distance: 45, isMe: true, x: 120, y: 340 };
    const payload = JSON.stringify({
      coach: "SPICY BOMBER", signature: "전술 fixture", signatureSub: "fixture summary",
      briefFeedback: ["첫 번째 코칭", "두 번째 코칭"], briefFeedbackSceneIds: ["KNOCK-312450", null],
      finalVerdict: "scene verdict", actionItems: [{ icon: "target", title: "목표", desc: "팁", sceneId: "KNOCK-999" }],
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/pubg/match?")) return Promise.resolve(jsonResponse({ ...detail(), timeline: [knock] }));
      if (url === "/api/pubg/ai-analyze") {
        return Promise.resolve(new Response(`${JSON.stringify({ type: "chunk", data: payload })}\n${JSON.stringify({ type: "done" })}\n`, { status: 200 }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();
    await openAiPanel();
    fireEvent.click(screen.getByRole("button", { name: "이 매치 정밀 분석 시작하기" }));
    await screen.findByText(/scene verdict/);

    expect(screen.getByRole("button", { name: /^경기 흐름/ })).toHaveAttribute("aria-expanded", "false");
    // 검증되지 않은 ID(KNOCK-999)와 null에는 칩을 붙이지 않는다.
    const chips = screen.getAllByTestId("ai-scene-chip");
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent("5:12 적 기절");

    fireEvent.click(chips[0]);
    expect(screen.getByRole("button", { name: /^경기 흐름/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /지도와 전체 이벤트 보기/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("match-tactical-map")).toBeInTheDocument();
    // 장면이 선택되면 "이벤트를 클릭" 안내 덮개가 사라진다.
    expect(screen.queryByText("이벤트를 클릭하여 위치 확인")).not.toBeInTheDocument();
  });
});
