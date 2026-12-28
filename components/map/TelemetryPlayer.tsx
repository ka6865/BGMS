import ReplayFrame from "../replay/ReplayFrame";
import type { LoopControls } from "../replay/FightControls";
import { LocateFixed, Crosshair, Plus, Minus } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { InlineIconLabel } from "@/components/common/InlineIconLabel";
import { TelemetryEvent } from "../../hooks/useTelemetry";
import { SQUAD_COLORS } from "../../lib/replay/squadColors";
import { REPLAY_HELP_SEEN_KEY, buildReplayShareUrl, isHelpKey, isTypingTarget } from "../../lib/replay/replayShortcuts";
import { ReplayHelpDialog } from "./telemetry/ReplayHelpDialog";

interface TelemetryPlayerProps extends LoopControls {
  children?: React.ReactNode;
  mapName?: string;
  alive?: React.ReactNode;
  zone?: React.ReactNode;
  feed?: (history: boolean) => React.ReactNode;
  onZoom?: (delta: number) => void;
  guide?: boolean;
  roster?: (close: () => void) => React.ReactNode;
  events: TelemetryEvent[];
  teamNames: string[];
  isPlaying: boolean;
  setIsPlaying: (val: boolean) => void;
  playbackSpeed: number;
  setPlaybackSpeed: (val: number) => void;
  currentTimeMs: number;
  getMomentMs: () => number;
  setCurrentTimeMs: (val: number) => void;
  maxTimeMs: number;
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  showZone: boolean;
  onToggleZone: () => void;
  showCombatDots: boolean;
  onToggleCombatDots: () => void;
  showShotDots: boolean;
  onToggleShotDots: () => void;
  hiddenPlayers: string[];
  onShowAll?: () => void;
  onTogglePlayer: (name: string) => void;
  showPlayerNames: boolean;
  onTogglePlayerNames: () => void;
  showFlightPath: boolean;
  onToggleFlightPath: () => void;
  showVision: boolean;
  onToggleVision: () => void;
  autoZoom: boolean;
  onToggleAutoZoom: () => void;
  followPlayer: string | null;
  onFollowPlayerChange: (name: string | null) => void;
  deathMs?: number;
  fightStarts: number[];
  getCenter?: () => { lat: number; lng: number } | undefined;
  on3D?: () => void;
  onClose: () => void;
}

type TelemetryPlayerPanelProps = TelemetryPlayerProps & { onOpenHelp: () => void; showHelpHint: boolean };

const HELP_HINT_MS = 10_000;

// 사용법 창은 포털로 띄우고, 패널이 접혀 있어도 ? 키로 열 수 있게 상태를 패널 밖에 둔다.
export default function TelemetryPlayer(props: TelemetryPlayerProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const ready = !props.loading && !props.error;

  const markSeen = useCallback(() => {
    setShowHint(false);
    try { localStorage.setItem(REPLAY_HELP_SEEN_KEY, "1"); } catch { /* 저장소를 못 써도 안내만 다시 보인다 */ }
  }, []);
  const openHelp = useCallback(() => { setHelpOpen(true); markSeen(); }, [markSeen]);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  useEffect(() => {
    if (!ready) return;
    let seen = false;
    try { seen = localStorage.getItem(REPLAY_HELP_SEEN_KEY) === "1"; } catch { seen = false; }
    if (seen) return;
    const show = window.setTimeout(() => setShowHint(true), 0);
    const hide = window.setTimeout(() => setShowHint(false), HELP_HINT_MS);
    return () => { window.clearTimeout(show); window.clearTimeout(hide); };
  }, [ready]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || !isHelpKey(event.key)) return;
      event.preventDefault();
      openHelp();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openHelp]);

  return (
    <>
      <TelemetryPlayerPanel {...props} onOpenHelp={openHelp} showHelpHint={showHint && ready && !helpOpen} />
      <ReplayHelpDialog open={helpOpen} onClose={closeHelp} />
    </>
  );
}

