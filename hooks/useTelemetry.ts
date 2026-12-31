// BGMS Refreshed V2
import { resolveMapIdFromSlug } from "@/lib/map-ids";
import { resolve2DReplayMapId } from "@/lib/replay/mapCapabilities";
import { metersPerUnit } from "@/lib/replay/replayCamera";
import { inferVehicleGroups } from "@/lib/replay/vehicleGroups";
import { getReplayMaxTime } from "@/lib/replay/replay3dHelpers";
import { findSquadWipeMs, liteReplayEndMs } from "@/lib/replay/replayContinuation";
import { advanceReplayTime, startReplayClock, type ReplayLoop } from "@/lib/replay/replayShortcuts";
import { useState, useEffect, useRef, useCallback, useMemo, type SetStateAction } from "react";
import { fetchTelemetryPayload, TelemetryFetchError } from "../lib/pubg-analysis/fetchTelemetryPayload";
import type { TelemetryMode, TelemetryPlatform } from "../lib/pubg-analysis/telemetryIdentity";
import { getMatchDetailRetention, MATCH_DETAIL_EXPIRED_CODE, MATCH_DETAIL_EXPIRED_MESSAGE, MATCH_DETAIL_UNAVAILABLE_CODE } from "../lib/pubg-analysis/matchRetention";
import { MAX_POSITION_INTERPOLATION_GAP_MS } from "../lib/pubg-analysis/telemetryContract";
import { enemyTeamColor, squadColor } from "../lib/replay/squadColors";
import { restoreNameCase } from "../lib/replay/displayNames";

export interface TelemetryEvent {
  type: "position" | "enemy_position" | "ride" | "leave" | "kill" | "groggy" | "took_damage" | "shot" | "revive" | "create" | "recall_pending" | "landing" | "throw" | "throw_explode" | "grenade" | "smoke" | "damage";
  time: string;
  name?: string;
  accountId?: string;
  x: number;
  y: number;
  z?: number;
  vX?: number; 
  vY?: number; 
  vehicle?: string;
  vehicleId?: string; // 🎯 실시간 차량 동기화 보정을 위한 차량 ID 필드 추가
  vehicleUniqueId?: string;
  attacker?: string;
  victim?: string;
  detail?: string;
  weapon?: string;    
  distance?: number | null; 
  victimX?: number; 
  victimY?: number; 
  teamId?: number;
  health?: number;
  character?: { accountId?: string };
  attackerTeamId?: number;
  victimTeamId?: number;
  isTeamAttacker?: boolean;
  isTeamVictim?: boolean;
  relativeTimeMs: number;  
  assistants?: string[];
  isSystem?: boolean;
}

export interface PlayerState {
  name: string;
  accountId?: string; // 🎯 계정 ID 필드 추가
  x: number;
  y: number;
  isDead: boolean;
  isGroggy: boolean;
  isInVehicle: boolean;
  isEnemy?: boolean;
  teamId?: number;
  health: number;
  kills: number;
  deaths?: number;
  assists?: number;
  color?: string;
  vehicleId?: string;
  // 같은 차종 여러 대를 구분하는 차량 인스턴스 ID. 탑승자 묶기는 이 값을 우선 쓴다.
  vehicleUniqueId?: string;
  // 부활한 뒤 첫 위치 기록이 오기 전까지는 사망 지점이 남아 있으므로 그리지 않는다.
  awaitingPosition?: boolean;
  returnedAtMs?: number;
  lastUpdateMs?: number;
  lastDeathMs?: number;
  deathX?: number; 
  deathY?: number; 
}


const UNKNOWN_ENEMY_TEAM_ID = 0;
// 재생 중 시간 표시·사이드바 같은 React UI 갱신 간격. 지도 Canvas는 매 프레임 playheadRef를 읽는다.
const PLAYBACK_UI_INTERVAL_MS = 250;

function normalizePlayerName(name: string): string {
  return name.trim().toLowerCase();
}

function resolveEventTeamId(ev: TelemetryEvent, rawName: string, isEnemy: boolean): number | undefined {
  const normalizedRawName = normalizePlayerName(rawName);
  const eventName = typeof ev.name === "string" ? normalizePlayerName(ev.name) : "";
  const attackerName = typeof ev.attacker === "string" ? normalizePlayerName(ev.attacker) : "";
  const victimName = typeof ev.victim === "string" ? normalizePlayerName(ev.victim) : "";

  if (eventName === normalizedRawName) return ev.teamId;
  if (attackerName === normalizedRawName) {
    if (ev.attackerTeamId != null) return ev.attackerTeamId;
    return ev.isTeamAttacker ? ev.teamId : undefined;
  }
  if (victimName === normalizedRawName) {
    if (ev.victimTeamId != null) return ev.victimTeamId;
    return ev.isTeamVictim ? ev.teamId : undefined;
  }

  return isEnemy ? undefined : ev.teamId;
}

