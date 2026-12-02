"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, CircleMarker, Marker, Tooltip, useMap } from "react-leaflet";
import { CRS, DomEvent, divIcon, type DivIcon, type LeafletMouseEvent } from "leaflet";
import { ArrowUpRight, Expand, Maximize, Minimize, Minus, Plus } from "lucide-react";
import "leaflet/dist/leaflet.css";
import { CATEGORIES, MAP_BOUNDS, MAP_REGIONS, STUNT_SOURCE, mapToWorld, tileCropRight, worldToMap, type Category, type Landmark } from "@/lib/gta6/map";
import styles from "./gta6.module.css";

const dayPreviewTileUrl = "https://raw.githubusercontent.com/rolux/gtadb.org/d406fea099e1df2bce42fd6b87eed04bce646629/maps/tiles/6/day/{z}/{z},{y},{x}.jpg";
const overviewBounds: [[number, number], [number, number]] = [worldToMap([-11000, -9000]), worldToMap([3500, 10000])];
const regionLabels = MAP_REGIONS.map(region => ({ ...region,
  position: worldToMap(region.coordinates),
  icon: divIcon({ className: styles.regionLabel, html: region.name, iconSize: [110, 24], iconAnchor: [55, 12] }),
}));

function MapControls({ selected }: { selected: Landmark | null }) {
  const map = useMap();
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    map.fitBounds(overviewBounds, { padding: [12, 12], animate: false });
    if (controls.current) {
      DomEvent.disableClickPropagation(controls.current);
      DomEvent.disableScrollPropagation(controls.current);
    }
  }, [map]);
  useEffect(() => {
    if (selected) map.setView(worldToMap(selected.coordinates), Math.max(map.getZoom(), -1), { animate: false });
  }, [map, selected]);
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  // iPhone Safari처럼 요소 전체 화면을 지원하지 않는 브라우저에서는 버튼을 숨긴다.
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    setCanFullscreen(document.fullscreenEnabled);
    const sync = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void map.getContainer().parentElement?.requestFullscreen().catch(() => setCanFullscreen(false));
  }
  return <div ref={controls} className={styles.controls} role="group" aria-label="지도 조작">
    <button type="button" onClick={() => map.zoomIn()} aria-label="지도 확대" title="확대"><Plus size={19} /></button>
    <button type="button" onClick={() => map.zoomOut()} aria-label="지도 축소" title="축소"><Minus size={19} /></button>
    <button type="button" onClick={() => map.fitBounds(overviewBounds, { padding: [16, 16] })} aria-label="전체 지도 보기" title="전체 지도"><Expand size={18} /></button>
    {canFullscreen && <button type="button" onClick={toggleFullscreen} aria-pressed={fullscreen} aria-label={fullscreen ? "전체 화면 끝내기" : "지도 전체 화면"} title="전체 화면">
      {fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}</button>}
  </div>;
}

// 마우스가 가리키는 게임 좌표를 보여 준다. 장소 상세의 '게임 좌표'와 같은 단위다.
function PointerCoordinates() {
  const map = useMap();
  const [point, setPoint] = useState<[number, number] | null>(null);
  useEffect(() => {
    const move = (event: LeafletMouseEvent) => setPoint(mapToWorld(event.latlng.lat, event.latlng.lng));
    const leave = () => setPoint(null);
    map.on("mousemove", move);
    map.on("mouseout", leave);
    return () => { map.off("mousemove", move); map.off("mouseout", leave); };
  }, [map]);
  if (!point) return null;
  return <p aria-hidden className="pointer-events-none absolute bottom-6 right-3 z-[500] rounded pointer-coarse:hidden bg-zinc-950/90 px-2 py-1 text-[11px] tabular-nums text-zinc-200">
    X {point[0].toFixed(0)} / Y {point[1].toFixed(0)}</p>;
}

