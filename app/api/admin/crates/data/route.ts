import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/server/adminGuard";
import { revalidateTag } from "next/cache";
import { resolveCrateAssetFields } from "@/lib/crates/assetMapping";
import { getProbabilityTotal, isCrateSaleEnded, isProbabilityComplete } from "@/lib/crates/saleStatus";

const DROP_TYPES = ["base", "prime", "bonus"] as const;
type DropType = (typeof DROP_TYPES)[number];

function buildAssetPayload(row: any) {
  const assetFields = resolveCrateAssetFields(row);
  return {
    ...assetFields,
    display_name: row.name,
    image_url: row.image_url || "",
    ...(row.rarity ? { rarity: row.rarity } : {}),
  };
}

function buildTemplatePayload(template: any, assetIdByKey = new Map<string, string>()) {
  const assetFields = resolveCrateAssetFields(template);
  return {
    ...assetFields,
    asset_id: assetIdByKey.get(assetFields.asset_key) || template.asset_id || null,
    id: template.id,
    name: template.name,
    type: template.type,
    price_gcoin: Number(template.price_gcoin || 0),
    bundle_price_gcoin: Number(template.bundle_price_gcoin || 0),
    price_bp: template.price_bp !== undefined && template.price_bp !== null && template.price_bp !== "" ? Number(template.price_bp) : null,
    price_bp_limit: template.price_bp_limit !== undefined && template.price_bp_limit !== null && template.price_bp_limit !== "" ? Number(template.price_bp_limit) : null,
    ticket_currency_code: template.ticket_currency_code || null,
    ticket_price_single: template.ticket_price_single !== undefined && template.ticket_price_single !== null && template.ticket_price_single !== "" ? Number(template.ticket_price_single) : null,
    ticket_price_bundle: template.ticket_price_bundle !== undefined && template.ticket_price_bundle !== null && template.ticket_price_bundle !== "" ? Number(template.ticket_price_bundle) : null,
    bonus_currency_code: template.bonus_currency_code || null,
    bonus_amount_single: template.bonus_amount_single !== undefined && template.bonus_amount_single !== null && template.bonus_amount_single !== "" ? Number(template.bonus_amount_single) : null,
    bonus_amount_bundle: template.bonus_amount_bundle !== undefined && template.bonus_amount_bundle !== null && template.bonus_amount_bundle !== "" ? Number(template.bonus_amount_bundle) : null,
    image_url: template.image_url || "",
    description: template.description || "",
    active: template.active === true || template.active === "true",
    end_date: template.end_date || null
  };
}

function buildRelationPayload(templateId: string, dropType: DropType, item: any, assetIdByKey: Map<string, string>) {
  return {
    crate_template_id: templateId,
    asset_id: assetIdByKey.get(resolveCrateAssetFields(item).asset_key),
    drop_type: dropType,
    probability: Number(item.probability),
    token_count: Number(item.token_count || 0),
    is_prime_parcel: item.is_prime_parcel === true || item.is_prime_parcel === "true",
    is_extra_crate: item.is_extra_crate === true || item.is_extra_crate === "true",
  };
}

/** 저장 전에 걸러야 할 입력 오류를 관리자에게 보여줄 문장으로 돌려준다. */
function findCrateInputError(template: any, pools: Record<DropType, any[]>) {
  if (template.type !== "contraband" && template.type !== "loot_crate") return "상자 종류가 올바르지 않습니다.";
  if (template.end_date && Number.isNaN(Date.parse(template.end_date))) return "판매 종료일이 올바르지 않습니다.";
  for (const dropType of DROP_TYPES) {
    const keys = new Set<string>();
    for (const item of pools[dropType]) {
      if (!item?.name) return "이름이 없는 구성품이 있습니다.";
      const probability = Number(item.probability);
      if (!(probability > 0 && probability <= 1)) return `${item.name}의 확률은 0보다 크고 1 이하여야 합니다.`;
      const key = resolveCrateAssetFields(item).asset_key;
      if (!key) return `${item.name}의 이미지 키를 만들 수 없습니다.`;
      if (keys.has(key)) return `${item.name}와 같은 구성품이 이미 있습니다.`;
      keys.add(key);
    }
  }
  const active = template.active === true || template.active === "true";
  return active ? findProbabilityError(pools.base) : null;
}

