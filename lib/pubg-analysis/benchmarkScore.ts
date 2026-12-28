import { TACTICAL_THRESHOLDS } from "./constants";
import type { KnockResponseCounts } from "./knockResponse";

export interface MatchTierInput {
  rankPct: number;           // 딜량 순위 백분율 (낮을수록 좋음)
  survivalTime: number;      // 생존 시간 (초)
  initiativeRate: number;    // 선제공격률 (0~100)
  counterLatencyMs: number;  // 대응속도 ms (낮을수록 좋음)
  pressureIndex: number;     // 압박 지수
  suppCount: number;         // 제압사격 횟수
  teamWipes: number;         // 팀 전멸 기여
  reversalRate: number;      // 역전 승률 (0~100)
  deathPhase: number;        // 사망 페이즈 (0~9)
  suppRate: number;          // 지원사격 확률 (0~100)
  isolationIndex?: number;   // 고립 지수 (스쿼드 전용, 0~5)
  // [V69.0] 생존 점수 고도화 필드
  survivalRankPct: number;   // 생존 순위 비율 (0~1, winPlace / maxPlace)
  myKnockCount: number;      // 내가 기절당한 횟수 (myKnockEvents.length)
  myDeathCount: number;      // 내가 사망한 횟수 (0 또는 1)
  winPlace: number;          // 최종 순위 (1~100)
  kills?: number;            // 킬 수
  damageDealt?: number;      // 유효 딜량
  teamDamageShare?: number;  // 팀 내 딜량 비중 (0~100)
  teamMode?: "solo" | "duo" | "squad";
  /** [계산 8] 내 기절 후 대응. 솔로이거나 측정하지 못했으면 비운다. */
  knockResponse?: Pick<KnockResponseCounts, "credits" | "revives" | "trades"> | null;
}

/**
 * 계산 4 기회 없음 대체값. 2026-10-17 운영 표본(계산 2·3, 팀 12,927건·솔로 295건)의 관측 평균이다.
 * 같은 경기의 점수가 시간에 따라 바뀌지 않도록 고정 상수로 두고 계산 버전에 묶는다
 * (docs/specs/2026-10-17-tactical-score-v4.md 3절). 솔로는 팀 항목을 쓰지 않는다.
 * 소생·트레이드·연막 값은 계산 8부터 점수에 쓰지 않고, 계산 2·3 저장 결과를 4로 올릴 때만 쓴다(calculation4StoredUpgrade.ts).
 */
export const CALCULATION_4_OPPORTUNITY_DEFAULTS = {
  team: { reviveRate: 14.5, tradeRate: 8.1, smokeRate: 5.7, suppRate: 9.7, reversalRate: 13.2, counterLatencyScore: 3.3 },
  solo: { reviveRate: 14.5, tradeRate: 8.1, smokeRate: 5.7, suppRate: 9.7, reversalRate: 33.0, counterLatencyScore: 3.8 },
} as const;

/**
 * [계산 8] 내 기절 후 대응 인정 합계가 0·1·2·3·4 이상일 때의 점수(10점 만점, 사이는 직선).
 * 비율을 쓰면 못 살린 기절이 감점이 되므로 합계로만 더하고, 기회가 없던 경기와 0회는 같은 점수다.
 * 듀오는 팀원이 한 명이라 기회가 적어 표를 나눴다. 값은 2026-12-24 예행 계산(듀오 329·스쿼드 343경기)으로 고정했다.
 */
export const KNOCK_RESPONSE_POINTS = {
  duo: [0.4, 2.5, 5, 7.5, 10],
  squad: [0.1, 1.2, 3, 6, 10],
} as const;

export function knockResponsePoints(credits: unknown, teamMode: MatchTierInput["teamMode"]): number {
  const points = KNOCK_RESPONSE_POINTS[teamMode === "duo" ? "duo" : "squad"];
  const value = Math.min(points.length - 1, nonNegativeOr(credits));
  const low = Math.floor(value), high = Math.min(points.length - 1, low + 1);
  return points[low] + (points[high] - points[low]) * (value - low);
}

