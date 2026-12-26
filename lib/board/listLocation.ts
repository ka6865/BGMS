const KEY = "bgms:board-list";

/** "목록으로"를 눌렀을 때 돌아갈 목록 주소와 그 목록에 있던 글을 현재 탭에만 기억한다. */
export function rememberBoardList(path: string, postIds: number[]): void {
  try { window.sessionStorage.setItem(KEY, JSON.stringify({ path, postIds })); } catch { /* 저장소를 못 쓰면 기본 목록으로 돌아간다 */ }
}

/** 홈이나 공유 링크로 연 글이 예전에 본 목록으로 가지 않도록, 그 목록에 있던 글일 때만 저장한 주소를 쓴다. */
export function boardListPath(basePath: string, postId: number): string {
  if (basePath !== "/board") return basePath;
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null");
    return saved?.postIds?.includes(postId) && /^\/board(?:\?|$)/.test(saved.path) ? saved.path : basePath;
  } catch {
    return basePath;
  }
}
