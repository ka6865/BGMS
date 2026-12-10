import { sign } from "node:crypto";
import { connect } from "node:http2";
import type { AuthGuardResult } from "@/utils/supabase/guard";

export type ApnsEnvironment = "sandbox" | "production";

export type PushMessage = {
  title: string;
  body: string;
  data?: Record<string, string | number>;
};

type PushDb = Pick<NonNullable<AuthGuardResult["supabaseAdmin"]>, "from">;

type ApnsResponse = {
  status: number;
  reason?: string;
  timestamp?: number;
};

const HOSTS: Record<ApnsEnvironment, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

// APNs는 같은 JWT를 20분~1시간 재사용하길 요구한다.
const JWT_TTL_MS = 50 * 60 * 1000;
let cachedJwt: { value: string; issuedAt: number } | null = null;

function apnsConfig() {
  const keyId = process.env.APNS_KEY_ID?.trim();
  const teamId = process.env.APNS_TEAM_ID?.trim();
  const privateKey = process.env.APNS_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  const bundleId = process.env.APNS_BUNDLE_ID?.trim();
  if (!keyId || !teamId || !privateKey || !bundleId) return null;
  return { keyId, teamId, privateKey, bundleId };
}

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

export function createApnsJwt(
  config: { keyId: string; teamId: string; privateKey: string },
  nowSeconds: number,
) {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64url(JSON.stringify({ iss: config.teamId, iat: nowSeconds }));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: config.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${base64url(signature)}`;
}

function providerToken(config: NonNullable<ReturnType<typeof apnsConfig>>) {
  const now = Date.now();
  if (!cachedJwt || now - cachedJwt.issuedAt > JWT_TTL_MS) {
    cachedJwt = { value: createApnsJwt(config, Math.floor(now / 1000)), issuedAt: now };
  }
  return cachedJwt.value;
}

export function buildApnsPayload(message: PushMessage) {
  return JSON.stringify({
    aps: { alert: { title: message.title, body: message.body }, sound: "default" },
    ...message.data,
  });
}

export function isDeadTokenResponse(response: ApnsResponse, updatedAt: string) {
  // BadDeviceToken은 환경이 불일치할 때도 발생한다.
  return response.status === 410
    && (response.reason === "Unregistered" || response.reason === "ExpiredToken")
    && typeof response.timestamp === "number"
    && Number.isSafeInteger(response.timestamp)
    && Date.parse(updatedAt) <= response.timestamp;
}

async function sendOne(
  host: string,
  headers: Record<string, string>,
  token: string,
  payload: string,
): Promise<ApnsResponse> {
  const client = connect(host);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<ApnsResponse>((resolve, reject) => {
      // DNS/TLS 연결과 응답 본문 수신까지 하나의 마감 시간을 적용한다.
      timeout = setTimeout(() => reject(new Error("APNs 요청 시간 초과")), 10_000);
      client.on("error", reject);
      client.once("close", () => reject(new Error("APNs 세션 종료")));
      const request = client.request({ ":method": "POST", ":path": `/3/device/${token}`, ...headers });
      let status = 0;
      let body = "";
      request.setEncoding("utf8");
      request.once("response", (responseHeaders) => {
        status = Number(responseHeaders[":status"]);
      });
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.once("end", () => {
        try {
          const detail = body ? JSON.parse(body) : null;
          resolve({ status, reason: detail?.reason, timestamp: detail?.timestamp });
        } catch {
          resolve({ status });
        }
      });
      request.on("error", reject);
      request.once("close", () => reject(new Error("APNs 응답 스트림 종료")));
      request.end(payload);
    });
  } finally {
    clearTimeout(timeout);
    client.destroy();
  }
}

/**
 * APNs 환경 변수가 설정되었을 때 사용자의 등록 기기로 알림을 보낸다.
 */
export async function sendPushToUser(db: PushDb, userId: string, message: PushMessage) {
  const config = apnsConfig();
  if (!config) return;

  const { data: rows, error } = await db
    .from("push_tokens")
    .select("token,environment,updated_at")
    .eq("user_id", userId);
  if (error) {
    console.warn("[push] 기기 토큰 조회 실패", { code: error.code });
    return;
  }
  if (!rows?.length) return;

  const payload = buildApnsPayload(message);
  const headers = {
    authorization: `bearer ${providerToken(config)}`,
    "apns-topic": config.bundleId,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "content-type": "application/json",
  };

  const tokens: { token: string; environment: ApnsEnvironment; updated_at: string }[] = rows;
  await Promise.all(
    tokens.map(async ({ token, environment, updated_at }) => {
      try {
        const result = await sendOne(HOSTS[environment], headers, token, payload);
        if (isDeadTokenResponse(result, updated_at)) {
          const { error: deleteError } = await db.from("push_tokens")
            .delete()
            .eq("token", token)
            .eq("user_id", userId)
            .eq("environment", environment)
            .eq("updated_at", updated_at);
          if (deleteError) console.warn("[push] 만료 토큰 삭제 실패", { code: deleteError.code });
        } else if (result.status !== 200) {
          console.warn("[push] APNs 전송 실패", { status: result.status, reason: result.reason });
        }
      } catch (sendError) {
        console.warn("[push] APNs 연결 실패", { message: (sendError as Error).message });
      }
    }),
  );
}
