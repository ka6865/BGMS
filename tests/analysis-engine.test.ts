import { describe, it, expect } from 'vitest';
import { AnalysisEngine } from '../lib/pubg-analysis/AnalysisEngine';
import { getWeaponDisplayName } from '../lib/pubg-analysis/constants';
import { calcBenchmarkScore, calcBenchmarkScoreDetails, getBenchmarkTier, getBaseTier, getNextTierInfo } from '../lib/pubg-analysis/benchmarkScore';
import { adaptObservedBenchmark } from '../lib/pubg-analysis/benchmarkAdapter';
import { buildMatchAiCoachingPrompt } from '../lib/pubg-analysis/matchAiCoachingPrompt';
import fs from 'fs';
import path from 'path';

const realDataPath = path.resolve(__dirname, '../scratch/test-data/revive-gold-match.json');
const hasRealDataFixture = fs.existsSync(realDataPath);

it.each([
  { hasKill: false, finishWeapon: null },
  { hasKill: true, finishWeapon: null },
  { hasKill: true, finishWeapon: 'WeapHK416_C' },
])('연발 석궁의 피해·기절·킬을 한 무기로 집계한다 (%j)', ({ hasKill, finishWeapon }) => {
  const attacker = { name: 'Player', accountId: 'account.player', teamId: 1 };
  const victim = { name: 'Enemy', accountId: 'account.enemy', teamId: 2 };
  const damageInfo = { damageCauserName: 'WeapRevo7_C', damageTypeCategory: 'Damage_Gun', damageReason: 'TorsoShot' };
  const events = [
    { _T: 'LogPlayerTakeDamage', _D: '2026-12-03T00:01:00Z', attacker, victim, damage: 35, ...damageInfo },
    { _T: 'LogPlayerMakeGroggy', _D: '2026-12-03T00:01:01Z', attacker, victim, dBNOId: 1, ...damageInfo },
    ...(hasKill ? [{
      _T: 'LogPlayerKillV2', _D: '2026-12-03T00:01:02Z', killer: attacker, victim,
      dBNOId: 1, killerDamageInfo: damageInfo,
      ...(finishWeapon ? {
        finisher: { name: 'Teammate', accountId: 'account.teammate', teamId: 1 },
        finishDamageInfo: { ...damageInfo, damageCauserName: finishWeapon },
      } : {}),
    }] : []),
    {
      _T: 'LogMatchEnd', _D: '2026-12-03T00:02:00Z',
      allWeaponStats: [{ accountId: attacker.accountId, stats: [{ weapon: 'Item_Weapon_Revo7_C', shots: 7 }] }],
    },
  ];
  const engine = new AnalysisEngine(attacker.name, attacker.accountId, new Set(['player']), new Set([attacker.accountId]), new Set(), new Set(), 'roster-player');
  const result = engine.run(events, { gameMode: 'squad' }, [], [], { damageDealt: 35, kills: Number(hasKill) }, [], {});
  expect(result.weaponStats).toMatchObject({ Revo7: { damage: 35, hits: 1, dbnos: 1, kills: Number(hasKill), shots: 7 } });
  expect(Object.keys(result.weaponStats)).toEqual(['Revo7']);
  expect(getWeaponDisplayName('Revo7')).toBe('연발 석궁');
  expect(result.timeline.filter((event) => event.weapon === '연발 석궁').map((event) => event.type)).toEqual(
    hasKill ? ['KNOCK', 'KILL'] : ['KNOCK'],
  );
  expect(result.mapData?.events.find((event) => event.type === 'groggy')).toMatchObject({ weapon: 'WeapRevo7_C' });
  const replayKill = result.mapData?.events.find((event) => event.type === 'kill');
  if (hasKill) expect(replayKill).toMatchObject({ attacker: attacker.name, weapon: 'WeapRevo7_C' });
  else expect(replayKill).toBeUndefined();
});

