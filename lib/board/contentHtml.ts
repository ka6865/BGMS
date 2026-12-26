import { rewriteBoardImageUrls } from "@/lib/board-image-proxy";
import { fillMissingImageAlt } from "@/lib/board/imageAlt";
import { addBoardImageSrcSet } from "@/lib/board/imageSrcSet";

const TAG = /<[a-z][^\s<>"'/]*(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi;

/** 속성값 안의 꺾쇠를 이스케이프해 이후 문자열 치환이 실제 태그에만 닿게 한다. */
function escapeAttributeBrackets(html: string): string {
  return html.replace(TAG, (tag) => `<${tag.slice(1, -1).replace(/</g, "&lt;").replace(/>/g, "&gt;")}>`);
}

/** 정화된 게시글 본문을 화면에 넣을 HTML 로 다듬는다. */
export function prepareBoardContent(sanitizedHtml: string, title: string): string {
  const html = fillMissingImageAlt(rewriteBoardImageUrls(escapeAttributeBrackets(sanitizedHtml)), title)
    .replace(/<p>\s*<\/p>/g, '<p class="board-empty-line"><br/></p>')
    .replace(/<p><br><\/p>/g, '<p class="board-empty-line"><br/></p>')
    .replace(/<p>&nbsp;<\/p>/g, '<p class="board-empty-line"><br/></p>')
    .replace(/<div>\s*<\/div>/g, '<div class="board-empty-line"><br/></div>');

  return addBoardImageSrcSet(html).replace(
    /<img/gi,
    '<img style="max-width:100%!important;height:auto!important;display:block;border-radius:8px;margin:20px auto;"'
  );
}
