import React, { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import L from "leaflet";
import Sidebar from "../Sidebar";
import MobileBottomSheet from "./MobileBottomSheet";
import { normalizeReplayZoneEvents, zoneShrinking } from "@/lib/replay/replay3dHelpers";
import MapView from "./MapView";
import { X, Hammer, Map as MapIcon, Crosshair, SlidersHorizontal, Menu, Flame, MapPin, ShieldCheck, Target } from 'lucide-react';
import type { MapTab, MapMarker, AuthUser, PendingVehicle } from "../../types/map";
import { useTelemetry } from "../../hooks/useTelemetry";
import { collectTeamEngagements, findFightStarts, recentOpponents } from "../../lib/replay/replayEngagements";
import { findSquadWipeMs, liteReplayEndMs, shouldOfferFullMatch, shouldWarmFullMatch } from "../../lib/replay/replayContinuation";
import { metersPerUnit } from "../../lib/replay/replayCamera";
import getApiUrl from "../../lib/api-config";
import { collectMatchPlayerNames } from "../../lib/replay/replayInterpolation";
import { REPLAY_SPEEDS } from "@/hooks/useReplayKeys";
import { visibleFollow, readReplayView, replayViewUrl, setReplayMoment } from "@/lib/pubg-analysis/replay3dRequest";
import { resolve3DMapCapability } from "@/lib/replay/mapCapabilities";
import TelemetryPlayer from "./TelemetryPlayer";
import KillFeed from "./KillFeed";
import HomeNotice from "./HomeNotice";
import { TelemetrySidebar } from "./telemetry/TelemetrySidebar";
import { BgmsIcon } from "@/components/common/BgmsIcon";
import { InlineIconLabel } from "@/components/common/InlineIconLabel";
import { SimulatorPanel } from "./SimulatorPanel";
import { HeatmapLegend } from "./HeatmapLegend";
import { HoldSpotsLegend } from "./HoldSpotsLayer";
import { resolveMapIdFromSlug } from "@/lib/map-ids";
import type { HoldSpotFilter, HoldSpotResponse } from "@/lib/hold-spots/snapshot";
import holdSpotsStyles from "./HoldSpotsLayer.module.css";
import type { TelemetryMode, TelemetryPlatform } from "../../lib/pubg-analysis/telemetryIdentity";
import { parseReplayStartMs } from "../../lib/pubg-analysis/replay3dRequest";
import { getRankerLesson, lessonMatchesReplay, type RankerScene } from "../../lib/learn/lessons";
import RankerReplayGuide from "../learn/RankerReplayGuide";
import AdSenseBanner from "@/components/ads/AdSenseBanner";
import { ADSENSE_SLOTS } from "@/lib/ads/adsenseUnits";

interface MapShellProps {
  activeMapId: string;
  currentMap: MapTab | undefined;
  bounds: [[number, number], [number, number]];
  visibleVehicles: MapMarker[];
  icons: Record<string, L.DivIcon>;
  imageHeight: number;
  imageWidth: number;
  isMobile: boolean;
  isSidebarOpen: boolean;
  filters: Record<string, boolean>;
  onSetSidebarOpen: (isOpen: boolean) => void;
  onToggleFilter: (id: string) => void;
  onGetCount: (id: string) => number;
  currentUser: AuthUser | null;
  isAdmin?: boolean;
  pendingVehicles: PendingVehicle[];
}

const getDistanceToLineSegment = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) => {
  const A = px - x1; const B = py - y1; const C = x2 - x1; const D = y2 - y1;
  const dot = A * C + B * D; const lenSq = C * C + D * D;
  const param = lenSq !== 0 ? dot / lenSq : -1;
  let xx, yy;
  if (param < 0) { xx = x1; yy = y1; }
  else if (param > 1) { xx = x2; yy = y2; }
  else { xx = x1 + param * C; yy = y1 + param * D; }
  const dx = px - xx; const dy = py - yy;
  return Math.sqrt(dx * dx + dy * dy);
};

// 재생 식별 오류 시 넘기는 빈 값. 매 렌더 새 객체를 만들지 않도록 고정한다.
const NO_ITEMS: never[] = [];
const NO_STATES: Record<string, never> = {};