// 실경기 fixture는 개인 경기 데이터라 저장소에 포함하지 않는다.
// 파일이 없으면 테스트를 등록하지 않는 대신 skip으로 집계해 미실행 사실이 결과에 드러나게 한다.
describe.skipIf(!hasRealDataFixture)('AnalysisEngine 실데이터(Gold Match) 정밀 검증 (scratch/test-data/revive-gold-match.json 필요)', () => {
  // 실제 KangHeeSung_ 님의 경기 데이터를 테스트 Fixture로 사용
  const telemetry = hasRealDataFixture ? JSON.parse(fs.readFileSync(realDataPath, 'utf-8')) : [];
  
  const nickname = "KangHeeSung_";
  const myAccountId = "account.a5fedccd38fb412eaa369658474f326f";
  const teamNames = new Set([nickname]);
  const teamAccountIds = new Set([myAccountId]);
  const eliteNames = new Set([]);
  const eliteAccountIds = new Set([]);
  const myRosterId = "my-roster";

  it('실제 경기에서의 자기장 누적 피해(bluezoneWaste)가 27 HP여야 함', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    const result = engine.run(telemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 500, kills: 3, timeSurvived: 1200 }, [], {});
    
    expect(result.bluezoneWaste).toBe(27);
    console.log("TEST BENCHMARK:", JSON.stringify(result.benchmark, null, 2));
  });

  it('실제 경기에서의 선제 타격 효율(initiative_rate)이 약 17%여야 함', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    const result = engine.run(telemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 500, kills: 3, timeSurvived: 1200 }, [], {});
    
    expect(result.initiative_rate).not.toBeNull();
    expect(Math.round(result.initiative_rate!)).toBe(17);
    expect(result.initiativeSampleCount).toBe(6); // 6회 시도 중 1회 성공 (150m 초과 견제샷 필터링)
  });

  it('실제 경기에서의 자기장 끝선 플레이(edgePlay)가 8회여야 함', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    const result = engine.run(telemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 500, kills: 3, timeSurvived: 1200 }, [], {});
    
    expect(result.zoneStrategy.edgePlayCount).toBe(8);
  });

  it('실제 경기에서의 교전 승리(wins)가 1회여야 함', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    const result = engine.run(telemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 0, kills: 0 }, [], {});
    
    expect(result.duelStats.wins).toBe(1);
    expect(result.duelStats.losses).toBe(1); // 150m 초과 패배 또는 팀원 어시스트 보정으로 정제됨
  });

  it('차량 전투 지표(리드샷/라이딩샷) 초기화 및 작동 정합성 검증', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    const result = engine.run(telemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 500, kills: 3, timeSurvived: 1200 }, [], {});
    
    expect(result.leadShotKills).toBe(0);
    expect(result.leadShotKnocks).toBe(0);
    expect(result.ridingShotKills).toBe(0);
    expect(result.ridingShotKnocks).toBe(0);
  });

  it('실시간 hitDetails 수집 및 LogMatchEnd의 hitDetails 누락 시 Fallback 정합성 검증', () => {
    const engine = new AnalysisEngine(nickname, myAccountId, teamNames, teamAccountIds, eliteNames, eliteAccountIds, myRosterId);
    
    // telemetry에서 LogMatchEnd를 찾고, w.hitDetails를 강제로 비워 텔레메트리 상세 누락 유실 상태를 모사
    const modifiedTelemetry = JSON.parse(JSON.stringify(telemetry));
    const matchEndEvent = modifiedTelemetry.find((e: any) => e._T === "LogMatchEnd");
    if (matchEndEvent && matchEndEvent.allWeaponStats) {
      matchEndEvent.allWeaponStats.forEach((player: any) => {
        if (player.accountId === myAccountId && player.stats) {
          player.stats.forEach((w: any) => {
            w.hitDetails = []; // ⚠️ 강제로 비워서 누락된 API 상태를 모사
          });
        }
      });
    }

    const result = engine.run(modifiedTelemetry, { id: "gold-match", createdAt: "2026-05-02T16:00:00Z", gameMode: "squad" }, [], [], { damageDealt: 500, kills: 3, timeSurvived: 1200 }, [], {});
    
    // 결과의 weaponStats를 확인
    expect(result.weaponStats).toBeDefined();
    const weaponKeys = Object.keys(result.weaponStats);
    expect(weaponKeys.length).toBeGreaterThan(0);
    
    // 실시간으로 누적된 명중 정보(hitDetails)가 Fallback을 통해 안전하게 복구되었는지 검증
    const mainWeaponKey = weaponKeys.find(key => key === "Dragunov" || key === "ACE32" || key === "FNFal");
    expect(mainWeaponKey).toBeDefined();
    if (mainWeaponKey) {
      const mainWeapon = (result.weaponStats as any)[mainWeaponKey];
      expect(mainWeapon.hitDetails).toBeDefined();
      expect(mainWeapon.hitDetails.length).toBeGreaterThan(0);
      expect(mainWeapon.hits).toBeGreaterThan(0);
      expect(mainWeapon.damage).toBeGreaterThan(0);
      console.log(`🎯 [Fallback Test Passed] ${mainWeaponKey} hitDetails count:`, mainWeapon.hitDetails.length);
    }
  });
});

