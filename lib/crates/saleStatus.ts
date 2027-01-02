export type CrateSaleStatus = "ending" | "onSale" | "noEndDate" | "ended";

interface SaleFields {
  active?: boolean;
  end_date?: string | null;
}

const ENDING_SOON_MS = 7 * 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function isCrateSaleEnded(endDate: string | null | undefined, now = Date.now()) {
  return Boolean(endDate) && Date.parse(endDate!) <= now;
}

export function getCrateSaleStatus(crate: SaleFields, now = Date.now()): CrateSaleStatus {
  if (!crate.active || isCrateSaleEnded(crate.end_date, now)) return "ended";
  if (!crate.end_date) return "noEndDate";
  return Date.parse(crate.end_date) - now <= ENDING_SOON_MS ? "ending" : "onSale";
}

/** 저장된 시각을 datetime-local 입력값(한국 시간)으로 바꾼다. */
export function toKstInputValue(endDate: string | null | undefined) {
  const time = Date.parse(endDate || "");
  return Number.isNaN(time) ? "" : new Date(time + KST_OFFSET_MS).toISOString().slice(0, 16);
}

export const fromKstInputValue = (value: string) => (value ? `${value}:00+09:00` : "");

/** 상점에 노출하려면 기본 구성품 확률 합계가 100%여야 한다. */
export function getProbabilityTotal(items: { probability: number | string }[]) {
  return items.reduce((sum, item) => sum + Number(item.probability), 0);
}

export const isProbabilityComplete = (total: number) => Math.abs(total - 1) < 0.0000015;
