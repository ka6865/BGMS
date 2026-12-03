// GTA6 공략은 기존 게시판 posts에 분류로 저장하고 /gta6/guides 화면에서만 따로 보여 준다.
export const GTA6_GUIDE_CATEGORY = "GTA6 공략";

export const GTA6_OG_IMAGE = { url: "/gta6/og.jpg", width: 1200, height: 630, alt: "GTA6 지도 - 레오니다 한국어 장소 검색" };

export const GTA6_MENU = [
  { href: "/gta6", label: "지도" },
  { href: "/gta6/codes", label: "코드" },
  { href: "/gta6/missions", label: "미션" },
  { href: "/gta6/trophies", label: "트로피" },
  { href: "/gta6/guides", label: "공략" },
] as const;

export function postBasePath(category?: string | null): string {
  return category === GTA6_GUIDE_CATEGORY ? "/gta6/guides" : "/board";
}

// 게시글에 별도 태그 컬럼이 없어 제목 단어로 묶는다. 단어는 PostgREST or 필터에 그대로 들어가므로 쉼표·괄호·마침표를 넣지 않는다.
export const GUIDE_NEWS_WORDS = ["패치", "공지"] as const;
export const GUIDE_TOPICS = [
  { key: "basics", label: "초반·기본", words: ["초반", "전환", "빠른 이동", "라디오", "돈 관리", "ATM"] },
  { key: "missions", label: "미션·수배", words: ["미션", "수배", "수리", "강도"] },
  { key: "secrets", label: "이스터에그·명소", words: ["이스터에그", "UFO", "유령선", "명소", "숨은"] },
  { key: "codes", label: "치트·코드", words: ["치트", "코드", "금고"] },
  { key: "news", label: "패치·공지", words: GUIDE_NEWS_WORDS },
] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

export function findGuideTopic(key?: string | null): GuideTopic | undefined {
  return GUIDE_TOPICS.find(topic => topic.key === key);
}

export function guideTopicFilter(topic: GuideTopic): string {
  const clauses = topic.words.map(word => `title.ilike.%${word}%`);
  if (topic.key === "news") clauses.unshift("is_notice.is.true");
  return clauses.join(",");
}

export const missionAnchor = (name: string) => `mission-${encodeURIComponent(name).replaceAll("%", "_")}`;