function TelemetryPlayerPanel({
  children, mapName, alive, zone, feed, guide, roster, onZoom,
  events,
  teamNames,
  isPlaying,
  setIsPlaying,
  playbackSpeed,
  setPlaybackSpeed,
  currentTimeMs,
  getMomentMs,
  setCurrentTimeMs,
  maxTimeMs,
  loading,
  error,
  showZone,
  onToggleZone,
  showCombatDots,
  onToggleCombatDots,
  showShotDots,
  onToggleShotDots,
  hiddenPlayers,
  onTogglePlayer, onShowAll,
  showPlayerNames,
  onTogglePlayerNames,
  showFlightPath,
  onToggleFlightPath,
  showVision,
  onToggleVision,
  autoZoom,
  onToggleAutoZoom,
  followPlayer,
  onFollowPlayerChange,
  loopRange, setLoopRange,
  deathMs,
  fightStarts,
  getCenter, on3D,
  onClose, onRetry,
  onOpenHelp,
  showHelpHint,
}: TelemetryPlayerPanelProps) {
  // 타임라인 마커 필터 상태
  const [showKills, setShowKills] = useState(true);
  const [showGroggy, setShowGroggy] = useState(true);
  const [showTeamDown, setShowTeamDown] = useState(true);
  const [showOnlyTeam, setShowOnlyTeam] = useState(true); // 아군 이벤트만 보기 추가 (Timeline 전용)
  const followOptions = React.useMemo(() => {
    const names = new Map(teamNames.map(name => [name.toLowerCase(), name]));
    for (const e of events) {
      if (e.type === "position" && e.relativeTimeMs >= 0 && e.name && !names.has(e.name.toLowerCase())) names.set(e.name.toLowerCase(), e.name);
    }
    return [...names.values()];
  }, [events, teamNames]);
  // 경과 시간 포맷팅 (mm:ss)
  const formatTime = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  const timelineMarkers = React.useMemo(() => events.filter(event => {
    if (!Number.isFinite(event.relativeTimeMs) || event.relativeTimeMs < 0 || event.relativeTimeMs > maxTimeMs) return false;
    if (showOnlyTeam && !event.isTeamAttacker && !event.isTeamVictim) return false;
    if (event.type === "kill") return showKills;
    return event.type === "groggy" && (event.isTeamVictim ? showTeamDown : showGroggy);
  }), [events, maxTimeMs, showOnlyTeam, showKills, showTeamDown, showGroggy]);

  const copyMomentLink = async () => {
    const time = getMomentMs();
    const url = buildReplayShareUrl(window.location.href, time, playbackSpeed, followPlayer, {
      center: getCenter?.(), zone: showZone, hidden: hiddenPlayers, loop: loopRange,
    });
    try {
      await navigator.clipboard.writeText(url);
      toast.success(`${formatTime(time)} 장면 링크를 복사했습니다`);
    } catch {
      toast.error("링크를 복사하지 못했습니다");
    }
  };

  if (error) {
    return (<>
      {children}
      <div role="alert" className="absolute bottom-16 inset-x-4 mx-auto max-w-sm bg-[#1a1a1a]/95 text-white p-4 rounded-xl border border-red-400/50 shadow-2xl z-[5000] text-sm">
        <InlineIconLabel icon="error">{error}</InlineIconLabel>
        <div className="mt-3 flex justify-end gap-2 font-bold">
          {onRetry && <button type="button" onClick={onRetry} className="min-h-11 bg-[#F2A900] text-black px-4 rounded-lg">다시 시도</button>}
          <button type="button" onClick={onClose} className="min-h-11 border border-white/30 px-4 rounded-lg">닫기</button>
        </div>
      </div>
    </>);
  }

  if (loading) return <>{children}</>;

  return (
    <ReplayFrame mode="2D" mapName={mapName} alive={alive} zone={zone} guide={guide}
      feed={<>
        {feed?.(false)}
        {onZoom && <div className="absolute bottom-5 right-3 z-[900] grid divide-y divide-white/15 rounded-xl border border-white/15 bg-[#101318]/90 [&>button]:grid [&>button]:size-11 [&>button]:place-items-center">
          <button title="내 선수 다시 추적" onClick={() => onZoom(0)}><Crosshair size={17}/></button>
          <button title="지도 확대" onClick={() => onZoom(1)}><Plus size={17}/></button>
          <button title="지도 축소" onClick={() => onZoom(-1)}><Minus size={17}/></button>
        </div>}
      </>}
      events={events} onBack={onClose} onSwitch={on3D} share={copyMomentLink}
      timeline={{ onFollow: onFollowPlayerChange, getMomentMs, currentTimeMs, setCurrentTimeMs, maxTimeMs, isPlaying, setIsPlaying,
        playbackSpeed, setPlaybackSpeed, loopRange, setLoopRange, deathMs, fightStarts, timelineMarkers, teamNames, formatTime }}
      follow={followOptions.length > 0 && <>
        <LocateFixed size={16} className="ml-3 text-amber-400"/>
            <select
              aria-label="따라갈 선수"
              value={followPlayer ?? ""}
              onChange={(e) => onFollowPlayerChange(e.target.value || null)}
              className="h-11 max-w-36 truncate bg-transparent px-2 text-xs [&>option]:bg-zinc-900"
            >
              <option value="">따라가기 끔</option>
              {followPlayer && !followOptions.includes(followPlayer) && <option value={followPlayer}>{followPlayer}</option>}
              {followOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
      </>}
      content={(tab, close) => tab === "선수" ? roster?.(close) : <>
        <button className="min-h-11 px-4 text-xs text-amber-400" aria-label="리플레이 사용법" onClick={onOpenHelp}>리플레이 사용법 (?)</button>
        {feed?.(true)}
          {/* 지도 표시 범례 */}
          <ul aria-label="지도 표시 범례" className="px-4 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 bg-[#161616] border-b border-[#333] text-[10px] text-gray-400">
            <li className="flex items-center gap-1">
              {SQUAD_COLORS.map((color) => <span key={color} className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />)}
              <span className="ml-0.5">아군(선수 칩 색)</span>
            </li>
            <li className="flex items-center gap-1">
              <span className="w-3.5 h-3.5 rounded-full bg-[#06b6d4] text-[8px] leading-[14px] text-center font-bold text-white">7</span>
              적 · 숫자는 팀 번호
            </li>
            <li className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#ff0000] ring-2 ring-[#ff0000]/40" />기절</li>
            <li className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full border-2 border-[#38bdf8]" />따라가는 선수</li>
            <li className="flex items-center gap-1"><span className="w-3 h-2 rounded-sm bg-[#282828] border border-white" />차량</li>
            <li className="flex items-center gap-1" title="착탄 지점은 텔레메트리에 없어 던진 사람 위치에 표시합니다">
              <span className="w-2.5 h-2.5 rounded-full bg-[#cbd5e1] ring-2 ring-[#cbd5e1]/40" />투척(던진 위치)
            </li>
            <li className="flex items-center gap-1" title="폭발 지점이 아니라 피해를 받은 사람 위치입니다">
              <span className="w-2.5 h-2.5 rounded-full bg-[#f97316]/50 border border-[#f97316]" />폭발 피해 위치
            </li>
            <li className="flex items-center gap-1"><span className="w-3 h-0.5 bg-[#ff5050]" />명중</li>
            <li className="flex items-center gap-1"><span className="w-2.5 h-2.5 bg-[#ef4444] border border-white" />보급 상자</li>
            {showVision && followPlayer && (
              <li className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#06b6d4] opacity-25" />흐린 적 · 인지 범위 밖(추정)</li>
            )}
            <li className="text-gray-500">단축키 · 스페이스 재생/정지 · ←→ 5초 · Shift+←→ 30초</li>
          </ul>
      {/* 플레이어 컴러 레전드 + 개별 토글 바 */}
      {(teamNames.length > 0 || hiddenPlayers.length > 0) && (
        <div className="px-4 py-1.5 flex items-center gap-2 bg-[#1e1e1e] border-b border-[#333] flex-wrap">
          <span className="text-[10px] font-bold text-gray-500 shrink-0">선수</span>
          {hiddenPlayers.length > 0 && onShowAll && (
            <button type="button" onClick={onShowAll} className="min-h-11 px-2 text-xs text-amber-400">
              전체 표시 ({hiddenPlayers.length}명 숨김)
            </button>
          )}
          {teamNames.map((name, ni) => {
            const color = SQUAD_COLORS[ni % SQUAD_COLORS.length];
            const isHidden = hiddenPlayers.some(n => n.trim().toLowerCase() === name.toLowerCase());
            return (
              <button
                key={name}
                aria-pressed={!isHidden}
                onClick={() => onTogglePlayer(name)}
                title={isHidden ? `${name} 표시` : `${name} 숨기기`}
                className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border transition-all whitespace-nowrap"
                style={{
                  backgroundColor: isHidden ? "rgba(40,40,40,0.8)" : `${color}28`,
                  borderColor: isHidden ? "#444" : color,
                  color: isHidden ? "#555" : color,
                  textDecoration: isHidden ? "line-through" : "none",
                }}
              >
                <span style={{
                  display: "inline-block",
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  background: isHidden ? "#555" : color,
                  flexShrink: 0,
                }} />
                {name}
              </button>
            );
          })}
        </div>
      )}

      {/* 타임라인 필터 컨트롤 바 */}
      <div className="px-4 py-1 flex flex-wrap items-center gap-x-4 gap-y-1 bg-[#252525] border-b border-[#333]">
        <span className="text-[10px] font-bold text-gray-500">타임라인</span>
        <div className="flex gap-2">
          <button 
            aria-pressed={showKills}
            onClick={() => setShowKills(!showKills)}
            className={`min-h-11 text-[11px] font-bold px-2 py-1 rounded transition-all ${showKills ? 'bg-red-500 text-white' : 'bg-[#333] text-gray-500'}`}
          >
            <InlineIconLabel icon="skull" iconSize={10}>처치</InlineIconLabel>
          </button>
          <button 
            aria-pressed={showGroggy}
            onClick={() => setShowGroggy(!showGroggy)}
            className={`min-h-11 text-[11px] font-bold px-2 py-1 rounded transition-all ${showGroggy ? 'bg-orange-500 text-white' : 'bg-[#333] text-gray-500'}`}
          >
            <InlineIconLabel icon="battle" iconSize={10}>기절</InlineIconLabel>
          </button>
          <button 
            aria-pressed={showTeamDown}
            onClick={() => setShowTeamDown(!showTeamDown)}
            className={`min-h-11 text-[11px] font-bold px-2 py-1 rounded transition-all ${showTeamDown ? 'bg-[#a855f7] text-white' : 'bg-[#333] text-gray-500'}`}
          >
            <InlineIconLabel icon="alert" iconSize={10}>아군 기절</InlineIconLabel>
          </button>
        </div>
        <div className="h-3 w-px bg-white/10 mx-1" />
        <button 
          aria-pressed={showOnlyTeam}
          onClick={() => setShowOnlyTeam(!showOnlyTeam)}
          className={`min-h-11 text-[11px] font-bold px-2 py-1 rounded transition-all border ${showOnlyTeam ? 'bg-blue-600 text-white border-blue-400' : 'bg-[#333] text-gray-500 border-transparent hover:border-gray-500'}`}
        >
          <InlineIconLabel icon={showOnlyTeam ? "team" : "activity"} iconSize={10}>
            {showOnlyTeam ? "아군 사건만" : "전체 사건"}
          </InlineIconLabel>
        </button>
      </div>

      <div className="px-3 py-2">
        <div className="flex items-center gap-2 flex-wrap">
          {/* 자기장 토글 */}
          <button
            aria-pressed={showZone}
            onClick={onToggleZone}
            title={showZone ? "자기장 숨기기" : "자기장 표시"}
            className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap"
            style={{
              backgroundColor: showZone ? "rgba(59,130,246,0.2)" : "rgba(40,40,40,0.8)",
              borderColor: showZone ? "#3b82f6" : "#444",
              color: showZone ? "#60a5fa" : "#666",
            }}
          >
            <InlineIconLabel icon="shield" iconSize={11}>자기장</InlineIconLabel>
          </button>

          {/* 교전 흔적 토글 */}
          <button
            aria-pressed={showCombatDots}
            onClick={onToggleCombatDots}
            title="교전 흔적 점 표시/숨기기"
            className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap"
            style={{
              backgroundColor: showCombatDots ? "rgba(120,120,120,0.3)" : "rgba(40,40,40,0.8)",
              borderColor: showCombatDots ? "#999" : "#444",
              color: showCombatDots ? "#ddd" : "#666",
            }}
          >
            <InlineIconLabel icon="battle" iconSize={11}>교전점</InlineIconLabel>
          </button>

          {/* 발사 이펙트 토글 */}
          <button
            aria-pressed={showShotDots}
            onClick={onToggleShotDots}
            title="모든 선수의 발사·피해 효과 표시/숨기기"
            className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap"
            style={{
              backgroundColor: showShotDots ? "rgba(242,169,0,0.2)" : "rgba(40,40,40,0.8)",
              borderColor: showShotDots ? "#F2A900" : "#444",
              color: showShotDots ? "#F2A900" : "#666",
            }}
          >
            <InlineIconLabel icon="weapon" iconSize={11}>발사점</InlineIconLabel>
          </button>

          {/* 이름 표시 토글 */}
          <button
            aria-pressed={showPlayerNames}
            onClick={onTogglePlayerNames}
            title={showPlayerNames ? "아군·따라가는 선수·최근 교전 상대만 이름 표시" : "모든 선수 이름 표시"}
            className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap"
            style={{
              backgroundColor: showPlayerNames ? "rgba(255,255,255,0.1)" : "rgba(40,40,40,0.8)",
              borderColor: showPlayerNames ? "#ddd" : "#444",
              color: showPlayerNames ? "#fff" : "#666",
            }}
          >
            <InlineIconLabel icon="eye" iconSize={11}>이름 {showPlayerNames ? "전체" : "자동"}</InlineIconLabel>
          </button>

          {/* 비행기 경로 토글 */}
          <button
            aria-pressed={showFlightPath}
            onClick={onToggleFlightPath}
            title={showFlightPath ? "비행기 경로 숨기기" : "비행기 경로 표시"}
            className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap"
            style={{
              backgroundColor: showFlightPath ? "rgba(255,255,255,0.1)" : "rgba(40,40,40,0.8)",
              borderColor: showFlightPath ? "#ddd" : "#444",
              color: showFlightPath ? "#fff" : "#666",
            }}
          >
            <InlineIconLabel icon="plane" iconSize={11}>비행경로 {showFlightPath ? "ON" : "OFF"}</InlineIconLabel>
          </button>

          {/* 따라가기 전용: 인지 범위(추정)와 이동 속도 자동 줌 */}
          {[
            { key: "vision", on: showVision, onClick: onToggleVision, label: `인지 범위 ${showVision ? "ON" : "OFF"}`,
              title: "따라가는 선수에게서 150m 밖이고 최근 교전도 없는 적과 그 적의 사격·피격·투척 표시를 흐리게 그리고 이름을 숨깁니다(이름 전체 표시보다 우선). 시야 정보가 없어 거리로 추정합니다." },
            { key: "zoom", on: autoZoom, onClick: onToggleAutoZoom, label: `자동 줌 ${autoZoom ? "ON" : "OFF"}`,
              title: "따라가는 선수가 멈추면 가깝게, 차량으로 달리면 멀리 보도록 줌을 맞춥니다. 휠·핀치·더블클릭·+/- 키·Shift 드래그로 직접 줌하면 꺼지고, 다른 선수를 고르면 다시 켜집니다." },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              disabled={!followPlayer}
              aria-pressed={item.on}
              title={followPlayer ? item.title : "따라갈 선수를 고르면 쓸 수 있습니다"}
              className="min-h-11 flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border transition-all whitespace-nowrap disabled:opacity-40"
              style={{
                backgroundColor: item.on && followPlayer ? "rgba(56,189,248,0.15)" : "rgba(40,40,40,0.8)",
                borderColor: item.on && followPlayer ? "#38bdf8" : "#444",
                color: item.on && followPlayer ? "#e0f2fe" : "#666",
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      </>}>
      {children}
      <div className="absolute inset-x-0 bottom-0 z-[1000]">
      {/* 처음 방문한 사람에게만 한 번 보이는 사용법 안내 */}
      {showHelpHint && (
        <button
          type="button"
          onClick={onOpenHelp}
          className="flex sm:[@media(max-height:480px)]:hidden w-full items-center justify-center gap-1 bg-[#F2A900]/15 px-3 py-1.5 text-[11px] font-bold text-[#F2A900] hover:bg-[#F2A900]/25"
        >
          <span className="hidden sm:inline">처음이라면 ? 키나 여기를 눌러 사용법을 보세요</span>
          <span className="sm:hidden">여기를 눌러 리플레이 사용법 보기</span>
        </button>
      )}
      </div>
    </ReplayFrame>
  );
}
