import { Popup, Rectangle } from "react-leaflet";
import { memo, useState } from "react";
import type { SupportedMapId } from "@/lib/map-ids";
import { toHoldSpotReplayUnits, type HoldSpotFilter, type HoldSpotResponse } from "@/lib/hold-spots/snapshot";
import { toCalibratedCoords } from "@/utils/coordinate";
import styles from "./HoldSpotsLayer.module.css";

// 색은 순위 구간만 뜻한다.
const LEVELS = [
  { label: "1~5위", top: 5, color: "#f97316", fill: 0.55 },
  { label: "6위 이하", top: Infinity, color: "#fdba74", fill: 0.22 },
];

const SIZES = [{ size: 1, label: "솔로" }, { size: 2, label: "듀오" }, { size: 4, label: "스쿼드" }] as const;
const MODES = [{ mode: "auto", label: "자동" }, { mode: "competitive", label: "경쟁" }, { mode: "official", label: "일반" }] as const;
const segment = (active: boolean) => `h-9 flex-1 rounded-md px-2 text-xs font-semibold transition-colors sm:h-7 sm:flex-none sm:text-[11px] focus-visible:outline-2 focus-visible:outline-white ${active ? "bg-white text-slate-950" : "text-slate-200 hover:bg-white/15"}`;
const swatch = (color: string, fill: number) => `${color}${Math.round(fill * 255).toString(16).padStart(2, "0")}`;
const holders = (teamSize: number) => (teamSize === 1 ? "혼자" : "팀원 2명 이상이");

export function HoldSpotsLegend({ data, status, filter, onFilter }: {
  data: HoldSpotResponse; status: "loading" | "ready" | "error"; filter: HoldSpotFilter; onFilter: (filter: HoldSpotFilter) => void;
}) {
  const [showDetail, setShowDetail] = useState(false);
  const snapshot = data?.snapshot;
  const mode = data?.mode === "official" ? "일반전" : "경쟁전";
  const team = SIZES.find((item) => item.size === (data?.teamSize ?? filter.size))?.label ?? "스쿼드";
  return (
    <aside
      aria-label="꿀자리 지도 범례"
      className={`${styles.legend} pointer-events-none absolute top-2 right-2 left-2 z-[900] rounded-xl border border-white/15 bg-slate-950/90 p-2 text-white backdrop-blur-sm sm:top-auto sm:right-5 sm:bottom-5 sm:left-auto sm:w-72 sm:p-3`}
    >
      <h2 className="mb-2 hidden text-sm font-semibold sm:block">꿀자리 <span className="font-normal text-slate-300">· 많은 팀이 버틴 자리</span></h2>
      <div className="pointer-events-auto flex gap-1.5">
        <div className="flex flex-[3] gap-0.5 rounded-lg bg-white/10 p-0.5" role="group" aria-label="팀 규모">
          {SIZES.map((item) => (
            <button key={item.size} type="button" aria-pressed={filter.size === item.size} className={segment(filter.size === item.size)}
              onClick={() => onFilter({ ...filter, size: item.size })}>{item.label}</button>
          ))}
        </div>
        <div className="flex flex-[3] gap-0.5 rounded-lg bg-white/10 p-0.5" role="group" aria-label="경기 종류">
          {MODES.map((item) => (
            <button key={item.mode} type="button" aria-pressed={filter.mode === item.mode} className={segment(filter.mode === item.mode)}
              onClick={() => onFilter({ ...filter, mode: item.mode })}>{item.label}</button>
          ))}
        </div>
      </div>
      {snapshot ? (
        <>
          <div className="mt-1.5 flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[11px] text-slate-200 tabular-nums">
              {mode} {team} {snapshot.matches.toLocaleString()}경기 · 많이 버틴 {snapshot.spots.length}곳
            </p>
            <button type="button" aria-expanded={showDetail} onClick={() => setShowDetail((open) => !open)}
              className="pointer-events-auto -my-1 h-8 shrink-0 rounded-md px-2 text-[11px] text-slate-300 underline-offset-2 hover:underline sm:hidden">
              {showDetail ? "접기" : "자세히"}
            </button>
          </div>
          {snapshot.spots.length > 0 ? (
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
              {LEVELS.map(({ color, fill, label }) => (
                <li className="flex items-center gap-1.5" key={label}>
                  <span aria-hidden="true" className="size-2.5 rounded-[2px] border" style={{ borderColor: color, background: swatch(color, fill) }} />
                  {label}
                </li>
              ))}
            </ul>
          ) : <p className="mt-1 text-xs text-slate-200">아직 표시할 만큼 기록이 쌓인 칸이 없습니다.</p>}
          <div className={`${showDetail ? "block" : "hidden"} mt-1.5 space-y-1 text-[11px] leading-4 text-slate-300 sm:block`}>
            <p>3페이즈 이후 {holders(data.teamSize)} 256m 칸에서 70초 이상 버틴 기록입니다.</p>
            {snapshot.spots[0]?.details ? (
              <p>지난 60일을 30일씩 나눠 경기당 누적 점유 시간이 더 짧은 기간을 기준으로 순위를 매깁니다. 한 번에 최대 160초까지 셉니다.</p>
            ) : <p>점유 횟수가 많은 순서입니다.</p>}
            <p>많은 팀이 자리를 잡는 곳이라는 뜻이고, 들어가면 이긴다는 보장은 아닙니다. 자기장 위치에 따라 달라집니다.</p>
            <p className="tabular-nums">{snapshot.from} ~ {snapshot.to} · 칸별 최소 {snapshot.minMatches}경기</p>
          </div>
        </>
      ) : (
        <p className="mt-1.5 text-xs text-slate-200" role="status">
          {status === "loading" ? "꿀자리 데이터를 불러오는 중입니다."
            : status === "error" ? "불러오기 실패. 꿀자리를 다시 켜 주세요."
              : "이 조건으로 수집된 경기가 아직 없습니다."}
        </p>
      )}
    </aside>
  );
}

