import { describe, expect, it } from "vitest";
import {
  classifyRole as classifyRoleWithTables,
  countRoleEvidenceMatches,
  extractRoleMetrics,
  PRIMARY_MIN_PERCENTILE,
  type ClassifyRoleOptions,
} from "@/lib/pubg-analysis/roleClassifier";
import {
  percentileFromQuantiles,
  ROLE_REFERENCE_PERCENTILES,
  ROLE_REFERENCE_QUANTILES,
  ROLE_SCORE_QUANTILES,
  type RoleMetricKey,
  type RoleReferenceTables,
  type RoleScoreKey,
} from "@/lib/pubg-analysis/roleReference";

// 팀 피해 지표는 테스트에서 공정 분담 배수(avgTeamDamageShareFair) 값으로 넣고, 표 단위는 v1 표를 그대로 쓴다.
// 구버전 기준표(v1, p5~p95)로 판정 규칙을 고정한다. 운영 표는 재산출로 바뀌므로 규칙 테스트는 이 표를 쓰고,
// 운영 표의 불변식은 아래 "reference percentile" 블록에서만 확인한다. 상단 꼬리는 p95에서 끝나므로 97.5에서 뭉친다.
const LEGACY_METRIC_QUANTILES: Record<RoleMetricKey, readonly number[]> = {
  initiative: [22.581, 28.571, 36.364, 41.667, 45.455, 50, 54, 58.333, 62.5, 68.836, 75],
  reactionSec: [1.043, 1.245, 1.611, 1.911, 2.061, 2.196, 2.364, 2.543, 2.803, 3, 3],
  duelWin: [33.333, 43.478, 53.846, 60.87, 65.517, 70, 73.684, 78.374, 82.353, 87.5, 91.667],
  reversal: [0, 0, 0, 4.348, 9.091, 12.5, 15.385, 20, 25, 33.333, 40],
  longShare: [0, 0, 1.692, 4.754, 7.516, 10.315, 13.388, 16.805, 21.52, 27.939, 33.912],
  shortShare: [18.633, 24.045, 31.85, 37.317, 43.254, 48.952, 54.19, 59.825, 68.195, 77.985, 85.509],
  maxHitDist: [73.6, 132.4, 206.2, 254.8, 293.4, 330, 366, 407, 452, 516, 572.4],
  rescueRate: [0, 0, 7.143, 11.538, 15.628, 20, 23.529, 28.571, 33.333, 44.444, 53.846],
  tradeRate: [0, 0, 0, 0, 4.167, 6.667, 9.091, 11.765, 14.286, 20, 25],
  tradeSec: [3.641, 5.186, 7.433, 8.943, 10.825, 12.168, 13.472, 14.725, 16.96, 19.812, 23.213],
  pressure: [0.933, 1.354, 1.915, 2.408, 2.871, 3.383, 3.829, 4.349, 4.91, 5.774, 6.362],
  placement: [34.23, 41.857, 50.3, 56.894, 62.245, 67.302, 72.334, 77.778, 84.853, 93.333, 97.619],
  edgePerMatch: [0.08, 0.767, 2.5, 3.98, 5.313, 6.833, 8.667, 10.5, 13, 16.86, 20.683],
  // v1 표에는 없던 지표다. 규칙 검증용 합성 표로 채운다(경기당 피해량, 단위 점).
  earlyDamagePerMatch: [0, 0, 0, 20, 40, 60, 80, 100, 120, 150, 200],
  shortDamagePerMatch: [0, 0, 20, 40, 60, 80, 100, 120, 150, 200, 300],
  baitPerMatch: [0, 0, 0.2, 0.333, 0.333, 0.5, 0.667, 0.7, 1, 1.333, 1.667],
  supportPerMatch: [0, 0, 0, 0.2, 0.3, 0.333, 0.444, 0.667, 0.796, 1, 1.333],
  utilityHitsPerMatch: [0, 0, 0, 0.2, 0.333, 0.5, 0.667, 1, 1.6, 2.667, 4],
  lethalPerMatch: [0.167, 0.333, 0.7, 1, 1.4, 1.75, 2.187, 2.667, 3.333, 4.333, 5.533],
  teamDamageShare: [12.337, 15.888, 21.333, 25.333, 29.333, 32.4, 36, 40.735, 46.18, 56.27, 69.333],
  focusFirePerMatch: [0, 0.167, 0.667, 1.333, 2, 2.778, 3.667, 4.667, 6.218, 8.667, 10.833],
  assistShare: [0, 8.333, 16.667, 22.195, 26.667, 31.25, 36.364, 41.408, 50, 60, 66.667],
};
const LEGACY_SCORE_QUANTILES: Record<RoleScoreKey, readonly number[]> = {
  pointMan: [12.13, 19.37, 29.11, 36.41, 42.8, 49.65, 56.32, 63.41, 71.18, 80.07, 85.95],
  phantomOverwatch: [6.74, 9.33, 20.04, 33.76, 43.1, 51.59, 58.92, 67.38, 75.88, 83.99, 89.79],
  executor: [10.71, 14.94, 25.91, 34.28, 42.42, 48.98, 56.27, 64.35, 75.36, 85.88, 92.07],
  shield: [7.77, 7.77, 19.94, 30.08, 40.09, 51.53, 60.06, 70.46, 78.01, 90, 94.89],
  avenger: [17.84, 17.84, 17.84, 17.84, 31.05, 45.19, 54.24, 62.11, 68.49, 76.05, 82.28],
  zoneController: [11.53, 17.95, 26.96, 35.26, 42.3, 50.26, 58.1, 65.55, 73.04, 81.04, 86.31],
  dropPredator: [8.76, 8.76, 20.03, 30.02, 40.02, 50.02, 60.01, 70.01, 80.01, 90, 95],
  decoy: [9.24, 15.9, 26.25, 36.85, 41.46, 50.45, 56.03, 66.4, 74.81, 83.94, 89.01],
  grenadier: [7.83, 11.66, 23.94, 31.47, 40, 48.96, 58.49, 68.14, 77.96, 87.48, 93.1],
  brawler: [5.03, 10.03, 20.03, 30.02, 40.02, 50.02, 60.01, 70.01, 80.01, 90, 95],
  mainGun: [5.06, 10.19, 19.98, 29.94, 39.99, 50, 59.77, 70.01, 80.03, 90.03, 95.01],
  crossfire: [4.71, 13.03, 24.56, 34.02, 42.46, 50.32, 57.3, 64.56, 73.06, 82.88, 88.68],
};
const LEGACY_REFERENCE_TABLES: RoleReferenceTables = {
  levels: [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95],
  metrics: LEGACY_METRIC_QUANTILES,
  scores: LEGACY_SCORE_QUANTILES,
};
const classifyRole = (stats: any, bench: any, tier: string, options: ClassifyRoleOptions = {}) =>
  classifyRoleWithTables(stats, bench, tier, { referenceTables: LEGACY_REFERENCE_TABLES, ...options });