export function useTelemetry(
  matchId: string | null,
  nickname: string | null,
  playbackPlatform: TelemetryPlatform | null,
  playbackMode: TelemetryMode | null,
  mapName: string,
  startTimeMs: number | null = null,
  lessonId?: string,
  playedAt?: string | null,
) {
  const routeParams = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const routePlayedAt = routeParams?.get("playback") === matchId ? routeParams.get("playedAt") : null;
  const activePlayedAt = playedAt ?? routePlayedAt;
  const [correction, setCorrectMap] = useState<{ match: string; map: string } | null>(null);
  const [events, setEvents] = useState<TelemetryEvent[]>([]);
  const [teammates, setTeammates] = useState<string[]>([]);
  const [teamNames, setTeamNames] = useState<string[]>([]); 
  const [zoneEvents, setZoneEvents] = useState<any[]>([]); 
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [canRetry, setCanRetry] = useState(false);
  const [errorKind, setErrorKind] = useState<"expired" | "unavailable" | "unknown" | "network" | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState<ReplayLoop | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [currentTimeMs, setUiTimeMs] = useState(0);
  const [dataEndMs, setDataEndMs] = useState(0);
  const squadWipeMs = useMemo(
    () => playbackMode === "lite" ? findSquadWipeMs(events, teamNames) : null,
    [playbackMode, events, teamNames],
  );
  const maxTimeMs = liteReplayEndMs(playbackMode, squadWipeMs, dataEndMs);
  const [isFullMode, setIsFullMode] = useState(false);
  const timerRef = useRef<number | null>(null);
  const statesRef = useRef<Record<string, PlayerState>>({});
  const lastProcessedTimeRef = useRef<number>(-1);
  const lastEventIndexRef = useRef<number>(0);
  const historyPosRef = useRef<Record<string, { x: number, y: number, time: number }>>({});
  const futurePosRef = useRef<Record<string, { x: number, y: number, time: number } | null>>({});
  const [currentStates, setCurrentStates] = useState<Record<string, PlayerState>>({});
  const telemetryRequestRef = useRef<AbortController | null>(null);
  // 실제 재생 시각과 그 시각의 선수 상태. 매 프레임 갱신되며 React 렌더를 일으키지 않는다.
  const playheadRef = useRef<{ timeMs: number; states: Record<string, PlayerState> }>({ timeMs: 0, states: {} });
  const advanceRef = useRef<(timeMs: number) => Record<string, PlayerState>>(() => ({}));
  const lastUiCommitRef = useRef(0);

  const commitPlayhead = useCallback((timeMs: number) => {
    const states = advanceRef.current(timeMs);
    playheadRef.current = { timeMs, states };
    setUiTimeMs(timeMs);
    setCurrentStates(states);
  }, []);

  const setCurrentTimeMs = useCallback((value: SetStateAction<number>) => {
    setLoopRange(null);
    const next = typeof value === "function" ? value(playheadRef.current.timeMs) : value;
    commitPlayhead(Math.max(0, Math.min(next, maxTimeMs)));
  }, [commitPlayhead, maxTimeMs]);

  const resetTelemetryState = useCallback(() => {
    if (timerRef.current !== null) cancelAnimationFrame(timerRef.current);
    timerRef.current = null;
    setLoopRange(null);
    setCorrectMap(null);
    setEvents([]);
    setTeammates([]);
    setTeamNames([]);
    setZoneEvents([]);
    setLoading(false);
    setCanRetry(false);
    setError(null);
    setErrorCode(null);
    setErrorKind(null);
    setExpiresAt(null);
    setIsPlaying(false);
    setUiTimeMs(0);
    playheadRef.current = { timeMs: 0, states: {} };
    setDataEndMs(0);
    setIsFullMode(false);
    setCurrentStates({});
    statesRef.current = {};
    lastProcessedTimeRef.current = -1;
    lastEventIndexRef.current = 0;
    historyPosRef.current = {};
    futurePosRef.current = {};
  }, []);

  const fetchTelemetry = useCallback(async (
    full: boolean = false,
    controller: AbortController,
  ) => {
    resetTelemetryState();
    if (!matchId || !nickname || !playbackPlatform || !playbackMode || !mapName) return;
    setLoading(true);
    try {
      const data = await fetchTelemetryPayload({
        matchId,
        nickname,
        platform: playbackPlatform,
        mapName,
        mode: full ? "full" : playbackMode,
        ...(lessonId !== undefined ? { lessonId } : {}),
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;

      const actual = resolveMapIdFromSlug(data.mapName) ?? resolve2DReplayMapId(data.mapName);
      if (!actual) throw new Error("이 경기의 지도는 2D 리플레이를 지원하지 않습니다.");
      if (actual !== resolveMapIdFromSlug(mapName)) {
        setCorrectMap({ match: matchId, map: actual });
        return;
      }
      const evs = data.events as TelemetryEvent[];
      setEvents(evs);
      setTeammates(data.teammates || []);
      setTeamNames(restoreNameCase(data.teamNames || [], evs));
      setZoneEvents(data.zoneEvents || []);
      setIsFullMode(full);


      setDataEndMs(Math.max(data.matchEndMs ?? 0, getReplayMaxTime(evs, 0), getReplayMaxTime(data.zoneEvents as any[], 0)));
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      setError(error instanceof Error ? error.message : "텔레메트리 요청에 실패했습니다.");
      if (error instanceof TelemetryFetchError) {
        const isExpired = error.errorCode === MATCH_DETAIL_EXPIRED_CODE;
        setCanRetry(!isExpired && error.retryable);
        setErrorCode(error.errorCode);
        setErrorKind(isExpired ? "expired"
          : error.errorCode === MATCH_DETAIL_UNAVAILABLE_CODE ? "unavailable"
            : error.errorCode === "PUBG_MATCH_DETAIL_RETENTION_UNAVAILABLE" ? "unknown" : "network");
        if (isExpired) setExpiresAt(getMatchDetailRetention(activePlayedAt).expiresAt);
      } else {
        setErrorKind("network");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [matchId, nickname, playbackPlatform, playbackMode, mapName, lessonId, activePlayedAt, resetTelemetryState]);

  // Seek after data arrives, or when another scene is selected; never fetch again for a seek.
  useEffect(() => {
    if (!events.length || maxTimeMs <= 0 || startTimeMs === null || !Number.isFinite(startTimeMs)) return;
    setCurrentTimeMs(Math.max(0, Math.min(startTimeMs, maxTimeMs)));
    setIsPlaying(false);
  }, [events, maxTimeMs, startTimeMs, setCurrentTimeMs]);

  useEffect(() => {
    const retention = getMatchDetailRetention(activePlayedAt);
    if (retention.status === "expired") {
      resetTelemetryState();
      setError(MATCH_DETAIL_EXPIRED_MESSAGE);
      setErrorCode(MATCH_DETAIL_EXPIRED_CODE);
      setErrorKind("expired");
      setExpiresAt(retention.expiresAt);
      return;
    }
    const controller = new AbortController();
    telemetryRequestRef.current = controller;
    void fetchTelemetry(playbackMode === "full", controller);
    return () => {
      controller.abort();
      if (telemetryRequestRef.current === controller) telemetryRequestRef.current = null;
    };
  }, [activePlayedAt, fetchTelemetry, playbackMode, resetTelemetryState, retryCount]);

  useEffect(() => {
    const retention = getMatchDetailRetention(activePlayedAt);
    if (retention.status !== "available" || !retention.expiresAt) return;
    const delay = Date.parse(retention.expiresAt) - Date.now();
    if (delay <= 0) return;
    const timer = window.setTimeout(() => {
      telemetryRequestRef.current?.abort();
      telemetryRequestRef.current = null;
      resetTelemetryState();
      setError(MATCH_DETAIL_EXPIRED_MESSAGE);
      setErrorCode(MATCH_DETAIL_EXPIRED_CODE);
      setErrorKind("expired");
      setExpiresAt(retention.expiresAt);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [activePlayedAt, resetTelemetryState]);

  useEffect(() => {
    if (!isPlaying) {
      if (timerRef.current) cancelAnimationFrame(timerRef.current);
      return;
    }
    const clock = startReplayClock(() => performance.now());
    const loop = () => {
      const now = performance.now();
      const deltaMs = clock.elapsed(now);
      const nextTime = advanceReplayTime(playheadRef.current.timeMs + deltaMs * playbackSpeed, maxTimeMs, loopRange);
      const reachedEnd = nextTime >= maxTimeMs;
      playheadRef.current = { timeMs: nextTime, states: advanceRef.current(nextTime) };
      if (reachedEnd || now - lastUiCommitRef.current >= PLAYBACK_UI_INTERVAL_MS) {
        lastUiCommitRef.current = now;
        setUiTimeMs(nextTime);
        setCurrentStates(playheadRef.current.states);
      }
      if (reachedEnd) {
        setIsPlaying(false);
        return;
      }
      timerRef.current = requestAnimationFrame(loop);
    };
    timerRef.current = requestAnimationFrame(loop);
    return () => {
      clock.stop();
      if (timerRef.current) cancelAnimationFrame(timerRef.current);
      // 멈추거나 배속이 바뀔 때 마지막 재생 시각을 UI에 그대로 반영한다.
      setUiTimeMs(playheadRef.current.timeMs);
      setCurrentStates(playheadRef.current.states);
    };
  }, [isPlaying, playbackSpeed, maxTimeMs, loopRange]);

  const vehicleGroups = useMemo(() => inferVehicleGroups(events, metersPerUnit(mapName)), [events, mapName]);
  const advancePlayhead = useCallback((currentTimeMs: number): Record<string, PlayerState> => {
    if (events.length === 0) return {};

    // 고배속에서도 순방향은 마지막 처리 지점부터 읽는다. 되감기만 처음부터 재구성한다.
    if (currentTimeMs < lastProcessedTimeRef.current) {
      statesRef.current = {};
      lastEventIndexRef.current = 0;
      historyPosRef.current = {};
      futurePosRef.current = {};
    }

    const states = statesRef.current;
    const evs = events as any[];
    let i = lastEventIndexRef.current;

    while (i < evs.length && evs[i].relativeTimeMs <= currentTimeMs) {
      const ev = evs[i];
      if (ev.type === "recall_pending" || ev.type === "landing") { i++; continue; }
      const involved = new Set<string>();
      if (typeof ev.name === "string") involved.add(ev.name);
      if (typeof ev.victim === "string") involved.add(ev.victim);
      if (typeof ev.attacker === "string") involved.add(ev.attacker);
      if (Array.isArray(ev.assistants)) {
        ev.assistants.forEach((a: any) => {
          const aName = typeof a === "string" ? a : a.name;
          if (typeof aName === "string") involved.add(aName);
        });
      }

      involved.forEach(rawName => {
        if (typeof rawName !== "string") return;
        const pname = normalizePlayerName(rawName);
        if (!pname) return;
        
        if (!states[pname] && (!ev.isSystem || ev.victim === rawName)) {
          const isEnemy = !teamNames.map(t => normalizePlayerName(t)).includes(pname);
          const teamId = resolveEventTeamId(ev, rawName, isEnemy);
          states[pname] = { 
            name: rawName, 
            accountId: ev.character?.accountId || ev.accountId,
            x: -9999, y: -9999, isDead: false, isGroggy: false, isInVehicle: false, 
            health: 100, kills: 0, assists: 0, teamId: teamId ?? (isEnemy ? UNKNOWN_ENEMY_TEAM_ID : 999),
            color: isEnemy ? enemyTeamColor(teamId ?? UNKNOWN_ENEMY_TEAM_ID) : squadColor(teamNames, rawName),
            isEnemy: isEnemy
          };
        }
        const s = states[pname];
        if (!s) return;
        if (ev.type === "position" && ev.name === rawName) {
          if (s.awaitingPosition && (ev.health === 0 || (!ev.x && !ev.y))) return;
          s.x = ev.x; s.y = ev.y; s.health = ev.health ?? s.health; s.lastUpdateMs = ev.relativeTimeMs;
          historyPosRef.current[pname] = { x: ev.x, y: ev.y, time: ev.relativeTimeMs };
          delete futurePosRef.current[pname];

          // 🎯 차량 동승 유령 버그 해결: LogPlayerPosition 이벤트의 vehicleId 존재 여부에 맞춰 실시간 상태 보정
          if (s.awaitingPosition) s.returnedAtMs = ev.relativeTimeMs;
          s.awaitingPosition = false;
          if (ev.vehicleId) {
            s.isInVehicle = true;
            s.vehicleId = ev.vehicleId;
            s.vehicleUniqueId = ev.vehicleUniqueId ?? vehicleGroups.get(ev);
          } else {
            s.isInVehicle = false;
            s.vehicleId = undefined;
            s.vehicleUniqueId = undefined;
          }
        } else if (ev.type === "ride" && ev.name === rawName) {
          s.isInVehicle = true; s.vehicleId = ev.vehicle; s.vehicleUniqueId = ev.vehicleUniqueId ?? vehicleGroups.get(ev);
        } else if (ev.type === "leave" && ev.name === rawName) {
          s.isInVehicle = false; s.vehicleId = undefined; s.vehicleUniqueId = undefined;
        } else if (ev.type === "kill" || ev.type === "groggy") {
          if (ev.victim === rawName) {
            if (ev.type === "kill") {
              s.isInVehicle = false; s.vehicleId = undefined; s.vehicleUniqueId = undefined;
              if (!s.isDead) s.deaths = (s.deaths ?? 0) + 1;
              s.awaitingPosition = false; s.isDead = true; s.isGroggy = false; s.health = 0; s.lastDeathMs = ev.relativeTimeMs;
              s.deathX = ev.victimX || s.x || 0; s.deathY = ev.victimY || s.y || 0;
            } else {
              s.isGroggy = true; s.isDead = false; s.health = 0;
            }
          }
          if (ev.attacker === rawName) {
            if (ev.type === "kill") s.kills = (s.kills || 0) + 1;
          }
          if (ev.assistants && Array.isArray(ev.assistants)) {
            const isAsst = ev.assistants.some((a: any) => {
              if (typeof a === "string") return a.trim().toLowerCase() === pname;
              const aName = (a.name || "").trim().toLowerCase();
              const aId = a.accountId || a.playerId;
              return aName === pname || (aId && aId === s.accountId);
            });
            if (isAsst) s.assists = (s.assists || 0) + 1;
          }
        } else if ((ev.type === "revive" || ev.type === "create") && (ev.victim === rawName || ev.name === rawName)) {
          if (ev.type === "create" && s.isDead) s.awaitingPosition = true;
          s.isGroggy = false; s.isDead = false; if (ev.type === "revive") s.health = 10;
        }
      });
      i++;
    }

    lastEventIndexRef.current = i;
    lastProcessedTimeRef.current = currentTimeMs;

    const interpolatedStates: Record<string, PlayerState> = {};
    for (const pname in states) {
      const s = { ...states[pname] };
      if (!s.isDead) {
        if (!Object.hasOwn(futurePosRef.current, pname)) {
          // null은 현재 경기의 남은 구간에 위치 표본이 없다는 뜻이다.
          futurePosRef.current[pname] = null;
          for (let j = i; j < evs.length; j++) {
            const nextEv = evs[j];
            if (nextEv.type === "position" && (nextEv.name || "").trim().toLowerCase() === pname) {
              futurePosRef.current[pname] = { x: nextEv.x, y: nextEv.y, time: nextEv.relativeTimeMs };
              break;
            }
          }
        }
        const p = historyPosRef.current[pname];
        const n = futurePosRef.current[pname];
        if (p && n && p.time < n.time && n.time - p.time <= MAX_POSITION_INTERPOLATION_GAP_MS && p.time <= currentTimeMs && n.time > currentTimeMs) {
          const ratio = (currentTimeMs - p.time) / (n.time - p.time);
          s.x = p.x + (n.x - p.x) * ratio;
          s.y = p.y + (n.y - p.y) * ratio;
          // 체력은 피격 시점 이전에 줄어 보이지 않도록 보간하지 않고 마지막 관측값을 유지한다.
        }
      }
      interpolatedStates[pname] = s;
    }

    return interpolatedStates;
  }, [events, teamNames, vehicleGroups]);

  useEffect(() => {
    advanceRef.current = advancePlayhead;
    commitPlayhead(playheadRef.current.timeMs);
  }, [advancePlayhead, commitPlayhead]);

  return {
    correctMap: correction?.match === matchId ? correction?.map : null, events,
    teammates,
    teamNames,
    zoneEvents,
    loading,
    error,
    errorCode,
    errorKind,
    retry: canRetry ? () => setRetryCount(count => count + 1) : undefined,
    expiresAt,
    isPlaying,
    setIsPlaying,
    loopRange, setLoopRange,
    playbackSpeed,
    setPlaybackSpeed,
    currentTimeMs,
    setCurrentTimeMs,
    maxTimeMs, squadWipeMs,
    currentStates,
    playheadRef,
    isFullMode,
  };
}
