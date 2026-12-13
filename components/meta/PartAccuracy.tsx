import { useState } from "react";
import { X } from "lucide-react";
import {
  PART_ACCURACY_MIN_PLAYER_MATCHES, PART_ACCURACY_MIN_SHOTS, PART_ACCURACY_SLOTS, comboAccuracyRows, partAccuracyRows, weaponAccuracy,
  type AccuracyRow, type RankerPartAccuracyReport,
} from "@/lib/pubg-analysis/rankerWeaponLoadouts";

const SLOT_LABELS: Record<string, string> = { Muzzle: "총구", Lower: "손잡이", Magazine: "탄창", Stock: "개머리판", Upper: "조준기", SideRail: "보조 조준기" };
const COMBO_BASES = [
  { value: "Muzzle,Lower", label: "총구 + 손잡이" },
  { value: "Muzzle,Lower,Stock", label: "총구 + 손잡이 + 개머리판" },
  { value: "", label: "전체 파츠" },
] as const;
const COMPARE_LIMIT = 3;
const PREVIEW_ROWS = 12;
const controlClass = "min-h-11 min-w-0 w-full rounded-md border border-slate-600 bg-slate-950 px-2.5 text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400";
const number = (value: number) => value.toLocaleString("ko-KR");
const fixed = (value: number) => value.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : "±"}${fixed(Math.abs(value))}%p`;

export default function PartAccuracy({ report, weaponName, patchVersion, partLabel }: {
  report: RankerPartAccuracyReport | undefined;
  weaponName: string;
  patchVersion: string;
  partLabel: (id: string) => string;
}) {
  const [mode, setMode] = useState<"parts" | "combos">("parts");
  const [slot, setSlot] = useState<string>("Muzzle");
  const [basis, setBasis] = useState<string>(COMBO_BASES[0].value);
  const [sort, setSort] = useState<"shots" | "rate">("shots");
  const [expanded, setExpanded] = useState(false);
  const context = `${patchVersion}|${weaponName}|${mode}|${mode === "parts" ? slot : basis}`;
  const [selection, setSelection] = useState<{ context: string; keys: string[] }>({ context, keys: [] });
  const selected = selection.context === context ? selection.keys : [];
  const toggle = (key: string) => setSelection({ context, keys: selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key].slice(0, COMPARE_LIMIT) });
  const basisSlots = basis ? basis.split(",") : [];
  const nameOf = (row: AccuracyRow) => {
    if (mode === "parts") return row.parts[0] ? partLabel(row.parts[0]) : "미장착";
    // 전체 조합은 인게임 슬롯 순서(총구 → 손잡이 → 탄창 → 개머리판 → 조준기)로 보여 준다.
    const slotOrder = (part: string | null) => PART_ACCURACY_SLOTS.indexOf(part?.split("_", 4)[3] as typeof PART_ACCURACY_SLOTS[number]);
    if (!basisSlots.length) return row.parts.length ? [...row.parts].sort((a, b) => slotOrder(a) - slotOrder(b)).map((part) => part ? partLabel(part) : "").join(" + ") : "파츠 없음";
    return row.parts.map((part, index) => part ? partLabel(part) : `${SLOT_LABELS[basisSlots[index]]} 없음`).join(" + ");
  };

  const rows = (mode === "parts" ? partAccuracyRows(report, slot) : comboAccuracyRows(report, basis)).sort((a, b) => sort === "rate"
    ? (b.rate ?? -1) - (a.rate ?? -1) || b.shots - a.shots
    : b.shots - a.shots || (b.rate ?? -1) - (a.rate ?? -1));
  const shown = expanded ? rows : rows.slice(0, PREVIEW_ROWS);
  const compared = selected.map((key) => rows.find((row) => row.key === key)).filter((row) => row?.rate != null) as (AccuracyRow & { rate: number })[];
  const maxRate = Math.max(0, ...compared.map((row) => row.rate));
  const tie = compared.length >= 2 && compared.every((row) => row.rate === compared[0].rate);
  const average = weaponAccuracy(report);
  const scope = mode === "parts" ? SLOT_LABELS[slot] : COMBO_BASES.find((item) => item.value === basis)?.label;

  return <div className="space-y-4">
    <dl className="grid gap-x-4 gap-y-1 rounded-lg border border-slate-700/80 bg-slate-900/60 p-3 text-xs leading-5 text-zinc-300 sm:grid-cols-[auto_1fr]">
      <dt className="font-bold text-zinc-100">명중률</dt><dd>적 플레이어에게 피해를 준 탄 ÷ 쏜 탄. 산탄은 한 발로 셉니다. 같은 팀·차량 피해와, 피해량 0으로 기록되는 이미 기절한 적 명중은 빼며 그 탄은 쏜 탄에만 남습니다.</dd>
      <dt className="font-bold text-zinc-100">표본·출처</dt><dd>위 랭커 조합과 같은 표본(PUBG 랭크 경기 텔레메트리, 4페이즈 이후 사격) · {patchVersion} 패치. 명중률 집계를 시작한 뒤 수집된 경기만 포함합니다.</dd>
      <dt className="font-bold text-zinc-100">해석</dt><dd>교전 거리, 상황, 사용자 실력이 함께 반영된 관찰값으로, 파츠 성능만의 차이나 추천을 뜻하지 않습니다. 평균 대비는 이 무기 전체 명중률과의 차이입니다. 발사 {number(PART_ACCURACY_MIN_SHOTS)}발 또는 선수·경기 {PART_ACCURACY_MIN_PLAYER_MATCHES}건 미만은 표본 부족으로 표시합니다. 선수·경기는 경기마다 사용한 선수 수의 합으로, 같은 선수가 여러 경기에 나오면 경기마다 셉니다.</dd>
    </dl>
    {!report ? <p role="status" className="text-sm text-zinc-300">{weaponName}의 명중률 표본이 아직 없습니다.</p> : <>
      <div role="group" aria-label="명중률 비교 단위" className="inline-flex rounded-lg border border-zinc-700 p-1">
        {([["parts", "파츠별"], ["combos", "조합별"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); setExpanded(false); }}
          className={`min-h-11 rounded-md px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${mode === value ? "bg-sky-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{label}</button>)}
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        {mode === "parts" ? <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-40">슬롯
          <select value={slot} onChange={(event) => { setSlot(event.target.value); setExpanded(false); }} className={controlClass}>
            {PART_ACCURACY_SLOTS.map((value) => <option key={value} value={value}>{SLOT_LABELS[value]}</option>)}
          </select>
        </label> : <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-56">조합 기준
          <select value={basis} onChange={(event) => { setBasis(event.target.value); setExpanded(false); }} className={controlClass}>
            {COMBO_BASES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>}
        <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-40">정렬
          <select value={sort} onChange={(event) => setSort(event.target.value as "shots" | "rate")} className={controlClass}>
            <option value="shots">발사 수 많은 순</option>
            <option value="rate">명중률 높은 순</option>
          </select>
        </label>
        <p className="w-full pb-1 text-sm text-zinc-300 sm:w-auto">경기 {number(report.matches)} · 발사 {number(report.shots)}발{average !== null && <> · 전체 명중률 <strong className="text-zinc-100">{fixed(average)}%</strong></>}</p>
      </div>
      {rows.length === 0 ? <p role="status" className="text-sm text-zinc-300">{mode === "parts" ? "이 슬롯의 사격 표본이 없습니다." : "조합별 표본이 아직 없습니다."}</p> : <>
        <div role="region" aria-label="명중률 표 스크롤" tabIndex={0}
          className="relative max-w-full overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-800/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">
          <table className={`w-full border-collapse text-left text-sm ${mode === "combos" ? "min-w-[44rem]" : "min-w-[38rem]"}`}>
            <caption className="sr-only">{weaponName} {scope} {mode === "parts" ? "파츠별" : "조합별"} 명중률</caption>
            <thead className="border-b border-slate-700/80 text-sky-100">
              <tr>
                <th scope="col" className="w-14 px-2 py-3">비교</th>
                <th scope="col" className="px-2 py-3">{mode === "parts" ? "파츠" : "조합"}</th>
                <th scope="col" aria-sort={sort === "shots" ? "descending" : undefined} className="px-2 py-3 text-right">발사</th>
                <th scope="col" className="px-2 py-3 text-right">명중</th>
                <th scope="col" className="px-2 py-3 text-right">선수·경기</th>
                <th scope="col" aria-sort={sort === "rate" ? "descending" : undefined} className="px-2 py-3 text-right">명중률</th>
                <th scope="col" className="px-2 py-3 text-right">평균 대비</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/80">
              {shown.map((row) => {
                const checked = selected.includes(row.key);
                const blocked = !checked && (row.rate === null || selected.length >= COMPARE_LIMIT);
                const name = nameOf(row);
                return <tr key={row.key} className={checked ? "bg-amber-400/10" : undefined}>
                  <td className="px-2 py-1">
                    <label className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center has-disabled:cursor-not-allowed">
                      <input type="checkbox" checked={checked} disabled={blocked} onChange={() => toggle(row.key)}
                        aria-label={`${name} 비교 선택${blocked ? (row.rate === null ? " (표본 부족)" : " (최대 3개)") : ""}`}
                        className="size-5 accent-amber-400 disabled:opacity-40" />
                    </label>
                  </td>
                  <th scope="row" className="break-keep px-2 py-2 font-semibold">{name}</th>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{number(row.shots)}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{number(row.hits)}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-zinc-300">{number(row.players)}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{row.rate === null ? <span className="text-zinc-400">표본 부족</span> : <strong>{fixed(row.rate)}%</strong>}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-zinc-300">{row.diff === null ? <span className="text-zinc-400">—<span className="sr-only">비교 불가</span></span> : signed(row.diff)}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        {rows.length > PREVIEW_ROWS && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="min-h-11 px-2 text-sm text-zinc-300 underline hover:text-white focus-visible:outline-2 focus-visible:outline-amber-400">{expanded ? "접기" : `전체 ${number(rows.length)}개 보기`}</button>}
      </>}
      <section aria-labelledby="part-accuracy-compare-title" aria-live="polite" className="rounded-xl border border-slate-700/80 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="part-accuracy-compare-title" className="text-base font-black">명중률 비교 <span className="text-sm font-bold text-zinc-400">({compared.length}/{COMPARE_LIMIT} · {scope})</span></h3>
          {compared.length > 0 && <button type="button" onClick={() => setSelection({ context, keys: [] })} className="min-h-11 px-2 text-sm text-zinc-300 underline hover:text-white focus-visible:outline-2 focus-visible:outline-amber-400">비교 비우기</button>}
        </div>
        {compared.length < 2 ? <p className="mt-2 text-sm text-zinc-300">{compared.length === 0 ? `표에서 ${mode === "parts" ? "파츠" : "조합"}를 2~3개 선택하면 명중률을 나란히 비교합니다.` : "비교할 항목을 1개 이상 더 선택하세요."}</p> : <>
          <ul className="mt-3 space-y-3">
            {compared.map((row) => <li key={row.key} className="grid grid-cols-[minmax(0,1fr)_4rem_2.75rem] items-center gap-x-2 gap-y-1 text-sm sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_4rem_2.75rem]">
              <span className="col-span-3 break-keep text-zinc-200 sm:col-span-1">{nameOf(row)}</span>
              <span aria-hidden="true" className="h-3 overflow-hidden rounded-full bg-slate-800"><span className="block h-full rounded-full bg-sky-400" style={{ width: `${maxRate ? (row.rate / maxRate) * 100 : 0}%` }} /></span>
              <span className="text-right font-bold tabular-nums">{fixed(row.rate)}%</span>
              <button type="button" onClick={() => toggle(row.key)} aria-label={`${nameOf(row)} 비교에서 빼기`} className="flex size-11 items-center justify-center rounded-full text-zinc-400 hover:text-white focus-visible:outline-2 focus-visible:outline-amber-400"><X aria-hidden="true" className="size-4" /></button>
            </li>)}
          </ul>
          <p className="mt-3 text-xs leading-5 text-zinc-400">{tie ? "선택한 항목의 명중률이 같습니다. " : ""}막대는 선택한 항목 중 가장 높은 명중률을 최대 길이로 둔 상대 길이입니다. 차이가 작으면 우연일 수 있습니다.</p>
        </>}
      </section>
    </>}
  </div>;
}
