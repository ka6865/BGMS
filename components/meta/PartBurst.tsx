import { useUrlParam } from "./useUrlParam";
import {
  PART_ACCURACY_MIN_PLAYER_MATCHES, PART_ACCURACY_SLOTS, PART_BURST_MIN_ENGAGEMENTS, PART_BURST_NEAR_METERS, comboBurstRows, partBurstRows,
  type BurstBand, type BurstRow, type RankerPartBurstReport,
} from "@/lib/pubg-analysis/rankerWeaponLoadouts";
import { COMBO_BASES, COMBO_BASIS_VALUES, PART_UNITS, SLOT_LABELS, comboName } from "./PartAccuracy";
export const BANDS: { value: BurstBand; label: string }[] = [
  { value: "all", label: "전체 거리" },
  { value: "near", label: `${PART_BURST_NEAR_METERS}m 미만` },
  { value: "far", label: `${PART_BURST_NEAR_METERS}m 이상` },
];
const controlClass = "min-h-11 min-w-0 w-full rounded-md border border-slate-600 bg-slate-950 px-2.5 text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400";
const number = (value: number) => value.toLocaleString("ko-KR");
const fixed = (value: number) => value.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const byDamage = (a: BurstRow, b: BurstRow) => (b.damage ?? -1) - (a.damage ?? -1) || b.engagements - a.engagements;

