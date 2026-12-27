import { playerHistory } from "@/lib/pubg/playerHistory.server";
import { isRecentlyNotFound, rememberNotFound, forgetNotFound } from "@/lib/pubg/matchNotFoundCache";
import { buildCalculationPendingMatch } from "@/lib/pubg-analysis/calculationAvailability";
import { countBotParticipants, humanDamageRankPct } from "@/lib/pubg-analysis/botShare";
import { containsTelemetryAccountEvidence as containsRecoveryAccountIdentityEvidence, parseOrdinaryTelemetryUrl, relationshipBoundTelemetryAsset } from "@/lib/pubg-analysis/telemetrySource";
import { readSharedTelemetrySource, writeSharedTelemetrySource, type SharedTelemetrySource } from "@/lib/pubg-analysis/sharedTelemetrySource";
import { buildLandingStats, type LandingEvent } from "@/lib/hotdrop/landingStats";
import { createHash, timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { revalidateTag, unstable_cache } from "next/cache"; // [ISR V1.0] Next.js 16 캐싱 API
import { AnalysisEngine } from "@/lib/pubg-analysis/AnalysisEngine";
import { MAP_IDS, MAP_NAMES, POPULATION_EVIDENCE_VERSION, RESULT_VERSION, TELEMETRY_VERSION } from "@/lib/pubg-analysis/constants";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { normalizeMatchId } from "@/lib/pubg-analysis/recentMatchSelection";
import { filterTelemetryEvents } from "@/lib/pubg-analysis/telemetryContract";
import { adaptObservedBenchmark } from "@/lib/pubg-analysis/benchmarkAdapter";
import {
  BENCHMARK_FILTER_VERSION,
  fetchTierBenchmarkStats,
  isCanonicalBenchmarkTier,
} from "@/lib/pubg-analysis/benchmarkLookup";
import {
  buildProcessedTelemetryUpsert,
  getValidFullResultForMatch,
  hasSupportedCalculation,
  sanitizeCalculationBenchmark,
  normalizePlatform,
} from "@/lib/pubg-analysis/cacheIdentity";
import {
  downloadFromR2,
  getPresignedUrlFromR2,
  isR2Configured,
  uploadToR2,
  uploadRecoveryObjectToR2,
} from "@/lib/pubg-analysis/r2Service";
import {
  claimOrWaitForTelemetryMapCache,
  claimTelemetryMapCacheRow,
  releaseTelemetryMapCacheRow,
  writeTelemetryMapCache,
  type TelemetryMapCacheRegistryRow,
} from "@/lib/pubg-analysis/telemetryMapCache";
import {
  claimTelemetryMapCacheReservation,
  claimTelemetryMapCacheRecoveryReservation,
  finalizeTelemetryMapCacheLifecycle,
  finalizeRecoveryAtomically,
  releaseTelemetryMapCacheReservation,
  releaseTelemetryMapCacheRecoveryReservation,
  TelemetryRegistryError,
} from "@/lib/pubg-analysis/telemetryRegistry.server";
import {
  createTelemetryIdentity,
  hasMatchingUpstreamMatchId,
  isCanonicalMatchId,
} from "@/lib/pubg-analysis/telemetryIdentity";
import {
  buildTelemetryCacheKey,
  buildTelemetryAnalyzeCacheKey,
  buildTelemetryPublicIdentity,
  parseTelemetryAnalyzeCacheEnvelope,
  pseudonymizeTelemetryAccountIds,
  pseudonymizeTelemetryTeammates,
} from "@/lib/pubg-analysis/telemetryCacheKey.server";
import { createTelemetryPayload } from "@/lib/pubg-analysis/telemetryPayload";
import { trackPubgRateLimit } from "@/lib/pubg-analysis/pubgApiTracker";
import {
  buildBenchmarkRow,
  persistMatchAnalysis,
  type AnalysisSource,
  type PubgPlatform,
  type RecoveryBenchmarkGuard,
  type RecoveryBenchmarkSnapshot,
} from "@/lib/pubg-analysis/persistMatchAnalysis";
import type {
  RecoveryBenchmarkGuard as RegistryRecoveryBenchmarkGuard,
} from "@/lib/pubg-analysis/telemetryRegistry.server";
import {
  reportPubgApiError,
  type PubgApiErrorContext,
} from "@/lib/pubg/apiHelper";
import {
  classifyClientKind,
  classifyPubgMatchError,
  createPubgIdentifierFingerprint,
  type PubgAnalysisStep,
  type PubgErrorStage,
} from "@/lib/pubg/apiErrorContext";
import {
  isDatabaseCircuitOpen,
  isDatabaseUnavailableError,
  noteDatabaseAvailable,
  noteDatabaseUnavailable,
} from "@/lib/pubg/databaseCircuitBreaker";
import { evaluateMatchEligibility } from "@/lib/pubg-analysis/matchEligibility";
import { blockPrivatePlayer } from "@/lib/pubg/privatePlayerGuard";
import { persistRetainedPerformance } from "@/lib/pubg/retainedPerformance";
import { canonicalMatchPlayedAt, expiredMatchDetailResponse, isMatchDetailExpired, lookupMatchPlayedAt, resolveTrustedMatchPlayedAt } from "@/lib/pubg-analysis/matchRetention.server";

// [ISR V1.0] force-dynamic 유지: PUBG API 호출, R2 업로드, DB Upsert 등 부수효과 보호
// unstable_cache는 DB 읽기(캐시 조회) 전용 프록시로만 사용
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 45;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

let hotdropSeasonCache: { season: string; expiresAt: number } | undefined;

async function readHotdropSeason(): Promise<string | null> {
  if (hotdropSeasonCache && hotdropSeasonCache.expiresAt > Date.now()) return hotdropSeasonCache.season;
  const { data, error } = await supabase.from("hotdrop_current_season")
    .select("season")
    .order("observed_at", { ascending: false })
    .limit(1)
    .retry(false)
    .abortSignal(AbortSignal.timeout(5_000))
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  hotdropSeasonCache = { season: data.season, expiresAt: Date.now() + 5 * 60_000 };
  return data.season;
}

async function safeJsonParse(res: Response): Promise<any> {
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("json")) {
    throw new Error(`PUBG API 응답이 JSON 형식이 아닙니다 (Content-Type: ${contentType}, Status: ${res.status}). API 호출 한도 초과 또는 일시적인 장애일 수 있습니다.`);
  }
  try {
    return await res.json();
  } catch (err: any) {
    throw new Error(`JSON 파싱 실패: ${err.message}`);
  }
}

/**
 * [ISR V1.0] Supabase DB 조회를 Next.js 16 unstable_cache로 래핑
 * - Cache Hit 시: DB 커넥션 0건, 메모리/Edge 캐시에서 즉시 반환
 * - Cache Miss 시: DB 1회 조회 후 결과를 캐시에 자동 적재
 * - revalidateTag('match-analysis') 호출 시: 모든 캐시 엔트리 즉각 만료
 */
const getCachedMatchTelemetry = unstable_cache(
  async (matchId: string, lowerNickname: string, platform: string) => {
    const { data: cachedResult, error } = await supabase
      .from("processed_match_telemetry")
      .select("match_id, player_id, platform, data")
      .eq("match_id", matchId)
      .eq("platform", normalizePlatform(platform))
      .eq("player_id", lowerNickname)
      .retry(false)
      .abortSignal(AbortSignal.timeout(5_000))
      .maybeSingle();

    if (error) {
      throw error;
    }
    return cachedResult || null;
  },
  ["match-telemetry"], // 캐시 네임스페이스 키
  {
    tags: ["match-analysis"], // revalidateTag('match-analysis')로 무효화
    revalidate: 604800 // 7일간 캐시 보존 (배포 시 revalidateTag로 즉시 소각)
  }
);

/**
 * Recovery is a privileged race-sensitive protocol.  Its initial
 * unstable_cache read is only a cheap gate; immediately before recovery
 * telemetry/R2 work we must re-read the canonical processed row from Supabase
 * so a cached v72 claim cannot survive a concurrent v73 update.
 */
async function readFreshRecoveryTelemetry(
  matchId: string,
  lowerNickname: string,
  platform: PubgPlatform,
): Promise<any | null> {
  const { data, error } = await supabase
    .from("processed_match_telemetry")
    .select("match_id, player_id, platform, data")
    .eq("match_id", matchId)
    .eq("platform", normalizePlatform(platform))
    .eq("player_id", lowerNickname)
    .retry(false)
    .abortSignal(AbortSignal.timeout(5_000))
    .maybeSingle();
  if (error) throw error;
  noteDatabaseAvailable();
  return data || null;
}

const RECOVERY_GLOBAL_BENCHMARK_COLUMNS = [
  "id",
  "match_id",
  "player_id",
  "platform",
  "game_mode",
  "match_type",
  "tier",
  "filter_version",
  "population_evidence_version",
  "calculation_version",
  "damage",
  "kills",
  "win_place",
  "map_name",
  "counter_latency_ms",
  "initiative_rate",
  "revive_rate",
  "is_crossfire",
  "utility_count",
  "smoke_count",
  "frag_count",
  "pressure_index",
  "enemy_death_distance",
  "survival_time",
  "isolation_index",
  "min_dist",
  "height_diff",
  "smoke_rate",
  "trade_rate",
  "solo_kill_rate",
  "reversal_rate",
  "duel_win_rate",
  "trade_latency_ms",
  "lethal_throw_count",
  "score",
  "combat_score",
  "tactical_score",
  "survival_score",
  "supp_count",
  "team_wipes",
  "death_phase",
  "source",
].join(",");

const RECOVERY_GLOBAL_BENCHMARK_SNAPSHOT_COLUMNS = [
  "damage",
  "kills",
  "win_place",
  "game_mode",
  "map_name",
  "counter_latency_ms",
  "initiative_rate",
  "revive_rate",
  "is_crossfire",
  "utility_count",
  "smoke_count",
  "frag_count",
  "pressure_index",
  "enemy_death_distance",
  "survival_time",
  "isolation_index",
  "min_dist",
  "height_diff",
  "smoke_rate",
  "trade_rate",
  "solo_kill_rate",
  "reversal_rate",
  "duel_win_rate",
  "trade_latency_ms",
  "lethal_throw_count",
  "tier",
  "score",
  "combat_score",
  "tactical_score",
  "survival_score",
  "supp_count",
  "team_wipes",
  "match_type",
  "death_phase",
  "filter_version",
  "population_evidence_version",
  "source",
] as const;

type RecoveryBenchmarkBucket = Pick<RecoveryBenchmarkGuard, "gameMode" | "matchType" | "tier">;

function recoveryGlobalMarkerError(): BenchmarkRecoveryError {
  return new BenchmarkRecoveryError(
    "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
    409,
    "benchmark recovery global benchmark marker changed",
  );
}

function recoveryGlobalReadError(): BenchmarkRecoveryError {
  return new BenchmarkRecoveryError(
    "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_UNAVAILABLE",
    503,
    "benchmark recovery global benchmark read failed",
  );
}

