import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headerValues: new Map<string, string>(),
  cookieGetUser: vi.fn(),
  cookieSignOut: vi.fn(),
  bearerGetUser: vi.fn(),
  deleteUser: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => mocks.headerValues.get(name.toLowerCase()) ?? null }),
}));

vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.cookieGetUser, signOut: mocks.cookieSignOut } }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.bearerGetUser, admin: { deleteUser: mocks.deleteUser } },
  }),
}));

import { POST } from "@/app/api/auth/delete-account/route";

describe("POST /api/auth/delete-account 인증 경계", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    mocks.headerValues.clear();
    vi.clearAllMocks();
    mocks.cookieGetUser.mockResolvedValue({ data: { user: { id: "cookie-user" } }, error: null });
    mocks.bearerGetUser.mockResolvedValue({ data: { user: { id: "bearer-user" } }, error: null });
    mocks.deleteUser.mockResolvedValue({ error: null });
  });

  it.each(["Bearer ", "Bearer    ", "Basic abc", ""])("Authorization이 %j이면 쿠키 계정으로 대신 탈퇴하지 않는다", async (value) => {
    mocks.headerValues.set("authorization", value);

    const response = await POST();

    expect(response.status).toBe(401);
    expect(mocks.cookieGetUser).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it("Authorization이 없으면 쿠키 세션 계정을 탈퇴한다", async () => {
    const response = await POST();

    expect(response.status).toBe(200);
    expect(mocks.deleteUser).toHaveBeenCalledWith("cookie-user");
    expect(mocks.cookieSignOut).toHaveBeenCalled();
  });

  it("유효한 Bearer 토큰은 그 토큰의 계정만 탈퇴한다", async () => {
    mocks.headerValues.set("authorization", "Bearer token-1");

    const response = await POST();

    expect(response.status).toBe(200);
    expect(mocks.bearerGetUser).toHaveBeenCalledWith("token-1");
    expect(mocks.cookieGetUser).not.toHaveBeenCalled();
    expect(mocks.deleteUser).toHaveBeenCalledWith("bearer-user");
  });

  describe("Apple authorization code", () => {
    const appleRequest = (code: string) =>
      new Request("https://bgms.kr/api/auth/delete-account", {
        method: "POST",
        body: JSON.stringify({ appleAuthorizationCode: code }),
      });
    const fetchMock = vi.fn();

    beforeEach(() => {
      mocks.headerValues.set("authorization", "Bearer token-1");
      process.env.APPLE_TEAM_ID = "TEAM123456";
      process.env.APPLE_KEY_ID = "KEY1234567";
      process.env.APPLE_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString()
        .replace(/\n/g, "\\n");
      fetchMock.mockReset();
      vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      delete process.env.APPLE_TEAM_ID;
      delete process.env.APPLE_KEY_ID;
      delete process.env.APPLE_PRIVATE_KEY;
    });

    it("코드를 refresh token으로 바꿔 해지한 뒤 탈퇴한다", async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ refresh_token: "rt-1" }), { status: 200 }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await POST(appleRequest("code-1"));

      expect(response.status).toBe(200);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "https://appleid.apple.com/auth/token",
        "https://appleid.apple.com/auth/revoke",
      ]);
      const tokenBody = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
      expect(tokenBody.get("client_id")).toBe("kr.bgms.app");
      expect(tokenBody.get("code")).toBe("code-1");
      expect(tokenBody.get("client_secret")?.split(".")).toHaveLength(3);
      const revokeBody = new URLSearchParams(String(fetchMock.mock.calls[1][1].body));
      expect(revokeBody.get("token")).toBe("rt-1");
      expect(revokeBody.get("token_type_hint")).toBe("refresh_token");
      expect(mocks.deleteUser).toHaveBeenCalledWith("bearer-user");
    });

    it("Apple 해지가 실패하면 계정을 삭제하지 않는다", async () => {
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 400 }));

      const response = await POST(appleRequest("expired"));

      expect(response.status).toBe(502);
      expect(mocks.deleteUser).not.toHaveBeenCalled();
    });

    it("Apple 환경 변수가 없으면 삭제하지 않는다", async () => {
      delete process.env.APPLE_PRIVATE_KEY;

      const response = await POST(appleRequest("code-1"));

      expect(response.status).toBe(500);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mocks.deleteUser).not.toHaveBeenCalled();
    });
  });
});
