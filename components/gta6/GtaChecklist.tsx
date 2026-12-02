"use client";

import { useEffect, useMemo, useState } from "react";
import { Check } from "lucide-react";

export type ChecklistItem = { id: string; anchor?: string; title: string; subtitle?: string; badge?: string; detail?: string };
export type ChecklistGroup = { title: string | null; items: ChecklistItem[] };

// 지도 방문 기록과 같은 방식으로 이 브라우저에만 저장한다.
const storageKey = (list: string) => `bgms:gta6:checklist:v1:${list}`;

export function parseChecklist(raw: string | null, validIds: ReadonlySet<string>): string[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && validIds.has(id)))] : [];
  } catch {
    return [];
  }
}

export default function GtaChecklist({ list, groups, unit }: { list: string; groups: ChecklistGroup[]; unit: string }) {
  const validIds = useMemo(() => new Set(groups.flatMap(group => group.items.map(item => item.id))), [groups]);
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const [loaded, setLoaded] = useState(false);
  const [hideDone, setHideDone] = useState(false);

  useEffect(() => {
    try { setDone(new Set(parseChecklist(window.localStorage.getItem(storageKey(list)), validIds))); } catch { /* 저장소를 못 쓰면 빈 목록으로 시작 */ }
    setLoaded(true);
  }, [list, validIds]);

  function toggle(id: string) {
    setDone(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      try { window.localStorage.setItem(storageKey(list), JSON.stringify([...next])); } catch { /* 저장 실패 시 화면 상태만 유지 */ }
      return next;
    });
  }

  const total = validIds.size;
  const percent = total ? Math.round((done.size / total) * 100) : 0;

  return <div>
    <div className="sticky top-0 z-10 -mx-4 border-b border-white/10 bg-zinc-950/95 px-4 py-3 backdrop-blur">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span role="status" className="tabular-nums text-zinc-300">{loaded ? <><strong className="text-white">{done.size}</strong> / {total}{unit} 완료 · {percent}%</> : `${total}${unit}`}</span>
        <button type="button" aria-pressed={hideDone} onClick={() => setHideDone(value => !value)}
          className={`inline-flex min-h-11 items-center rounded-lg px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-amber-300 ${hideDone ? "bg-zinc-200 text-zinc-950" : "bg-zinc-900 text-zinc-300"}`}>완료 숨김</button>
      </div>
      <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800"><div className="h-full bg-emerald-300" style={{ width: `${percent}%` }} /></div>
    </div>
    {groups.map((group, index) => {
      const items = hideDone ? group.items.filter(item => !done.has(item.id)) : group.items;
      if (!items.length) return null;
      return <section key={group.title ?? index} aria-label={group.title ?? undefined} className="mt-5">
        {group.title && <h2 className="mb-2 text-sm font-bold text-zinc-200">{group.title}</h2>}
        <ul className="divide-y divide-white/5 border-y border-white/10">
          {items.map(item => {
            const checked = done.has(item.id);
            return <li key={item.id} id={item.anchor} className={item.anchor ? "scroll-mt-24 target:bg-zinc-900" : undefined}>
              <label className="flex min-h-14 cursor-pointer items-start gap-3 px-1 py-3 hover:bg-zinc-900 has-focus-visible:outline-2 has-focus-visible:outline-amber-300">
                <input type="checkbox" className="sr-only" checked={checked} onChange={() => toggle(item.id)} />
                <span aria-hidden className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border ${checked ? "border-emerald-300 bg-emerald-300 text-zinc-950" : "border-zinc-600"}`}>{checked && <Check size={15} strokeWidth={3} />}</span>
                <span className="min-w-0 flex-1">
                  <span className={`flex flex-wrap items-center gap-x-2 text-sm font-medium ${checked ? "text-zinc-500 line-through" : "text-zinc-100"}`}>
                    {item.title}{item.badge && <span className="rounded bg-zinc-800 px-1.5 text-[11px] font-semibold text-zinc-300 no-underline">{item.badge}</span>}
                  </span>
                  {item.subtitle && <span className="mt-0.5 block text-xs text-zinc-500">{item.subtitle}</span>}
                  {item.detail && <span className="mt-1 block text-xs leading-relaxed text-zinc-400">{item.detail}</span>}
                </span>
              </label>
            </li>;
          })}
        </ul>
      </section>;
    })}
  </div>;
}
