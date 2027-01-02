/** 관리자 편집 화면의 상자 상세. 사이트(app/actions/crates.ts)와 같은 관계 테이블을 읽는다. */
export async function loadCrateDetail(supabaseAdmin: any, id: string) {
  const { data: template, error: templateError } = await supabaseAdmin.from("crate_templates").select("*").eq("id", id).single();
  if (templateError || !template) throw new Error(templateError?.message || "상자 템플릿을 찾을 수 없습니다.");

  const { data: relations, error } = await supabaseAdmin
    .from("crate_item_relations")
    .select("id, drop_type, probability, token_count, is_prime_parcel, is_extra_crate, crate_item_assets (id, asset_key, display_name, normalized_name, r2_key, image_url, rarity)")
    .eq("crate_template_id", id)
    .order("probability", { ascending: false });
  if (error) throw new Error(error.message);

  const pool = (dropType: "base" | "prime" | "bonus") => (relations || [])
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

  return { template, items: pool("base"), prime_parcel_items: pool("prime"), bonus_items: pool("bonus") };
}
