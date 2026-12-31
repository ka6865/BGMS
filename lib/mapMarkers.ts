import type { SupabaseClient } from "@supabase/supabase-js";

const PAGE = 500;

/** 응답 상한(max_rows)을 넘는 맵도 ID 순서로 끝까지 읽는다. 한 페이지라도 실패하면 부분 목록 대신 오류를 던진다. */
export async function fetchMapMarkers(db: SupabaseClient, map: string, columns = "*", types: string[] = []) {
  const rows: any[] = [];
  // 읽는 동안 앞쪽 행이 삭제돼도 밀리지 않도록 offset 대신 마지막 ID 뒤부터 잇는다.
  for (let last: number | null = null; ;) {
    let query = db.from("map_markers").select(columns).eq("map_id", map);
    if (types.length) query = query.in("type", types);
    if (last !== null) query = query.gt("id", last);
    const { data, error } = await query.order("id", { ascending: true }).limit(PAGE).returns<any[]>();
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
    last = data[data.length - 1].id;
  }
}

/** ID는 모든 맵이 함께 쓰는 기본 키다. 이 맵의 번호대를 다른 맵이 이미 쓰고 있으면 그 ID를 돌려준다. */
export async function fetchForeignIds(db: SupabaseClient, map: string) {
  const ids: number[] = [];
  const end = (MAP_CODES[map] + 1) * 100000;
  for (let last = MAP_CODES[map] * 100000; ;) {
    const { data, error } = await db.from("map_markers").select("id").neq("map_id", map)
      .gt("id", last).lt("id", end).order("id", { ascending: true }).limit(PAGE).returns<{ id: number }[]>();
    if (error) throw new Error(error.message);
    ids.push(...(data ?? []).map(r => r.id));
    if (!data || data.length < PAGE) return ids;
    last = ids[ids.length - 1];
  }
}

export type EditorMarker = { id: number; type: string; name: string; x: number; y: number };

const moved = (a: EditorMarker, b: EditorMarker) => a.x !== b.x || a.y !== b.y;
const same = (a: EditorMarker, b: EditorMarker) => !moved(a, b) && a.type === b.type && a.name === b.name;

// DB 함수 get_next_marker_id와 같은 번호를 쓴다.
const MAP_CODES: Record<string, number> = { Erangel: 1, Miramar: 2, Taego: 3, Deston: 4, Vikendi: 5, Rondo: 6 };
const TYPE_CODES: Record<string, number> = {
  Garage: 1, Esports: 2, Boat: 3, EsportsBoat: 4, Glider: 5, Key: 6, Porter: 7, SecretRoom: 8,
  GoldenMirado: 9, EsportsMirado: 10, EsportsPickup: 11, PoliceCar: 12, SecurityCard: 13, GasPump: 14, Snowmobile: 15,
};

export function nextMarkerId(map: string, type: string, used: Set<number>) {
  const prefix = MAP_CODES[map] * 100000 + (TYPE_CODES[type] ?? 99) * 1000;
  let id = prefix + 1;
  while (used.has(id)) id++;
  if (id >= prefix + 1000) throw new Error("이 유형의 마커 ID 범위가 가득 찼습니다.");
  used.add(id);
  return id;
}

/** 응답을 받지 못한 이전 쓰기라도 DB에 그대로 들어 있으면 내가 저장한 것으로 보고 기준에 넣는다. */
export function confirmWrites<T extends EditorMarker>(base: T[], unconfirmed: T[], remote: T[]) {
  const saved = new Map(base.map(v => [v.id, v]));
  const db = new Map(remote.map(v => [v.id, v]));
  for (const v of unconfirmed) {
    const now = db.get(v.id);
    if (now && same(now, v)) saved.set(v.id, now);
  }
  return [...saved.values()];
}

