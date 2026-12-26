const KEY = "bgms:board-list";

/** 글에서 "목록으로"를 눌렀을 때 돌아갈 목록 주소를 현재 탭에만 기억한다. */
export function rememberBoardList(path: string): void {
  try { window.sessionStorage.setItem(KEY, path); } catch { /* 저장소를 못 쓰면 기본 목록으로 돌아간다 */ }
}

export function boardListPath(basePath: string): string {
  if (basePath !== "/board") return basePath;
  try {
    const saved = window.sessionStorage.getItem(KEY);
    return saved && /^\/board(?:\?|$)/.test(saved) ? saved : basePath;
  } catch {
    return basePath;
  }
}