const formatTime = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toString().padStart(2, "0")}`;
};

// 꿀자리 NEW 표시: 도구 메뉴를 열면 도구 배지, 꿀자리를 켜면 항목 배지가 사라진다. 기간이 지나면 모두에게 숨긴다.
const HOLD_SPOTS_NEW_UNTIL = Date.parse("2027-01-15T00:00:00+09:00");
const HOLD_SPOTS_NEW_KEYS = { tools: "bgms_new_hold_spots_v1_tools", item: "bgms_new_hold_spots_v1_item" } as const;
type HoldSpotsNewKey = keyof typeof HOLD_SPOTS_NEW_KEYS;

function readNewBadge(key: HoldSpotsNewKey): boolean {
  if (Date.now() >= HOLD_SPOTS_NEW_UNTIL) return false;
  try {
    return localStorage.getItem(HOLD_SPOTS_NEW_KEYS[key]) !== "seen";
  } catch {
    return true;
  }
}

function markNewBadgeSeen(key: HoldSpotsNewKey) {
  try {
    localStorage.setItem(HOLD_SPOTS_NEW_KEYS[key], "seen");
  } catch {
    // 저장소를 쓸 수 없으면 다음에도 NEW가 보일 뿐이다.
  }
}

function NewBadge({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`pointer-events-none rounded-full bg-emerald-400 px-1.5 py-px text-[9px] font-black leading-[14px] tracking-tight text-slate-950 shadow ${className}`}>
      NEW
    </span>
  );
}

const MapShell = memo(({
    activeMapId, currentMap, bounds, visibleVehicles, icons, imageHeight, imageWidth,
    isMobile, isSidebarOpen, filters, onSetSidebarOpen, onToggleFilter, onGetCount,
    currentUser, isAdmin, pendingVehicles,
  }: MapShellProps) => {
    const router = useRouter();
    const searchParams = useSearchParams();
    const playbackId = searchParams?.get("playback") || null;
    const playbackNickname = searchParams?.get("nickname") || null;
    const playbackPlatformParam = searchParams?.get("platform") || null;
    const playbackModeParam = searchParams?.get("mode") ?? null;
    const playbackPlatform: TelemetryPlatform | null =
      playbackPlatformParam === "steam" || playbackPlatformParam === "kakao"
        ? playbackPlatformParam
        : null;
    const playbackMode: TelemetryMode | null = playbackModeParam === null
      ? "lite"
      : playbackModeParam === "lite" || playbackModeParam === "full"
        ? playbackModeParam
        : null;
    const lessonId = searchParams?.get("lesson") ?? undefined;
    const candidateLesson = getRankerLesson(lessonId);
    const rankerLesson = candidateLesson && lessonMatchesReplay(candidateLesson, {
      matchId: playbackId, nickname: playbackNickname, platform: playbackPlatform,
      mode: playbackMode, mapName: activeMapId,
    }) ? candidateLesson : undefined;
    const selectedSceneId = searchParams?.get("scene") ?? rankerLesson?.scenes[0].id ?? null;
    const requestedStartMs = parseReplayStartMs(searchParams?.get("t") ?? null)
      ?? (rankerLesson ? (rankerLesson.scenes.find(scene => scene.id === selectedSceneId) ?? rankerLesson.scenes[0]).startSeconds * 1000 : null);
    const playbackIdentityError = playbackId && !playbackNickname
      ? "리플레이 nickname이 누락되었습니다."
      : playbackId && !playbackPlatform
        ? "리플레이 platform이 누락되었거나 지원되지 않습니다."
        : playbackId && !playbackMode
          ? "리플레이 mode가 지원되지 않습니다."
          : null;
    
    const {
      correctMap, events: telemetryEvents, loading: telemetryLoading, error: telemetryError, retry: retryTelemetry,
      isPlaying, setIsPlaying, playbackSpeed, setPlaybackSpeed, loopRange, setLoopRange,
      currentTimeMs, setCurrentTimeMs, maxTimeMs, currentStates, playheadRef, teamNames, zoneEvents,
      isFullMode
    } = useTelemetry(playbackId, playbackNickname, playbackPlatform, playbackMode, activeMapId, requestedStartMs, lessonId);
    useEffect(() => {
      if (correctMap && playbackId && correctMap.toLowerCase() !== activeMapId.toLowerCase()) {
        router.replace(`/maps/${correctMap.toLowerCase()}?${searchParams?.toString() ?? ""}`, { scroll: false });
      }
    }, [activeMapId, correctMap, playbackId, router, searchParams]);
    const safeTelemetryEvents = playbackIdentityError ? NO_ITEMS : telemetryEvents;
    const safeCurrentStates = playbackIdentityError ? NO_STATES : currentStates;
    const safeTeamNames = playbackIdentityError ? NO_ITEMS : teamNames;
    const safeZoneEvents = playbackIdentityError ? NO_ITEMS : zoneEvents;

    const [activeMode, setActiveMode] = useState<"none" | "mortar" | "flight" | "report" | "simulate">("none");
    const [isMortarDisclaimerOpen, setIsMortarDisclaimerOpen] = useState(false);
    const [mortarPoints, setMortarPoints] = useState<L.LatLng[]>([]);
    const [flightPoints, setFlightPoints] = useState<L.LatLng[]>([]);
    const [reportLocation, setReportLocation] = useState<L.LatLng | null>(null);

    // 시뮬레이터 전용 상태 추가
    const [simulatorStep, setSimulatorStep] = useState(0);
    const [simulatorPhases, setSimulatorPhases] = useState<L.LatLng[]>([]);
    const [isVehicleFilterOn, setIsVehicleFilterOn] = useState(false);
    const [isGridOn, setIsGridOn] = useState(true);
    const [isHotDropOn, setIsHotDropOn] = useState(false);
    const [showHoldSpots, setShowHoldSpots] = useState(searchParams?.get("layer") === "hold_spots");
    const holdSpotMap = resolveMapIdFromSlug(activeMapId);
    const supportsHoldSpots = holdSpotMap !== null && !playbackId;
    const isHoldSpotsOn = supportsHoldSpots && showHoldSpots;
    const displayHoldSpots = isHoldSpotsOn && activeMode === "none";
    const [holdSpotFilter, setHoldSpotFilter] = useState<HoldSpotFilter>({ size: 4, mode: "auto" });
    const holdSpotKey = `${holdSpotMap}|${holdSpotFilter.size}|${holdSpotFilter.mode}`;
    const [holdSpots, setHoldSpots] = useState<{ map: string; data: HoldSpotResponse; error: boolean }>();
    const mapHoldSpots = holdSpots?.map === holdSpotKey ? holdSpots : undefined;
    useEffect(() => {
      if (!displayHoldSpots || !holdSpotMap) return;
      const request = new AbortController();
      fetch(`/api/pubg/hold-spots?map=${holdSpotMap}&size=${holdSpotFilter.size}&mode=${holdSpotFilter.mode}`, { signal: request.signal })
        .then((response): Promise<HoldSpotResponse> => {
          if (!response.ok) throw new Error("Hold-spot request failed");
          return response.json();
        })
        .then((data) => {
          if (!request.signal.aborted) setHoldSpots({ map: holdSpotKey, data, error: false });
        })
        .catch(() => {
          if (!request.signal.aborted) setHoldSpots({ map: holdSpotKey, data: null, error: true });
        });
      return () => request.abort();
    }, [displayHoldSpots, holdSpotMap, holdSpotKey, holdSpotFilter]);

    const [newBadges, setNewBadges] = useState({ tools: false, item: false });
    useEffect(() => {
      // 링크로 꿀자리를 켜고 들어온 사용자는 이미 본 것으로 본다.
      if (showHoldSpots) {
        markNewBadgeSeen("tools");
        markNewBadgeSeen("item");
      }
      setNewBadges({ tools: readNewBadge("tools"), item: readNewBadge("item") });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 첫 화면에서 한 번만 읽는다.
    }, []);
    const seeNewBadge = (key: HoldSpotsNewKey) => {
      if (!newBadges[key]) return;
      markNewBadgeSeen(key);
      setNewBadges((badges) => ({ ...badges, [key]: false }));
    };
    const toggleToolMenu = () => {
      if (!isMenuOpen) seeNewBadge("tools");
      setIsMenuOpen(!isMenuOpen);
    };

    const toggleHoldSpots = () => {
      if (!showHoldSpots) seeNewBadge("item");
      setShowHoldSpots((visible) => !visible);
      if (mapHoldSpots?.error) setHoldSpots(undefined);
      setIsHotDropOn(false);
    };
    const toggleHotDrop = () => {
      setIsHotDropOn((visible) => !visible);
      setShowHoldSpots(false);
    };
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const teamToggle = useRef<HTMLButtonElement>(null);
    const teamPanel = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (!playbackId || !isMobile || !isMenuOpen) return;
      const trigger = teamToggle.current;
      teamPanel.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
      const close = (event: KeyboardEvent) => {
        if (event.key === "Escape") setIsMenuOpen(false);
        if (["ArrowLeft", "ArrowRight", " ", "?"].includes(event.key)) event.stopPropagation();
        if (event.key !== "Tab") return;
        const items = Array.from(teamPanel.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex="0"]'
        ) ?? []).filter(el => el.getClientRects().length > 0);
        const first = items[0], last = items.at(-1);
        if (document.activeElement === (event.shiftKey ? first : last) ||
          !teamPanel.current?.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus({ preventScroll: true });
        }
      };
      document.addEventListener("keydown", close);
      return () => {
        document.removeEventListener("keydown", close);
        trigger?.focus({ preventScroll: true });
      };
    }, [playbackId, isMobile, isMenuOpen]);
    const [showZone, setShowZone] = useState(true);
    const [showCombatDots, setShowCombatDots] = useState(false);
    const [showShotDots, setShowShotDots] = useState(true);
    const [hiddenPlayers, setHiddenPlayers] = useState<string[]>([]);
    // false는 자동 표시(아군·따라가는 선수·최근 교전 상대), true는 전원 표시다.
    const [showPlayerNames, setShowPlayerNames] = useState(false);
    const [showFlightPath, setShowFlightPath] = useState(true);
    // 인지 범위는 추정 표시라 기본으로 끄고, 자동 줌은 따라가기를 켰을 때만 동작하므로 기본으로 켠다.
    const [showVision, setShowVision] = useState(false);
    const [autoZoom, setAutoZoom] = useState(true);
    const cancelAutoZoom = useCallback(() => setAutoZoom(false), []);
    const [followPlayer, setFollowPlayer] = useState<string | null>(null);
    const cancelFollow = useCallback(() => setFollowPlayer(null), []);
    // 다른 선수를 고르면 직접 줌으로 꺼졌던 자동 줌을 다시 켠다.
    const changeFollowPlayer = useCallback((name: string | null) => {
      setFollowPlayer(name);
      if (name) {
        setHiddenPlayers(prev => visibleFollow(prev, name));
        setAutoZoom(true);
      }
    }, []);
    // Canvas는 playheadRef로 매 프레임 그리므로, 이 객체는 UI 갱신 주기(약 250ms)에만 바뀌게 고정한다.
    const isTelemetryActive = !!playbackId && !playbackIdentityError;
    const viewQuery = searchParams?.toString() ?? "";
    const view = useMemo(() => readReplayView(viewQuery, maxTimeMs), [viewQuery, maxTimeMs]);
    const sampledZones = useMemo(() => normalizeReplayZoneEvents(safeZoneEvents), [safeZoneEvents]);
    const centerReader = useRef<(() => { lat: number; lng: number }) | null>(null);
    useEffect(() => {
      if (!playbackId || !safeTelemetryEvents.length) return;
      setHiddenPlayers(visibleFollow(view.hidden, new URLSearchParams(viewQuery).get("follow") ?? (rankerLesson ? null : playbackNickname)));
      setShowZone(view.zone);
      setLoopRange(view.loop);
    }, [playbackId, safeTelemetryEvents, view, setLoopRange, viewQuery, rankerLesson, playbackNickname]);
    const telemetryData = useMemo(() => ({
      centerReader, initialCenter: view.center,
      isActive: isTelemetryActive, isPlaying, playbackSpeed, playheadRef: isTelemetryActive ? playheadRef : undefined,
      mapName: activeMapId || "Erangel", events: safeTelemetryEvents, currentTimeMs, currentStates: safeCurrentStates,
      teamNames: safeTeamNames, zoneEvents: safeZoneEvents, sampledZones, showZone, showCombatDots, showShotDots, hiddenPlayers, showPlayerNames, showFlightPath,
      nickname: playbackNickname, followPlayer, onFollowCancel: cancelFollow, showVision, autoZoom, onAutoZoomCancel: cancelAutoZoom,
    }), [
      view.center, isTelemetryActive, isPlaying, playbackSpeed, playheadRef, activeMapId, safeTelemetryEvents, currentTimeMs, safeCurrentStates,
      safeTeamNames, safeZoneEvents, sampledZones, showZone, showCombatDots, showShotDots, hiddenPlayers, showPlayerNames, showFlightPath,
      playbackNickname, followPlayer, cancelFollow, showVision, autoZoom, cancelAutoZoom,
    ]);
    const teamEngagements = useMemo(
      () => collectTeamEngagements(safeTelemetryEvents, safeTeamNames),
      [safeTelemetryEvents, safeTeamNames],
    );
    const deathMs = useMemo(() => {
      const name = playbackNickname?.trim().toLowerCase();
      if (!name) return undefined;
      return safeTelemetryEvents.findLast(ev => ev.type === "kill" && ev.victim?.trim().toLowerCase() === name)?.relativeTimeMs;
    }, [safeTelemetryEvents, playbackNickname]);
    const fightStarts = useMemo(() => findFightStarts(teamEngagements), [teamEngagements]);


    // lite는 아군 전멸 30초 뒤에서 끝난다. 끝까지 오면 같은 시각부터 full로 경기 끝까지 이어 본다.
    const squadWipeMs = useMemo(
      () => (playbackMode === "lite" ? findSquadWipeMs(safeTelemetryEvents, safeTeamNames) : null),
      [playbackMode, safeTelemetryEvents, safeTeamNames],
    );
    // 전멸 뒤 lite에는 다른 선수의 부활 이벤트만 드문드문 남으므로 타임라인은 "전멸 + 30초"에서 끝낸다.
    const replayEndMs = liteReplayEndMs(playbackMode, squadWipeMs, maxTimeMs);
    const reachedLiteEnd = !loopRange && !rankerLesson && shouldOfferFullMatch({ mode: playbackMode, squadWipeMs, currentTimeMs, maxTimeMs });
    useEffect(() => {
      if (!reachedLiteEnd) return;
      if (isPlaying) setIsPlaying(false);
      // 종료 허용 구간에서 멈춰도 다음 재생이 처음부터 시작되도록 끝에 맞춘다.
      if (currentTimeMs !== replayEndMs) setCurrentTimeMs(replayEndMs);
    }, [reachedLiteEnd, isPlaying, setIsPlaying, currentTimeMs, replayEndMs, setCurrentTimeMs]);
    const [isFullMatchOfferDismissed, setIsFullMatchOfferDismissed] = useState(false);
    const offerFullMatch = reachedLiteEnd && !isPlaying && !isFullMatchOfferDismissed;
    const warmedFullMatchRef = useRef<string | null>(null);
    useEffect(() => {
      if (!playbackId || !playbackNickname || !playbackPlatform) return;
      if (!shouldWarmFullMatch({ mode: playbackMode, squadWipeMs, currentTimeMs, maxTimeMs })) return;
      const key = `${playbackPlatform}:${playbackId}:${playbackNickname}`;
      if (warmedFullMatchRef.current === key) return;
      warmedFullMatchRef.current = key;
      // 응답 본문은 쓰지 않는다. 서버가 full 리플레이를 미리 만들어 두게 하는 요청이다.
      const query = new URLSearchParams({ matchId: playbackId, nickname: playbackNickname, platform: playbackPlatform, mode: "full" });
      void fetch(getApiUrl(`/api/pubg/telemetry?${query.toString()}`), { cache: "no-store" }).catch(() => undefined);
    }, [playbackId, playbackNickname, playbackPlatform, playbackMode, squadWipeMs, currentTimeMs, maxTimeMs]);
    useEffect(() => {
      setIsFullMatchOfferDismissed(false);
    }, [playbackId, playbackNickname, playbackMode]);
    const continueFullMatch = () => {
      const query = new URLSearchParams(searchParams?.toString() || "");
      query.set("mode", "full");
      setReplayMoment(query, Math.min(playheadRef.current.timeMs, replayEndMs), playbackSpeed, followPlayer, {
        center: centerReader.current?.(), hidden: hiddenPlayers, zone: showZone, loop: loopRange,
      });
      router.replace(`/maps/${activeMapId.toLowerCase()}?${query.toString()}`, { scroll: false });
    };
    const engagedOpponents = useMemo(() => recentOpponents(teamEngagements, currentTimeMs), [teamEngagements, currentTimeMs]);
    // 생존 수는 경기 시작 뒤 위치가 있는 실제 참가자만 센다(대기실 이탈자·가상 이름 제외).
    const matchPlayerNames = useMemo(() => collectMatchPlayerNames(safeTelemetryEvents), [safeTelemetryEvents]);
    const matchStates = useMemo(() => Object.fromEntries(Object.entries(safeCurrentStates)
      .filter(([, p]: [string, any]) => matchPlayerNames.has(String(p.name || "").trim().toLowerCase()))), [safeCurrentStates, matchPlayerNames]);
    const observed = Object.values(matchStates);
    const alivePlayers = observed.filter((p: any) => !p.isDead);
    // 아직 첫 위치가 없는 참가자도 명단에는 포함한다. 팀 수는 관측이 끝난 뒤 표시한다.
    const aliveCount = matchPlayerNames.size - (observed.length - alivePlayers.length);
    const aliveTeams = new Set(alivePlayers.map((p: any) => p.teamId)).size;
    const [isInstructionDismissed, setIsInstructionDismissed] = useState(false);

    const selectLessonScene = (scene: RankerScene) => {
      setIsPlaying(false);
      setCurrentTimeMs(Math.min(scene.startSeconds * 1000, maxTimeMs));
      const query = new URLSearchParams(searchParams?.toString());
      query.set("scene", scene.id);
      query.set("t", String(scene.startSeconds));
      router.replace(`/maps/${activeMapId.toLowerCase()}?${query}`, { scroll: false });
      if (isMobile) setIsMenuOpen(false);
    };

    // Reset instruction dismissal when activeMode changes
    useEffect(() => {
      setIsInstructionDismissed(false);
    }, [activeMode]);

    // follow=는 사용자가 직접 추적을 끈 상태다. 생략한 일반 전적 링크만 검색 선수를 따라간다.
    const requestedFollow = (searchParams?.get("follow") ?? (rankerLesson ? null : playbackNickname))?.trim().toLowerCase();
    const requestedSpeed = Number(searchParams?.get("speed"));
    useEffect(() => {
      if (REPLAY_SPEEDS.includes(requestedSpeed)) setPlaybackSpeed(requestedSpeed);
    }, [requestedSpeed, setPlaybackSpeed]);
    useEffect(() => {
      const found = requestedFollow && safeTelemetryEvents.find(e =>
        e.type === "position" && e.name?.toLowerCase() === requestedFollow);
      setFollowPlayer(found ? found.name ?? null : null);
    }, [playbackId, playbackNickname, requestedFollow, safeTelemetryEvents]);

    const mapScale = metersPerUnit(activeMapId) * 8192 / imageWidth;
    const pxPerMeter = 1 / mapScale;
    const showMarkerAndMortarTools = activeMapId !== "Sanhok";

    const handleModeToggle = (mode: "mortar" | "flight" | "report" | "simulate") => {
      if (mode === "mortar" && activeMode !== "mortar") {
        const accepted = localStorage.getItem("bgms_mortar_disclaimer_accepted") === "true";
        if (!accepted) {
          setIsMortarDisclaimerOpen(true);
          return;
        }
      }
      setActiveMode(activeMode === mode ? "none" : mode);
      setMortarPoints([]); 
      setFlightPoints([]); 
      setIsVehicleFilterOn(false); 
      setReportLocation(null);
      if (mode !== "simulate") {
        setSimulatorStep(0);
        setSimulatorPhases([]);
      }
    };

    const handleAcceptMortarDisclaimer = () => {
      localStorage.setItem("bgms_mortar_disclaimer_accepted", "true");
      setIsMortarDisclaimerOpen(false);
      setActiveMode("mortar");
      setMortarPoints([]); 
      setFlightPoints([]); 
      setIsVehicleFilterOn(false); 
      setReportLocation(null);
    };

    let flightPolygonCoords: [number, number][] = [];
    if (flightPoints.length === 2) {
      const p1 = flightPoints[0]; const p2 = flightPoints[1];
      const radiusPx = 1000 * pxPerMeter; const dx = p2.lng - p1.lng; const dy = p2.lat - p1.lat;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len > 0) {
        const nx = -dy / len; const ny = dx / len;
        flightPolygonCoords = [
          [p1.lat + ny * radiusPx, p1.lng + nx * radiusPx],
          [p2.lat + ny * radiusPx, p2.lng + nx * radiusPx],
          [p2.lat - ny * radiusPx, p2.lng - nx * radiusPx],
          [p1.lat - ny * radiusPx, p1.lng - nx * radiusPx],
        ];
      }
    }

    let displayedVehicles = visibleVehicles;
    if ((activeMode === "flight" || activeMode === "simulate") && flightPoints.length === 2 && isVehicleFilterOn) {
      displayedVehicles = visibleVehicles.filter((v) => {
        const distPx = getDistanceToLineSegment(v.x, v.y, flightPoints[0].lng, flightPoints[0].lat, flightPoints[1].lng, flightPoints[1].lat);
        return distPx <= 1000 && !(v.type === "Key" || v.type === "SecretRoom" || v.type === "SecurityCard");
      });
    }

    return (
      <div className="flex w-full h-full overflow-hidden">
        {/* 리플레이 중에는 고젠 지도용 카테고리 필터를 숨겨 지도 폭을 넓힌다. */}
        {!isMobile ? (!playbackId &&
          <Sidebar isOpen={isSidebarOpen} setIsOpen={onSetSidebarOpen} mapLabel={currentMap?.label || "지도"} activeMapId={activeMapId} filters={filters} toggleFilter={onToggleFilter} getCount={onGetCount} />
        ) : (
          <MobileBottomSheet isOpen={isSidebarOpen} setIsOpen={onSetSidebarOpen} mapLabel={currentMap?.label || "지도"} activeMapId={activeMapId} filters={filters} toggleFilter={onToggleFilter} getCount={onGetCount} />
        )}

        <div className="flex-1 flex overflow-hidden relative bg-[#0a0a0a]">
          {/* Left: Map Area */}
          <div inert={!!playbackId && isMobile && isMenuOpen} className="flex-1 flex flex-col relative min-w-0">
            <HomeNotice />

            {/* 구형 상태바 제거됨 */}

            {/* UI Overlay Buttons */}
            {/* UI Overlay Buttons */}
            {!playbackId && (
              <>
                {isMobile ? (
                  // Mobile compact layout
                  <div className="absolute z-[1000] bottom-[72px] left-6 right-6 pointer-events-none flex flex-col gap-3 safe-bottom">
                    {isMenuOpen && (
                      <div className="pointer-events-auto w-full bg-black/90 backdrop-blur-xl border border-white/10 rounded-2xl px-2 py-3 shadow-[0_12px_40px_rgba(0,0,0,0.6)] flex justify-around items-center gap-1 animate-in slide-in-from-bottom-4 duration-300">
                        {/* 꿀자리 */}
                        {supportsHoldSpots && <button
                          type="button"
                          onClick={toggleHoldSpots}
                          aria-pressed={isHoldSpotsOn}
                          className={`relative flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${isHoldSpotsOn ? "text-emerald-300 font-bold" : "text-gray-400"}`}
                        >
                          {newBadges.item && <NewBadge className="absolute -top-2 left-1/2 ml-1" />}
                          <ShieldCheck size={18} strokeWidth={2.5} className={isHoldSpotsOn ? "text-emerald-300" : ""} />
                          <span className="text-[10px] tracking-tight">꿀자리<span className="sr-only">{newBadges.item ? " 새 기능" : ""}</span></span>
                        </button>}

                        {/* 핫드랍 */}
                        <button 
                          onClick={toggleHotDrop}
                          className={`flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${isHotDropOn ? "text-orange-500 font-bold" : "text-gray-400"}`}
                        >
                          <Flame size={18} strokeWidth={2.5} className={isHotDropOn ? "animate-pulse text-orange-500" : ""} />
                          <span className="text-[10px] tracking-tight">핫드랍</span>
                        </button>
                        
                        {/* 그리드 */}
                        <button 
                          onClick={() => setIsGridOn(!isGridOn)} 
                          className={`flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${isGridOn ? "text-[#F2A900] font-bold" : "text-gray-400"}`}
                        >
                          <MapIcon size={18} strokeWidth={2.5} className={isGridOn ? "text-[#F2A900]" : ""} />
                          <span className="text-[10px] tracking-tight">그리드</span>
                        </button>
                        
                        {/* 시뮬레이터 */}
                        <button 
                          onClick={() => handleModeToggle("simulate")} 
                          className={`flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${activeMode === "simulate" ? "text-blue-400 font-bold" : "text-gray-400"}`}
                        >
                          <Target size={18} strokeWidth={2.5} className={activeMode === "simulate" ? "text-blue-400" : ""} />
                          <span className="text-[10px] tracking-tight">시뮬</span>
                        </button>
                        
                        {/* 박격포 */}
                        {showMarkerAndMortarTools && <button
                          onClick={() => handleModeToggle("mortar")} 
                          className={`flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${activeMode === "mortar" ? "text-red-500 font-bold" : "text-gray-400"}`}
                        >
                          <Crosshair size={18} strokeWidth={2.5} className={activeMode === "mortar" ? "text-red-500" : ""} />
                          <span className="text-[10px] tracking-tight">박격포</span>
                        </button>}
                        
                        {/* 차량 제보 */}
                        {showMarkerAndMortarTools && <button
                          onClick={() => handleModeToggle("report")} 
                          className={`flex flex-col items-center gap-1.5 flex-1 py-1 rounded-xl transition-all active:scale-90 ${activeMode === "report" ? "text-emerald-400 font-bold" : "text-gray-400"}`}
                        >
                          <MapPin size={18} strokeWidth={2.5} className={activeMode === "report" ? "text-emerald-400" : ""} />
                          <span className="text-[10px] tracking-tight">차량제보</span>
                        </button>}
                      </div>
                    )}
                    <div className="flex justify-between items-center w-full">
                      <button 
                        onClick={() => onSetSidebarOpen(!isSidebarOpen)} 
                        aria-label={isSidebarOpen ? "지도 필터 닫기" : "지도 필터 열기"}
                        aria-expanded={isSidebarOpen}
                        className="pointer-events-auto flex items-center justify-center w-[52px] h-[52px] bg-black/80 backdrop-blur-md border border-white/10 rounded-2xl shadow-2xl active:scale-90 transition-all text-[#F2A900]"
                      >
                        <SlidersHorizontal size={22} strokeWidth={2.5} />
                      </button>
                      <button 
                        onClick={toggleToolMenu}
                        aria-expanded={isMenuOpen}
                        className={`relative pointer-events-auto flex items-center gap-2 px-5 shadow-[0_12px_40px_rgba(0,0,0,0.4)] active:scale-90 transition-all duration-300 border border-white/5 bg-black/80 backdrop-blur-xl h-[52px] rounded-2xl ${isMenuOpen ? "text-red-500 border-red-500/20" : "text-[#F2A900]"}`}
                      >
                        {isMenuOpen ? (
                          <><X size={18} strokeWidth={3} /><span className="font-black uppercase tracking-tight text-xs">닫기</span></>
                        ) : (
                          <><Hammer size={18} strokeWidth={3} /><span className="font-black uppercase tracking-tight text-xs">도구</span>{newBadges.tools && supportsHoldSpots && <><NewBadge className="absolute -top-2 -right-2" /><span className="sr-only">새 기능 있음</span></>}</>
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  // Desktop layout
                  <div className="absolute z-[1000] flex w-full pointer-events-none transition-all top-4 right-4 justify-end">
                    <div className="flex w-full items-start justify-end">
                      {!isSidebarOpen && (
                        <button 
                          onClick={() => onSetSidebarOpen(true)} 
                          aria-label="지도 필터 열기"
                          className="pointer-events-auto absolute left-4 top-0 flex items-center justify-center w-[44px] h-[44px] bg-black/80 backdrop-blur-md border border-white/10 rounded-xl shadow-2xl active:scale-90 transition-all text-white hover:text-[#F2A900] z-[5000]"
                        >
                          <Menu size={22} strokeWidth={2.5} />
                        </button>
                      )}
                      <div className="flex flex-col gap-3 items-end pointer-events-auto">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={toggleToolMenu}
                            aria-expanded={isMenuOpen}
                            className={`relative pointer-events-auto flex items-center gap-2 px-6 shadow-[0_12px_40px_rgba(0,0,0,0.4)] active:scale-90 transition-all duration-300 border border-white/5 ${isMenuOpen ? "bg-red-600 text-white h-[52px] rounded-2xl text-sm" : "bg-black/80 backdrop-blur-xl text-[#F2A900] h-[52px] rounded-2xl text-base"}`}
                          >
                            {isMenuOpen ? (
                              <><X size={18} strokeWidth={3} /><span className="font-black uppercase tracking-tight text-xs">닫기</span></>
                            ) : (
                              <><Hammer size={18} strokeWidth={3} /><span className="font-black uppercase tracking-tight text-xs">지도 도구</span>{newBadges.tools && supportsHoldSpots && <><NewBadge className="absolute -top-2 -right-2" /><span className="sr-only">새 기능 있음</span></>}</>
                            )}
                          </button>
                        </div>
                        {isMenuOpen && (
                          <div className="flex flex-col gap-2.5 items-end animate-in fade-in slide-in-from-bottom-4 duration-300">
                            {supportsHoldSpots && <button
                              type="button"
                              onClick={toggleHoldSpots}
                              aria-pressed={isHoldSpotsOn}
                              className={`relative pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${isHoldSpotsOn ? "bg-emerald-300 text-slate-950 border-emerald-200" : "bg-[#1a1a1a] text-emerald-300 border-emerald-400/30 hover:text-emerald-200"}`}
                            >
                              {newBadges.item && <><NewBadge className="absolute -top-2 -left-2" /><span className="sr-only">새 기능</span></>}
                              <ShieldCheck size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">꿀자리 {isHoldSpotsOn ? "ON" : "OFF"}</span>
                            </button>}
                            <button 
                              onClick={toggleHotDrop}
                              className={`pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border border-white/10 rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${isHotDropOn ? "bg-gradient-to-r from-orange-500 to-red-600 text-white border-orange-400" : "bg-[#1a1a1a] text-orange-500 hover:text-orange-400"}`}
                            >
                              <Flame size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">핫드랍 {isHotDropOn ? "ON" : "OFF"}</span>
                            </button>
                            <button 
                              onClick={() => setIsGridOn(!isGridOn)} 
                              className={`pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border border-white/10 rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${isGridOn ? "bg-[#F2A900] text-black" : "bg-[#1a1a1a] text-[#777]"}`}
                            >
                              <MapIcon size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">그리드 {isGridOn ? "ON" : "OFF"}</span>
                            </button>
                            <button 
                              onClick={() => handleModeToggle("simulate")} 
                              className={`pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border border-blue-500/30 rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${activeMode === "simulate" ? "bg-blue-600 text-white" : "bg-[#1a1a1a] text-blue-400 hover:text-blue-300"}`}
                            >
                              <Target size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">시뮬레이터</span>
                            </button>
                            {showMarkerAndMortarTools && <button
                              onClick={() => handleModeToggle("mortar")} 
                              className={`pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border border-white/10 rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${activeMode === "mortar" ? "bg-[#ea4335] text-white" : "bg-[#1a1a1a] text-[#777]"}`}
                            >
                              <Crosshair size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">박격포</span>
                            </button>}
                            {showMarkerAndMortarTools && <button
                              onClick={() => handleModeToggle("report")} 
                              className={`pointer-events-auto flex items-center gap-2.5 px-5 py-3.5 border border-emerald-500/30 rounded-xl font-black text-xs shadow-2xl transition-all active:scale-95 ${activeMode === "report" ? "bg-emerald-600 text-white border-emerald-500" : "bg-[#1a1a1a] text-emerald-400 hover:text-emerald-300"}`}
                            >
                              <MapPin size={16} strokeWidth={3} />
                              <span className="uppercase tracking-tighter">차량 제보</span>
                            </button>}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            
            <SimulatorPanel 
              activeMode={activeMode}
              currentStep={simulatorStep}
              flightPointsReady={flightPoints.length === 2}
              onNextStep={() => setSimulatorStep(s => s + 1)}
              onPrevStep={() => {
                setSimulatorStep(s => {
                  const nextStep = Math.max(0, s - 1);
                  setSimulatorPhases(prev => prev.slice(0, Math.max(0, nextStep - 1)));
                  return nextStep;
                });
              }}
              onClose={() => handleModeToggle("simulate")}
              onReset={() => {
                setFlightPoints([]);
                setSimulatorStep(0);
                setSimulatorPhases([]);
                setIsVehicleFilterOn(false);
              }}
              isVehicleFilterOn={isVehicleFilterOn}
              setIsVehicleFilterOn={setIsVehicleFilterOn}
              simulatorPhases={simulatorPhases}
            />

            {activeMode !== "none" && !isInstructionDismissed && (
              <div className={`absolute left-1/2 -translate-x-1/2 z-[1000] bg-black/80 backdrop-blur-md text-white px-4 py-2.5 rounded-2xl border border-white/10 shadow-2xl flex flex-col items-center justify-center gap-1.5 pointer-events-auto transition-all w-[calc(100%-2rem)] max-w-md ${isMobile ? 'top-[60px]' : 'top-4'}`}>
                <div className="flex items-start justify-between gap-3 w-full">
                  <span className="text-xs sm:text-sm font-medium leading-tight">
                    {activeMode === "mortar" && (
                      <InlineIconLabel icon="crosshair">[박격포] 지도 위에 내 위치와 타겟 지점을 순서대로 클릭하세요.</InlineIconLabel>
                    )}
                    {activeMode === "simulate" && (
                      <InlineIconLabel icon="activity">[시뮬레이터] 지도를 클릭해 서클 및 가상 경로 지점을 추가하세요.</InlineIconLabel>
                    )}
                    {activeMode === "report" && (
                      <InlineIconLabel icon="alert">[차량 제보] 지도 위에 차량을 제보할 위치를 클릭하세요!</InlineIconLabel>
                    )}
                    {!isMobile && <span className="text-[#F2A900] ml-1.5">(우클릭: 취소)</span>}
                  </span>
                  <button 
                    onClick={() => setIsInstructionDismissed(true)}
                    className="p-1 hover:bg-white/10 rounded-full transition-all active:scale-75 shrink-0"
                    title="닫기"
                  >
                    <X size={14} className="text-gray-400 hover:text-white" />
                  </button>
                </div>
                {activeMode === "mortar" && (
                  <span className="text-[10px] text-gray-400 font-semibold leading-normal w-full text-left sm:text-center">
                    (※ 지형 기반 고도차 참고 데이터로 실제 인게임 수치와 오차가 존재할 수 있습니다)
                  </span>
                )}
              </div>
            )}

            {/* 지도 캔버스는 남은 높이를 채우고, 하단 광고 영역과 높이를 나눠 갖는다. */}
            <div className={`flex-1 min-h-0 relative ${holdSpotsStyles.mapFrame}`}>
            <MapView
              activeMapId={activeMapId} currentMap={currentMap} bounds={bounds} icons={icons} imageHeight={imageHeight} imageWidth={imageWidth}
              activeMode={activeMode} mortarPoints={mortarPoints} flightPoints={flightPoints} flightPolygonCoords={flightPolygonCoords}
              displayedVehicles={displayedVehicles} isGridOn={isGridOn} mapScale={mapScale} setMortarPoints={setMortarPoints}
              setFlightPoints={setFlightPoints} setIsVehicleFilterOn={setIsVehicleFilterOn} setActiveMode={setActiveMode}
              setReportLocation={setReportLocation} reportLocation={reportLocation} currentUser={currentUser} isAdmin={isAdmin}
              pendingVehicles={playbackId ? [] : pendingVehicles} filters={filters} isHotDropOn={isHotDropOn}
              holdSpots={displayHoldSpots && holdSpotMap && mapHoldSpots?.data
                ? { map: holdSpotMap, data: mapHoldSpots.data } : undefined}
              telemetryData={telemetryData}
              simulatorStep={simulatorStep}
              simulatorPhases={simulatorPhases}
              setSimulatorStep={setSimulatorStep}
              setSimulatorPhases={setSimulatorPhases}
            />

            {/*  히트맵 범례 (핫드랍 또는 시뮬레이터 활성화 시) */}
            {displayHoldSpots && (
              <HoldSpotsLegend
                data={mapHoldSpots?.data ?? null}
                filter={holdSpotFilter}
                onFilter={setHoldSpotFilter}
                status={mapHoldSpots?.error ? "error" : mapHoldSpots ? "ready" : "loading"}
              />
            )}
            <HeatmapLegend 
              visible={isHotDropOn} 
              type="hotdrop" 
            />
            </div>

            {/*
              데스크톱 전용 하단 구글 애드센스 광고.
              지도 캔버스 위 오버레이는 광고 정책 위반이며 히트맵 범례와 위치가 겹치므로
              캔버스 바깥 하단 고정 높이 영역에 배치한다. 리플레이 재생 중에는 숨긴다.
            */}
            {!isMobile && !playbackId && (
              <div className="shrink-0 h-[100px] w-full flex items-center justify-center border-t border-white/5 bg-[#0b0f19]" aria-label="광고">
                <AdSenseBanner
                  slot={ADSENSE_SLOTS.mapBottom}
                  width={728}
                  height={90}
                />
              </div>
            )}

            {playbackId && (
              <>
                {/*  고도화된 통합 상단 상태바 (모바일 최적화) */}
                <div className={`absolute ${isMobile ? 'top-2 pl-2 pr-16' : 'top-6'} left-1/2 -translate-x-1/2 z-[1000] flex flex-col items-center gap-2 w-full max-w-xl pointer-events-none`}>
                  {/* 재생 시각·생존·자기장을 한 줄 칩으로 묶는다. */}
                  <div className="bg-black/80 backdrop-blur-md px-3 py-1 rounded-full border border-white/10 shadow-2xl flex items-center gap-2.5 text-[11px] font-bold whitespace-nowrap">
                    <span className="font-mono text-white">{formatTime(currentTimeMs)}</span>
                    <span className="w-px h-3 bg-white/15" />
                    <span className="text-[#F2A900]">생존 {aliveCount}{observed.length === matchPlayerNames.size && <span className="text-gray-400 font-medium"> · {aliveTeams}팀</span>}</span>
                    {safeZoneEvents.length > 0 && (
                      <>
                        <span className="w-px h-3 bg-white/15" />
                        <ZoneStatus zones={sampledZones} currentTimeMs={currentTimeMs} zoneEvents={safeZoneEvents} />
                      </>
                    )}
                  </div>
                </div>

                {/*  데이터 로딩 오버레이 */}
                {telemetryLoading && (
                  <div className="absolute inset-0 z-[5000] bg-black/80 backdrop-blur-md flex flex-col items-center justify-center">
                    <div className="relative">
                      <div className={`w-20 h-20 border-4 ${isFullMode ? 'border-yellow-500/20 border-t-yellow-500' : 'border-indigo-500/20 border-t-indigo-500'} rounded-full animate-spin`} />
                      <div className="absolute inset-0 flex items-center justify-center text-2xl animate-pulse">
                        <BgmsIcon name={isFullMode ? "award" : "activity"} size={28} className={isFullMode ? "text-yellow-400" : "text-indigo-300"} />
                      </div>
                    </div>
                    <h3 className="mt-6 text-white font-black text-xl tracking-tighter uppercase px-4 text-center">
                      {isFullMode ? "경기 끝까지 불러오는 중..." : "전투 데이터 복기 중..."}
                    </h3>
                  </div>
                )}

                {/* 모바일용 팀 리스트 토글 버튼 */}
                {isMobile && (
                  <button 
                    onClick={() => setIsMenuOpen(!isMenuOpen)}
                    ref={teamToggle}
                    aria-label={rankerLesson ? "전술 해설 열기" : "팀 목록 열기"}
                    aria-expanded={isMenuOpen}
                    className="absolute top-4 right-4 z-[2000] pointer-events-auto flex items-center justify-center gap-1 min-w-11 h-11 px-2 bg-black/80 backdrop-blur-md border border-white/10 rounded-xl text-[#F2A900]"
                  >
                    <Menu size={20} />
                    {rankerLesson && <span className="text-xs font-bold">해설</span>}
                  </button>
                )}
                {rankerLesson && isMobile && (
                  <Link href="/learn" className="absolute left-3 top-4 z-[2000] flex h-11 items-center rounded-xl border border-white/10 bg-black/80 px-3 text-xs text-emerald-300">경기 목록</Link>
                )}

                {offerFullMatch && (
                  <div className="absolute inset-x-0 top-1/3 z-[5100] flex justify-center px-4 pointer-events-none">
                    <div role="dialog" aria-label="경기 끝까지 이어 보기" className="pointer-events-auto max-w-sm rounded-2xl border border-white/10 bg-[#111]/95 px-5 py-4 text-center shadow-2xl backdrop-blur">
                      <p className="text-sm font-bold text-white">아군 전멸</p>
                      <p className="mt-1 text-xs text-gray-400">이 리플레이는 아군 전멸 30초 뒤까지입니다. 남은 경기도 이어서 볼 수 있습니다.</p>
                      <div className="mt-3 flex justify-center gap-2">
                        <button type="button" onClick={continueFullMatch} className="h-9 rounded-lg bg-[#F2A900] px-4 text-xs font-bold text-black hover:bg-yellow-400">
                          경기 끝까지 이어 보기
                        </button>
                        <button type="button" onClick={() => setIsFullMatchOfferDismissed(true)} className="h-9 rounded-lg border border-white/10 px-3 text-xs font-bold text-gray-300 hover:text-white">
                          닫기
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* 하단 플레이어 컨트롤러 */}
                <div className={`peer absolute ${isMobile ? 'bottom-20 [@media(max-height:480px)]:bottom-14' : 'bottom-6 [@media(max-height:480px)]:bottom-0'} left-1/2 -translate-x-1/2 z-[1000] w-full max-w-2xl px-4`}>
                  <TelemetryPlayer
                    onRetry={playbackIdentityError ? undefined : retryTelemetry}
                    getMomentMs={() => Math.min(playheadRef.current.timeMs, replayEndMs)}
                    events={safeTelemetryEvents} teamNames={safeTeamNames} isPlaying={isPlaying} setIsPlaying={setIsPlaying} playbackSpeed={playbackSpeed}
                    setPlaybackSpeed={setPlaybackSpeed} currentTimeMs={currentTimeMs} setCurrentTimeMs={setCurrentTimeMs}
                    maxTimeMs={replayEndMs} loading={telemetryLoading} error={playbackIdentityError || telemetryError} showZone={showZone}
                    onToggleZone={() => setShowZone(!showZone)} showCombatDots={showCombatDots}
                    onToggleCombatDots={() => setShowCombatDots(!showCombatDots)} showShotDots={showShotDots}
                    onToggleShotDots={() => setShowShotDots(!showShotDots)} hiddenPlayers={hiddenPlayers}
                    onTogglePlayer={(n) => {
                      if (followPlayer?.toLowerCase() === n.toLowerCase()) cancelFollow();
                      setHiddenPlayers(prev => {
                        const rest = visibleFollow(prev, n);
                        return rest.length === prev.length ? [...prev, n] : rest;
                      });
                    }}
                    onShowAll={() => setHiddenPlayers([])}
                    showPlayerNames={showPlayerNames} onTogglePlayerNames={() => setShowPlayerNames(!showPlayerNames)}
                    showFlightPath={showFlightPath} onToggleFlightPath={() => setShowFlightPath(!showFlightPath)}
                    showVision={showVision} onToggleVision={() => setShowVision(!showVision)}
                    autoZoom={autoZoom} onToggleAutoZoom={() => setAutoZoom(!autoZoom)}
                    followPlayer={followPlayer} onFollowPlayerChange={changeFollowPlayer}
                    loopRange={loopRange} setLoopRange={setLoopRange}
                    deathMs={deathMs} fightStarts={fightStarts}
                    getCenter={() => centerReader.current?.()}
                    on3D={playbackPlatform && playbackNickname && !rankerLesson && resolve3DMapCapability(activeMapId)
                      ? () => router.push(replayViewUrl(null, playbackId, playbackNickname, playbackPlatform,
                        Math.min(playheadRef.current.timeMs, replayEndMs), playbackSpeed, followPlayer, {
                          center: centerReader.current?.(), hidden: hiddenPlayers, zone: showZone, loop: loopRange,
                        })) : undefined}
                    onClose={() => {
                      if (rankerLesson) { router.push("/learn"); return; }
                      const p = new URLSearchParams(searchParams?.toString() || "");
                      p.delete("playback");
                      p.delete("nickname");
                      p.delete("platform");
                      p.delete("mode");
                      p.delete("lesson");
                      p.delete("scene");
                      p.delete("t");
                      p.delete("speed");
                      p.delete("follow");
                      for (const key of ["center", "loop", "hide", "zone"]) p.delete(key);
                      router.push(`/maps/${(activeMapId || "Erangel").toLowerCase()}?${p.toString()}`);
                    }}
                  />
                </div>
                {safeTelemetryEvents.length > 0 && (
                  <KillFeed events={safeTelemetryEvents} currentTimeMs={currentTimeMs} teamNames={safeTeamNames} playbackSpeed={isPlaying ? playbackSpeed : 1} />
                )}
              </>
            )}
          </div>

          {/* Right Sidebar (모바일에서는 오버레이 형태로 전환) */}
          {playbackId && (
            <div ref={teamPanel} role={isMobile ? "dialog" : undefined}
              aria-modal={isMobile && isMenuOpen || undefined}
              aria-label={rankerLesson ? "전술 해설" : "팀 목록"} inert={!!isMobile && !isMenuOpen} className={`
              ${isMobile 
                ? `absolute inset-y-0 right-0 z-[3000] transition-transform duration-300 ${isMenuOpen ? 'translate-x-0' : 'translate-x-full'}` 
                : 'relative'
              }
            `}>
              {isMobile && isMenuOpen && (
                <div 
                  className="absolute inset-0 -left-full bg-black/40 backdrop-blur-sm z-[-1]"
                  onClick={() => setIsMenuOpen(false)}
                />
              )}
              {rankerLesson ? (
                <RankerReplayGuide
                  lesson={rankerLesson} selectedSceneId={selectedSceneId}
                  loading={telemetryLoading} error={playbackIdentityError || telemetryError}
                  onSelect={selectLessonScene} onClose={() => setIsMenuOpen(false)}
                  onRetry={() => window.location.reload()}
                />
              ) : <TelemetrySidebar onClose={isMobile ? () => setIsMenuOpen(false) : undefined} currentStates={matchStates} engagedOpponents={engagedOpponents} followPlayer={followPlayer} />}
            </div>
          )}
        </div>

        {/*  박격포 고저차 면책 고지 안내 모달 (pubg.plus 스타일 방어책) */}
        {isMortarDisclaimerOpen && (
          <div className="absolute inset-0 bg-black/60 backdrop-blur-md z-[5000] flex items-center justify-center p-4 pointer-events-auto">
            <div className="bg-[#0b0f19]/95 border border-white/10 rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl relative overflow-hidden animate-fade-in">
              {/* 뒷배경 오렌지 빛 네온 효과 */}
              <div className="absolute inset-0 bg-gradient-to-r from-amber-500/5 to-transparent pointer-events-none" />
              
              <div className="space-y-6">
                <div className="flex items-center gap-3 border-b border-white/5 pb-4">
                  <Crosshair className="w-6 h-6 text-[#F2A900] animate-pulse" />
                  <h3 className="text-lg font-black text-white tracking-wide uppercase">
                    박격포 고저차 기능 안내
                  </h3>
                </div>
                
                <div className="space-y-4 text-xs sm:text-sm text-gray-300 leading-relaxed font-medium">
                  <p className="text-gray-400 font-bold">
                    이 기능은 지형 고도 데이터를 활용하여 박격포 사격 파라미터 계산을 보조합니다.
                  </p>
                  
                  <div className="space-y-3 bg-white/5 border border-white/5 rounded-2xl p-4">
                    <p className="font-extrabold text-[#F2A900] text-[11px] uppercase tracking-wider">
                      <InlineIconLabel icon="alert" iconSize={13}>다음 제한 사항을 확인하세요</InlineIconLabel>
                    </p>
                    <ul className="list-disc list-inside space-y-2 text-gray-300 text-xs font-semibold">
                      <li>
                        데이터 정밀도의 한계로 인해 론도 고지대 등 극단적인 지형에서는 오차가 클 수 있습니다. 고도는 자연 지형만 계산하며, 건물·교량 등 구조물은 포함되지 않습니다.
                      </li>
                      <li>
                        이 기능은 참고용으로만 제공되며, 계산 결과의 정확성을 보장하지 않습니다.
                      </li>
                      <li>
                        이 기능 사용으로 인한 게임 내 손실에 대해 본 사이트는 어떠한 책임도 지지 않습니다.
                      </li>
                    </ul>
                  </div>
                  
                  <p className="text-[11px] text-gray-400 font-semibold">
                    계속 사용하면 위 제한 사항을 이해하고 동의한 것으로 간주합니다.
                  </p>
                </div>
                
                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setIsMortarDisclaimerOpen(false)}
                    className="flex-1 py-3 bg-white/5 hover:bg-white/10 text-gray-450 hover:text-white font-bold rounded-xl active:scale-95 transition-all text-xs cursor-pointer border border-white/5 text-center"
                  >
                    취소
                  </button>
                  <button
                    onClick={handleAcceptMortarDisclaimer}
                    className="flex-1 py-3 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-slate-950 font-black rounded-xl active:scale-95 transition-all text-xs cursor-pointer text-center"
                  >
                    확인했습니다, 계속 사용
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
});

MapShell.displayName = "MapShell";

const ZoneStatus = ({ currentTimeMs, zoneEvents, zones }: { currentTimeMs: number, zoneEvents: any[], zones: ReturnType<typeof normalizeReplayZoneEvents> }) => {
  if (!zoneEvents || zoneEvents.length === 0) return null;

  const index = zones.findLastIndex(z => z.t <= currentTimeMs);
  if (index < 0) return null;
  const currentZone = zoneEvents.findLast(z => z.relativeTimeMs <= currentTimeMs);
  const isMoving = zoneShrinking(zones[index], zones[index + 1]);
  if (!currentZone || currentZone.phase === 0) return <span>첫 안전구역 발표 전</span>;

  let phaseEndTime = zones[index].t;
  // [V58.0] 현재 시간까지의 데이터 중 가장 높은 페이즈를 선택 (명시적 필드 + 폴백)
  let phase = zoneEvents.length > 0 ? 1 : 0;
  let lastWhite = zoneEvents[0]?.whiteRadius || 0;

  for (const z of zoneEvents) {
    if (z.relativeTimeMs <= currentTimeMs) {
      // 1. 명시적 페이즈 필드(V58.0) 우선 활용
      if (z.phase && z.phase > phase) {
        phase = z.phase;
      } 
      // 2. 명시적 데이터가 없거나 0인 경우 화이트존 반경 축소를 통해 페이즈 전환 감지 (폴백)
      else if (!z.phase || z.phase === 0) {
        if (z.whiteRadius != null && lastWhite > 0 && z.whiteRadius < lastWhite - 100) {
          phase++;
          lastWhite = z.whiteRadius;
        }
      }
      
      if (z.whiteRadius != null) lastWhite = z.whiteRadius;
    } else {
      break;
    }
  }
  
  for (let i = index + 1; i < zones.length; i++) {
    if (zoneShrinking(zones[i], zones[i + 1]) !== isMoving) {
      phaseEndTime = zones[i].t;
      break;
    }
  }

  // 페이즈 종료 시간을 찾지 못한 경우 (마지막 자기장 등) 처리
  if (phaseEndTime <= currentTimeMs) {
    phaseEndTime = currentTimeMs; 
  }

  const remainingSec = Math.max(0, Math.floor((phaseEndTime - currentTimeMs) / 1000));
  const m = Math.floor(remainingSec / 60);
  const s = remainingSec % 60;
  const timeStr = remainingSec > 0 ? `${m}:${s.toString().padStart(2, "0")}` : "--:--";

  return (
    <div className="flex items-center gap-2">
      <div className={`w-2 h-2 rounded-full ${isMoving ? "bg-blue-500 animate-pulse" : "bg-white/40"}`} />
      <span className="text-[11px] font-bold text-gray-300">
        {phase}단계 {isMoving ? "축소 중" : "대기"}
      </span>
      <span className="text-[11px] font-mono font-bold text-[#F2A900] ml-1">
        {timeStr}
      </span>
    </div>
  );
};

export default MapShell;
