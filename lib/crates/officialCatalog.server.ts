import "server-only";
import { parse } from "node-html-parser";
import sharp from "sharp";
import { checkObjectExists, uploadToR2 } from "@/lib/pubg-analysis/r2Service";
import { normalizeCrateItemName } from "@/lib/crates/assetMapping";
import { imageKey, imageUrl, itemAssetKey, itemDisplayName, type OfficialCrate } from "@/lib/crates/officialCatalog";

const ITEM_SITE = "https://pubgitems.info/ko/boxes";
const IMAGE_HOST = "https://cdn.pubgitems.info/i-icons";
const ASSET_PAGE_SIZE = 1000;
// 재화 이미지는 상자 카탈로그로 이미 올라가 있다.
const CURRENCY_IMAGE_IDS: Record<string, string> = { "도면": "schematics", "폴리머": "polymers", "크레딧": "credit" };

// 아이템 사이트는 "세트 도안"을 "세트도안"으로 붙여 적는다.
const nameKey = (name: string) => name.replace(/\s+/g, "");

async function fetchText(url: string) {
  const response = await fetch(url, { cache: "no-store", headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

/** 아이템 사이트의 상자 목록과 상세 페이지에서 상자·구성품 이미지 번호를 찾는다. */
export async function findCrateImageIds(crateName: string) {
  const section = crateName.endsWith("밀수품 상자") ? "crate" : "chests";
  const entry = parse(await fetchText(`${ITEM_SITE}/${section}`)).querySelectorAll("a").map(anchor => ({
    path: anchor.getAttribute("href")?.match(/^\.\/(?:crate|chests)\/((\d{8})-[a-z0-9-]+)$/),
    name: anchor.querySelector(".name")?.text.trim(),
    sub: anchor.querySelector(".sub")?.text.trim(),
  })).find(({ path, name, sub }) => path && (name === crateName || `${name} - ${sub}` === crateName));
  if (!entry?.path) return null;

  const itemIds = new Map<string, string>();
  for (const anchor of parse(await fetchText(`${ITEM_SITE}/${section}/${entry.path[1]}`)).querySelectorAll("a")) {
    const id = anchor.getAttribute("href")?.match(/^\/ko\/.*\/(\d{8})-/)?.[1];
    const name = anchor.text.trim();
    if (id && name) itemIds.set(nameKey(name), id);
  }
  return { crateId: entry.path[2], itemIds };
}

async function storeImage(id: string) {
  const key = imageKey(id);
  if (await checkObjectExists(key)) return;
  const response = await fetch(`${IMAGE_HOST}/${id}.png`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Image ${id}: HTTP ${response.status}`);
  const image = await sharp(Buffer.from(await response.arrayBuffer())).resize(256, 256, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  await uploadToR2(key, image, "image/webp");
}

/** 저장 전 초안을 만든다. 이미지를 찾지 못한 구성품은 비워 두고 이름을 돌려준다. */
export async function buildCrateDraft(supabaseAdmin: any, official: OfficialCrate, existing: { template: any; items: any[]; prime_parcel_items: any[]; bonus_items: any[] } | null) {
  const assets = new Map<string, any>();
  for (let from = 0; ; from += ASSET_PAGE_SIZE) {
    const { data, error } = await supabaseAdmin.from("crate_item_assets")
      .select("id, asset_key, display_name, normalized_name, r2_key, image_url")
      .like("asset_key", "pubgitems\\_%").order("asset_key").range(from, from + ASSET_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    for (const asset of data) assets.set(asset.display_name, asset);
    if (data.length < ASSET_PAGE_SIZE) break;
  }

  const current = new Map((existing?.items ?? []).map(item => [item.name, item]));
  const isNew = (item: OfficialCrate["items"][number]) => !current.has(itemDisplayName(item)) && !assets.has(itemDisplayName(item));
  const warnings: string[] = [];
  const withoutImage: string[] = [];
  let found: Awaited<ReturnType<typeof findCrateImageIds>> = null;
  if (!existing || official.items.some(isNew)) {
    found = await findCrateImageIds(official.name).catch(error => {
      console.error("Crate image lookup failed:", error);
      return null;
    });
  }

  const findImageId = (item: { name: string }) => CURRENCY_IMAGE_IDS[item.name] ?? found?.itemIds.get(nameKey(item.name));
  const wanted = [...new Set([...(existing ? [] : [found?.crateId]), ...official.items.filter(item => isNew(item) && !CURRENCY_IMAGE_IDS[item.name]).map(findImageId)])].filter((id): id is string => Boolean(id));
  const stored = new Set<string>(Object.values(CURRENCY_IMAGE_IDS));
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < wanted.length) {
      const id = wanted[next++];
      await storeImage(id).then(() => stored.add(id), error => console.error("Crate image store failed:", error));
    }
  }));

  const items = official.items.map(item => {
    const name = itemDisplayName(item);
    const base = { name, rarity: item.rarity, probability: item.probability, token_count: 0, is_prime_parcel: false, is_extra_crate: false };
    if (current.has(name)) return { ...current.get(name), probability: item.probability };
    const asset = assets.get(name);
    if (asset) return { ...base, asset_id: asset.id, asset_key: asset.asset_key, normalized_name: asset.normalized_name, r2_key: asset.r2_key, image_url: asset.image_url };
    const imageId = findImageId(item);
    if (!imageId || !stored.has(imageId)) {
      withoutImage.push(name);
      return { ...base, image_url: "" };
    }
    return { ...base, asset_key: itemAssetKey({ ...item, imageId }), normalized_name: normalizeCrateItemName(name), r2_key: imageKey(imageId), image_url: imageUrl(imageId) };
  });
  if (withoutImage.length > 0) warnings.push(`이미지를 직접 올릴 구성품 ${withoutImage.length}개: ${withoutImage.join(", ")}`);
  if (existing) return { ...existing, items, warnings };

  const contraband = official.name.endsWith("밀수품 상자");
  const { bonusName, bonusQuantity } = official.items[0];
  const crateImage = found && stored.has(found.crateId) ? found.crateId : null;
  if (!crateImage) warnings.unshift("상자 이미지를 직접 올려 주세요.");
  if (!contraband) warnings.unshift(`화물은 티켓과 보너스 재화(${bonusName || "없음"}) 설정이 필요합니다. 새 토큰은 코드 추가 후에 지급됩니다.`);
  return {
    template: {
      id: crypto.randomUUID(),
      name: official.name,
      type: contraband ? "contraband" : "loot_crate",
      price_gcoin: contraband ? 200 : 250,
      bundle_price_gcoin: contraband ? 1800 : 2500,
      price_bp: null,
      price_bp_limit: null,
      ticket_currency_code: contraband ? "contraband_coupon" : null,
      ticket_price_single: contraband ? 10 : null,
      ticket_price_bundle: contraband ? 100 : null,
      bonus_currency_code: contraband ? "contraband_scrap" : null,
      bonus_amount_single: bonusQuantity || null,
      bonus_amount_bundle: bonusQuantity ? bonusQuantity * 10 : null,
      ...(crateImage ? { asset_key: crateImage, r2_key: imageKey(crateImage), image_url: imageUrl(crateImage) } : { image_url: "" }),
      description: `공식 확률표 기준 · ${items.length}종${bonusQuantity ? ` · 개봉당 ${bonusName} ${bonusQuantity}개` : ""}`,
      active: false,
      end_date: "",
    },
    items,
    prime_parcel_items: [],
    bonus_items: [],
    warnings,
  };
}
