import React from "react";
import { Compass, RefreshCw, Users, Crosshair, Loader2, Eye, EyeOff, Skull } from "lucide-react";
import { PlayerTrajectory } from "@/types/replay3d";
import { awaitingReplayPosition, getActiveDeathTime } from "@/lib/replay/replay3dHelpers";

interface ReplaySidebarProps {
  isOpen: boolean;
  modal: boolean;
  onClose: () => void;
  players: PlayerTrajectory[];
  hiddenPlayers: Set<string>;
  trackingPlayer: string | null;
  currentTimeMs: number;
  altitudeScale: number;
  setAltitudeScale: (v: number) => void;
  togglePlayer: (name: string) => void;
  handlePlayerFocus: (name: string) => void;
  handlePlayerTrack: (name: string) => void;
  // 필터 토글
  showBluezone: boolean;
  setShowBluezone: (v: boolean) => void;
  showTrajectories: boolean;
  setShowTrajectories: (v: boolean) => void;
  showNames: boolean;
  setShowNames: (v: boolean) => void;
  // 새로고침
  isLoading: boolean;
  isMapLoading: boolean;
  handleFetchTelemetry: () => void;
}

export default function ReplaySidebar({
  isOpen, modal, onClose,
  players,
  hiddenPlayers,
  trackingPlayer,
  currentTimeMs,
  altitudeScale,
  setAltitudeScale,
  togglePlayer,
  handlePlayerFocus,
  handlePlayerTrack,
  showBluezone,
  setShowBluezone,
  showTrajectories,
  setShowTrajectories,
  showNames,
  setShowNames,
  isLoading,
  isMapLoading,
  handleFetchTelemetry,
}: ReplaySidebarProps) {
  const [query, setQuery] = React.useState("");
  const search = query.trim().toLowerCase();
  const matches = players.filter(p => p.name.toLowerCase().includes(search));
  const teamPlayers = matches.filter((p) => p.isTeam);
  const enemyPlayers = matches.filter((p) => !p.isTeam);

  const enemyTeams: Record<number, PlayerTrajectory[]> = {};
  enemyPlayers.forEach((p) => {
    const tId = p.teamId ?? 999;
    if (!enemyTeams[tId]) enemyTeams[tId] = [];
    enemyTeams[tId].push(p);
  });

  const renderPlayerBtn = (p: PlayerTrajectory) => {
    const isHidden = hiddenPlayers.has(p.name);
    const isDead = getActiveDeathTime(p.deathTimes, p.redeployTimes, currentTimeMs) !== null;
    const waiting = awaitingReplayPosition(p, currentTimeMs);
    const isTracking = trackingPlayer === p.name;

    return (
      <div
        key={p.name}
        className="flex items-center justify-between text-[11px] font-mono px-2 py-1 rounded border transition-all"
        style={{
          backgroundColor: isHidden ? "rgba(30,30,30,0.8)" : isTracking ? `${p.color}28` : `${p.color}18`,
          borderColor: isHidden ? "#30363d" : isTracking ? "#ff9f0a" : p.color,
          color: isHidden ? "#484f58" : p.color,
        }}
      >
        <button
          disabled={waiting}
          onClick={() => handlePlayerFocus(p.name)}
          onDoubleClick={() => handlePlayerTrack(p.name)}
          aria-label={p.name + " 위치 보기"}
          className="flex-1 min-w-0 flex items-center gap-1.5 min-h-11"
          title={waiting ? "복귀 위치 대기" : p.name}
        >
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: isHidden ? "#484f58" : p.color }} />
          <span className="truncate font-bold">{p.name}</span>
          {waiting && <span className="shrink-0">위치 대기</span>}
        </button>
        <button aria-label={p.name + " 추적"} aria-pressed={isTracking}
          className="min-h-11 min-w-11 text-amber-400"
          onClick={() => handlePlayerTrack(p.name)}>{isTracking ? "해제" : "추적"}</button>
        <button
          aria-label={p.name + (isHidden ? " 표시" : " 숨기기")}
          onClick={() => togglePlayer(p.name)}
          className="text-[11px] shrink-0 text-[#8b949e] hover:text-[#ff9f0a] min-h-11 min-w-11 hover:bg-[#21262d] rounded transition-all cursor-pointer"
        >
          {isDead ? <Skull className="w-3 h-3" /> : isHidden ? "숨김" : "표시"}
        </button>
      </div>
    );
  };

  const FILTERS = [
    { label: "자기장", active: showBluezone, toggle: () => setShowBluezone(!showBluezone), activeColor: "#3b82f6" },
    { label: "이동경로", active: showTrajectories, toggle: () => setShowTrajectories(!showTrajectories), activeColor: "#ff9f0a" },
    { label: "닉네임", active: showNames, toggle: () => setShowNames(!showNames), activeColor: "#2ea043" },
  ];

  return (
    <div
      role={modal ? "dialog" : undefined}
      aria-modal={modal || undefined}
      aria-label={modal ? "선수 패널" : undefined}
      onKeyDown={event => {
        if (!modal || event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        const first = controls[0], last = controls[controls.length - 1];
        if (event.target !== (event.shiftKey ? first : last)) return;
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }}
      className={`fixed md:relative top-0 bottom-0 left-0 z-40 w-[min(18rem,86vw)] bg-[#161b22]/98 backdrop-blur border-r border-[#30363d] flex-col p-4 gap-4 overflow-y-auto no-scrollbar shrink-0 select-none transition-transform duration-300 md:w-72 md:transform-none ${
        isOpen ? "flex translate-x-0" : "hidden"
      }`}
      style={{ height: "100%" }}
    >
      <button type="button" data-sidebar-close="" onClick={onClose}
        className="md:hidden min-h-11 shrink-0 rounded-lg border border-[#455162] text-sm font-bold">선수 패널 닫기</button>
      {/* 헤더 */}
      <div className="flex items-center justify-between border-b border-[#30363d] pb-3 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-[#ff9f0a]/10 flex items-center justify-center text-[#ff9f0a]">
            <Compass className="w-5 h-5 animate-pulse" />
          </div>
          <div className="flex flex-col">
            <h1 className="text-sm font-bold text-[#ff9f0a] leading-tight">3D 전술 리플레이</h1>
            <span className="text-[11px] text-[#8b949e]">PUBG 실시간 전술 분석기</span>
          </div>
        </div>

        {/* 새로고침 버튼 */}
        <button
          onClick={handleFetchTelemetry}
          disabled={isLoading || isMapLoading}
          title="전술 데이터 새로고침"
          className="w-11 h-11 flex items-center justify-center rounded-lg border border-[#30363d] bg-[#21262d] hover:border-[#ff9f0a] hover:text-[#ff9f0a] text-[#8b949e] disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
        >
          {isLoading || isMapLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* 필터 토글 3종 */}
      <div className="flex flex-col gap-2 bg-[#0d1117]/40 p-3 rounded-xl border border-[#30363d] shrink-0">
        <span className="text-[11px] font-bold text-[#8b949e] uppercase tracking-wider">레이어 필터</span>
        <div className="flex gap-2">
          {FILTERS.map(({ label, active, toggle, activeColor }) => (
            <button
              key={label}
              aria-pressed={active}
              onClick={toggle}
              className="flex-1 flex items-center justify-center gap-1 min-h-11 py-1.5 rounded-lg border text-[11px] font-bold transition-all cursor-pointer"
              style={{
                backgroundColor: active ? `${activeColor}22` : "#21262d",
                borderColor: active ? activeColor : "#30363d",
                color: active ? activeColor : "#8b949e",
              }}
            >
              {active ? <Eye className="w-3 h-3 shrink-0" /> : <EyeOff className="w-3 h-3 shrink-0" />}
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 고도 스케일 슬라이더 */}
      <div className="flex flex-col gap-2 bg-[#0d1117]/30 p-2.5 rounded-lg border border-[#30363d] shrink-0">
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-[11px] font-bold">
            <span className="text-[#8b949e]">고도 스케일</span>
            <span className="font-mono text-[#ff9f0a] font-bold">{(altitudeScale * 1000).toFixed(0)}%</span>
          </div>
          <input
            aria-label="고도 스케일" type="range"
            min="0"
            max="0.08"
            step="0.005"
            value={altitudeScale}
            onChange={(e) => setAltitudeScale(Number(e.target.value))}
            className="w-full accent-[#ff9f0a] h-11 cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-[#8b949e]">
            <span>평면</span>
            <span>입체감 최대</span>
          </div>
        </div>
      </div>

      <hr className="border-[#30363d]" />

      <input type="search" aria-label="선수 검색" placeholder="선수 검색" value={query}
        onChange={e => setQuery(e.target.value)} className="shrink-0 h-11 bg-zinc-900 rounded px-3" />
      {search && !matches.length && <p role="status">일치하는 선수가 없습니다.</p>}
      {/* 플레이어 목록 */}
      <div className="flex flex-col gap-3 shrink-0">
        {teamPlayers.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-bold text-[#2ea043] uppercase tracking-wider flex items-center gap-1">
              <Users className="w-3.5 h-3.5" /> 아군 스쿼드 ({teamPlayers.length})
            </label>
            <div className="flex flex-col gap-1 bg-[#0d1117] p-2 rounded border border-[#238636]/40">
              {teamPlayers.map(renderPlayerBtn)}
            </div>
          </div>
        )}

        {enemyPlayers.length > 0 && (
          <div className="flex flex-col gap-1.5 min-h-0">
            <label className="text-[11px] font-bold text-[#ff4a4a] uppercase tracking-wider flex items-center gap-1">
              <Crosshair className="w-3.5 h-3.5" /> 적군 ({enemyPlayers.length})
            </label>
            <div className="flex flex-col gap-2.5 bg-[#0d1117] p-2 rounded border border-[#ef4444]/30 overflow-y-auto max-h-56 no-scrollbar">
              {Object.entries(enemyTeams)
                .sort(([aId], [bId]) => Number(aId) - Number(bId))
                .map(([teamId, members]) => {
                  const firstMemberColor = members[0]?.color || "#ff4a4a";
                  return (
                    <div key={teamId} className="flex flex-col gap-1 border-l-2 pl-2 py-0.5" style={{ borderColor: `${firstMemberColor}50` }}>
                      <div className="text-[11px] font-bold uppercase tracking-widest flex items-center gap-1" style={{ color: firstMemberColor }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: firstMemberColor }} />
                        <span>팀 {teamId}</span>
                      </div>
                      <div className="flex flex-col gap-1">{members.map(renderPlayerBtn)}</div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