/**
 * 불러온 시점(base)과 저장 직전 DB(remote)를 비교해 내가 바꾼 행만 고른다.
 * taken은 다른 맵이 쓰는 ID다. 다른 편집자의 추가·수정은 rows에 합치고, 같은 행을 서로 다르게 바꾼 경우는 conflicts로 센다.
 */
export function planMarkerSave<T extends EditorMarker>(map: string, base: T[], current: T[], remote: T[], taken: number[] = []) {
  const foreign = new Set(taken);
  const before = new Map(base.map(v => [v.id, v]));
  const db = new Map(remote.map(v => [v.id, v]));
  const mine = new Set(current.map(v => v.id));
  const used = new Set([...before.keys(), ...db.keys(), ...mine, ...taken]);
  const rows: T[] = [], insert: T[] = [], update: { from: T; to: T }[] = [], remove: T[] = [];
  let conflicts = 0;

  for (const v of current) {
    const old = before.get(v.id), now = db.get(v.id);
    const next = { ...v, x: Math.round(v.x), y: Math.round(v.y) };
    if (!old) {
      if (now && same(now, next)) { rows.push(now); continue; }
      if (now) rows.push(now);
      if (now || foreign.has(v.id)) next.id = nextMarkerId(map, v.type, used);
      insert.push(next);
      rows.push(next);
    } else if (!moved(v, old)) {
      if (now) rows.push(now);
    } else if (now && same(now, next)) {
      rows.push(now);
    } else if (!now || !same(now, old)) {
      conflicts++;
    } else {
      update.push({ from: now, to: next });
      rows.push(next);
    }
  }
  for (const now of remote) {
    if (mine.has(now.id)) continue;
    const old = before.get(now.id);
    if (!old) rows.push(now);
    else if (same(now, old)) remove.push(now);
    else conflicts++;
  }
  return { rows, insert, update, remove, conflicts };
}

/**
 * 새 행은 upsert 없이 넣어 ID가 겹치면 DB가 거부하고, 이동과 삭제는 확인한 좌표가 그대로일 때만 적용한다.
 * 중간에 실패해도 어디까지 저장됐는지 알 수 있도록 성공한 쓰기마다 saved를 갱신한다.
 */
export async function writeMarkerPlan<T extends EditorMarker>(
  db: SupabaseClient, map: string, plan: Pick<ReturnType<typeof planMarkerSave<T>>, "insert" | "update" | "remove">, saved: Map<number, T>,
) {
  if (plan.insert.length) {
    const { error } = await db.from("map_markers").insert(plan.insert.map(({ id, name, type, x, y }) => ({ id, map_id: map, name, type, x, y })));
    if (error) throw new Error(error.code === "23505" ? "새 마커 ID가 이미 쓰이고 있어 추가하지 않았습니다. 다시 저장해 주세요." : error.message);
    for (const v of plan.insert) saved.set(v.id, v);
  }
  for (const { from, to } of plan.update) {
    const { data, error } = await db.from("map_markers").update({ x: to.x, y: to.y })
      .eq("id", from.id).eq("map_id", map).eq("x", from.x).eq("y", from.y).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("저장하는 동안 다른 편집자가 같은 마커를 바꿨습니다. 맵을 다시 불러오세요.");
    saved.set(to.id, to);
  }
  // 조건이 주소에 실리므로 길이 제한을 넘지 않게 나눈다.
  for (let i = 0; i < plan.remove.length; i += 50) {
    const rows = plan.remove.slice(i, i + 50);
    const { data, error } = await db.from("map_markers").delete().eq("map_id", map)
      .or(rows.map(v => `and(id.eq.${v.id},x.eq.${v.x},y.eq.${v.y})`).join(",")).select("id");
    if (error) throw new Error(error.message);
    for (const { id } of data ?? []) saved.delete(id);
    if (data?.length !== rows.length) throw new Error("저장하는 동안 다른 편집자가 지우려던 마커를 바꿨습니다. 다시 저장하면 최신 상태와 대조합니다.");
  }
}
