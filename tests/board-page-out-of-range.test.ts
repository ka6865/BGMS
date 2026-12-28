import { expect, it, vi } from "vitest";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import BoardPage from "@/app/board/page";

const fetchPosts = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => createSupabaseClient("https://fixture.supabase.co", "fixture", {
    global: { fetch: fetchPosts },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); } }));
vi.mock("@/components/board/BoardListClient", () => ({ default: () => null }));

const emptyPage = () => new Response("[]", { status: 206, headers: { "Content-Range": "*/10", "Content-Type": "application/json" } });
const open = (params: Record<string, string>) => BoardPage({ searchParams: Promise.resolve(params) });

it.each([
  ["글 수가 딱 떨어져 빈 목록이 온 경우", emptyPage],
  ["범위를 넘어 416이 온 경우", () => new Response('{"code":"PGRST103","message":"Requested range not satisfiable"}', { status: 416 })],
])("없는 페이지는 같은 조건의 첫 페이지로 보낸다: %s", async (_name, response) => {
  fetchPosts.mockReset().mockResolvedValue(response());
  await expect(open({ page: "2", f: "자유" })).rejects.toThrow(`/board?${new URLSearchParams({ f: "자유" })}`);
});

it("글이 없는 첫 페이지는 그대로 보여 준다", async () => {
  fetchPosts.mockReset().mockResolvedValue(emptyPage());
  await expect(open({ f: "자유" })).resolves.toBeTruthy();
});
