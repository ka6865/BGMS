import { createPrivateKey, sign } from 'node:crypto';

// App Store 심사 5.1.1(v): Sign in with Apple 사용자가 탈퇴하면 Apple 토큰을 해지해야 한다.
// iOS 앱이 탈퇴 직전에 받은 authorization code를 refresh token으로 바꾼 뒤 해지한다.

const APPLE_AUTH_BASE = 'https://appleid.apple.com/auth';

export class AppleRevokeError extends Error {}

type AppleConfig = { teamId: string; keyId: string; privateKey: string; clientId: string };

export function readAppleConfig(env = process.env): AppleConfig | null {
  const teamId = env.APPLE_TEAM_ID?.trim();
  const keyId = env.APPLE_KEY_ID?.trim();
  // Vercel 한 줄 입력에 대비해 이스케이프된 줄바꿈도 허용한다.
  const privateKey = env.APPLE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  const clientId = env.APPLE_BUNDLE_ID?.trim() || 'kr.bgms.app';
  if (!teamId || !keyId || !privateKey) return null;
  return { teamId, keyId, privateKey, clientId };
}

export function createAppleClientSecret(config: AppleConfig, nowSeconds = Math.floor(Date.now() / 1000)) {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${b64({ alg: 'ES256', kid: config.keyId })}.${b64({
    iss: config.teamId,
    iat: nowSeconds,
    exp: nowSeconds + 300,
    aud: 'https://appleid.apple.com',
    sub: config.clientId,
  })}`;
  const signature = sign('sha256', Buffer.from(input), {
    key: createPrivateKey(config.privateKey),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${input}.${signature}`;
}

export async function revokeAppleAuthorizationCode(
  code: string,
  config: AppleConfig,
  fetchImpl: typeof fetch = fetch,
) {
  const clientSecret = createAppleClientSecret(config);
  const tokenResponse = await fetchImpl(`${APPLE_AUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
    }),
  });
  if (!tokenResponse.ok) {
    throw new AppleRevokeError(`Apple token 교환 실패 (${tokenResponse.status})`);
  }
  const tokens = (await tokenResponse.json()) as { refresh_token?: string; access_token?: string };
  const token = tokens.refresh_token ?? tokens.access_token;
  if (!token) throw new AppleRevokeError('Apple token 응답에 해지할 토큰이 없습니다.');

  const revokeResponse = await fetchImpl(`${APPLE_AUTH_BASE}/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: clientSecret,
      token,
      token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token',
    }),
  });
  if (!revokeResponse.ok) {
    throw new AppleRevokeError(`Apple token 해지 실패 (${revokeResponse.status})`);
  }
}
