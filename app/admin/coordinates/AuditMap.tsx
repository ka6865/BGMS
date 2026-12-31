"use client";

import { unproject } from "@/utils/coordinate";
import { useEffect } from "react";
import { CircleMarker, ImageOverlay, MapContainer, Polyline, TileLayer, Tooltip, useMapEvents } from "react-leaflet";
import { CRS, latLngBounds } from "leaflet";
import "leaflet/dist/leaflet.css";
import { imageMeters, project, validPoint, worldMeters, type AuditMap, type Evidence, type Measurement, type Point } from "@/lib/pubg-analysis/coordinateAudit";

type Props = {
  name: AuditMap; value: Measurement; evidence: Evidence[]; focus: Point | null;
  image: string; opacity: number; pick: (p: Point) => void;
};

function View({ name, focus, pick }: Pick<Props, "name" | "focus" | "pick">) {
  const scale = imageMeters(name);
  const map = useMapEvents({
    click({ latlng }) {
      const p = unproject(latlng, scale);
      if (validPoint(p, worldMeters(name))) pick({ ...p, metersPerPixel: scale / 2 ** map.getZoom() });
    },
  });
  useEffect(() => {
    if (focus) map.setView(project(focus, scale), 0, { animate: false });
    else map.fitBounds([[0, 0], [8192, 8192]], { animate: false });
  }, [map, focus, scale]);
  return null;
}

const bounds = latLngBounds([0, 0], [8192, 8192]);
export default function AuditTileMap({ name, value, evidence, focus, image, opacity, pick }: Props) {
  const scale = imageMeters(name);
  const xy = (p: Point) => project(p, scale);
  const { origin, target, observed } = value;
  const side = worldMeters(name) / scale;
  return (
    <MapContainer className="isolate h-full w-full bg-zinc-950" crs={CRS.Simple} bounds={bounds}
      minZoom={-5} maxZoom={3} maxBounds={bounds.pad(0.25)} attributionControl={false} doubleClickZoom={false}>
      <TileLayer url={`/tiles/${name}/{z}/{x}/{y}.jpg`} minZoom={-5} maxZoom={3}
        maxNativeZoom={0} zoomOffset={5} bounds={bounds} noWrap />
      {image && <ImageOverlay url={image} opacity={opacity} bounds={[[8192 - side, 0], [8192, side]]} />}
      <View name={name} focus={focus} pick={pick} />
      {origin && target && <Polyline positions={[xy(origin), xy(target)]} color="#fbbf24" weight={2} dashArray="6 5" interactive={false} />}
      {target && observed && <Polyline positions={[xy(target), xy(observed)]} color="#2dd4bf" weight={3} interactive={false} />}
      {evidence.map((e, i) => <CircleMarker key={i} center={xy(e.point)} radius={5}
        pathOptions={{ color: e.kind === "파괴물" ? "#c4b5fd" : "#fb7185", weight: 2, fillOpacity: 0.5 }}>
        <Tooltip>{e.kind} · {(e.time / 1000).toFixed(1)}초</Tooltip>
      </CircleMarker>)}
      {([["출발", origin, "#38bdf8"], ["목표", target, "#fbbf24"], ["관측", observed, "#2dd4bf"]] as const)
        .map(([label, p, color]) => p && <CircleMarker key={label} center={xy(p)} radius={7}
          pathOptions={{ color: "#111827", fillColor: color, fillOpacity: 1, weight: 2 }} interactive={false}>
          <Tooltip permanent direction="top" offset={[0, -7]}>{label}</Tooltip>
        </CircleMarker>)}
    </MapContainer>
  );
}