describe('AnalysisEngine isolation measurement contract', () => {
  it('does not synthesize zero isolation metrics when no position telemetry was observed', () => {
    const engine = new AnalysisEngine(
      'Player',
      'account.player',
      new Set(['player']),
      new Set(['account.player']),
      new Set(),
      new Set(),
      'roster-player',
    );

    const result = engine.run(
      [],
      {
        id: 'no-position-telemetry',
        createdAt: '2026-08-27T00:00:00.000Z',
        gameMode: 'squad-fpp',
        matchType: 'official',
      },
      [],
      [],
      { name: 'Player', damageDealt: 0, kills: 0, winPlace: 10, timeSurvived: 600 },
      [],
      {},
    );

    expect(result.isolationData.isolationIndex).toBeUndefined();
    expect(result.isolationData.minDist).toBeUndefined();
    expect(result.isolationData.heightDiff).toBeUndefined();
    expect(result.isolationData.teammateCount).toBeUndefined();
  });

  it('keeps denominator-free single-match rates and scores unavailable', () => {
    const engine = new AnalysisEngine(
      'Player',
      'account.player',
      new Set(['player']),
      new Set(['account.player']),
      new Set(),
      new Set(),
      'roster-player',
    );

    const result = engine.run(
      [],
      {
        id: 'no-denominators',
        createdAt: '2026-08-27T00:00:00.000Z',
        gameMode: 'squad-fpp',
        matchType: 'official',
      },
      [],
      [],
      { name: 'Player', damageDealt: 0, kills: 0, winPlace: 10, timeSurvived: 600 },
      [],
      {},
    );

    expect(result.teamImpact.teamDamageShare).toBeNull();
    expect(result.teamImpact.teamKillShare).toBeNull();
    expect(result.tradeStats.tradeRate).toBeNull();
    expect(result.tradeStats.suppRate).toBeNull();
    expect(result.initiative_rate).toBeNull();
    expect(result.duelStats.duelWinRate).toBeNull();
    expect(result.duelStats.reversalRate).toBeNull();
    expect(result.combatPressure.pressureIndex).toBeNull();
    expect(result.combatPressure.utilityStats.accuracy).toBeNull();
    expect(result.combatPressure.utilityStats.avgDamagePerThrow).toBeNull();
    expect(result.avgCircleLuck).toBeNull();
    expect(result.avgVehicleMastery).toBeNull();
  });
});

describe('AnalysisEngine observed benchmark contract', () => {
  it('renders null user evidence as unavailable instead of inventing 0%', () => {
    const { playerReportSummary } = buildMatchAiCoachingPrompt({
      matchData: {
        mapName: 'Erangel',
        gameMode: 'squad-fpp',
        stats: {
          winPlace: 10,
          kills: 0,
          assists: 0,
          DBNOs: 0,
          damageDealt: 0,
          timeSurvived: 0,
        },
        teamImpact: {
          damageImpact: null,
          killImpact: null,
          teamDamageShare: 0,
          teamKillShare: 0,
        },
        duelStats: { duelWinRate: null },
        tradeStats: { tradeRate: null },
      },
    });

    expect(playerReportSummary).toContain('실력 등급: 엘리트 대비 딜량 측정 불가 / 킬 측정 불가');
    expect(playerReportSummary).not.toContain('실력 등급: 엘리트 대비 딜량 0% / 킬 0%');
    expect(playerReportSummary).toContain('1:1 교전 승률: 측정 불가');
    expect(playerReportSummary).not.toContain('1:1 교전 승률: 0%');
  });

  it('does not turn missing single-match denominators into prompt percentages or scores', () => {
    const { playerReportSummary } = buildMatchAiCoachingPrompt({
      matchData: {
        mapName: 'Erangel',
        gameMode: 'squad-fpp',
        stats: {
          winPlace: 10,
          kills: 0,
          assists: 0,
          DBNOs: 0,
          damageDealt: 0,
          timeSurvived: 0,
        },
        teamImpact: {
          damageImpact: null,
          killImpact: null,
          teamDamageShare: null,
          teamKillShare: null,
        },
        tradeStats: {
          teammateKnocks: 0,
          revCount: 0,
          smokeRescues: 0,
          tradeRate: null,
          suppRate: null,
          reactionLatencyMs: 0,
        },
        duelStats: {
          duelWinRate: null,
          reversalRate: null,
          reversalAttempts: 0,
        },
        combatPressure: {
          pressureIndex: null,
          utilityStats: {
            lethalThrowCount: 0,
            hitCount: 0,
            totalDamage: 0,
            avgDamagePerThrow: null,
          },
        },
        initiative_rate: null,
        deathPhase: null,
      },
    });

    expect(playerReportSummary).toContain('팀 내 딜량 비중 측정 불가');
    expect(playerReportSummary).toContain('위기 관리: 내가 한 소생률 측정 불가');
    expect(playerReportSummary).toContain('교전 압박: 압박 지수 측정 불가');
    expect(playerReportSummary).not.toContain('팀 내 딜량 비중 0%');
    expect(playerReportSummary).not.toContain('소생률 0%');
    expect(playerReportSummary).not.toContain('압박 지수 0');
  });

  it('does not invent elite comparison values or a relative badge without benchmark evidence', () => {
    const engine = new AnalysisEngine(
      'Player',
      'account.player',
      new Set(['player']),
      new Set(['account.player']),
      new Set(),
      new Set(),
      'roster-player',
    );

    const result = engine.run(
      [],
      {
        id: 'no-benchmark-evidence',
        createdAt: '2026-08-27T00:00:00.000Z',
        gameMode: 'squad-fpp',
        matchType: 'official',
      },
      [],
      [],
      { name: 'Player', damageDealt: 1_000, kills: 0, winPlace: 10, timeSurvived: 600 },
      [],
      adaptObservedBenchmark({ match_count: 4, avg_damage: 900, avg_damage_count: 4 }),
    );

    expect(result.eliteBenchmark).toBeNull();
    expect(result.teamImpact.damageImpact).toBeNull();
    expect(result.teamImpact.killImpact).toBeNull();
    expect(result.badges.map((badge: any) => badge.id)).not.toContain('ace');

    const { playerReportSummary } = buildMatchAiCoachingPrompt({ matchData: result });
    expect(playerReportSummary).toContain('측정 불가');
    expect(playerReportSummary).not.toContain('비슷한 성적 경기 평균: 55%');
    expect(playerReportSummary).not.toContain('비슷한 성적 경기 평균: 400');
  });

  it('compares only a benchmark metric with at least five valid samples', () => {
    const benchmark = adaptObservedBenchmark({
      match_count: 10,
      avg_damage: 500,
      avg_damage_count: 5,
      avg_kills: 4,
      avg_kills_count: 4,
    });
    const engine = new AnalysisEngine(
      'Player',
      'account.player',
      new Set(['player']),
      new Set(['account.player']),
      new Set(),
      new Set(),
      'roster-player',
    );

    const result = engine.run(
      [],
      {
        id: 'partial-benchmark-evidence',
        createdAt: '2026-08-27T00:00:00.000Z',
        gameMode: 'squad-fpp',
        matchType: 'official',
      },
      [],
      [],
      { name: 'Player', damageDealt: 1_000, kills: 10, winPlace: 10, timeSurvived: 600 },
      [],
      benchmark,
    );

    expect(result.teamImpact.damageImpact).toBe(200);
    expect(result.teamImpact.killImpact).toBeNull();
    expect(result.badges.map((badge: any) => badge.id)).toContain('ace');

    const { playerReportSummary } = buildMatchAiCoachingPrompt({ matchData: result });
    expect(playerReportSummary).toContain('비슷한 성적 경기 평균: 측정 불가');
    expect(playerReportSummary).not.toContain('비슷한 성적 경기 평균: 3%');
  });
});

