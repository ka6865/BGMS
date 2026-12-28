import { setReplayMoment, type ReplayView } from "../pubg-analysis/replay3dRequest";
// 2D 리플레이 키보드 조작과 장면 공유 링크 규칙.

export const REPLAY_STEP_MS = 5_000;
export const REPLAY_LONG_STEP_MS = 30_000;

export type ReplayKeyAction = { kind: "toggle" } | { kind: "seek"; deltaMs: number } | null;

/** 입력 중인 필드에서는 단축키를 쓰지 않는다. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true;
}

/** 포커스된 버튼·링크에서는 스페이스가 그 버튼을 누르므로 재생 토글과 겹치지 않게 한다. */
export function isActivationTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = (target as { tagName?: unknown }).tagName;
  return typeof tag === "string" && (tag.toUpperCase() === "BUTTON" || tag.toUpperCase() === "A");
}

/** 스페이스는 재생/정지, 좌우 방향키는 5초(Shift와 함께 30초) 이동. */
export function replayKeyAction(key: string, shiftKey: boolean): ReplayKeyAction {
  if (key === " " || key === "Spacebar") return { kind: "toggle" };
  const step = shiftKey ? REPLAY_LONG_STEP_MS : REPLAY_STEP_MS;
  if (key === "ArrowRight") return { kind: "seek", deltaMs: step };
  if (key === "ArrowLeft") return { kind: "seek", deltaMs: -step };
  return null;
}

/** 지금 보는 리플레이 주소에 현재 시각·배속·추적 선수를 반영한 공유 링크. */
export function buildReplayShareUrl(href: string, currentTimeMs: number, speed: number, follow: string | null, view?: ReplayView): string {
  const url = new URL(href);
  setReplayMoment(url.searchParams, Math.max(0, currentTimeMs), speed, follow, view);
  return url.toString();
}

/** ? 키(Shift+/)는 사용법을 연다. */
export function isHelpKey(key: string): boolean {
  return key === "?";
}

export const REPLAY_HELP_SEEN_KEY = "bgms.replay.helpSeen";

export type ReplayLoop = { start: number; end: number };

export function advanceReplayTime(next: number, max: number, loop: ReplayLoop | null) {
  if (loop && loop.end > loop.start && loop.end <= max && next >= loop.end) {
    return loop.start + (next - loop.end) % (loop.end - loop.start);
  }
  return Math.min(next, max);
}

/** 탭이 가려진 동안의 시간은 배속이나 반복 구간에 더하지 않는다. */
export function startReplayClock(now: () => number) {
  let last = now();
  const reset = () => { last = now(); };
  document.addEventListener("visibilitychange", reset);
  return {
    elapsed(time: number) {
      const delta = document.hidden ? 0 : Math.max(0, time - last);
      last = Math.max(last, time);
      return delta;
    },
    stop: () => document.removeEventListener("visibilitychange", reset),
  };
}
