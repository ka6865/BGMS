import { dailyPlaceIdAt } from "../learn/dailyPlaces";
import { MAP_IDS, MAP_NAMES, MAP_SIZES } from "../pubg-analysis/constants";
import { normalizeBenchmarkMatchType, type MatchMetadata } from "../pubg-analysis/matchEligibility";
import type { TelemetryPlatform } from "../pubg-analysis/telemetryIdentity";

export type LandingEvent = {
  _T?: string;
  _D?: string;
  isCustomGame?: unknown;
  is_custom_game?: unknown;
  isEventMode?: unknown;
  is_event_mode?: unknown;
  character?: {
    accountId?: string;
    zone?: unknown[];
    location?: { x?: number; y?: number };
  };
};

type Participant = {
  id: string;
  attributes?: {
    accountId?: string;
    stats?: { playerId?: string; accountId?: string; timeSurvived?: number; deathType?: string; winPlace?: number };
  };
};

type Roster = {
  attributes?: { stats?: { rank?: number } };
  relationships?: { participants?: { data?: { id: string }[] } };
};

type LandingStat = {
  platform: TelemetryPlatform;
  map_name: string;
  match_type: "official" | "competitive";
  team_size: number;
  perspective: "fpp" | "tpp";
  poi: string;
  landings: number;
  early_deaths: number;
  survival_s_sum: number;
  team_place_sum: number;
  team_wins: number;
  px_sum: number;
  py_sum: number;
};

const TEAM_SIZES: Record<string, number> = { solo: 1, duo: 2, squad: 4 };

function isTeamPlace(rank: unknown): rank is number {
  return typeof rank === "number" && Number.isInteger(rank) && rank >= 1 && rank <= 100;
}

export function buildLandingStats(
  events: LandingEvent[],
  matchAttr: MatchMetadata,
  rosters: Roster[],
  participants: Participant[],
  platform: TelemetryPlatform,
): LandingStat[] {
  const mode = typeof matchAttr.gameMode === "string" && /^(solo|duo|squad)(-fpp)?$/.exec(matchAttr.gameMode);
  const mapId = matchAttr.mapName ?? matchAttr.mapId;
  if (!mode || typeof mapId !== "string" || !Object.hasOwn(MAP_IDS, mapId)) return [];
  const map = MAP_IDS[mapId];
  const mapSize = MAP_SIZES[map];
  if (!mapSize || typeof matchAttr.matchType !== "string" || !/^(official|competitive)$/i.test(matchAttr.matchType)) return [];

  let matchStart: LandingEvent | undefined;
  const firstLandings = new Map<string, { event: LandingEvent; time: number }>();
  for (const event of events) {
    if (event?._T === "LogMatchStart") matchStart ??= event;
    if (event?._T !== "LogParachuteLanding") continue;
    const account = event.character?.accountId;
    if (typeof account !== "string" || !account || account.startsWith("ai.")) continue;
    const time = Date.parse(event._D ?? "");
    if (!Number.isFinite(time)) continue;
    const prev = firstLandings.get(account);
    if (!prev || time < prev.time) firstLandings.set(account, { event, time });
  }

  const startMs = Date.parse(matchStart?._D ?? "");
  const matchType = normalizeBenchmarkMatchType({ ...matchAttr, telemetryFlags: matchStart });
  if (!Number.isFinite(startMs) || !matchType || firstLandings.size === 0) return [];

  const teamPlaces = new Map<string, number>();
  for (const roster of rosters) {
    const rank = roster.attributes?.stats?.rank;
    if (!isTeamPlace(rank)) continue;
    for (const ref of roster.relationships?.participants?.data ?? []) {
      teamPlaces.set(ref.id, rank);
    }
  }

  const rows = new Map<string, LandingStat>();
  for (const participant of participants) {
    const stats = participant.attributes?.stats;
    const account = stats?.playerId || stats?.accountId || participant.attributes?.accountId;
    if (!account) continue;
    const landing = firstLandings.get(account);
    const survival = stats?.timeSurvived;
    const place = teamPlaces.get(participant.id) ?? stats?.winPlace;
    if (!landing || typeof survival !== "number" || !Number.isFinite(survival)
      || survival < 0 || survival > 86400 || !isTeamPlace(place)) continue;

    const { x, y } = landing.event.character?.location ?? {};
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > mapSize
      || typeof y !== "number" || !Number.isFinite(y) || y < 0 || y > mapSize) continue;

    const point = { x: x / 100, y: y / 100 };
    const zone = landing.event.character?.zone?.[0];
    const zoneId = typeof zone === "string" ? zone.trim().toLowerCase() : "";
    const poi = /^[a-z0-9_-]{1,100}$/.test(zoneId)
      ? zoneId
      : dailyPlaceIdAt(MAP_NAMES[mapId], point) ?? "open";
    const row = rows.get(poi) ?? {
      platform, map_name: map, match_type: matchType, team_size: TEAM_SIZES[mode[1]],
      perspective: mode[2] ? "fpp" : "tpp", poi,
      landings: 0, early_deaths: 0, survival_s_sum: 0, team_place_sum: 0, team_wins: 0,
      px_sum: 0, py_sum: 0,
    };
    const secondsAfterLanding = survival - (landing.time - startMs) / 1000;
    row.landings += 1;
    // shortcut: 재투입 경기의 생존 시간은 마지막 생존 기준이다. 초기 사망이 필요하면 첫 사망 이벤트를 사용한다.
    if (stats?.deathType && stats.deathType !== "alive" && secondsAfterLanding >= 0 && secondsAfterLanding <= 180) {
      row.early_deaths += 1;
    }
    row.survival_s_sum += Math.round(survival);
    row.team_place_sum += place;
    if (place === 1) row.team_wins += 1;
    row.px_sum += point.x;
    row.py_sum += point.y;
    rows.set(poi, row);
    firstLandings.delete(account);
  }
  return [...rows.values()];
}