describe('티어 산정 및 조기 탈락 폴백 엔진 검증', () => {
  it('benchmark component and total scores stay finite and within 0..100 for malformed inputs', () => {
    const baseInput = {
      rankPct: 0.2,
      survivalTime: 1200,
      initiativeRate: 50,
      counterLatencyMs: 500,
      pressureIndex: 2,
      smokeRate: 50,
      suppCount: 2,
      reviveRate: 50,
      tradeRate: 50,
      teamWipes: 1,
      reversalRate: 50,
      deathPhase: 5,
      suppRate: 50,
      survivalRankPct: 0.3,
      myKnockCount: 1,
      myDeathCount: 0,
      winPlace: 10,
    };

    const negativePressure = getBenchmarkTier({
      ...baseInput,
      pressureIndex: -100,
    }, true);
    const malformedRate = getBenchmarkTier({
      ...baseInput,
      initiativeRate: Number.NaN,
      pressureIndex: Number.POSITIVE_INFINITY,
    }, false);

    for (const result of [negativePressure, malformedRate]) {
      expect(Number.isFinite(result.score)).toBe(true);
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(100);
      for (const value of Object.values(result.breakdown)) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(100);
      }
    }
  });

  it('아군 공식 무기 통계가 실시간 소문자 키를 교체해 중복 저장되지 않아야 함', () => {
    const engine = new AnalysisEngine(
      'KangHeeSung_',
      'account.main',
      new Set(['kangheesung_', 'miaeq_q']),
      new Set(['account.main', 'account.miaeq']),
      new Set(),
      new Set(),
      'roster-main'
    );

    const result = engine.run(
      [
        {
          _T: 'LogPlayerTakeDamage',
          _D: '2026-08-13T00:00:01.000Z',
          attacker: { name: 'MiaeQ_Q', accountId: 'account.miaeq' },
          victim: { name: 'Enemy', accountId: 'account.enemy' },
          damage: 100,
          damageCauserName: 'Item_Weapon_Mk14_C',
          damageReason: 'HeadShot',
        },
        {
          _T: 'LogMatchEnd',
          _D: '2026-08-13T00:20:00.000Z',
          characters: [
            { character: { accountId: 'account.miaeq', name: 'MiaeQ_Q' } },
          ],
          allWeaponStats: [
            {
              accountId: 'account.miaeq',
              stats: [{
                weapon: 'Item_Weapon_Mk14_C',
                damage: 110,
                dBNODamage: 0,
                shots: 25,
                hits: 4,
                dBNOHits: 0,
                holdingTime: 12,
              }],
            },
          ],
        },
      ],
      { id: 'squad-weapon-key-match', createdAt: '2026-08-13T00:00:00Z', gameMode: 'squad' },
      [],
      [],
      { name: 'KangHeeSung_', damageDealt: 0, kills: 0 },
      [],
      {}
    );

    expect(Object.keys(result.squadWeaponStats || {})).toEqual(['MiaeQ_Q']);
    expect(result.squadWeaponStats?.MiaeQ_Q?.[0]).toMatchObject({
      weapon: 'Mk14', damage: 110, hits: 4, shots: 25,
    });
  });

  it('공식 딜량은 damageDealt에 유지하고 텔레메트리 유효 딜량은 processedDamageDealt에 분리해야 함', () => {
    const engine = new AnalysisEngine(
      'KangHeeSung_',
      'account.main',
      new Set(['kangheesung_']),
      new Set(['account.main']),
      new Set(),
      new Set(),
      'roster-main'
    );

    const result = engine.run(
      [],
      { id: 'official-damage-match', createdAt: '2026-06-24T00:00:00Z', gameMode: 'duo' },
      [],
      [],
      { name: 'KangHeeSung_', damageDealt: 1250, kills: 12, winPlace: 1, timeSurvived: 1700, DBNOs: 5 },
      [],
      {}
    );

    expect(result.stats.damageDealt).toBe(1250);
    expect(result.stats.processedDamageDealt).toBe(0);
  });

  it('90점 이상 획득 시 S+ 등급으로 판정되어야 함', () => {
    // 만점에 가까운 높은 지표 입력 (스쿼드 기준)
    const highInput = {
      rankPct: 0.05,
      survivalTime: 1700,
      initiativeRate: 90,
      counterLatencyMs: 150,
      pressureIndex: 4.8,
      smokeRate: 95,
      suppCount: 8,
      reviveRate: 95,
      tradeRate: 95,
      teamWipes: 3,
      reversalRate: 90,
      deathPhase: 8,
      suppRate: 90,
      survivalRankPct: 0.05,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 2
    };
    const result = getBenchmarkTier(highInput, false);
    expect(result.tier).toBe('S+');
    expect(result.score).toBeGreaterThanOrEqual(90);
  });

  it('82점 이상 90점 미만 획득 시 S 등급으로 판정되어야 함', () => {
    const sInput = {
      rankPct: 0.08,
      survivalTime: 1600,
      initiativeRate: 75,
      counterLatencyMs: 300,
      pressureIndex: 4.2,
      smokeRate: 80,
      suppCount: 5,
      reviveRate: 80,
      tradeRate: 80,
      teamWipes: 2,
      reversalRate: 70,
      deathPhase: 7,
      suppRate: 70,
      survivalRankPct: 0.1,
      myKnockCount: 1,
      myDeathCount: 1,
      winPlace: 5
    };
    const result = getBenchmarkTier(sInput, false);
    expect(result.tier).toBe('S');
    expect(result.score).toBeGreaterThanOrEqual(82);
    expect(result.score).toBeLessThan(90);
  });

  it('미라마 12킬 1250딜 1등 캐리 판은 안정도 S와 하드캐리 이상 임팩트를 받아야 함', () => {
    const miramarCarryInput = {
      rankPct: 0.02,
      survivalTime: 1708,
      initiativeRate: 92,
      counterLatencyMs: -1,
      pressureIndex: 7.19,
      smokeRate: 0,
      suppCount: 0,
      reviveRate: 100,
      tradeRate: 100,
      teamWipes: 8,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: 0,
      isolationIndex: 0.8,
      survivalRankPct: 1 / 34,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 1,
      kills: 12,
      damageDealt: 1250,
      teamDamageShare: 84,
      safeRevivesWithoutSmoke: 1,
      teamMode: "duo" as const,
      tradeKills: 2,
      revives: 1,
      smokeRescues: 0,
    };

    const result = getBenchmarkTier(miramarCarryInput, false);

    // 계산 4: 기습·역전 기회가 없던 우승 판은 반격 5→3.3점, 역전 100%→13.2%로 대체돼 S에서 A+로 내려간다.
    // 측정된 화력·생존 점수와 임팩트(하드캐리 이상)는 그대로다.
    expect(result.tier).toBe("A+");
    expect(result.score).toBeGreaterThanOrEqual(75);
    expect(result.score).toBeLessThan(82);
    expect(result.impactScore).toBeGreaterThanOrEqual(110);
    expect(["HARD_CARRY", "LEGEND"]).toContain(result.impactGrade);
    expect(result.impactReasons).toEqual(expect.arrayContaining([
      "10킬 이상 화력 캐리",
      "1000딜 이상 압도적 화력",
      "연막 없이 안전 소생",
    ]));
    expect(result.impactReasons).not.toContain("1등 보너스");
  });

  it('1등 1킬 180딜 판은 생존 점수는 높아도 승리 기여 보정을 받지 않아야 함', () => {
    const result = getBenchmarkTier({
      rankPct: 0.55,
      survivalTime: 1700,
      initiativeRate: 35,
      counterLatencyMs: -1,
      pressureIndex: 1.2,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 0,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: -1,
      isolationIndex: 1,
      survivalRankPct: 1 / 25,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 1,
      kills: 1,
      damageDealt: 180,
      teamDamageShare: 20,
      teamMode: "squad" as const,
      tradeKills: 0,
      revives: 0,
      smokeRescues: 0,
    }, false);

    expect(result.impactReasons).not.toContain("승리 기여 근거 2개");
    expect(result.impactReasons).not.toContain("명확한 승리 기여");
    expect(result.impactReasons).not.toContain("승리 기여 근거 4개 이상");
  });

  it.each([undefined, null, -1, Number.NaN, Number.POSITIVE_INFINITY])('미측정 고립 지수 %s는 승리 기여 근거로 세지 않는다', (isolationIndex) => {
    const input = {
      rankPct: 0.05, survivalTime: 1700, initiativeRate: 35, counterLatencyMs: -1,
      pressureIndex: 1.2, smokeRate: -1, suppCount: 0, reviveRate: -1, tradeRate: -1,
      teamWipes: 0, reversalRate: -1, deathPhase: 9, suppRate: -1,
      survivalRankPct: 1 / 25, myKnockCount: 0, myDeathCount: 1, winPlace: 1,
      kills: 1, damageDealt: 180, teamDamageShare: 20, teamMode: 'squad' as const,
    };
    const measured = getBenchmarkTier({ ...input, isolationIndex: 0 }, false);
    const unmeasured = getBenchmarkTier({ ...input, isolationIndex: isolationIndex as number | undefined }, false);
    expect(measured.impactReasons).toContain('승리 기여 근거 2개');
    expect(unmeasured.impactReasons).not.toContain('승리 기여 근거 2개');
    expect(unmeasured.impactReasons).not.toContain('고립 리스크 감경');
    expect(unmeasured.impactBonus).toBe(measured.impactBonus - 4);
    if (isolationIndex === undefined || isolationIndex === null) {
      expect(unmeasured.score).toBe(measured.score);
      expect(unmeasured.tier).toBe(measured.tier);
    }
  });

  it('듀오 팀 딜 35%는 팀 화력 보정을 받지 않고 스쿼드 35%는 인정한다', () => {
    const base = {
      rankPct: 0.2,
      survivalTime: 1400,
      initiativeRate: 50,
      counterLatencyMs: -1,
      pressureIndex: 3,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 0,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: -1,
      isolationIndex: 1,
      survivalRankPct: 1 / 25,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 1,
      kills: 3,
      damageDealt: 450,
      teamDamageShare: 35,
      tradeKills: 0,
      revives: 0,
      smokeRescues: 0,
    };

    const duo = getBenchmarkTier({ ...base, teamMode: "duo" as const }, false);
    const squad = getBenchmarkTier({ ...base, teamMode: "squad" as const }, false);

    expect(duo.impactReasons).not.toContain("듀오 팀 딜 55% 이상");
    expect(squad.impactReasons).toContain("스쿼드 팀 딜 35% 이상");
  });

  it('딜 낮은 막타형 전멸 기여는 약한 마무리 보정만 받는다', () => {
    const result = getBenchmarkTier({
      rankPct: 0.7,
      survivalTime: 1300,
      initiativeRate: 40,
      counterLatencyMs: -1,
      pressureIndex: 2,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 3,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: -1,
      isolationIndex: 1,
      survivalRankPct: 0.2,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 3,
      kills: 2,
      damageDealt: 180,
      teamDamageShare: 18,
      teamMode: "squad" as const,
      tradeKills: 0,
      revives: 0,
      smokeRescues: 0,
    }, false);

    expect(result.impactBonus).toBeLessThanOrEqual(5);
    expect(result.impactReasons).toContain("전멸 마무리 기여");
    expect(result.impactReasons).not.toContain("적 팀 전멸 결정 기여");
  });

  it('낮은 딜이라도 소생과 트레이드가 있으면 복구형 기여로 인정한다', () => {
    const result = getBenchmarkTier({
      rankPct: 0.65,
      survivalTime: 1500,
      initiativeRate: 40,
      counterLatencyMs: -1,
      pressureIndex: 2,
      smokeRate: 0,
      suppCount: 0,
      reviveRate: 100,
      tradeRate: 100,
      teamWipes: 1,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: 0,
      isolationIndex: 1,
      survivalRankPct: 0.12,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 2,
      kills: 1,
      damageDealt: 220,
      teamDamageShare: 18,
      teamMode: "squad" as const,
      tradeKills: 1,
      revives: 1,
      smokeRescues: 0,
    }, false);

    expect(result.contributionTypes).toEqual(expect.arrayContaining(["RECOVERY", "SUPPORT"]));
    expect(result.impactReasons).toEqual(expect.arrayContaining(["소생 성공", "트레이드 성공"]));
  });

  it('솔로 고킬 치킨은 팀 지표 없이 화력형 캐리로 인정한다', () => {
    const result = getBenchmarkTier({
      rankPct: 0.05,
      survivalTime: 1700,
      initiativeRate: 70,
      counterLatencyMs: -1,
      pressureIndex: 4,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 0,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: -1,
      survivalRankPct: 1 / 100,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 1,
      kills: 8,
      damageDealt: 700,
      teamMode: "solo" as const,
    }, true);

    expect(result.contributionTypes).toContain("FIREPOWER");
    expect(result.impactScore).toBeGreaterThanOrEqual(110);
  });

  it('조기 사망 또는 고립 과다는 매치 임팩트 보정을 감경한다', () => {
    const highImpactInput = {
      rankPct: 0.05,
      survivalTime: 1500,
      initiativeRate: 70,
      counterLatencyMs: -1,
      pressureIndex: 4,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 4,
      reversalRate: -1,
      deathPhase: 0,
      suppRate: -1,
      isolationIndex: 1,
      survivalRankPct: 0.1,
      myKnockCount: 0,
      myDeathCount: 0,
      winPlace: 1,
      kills: 10,
      damageDealt: 1000,
      teamDamageShare: 50,
      teamMode: "squad" as const,
      tradeKills: 1,
      revives: 1,
    };
    const safe = getBenchmarkTier(highImpactInput, false);
    const risky = getBenchmarkTier({
      ...highImpactInput,
      survivalTime: 500,
      deathPhase: 2,
      myDeathCount: 1,
      isolationIndex: 4.8,
      survivalRankPct: 0.5,
    }, false);

    expect(risky.impactBonus).toBeLessThan(safe.impactBonus);
    expect(risky.impactReasons).toEqual(expect.arrayContaining(["조기 사망 리스크 감경", "고립 리스크 감경"]));
  });

  it('getBaseTier 함수가 S+ 와 S 모두 S를 반환해야 함', () => {
    expect(getBaseTier('S+')).toBe('S');
    expect(getBaseTier('S')).toBe('S');
    expect(getBaseTier('A+')).toBe('A');
    expect(getBaseTier('B-')).toBe('B');
  });

  it('계산 4는 기회 없음 대체값을 탈락 시점과 무관하게 같은 평균으로 채운다', () => {
    // 생존시간 500초(10분 미만), 사망페이즈 2 (조기 탈락)
    // 폴백이 필요한 음수(-1) 전달
    const earlyDeathInput = {
      rankPct: 0.4,
      survivalTime: 500,
      initiativeRate: -1,
      counterLatencyMs: -1,
      pressureIndex: 1.0,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 0,
      reversalRate: -1,
      deathPhase: 2,
      suppRate: -1,
      survivalRankPct: 0.8,
      myKnockCount: 1,
      myDeathCount: 1,
      winPlace: 80
    };

    // 생존시간 700초(10분 이상), 사망페이즈 4 (정상 탈락)
    // 동일하게 폴백이 필요한 음수(-1) 전달
    const normalDeathInput = {
      rankPct: 0.4,
      survivalTime: 700,
      initiativeRate: -1,
      counterLatencyMs: -1,
      pressureIndex: 1.0,
      smokeRate: -1,
      suppCount: 0,
      reviveRate: -1,
      tradeRate: -1,
      teamWipes: 0,
      reversalRate: -1,
      deathPhase: 4,
      suppRate: -1,
      survivalRankPct: 0.6,
      myKnockCount: 0,
      myDeathCount: 1,
      winPlace: 60
    };

    const earlyScore = calcBenchmarkScore(earlyDeathInput, false);
    const normalScore = calcBenchmarkScore(normalDeathInput, false);

    // 계산 2·3은 정상 탈락에 대체값 100%, 조기 탈락에 30%를 넣어 기회 없음만으로 10점 넘게 벌어졌다.
    // 계산 4는 두 경우 모두 관측 평균이라 전술 점수가 같고, 차이는 실제 생존 점수에서만 난다.
    expect(calcBenchmarkScoreDetails(normalDeathInput, false).tactical)
      .toBe(calcBenchmarkScoreDetails(earlyDeathInput, false).tactical);
    expect(normalScore).toBeGreaterThan(earlyScore);
    expect(normalScore - earlyScore).toBeLessThan(10);
  });

  it('getNextTierInfo 함수가 S+ 등급일 때 null을 반환해야 함', () => {
    // 95점인 경우 S+ 등급으로 추정되므로 getNextTierInfo는 null을 반환해야 함
    expect(getNextTierInfo(95)).toBeNull();
  });
});