// ai-summary route의 aggregateMatches 결과 형식을 따른다(측정 불가 값은 "측정 불가" 문자열 또는 null).
// 기본 입력은 아무 지표도 판정할 수 없는 상태다.
const BASE = {
  mLen: 1,
  modeDistribution: { main: "squad" },
  avgReactionLatency: "측정 불가",
  avgBackupLatency: "측정 불가",
  userInitiativeRate: null,
  totalInitiativeAttempts: 0,
  totalInitiativeSuccess: 0,
  avgDuelWinRate: null,
  totalDuelWins: 0,
  totalDuelLosses: 0,
  userReversalRate: null,
  totalReversalAttempts: 0,
  totalDistanceDamage: { short: 0, mid: 0, long: 0 },
  totalMaxHitDist: null,
  totalTeammateKnocks: 0,
  totalRevCount: 0,
  totalSmokeRescues: 0,
  totalTradeKills: 0,
  avgPressureIndex: null,
  avgPlacementPct: null,
  totalEdgePlay: null,
  goldenTimeAvg: { early: 0, mid1: 0, mid2: 0, late: 0 },
  totalBaitCount: null,
  totalSuppCount: null,
  totalUtilityHits: null,
  totalLethalThrows: null,
  avgTeamDamageShareFair: null,
  totalFocusFireCount: null,
  killContribFinal: { solo: 0, cleanup: 0, assist: 0 },
  totalRidingShotKnocks: 0,
  totalRidingShotKills: 0,
  totalLeadShotKnocks: 0,
  totalLeadShotKills: 0,
  vehicleCombatMatchCount: 0,
  weaponStatsFinal: {},
  weaponMatchCount: {},
};

const classify = (overrides: Record<string, unknown> = {}, tier = "B") => classifyRole({ ...BASE, ...overrides }, {}, tier);

// 기준 분포 95백분위를 넘는 값(백분위 97.5).
const STRONG_EXECUTOR = { avgDuelWinRate: 95, totalDuelWins: 19, totalDuelLosses: 1, userReversalRate: 50, totalReversalAttempts: 4 };
// 선제 19승 1패(20회)는 Wilson 하한이 약 76으로 기준 상단에 든다.
const STRONG_POINT_MAN = { userInitiativeRate: 95, totalInitiativeAttempts: 20, totalInitiativeSuccess: 19, avgReactionLatency: "0.90s" };
// 기준 분포 중앙값(백분위 50).
const MEDIAN_EXECUTOR = { avgDuelWinRate: 70, totalDuelWins: 7, totalDuelLosses: 3, userReversalRate: 12.5, totalReversalAttempts: 8 };

describe("reference percentile", () => {
  // 합성 표로 보간·꼬리·동점 규칙을 고정한다. 운영 표 값은 재산출에 따라 바뀌므로 여기서 쓰지 않는다.
  const levels = [5, 25, 50, 75, 95, 99, 100];

  it("interpolates between quantile levels and clamps below the observed minimum", () => {
    const quantiles = [0, 10, 20, 30, 40, 50, 60];
    expect(percentileFromQuantiles(quantiles, 20, levels)).toBe(50);
    expect(percentileFromQuantiles(quantiles, 15, levels)).toBeCloseTo(37.5, 10);
    expect(percentileFromQuantiles(quantiles, -1, levels)).toBe(2.5);
  });

  it("separates values above the old p95 ceiling instead of pinning them to 97.5", () => {
    const quantiles = [0, 10, 20, 30, 40, 50, 60];
    // p95(40)~p99(50)~p100(60) 구간은 서로 다른 백분위로 구분된다.
    expect(percentileFromQuantiles(quantiles, 45, levels)).toBeCloseTo(97, 10);
    expect(percentileFromQuantiles(quantiles, 55, levels)).toBeCloseTo(99.5, 10);
    expect(percentileFromQuantiles(quantiles, 45, levels)).not.toBe(97.5);
    // 기준 최댓값을 넘는 값은 최상위다.
    expect(percentileFromQuantiles(quantiles, 61, levels)).toBe(100);
  });

  it("uses the middle of a tied block such as many zero values", () => {
    const zeros = [0, 0, 0, 4, 9, 12, 20];
    expect(percentileFromQuantiles(zeros, 0, levels)).toBe(25);
  });

  it("keeps the operating tables aligned with their percentile levels", () => {
    for (const table of [...Object.values(ROLE_REFERENCE_QUANTILES), ...Object.values(ROLE_SCORE_QUANTILES)]) {
      expect(table).toHaveLength(ROLE_REFERENCE_PERCENTILES.length);
      for (let index = 1; index < table.length; index++) expect(table[index]).toBeGreaterThanOrEqual(table[index - 1]);
    }
  });
});

