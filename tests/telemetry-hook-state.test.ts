// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchTelemetryPayloadMock, TelemetryFetchErrorMock } = vi.hoisted(() => ({
  fetchTelemetryPayloadMock: vi.fn(),
  TelemetryFetchErrorMock: class TelemetryFetchErrorMock extends Error {
    status: number;
    errorCode: string | null;
    retryable: boolean;
    constructor(message: string, details: { status?: number; errorCode?: string | null; retryable?: boolean } = {}) {
      super(message);
      this.status = details.status ?? 0;
      this.errorCode = details.errorCode ?? null;
      this.retryable = details.retryable === true;
    }
  },
}));

vi.mock("../lib/pubg-analysis/fetchTelemetryPayload", () => ({
  fetchTelemetryPayload: fetchTelemetryPayloadMock,
  TelemetryFetchError: TelemetryFetchErrorMock,
}));

import { useTelemetry } from "../hooks/useTelemetry";
import { buildVehicleTracks, vehicleAt } from "../lib/replay/replayInterpolation";
import { joinVehicleCluster, sameReplayVehicle, type VehicleCluster } from "../lib/replay/replay3dHelpers";
import type { TelemetryMode, TelemetryPlatform } from "../lib/pubg-analysis/telemetryIdentity";
import { TelemetryFetchError } from "../lib/pubg-analysis/fetchTelemetryPayload";

const useTelemetryWithMode = useTelemetry as unknown as (
  matchId: string | null,
  nickname: string | null,
  platform: TelemetryPlatform | null,
  mode: TelemetryMode | null,
  mapName: string,
) => ReturnType<typeof useTelemetry>;

