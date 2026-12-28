import { TEAMMATE_FAR_DISTANCE_M } from "./deathContext";
import type { SquadAward, SquadReview } from "./squadReview";
import { pickVariant } from "./squadPunchlines";
import { timelineKnocks } from "./knockResponse";

// 스쿼드 팀원 개인 기록. 저장된 상세 분석 결과에서 개인 단위로 셀 수 있는 값만 모은다. 순수 함수만 둔다.
// 선제 타격과 기절·사망 시점 팀원 거리는 각자 자기 시점에서만 측정된다. 그 팀원 이름으로 저장된 분석이 있는 경기만 센다.

export interface SquadMemberRecords {
  // 생존 시간이 기록된 팀원 중 생존 시간이 가장 짧았던 경기 수와 비교 가능했던 경기 수. 사망 순서가 아니다(리콜·복귀가 있을 수 있다). 측정할 수 없으면 null.
  firstDeaths: { count: number; matches: number } | null;
  // 본인 시점 분석이 있는 경기의 선제 타격 성공·시도와 경기 수.
  initiative: { successes: number; attempts: number; matches: number } | null;
  // 본인이 쓰러지거나 사망한 순간 가장 가까운 생존 팀원이 멀리 있던 경기 수와 측정된 경기 수.
  farFromTeam: { count: number; measured: number } | null;
  // 5분 이상 생존한 경기의 경기당 피해량과 같은 모드 비교 평균. 비교 평균이 없거나 해당 경기가 없으면 null.
  damage?: { avg: number; matches: number; baseline: number } | null;
  // 같은 팀원을 눕힌 횟수와 확인한 경기 수. 한 번도 없으면 넣지 않는다.
  friendlyKnocks?: { count: number; matches: number };
}

/** 한 사람의 시점에서만 측정되는 값. */
export interface SquadPersonalRecord {
  initiative_rate?: unknown;
  initiativeSampleCount?: unknown;
  deathContext?: unknown;
}

export interface SquadRecordMatch extends SquadPersonalRecord {
  team?: ReadonlyArray<{ name?: unknown; timeSurvived?: unknown; damageDealt?: unknown }> | null;
  timeline?: unknown;
  // 팀원 본인이 저장한 측정값(정규화한 이름 → 값). 위의 개인 값은 검색한 본인의 것이다.
  mates?: ReadonlyMap<string, SquadPersonalRecord>;
}

// 개인 못한 점 후보의 고정 기준이다. 다른 사람의 성적과 상관없이 같은 기록은 같은 판정을 받는다.
// 선제 타격은 성공이 시도의 절반에 못 미칠 때, 첫 사망은 비교한 경기의 40% 이상이면서 3경기 이상일 때만 후보가 된다.
export const SQUAD_INITIATIVE_MIN_ATTEMPTS = 6;
// 팀원마다 분석된 경기 수가 다르므로 한두 경기만으로 지적하지 않는다.
export const SQUAD_INITIATIVE_MIN_MATCHES = 3;
export const SQUAD_INITIATIVE_FAULT_RATE = 0.5;
export const SQUAD_FIRST_DEATH_MIN_COUNT = 3;
export const SQUAD_FIRST_DEATH_MIN_RATE = 0.4;
// 기절·사망 시점에 가장 가까운 생존 팀원이 TEAMMATE_FAR_DISTANCE_M 이상 떨어진 경기가 측정된 경기의 절반 이상이고 3경기 이상일 때 후보가 된다.
export const SQUAD_FAR_MIN_MEASURED = 3;
export const SQUAD_FAR_MIN_RATE = 0.5;
// 경기당 피해량은 비교 모집단(global_benchmarks)과 같이 5분 이상 생존한 경기만 센다. 일찍 죽은 경기는 피해량이 낮을 수밖에 없다.
// 그런 경기가 5경기 이상이고 평균이 같은 모드 비교 평균의 절반 미만일 때만 후보가 된다. 팀 비중이 아니라 절대 피해량으로 본다.
export const SQUAD_DAMAGE_MIN_SURVIVAL_SEC = 300;
export const SQUAD_LOW_DAMAGE_MIN_MATCHES = 5;
export const SQUAD_LOW_DAMAGE_RATIO = 0.5;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

