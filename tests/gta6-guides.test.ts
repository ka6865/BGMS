import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";
import Gta6GuidesPage from "@/app/gta6/guides/page";
import { findGuideTopic, GTA6_GUIDE_CATEGORY, GUIDE_TOPICS, guideTopicFilter, missionAnchor, postBasePath } from "@/lib/gta6/guides";
import { parseLandmarks } from "@/lib/gta6/map";
import { parseChecklist } from "@/components/gta6/GtaChecklist";
import codes from "@/lib/gta6/data/codes.json";
import missions from "@/lib/gta6/data/missions.json";
import trophies from "@/lib/gta6/data/trophies.json";
import landmarks from "@/public/gta6/landmarks.json";

const fetchPosts = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => createSupabaseClient("https://fixture.supabase.co", "fixture", {
    global: { fetch: fetchPosts },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => { throw new Error(href); },
}));

const listPage = (params: { page?: string; topic?: string }) => Gta6GuidesPage({ searchParams: Promise.resolve(params) });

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

  it("필터 결과 범위를 벗어난 페이지는 마지막 페이지로 보내고 분류를 유지한다", async () => {
    fetchPosts.mockReset().mockResolvedValueOnce(new Response(null, { headers: { "Content-Range": "*/41" } }));
    await expect(listPage({ page: "99999999999999999999", topic: "missions" })).rejects.toThrow("/gta6/guides?topic=missions&page=3");
    expect(fetchPosts).toHaveBeenCalledTimes(1);
    const [href, init] = fetchPosts.mock.calls[0];
    const filters = new URL(String(href)).searchParams;
    expect(init?.method).toBe("HEAD");
    expect(filters.get("category")).toBe("eq.GTA6 공략");
    expect(filters.get("status")).toBe("eq.published");
    expect(filters.get("is_notice")).toBe("not.is.true");
    expect(filters.getAll("title")).toEqual(["not.ilike.%패치%", "not.ilike.%공지%"]);
  });

  it("마지막 페이지 조회 직전에 글이 삭제되면 분류의 첫 페이지로 보낸다", async () => {
    fetchPosts.mockReset()
      .mockResolvedValueOnce(new Response(null, { headers: { "Content-Range": "*/21" } }))
      .mockResolvedValueOnce(new Response('{"code":"PGRST103","message":"Requested range not satisfiable"}', { status: 416 }));
    await expect(listPage({ page: "2", topic: "news" })).rejects.toThrow("/gta6/guides?topic=news");
    expect(fetchPosts).toHaveBeenCalledTimes(2);
    const params = new URL(String(fetchPosts.mock.calls[1][0])).searchParams;
    expect(params.get("offset")).toBe("20");
    expect(params.get("or")).toBe("(is_notice.is.true,title.ilike.%패치%,title.ilike.%공지%)");
    expect(params.get("is_notice")).toBeNull();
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
    const missionNames = new Set(missions.items.map(item => item.name));
    const landmarkIds = new Set(parseLandmarks(landmarks).map(place => place.id));
    expect(new Set([...missionNames].map(missionAnchor)).size).toBe(missionNames.size);
    for (const item of codes.items) {
      if (item.mission) expect(missionNames.has(item.mission)).toBe(true);
      if (item.landmarkId) expect(landmarkIds.has(item.landmarkId)).toBe(true);
    }
  });
});
