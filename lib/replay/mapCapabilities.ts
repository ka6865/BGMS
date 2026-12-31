import { resolveSupportedMap, type SupportedMapId } from "@/lib/map-ids";

export const SUPPORTED_3D_MAP_IDS = [
  "Erangel",
  "Miramar",
  "Vikendi",
  "Taego",
  "Deston",
  "Rondo",
] as const;

export type Supported3DMapId = (typeof SUPPORTED_3D_MAP_IDS)[number];

export type Replay3DMapCapability = {
  id: Supported3DMapId;
  displayName: string;
};

const capabilities: Record<Supported3DMapId, Replay3DMapCapability> = {
  Erangel: { id: "Erangel", displayName: "에란겔" },
  Miramar: { id: "Miramar", displayName: "미라마" },
  Vikendi: { id: "Vikendi", displayName: "비켄디" },
  Taego: { id: "Taego", displayName: "태이고" },
  Deston: { id: "Deston", displayName: "데스턴" },
  Rondo: { id: "Rondo", displayName: "론도" },
};

export function resolve3DMapCapability(mapName: string): Replay3DMapCapability | null {
  const alias = resolveSupportedMap(mapName);
  const mapId = SUPPORTED_3D_MAP_IDS.find((id) => id === alias);
  return mapId ? capabilities[mapId] : null;
}

// 2D 리플레이는 /maps/[mapId] 라우트가 지원하는 지도만 연다. 지원 목록 밖의 맵은 404가 되므로 null을 돌려준다.
export function resolve2DReplayMapId(mapName: string): SupportedMapId | null {
  return resolveSupportedMap(mapName);
}

export function get2DReplayUnsupportedMessage(mapName: string): string {
  const displayName = mapName.trim() || "이";
  return `${displayName} 맵은 현재 2D 리플레이를 지원하지 않습니다.`;
}

export function get3DReplayUnsupportedMessage(mapName: string): string {
  const displayName = mapName.trim() || "이";
  return `${displayName} 맵은 현재 3D 리플레이를 지원하지 않습니다. 2D 리플레이를 이용해 주세요.`;
}