type DeathContextSampleLike = { nearestAliveTeammateM?: unknown; aliveTeammateCount?: unknown };

/**
 * 한 경기의 기절·사망 시점 거리. 소생 가능성이 있는 기절 시점을 우선하고, 쓸 수 있는 값이 없으면 사망 시점을 쓴다.
 * 생존 팀원이 없었거나 위치 샘플이 오래돼 거리를 못 만든 경기는 측정되지 않은 경기이며 null이다.
 */
function measuredNearestM(deathContext: unknown): number | null {
  if (!deathContext || typeof deathContext !== "object") return null;
  const { atKnock, atDeath } = deathContext as { atKnock?: DeathContextSampleLike | null; atDeath?: DeathContextSampleLike | null };
  for (const sample of [atKnock, atDeath]) {
    const distance = sample?.nearestAliveTeammateM;
    const alive = sample?.aliveTeammateCount;
    if (finite(distance) && distance >= 0 && finite(alive) && alive >= 1) return distance;
  }
  return null;
}

/** 한 경기에서 생존 시간이 가장 짧은 팀원의 키. 최단이 동률이면 null이고, 생존 시간이 있는 팀원이 2명 미만이면 undefined다. */
function firstDeathKey(
  team: ReadonlyArray<{ name?: unknown; timeSurvived?: unknown }>,
  memberKeys: ReadonlySet<string>,
  keyOf: (name: string) => string,
): string | null | undefined {
  const measured = team.flatMap(entry => {
    const key = typeof entry?.name === "string" ? keyOf(entry.name) : "";
    return memberKeys.has(key) && finite(entry.timeSurvived) && entry.timeSurvived > 0
      ? [{ key, time: entry.timeSurvived }]
      : [];
  });
  if (measured.length < 2) return undefined;
  const sorted = [...measured].sort((a, b) => a.time - b.time);
  // 최단 생존 시간이 같으면 한 사람을 고르지 않는다.
  if (sorted[0].time === sorted[1].time) return null;
  return sorted[0].key;
}

export function buildSquadMemberRecords(input: {
  matches: ReadonlyArray<SquadRecordMatch>;
  memberKeys: ReadonlyArray<string>;
  selfKey: string;
  keyOf: (name: string) => string;
  // 같은 모드 경기당 피해량 비교 평균(teamBenchmark의 squadDamageBaseline). 없으면 피해량 기록을 만들지 않는다.
  damageBaseline?: number | null;
}): Map<string, SquadMemberRecords> {
  const memberKeys = new Set(input.memberKeys);
  const firstDeathCounts = new Map<string, number>(input.memberKeys.map(key => [key, 0]));
  const survivedDamage = new Map<string, { total: number; matches: number }>();
  const friendlyKnocks = new Map<string, number>();
  let timelineMatches = 0;
  let comparedMatches = 0;
  const initiatives = new Map<string, { successes: number; attempts: number; matches: number }>();
  const fars = new Map<string, { count: number; measured: number }>();

  for (const match of input.matches) {
    const team = Array.isArray(match.team) ? match.team : [];
    const first = firstDeathKey(team, memberKeys, input.keyOf);
    for (const entry of team) {
      const key = typeof entry?.name === "string" ? input.keyOf(entry.name) : "";
      if (!memberKeys.has(key) || !finite(entry.damageDealt) || entry.damageDealt < 0
        || !finite(entry.timeSurvived) || entry.timeSurvived < SQUAD_DAMAGE_MIN_SURVIVAL_SEC) continue;
      const current = survivedDamage.get(key) ?? { total: 0, matches: 0 };
      survivedDamage.set(key, { total: current.total + entry.damageDealt, matches: current.matches + 1 });
    }
    if (first !== undefined) {
      comparedMatches += 1;
      if (first !== null) firstDeathCounts.set(first, (firstDeathCounts.get(first) ?? 0) + 1);
    }

    if (Array.isArray(match.timeline)) {
      timelineMatches += 1;
      for (const knock of timelineKnocks(match.timeline)) {
        const by = input.keyOf(knock.attacker);
        if (memberKeys.has(by) && memberKeys.has(input.keyOf(knock.victim))) friendlyKnocks.set(by, (friendlyKnocks.get(by) ?? 0) + 1);
      }
    }

    for (const [key, personal] of [[input.selfKey, match] as const, ...(match.mates ?? [])]) {
      const nearestM = measuredNearestM(personal.deathContext);
      if (nearestM !== null) {
        const far = fars.get(key) ?? { count: 0, measured: 0 };
        fars.set(key, { count: far.count + (nearestM >= TEAMMATE_FAR_DISTANCE_M ? 1 : 0), measured: far.measured + 1 });
      }

      const attempts = personal.initiativeSampleCount;
      const rate = personal.initiative_rate;
      // 성공률이 없는 경기를 실패로 세지 않는다. 분자와 분모를 같은 경기 집합에서 센다.
      if (finite(attempts) && attempts > 0 && finite(rate) && rate >= 0 && rate <= 100) {
        const initiative = initiatives.get(key) ?? { successes: 0, attempts: 0, matches: 0 };
        initiatives.set(key, {
          successes: initiative.successes + Math.round((rate / 100) * attempts),
          attempts: initiative.attempts + attempts,
          matches: initiative.matches + 1,
        });
      }
    }
  }

  const baseline = finite(input.damageBaseline) && input.damageBaseline > 0 ? input.damageBaseline : null;
  return new Map(input.memberKeys.map(key => {
    const damage = survivedDamage.get(key);
    return [key, {
      firstDeaths: comparedMatches > 0 ? { count: firstDeathCounts.get(key) ?? 0, matches: comparedMatches } : null,
      initiative: initiatives.get(key) ?? null,
      farFromTeam: fars.get(key) ?? null,
      damage: baseline !== null && damage ? { avg: Math.round(damage.total / damage.matches), matches: damage.matches, baseline } : null,
      ...(friendlyKnocks.has(key) ? { friendlyKnocks: { count: friendlyKnocks.get(key)!, matches: timelineMatches } } : {}),
    }];
  }));
}

