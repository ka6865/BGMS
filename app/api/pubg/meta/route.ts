import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { BURST_COMPARISON_MIN_MATCHES } from "@/lib/pubg-analysis/weaponMetaReport";

import { RANKER_LOADOUT_LIMIT } from "@/lib/pubg-analysis/rankerWeaponLoadouts";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const getWeaponMetaReport = unstable_cache(
  async (patchVersion: string | null, matchType: "all" | "official" | "competitive", includeLoadouts: boolean) => {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data, error } = await supabase.rpc("get_weapon_meta_patch_report", {
      p_patch_version: patchVersion,
      p_match_type: matchType,
    });
    if (error) throw error;
    if (!data || !Array.isArray(data.comparison)) throw new Error("Invalid weapon meta report");
    let rankerLoadouts = null;
    let rankerPartAccuracy = null;
    let rankerPartBurst = null;
    // 랭커 조합·명중률·첫 1초 피해는 파츠 조합 탭만 쓰므로 요청할 때만 조회한다.
    if (includeLoadouts && matchType !== "official" && typeof data.patchVersion === "string") {
      if (data.scheduled) {
        rankerLoadouts = [];
        rankerPartAccuracy = [];
        rankerPartBurst = [];
      } else {
        const args = { p_patch_version: data.patchVersion, p_ranker_limit: RANKER_LOADOUT_LIMIT };
        const [loadouts, accuracy, burst] = await Promise.all([
          supabase.rpc("get_ranker_weapon_loadout_report", args),
          supabase.rpc("get_ranker_part_accuracy_report", args),
          supabase.rpc("get_ranker_part_burst_report", args),
        ]);
        if (!loadouts.error && Array.isArray(loadouts.data)) rankerLoadouts = loadouts.data;
        if (!accuracy.error && Array.isArray(accuracy.data)) rankerPartAccuracy = accuracy.data;
        if (!burst.error && Array.isArray(burst.data)) rankerPartBurst = burst.data;
      }
    }
    return { ...data, rankerLoadouts, rankerPartAccuracy, rankerPartBurst };
  },
  ["weapon-meta-patch-report-with-loadouts", supabaseUrl, String(RANKER_LOADOUT_LIMIT), "part-families", "part-accuracy", "part-burst"],
  { revalidate: 60 }
);
type MetaRow = {
  weapon_name: string;
  weapon_category: string;
  period: "pre" | "post";
  player_match_count: number;
  active_pick_count: number;
  total_damage: number;
  total_kills: number;
  total_dbnos: number;
  sustained_hits: number;
  burst_sample_count: number;
  filter_version?: number;
  population_evidence_version?: number;
};

function metric(row: MetaRow | undefined, periodSamples = 0) {
  const samples = Number(row?.player_match_count ?? periodSamples);
  const picks = Number(row?.active_pick_count || 0);
  const damage = Number(row?.total_damage || 0);
  const killsAndDbnos = Number(row?.total_kills || 0) + Number(row?.total_dbnos || 0);
  return {
    match_count: samples,
    active_pick_count: picks,
    pick_share: samples > 0 ? Number(((picks / samples) * 100).toFixed(1)) : 0,
    avg_damage: picks > 0 ? Math.round(damage / picks) : 0,
    sustained_hits: Number(row?.burst_sample_count || 0) > 0
      ? Number((Number(row?.sustained_hits || 0) / Number(row?.burst_sample_count || 1)).toFixed(2))
      : 0,
    burst_sample_count: Number(row?.burst_sample_count || 0),
    burst_available: Number(row?.burst_sample_count || 0) >= BURST_COMPARISON_MIN_MATCHES,
    kill_efficiency: damage > 0 ? Number(((killsAndDbnos * 1000) / damage).toFixed(1)) : 0,
  };
}

