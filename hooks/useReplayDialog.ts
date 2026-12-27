import { useEffect, useRef } from "react";

/** 두 리플레이 창 모두 내부 조작은 버튼뿐이다. */
export function useReplayDialog(open: boolean, onClose: () => void) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = dialog.current;
    if (!open || !root) return;
    const previous = document.activeElement;
    root.querySelector("button")?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "Tab") {
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = buttons.findIndex(button => button === document.activeElement);
        event.preventDefault();
        buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open, onClose]);
  return dialog;
}