/** 5분 이상 생존한 경기의 경기당 피해량이 같은 모드 평균의 절반 미만인지. 못한 점 후보와 칭찬 평가어가 같은 기준을 쓴다. */
export function hasLowSurvivedDamage(records: SquadMemberRecords | null | undefined): boolean {
  const damage = records?.damage;
  return !!damage && damage.matches >= SQUAD_LOW_DAMAGE_MIN_MATCHES && damage.avg < damage.baseline * SQUAD_LOW_DAMAGE_RATIO;
}

/** 팀원을 눕힌 기록이 있으면 붙이는 피아식별 농담. 일부러 했는지는 알 수 없어 횟수만 말한다. */
export function friendlyFireLine(records: SquadMemberRecords | null | undefined, spicy: boolean, seed: string): string {
  const friendly = records?.friendlyKnocks;
  if (!friendly) return "";
  const fact = `관측 ${friendly.matches}판에서 우리 팀원을 눕힌 게 ${friendly.count}번`;
  return spicy
    ? `${fact}. ${pickVariant([
      "피아식별부터 하자. 머리 위에 닉네임 뜨면 우리 편이야.",
      "적보다 네 총구가 더 무섭겠다. 쏘기 전에 닉네임부터 읽어.",
      "상대 팀이 고맙다고 인사 오겠다. 피아식별 좀 하자.",
    ], seed)}`
    : `${fact}입니다. ${pickVariant([
      "쏘기 전에 우리 편인지 한 번만 더 확인해 주세요. 팀원도 많이 놀랐을 거예요.",
      "머리 위에 닉네임이 보이면 우리 편이에요. 다음 판에는 피아식별부터 챙겨 보세요.",
    ], seed)}`;
}

export type SquadFaultTone = "mild" | "spicy";
type FaultKind = "far" | "firstDeath" | "lowDamage" | "initiative";
type FaultItem = { kind: FaultKind; text: string };

