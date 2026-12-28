import { describe, expect, it } from 'vitest';
import { readKnockResponse, KnockResponseCollector } from '@/lib/pubg-analysis/knockResponse';

// 1m = 100 단위. 기본 위치에서 x만 옮긴다.
const at = (accountId: string, meters = 0) => ({ accountId, location: { x: 100_000 + meters * 100, y: 100_000, z: 0 } });
const pos = (id: string, meters = 0) => ({ _T: 'LogPlayerPosition', character: at(id, meters) });
const knock = (victim = 'a', enemy: string | null = 'enemy') => ({ _T: 'LogPlayerMakeGroggy', victim: at(victim), ...(enemy ? { attacker: at(enemy, 20) } : {}) });
const kill = (victim: string, killer = 'enemy') => ({ _T: 'LogPlayerKillV2', victim: { accountId: victim }, killer: { accountId: killer } });
const revive = (reviver = 'b', victim = 'a') => ({ _T: 'LogPlayerRevive', victim: { accountId: victim }, reviver: { accountId: reviver } });
const team = ['a', 'b', 'c', 'd'];

function run(events: Array<[number, Record<string, unknown>]>, { me = 'b', ids = team, mode = 'squad', end = true } = {}) {
  const collector = new KnockResponseCollector(new Set(ids), mode, me);
  collector.observe({ _T: 'LogMatchStart' }, 0);
  ids.forEach((id, i) => collector.observe(pos(id, i * 5), 1));
  events.forEach(([ts, e]) => collector.observe(e, ts));
  if (end) collector.observe({ _T: 'LogMatchEnd' }, 900_000);
  return collector.result();
}

