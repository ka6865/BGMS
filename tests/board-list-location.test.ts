// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardListPath, rememberBoardList } from "@/lib/board/listLocation";

afterEach(() => { vi.restoreAllMocks(); window.sessionStorage.clear(); });

describe("게시글에서 돌아갈 목록 주소", () => {
  it("보던 분류와 페이지로 돌아간다", () => {
    expect(boardListPath("/board", 12)).toBe("/board");
    rememberBoardList("/board?f=%EC%9E%90%EC%9C%A0&page=3", [11, 12]);
    expect(boardListPath("/board", 12)).toBe("/board?f=%EC%9E%90%EC%9C%A0&page=3");
  });

  it("다른 게시판과 목록이 아닌 주소에는 쓰지 않는다", () => {
    rememberBoardList("/board?page=3", [11, 12]);
    expect(boardListPath("/gta6/guides", 12)).toBe("/gta6/guides");
    for (const path of ["/board/12", "//example.com", "/boardx"]) {
      rememberBoardList(path, [11, 12]);
      expect(boardListPath("/board", 12)).toBe("/board");
    }
  });

  it("그 목록에 없던 글은 기본 목록으로 간다", () => {
    rememberBoardList("/board?q=%EB%A8%B8%EB%A6%AC&page=1", [11, 12]);
    expect(boardListPath("/board", 99)).toBe("/board");
  });

  it("저장된 값이 깨졌으면 기본 목록으로 간다", () => {
    window.sessionStorage.setItem("bgms:board-list", "/board?page=2");
    expect(boardListPath("/board", 12)).toBe("/board");
  });

  it("저장소를 쓸 수 없으면 기본 목록으로 간다", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(boardListPath("/board", 12)).toBe("/board");
  });
});
