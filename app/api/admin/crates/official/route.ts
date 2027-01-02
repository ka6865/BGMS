import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/server/adminGuard";
import { loadCrateDetail } from "@/lib/crates/adminCrateDetail";
import { compareOfficialCrates, fetchOfficialCrates, STORED_CRATE_COLUMNS, type StoredCrate } from "@/lib/crates/officialCatalog";
import { buildCrateDraft } from "@/lib/crates/officialCatalog.server";
import { getProbabilityTotal, isProbabilityComplete } from "@/lib/crates/saleStatus";

export const maxDuration = 60;

/** 공식 확률표와 등록된 상자를 비교한다. 저장하지 않는다. */
export async function GET() {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  try {
    const [official, stored] = await Promise.all([
      fetchOfficialCrates(),
      adminContext.supabaseAdmin.from("crate_templates").select(STORED_CRATE_COLUMNS),
    ]);
    if (stored.error) throw new Error(stored.error.message);
    return NextResponse.json(compareOfficialCrates(official, stored.data as unknown as StoredCrate[]));
  } catch (error: any) {
    console.error("Official crate compare error:", error?.message || error);
    return NextResponse.json({ error: "공식 확률표를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, { status: 502 });
  }
}

/** 공식 구성으로 편집기 초안을 만든다. 이미지만 R2에 올리고 상자는 저장하지 않는다. */
export async function POST(request: Request) {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  const { name } = await request.json().catch(() => ({}));
  if (typeof name !== "string" || !name) return NextResponse.json({ error: "상자 이름이 필요합니다." }, { status: 400 });

  try {
    const official = (await fetchOfficialCrates()).find(crate => crate.name === name);
    if (!official) return NextResponse.json({ error: "공식 확률표에 없는 상자입니다." }, { status: 404 });
    if (!isProbabilityComplete(getProbabilityTotal(official.items))) {
      return NextResponse.json({ error: "공식 확률표의 합계가 100%가 아닙니다. 공식 페이지를 직접 확인해 주세요." }, { status: 422 });
    }

    const { data, error } = await adminContext.supabaseAdmin.from("crate_templates").select("id").eq("name", name).limit(1);
    if (error) throw new Error(error.message);
    const existing = data?.[0] ? await loadCrateDetail(adminContext.supabaseAdmin, data[0].id) : null;
    return NextResponse.json(await buildCrateDraft(adminContext.supabaseAdmin, official, existing));
  } catch (error: any) {
    console.error("Official crate draft error:", error?.message || error);
    return NextResponse.json({ error: "상자 구성을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, { status: 502 });
  }
}
