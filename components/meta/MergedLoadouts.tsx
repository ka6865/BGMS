import { MERGED_DOT_SIGHT, mergedLoadouts, type LoadoutShare, type RankerPartAccuracyReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";
import { SLOT_LABELS } from "./PartAccuracy";
import { useUrlParam } from "./useUrlParam";

const MERGE_MODES = ["merge", "split"] as const;
type MergeMode = typeof MERGE_MODES[number];
const COMBO_ROWS = 5;
const percent = (value: number) => `${value.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

function MergeToggle({ label, value, onChange }: { label: string; value: MergeMode; onChange: (value: MergeMode) => void }) {
  return <div className="space-y-1">
    <p className="text-sm font-medium text-zinc-300">{label}</p>
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-zinc-700 p-1">
      {([["merge", "합쳐 보기"], ["split", "나눠 보기"]] as const).map(([mode, text]) => <button key={mode} type="button" aria-pressed={value === mode} onClick={() => onChange(mode)}
        className={`min-h-11 rounded-md px-2.5 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${value === mode ? "bg-sky-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{text}</button>)}
    </div>
  </div>;
}

export default function MergedLoadouts({ report, weaponName, partLabel }: {
  report: RankerPartAccuracyReport;
  weaponName: string;
  partLabel: (id: string) => string;
}) {
  const [magazine, setMagazine] = useUrlParam<MergeMode>("magazine", "merge", MERGE_MODES);
  const [sight, setSight] = useUrlParam<MergeMode>("sight", "merge", MERGE_MODES);
  const loadouts = mergedLoadouts(report, { mergeMagazine: magazine === "merge", mergeDotSight: sight === "merge" });
  if (!loadouts) return null;
  const { slots, comboSlots, hasDotSight } = loadouts;
  const nameOf = (part: string | null, slot: string) => part === MERGED_DOT_SIGHT ? "도트·홀로그램" : part ? partLabel(part) : `${SLOT_LABELS[slot]} 없음`;
  // 홀로그램은 사용률이 낮아도 나눠 본 결과를 확인할 수 있게 항상 적는다.
  const runnersUp = (rows: LoadoutShare[]) => rows.slice(1).filter((row, index) => index < 2 || row.parts[0]?.includes("Holosight"));
  const combinations = loadouts.combinations.slice(0, COMBO_ROWS);

  return <div className="space-y-5">
    <div className="flex flex-wrap gap-x-4 gap-y-3">
      {hasDotSight && <MergeToggle label="도트·홀로그램" value={sight} onChange={setSight} />}
      {slots.some(({ slot }) => slot === "Magazine") && <MergeToggle label="탄창" value={magazine} onChange={setMagazine} />}
    </div>
    {slots.length > 0 && <section aria-labelledby="loadout-parts-title" className="space-y-2">
      <h3 id="loadout-parts-title" className="text-base font-bold">많이 쓴 파츠</h3>
      <dl className="grid gap-x-6 gap-y-4 rounded-xl border border-slate-700/80 bg-slate-800/80 p-4 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {slots.map(({ slot, rows }) => <div key={slot} className="min-w-0 text-sm">
          <dt className="text-zinc-400">{SLOT_LABELS[slot]}</dt>
          <dd>
            <p className="flex items-baseline justify-between gap-3 break-keep font-bold"><span>{nameOf(rows[0].parts[0], slot)}</span><span className="tabular-nums">{percent(rows[0].share)}</span></p>
            <span aria-hidden="true" className="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate-700">
              <span className="block h-full rounded-full bg-amber-400" style={{ width: `${rows[0].share}%` }} />
            </span>
            {rows.length > 1 && <p className="mt-1.5 break-keep text-xs leading-5 text-zinc-300">다음 {runnersUp(rows).map(row => `${nameOf(row.parts[0], slot)} ${percent(row.share)}`).join(", ")}</p>}
          </dd>
        </div>)}
      </dl>
    </section>}
    <section aria-labelledby="loadout-combos-title" className="space-y-2">
      <h3 id="loadout-combos-title" className="text-base font-bold">많이 쓴 조합</h3>
      <ol aria-label={`${weaponName} 많이 쓴 조합`} className="divide-y divide-slate-700/80 rounded-xl border border-slate-700/80 bg-slate-800/80 px-4 text-sm">
        {combinations.map((row, rank) => <li key={row.key} className="grid grid-cols-[1.25rem_1fr_auto] items-baseline gap-x-3 py-3">
          <span className="font-bold tabular-nums">{rank + 1}</span>
          {/* 1위와 같은 파츠는 흐리게 해 다른 파츠가 먼저 보이게 한다. */}
          <span className="break-keep">{row.parts.length ? row.parts.map((part, index) => <span key={comboSlots[index]}>
            {index > 0 && <span className="text-zinc-400"> · </span>}
            <span className={rank > 0 && part === combinations[0].parts[index] ? "text-zinc-400" : "font-bold"}>{nameOf(part, comboSlots[index])}</span>
          </span>) : "파츠 없음"}</span>
          <span className="font-bold tabular-nums">{percent(row.share)}</span>
        </li>)}
      </ol>
      <p className="text-xs text-zinc-300">비율은 발사 수 기준입니다. 명중률 집계를 시작한 뒤 수집된 {report.matches.toLocaleString("ko-KR")}경기·{loadouts.total.toLocaleString("ko-KR")}발을 셉니다.</p>
    </section>
  </div>;
}
