export type StatsPlatform = "steam" | "kakao";
export type StatsSectionTab = "overview" | "squad";
export type StatsMode = "ranked" | "normal";
export type StatsPartySize = "solo" | "duo" | "squad";
export type StatsMatchFilter = "all" | "normal" | "ranked" | "casual" | "tdm" | "arcade";
export type StatsMatchClassification = Exclude<StatsMatchFilter, "all"> | "demolition" | "ibr" | "unknown" | "unavailable";
export type StatsPageStatus = "idle" | "loading" | "ready" | "refreshing" | "partial" | "error";
export type StatsHistoryStatus = "idle" | "loading" | "ready" | "error";
export type StatsPartialReason =
  | "summary_batch_failed"
  | "summary_missing"
  | "detail_failed"
  | "analysis_failed"
  | "stats_stale"
  | "stats_save_failed"
  | "history_discovery_failed"
  | "stats_unavailable";
export type StatsErrorType = "not_found" | "rate_limit" | "server" | "private";
export type StatsAvailabilityStatus = "ready" | "stale" | "unavailable";

/** 서버가 저장된 시즌 전적에서 가장 최근 시즌의 모든 모드를 합친 요약. */
export interface StatsStoredSeasonSummary {
  nickname: string;
  seasonId: string;
  rounds: number;
  wins: number;
  avgDamage: number;
  killsPerRound: number;
}

export interface StatsModeAvailability {
  status: StatsAvailabilityStatus;
  updatedAt?: string;
}

export interface StatsMatchModeMeta {
  gameMode?: string;
  matchType?: string;
  mapName?: string;
}

export interface StatsBucket {
  roundsPlayed: number;
  kills: number;
  assists: number;
  deaths?: number;
  losses?: number;
  wins: number;
  avgRank?: number;
  bestTier?: { tier?: string; subTier?: string | number };
  bestRankPoint?: number;
  top10s?: number;
  top10Ratio?: number;
  damageDealt: number;
  dBNOs: number;
  timeSurvived?: number;
  avgSurvivalTime?: number;
  headshotKills?: number;
  headshotKillRatio?: number;
  roundMostKills?: number;
  currentTier?: { tier?: string; subTier?: string | number };
  currentRankPoint?: number;
}

export interface StatsSurvivalMastery {
  xp?: number;
  tier?: number;
  level: number;
  totalMatchesPlayed?: number;
}

export interface PlayerStatsResponse {
  accountId?: string;
  nickname: string;
  platform: StatsPlatform;
  seasonId: string;
  seasons: readonly { id: string; name: string }[];
  stats: {
    ranked?: Partial<Record<StatsPartySize, StatsBucket | null>> | null;
    normal?: Partial<Record<StatsPartySize, StatsBucket | null>> | null;
  };
  recentMatches: readonly string[];
  collectionMatchIds?: readonly string[];
  matchModes?: Record<string, string>;
  clan?: { id: string; name: string; tag: string; level: number; memberCount: number } | null;
  survivalMastery?: StatsSurvivalMastery | null;
  weaponMastery?: readonly unknown[];
  banType?: string | null;
  banStatus?: import("@/lib/pubg/banStatus").BanStatus;
  banCheckedAt?: string | null;
  updatedAt?: string | null;
  syncStatus?: "cached" | "saved" | "partial" | "save_failed";
  historyDiscoveryStatus?: "queued" | "failed" | "unknown";
  statsAvailability?: Partial<Record<StatsMode, StatsModeAvailability>>;
  seasonStatsCached?: boolean;
  retryAfterSeconds?: number;
}

export type StatsOverviewMetrics =
  | { kind: "empty"; label: "기록 없음"; availability?: StatsModeAvailability }
  | {
      kind: "unavailable";
      label: "조회 불가";
      message: string;
      availability: StatsModeAvailability;
    }
  | {
      kind: "ready";
      roundsPlayed: number;
      kda: string;
      averageDamage: string;
      top10Rate: string;
      kills: number;
      assists: number;
      dbnos: number;
      averageRank: string;
      preferredMode: StatsPartySize;
      availability?: StatsModeAvailability;
    };

export type StatsSeasonSummaryMetrics =
  | {
      kind: "empty";
      seasonId: string;
      seasonName: string;
      mode: StatsMode;
      partySize: StatsPartySize;
      label: "기록 없음" | "아직 갱신하지 않은 시즌";
      availability?: StatsModeAvailability;
    }
  | {
      kind: "unavailable";
      seasonId: string;
      seasonName: string;
      mode: StatsMode;
      partySize: StatsPartySize;
      label: "조회 불가";
      message: string;
      availability: StatsModeAvailability;
    }
  | {
      kind: "ready";
      seasonId: string;
      seasonName: string;
      mode: StatsMode;
      partySize: StatsPartySize;
      tier?: string;
      subTier?: string | number;
      rankPoint?: number;
      bestTier?: string;
      bestSubTier?: string | number;
      bestRankPoint?: number;
      roundsPlayed: number;
      wins: number;
      winRate: string;
      top10s: number;
      top10Rate: string;
      kda: string;
      averageDamage: string;
      averageSurvival: string;
      headshotRate: string;
      kills: number;
      assists: number;
      dbnos: number;
      averageRank: string;
      availability?: StatsModeAvailability;
    };
