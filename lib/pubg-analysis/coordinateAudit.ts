import { distanceSamples, summarizeDistances, type DistanceSummary } from "./distanceAudit";
import { MAP_IDS, MAP_NAMES } from "./constants";
import { metersPerUnit } from "../replay/replayCamera";
export { imageMeters, project } from "@/utils/coordinate";
import { TELEMETRY_TO_HEIGHTMAP } from "../heightmapCoords";

export const auditMaps = ["Erangel", "Miramar", "Taego", "Rondo", "Deston", "Vikendi", "Sanhok"] as const;
export type AuditMap = typeof auditMaps[number];
export const auditMapName = (map: AuditMap) =>
  MAP_NAMES[Object.keys(MAP_IDS).find(key => MAP_IDS[key] === map.toLowerCase())!];
export const worldMeters = (map: AuditMap) => Math.round(8192 * metersPerUnit(map) / TELEMETRY_TO_HEIGHTMAP);

export type Point = { x: number; y: number; metersPerPixel?: number };
export type Evidence = { point: Point; time: number; kind: "플레이어" | "차량" | "파괴물" | "아이템 드롭" };
export type Shot = { origin: Point; time: number; linkable: boolean; hits: Evidence[]; drops: Evidence[]; candidates?: Evidence[] };
export type AuditMatch = { distances: DistanceSummary; map: AuditMap; shots: Shot[]; objectCount: number; skipped: number; unmatched: number };
export const separation = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function validPoint(p: Point, size: number) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.x >= 0 && p.y >= 0 && p.x <= size && p.y <= size;
}

type Actor = { accountId?: string; location?: Point };
type Event = {
  _T: string; _D: string; mapName?: string; attackId?: number; damageCauserName?: string;
  attacker?: Actor; victim?: Actor; character?: Actor; objectLocation?: Point;
  vehicle?: { vehicleId?: string; location?: Point };
};

function matchKey(e: Event) {
  const user = e.attacker?.accountId;
  return typeof user === "string" && user && Number.isSafeInteger(e.attackId) && e.attackId! >= 0
    ? user + "/" + e.attackId : null;
}

// 원본만 사용한다. 축약 리플레이는 본체 위치와 파괴 이벤트가 빠질 수 있다.
function auditHeader(input: unknown, expectedMap?: string) {
  if (!Array.isArray(input)) throw new Error("원본 텔레메트리 JSON 배열이 필요합니다.");
  const events: Event[] = input;
  const starts = events.filter(e => e?._T === "LogMatchStart");
  const start = starts[0];
  const epoch = Date.parse(start?._D);
  if (starts.length !== 1 || !Number.isFinite(epoch) || !start.mapName || (expectedMap && expectedMap !== start.mapName)) {
    throw new Error("한 경기의 시작 시각과 맵을 확인해 주세요.");
  }
  const definitions = events.filter(e => e?._T === "LogMatchDefinition") as { MatchId?: unknown; matchId?: unknown; match_id?: unknown }[];
  if (definitions.length > 1) throw new Error("경기 정의가 여러 개입니다. 한 경기의 원본만 선택해 주세요.");
  const id = definitions[0]?.MatchId ?? definitions[0]?.matchId ?? definitions[0]?.match_id;
  const map = auditMaps.find(m => m.toLowerCase() === MAP_IDS[start.mapName!]);
  if (!map) throw new Error("지원하지 않는 전장입니다.");
  const end = Math.min(...events.filter(e => e?._T === "LogMatchEnd").map(e => Date.parse(e._D)));
  return { map, epoch, end, id, input, events, size: worldMeters(map) };
}

export type Snapshot = Record<AuditMap | "all", DistanceSummary>;

export async function auditDistanceFiles(files: File[]) {
  const seen = new Set<string>();
  const games: { map: AuditMap; sample: ReturnType<typeof distanceSamples> }[] = [];
  let duplicates = 0, failed = 0;
  for (const file of files) {
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error("크기 초과");
      const input: unknown = JSON.parse(await file.text());
      const { map, size, epoch, end, id, input: raw } = auditHeader(input);
      if (typeof id !== "string" || !/^match\..+\.[^.]+$/.test(id)) throw new Error("경기 ID 누락");
      if (seen.has(id)) { duplicates++; continue; }
      games.push({ map, sample: distanceSamples(raw, map, size, epoch, end) });
      seen.add(id);
    } catch {
      failed++;
    }
  }
  if (!games.length) throw new Error("집계 가능한 경기가 없습니다. 경기 정의와 시작 이벤트가 있는 100MB 이하 원본 JSON을 선택해 주세요.");
  const snapshot = Object.fromEntries([...auditMaps, "all"].map(m => [
    m, summarizeDistances(games.filter(g => m === "all" || g.map === m).map(g => g.sample)),
  ])) as Snapshot;
  return { snapshot, duplicates, failed };
}

