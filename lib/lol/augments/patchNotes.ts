import type { LolAugmentRarity } from "./catalog";
import { diffAugments } from "./diff";
import type { Augment } from "./extract";
import { binHash, renderTooltip } from "./tooltip";

export type MayhemPatchNoteLine = { before: string | null; after: string };
export type MayhemPatchNoteValue = { name: string; label: string | null; percent: boolean; before: number | null; after: number | null };
export type MayhemPatchTrend = "up" | "down" | "mixed";
export type MayhemPatchNoteEntry = { platformId: number | null; name: string; rarity: LolAugmentRarity | null; fields: string[]; lines: MayhemPatchNoteLine[]; values: MayhemPatchNoteValue[]; trend: MayhemPatchTrend | null };
export type MayhemPatchNote = { patch: string; displayPatch: string; notesUrl: string | null; publishedAt: string | null; added: MayhemPatchNoteEntry[]; changed: MayhemPatchNoteEntry[]; removed: MayhemPatchNoteEntry[] };
export type PatchChangeRow = { client_patch: string; platform_id: number | null; change_type: string; summary_ko: string };
export type PatchNoteSourceRow = { client_patch: string; url: string | null; published_at: string | null; removed_names: string[] | null };
export type PatchTextRow = { platform_id: number; client_patch: string; name: string; display_text: string | null };
export type PatchStateRow = { platform_id: number; client_patch: string; rarity: LolAugmentRarity };
export type PatchSnapshotAugment = Augment;

const FIELD_LABELS: Record<string, string> = { values: "수치", name: "이름", rarity: "등급", description: "설명", enabled: "사용 여부" };
const order = (a: string, b: string) => { const [x, y] = [a, b].map(p => p.split(".").map(Number)); return x[0] - y[0] || x[1] - y[1]; };
export const displayPatchOf = (patch: string) => `${Number(patch.split(".")[0]) + 10}.${patch.split(".")[1]}`;

const splitLines = (text: string) => text.split(/\n+|(?<=다\.)\s+/).map(line => line.trim()).filter(Boolean);

// 툴팁의 계산식·수치를 채워 문장 단위로 나눈다. 경기 중 누적값 표시(@f1@ 등)처럼 채울 수 없는 줄은 뺀다.
// 스냅샷에는 문자열 테이블이 없어 {{키}} 참조는 지운다. 툴팁 전체가 참조라 비면 수집 때 만든 표시 문구로 대신한다.
function tooltipLines(augment: PatchSnapshotAugment | undefined): string[] | null {
  if (!augment?.ko.tooltip) return null;
  const result = renderTooltip(augment.ko.tooltip, { dataValues: augment.rootSpell.dataValues, calculations: augment.rootSpell.calculations, spellSlot: augment.rootSpell.spellSlot });
  if (result.status === "failed") return null;
  const text = result.tokens.map(token => token.text).join("").replace(/\{\{\s*Item_Keyword_OnHit\s*\}\}/gi, "적중 시").replace(/[ \t]*\{\{[^{}]*\}\}/g, "");
  return splitLines(text).filter(line => !/^[^:]{1,20}:[^@:]{0,6}@[^@\s]+@\S{0,3}$/.test(line)).map(line => line.replace(/@[^@\s]+@/g, "…"));
}

// 줄 수가 같으면 바뀐 줄만, 다르면 전체를 전후로 보여 준다.
function lineDiff(before: string[] | null | undefined, after: string[] | null | undefined): MayhemPatchNoteLine[] {
  if (!before || !after) return [];
  if (before.length === after.length) return after.flatMap((line, i) => line === before[i] ? [] : [{ before: before[i], after: line }]);
  return before.join("\n") === after.join("\n") ? [] : [{ before: before.join("\n"), after: after.join("\n") }];
}

