import { SQUAD_MIN_KNOCKS, SQUAD_MIN_TRADE_KILLS } from "./squadEvidenceSamples";

// 스쿼드 AI 매운맛의 펀치라인 재료를 측정값에서 고른다.
// 순수 함수만 둔다. 측정값이 없거나 표본이 부족한 지표는 재료로 만들지 않고,
// 같은 입력이면 항상 같은 재료가 나온다. 재료의 수치는 여기서 만든 문자열을 그대로 쓴다.

export type SquadPunchlineKind = "roast" | "hype";

export interface SquadPunchline {
  id: string;
  kind: SquadPunchlineKind;
  fact: string;
  metric: string;
  jab?: string;
}

export interface SquadMemberPunchline extends SquadPunchline {
  name: string;
}

export interface SquadPunchlineMember {
  name?: unknown;
  totalKills?: unknown;
  totalDamage?: unknown;
  shares?: { damage?: unknown; kill?: unknown } | null;
}

export interface SquadPunchlineInput {
  teamMode?: "duo" | "squad";
  stats?: Record<string, unknown> | null;
  performance?: { enemyDowns?: unknown; teamDowns?: unknown } | null;
  benchmarkStats?: Record<string, unknown> | null;
  matchesSummary?: ReadonlyArray<{ winPlace?: unknown; matchId?: unknown }> | null;
  roleProfiles?: ReadonlyArray<SquadPunchlineMember> | null;
}

// 팀 재료는 최대 5개다. 한 방향(놀림·띄움)이 3개를 넘으면 반대 방향이 밀려나지 않게 막는다.
export const SQUAD_PUNCHLINE_LIMIT = 5;
export const SQUAD_PUNCHLINE_KIND_LIMIT = 3;

// 카드의 무승 표현은 순위가 빠지기 전 원본으로 확인한다. 본문 약점 기준은 별개다.
export type SquadCardEvidence = {
  matchesSummary?: readonly { winPlace?: unknown }[] | null;
  recordedSummary?: { total: number; wins: number; matches: readonly { winPlace: number }[] } | null;
};
export function winlessCardCount(data: SquadCardEvidence) {
  const { recordedSummary: recorded, matchesSummary: details } = data;
  const games = recorded?.matches ?? details ?? [];
  if (games.length < 10 || (recorded && (recorded.total !== games.length || recorded.wins !== 0))
    || details?.some(game => game.winPlace === 1)) return 0;
  return games.every(({ winPlace }) => typeof winPlace === "number" && Number.isSafeInteger(winPlace) && winPlace > 1) ? games.length : 0;
}


// 백업 속도·구조율·연막 기록의 표본 기준은 squadEvidenceSamples와 공유한다.
const MIN_TRADE_KILLS = SQUAD_MIN_TRADE_KILLS;
const MIN_KNOCKS = SQUAD_MIN_KNOCKS;
// 전체 팀 평균 대비 30% 이상 차이가 나야 놀리거나 띄운다. 작은 차이는 재료가 아니다.
const RATIO_THRESHOLD = 1.3;
// 연막 구출 비율은 전체 팀 평균(약 7%)이 낮아 차이 3%p 이상, 성공 2회 이상일 때만 띄운다.
const MIN_SMOKE_RATE_GAP = 3;
const SMOKE_RESCUE_HYPE_MIN = 2;
// 교전 손익은 양쪽 기절이 10번 이상일 때만 말한다. 2026-12 예행 계산에서 65%는 A 등급, 45%는 C 등급 근처였다.
const MIN_FIGHT_DOWNS = 10;
const FIGHT_SHARE_HIGH = 0.65;
const FIGHT_SHARE_LOW = 0.45;
// 기절 후 대응 칭찬 기준은 모드별 상위 10% 안팎이다(계산 8 재계산 표본 676경기). 듀오는 한 명만 대응하면 돼 전체적으로 높다.
const MIN_RESPONSE_KNOCKS = 8;
const RESPONSE_HIGH = { squad: 0.85, duo: 0.9 } as const;
// 경기당 기절 수는 관측 경기가 3경기 이상일 때만 평균과 비교한다.
const MIN_KNOCK_MATCHES = 3;
// 우승 0회 놀림은 최근 5경기 이상일 때만 쓴다. 최고 순위 띄움은 3위 이내일 때만 쓴다.
const WINS_ZERO_MIN_MATCHES = 5;
const BEST_RANK_HYPE_MAX = 3;
// 개인 킬 비중은 팀 킬 합이 5킬 이상일 때만 비중으로 쓴다.
const MIN_TEAM_KILLS_FOR_SHARE = 5;
// 개인 비중 기준: 최소 40%, 또는 균등 비중(100 / 인원)의 1.4배 중 큰 값을 높은 비중으로 본다.
const SHARE_HIGH_FLOOR = 40;
const SHARE_HIGH_FAIR_RATIO = 1.4;
export const squadHighShareFloor = (memberCount: number) => Math.max(SHARE_HIGH_FLOOR, (100 / memberCount) * SHARE_HIGH_FAIR_RATIO);
// 개인 딜 비중이 20% 미만이거나 균등 비중의 절반 미만이면 칭찬 재료를 만들지 않는다. 비중은 다른 팀원 몫에 따라 낮아지므로 놀림 재료도 아니다.
const DAMAGE_LOW_CEILING = 20;
const DAMAGE_LOW_FAIR_RATIO = 0.5;
const STEADY_FAIR_RATIO = 0.8;