describe("role metric extraction", () => {
  it("withholds metrics below their minimum opportunities", () => {
    const metrics = extractRoleMetrics({
      ...BASE,
      avgDuelWinRate: 100, totalDuelWins: 2, totalDuelLosses: 0,
      userInitiativeRate: 100, totalInitiativeAttempts: 2, totalInitiativeSuccess: 2,
      totalTeammateKnocks: 2, totalRevCount: 2,
      totalDistanceDamage: { short: 200, mid: 0, long: 0 },
      killContribFinal: { solo: 1, cleanup: 0, assist: 1 },
    });
    expect(metrics).toMatchObject({ duelWin: null, initiative: null, rescueRate: null, tradeRate: null, shortShare: null, longShare: null, assistShare: null });
  });

  it("converts totals into shares and per-match rates", () => {
    const metrics = extractRoleMetrics({
      ...BASE,
      mLen: 4,
      totalTeammateKnocks: 4, totalRevCount: 1, totalSmokeRescues: 1, totalTradeKills: 1,
      totalDistanceDamage: { short: 300, mid: 100, long: 100 },
      totalEdgePlay: 8, totalUtilityHits: 2, avgBackupLatency: "12.50s",
      goldenTimeAvg: { early: 50, mid1: 25, mid2: 25, late: 0 },
      killContribFinal: { solo: 3, cleanup: 0, assist: 1 },
    });
    expect(metrics).toMatchObject({
      rescueRate: 25, tradeRate: 25, shortShare: 60, longShare: 20, edgePerMatch: 2,
      utilityHitsPerMatch: 0.5, tradeSec: 12.5, earlyDamagePerMatch: 50, assistShare: 25,
    });
  });
});

describe("role selection", () => {
  it("reports insufficient evidence when no metric can be judged", () => {
    const result = classify();
    expect(result).toMatchObject({ primaryRole: "insufficient", secondaryRole: null, title: "전술 분석 중", evidence: [], badges: [] });
  });

  it("picks the role that stands out against other players and explains it", () => {
    const result = classify(STRONG_EXECUTOR);
    expect(result).toMatchObject({ primaryRole: "executor", secondaryRole: null, title: "결투의 제왕", roleLabel: "처형자 (Executor)" });
    expect(result.scores.executor).toBe(97.5);
    expect(result.scores.pointMan).toBeNull();
    expect(result.evidence).toEqual(["1:1 승률 상위 3%", "역전 승률 상위 3%"]);
  });

  it("does not put the tier into the title", () => {
    expect(classify(STRONG_EXECUTOR, "S+").title).toBe(classify(STRONG_EXECUTOR, "C").title);
    expect(classify(STRONG_EXECUTOR, "S+").overallTier).toBe("S+");
  });

  it("does not apply the composite point-man distribution to initiative alone", () => {
    const result=classify({...STRONG_POINT_MAN,avgReactionLatency:"측정 불가"});
    expect(result.scores.pointMan).toBeNull();
    expect(result.primaryRole).not.toBe("pointMan");
    expect(result.evidence.join(" ")).not.toMatch(/반격/);
  });

  it("describes observed initiative and reply without claiming first fire", () => {
    const result=classify(STRONG_POINT_MAN);
    expect(result.description).toContain('선제 타격');
    expect(result.description).not.toMatch(/먼저 쏘|반사신경/);
    const withheld=classify({...STRONG_EXECUTOR,...STRONG_POINT_MAN,avgReactionLatency:'측정 불가'});
    expect(withheld.scores.pointMan).toBeNull();
    expect(withheld.primaryRole).not.toBe('pointMan');
    expect(withheld.secondaryRole).not.toBe('pointMan');
    expect(withheld.title).not.toMatch(/선봉/);
  });

  it("treats a faster reaction as better", () => {
    expect(classify(STRONG_POINT_MAN).scores.pointMan).toBe(97.5);
    expect(classify({ ...STRONG_POINT_MAN, userInitiativeRate: null, totalInitiativeAttempts: 0, totalInitiativeSuccess: 0 }).scores.pointMan).toBeNull();
    // 지표 백분위 5는 선봉대 역할 점수 분포의 5백분위(12.13)보다 낮다.
    expect(classify({ userInitiativeRate: 0, totalInitiativeAttempts: 10, totalInitiativeSuccess: 0, avgReactionLatency: "3.00s" }).scores.pointMan).toBe(2.5);
  });

  it("uses a combo title only when both roles are strong, regardless of order", () => {
    const combo = classify({ ...STRONG_EXECUTOR, ...STRONG_POINT_MAN });
    expect(combo.title).toBe("선봉의 심판자");
    expect(combo.secondaryRole).not.toBeNull();
    expect(combo.roleLabel).toContain("보조:");

    const single = classify({ ...STRONG_EXECUTOR, userInitiativeRate: 50, totalInitiativeAttempts: 10, totalInitiativeSuccess: 5, avgReactionLatency: "2.196s" });
    expect(single).toMatchObject({ primaryRole: "executor", secondaryRole: null, title: "결투의 제왕" });
  });

  it("falls back to balanced when no role reaches the 70th percentile", () => {
    const result = classify(MEDIAN_EXECUTOR);
    expect(result).toMatchObject({ primaryRole: "balanced", title: "균형형 전술가", secondaryRole: null, evidence: [] });
  });

  it("names a field commander when six roles are strong but none dominates", () => {
    // 각 지표를 기준 분포 80백분위 값으로 맞춘다.
    const result = classify({
      avgDuelWinRate: 82.353, totalDuelWins: 8, totalDuelLosses: 2, userReversalRate: 25, totalReversalAttempts: 4,
      // 선제 656승 1000회는 Wilson 하한이 약 62.6이다(기존 비율 62.5와 같은 자리).
      userInitiativeRate: 65.6, totalInitiativeAttempts: 1000, totalInitiativeSuccess: 656, avgReactionLatency: "1.611s",
      avgPressureIndex: 4.91, avgPlacementPct: 84.853, totalEdgePlay: 13,
      totalUtilityHits: 1.6, totalLethalThrows: 3.333,
      totalDistanceDamage: { short: 681.95, mid: 318.05, long: 0 },
      avgTeamDamageShareFair: 46.18,
    });
    expect(result).toMatchObject({ primaryRole: "fieldCommander", title: "육각형 플레이어", secondaryRole: null });
    expect(result.scores.fieldCommander!).toBeGreaterThan(75);
    expect(result.scores.fieldCommander!).toBeLessThan(95);
    expect(result.evidence).toHaveLength(2);
  });

  it("does not judge team-only roles in solo mode", () => {
    const rescues = { totalTeammateKnocks: 6, totalRevCount: 6, totalTradeKills: 3, avgTeamDamageShareFair: 80 };
    expect(classify(rescues).scores).toMatchObject({ shield: 97.5, mainGun: 97.5 });
    const solo = classify({ ...rescues, modeDistribution: { main: "solo" } });
    expect(solo.scores).toMatchObject({ shield: null, avenger: null, mainGun: null, decoy: null, crossfire: null });
    expect(solo.primaryRole).toBe("insufficient");
  });
});

