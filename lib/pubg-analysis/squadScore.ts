import type { MatchReport } from "./matchReport";
import { SQUAD_AI_MIN_MATCH_COUNT } from "./squadAiContract";
import { normalizeName } from "./utils";

// 최근 팀 성적 = 교전 손익 50 + 순위 50. 실력 측정이 아니라 최근 경기 결과의 요약이다.
// 다른 팀과의 순위가 아니라 고정 기준값으로 환산하므로 같은 결과는 언제나 같은 점수다.
// 기준값은 2026-12-24 예행 계산(최근 16일, 3경기 이상 함께한 318팀)으로 정했다: docs/superpowers/specs/2026-12-24-knock-response-design.md
export type SquadScoreKey = "fightBalance" | "placement";
export const SQUAD_SCORE_AXES: ReadonlyArray<{ key: SquadScoreKey; label: string }> = [
  { key: "fightBalance", label: "교전 손익" },
  { key: "placement", label: "순위" },
];

export type SquadGrade = "S" | "A" | "B" | "C" | "D";
export const SQUAD_GRADE_CUTS: ReadonlyArray<readonly [SquadGrade, number]> = [["S", 78], ["A", 66], ["B", 50], ["C", 38], ["D", 0]];
/** 이 경기 수까지는 등급이 크게 흔들려 "임시"로 표시한다. */
export const SQUAD_PROVISIONAL_MAX_MATCHES = 5;

// 손익 35%가 0점, 70%가 100점이다. 경기마다 양쪽에 기절 1회를 더해, 한 명만 눕히고 숨은 팀이 만점을 받지 않게 한다.
const FIGHT_SHARE_ZERO = 0.35;
const FIGHT_SHARE_FULL = 0.7;
// 16팀 경기로 환산한 등수별 점수. 사이는 직선으로 잇는다.
const PLACE_BASE_TEAMS = 16;
const PLACE_POINTS: ReadonlyArray<readonly [number, number]> = [[1, 100], [2.5, 80], [4.5, 60], [8, 35], [13, 15], [16, 0]];
// 경기가 적을수록 보통 팀 점수 쪽으로 당긴다. 평균 점수의 경기 2판을 더한 것과 같다.
const PRIOR_SCORE = 56;
const PRIOR_MATCHES = 2;

export type SquadScoreMatch = {
  winPlace?: unknown;
  totalTeams?: unknown;
  matchReport?: Pick<MatchReport, "fights" | "bots"> & Pick<Partial<MatchReport>, "fightTotals"> | null;
};

/** 한쪽이 먼저 쓰러진 교전 수와, 그중 우리가 더 많이 눕힌 교전 수. */
export type SquadFirstDowns = { us: number; usAhead: number; them: number; themAhead: number };

export type SquadPerformance = {
  matchCount: number;
  grade: SquadGrade;
  score: number;
  provisional: boolean;
  /** 사람을 상대로 눕힌 수와 우리 팀이 누운 수. */
  enemyDowns: number;
  teamDowns: number;
  avgPlace: number;
  /** 평균 순위를 전체 팀 수로 나눈 값(1이면 꼴찌). */
  avgPlaceRatio: number;
  wins: number;
  /** 누가 먼저 쓰러졌는지 기록한 경기(리포트 버전 5)가 없으면 null. */
  firstDowns: (SquadFirstDowns & { matchCount: number }) | null;
};
export type SquadScores = Record<SquadScoreKey, number | null>;

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

export function squadPlacePoints(place: number, totalTeams: number): number {
  const scaled = place === 1 ? 1 : Math.max(1, (place * PLACE_BASE_TEAMS) / totalTeams);
  const next = PLACE_POINTS.findIndex(([at]) => scaled <= at);
  if (next === 0) return 100;
  if (next < 0) return 0;
  const [fromPlace, fromPoints] = PLACE_POINTS[next - 1];
  const [toPlace, toPoints] = PLACE_POINTS[next];
  return fromPoints + ((scaled - fromPlace) / (toPlace - fromPlace)) * (toPoints - fromPoints);
}

