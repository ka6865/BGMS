import React from "react";
import { normalizeReplayZoneEvents, zoneShrinking } from "@/lib/replay/replay3dHelpers";

export default function ReplayHUD({ canFrameCombat, onFrameScene }: {
  canFrameCombat: boolean;
  onFrameScene: (combat: boolean) => void;
}) {
  return (
    <div className="flex justify-around text-sm">
      <button className="min-h-11 px-2" onClick={() => onFrameScene(false)}>시점 초기화</button>
      <button className="min-h-11 px-2 text-amber-400 disabled:text-zinc-400" disabled={!canFrameCombat}
        title="추적 중인 선수 또는 기본 선수의 최근 15초 명중 상대와 함께 보기" onClick={() => onFrameScene(true)}>교전 시점</button>
    </div>
  );
}

export const ZoneStatus = ({ currentTimeMs, zoneEvents, zones }: { currentTimeMs: number, zoneEvents: any[], zones: ReturnType<typeof normalizeReplayZoneEvents> }) => {
  if (!zoneEvents || zoneEvents.length === 0) return null;

  const index = zones.findLastIndex(z => z.t <= currentTimeMs);
  if (index < 0) return null;
  const currentZone = zoneEvents.findLast(z => z.relativeTimeMs <= currentTimeMs);
  const isMoving = zoneShrinking(zones[index], zones[index + 1]);
  if (!currentZone || currentZone.phase === 0) return <span className="hidden md:inline">첫 안전구역 발표 전</span>;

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
        {phase}단계 <span className="hidden md:inline">{isMoving ? "축소 중" : "대기"}</span>
      </span>
      <span className="hidden md:inline text-[11px] font-mono font-bold text-[#F2A900] ml-1">
        {timeStr}
      </span>
    </div>
  );
};
