import { resolveMapIdFromSlug } from "@/lib/map-ids";
import { PUBLIC_HOLD_SPOTS_KEY, parsePublicHoldSpots, selectHoldSpots, type HoldSpotFilter, type PublicHoldSpots } from "@/lib/hold-spots/snapshot";
import { downloadFromR2 } from "@/lib/pubg-analysis/r2Service";

export const runtime = "nodejs";

// 공개 파일은 하루 한 번 바뀐다. 인스턴스 안에서 10분간 재사용한다.
let cached: { at: number; file: PublicHoldSpots | null } | undefined;

async function loadPublicFile() {
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.file;
  const stored = await downloadFromR2(PUBLIC_HOLD_SPOTS_KEY);
  const file = stored === null ? null : parsePublicHoldSpots(JSON.parse(stored));
  cached = { at: Date.now(), file };
  return file;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const map = resolveMapIdFromSlug(params.get("map") ?? "");
  if (!map) return Response.json({ error: "지원하지 않는 지도입니다." }, { status: 400 });
  const size = Number(params.get("size") ?? 4);
  const mode = params.get("mode") ?? "auto";
  if (![1, 2, 4].includes(size) || !["auto", "competitive", "official"].includes(mode)) {
    return Response.json({ error: "지원하지 않는 조건입니다." }, { status: 400 });
  }
  let file: PublicHoldSpots | null;
  try {
    file = await loadPublicFile();
  } catch {
    return Response.json({ error: "꿀자리 데이터를 불러오지 못했습니다." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const selection = file ? selectHoldSpots(file, map, { size, mode } as HoldSpotFilter) : null;
  return Response.json(selection, { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400" } });
}
