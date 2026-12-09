import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/utils/supabase/server", () => {
  const order = () => ({
    limit: async () => ({
      data: [
        { id: 225, category: "GTA6 공략", created_at: "2026-11-18T00:00:00Z" },
        { id: 226, category: "자유", created_at: "2026-11-18T00:00:00Z" },
      ],
      error: null,
    }),
  });
  return { createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ order }) }) }),
  }) };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/lol/champions.server", () => ({ getLolChampions: async () => ({ version: "16.22.1", champions: [{ id: 157, imageId: "Yasuo", name: "야스오" }] }) }));
vi.mock("@/lib/stats/playerSeo.server", () => ({ listPublicPlayersForSitemap: async () => [{ platform: "steam", nickname: "Player One", updatedAt: "2026-11-10T00:00:00Z" }] }));
vi.mock("@/lib/lol/augments/patchNotes.server", () => ({ loadPublicMayhemPatchNotes: async () => [
  { displayPatch: "26.24", publishedAt: "2026-12-08T19:00:00Z" }, { displayPatch: "26.23", publishedAt: "2026-11-17T19:00:00Z" }] }));
vi.mock("@/lib/lol/mayhemTips.server", () => ({ listMayhemTipSitemap: async () => [{ id: 7, kind: "tip", comment_count: 0, created_at: "2026-11-10T00:00:00Z", updated_at: null }] }));

const read = (path: string) => readFileSync(resolve(path), "utf8");

describe("SEO 메타데이터 계약", () => {
  it("공통 제목 형식이 브랜드를 붙이므로 페이지 제목에 브랜드를 다시 넣지 않는다", async () => {
    expect(read("app/layout.tsx")).toContain('template: "%s | BGMS 배그 고젠"');
    const { getTabSeo } = await import("@/lib/seo-config");
    expect(getTabSeo("Erangel").title).not.toMatch(/BGMS/);
  });

  it("무기 페이지는 레이아웃의 /weapons 정식 주소를 덮어쓰지 않는다", () => {
    expect(read("app/weapons/layout.tsx")).toContain('canonical: "/weapons"');
    expect(read("app/weapons/page.tsx")).not.toMatch(/generateMetadata|getTabSeo/);
  });

  it("사이트맵은 홈 허브와 실제 페이지를 싣는다", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    const urls = (await sitemap()).map((entry) => new URL(entry.url).pathname);
    expect(urls).toEqual(expect.arrayContaining(["/", "/maps/erangel", "/rankings", "/crates", "/board", "/stats"]));
    expect(urls).not.toContain("/meta");
    expect(urls).toContain("/stats/steam/Player%20One");
  });

  it("사이트맵의 GTA6 공략과 일반 게시글 주소는 각각의 대표 경로를 사용한다", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    const paths = (await sitemap()).map((entry) => new URL(entry.url).pathname);
    expect(paths).toContain("/gta6/guides/225");
    expect(paths).toContain("/board/226");
    expect(paths).not.toContain("/board/225");
  });

  it("정리한 /meta 시험 페이지는 무기도감으로 영구 이동한다", async () => {
    const { default: nextConfig } = await import("@/next.config");
    const redirects = await nextConfig.redirects?.();
    expect(redirects).toContainEqual({ source: "/meta", destination: "/weapons", permanent: true });
  });

  it("루트는 홈 허브를 렌더링하고 개발·관리 화면은 검색에서 제외한다", () => {
    expect(read("app/page.tsx")).not.toMatch(/\bredirect\(|permanentRedirect\(['"`]\/maps\/erangel['"`]\)/);
    for (const dir of ["test-coordinate", "map-editor"]) {
      expect(read(`app/${dir}/layout.tsx`)).toContain("robots: { index: false, follow: false }");
    }
  });

  it("LoL 공개 시 증바람 본 화면·챔피언별·제보 글·패치노트만 사이트맵에 싣는다", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    expect((await sitemap()).map((entry) => new URL(entry.url).pathname).filter((path) => path.startsWith("/lol"))).toEqual([]);
    vi.stubEnv("LOL_PUBLIC_ENABLED", "true");
    vi.stubEnv("LOL_MAYHEM_TIPS_ENABLED", "true");
    try {
      const urls = (await sitemap()).map((entry) => new URL(entry.url).pathname).filter((path) => path.startsWith("/lol"));
      expect(urls).toEqual(["/lol/kr/aram-mayhem", "/lol/kr/aram-mayhem/patch-notes", "/lol/kr/aram-mayhem/patch-notes/26-23",
        "/lol/kr/aram-mayhem/champions/yasuo", "/lol/kr/aram-mayhem/tips/7"]);
    } finally { vi.unstubAllEnvs(); }
  });

  it("증바람 메타데이터는 LoL 레이아웃의 검색 제외를 덮어쓰고 답변 없는 질문만 제외한다", async () => {
    const { mayhemMetadata } = await import("@/lib/lol/mayhemSeo");
    const meta = mayhemMetadata("t", "d", "/lol/kr/aram-mayhem");
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.alternates?.canonical).toBe("/lol/kr/aram-mayhem");
    expect(mayhemMetadata("t", "d", "/x", false).robots).toEqual({ index: false, follow: true });
    expect(read("app/lol/kr/aram-mayhem/tips/[id]/page.tsx")).toContain("!question || tip.comments > 0");
    expect(read("app/lol/kr/aram-mayhem/tips/[id]/page.tsx")).toContain('.replace(/</g, "\\\\u003c")');
  });
});
