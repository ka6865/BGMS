import { BOARD_IMAGE_BUCKET } from "@/lib/board/imageStorageContract";

const IMG_SRC = /<img\b(?![^>]*\ssrcset\s*=)([^>]*?\ssrc\s*=\s*["'])([^"'?#&]+)(["'])/gi;
const BOARD_IMAGE = new RegExp(`^(?:https://[a-z0-9-]+\\.supabase\\.co/storage/v1/object/public/${BOARD_IMAGE_BUCKET}/|/api/board/images/)[^\\s]+$`, "i");
// next.config 의 기본 deviceSizes 에 있는 값만 허용된다.
const WIDTHS = [640, 1080, 1920];

/** 게시판 저장소 이미지에 화면 폭별 축소본을 붙입니다. 원본 src 는 변환 실패 시를 위해 남깁니다. */
export function addBoardImageSrcSet(html: string): string {
  return html.replace(IMG_SRC, (tag, prefix: string, src: string, quote: string) => {
    if (!BOARD_IMAGE.test(src)) return tag;
    const srcSet = WIDTHS.map((width) => `/_next/image?url=${encodeURIComponent(src)}&amp;w=${width}&amp;q=75 ${width}w`).join(", ");
    return `<img srcset="${srcSet}" sizes="(max-width: 1320px) 100vw, 1320px"${prefix}${src}${quote}`;
  });
}