type Candidate = SquadPunchline & { weight: number };

function finiteNonNegative(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}초`;
}

function shareOf(value: unknown): number | null {
  const parsed = finiteNonNegative(value);
  return parsed === null || parsed > 100 ? null : parsed;
}

function measuredNames(profiles: ReadonlyArray<SquadPunchlineMember> | null | undefined) {
  return (profiles ?? [])
    .filter((profile) => typeof profile?.name === "string" && profile.name.trim() !== "")
    .map((profile) => ({ profile, name: String(profile.name) }));
}

function teamCandidates(input: SquadPunchlineInput): Candidate[] {
  const stats = input.stats ?? {};
  const benchmark = input.benchmarkStats ?? {};
  const candidates: Candidate[] = [];

  // 백업 속도: 팀 평균 트레이드 시간을 전체 팀 평균과 비교한다. 표본이 모자라면 제외한다.
  const tradeKills = finiteNonNegative(stats.totalTradeKills);
  const tradeMs = finiteNonNegative(stats.avgTradeLatency);
  const benchmarkTradeMs = finiteNonNegative(benchmark.avgTradeLatency);
  if (tradeKills !== null && tradeKills >= MIN_TRADE_KILLS && tradeMs !== null
    && benchmarkTradeMs !== null && benchmarkTradeMs > 0) {
    const text = `백업 속도 평균 ${formatSeconds(tradeMs)}, 전체 팀 평균 ${formatSeconds(benchmarkTradeMs)}`;
    if (tradeMs >= benchmarkTradeMs * RATIO_THRESHOLD) {
      candidates.push({
        id: "backup_slow", kind: "roast", metric: "avgTradeLatency",
        fact: `${text}로 평균보다 느립니다.`,
        weight: Math.min(1, (tradeMs - benchmarkTradeMs) / benchmarkTradeMs),
      });
    } else if (tradeMs * RATIO_THRESHOLD <= benchmarkTradeMs) {
      candidates.push({
        id: "backup_fast", kind: "hype", metric: "avgTradeLatency",
        fact: `${text}로 평균보다 빠릅니다.`,
        weight: Math.min(1, (benchmarkTradeMs - tradeMs) / benchmarkTradeMs),
      });
    }
  }

  const knocks = finiteNonNegative(stats.totalTeammateKnocks);

  // 교전 손익: 눕힌 적과 누운 아군의 비율. 팀 등급에 쓰는 값과 같은 기록이다. 봇은 세지 않는다.
  const enemyDowns = finiteNonNegative(input.performance?.enemyDowns);
  const teamDowns = finiteNonNegative(input.performance?.teamDowns);
  if (enemyDowns !== null && teamDowns !== null && enemyDowns + teamDowns >= MIN_FIGHT_DOWNS) {
    const share = enemyDowns / (enemyDowns + teamDowns);
    const text = `교전에서 적을 눕힌 횟수가 ${enemyDowns}번으로 우리 팀이 누운 ${teamDowns}번보다`;
    if (share >= FIGHT_SHARE_HIGH) {
      candidates.push({ id: "fight_balance_high", kind: "hype", metric: "fightBalance", fact: `${text} 많습니다.`, weight: Math.min(1, (share - 0.5) * 4) });
    } else if (share <= FIGHT_SHARE_LOW) {
      candidates.push({ id: "fight_balance_low", kind: "roast", metric: "fightBalance", fact: `${text} 적습니다.`, weight: Math.min(1, (0.5 - share) * 4) });
    }
  }

  // 기절 후 대응: 살리는 것과 눕힌 적을 잡는 것을 같은 값으로 센다. 높을 때만 띄운다. 손쓸 수 없던 기절은 판정에서 이미 빠졌다.
  const response = (stats.knockResponse ?? {}) as Record<string, unknown>;
  const assessable = finiteNonNegative(response.assessable);
  const responded = finiteNonNegative(response.responded);
  if (assessable !== null && responded !== null && assessable >= MIN_RESPONSE_KNOCKS && responded <= assessable) {
    const rate = responded / assessable;
    if (rate >= RESPONSE_HIGH[input.teamMode ?? "squad"]) {
      const recorded = finiteNonNegative(response.matchCount), observed = finiteNonNegative(stats.observedMatchCount);
      candidates.push({
        id: "knock_response_high", kind: "hype", metric: "knockResponse",
        // 이전 계산 경기에는 이 기록이 없다. 일부 경기만 셌으면 몇 경기인지 밝힌다.
        fact: `${recorded && observed && recorded < observed ? `기록이 남은 ${recorded}경기에서 ` : ""}손쓸 수 있었던 아군 기절 ${assessable}번 중 ${responded}번을 살리거나 되갚는 데 성공했습니다.`,
        weight: rate,
      });
    }
  }

  // 연막 구출: 아군 기절 대비 연막 구출 비율을 전체 팀 평균과 비교해 높을 때만 띄운다.
  // 연막 없이 건물 안에서 살리거나 살리지 않는 판단도 있어 낮다고 놀리지 않는다. 던진 횟수는 측정하지 않으므로 말하지 않는다.
  // 연막 구출률 수치는 근거 후처리가 소생률 외 비율로 보고 지우므로 문장에 넣지 않는다.
  const smokeRescues = finiteNonNegative(stats.totalSmokeRescues);
  const benchmarkSmokeRate = finiteNonNegative(benchmark.avgSmokeRate);
  if (smokeRescues !== null && smokeRescues >= SMOKE_RESCUE_HYPE_MIN && knocks !== null && knocks >= MIN_KNOCKS
    && smokeRescues <= knocks && benchmarkSmokeRate !== null && benchmarkSmokeRate > 0) {
    const rate = (smokeRescues / knocks) * 100;
    const gap = rate - benchmarkSmokeRate;
    if (rate >= benchmarkSmokeRate * RATIO_THRESHOLD && gap >= MIN_SMOKE_RATE_GAP) {
      candidates.push({
        id: "smoke_rescue_high", kind: "hype", metric: "smokeRescueRate",
        fact: `아군 기절 ${knocks}회 중 연막 구출 ${smokeRescues}회로 전체 팀 평균보다 높습니다.`,
        weight: Math.min(1, gap / benchmarkSmokeRate),
      });
    }
  }

  // 경기당 기절 수: 원거리·자기장 기절도 실제로 쓰러진 횟수라 판단 문제로 생기는 예외가 적다. 많으면 놀리고 적으면 띄운다.
  const observedMatches = finiteNonNegative(stats.observedMatchCount);
  const benchmarkKnocks = finiteNonNegative(benchmark.avgTeammateKnocks);
  if (knocks !== null && observedMatches !== null && observedMatches >= MIN_KNOCK_MATCHES
    && benchmarkKnocks !== null && benchmarkKnocks > 0) {
    const perMatch = Math.round((knocks / observedMatches) * 10) / 10;
    const text = `팀 경기당 아군 기절 ${perMatch}회, 전체 팀 평균 ${benchmarkKnocks}회`;
    if (perMatch >= benchmarkKnocks * RATIO_THRESHOLD) {
      candidates.push({
        id: "knocks_many", kind: "roast", metric: "knocksPerMatch",
        fact: `${text}로 평균보다 많습니다.`,
        weight: Math.min(1, (perMatch - benchmarkKnocks) / benchmarkKnocks),
      });
    } else if (perMatch * RATIO_THRESHOLD <= benchmarkKnocks) {
      candidates.push({
        id: "knocks_few", kind: "hype", metric: "knocksPerMatch",
        fact: `${text}로 평균보다 적습니다.`,
        weight: Math.min(1, (benchmarkKnocks - perMatch) / benchmarkKnocks),
      });
    }
  }

  // 팀 딜 비중 편차는 재료로 쓰지 않는다. 한 팀원이 많이 넣으면 나머지 비중은 실력과 무관하게 낮아진다.

  // 순위: 요약에 포함된 경기 중 순위가 1 이상인 값만 센다.
  const placements = (input.matchesSummary ?? [])
    .map((match) => finiteNonNegative(match?.winPlace))
    .filter((place): place is number => place !== null && place >= 1 && Number.isInteger(place));
  if (placements.length > 0) {
    const matchCount = placements.length;
    const wins = placements.filter((place) => place === 1).length;
    const bestRank = Math.min(...placements);
    if (wins === 0 && matchCount >= WINS_ZERO_MIN_MATCHES) {
      candidates.push({
        id: "wins_zero", kind: "roast", metric: "wins",
        fact: `최근 ${matchCount}경기에서 우승 기록이 0회입니다.`,
        weight: 0.4,
      });
    }
    if (wins > 0) {
      candidates.push({
        id: "wins_some", kind: "hype", metric: "wins",
        fact: `최근 ${matchCount}경기에서 우승 ${wins}회를 기록했습니다.`,
        weight: Math.min(1, (wins / matchCount) * 2),
      });
    } else if (bestRank <= BEST_RANK_HYPE_MAX) {
      candidates.push({
        id: "best_rank_top", kind: "hype", metric: "bestRank",
        fact: `최근 ${matchCount}경기 중 최고 순위는 ${bestRank}위입니다.`,
        weight: 0.3,
      });
    }
  }

  // 종합 등급은 화면 카드에 이미 보이므로 농담 재료로 쓰지 않는다. 같은 말을 되풀이하면 다른 칸이 비게 된다.

  return candidates;
}

/**
 * 팀 단위 펀치라인 재료를 고른다. 가중치가 큰 순서로 상한까지 채우고, 같은 id 순서로 동점을 푼다.
 * 측정 가능한 재료가 적으면 억지로 채우지 않고 그만큼만 돌려준다.
 */
export function selectSquadPunchlines(input: SquadPunchlineInput): SquadPunchline[] {
  const candidates = teamCandidates(input)
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const picked: SquadPunchline[] = [];
  const seed = squadLineSeed(input);
  const kindCount: Record<SquadPunchlineKind, number> = { roast: 0, hype: 0 };
  for (const candidate of candidates) {
    if (picked.length >= SQUAD_PUNCHLINE_LIMIT) break;
    if (kindCount[candidate.kind] >= SQUAD_PUNCHLINE_KIND_LIMIT) continue;
    kindCount[candidate.kind] += 1;
    const jab = input.teamMode && teamJab(candidate, input.teamMode, seed);
    picked.push({ id: candidate.id, kind: candidate.kind, fact: candidate.fact, metric: candidate.metric, ...(jab ? { jab } : {}) });
  }
  return picked;
}

/**
 * 멤버별 칭찬 재료를 고른다. 멤버마다 최대 1개이며 모두 띄움(hype)이다.
 * 비중은 다른 팀원 몫에 따라 낮아지므로 낮은 비중은 놀림 재료가 아니고, 칭찬할 재료도 없어 빈다.
 * 킬 비중은 팀 킬 합이 충분할 때만 쓴다. 어시스트 합은 정확한 값으로 노출되지 않아 비중 기준에 쓰지 않는다.
 */
export function selectSquadMemberPunchlines(input: Pick<SquadPunchlineInput, "roleProfiles">): SquadMemberPunchline[] {
  const members = measuredNames(input.roleProfiles);
  if (members.length === 0) return [];
  const teamKills = members.reduce((sum, { profile }) => sum + (finiteNonNegative(profile.totalKills) ?? 0), 0);
  const killSharesMeasurable = teamKills >= MIN_TEAM_KILLS_FOR_SHARE;
  const fairShare = 100 / members.length;
  const highFloor = squadHighShareFloor(members.length);
  const lowCeiling = Math.min(DAMAGE_LOW_CEILING, fairShare * DAMAGE_LOW_FAIR_RATIO);

  return members.flatMap(({ profile, name }): SquadMemberPunchline[] => {
    const damage = shareOf(profile.shares?.damage);
    const kill = killSharesMeasurable ? shareOf(profile.shares?.kill) : null;
    const make = (id: string, kind: SquadPunchlineKind, metric: string, fact: string) => ({ name, id, kind, metric, fact });

    // 공정 분담(100 / 인원 수)의 80%에 못 미친 딜 비중은 칭찬 문장에 쓰지 않는다. 4인 13%처럼 "팀 딜 13%와 킬 8%를 기록했네"는 칭찬으로 읽히지 않는다.
    // 측정된 팀원이 한 명뿐이면 실제 인원 수를 알 수 없어 이 기준을 쓰지 않는다.
    const steadyFloor = members.length >= 2 ? fairShare * STEADY_FAIR_RATIO : 0;
    const lowDamage = damage !== null && damage < Math.max(lowCeiling, steadyFloor);
    if (damage !== null && damage >= highFloor) {
      return [make("member_damage_carry", "hype", "damageShare", `팀 딜 비중이 ${damage}%입니다.`)];
    }
    // 킬 지표만 고른 칭찬(metric "killShare")은 낮은 딜 비중을 문장에 붙이지 않는다.
    if (kill !== null && kill >= highFloor) {
      return [make("member_kill_share", "hype", lowDamage ? "killShare" : "damageShare,killShare", `팀 킬 비중이 ${kill}%입니다.`)];
    }
    if (lowDamage) {
      return kill !== null && kill >= fairShare ? [make("member_steady", "hype", "killShare", `팀 킬 비중 ${kill}%입니다.`)] : [];
    }
    if (damage !== null && kill !== null) {
      return [make("member_steady", "hype", "damageShare,killShare", `팀 딜 비중 ${damage}%, 팀 킬 비중 ${kill}%입니다.`)];
    }
    if (damage !== null) {
      return [make("member_steady", "hype", "damageShare", `팀 딜 비중 ${damage}%입니다.`)];
    }
    if (kill !== null && kill >= steadyFloor) {
      return [make("member_steady", "hype", "killShare", `팀 킬 비중 ${kill}%입니다.`)];
    }
    return [];
  });
}

// 매운맛의 비꼬는 한마디는 서버가 정한다. 약한 모델은 사실 문장만 주면 농담을 만들지 못한다.
// 한마디는 기록된 지표만 놀리거나 띄우고, 숫자와 실력·의도·원인을 말하지 않는다(숫자는 사실 문장이 담는다).
// 개인 재료에는 한마디를 붙이지 않는다. 개인 칭찬과 못한 점은 서버가 따로 쓴다.
const SQUAD_PUNCHLINE_JABS: Readonly<Record<string, readonly string[]>> = {
  backup_slow: ["아군 기절 뒤 복수까지, 이 정도면 기록부도 기다리다 지치겠어."],
  backup_fast: ["백업만큼은 배달 앱보다 빨랐네."],
  fight_balance_high: ["상대 팀이 이 스쿼드 만나면 한숨부터 쉬겠네."],
  fight_balance_low: ["교전 계산서가 아직은 상대 편이네."],
  knock_response_high: ["누운 팀원을 그냥 두고 가는 법이 드문 스쿼드네."],
  knocks_many: ["바닥이랑 이렇게 친한 스쿼드는 오랜만이야. 눕는 것도 재능이면 재능이지."],
  knocks_few: ["좀처럼 안 눕는 스쿼드네. 바닥이 서운해하겠어."],
  smoke_rescue_high: ["연막 구출 기록이 또렷하게 남았네. 연막 장인 인정."],
  wins_zero: ["우승 트로피 진열장은 아직 텅 비어 있어."],
  wins_some: ["치킨 먹은 기록은 부정할 수가 없네."],
  best_rank_top: ["최고 순위만큼은 포디움에 올랐네."],
};

// 개인 칭찬은 비꼬지 않는다. 진짜 칭찬 문장을 서버가 쓰고, 같은 재료여도 팀원 이름에 따라 표현이 달라진다.
const SQUAD_MEMBER_PRAISE: Readonly<Record<string, readonly string[]>> = {
  member_damage_carry: ["화력의 중심을 잡은 캐리야.", "팀 화력을 크게 책임졌네.", "팀의 화력 엔진 역할을 해냈어."],
  member_kill_share: ["킬 기록에서 큰 몫을 남겼네.", "교전 마무리 몫을 크게 해냈네."],
  member_steady: ["팀 기록에 이 비중을 남겼네.", "팀 기록에서 맡은 몫이 이렇게 남았어.", "기록된 비중은 이만큼이야."],
};

/** 같은 시드면 같은 한마디다(팀원 이름을 시드로 쓰면 같은 재료여도 팀원마다 한마디가 달라진다). */
export function pickVariant(variants: readonly string[] | undefined, seed: string): string | null {
  if (!variants || variants.length === 0) return null;
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash ^ seed.charCodeAt(index)) >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return variants[hash % variants.length];
}

// 실제 게임 모드로 고른다. 스쿼드에서 두 명만 함께한 경우도 듀오로 바꾸지 않는다.
const TEAM_JABS: Record<string, { duo: string[]; squad: string[]; strong?: string[] }> = {
  backup_slow: {
    duo: ["둘이 찍는 복수극인데 전개가 좀 길다.", "복수까지 기다리다 짝꿍 목 빠지겠어."],
    squad: ["복수 처치까지 팀 회의 한 번 열겠는데?", "갚긴 갚았어. 근데 갚을 때쯤엔 다들 까먹었겠다."],
    strong: ["복수 처치까지 몇 부작이냐? 결말은 봐서 다행이야.", "복수 기다리다 원한부터 식겠다."],
  },
  fight_balance_low: {
    duo: ["둘이 싸우러 간 건지 누우러 간 건지 헷갈리네.", "상대 듀오 하이라이트에 둘이 자주 나오겠다."],
    squad: ["상대 팀 킬로그에 우리 이름이 더 잘 보이네.", "이러면 상대 팀이 우리 만나길 기다리겠다."],
    strong: ["상대 팀이 단골 손님이라고 쿠폰 찍어 주겠다.", "이 정도면 상대 팀 하이라이트에 고정 출연이네."],
  },
  knocks_many: {
    duo: ["둘이 바닥이랑 친해질 필요까진 없잖아.", "듀오 기절 기록이 꽤 묵직한데?"],
    squad: ["단체로 바닥 체험하러 왔냐?", "이 팀 기절 기록이면 눕기 대회는 예선 통과야."],
    strong: ["침대 회사에서 협찬 들어오겠어.", "여기 배틀그라운드야, 요가 교실이야?"],
  },
  wins_zero: {
    duo: ["둘이 치킨 한 마리 나눠 먹기가 이렇게 어렵네.", "둘이서 치킨 메뉴판만 본 셈이네."],
    squad: ["치킨 회식은 일단 다음 판으로 미루자.", "팀 회식 메뉴에서 치킨은 잠시 빼자."],
  },
  backup_fast: { duo: ["짝꿍 복수는 특급 배송이네.", "둘이 찍는 복수극에 뜸 들이는 장면은 짧네."], squad: ["이 팀 복수는 당일 배송도 느리겠다.", "복수 처치 속도는 인정이야."] },
  fight_balance_high: { duo: ["상대 듀오가 둘을 만나면 한숨부터 쉬겠네.", "둘이서 남의 바닥 청소를 도맡았네."], squad: ["상대 팀이 우리 발소리만 들어도 싫어하겠다.", "교전 끝나면 바닥에 있는 건 주로 상대네."] },
  knock_response_high: { duo: ["짝꿍 눕히면 둘 중 하나는 꼭 돌려받네.", "짝꿍 누운 자리에 그냥 지나가는 법이 드물네."], squad: ["이 팀 한 명 눕히면 뒷감당이 피곤하겠다.", "누가 눕기만 하면 다들 바빠지는 팀이네."] },
  knocks_few: { duo: ["둘이 바닥이랑 거리 두기 잘했네.", "이 듀오 기절 기록은 깔끔하네."], squad: ["바닥이 이 팀을 좀 서운해하겠어.", "팀 기절 기록은 잔소리할 맛이 안 나네."] },
  smoke_rescue_high: { duo: ["짝꿍 구출 연막은 박수 쳐 줄게.", "이 듀오 연막 구출 기록은 인정."], squad: ["팀 연막 구출 기록은 내 잔소리까지 가렸네.", "연막 구출 기록은 팀 자랑감이야."] },
  wins_some: { duo: ["둘이 치킨 맛은 봤네. 인정.", "둘이 닭다리 하나씩은 확실히 챙겼네."], squad: ["치킨 회식은 말로만 한 게 아니네.", "이 팀 치킨 기록엔 토 달 수가 없네."] },
  best_rank_top: { duo: ["둘이서 시상대까지는 올라갔네.", "듀오 최고 순위는 자랑해도 되겠어."], squad: ["최고 순위는 팀 사진 찍을 만하네.", "이 팀 최고 순위에는 박수 칠게."] },
};

export function squadLineSeed(input: Pick<SquadPunchlineInput, "teamMode" | "matchesSummary">): string {
  return [input.teamMode, ...(input.matchesSummary ?? []).map(match => match.matchId).filter(Boolean).sort()].join("|");
}

/** 총평 마무리와 결산 카드가 같은 문구를 고르도록 함께 쓰는 시드. */
export function squadCloserSeed(input: Parameters<typeof squadLineSeed>[0], names: readonly string[]): string {
  return squadLineSeed(input) + [...names].sort().join(",");
}

// 저장된 AI 답변에는 예전 한마디가 남아 있다. 캐시를 다시 만들지 않고 읽을 때 지금 문구로 바꾼다.
const RETIRED_JABS: Readonly<Record<string, string>> = {
  "갚긴 갚았어. 근데 복수에 이자가 붙겠네.": TEAM_JABS.backup_slow.squad[1],
  "팀 기절 기록은 단체 할인도 없어.": TEAM_JABS.knocks_many.squad[1],
  "이 듀오 치킨값은 실적으로 냈네.": TEAM_JABS.wins_some.duo[1],
  "치킨 회식 영수증은 확실하네.": TEAM_JABS.wins_some.squad[0],
};
export function replaceRetiredJabs(text: string): string {
  return Object.entries(RETIRED_JABS).reduce((result, [old, current]) => result.replaceAll(old, current), text);
}

function teamJab(candidate: Candidate, mode: "duo" | "squad", seed: string) {
  const lines = TEAM_JABS[candidate.id];
  if (!lines) return null;
  // 비교 차이가 60% 이상인 지표에만 센 표현을 쓴다. 무승은 순위 기록만 가볍게 짚는다.
  return pickVariant(candidate.weight >= 0.6 && lines.strong ? lines.strong : lines[mode], `${seed}:${candidate.id}:${candidate.fact}`);
}

/** 재료 id의 한마디 변형 전체. 모델이 한마디를 다른 칸에 옮겨 썼는지 확인할 때 쓴다. */
export function squadPunchlineJabVariants(id: string): readonly string[] {
  return [...(SQUAD_PUNCHLINE_JABS[id] ?? []), ...Object.values(TEAM_JABS[id] ?? {}).flat()];
}

function squadPunchlineJab(id: string, seed: string): string | null {
  return pickVariant(SQUAD_PUNCHLINE_JABS[id], seed);
}

// 매운맛 총평의 마무리 한마디. 놀릴 재료만 있으면 비꼬고, 칭찬 재료만 있으면 머쓱해하고, 둘 다 있으면 양쪽을 인정한다.
// 앞에 붙는 사실 문장과 방향이 어긋나지 않게 고른다. 숫자·능력·의도는 쓰지 않는다.
type SquadCloserKind = SquadPunchlineKind | "mixed" | "member_fault";
const SQUAD_SPICY_CLOSERS: Readonly<Record<SquadCloserKind, readonly string[]>> = {
  roast: [
    "기록부가 할 말이 많은 팀이네. 다음 판엔 핑계 말고 숫자로 반박해 봐.",
    "매운맛이 할 일이 많았던 기록이야. 다음 리포트는 좀 심심해지길 빈다.",
    "기록부 빨간 줄이 꽤 길어. 다음 판엔 그 줄부터 지워 와.",
  ],
  hype: [
    "트집 잡을 데가 없어서 매운맛 체면이 구겨졌네. 다음 판에도 이 기록 그대로 들고 와.",
    "칭찬만 하다 끝나는 매운맛은 처음이야. 다음 판엔 꼬투리 하나쯤은 남겨 줘.",
    "이번 기록엔 놀릴 거리가 안 보여. 다음 판도 이대로만 들고 와.",
  ],
  member_fault: [
    "팀 기록은 쓸 만했는데 개인 기록부에 놀릴 거리가 남았네. 다음 판엔 그쪽부터 줄여 와.",
    "팀으로는 칭찬할 게 남았고 못한 건 개인 칸에 적어 뒀어. 다음 판엔 그 칸부터 비워 와.",
    "팀 숫자는 버텼는데 개인 칸에 빨간 줄이 남았네. 다음 판엔 그 줄부터 지워 와.",
  ],
  mixed: [
    "잘한 기록도 놀릴 기록도 골고루 남았네. 다음 판엔 놀릴 쪽을 좀 줄여 와.",
    "칭찬할 건 칭찬했고 못한 건 기록부에 그대로 남았어. 다음 판엔 못한 쪽 숫자부터 바꿔 와.",
    "이번 기록은 반은 박수, 반은 잔소리야. 다음 판엔 잔소리 쪽을 줄여 와.",
    "좋은 숫자랑 아픈 숫자가 같이 찍혔네. 다음 판엔 아픈 쪽부터 손봐 와.",
  ],
};

/** 매운맛 총평 마무리. 놀림과 띄움이 섞이면 양쪽을 인정하는 문장, 한쪽만 있으면 그쪽 문장을 고른다. 재료가 없으면 null. */
export function squadSpicyCloser(team: readonly { kind: SquadPunchlineKind | "member_fault" }[], seed: string): string | null {
  if (team.length === 0) return null;
  if (team.every(punchline => punchline.kind === "member_fault")) return pickVariant(SQUAD_SPICY_CLOSERS.member_fault, seed) ?? SQUAD_SPICY_CLOSERS.member_fault[0];
  const roast = team.some(punchline => punchline.kind === "roast");
  const hype = team.some(punchline => punchline.kind === "hype");
  const kind: SquadCloserKind = roast && hype ? "mixed" : roast ? "roast" : "hype";
  return pickVariant(SQUAD_SPICY_CLOSERS[kind], seed) ?? SQUAD_SPICY_CLOSERS[kind][0];
}

/** 두 맛 모두 같은 실측 비중을 쓰고, 높은 기여 분류에만 평가어를 붙인다. */
export function squadMemberPraise(
  punchline: Pick<SquadMemberPunchline, "name" | "id" | "kind" | "fact"> & { metric?: string },
  coachingStyle?: string,
  shares?: Record<string, number | null>,
  lowSurvivedDamage = false,
  seed = "",
  teamSize = 0,
): string {
  const damage = shareOf(shares?.damage);
  const kill = shareOf(shares?.kill);
  // 0%는 칭찬 문장에 넣지 않는다. "킬 0%를 기록했네"는 칭찬처럼 읽히지 않는다.
  // 딜 비중이 낮아 킬 지표만 고른 팀원(metric "killShare")에게는 낮은 딜 비중을 붙이지 않는다.
  const killOnly = punchline.metric === "killShare";
  const measured = [damage && !killOnly ? `딜 ${damage}%` : null, kill ? `킬 ${kill}%` : null].filter(Boolean);
  const spicy = coachingStyle !== "mild";
  const fact = measured.length ? `팀 ${measured.join("와 ")}` : punchline.fact.replace(/입니다\.$/u, "");
  // 팀 딜 비중이 높아도 절대 피해량이 평균의 절반 미만이면 "화력 엔진" 같은 평가어를 붙이지 않는다. 같은 칸의 피해량 지적과 모순된다(2026-12-06 운영 사례).
  const high = (punchline.id === "member_damage_carry" && !lowSurvivedDamage) || punchline.id === "member_kill_share";
  if (spicy && !lowSurvivedDamage && damage && !killOnly && teamSize === 4 && damage >= 25 * SHARE_HIGH_FAIR_RATIO) {
    const jab = pickVariant([
      "오늘 딜량표는 네가 단톡방에 올려라.",
      "이 정도면 총이 먼저 쉬자고 하겠다.",
      "딜량표 가리고 겸손한 척하기엔 이미 늦었다.",
    ], seed + punchline.name);
    return `${fact}, 넷이 똑같이 나누면 25%인데 혼자 화력 ${Number((damage / 25).toFixed(2))}인분을 갈겼네. ${jab}`;
  }
  if (spicy && punchline.id === "member_steady" && !lowSurvivedDamage && damage && kill && punchline.metric === "damageShare,killShare") {
    if (kill - damage >= 5) return `${fact}. 딜량표보다 킬로그가 더 마음에 들지? 나 같아도 그쪽부터 캡처하겠다.`;
    if (teamSize === 4 && Math.abs(damage - 25) <= 2 && Math.abs(kill - 25) <= 2) return `${fact}. 치킨 네 조각 나누는데 저울까지 챙겨 왔냐? 딜도 킬도 딱 네 몫이네.`;
  }
  if (high) {
    const praise = pickVariant(SQUAD_MEMBER_PRAISE[punchline.id], seed + punchline.name)!;
    return `${fact}, ${spicy ? praise : praise.replace(/야\.$/u, "입니다.").replace(/(?:네|어)\.$/u, "습니다.")}`;
  }
  if (measured.length) return `${fact}를 ${spicy ? "기록했네." : "기록했습니다."}`;
  // 실측 비중이 모두 0%면 칭찬할 재료가 없어 칸을 비운다.
  if (shares) return "";
  const praise = spicy && !(lowSurvivedDamage && punchline.id === "member_damage_carry") ? pickVariant(SQUAD_MEMBER_PRAISE[punchline.id], seed + punchline.name) : null;
  return praise ? `${fact}, ${praise}` : `${fact}${spicy ? "를 기록했네." : "를 기록했습니다."}`;
}

/** 첫 근거의 방향과 둘째 근거의 방향이 같을 때만 나열로 잇는다. */
export function squadOverallOpinion(facts: readonly SquadPunchline[], coachingStyle?: string): string {
  const [first, second] = facts;
  if (!first) return "";
  const sentence = (fact: string) => coachingStyle === "spicy" ? toSpicySquadFact(fact) : fact;
  if (!second) return sentence(first.fact);
  const endings: Record<string, string> = {
    "느립니다.": "느렸", "빠릅니다.": "빨랐", "높습니다.": "높았", "낮습니다.": "낮았",
    "많습니다.": "많았", "적습니다.": "적었", "입니다.": "였", "했습니다.": "했",
  };
  const stem = first.fact.replace(/느립니다\.$|빠릅니다\.$|높습니다\.$|낮습니다\.$|많습니다\.$|적습니다\.$|입니다\.$|했습니다\.$/u, ending => endings[ending]);
  return `${stem}${first.kind === second.kind ? "고" : "지만"} ${sentence(second.fact)}`;
}

// 매운맛은 반말이라 재료 사실 문장의 끝맺음도 반말로 넘긴다. 모델은 사실 문장을 그대로 옮겨 쓰므로 여기서 바꿔야 말투가 섞이지 않는다.
// 위 사실 문장들이 쓰는 끝맺음만 다룬다. 숫자·단위·라벨은 그대로다.
const SPICY_FACT_ENDINGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/느립니다\.$/u, "느려."], [/빠릅니다\.$/u, "빨라."], [/높습니다\.$/u, "높아."], [/낮습니다\.$/u, "낮아."],
  [/많습니다\.$/u, "많아."], [/적습니다\.$/u, "적어."],
  [/([회위%])입니다\.$/u, "$1야."], [/([았었였했렸])습니다\.$/u, "$1어."],
];

/** 매운맛 재료 사실 문장을 반말로 바꾼다. 목록에 없는 끝맺음은 그대로 둔다. */
export function toSpicySquadFact(fact: string): string {
  return SPICY_FACT_ENDINGS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), fact);
}

/** 매운맛 프롬프트에 넣을 재료 블록. 재료가 없으면 빈 칸을 명시해 모델이 수치를 만들지 않게 한다. */
export function formatSquadPunchlineBlock(
  team: readonly SquadPunchline[],
  members: readonly SquadMemberPunchline[],
  options: { jabs?: boolean } = {},
): string {
  const jab = (id: string, seed: string, selected?: string) => {
    const line = options.jabs ? selected ?? squadPunchlineJab(id, seed) : null;
    return line ? ` → 한마디: ${line}` : "";
  };
  const fact = (text: string) => options.jabs ? toSpicySquadFact(text) : text;
  const teamLines = team.length > 0
    ? team.map((item) => `- [${item.kind}] ${item.id}: ${fact(item.fact)}${jab(item.id, item.id, item.jab)}`).join("\n")
    : "- 측정 가능한 팀 재료가 없습니다.";
  const memberLines = members.length > 0
    ? members.map((item) => `- ${item.name} [${item.kind}] ${item.id}: ${fact(item.fact)}${jab(item.id, item.name)}`).join("\n")
    : "- 측정 가능한 개인 재료가 없습니다.";
  return `[PUNCHLINE FACTS]
(Only these facts and numbers may be used for jokes, exaggeration, metaphors and nicknames. Copy each number exactly.)
Team:
${teamLines}
Members:
${memberLines}`;
}