function recoveryGlobalBenchmarkBucket(
  matchAttr: unknown,
  fullResult: Record<string, unknown>,
): RecoveryBenchmarkBucket | null {
  const eligibilityInput = {
    ...(isRecord(matchAttr) ? matchAttr : {}),
    ...fullResult,
  };
  const eligibility = evaluateMatchEligibility(eligibilityInput, "benchmark");
  const benchmark = isRecord(fullResult.benchmark) ? fullResult.benchmark : null;
  const matchInfo = isRecord(fullResult.matchInfo) ? fullResult.matchInfo : null;
  const rawTier = benchmark?.tier ?? matchInfo?.tier;
  const tier = typeof rawTier === "string" ? rawTier.trim().toUpperCase() : null;
  if (!eligibility.eligible
    || !eligibility.mode
    || !eligibility.matchType
    || !tier
    || !isCanonicalBenchmarkTier(tier)) {
    return null;
  }
  return {
    gameMode: eligibility.mode,
    matchType: eligibility.matchType,
    tier,
  };
}

function recoveryGlobalMarker(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

/**
 * Legacy v72 benchmark rows predate the calculation marker column.  An
 * omitted field and an explicit SQL NULL both mean "unknown legacy arithmetic"
 * for the local recovery preflight; any concrete or malformed value fails
 * closed before telemetry/R2 work.
 */
function recoveryCalculationMarker(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return recoveryGlobalMarker(value);
}

function sameRecoveryBenchmarkGuard(
  left: RecoveryBenchmarkGuard,
  right: RecoveryBenchmarkGuard,
): boolean {
  return left.id === right.id
    && left.matchId === right.matchId
    && left.playerId === right.playerId
    && left.platform === right.platform
    && left.gameMode === right.gameMode
    && left.matchType === right.matchType
    && left.tier === right.tier
    && left.filterVersion === right.filterVersion
    && left.populationEvidenceVersion === right.populationEvidenceVersion
    && (left.calculationVersion ?? null) === (right.calculationVersion ?? null)
    && JSON.stringify(left.snapshot ?? null) === JSON.stringify(right.snapshot ?? null);
}

function isNullableRecoveryNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isNullableRecoveryString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableRecoveryBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === "boolean";
}

function recoveryBenchmarkSnapshot(row: Record<string, unknown>): RecoveryBenchmarkSnapshot | null {
  // Supabase must return every selected column. Treat an omitted field as an
  // unavailable guard instead of silently converting it to null, because a
  // missing field would make the database CAS weaker than the read snapshot.
  if (RECOVERY_GLOBAL_BENCHMARK_SNAPSHOT_COLUMNS.some((column) => (
    !Object.prototype.hasOwnProperty.call(row, column)
  ))) return null;
  // Validate the row shape before constructing the typed snapshot. Invalid
  // values fail closed; coercing them to null would weaken the CAS guard.
  if (
    !isNullableRecoveryNumber(row.damage)
    || !isNullableRecoveryNumber(row.kills)
    || !isNullableRecoveryNumber(row.win_place)
    || !isNullableRecoveryString(row.game_mode)
    || !isNullableRecoveryString(row.map_name)
    || !isNullableRecoveryNumber(row.counter_latency_ms)
    || !isNullableRecoveryNumber(row.initiative_rate)
    || !isNullableRecoveryNumber(row.revive_rate)
    || !isNullableRecoveryBoolean(row.is_crossfire)
    || !isNullableRecoveryNumber(row.utility_count)
    || !isNullableRecoveryNumber(row.smoke_count)
    || !isNullableRecoveryNumber(row.frag_count)
    || !isNullableRecoveryNumber(row.pressure_index)
    || !isNullableRecoveryNumber(row.enemy_death_distance)
    || !isNullableRecoveryNumber(row.survival_time)
    || !isNullableRecoveryNumber(row.isolation_index)
    || !isNullableRecoveryNumber(row.min_dist)
    || !isNullableRecoveryNumber(row.height_diff)
    || !isNullableRecoveryNumber(row.smoke_rate)
    || !isNullableRecoveryNumber(row.trade_rate)
    || !isNullableRecoveryNumber(row.solo_kill_rate)
    || !isNullableRecoveryNumber(row.reversal_rate)
    || !isNullableRecoveryNumber(row.duel_win_rate)
    || !isNullableRecoveryNumber(row.trade_latency_ms)
    || !isNullableRecoveryNumber(row.lethal_throw_count)
    || !isNullableRecoveryString(row.tier)
    || !isNullableRecoveryNumber(row.score)
    || !isNullableRecoveryNumber(row.combat_score)
    || !isNullableRecoveryNumber(row.tactical_score)
    || !isNullableRecoveryNumber(row.survival_score)
    || !isNullableRecoveryNumber(row.supp_count)
    || !isNullableRecoveryNumber(row.team_wipes)
    || !isNullableRecoveryString(row.match_type)
    || !isNullableRecoveryNumber(row.death_phase)
    || !isNullableRecoveryNumber(row.filter_version)
    || !isNullableRecoveryNumber(row.population_evidence_version)
    || !isNullableRecoveryString(row.source)
  ) return null;

  return {
    damage: row.damage,
    kills: row.kills,
    win_place: row.win_place,
    game_mode: row.game_mode,
    map_name: row.map_name,
    counter_latency_ms: row.counter_latency_ms,
    initiative_rate: row.initiative_rate,
    revive_rate: row.revive_rate,
    is_crossfire: row.is_crossfire,
    utility_count: row.utility_count,
    smoke_count: row.smoke_count,
    frag_count: row.frag_count,
    pressure_index: row.pressure_index,
    enemy_death_distance: row.enemy_death_distance,
    survival_time: row.survival_time,
    isolation_index: row.isolation_index,
    min_dist: row.min_dist,
    height_diff: row.height_diff,
    smoke_rate: row.smoke_rate,
    trade_rate: row.trade_rate,
    solo_kill_rate: row.solo_kill_rate,
    reversal_rate: row.reversal_rate,
    duel_win_rate: row.duel_win_rate,
    trade_latency_ms: row.trade_latency_ms,
    lethal_throw_count: row.lethal_throw_count,
    tier: row.tier,
    score: row.score,
    combat_score: row.combat_score,
    tactical_score: row.tactical_score,
    survival_score: row.survival_score,
    supp_count: row.supp_count,
    team_wipes: row.team_wipes,
    match_type: row.match_type,
    death_phase: row.death_phase,
    filter_version: row.filter_version,
    population_evidence_version: row.population_evidence_version,
    source: row.source,
  };
}

/**
 * Bind recovery to the exact legacy benchmark row before reserving the
 * telemetry cache.  The marker values are returned for persistence's atomic
 * compare-and-swap; a read alone is intentionally not authorization.
 */
async function readFreshRecoveryBenchmarkGuard(
  matchId: string,
  lowerNickname: string,
  platform: PubgPlatform,
  matchAttr: unknown,
  fullResult: Record<string, unknown>,
): Promise<RecoveryBenchmarkGuard> {
  const { data, error } = await supabase
    .from("global_benchmarks")
    .select(RECOVERY_GLOBAL_BENCHMARK_COLUMNS)
    .eq("match_id", matchId)
    .eq("platform", normalizePlatform(platform))
    .eq("player_id", lowerNickname)
    .retry(false)
    .abortSignal(AbortSignal.timeout(5_000))
    .maybeSingle();
  if (error) throw recoveryGlobalReadError();
  noteDatabaseAvailable();

  const row = isRecord(data) ? data : null;
  const hasValidRowId = row !== null && (typeof row.id === "number"
    ? Number.isSafeInteger(row.id)
    : typeof row.id === "string" && /^\d+$/.test(row.id));
  if (!row
    || !hasValidRowId
    || normalizeMatchId(row.match_id) !== matchId
    || typeof row.player_id !== "string"
    || normalizeName(row.player_id) !== lowerNickname
    || typeof row.platform !== "string"
    || normalizePlatform(row.platform) !== platform) {
    throw recoveryGlobalMarkerError();
  }

  const bucket = recoveryGlobalBenchmarkBucket(matchAttr, fullResult);
  if (!bucket
    || row.game_mode !== bucket.gameMode
    || row.match_type !== bucket.matchType
    || row.tier !== bucket.tier) {
    throw recoveryGlobalMarkerError();
  }

  const filterVersion = recoveryGlobalMarker(row.filter_version);
  const populationEvidenceVersion = recoveryGlobalMarker(row.population_evidence_version);
  const calculationVersion = recoveryCalculationMarker(row.calculation_version);
  // Recovery may only upgrade the known legacy population.  A current marker
  // or any unknown/future non-null marker is never overwritten.
  if (filterVersion === undefined
    || populationEvidenceVersion === undefined
    || populationEvidenceVersion !== null
    || (filterVersion !== null && filterVersion > BENCHMARK_FILTER_VERSION)
    || calculationVersion !== null) {
    throw recoveryGlobalMarkerError();
  }

  const snapshot = recoveryBenchmarkSnapshot(row);
  if (!snapshot) throw recoveryGlobalMarkerError();

  return {
    id: row.id as number | string,
    matchId,
    playerId: lowerNickname,
    platform,
    gameMode: bucket.gameMode,
    matchType: bucket.matchType,
    tier: bucket.tier,
    filterVersion,
    populationEvidenceVersion,
    calculationVersion,
    snapshot,
  };
}

function matchNotFoundResponse() {
  return NextResponse.json(
    {
      error: "PUBG에서 해당 매치 데이터를 더 이상 제공하지 않습니다. 저장된 기본 전적은 계속 확인할 수 있습니다.",
      errorCode: "PUBG_MATCH_NOT_FOUND",
      retryable: false,
    },
    { status: 404, headers: { "Cache-Control": "private, max-age=21600" } },
  );
}

function getConfiguredToken(name: "PUBG_SCRAPER_INTERNAL_TOKEN" | "ADMIN_REVALIDATE_TOKEN") {
  const token = process.env[name];
  return token && token.trim().length > 0 ? token : null;
}

