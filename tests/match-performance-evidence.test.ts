// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { MatchPerformancePanel } from '../components/stat/matches/MatchPerformancePanel';
import type { MatchData } from '@/types/stat';
import detailReady from './fixtures/stats/match-detail-ready.json';
import { MatchDetailExpiredNotice } from '@/components/stat/matches/MatchDetailExpiredNotice';
import type { MatchSummaryData } from '@/lib/pubg-analysis/matchSummary';

afterEach(cleanup);
const evidence = (latencySumMs: number, within3sCount = 1) => ({
  version: 1, eligibleCount: 1, alreadyFiringCount: 0, unknownCount: 0,
  within3sCount, latencySumMs, noReplyCount: 1 - within3sCount,
});

describe('성과 근거의 결측과 실제 0', () => {
  it.each([null, 0])('만료 후 기본 요약의 생존 관측값 %s를 호환용 0과 구분한다', (timeSurvived) => {
    const summary = structuredClone(detailReady) as unknown as MatchSummaryData;
    Object.assign(summary, { summarySource: 'pubg_player_matches', isSummary: true,
      basicStats: { DBNOs: null, timeSurvived } });
    summary.stats.timeSurvived = 0;
    render(createElement(MatchDetailExpiredNotice, { summary, expiresAt: null }));
    const rule = screen.getByText('5분 미만 0점 룰').parentElement!;
    expect(rule).toHaveTextContent(timeSurvived === null ? '기록 없음' : '적용0분 생존');
    if (timeSurvived === null) expect(rule).not.toHaveTextContent('0분 생존');
  });

  it.each([undefined, null, NaN, 0, 900])('생존시간 %s를 관측 여부에 따라 표시한다', (timeSurvived) => {
    const matchData = structuredClone(detailReady) as unknown as MatchData;
    Object.assign(matchData.stats, { timeSurvived, deathType: 'alive' });
    render(createElement(MatchPerformancePanel, {
      matchData, isMobile: false, showTierDetails: true, onToggleTierDetails: () => {},
    }));
    const missing = timeSurvived == null || Number.isNaN(timeSurvived);
    const hardRule = screen.getByText('5분 미만 0점 룰').parentElement!;
    const earlyRule = screen.getByText('조기 탈락 보정').parentElement!;
    expect(hardRule).toHaveTextContent(missing ? '기록 없음' : timeSurvived === 0 ? '적용0분 생존' : '미적용15분 생존');
    expect(earlyRule).toHaveTextContent(missing ? '기록 없음' : timeSurvived === 0 ? '적용' : '미적용');
    if (missing) {
      expect(hardRule).not.toHaveTextContent('0분 생존');
      expect(earlyRule).not.toHaveTextContent('정상 생존 구간');
      expect(screen.getByText('생존', { selector: 'span.w-8' }).parentElement).toHaveTextContent('기록 없음');
    }
  });

  it.each([undefined, null, NaN, 0, 3.5, 3.6])('고립 지수 %s를 미적용과 구분한다', (isolationIndex) => {
    const matchData = structuredClone(detailReady) as unknown as MatchData;
    Object.assign(matchData.isolationData!, { isolationIndex });
    render(createElement(MatchPerformancePanel, {
      matchData, isMobile: false, showTierDetails: true, onToggleTierDetails: () => {},
    }));
    const row = screen.getByText('고립 페널티').parentElement!;
    expect(row).toHaveTextContent(isolationIndex == null || Number.isNaN(isolationIndex)
      // 3.5에서는 감점식 값이 0이므로 감점은 3.5를 넘을 때부터 적용된다.
      ? '기록 없음' : isolationIndex === 3.6 ? '적용고립 지수 3.6' : `미적용고립 지수 ${isolationIndex.toFixed(1)}`);
  });
});

describe('single-match qualified reply evidence', () => {
  it.each([
    ['raw-only', undefined, '측정 불가'],
    ['qualified', evidence(903), '0.90초'],
    ['no reply', evidence(0, 0), '측정 불가'],
    ['observed zero', evidence(0), '0.00초'],
    ['malformed', { ...evidence(903), eligibleCount: 0 }, '측정 불가'],
  ])('%s never uses the raw score latency as a measured reply', (_name, firstReplyEvidence, expected) => {
    render(createElement(MatchPerformancePanel, {
      matchData: { stats: { timeSurvived: 1200, winPlace: 5, deathType: 'alive' }, gameMode: 'squad', totalTeams: 25,
        tradeStats: { reactionLatencyMs: 3 }, duelStats: { firstReplyEvidence },
        benchmark: { score: 80, tier: 'A', breakdown: { combat: 30, tactical: 30, survival: 20 } } } as any,
      isMobile: false, showTierDetails: true, onToggleTierDetails: () => {},
    }));
    expect(screen.getByText('반격 소요 시간').parentElement).toHaveTextContent(expected);
    expect(screen.getAllByRole('progressbar', { name: '전투 점수' })[0]).toHaveAttribute('aria-valuenow', '30');
  });

  const counts = { knocks: 4, credits: 2, assessable: 3, responded: 2, revives: 1, trades: 1, both: 0, resolvedByTeam: 0, impossible: 1, alreadyResolved: 0, noResult: 1, unmeasured: 0 };
  const renderTeam = (calculationVersion: number, tradeStats: Record<string, unknown>, gameMode = 'squad') => {
    const matchData = { ...structuredClone(detailReady), gameMode, calculationVersion } as unknown as MatchSummaryData;
    Object.assign(matchData, { tradeStats: { ...matchData.tradeStats, ...tradeStats } });
    render(createElement(MatchPerformancePanel, { matchData, isMobile: false, showTierDetails: true, onToggleTierDetails: () => {} }));
    return screen.getAllByText('기절 후 대응')[0].parentElement!;
  };

  it('기절 후 대응은 횟수로 보이고 비율 세 줄은 없다', () => {
    expect(renderTeam(8, { knockResponse: counts })).toHaveTextContent('3번 중 2번소생 1회 · 눕힌 적 처치 1회 · 살릴 수 없던 상황 1회 제외');
    expect(screen.queryByText(/소생률|복수 성공률|연막 구출률|이전 기준 점수/)).not.toBeInTheDocument();
  });

  it('이전 계산 경기는 소생 횟수로 추정하지 않고 이전 기준이라고 알린다', () => {
    expect(renderTeam(7, { knockResponse: undefined, teammateKnocks: 3, revCount: 1, tradeKills: 0 })).toHaveTextContent('기록 없음소생 1회 · 눕힌 적 처치 0회');
    expect(screen.getByText('이전 기준 점수')).toBeInTheDocument();
    cleanup();
    // 솔로 배점은 그대로라 표시하지 않는다.
    const solo = { ...structuredClone(detailReady), gameMode: 'solo', calculationVersion: 7 } as unknown as MatchSummaryData;
    render(createElement(MatchPerformancePanel, { matchData: solo, isMobile: false, showTierDetails: true, onToggleTierDetails: () => {} }));
    expect(screen.queryByText('이전 기준 점수')).not.toBeInTheDocument();
  });
});
