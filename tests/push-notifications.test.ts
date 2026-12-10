import { generateKeyPairSync, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockConnect, mockWithAuthGuard, mockUpsert, mockDeleteEq } = vi.hoisted(() => ({
  mockConnect: vi.fn(),
  mockWithAuthGuard: vi.fn(),
  mockUpsert: vi.fn(),
  mockDeleteEq: vi.fn(),
}));

vi.mock("@/utils/supabase/guard", () => ({ withAuthGuard: mockWithAuthGuard }));
vi.mock("node:http2", () => ({ connect: mockConnect }));

import { buildApnsPayload, createApnsJwt, isDeadTokenResponse, sendPushToUser } from "@/lib/push/apns.server";
import { commentPushMessage } from "@/lib/push/commentPush.server";
import { DELETE, POST } from "@/app/api/mobile/push-tokens/route";

const TOKEN = "a".repeat(64);
const UPDATED_AT = "2026-12-10T00:00:00.000Z";

function jsonRequest(method: string, body: unknown) {
  return new Request("https://bgms.kr/api/mobile/push-tokens", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("APNs 요청 구성", () => {
  it("ES256 JWT를 APNs 형식(raw r||s 서명)으로 만든다", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = createApnsJwt({ keyId: "KEY123", teamId: "TEAM456", privateKey: pem }, 1_700_000_000);
    const [header, claims, signature] = jwt.split(".");

    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY123" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ iss: "TEAM456", iat: 1_700_000_000 });
    expect(
      verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url")),
    ).toBe(true);
  });

  it("알림 본문과 게시글 ID를 payload에 담는다", () => {
    const message = commentPushMessage({ senderName: "철수", type: "comment", postId: 42, postTitle: "자기장 팁" });
    expect(JSON.parse(buildApnsPayload(message))).toEqual({
      aps: { alert: { title: "새 댓글", body: "철수님이 \"자기장 팁\"에 댓글을 남겼습니다." }, sound: "default" },
      post_id: 42,
    });
    expect(commentPushMessage({ senderName: "영희", type: "reply", postId: 1, postTitle: "x" }).title).toBe("새 답글");
  });

  it("등록 시점 이후의 확정 만료 응답만 삭제 대상으로 본다", () => {
    const timestamp = Date.parse(UPDATED_AT);
    expect(isDeadTokenResponse({ status: 410, reason: "Unregistered", timestamp }, UPDATED_AT)).toBe(true);
    expect(isDeadTokenResponse({ status: 410, reason: "ExpiredToken", timestamp }, UPDATED_AT)).toBe(true);
    expect(isDeadTokenResponse({ status: 410, reason: "Unregistered", timestamp: timestamp - 1 }, UPDATED_AT)).toBe(false);
    expect(isDeadTokenResponse({ status: 410, reason: "Unregistered" }, UPDATED_AT)).toBe(false);
    expect(isDeadTokenResponse({ status: 400, reason: "BadDeviceToken" }, UPDATED_AT)).toBe(false);
    expect(isDeadTokenResponse({ status: 429 }, UPDATED_AT)).toBe(false);
  });
});

describe("APNs 전송", () => {
  beforeEach(() => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    vi.stubEnv("APNS_KEY_ID", "TEST");
    vi.stubEnv("APNS_TEAM_ID", "TEST");
    vi.stubEnv("APNS_BUNDLE_ID", "test.bgms");
    vi.stubEnv("APNS_PRIVATE_KEY", privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function startPush() {
    const request = Object.assign(new EventEmitter(), { setEncoding: vi.fn(), end: vi.fn() });
    const session = Object.assign(new EventEmitter(), { request: vi.fn(() => request), destroy: vi.fn() });
    mockConnect.mockReturnValue(session);
    const query = Object.assign(Promise.resolve({ error: null }), { eq: vi.fn() });
    query.eq.mockReturnValue(query);
    const deleteTokens = vi.fn(() => query);
    const db = {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [{ token: TOKEN, environment: "sandbox", updated_at: UPDATED_AT }], error: null }),
        }),
        delete: deleteTokens,
      }),
    } as unknown as Parameters<typeof sendPushToUser>[0];
    const done = sendPushToUser(db, "user-1", { title: "제목", body: "본문" });
    return { request, session, done, eq: query.eq, deleteTokens };
  }

  it("완전한 만료 응답을 받은 뒤 발송 당시 등록 조건으로만 삭제한다", async () => {
    const { request, session, done, eq, deleteTokens } = startPush();
    await Promise.resolve();
    expect(mockConnect).toHaveBeenCalledWith("https://api.sandbox.push.apple.com");
    request.emit("response", { ":status": 410 });
    request.emit("data", JSON.stringify({ reason: "Unregistered", timestamp: Date.parse(UPDATED_AT) }));
    expect(deleteTokens).not.toHaveBeenCalled();
    request.emit("end");
    await done;

    expect(eq.mock.calls).toEqual([
      ["token", TOKEN], ["user_id", "user-1"], ["environment", "sandbox"], ["updated_at", UPDATED_AT],
    ]);
    expect(session.destroy).toHaveBeenCalledTimes(1);
  });

  it("응답이 끝나지 않으면 세션을 닫고 410 헤더만으로는 삭제하지 않는다", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { request, session, done, deleteTokens } = startPush();
    await Promise.resolve();
    request.emit("response", { ":status": 410 });
    await vi.advanceTimersByTimeAsync(10_000);
    await done;

    expect(session.destroy).toHaveBeenCalledTimes(1);
    expect(deleteTokens).not.toHaveBeenCalled();
  });
});

describe("/api/mobile/push-tokens", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpsert.mockResolvedValue({ error: null });
    mockDeleteEq.mockImplementation(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }));
    mockWithAuthGuard.mockResolvedValue({
      user: { id: "user-1" },
      supabaseAdmin: {
        from: vi.fn(() => ({ upsert: mockUpsert, delete: () => ({ eq: mockDeleteEq }) })),
      },
    });
  });

  it("로그인 사용자의 토큰을 저장한다", async () => {
    const response = await POST(jsonRequest("POST", { token: TOKEN.toUpperCase(), environment: "production" }));
    expect(response.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ token: TOKEN, user_id: "user-1", environment: "production" }),
      { onConflict: "token" },
    );
  });

  it("형식이 틀린 토큰과 환경을 거절한다", async () => {
    expect((await POST(jsonRequest("POST", { token: "xyz", environment: "production" }))).status).toBe(400);
    expect((await POST(jsonRequest("POST", { token: TOKEN, environment: "dev" }))).status).toBe(400);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("로그인하지 않으면 가드 응답을 그대로 돌려준다", async () => {
    mockWithAuthGuard.mockResolvedValue({ error: new Response(null, { status: 401 }) });
    expect((await POST(jsonRequest("POST", { token: TOKEN, environment: "sandbox" }))).status).toBe(401);
  });

  it("자기 토큰만 삭제한다", async () => {
    const userEq = vi.fn().mockResolvedValue({ error: null });
    mockDeleteEq.mockReturnValue({ eq: userEq });
    const response = await DELETE(jsonRequest("DELETE", { token: TOKEN }));
    expect(response.status).toBe(200);
    expect(mockDeleteEq).toHaveBeenCalledWith("token", TOKEN);
    expect(userEq).toHaveBeenCalledWith("user_id", "user-1");
  });
});
