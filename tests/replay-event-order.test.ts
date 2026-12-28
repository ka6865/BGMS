import { describe, expect, it } from 'vitest';
import { replayLifeEvents, hitWindowMs, lastReplayEvent, finiteReplayPoint, orderedReplayEvents, replayPlayerStatus } from '@/lib/replay/orderedEvents';

describe('replay temporal evidence',()=>{
  it('orders timestamps without changing cached source and rejects invalid time',()=>{
    const source=[{relativeTimeMs:120000},{relativeTimeMs:10000},{relativeTimeMs:NaN}];
    expect(orderedReplayEvents(source)).toEqual([source[1],source[0]]);expect(source[0].relativeTimeMs).toBe(120000);
  });
  it('shows the correct life before and after recall even with unordered events',()=>{
    const events=[{type:'kill',victim:'A',relativeTimeMs:300},{type:'create',name:'A',relativeTimeMs:200},{type:'kill',victim:'A',relativeTimeMs:100}];
    expect(replayPlayerStatus(events,'a',50)).toBe('normal');
    expect(replayPlayerStatus(events,'a',150)).toBe('dead');
    expect(replayPlayerStatus(events,'a',250)).toBe('normal');
    expect(replayPlayerStatus(events,'a',350)).toBe('dead');
  });
  it('preserves valid map-edge zero coordinates while rejecting missing and nonfinite ones',()=>{
    expect(finiteReplayPoint(0,100)).toBe(true);expect(finiteReplayPoint(100,0)).toBe(true);
    expect(finiteReplayPoint(null,100)).toBe(false);expect(finiteReplayPoint(Infinity,100)).toBe(false);
  });
});

it("정지와 고배속에서 명중선 범위를 구분하고 같은 시각의 마지막 사건부터 조회한다", () => {
  const events = [200, 300, 300, 400].map(relativeTimeMs => ({ relativeTimeMs }));
  expect([199, 200, 300, 399, 400].map(t => lastReplayEvent(events, t))).toEqual([-1, 0, 2, 2, 3]);
  expect(hitWindowMs(false, 60)).toBe(600);
  expect(hitWindowMs(true, 60)).toBe(30000);
});

it("일반 소생과 사망 후 복귀를 구별하고 원본을 보존한다", () => {
  const revive = { type:"revive", victim:"Me", relativeTimeMs:30 };
  const events = replayLifeEvents([revive, {type:"kill", victim:"me", relativeTimeMs:10},
    {type:"recall_pending", name:"Me", relativeTimeMs:20}, {...revive,relativeTimeMs:5}]);
  expect(events.map(e => e.type)).toEqual(["revive","kill","recall_pending","create"]);
  expect(events[3].name).toBe("Me");
  expect(revive.type).toBe("revive");
  expect(replayLifeEvents(events)).toEqual(events);
});
