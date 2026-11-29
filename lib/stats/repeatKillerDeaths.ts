import type { MatchSummaryData } from "@/lib/pubg-analysis/matchSummary";

/**
 * 목록 안에서 같은 사람(봇 제외)에게 죽은 경기마다 몇 번째 사망인지 돌려준다. 2번째부터만 담는다.
 * shortcut: 현재 불러온 경기 목록 안에서만 센다. 기간 전체 집계가 필요하면 만난 상대 기록으로 옮긴다.
 */
export function buildRepeatKillerOrdinals(matches: readonly MatchSummaryData[]): Map<string, number> {
  const deaths = matches
    .flatMap((match) => {
      const killer = match.death?.killer?.trim().toLowerCase();
      return killer && !match.death?.killerIsBot ? [{ matchId: match.matchId, killer, at: Date.parse(match.createdAt) || 0 }] : [];
    })
    .sort((a, b) => a.at - b.at);
  const seen = new Map<string, number>();
  const ordinals = new Map<string, number>();
  for (const { matchId, killer } of deaths) {
    const count = (seen.get(killer) ?? 0) + 1;
    seen.set(killer, count);
    if (count >= 2) ordinals.set(matchId, count);
  }
  return ordinals;
}
