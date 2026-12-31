import type { SupportedMapId } from "./map-ids";

// public/tiles/<map> Git tree. 타일 교체 때 해당 전장만 갱신한다.
export const tileVersions: Record<SupportedMapId, string> = {
  Deston: "00bf82582168",
  Erangel: "b070ca036da7",
  Miramar: "e52b876a6d85",
  Rondo: "91e4f9e0dd69",
  Sanhok: "00ecb460a5b9",
  Taego: "091f66e6d46f",
  Vikendi: "2258fc8d81a9",
};

export const markerSpace = {
  version: "tile-v1", unit: "tile", origin: "south-west", xAxis: "east", yAxis: "north", extent: 8192,
} as const;

export const tileValue = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= markerSpace.extent;

type Marker = { x: number; y: number; type: string; name: string };

export function markerPreview(input: unknown, map: SupportedMapId, categories: string[]) {
  const legacy = Array.isArray(input);
  if (!input || typeof input !== "object") throw new Error("마커 파일 형식을 확인하세요.");
  const doc = input as Record<string, unknown>;
  const rows = legacy ? input : doc.markers;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw new Error("1~5,000개 마커를 선택하세요.");
  const space = doc.coordinates as Record<string, unknown> | undefined;
  if (!legacy && (doc.mapId !== map || doc.tileVersion !== tileVersions[map] || Object.entries(markerSpace).some(([k, v]) => space?.[k] !== v))) {
    throw new Error("전장·타일 버전 또는 좌표 규격이 일치하지 않습니다.");
  }
  const markers: Marker[] = rows.map((row, i) => {
    const type = legacy ? row?.type : row?.layer;
    if (!row || [row.map_id, row.mapId].some(id => id !== undefined && id !== map)
      || (row.tileVersion !== undefined && row.tileVersion !== tileVersions[map])
      || !categories.includes(type) || !tileValue(row.x) || !tileValue(row.y)
      || ["unit","origin","coordinates","xAxis","yAxis","extent","version"].some(k => k in row && row[k] !== markerSpace[k as keyof typeof markerSpace])) {
      throw new Error(`${i + 1}번째 마커의 전장·유형·좌표를 확인하세요.`);
    }
    const name = legacy ? row.name : row.label;
    return { x: row.x, y: row.y, type, name: typeof name === "string" ? name : "" };
  });
  return { markers, legacy, map };
}