describe('기절 후 대응 판정', () => {
  it('소생과 눕힌 적 처치를 같은 가치로 센다', () => {
    const revived = run([[1000, knock()], [15_000, revive()]])!;
    const traded = run([[1000, knock()], [5000, kill('enemy', 'b')], [6000, kill('a', 'other')]])!;
    expect(revived.me).toMatchObject({ credits: 1, revives: 1, trades: 0 });
    expect(traded.me).toMatchObject({ credits: 1, revives: 0, trades: 1, impossible: 0 });
    expect(traded.team.credits).toBe(revived.team.credits);
  });

  it('같은 기절에서 둘 다 하면 1.5이고, 나눠 하면 팀 1.5·개인 1이다', () => {
    expect(run([[1000, knock()], [5000, kill('enemy', 'b')], [20_000, revive()]])!.me).toMatchObject({ credits: 1.5, both: 1, responded: 1 });
    const split = run([[1000, knock()], [5000, kill('enemy', 'c')], [20_000, revive()]])!;
    expect(split.team).toMatchObject({ credits: 1.5, both: 1 });
    expect(split.me).toMatchObject({ credits: 1, revives: 1, trades: 0 });
  });

  it('처치 인정은 30초 미만까지다', () => {
    expect(run([[1000, knock()], [30_999, kill('enemy', 'b')]])!.team.trades).toBe(1);
    expect(run([[1000, knock()], [31_000, kill('enemy', 'b')]])!.team.trades).toBe(0);
  });

  it('소생에 필요한 시간보다 먼저 죽으면 살릴 수 없었던 기절이다', () => {
    expect(run([[1000, knock()], [10_500, kill('a')]])!.team).toMatchObject({ impossible: 1, noResult: 0, assessable: 0 });
    // 가장 가까운 팀원 5m: 약 10.8초가 필요하다.
    expect(run([[1000, knock()], [11_500, kill('a')]])!.team.impossible).toBe(1);
    expect(run([[1000, knock()], [12_000, kill('a')]])!.team).toMatchObject({ impossible: 0, noResult: 1, assessable: 1 });
  });

  it('살리러 갈 팀원이 모두 쓰러지면 남은 팀원의 실패로 세지 않는다', () => {
    const wiped = run([[1000, knock()], [3000, knock('b')], [4000, knock('c')], [5000, knock('d')], [40_000, kill('a')]])!;
    expect(wiped.team).toMatchObject({ knocks: 4, noResult: 0 });
  });

  it('개인 기회는 내 위치와 내가 서 있었는지로 본다', () => {
    const far = run([[900, pos('d', 300)], [1000, knock()], [20_000, kill('a')]], { me: 'd' })!;
    expect(far.team.noResult).toBe(1);
    expect(far.me).toMatchObject({ knocks: 1, impossible: 1, noResult: 0 });
    const down = run([[1000, knock('b', 'x')], [2000, knock()], [20_000, kill('a')]])!;
    expect(down.me!.knocks).toBe(0);
  });

  it('다른 팀원이 해결한 기절은 내 성공도 실패도 아니다', () => {
    expect(run([[1000, knock()], [15_000, revive('c')]])!.me).toMatchObject({ knocks: 1, credits: 0, resolvedByTeam: 1, noResult: 0, assessable: 0 });
  });

  it('한 적이 두 명을 눕히고 처치되면 최근 기절에 한 번만 인정한다', () => {
    const result = run([[1000, knock()], [3000, knock('c')], [5000, kill('enemy', 'b')], [30_000, kill('a', 'x')], [30_001, kill('c', 'x')]])!;
    expect(result.team).toMatchObject({ knocks: 2, credits: 1, alreadyResolved: 1, noResult: 0 });
  });

  it('내가 눕힌 팀원을 내가 살린 것은 빼고, 다른 팀원의 실수를 살린 것은 개인 대응으로 인정한다', () => {
    const mine = run([[1000, knock('a', 'b')], [15_000, revive('b')]])!;
    expect(mine.me).toMatchObject({ knocks: 0, credits: 0, assessable: 0 });
    expect(mine.team).toMatchObject({ knocks: 0, credits: 0 });
    expect(mine.firstKnocks).toEqual([]);
    const others = run([[1000, knock('a', 'c')], [15_000, revive('b')]])!;
    expect(others.me).toMatchObject({ credits: 1, revives: 1 });
    expect(others.team.credits).toBe(0);
    // 자기 투척물로 누운 팀원을 살린 것은 그대로 인정한다.
    expect(run([[1000, knock('a', 'a')], [15_000, revive('b')]])!.me!.credits).toBe(1);
  });

  it('별칭 이벤트와 중복 이벤트는 한 번만 센다', () => {
    const result = run([[1000, knock()], [1000, { ...knock(), _T: 'LogPlayerMakeDBNO' }], [5000, kill('enemy', 'b')], [5000, { ...kill('enemy', 'b'), _T: 'LogPlayerKill' }], [20_000, revive()], [20_001, revive()]])!;
    expect(result.team).toMatchObject({ knocks: 1, credits: 1.5 });
  });

  it('위치를 모르거나 끝을 모르거나 자가 소생이면 측정 불가다', () => {
    const noPosition = new KnockResponseCollector(new Set(['a', 'b']), 'duo', 'b');
    noPosition.observe({ _T: 'LogMatchStart' }, 0);
    noPosition.observe(knock(), 1000); noPosition.observe(kill('a'), 20_000); noPosition.observe({ _T: 'LogMatchEnd' }, 30_000);
    expect(noPosition.result()!.team).toMatchObject({ unmeasured: 1, assessable: 0 });
    expect(run([[1000, knock()]])!.team.unmeasured).toBe(1);
    expect(run([[1000, knock()], [12_000, revive('a', 'a')]])!.team).toMatchObject({ revives: 0, unmeasured: 1 });
    // 15초 넘게 오래된 위치는 쓰지 않는다.
    expect(run([[60_000, knock()], [90_000, kill('a')]])!.team.unmeasured).toBe(1);
  });

  it('차량을 탄 팀원은 달리는 속도로 불가능하다고 단정하지 않는다', () => {
    const far: Array<[number, Record<string, unknown>]> = [[900, pos('b', 300)], [1000, knock()], [20_000, kill('a')]];
    const ride = { _T: 'LogVehicleRide', character: { accountId: 'b' } };
    expect(run(far, { ids: ['a', 'b'], mode: 'duo' })!.team).toMatchObject({ impossible: 1, unmeasured: 0 });
    expect(run([[800, ride], ...far], { ids: ['a', 'b'], mode: 'duo' })!.team).toMatchObject({ impossible: 0, unmeasured: 1 });
    expect(run([far[0], far[1], [5000, ride], far[2]], { ids: ['a', 'b'], mode: 'duo' })!.team.unmeasured).toBe(1);
  });

  it('재투입한 팀원의 다음 기절을 새로 센다', () => {
    const result = run([[1000, knock()], [5000, kill('a')], [100_000, { _T: 'LogPlayerCreate', character: at('a') }], [200_000, knock('a', 'e2')], [205_000, kill('e2', 'c')]])!;
    expect(result.team).toMatchObject({ knocks: 2, trades: 1, impossible: 1 });
  });

  it('솔로와 끝까지 기록되지 않은 경기는 판정하지 않는다', () => {
    expect(run([], { mode: 'solo' })).toBeNull();
    expect(run([[1000, knock()]], { end: false })).toBeNull();
  });

  it('먼저 기절한 기록은 맞교환을 빼고 팀이 무너졌는지 함께 남긴다', () => {
    const wipe: Array<[number, Record<string, unknown>]> = [[1000, knock()], [3000, knock('b')], [4000, knock('c')], [5000, kill('d')]];
    expect(run(wipe)!.firstKnocks).toEqual([[0, 1, 1]]);
    expect(run([[500, { ...knock('enemy2', null), attacker: at('a') }], ...wipe])!.firstKnocks).toEqual([]);
    expect(run([[1000, knock()], [15_000, revive()]])!.firstKnocks).toEqual([[0, 1, 0]]);
  });
});

describe("readKnockResponse", () => {
  const counts = { knocks: 3, credits: 1, responded: 1, revives: 1, trades: 0, both: 0, resolvedByTeam: 0, impossible: 1, alreadyResolved: 0, noResult: 1, unmeasured: 0, assessable: 2 };
  it("온전한 기록만 읽고 없거나 틀린 값은 null로 둔다", () => {
    expect(readKnockResponse(counts)).toEqual(counts);
    for (const value of [undefined, null, 3, {}, { ...counts, revives: undefined }, { ...counts, trades: -1 }, { ...counts, responded: 5 }]) {
      expect(readKnockResponse(value)).toBeNull();
    }
  });
});