// 클라이언트 내부 값 이름을 단어 단위로 옮긴다. 모르는 단어가 있으면 추측하지 않고 원래 이름을 쓴다.
const VALUE_WORDS: Record<string, string> = {
  upgrade: "업그레이드당", armorpen: "물리 관통력", magicpen: "마법 관통력", critchance: "치명타 확률", critdamage: "치명타 피해", questrequirement: "퀘스트 목표",
  ad: "공격력", ap: "주문력", as: "공격 속도", ah: "스킬 가속", ar: "방어력", mr: "마법 저항력", armor: "방어력", health: "체력", hp: "체력", mana: "마나",
  aura: "", lifesteal: "생명력 흡수", omnivamp: "모든 피해 흡혈", ms: "이동 속도", damage: "피해량", heal: "회복량", shield: "보호막", duration: "지속시간",
  cooldown: "재사용 대기시간", stacks: "중첩", max: "최대", min: "최소", base: "기본", bonus: "추가", range: "사거리", gold: "골드", hspower: "회복·보호막 효과",
  flat: "", percent: "", ratio: "계수",
};
export function valueLabel(name: string): { label: string | null; percent: boolean } {
  const words = (name.match(/ArmorPen|MagicPen|CritChance|CritDamage|QuestRequirement|HSPower|[A-Z]{2,}(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [name]).map(w => w.toLowerCase());
  const percent = words.includes("percent");
  const label = words.every(w => Object.hasOwn(VALUE_WORDS, w)) ? words.map(w => VALUE_WORDS[w]).filter(Boolean).join(" ") : null;
  return { label: label || null, percent };
}

// 작을수록 좋은 값(주기·재사용 대기시간·비용·목표)은 숫자 뒤나 바로 앞에 붙은 말로 구분한다.
const LOWER_IS_BETTER = /^[^\d]{0,6}?(마다|대기시간|재사용|소모|비용|목표|필요)/;
const LOWER_IS_BETTER_BEFORE = /(대기시간|비용|목표|요구량)\s*:?\s*$/;
const NUMBER = /\d+(?:\.\d+)?/g;

// 숫자가 오른 쪽이 상향이다. 오르고 내린 값이 섞이거나 값이 생기거나 사라지면 조정으로 본다.
export function patchTrend(lines: MayhemPatchNoteLine[], values: MayhemPatchNoteValue[]): MayhemPatchTrend | null {
  const signs = new Set<number>();
  for (const { before, after } of lines) {
    if (before === null) continue;
    const [old, now] = [[...before.matchAll(NUMBER)], [...after.matchAll(NUMBER)]];
    if (old.length !== now.length) return "mixed";
    now.forEach((match, i) => {
      const delta = Number(match[0]) - Number(old[i][0]);
      if (!delta) return;
      const inverse = LOWER_IS_BETTER.test(after.slice(match.index! + match[0].length).split(NUMBER)[0])
        || LOWER_IS_BETTER_BEFORE.test(after.slice(0, match.index).split(/[\d,.]/).at(-1)!);
      signs.add(Math.sign(delta) * (inverse ? -1 : 1));
    });
  }
  for (const value of values) {
    if (value.before === null || value.after === null) return "mixed";
    const inverse = /목표|대기시간|비용/.test(value.label ?? "") || /cooldown|cost|requirement/i.test(value.name);
    signs.add(Math.sign(value.after - value.before) * (inverse ? -1 : 1));
  }
  signs.delete(0);
  return signs.size === 0 ? null : signs.size > 1 ? "mixed" : signs.has(1) ? "up" : "down";
}

function valueDiffs(before: PatchSnapshotAugment, after: PatchSnapshotAugment): MayhemPatchNoteValue[] {
  const first = (values: number[] | undefined) => values?.find(Number.isFinite) ?? null;
  const old = new Map(before.rootSpell.dataValues.map(v => [binHash(v.name), first(v.values)]));
  const now = new Map(after.rootSpell.dataValues.map(v => [binHash(v.name), first(v.values)]));
  const names = new Map([...before.rootSpell.dataValues, ...after.rootSpell.dataValues].filter(v => !/^\{[0-9a-f]{8}\}$/i.test(v.name)).map(v => [binHash(v.name), v.name]));
  return [...names].filter(([key]) => old.get(key) !== now.get(key)).map(([key, name]) => ({ name, ...valueLabel(name), before: old.get(key) ?? null, after: now.get(key) ?? null }));
}

// 계산식의 고정값·레벨 구간만 글로 옮긴다. 다른 계산 부품이 섞이면 비교하지 않는다.
function calcText(value: unknown): string | null {
  const calc = value as { mFormulaParts?: Array<Record<string, unknown>>; mDisplayAsPercent?: boolean } | null;
  if (!Array.isArray(calc?.mFormulaParts) || !calc.mFormulaParts.length) return null;
  const scale = calc.mDisplayAsPercent ? 100 : 1;
  const n = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? String(Number((v * scale).toPrecision(4))) : null;
  const parts = calc.mFormulaParts.map(part => part.__type === "NumberCalculationPart" ? n(part.mNumber)
    : part.__type !== "ByCharLevelInterpolationCalculationPart" ? null
    : part.mStartValue === part.mEndValue ? n(part.mStartValue) : n(part.mStartValue) && n(part.mEndValue) && `${n(part.mStartValue)}~${n(part.mEndValue)}`);
  return parts.every(Boolean) ? parts.join(" + ") + (scale === 100 ? "%" : "") : null;
}

// 툴팁이 참조하지 않는 계수(해시 이름 포함)가 바뀐 경우를 전후 줄로 만든다.
function calcDiffs(before: PatchSnapshotAugment, after: PatchSnapshotAugment): MayhemPatchNoteLine[] {
  const texts = (augment: PatchSnapshotAugment) => new Map(Object.entries(augment.rootSpell.calculations ?? {}).map(([name, calc]) => [binHash(name), { name, text: calcText(calc) }]));
  const [old, now] = [texts(before), texts(after)];
  return [...now].flatMap(([key, { name, text }]) => {
    const prev = old.get(key)?.text;
    if (!text || !prev || text === prev) return [];
    const label = /^\{[0-9a-f]{8}\}$/i.test(name) ? "세부 계수" : valueLabel(name).label ?? "세부 계수";
    return [{ before: `${label}: ${prev}`, after: `${label}: ${text}` }];
  });
}

// 클라이언트 자료에 값이 없어(아이템·별도 스펠·스크립트) 비교로 잡을 수 없는 공식 노트 변경을 덧붙인다.
// replace는 클라이언트 툴팁으로 새 값을 채우지 못해 공식 노트 문구로 바꿔 보여 줄 때 쓴다.
const OFFICIAL_ONLY: Record<string, Array<{ name: string; lines: MayhemPatchNoteLine[]; replace?: true }>> = {
  "16.22": [{ name: "트럼펫 폭발", lines: [{ before: "재사용 대기시간: 75초", after: "재사용 대기시간: 50초" }, { before: "미니언 피해: 있음", after: "미니언 피해: 삭제" }] }],
  "16.24": [
    { name: "궁극의 히드라", lines: [
      { before: "사용 시 피해량: 대상 최대 체력의 6% + 다른 적 최대 체력의 10%", after: "사용 시 피해량: 대상 최대 체력의 4% + 다른 적 최대 체력의 7%" },
      { before: "기본 지속 효과 피해량: 공격력의 80% + 최대 체력의 2%", after: "기본 지속 효과 피해량: 공격력의 60% + 최대 체력의 2%" }] },
    { name: "원 히트 원더", lines: [{ before: null, after: "스킬 가속에 더해 스킬별 스킬 가속도 변환합니다." }] },
    // 클라이언트 Cooldown 값(75)은 공식 노트(60초)와 달라 공식 수치를 덧붙인다.
    { name: "방출 역장", lines: [{ before: null, after: "재사용 대기시간: 60초 (영역이 사라진 뒤부터 시작)" }] },
    { name: "전부 다 무너뜨려", replace: true, lines: [{ before: "발동 시 피해량: 잃은 체력의 17%", after: "발동 시 피해량: 75~275 + 잃은 체력의 10%" }] },
  ],
};

// 검수 승인된 공식 변경 기록으로 패치별 노트를 만든다. 스냅샷이 있으면 숫자를 채운 툴팁으로 전후를 비교하고,
// 해시 이름이 풀리기만 한 것처럼 실제 값이 같은 변경은 뺀다.
export function buildMayhemPatchNotes({ changes, notes, texts, states, upTo, snapshots = {} }: { changes: PatchChangeRow[]; notes: PatchNoteSourceRow[]; texts: PatchTextRow[]; states: PatchStateRow[]; upTo: string; snapshots?: Record<string, PatchSnapshotAugment[]> }): MayhemPatchNote[] {
  const text = new Map(texts.map(t => [`${t.client_patch}:${t.platform_id}`, t]));
  const rarity = new Map(states.map(s => [`${s.client_patch}:${s.platform_id}`, s.rarity]));
  const patchesOf = (id: number) => texts.filter(t => t.platform_id === id).map(t => t.client_patch).sort(order);
  const snapshot = (patch: string | undefined, id: number) => patch ? snapshots[patch]?.find(a => a.platformId === id) : undefined;
  const label = (summary: string) => summary.slice(0, summary.lastIndexOf(":")).trim() || summary;
  const entry = (row: PatchChangeRow): MayhemPatchNoteEntry | null => {
    const id = row.platform_id!, prev = patchesOf(id).filter(p => order(p, row.client_patch) < 0).at(-1);
    const now = text.get(`${row.client_patch}:${id}`), old = prev ? text.get(`${prev}:${id}`) : undefined;
    const base = { platformId: id, name: now?.name ?? old?.name ?? label(row.summary_ko), rarity: rarity.get(`${row.client_patch}:${id}`) ?? (prev ? rarity.get(`${prev}:${id}`) ?? null : null), fields: [] as string[], lines: [] as MayhemPatchNoteLine[], values: [] as MayhemPatchNoteValue[], trend: null };
    const after = snapshot(row.client_patch, id), before = snapshot(prev, id);
    const displayDiff = () => lineDiff(old?.display_text ? splitLines(old.display_text) : null, now?.display_text ? splitLines(now.display_text) : null);
    if (row.change_type === "added") {
      // 계산하지 못한 값(…)이 섞이면 수집 때 만든 표시 문구가 더 읽기 쉽다.
      const lines = tooltipLines(after)?.join("\n");
      const text = lines && (!lines.includes("…") || !now?.display_text) ? lines : now?.display_text ?? lines ?? "";
      return { ...base, lines: [{ before: null, after: text }].filter(line => line.after) };
    }
    if (row.change_type !== "changed") return base;
    if (before && after) {
      const fields = diffAugments([before], [after]).changed[0]?.fields;
      if (!fields) return null;
      // 값을 채우지 못한 자리(…)가 바뀐 줄은 전후 비교가 틀릴 수 있어 쓰지 않는다.
      let lines = lineDiff(tooltipLines(before), tooltipLines(after)).filter(line => !`${line.before}${line.after}`.includes("…"));
      if (!lines.length) lines = displayDiff();
      const values = lines.length ? [] : valueDiffs(before, after);
      if (!lines.length && !values.length) lines = calcDiffs(before, after);
      return { ...base, fields: fields.map(f => FIELD_LABELS[f] ?? f), lines, values, trend: fields.includes("values") ? patchTrend(lines, values) : null };
    }
    const fields = [...new Set(row.summary_ko.slice(row.summary_ko.lastIndexOf(":") + 1).split(",").map(f => FIELD_LABELS[f.trim()]).filter(Boolean))];
    const lines = displayDiff();
    return { ...base, fields, lines, trend: patchTrend(lines, []) };
  };
  const byName = (a: MayhemPatchNoteEntry, b: MayhemPatchNoteEntry) => a.name.localeCompare(b.name, "ko");
  const entries = (rows: PatchChangeRow[]) => rows.map(entry).filter((e): e is MayhemPatchNoteEntry => e !== null).sort(byName);
  const patches = [...new Set(changes.map(c => c.client_patch))].filter(p => order(p, upTo) <= 0).sort((a, b) => order(b, a));
  return patches.map(patch => {
    const rows = changes.filter(c => c.client_patch === patch && c.platform_id !== null);
    const note = notes.find(n => n.client_patch === patch);
    const removed = entries(rows.filter(r => r.change_type === "removed" || r.change_type === "unannounced_absent"));
    // 이전 패치에 있다가 빠진 뒤 돌아온 증강은 신규가 아니라 재등장 변경으로 보인다.
    const returned = (r: PatchChangeRow) => r.change_type === "added" && patchesOf(r.platform_id!).some(p => order(p, patch) < 0);
    const changed = [...entries(rows.filter(r => r.change_type === "changed")),
      ...entries(rows.filter(returned).map(r => ({ ...r, change_type: "changed" }))).map(e => ({ ...e, fields: ["재등장", ...e.fields] }))];
    for (const extra of note ? OFFICIAL_ONLY[patch] ?? [] : []) {
      const found = changed.find(e => e.name === extra.name);
      if (found) {
        if (extra.replace) { found.lines = []; found.values = []; }
        found.lines.push(...extra.lines);
        found.trend = patchTrend(found.lines, found.values);
        continue;
      }
      const known = texts.find(t => t.name === extra.name);
      changed.push({ platformId: known?.platform_id ?? null, name: extra.name, rarity: known ? rarity.get(`${known.client_patch}:${known.platform_id}`) ?? null : null,
        fields: ["공식 노트"], lines: extra.lines, values: [], trend: patchTrend(extra.lines, []) });
    }
    // 공식 노트의 삭제 목록은 증강 ID 없이 이름만 기록된다.
    for (const name of changes.some(c => c.client_patch === patch && c.platform_id === null && c.change_type === "removed") ? note?.removed_names ?? [] : [])
      if (!removed.some(r => r.name === name)) removed.push({ platformId: null, name, rarity: null, fields: [], lines: [], values: [], trend: null });
    return { patch, displayPatch: displayPatchOf(patch), notesUrl: note?.url ?? null, publishedAt: note?.published_at ?? null,
      added: entries(rows.filter(r => r.change_type === "added" && !returned(r))), changed: changed.sort(byName), removed: removed.sort(byName) };
  }).filter(n => n.added.length || n.changed.length || n.removed.length);
}
