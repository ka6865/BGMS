"use client";

import { RANKER_LOADOUT_WEAPONS } from "@/lib/pubg/weaponMetaLinks";
import { useUrlParam } from "./useUrlParam";
import { RefreshCw } from "lucide-react";
import { RANKER_LOADOUT_LIMIT, type RankerLoadoutReport, type RankerPartAccuracyReport, type RankerPartBurstReport } from "@/lib/pubg-analysis/rankerWeaponLoadouts";
import MergedLoadouts from "./MergedLoadouts";
import PartAccuracy from "./PartAccuracy";
import PartBurst from "./PartBurst";
import { useWeaponMetaReport, type WeaponMetaReportHeader } from "./useWeaponMetaReport";

const attachmentNames: Record<string, string> = {
  Lower_AngledForeGrip: "앵글 손잡이", Lower_Foregrip: "수직 손잡이", Lower_HalfGrip: "하프 그립",
  Lower_LaserPointer: "레이저 사이트", Lower_LightweightForeGrip: "라이트 그립", Lower_ThumbGrip: "엄지 그립",
  Lower_TiltedGrip: "틸티드 그립", Lower_QuickDraw_Large_Crossbow: "석궁용 퀵드로우 화살통",
  Magazine_ExtendedQuickDraw: "대용량 퀵드로우 탄창", Magazine_Extended: "대용량 탄창", Magazine_QuickDraw: "퀵드로우 탄창",
  Muzzle_Choke: "초크", Muzzle_Compensator: "보정기", Muzzle_Duckbill: "덕빌",
  Muzzle_FlashHider: "소염기", Muzzle_Suppressor: "소음기", Muzzle_AR_MuzzleBrake: "제동기",
  SideRail_DotSight_RMR: "캔티드 사이트", Stock_AR_Composite: "전술 개머리판", Stock_AR_HeavyStock: "중량형 개머리판",
  Stock_Shotgun_BulletLoops: "탄띠", Stock_SniperRifle_BulletLoops: "탄띠", Stock_SniperRifle_CheekPad: "칙패드",
  Stock_UZI: "UZI용 개머리판", Upper_ACOG_01: "4배율 스코프", Upper_Aimpoint: "2배율 스코프", Upper_CQBSS: "8배율 스코프",
  Upper_DotSight_01: "레드 도트 사이트", Upper_Holosight: "홀로그램 조준기", Upper_PM2_01: "15배율 스코프",
  Upper_Scope3x: "3배율 스코프", Upper_Scope6x: "6배율 스코프", Upper_Thermal: "열화상 스코프", Upper_DualOptic_4x1x: "하이브리드 스코프",
};

export function attachmentLabel(id: string) {
  const key = id.replace(/^Item_Attach_Weapon_|_C$/g, "");
  const family = key.replace(/_(?:Large|Medium|Small|SniperRifle)$/, "");
  return attachmentNames[key] ?? attachmentNames[family] ?? key.replace(/^\w+?_/, "").replaceAll("_", " ");
}


const attachmentSlots = [
  { label: "총구", prefixes: ["Muzzle"] },
  { label: "손잡이", prefixes: ["Lower"] },
  { label: "탄창", prefixes: ["Magazine"] },
  { label: "개머리판", prefixes: ["Stock"] },
  { label: "조준기", prefixes: ["Upper", "SideRail"] },
];

const controlClass = "min-h-11 min-w-0 w-full rounded-md border border-slate-600 bg-slate-950 px-2.5 text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400";

function UsageBar({ percent }: { percent: number }) {
  return <span aria-hidden="true" className="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate-700">
    <span className="block h-full rounded-full bg-amber-400" style={{ width: `${percent}%` }} />
  </span>;
}

