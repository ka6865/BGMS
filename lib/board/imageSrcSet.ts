import { BOARD_IMAGE_BUCKET } from "@/lib/board/imageStorageContract";

const IMG_TAG = /<img\b[^<>]*>/gi;
const ATTRIBUTE = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const BOARD_IMAGE = new RegExp(`^(?:https://[a-z0-9-]+\\.supabase\\.co/storage/v1/object/public/${BOARD_IMAGE_BUCKET}/|/api/board/images/)[^\\s?#&]+$`, "i");
// next.config 의 기본 deviceSizes 에 있는 값만 허용된다.
const WIDTHS = [640, 1080, 1920];
const SIZES = "(max-width: 1320px) 100vw, (min-width: 1880px) 900px, 1320px";

/**
 * 게시판 저장소 이미지에 화면 폭별 축소본을 붙입니다. 원본 src 는 변환 실패 시를 위해 남깁니다.
 * 속성값의 꺾쇠가 이스케이프된 HTML 을 받습니다.
 */
export function addBoardImageSrcSet(html: string): string {
  return html.replace(IMG_TAG, (tag) => {
    const attributes = new Map([...tag.matchAll(ATTRIBUTE)].map((match) => [match[1].toLowerCase(), match[2] ?? match[3]]));
    const src = attributes.get("src");
    if (!src || attributes.has("srcset") || !BOARD_IMAGE.test(src)) return tag;
    const srcSet = WIDTHS.map((width) => `/_next/image?url=${encodeURIComponent(src)}&amp;w=${width}&amp;q=75 ${width}w`).join(", ");
    return `<img srcset="${srcSet}" sizes="${SIZES}"${tag.slice(4)}`;
  });
}
