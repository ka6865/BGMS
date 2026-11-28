import { findGuideTopic, GTA6_GUIDE_CATEGORY, GUIDE_TOPICS, guideTopicFilter, postBasePath } from "@/lib/gta6/guides";
import { parseChecklist } from "@/components/gta6/GtaChecklist";
import codes from "@/lib/gta6/data/codes.json";
import missions from "@/lib/gta6/data/missions.json";
import trophies from "@/lib/gta6/data/trophies.json";

describe("GTA6 공략 게시판 경로", () => {
  it("GTA6 공략 분류 글만 /gta6/guides 아래로 보낸다", () => {
    expect(postBasePath(GTA6_GUIDE_CATEGORY)).toBe("/gta6/guides");
    expect(postBasePath("자유")).toBe("/board");
    expect(postBasePath(null)).toBe("/board");
  });
});

describe("GTA6 공략 분류", () => {
  it("알 수 없는 분류는 무시하고, 분류 단어는 PostgREST or 필터를 깨지 않는다", () => {
    expect(findGuideTopic("nope")).toBeUndefined();
    expect(guideTopicFilter(findGuideTopic("codes")!)).toBe("title.ilike.%치트%,title.ilike.%코드%,title.ilike.%금고%");
    for (const topic of GUIDE_TOPICS) for (const word of topic.words) expect(word).not.toMatch(/[,.()]/);
  });
});

describe("GTA6 체크리스트 저장값", () => {
  it("깨진 값·모르는 ID·중복은 버린다", () => {
    const ids = new Set(["a", "b"]);
    expect(parseChecklist('["a","a","zz",3]', ids)).toEqual(["a"]);
    expect(parseChecklist("{not json", ids)).toEqual([]);
    expect(parseChecklist('{"a":1}', ids)).toEqual([]);
    expect(parseChecklist(null, ids)).toEqual([]);
  });
});

describe("GTA6 참고 자료 데이터", () => {
  it("체크 ID가 겹치지 않고 값 형식이 맞다", () => {
    expect(new Set(missions.items.map(item => item.name)).size).toBe(missions.items.length);
    expect(new Set(trophies.items.map(item => item.name)).size).toBe(trophies.items.length);
    expect(trophies.items.every(item => ["platinum", "gold", "silver", "bronze"].includes(item.grade))).toBe(true);
    expect(codes.items.every(item => /^\d{4,5}$/.test(item.code) && item.sources.length > 0)).toBe(true);
  });
});
