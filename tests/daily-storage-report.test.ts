import { describe, expect, it } from "vitest";
import { buildDailyReportStepWarnings, buildDailyStorageReport, buildMetaCollectionWarnings, countMemberSync, parseMemberSyncRun, type DailyStorageReportInput } from "@/lib/admin-agent/dailyStorageReport";

const baseInput: DailyStorageReportInput = {
  databaseBytes: 310 * 1024 * 1024,
  databaseLimitBytes: 8 * 1024 * 1024 * 1024,
  r2Bytes: 2700 * 1024 * 1024,
  r2LimitBytes: 10 * 1024 * 1024 * 1024,
  processedTelemetryRows: 2049,
  masterTelemetryRows: 1772,
  benchmarkRows: 5544,
  scraper: { succeeded: 15, skipped: 3, failed: 1, rateLimited: 1 },
  metaCollection: {
    weaponMetaRows24h: 492,
    rankerDays: [
      { day: "2026-12-15", matches: 382, withBurst: 300 },
      { day: "2026-12-16", matches: 341, withBurst: 268 },
    ],
  },
  memberSync: {
    linked: 99,
    active30d: 34,
    refreshed3d: 27,
    run: { candidates: 15, claimed: 15, synced: 13, invalidNicknames: 2, errors: 0, newMatches: 54, recentListErrors: 0, stoppedReason: null },
  },
  runUrl: "https://github.com/ka6865/BGMS/actions/runs/123",
};