export function readCoordinateAudit(input: unknown, expectedMap?: string): AuditMatch {
  const { map, epoch, end, events, size, input: raw } = auditHeader(input, expectedMap);
  function point(loc?: Point) {
    if (!loc || !Number.isFinite(loc.x) || !Number.isFinite(loc.y)) return null;
    const p = { x: loc.x / 100, y: loc.y / 100 };
    return validPoint(p, size) ? p : null;
  }
  const shots: Shot[] = [];
  let objectCount = 0;
  const byKey = new Map<string, Shot | null>();
  const operators = new Map<Shot, string>();
  let skipped = 0, unmatched = 0;
  for (const e of events) {
    if (e?._T !== "LogPlayerAttack" || e.vehicle?.vehicleId !== "MortarPawn_C") continue;
    const origin = point(e.vehicle.location);
    const time = Date.parse(e._D) - epoch;
    const key = matchKey(e);
    if (!origin || !Number.isFinite(time) || time < 0) {
      skipped++;
      if (key) byKey.set(key, null);
      continue;
    }
    const shot: Shot = { origin, time, linkable: false, hits: [], drops: [] };
    shots.push(shot);
    if (key) byKey.set(key, byKey.has(key) ? null : shot);
    if (typeof e.attacker?.accountId === "string" && e.attacker.accountId) {
      shot.candidates = [];
      operators.set(shot, e.attacker.accountId);
    }
  }
  for (const shot of byKey.values()) if (shot) shot.linkable = true;
  const drops = new Map<string, Evidence[]>();
  const actors = new Set(operators.values());
  for (const e of events) {
    if (e?._T === "LogItemDrop" && e.character?.accountId && actors.has(e.character.accountId)) {
      const p = point(e.character.location);
      const time = Date.parse(e._D) - epoch;
      if (p && Number.isFinite(time)) {
        const id = e.character.accountId;
        const list = drops.get(id) ?? [];
        list.push({ kind: "아이템 드롭", time, point: p });
        drops.set(id, list);
      }
    }
    if (e?.damageCauserName !== "Mortar_Projectile_C") continue;
    const time = Date.parse(e._D) - epoch;
    if (e._T === "LogObjectDestroy") {
      const p = point(e.objectLocation);
      if (!p || !Number.isFinite(time) || time < 0) continue;
      objectCount++;
      // 파괴 이벤트에는 attackId가 없어 같은 사용자의 여러 발과 겹칠 수 있다.
      for (const [shot, id] of operators) {
        if (e.character?.accountId === id && time >= shot.time && time - shot.time <= 30000) {
          shot.candidates?.push({ kind: "파괴물", time, point: p });
        }
      }
      continue;
    }
    if (e._T !== "LogPlayerTakeDamage" && e._T !== "LogVehicleDamage") continue;
    const shot = byKey.get(matchKey(e) ?? "");
    const player = e._T === "LogPlayerTakeDamage";
    const p = point(player ? e.victim?.location : e.vehicle?.location);
    if (!shot || !p || !Number.isFinite(time) || time < shot.time || time - shot.time > 60000) {
      unmatched++;
      continue;
    }
    shot.hits.push({ kind: player ? "플레이어" : "차량", time, point: p });
  }
  for (const [shot, id] of operators) {
    shot.drops = (drops.get(id) ?? []).filter(d => d.time > shot.time && d.time <= shot.time + 180000);
  }
  return { map, distances: summarizeDistances([distanceSamples(raw, map, size, epoch, end)]), shots: shots.sort((a, b) => a.time - b.time), objectCount, skipped, unmatched };
}

export type Measurement = { origin?: Point; target?: Point; observed?: Point; ping?: number; setting?: number };

export function comparePoints({ origin, target, observed, ping }: Measurement) {
  const planned = origin && target ? separation(origin, target) : null;
  const actual = origin && observed ? separation(origin, observed) : null;
  return {
    planned, actual,
    miss: target && observed ? separation(target, observed) : null,
    pingDelta: planned !== null && ping !== undefined ? planned - ping : null,
  };
}

export function replacePoint(value: Measurement, key: "origin" | "target" | "observed", p: Point): Measurement {
  if (key === "origin") return { origin: p };
  if (key === "target") return { origin: value.origin, target: p };
  return { ...value, observed: p };
}
