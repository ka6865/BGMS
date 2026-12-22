import type { SquadCauseScene } from "./squadCauseScenes";
import { SQUAD_ANALYSIS_MATCH_LIMIT } from "./squadAiContract";
import { pickVariant, squadCloserSeed } from "./squadPunchlines";
import type { RecordedMatch, RecordedSquadSummary } from "./squadRecordedMatches";
import { squadContributions, squadHero, squadSignature, type SquadAward, type SquadReview } from "./squadReview";
import { normalizeName } from "./utils";

export type SquadDamageTrend = { name: string; previous: number; recent: number; basis: "recorded" | "detail" };
// AI 캐시 키(review, recordedSummary)에 넣지 않는 결산 전용 기록이다.
export type SquadRecapFacts = { damageTrend: SquadDamageTrend[]; revivesComplete: boolean };
export type SquadRecapRow = SquadAward & { tone: "good" | "team" | "roast"; hero?: true; trend?: "up" | "down" };
export type SquadRecap = {
  style: "spicy" | "mild";
  members: string[];
  grade: string | null;
  analyzed: number;
  recorded: { days: number; total: number; ranked: number; wins: number } | null;
  rows: SquadRecapRow[];
  quote: string | null;
};

const HALF = SQUAD_ANALYSIS_MATCH_LIMIT / 2;
const MIN_DAMAGE_GAP = 40, MIN_DAMAGE_GAP_RATE = 0.2;
const MIN_RELATION_MATCHES = 5, MIN_RELATION_COUNT = 3;
const MAX_ROWS = 6;
const measured = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/**
 * 같은 조합의 최신 20판을 직전 10판과 최근 10판으로 나눠 경기당 피해량을 비교한다. records는 최신순이다.
 * 본인은 기본 전적, 팀원은 상세 분석 값만 쓴다. 20판 중 하나라도 빠지면 더 오래된 판으로 채우지 않고 만들지 않는다.
 */
export function squadDamageTrend(records: readonly Pick<RecordedMatch, "match_id" | "match_type" | "damage">[], self: string, members: readonly string[],
  details: readonly { matchId: string; team?: readonly { name?: string; damageDealt?: number }[] }[]): SquadDamageTrend[] {
  const latest = records.slice(0, SQUAD_ANALYSIS_MATCH_LIMIT);
  if (latest.length < SQUAD_ANALYSIS_MATCH_LIMIT
    || latest.some(row => !["official", "competitive"].includes(row.match_type?.toLowerCase() ?? ""))) return [];
  const teams = new Map(details.map(({ matchId, team }) => [matchId, team ?? []]));
  return members.flatMap(name => {
    const isSelf = normalizeName(name) === normalizeName(self);
    const values = latest.map(row => isSelf ? row.damage
      : teams.get(row.match_id)?.find(m => normalizeName(m.name ?? "") === normalizeName(name))?.damageDealt);
    if (!values.every(measured)) return [];
    const recent = average(values.slice(0, HALF)), previous = average(values.slice(HALF));
    // 비율은 큰 쪽을 기준으로 재서 이전 평균이 0이어도 나눗셈이 없다.
    const gap = Math.abs(recent - previous);
    return gap >= MIN_DAMAGE_GAP && gap >= Math.max(recent, previous) * MIN_DAMAGE_GAP_RATE
      ? [{ name, previous: Math.round(previous), recent: Math.round(recent), basis: isSelf ? "recorded" as const : "detail" as const }] : [];
  });
}

