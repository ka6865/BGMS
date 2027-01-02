"use client";

import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import type { OfficialCrateComparison } from "@/lib/crates/officialCatalog";

async function requestOfficial(method: "GET" | "POST", body?: object) {
  const { data: { session } } = await supabase.auth.getSession();
  const response = await fetch("/api/admin/crates/official", {
    method,
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session?.access_token}` },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "공식 확률표를 확인하지 못했습니다.");
  return result;
}

const BUTTON = "min-h-11 px-3 rounded border border-[#444] text-xs font-bold text-gray-100 hover:bg-[#252525] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#F2A900]";

/** 공식 확률표와 비교하고, 고른 상자의 구성을 저장 전 초안으로 편집기에 넘긴다. */
export default function CrateOfficialSync({ onDraft }: { onDraft: (draft: any) => void }) {
  const [result, setResult] = useState<OfficialCrateComparison | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const run = async (key: string, task: () => Promise<void>) => {
    setPending(key);
    try {
      await task();
    } catch (error: any) {
      toast.error(error.message);
    } finally {
      setPending(null);
    }
  };
  const load = (name: string) => run(name, async () => onDraft(await requestOfficial("POST", { name })));
  const loadButton = (name: string) => (
    <button type="button" disabled={pending !== null} aria-label={`${name} 불러오기`} onClick={() => load(name)} className={`${BUTTON} shrink-0`}>
      {pending === name ? "불러오는 중" : "불러오기"}
    </button>
  );

  return (
    <section aria-label="공식 확률표 비교" className="p-4 border-b border-[#222] space-y-3">
      <button type="button" disabled={pending !== null} onClick={() => run("compare", async () => setResult(await requestOfficial("GET")))} className={`${BUTTON} w-full`}>
        {pending === "compare" ? "확인 중..." : "공식 확률표와 비교"}
      </button>
      {result && (
        <div role="status" className="space-y-3 text-xs text-gray-300">
          {result.added.length + result.changed.length + result.missing.length + result.hiddenButListed.length === 0 && <p>공식 확률표와 같습니다.</p>}
          {result.added.map(crate => (
            <div key={crate.name} className="flex items-center justify-between gap-2">
              <p className="min-w-0 break-keep"><strong className="text-emerald-300">새 상자</strong> {crate.name} · {crate.itemCount}종</p>
              {loadButton(crate.name)}
            </div>
          ))}
          {result.changed.map(crate => (
            <div key={crate.name} className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 break-keep"><strong className="text-amber-300">구성 변경</strong> {crate.name} · {crate.differences.length}건</p>
                {loadButton(crate.name)}
              </div>
              <ul className="max-h-32 overflow-y-auto list-disc pl-4 text-gray-400">{crate.differences.map(text => <li key={text}>{text}</li>)}</ul>
            </div>
          ))}
          {result.missing.map(name => <p key={name}><strong className="text-red-300">확률표에서 빠짐</strong> {name}. 판매가 끝났으면 내려 주세요.</p>)}
          {result.hiddenButListed.map(name => <p key={name}><strong className="text-gray-100">숨긴 상자</strong> {name}이(가) 확률표에 있습니다. 재판매인지 확인해 주세요.</p>)}
        </div>
      )}
    </section>
  );
}