describe("weakness and badges", () => {
  it("reports the weakest metric only when it is in the bottom 20%", () => {
    expect(classify({ ...STRONG_POINT_MAN, avgDuelWinRate: 30, totalDuelWins: 3, totalDuelLosses: 7 }).weakness)
      .toBe("1:1 승률 기록이 다른 플레이어 대비 하위 3%입니다.");
    expect(classify({ ...STRONG_POINT_MAN, ...MEDIAN_EXECUTOR }).weakness).toBeNull();
  });

  it("does not call a low revive or revenge rate a weakness", () => {
    const result = classify({ ...STRONG_POINT_MAN, ...MEDIAN_EXECUTOR, totalTeammateKnocks: 12, totalRevCount: 0, totalTradeKills: 0 });
    expect(result.scores.shield).toBeLessThan(20);
    expect(result.weakness).toBeNull();
  });

  it("adds vehicle and signature weapon badges without replacing the role title", () => {
    const result = classify({
      ...STRONG_EXECUTOR,
      totalRidingShotKnocks: 2, totalLeadShotKills: 1, vehicleCombatMatchCount: 2,
      mLen: 4, weaponStatsFinal: { WeapM416_C: { kills: 4, dbnos: 0 } }, weaponMatchCount: { WeapM416_C: 3 },
    });
    expect(result.title).toBe("결투의 제왕");
    expect(result.badges).toEqual(["차량 교전", "M416 주력"]);
    expect(classify({ ...STRONG_EXECUTOR, totalRidingShotKnocks: 3, vehicleCombatMatchCount: 1 }).badges).toEqual([]);
  });
});