function finiteOr(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function nonNegativeOr(value: unknown, fallback = 0): number {
  return Math.max(0, finiteOr(value, fallback));
}

function normalizeRate(value: unknown, fallback: number): number {
  const numeric = finiteOr(value, -1);
  return numeric < 0 ? fallback : Math.min(100, numeric);
}

function normalizeScore(value: unknown): number {
  const numeric = finiteOr(value, 0);
  return Number(Math.max(0, Math.min(100, numeric)).toFixed(1));
}

/**
 * 전술 분석 총점 계산 (0~100점)
 */
export function calcBenchmarkScore(input: MatchTierInput, isSolo: boolean): number {
  const result = getBenchmarkTier(input, isSolo);
  return result.score;
}

export interface BenchmarkResult {
  tier: string | null;
  score: number;
  breakdown: {
    combat: number;
    tactical: number;
    survival: number;
  };
  impactScore: number;
  impactGrade: "NORMAL" | "GOOD" | "CARRY" | "HARD_CARRY" | "LEGEND";
  impactBonus: number;
  impactReasons: string[];
  contributionTypes: Array<"FIREPOWER" | "FINISHER" | "RECOVERY" | "CLUTCH" | "SUPPORT" | "SURVIVAL_CONTROL">;
}

export function getImpactGrade(score: number): BenchmarkResult["impactGrade"] {
  if (score >= 130) return "LEGEND";
  if (score >= 110) return "HARD_CARRY";
  if (score >= 95) return "CARRY";
  if (score >= 75) return "GOOD";
  return "NORMAL";
}

function getTeamDamageThresholds(input: MatchTierInput, isSolo: boolean) {
  if (isSolo || input.teamMode === "solo") return null;
  if (input.teamMode === "duo") return { core: 55, hard: 65 };
  return { core: 35, hard: 45 };
}

function getImpactAnalysis(input: MatchTierInput, isSolo: boolean, score: number): Omit<BenchmarkResult, "tier" | "score" | "breakdown"> {
  if (input.survivalTime < 300) {
    return {
      impactScore: 0,
      impactGrade: "NORMAL",
      impactBonus: 0,
      impactReasons: [],
      contributionTypes: [],
    };
  }

  const reasons: string[] = [];
  const contributionTypes = new Set<BenchmarkResult["contributionTypes"][number]>();
  const kills = input.kills || 0;
  const damageDealt = input.damageDealt || 0;
  const teamDamageShare = input.teamDamageShare || 0;
  const isTopDamageOutlier = input.rankPct <= 0.03;
  const response = isSolo ? null : input.knockResponse;
  const responseCredits = nonNegativeOr(response?.credits);
  const hasMeasuredIsolation = typeof input.isolationIndex === "number"
    && Number.isFinite(input.isolationIndex) && input.isolationIndex >= 0;
  const teamDamageThresholds = getTeamDamageThresholds(input, isSolo);
  const hasTeamDamageCore = Boolean(teamDamageThresholds && teamDamageShare >= teamDamageThresholds.core);

  let firepowerBonus = 0;
  if (kills >= 10) {
    firepowerBonus += 8;
    reasons.push("10킬 이상 화력 캐리");
    contributionTypes.add("FIREPOWER");
  } else if (kills >= 7) {
    firepowerBonus += 5;
    reasons.push("7킬 이상 고화력");
    contributionTypes.add("FIREPOWER");
  } else if (kills >= 5) {
    firepowerBonus += 3;
    reasons.push("5킬 이상 교전 기여");
    contributionTypes.add("FIREPOWER");
  }

  if (damageDealt >= 1000) {
    firepowerBonus += 12;
    reasons.push("1000딜 이상 압도적 화력");
    contributionTypes.add("FIREPOWER");
  } else if (damageDealt >= 800) {
    firepowerBonus += 8;
    reasons.push("800딜 이상 강한 화력");
    contributionTypes.add("FIREPOWER");
  } else if (damageDealt >= 500) {
    firepowerBonus += 5;
    reasons.push("500딜 이상 승리 기여");
    contributionTypes.add("FIREPOWER");
  } else if (damageDealt >= 300) {
    firepowerBonus += 2;
    reasons.push("300딜 이상 교전 참여");
    contributionTypes.add("FIREPOWER");
  }

  if (isTopDamageOutlier) {
    firepowerBonus += 7;
    reasons.push("딜량 상위 3%");
    contributionTypes.add("FIREPOWER");
  } else if (input.rankPct <= 0.10) {
    firepowerBonus += 4;
    reasons.push("딜량 상위 10%");
    contributionTypes.add("FIREPOWER");
  }

  if (teamDamageThresholds && teamDamageShare >= teamDamageThresholds.hard) {
    firepowerBonus += 7;
    reasons.push(input.teamMode === "duo" ? "듀오 팀 딜 65% 이상" : "스쿼드 팀 딜 45% 이상");
    contributionTypes.add("FIREPOWER");
  } else if (teamDamageThresholds && teamDamageShare >= teamDamageThresholds.core) {
    firepowerBonus += 4;
    reasons.push(input.teamMode === "duo" ? "듀오 팀 딜 55% 이상" : "스쿼드 팀 딜 35% 이상");
    contributionTypes.add("FIREPOWER");
  }

  let roleBonus = 0;
  const hasFinisherSupport = damageDealt >= 500 || kills >= 5 || hasTeamDamageCore || responseCredits >= 1;
  if (!isSolo && input.teamWipes >= 2 && hasFinisherSupport) {
    roleBonus += input.teamWipes >= 4 ? 6 : 3;
    reasons.push(input.teamWipes >= 4 ? "적 팀 전멸 다수 결정 기여" : "적 팀 전멸 결정 기여");
    contributionTypes.add("FINISHER");
  } else if (!isSolo && input.teamWipes >= 2) {
    roleBonus += 1;
    reasons.push("전멸 마무리 기여");
    contributionTypes.add("FINISHER");
  }

  // 소생과 눕힌 적 처치는 같은 가치다. 한 장면을 소생·연막·트레이드로 겹쳐 세지 않는다.
  if (responseCredits >= 1) {
    roleBonus += responseCredits >= 2 ? 6 : 3;
    reasons.push(responseCredits >= 2 ? "기절 후 대응 여러 번 성공" : "기절 후 대응 성공");
    if (nonNegativeOr(response?.revives) >= 1) contributionTypes.add("RECOVERY");
    if (nonNegativeOr(response?.trades) >= 1) contributionTypes.add("SUPPORT");
  }

  let actionEvidenceCount = 0;
  if (kills >= 5) actionEvidenceCount += 1;
  if (damageDealt >= 500) actionEvidenceCount += 1;
  if (input.rankPct <= 0.10) actionEvidenceCount += 1;
  if (hasTeamDamageCore) actionEvidenceCount += 1;
  if (!isSolo && input.teamWipes >= 2 && hasFinisherSupport) actionEvidenceCount += 1;
  if (responseCredits >= 1) actionEvidenceCount += 1;
  let riskManagementEvidenceCount = 0;
  if (input.myDeathCount === 0) riskManagementEvidenceCount += 1;
  if (hasMeasuredIsolation && input.isolationIndex! < TACTICAL_THRESHOLDS.ISOLATION_CAUTION_INDEX) riskManagementEvidenceCount += 1;
  const winEvidenceCount = actionEvidenceCount > 0
    ? actionEvidenceCount + Math.min(1, riskManagementEvidenceCount)
    : 0;

  let winContributionBonus = 0;
  if (input.winPlace === 1 && winEvidenceCount >= 4) {
    winContributionBonus = 10;
    reasons.push("승리 기여 근거 4개 이상");
    contributionTypes.add("SURVIVAL_CONTROL");
  } else if (input.winPlace === 1 && winEvidenceCount >= 3) {
    winContributionBonus = 7;
    reasons.push("명확한 승리 기여");
    contributionTypes.add("SURVIVAL_CONTROL");
  } else if (input.winPlace === 1 && winEvidenceCount >= 2) {
    winContributionBonus = 4;
    reasons.push("승리 기여 근거 2개");
    contributionTypes.add("SURVIVAL_CONTROL");
  }

  if (input.reversalRate >= 80) {
    roleBonus += 3;
    reasons.push("불리한 교전 역전");
    contributionTypes.add("CLUTCH");
  }

  let riskPenalty = 0;
  if (isEarlyElimination(input)) {
    riskPenalty += 8;
    reasons.push("조기 사망 리스크 감경");
  }
  if (hasMeasuredIsolation && input.isolationIndex! >= 4.5) {
    riskPenalty += 6;
    reasons.push("고립 리스크 감경");
  }

  const impactBonus = Number(Math.max(0, firepowerBonus + winContributionBonus + roleBonus - riskPenalty).toFixed(1));
  const impactScore = Number((score + impactBonus).toFixed(1));

  return {
    impactScore,
    impactGrade: getImpactGrade(impactScore),
    impactBonus,
    impactReasons: reasons,
    contributionTypes: Array.from(contributionTypes),
  };
}

export function calcBenchmarkScoreDetails(input: MatchTierInput, isSolo: boolean): BenchmarkResult["breakdown"] {
  const survivalTime = finiteOr(input.survivalTime, 0);
  const myDeathCount = nonNegativeOr(input.myDeathCount);
  const rankPct = finiteOr(input.rankPct, 1);
  const pressureIndex = finiteOr(input.pressureIndex, 0);
  const teamWipes = nonNegativeOr(input.teamWipes);
  const isolationIndex = nonNegativeOr(input.isolationIndex);
  const winPlace = finiteOr(input.winPlace, Number.MAX_SAFE_INTEGER);

  if (survivalTime < 300) return { combat: 0, tactical: 0, survival: 0 };

  // 계산 4: 기회가 없어 측정되지 않은 항목(-1)은 모드별 관측 평균으로 채운다.
  // 계산 2·3은 정상 탈락 100%, 조기 탈락 30%를 넣어 기회 없음이 실패보다 높게 평가됐다.
  const opportunity = CALCULATION_4_OPPORTUNITY_DEFAULTS[isSolo ? "solo" : "team"];
  const safeInitiative = normalizeRate(input.initiativeRate, 45);
  const safeSuppRate = normalizeRate(input.suppRate, opportunity.suppRate);
  const safeReversal = normalizeRate(input.reversalRate, opportunity.reversalRate);

  const counterLatencyMs = finiteOr(input.counterLatencyMs, -1);
  const latencyScoreBase = counterLatencyMs < 0 ? opportunity.counterLatencyScore :
    Math.max(0, Math.min(10, ((3000 - counterLatencyMs) / 2000) * 10));

  let combatScore = 0;
  let tacticalScore = 0;
  let survivalScore = 0;

  if (isSolo) {
    const damageScore = rankPct <= 0.10 ? 25 : rankPct <= 0.25 ? 18 : rankPct <= 0.50 ? 12 : 5;
    const initiativeScore = Math.max(0, Math.min(15, (safeInitiative / 60) * 15)); // 70% -> 60% 완화
    combatScore = Number((damageScore + initiativeScore + latencyScoreBase).toFixed(1));

    const pressureScore = Math.max(0, Math.min(10, (pressureIndex / 5) * 10));
    const reversalScore = Math.max(0, Math.min(5, (safeReversal / 100) * 5));
    tacticalScore = Number((pressureScore + reversalScore).toFixed(1));

    // [V69.0] 솔로 생존 점수 개편 (사망페이즈/생존시간 중복 해소 및 맵 크기 왜곡 방지)
    const safeSurvivalRankPct = Math.max(0, Math.min(1, finiteOr(input.survivalRankPct, 1)));
    const rankScore = Math.max(0, Math.min(30, (1 - safeSurvivalRankPct) * 30));
    const top10Score = winPlace <= 10 ? 5 : 0;
    survivalScore = Number((rankScore + top10Score).toFixed(1));

  } else {
    const damageScore = rankPct <= 0.10 ? 20 : rankPct <= 0.25 ? 15 : rankPct <= 0.50 ? 10 : 5;
    const initiativeScore = Math.max(0, Math.min(10, (safeInitiative / 60) * 10)); // 70% -> 60% 완화
    combatScore = Number((damageScore + initiativeScore + latencyScoreBase).toFixed(1));

    const pressureScore = Math.max(0, Math.min(10, (pressureIndex / 5) * 10));
    const suppCount = nonNegativeOr(input.suppCount);
    const suppressionScore = Math.min(5, suppCount / 1.2); // 10회 -> 6회 완화
    const teamScore = knockResponsePoints(input.knockResponse?.credits, input.teamMode)
      + (safeSuppRate / 100) * 2 + Math.min(3, teamWipes * 1.5);
    const reversalScore = Math.max(0, Math.min(5, (safeReversal / 100) * 5));
    
    const rawTactical = pressureScore + suppressionScore + teamScore + reversalScore;

    // [V68.0] 스쿼드 모드 고립 지수 페널티 차감 (솔로 제외)
    const isolationPenalty = isolationIndex > TACTICAL_THRESHOLDS.ISOLATION_PENALTY_INDEX
      ? Math.min(3, (isolationIndex - TACTICAL_THRESHOLDS.ISOLATION_PENALTY_INDEX) * 2) : 0;
    
    tacticalScore = Number(Math.max(0, rawTactical - isolationPenalty).toFixed(1));

    // [V69.0] 스쿼드 생존 점수 개편 (생존 순위 비율 20점 + 기절 후 생존 관리력 5점)
    const safeSurvivalRankPct = Math.max(0, Math.min(1, finiteOr(input.survivalRankPct, 1)));
    const rankScore = Math.max(0, Math.min(20, (1 - safeSurvivalRankPct) * 20));
    let groggyScore = 5;
    const myKnockCount = nonNegativeOr(input.myKnockCount);
    if (myKnockCount > 0) {
      const knockSurvivalRate = 1 - (myDeathCount / myKnockCount);
      groggyScore = Math.max(0, Math.min(5, knockSurvivalRate * 5));
    } else if (myDeathCount === 1) {
      groggyScore = 0; // 한 번도 기절 없이 바로 즉사한 경우
    }
    survivalScore = Number((rankScore + groggyScore).toFixed(1));
  }

  return {
    combat: normalizeScore(combatScore),
    tactical: normalizeScore(tacticalScore),
    survival: normalizeScore(survivalScore),
  };
}

/** 경기 점수(0~100)를 13단계 티어로 바꾼다. 300초 미만 경기(점수 0, 티어 없음)는 호출 전에 거른다. */
export function tierFromBenchmarkScore(totalScore: number): string {
  if (totalScore >= 90) return 'S+';
  if (totalScore >= 82) return 'S';
  if (totalScore >= 75) return 'A+';
  if (totalScore >= 68) return 'A';
  if (totalScore >= 60) return 'A-';
  if (totalScore >= 52) return 'B+';
  if (totalScore >= 44) return 'B';
  if (totalScore >= 36) return 'B-';
  if (totalScore >= 28) return 'C+';
  if (totalScore >= 20) return 'C';
  if (totalScore >= 12) return 'C-';
  if (totalScore >= 6) return 'D+';
  if (totalScore >= 3) return 'D';
  return 'D-';
}

/**
 * 세분화된 13단계 티어 판정 (S ~ D-)
 */
export function getBenchmarkTier(input: MatchTierInput, isSolo: boolean): BenchmarkResult {
  if (input.survivalTime < 300) {
    return {
      tier: null,
      score: 0,
      breakdown: { combat: 0, tactical: 0, survival: 0 },
      impactScore: 0,
      impactGrade: "NORMAL",
      impactBonus: 0,
      impactReasons: [],
      contributionTypes: [],
    };
  }

  const breakdown = calcBenchmarkScoreDetails(input, isSolo);
  const totalScore = normalizeScore(breakdown.combat + breakdown.tactical + breakdown.survival);
  const impact = getImpactAnalysis(input, isSolo, totalScore);

  const tier = tierFromBenchmarkScore(totalScore);

  return {
    tier,
    score: totalScore,
    breakdown,
    ...impact,
  };
}

/**
 * 세부 티어를 벤치마크 조회용 베이스 티어(S, A, B, C, D)로 변환
 */
export function getBaseTier(tier: string | null): string {
  if (!tier) return 'C';
  if (tier === 'S+' || tier === 'S') return 'S';
  if (tier.startsWith('A')) return 'A';
  if (tier.startsWith('B')) return 'B';
  if (tier.startsWith('C')) return 'C';
  if (tier.startsWith('D')) return 'D';
  return 'C';
}

/**
 * 평균 점수 기반 사용자 대표 티어 추정
 */
/**
 * 티어 점수 경계값 정의
 */
export const TIER_THRESHOLDS = [
  { tier: 'S+', min: 90 },
  { tier: 'S', min: 82 },
  { tier: 'A+', min: 75 },
  { tier: 'A', min: 68 },
  { tier: 'A-', min: 60 },
  { tier: 'B+', min: 52 },
  { tier: 'B', min: 44 },
  { tier: 'B-', min: 36 },
  { tier: 'C+', min: 28 },
  { tier: 'C', min: 20 },
  { tier: 'C-', min: 12 },
  { tier: 'D+', min: 6 },
  { tier: 'D', min: 3 },
  { tier: 'D-', min: 0 },
];

/**
 * 평균 점수 기반 사용자 대표 티어 추정
 */
export function estimateUserTier(avgScore: number): string {
  const found = TIER_THRESHOLDS.find(t => avgScore >= t.min);
  return found ? found.tier : 'D-';
}

/**
 * 다음 티어까지 필요한 점수 정보 조회
 */
export function getNextTierInfo(currentScore: number) {
  const currentTier = estimateUserTier(currentScore);
  if (currentTier === 'S+') return null;

  const currentIndex = TIER_THRESHOLDS.findIndex(t => t.tier === currentTier);
  if (currentIndex <= 0) return null;

  const nextTier = TIER_THRESHOLDS[currentIndex - 1];
  return {
    tier: nextTier.tier,
    needed: Number((nextTier.min - currentScore).toFixed(1))
  };
}

/** 점수와 코칭에서 함께 쓰는 조기 탈락 기준. 누락된 관측값은 판정을 보류한다. */
export function isEarlyElimination(input: { survivalTime: number | null; deathPhase: number | null; myDeathCount: number | null }): boolean | null {
  if (input.survivalTime !== null && input.survivalTime < 600) return true;
  if (input.myDeathCount !== null && input.myDeathCount > 0 && input.deathPhase !== null && input.deathPhase <= 3) return true;
  if (input.survivalTime === null || input.myDeathCount === null || (input.myDeathCount > 0 && input.deathPhase === null)) return null;
  return false;
}
