import { NextResponse } from "next/server";
import { withAuthGuard } from "@/utils/supabase/guard";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

// APNs 기기 토큰은 16진수 문자열이다(현재 64자, Apple은 길이를 보장하지 않는다).
const TOKEN_PATTERN = /^[0-9a-f]{64,200}$/i;

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 로그인한 사용자의 iOS 푸시 토큰을 등록한다. 같은 기기에서 계정이 바뀌면 새 계정으로 옮긴다. */
export async function POST(request: Request) {
  const auth = await withAuthGuard();
  if (auth.error) return auth.error;

  const body = await readBody(request);
  const token = typeof body?.token === "string" ? body.token.trim().toLowerCase() : "";
  const environment = body?.environment;
  if (!TOKEN_PATTERN.test(token)) return jsonError("푸시 토큰이 올바르지 않습니다.", 400);
  if (environment !== "sandbox" && environment !== "production") {
    return jsonError("푸시 환경이 올바르지 않습니다.", 400);
  }

  const { error } = await auth.supabaseAdmin.from("push_tokens").upsert(
    { token, user_id: auth.user.id, environment, updated_at: new Date().toISOString() },
    { onConflict: "token" },
  );
  if (error) return jsonError("푸시 토큰을 저장하지 못했습니다.", 500);
  return NextResponse.json({ success: true });
}

/** 로그아웃 전에 이 기기의 토큰을 지운다. */
export async function DELETE(request: Request) {
  const auth = await withAuthGuard();
  if (auth.error) return auth.error;

  const body = await readBody(request);
  const token = typeof body?.token === "string" ? body.token.trim().toLowerCase() : "";
  if (!TOKEN_PATTERN.test(token)) return jsonError("푸시 토큰이 올바르지 않습니다.", 400);

  const { error } = await auth.supabaseAdmin
    .from("push_tokens")
    .delete()
    .eq("token", token)
    .eq("user_id", auth.user.id);
  if (error) return jsonError("푸시 토큰을 삭제하지 못했습니다.", 500);
  return NextResponse.json({ success: true });
}
