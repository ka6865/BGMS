import L from "leaflet";
import { Marker, Popup } from "react-leaflet";
import { memo } from "react";
import type { SupportedMapId } from "@/lib/map-ids";
import { toHoldSpotReplayUnits, type HoldSpotResponse, type HoldSpotSnapshot } from "@/lib/hold-spots/snapshot";
import { toCalibratedCoords } from "@/utils/coordinate";
import styles from "./HoldSpotsLayer.module.css";

const LEVELS = [
  { label: "75% 이상", min: 75, color: "#6ee7b7" },
  { label: "50~74%", min: 50, color: "#fde68a" },
  { label: "50% 미만", min: 0, color: "#fca5a5" },
];

const pointIcons = LEVELS.map(({ color }) => L.divIcon({
  className: "grid place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-white",
  html: `<span aria-hidden="true" class="block size-3.5 rounded-full border-2 border-slate-950 shadow-[0_0_0_1px_#f8fafc]" style="background:${color}"></span>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
}));

export function HoldSpotsLegend({ data, status }: { data: HoldSpotResponse; status: "loading" | "ready" | "error" }) {
  const snapshot = data?.snapshot;
  const mode = data?.mode === "official" ? "일반전" : "경쟁전";
  return (
    <aside
      aria-label="꿀자리 지도 범례"
      className={`${styles.legend} pointer-events-none absolute top-14 left-3 z-[900] max-w-[calc(100%-1.5rem)] rounded-xl border border-white/15 bg-slate-950/95 px-3 py-2.5 text-white sm:top-auto sm:right-5 sm:bottom-5 sm:left-auto`}
    >
      <h2 className="text-sm font-semibold">다음 원 생존율</h2>
      {snapshot ? (
        <>
          <p className="mt-0.5 text-[11px] text-slate-200">{mode} 스쿼드 {snapshot.matches}경기 · 3페이즈 이후</p>
          {snapshot.spots.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums">
              {LEVELS.map(({ color, label }) => (
                <li className="flex items-center gap-1.5" key={label}>
                  <span aria-hidden="true" className="size-2 rounded-full" style={{ background: color }} />
                  {label}
                </li>
              ))}
            </ul>
          ) : <p className="mt-2 text-xs text-slate-200">표시 기준을 충족한 구역이 없습니다.</p>}
          <p className="mt-1.5 text-[11px] text-slate-200">
            {snapshot.from} ~ {snapshot.to} · 구역별 최소 {snapshot.minMatches}경기
          </p>
        </>
      ) : (
        <p className="mt-1 text-xs text-slate-200" role="status">
          {status === "loading" ? "꿀자리 데이터를 불러오는 중입니다."
            : status === "error" ? "불러오기 실패. 꿀자리 버튼을 다시 눌러 주세요."
              : "이 지도는 아직 수집된 표본이 없습니다."}
        </p>
      )}
    </aside>
  );
}

const HoldSpotsLayer = memo(function HoldSpotsLayer({ map, snapshot }: { map: SupportedMapId; snapshot: HoldSpotSnapshot }) {
  return snapshot.spots.map((spot) => {
    const rate = Math.floor(100 * spot.survived / spot.holds);
    const position = toCalibratedCoords(toHoldSpotReplayUnits(spot.x, map), toHoldSpotReplayUnits(spot.y, map), map);
    return (
        <Marker
          key={`${spot.x}:${spot.y}`}
          icon={pointIcons[LEVELS.findIndex((level) => rate >= level.min)]}
          position={position}
          title={`꿀자리 · 다음 원 생존율 ${rate}% · ${spot.matches}경기`}
          zIndexOffset={500}
        >
          <Popup className="hold-spot-popup" maxWidth={250} autoPanPadding={[24, 48]}>
            <div className="break-keep text-xs leading-5 text-slate-800">
              <strong className="block text-[15px] tabular-nums text-slate-950">다음 원 생존율 {rate}%</strong>
              <p className="!my-1 tabular-nums">
                {spot.holds}팀 중 {spot.survived}팀 생존 · {spot.matches}경기
              </p>
              <p className="!my-1">
                {snapshot.cellMeters}m 구역을 1분 넘게 점유한 뒤 다음 원까지 팀원 1명 이상이 살아남은 기록입니다.
              </p>
            </div>
          </Popup>
        </Marker>
    );
  });
});

export default HoldSpotsLayer;
