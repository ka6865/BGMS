import type { StatsMatchClassification, StatsMatchModeMeta } from "@/types/stats-page";

export type ArcadeMatchMode = "tdm" | "demolition" | "ibr" | "arcade";

export type MatchModePattern = readonly [keyof StatsMatchModeMeta, RegExp];

type ArcadeMatchRule = {
  mode: ArcadeMatchMode;
  patterns: readonly MatchModePattern[];
};

// 매치 카드와 서버 페이지 조회가 같은 원본 필드와 경계로 아케이드 전적을 판별한다.
export const ARCADE_MATCH_RULES: readonly ArcadeMatchRule[] = [
  { mode: "tdm", patterns: [
    ["gameMode", /tdm/i],
    ["mapName", /^\s*(pillarcompound_main|italy_tdm_main)\s*$/i],
  ] },
  { mode: "demolition", patterns: [
    ["gameMode", /^\s*mordor-fpp\s*$/i],
    ["mapName", /^\s*(paradise_m_main|hacienda_m_main)\s*$/i],
  ] },
  { mode: "ibr", patterns: [["gameMode", /^\s*ibr\s*$/i]] },
  // 훈련장은 전적이 아니므로 일반전 승률·집계에서 빼고 아케이드로 묶는다.
  { mode: "arcade", patterns: [
    ["matchType", /^\s*(event|arcade|trainingroom)\s*$/i],
    ["mapName", /^\s*range_main\s*$/i],
  ] },
];

export function classifyArcadeMatch(input: StatsMatchModeMeta): ArcadeMatchMode | undefined {
  return ARCADE_MATCH_RULES.find(({ patterns }) =>
    patterns.some(([field, pattern]) => pattern.test(input[field] ?? ""))
  )?.mode;
}

export function isArcadeBasicOnlyMode(mode: StatsMatchClassification): boolean {
  return mode === "demolition" || mode === "ibr" || mode === "arcade";
}
