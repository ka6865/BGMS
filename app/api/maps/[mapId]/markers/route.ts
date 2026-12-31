import { resolveSupportedMap } from "@/lib/map-ids";
import { markerSpace, tileVersions, tileValue } from "@/lib/markerCoordinates";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ mapId: string }>;
};

export async function GET(request: NextRequest, context: RouteContext) {
  const { mapId: rawMapId } = await context.params;
  const mode = request.nextUrl.searchParams.get("coordinates");
  const id = resolveSupportedMap(rawMapId);
  if (mode !== null && (mode !== markerSpace.version || !id)) {
    return NextResponse.json({ error: "지원하지 않는 좌표 규격 또는 전장입니다." }, { status: 400 });
  }
  const mapId = id ?? rawMapId;
  const requestedLayers = parseLayers(request.nextUrl.searchParams.get("layers"));

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  try {
    let query = supabase
      .from("map_markers")
      .select("id,name,type,x,y,map_id")
      .eq("map_id", mapId);

    if (requestedLayers.length > 0) {
      query = query.in("type", requestedLayers);
    }

    const { data, error } = await query.order("type", { ascending: true });
    if (error) throw new Error(error.message);

    if (mode && data?.some(row => !tileValue(row.x) || !tileValue(row.y))) {
      return NextResponse.json({ error: "저장 좌표 범위를 확인하세요." }, { status: 422 });
    }
    return NextResponse.json(
      {
        mapId,
        tileVersion: mode && id ? tileVersions[id] : undefined,
        coordinates: mode ? markerSpace : undefined,
        markers: (data ?? []).map((marker) => ({
          id: String(marker.id),
          label: marker.name || marker.type || "마커",
          layer: marker.type || "default",
          x: mode ? marker.x : normalizeCoord(marker.x),
          y: mode ? marker.y : normalizeCoord(marker.y),
          rawX: marker.x,
          rawY: marker.y,
        })),
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (error) {
    console.error("[MAP-MARKERS] read failed", { mapId, error });
    return NextResponse.json({ error: "지도 마커를 불러오지 못했습니다.", mapId }, { status: 500 });
  }
}

function parseLayers(value: string | null) {
  if (!value) return [];
  return value
    .split(",")
    .map((layer) => layer.trim())
    .filter(Boolean);
}

// 기존 응답을 사용하는 외부 클라이언트의 호환용이다. 신규 소비자는 tile-v1을 지정한다.
function normalizeCoord(value: unknown) {
  const numeric =
    typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(numeric)) return 0.5;
  if (numeric >= 0 && numeric <= 1) return numeric;
  if (numeric >= 0 && numeric <= 100) return numeric / 100;
  return Math.max(0, Math.min(1, numeric / 8192));
}