describe('AnalysisEngine 연막 구출 지표 검증', () => {
  const baseTime = Date.parse("2026-06-11T10:00:00Z");
  const at = (ms: number) => new Date(baseTime + ms).toISOString();

  const matchAttr = {
    id: "smoke-rescue-match",
    createdAt: at(0),
    gameMode: "squad",
    mapName: "Baltic_Main",
    matchType: "official"
  };

  const participants = [
    {
      id: "p-me",
      attributes: {
        stats: {
          name: "Player_A",
          playerId: "account.me",
          damageDealt: 300,
          kills: 0,
          assists: 0,
          DBNOs: 0,
          winPlace: 5,
          timeSurvived: 900
        },
        accountId: "account.me"
      }
    },
    {
      id: "p-team",
      attributes: {
        stats: {
          name: "Team_B",
          playerId: "account.team",
          damageDealt: 100,
          kills: 0,
          assists: 0,
          DBNOs: 0,
          winPlace: 5,
          timeSurvived: 900
        },
        accountId: "account.team"
      }
    }
  ];

  const rosters = [
    {
      id: "roster-1",
      relationships: {
        participants: {
          data: [{ id: "p-me" }, { id: "p-team" }]
        }
      }
    }
  ];

  it('팀원 연막은 타임라인에 남기되 개인 연막/구출 지표에는 합산하지 않는다', () => {
    const telemetry = [
      { _T: "LogMatchStart", _D: at(0) },
      {
        _T: "LogPlayerPosition",
        _D: at(1_000),
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } }
      },
      {
        _T: "LogPlayerPosition",
        _D: at(1_000),
        character: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } }
      },
      {
        _T: "LogPlayerMakeGroggy",
        _D: at(10_000),
        attacker: { name: "Enemy", accountId: "account.enemy", location: { x: 2000, y: 2000, z: 0 } },
        victim: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } },
        damageCauserName: "WeapBerylM762_C"
      },
      {
        _T: "LogPlayerUseThrowable",
        _D: at(11_000),
        attackId: 101,
        character: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } },
        weaponId: "Item_Weapon_SmokeBomb_C"
      },
      {
        _T: "LogPlayerUseThrowable",
        _D: at(12_000),
        attackId: 102,
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } },
        weaponId: "Item_Weapon_SmokeBomb_C"
      },
      {
        _T: "LogThrowableUse",
        _D: at(12_000),
        attackId: 102,
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } },
        weaponId: "Item_Weapon_SmokeBomb_C"
      },
      {
        _T: "LogPlayerRevive",
        _D: at(25_000),
        reviver: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } },
        victim: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } }
      }
    ];

    const engine = new AnalysisEngine(
      "Player_A",
      "account.me",
      new Set(["player_a", "team_b"]),
      new Set(["account.me", "account.team"]),
      new Set(),
      new Set(),
      "roster-1"
    );

    const result = engine.run(
      telemetry,
      matchAttr,
      rosters,
      participants,
      participants[0].attributes.stats,
      participants.map(p => p.attributes.stats),
      {}
    );

    expect(result.itemUseSummary.smokes).toBe(1);
    expect(result.tradeStats.smokeCount).toBe(1);
    expect(result.tradeStats.smokeRescues).toBe(1);
    expect(result.tradeStats.revCount).toBe(1);
    expect(result.tradeStats.teammateKnocks).toBe(1);
    expect(result.timeline.filter(event => event.type === "ITEM_USE")).toHaveLength(2);
  });

  it('팀원 회복템은 타임라인에 남기되 개인 회복/부스트 지표에는 합산하지 않는다', () => {
    const telemetry = [
      { _T: "LogMatchStart", _D: at(0) },
      {
        _T: "LogPlayerPosition",
        _D: at(1_000),
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } }
      },
      {
        _T: "LogPlayerPosition",
        _D: at(1_000),
        character: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } }
      },
      {
        _T: "LogHeal",
        _D: at(10_000),
        character: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } },
        item: { itemId: "Item_Heal_FirstAid_C" }
      },
      {
        _T: "LogPlayerUseHeal",
        _D: at(11_000),
        character: { name: "Team_B", accountId: "account.team", location: { x: 1050, y: 1000, z: 0 } },
        item: { itemId: "Item_Boost_EnergyDrink_C" }
      },
      {
        _T: "LogHeal",
        _D: at(12_000),
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } },
        item: { itemId: "Item_Heal_Bandage_C" }
      },
      {
        _T: "LogPlayerUseHeal",
        _D: at(13_000),
        character: { name: "Player_A", accountId: "account.me", location: { x: 1000, y: 1000, z: 0 } },
        item: { itemId: "Item_Boost_PainKiller_C" }
      }
    ];

    const engine = new AnalysisEngine(
      "Player_A",
      "account.me",
      new Set(["player_a", "team_b"]),
      new Set(["account.me", "account.team"]),
      new Set(),
      new Set(),
      "roster-1"
    );

    const result = engine.run(
      telemetry,
      matchAttr,
      rosters,
      participants,
      participants[0].attributes.stats,
      participants.map(p => p.attributes.stats),
      {}
    );

    expect(result.itemUseStats.heals).toBe(1);
    expect(result.itemUseStats.boosts).toBe(1);
    expect(result.timeline.filter(event => event.type === "ITEM_USE")).toHaveLength(4);
  });
});
