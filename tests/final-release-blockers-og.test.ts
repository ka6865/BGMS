import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetSquadAnalysisData,
  mockIsPlayerPrivate,
  mockImageResponse,
  mockFetch,
  MockImageResponse,
} = vi.hoisted(() => {
  const mockGetSquadAnalysisData = vi.fn();
  const mockIsPlayerPrivate = vi.fn();
  const mockImageResponse = vi.fn();
  const mockFetch = vi.fn();
  class MockImageResponse {
    constructor(element: unknown, options: unknown) {
      mockImageResponse(element, options);
      return new Response("mock-image", {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
  }
  return { mockGetSquadAnalysisData, mockIsPlayerPrivate, mockImageResponse, mockFetch, MockImageResponse };
});

vi.mock("next/og", () => ({ ImageResponse: MockImageResponse }));
vi.mock("@/lib/pubg-analysis/squadAnalysis", () => ({ getSquadAnalysisData: mockGetSquadAnalysisData }));
vi.mock("@/lib/pubg/privatePlayers", () => ({ isPlayerPrivate: mockIsPlayerPrivate }));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({ resolvePrivatePlayerAccountId: vi.fn().mockResolvedValue(null) }));

import { GET } from "@/app/api/og/squad/route";

function collectText(value: unknown, output: string[] = []): string[] {
  if (typeof value === "string" || typeof value === "number") {
    output.push(String(value));
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((child) => collectText(child, output));
    return output;
  }
  if (value && typeof value === "object") {
    const candidate = value as { props?: unknown; children?: unknown };
    if ("props" in candidate) collectText(candidate.props, output);
    else if ("children" in candidate) collectText(candidate.children, output);
  }
  return output;
}

describe("squad OG benchmark-unavailable state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockResolvedValue({ ok: false, status: 503 });
    mockIsPlayerPrivate.mockResolvedValue(false);
  });

  it("does not render a private player's squad metrics", async () => {
    mockIsPlayerPrivate.mockResolvedValue(true);
    const response = await GET(new NextRequest(
      "http://localhost/api/og/squad?nickname=Private_Player&platform=steam&groupKey=Teammate_B",
    ));

    expect(response.status).toBe(403);
    expect(mockGetSquadAnalysisData).not.toHaveBeenCalled();
  });

  it("does not render a synthetic grade or score when benchmark data is unavailable", async () => {
    mockGetSquadAnalysisData.mockRejectedValue(new Error("Squad benchmark data unavailable."));

    const response = await GET(new NextRequest(
      "http://localhost/api/og/squad?nickname=Player_A&platform=steam&groupKey=Teammate_B",
    ));

    expect(response.status).toBe(200);
    expect(mockImageResponse).toHaveBeenCalledOnce();
    const text = collectText(mockImageResponse.mock.calls[0][0]);
    expect(text).toContain("분석 데이터 준비 중");
    expect(text.filter((entry) => entry === "B")).toHaveLength(0);
    expect(text).not.toContain("50점");
  });

  it("does not treat a grade-only partial analysis as measured data", async () => {
    mockGetSquadAnalysisData.mockResolvedValue({ squadGrade: "B" });

    const response = await GET(new NextRequest(
      "http://localhost/api/og/squad?nickname=Player_A&platform=steam&groupKey=Teammate_B",
    ));

    expect(response.status).toBe(200);
    const text = collectText(mockImageResponse.mock.calls[0][0]);
    expect(text).toContain("분석 데이터 준비 중");
    expect(text.filter((entry) => entry === "B")).toHaveLength(0);
    expect(text).not.toContain("50점");
  });

  const request = () => new NextRequest("http://localhost/api/og/squad?nickname=Player_A&platform=steam&groupKey=Teammate_B");
  const analysis = (overrides: Record<string, unknown> = {}) => ({
    teamMode: "squad", matchCount: 6, squadGrade: "A",
    performance: { matchCount: 6, grade: "A", score: 71, provisional: false, enemyDowns: 46, teamDowns: 28, avgPlace: 4.2, avgPlaceRatio: 0.26, wins: 2, firstDowns: { matchCount: 6, us: 9, usAhead: 2, them: 14, themAhead: 11 } },
    recordedSummary: { windowDays: 14, total: 19, analyzed: 6, wins: 2 },
    stats: { knockResponse: { matchCount: 6, assessable: 12, responded: 9, revives: 6, trades: 5, both: 2, impossible: 3 } },
    roleProfiles: [{ name: "Player_A" }, { name: "B" }, { name: "C" }, { name: "D" }],
    ...overrides,
  });
  const render = async (data: unknown) => {
    mockGetSquadAnalysisData.mockResolvedValue(data);
    expect((await GET(request())).status).toBe(200);
    return collectText(mockImageResponse.mock.calls[0][0]);
  };

  it("팀 등급과 근거 숫자를 그리고 기절 후 대응은 등급 밖이라고 밝힌다", async () => {
    const text = await render(analysis());
    expect(text).toEqual(expect.arrayContaining(["A", "71점", "눕힌 적 46 : 누운 아군 28", "평균 4.2위 · 우승 2번", "기절 후 대응 (등급 미반영)", "12번 중 9번"]));
    expect(text.join("")).toContain("최근 14일 19경기 중 상세 분석 가능한 6경기 기준");
    expect(text).not.toContain("분석 데이터 준비 중");
  });

  it("경기가 적으면 임시라고 적고, 대응 기록이 없으면 줄을 비운다", async () => {
    const data = analysis({ teamMode: "duo", stats: { knockResponse: null } });
    const text = await render({ ...data, performance: { ...data.performance, provisional: true } });
    expect(text).toContain("71점 · 경기가 적어 임시");
    expect(text).toContain("STEAM · DUO");
    expect(text.join("")).not.toContain("번 중");
  });

  it("서버가 팀 성적을 내지 않았으면 등급 글자가 있어도 준비 중 상태로 둔다", async () => {
    const text = await render(analysis({ squadGrade: "B", performance: null }));
    expect(text).toContain("분석 데이터 준비 중");
    expect(text.filter((entry) => entry === "B")).toHaveLength(0);
  });
});