function telemetryPayload(matchId: string, eventName: string) {
  return {
    identity: {
      matchId,
      platform: "steam" as const,
      playerKey: "a".repeat(32),
      mode: "lite" as const,
      telemetryVersion: 60,
    },
    startTime: "2026-07-18T00:00:00.000Z",
    teammates: ["b".repeat(32)],
    teamNames: [eventName],
    events: [{
      type: "position",
      time: "2026-07-18T00:00:00.000Z",
      name: eventName,
      x: 100,
      y: 200,
      relativeTimeMs: 100,
    }],
    zoneEvents: [{ relativeTimeMs: 0 }],
    mapName: "Baltic_Main",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("useTelemetry identity 전환", () => {
  beforeEach(() => {
    fetchTelemetryPayloadMock.mockReset();
  });

  it("마지막 좌표 뒤에는 남은 위치를 다시 탐색하지 않고 되감기 때 갱신한다", async () => {
    const payload = telemetryPayload("match-1", "A");
    payload.events.push({ ...payload.events[0], name: "B", relativeTimeMs: 5000 });
    fetchTelemetryPayloadMock.mockResolvedValue(payload);
    const { result } = renderHook(() => useTelemetry("match-1", "A", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));
    const read = vi.fn(() => "B");
    Object.defineProperty(result.current.events[1], "name", { get: read });
    act(() => result.current.setCurrentTimeMs(500));
    const first = read.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    act(() => result.current.setCurrentTimeMs(600));
    expect(read).toHaveBeenCalledTimes(first);
    act(() => result.current.setCurrentTimeMs(400));
    expect(read.mock.calls.length).toBeGreaterThan(first);
  });

  it("platform이 누락되면 이전 events·team·zone·timeline을 즉시 비운다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue(telemetryPayload("match-1", "OldPlayer"));
    const { result, rerender } = renderHook(
      ({ platform }: { platform: "steam" | null }) =>
        useTelemetry("match-1", "OldPlayer", platform, "lite", "erangel"),
      { initialProps: { platform: "steam" as "steam" | null } },
    );

    await waitFor(() => expect(result.current.events).toHaveLength(1));
    act(() => result.current.setCurrentTimeMs(500));

    rerender({ platform: null });

    expect(result.current.events).toEqual([]);
    expect(result.current.teammates).toEqual([]);
    expect(result.current.teamNames).toEqual([]);
    expect(result.current.zoneEvents).toEqual([]);
    expect(result.current.currentTimeMs).toBe(0);
    expect(result.current.maxTimeMs).toBe(0);
  });

  it("14일 초과가 요약에서 확인되면 리플레이 요청 없이 만료 상태가 된다", async () => {
    const { result } = renderHook(() => useTelemetry(
      "match-old", "Player", "steam", "lite", "erangel", null, undefined, "2026-07-20T00:00:00.000Z",
    ));

    await waitFor(() => expect(result.current.errorKind).toBe("expired"));
    expect(result.current.errorCode).toBe("PUBG_MATCH_DETAIL_EXPIRED");
    expect(fetchTelemetryPayloadMock).not.toHaveBeenCalled();
    expect(result.current.events).toEqual([]);
  });

  it("매치 날짜가 없으면 통신 실패와 구분하고 서버의 명시적 410 만료 코드를 보존한다", async () => {
    fetchTelemetryPayloadMock.mockRejectedValue(new TelemetryFetchError("기간 만료", {
      status: 410,
      errorCode: "PUBG_MATCH_DETAIL_EXPIRED",
      retryable: false,
    }));
    const { result } = renderHook(() => useTelemetry("match-unknown", "Player", "steam", "lite", "erangel"));

    await waitFor(() => expect(result.current.errorKind).toBe("expired"));
    expect(result.current.errorCode).toBe("PUBG_MATCH_DETAIL_EXPIRED");
  });

  it("새 identity 요청이 실패해도 이전 성공 궤적을 복원하지 않는다", async () => {
    fetchTelemetryPayloadMock
      .mockResolvedValueOnce(telemetryPayload("match-1", "OldPlayer"))
      .mockRejectedValueOnce(new Error("텔레메트리 요청에 실패했습니다."));
    const { result, rerender } = renderHook(
      ({ matchId }) => useTelemetry(matchId, "Player", "steam", "lite", "erangel"),
      { initialProps: { matchId: "match-1" } },
    );

    await waitFor(() => expect(result.current.events).toHaveLength(1));
    rerender({ matchId: "match-2" });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.events).toEqual([]);
    expect(result.current.teamNames).toEqual([]);
    expect(result.current.zoneEvents).toEqual([]);
    expect(result.current.maxTimeMs).toBe(0);
  });

  it("중단된 이전 identity 응답이 새 identity 상태를 덮어쓰지 못한다", async () => {
    const oldRequest = deferred<ReturnType<typeof telemetryPayload>>();
    const newRequest = deferred<ReturnType<typeof telemetryPayload>>();
    fetchTelemetryPayloadMock
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    const { result, rerender } = renderHook(
      ({ matchId }) => useTelemetry(matchId, "Player", "steam", "lite", "erangel"),
      { initialProps: { matchId: "match-1" } },
    );

    await waitFor(() => expect(fetchTelemetryPayloadMock).toHaveBeenCalledTimes(1));
    const oldSignal = fetchTelemetryPayloadMock.mock.calls[0][1].signal as AbortSignal;
    rerender({ matchId: "match-2" });
    await waitFor(() => expect(fetchTelemetryPayloadMock).toHaveBeenCalledTimes(2));
    expect(oldSignal.aborted).toBe(true);

    await act(async () => newRequest.resolve(telemetryPayload("match-2", "NewPlayer")));
    await waitFor(() => expect(result.current.teamNames).toEqual(["NewPlayer"]));
    await act(async () => oldRequest.resolve(telemetryPayload("match-1", "OldPlayer")));

    expect(result.current.teamNames).toEqual(["NewPlayer"]);
    expect(result.current.events[0]?.name).toBe("NewPlayer");
  });

  it("같은 컴포넌트에서 mode가 바뀌면 이전 요청을 중단하고 새 identity를 요청한다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue(telemetryPayload("match-1", "Player"));
    const { rerender } = renderHook(
      ({ mode }: { mode: TelemetryMode }) =>
        useTelemetryWithMode("match-1", "Player", "steam", mode, "erangel"),
      { initialProps: { mode: "lite" as TelemetryMode } },
    );

    await waitFor(() => expect(fetchTelemetryPayloadMock).toHaveBeenCalledTimes(1));
    const firstSignal = fetchTelemetryPayloadMock.mock.calls[0][1].signal as AbortSignal;
    expect(fetchTelemetryPayloadMock.mock.calls[0][0]).toMatchObject({ mode: "lite" });

    rerender({ mode: "full" });

    await waitFor(() => expect(fetchTelemetryPayloadMock).toHaveBeenCalledTimes(2));
    expect(firstSignal.aborted).toBe(true);
    expect(fetchTelemetryPayloadMock.mock.calls[1][0]).toMatchObject({ mode: "full" });
  });
});

