// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardListPath, rememberBoardList } from "@/lib/board/listLocation";

afterEach(() => { vi.restoreAllMocks(); window.sessionStorage.clear(); });

describe("게시글에서 돌아갈 목록 주소", () => {
  it("보던 분류와 페이지로 돌아간다", () => {
    expect(boardListPath("/board")).toBe("/board");
    rememberBoardList("/board?f=%EC%9E%90%EC%9C%A0&page=3");
    expect(boardListPath("/board")).toBe("/board?f=%EC%9E%90%EC%9C%A0&page=3");
  });

  it("다른 게시판과 목록이 아닌 주소에는 쓰지 않는다", () => {
    rememberBoardList("/board?page=3");
    expect(boardListPath("/gta6/guides")).toBe("/gta6/guides");
    for (const path of ["/board/12", "//example.com", "/boardx"]) {
      rememberBoardList(path);
      expect(boardListPath("/board")).toBe("/board");
    }
  });

  it("저장소를 쓸 수 없으면 기본 목록으로 간다", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(boardListPath("/board")).toBe("/board");
  });
});
