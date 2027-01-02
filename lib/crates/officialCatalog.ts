import { parse } from "node-html-parser";
import { getCrateSaleStatus, isCrateSaleEnded } from "@/lib/crates/saleStatus";

export const OFFICIAL_PROBABILITY_URL = "https://pubg.com/ko/game-info/probability";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const ENDING_ALERT_MS = 36 * 60 * 60 * 1000;
const RARITIES: Record<string, string> = { "얼티밋": "ULTIMATE", "레전더리": "LEGENDARY", "에픽": "EPIC", "엘리트": "ELITE", "레어": "RARE", "스페셜": "SPECIAL", "-": "COMMON" };

export interface OfficialCrateItem {
  name: string;
  rarity: string;
  quantity: number;
  probability: number;
  bonusName: string;
  bonusQuantity: number;
}

export interface OfficialCrate {
  name: string;
  items: OfficialCrateItem[];
}

export interface StoredCrate {
  name: string;
  active: boolean;
  end_date: string | null;
  crate_item_relations: { drop_type: string; probability: number | string; crate_item_assets: { display_name: string } | null }[];
}

export const STORED_CRATE_COLUMNS = "name, active, end_date, crate_item_relations (drop_type, probability, crate_item_assets (display_name))";

export const itemAssetKey = (item: { name: string; imageId: string; quantity: number }) =>
  `pubgitems_${item.imageId}${item.name.endsWith(" 도안") ? "_imprint" : ""}_x${item.quantity}`;
export const imageKey = (id: string) => `crates/pubgitems-${id}.webp`;
export const imageUrl = (id: string) => `/api/images/crates/pubgitems-${id}.webp`;
export const itemDisplayName = (item: { name: string; quantity: number }) => (item.quantity > 1 ? `${item.name} x${item.quantity}` : item.name);

/** 공식 확률표에서 시뮬레이터가 다루는 밀수품 상자와 화물만 읽는다. */
export function parseOfficialCrates(html: string): OfficialCrate[] {
  const crates = new Map<string, OfficialCrate>();
  let heading = "";
  for (const element of parse(html).querySelectorAll("h2,h3,h4,table")) {
    if (element.tagName !== "TABLE") {
      heading = element.text.trim();
      continue;
    }
    if (!/(밀수품 상자|화물)$/.test(heading)) continue;
    const [header, ...body] = element.querySelectorAll("tr");
    // 43.2부터 "종류" 열이 추가되어 열 위치를 머리글로 찾는다.
    const columns = header?.querySelectorAll("th,td").map(cell => cell.text.trim()) ?? [];
    const [nameAt, rarityAt, quantityAt, probabilityAt] = ["아이템", "등급", "획득 수량", "확률"].map(label => {
      const index = columns.indexOf(label);
      if (index < 0 && body.length > 0) throw new Error(`Missing official column: ${heading}/${label}`);
      return index;
    });
    // 마지막 행은 합계다.
    const items = body.slice(0, -1).map(row => {
      const cells = row.querySelectorAll("td").map(cell => cell.innerHTML.split(/<hr\b[^>]*>/i).map(part => parse(part).text.trim()));
      const item = {
        name: cells[nameAt]?.[0] ?? "",
        rarity: RARITIES[cells[rarityAt]?.[0] ?? ""],
        quantity: Number(cells[quantityAt]?.[0]),
        probability: Number((parseFloat(cells[probabilityAt]?.[0] ?? "") / 100).toFixed(8)),
        bonusName: cells[nameAt]?.[1] ?? "",
        bonusQuantity: Number(cells[quantityAt]?.[1] ?? 0),
      };
      if (!item.name || !item.rarity || !(item.quantity >= 1) || !(item.probability > 0)) throw new Error(`Unreadable official row: ${heading}/${item.name}`);
      return item;
    });
    crates.set(heading, { name: heading, items });
  }
  return [...crates.values()];
}

export async function fetchOfficialCrates(): Promise<OfficialCrate[]> {
  const response = await fetch(OFFICIAL_PROBABILITY_URL, { cache: "no-store", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Official probability page: HTTP ${response.status}`);
  const crates = parseOfficialCrates(await response.text());
  // 차단 안내나 구조가 바뀐 페이지를 "모든 상자 판매 종료"로 오해하지 않는다.
  if (crates.length === 0) throw new Error("Official probability page has no crate tables");
  return crates;
}

const toPercent = (probability: number) => `${Number((probability * 100).toFixed(4))}%`;

export function compareOfficialCrates(official: OfficialCrate[], stored: StoredCrate[], now = Date.now()) {
  const officialByName = new Map(official.map(crate => [crate.name, crate]));
  const storedByName = new Map(stored.map(crate => [crate.name, crate]));
  const onSale = stored.filter(crate => getCrateSaleStatus(crate, now) !== "ended");

  const changed = onSale.flatMap(crate => {
    const source = officialByName.get(crate.name);
    if (!source) return [];
    const before = new Map(crate.crate_item_relations.filter(row => row.drop_type === "base")
      .map(row => [row.crate_item_assets?.display_name ?? "", Number(row.probability)]));
    const differences = source.items.flatMap(item => {
      const name = itemDisplayName(item);
      const previous = before.get(name);
      before.delete(name);
      if (previous === undefined) return [`${name} 추가 (${toPercent(item.probability)})`];
      return Math.abs(previous - item.probability) > 1e-6 ? [`${name} ${toPercent(previous)} → ${toPercent(item.probability)}`] : [];
    });
    differences.push(...[...before.keys()].map(name => `${name} 빠짐`));
    return differences.length > 0 ? [{ name: crate.name, differences }] : [];
  });

  return {
    added: official.filter(crate => !storedByName.has(crate.name)).map(crate => ({ name: crate.name, itemCount: crate.items.length })),
    changed,
    missing: onSale.filter(crate => !officialByName.has(crate.name)).map(crate => crate.name),
    hiddenButListed: official.filter(crate => storedByName.has(crate.name) && getCrateSaleStatus(storedByName.get(crate.name)!, now) === "ended").map(crate => crate.name),
    endingSoon: onSale.filter(crate => crate.end_date && isCrateSaleEnded(crate.end_date, now + ENDING_ALERT_MS)).map(crate => ({ name: crate.name, endDate: crate.end_date! })),
  };
}

export type OfficialCrateComparison = ReturnType<typeof compareOfficialCrates>;