describe("useTelemetry 팀 식별", () => {
  beforeEach(() => {
    fetchTelemetryPayloadMock.mockReset();
  });

  it("적 공격자가 우리 팀원을 공격한 combat 이벤트의 teamId로 우리 스쿼드에 합류하지 않는다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      identity: {
        matchId: "match-1",
        platform: "steam",
        playerKey: "a".repeat(32),
        mode: "lite",
        telemetryVersion: 60,
      },
      startTime: "2026-07-18T00:00:00.000Z",
      teammates: ["b".repeat(32), "c".repeat(32), "d".repeat(32)],
      teamNames: ["Me", "MateOne", "MateTwo", "MateThree"],
      events: [{
        type: "groggy",
        time: "2026-07-18T00:01:00.000Z",
        attacker: "EnemyOne",
        victim: "MateOne",
        teamId: 999,
        isTeamAttacker: false,
        isTeamVictim: true,
        x: 100,
        y: 200,
        relativeTimeMs: 1000,
      }],
      zoneEvents: [],
      mapName: "Desert_Main",
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "miramar"));
    await waitFor(() => expect(result.current.events).toHaveLength(1));

    act(() => result.current.setCurrentTimeMs(1000));

    await waitFor(() => expect(result.current.currentStates.enemyone).toBeDefined());
    expect(result.current.currentStates.enemyone.teamId).not.toBe(999);
    expect(result.current.currentStates.mateone.teamId).toBe(999);
  });
});