// 가까이 확대했을 때만 분류 글자 배지를 쓴다. 멀리서는 수천 개를 캔버스 원으로 그려야 가볍다.
const BADGE_ZOOM = -1;
const badgeIcons = new Map<string, DivIcon>();
// 첫 글자가 겹치는 분류(공공 기관·공공 시설, 기반 시설·기타)만 따로 정한다. 미분류 건물은 배지 없이 작은 점으로 둔다.
const badgeText: Partial<Record<Category, string>> = { government: "관", other: "·" };
function badgeIcon(category: Category, visited: boolean) {
  const key = `${category}:${visited}`;
  let icon = badgeIcons.get(key);
  if (!icon) {
    icon = divIcon({ className: `${styles.placeBadge}${visited ? ` ${styles.placeBadgeVisited}` : ""}`, iconSize: [22, 22], iconAnchor: [11, 11],
      html: `<span style="background:${CATEGORIES[category].color}">${badgeText[category] ?? CATEGORIES[category].label[0]}</span>` });
    badgeIcons.set(key, icon);
  }
  return icon;
}
// 선택 표시는 배지와 같은 marker pane에 두어야 가까이 확대해도 주변 배지 아래로 깔리지 않는다.
const selectedIcon = divIcon({ className: styles.selectedMarker, iconSize: [24, 24], iconAnchor: [12, 12] });

const PlaceMarker = memo(function PlaceMarker({ place, radius, badge, visited, onSelect }: {
  place: Landmark; radius: number; badge: boolean; visited: boolean; onSelect: (id: string) => void;
}) {
  const center = useMemo(() => worldToMap(place.coordinates), [place.coordinates]);
  const pathOptions = useMemo(() => ({ color: "#27272a", weight: 1,
    fillColor: CATEGORIES[place.category].color, fillOpacity: visited ? 0.35 : 0.9 }), [place.category, visited]);
  const eventHandlers = useMemo(() => ({ click: () => onSelect(place.id) }), [onSelect, place.id]);
  if (badge) return <Marker position={center} icon={badgeIcon(place.category, visited)} title={place.name} eventHandlers={eventHandlers}>
    <Tooltip direction="top" offset={[0, -10]}>{place.name} · {place.id}</Tooltip>
  </Marker>;
  return <CircleMarker center={center} radius={radius} pathOptions={pathOptions} eventHandlers={eventHandlers}>
    <Tooltip direction="top">{place.name} · {place.id}</Tooltip>
  </CircleMarker>;
});

function PlaceMarkers({ places, selected, visited, onSelect }: {
  places: Landmark[]; selected: Landmark | null; visited: Set<string>; onSelect: (id: string) => void;
}) {
  const map = useMap();
  const [view, setView] = useState(() => ({ zoom: map.getZoom(), bounds: map.getBounds().pad(0.15) }));
  useEffect(() => {
    const refresh = () => setView({ zoom: map.getZoom(), bounds: map.getBounds().pad(0.15) });
    map.on("moveend", refresh);
    return () => { map.off("moveend", refresh); };
  }, [map]);
  const { zoom, bounds } = view;
  const radius = zoom < -5 ? 1.5 : zoom < -3 ? 2.5 : 4;
  return <>
    {zoom < -3.5 && regionLabels.map(region => <Marker key={region.name} position={region.position}
      icon={region.icon} interactive={false} keyboard={false} zIndexOffset={-1000} />)}
    {places.filter(place => place.id !== selected?.id && (zoom >= -4 || !place.name.startsWith("이름 미확인")))
      .filter(place => bounds.contains(worldToMap(place.coordinates))).map(place =>
        <PlaceMarker key={place.id} place={place} radius={radius} badge={zoom >= BADGE_ZOOM && place.category !== "unknown"} visited={visited.has(place.id)} onSelect={onSelect} />)}
    {selected && <Marker position={worldToMap(selected.coordinates)} icon={selectedIcon} interactive={false} keyboard={false} zIndexOffset={1000}>
      <Tooltip direction="top" offset={[0, -12]} permanent>{selected.name}</Tooltip>
    </Marker>}
    {zoom < -4 && <p className="pointer-events-none absolute bottom-6 left-3 z-[500] max-w-[calc(100%-80px)] rounded bg-zinc-950/90 px-2 py-1 text-[10px] leading-relaxed text-zinc-200">확대하면 전체 장소 표시</p>}
  </>;
}

