"use client";

import { useEffect, useState } from "react";
import { heightmapElevationMeters, heightmapUrl, leafletToHeightmapPixel, mapImageScale } from "@/lib/heightmapCoords";
import { resolve3DMapCapability } from "@/lib/replay/mapCapabilities";

// undefined는 로딩 중, null은 자료 없음이다. 해발 0m와 구분한다.
export function useTerrain(map: string) {
  const id = resolve3DMapCapability(map)?.id;
  const [source, setSource] = useState<{ id: string; image: HTMLImageElement | null }>();
  useEffect(() => {
    if (!id) return;
    const img = new Image();
    img.onload = () => setSource({ id, image: img });
    img.onerror = () => setSource({ id, image: null });
    img.src = heightmapUrl(id);
    return () => { img.onload = img.onerror = null; };
  }, [id]);
  return !id ? null : source?.id === id ? source.image : undefined;
}

export function elevationAt(image: HTMLImageElement | null | undefined, map: string, lat: number, lng: number) {
  if (!image) return null;
  const scale = mapImageScale(map);
  const side = 8192 * scale;
  if (!(lng >= 0 && lng <= side && lat <= 8192 && lat >= 8192 - side)) return null;
  const { x, y } = leafletToHeightmapPixel(lat, lng, image.naturalWidth, image.naturalHeight, scale);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    return pixel[3] ? heightmapElevationMeters(pixel[0]) : null;
  } catch {
    return null;
  }
}