describe("useTelemetry 재생 상태 보간", () => {
  beforeEach(() => {
    fetchTelemetryPayloadMock.mockReset();
  });

  function positionAt(relativeTimeMs: number, x: number, health: number) {
    return {
      type: "position",
      time: "2026-07-18T00:00:00.000Z",
      name: "Me",
      x,
      y: 200,
      health,
      relativeTimeMs,
    };
  }

  it("복귀·중복 사망·되감기에 맞춰 해당 시각까지 사망 수를 센다", async () => {
    const death = {type:"kill", victim:"Me", relativeTimeMs:1000};
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [positionAt(0,100,100), death, {...death},
        {type:"create", name:"Me", relativeTimeMs:3000}, positionAt(4100,800,100),
        {...death, relativeTimeMs:6000}],
    });
    const {result} = renderHook(() => useTelemetry("match-1","Me","steam","full","erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(6));
    for (const [time, deaths] of [[3000,1],[4100,1],[6000,2],[500,0],[6000,2]]) {
      act(() => result.current.setCurrentTimeMs(time));
      const me = result.current.currentStates.me;
      expect(me.deaths ?? 0).toBe(deaths);
      expect(me.returnedAtMs).toBe(time >= 4100 ? 4100 : undefined);
    }
  });

  it("공개 스쿼드 경기에서 복귀 대기와 누적 사망 수가 탐색 방향에 무관하다", async () => {
    const data = JSON.parse(readFileSync("public/learn/replays/2026-09-22-squad.json", "utf8"));
    fetchTelemetryPayloadMock.mockResolvedValue(data);
    const {result} = renderHook(() => useTelemetry(data.identity.matchId, "Curry77777", "steam", "full", "Erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(data.events.length));
    const seek = (time: number) => {
      act(() => result.current.setCurrentTimeMs(time));
      return result.current.playheadRef.current.states;
    };
    const gap = seek(540309);
    expect(gap.curry77777).toMatchObject({awaitingPosition:true, deaths:1});
    expect(seek(542463).curry77777).toMatchObject({awaitingPosition:false, returnedAtMs:542463, deaths:1});
    const end = seek(result.current.maxTimeMs);
    expect([end.curry77777.deaths, end.damx1ng.deaths, end.wuhusihai_yanque.deaths]).toEqual([1,2,2]);
    expect(seek(540309)).toEqual(gap);
    expect(seek(result.current.maxTimeMs)).toEqual(end);
  });

  it("긴 순방향 탐색과 처음부터 재구성한 팀·차량·사망 상태가 같다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [{...positionAt(0,100,100), teamId:7},
        {type:"ride", name:"Me", vehicle:"UAZ", relativeTimeMs:5000},
        {type:"kill", victim:"Other", isSystem:true, attacker:"환경/자연사", relativeTimeMs:7000},
        positionAt(15000,400,100)],
    });
    const {result} = renderHook(() => useTelemetry("match-1","Me","steam","full","erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(4));
    const seek = (time: number) => act(() => result.current.setCurrentTimeMs(time));
    seek(5500);
    seek(11000);
    const forward = result.current.currentStates;
    expect(forward.me).toMatchObject({teamId:7, isInVehicle:true});
    expect(forward.other.deaths).toBe(1);
    seek(0);
    seek(11000);
    expect(result.current.currentStates).toEqual(forward);
  });

  it("위치는 보간하고 체력은 다음 관측 전까지 마지막 관측값을 유지한다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [positionAt(0, 100, 100), positionAt(10_000, 300, 40)],
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));

    act(() => result.current.setCurrentTimeMs(5_000));

    await waitFor(() => expect(result.current.currentStates.me?.x).toBe(200));
    expect(result.current.currentStates.me.health).toBe(100);
  });

  it("다음 관측 체력이 0이어도 100으로 바꿔 보간하지 않는다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [positionAt(0, 100, 20), positionAt(10_000, 300, 0)],
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));

    act(() => result.current.setCurrentTimeMs(5_000));

    await waitFor(() => expect(result.current.currentStates.me?.x).toBe(200));
    expect(result.current.currentStates.me.health).toBe(20);
  });
});

describe("useTelemetry 긴 좌표 공백", () => {
  beforeEach(() => {
    fetchTelemetryPayloadMock.mockReset();
  });

  it("재배치처럼 긴 공백 사이는 보간하지 않고 마지막 위치를 유지한다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [
        { type: "position", time: "2026-07-18T00:00:00.000Z", name: "Me", x: 100, y: 200, health: 100, relativeTimeMs: 0 },
        { type: "position", time: "2026-07-18T00:07:00.000Z", name: "Me", x: 7000, y: 200, health: 100, relativeTimeMs: 420_000 },
      ],
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));

    act(() => result.current.setCurrentTimeMs(210_000));

    await waitFor(() => expect(result.current.currentStates.me).toBeDefined());
    expect(result.current.currentStates.me.x).toBe(100);
  });
});

