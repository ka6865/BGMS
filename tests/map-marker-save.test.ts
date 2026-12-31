import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { confirmWrites, fetchForeignIds, fetchMapMarkers, nextMarkerId, planMarkerSave, writeMarkerPlan } from "@/lib/mapMarkers";
import { crowdedErangel, markerDb } from "./helpers/markerDb";

const at = (id: number, x: number, extra = {}) => ({ id, type: "Garage", name: "G", x, y: 10, ...extra });
const plan = (base: any[], current: any[], remote: any[]) => planMarkerSave("Erangel", base, current, remote);
const read = (db: ReturnType<typeof markerDb>) => fetchMapMarkers(db as any, "Erangel");
const write = (db: ReturnType<typeof markerDb>, p: ReturnType<typeof plan>, saved = new Map<number, any>()) => writeMarkerPlan(db as any, "Erangel", p, saved);

it("상한을 넘는 맵을 끝까지 읽고 중간 페이지가 실패하면 부분 목록을 돌려주지 않는다", async () => {
  const db = markerDb(crowdedErangel());
  const ids = (await read(db)).map(r => r.id);
  expect(new Set(ids).size).toBe(1001);
  expect(ids).toContain(101001);
  expect(nextMarkerId("Erangel", "Garage", new Set(ids))).toBe(101003);
  for (const page of [1, 2, 3]) {
    db.reads = 0; db.failRead = page;
    await expect(read(db)).rejects.toThrow("page failed");
  }
});

it("바꾸지 않은 행은 쓰지 않고 다른 편집자의 추가·이동·삭제를 유지한다", () => {
  const base = [at(1, 1.5), at(2, 2), at(3, 3), at(4, 4)];
  const result = plan(base, [at(1, 1.5), at(2, 20.4), at(3, 3)], [at(1, 99), at(2, 2), at(4, 4), at(5, 5)]);
  expect(result).toMatchObject({ conflicts: 0, insert: [], update: [{ from: { x: 2 }, to: { id: 2, x: 20 } }], remove: [{ id: 4 }] });
  expect(result.rows.map(r => [r.id, r.x])).toEqual([[1, 99], [2, 20], [5, 5]]);
});

it("같은 행을 서로 다르게 이동하거나 지우면 충돌로 센다", () => {
  const base = [at(1, 1), at(2, 2), at(3, 3)];
  expect(plan(base, [at(1, 10), at(2, 20)], [at(1, 11), at(3, 33)]).conflicts).toBe(3);
  expect(plan(base, [at(1, 10), at(2, 2), at(3, 3)], [at(1, 10), at(2, 2), at(3, 3)])).toMatchObject({ conflicts: 0, update: [] });
});

it("동시에 같은 새 ID를 쓰면 기존 행은 두고 내 마커에 다른 ID를 준다", async () => {
  const db = markerDb([at(101001, 7)]);
  const result = plan([], [at(101001, 50)], await read(db));
  expect(result.insert).toMatchObject([{ id: 101002, x: 50 }]);
  await write(db, result);
  expect(db.rows.map(r => [r.id, r.x])).toEqual([[101001, 7], [101002, 50]]);
});

it("대조 직후 끼어든 추가와 이동도 덮어쓰지 않는다", async () => {
  const db = markerDb([at(1, 1)]);
  const result = plan([at(1, 1)], [at(1, 10), at(101001, 50)], await read(db));
  db.rows.push({ ...at(101001, 7), map_id: "Erangel" });
  await expect(write(db, result)).rejects.toThrow("ID");
  db.rows.pop();
  db.rows[0].x = 2;
  await expect(write(db, result)).rejects.toThrow("다른 편집자");
  expect(db.rows[0].x).toBe(2);
});

it("일부만 저장된 뒤 다시 저장해도 새 마커가 중복되지 않는다", async () => {
  const db = markerDb([at(1, 1), at(2, 2), at(101001, 7)]);
  const base = [at(1, 1), at(2, 2)];
  const remote = await read(db);
  const first = plan(base, [at(1, 10), at(101001, 50)], remote);
  db.failWrite = "update";
  await expect(write(db, first)).rejects.toThrow();
  db.failWrite = "";
  const second = plan(remote, first.rows, await read(db));
  expect(second).toMatchObject({ conflicts: 0, insert: [], remove: [{ id: 2 }] });
  await write(db, second);
  expect(db.rows.map(r => [r.id, r.x])).toEqual([[1, 10], [101001, 7], [101002, 50]]);
});

it("대조 뒤 다른 편집자가 옮긴 마커는 지우지 않고 나머지 삭제 결과만 기준에 반영한다", async () => {
  const db = markerDb([at(1, 1.25), at(2, 2)]);
  const remote = await read(db);
  const saved = new Map(remote.map(v => [v.id, v]));
  db.beforeWrite = () => { db.rows.find(r => r.id === 1)!.x = 99; };
  await expect(write(db, plan(remote, [], remote), saved)).rejects.toThrow("다른 편집자");
  expect(db.rows.map(r => [r.id, r.x])).toEqual([[1, 99]]);
  expect([...saved.keys()]).toEqual([1]);
  expect(plan([...saved.values()], [], await read(db)).conflicts).toBe(1);
});

it("많은 마커를 나눠서 모두 지운다", async () => {
  const db = markerDb(crowdedErangel());
  const remote = await read(db);
  await write(db, plan(remote, [], remote));
  expect(db.rows).toEqual([]);
});

it.each([["failWrite", "update"], ["loseReply", "insert"], ["loseReply", "update"]] as const)(
  "%s %s 뒤 새 마커를 옮기거나 지워 다시 저장해도 중복되거나 되살아나지 않는다", async (kind, step) => {
    for (const next of [[at(101001, 80)], []]) {
      const db = markerDb([at(1, 1)]);
      const remote = await read(db);
      const saved = new Map(remote.map(v => [v.id, v]));
      const first = plan(remote, [at(1, 10), at(101001, 50)], remote);
      db[kind] = step;
      await expect(write(db, first, saved)).rejects.toThrow();
      db[kind] = "";
      const now = await read(db);
      const second = plan(confirmWrites([...saved.values()], [...first.insert, ...first.update.map(u => u.to)], now), [at(1, 20), ...next], now);
      expect(second.conflicts).toBe(0);
      await write(db, second);
      expect(db.rows.map(r => [r.id, r.x])).toEqual([[1, 20], ...next.map(v => [v.id, v.x])]);
    }
  });

it("맵 번호는 DB 함수와 같고 다른 맵이 이미 쓰는 ID를 피한다", async () => {
  const sql = readFileSync("tests/fixtures/migration-check/baseline-schema.sql", "utf8");
  for (const map of ["Erangel", "Miramar", "Taego", "Deston", "Vikendi", "Rondo"]) {
    const code = sql.match(new RegExp(`WHEN '${map}'\\s+THEN '(\\d)'`))![1];
    expect(String(nextMarkerId(map, "Garage", new Set()))).toBe(code + "01001");
  }
  const db = markerDb([at(401001, 1), at(401002, 2), at(501001, 3)], "Vikendi");
  const taken = await fetchForeignIds(db as any, "Deston");
  expect(taken).toEqual([401001, 401002]);
  const result = planMarkerSave("Deston", [], [at(401001, 9)], [], taken);
  await writeMarkerPlan(db as any, "Deston", result, new Map());
  expect(db.rows.at(-1)).toMatchObject({ id: 401003, map_id: "Deston", x: 9 });
});