// 문장은 서버가 말투별로 쓴다. 모델은 지시해도 말투를 못 내거나 없는 기준을 만들어 넣는다.
// 매운맛은 기준에 못 미친 기록을 세게 판정하고 비꼰다. 수위는 올려도 근거는 측정된 기록과 고정 기준 안에 둔다("성공보다 실패가 더 많았다"는 기준이 보장하는 말이다). 실력·의도·원인은 말하지 않는다.
// 같은 재료를 받은 팀원끼리, 또 리포트마다 같은 문장이 반복되지 않게 매운맛 꼬리 문장은 팀원 이름을 시드로 고른다.
const FIRST_DEATH_SPICY_TAILS = [
  "생존 시간 최단 부문은 합격점 못 줘. 이 부문 1위는 트로피가 아니야.",
  "생존 시간 최단 부문은 합격점 못 줘. 짧은 순으로 줄 세우면 네 이름이 제일 자주 맨 앞이네.",
  "생존 시간 최단 부문은 합격점 못 줘. 이 기록 단골 자리는 다음 판에 반납하자.",
] as const;
const LOW_DAMAGE_SPICY_TAILS = [
  "5분 넘게 살아 있었는데 남긴 피해량은 이 정도였네.",
  "오래 살아남은 판에서도 피해량 기록은 한참 모자랐어.",
  "생존 시간은 챙겼는데 피해량 기록은 빈손에 가까웠네.",
] as const;

const FAULT_TEXT: Record<FaultKind, Record<SquadFaultTone, (a: number, b: number, seed: string, c?: number) => string>> = {
  far: {
    mild: (measured, count) => `기절·사망 순간 가장 가까운 생존 팀원이 ${TEAMMATE_FAR_DISTANCE_M}m 밖에 있던 경기는 측정된 ${measured}경기 중 ${count}경기입니다.`,
    spicy: (measured, count) => `기절·사망 순간 가장 가까운 생존 팀원이 ${TEAMMATE_FAR_DISTANCE_M}m 밖에 있던 경기가 측정된 ${measured}경기 중 ${count}경기, 아군이랑 거리 유지는 낙제야. 같은 판에 아군이 있었는데 기록은 개인전이었네.`,
  },
  firstDeath: {
    mild: (matches, count) => `생존 시간이 기록된 팀원 중 생존 시간이 가장 짧았던 경기는 비교한 ${matches}경기 중 ${count}경기입니다.`,
    spicy: (matches, count, seed) => `생존 시간이 기록된 팀원 중 생존 시간이 가장 짧았던 경기가 비교한 ${matches}경기 중 ${count}경기로 팀 최다, ${pickVariant(FIRST_DEATH_SPICY_TAILS, seed)}`,
  },
  lowDamage: {
    mild: (matches, avg, _seed, baseline) => `5분 이상 생존한 ${matches}경기의 경기당 피해량은 ${avg}, 같은 모드 평균은 ${baseline}입니다.`,
    spicy: (matches, avg, seed, baseline) => `5분 이상 생존한 ${matches}경기의 경기당 피해량이 ${avg}, 같은 모드 평균 ${baseline}의 절반도 안 돼. ${pickVariant(LOW_DAMAGE_SPICY_TAILS, seed)}`,
  },
  initiative: {
    mild: (attempts, successes, _seed, matches) => `선제 타격은 ${matches}경기에서 ${attempts}회 시도해 ${successes}회 성공했습니다.`,
    spicy: (attempts, successes, _seed, matches) => `선제 타격 ${matches}경기에서 ${attempts}회 시도에 ${successes}회 성공, 성공률이 절반도 안 돼서 합격점은 못 줘. 예고편은 잘 뽑았는데 본편 어디 갔어?`,
  },
};

