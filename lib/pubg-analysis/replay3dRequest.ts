import {
  parseTelemetryPlatform,
  type TelemetryPlatform,
} from "./telemetryIdentity";

const DEMO_MATCH_ID = "c88f4f64-4f86-4f44-b40b-629bece6cdcf";
const DEMO_NICKNAME = "KangHeeSung_";
const QUERY_ERROR = "3D 리플레이 query가 누락되었거나 지원되지 않습니다.";

type Replay3DQuery = {
  matchId: string | null;
  nickname: string | null;
  platform: string | null;
};

export type Replay3DRequest = {
  matchId: string;
  nickname: string;
  platform: TelemetryPlatform;
  isDemo: boolean;
};

/**
 * 리플레이 진입 시점(`t` 쿼리, 초 단위)을 밀리초로 해석합니다.
 *
 * Overwolf Companion 세션 타임라인이 교전 시점을 초로 넘길 때 사용합니다.
 * 값이 없거나 해석할 수 없으면 null 을 반환해 재생 위치를 건드리지 않습니다.
 * 24시간을 넘는 값은 신뢰하지 않습니다.
 */
const MAX_START_SECONDS = 86400;

export function parseReplayStartMs(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;

  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_START_SECONDS) return null;

  return Math.round(seconds * 1000);
}

/**
 * 요청된 진입 시점을 실제 재생 가능한 위치로 변환합니다.
 *
 * 아직 텔레메트리가 로드되지 않았거나(재생 구간 0, 플레이어 없음) 요청 시점이 없으면
 * null 을 반환해 현재 재생 위치를 건드리지 않습니다.
 * 매치 길이를 넘는 요청은 끝으로 맞춥니다.
 */
export function resolveReplaySeekMs(input: {
  requestedStartMs: number | null;
  maxTimeMs: number;
  playerCount: number;
}): number | null {
  const { requestedStartMs, maxTimeMs, playerCount } = input;

  if (requestedStartMs === null) return null;
  if (!Number.isFinite(maxTimeMs) || maxTimeMs <= 0) return null;
  if (playerCount <= 0) return null;

  return Math.min(requestedStartMs, maxTimeMs);
}

export function resolveReplay3DRequest(query: Replay3DQuery): Replay3DRequest {
  const values = [query.matchId, query.nickname, query.platform];
  if (values.every((value) => value === null)) {
    return {
      matchId: DEMO_MATCH_ID,
      nickname: DEMO_NICKNAME,
      platform: "steam",
      isDemo: true,
    };
  }
  if (values.some((value) => value === null)) throw new Error(QUERY_ERROR);

  try {
    return {
      matchId: query.matchId as string,
      nickname: query.nickname as string,
      platform: parseTelemetryPlatform(query.platform),
      isDemo: false,
    };
  } catch {
    throw new Error(QUERY_ERROR);
  }
}

export function visibleFollow(hidden: readonly string[], follow?: string | null) {
  const target = follow?.trim().toLowerCase();
  return hidden.filter(name => name.trim() && name.trim().toLowerCase() !== target);
}

export function setReplayMoment(params: URLSearchParams, timeMs: number, speed: number, follow: string | null, view?: ReplayView) {
  params.set("t", String(Math.round(timeMs) / 1000));
  params.set("speed", String(speed));
  params.set("follow", follow ?? "");
  if (view) {
    for (const key of ["center", "loop", "hide", "zone"]) params.delete(key);
    if (!follow && view.center) params.set("center", [view.center.lat, view.center.lng].map(Math.round).join(","));
    if (view.loop) params.set("loop", String(Math.round(view.loop.start)));
    if (!view.zone) params.set("zone", "off");
    for (const name of visibleFollow(view.hidden, follow)) params.append("hide", name);
  }
}

export type ReplayView = {
  center?: { lat: number; lng: number };
  loop: { start: number; end: number } | null;
  hidden: string[];
  zone: boolean;
};

export function readReplayView(query: string, maxMs: number): ReplayView {
  const params = new URLSearchParams(query);
  const center = params.get("center") ?? "";
  const [lat, lng] = center.split(",").map(Number);
  const start = Number(params.get("loop") ?? NaN);
  const end = start + 15000;
  const time = parseReplayStartMs(params.get("t"));
  return {
    center: params.get("follow") === "" && /^[0-9]+,[0-9]+$/.test(center) && lat >= 0 && lat <= 8192 && lng >= 0 && lng <= 8192
      ? { lat, lng } : undefined,
    loop: time !== null && start >= 0 && start <= time && time < end && end <= maxMs ? { start, end } : null,
    hidden: visibleFollow(params.getAll("hide"), params.get("follow")).slice(0, 100),
    zone: params.get("zone") !== "off",
  };
}

export function replayViewUrl(map: string | null, matchId: string, nickname: string, platform: string,
  timeMs: number, speed: number, follow: string | null, view?: ReplayView) {
  const params = new URLSearchParams({
    [map ? "playback" : "matchId"]: matchId, nickname, platform, mode: "full",
  });
  setReplayMoment(params, timeMs, speed, follow, view);
  return (map ? `/maps/${encodeURIComponent(map.toLowerCase())}` : "/replay/3d") + "?" + params;
}
