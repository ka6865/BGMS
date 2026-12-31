type Row = Record<string, any>;

/** 재현 조건: Esports 999개 뒤에 Garage 101002, 101001을 넣어 정렬 없는 조회에서는 마지막 ID가 잘린다. */
export const crowdedErangel = (): Row[] => [
  ...Array.from({ length: 999 }, (_, i) => ({ id: 102001 + i, type: "Esports", name: "E", x: i, y: i })),
  { id: 101002, type: "Garage", name: "G2", x: 100, y: 100 },
  { id: 101001, type: "Garage", name: "G1", x: 4196, y: 4032 },
];

/** map_markers만 흉내 내는 메모리 DB. 응답 상한 1000행과 기본 키 충돌을 재현한다. */
export function markerDb(rows: Row[], map = "Erangel") {
  const db = {
    rows: rows.map(r => ({ map_id: map, ...r })) as Row[],
    writes: [] as { kind: string; body?: any; ids?: number[] }[],
    reads: 0,
    failRead: 0,
    failWrite: "",
    /** DB에는 반영됐지만 응답이 끊긴 쓰기 */
    loseReply: "",
    /** 쓰기 직전에 다른 편집자가 끼어드는 상황 */
    beforeWrite: null as null | ((kind: string) => void),
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let kind = "select", body: any, sort = "", max = 1000;
      const run = () => {
        if (table !== "map_markers") return { data: [], error: null };
        if (kind !== "select") db.beforeWrite?.(kind);
        const hit = db.rows.filter(r => filters.every(f => f(r)));
        if (kind === "select") {
          if (++db.reads === db.failRead) return { data: null, error: { message: "page failed" } };
          if (sort) hit.sort((a, b) => a[sort] - b[sort]);
          return { data: hit.slice(0, Math.min(max, 1000)).map(r => ({ ...r })), error: null };
        }
        if (db.failWrite === kind) return { data: null, error: { message: kind + " failed" } };
        if (kind === "insert") {
          if (body.some((b: Row) => db.rows.some(r => r.id === b.id))) return { data: null, error: { code: "23505", message: "duplicate" } };
          db.rows.push(...body);
          db.writes.push({ kind, body });
        } else if (kind === "update") {
          hit.forEach(r => Object.assign(r, body));
          db.writes.push({ kind, body, ids: hit.map(r => r.id) });
        } else {
          db.rows = db.rows.filter(r => !hit.includes(r));
          db.writes.push({ kind, ids: hit.map(r => r.id) });
        }
        if (db.loseReply === kind) return { data: null, error: { message: "fetch failed" } };
        return { data: hit.map(r => ({ id: r.id })), error: null };
      };
      const query: any = {
        select: () => query, returns: () => query,
        order: (key: string) => { sort = key; return query; },
        limit: (n: number) => { max = n; return query; },
        eq: (k: string, v: any) => { filters.push(r => r[k] === v); return query; },
        gt: (k: string, v: any) => { filters.push(r => r[k] > v); return query; },
        neq: (k: string, v: any) => { filters.push(r => r[k] !== v); return query; },
        lt: (k: string, v: any) => { filters.push(r => r[k] < v); return query; },
        or: (v: string) => {
          const any = [...v.matchAll(/and\(id\.eq\.([^,]+),x\.eq\.([^,]+),y\.eq\.([^)]+)\)/g)].map(m => m.slice(1).join());
          filters.push(r => any.includes([r.id, r.x, r.y].join()));
          return query;
        },
        in: (k: string, v: any[]) => { filters.push(r => v.includes(r[k])); return query; },
        insert: (v: any) => { kind = "insert"; body = v; return query; },
        update: (v: any) => { kind = "update"; body = v; return query; },
        delete: () => { kind = "delete"; return query; },
        single: async () => ({ data: { role: "admin" }, error: null }),
        then: (ok: any, no: any) => Promise.resolve().then(run).then(ok, no),
      };
      return query;
    },
  };
  return db;
}