// 조언은 후보 종류마다 조건부 확인 문장이다. 기준을 새로 만들거나 원인을 말하지 않는다.
// 매운맛은 경기 구성과 이름으로 고르고 착한맛은 기존 이름 기준을 유지한다.
const ADVICE: Record<FaultKind, Record<SquadFaultTone, readonly string[]>> = {
  far: {
    mild: ["다음 교전 전에 가장 가까운 아군의 위치를 확인해 보세요.", "다음 이동 전에 아군과의 거리를 한 번 확인해 보세요."],
    spicy: [
      "다음 교전 전에 제일 가까운 아군 위치부터 확인해.", "다음 이동 전엔 아군이랑 거리부터 한 번 봐.",
      "차 타기 전에 미니맵 한 번 봐. 친구들이랑 스쿼드 하러 왔지, 각자 솔로 돌리러 왔냐?",
      "다음 능선 넘기 전엔 뒤 한번 돌아봐. 단체 사진 찍는데 너만 다음 동네에 있으면 곤란해.",
    ],
  },
  firstDeath: {
    mild: ["다음 교전에서는 아군이 함께 사격할 수 있는지 확인한 뒤 들어가 보세요.", "다음 교전 전에 아군이 바로 지원할 수 있는 거리인지 확인해 보세요."],
    spicy: [
      "다음 교전에선 아군이 같이 쏠 수 있는지부터 확인하고 들어가.", "다음 교전 전엔 아군이 바로 받쳐 줄 거리인지부터 봐.",
      "다음 판 첫 교전은 둘이서 열자. 문은 네가 열어도 총은 같이 쏘는 거야.",
      "다음엔 문 열기 전에 팀원한테 준비됐냐고 물어봐. 초인종 누르자마자 혼자 들어가진 말고.",
    ],
  },
  lowDamage: {
    mild: ["다음 교전에서는 아군이 사격을 시작할 때 같은 적을 맞힐 수 있는 자리인지 확인해 보세요.", "다음 교전에서는 아군이 노리는 적이 보이는 자리인지 확인해 보세요."],
    spicy: [
      "다음 교전에선 아군이 쏘기 시작할 때 같은 적을 맞힐 수 있는 자리인지부터 확인해.", "다음 교전에선 아군이 노리는 적이 보이는 자리인지부터 봐.",
      "다음엔 팀원이 찍은 적부터 같이 쏴 봐. 넷이서 한 명 잡는다고 반칙은 아니잖아.",
      "다음엔 아군이 쏘는 적 옆구리가 보이는 엄폐물을 잡아 봐. 앞줄 만석이면 옆자리도 있어.",
    ],
  },
  initiative: {
    mild: ["먼저 사격할 수 있는 각도와 상대 위치를 확인해 보세요.", "교전 전에 먼저 쏠 수 있는 자리인지 확인해 보세요."],
    spicy: [
      "다음엔 첫발 맞히면 바로 적 위치를 불러 줘. 후속타는 같이 넣어야 제맛이지.",
      "다음엔 첫발 맞히고 탄창부터 확인해. 하이라이트 중간에 장전 광고 들어가면 아깝잖아.",
      "상대가 숨으면 무작정 따라가지 말고 나올 길에 조준해 둬. 기껏 먼저 맞혀 놓고 문 열다가 누우면 억울하잖아.",
    ],
  },
};
// 한 사람에게 지적이 몰리면 읽기 어렵다(운영 사례: 첫 사망·피해량·선제 타격 4문장). 우선순위가 높은 두 가지만 쓴다.
const MAX_FAULTS_PER_MEMBER = 2;

type FaultMember = { name: string; records?: SquadMemberRecords | null };

function faultItems(members: ReadonlyArray<FaultMember>, tone: SquadFaultTone): Map<string, FaultItem[]> {
  const result = new Map<string, FaultItem[]>(members.map(member => [member.name, []]));
  const add = (name: string, kind: FaultKind, a: number, b: number, c?: number) =>
    result.get(name)?.push({ kind, text: FAULT_TEXT[kind][tone](a, b, name, c) });

  // 사건 시점 거리가 가장 구체적이라 먼저 둔다. 조언은 맨 앞 후보로 쓴다.
  for (const member of members) {
    const far = member.records?.farFromTeam;
    if (far && far.measured >= SQUAD_FAR_MIN_MEASURED && far.count / far.measured >= SQUAD_FAR_MIN_RATE) {
      add(member.name, "far", far.measured, far.count);
    }
  }

  const firstDeathLeaders = members.flatMap(member => member.records?.firstDeaths ? [{ name: member.name, ...member.records.firstDeaths }] : []);
  const maxCount = Math.max(0, ...firstDeathLeaders.map(entry => entry.count));
  const leaders = firstDeathLeaders.filter(entry => entry.count === maxCount);
  if (leaders.length === 1) {
    const [leader] = leaders;
    if (leader.count >= SQUAD_FIRST_DEATH_MIN_COUNT && leader.count / leader.matches >= SQUAD_FIRST_DEATH_MIN_RATE) {
      add(leader.name, "firstDeath", leader.matches, leader.count);
    }
  }

  for (const member of members) {
    const damage = member.records?.damage;
    if (damage && hasLowSurvivedDamage(member.records)) {
      add(member.name, "lowDamage", damage.matches, damage.avg, damage.baseline);
    }
  }

  for (const member of members) {
    const initiative = member.records?.initiative;
    if (initiative && initiative.matches >= SQUAD_INITIATIVE_MIN_MATCHES && initiative.attempts >= SQUAD_INITIATIVE_MIN_ATTEMPTS
      && initiative.successes / initiative.attempts < SQUAD_INITIATIVE_FAULT_RATE) {
      add(member.name, "initiative", initiative.attempts, initiative.successes, initiative.matches);
    }
  }
  return result;
}

