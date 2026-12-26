// @vitest-environment jsdom
import DOMPurify from "dompurify";
import { describe, expect, it } from "vitest";
import { prepareBoardContent } from "@/lib/board/contentHtml";
import { ALLOWED_ATTRIBUTES, ALLOWED_TAGS, sanitizeBoardHtml } from "@/lib/board/sanitizeHtml";

const purify = (html: string) => DOMPurify.sanitize(html, { ALLOWED_TAGS: [...ALLOWED_TAGS], ALLOWED_ATTR: [...ALLOWED_ATTRIBUTES] });

const handlers = (html: string) => {
  const root = new DOMParser().parseFromString(html, "text/html").body;
  return [...root.querySelectorAll("*")].flatMap((element) => element.getAttributeNames().filter((name) => name.startsWith("on")));
};

describe("게시글 본문 다듬기", () => {
  it.each([
    `<p title="<img onmouseover=x y">글</p>`,
    `<p title='<img onmouseover=x y'>글</p>`,
    `<img alt="<img onerror=x y" src="https://example.com/a.png">`,
    `<p title=a"<img onmouseover=x y>글</p>`,
    `<p title="a>b <img onmouseover=x">글</p>`,
    `글 <img src=x onerror=x <p>글</p>`,
    `<section title="<img onmouseover=x y"><p title="<img onmouseover=x y">글</p></section>`,
  ])("속성이나 글자 속 태그가 실제 속성으로 풀리지 않는다: %s", (raw) => {
    const server = sanitizeBoardHtml(raw);
    expect(handlers(prepareBoardContent(server, "제목"))).toEqual([]);
    expect(handlers(prepareBoardContent(purify(server), "제목"))).toEqual([]);
    expect(handlers(prepareBoardContent(purify(raw), "제목"))).toEqual([]);
    expect(sanitizeBoardHtml(server)).toBe(server);
  });

  it("허용되지 않은 pre 안의 서식은 태그 글자로 드러나지 않는다", () => {
    expect(sanitizeBoardHtml('<pre><strong onclick="x">안내</strong><br>둘째 줄</pre>')).toBe("<strong>안내</strong><br>둘째 줄");
  });

  it("alt 안의 주소가 아니라 실제 src 로 축소본을 만든다", () => {
    const html = prepareBoardContent(`<p><img alt="예 src='/api/board/images/a.png'" src="/api/board/images/b.png"></p>`, "제목");
    expect(html).toContain("url=%2Fapi%2Fboard%2Fimages%2Fb.png");
    expect(html).not.toContain("url=%2Fapi%2Fboard%2Fimages%2Fa.png");
  });

  it("주소의 & 와 글의 특수 문자를 이중으로 바꾸지 않는다", () => {
    const html = `<a href="https://example.com/?a=1&amp;b=2">1 &lt; 2 &amp; 3</a>`;
    expect(prepareBoardContent(sanitizeBoardHtml(html), "제목")).toBe(html);
  });

  it("속성에 태그 모양이 반복돼도 처리 시간이 급격히 늘지 않는다", () => {
    const html = sanitizeBoardHtml(`<p title="${"<img ".repeat(50_000)}">글</p>`);
    const startedAt = performance.now();
    prepareBoardContent(html, "제목");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});