function findProbabilityError(items: { probability: number | string }[]) {
  const total = getProbabilityTotal(items);
  return isProbabilityComplete(total) ? null : `기본 구성품 확률 합계가 ${(total * 100).toFixed(4)}%입니다. 상점에 노출하려면 100%여야 합니다.`;
}

async function upsertCrateAssets(supabaseAdmin: any, rows: any[]) {
  const assetsByKey = new Map<string, ReturnType<typeof buildAssetPayload>>();
  rows.forEach((row) => {
    const asset = buildAssetPayload(row);
    if (asset.asset_key) assetsByKey.set(asset.asset_key, { ...assetsByKey.get(asset.asset_key), ...asset });
  });

  const assets = Array.from(assetsByKey.values());
  if (assets.length === 0) return new Map<string, string>();

  // 등급이 없는 행과 섞어 보내면 다른 상자와 함께 쓰는 아이템의 등급이 null로 덮인다.
  for (const group of [assets.filter((asset) => "rarity" in asset), assets.filter((asset) => !("rarity" in asset))]) {
    if (group.length === 0) continue;
    const { error } = await supabaseAdmin.from("crate_item_assets").upsert(group, { onConflict: "asset_key" });
    if (error) throw new Error(`아이템 이미지 매핑 저장 실패: ${error.message}`);
  }

  const { data, error: selectError } = await supabaseAdmin
    .from("crate_item_assets")
    .select("id, asset_key")
    .in("asset_key", assets.map((asset) => asset.asset_key));

  if (selectError) throw new Error(`아이템 이미지 매핑 조회 실패: ${selectError.message}`);

  return new Map<string, string>((data || []).map((asset: any) => [asset.asset_key, asset.id]));
}

// 1. GET: 은신처 상점 목록 및 세부 정보 로드
export async function GET(request: Request) {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  try {
    // 특정 상자의 상세 구성품 목록 로드
    if (id) {
      const { data: template, error: tErr } = await adminContext.supabaseAdmin
        .from("crate_templates")
        .select("*")
        .eq("id", id)
        .single();
      
      if (tErr || !template) {
        throw new Error(tErr?.message || "상자 템플릿을 찾을 수 없습니다.");
      }

      // 사이트(app/actions/crates.ts)와 같은 관계 테이블을 읽는다.
      const { data: relations, error: relationsError } = await adminContext.supabaseAdmin
        .from("crate_item_relations")
        .select("id, drop_type, probability, token_count, is_prime_parcel, is_extra_crate, crate_item_assets (id, asset_key, display_name, normalized_name, r2_key, image_url, rarity)")
        .eq("crate_template_id", id)
        .order("probability", { ascending: false });
      if (relationsError) throw new Error(relationsError.message);

      const pool = (dropType: DropType) => (relations || [])
        .filter((relation: any) => relation.drop_type === dropType)
        .map(({ crate_item_assets: asset, ...relation }: any) => ({
          ...relation,
          name: asset?.display_name || "",
          rarity: asset?.rarity || null,
          asset_id: asset?.id || null,
          asset_key: asset?.asset_key || "",
          normalized_name: asset?.normalized_name || "",
          r2_key: asset?.r2_key || "",
          image_url: asset?.image_url || "",
        }));

      return NextResponse.json({
        template,
        items: pool("base"),
        prime_parcel_items: pool("prime"),
        bonus_items: pool("bonus"),
      });
    }

    // 전체 상자 템플릿 목록 로드
    const { data: templates, error: tErr } = await adminContext.supabaseAdmin
      .from("crate_templates")
      .select("*")
      .order("created_at", { ascending: false });

    if (tErr) throw new Error(tErr.message);

    return NextResponse.json(templates || []);

  } catch (error: any) {
    console.error("Crates load error:", error?.message || error);
    return NextResponse.json({ error: "상자 데이터를 불러오지 못했습니다." }, { status: 500 });
  }
}