export default function GtaMap({ places, selected, visited, onSelect }: {
  places: Landmark[]; selected: Landmark | null; visited: Set<string>; onSelect: (id: string) => void;
}) {
  // 출시판 타일은 출처와 재배포 권리를 확인하기 전까지 개발 환경에서만 미리 본다.
  const canPreviewDay = process.env.NODE_ENV === "development";
  const [dayPreview, setDayPreview] = useState(() => canPreviewDay
    && new URLSearchParams(window.location.search).get("tiles") === "day");
  const [tileError, setTileError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!canPreviewDay) return;
    function syncLayer() {
      const next = new URLSearchParams(window.location.search).get("tiles") === "day";
      if (next !== dayPreview) {
        setDayPreview(next);
        setTileError(false);
      }
    }
    window.addEventListener("popstate", syncLayer);
    return () => window.removeEventListener("popstate", syncLayer);
  }, [canPreviewDay, dayPreview]);

  function changeLayer(next: boolean) {
    if (next === dayPreview) return;
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("tiles", "day");
    else url.searchParams.delete("tiles");
    window.history.replaceState(null, "", url);
    setDayPreview(next);
    setTileError(false);
  }

  return <div className={`${styles.map} relative h-full w-full`} style={{ background: dayPreview ? "#2f90b0" : "#2c66a5" }} data-testid="gta6-map">
    <MapContainer center={worldToMap([-4000, 2000])} zoom={-4} minZoom={-7} maxZoom={2}
      zoomSnap={0} zoomAnimation={false} wheelDebounceTime={16} wheelPxPerZoomLevel={20}
      crs={CRS.Simple} maxBounds={MAP_BOUNDS} maxBoundsViscosity={0.8} preferCanvas zoomControl={false}
      style={{ height: "100%", width: "100%", background: "transparent" }}>
      <TileLayer key={`${dayPreview}-${attempt}`} url={dayPreview ? dayPreviewTileUrl : "/gta6/tiles/yanis-18/{z}/{z},{y},{x}.jpg"} bounds={MAP_BOUNDS}
        minZoom={-7} maxZoom={2} minNativeZoom={-5} maxNativeZoom={dayPreview ? 1 : 0} zoomOffset={5} noWrap
        attribution={(dayPreview
          ? '게임 지도 © Rockstar Games / Take-Two · <a href="https://github.com/rolux/gtadb.org/tree/d406fea099e1df2bce42fd6b87eed04bce646629/maps/tiles/6/day" target="_blank" rel="noreferrer">GTADB Day 타일</a>'
          : '<a href="https://github.com/rolux/gtadb.org" target="_blank" rel="noreferrer">gtadb.org and all contributors</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>')
          + ` · <a href="${STUNT_SOURCE}" target="_blank" rel="noreferrer">스턴트 점프 출처</a>`}
        eventHandlers={{
          tileloadstart: ({ tile, coords }) => { if (!dayPreview) tile.style.clipPath = `inset(0 ${tileCropRight(coords.x, coords.z)}px 0 0)`; },
          tileerror: () => setTileError(true),
        }} />
      <PlaceMarkers places={places} selected={selected} visited={visited} onSelect={onSelect} />
      <MapControls selected={selected} />
      <PointerCoordinates />
    </MapContainer>
    <div role="group" aria-label="지도 배경" className="absolute left-3 top-3 z-[500] flex max-w-[calc(100%-80px)] flex-wrap items-center gap-1 rounded-lg bg-zinc-950 p-1 shadow-lg">
      {canPreviewDay ? <>
        <button type="button" aria-pressed={!dayPreview} title="커뮤니티 추정 지도"
          className={styles.layerButton} onClick={() => changeLayer(false)}>YANIS v18</button>
        <button type="button" aria-pressed={dayPreview} title="출시판 지도 미리보기"
          className={styles.layerButton} onClick={() => changeLayer(true)}>Day 미리보기</button>
      </> : <p className="px-2 text-xs font-medium text-zinc-100">
        YANIS v18 <span className="ml-1 text-zinc-300">커뮤니티 추정 지도</span>
      </p>}
      <a href={`https://map.gtadb.org/?v=6#VI${selected && selected.category !== "stunt" ? `,${selected.id}` : ""}`} target="_blank" rel="noreferrer"
        aria-label="GTADB Day 원본 지도 (새 탭)" className={`${styles.layerButton} inline-flex items-center gap-1 underline underline-offset-4`}>
        Day 원본 <ArrowUpRight size={13} aria-hidden />
      </a>
    </div>
    {tileError && <div role="alert" className="absolute bottom-8 left-3 right-16 z-[500] rounded-lg bg-zinc-950 p-3 text-xs leading-relaxed text-zinc-100">
      일부 지도를 불러오지 못했습니다.
      <button type="button" className="ml-2 min-h-11 px-2 font-semibold text-amber-300 underline" onClick={() => { setTileError(false); setAttempt(a => a + 1); }}>다시 불러오기</button>
    </div>}
  </div>;
}