const PATCH_LINES = {
  up: ["상향 패치 들어갔네. 이 버전 그대로 가자.", "이번 버전은 평이 좋다. 롤백 금지.", "패치 한 번에 딴사람이 됐네.",
    "버그 수정 목록에 네 이름 있었냐?", "이번 시즌 상향 수혜자 찾았다.", "업데이트 용량이 좀 컸나 보네.", "개발자가 네 닉네임 밀어주는 거 아니냐?", "신규 버전 체험단은 상대팀이 했네."],
  down: ["하향 패치 세게 맞았네. 이전 버전 파일 남아 있냐?", "너프는 누가 신청했냐? 다음 패치 기다린다.", "이번 업데이트는 리뷰가 좀 매섭겠다.",
    "점검 시간이 길어지네. 보상은 언제 주냐?", "업데이트하다가 와이파이 끊겼냐?", "이번 버전은 베타라고 해 두자.", "고객센터에 복구 신청부터 넣어라.", "핫픽스 급하다. 다음 판 전에 재부팅하고 와."],
};
const COLLAPSE_LINES = ["퇴근 시간은 칼같이 맞췄네.", "이 팀 합이 제일 잘 맞은 30초다.", "단체 사진 찍기 딱 좋은 자세였네.",
  "로비 가는 버스에 다 같이 탔네.", "한 명이 하품하니까 다 같이 누웠네.", "도미노도 이렇게는 안 넘어간다.", "취침 점호 한번 빠르네.", "단체 관람석은 이쪽입니다 하고 안내받았네."];
const MILD_AWARD_TITLES: readonly [prefix: string, title: string][] = [
  ["소생", "든든한 구조 담당"], ["어시스트", "최고의 도우미"], ["적 기절", "믿음직한 화력"], ["평균 생존", "끝까지 함께한 생존왕"],
];

function heroRow(members: SquadReview["members"], analyzed: number): SquadRecapRow[] {
  const best = squadHero(members);
  return best ? [{ tone: "good", hero: true, title: "오늘의 주인공", name: best.name, stat: `분석 ${analyzed}판 중 한 경기 최다 킬 · ${best.game} ${best.kills}킬` }] : [];
}

function relationRows(links: SquadReview["links"], revivesComplete: boolean, spicy: boolean): SquadRecapRow[] {
  // 공동 1위이거나 한 번 차이면 한 쌍만 골라 부르지 않는다.
  const top = (kind: "revive" | "focus") => {
    const [first, second] = links.filter(link => link.kind === kind).sort((a, b) => b.count - a.count);
    return first && first.count >= MIN_RELATION_COUNT && first.matches >= MIN_RELATION_MATCHES && first.count - (second?.count ?? 0) >= 2 ? first : null;
  };
  const rows: SquadRecapRow[] = [];
  const revive = top("revive");
  if (revive) {
    const { from, to, count, matches } = revive;
    const back = links.find(link => link.kind === "revive" && link.from === to && link.to === from)?.count ?? (revivesComplete ? 0 : null);
    // 돌려줄 기회가 있었는지는 알 수 없다. 두 횟수만 나란히 적는다.
    rows.push(spicy && back !== null && count - back >= MIN_RELATION_COUNT && count >= back * 2
      ? { tone: "team", title: "소생 짝사랑", name: `${from} → ${to}`, stat: `관측 ${matches}판에서 살려 준 횟수 ${count} 대 ${back}. 숫자만 보면 짝사랑이네.` }
      : { tone: "team", title: "전담 의료진", name: `${from} → ${to}`, stat: `관측 ${matches}판에서 소생 ${count}회` });
  }
  const focus = top("focus");
  if (focus) rows.push({ tone: "team", title: "영혼의 듀오", name: `${focus.from} · ${focus.to}`,
    stat: `관측 ${focus.matches}판에서 5초 안에 같은 적을 맞힌 게 ${focus.count}번` });
  return rows;
}