export default function WeaponLoadouts() {
  const { data, loading, loadError, retry, selectedPatch, setSelectedPatch } = useWeaponMetaReport<WeaponMetaReportHeader & {
    rankerLoadouts?: RankerLoadoutReport[] | null;
    rankerPartAccuracy?: RankerPartAccuracyReport[] | null;
    rankerPartBurst?: RankerPartBurstReport[] | null;
  }>("competitive", "파츠 조합을 불러오지 못했습니다.", true);
  const [weaponName, setWeaponName] = useUrlParam<string>("weapon", "");
  const [view, setView] = useUrlParam("view", "loadouts", ["loadouts", "accuracy", "burst"] as const);
  const report = data?.rankerLoadouts?.filter(({ weapon_name, sample_count }) =>
    RANKER_LOADOUT_WEAPONS.has(weapon_name) && sample_count > 0,
  );
  const active = report?.find(weapon => weapon.weapon_name === weaponName) ?? report?.[0];
  const accuracy = data?.rankerPartAccuracy?.find(weapon => weapon.weapon_name === active?.weapon_name);
  // 전체 조합 자료가 없는 패치·무기는 상위 조합 집계를 그대로 보여 준다.
  const canMerge = accuracy?.combinations?.some(({ basis, shots }) => basis === "" && shots > 0);
  const combinations = active?.combinations.map(({ parts, votes }) => {
    const cells = attachmentSlots.map((): string[] => []);
    const other: string[] = [];
    for (const part of parts) {
      const prefix = part.split("_", 4)[3];
      const column = attachmentSlots.findIndex(({ prefixes }) => prefixes.includes(prefix));
      (cells[column] ?? other).push(attachmentLabel(part));
    }
    return { key: JSON.stringify(parts), votes, cells, other };
  }) ?? [];
  const showOther = combinations.some(({ other }) => other.length > 0);
  const percent = (votes: number) => 100 * votes / (active?.sample_count || 1);
  const share = (votes: number) => percent(votes).toLocaleString("ko-KR", { maximumFractionDigits: 1 });

  return (
    <section className="min-w-0 space-y-4 text-zinc-100" aria-labelledby="weapon-loadout-title">
      <header>
        <h2 id="weapon-loadout-title" className="text-xl font-black leading-snug sm:text-2xl">랭커 파츠 조합</h2>
        <p className="mt-1 break-keep text-sm leading-relaxed text-zinc-300">스팀 아시아 랭킹 상위 {RANKER_LOADOUT_LIMIT}명 · 솔로 20위·듀오 10위·스쿼드 5위 이내 · 4페이즈 이후 사격</p>
      </header>
      {data && <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-40">
          패치
          <select aria-label="패치 선택" value={selectedPatch || data.patchVersion || ""} onChange={event => setSelectedPatch(event.target.value)} className={controlClass}>
            {data.patches?.map(patch => <option key={patch.version} value={patch.version}>{patch.version} 패치</option>)}
          </select>
        </label>
        {active && <label className="min-w-0 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:max-w-56">
          무기 선택
          <select value={active.weapon_name} onChange={event => setWeaponName(event.target.value)} className={controlClass}>
            {report?.map(weapon => <option key={weapon.weapon_name} value={weapon.weapon_name}>{weapon.weapon_name}</option>)}
          </select>
        </label>}
        {active && <p className="w-full pb-1 text-sm text-zinc-300 sm:w-auto">표본 {active.sample_count.toLocaleString("ko-KR")}건</p>}
      </div>}
      {active && !loading && <div role="group" aria-label="파츠 조합 보기" className="grid w-full grid-cols-3 rounded-lg border border-zinc-700 p-1 sm:inline-flex sm:w-auto">
        {([["loadouts", "랭커 조합"], ["accuracy", "파츠별 명중률"], ["burst", "첫 1초 피해"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}
          className={`min-h-11 break-keep rounded-md px-2 text-sm font-bold leading-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 sm:px-3 ${view === value ? "bg-amber-400 text-zinc-950" : "text-zinc-300 hover:text-white"}`}>{label}</button>)}
      </div>}
      {loading ? <p role="status" className="flex min-h-24 items-center gap-2 text-sm text-zinc-300">
        <RefreshCw aria-hidden="true" className="size-4 motion-safe:animate-spin" /> 파츠 조합 불러오는 중…
      </p> : report == null ? <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-sm text-amber-100">
        <p>{loadError || "파츠 조합을 불러오지 못했습니다."}</p>
        <button className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={retry}>다시 불러오기</button>
      </div> : active ? <>
        <div id="part-accuracy" hidden={view !== "accuracy"}>
          {view === "accuracy" && (data?.rankerPartAccuracy == null
            ? <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-sm text-amber-100">
              <p>파츠별 명중률을 불러오지 못했습니다.</p>
              <button className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={retry}>다시 불러오기</button>
            </div>
            : <PartAccuracy report={accuracy} weaponName={active.weapon_name}
              patchVersion={selectedPatch || data.patchVersion || "버전 미확인"} partLabel={attachmentLabel} />)}
        </div>
        <div id="part-burst" hidden={view !== "burst"}>
          {view === "burst" && (data?.rankerPartBurst == null
            ? <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-sm text-amber-100">
              <p>첫 1초 피해를 불러오지 못했습니다.</p>
              <button className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={retry}>다시 불러오기</button>
            </div>
            : <PartBurst reports={data.rankerPartBurst} weaponName={active.weapon_name}
              patchVersion={selectedPatch || data.patchVersion || "버전 미확인"} partLabel={attachmentLabel} />)}
        </div>
        {view === "loadouts" && (accuracy && canMerge ? <MergedLoadouts report={accuracy} weaponName={active.weapon_name} partLabel={attachmentLabel} /> : <>
          <ol aria-label={`${active.weapon_name} 랭커 파츠 조합`} className="space-y-2 sm:hidden">
            {combinations.map(({ key, votes, cells, other }, index) => (
              <li key={key} className="rounded-xl border border-slate-700/80 bg-slate-800/80 p-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-bold text-zinc-300">{index + 1}위</span>
                  <span className="tabular-nums text-sm text-zinc-300">{votes.toLocaleString("ko-KR")}건 · <strong className="text-lg text-zinc-100">{share(votes)}%</strong></span>
                </div>
                <UsageBar percent={percent(votes)} />
                <dl className="mt-3 grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
                  {[...attachmentSlots.map(({ label }, column) => [label, cells[column]] as const), ...(other.length ? [["기타", other] as const] : [])].map(([label, parts]) => <div key={label} className="contents">
                    <dt className="text-zinc-400">{label}</dt>
                    <dd className="break-keep">{parts.length ? parts.join(" · ") : <span className="text-zinc-500">미장착</span>}</dd>
                  </div>)}
                </dl>
              </li>
            ))}
          </ol>
          <div role="region" aria-label="파츠 조합 표 스크롤" tabIndex={0}
            className="relative hidden max-w-full overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-800/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 sm:block">
            <table className={`w-full table-fixed border-collapse text-left text-sm ${showOther ? "min-w-[43rem]" : "min-w-[36rem]"}`}>
              <caption className="sr-only">{active.weapon_name} 랭커 파츠 조합</caption>
              <thead className="border-b border-slate-700/80 text-sky-100">
                <tr>
                  <th scope="col" className="w-12 px-2 py-3">순위</th>
                  {attachmentSlots.map(({ label }) => <th key={label} scope="col" className="px-2 py-3">{label}</th>)}
                  {showOther && <th scope="col" className="px-2 py-3">기타</th>}
                  <th scope="col" className="w-28 px-2 py-3 text-right">사용 비율</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-700/80">
                {combinations.map(({ key, votes, cells, other }, index) => (
                  <tr key={key}>
                    <th scope="row" className="px-2 py-3 tabular-nums">{index + 1}</th>
                    {(showOther ? [...cells, other] : cells).map((parts, column) => (
                      <td key={column} className="break-keep px-2 py-3 wrap-break-word">
                        {parts.length ? parts.join(" · ") : <><span aria-hidden="true" className="text-zinc-400">—</span><span className="sr-only">미장착</span></>}
                      </td>
                    ))}
                    <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-zinc-300">
                      {votes.toLocaleString("ko-KR")}건 · <strong className="text-zinc-100">{share(votes)}%</strong>
                      <UsageBar percent={percent(votes)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>)}
      </> : <p role="status" className="text-sm text-zinc-300">이 패치에서 집계된 파츠 조합이 아직 없습니다.</p>}
    </section>
  );
}
