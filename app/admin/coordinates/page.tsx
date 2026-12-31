import Link from "next/link";
import { withAuthGuard } from "@/utils/supabase/guard";
import { verifyAdminRole } from "@/lib/admin-agent/logging";
import snapshot from "./distance-snapshot.json";
import CoordinateAudit from "./CoordinateAudit";

export default async function CoordinatePage() {
  const auth = await withAuthGuard();
  if (auth.error || await verifyAdminRole(auth.supabaseAdmin, auth.user.id)) {
    return <main className="p-6 text-zinc-200">좌표 검증에는 관리자 권한이 필요합니다. <Link href="/login" className="underline">로그인</Link></main>;
  }
  return <CoordinateAudit snapshot={snapshot} />;
}
