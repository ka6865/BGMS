import { withAuthGuard } from "@/utils/supabase/guard";
import { verifyAdminRole } from "@/lib/admin-agent/logging";
import { hasMatchingUpstreamMatchId, isCanonicalMatchId } from "@/lib/pubg-analysis/telemetryIdentity";
import { hasMatchingTelemetryDefinition, parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "@/lib/pubg-analysis/telemetrySource";
import { getMatchDetailRetention } from "@/lib/pubg-analysis/matchRetention";
import { readCoordinateAudit } from "@/lib/pubg-analysis/coordinateAudit";

const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const auth = await withAuthGuard();
  if (auth.error) return auth.error;
  const denied = await verifyAdminRole(auth.supabaseAdmin, auth.user.id);
  if (denied) return denied;
  const { matchId, platform } = await request.json().catch(() => null) ?? {};
  if (!isCanonicalMatchId(matchId) || /^\.+$/.test(matchId) || !["steam", "kakao"].includes(platform)) {
    return fail("경기 ID와 플랫폼을 확인해 주세요.", 400);
  }
  const key = process.env.PUBG_API_KEY?.trim().split(/\s+/)[0];
  if (!key) return fail("서버의 PUBG 조회 설정이 필요합니다.", 503);
  const options = { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(25000) } as const;
  try {
    const res = await fetch(`https://api.pubg.com/shards/${platform}/matches/${matchId}`, {
      ...options, headers: { Authorization: `Bearer ${key}`, Accept: "application/vnd.api+json" },
    });
    if (res.status === 404) return fail("경기를 찾을 수 없습니다.", 404);
    if (res.status === 429) return fail("조회 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.", 429);
    if (!res.ok) throw new Error();
    const match = await res.json();
    const binding = relationshipBoundTelemetryAsset(match);
    if (!binding || !hasMatchingUpstreamMatchId(match, matchId)) throw new Error();
    const meta = match.data.attributes;
    if (getMatchDetailRetention(meta.createdAt).status !== "available") return fail("조회 가능 기간을 확인해 주세요.", 410);
    const url = parseOrdinaryTelemetryUrl((binding.asset.attributes as { URL?: string })?.URL, binding.id);
    const source = await fetch(url, options);
    if (!source.ok) throw new Error();
    const events = await source.json();
    if (!hasMatchingTelemetryDefinition(events, matchId, platform)) throw new Error();
    return Response.json(readCoordinateAudit(events, meta.mapName), { headers });
  } catch {
    return fail("경기 원본을 확인하지 못했습니다. 지원 전장과 경기 정보를 확인해 주세요.", 502);
  }
}