export function BurstTable({ caption, nameHeader, rows, nameOf, highlight }: {
  caption: string; nameHeader: string; rows: BurstRow[]; nameOf: (row: BurstRow) => string; highlight?: string;
}) {
  return <div role="region" aria-label={`${caption} 스크롤`} tabIndex={0}
    className="relative max-w-full overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-800/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">
    <table className="w-full min-w-[30rem] table-fixed border-collapse text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="border-b border-slate-700/80 text-sky-100">
        <tr>
          <th scope="col" className="px-2 py-3 sm:w-[30%]">{nameHeader}</th>
          <th scope="col" aria-sort="descending" className="w-24 px-2 py-3 text-right sm:w-auto">첫 1초 피해</th>
          <th scope="col" className="w-22 px-2 py-3 text-right sm:w-auto">10초 내 기절</th>
          <th scope="col" className="w-18 px-2 py-3 text-right sm:w-auto">교전</th>
          <th scope="col" className="w-22 px-2 py-3 text-right sm:w-auto">선수·경기</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-700/80">
        {rows.map((row) => <tr key={row.key} aria-current={row.key === highlight ? "true" : undefined} className={row.key === highlight ? "bg-amber-400/10" : undefined}>
          <th scope="row" className="break-keep px-2 py-2 font-semibold [overflow-wrap:anywhere]">{nameOf(row)}</th>
          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
            {row.damage === null ? <span className="text-zinc-400">표본 부족</span> : <>
              <strong>{fixed(row.damage)}</strong>
              <span aria-hidden="true" className="mt-1 block h-1 overflow-hidden rounded-full bg-slate-700">
                <span className="block h-full rounded-full bg-sky-400" style={{ width: `${Math.min(100, row.damage)}%` }} />
              </span>
            </>}
          </td>
          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{row.knockRate === null ? <span>—<span className="sr-only">비교 불가</span></span> : `${fixed(row.knockRate)}%`}</td>
          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{number(row.engagements)}</td>
          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-zinc-300">{number(row.players)}</td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

export default function PartBurst({ reports, weaponName, patchVersion, partLabel }: {
  reports: RankerPartBurstReport[];
  weaponName: string;
  patchVersion: string;
  partLabel: (id: string) => string;
}) {
  const [band, setBand] = useUrlParam<BurstBand>("band", "all", BANDS.map(({ value }) => value));
  const [mode, setMode] = useUrlParam("unit", "parts", PART_UNITS);
  const [slot, setSlot] = useUrlParam<string>("slot", "Muzzle", PART_ACCURACY_SLOTS);
  const [basis, setBasis] = useUrlParam<string>("basis", COMBO_BASES[0].value, COMBO_BASIS_VALUES);
  const [, setTab] = useUrlParam<string>("tab", "weapons");
  const report = reports.find((weapon) => weapon.weapon_name === weaponName);
  const rows = (mode === "parts" ? partBurstRows(report, slot, band) : comboBurstRows(report, basis, band)).sort(byDamage);
  const scope = mode === "parts" ? SLOT_LABELS[slot] : COMBO_BASES.find((item) => item.value === basis)?.label;

  return <div className="flex min-w-0 flex-col gap-4">
    <dl className="order-last grid gap-x-4 gap-y-1 rounded-lg border border-slate-700/80 bg-slate-900/60 p-3 text-xs leading-5 text-zinc-300 sm:order-first sm:grid-cols-[auto_1fr]">
      <dt className="font-bold text-zinc-100">첫 1초 피해</dt><dd>같은 무기로 3초 넘게 쉬지 않고 이어 쏜 사격을 교전 1건으로 보고, 첫 발부터 1초 동안 적 플레이어에게 준 총기 피해의 평균입니다. 빗나간 초탄도 포함되므로 초탄 반응과 반동 제어가 함께 반영됩니다.</dd>
      <dt className="font-bold text-zinc-100">교전 기준</dt><dd>한 발 이상 적을 맞힌 교전 중, 시작 전 5초 동안 적에게 맞지 않은 선제 사격만 셉니다. 차량을 쏜 교전은 뺍니다. 거리는 교전의 첫 명중 거리입니다. 연사 무기(AR·SMG·LMG)만 집계합니다.</dd>
      <dt className="font-bold text-zinc-100">10초 내 기절</dt><dd>첫 1초에 맞힌 적을 본인이 10초 안에 기절시킨 교전의 비율입니다.</dd>
      <dt className="font-bold text-zinc-100">표본·해석</dt><dd>위 랭커 조합과 같은 표본 · {patchVersion} 패치. 첫 1초 피해 집계를 시작한 뒤 수집된 경기만 포함합니다. 교전 {number(PART_BURST_MIN_ENGAGEMENTS)}건 또는 선수·경기 {PART_ACCURACY_MIN_PLAYER_MATCHES}건 미만은 표본 부족으로 표시합니다. 거리, 상황, 사용자 실력이 함께 반영된 관찰값으로 파츠 성능만의 차이를 뜻하지 않습니다.</dd>
    </dl>
    {reports.length === 0 ? <p role="status" className="text-sm text-zinc-300">이 패치의 첫 1초 피해 표본이 아직 없습니다.</p> : <>
      <div role="group" aria-label="교전 거리" className="inline-flex self-start rounded-lg border border-zinc-700 p-1">
        {BANDS.map(({ value, label }) => <button key={value} type="button" aria-pressed={band === value} onClick={() => setBand(value)}
          className={`min-h-11 rounded-md px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${band === value ? "bg-sky-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{label}</button>)}
      </div>
      <section aria-labelledby="burst-parts-title" className="space-y-2">
        <h3 id="burst-parts-title" className="text-base font-bold">{weaponName} 파츠·조합</h3>
        <div role="group" aria-label="첫 1초 피해 집계 단위" className="inline-flex rounded-lg border border-zinc-700 p-1">
          {([["parts", "파츠별"], ["combos", "조합별"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}
            className={`min-h-11 rounded-md px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${mode === value ? "bg-sky-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{label}</button>)}
        </div>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          {mode === "parts" ? <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-40">슬롯
            <select value={slot} onChange={(event) => setSlot(event.target.value)} className={controlClass}>
              {PART_ACCURACY_SLOTS.map((value) => <option key={value} value={value}>{SLOT_LABELS[value]}</option>)}
            </select>
          </label> : <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-56">조합 기준
            <select value={basis} onChange={(event) => setBasis(event.target.value)} className={controlClass}>
              {COMBO_BASES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>}
        </div>
        {rows.length === 0 ? <p role="status" className="text-sm text-zinc-300">{!report ? `${weaponName}의 첫 1초 피해 표본이 없습니다. 연사 무기만 집계합니다.` : mode === "parts" ? "이 슬롯의 교전 표본이 없습니다." : "조합별 표본이 아직 없습니다."}</p>
          : <BurstTable caption={`${weaponName} ${scope} ${mode === "parts" ? "파츠별" : "조합별"} 첫 1초 피해`} nameHeader={mode === "parts" ? "파츠" : "조합"} rows={rows}
            nameOf={(row) => mode === "parts" ? (row.label ? partLabel(row.label) : "미장착") : comboName(row.parts, basis, partLabel)} />}
      </section>
      <p className="text-sm text-zinc-300">무기끼리 비교한 순위는{" "}
        <button type="button" onClick={() => { setTab("meta"); window.scrollTo({ top: 0 }); }} className="min-h-11 font-bold text-amber-400 underline underline-offset-2 hover:text-amber-300 focus-visible:outline-2 focus-visible:outline-amber-400">메타 탭</button>에서 볼 수 있습니다.</p>
    </>}
  </div>;
}
