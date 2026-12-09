import { resolveMapIdFromSlug } from "@/lib/map-ids";
import fallback from "@/lib/hold-spots/erangel.json";
import { holdSpotObjectKey, mergeCohorts, readCohorts, selectSnapshot, type HoldSpotResponse } from "@/lib/hold-spots/snapshot";
import { downloadFromR2 } from "@/lib/pubg-analysis/r2Service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const map = resolveMapIdFromSlug(new URL(request.url).searchParams.get("map") ?? "");
  if (!map) return Response.json({ error: "지원하지 않는 지도입니다." }, { status: 400 });
  const mapFallback: HoldSpotResponse = map === "Erangel" ? { mode: "competitive", snapshot: fallback } : null;
  let selection: HoldSpotResponse = null;
  try {
    const stored = process.env.CLOUDFLARE_R2_ENDPOINT ? await downloadFromR2(holdSpotObjectKey(map)) : null;
    if (stored !== null) {
      selection = selectSnapshot(mergeCohorts(
        mapFallback ? { competitive: fallback } : {}, readCohorts(JSON.parse(stored), map),
      ));
    }
  } catch {
    if (!mapFallback) return Response.json({ error: "꿀자리 데이터를 불러오지 못했습니다." }, { status: 503 });
    return Response.json(mapFallback, { headers: { "Cache-Control": "no-store" } });
  }
  return Response.json(selection ?? mapFallback, {
    headers: { "Cache-Control": "public, max-age=60, s-maxage=300" },
  });
}
