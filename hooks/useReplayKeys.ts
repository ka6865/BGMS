import { useEffect, useRef } from "react";
import { isActivationTarget, isTypingTarget, replayKeyAction } from "@/lib/replay/replayShortcuts";

export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 5, 8, 10, 16, 30, 32, 60];

export function useReplayKeys({ isPlaying, getMomentMs, maxTimeMs, setIsPlaying, setCurrentTimeMs }: {
  isPlaying: boolean;
  getMomentMs: () => number;
  maxTimeMs: number;
  setIsPlaying: (playing: boolean) => void;
  setCurrentTimeMs: (time: number) => void;
}) {
  // 키보드 조작은 최신 재생 상태를 ref로 읽어 리스너를 한 번만 등록한다.
  const toggle = () => {
    if (!isPlaying && getMomentMs() >= maxTimeMs && maxTimeMs > 0) setCurrentTimeMs(0);
    setIsPlaying(!isPlaying);
  };
  const keyStateRef = useRef({ toggle, getMomentMs, maxTimeMs, setCurrentTimeMs });
  useEffect(() => {
    keyStateRef.current = { toggle, getMomentMs, maxTimeMs, setCurrentTimeMs };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const timeline = event.target instanceof HTMLInputElement && event.target.hasAttribute("data-replay-time");
      if (event.target instanceof Element && event.target.closest('[role="dialog"][aria-modal="true"]')) return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (!timeline && isTypingTarget(event.target))) return;
      const action = replayKeyAction(event.key, event.shiftKey);
      if (!action || (action.kind === "toggle" && isActivationTarget(event.target))) return;
      event.preventDefault();
      const state = keyStateRef.current;
      if (action.kind === "toggle") {
        if (!event.repeat) state.toggle();
        return;
      }
      state.setCurrentTimeMs(Math.min(state.maxTimeMs, Math.max(0, state.getMomentMs() + action.deltaMs)));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return toggle;
}