describe("useTelemetry 재생 루프", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 1_000_000;

  beforeEach(() => {
    fetchTelemetryPayloadMock.mockReset();
    frames = [];
    now = 1_000_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function runFrame(elapsedMs: number) {
    now += elapsedMs;
    const pending = frames;
    frames = [];
    act(() => pending.forEach((callback) => callback(now)));
  }

  it("60배속에서도 숨긴 탭의 시간을 건너뛰지 않고 복귀 후 이어 간다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({ ...telemetryPayload("match-1", "Me"), matchEndMs: 600_000 });
    const { result, unmount } = renderHook(() => useTelemetry("match-1", "Me", "steam", "full", "erangel"));
    await waitFor(() => expect(result.current.maxTimeMs).toBe(600_000));
    act(() => {
      result.current.setPlaybackSpeed(60);
      result.current.setIsPlaying(true);
    });
    runFrame(100);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    runFrame(500);
    expect(result.current.playheadRef.current.timeMs).toBe(6000);
    now += 4000;
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    runFrame(100);
    expect(result.current.playheadRef.current.timeMs).toBe(12000);
    expect(result.current.isPlaying).toBe(true);
    unmount();
  });

  it("매 프레임 playheadRef만 진행하고 React 시간은 250ms 간격과 정지 시점에만 반영한다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [
        { type: "position", time: "2026-07-18T00:00:00.000Z", name: "Me", x: 100, y: 200, health: 100, relativeTimeMs: 0 },
        { type: "position", time: "2026-07-18T00:01:00.000Z", name: "Me", x: 700, y: 200, health: 100, relativeTimeMs: 60_000 },
      ],
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));

    act(() => result.current.setIsPlaying(true));
    runFrame(100);
    const committed = result.current.currentTimeMs;
    expect(committed).toBe(100);

    runFrame(100);
    runFrame(100);
    expect(result.current.playheadRef.current.timeMs).toBe(300);
    expect(result.current.currentTimeMs).toBe(committed);
    expect(result.current.playheadRef.current.states.me.x).toBe(103);

    runFrame(100);
    expect(result.current.currentTimeMs).toBe(400);

    runFrame(50);
    act(() => result.current.setIsPlaying(false));
    expect(result.current.currentTimeMs).toBe(450);
    expect(result.current.currentStates.me.x).toBe(104.5);
  });

  it("탐색하면 playheadRef와 React 시간을 함께 옮긴다", async () => {
    fetchTelemetryPayloadMock.mockResolvedValue({
      ...telemetryPayload("match-1", "Me"),
      events: [
        { type: "position", time: "2026-07-18T00:00:00.000Z", name: "Me", x: 100, y: 200, health: 100, relativeTimeMs: 0 },
        { type: "position", time: "2026-07-18T00:01:00.000Z", name: "Me", x: 700, y: 200, health: 100, relativeTimeMs: 60_000 },
      ],
    });

    const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "lite", "erangel"));
    await waitFor(() => expect(result.current.events).toHaveLength(2));

    act(() => result.current.setCurrentTimeMs(30_000));
    expect(result.current.currentTimeMs).toBe(30_000);
    expect(result.current.playheadRef.current.timeMs).toBe(30_000);
    expect(result.current.playheadRef.current.states.me.x).toBe(400);
  });
});

import { useReplayKeys } from "../hooks/useReplayKeys";
it("종료한 경기에서 버튼과 Space 모두 처음부터 재생한다", () => {
  const setCurrentTimeMs = vi.fn(), setIsPlaying = vi.fn();
  const {result, unmount} = renderHook(() => useReplayKeys({
    isPlaying:false, getMomentMs:() => 4000, maxTimeMs:4000, setCurrentTimeMs, setIsPlaying,
  }));
  result.current();
  window.dispatchEvent(new KeyboardEvent("keydown", {key:" "}));
  expect(setCurrentTimeMs.mock.calls).toEqual([[0],[0]]);
  expect(setIsPlaying.mock.calls).toEqual([[true],[true]]);
  unmount();
});

it("고배속 방향키는 화면 갱신 사이에도 실시간 위치를 기준으로 이동한다", () => {
  let ms = 1000;
  const seek = vi.fn();
  const { unmount } = renderHook(() => useReplayKeys({
    isPlaying: true, getMomentMs: () => ms, maxTimeMs: 60000, setCurrentTimeMs: seek, setIsPlaying: vi.fn(),
  }));
  ms += 12000;
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect(seek).toHaveBeenCalledWith(18000);
  unmount();
});

it("일시 오류 후 재시도하면 요청한 시각에서 다시 연다", async () => {
  fetchTelemetryPayloadMock.mockRejectedValueOnce(new TelemetryFetchError("실패", { retryable: true }))
    .mockResolvedValueOnce(telemetryPayload("match-1", "Player"));
  const { result, unmount } = renderHook(() => useTelemetry("match-1", "Player", "steam", "lite", "erangel", 80));
  await waitFor(() => expect(result.current.retry).toBeDefined());
  act(() => result.current.retry?.());
  await waitFor(() => expect(result.current.currentTimeMs).toBe(80));
  expect(result.current.retry).toBeUndefined();
  unmount();
});

