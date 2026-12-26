import { useEffect, useRef } from "react";
import { isActivationTarget, isTypingTarget, replayKeyAction } from "@/lib/replay/replayShortcuts";

export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 5, 8, 10, 16, 30, 32, 60];

export function useReplayKeys({ isPlaying, currentTimeMs, maxTimeMs, setIsPlaying, setCurrentTimeMs }: {
  isPlaying: boolean;
  currentTimeMs: number;
  maxTimeMs: number;
  setIsPlaying: (playing: boolean) => void;
  setCurrentTimeMs: (time: number) => void;
}) {
  // 키보드 조작은 최신 재생 상태를 ref로 읽어 리스너를 한 번만 등록한다.
  const keyStateRef = useRef({ isPlaying, currentTimeMs, maxTimeMs, setIsPlaying, setCurrentTimeMs });
  useEffect(() => {
    keyStateRef.current = { isPlaying, currentTimeMs, maxTimeMs, setIsPlaying, setCurrentTimeMs };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const timeline = event.target instanceof HTMLInputElement && event.target.hasAttribute("data-replay-time");
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (!timeline && isTypingTarget(event.target))) return;
      const action = replayKeyAction(event.key, event.shiftKey);
      if (!action || (action.kind === "toggle" && isActivationTarget(event.target))) return;
      event.preventDefault();
      const state = keyStateRef.current;
      if (action.kind === "toggle") {
        if (!state.isPlaying && state.currentTimeMs >= state.maxTimeMs && state.maxTimeMs > 0) state.setCurrentTimeMs(0);
        state.setIsPlaying(!state.isPlaying);
        return;
      }
      state.setCurrentTimeMs(Math.min(state.maxTimeMs, Math.max(0, state.currentTimeMs + action.deltaMs)));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