export function squadGradeOf(score: number): SquadGrade {
  return SQUAD_GRADE_CUTS.find(([, cut]) => score >= cut)![0];
}

/** 봇만 상대한 교전을 뺀 기절 수와 선기절 기록. 교전 기록이 없으면 null. */
function fightRecord(report: SquadScoreMatch["matchReport"]) {
  if (!report || !Array.isArray(report.fights) || !Array.isArray(report.bots)) return null;
  const bots = new Set(report.bots.map(normalizeName));
  const fights = report.fights.filter((fight) => !(fight.opponents.length > 0 && fight.opponents.every((name) => bots.has(normalizeName(name)))));
  if (!fights.every((fight) => count(fight.enemyDowns) && count(fight.teamDowns))) return null;
  const totals = report.fightTotals ?? fights.reduce(
    (sum, fight) => ({ enemyDowns: sum.enemyDowns + fight.enemyDowns, teamDowns: sum.teamDowns + fight.teamDowns }),
    { enemyDowns: 0, teamDowns: 0 },
  );
  const firstDowns: SquadFirstDowns | null = report.fightTotals ? { us: 0, usAhead: 0, them: 0, themAhead: 0 } : null;
  if (firstDowns) for (const fight of fights) {
    const downs = (fight.downs ?? []).filter((down) => !down.isBot);
    if (!downs.length) continue;
    const side = downs[0].side;
    firstDowns[side] += 1;
    if (downs.filter((down) => down.side === "them").length * 2 > downs.length) firstDowns[side === "us" ? "usAhead" : "themAhead"] += 1;
  }
  return { ...totals, firstDowns };
}

/** 교전 기록과 순위가 모두 있는 경기만 쓴다. 최소 경기 수에 못 미치면 등급을 내지 않는다. */
export function computeSquadPerformance(matches: readonly SquadScoreMatch[]): { performance: SquadPerformance | null; scores: SquadScores } {
  const rows = matches.flatMap(({ winPlace, totalTeams, matchReport }) => {
    const fights = fightRecord(matchReport);
    return fights && count(winPlace) && winPlace >= 1 && count(totalTeams) && totalTeams >= 2 && winPlace <= totalTeams
      ? [{ ...fights, winPlace, totalTeams }] : [];
  });
  const matchCount = rows.length;
  if (matchCount < SQUAD_AI_MIN_MATCH_COUNT) return { performance: null, scores: { fightBalance: null, placement: null } };

  const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const enemyDowns = sum((row) => row.enemyDowns);
  const teamDowns = sum((row) => row.teamDowns);
  const share = (enemyDowns + matchCount) / (enemyDowns + teamDowns + 2 * matchCount);
  const fightBalance = clamp01((share - FIGHT_SHARE_ZERO) / (FIGHT_SHARE_FULL - FIGHT_SHARE_ZERO)) * 100;
  const placement = sum((row) => squadPlacePoints(row.winPlace, row.totalTeams)) / matchCount;
  const raw = (fightBalance + placement) / 2;
  const score = Math.round((raw * matchCount + PRIOR_SCORE * PRIOR_MATCHES) / (matchCount + PRIOR_MATCHES));

  const ordered = rows.flatMap((row) => (row.firstDowns ? [row.firstDowns] : []));
  const first = (key: keyof SquadFirstDowns) => ordered.reduce((total, row) => total + row[key], 0);
  return {
    performance: {
      matchCount, grade: squadGradeOf(score), score, provisional: matchCount <= SQUAD_PROVISIONAL_MAX_MATCHES,
      enemyDowns, teamDowns,
      avgPlace: Math.round((sum((row) => row.winPlace) / matchCount) * 10) / 10,
      avgPlaceRatio: sum((row) => row.winPlace / row.totalTeams) / matchCount,
      wins: rows.filter((row) => row.winPlace === 1).length,
      firstDowns: ordered.length
        ? { matchCount: ordered.length, us: first("us"), usAhead: first("usAhead"), them: first("them"), themAhead: first("themAhead") } : null,
    },
    scores: { fightBalance: Math.round(fightBalance), placement: Math.round(placement) },
  };
}