// 2. POST: 은신처 상자 및 하위 아이템 일괄 Upsert
export async function POST(request: Request) {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  try {
    const body = await request.json();
    const { template, items, prime_parcel_items, bonus_items } = body;

    if (!template || !template.name) {
      return NextResponse.json({ error: "상자 기본 정보가 누락되었습니다." }, { status: 400 });
    }

    const templateId = template.id;
    const pools: Record<DropType, any[]> = {
      base: items || [],
      prime: template.type === "loot_crate" ? prime_parcel_items || [] : [],
      bonus: bonus_items || [],
    };
    const inputError = findCrateInputError(template, pools);
    if (inputError) return NextResponse.json({ error: inputError }, { status: 400 });

    // A. 상자 템플릿 정보 저장
    const assetIdByKey = await upsertCrateAssets(adminContext.supabaseAdmin, [
      template,
      ...DROP_TYPES.flatMap((dropType) => pools[dropType]),
    ]);
    const templatePayload = buildTemplatePayload(template, assetIdByKey);

    const { error: tErr } = await adminContext.supabaseAdmin
      .from("crate_templates")
      .upsert(templatePayload);

    if (tErr) throw new Error(`상자 정보 저장 실패: ${tErr.message}`);

    // B. 구성품 저장. 중간에 실패해도 기존 구성이 사라지지 않도록 먼저 저장하고, 빠진 항목만 나중에 지운다.
    for (const dropType of DROP_TYPES) {
      const relations = pools[dropType].map((item) => buildRelationPayload(templateId, dropType, item, assetIdByKey));
      if (relations.length > 0) {
        const { error } = await adminContext.supabaseAdmin
          .from("crate_item_relations")
          .upsert(relations, { onConflict: "crate_template_id,asset_id,drop_type" });
        if (error) throw new Error(`구성품 저장 실패(${dropType}): ${error.message}`);
      }

      let obsolete = adminContext.supabaseAdmin
        .from("crate_item_relations")
        .delete()
        .eq("crate_template_id", templateId)
        .eq("drop_type", dropType);
      if (relations.length > 0) obsolete = obsolete.not("asset_id", "in", `(${relations.map((relation) => relation.asset_id).join(",")})`);
      const { error: deleteError } = await obsolete;
      if (deleteError) throw new Error(`빠진 구성품 정리 실패(${dropType}): ${deleteError.message}`);
    }

    // C. Next.js ISR 캐시 강제 만료 처리
    revalidateTag("crate-data", "max");

    return NextResponse.json({ success: true, id: templateId });

  } catch (error: any) {
    console.error("Crates save error:", error);
    return NextResponse.json({ error: "상자 데이터를 저장하지 못했습니다." }, { status: 500 });
  }
}

// 3. PATCH: 구성품을 건드리지 않고 노출만 켜고 끈다.
export async function PATCH(request: Request) {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  try {
    const { id, active } = await request.json().catch(() => ({}));
    if (typeof id !== "string" || !id || typeof active !== "boolean") {
      return NextResponse.json({ error: "상자 ID와 노출 여부가 필요합니다." }, { status: 400 });
    }

    if (active) {
      const { data: crate, error } = await adminContext.supabaseAdmin
        .from("crate_templates")
        .select("end_date, crate_item_relations (drop_type, probability)")
        .eq("id", id)
        .single();
      if (error || !crate) throw new Error(error?.message || "상자를 찾을 수 없습니다.");
      if (isCrateSaleEnded(crate.end_date)) {
        return NextResponse.json({ error: "판매 종료일이 지났습니다. 종료일을 먼저 바꿔 주세요." }, { status: 400 });
      }
      const probabilityError = findProbabilityError(crate.crate_item_relations.filter((relation: any) => relation.drop_type === "base"));
      if (probabilityError) return NextResponse.json({ error: probabilityError }, { status: 400 });
    }

    const { error } = await adminContext.supabaseAdmin.from("crate_templates").update({ active }).eq("id", id);
    if (error) throw new Error(error.message);

    revalidateTag("crate-data", "max");
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Crates visibility error:", error?.message || error);
    return NextResponse.json({ error: "노출 상태를 바꾸지 못했습니다." }, { status: 500 });
  }
}

// 4. DELETE: 은신처 상자 삭제 (ON DELETE CASCADE로 하위 데이터는 자동 제거됨)
export async function DELETE(request: Request) {
  const adminContext = await requireAdmin();
  if (!adminContext.ok) return adminContext.error;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "삭제할 상자의 ID가 필요합니다." }, { status: 400 });
  }

  try {
    const { error } = await adminContext.supabaseAdmin
      .from("crate_templates")
      .delete()
      .eq("id", id);

    if (error) throw new Error(error.message);

    // Next.js ISR 캐시 무효화
    revalidateTag("crate-data", "max");

    return NextResponse.json({ success: true });

  } catch (error: any) {
    console.error("Crates delete error:", error);
    return NextResponse.json({ error: "상자를 삭제하지 못했습니다." }, { status: 500 });
  }
}
