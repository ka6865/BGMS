"use client";

import { useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { RANKER_LOADOUT_LIMIT, weaponBurstRows, type BurstBand, type RankerPartBurstReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";
import { BANDS, BurstTable, byDamage } from "./PartBurst";
import { useUrlParam } from "./useUrlParam";
import { useWeaponMetaReport, type WeaponMetaReportHeader } from "./useWeaponMetaReport";

// 메타 탭의 경기 종류 필터와 별개인 랭커 표본이라 처음 펼칠 때만 조회한다.
export default function RankerWeaponBurst({ highlight }: { highlight?: string }) {
  const [opened, setOpened] = useState(false);
  return <details className="border-b border-zinc-700/75" onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
    <summary className="group flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 [&::-webkit-details-marker]:hidden">
      랭커 첫 1초 피해 · 무기별
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-zinc-300 group-open:rotate-180" />
    </summary>
    {opened && <RankerWeaponBurstBody highlight={highlight} />}
  </details>;
}

function RankerWeaponBurstBody({ highlight }: { highlight?: string }) {
  const { data, loading, loadError, retry } = useWeaponMetaReport<WeaponMetaReportHeader & { rankerPartBurst?: RankerPartBurstReport[] | null }>(
    "competitive", "첫 1초 피해를 불러오지 못했습니다.", true);
  const [band, setBand] = useUrlParam<BurstBand>("band", "all", BANDS.map(({ value }) => value));
  const [, setTab] = useUrlParam<string>("tab", "weapons");
  const [, setView] = useUrlParam<string>("view", "loadouts");
  const rows = weaponBurstRows(data?.rankerPartBurst ?? undefined, band).sort(byDamage);

  return <div className="space-y-3 pb-4 text-sm text-zinc-300">
    <p className="break-keep leading-relaxed">스팀 아시아 랭킹 상위 {RANKER_LOADOUT_LIMIT}명의 경쟁전 표본{data?.patchVersion ? ` · ${data.patchVersion} 패치` : ""}이며, 위 경기 종류 필터와 무관합니다. 선제 교전에서 첫 발부터 1초 동안 적에게 준 평균 피해로, 연사 무기(AR·SMG·LMG)만 집계합니다.</p>
    {loading ? <p role="status" className="flex items-center gap-2"><RefreshCw aria-hidden="true" className="size-4 motion-safe:animate-spin" /> 불러오는 중…</p>
      : data?.rankerPartBurst == null ? <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-amber-100">
        <p>{loadError || "첫 1초 피해를 불러오지 못했습니다."}</p>
        <button type="button" className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={retry}>다시 불러오기</button>
      </div>
      : rows.length === 0 ? <p role="status">이 패치의 첫 1초 피해 표본이 아직 없습니다.</p> : <>
        <div role="group" aria-label="교전 거리" className="inline-flex rounded-lg border border-zinc-700 p-1">
          {BANDS.map(({ value, label }) => <button key={value} type="button" aria-pressed={band === value} onClick={() => setBand(value)}
            className={`min-h-11 rounded-md px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${band === value ? "bg-sky-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{label}</button>)}
        </div>
        <BurstTable caption="무기별 첫 1초 피해" nameHeader="무기" rows={rows} nameOf={(row) => row.label ?? row.key} highlight={highlight} />
        <p>파츠·조합별 수치와 집계 기준은{" "}
          <button type="button" onClick={() => { setView("burst"); setTab("loadouts"); window.scrollTo({ top: 0 }); }}
            className="min-h-11 font-bold text-amber-400 underline underline-offset-2 hover:text-amber-300 focus-visible:outline-2 focus-visible:outline-amber-400">파츠 조합 탭</button>에서 볼 수 있습니다.</p>
      </>}
  </div>;
}