/** 못한 점 후보 문장. 서버가 기준과 말투를 정한다. */
export function squadFaultCandidates(members: ReadonlyArray<FaultMember>, tone: SquadFaultTone = "mild"): Map<string, string[]> {
  return new Map([...faultItems(members, tone)].map(([name, items]) => [name, items.map(item => item.text)]));
}

type MemberFeedback = { fault: string; advice: string; roast?: SquadAward };

// 판정 기준은 faultItems와 공유한다. 서로 다른 분모의 기록을 한 경기의 원인과 결과로 엮지 않는다.
function spicyFeedback(member: FaultMember, items: FaultItem[], seed: string, life?: SquadReview["members"][number]): MemberFeedback {
  const { name, records } = member;
  const { farFromTeam: far, firstDeaths: shortest, damage, initiative } = records ?? {};
  const candidates: { stat: string; title: string; strong: boolean; jab: string; advice: string; topic: "거리" | "생존" | "화력" | "선타" }[] = [];
  const has = (kind: FaultKind) => items.some(item => item.kind === kind);
  const tip = (kind: FaultKind) => pickVariant(ADVICE[kind].spicy, seed + name)!;
  if (far && has("far")) candidates.push({
    stat: `기절·사망 때 가장 가까운 아군이 ${TEAMMATE_FAR_DISTANCE_M}m 이상 떨어진 게 ${far.measured}판 중 ${far.count}판`,
    topic: "거리", title: "전국 일주상", strong: far.measured >= 5 && far.count / far.measured >= 0.6,
    jab: "너희 서로 만나면 반갑겠다. 같은 팀인데.", advice: tip("far"),
  });
  const repeat = life?.repeats;
  if (repeat && life && life.played >= 5 && repeat.short >= 3 && repeat.short / life.played >= 0.4) {
    candidates.push({ stat: `${life.played}판 중 ${repeat.short}판은 생존 3분 미만`,
      topic: "생존", title: "낙하산 전문가", strong: repeat.short >= 4 && repeat.short / life.played >= 0.6,
      jab: "비행기에서 내리는 건 이제 충분히 연습했지?",
      advice: "다음엔 착륙 전에 옆집에 누가 내리는지 보고, 총부터 챙겨서 팀원이랑 붙자." });
  } else if (shortest && has("firstDeath")) {
    candidates.push({ stat: `${shortest.matches}판 중 ${shortest.count}판은 생존 시간이 팀에서 제일 짧았어`,
      topic: "생존", title: "최단 생존 챔피언", strong: shortest.matches >= 5 && shortest.count / shortest.matches >= 0.6,
      jab: "이 부문 1위는 다음 판에 좀 양보하자.", advice: tip("firstDeath") });
  }
  if (repeat && repeat.measured >= 5 && repeat.empty >= 3 && repeat.empty / repeat.measured >= 0.4) {
    candidates.push({ stat: `${repeat.measured}판 중 ${repeat.empty}판은 0킬 0딜`,
      topic: "화력", title: "총기 상태 S급", strong: repeat.empty >= 4 && repeat.empty / repeat.measured >= 0.6,
      jab: "총 주웠으면 한 번쯤 적한테 맞혀 보자. 다음 판에 못 가져가잖아.",
      advice: "아군이 적을 찍으면 그쪽부터 조준해. 다음 판 첫 목표는 킬보다 한 발 맞히기야." });
  } else if (damage && has("lowDamage")) {
    const long = repeat && repeat.longCount >= 5 && repeat.longDamage / repeat.longCount < damage.baseline / 3;
    candidates.push({ stat: long
      ? `10분 이상 버틴 ${repeat.longCount}판에서 평균 딜 ${Math.round(repeat.longDamage / repeat.longCount)}`
      : `5분 이상 버틴 ${damage.matches}판에서 평균 딜 ${damage.avg} (같은 모드 평균 ${damage.baseline})`,
      topic: "화력", title: "자연인상", strong: !!long, jab: "그렇게 오래 살아서 누구한테 쏘려고 했냐?", advice: tip("lowDamage") });
  }
  if (initiative && has("initiative")) candidates.push({
    stat: `${initiative.matches}판에서 먼저 맞힌 ${initiative.attempts}번 중 선제 타격 성공은 ${initiative.successes}번`,
    topic: "선타", title: "선빵 후근심상", strong: initiative.matches >= 3 && initiative.attempts >= 10 && initiative.successes / initiative.attempts <= 0.25,
    jab: "시작은 네가 다 해 놓고 하이라이트는 누가 찍냐?", advice: tip("initiative"),
  });
  const [main, extra] = candidates.sort((a, b) => Number(b.strong) - Number(a.strong));
  if (!main) return { fault: "", advice: "" };
  const roast = main.strong ? { name, title: main.title, stat: main.stat } : undefined;
  // 두 지표가 동시에 걸려도 같은 판에서 발생했다고 가정하지 않는다.
  let tail = main.strong ? main.jab : "";
  let advice = main.advice;
  if (extra) {
    const topics = [main.topic, extra.topic];
    if (topics.includes("거리") && topics.includes("생존")) {
      tail = main.strong ? "같은 팀 맞지? 다음 판엔 미니맵 말고 화면에서 팀원 좀 보자." : "다음 판엔 팀원이 보이는 거리부터 챙기자.";
      advice = "능선 넘기 전에 뒤를 봐. 팀원이 아직 파밍 중이면 같이 넘어갈 때까지 기다려.";
    } else if (topics.includes("생존") && topics.includes("화력")) {
      tail = main.strong ? "다음엔 딱 한 명만 같이 노리자. 넌 일단 첫 탄 맞히기부터." : "다음 판엔 첫 교전부터 같이 쏴 보자.";
      advice = "첫 교전 전에 팀원이랑 같은 적이 보이는 엄폐물을 잡고, 핑 찍힌 적부터 노려.";
    } else if (topics.includes("선타") && topics.includes("화력")) {
      tail = main.strong ? "첫발만 쏘고 끝내기엔 탄창에 남은 탄이 아깝잖아." : "먼저 맞힌 뒤 한 발 더 넣는 게 다음 목표야.";
      advice = "첫발 맞히면 팀에 방향을 불러 주고, 적이 숨은 엄폐물 끝에 조준점을 둬.";
    }
  }
  return {
    fault: [main.stat + ".", extra && extra.stat + ".", tail].filter(Boolean).join(" "),
    advice, roast,
  };
}

export function squadMemberFaultFeedback(members: ReadonlyArray<FaultMember>, tone: SquadFaultTone, seed = "", review?: SquadReview): Map<string, MemberFeedback> {
  const faults = faultItems(members, tone);
  return new Map(members.map(member => {
    const items = faults.get(member.name)!;
    if (tone === "spicy" && review) {
      return [member.name, spicyFeedback(member, items, seed, review.members.find(m => m.name === member.name))];
    }
    const advice = items.length ? pickVariant(ADVICE[items[0].kind][tone], tone === "spicy" ? seed + member.name : member.name)! : "";
    // 착한맛은 못한 점으로 판정하지 않고, 기록 하나와 그에 맞는 행동 하나만 권한다.
    if (review) return [member.name, { fault: "", advice: items.length ? `${items[0].text} ${advice}` : "" }];
    return [member.name, {
      fault: items.slice(0, MAX_FAULTS_PER_MEMBER).map(item => item.text).join(" "),
      advice,
    }];
  }));
}
