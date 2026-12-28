// 최근 요약 토론 카드에 붙이는 경기 장면 근거. 판정 방향과 맞고 기록으로 확실한 장면만 서버가 고른다.
// 모델은 장면을 고르거나 문장을 쓰지 않는다. 맞는 장면이 없으면 카드는 지표만으로 판단한다.
import type { aggregateMatches } from "./matchAggregate";
import { formatMatchClock } from "./matchReportView";
import type { SummaryCard, SummaryTopicId } from "./aiSummaryCards";
import { normalizeName } from "./utils";
import { MAP_NAMES } from "./constants";

export interface SummaryCardScene {
  matchId: string;
  clock: string;
  text: string;
}

type SceneMatch = {
  matchId?: unknown;
  mapName?: unknown;
  gameMode?: unknown;
  stats?: { winPlace?: unknown; name?: unknown };
  initiativeSampleCount?: unknown;
  initiative_rate?: unknown;
  matchReport?: { death?: { timeMs?: unknown; nearestTeammateM?: unknown; teamsInLastMinute?: unknown } };
  timeline?: unknown;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 사용자가 경기 목록에서 찾을 수 있게 최근 몇 번째 판인지, 맵, 순위를 붙인다. 모르는 값은 뺀다. */
function matchLabel(match: SceneMatch, recentOrder?: ReadonlyMap<string, number>): string {
  const rawMap = typeof match.mapName === "string" ? match.mapName.trim() : "";
  const map = rawMap ? MAP_NAMES[rawMap] ?? rawMap : "";
  const rank = finite(match.stats?.winPlace) && match.stats.winPlace > 0 ? `${match.stats.winPlace}등` : "";
  const order = typeof match.matchId === "string" ? recentOrder?.get(match.matchId) : undefined;
  const detail = [map, rank].filter(Boolean).join(", ");
  if (order) return `최근 ${order}번째 판${detail ? `(${detail})` : ""}`;
  return map ? `${map} 경기${rank ? `(${rank})` : ""}` : "한 경기";
}

/** 비교 집단은 경기별 승률의 평균을 쓴다. 합산 승률은 비교에 쓰지 않는다. */
export function duelCase(
  matches: readonly (SceneMatch & { duelStats?: { wins?: unknown; losses?: unknown } })[],
  recentOrder: ReadonlyMap<string, number>,
) {
  const rows = matches.flatMap(match => {
    const { wins, losses } = match.duelStats ?? {};
    if (!finite(wins) || !finite(losses) || !Number.isInteger(wins) || !Number.isInteger(losses)
      || wins < 0 || losses < 0 || wins + losses === 0) return [];
    return [{ match, wins, losses, rate: wins / (wins + losses) }];
  });
  if (rows.length < 2) return;
  rows.sort((a, b) => b.rate - a.rate);
  const best = rows[0], worst = rows[rows.length - 1];
  const wins = rows.reduce((sum, row) => sum + row.wins, 0);
  const total = rows.reduce((sum, row) => sum + row.wins + row.losses, 0);
  const scope = `비교에는 1:1 교전이 있었던 ${rows.length}경기의 승률을 같은 비중으로 반영해요. 교전을 합치면 ${total}전 ${wins}승(${(100 * wins / total).toFixed(1)}%)이에요.`;
  if (best.rate === worst.rate) return { text: scope };
  const label = (row: typeof best) => `${matchLabel(row.match, recentOrder)} ${row.wins}승 ${row.losses}패`;
  const text = `${scope} ${label(best)}, ${label(worst)}.`;
  if (best.rate <= 0.5 || worst.rate >= 0.5) return { text };

  // 같은 맵을 두 번 했거나 맵을 모르면 경기 순서로 구분한다.
  const map = (row: typeof best) => {
    const name = row.match.mapName;
    return typeof name === "string" ? MAP_NAMES[name] ?? (Object.values(MAP_NAMES).includes(name) ? name : "") : "";
  };
  const bestMap = map(best), worstMap = map(worst);
  const differentMaps = bestMap && worstMap && bestMap !== worstMap;
  const place = (row: typeof best) => {
    if (differentMaps) return row === best ? bestMap : worstMap;
    const order = typeof row.match.matchId === "string" && recentOrder.get(row.match.matchId);
    return order ? `최근 ${order}번째 판` : "";
  };
  const good = place(best), bad = place(worst);
  if (!good || !bad || good === bad) return { text };
  const record = best.losses === 0
    ? best.wins === 1 ? "한 번 싸워서 이겼어요." : `${best.wins}번 싸워서 전부 이겼어요.`
    : `${best.wins}승 ${best.losses}패를 기록했어요.`;
  return { text, dialogue: {
    kind: `그래도 ${good}에서는 1:1로 ${record}`,
    spicy: `${good} 얘기만 하면 ${bad}에서 진 건 없던 일이 돼?`,
    counter: `${bad}에서는 ${good}에서 싸울 때와 뭐가 달랐을까요? 첫발을 주고받을 때 숨을 곳이 있었는지 두 판을 비교해 보세요.`,
  } };
}

type Attempt = { order: number; label: string; attempts: number; successes: number };

export function initiativeCase(
  focus: "pressure" | "reaction_latency" | "counter_failure_rate",
  matches: readonly SceneMatch[],
  recentOrder: ReadonlyMap<string, number>,
  stats: Pick<ReturnType<typeof aggregateMatches>, "metricMatchCounts" | "totalInitiativeSuccess" | "totalInitiativeAttempts" | "counterFailureMatches" | "counterObservedMatches">,
): string | undefined {
  if (focus !== "pressure") {
    // 실패율은 교전 수가 아니라 3초 안에 반격 명중이 한 번도 없던 경기의 비율이다.
    const { counterObservedMatches: observed, counterFailureMatches: missed } = stats;
    if (!observed) return;
    if (focus === "counter_failure_rate") {
      if (!missed) return `비교 가능한 ${observed}경기 모두 피격 후 3초 안에 반격을 명중한 기록이 한 번 이상 있습니다.`;
      return `피격 후 반격을 비교할 수 있는 ${observed}경기 중 ${missed}경기에서 3초 안에 반격 명중이 기록되지 않았습니다.`;
    }
    if (!missed) return `비교 가능한 ${observed}경기 모두 피격 후 3초 안에 반격을 한 번 이상 명중해 평균에 포함했습니다.`;
    if (observed > missed) return `피격 기록을 비교할 수 있는 ${observed}경기 중 3초 안에 반격을 명중한 ${observed - missed}경기만 평균에 포함했습니다.`;
    return;
  }

  const rows: Attempt[] = [];
  const { totalInitiativeSuccess: success, totalInitiativeAttempts: total } = stats;
  for (const match of matches) {
    const attempts = match?.initiativeSampleCount;
    const rate = match?.initiative_rate;
    if (!finite(attempts) || !Number.isInteger(attempts) || attempts <= 0 || !finite(rate) || rate < 0 || rate > 100) continue;
    const successes = Math.round(rate / 100 * attempts);
    const order = typeof match.matchId === "string" && recentOrder.get(match.matchId);
    if (order && attempts >= 2) rows.push({ order, attempts, successes, label: matchLabel({ matchId: match.matchId, mapName: match.mapName }, recentOrder) });
  }
  rows.sort((a, b) => b.attempts - a.attempts || a.order - b.order);
  for (const a of rows) {
    const b = rows.find(row => row.attempts === a.attempts && row.order !== a.order && row.successes !== a.successes);
    if (b) return `비교한 ${stats.metricMatchCounts.initiative_rate}경기에서 내가 먼저 맞힌 교전 ${total}번 중 ${success}번이 성공으로 기록됐습니다. ${a.label} ${a.successes}/${a.attempts}회 · ${b.label} ${b.successes}/${b.attempts}회`;
  }
}

export function pickSummaryCardScene(topicId: SummaryTopicId, winner: SummaryCard["winner"], matches: readonly SceneMatch[], recentOrder?: ReadonlyMap<string, number>): SummaryCardScene | null {
  if (topicId !== "survival" || winner !== "spicy") return null;
  let earliest = Infinity;
  let scene: SummaryCardScene | null = null;
  for (const match of matches) {
    if (typeof match?.matchId !== "string" || !match.matchId || !Array.isArray(match.timeline)) continue;
    const timeline = match.timeline;
    const death = timeline.find((event) => event?.type === "DIED" && finite(event.ts));
    if (!death || death.ts < 0 || death.ts >= earliest) continue;
    const player = typeof death.playerName === "string" && death.playerName.trim() ? death.playerName : match.stats?.name;
    if (timeline.some(event => {
      if (!finite(event?.ts) || event.ts <= death.ts) return false;
      if (event.type === "RECALL") return true;
      if (event.type !== "REDEPLOY") return false;
      // isMe에는 복귀를 요청한 사람도 포함된다. 복귀 대상이 불명확하면 장면을 생략한다.
      return typeof player !== "string" || !player.trim() || typeof event.victim !== "string" || !event.victim.trim()
        || normalizeName(player) === normalizeName(event.victim);
    })) continue;
    earliest = death.ts;
    const clock = formatMatchClock(earliest);
    const report = match.matchReport?.death;
    const facts: string[] = [];
    if (report?.timeMs === earliest && typeof match.gameMode === "string" && /^(duo|squad)(-fpp)?$/.test(match.gameMode)) {
      const { nearestTeammateM: distance, teamsInLastMinute: teams } = report;
      if (finite(distance) && distance >= 0) facts.push(`마지막 위치 기록상 가장 가까운 생존 팀원까지 약 ${Math.round(distance)}m`);
      if (finite(teams) && Number.isInteger(teams) && teams > 1) facts.push(`사망 전 60초간 우리 팀과 교전한 상대 ${teams}팀`);
    }
    scene = { matchId: match.matchId, clock, text: `${matchLabel(match, recentOrder)} ${clock}에 사망했습니다.${facts.length ? " " + facts.join(" · ") : ""}` };
  }
  return scene;
}