/** 공유용 결산 카드. 근거가 없는 줄은 만들지 않고, 보여 줄 줄이 하나도 없으면 null이다. 착한맛은 놀림과 하락 기록을 뺀다. */
export function buildSquadRecap(data: {
  teamMode?: "duo" | "squad";
  matchCount: number;
  squadGrade?: string | null;
  review?: SquadReview;
  recapFacts?: SquadRecapFacts;
  recordedSummary?: RecordedSquadSummary | null;
  causeScenes?: readonly SquadCauseScene[];
}, options: { style: "spicy" | "mild"; roasts?: readonly SquadAward[]; teamLine?: string; matchesSummary?: Parameters<typeof squadCloserSeed>[0]["matchesSummary"] }): SquadRecap | null {
  const { review, recapFacts, recordedSummary } = data;
  if (!review?.members?.length) return null;
  const spicy = options.style === "spicy";
  const members = review.members.map(m => m.name);
  const seed = squadCloserSeed({ teamMode: data.teamMode, matchesSummary: options.matchesSummary }, members);

  const awards = squadContributions(review).awards.flatMap((award): SquadRecapRow[] => {
    const title = spicy ? award.title : MILD_AWARD_TITLES.find(([prefix]) => award.stat.startsWith(prefix))?.[1];
    return title ? [{ ...award, title, tone: "good" }] : [];
  });
  const patches = (recapFacts?.damageTrend ?? []).filter(item => spicy || item.recent > item.previous)
    .sort((a, b) => Math.abs(b.recent - b.previous) - Math.abs(a.recent - a.previous)).slice(0, 1)
    .map(({ name, previous, recent, basis }): SquadRecapRow => {
      const up = recent > previous;
      const quip = spicy ? pickVariant(PATCH_LINES[up ? "up" : "down"], seed + name)! : "최근 기록이 올라갔습니다.";
      return { tone: up ? "good" : "roast", trend: up ? "up" : "down", title: "인간 패치노트", name,
        stat: `평균 피해량 직전 ${HALF}판 ${previous} → 최근 ${HALF}판 ${recent} (${basis === "recorded" ? "기본 전적" : "상세 분석"} 기준). ${quip}` };
    });
  const scene = spicy ? data.causeScenes?.find(({ type, confidence, metricSnapshot: m }) => type === "team_collapse" && confidence !== "low"
    && m.collapseKnocks !== undefined && m.collapseDeaths !== undefined) : undefined;
  const collapse: SquadRecapRow[] = scene ? [{ tone: "roast", title: "팀 흑역사", name: `${scene.mapDisplayName} ${scene.displayTime}`,
    stat: `30초 안에 전원이 쓰러졌어. ${[[scene.metricSnapshot.collapseDeaths, "사망"], [scene.metricSnapshot.collapseKnocks, "기절"]]
      .filter(([count]) => count).map(([count, label]) => `${label} ${count}명`).join(", ")}. ${pickVariant(COLLAPSE_LINES, seed)}` }] : [];

  const hero = heroRow(review.members, data.matchCount);
  const relations = relationRows(review.links, recapFacts?.revivesComplete === true, spicy);
  // 메신저에서 한 장으로 읽히도록 여섯 줄을 넘기지 않는다. 상 하나까지 넣고 자리가 남을 때만 불명예상을, 그다음 나머지 상을 넣는다.
  let room = MAX_ROWS - hero.length - relations.length - patches.length - collapse.length - Math.min(1, awards.length);
  const roasts = (spicy ? options.roasts ?? [] : []).slice(0, Math.min(1, room)).map((roast): SquadRecapRow => ({ ...roast, tone: "roast" }));
  room -= roasts.length;
  const rows = [...hero, ...awards.slice(0, Math.min(3, 1 + room)), ...relations, ...patches, ...roasts, ...collapse];
  // 기록과 대조를 마친 AI 한줄평을 먼저 쓰고, 없을 때만 준비된 문구를 쓴다.
  const quote = options.teamLine ?? squadSignature(review, options.style, seed);
  if (!rows.length && !quote) return null;
  return {
    style: options.style, members, grade: data.squadGrade ?? null, analyzed: data.matchCount,
    recorded: recordedSummary ? { days: recordedSummary.windowDays, total: recordedSummary.total,
      ranked: recordedSummary.matches.filter(match => match.winPlace > 0).length, wins: recordedSummary.wins } : null,
    rows, quote,
  };
}
