import { useRef, type PointerEvent } from "react";

/** 마커 탭은 정확한 사건으로, 마커에서 시작한 드래그는 포인터 위치로 이동한다. */
export function useReplayScrub(max: number, pause: (playing: boolean) => void, seek: (ms: number) => void) {
  const start = useRef<number | null>(null);
  function move(e: PointerEvent<HTMLDivElement>) {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    if (width > 0) seek(Math.round(max * Math.min(1, Math.max(0, (e.clientX - left) / width))));
  }
  return {
    // 전역 manipulation 규칙보다 우선해 브라우저의 터치 스크롤 전환을 막는다.
    style: { touchAction: "none" } as const,
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (!e.isPrimary || e.button !== 0 || e.target instanceof HTMLInputElement) return;
      const marker = (e.target as HTMLElement).closest<HTMLElement>("[data-event-ms]");
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = marker ? e.clientX : null;
      pause(false);
      if (marker) seek(Number(marker.dataset.eventMs));
      else move(e);
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      if (!e.isPrimary || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      if (start.current !== null && Math.abs(e.clientX - start.current) < 4) return;
      start.current = null;
      move(e);
    },
  };
}