export async function GET(request: NextRequest) {
  const requestedMatchType = request.nextUrl.searchParams.get("matchType");
  const patchVersion = request.nextUrl.searchParams.get("patch")?.trim() || null;
  if (patchVersion && !/^[a-zA-Z0-9._-]{1,32}$/.test(patchVersion)) {
    return NextResponse.json({ success: false, message: "올바른 패치를 선택해 주세요." }, { status: 400 });
  }
  const matchType = requestedMatchType === "official" || requestedMatchType === "competitive" ? requestedMatchType : "all";
  // 배포된 모바일 앱은 include 없이 랭커 조합을 읽으므로 기본은 포함하고, 웹 메타 탭만 include=meta로 뺀다.
  const includeLoadouts = request.nextUrl.searchParams.get("include") !== "meta";
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({
      success: false,
      status: "not_configured",
      message: "메타 집계 연결이 아직 설정되지 않았습니다.",
      patchVersion: patchVersion || null,
      weapons: [],
      updatedAt: new Date().toISOString(),
    });
  }

  try {
    let data;
    try {
      data = await getWeaponMetaReport(patchVersion, matchType, includeLoadouts);
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code === "22023") {
        return NextResponse.json({ success: false, message: "등록되지 않은 패치입니다." }, { status: 400 });
      }
      console.error("[META API] report query failed", { code });
      return NextResponse.json({ success: false, status: "unavailable",
        message: "메타 집계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
        patchVersion, weapons: [] }, { status: 503 });
    }
    // The public report reuses stored samples by match date within each patch window.
    // It aggregates in the DB, so the REST row cap cannot truncate totals/trends.
    const rows = data.comparison as MetaRow[];
    const byWeapon = new Map<string, { pre?: MetaRow; post?: MetaRow }>();
    for (const row of rows) {
      const current = byWeapon.get(row.weapon_name) || {};
      current[row.period] = row;
      byWeapon.set(row.weapon_name, current);
    }
    const weapons = Array.from(byWeapon.entries())
      .map(([weapon_name, periods], index) => ({
        id: index + 1,
        weapon_name,
        weapon_category: periods.post?.weapon_category || periods.pre?.weapon_category || "OTHERS",
        pre_patch: metric(periods.pre, data.burstCollection?.pre.total),
        post_patch: metric(periods.post, data.burstCollection?.post.total),
      }))
      .sort((a, b) => b.post_patch.pick_share - a.post_patch.pick_share);

    const hasPre = Number(data.burstCollection?.pre.total) > 0;
    const hasPost = Number(data.burstCollection?.post.total) > 0;
    return NextResponse.json({
      success: true,
      status: hasPre && hasPost ? "ready" : "collecting",
      message: data.scheduled ? "패치 적용 예정입니다. 지금은 패치 전 기록을 볼 수 있으며, 적용 후 수집된 경기가 비교에 반영됩니다." : !hasPost ? "패치 후 표본을 수집 중입니다. 경기가 쌓이면 비교가 표시됩니다." : !hasPre ? "보관된 패치 전 표본이 없습니다. 패치 후 기록부터 확인할 수 있습니다." : null,
      patchVersion: data.patchVersion,
      patchStartedAt: data.patchStartedAt,
      preStartedAt: data.preStartedAt,
      preEndedAt: data.preEndedAt,
      postEndedAt: data.postEndedAt,
      timingStatus: data.timingStatus,
      patches: data.patches,
      matchType,
      dailyWeaponTrend: data.dailyWeaponTrend,
      scopePickShares: data.scopePickShares,
      burstCollection: data.burstCollection,
      weapons,
      ...(includeLoadouts && matchType !== "official" ? {
        rankerLoadouts: data.rankerLoadouts,
        rankerPartAccuracy: data.rankerPartAccuracy,
        rankerPartBurst: data.rankerPartBurst,
      } : {}),
      updatedAt: new Date().toISOString(),
    }, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } });
  } catch (error) {
    console.error("[META API] unexpected failure", error);
    return NextResponse.json({ success: false, status: "unavailable", message: "메타 집계를 불러오지 못했습니다.", weapons: [] }, { status: 500 });
  }
}