describe("daily storage report", () => {
  it("용량·수집 수치만 짧게 보내고 고정 안내 문구는 넣지 않는다", () => {
    const report = buildDailyStorageReport(baseInput);
    expect(report).toContain("DB 310 MB / 8 GB (3.8%)");
    expect(report).toContain("벤치마커 수집: 성공 15 · 건너뜀 3 · 실패 1 (PUBG 429 1)");
    expect(report).toContain("메타 수집: 무기 표본 492행(24시간) · 랭커 조합 12-15 382경기(첫 1초 300) · 12-16 341경기(첫 1초 268)");
    expect(report).not.toContain("중간 보고");
    expect(report).not.toContain("AI 토큰");
    expect(report).not.toContain("⚠️");
  });

  it("메타 수집이 멈추면 경고를 붙인다", () => {
    expect(buildMetaCollectionWarnings(baseInput.metaCollection)).toEqual([]);
    const report = buildDailyStorageReport({
      ...baseInput,
      metaCollection: {
        weaponMetaRows24h: 0,
        rankerDays: [
          { day: "2026-12-15", matches: 0, withBurst: 0 },
          { day: "2026-12-16", matches: 0, withBurst: 0 },
        ],
      },
    });
    expect(report).toContain("⚠️ 최근 24시간 무기 메타 표본이 0행입니다");
    expect(report).toContain("⚠️ 랭커 조합 2026-12-15 수집 0경기");
    // 어제 경기는 아직 수집 전일 수 있어 경고하지 않는다.
    expect(report).not.toContain("2026-12-16 수집 0경기");
  });

  it("continue-on-error 단계의 실패와 식별자 불일치를 보고에 드러낸다", () => {
    expect(buildDailyReportStepWarnings({ DATA_QUALITY_AUDIT_OUTCOME: "success", DATA_QUALITY_MISMATCH_COUNT: "0" })).toEqual([]);
    expect(buildDailyReportStepWarnings({})).toEqual([]);
    const warnings = buildDailyReportStepWarnings({ DATA_QUALITY_AUDIT_OUTCOME: "failure", DATA_QUALITY_MISMATCH_COUNT: "" });
    expect(warnings).toEqual([expect.stringContaining("분석 데이터 품질 감사 실패")]);
    expect(buildDailyReportStepWarnings({ DATA_QUALITY_AUDIT_OUTCOME: "success", DATA_QUALITY_MISMATCH_COUNT: "3" }))
      .toEqual([expect.stringContaining("식별자 불일치 3건")]);

    const report = buildDailyStorageReport({ ...baseInput, scraper: null, stepWarnings: warnings });
    expect(report).toContain("⚠️ 분석 데이터 품질 감사 실패");
    expect(report).toContain("벤치마커 수집: 실행 요약을 찾지 못함");
  });

  it("회원 자동 수집 결과와 등록 회원 현황을 보낸다", () => {
    const report = buildDailyStorageReport(baseInput);
    expect(report).toContain("회원 자동 수집: 대상 15명 중 성공 13 · 닉네임 확인 필요 2 · 오류 0 · 새 경기 54");
    expect(report).toContain("회원 현황: 닉네임 등록 99명 · 30일 안에 접속 34명 · 3일 안에 갱신 27명");

    const stopped = buildDailyStorageReport({
      ...baseInput,
      memberSync: { ...baseInput.memberSync, run: { ...baseInput.memberSync.run!, claimed: 8, stoppedReason: "quota_exhausted", recentListErrors: 1 } },
    });
    expect(stopped).toContain("⚠️ 회원 자동 수집이 PUBG 한도 부족으로 7명을 처리하지 못했습니다");
    expect(stopped).toContain("⚠️ 전적 화면 최근 경기 목록 갱신 실패 1건");
    const timedOut = buildDailyStorageReport({
      ...baseInput,
      memberSync: { ...baseInput.memberSync, run: { ...baseInput.memberSync.run!, candidates: 40, claimed: 30, stoppedReason: "time_budget" } },
    });
    expect(timedOut).toContain("⚠️ 회원 자동 수집이 시간 상한(15분)으로 10명을 처리하지 못했습니다");
    expect(buildDailyStorageReport({ ...baseInput, memberSync: { ...baseInput.memberSync, run: null } })).toContain("회원 자동 수집: 실행 요약을 찾지 못함");
  });

  it("sync_summary에서 건수만 꺼내고 잘못된 값은 버린다", () => {
    expect(parseMemberSyncRun(JSON.stringify({
      candidateCount: 15, claimedCount: 8, syncedIdentities: 5, invalidNicknames: 1, networkErrors: 1, upstreamErrors: 1,
      newMatches: 30, recentListErrors: 0, stoppedReason: "quota_exhausted", nextEligibleAt: ["2026-12-16T00:00:00.000Z"],
    }))).toEqual({ candidates: 15, claimed: 8, synced: 5, invalidNicknames: 1, errors: 2, newMatches: 30, recentListErrors: 0, stoppedReason: "quota_exhausted" });
    expect(parseMemberSyncRun("")).toBeNull();
    expect(parseMemberSyncRun("not json")).toBeNull();
    expect(parseMemberSyncRun(JSON.stringify({ candidateCount: -1, stoppedReason: "other" }))).toEqual(expect.objectContaining({ candidates: 0, stoppedReason: null }));
  });

  it("자동 수집 후보와 같은 기준으로 등록·접속·갱신 회원을 센다", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    const counts = countMemberSync([
      { pubg_nickname: " Player_A ", pubg_platform: "Steam", last_active_at: "2026-12-16T00:00:00Z" },
      { pubg_nickname: "player_a", pubg_platform: "steam", last_active_at: "2026-10-01T00:00:00Z" },
      { pubg_nickname: "Player_B", pubg_platform: "kakao", last_active_at: "2026-12-10T00:00:00Z" },
      { pubg_nickname: "Player_C", pubg_platform: "steam", last_active_at: "2026-10-01T00:00:00Z" },
      { pubg_nickname: "Player_D", pubg_platform: "steam", last_active_at: null },
      { pubg_nickname: "Player_E", pubg_platform: "xbox", last_active_at: "2026-12-16T00:00:00Z" },
    ], [
      { platform: "steam", normalized_nickname: "player_a", last_success_at: "2026-12-15T00:00:00Z" },
      { platform: "kakao", normalized_nickname: "player_b", last_success_at: "2026-12-01T00:00:00Z" },
    ], null, now);
    expect(counts).toEqual({ linked: 4, active30d: 2, refreshed3d: 1, run: null });
  });
});
