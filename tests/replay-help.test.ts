// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TelemetryPlayer from "@/components/map/TelemetryPlayer";
import { ReplayHelpDialog } from "@/components/map/telemetry/ReplayHelpDialog";
import { advanceReplayTime, REPLAY_HELP_SEEN_KEY } from "@/lib/replay/replayShortcuts";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const noop = () => {};
const playerProps = {
  loopRange: null, setLoopRange: noop, events: [], teamNames: ["Me"], isPlaying: false, setIsPlaying: noop, playbackSpeed: 1, setPlaybackSpeed: noop,
  getMomentMs: () => 0, currentTimeMs: 0, setCurrentTimeMs: noop, maxTimeMs: 60_000, loading: false, error: null,
  showZone: true, onToggleZone: noop, showCombatDots: true, onToggleCombatDots: noop, showShotDots: true, onToggleShotDots: noop,
  hiddenPlayers: [], onTogglePlayer: noop, showPlayerNames: false, onTogglePlayerNames: noop, showFlightPath: true, onToggleFlightPath: noop,
  showVision: false, onToggleVision: noop, autoZoom: true, onToggleAutoZoom: noop,
  followPlayer: null, onFollowPlayerChange: noop, fightStarts: [8000, 48000], onClose: noop,
};

// 이 실행 환경의 jsdom localStorage는 쓸 수 없어 테스트용 저장소로 바꾼다.
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("리플레이 사용법 창", () => {
  it("열리면 닫기 버튼에 포커스를 두고 Esc·바깥 클릭으로 닫힌다", () => {
    const onClose = vi.fn();
    render(React.createElement(ReplayHelpDialog, { open: true, onClose }));
    const dialog = screen.getByRole("dialog", { name: "리플레이 사용법" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "사용법 닫기" }));
    expect(dialog.textContent).toContain("150m");
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("닫혀 있으면 그리지 않는다", () => {
    render(React.createElement(ReplayHelpDialog, { open: false, onClose: noop }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("재생 패널의 사용법 진입", () => {
  it("처음에는 안내를 띄우고, ? 키로 열면 다시 띄우지 않는다", () => {
    vi.useFakeTimers();
    const view = render(React.createElement(TelemetryPlayer, playerProps));
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByText("여기를 눌러 리플레이 사용법 보기")).toBeTruthy();
    fireEvent.keyDown(window, { key: "?", shiftKey: true });
    expect(screen.getByRole("dialog", { name: "리플레이 사용법" })).toBeTruthy();
    expect(screen.queryByText("여기를 눌러 리플레이 사용법 보기")).toBeNull();
    expect(localStorage.getItem(REPLAY_HELP_SEEN_KEY)).toBe("1");
    view.unmount();
    render(React.createElement(TelemetryPlayer, playerProps));
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText("여기를 눌러 리플레이 사용법 보기")).toBeNull();
  });

  it("입력 칸에서 누른 ?는 사용법을 열지 않는다", () => {
    render(React.createElement(TelemetryPlayer, playerProps));
    const input = document.createElement("input"); document.body.append(input);
    fireEvent.keyDown(input, { key: "?" });
    expect(screen.queryByRole("dialog")).toBeNull();
    input.remove();
  });

  it("안내는 10초 뒤 저절로 사라진다", () => {
    vi.useFakeTimers();
    render(React.createElement(TelemetryPlayer, playerProps));
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByText("여기를 눌러 리플레이 사용법 보기")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByText("여기를 눌러 리플레이 사용법 보기")).toBeNull();
  });
});

it("3D도 5초 이동과 저배속을 지원하고 배속 필드의 키는 무시한다", async () => {
  const { default: Timeline } = await import("@/components/replay/ReplayTimeline");
  const seek = vi.fn();
  render(React.createElement(Timeline, { ...playerProps, setCurrentTimeMs: seek, players: [], timelineMarkers: [], formatTime: String }));
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(seek).toHaveBeenCalledWith(5000);
  fireEvent.keyDown(screen.getByLabelText("재생 위치"), { key: "ArrowRight" });
  expect(seek).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(screen.getByLabelText("재생 배속"), { key: "ArrowRight" });
  expect(seek).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("다음 교전"));
  expect(seek).toHaveBeenCalledTimes(3);
  expect(screen.getByText("0.25x")).toBeTruthy();
});

it("교전 시작 3초 전에서 이전 교전을 누르면 한 단계 더 이동한다", async () => {
  const { default: Timeline } = await import("@/components/replay/ReplayTimeline");
  const seek = vi.fn();
  render(React.createElement(Timeline, { ...playerProps, getMomentMs: () => 45000, fightStarts: [8000, 48000],
    currentTimeMs: 45000, setCurrentTimeMs: seek, timelineMarkers: [], formatTime: String }));
  fireEvent.click(screen.getByText("이전 교전"));
  expect(seek).toHaveBeenCalledWith(5000);
});

it("3D 교전 대상이 없어도 시점 복구가 가능하다", async () => {
  const { default: HUD } = await import("@/components/replay/ReplayHUD");
  const onFrameScene = vi.fn();
  render(React.createElement(HUD, { canFrameCombat: false, onFrameScene }));
  fireEvent.click(screen.getByText("교전 시점"));
  expect(onFrameScene).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("시점 초기화"));
  expect(onFrameScene).toHaveBeenCalledWith(false);
});

it("2D 슬라이더를 드래그해 재생 시간을 변경한다", () => {
  const seek = vi.fn();
  render(React.createElement(TelemetryPlayer, { ...playerProps, setCurrentTimeMs: seek }));
  fireEvent.change(screen.getByLabelText("재생 위치"), { target: { value: "12500" } });
  expect(seek).toHaveBeenCalledWith(12500);
});

it("사망 복기는 경기 시작 전으로 이동하지 않고 재생한다", () => {
  const seek = vi.fn();
  const play = vi.fn();
  const speed = vi.fn();
  render(React.createElement(TelemetryPlayer, { ...playerProps, playbackSpeed: 60, setPlaybackSpeed: speed, deathMs: 9000, setCurrentTimeMs: seek, setIsPlaying: play }));
  fireEvent.click(screen.getByText("사망 복기"));
  expect(seek).toHaveBeenCalledWith(0);
  expect(speed).toHaveBeenCalledWith(1);
  expect(play).toHaveBeenCalledWith(true);
});

it("15초 반복은 프레임 초과분을 보존하고 해제 후 끝에서 정지한다", () => {
  const loop = { start: 5000, end: 20000 };
  expect(advanceReplayTime(20100, 20000, loop)).toBe(5100);
  expect(advanceReplayTime(50100, 20000, loop)).toBe(5100);
  expect(advanceReplayTime(20100, 20000, null)).toBe(20000);
  const setLoopRange = vi.fn();
  render(React.createElement(TelemetryPlayer, { ...playerProps, getMomentMs: () => 5000, currentTimeMs: 5000, setLoopRange }));
  fireEvent.click(screen.getByText("15초 반복"));
  expect(setLoopRange).toHaveBeenCalledWith(loop);
});

it("아군 피기절과 일반 기절을 독립적으로 표시한다", () => {
  const events = ["Me", "Other"].map(victim => ({
    type: "groggy", relativeTimeMs: 2500, attacker: victim === "Me" ? "Enemy" : "Me", isTeamAttacker: victim !== "Me", victim, isTeamVictim: victim === "Me",
  })) as React.ComponentProps<typeof TelemetryPlayer>["events"];
  render(React.createElement(TelemetryPlayer, { ...playerProps, events }));
  fireEvent.click(screen.getByLabelText("리플레이 설정"));
  fireEvent.click(screen.getByRole("button", { name: "기절" }));
  expect(screen.queryByTitle(/Me \(다운/)).toBeTruthy();
  expect(screen.queryByTitle(/Other \(다운/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "아군 기절" }));
  expect(screen.queryByTitle(/Me \(다운/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "기절" }));
  expect(screen.queryByTitle(/Other \(다운/)).toBeTruthy();
});

it("도움말 안에서는 Tab이 머물고 방향키가 뒤의 재생 시각을 바꾸지 않는다", () => {
  const seek = vi.fn();
  render(React.createElement(TelemetryPlayer, { ...playerProps, setCurrentTimeMs: seek }));
  const play = screen.getByLabelText("재생");
  play.focus();
  fireEvent.keyDown(play, { key: "?" });
  const close = screen.getByLabelText("사용법 닫기");
  fireEvent.keyDown(close, { key: "ArrowRight" });
  fireEvent.keyDown(close, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  expect(seek).not.toHaveBeenCalled();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(document.activeElement).toBe(play);
});

it("같은 초의 사건을 구분해 정확한 밀리초로 이동하고 멈춘다", () => {
  const seek = vi.fn(), pause = vi.fn();
  const events = [12001, 12999].map((relativeTimeMs, index) => ({
    type: "kill", relativeTimeMs, isTeamAttacker: true, attacker: "Me", victim: "Enemy" + index,
  })) as React.ComponentProps<typeof TelemetryPlayer>["events"];
  render(React.createElement(TelemetryPlayer, { ...playerProps, events, setCurrentTimeMs: seek, setIsPlaying: pause }));
  const list = screen.getByLabelText("사건 목록");
  expect(list.textContent).toContain("Enemy1");
  fireEvent.change(list, { target: { value: "1" } });
  expect(seek).toHaveBeenCalledWith(12999);
  expect(pause).toHaveBeenCalledWith(false);
});

it("선수 패널의 방향키는 뒤의 시계를 움직이지 않고 Space 자동 반복도 무시한다", async () => {
  const { default: Timeline } = await import("@/components/replay/ReplayTimeline");
  const seek = vi.fn(), play = vi.fn();
  render(React.createElement(Timeline, { ...playerProps, setCurrentTimeMs: seek, setIsPlaying: play,
    players: [], timelineMarkers: [], formatTime: String }));
  const panel = render(React.createElement("div", { role: "dialog", "aria-modal": true },
    React.createElement("button", null, "패널 닫기")));
  fireEvent.keyDown(screen.getByText("패널 닫기"), { key: "ArrowRight" });
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  fireEvent.keyDown(document.body, { key: " " });
  expect(play).not.toHaveBeenCalled();
  panel.unmount();
  expect(seek).not.toHaveBeenCalled();
  const time = screen.getByLabelText("재생 위치");
  fireEvent.keyDown(time, { key: " " });
  fireEvent.keyDown(time, { key: " ", repeat: true });
  expect(play).toHaveBeenCalledTimes(1);
});

it("재생 시간이 지나거나 일시 정지해도 수동으로 선택한 조작부 상태를 유지한다", () => {
  vi.useFakeTimers();
  const view = render(React.createElement(TelemetryPlayer, playerProps));
  fireEvent.click(screen.getByTitle("조작부 숨기기"));
  expect(screen.getByLabelText("조작부 표시")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("조작부 표시"));
  view.rerender(React.createElement(TelemetryPlayer, { ...playerProps, isPlaying: true }));
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.queryByLabelText("조작부 표시")).toBeNull();
  fireEvent.click(screen.getByTitle("조작부 숨기기"));
  view.rerender(React.createElement(TelemetryPlayer, playerProps));
  fireEvent.click(screen.getByLabelText("조작부 표시"));
  expect(screen.getByLabelText("재생")).toBeTruthy();
});

it("좌석 변경은 한 번의 탑승으로, 사망 후 같은 팀 동시 복귀는 한 건의 재투입으로 표시한다", () => {
  const events = ([
    { type: "create", name: "A", relativeTimeMs: 0 },
    { type: "ride", isTeam: true, name: "A", vehicle: "car", x: 8, y: 10, relativeTimeMs: 10 },
    { type: "leave", isTeam: true, name: "A", vehicle: "car", x: 8, y: 10, relativeTimeMs: 100 },
    { type: "ride", isTeam: true, name: "A", vehicle: "car", x: 9, y: 10, relativeTimeMs: 101 },
    { type: "kill", victim: "B", relativeTimeMs: 200 },
    { type: "kill", victim: "C", relativeTimeMs: 210 },
    { type: "recall_pending", name: "B", relativeTimeMs: 300 },
    { type: "create", name: "B", relativeTimeMs: 5000, teamId: 17 },
    { type: "create", name: "C", relativeTimeMs: 5014, teamId: 17 },
  ] as const).map(event => ({ time: new Date(event.relativeTimeMs).toISOString(), x: 0, y: 0, ...event }));
  const seek = vi.fn(), follow = vi.fn();
  render(React.createElement(TelemetryPlayer, { ...playerProps, events, setCurrentTimeMs: seek, onFollowPlayerChange: follow }));
  expect(screen.getAllByText("차량 탑승")).toHaveLength(1);
  expect(screen.queryByText("차량 하차")).toBeNull();
  const markers = () => document.querySelectorAll("[data-event-ms]:not([data-combat])");
  expect(markers()).toHaveLength(0);
  fireEvent.click(screen.getByText("설정"));
  fireEvent.click(screen.getByLabelText("차량 탑승"));
  fireEvent.click(screen.getByLabelText("재투입"));
  expect(markers()).toHaveLength(2);
  fireEvent.click(screen.getByLabelText("차량 탑승"));
  expect(markers()).toHaveLength(1);
  expect(markers()[0].getAttribute("data-event-ms")).toBe("5000");
  fireEvent.click(screen.getByText("사건"));
  fireEvent.click(screen.getByText("B · C"));
  expect(seek).toHaveBeenCalledWith(5000);
  expect(follow).toHaveBeenCalledWith("B");
});