function matchesToken(providedToken: string | null, expectedToken: string): boolean {
  if (!providedToken) return false;

  const providedDigest = createHash("sha256").update(providedToken).digest();
  const expectedDigest = createHash("sha256").update(expectedToken).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

const BENCHMARK_RECOVERY_SYNC_STALE_ENV = "BENCHMARK_RECOVERY_SYNC_STALE";
const BENCHMARK_RECOVERY_TOKEN_ENV = "BENCHMARK_RECOVERY_TOKEN";
const BENCHMARK_RECOVERY_TOKEN_HEADER = "x-benchmark-recovery-token";

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

/**
 * The stale synchronous recovery path is a deliberately narrow local-only
 * escape hatch.  It is disabled unless both the feature flag and the exact
 * server-side token/header contract are present, so ordinary and deployed
 * requests retain the existing background/409 behavior.
 */
function allowsSynchronousStaleRecovery(request: NextRequest): boolean {
  if (process.env[BENCHMARK_RECOVERY_SYNC_STALE_ENV] !== "true") return false;
  if (!isLoopbackHostname(request.nextUrl.hostname)) return false;
  const expectedToken = process.env[BENCHMARK_RECOVERY_TOKEN_ENV]?.trim();
  if (!expectedToken) return false;
  return matchesToken(request.headers.get(BENCHMARK_RECOVERY_TOKEN_HEADER), expectedToken);
}

function unauthorizedBenchmarkRecoveryResponse() {
  return NextResponse.json({
    error: "Forbidden",
    errorCode: "BENCHMARK_RECOVERY_UNAUTHORIZED",
    retryable: false,
  }, { status: 403 });
}

function benchmarkRecoveryContractResponse() {
  return NextResponse.json({
    error: "benchmark recovery requires an immediately previous v72 result",
    errorCode: "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
    retryable: false,
  }, { status: 409 });
}

class BenchmarkRecoveryError extends Error {
  constructor(
    readonly errorCode: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BenchmarkRecoveryError";
  }
}

const MATCH_TELEMETRY_UNAVAILABLE_MESSAGE =
  "선택한 매치의 공식 텔레메트리를 사용할 수 없어 상세 분석을 제공할 수 없습니다. 저장된 기본 전적은 계속 확인할 수 있습니다.";

/**
 * A match summary can still be shown when PUBG does not expose a usable
 * canonical telemetry payload.  Keep this separate from upstream 404s so the
 * client can render the detail panel as unavailable without treating the
 * saved basic history as lost.
 */
class MatchDetailExpiredError extends Error {
  constructor(readonly playedAt: unknown) {
    super("PUBG_MATCH_DETAIL_EXPIRED");
    this.name = "MatchDetailExpiredError";
  }
}

class MatchTelemetryUnavailableError extends Error {
  readonly errorCode = "PUBG_MATCH_TELEMETRY_UNAVAILABLE";
  readonly status = 404;

  constructor() {
    super(MATCH_TELEMETRY_UNAVAILABLE_MESSAGE);
    this.name = "MatchTelemetryUnavailableError";
  }
}

function matchTelemetryUnavailableResponse(): NextResponse {
  return NextResponse.json({
    error: MATCH_TELEMETRY_UNAVAILABLE_MESSAGE,
    errorCode: "PUBG_MATCH_TELEMETRY_UNAVAILABLE",
    retryable: false,
  }, { status: 404 });
}

const BENCHMARK_RECOVERY_TELEMETRY_HOST = "telemetry-cdn.pubg.com";

function recoveryTelemetryError(message = "benchmark recovery telemetry URL is invalid"): BenchmarkRecoveryError {
  return new BenchmarkRecoveryError("BENCHMARK_RECOVERY_TELEMETRY_INVALID", 412, message);
}

function parseRecoveryTelemetryUrl(value: unknown, expectedAssetId: string, expectedPlatform: PubgPlatform): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_TELEMETRY_REQUIRED",
      412,
      "benchmark recovery requires a telemetry asset",
    );
  }

  const raw = value.trim();
  // Inspect the original authority/path before WHATWG URL normalization so an
  // explicitly supplied default port or encoded path cannot be laundered into
  // an apparently safe URL.
  if (!/^https:\/\//i.test(raw) || raw.includes("\\")) throw recoveryTelemetryError();
  const authorityAndPath = raw.slice("https://".length);
  const authority = authorityAndPath.split(/[/?#]/, 1)[0] || "";
  const rawPath = authorityAndPath.slice(authority.length).split(/[?#]/, 1)[0] || "";
  if (!authority || authority.includes("@") || authority.includes(":")) throw recoveryTelemetryError();
  if (authorityAndPath.includes("?") || authorityAndPath.includes("#")) throw recoveryTelemetryError();
  if (!rawPath.startsWith("/") || rawPath.endsWith("/") || rawPath.includes("//")) {
    throw recoveryTelemetryError();
  }
  if (rawPath.includes("%")) throw recoveryTelemetryError();
  const rawPathSegments = rawPath.slice(1).split("/");
  if (rawPathSegments.some((segment) => segment === "." || segment === ".." || !segment)) {
    throw recoveryTelemetryError();
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw recoveryTelemetryError();
  }

  const pathSegments = parsed.pathname.split("/").filter(Boolean);
  const hasCanonicalFilename = (filename: string | undefined): boolean => (
    filename === `${expectedAssetId}-telemetry.json`
  );
  const isHour = (segment: string | undefined): boolean => /^(?:[01]\d|2[0-3])$/.test(segment || "");
  const isMinute = (segment: string | undefined): boolean => /^(?:[0-5]\d)$/.test(segment || "");
  const hasCurrentTelemetryShape = pathSegments.length === 8
    && pathSegments[0] === "bluehole-pubg"
    && pathSegments[1] === expectedPlatform
    && /^\d{4}$/.test(pathSegments[2] || "")
    && /^\d{2}$/.test(pathSegments[3] || "")
    && /^\d{2}$/.test(pathSegments[4] || "")
    && isHour(pathSegments[5])
    && isMinute(pathSegments[6])
    && hasCanonicalFilename(pathSegments[7]);
  const hasLegacyTelemetryShape = pathSegments.length === 7
    && pathSegments[0] === expectedPlatform
    && /^\d{4}$/.test(pathSegments[1] || "")
    && /^\d{2}$/.test(pathSegments[2] || "")
    && /^\d{2}$/.test(pathSegments[3] || "")
    && isHour(pathSegments[4])
    && isMinute(pathSegments[5])
    && hasCanonicalFilename(pathSegments[6]);
  const hasTelemetryShape = hasCurrentTelemetryShape || hasLegacyTelemetryShape;
  if (parsed.protocol !== "https:"
    || parsed.hostname.toLowerCase() !== BENCHMARK_RECOVERY_TELEMETRY_HOST
    || parsed.username
    || parsed.password
    || parsed.port
    || parsed.search
    || parsed.hash
    || !hasTelemetryShape) {
    throw recoveryTelemetryError();
  }

  return parsed.href;
}

/**
 * Ordinary PUBG assets have appeared in more than one documented path shape
 * (including legacy region/time segments).  Keep their network boundary
 * strict without borrowing recovery's date/platform path grammar: HTTPS,
 * PUBG's telemetry CDN, and the relationship-bound asset-id filename are the
 * invariants that identify the requested object.
 */

function assertRecoveryTelemetryResponseUrl(response: Response, requestedUrl: string): void {
  let finalUrl: string;
  try {
    finalUrl = response.url;
  } catch {
    throw recoveryTelemetryError();
  }
  // Compare the transport's raw final URL, not only WHATWG-normalized href:
  // normalization would erase an explicit :443, dot-segment, or other
  // authority/path ambiguity that must remain fail-closed at this boundary.
  if (!finalUrl || finalUrl !== requestedUrl) {
    throw recoveryTelemetryError();
  }
}

/**
 * Resolve exactly the asset named by the match resource relationship.  PUBG's
 * `included` array is an unordered side-load and can contain unrelated
 * assets; selecting its first asset silently crosses match boundaries.
 */

function recoveryMatchDefinitionIds(
  rawTelemetry: unknown,
  expectedMatchId: string,
  expectedPlatform: PubgPlatform,
): Array<string | null> {
  if (!Array.isArray(rawTelemetry)) return [];
  const normalizedExpectedMatchId = normalizeMatchId(expectedMatchId);
  if (!normalizedExpectedMatchId) return [];
  const expectedSuffix = `.${normalizedExpectedMatchId}`;
  return rawTelemetry.flatMap((event) => {
    if (!isRecord(event) || event._T !== "LogMatchDefinition") return [];
    const value = event.MatchId ?? event.matchId ?? event.match_id;
    if (typeof value !== "string" || !value.trim()) return [null];
    const trimmed = value.trim();
    if (!trimmed.endsWith(expectedSuffix)) return [null];
    const prefix = trimmed.slice(0, -expectedSuffix.length);
    const match = /^match\.bro\.(?:official|competitive)\.pc-2018-\d{2}\.(steam|kakao)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.\d{4}\.\d{2}\.\d{2}\.\d{2}$/i.exec(prefix);
    if (!match || match[1].toLowerCase() !== expectedPlatform) return [null];
    return [normalizedExpectedMatchId];
  });
}

function benchmarkRecoveryFailureResponse(error: BenchmarkRecoveryError): NextResponse {
  return NextResponse.json({
    error: error.message,
    errorCode: error.errorCode,
    retryable: false,
  }, { status: error.status });
}

function recoveryCompensationError(error: unknown): BenchmarkRecoveryError {
  if (error instanceof TelemetryRegistryError
    && error.code === "RECOVERY_FINALIZE_RECONCILIATION_FAILED") {
    return new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_RECONCILIATION_FAILED",
      503,
      "benchmark recovery finalization state could not be confirmed",
    );
  }
  return new BenchmarkRecoveryError(
    "BENCHMARK_RECOVERY_COMPENSATION_FAILED",
    503,
    "benchmark recovery compensation failed",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsRecoveryIdentityEvidence(
  value: unknown,
  accountId: string,
  nickname: string,
): boolean {
  if (Array.isArray(value)) return value.some((item) => containsRecoveryIdentityEvidence(item, accountId, nickname));
  if (!isRecord(value)) return false;

  for (const [key, nested] of Object.entries(value)) {
    if (key === "accountId" || key === "playerId") {
      if (typeof nested === "string" && nested === accountId) return true;
    }
    if (key === "name" || key === "characterName") {
      if (typeof nested === "string" && normalizeName(nested) === normalizeName(nickname)) return true;
    }
    if (containsRecoveryIdentityEvidence(nested, accountId, nickname)) return true;
  }
  return false;
}


type TelemetryValidationMode = "ordinary" | "recovery";

function telemetryRequiredError(mode: TelemetryValidationMode): Error {
  return mode === "recovery"
    ? new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_TELEMETRY_REQUIRED",
      412,
      "benchmark recovery requires a telemetry asset",
    )
    : new MatchTelemetryUnavailableError();
}

function telemetryUnavailableError(mode: TelemetryValidationMode): Error {
  return mode === "recovery"
    ? new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_TELEMETRY_UNAVAILABLE",
      412,
      "benchmark recovery telemetry is unavailable",
    )
    : new MatchTelemetryUnavailableError();
}

function telemetryInvalidError(mode: TelemetryValidationMode, message?: string): Error {
  return mode === "recovery"
    ? new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_TELEMETRY_INVALID",
      412,
      message || "benchmark recovery telemetry is invalid",
    )
    : new MatchTelemetryUnavailableError();
}

/**
 * Load and validate one relationship-bound telemetry asset for both ordinary
 * detail analysis and strict recovery.  The recovery path keeps its existing
 * error vocabulary; ordinary detail maps the same validation failures to a
 * stable unavailable response so no derived result can be fabricated.
 */
async function loadAndValidateTelemetry(
  telemetryAsset: unknown,
  accountId: string,
  nickname: string,
  matchId: string,
  platform: PubgPlatform,
  assetId: string,
  mode: TelemetryValidationMode,
) {
  if (!isRecord(telemetryAsset)
    || !isRecord(telemetryAsset.attributes)
    || typeof accountId !== "string"
    || accountId.trim().length === 0) {
    throw telemetryRequiredError(mode);
  }

  let telemetryUrl: string;
  try {
    telemetryUrl = mode === "recovery"
      ? parseRecoveryTelemetryUrl(telemetryAsset.attributes.URL, assetId, platform)
      : parseOrdinaryTelemetryUrl(telemetryAsset.attributes.URL, assetId);
  } catch (error) {
    if (mode === "recovery" && error instanceof BenchmarkRecoveryError) throw error;
    throw telemetryInvalidError(mode);
  }

  let response: Response;
  try {
    response = await fetch(telemetryUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw telemetryUnavailableError(mode);
  }
  try {
    // Validate the raw final URL in addition to the requested URL.  WHATWG URL
    // normalization can hide an explicit port, redirect, or path ambiguity.
    assertRecoveryTelemetryResponseUrl(response, telemetryUrl);
  } catch (error) {
    if (mode === "recovery" && error instanceof BenchmarkRecoveryError) throw error;
    throw telemetryInvalidError(mode);
  }
  if (!response.ok) {
    throw telemetryUnavailableError(mode);
  }

  let rawTelemetry: unknown;
  try {
    rawTelemetry = await safeJsonParse(response);
  } catch {
    throw telemetryInvalidError(mode);
  }
  if (!Array.isArray(rawTelemetry) || rawTelemetry.length === 0) {
    throw telemetryInvalidError(mode);
  }
  const definitionIds = recoveryMatchDefinitionIds(rawTelemetry, matchId, platform);
  if (definitionIds.length !== 1 || definitionIds[0] !== normalizeMatchId(matchId)) {
    if (mode === "recovery") {
      throw recoveryTelemetryError("benchmark recovery telemetry match identity is invalid");
    }
    throw telemetryInvalidError(mode);
  }

  const filtered = filterTelemetryEvents(rawTelemetry, {
    altitudeSource: "upstream",
    // Analysis needs every player position; sampling is only for display payloads.
    mode: "full",
    teamNames: new Set([normalizeName(nickname)]),
    teamAccountIds: new Set([accountId]),
  });
  const hasOfficialEvent = filtered.some((event) => typeof event?._T === "string");
  const hasIdentityEvidence = filtered.some((event) => (
    containsRecoveryIdentityEvidence(event, accountId, nickname)
  ));
  const hasAccountIdentityEvidence = filtered.some((event) => (
    containsRecoveryAccountIdentityEvidence(event, accountId)
  ));
  if (!hasOfficialEvent || filtered.length === 0 || !hasIdentityEvidence || !hasAccountIdentityEvidence) {
    throw telemetryInvalidError(
      mode,
      mode === "recovery" ? "benchmark recovery telemetry lacks canonical identity evidence" : undefined,
    );
  }
  // 분석용 projection이 zone을 덜어내므로 일반 원본에서 착지 통계에 필요한 값만 가져온다.
  const landingEvents = mode === "ordinary" ? rawTelemetry.flatMap<LandingEvent>((event) => {
    if (event?._T === "LogMatchStart") {
      return [{
        _T: event._T, _D: event._D,
        isCustomGame: event.isCustomGame, is_custom_game: event.is_custom_game,
        isEventMode: event.isEventMode, is_event_mode: event.is_event_mode,
      }];
    }
    if (event?._T !== "LogParachuteLanding" || typeof event.character?.accountId !== "string") return [];
    const { accountId, location, zone } = event.character;
    return [{
      _T: event._T, _D: event._D,
      character: {
        accountId,
        location: { x: location?.x, y: location?.y },
        zone: Array.isArray(zone) && typeof zone[0] === "string" ? [zone[0]] : [],
      },
    }];
  }) : [];
  return { filtered, landingEvents };
}

async function loadAndValidateRecoveryTelemetry(
  telemetryAsset: unknown,
  accountId: string,
  nickname: string,
  matchId: string,
  platform: PubgPlatform,
  assetId: string,
): Promise<any[]> {
  const { filtered } = await loadAndValidateTelemetry(
    telemetryAsset,
    accountId,
    nickname,
    matchId,
    platform,
    assetId,
    "recovery",
  );
  return filtered;
}

async function loadAndValidateOrdinaryTelemetry(
  telemetryAsset: unknown,
  accountId: string,
  nickname: string,
  matchId: string,
  platform: PubgPlatform,
  assetId: string,
) {
  return loadAndValidateTelemetry(
    telemetryAsset,
    accountId,
    nickname,
    matchId,
    platform,
    assetId,
    "ordinary",
  );
}

function getBearerToken(request: NextRequest): string | null {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  return authorization.slice("Bearer ".length) || null;
}

async function reportBackgroundReanalysisFailure(): Promise<void> {
  try {
    await reportPubgApiError({
      route: "/api/pubg/match/revalidate",
      status: 500,
      message: "Background match reanalysis failed",
      detail: "Sanitized background error",
    });
  } catch {
    console.error("[MATCH] 백그라운드 오류 기록 실패");
  }
}

function createTacticalResponse(result: any) {
  const tacticalResult = { ...(result?.v === RESULT_VERSION && hasSupportedCalculation(result) ? sanitizeCalculationBenchmark(result) : result) };
  delete tacticalResult.mapData;
  return pseudonymizeTelemetryAccountIds(tacticalResult);
}

const STALE_BENCHMARK_METRICS = [
  "avgDamage",
  "avgKills",
  "avgSurvivalTime",
  "avgDuelWinRate",
  "avgInitiativeRate",
  "avgTradeRate",
  "avgReviveRate",
  "avgSmokeRate",
  "avgPressureIndex",
  "avgTeamWipes",
  "avgReversalRate",
  "avgIsolationIndex",
  "avgMinDist",
  "avgCounterLatency",
  "avgFirstReplyLatency",
  "avgCounterFailureRate",
  "avgTradeLatency",
  "avgSoloKillRate",
  "avgDeathPhase",
] as const;

type StaleBenchmarkMetric = typeof STALE_BENCHMARK_METRICS[number];

function hasStaleBenchmarkMetricEvidence(
  benchmark: Record<string, unknown> | null,
  metric: StaleBenchmarkMetric,
): boolean {
  if (!benchmark) return false;
  const sampleCount = benchmark.sampleCount;
  const metricSampleCounts = benchmark.metricSampleCounts;
  const value = benchmark[metric];
  const count = isRecord(metricSampleCounts) ? metricSampleCounts[metric] : undefined;
  if (typeof sampleCount !== "number"
    || !Number.isInteger(sampleCount)
    || sampleCount < 5
    || typeof value !== "number"
    || !Number.isFinite(value)
    || typeof count !== "number"
    || !Number.isInteger(count)
    || count < 5
    || count > sampleCount) return false;

  // Damage and kill comparisons divide by these averages.  A zero
  // denominator is therefore unavailable even when its row count is valid.
  return (metric === "avgDamage" || metric === "avgKills") ? value > 0 : value >= 0;
}

/**
 * Older cached rows can contain comparison values produced before evidence
 * counts were persisted.  Keep the tactical result readable, but only expose
 * benchmark-derived fields when their own metric count proves observation.
 */
function sanitizeStaleCachedResult(result: Record<string, unknown>): Record<string, unknown> {
  const sanitized = { ...result };
  const benchmark = isRecord(result.eliteBenchmark) ? result.eliteBenchmark : null;
  const observedMetrics = new Set<StaleBenchmarkMetric>(
    STALE_BENCHMARK_METRICS.filter((metric) => hasStaleBenchmarkMetricEvidence(benchmark, metric)),
  );
  const teamImpact = isRecord(result.teamImpact) ? { ...result.teamImpact } : null;

  if (teamImpact) {
    if (!observedMetrics.has("avgDamage")) teamImpact.damageImpact = null;
    if (!observedMetrics.has("avgKills")) teamImpact.killImpact = null;
    sanitized.teamImpact = teamImpact;
  }

  if (Array.isArray(result.badges) && !observedMetrics.has("avgDamage")) {
    sanitized.badges = result.badges.filter((badge) => !(isRecord(badge) && badge.id === "ace"));
  }

  if (!benchmark || observedMetrics.size === 0) {
    delete sanitized.eliteBenchmark;
    return sanitized;
  }

  const metricSampleCounts = benchmark.metricSampleCounts as Record<string, unknown>;
  const benchmarkCopy: Record<string, unknown> = {
    sampleCount: benchmark.sampleCount,
    metricSampleCounts: Object.fromEntries(
      Array.from(observedMetrics, (metric) => [metric, metricSampleCounts[metric]]),
    ),
  };
  for (const metric of observedMetrics) benchmarkCopy[metric] = benchmark[metric];
  sanitized.eliteBenchmark = benchmarkCopy;
  return sanitized;
}

/**
 * Population provenance belongs to the canonical fullResult, not its storage
 * wrapper.  Keep this boundary separate from RESULT_VERSION so a current v73
 * row written before the marker is treated as a one-time cache miss.
 */
function hasPopulationEvidence(fullResult: unknown): boolean {
  return Boolean(
    fullResult
      && typeof fullResult === "object"
      && !Array.isArray(fullResult)
      && Number((fullResult as Record<string, unknown>).populationEvidenceVersion) === POPULATION_EVIDENCE_VERSION,
  );
}

function databaseUnavailableResponse() {
  return NextResponse.json(
    {
      error: "상세 분석 저장소가 일시적으로 불안정합니다. 잠시 후 다시 시도해 주세요.",
      errorCode: "PUBG_MATCH_ANALYSIS_DATABASE_UNAVAILABLE",
      retryable: true,
    },
    { status: 503, headers: { "Retry-After": "30" } },
  );
}

function invalidMatchIdResponse() {
  return NextResponse.json({
    error: "유효한 matchId 파라미터가 필요합니다.",
    errorCode: "PUBG_MATCH_INVALID_ID",
    retryable: false,
  }, { status: 400 });
}

function upstreamIdentityMismatchResponse() {
  return NextResponse.json({
    error: "PUBG 응답 매치 식별자가 요청과 일치하지 않습니다.",
    errorCode: "PUBG_MATCH_UPSTREAM_IDENTITY_MISMATCH",
    retryable: false,
  }, { status: 400 });
}

function isDatabaseFailureContext(
  stage: PubgErrorStage,
  step: PubgAnalysisStep | null,
): boolean {
  return stage === "cache_lookup"
    || (stage === "analysis" && (
      step === "telemetry_cache_reserve"
      || step === "telemetry_cache_finalize"
      || step === "telemetry_cache_persistence"
      || step === "benchmark_lookup"
    ));
}

function serializeTelemetryCacheFailure(
  error: unknown,
  startedAt: number,
): string {
  const registryError = error instanceof TelemetryRegistryError ? error : null;
  return JSON.stringify({
    operation: registryError?.operation ?? "unknown",
    code: registryError?.code ?? null,
    status: registryError?.status ?? null,
    retryCount: registryError?.retryCount ?? 0,
    elapsedMs: Date.now() - startedAt,
  });
}

async function reportTelemetryCachePersistenceFailure(
  error: unknown,
  startedAt: number,
  requestContext: PubgApiErrorContext,
): Promise<void> {
  const analysisStep: PubgAnalysisStep = "telemetry_cache_persistence";
  const errorCode = "PUBG_MATCH_ANALYSIS_TELEMETRY_CACHE_PERSISTENCE";
  try {
    await reportPubgApiError({
      route: "/api/pubg/match",
      status: 503,
      message: errorCode,
      detail: serializeTelemetryCacheFailure(error, startedAt),
      notify: true,
      context: {
        ...requestContext,
        failureStage: `analysis:${analysisStep}`,
        errorCode,
        durationMs: Date.now() - startedAt,
      },
    });
  } catch {
    return;
  }
}

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  let failureStage: PubgErrorStage = "cache_lookup";
  let analysisStep: PubgAnalysisStep | null = null;
  let upstreamStatus: number | null = null;
  const { searchParams } = request.nextUrl;
  const matchId = searchParams.get("matchId");
  const nickname = searchParams.get("nickname");
  const platformValue = searchParams.get("platform");
  if (!isCanonicalMatchId(matchId)) {
    return invalidMatchIdResponse();
  }
  if (!platformValue) {
    return NextResponse.json({ error: "Invalid platform" }, { status: 400 });
  }
  const platformParam = normalizePlatform(platformValue);
  let lowerNickname = normalizeName(nickname || "");
  const force = searchParams.get("force") === "true";
  const sourceParam = searchParams.get("source") || "user";

  if (platformParam !== "steam" && platformParam !== "kakao") {
    return NextResponse.json({ error: "Invalid platform" }, { status: 400 });
  }
  const platform: PubgPlatform = platformParam;

  // A recovery header is a privileged protocol signal. Reject it before any
  // cache/read or PUBG request unless the complete local-only authorization
  // contract is satisfied. Header-free requests keep the ordinary stale
  // 200/background behavior below.
  const recoveryHeaderPresent = request.headers.get(BENCHMARK_RECOVERY_TOKEN_HEADER) !== null;
  const recoveryAuthorized = recoveryHeaderPresent && allowsSynchronousStaleRecovery(request);
  if (recoveryHeaderPresent && !recoveryAuthorized) {
    return unauthorizedBenchmarkRecoveryResponse();
  }

  if (sourceParam !== "user" && sourceParam !== "scraper") {
    return NextResponse.json({ error: "Invalid source" }, { status: 400 });
  }
  const source: AnalysisSource = sourceParam;
  const requestContext: PubgApiErrorContext = {
    platform,
    source,
    clientKind: classifyClientKind(request.headers.get("user-agent")),
    requestId: request.headers.get("x-vercel-id"),
    matchFingerprint: createPubgIdentifierFingerprint(matchId),
    nicknameFingerprint: createPubgIdentifierFingerprint(nickname),
  };

  if (source === "scraper") {
    const scraperToken = getConfiguredToken("PUBG_SCRAPER_INTERNAL_TOKEN");
    if (!scraperToken) {
      return NextResponse.json({ error: "Scraper authentication unavailable" }, { status: 503 });
    }
    if (!matchesToken(getBearerToken(request), scraperToken)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  if (force) {
    const adminToken = getConfiguredToken("ADMIN_REVALIDATE_TOKEN");
    if (!adminToken) {
      return NextResponse.json({ error: "Admin authentication unavailable" }, { status: 503 });
    }
    if (!matchesToken(request.headers.get("X-BGMS-Admin-Token"), adminToken)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  if (!nickname) {
    return NextResponse.json({ error: "Missing required parameters" }, { status: 400 });
  }

  // Scraper/recovery requests are separately authenticated internal work. The
  // ordinary user-facing detail route must never read a private player's
  // cached or freshly fetched analysis.
  if (source === "user") {
    const privateResponse = await blockPrivatePlayer(platform, nickname);
    if (privateResponse) return privateResponse;
  }

  if (isDatabaseCircuitOpen()) {
    return databaseUnavailableResponse();
  }

  try {
    const owner = source === "user" && !recoveryAuthorized ? await playerHistory(supabase, platform, nickname, [matchId]) : null;
    if (owner) lowerNickname = owner.at(matchId);
    const shouldForce = force;
    let populationReanalysisRequired = false;
    let cachedFullResult: any = null;
    let basicFallbackResult: any = null;

    // A correctly authorized recovery request is deliberately narrower than
    // an ordinary match request: it may only upgrade the exact previous v72
    // cache row. Force/cache-miss/current/unmarked rows fail closed before
    // any PUBG fetch or background scheduling.
    if (recoveryAuthorized && shouldForce) {
      return benchmarkRecoveryContractResponse();
    }

    let storedPlayedAt: string | null = null;
    let cachedTrustedPlayedAt: string | null = null;

    if (!shouldForce) {
      const cachedData = await getCachedMatchTelemetry(matchId, lowerNickname, platform) as any;
      noteDatabaseAvailable();
      cachedFullResult = getValidFullResultForMatch(cachedData, {
        matchId,
        playerId: lowerNickname,
        platform,
        minResultVersion: 0,
      });
      if (owner && cachedFullResult && !owner.accepts(matchId, cachedFullResult.stats)) return upstreamIdentityMismatchResponse();
      if (source === "user" && cachedFullResult) {
        const cachedAccountId = [
          cachedFullResult.accountId,
          cachedFullResult.playerId,
          cachedFullResult.stats?.accountId,
          cachedFullResult.stats?.playerId,
        ].find((value: unknown): value is string => (
          typeof value === "string" && /^account\.[A-Za-z0-9_-]+$/.test(value)
        ));
        const cachedPrivateResponse = await blockPrivatePlayer(
          platform,
          nickname,
          cachedAccountId,
          cachedAccountId ? undefined : { lookupUpstream: true },
        );
        if (cachedPrivateResponse) return cachedPrivateResponse;
      }
      if (source === "user") {
        try {
          storedPlayedAt = await lookupMatchPlayedAt(supabase, {
            matchId, platform, playerId: lowerNickname,
          });
          noteDatabaseAvailable();
        } catch (error) {
          if (isDatabaseUnavailableError(error)) noteDatabaseUnavailable();
          console.error("[MATCH] Match retention date lookup failed");
          return databaseUnavailableResponse();
        }
      }
      cachedTrustedPlayedAt = resolveTrustedMatchPlayedAt(storedPlayedAt, canonicalMatchPlayedAt(cachedFullResult));
      if (source === "user" && isMatchDetailExpired(cachedTrustedPlayedAt)) {
        return expiredMatchDetailResponse(cachedTrustedPlayedAt);
      }
      if (cachedFullResult && typeof cachedFullResult.v === "number"
        && Number.isFinite(cachedFullResult.v) && cachedFullResult.v <= RESULT_VERSION) {
        basicFallbackResult = cachedFullResult;
      }
      if (recoveryAuthorized
        && (!cachedFullResult || cachedFullResult.v !== Math.max(1, RESULT_VERSION - 1))) {
        return benchmarkRecoveryContractResponse();
      }
      if (recoveryAuthorized) {
        // Rebind the stale-cache claim to a fresh database row.  The cached
        // v72 value above may have been produced before another worker
        // finalized v73, so it is never sufficient evidence on its own.
        const freshRecoveryData = await readFreshRecoveryTelemetry(matchId, lowerNickname, platform);
        const freshRecoveryResult = getValidFullResultForMatch(freshRecoveryData, {
          matchId,
          playerId: lowerNickname,
          platform,
          minResultVersion: 0,
        });
        if (!freshRecoveryResult || freshRecoveryResult.v !== Math.max(1, RESULT_VERSION - 1)) {
          return benchmarkRecoveryContractResponse();
        }
        cachedFullResult = freshRecoveryResult;
      }
      if (cachedFullResult
        && typeof cachedFullResult.v === "number"
        && Number.isFinite(cachedFullResult.v)
        && cachedFullResult.v === RESULT_VERSION) {
        if (!hasSupportedCalculation(cachedFullResult)) {
          if (hasPopulationEvidence(cachedFullResult)) {
            return NextResponse.json(pseudonymizeTelemetryAccountIds(buildCalculationPendingMatch({ ...cachedFullResult, matchId })));
          }
          return NextResponse.json({ error: "새 계산 기준으로 다시 계산이 필요합니다. 기본 전적은 계속 이용할 수 있습니다.", errorCode: "PUBG_CALCULATION_UPGRADE_REQUIRED", retryable: false }, { status: 409 });
        }
        if (hasPopulationEvidence(cachedFullResult)) {
          return NextResponse.json(createTacticalResponse(cachedFullResult));
        }
        // Current result versions written before population evidence was
        // preserved are ambiguous. Treat them as a cache miss and force the
        // analyzed-event R2 path to refresh once, without requiring the
        // caller's admin `force=true` authorization.
        populationReanalysisRequired = true;
        cachedFullResult = null;
      }
    }

    // A negative PUBG result must not hide data preserved after that response.
    failureStage = "analysis";
    analysisStep = "telemetry_r2_read";
    let savedSource: SharedTelemetrySource | null = null;
    if (!recoveryAuthorized && !shouldForce) {
      try { savedSource = await readSharedTelemetrySource(matchId, platform); }
      catch {
        // An optional source read must not hide an already saved basic result.
        // The established official lookup still decides expiry and other errors.
      }
    }
    let matchData: any = savedSource?.matchData;
    if (!matchData) {
      if (!shouldForce && isRecentlyNotFound(platform, matchId)) {
        if (basicFallbackResult && (source !== "user" || cachedTrustedPlayedAt)) return NextResponse.json(pseudonymizeTelemetryAccountIds(buildCalculationPendingMatch({ ...basicFallbackResult, matchId })));
        return matchNotFoundResponse();
      }
      const apiKey = (process.env.PUBG_API_KEY || "").split(" ")[0];
      failureStage = "match_fetch";
      analysisStep = null;
      const res = await fetch(`https://api.pubg.com/shards/${platform}/matches/${matchId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15000)
      });
      upstreamStatus = res.status;
      trackPubgRateLimit(res.headers);
      if (!res.ok) {
        if (res.status === 404 && basicFallbackResult && !shouldForce && !recoveryAuthorized
          && (source !== "user" || cachedTrustedPlayedAt)) {
          return NextResponse.json(pseudonymizeTelemetryAccountIds(buildCalculationPendingMatch({ ...basicFallbackResult, matchId })));
        }
        throw new Error(`PUBG API Match Load Failed: ${res.status}`);
      }
      failureStage = "match_parse";
      matchData = await safeJsonParse(res);
    }
    forgetNotFound(platform, matchId);
    failureStage = "match_parse";
    if (!hasMatchingUpstreamMatchId(matchData, matchId)) {
      return upstreamIdentityMismatchResponse();
    }
    const matchAttr = matchData.data.attributes;
    const trustedPlayedAt = resolveTrustedMatchPlayedAt(storedPlayedAt, matchAttr.createdAt);
    if (!isR2Configured()) {
      return NextResponse.json(
        { error: "텔레메트리 캐시 저장소를 사용할 수 없습니다." },
        { status: 503 },
      );
    }

    const participants = matchData.included.filter((it: any) => it.type === "participant");
    const rosters = matchData.included.filter((it: any) => it.type === "roster");

    failureStage = "participant_lookup";
    const myParticipant = participants.find((p: any) => normalizeName(p.attributes.stats.name) === lowerNickname);
    if (!myParticipant) throw new Error(`Player ${nickname} not found in match participants`);

    const myAccountId = myParticipant.attributes.stats.playerId || myParticipant.attributes.accountId;
    if (owner?.account && owner.account !== myAccountId) return upstreamIdentityMismatchResponse();
    if (!myAccountId) {
      return NextResponse.json({ error: "Player account identifier is unavailable" }, { status: 404 });
    }
    if (source === "user") {
      const accountPrivateResponse = await blockPrivatePlayer(platform, myParticipant.attributes.stats.name, myAccountId);
      if (accountPrivateResponse) return accountPrivateResponse;
    }
    if (source === "user" && isMatchDetailExpired(trustedPlayedAt)) {
      return expiredMatchDetailResponse(trustedPlayedAt);
    }
    const canonicalNickname = myParticipant.attributes.stats.name;

    const myRoster = rosters.find((r: any) => r.relationships.participants.data.some((p: any) => p.id === myParticipant.id));
    const myRosterId = myRoster?.id || "";

    const teamParticipants = myRoster
      ? myRoster.relationships.participants.data
        .map((pRef: any) => participants.find((p: any) => p.id === pRef.id))
        .filter(Boolean)
      : [myParticipant];
    const teamStats = teamParticipants
      .map((participant: any) => participant.attributes?.stats)
      .filter(Boolean);

    const teamNames = new Set<string>(teamStats
      .map((m: any) => normalizeName(m.name))
      .filter((name: string) => name.length > 0));
    const teamAccountIds = new Set<string>(teamParticipants
      .map((participant: any) => participant.attributes?.stats?.playerId
        || participant.attributes?.stats?.accountId
        || participant.attributes?.accountId)
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0));

    const botCount = countBotParticipants(participants);
    // 봇은 stats.playerId가 ai.로 시작한다. 봇을 빼야 봇이 섞인 경기에서 등급이 부풀지 않는다.
    const rankPct = humanDamageRankPct(participants, lowerNickname);

    if (!shouldForce && cachedFullResult) {
      const cachedVersion = cachedFullResult.v || 0;

      // A future writer may have persisted a schema this deployment cannot
      // interpret. Never return it as if it were the current contract; treat
      // it as a cache miss and re-analyze under this deployment's version.
      if (cachedVersion > RESULT_VERSION) {
        cachedFullResult = null;
      }

      // [Stale-While-Revalidate] 캐시 데이터 버전이 낮으면 백그라운드 재분석 기동
      if (cachedFullResult && cachedVersion < RESULT_VERSION) {
        if (cachedVersion === Math.max(1, RESULT_VERSION - 1)
          && recoveryAuthorized) {
          // The guarded local canary needs the canonical v73 response before
          // it advances to the next identity. Keep the normal 409/background
          // behavior for every other caller or stale version.
          populationReanalysisRequired = true;
          cachedFullResult = null;
        } else {
          after(async () => {
            try {
              await reanalyzeAndSave(
                matchId, canonicalNickname, platform, lowerNickname, matchData, teamNames, teamAccountIds,
                myRosterId, myParticipant, myAccountId, teamStats, rankPct, matchAttr, rosters, participants,
                true, source, startedAt, requestContext, undefined, false, savedSource,
              );
            } catch {
              await reportBackgroundReanalysisFailure();
            }
          });

          const allParticipantNames = participants
            .filter((p: any) => !p.attributes.stats.playerId?.startsWith("ai."))
            .map((p: any) => p.attributes.stats.name)
            .filter((name: string) => normalizeName(name) !== lowerNickname);
          const sampleParticipants = allParticipantNames
            .sort(() => 0.5 - Math.random())
            .slice(0, 5);

          // A stale identity-bound row remains readable while the same
          // reanalysis work runs after the response.  Sanitize legacy
          // comparison fields before exposing it so absent evidence cannot be
          // mistaken for an observed benchmark.
          return NextResponse.json({
            ...createTacticalResponse(sanitizeStaleCachedResult(cachedFullResult)),
            botCount,
            sampleParticipants,
          });
        }
      }

      if (cachedFullResult) {
        // 샘플 참가자 추출 (기존 response 형식 호환)
        const allParticipantNames = participants
          .filter((p: any) => !p.attributes.stats.playerId?.startsWith("ai."))
          .map((p: any) => p.attributes.stats.name)
          .filter((name: string) => normalizeName(name) !== lowerNickname);
        const sampleParticipants = allParticipantNames
          .sort(() => 0.5 - Math.random())
          .slice(0, 5);

        return NextResponse.json({
          ...createTacticalResponse(cachedFullResult),
          botCount,
          sampleParticipants
        });
      }
    }

    // 캐시가 없거나 강제 업데이트가 필요한 경우 동기식 분석 실행
    failureStage = "analysis";
    const finalResponse = await reanalyzeAndSave(
      matchId, canonicalNickname, platform, lowerNickname, matchData, teamNames, teamAccountIds,
      myRosterId, myParticipant, myAccountId, teamStats, rankPct, matchAttr, rosters, participants,
      shouldForce || populationReanalysisRequired, source, startedAt, requestContext, (step) => {
        analysisStep = step;
      }, recoveryAuthorized, savedSource,
    );

    return NextResponse.json(finalResponse);

  } catch (err: unknown) {
    if (err instanceof MatchDetailExpiredError) return expiredMatchDetailResponse(err.playedAt);
    if (err instanceof MatchTelemetryUnavailableError) {
      return matchTelemetryUnavailableResponse();
    }
    if (err instanceof BenchmarkRecoveryError) {
      return benchmarkRecoveryFailureResponse(err);
    }
    if (isDatabaseFailureContext(failureStage, analysisStep) && isDatabaseUnavailableError(err)) {
      noteDatabaseUnavailable();
      console.error("[MATCH] Supabase unavailable; database circuit opened");
      return databaseUnavailableResponse();
    }

    const classification = classifyPubgMatchError({
      stage: failureStage,
      analysisStep,
      upstreamStatus,
      error: err,
    });
    const errorMsg = classification.responseStatus === 404
      ? classification.errorCode === "PUBG_MATCH_PARTICIPANT_NOT_FOUND"
        ? "해당 매치에서 플레이어 정보를 찾을 수 없습니다. 저장된 기본 전적은 확인할 수 있습니다."
        : "PUBG에서 해당 매치 데이터를 더 이상 제공하지 않습니다. 저장된 기본 전적은 계속 확인할 수 있습니다."
      : classification.responseStatus === 429
        ? "PUBG API 호출 한도가 일시적으로 초과되었습니다. 잠시 후 다시 시도해 주세요."
        : classification.errorCode === "PUBG_MATCH_ANALYSIS_IN_PROGRESS"
          ? "다른 요청에서 상세 분석을 진행 중입니다. 잠시 후 다시 시도해 주세요."
          : classification.responseStatus === 503
            ? "상세 분석 저장소가 일시적으로 불안정합니다. 잠시 후 다시 시도해 주세요."
            : "매치 데이터를 처리할 수 없습니다.";

    if (classification.errorCode === "PUBG_MATCH_NOT_FOUND") {
      rememberNotFound(platform, matchId);
    }

    await reportPubgApiError({
      route: "/api/pubg/match",
      status: classification.responseStatus,
      message: classification.errorCode,
      detail: "Sanitized route error",
      notify: classification.responseStatus >= 500 || classification.responseStatus === 429,
      context: {
        failureStage: analysisStep ? `analysis:${analysisStep}` : failureStage,
        errorCode: classification.errorCode,
        upstreamStatus,
        durationMs: Date.now() - startedAt,
        platform,
        source,
        clientKind: classifyClientKind(request.headers.get("user-agent")),
        requestId: request.headers.get("x-vercel-id"),
        matchFingerprint: createPubgIdentifierFingerprint(matchId),
        nicknameFingerprint: createPubgIdentifierFingerprint(nickname),
      },
    });

    return NextResponse.json({
      error: errorMsg,
      errorCode: classification.errorCode,
      retryable: classification.responseStatus === 409
        || classification.responseStatus === 429
        || classification.responseStatus >= 500,
    }, { status: classification.responseStatus });
  }
}

/**
 * 텔레메트리를 분석하고 분석 데이터를 R2 스토리지 및 DB에 저장하는 중추 로직
 */
async function reanalyzeAndSave(
  matchId: string,
  canonicalNickname: string,
  platform: PubgPlatform,
  lowerNickname: string,
  matchData: any,
  teamNames: Set<string>,
  teamAccountIds: Set<string>,
  myRosterId: string,
  myParticipant: any,
  myAccountId: string,
  teamStats: any[],
  rankPct: number,
  matchAttr: any,
  rosters: any[],
  participants: any[],
  force: boolean,
  source: AnalysisSource,
  startedAt: number,
  requestContext: PubgApiErrorContext,
  onAnalysisStep?: (step: PubgAnalysisStep) => void,
  recoveryAuthorized = false,
  savedSource: SharedTelemetrySource | null = null,
) {
  const markAnalysisStep = (step: PubgAnalysisStep) => onAnalysisStep?.(step);
  const telemetryAssetBinding = relationshipBoundTelemetryAsset(matchData);
  const telemetryAsset = telemetryAssetBinding?.asset;
  const telemetryAssetId = telemetryAssetBinding?.id;
  const recoveryAsset = recoveryAuthorized ? telemetryAssetBinding : null;
  if (recoveryAuthorized && !recoveryAsset) {
    throw new BenchmarkRecoveryError(
      "BENCHMARK_RECOVERY_TELEMETRY_REQUIRED",
      412,
      "benchmark recovery requires a canonical telemetry asset relationship",
    );
  }
  if (!recoveryAuthorized && !savedSource && !telemetryAssetBinding) {
    // Ordinary detail requests may keep serving the saved match summary, but
    // they must never synthesize an analysis from an arbitrary/missing asset.
    throw new MatchTelemetryUnavailableError();
  }
  const recoveryResultVersion = Math.max(1, RESULT_VERSION - 1);
  let recoveryTelemetry: any[] | null = null;
  let recoveryBenchmarkGuard: RecoveryBenchmarkGuard | undefined;

  const assertFreshRecoveryPreviousV72 = async (): Promise<Record<string, unknown>> => {
    const freshData = await readFreshRecoveryTelemetry(matchId, lowerNickname, platform);
    const freshResult = getValidFullResultForMatch(freshData, {
      matchId,
      playerId: lowerNickname,
      platform,
      minResultVersion: recoveryResultVersion,
      requireExactResultVersion: true,
    });
    if (!freshResult || freshResult.v !== recoveryResultVersion) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
        409,
        "benchmark recovery requires an immediately previous v72 result",
      );
    }
    const stats = isRecord(freshResult.stats) ? freshResult.stats : null;
    const embeddedAccountId = stats?.playerId || stats?.accountId;
    if (typeof myAccountId !== "string"
      || !myAccountId
      || typeof embeddedAccountId !== "string"
      || !embeddedAccountId
      || embeddedAccountId !== myAccountId) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
        409,
        "benchmark recovery requires an immediately previous v72 result",
      );
    }
    return freshResult;
  };

  const assertFreshRecoveryAuthorization = async (): Promise<void> => {
    const freshPreviousV72 = await assertFreshRecoveryPreviousV72();
    const freshBenchmarkGuard = await readFreshRecoveryBenchmarkGuard(
      matchId,
      lowerNickname,
      platform,
      matchAttr,
      freshPreviousV72,
    );
    if (recoveryBenchmarkGuard && !sameRecoveryBenchmarkGuard(recoveryBenchmarkGuard, freshBenchmarkGuard)) {
      throw recoveryGlobalMarkerError();
    }
    recoveryBenchmarkGuard = freshBenchmarkGuard;
  };

  // Re-read before loading the external telemetry asset.  The unstable cache
  // is only a stale gate; it must never authorize telemetry/R2 work on a row
  // that has already advanced to v73 in the canonical database.
  if (recoveryAuthorized) await assertFreshRecoveryAuthorization();

  // Validate and fetch the canonical recovery asset before reserving the
  // telemetry-map row.  Invalid/missing assets therefore keep the historical
  // no-reservation failure boundary; the post-claim freshness check below
  // still runs immediately before engine/R2/database side effects.
  if (recoveryAuthorized && recoveryAsset) {
    recoveryTelemetry = await loadAndValidateRecoveryTelemetry(
      recoveryAsset.asset,
      myAccountId,
      canonicalNickname,
      matchId,
      platform,
      recoveryAsset.id,
    );
  }

  const telemetryIdentity = createTelemetryIdentity({
    matchId,
    platform,
    playerId: myAccountId,
    mode: "lite",
    telemetryVersion: TELEMETRY_VERSION,
  });

  // Validate the analyzed-event cache before taking a registry lease.  A
  // malformed, empty, or cross-account envelope is only a cache miss; the
  // canonical raw asset is refetched and must pass the same strict identity
  // and allow-list checks before any write claim is attempted.
  let telData: any[] = recoveryTelemetry || savedSource?.events || [];
  let landingEvents: LandingEvent[] = [];
  let hasFreshWholeSource = false;
  if (!recoveryAuthorized && savedSource
    && !containsRecoveryAccountIdentityEvidence(telData, myAccountId)) {
    throw new MatchTelemetryUnavailableError();
  }
  if (!recoveryAuthorized && !savedSource) {
    const analyzePath = buildTelemetryAnalyzeCacheKey(telemetryIdentity);
    markAnalysisStep("telemetry_r2_read");
    const fileText = force ? null : await downloadFromR2(analyzePath);
    let needsProcessing = !fileText;
    if (fileText) {
      try {
        const parsed = parseTelemetryAnalyzeCacheEnvelope(JSON.parse(fileText), telemetryIdentity);
        const filteredCached = parsed
          ? filterTelemetryEvents(parsed, {
            mode: "full",
            teamNames,
            teamAccountIds,
          })
          : [];
        const hasRequestedAccountEvidence = filteredCached.some((event) => (
          containsRecoveryAccountIdentityEvidence(event, myAccountId)
        ));
        if (parsed && parsed.length > 0 && filteredCached.length > 0 && hasRequestedAccountEvidence) {
          telData = filteredCached;
        } else {
          needsProcessing = true;
        }
      } catch {
        // Malformed or legacy R2 content is an untrusted cache miss. Refetch
        // canonical raw telemetry rather than allowing cache contents to drive
        // the analysis engine.
        needsProcessing = true;
      }
    }

    if (needsProcessing) {
      if (!telemetryAsset || !telemetryAssetId) throw new MatchTelemetryUnavailableError();
      const sourceTelemetry = await loadAndValidateOrdinaryTelemetry(
        telemetryAsset,
        myAccountId,
        canonicalNickname,
        matchId,
        platform,
        telemetryAssetId,
      );
      telData = sourceTelemetry.filtered;
      landingEvents = sourceTelemetry.landingEvents;
      hasFreshWholeSource = true;
    }
  }

  markAnalysisStep("telemetry_cache_reserve");
  if (recoveryAuthorized) {
    // A previous attempt may have written the deterministic target before its
    // registry finalization. Never let recovery claim the same key and
    // overwrite that unknown side effect; reconciliation must inspect it.
    const recoveryTargetKey = buildTelemetryCacheKey(telemetryIdentity);
    const existingRecoveryTarget = await downloadFromR2(recoveryTargetKey);
    if (existingRecoveryTarget !== null) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_TARGET_EXISTS",
        409,
        "benchmark recovery target already exists",
      );
    }
  }
  const cacheDeps = {
    isConfigured: isR2Configured,
    download: downloadFromR2,
    upload: uploadToR2,
    sign: getPresignedUrlFromR2,
    // Ordinary requests may reclaim an expired lease. Recovery is stricter:
    // the dedicated DB RPC uses ON CONFLICT DO NOTHING, so a ready/pending
    // v61 target can never be overwritten between preflight and claim.
    claim: (row: TelemetryMapCacheRegistryRow) => recoveryAuthorized
      ? claimTelemetryMapCacheRecoveryReservation(supabase, row)
      : claimTelemetryMapCacheReservation(supabase, row),
    release: (row: TelemetryMapCacheRegistryRow) => releaseTelemetryMapCacheReservation(supabase, row),
    finalize: (row: TelemetryMapCacheRegistryRow) => finalizeTelemetryMapCacheLifecycle(supabase, {
      row,
      mapName: matchAttr.mapName || matchAttr.mapId || "unknown",
      gameMode: matchAttr.gameMode || "unknown",
    }),
    now: () => new Date(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
  };
  const cacheAccess = recoveryAuthorized
    ? await (async () => {
      const claimedRow = await claimTelemetryMapCacheRow(telemetryIdentity, cacheDeps);
      return claimedRow
        ? { kind: "claimed" as const, row: claimedRow }
        : { kind: "pending" as const };
    })()
    : await claimOrWaitForTelemetryMapCache(telemetryIdentity, cacheDeps);
  let reservedRow: TelemetryMapCacheRegistryRow | undefined;
  let reservationReleased = false;
  let reservationReleaseSucceeded = false;
  // PutObject may have committed even when its promise rejects. Track whether
  // the request crossed that side-effect boundary so ambiguous ownership is
  // left for reconciliation; this request never deletes that object.
  let recoveryUploadAttempted = false;
  let recoveryFinalized = false;
  const releaseReservationOnce = async (): Promise<void> => {
    if (!reservedRow || reservationReleased) return;
    reservationReleased = true;
    try {
      if (recoveryAuthorized) {
        await releaseTelemetryMapCacheRecoveryReservation(supabase, reservedRow);
      } else {
        await releaseTelemetryMapCacheRow(reservedRow, cacheDeps);
      }
      reservationReleaseSucceeded = true;
    } catch {
      // Ordinary ingestion retains its historical best-effort release
      // behavior. Strict recovery uses releaseRecoveryReservationStrict below
      // so compensation can report an unresolved lease explicitly.
    }
  };
  const releaseRecoveryReservationStrict = async (): Promise<boolean> => {
    if (!reservedRow) return false;
    if (reservationReleased) return reservationReleaseSucceeded;
    reservationReleased = true;
    try {
      await releaseTelemetryMapCacheRecoveryReservation(supabase, reservedRow);
      reservationReleaseSucceeded = true;
      return true;
    } catch {
      return false;
    }
  };

  if (cacheAccess.kind === "hit") {
    const freshData = recoveryAuthorized
      ? await readFreshRecoveryTelemetry(matchId, lowerNickname, platform)
      : await (async () => {
        const { data, error } = await supabase
          .from("processed_match_telemetry")
          .select("match_id, player_id, platform, data")
          .eq("match_id", matchId)
          .eq("platform", normalizePlatform(platform))
          .eq("player_id", lowerNickname)
          .retry(false)
          .abortSignal(AbortSignal.timeout(5_000))
          .maybeSingle();
        if (error) throw error;
        noteDatabaseAvailable();
        return data || null;
      })();
    const cachedFullResult = getValidFullResultForMatch(freshData, {
      matchId,
      playerId: lowerNickname,
      platform,
      minResultVersion: recoveryAuthorized ? recoveryResultVersion : RESULT_VERSION,
    });
    if (recoveryAuthorized
      && (!cachedFullResult || cachedFullResult.v !== recoveryResultVersion)) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED",
        409,
        "benchmark recovery requires an immediately previous v72 result",
      );
    }
    if (!recoveryAuthorized && !force && cachedFullResult
      && typeof cachedFullResult.v === "number"
      && Number.isFinite(cachedFullResult.v)
      && cachedFullResult.v === RESULT_VERSION
      && hasPopulationEvidence(cachedFullResult)
      && hasSupportedCalculation(cachedFullResult)) {
      const sampleParticipants = participants
        .filter((p: any) => !p.attributes.stats.playerId?.startsWith("ai."))
        .map((p: any) => p.attributes.stats.name)
        .filter((name: string) => normalizeName(name) !== lowerNickname)
        .sort(() => 0.5 - Math.random())
        .slice(0, 5);
      return {
        ...createTacticalResponse(cachedFullResult),
        botCount: countBotParticipants(participants),
        sampleParticipants,
      };
    }
    reservedRow = await claimTelemetryMapCacheRow(telemetryIdentity, cacheDeps) ?? undefined;
  } else if (cacheAccess.kind === "claimed") {
    reservedRow = cacheAccess.row;
  }

  if (!reservedRow) {
    throw new Error("telemetry-map-cache-write-in-progress");
  }

  if (recoveryAuthorized) {
    // The pre-claim read is a cheap guard. Recheck after owning the lease so a
    // prior attempt that left the deterministic target behind cannot be
    // overwritten by this request.
    try {
      const existingRecoveryTarget = await downloadFromR2(reservedRow.storage_path);
      if (existingRecoveryTarget !== null) {
        throw new BenchmarkRecoveryError(
          "BENCHMARK_RECOVERY_TARGET_EXISTS",
          409,
          "benchmark recovery target already exists",
        );
      }
    } catch (error) {
      const leaseReleased = await releaseRecoveryReservationStrict();
      if (leaseReleased && error instanceof BenchmarkRecoveryError) throw error;
      throw recoveryCompensationError(error);
    }
  }

  if (recoveryAuthorized) {
    // Re-check after the registry claim as well.  A concurrent worker can
    // advance the processed row between the route's initial fresh read and a
    // claimed reservation; never run the analysis engine or write R2/processed
    // data for that stale claim.
    try {
      await assertFreshRecoveryAuthorization();
    } catch (error) {
      const leaseReleased = await releaseRecoveryReservationStrict();
      if (leaseReleased && error instanceof BenchmarkRecoveryError) throw error;
      throw recoveryCompensationError(error);
    }
  }

  try {
  const isFreshWholeSource = !recoveryAuthorized && !savedSource && hasFreshWholeSource;
  if (isFreshWholeSource) {
    if (source === "user" && isMatchDetailExpired(matchAttr.createdAt)) {
      throw new MatchDetailExpiredError(matchAttr.createdAt);
    }
    markAnalysisStep("telemetry_r2_upload");
    // A player's older full envelope has no whole-corpus provenance. Continue
    // reading it for that player, but share only a freshly verified raw asset.
    await writeSharedTelemetrySource(matchData, platform, telData).catch(() => {
      console.warn("[PUBG shared source] retention failed", { route: "/api/pubg/match", platform, matchId });
    });
  }

  const getMatchTier = (pct: number) => {
    if (pct <= 0.1) return 'S';
    if (pct <= 0.3) return 'A';
    if (pct <= 0.6) return 'B';
    return 'C';
  };
  const matchTier = getMatchTier(rankPct);

  markAnalysisStep("benchmark_lookup");
  const tierStats = await fetchTierBenchmarkStats(supabase, {
    gameMode: matchAttr.gameMode,
    matchType: matchAttr.matchType,
    tier: matchTier
  });

  // Benchmark lookup is the last awaited operation before the analysis
  // engine and the persistence/R2 side-effect boundary.  Recovery is a
  // race-sensitive v72 -> v73 upgrade: rebind the authorization one final
  // time after that await so a concurrent v73 finalization cannot cause the
  // stale route to run the engine or write any derived state.  Ordinary
  // requests retain their existing behavior and do not perform this read.
  if (recoveryAuthorized) await assertFreshRecoveryAuthorization();

  const bench = adaptObservedBenchmark(tierStats);

  const engine = new AnalysisEngine(
    canonicalNickname, myAccountId, teamNames, teamAccountIds,
    new Set<string>(), new Set<string>(),
    myRosterId
  );

  markAnalysisStep("analysis_engine");
  const result = engine.run(
    telData,
    matchAttr,
    rosters,
    participants,
    myParticipant.attributes.stats,
    teamStats,
    bench
  );

  if (isFreshWholeSource && landingEvents.length > 0) {
    after(async () => {
      try {
        const rows = buildLandingStats(landingEvents, matchAttr, rosters, participants, platform);
        if (rows.length === 0) return;
        const season = await readHotdropSeason();
        if (!season) return;
        const { error } = await supabase.rpc("ingest_hotdrop_match", {
          match_id: matchId, season, rows: JSON.stringify(rows),
        }).retry(false).abortSignal(AbortSignal.timeout(5_000));
        if (error) throw error;
      } catch {
        console.warn("[PUBG hotdrop] 착지 통계 반영 실패", { platform });
      }
    });
  }

  const metadataEvidence: Record<string, unknown> = {};
  for (const key of [
    "isCustomMatch",
    "is_custom_match",
    "isEventMode",
    "is_event_mode",
    "isCustomGame",
    "is_custom_game",
  ]) {
    if (Object.prototype.hasOwnProperty.call(matchAttr, key) && matchAttr[key] !== undefined) {
      metadataEvidence[key] = matchAttr[key];
    }
  }
  const matchStartEvent = telData.find((event: any) => event?._T === "LogMatchStart");
  const telemetryFlags: Record<string, unknown> = {};
  for (const key of ["isCustomGame", "is_custom_game", "isEventMode", "is_event_mode"]) {
    if (matchStartEvent && Object.prototype.hasOwnProperty.call(matchStartEvent, key) && matchStartEvent[key] !== undefined) {
      telemetryFlags[key] = matchStartEvent[key];
    }
  }

  const fullResult = {
    ...result,
    v: RESULT_VERSION,
    populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
    matchId,
    player_id: lowerNickname,
    platform,
    ...(Object.keys(metadataEvidence).length > 0 ? { attributes: metadataEvidence } : {}),
    ...(Object.keys(telemetryFlags).length > 0 ? { telemetryFlags } : {}),
    matchInfo: {
      map: MAP_NAMES[matchAttr.mapId] || matchAttr.mapId,
      mapId: MAP_IDS[matchAttr.mapId] || 'erangel',
      date: matchAttr.createdAt,
      mode: matchAttr.gameMode,
      matchType: matchAttr.matchType,
      duration: matchAttr.duration,
      rankPct,
      tier: matchTier
    },
    benchmark: result.benchmark
  };

  const { mapData, ...tacticalResult } = fullResult;
  markAnalysisStep("telemetry_payload");
  const telemetryPayload = createTelemetryPayload({
    identity: buildTelemetryPublicIdentity(telemetryIdentity),
    startTime: matchAttr.createdAt,
    teammates: pseudonymizeTelemetryTeammates(mapData?.teammates || []),
    teamNames: mapData?.teamNames || [myParticipant.attributes.stats.name],
    events: pseudonymizeTelemetryAccountIds(mapData?.events || []),
    zoneEvents: pseudonymizeTelemetryAccountIds(mapData?.zoneEvents || []),
    mapName: result.mapName || matchAttr.mapName || matchAttr.mapId,
  });
  const processedTelemetryRecord = buildProcessedTelemetryUpsert(
    matchId,
    lowerNickname,
    platform,
    tacticalResult,
  );
  const persistenceInput = {
    matchId,
    playerNickname: lowerNickname,
    platform: platform === "kakao" ? "kakao" : "steam",
    finalResult: {
      ...tacticalResult,
      stats: { ...tacticalResult.stats },
      tradeStats: { ...tacticalResult.tradeStats },
      killContribution: { ...tacticalResult.killContribution },
      isolationData: { ...tacticalResult.isolationData },
      combatPressure: {
        ...tacticalResult.combatPressure,
        utilityStats: { ...tacticalResult.combatPressure.utilityStats },
      },
      itemUseSummary: { ...tacticalResult.itemUseSummary },
      duelStats: { ...tacticalResult.duelStats },
      itemUseStats: { ...tacticalResult.itemUseStats },
      benchmark: tacticalResult.benchmark
        ? {
            ...tacticalResult.benchmark,
            breakdown: { ...tacticalResult.benchmark.breakdown },
          }
        : undefined,
    },
    matchAttr,
    rawParticipants: participants,
    source: source === "scraper" ? "scraper" : "user",
    forceBenchmark: false,
  } as const;

  if (recoveryAuthorized) {
    // Strict recovery has one side-effect boundary: upload the deterministic
    // exact key first, then commit master + processed + benchmark + registry
    // together in the guarded RPC.  No signed URL is needed for this response.
    markAnalysisStep("telemetry_cache_finalize");
    if (!recoveryBenchmarkGuard) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
        409,
        "benchmark recovery benchmark guard is unavailable",
      );
    }
    const benchmarkRow = buildBenchmarkRow(persistenceInput);
    if (!benchmarkRow) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_GLOBAL_BENCHMARK_CHANGED",
        409,
        "benchmark recovery benchmark row is not eligible",
      );
    }
    // PutObject can commit remotely before its promise rejects. Mark this
    // side-effect boundary before awaiting it and preserve the marker for
    // every resolved or rejected outcome; reconciliation owns any resulting
    // object and lease state.
    recoveryUploadAttempted = true;
    await uploadRecoveryObjectToR2(
      reservedRow.storage_path,
      JSON.stringify(telemetryPayload),
      "application/json",
    );
    // The deployed recovery RPC intentionally keeps its historical fixed
    // benchmark-guard JSON allow-list.  The calculation marker is a local
    // preflight/equality guard; the SQL finalizer independently rejects a
    // non-NULL database marker, so do not send this new field over that RPC
    // boundary.
    const finalizeBenchmarkGuard = { ...recoveryBenchmarkGuard };
    delete finalizeBenchmarkGuard.calculationVersion;
    const finalizeResult = await finalizeRecoveryAtomically(supabase, {
      lease: reservedRow,
      processedGuard: {
        matchId,
        playerId: lowerNickname,
        platform,
        resultVersion: recoveryResultVersion,
        accountId: myAccountId,
      },
      benchmarkGuard: finalizeBenchmarkGuard as RegistryRecoveryBenchmarkGuard,
      rows: {
        master: {
          match_id: matchId,
          map_name: matchAttr.mapName || matchAttr.mapId || "unknown",
          game_mode: matchAttr.gameMode || "unknown",
          telemetry_version: TELEMETRY_VERSION,
          storage_path: reservedRow.storage_path,
        },
        processed: {
          match_id: processedTelemetryRecord.match_id,
          platform: processedTelemetryRecord.platform,
          player_id: processedTelemetryRecord.player_id,
          data: processedTelemetryRecord.data,
          updated_at: processedTelemetryRecord.updated_at,
        },
        benchmark: benchmarkRow,
      },
    });
    if (!finalizeResult.ok) {
      throw new BenchmarkRecoveryError(
        "BENCHMARK_RECOVERY_PERSISTENCE_FAILED",
        503,
        finalizeResult.message || "benchmark recovery finalization was rejected",
      );
    }
    recoveryFinalized = true;
    try {
      revalidateTag("match-analysis", "max");
    } catch {
      // Ignore in non-Next execution contexts.
    }
  } else {
    let mayPersistDerivedStats = true;
    markAnalysisStep("telemetry_cache_finalize");
    try {
      if (source === "user" && isMatchDetailExpired(matchAttr.createdAt)) {
        throw new MatchDetailExpiredError(matchAttr.createdAt);
      }
      await writeTelemetryMapCache(telemetryIdentity, telemetryPayload, {
        ...cacheDeps,
        finalize: (row) => finalizeTelemetryMapCacheLifecycle(supabase, {
          row,
          mapName: matchAttr.mapName || matchAttr.mapId || "unknown",
          gameMode: matchAttr.gameMode || "unknown",
          processed: {
            playerId: processedTelemetryRecord.player_id,
            platform: processedTelemetryRecord.platform,
            data: processedTelemetryRecord.data,
            updatedAt: processedTelemetryRecord.updated_at,
          },
        }),
      }, { reservedRow });
      try {
        revalidateTag("match-analysis", "max");
      } catch {
        // Ignore in non-Next execution contexts
      }
    } catch (error) {
      if (error instanceof MatchDetailExpiredError) {
        await releaseReservationOnce();
        throw error;
      }
      markAnalysisStep("telemetry_cache_persistence");
      if (isDatabaseUnavailableError(error)) {
        mayPersistDerivedStats = false;
        noteDatabaseUnavailable();
        console.error("[MATCH] Supabase unavailable during cache persistence; database circuit opened");
        await releaseReservationOnce();
      } else {
        await reportTelemetryCachePersistenceFailure(error, startedAt, requestContext);
        await releaseReservationOnce();
      }
    }

    if (mayPersistDerivedStats) {
      if (source === "user" && isMatchDetailExpired(matchAttr.createdAt)) {
        throw new MatchDetailExpiredError(matchAttr.createdAt);
      }
      try {
        const persistenceResult = await persistMatchAnalysis(supabase, persistenceInput);

        if (persistenceResult.failures.length > 0) {
          console.error(
            "[MATCH] 파생 통계 저장 실패:",
            persistenceResult.failures.map(({ taskName }) => taskName),
          );
        }
      } catch {
        console.error("[MATCH] 파생 통계 저장 중 예외 발생");
      }
      if (source === "user" && isMatchDetailExpired(matchAttr.createdAt)) {
        throw new MatchDetailExpiredError(matchAttr.createdAt);
      }
      // 장기 경기 성과는 전적 화면용 개인 기록이라 벤치마크 수집(scraper)에서는 저장하지 않는다.
      if (source === "user") {
        try {
          const retained = await persistRetainedPerformance(supabase, persistenceInput.finalResult, {
            matchId, platform, playerId: lowerNickname,
          });
          if (!retained) console.warn("[MATCH] 장기 경기 성과 저장을 건너뛰었습니다.");
        } catch {
          console.error("[MATCH] 장기 경기 성과 저장 중 예외 발생");
        }
      }
    }
  }

  if (source === "user" && !recoveryAuthorized && isMatchDetailExpired(matchAttr.createdAt)) {
    throw new MatchDetailExpiredError(matchAttr.createdAt);
  }

  const allParticipantNames = participants
    .filter((p: any) => !p.attributes.stats.playerId?.startsWith("ai."))
    .map((p: any) => p.attributes.stats.name)
    .filter((name: string) => normalizeName(name) !== lowerNickname);

  const sampleParticipants = allParticipantNames
    .sort(() => 0.5 - Math.random())
    .slice(0, 5);

  return {
    ...createTacticalResponse(tacticalResult),
    sampleParticipants
  };
  } catch (error) {
    try {
      revalidateTag("match-analysis", "max");
    } catch {}
    if (recoveryAuthorized && !recoveryFinalized) {
      const reconciliationUnknown = error instanceof TelemetryRegistryError
        && error.code === "RECOVERY_FINALIZE_RECONCILIATION_FAILED";
      if (reconciliationUnknown) {
        // The first RPC may have committed before its response was lost.  Do
        // not delete the object or release a lease while that state remains
        // ambiguous; a later reconciliation can safely observe the exact
        // committed rows and clear the registry lease if necessary.
        throw recoveryCompensationError(error);
      }
      if (recoveryUploadAttempted) {
        // A confirmed or ambiguous PutObject outcome may have left a remote
        // object behind. Keep both object and lease for reconciliation; this
        // request never attempts storage deletion or lease release.
        throw recoveryCompensationError(error);
      }
      if (error instanceof BenchmarkRecoveryError
        && error.errorCode === "BENCHMARK_RECOVERY_PREVIOUS_V72_REQUIRED") {
        // A final freshness recheck can reject a claim before any upload. The
        // contract response remains a 409 after releasing our own lease; a
        // failed release still reports compensation failure below.
        const leaseReleased = await releaseRecoveryReservationStrict();
        if (leaseReleased) throw error;
        throw recoveryCompensationError(error);
      }
      const leaseReleased = await releaseRecoveryReservationStrict();
      if (leaseReleased && error instanceof BenchmarkRecoveryError) throw error;
      throw recoveryCompensationError(error);
    }
    if (reservedRow) {
      await releaseReservationOnce().catch((releaseErr) => {
        console.error("[MATCH] 텔레메트리 락 해제 실패:", releaseErr?.message || releaseErr);
      });
    }
    throw error;
  }
}
