// 경기 배지 정리. 화면·AI 칭호·프롬프트·최근 요약 집계가 같은 배지를 보게 한다.
// 예전 '생존왕' 배지(id survivor)는 자기장 피해 100 HP 초과만 보고 붙었다. 순위·생존 여부를 보지 않아
// 최근 30일 배지의 89%가 사망한 경기였고 자기장으로 죽은 경기에도 "버티며 생존"이 붙었다(2026-12-06 운영 점검).
// 저장된 분석 결과를 다시 만들지 않고 읽을 때 사실 배지로 바꾼다.

export const ZONE_DAMAGE_BADGE = { id: "zone_damage", name: "자기장 피해 100+", desc: "자기장에서 100 HP 이상의 피해를 받음" } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** 예전 생존왕 배지를 자기장 피해 사실 배지로 바꾼다. 배열이 아니면 그대로 둔다. */
export function normalizeMatchBadges<T>(badges: T): T {
  if (!Array.isArray(badges)) return badges;
  return badges.map((badge) => isRecord(badge) && badge.id === "survivor" ? { ...ZONE_DAMAGE_BADGE } : badge) as T;
}

/** 칭찬이 아닌 사실 배지. 칭호·칭호 근거 문장으로 쓰지 않는다. */
export function isFactBadge(badge: unknown): boolean {
  return isRecord(badge) && (badge.id === ZONE_DAMAGE_BADGE.id || badge.id === "survivor");
}