describe("signature weapon", () => {
  const weaponOf = (weaponStatsFinal: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    classify({ weaponStatsFinal, ...extra });

  it("reports no weapon record when stats are missing or every weapon is ignored", () => {
    expect(weaponOf({}).signatureWeapon).toBe("무기 기록 없음");
    expect(weaponOf({}).signatureWeaponStats).toEqual({ kills: 0, dbnos: 0, consistency: 0, isReliable: false });
    const ignored = weaponOf({ WeapSmokeBomb_C: { kills: 5 }, None: { kills: 9 } });
    expect(ignored.signatureWeapon).toBe("무기 기록 없음");
    expect(ignored.signatureWeaponStats).toEqual({ kills: 0, dbnos: 0, consistency: 0, isReliable: false });
    // 대체 이름은 배지로 쓰지 않는다
    expect(ignored.badges).toEqual([]);
  });

  it("orders three weapons by kills x2 plus knocks", () => {
    const result = weaponOf({
      WeapAKM_C: { kills: 1, dbnos: 4 },
      WeapM416_C: { kills: 3, dbnos: 1 },
      WeapK2_C: { kills: 2, dbnos: 2 },
    });
    expect(result.signatureWeapon).toBe("M416");
    expect(weaponOf({ WeapAKM_C: { dbnos: 7 }, WeapM416_C: { kills: 3 } }).signatureWeapon).toBe("AKM");
  });

  it("defaults missing kill and knock counts to zero", () => {
    expect(weaponOf({ WeapM416_C: { kills: 1 } }).signatureWeaponStats).toMatchObject({ kills: 1, dbnos: 0 });
    expect(weaponOf({ WeapM416_C: { dbnos: 1 } }).signatureWeaponStats).toMatchObject({ kills: 0, dbnos: 1 });
  });

  it("ranks weapons by kills x2 plus knocks and maps the display name", () => {
    const result = weaponOf({ WeapAKM_C: { kills: 2, dbnos: 3 }, WeapM416_C: { kills: 4, dbnos: 0 } });
    expect(result.signatureWeapon).toBe("M416");
    expect(result.signatureWeaponStats).toMatchObject({ kills: 4, dbnos: 0 });
    expect(weaponOf({ WeapAKM_C: { kills: 2, dbnos: 5 }, WeapM416_C: { kills: 4, dbnos: 0 } }).signatureWeapon).toBe("AKM");
  });

  it("strips the item prefix for unmapped weapons", () => {
    expect(weaponOf({ Item_Weapon_Newgun_C: { kills: 1 } }).signatureWeapon).toBe("Newgun");
  });

  it.each([
    ["BP_Custom_C"], ["SomeVehicle"], ["Uaz_A_01_C"], ["Dacia_A_01_v2_C"], ["Coupe_RB"], ["Mirado_A"],
    ["Pony_Coupe"], ["Porter_C"], ["Zima_C"], ["BRDM_C"], ["Motorcycle_C"], ["Motorbike_C"], ["PickupTruck_A_01_C"],
    ["다시아"], ["uaz"], ["쿠페 RB"], ["오토바이"], ["지마"], ["포터"], ["포니 쿠페"], ["미라도"], ["툭툭"], ["로니"],
    ["픽업트럭"], ["brdm"], ["보급 트럭"], ["아쿠아레일"], ["보트"], ["차량"],
  ])("labels vehicle kills by %s as roadkill hunter", (id) => {
    expect(weaponOf({ [id]: { kills: 1 } }).signatureWeapon).toBe("고라니 사냥꾼");
  });

  it.each([
    ["ProjX_C"], ["Grenade_Shell"], ["Molotov_Fire"], ["custom_grenade"], ["custom_molotov"], ["WeapC4_C"],
    ["custom_smokebomb"], ["custom_flashbang"],
  ])("labels throwable kills by %s as demolition expert", (id) => {
    expect(weaponOf({ [id]: { kills: 1 } }).signatureWeapon).toBe("폭파 전문가");
  });

  it("labels unknown weapon kills as the dark assassin", () => {
    expect(weaponOf({ Unknown: { kills: 1 } }).signatureWeapon).toBe("어둠의 암살자");
  });

  it("measures consistency from used matches and requires score 6 and 50% for reliability", () => {
    const stats = (kills: number, dbnos: number, used: number | undefined, mLen: number) =>
      weaponOf({ WeapM416_C: { kills, dbnos } }, { mLen, weaponMatchCount: used === undefined ? {} : { WeapM416_C: used } }).signatureWeaponStats;
    expect(stats(3, 0, 5, 10)).toEqual({ kills: 3, dbnos: 0, consistency: 50, isReliable: true });
    expect(stats(2, 1, 5, 10)).toMatchObject({ isReliable: false });
    expect(stats(2, 2, 5, 10)).toMatchObject({ isReliable: true });
    expect(stats(0, 6, 5, 10)).toMatchObject({ isReliable: true });
    expect(stats(3, 0, 4, 10)).toEqual({ kills: 3, dbnos: 0, consistency: 40, isReliable: false });
    expect(stats(3, 0, undefined, 4)).toMatchObject({ consistency: 25 });
  });
});


describe("role verdict explanation", () => {
  // 경기당 초반 피해량 하나로 정해지는 핫드랍 약탈자 점수를 원하는 원점수로 맞춘다.
  const earlyDamageForRoleScore = (target: number) => {
    let low = 0;
    let high = 400;
    for (let step = 0; step < 80; step++) {
      const mid = (low + high) / 2;
      const score = percentileFromQuantiles(LEGACY_SCORE_QUANTILES.dropPredator, percentileFromQuantiles(LEGACY_METRIC_QUANTILES.earlyDamagePerMatch, mid, LEGACY_REFERENCE_TABLES.levels), LEGACY_REFERENCE_TABLES.levels);
      if (score < target) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };
  const withEarlyDamage = (amount: number) => ({ goldenTimeAvg: { early: amount, mid1: 1000, mid2: 0, late: 0 } });

  it("judges the 83 threshold before rounding and does not show the boundary as 83", () => {
    const threshold = PRIMARY_MIN_PERCENTILE;
    const below = classify(withEarlyDamage(earlyDamageForRoleScore(threshold - 0.04)));
    // 표시용 점수는 소수 첫째 자리(반올림)지만 원점수 82.96은 칭호 기준에 못 미친다.
    expect(below.scores.dropPredator).toBe(83);
    expect(below.primaryRole).toBe("balanced");
    expect(below.verdict.kind).toBe("below_threshold");
    expect(below.verdict.topRole).toMatchObject({ role: "dropPredator" });
    expect(below.verdict.detail).toContain(`핫드랍 약탈자 ${(threshold - 0.04).toFixed(2)}`);
    expect(below.verdict.detail).not.toMatch(/83\.0\b/);

    const above = classify(withEarlyDamage(earlyDamageForRoleScore(threshold + 0.01)));
    expect(above).toMatchObject({ primaryRole: "dropPredator", title: "핫존의 포식자" });
    expect(above.verdict).toMatchObject({ kind: "confirmed", headline: "", detail: "", note: "", observations: [] });
  });

  it("averages the share and the per-match amount for brawler and judges the boundary on the mean", () => {
    // 근거리 피해 비중과 경기당 근거리 피해량의 평균 백분위가 기준 점수 경계를 넘을 때만 칭호를 준다.
    const shortForMean = (target: number) => {
      let low = 0;
      let high = 300;
      for (let step = 0; step < 80; step++) {
        const mid = (low + high) / 2;
        const share = percentileFromQuantiles(LEGACY_METRIC_QUANTILES.shortShare, (100 * mid) / 300, LEGACY_REFERENCE_TABLES.levels);
        const amount = percentileFromQuantiles(LEGACY_METRIC_QUANTILES.shortDamagePerMatch, mid, LEGACY_REFERENCE_TABLES.levels);
        const score = percentileFromQuantiles(LEGACY_SCORE_QUANTILES.brawler, (share + amount) / 2, LEGACY_REFERENCE_TABLES.levels);
        if (score < target) low = mid;
        else high = mid;
      }
      return (low + high) / 2;
    };
    const statsWith = (short: number) => ({ mLen: 1, totalDistanceDamage: { short, mid: 300 - short, long: 0 } });
    const below = classify(statsWith(shortForMean(PRIMARY_MIN_PERCENTILE - 0.04)));
    expect(below.primaryRole).toBe("balanced");
    expect(below.verdict.topRole).toMatchObject({ role: "brawler" });
    const above = classify(statsWith(shortForMean(PRIMARY_MIN_PERCENTILE + 0.01)));
    expect(above).toMatchObject({ primaryRole: "brawler", title: "난전의 지배자" });
  });

  it("keeps confirmed titles and their text unchanged", () => {
    const result = classify(STRONG_EXECUTOR);
    expect(result).toMatchObject({ primaryRole: "executor", title: "결투의 제왕", roleLabel: "처형자 (Executor)" });
    expect(result.verdict.kind).toBe("confirmed");
    expect(result.verdict.topRole).toEqual({ role: "executor", score: 97.5 });
  });

  it("explains missing records separately from roles that were judged below the threshold", () => {
    const none = classify({ mLen: 3 });
    expect(none.primaryRole).toBe("insufficient");
    expect(none.verdict).toMatchObject({ kind: "insufficient", judgedRoles: 0, totalRoles: 12, topRole: null, headline: "판정할 기록 부족" });
    expect(none.verdict.detail).toBe("점수 상위 3판에서 칭호를 판정할 만큼 기록이 쌓인 역할이 없습니다.");
    expect(none.verdict.note).toBe("판정에 필요한 기록이 부족하거나 없는 역할 12개는 판정하지 않았습니다.");
    expect(none.verdict.detail).not.toMatch(/기준 85|못 미쳤/);

    const median = classify(MEDIAN_EXECUTOR);
    expect(median.primaryRole).toBe("balanced");
    expect(median.verdict).toMatchObject({ kind: "below_threshold", judgedRoles: 1, headline: "뚜렷한 대표 역할 없음" });
    expect(median.verdict.label).toBe("칭호 기준 미달 · 판정 역할 1/12");
    expect(median.verdict.detail).toContain("처형자 51.4");
    expect(median.verdict.detail).toBe("점수 상위 1판에서 판정한 역할 1개도 역할별 칭호 기준 83점(기준 표본에서 역할 하나가 상위 17% 수준)에 못 미쳤습니다(최고: 처형자 51.4).");
    expect(median.verdict.note).toBe("판정에 필요한 기록이 부족하거나 없는 역할 11개는 판정하지 않았습니다.");
    // 기존 균형형 설명의 "여러 상황을 고르게 경험" 같은 근거 없는 문구를 쓰지 않는다.
    expect(`${median.verdict.detail} ${median.verdict.note}`).not.toMatch(/고르게/);
  });

  it("separates roles waiting for a comparison reference from roles with too few records", () => {
    const pending = classifyRole({ ...BASE, ...STRONG_POINT_MAN, ...MEDIAN_EXECUTOR }, {}, "B", { pendingReferenceMetrics: ["reactionSec"] });
    expect(pending.scores.pointMan).toBeNull();
    expect(pending.primaryRole).toBe("balanced");
    expect(pending.verdict.unjudged).toEqual({ notEnoughRecords: 10, referencePending: 1, soloExcluded: 0 });
    expect(pending.verdict.note).toContain("비교 기준이 아직 준비되지 않은 역할 1개");
    // 선제 타격 기록도 부족하면 비교 기준 준비 중 하나만 원인인 것처럼 세지 않는다.
    const bothMissing = classifyRole({ ...BASE, ...MEDIAN_EXECUTOR }, {}, "B", { pendingReferenceMetrics: ["reactionSec"] });
    expect(bothMissing.verdict.unjudged).toEqual({ notEnoughRecords: 11, referencePending: 0, soloExcluded: 0 });
    // 옵션이 없으면 기존처럼 측정 불가 반응값은 기록 부족으로 센다.
    expect(classify({ ...STRONG_POINT_MAN, ...MEDIAN_EXECUTOR, avgReactionLatency: "측정 불가" }).verdict.unjudged.referencePending).toBe(0);
  });

  it("holds the initiative observation out of the verdict without changing the title once calculation 5 is pending", () => {
    // ai-summary는 반응 시간을 항상 보류하므로 선봉 칭호는 선제 지표만으로 판정되지 않는다. 계산 5에서는 선제 지표를 함께 보류한다.
    const input = { ...BASE, ...STRONG_POINT_MAN, ...MEDIAN_EXECUTOR };
    const legacy = classifyRole(input, {}, "B", { pendingReferenceMetrics: ["reactionSec"] });
    const held = classifyRole(input, {}, "B", { pendingReferenceMetrics: ["reactionSec", "initiative"] });
    expect(held.primaryRole).toBe(legacy.primaryRole);
    expect(held.title).toBe(legacy.title);
    expect(held.scores.pointMan).toBeNull();
    expect(legacy.verdict.observations.join(" ")).toContain("선제 타격");
    expect(held.verdict.observations.join(" ")).not.toContain("선제 타격");
    expect(held.verdict.unjudged).toEqual(legacy.verdict.unjudged);
    expect(held.evidence).not.toEqual(expect.arrayContaining([expect.stringContaining("선제 타격")]));
  });

  it("counts solo-excluded team roles and does not use team metrics as solo observations", () => {
    const solo = classify({ ...MEDIAN_EXECUTOR, avgTeamDamageShareFair: 80, modeDistribution: { main: "solo" } });
    expect(solo.verdict.unjudged.soloExcluded).toBe(5);
    expect(solo.verdict.note).toContain("솔로 경기 위주라 제외한 팀 역할 5개");
    expect(solo.verdict.observations.join(" ")).not.toMatch(/팀 내 피해/);
  });

  it("treats an observed zero as a judged record and a missing value as unjudged", () => {
    const zero = classify({ avgTeamDamageShareFair: 0 });
    expect(zero.scores.mainGun).not.toBeNull();
    expect(zero.verdict).toMatchObject({ kind: "below_threshold", judgedRoles: 1 });
    const missing = classify({ avgTeamDamageShareFair: null });
    expect(missing.scores.mainGun).toBeNull();
    expect(missing.verdict.kind).toBe("insufficient");
  });

  it("does not name one role when several roles tie for the top score", () => {
    const tied = classify({ avgTeamDamageShareFair: 0, avgPressureIndex: 0, avgPlacementPct: 0, totalEdgePlay: 0 });
    expect(tied.scores.mainGun).toBe(tied.scores.zoneController);
    expect(tied.verdict.detail).toMatch(/최고: 2개 역할 동점 /);
  });

  it("shows only top-25% records as observed tendencies without turning them into a title", () => {
    // 선제 19승 20회는 Wilson 하한이 약 76으로 기준 상단(95백분위 75)을 넘는다.
    const result = classify({ ...MEDIAN_EXECUTOR, userInitiativeRate: 95, totalInitiativeAttempts: 20, totalInitiativeSuccess: 19, avgPlacementPct: 50.3 });
    expect(result.primaryRole).toBe("balanced");
    expect(result.verdict.observations).toEqual(["선제 타격 성공률 상위 3%"]);
    expect(result.title).toBe("균형형 전술가");
  });
});

describe("role evidence amount", () => {
  // 복수자: 아군 기절 3회 중 복수 처치 1회(33%)는 참조 분포 상위 3%다.
  const THIN_AVENGER = { totalTeammateKnocks: 3, totalTradeKills: 1, avgBackupLatency: "7.50s" };
  const complete = (matches: number) => ({ matches, complete: true });

  it("marks a confirmed title as thin only when every counted metric is a single fully recorded event", () => {
    const result = classifyRole({ ...BASE, mLen: 3, ...THIN_AVENGER }, {}, "B", { evidenceMatches: { tradeRate: complete(1), tradeSec: complete(1) } });
    expect(result).toMatchObject({ primaryRole: "avenger", title: "복수의 추적자" });
    expect(result.verdict.kind).toBe("confirmed");
    expect(result.evidenceAmount).toEqual({
      strength: "thin",
      lines: ["복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인"],
      note: "판정에 쓰인 행동 기록이 지표마다 1회 이하라 관측 성향으로 봅니다. 경기가 쌓이면 바뀔 수 있습니다.",
    });
  });

  it("does not call a total of one event thin when some selected matches have no record", () => {
    const result = classifyRole({ ...BASE, mLen: 3, ...THIN_AVENGER }, {}, "B", { evidenceMatches: { tradeRate: { matches: 1, complete: false }, tradeSec: complete(1) } });
    expect(result.primaryRole).toBe("avenger");
    expect(result.evidenceAmount).toEqual({ strength: "normal", lines: ["복수 처치 1회 / 아군 기절 3회 · 일부 경기 기록 없음"], note: "" });
  });

  it("does not treat an observed trade delay alone as a single-event title", () => {
    const result = classifyRole({ ...BASE, mLen: 2, totalTeammateKnocks: 2, totalTradeKills: 2, avgBackupLatency: "2.00s" }, {}, "B",
      { evidenceMatches: { tradeRate: complete(2), tradeSec: complete(1) } });
    // 아군 기절 2회라 복수 처치율은 판정하지 않고, 복수 처치 시간만으로 복수자가 된다.
    expect(result.primaryRole).toBe("avenger");
    expect(result.evidenceAmount).toEqual({ strength: "partial", lines: ["복수 처치 시간 1경기에서 관측"], note: "복수 처치율 기록 없이 복수 속도만으로 판정했습니다." });
  });

  it("keeps repeated events as normal and shows the count with contributing matches", () => {
    const result = classifyRole({ ...BASE, mLen: 5, totalTeammateKnocks: 7, totalTradeKills: 2, avgBackupLatency: "7.50s" }, {}, "B",
      { evidenceMatches: { tradeRate: complete(2), tradeSec: complete(2) } });
    expect(result.primaryRole).toBe("avenger");
    expect(result.evidenceAmount).toEqual({ strength: "normal", lines: ["복수 처치 2회 / 아군 기절 7회 · 2경기에서 확인"], note: "" });
  });

  it("does not judge continuous metrics by event counts", () => {
    const result = classify({ avgTeamDamageShareFair: 80 });
    expect(result.primaryRole).toBe("mainGun");
    expect(result.evidenceAmount).toEqual({ strength: "normal", lines: [], note: "" });
  });

  it("states when a two-metric role was judged from one observed metric without demoting it", () => {
    const result = classify({ avgDuelWinRate: 95, totalDuelWins: 19, totalDuelLosses: 1 });
    expect(result).toMatchObject({ primaryRole: "executor", title: "결투의 제왕" });
    expect(result.evidenceAmount).toMatchObject({ strength: "partial", lines: ["1:1 교전 19승 / 20회"] });
    expect(result.evidenceAmount!.note).toBe("역전 승률 기록 없이 1:1 승률만으로 판정했습니다.");
  });

  it("adds a fact line when the secondary role rests on a single event", () => {
    // 처형자·복수자 조합은 기준 표본에서 함께 상위에 드는 빈도가 높아 막혀 있으므로, 막히지 않은 팀의 주포 조합으로 확인한다.
    const result = classifyRole({ ...BASE, mLen: 3, ...THIN_AVENGER, avgTeamDamageShareFair: 80 }, {}, "B",
      { evidenceMatches: { tradeRate: complete(1), tradeSec: complete(1) } });
    expect(result.primaryRole).toBe("mainGun");
    expect(result.secondaryRole).toBe("avenger");
    expect(result.evidenceAmount!.strength).toBe("normal");
    expect(result.evidenceAmount!.lines).toContain("보조 복수자: 복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인 (근거 적음)");
  });

  it("has no evidence amount for unconfirmed results", () => {
    expect(classify().evidenceAmount).toBeNull();
    expect(classify(MEDIAN_EXECUTOR).evidenceAmount).toBeNull();
  });

  it("does not change titles, scores or verdicts when evidence counts are given", () => {
    const stats = { ...BASE, mLen: 3, ...THIN_AVENGER, ...STRONG_EXECUTOR };
    const without = classifyRole(stats, {}, "B");
    const withCounts = classifyRole(stats, {}, "B", { evidenceMatches: { tradeRate: complete(1), tradeSec: complete(1), duelWin: complete(3), reversal: complete(2) } });
    expect({ ...withCounts, evidenceAmount: null }).toEqual({ ...without, evidenceAmount: null });
  });

  it("counts contributing matches and flags missing fields instead of counting them as zero", () => {
    expect(countRoleEvidenceMatches([
      { tradeStats: { tradeKills: 1, teammateKnocks: 3, tradeLatencyMs: 7500, revCount: 1, smokeRescues: 0 }, duelStats: { wins: 2, losses: 1, reversals: 0, reversalAttempts: 1 }, initiative_rate: 50, initiativeSampleCount: 2, killContribution: { solo: 1, cleanup: 0, assist: 1 } },
      { tradeStats: { tradeKills: 0, teammateKnocks: 2, tradeLatencyMs: null, revCount: 0, smokeRescues: 0 }, duelStats: { wins: 0, losses: 2, reversals: 1, reversalAttempts: 1 }, initiative_rate: 0, initiativeSampleCount: 3, killContribution: { solo: 0, cleanup: 0, assist: 0 } },
    ])).toEqual({
      tradeRate: complete(1), tradeSec: complete(1), rescueRate: complete(1), duelWin: complete(1),
      reversal: complete(1), initiative: complete(1), assistShare: complete(1),
    });
    const missing = countRoleEvidenceMatches([{ tradeStats: { tradeKills: 1, teammateKnocks: 3 } }, {}]);
    expect(missing.tradeRate).toEqual({ matches: 1, complete: false });
    expect(missing.duelWin).toEqual({ matches: 0, complete: false });
    // 역전 시도 수가 없거나 음수 누락 표시면 분모가 관측값이 아니므로 기록 불완전이다.
    expect(countRoleEvidenceMatches([{ duelStats: { wins: 1, losses: 0, reversals: 2 } }]).reversal).toEqual({ matches: 0, complete: false });
    expect(countRoleEvidenceMatches([{ tradeStats: { tradeKills: -1, teammateKnocks: 3 } }]).tradeRate).toEqual({ matches: 0, complete: false });
  });
});

describe("exact score ties", () => {
  it("settles a tie by metric mean, metric count and role key rather than definition order", () => {
    // 근접 난전가(근거리 피해)와 핫드랍 약탈자(초반 피해)가 같은 상단 구간에서 동점이면 역할 키 사전순이 정한다.
    const info = classify({
      mLen: 1,
      totalDistanceDamage: { short: 1000, mid: 0, long: 0 },
      goldenTimeAvg: { early: 1000, mid1: 0, mid2: 0, late: 0 },
    });
    expect(info.primaryRole).toBe("brawler");
    // 두 역할은 기준 표본에서 동시 상위 빈도가 높아 조합으로 세지 않는다(보조 역할 없음).
    expect(info.secondaryRole).toBeNull();
    expect(info.title).toBe("난전의 지배자");
  });
});
