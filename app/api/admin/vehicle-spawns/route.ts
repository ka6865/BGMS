import { requireAdmin } from "@/lib/server/adminGuard";
import { resolveMapIdFromSlug } from "@/lib/map-ids";
import { downloadFromR2 } from "@/lib/pubg-analysis/r2Service";
import { SPAWN_CANDIDATES_KEY, parseCandidates } from "@/lib/vehicle-spawns/daily";

const headers = { "Cache-Control": "private, no-store" };

/** 자동 수집한 차량 위치 후보를 맵 하나만 돌려준다. 아직 모은 기록이 없으면 null이다. */
export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.error;
  const map = resolveMapIdFromSlug(new URL(request.url).searchParams.get("map") ?? "");
  if (!map) return Response.json({ error: "지원하지 않는 지도입니다." }, { status: 400, headers });
  try {
    const raw = await downloadFromR2(SPAWN_CANDIDATES_KEY);
    const file = raw === null ? null : parseCandidates(JSON.parse(raw));
    return Response.json(file?.maps[map] ? { ...file.maps[map], from: file.from, to: file.to } : null, { headers });
  } catch {
    return Response.json({ error: "자동 수집 결과를 불러오지 못했습니다." }, { status: 503, headers });
  }
}
