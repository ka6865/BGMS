import { describe, expect, it } from "vitest";
import { addBoardImageSrcSet } from "../lib/board/imageSrcSet";

const stored = "https://example.supabase.co/storage/v1/object/public/board-images-v2/6dec4177-d267-4bf1-9533-53c9488bfd5e";

describe("게시글 이미지 축소본", () => {
  it.each([stored, "/api/board/images/2026/a.png"])("저장소 이미지에 축소본을 붙이고 원본을 남긴다: %s", (src) => {
    const html = addBoardImageSrcSet(`<p><img alt="설명" src="${src}"></p>`);
    expect(html).toContain(`url=${encodeURIComponent(src)}&amp;w=640&amp;q=75 640w`);
    expect(html).toContain(`alt="설명" src="${src}"></p>`);
  });

  it("외부 이미지, 주소에 매개변수가 있는 이미지, 이미 srcset 이 있는 이미지는 그대로 둔다", () => {
    const html = `<img src="https://example.com/a.png"><img src="${stored}?token=1"><img srcset="a 1x" src="${stored}">`;
    expect(addBoardImageSrcSet(html)).toBe(html);
  });
});