it("잘못된 지도에서는 선수 좌표를 노출하지 않고 실제 지도만 반환한다", async () => {
  fetchTelemetryPayloadMock.mockResolvedValue(telemetryPayload("match-1", "Me"));
  const { result } = renderHook(() => useTelemetry("match-1", "Me", "steam", "full", "miramar"));
  await waitFor(() => expect(result.current.correctMap).toBe("Erangel"));
  expect(result.current.events).toEqual([]);
});

it("같은 차종이 나란히 달려도 2D와 3D에서 승하차 기록으로 동승자를 유지한다", async () => {
  const ride = (name: string, relativeTimeMs: number, x: number, type = "ride") =>
    ({ name, relativeTimeMs, x, y: 100, type, vehicle: "Urus" });
  const events = [
    ride("C", 0, 104), ride("A", 4000, 101), ride("A", 4090, 101, "leave"),
    ride("A", 4091, 100), ride("B", 6000, 102),
    ...["A", "B", "C"].map((name, i) => ({
      type: "position", name, relativeTimeMs: 20000, x: 500 + i, y: 100, vehicleId: "Urus",
    })),
    ride("A", 57000, 1000, "leave"), ride("A", 57000, 1001),
    ride("C", 57074, 950, "leave"), ride("A", 57075, 1001, "leave"),
    ride("B", 57330, 1001, "leave"), ride("B", 57331, 1002), ride("B", 58140, 1002, "leave"),
  ];
  fetchTelemetryPayloadMock.mockResolvedValue({ ...telemetryPayload("match-1", "A"), events });
  const { result } = renderHook(() => useTelemetry("match-1", "A", "steam", "full", "erangel"));
  await waitFor(() => expect(result.current.events).toHaveLength(events.length));
  const tracks = buildVehicleTracks(events, 1);
  for (const time of [20000, 57050, 7000]) {
    act(() => result.current.setCurrentTimeMs(time));
    const { a, b, c } = result.current.currentStates;
    expect(a.vehicleUniqueId).toBeTruthy();
    expect(sameReplayVehicle(a, b, a, b, 1)).toBe(true);
    expect(sameReplayVehicle(a, c, a, c, 1)).toBe(false);
    const clusters: VehicleCluster[] = [];
    for (const rider of [a, b, c]) {
      const v = vehicleAt(tracks.get(rider.name.toLowerCase()), time)!;
      expect(v.unique).toBe(rider.vehicleUniqueId);
      joinVehicleCluster(clusters, { name: rider.name, vehicleId: v.id!, uniqueId: v.unique, x: 0, z: 0 });
    }
    expect(clusters.map(c => c.riders)).toEqual([2, 1]);
  }
});

it("사녹 2D에서 10m 떨어져 탑승하고 함께 내린 구형 차량의 동승자를 묶는다", async () => {
  const rides = ["A","B"].map((name,i) => ({ type:"ride", name, vehicle:"Urus", x:100 + i*20, y:100, relativeTimeMs:100 }));
  const events = [...rides,
    ...rides.map((r,i) => ({ ...r, type:"position", vehicleId:r.vehicle, x:200+i, relativeTimeMs:2000 })),
    ...rides.map((r,i) => ({ ...r, type:"leave", x:300+i*8, relativeTimeMs:5000 }))];
  fetchTelemetryPayloadMock.mockResolvedValue({ ...telemetryPayload("match-1","A"), mapName:"Savage_Main", events });
  const { result, unmount } = renderHook(() => useTelemetry("match-1","A","steam","full","Sanhok"));
  await waitFor(() => expect(result.current.events).toHaveLength(events.length));
  act(() => result.current.setCurrentTimeMs(2000));
  const { a,b } = result.current.currentStates;
  expect(a.vehicleUniqueId).toBeTruthy();
  expect(b.vehicleUniqueId).toBe(a.vehicleUniqueId);
  expect(sameReplayVehicle({ vehicleId:"Urus" },{ vehicleId:"Urus" },rides[0],{x:200,y:100},0.5)).toBe(true);
  unmount();
});