const HoldSpotsLayer = memo(function HoldSpotsLayer({ map, data }: { map: SupportedMapId; data: NonNullable<HoldSpotResponse> }) {
  const { snapshot, teamSize } = data;
  return snapshot.spots.map((spot, index) => {
    const level = LEVELS.find((item) => index < item.top)!;
    const perTen = (10 * spot.holds / snapshot.matches).toFixed(1);
    const corner = (cx: number, cy: number) => toCalibratedCoords(
      toHoldSpotReplayUnits(cx * snapshot.cellMeters, map), toHoldSpotReplayUnits(cy * snapshot.cellMeters, map), map,
    );
    return (
      <Rectangle
        key={`${spot.x}:${spot.y}`}
        bounds={[corner(spot.x, spot.y), corner(spot.x + 1, spot.y + 1)]}
        pathOptions={{ color: level.color, weight: index < 5 ? 2 : 1, opacity: 0.95, fillColor: level.color, fillOpacity: level.fill }}
      >
        <Popup className="hold-spot-popup" maxWidth={250} autoPanPadding={[24, 48]}>
          <div className="break-keep text-xs leading-5 text-slate-800">
            <strong className="block text-[15px] tabular-nums text-slate-950">꿀자리 {index + 1}위</strong>
            <p className="!my-1 tabular-nums">
              {spot.matches.toLocaleString()}경기에서 {spot.holds.toLocaleString()}팀이 이 칸을 지켰습니다 · 10경기당 {perTen}팀
            </p>
            {spot.details ? (
              <>
                <p className="!my-1 tabular-nums">
                  이전 30일 {spot.holds - spot.details.recentHolds}회 · 최근 30일 {spot.details.recentHolds}회<br />
                  평균 점유 {spot.details.averageSeconds}초 (최대 160초 반영)
                </p>
                <p className="!my-1 border-t border-slate-200 pt-1 tabular-nums">
                  적 기절 {Math.round(100 * spot.details.attacks / spot.holds)}% · 아군 기절·사망 {Math.round(100 * spot.details.losses / spot.holds)}%
                </p>
                <p className="!my-1 text-slate-500">70초를 채운 뒤 최대 90초 동안 이 칸에서 해당 사건이 발생한 점유 비율입니다. 순위에는 반영하지 않습니다.</p>
              </>
            ) : (
              <p className="!my-1">
                3페이즈 이후 {holders(teamSize)} 70초 이상 머문 기록입니다. 같은 경기에서 여러 팀이 지켰으면 각각 셉니다.
              </p>
            )}
          </div>
        </Popup>
      </Rectangle>
    );
  });
});

export default HoldSpotsLayer;
