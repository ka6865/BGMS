"use client";

import React, { useMemo } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronDown, Minus, RefreshCw } from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import RankerWeaponBurst from "./RankerWeaponBurst";
import { useUrlParam } from "./useUrlParam";
import { useWeaponMetaReport, type WeaponMetaReportHeader, type WeaponMetaMatchType } from "./useWeaponMetaReport";

interface WeaponComparisonItem {
  id?: number;
  weapon_name: string;
  weapon_category: string;
  pre_patch: {
    match_count: number;
    active_pick_count?: number;
    pick_share: number;
    avg_damage: number;
    sustained_hits: number;
    burst_sample_count: number;
    burst_available: boolean;
    kill_efficiency: number;
  };
  post_patch: {
    match_count: number;
    active_pick_count?: number;
    pick_share: number;
    avg_damage: number;
    sustained_hits: number;
    burst_sample_count: number;
    burst_available: boolean;
    kill_efficiency: number;
  };
}

interface DailyWeaponTrendPoint {
  date: string;
  period?: "pre" | "post";
  player_match_count: number;
  weapon_pick_count: number;
  weapon_name: string;
  weapon_category: string;
  scope: "weapon" | "category";
}

interface ScopePickShare {
  weapon_category: string;
  period: "pre" | "post";
  player_match_count: number;
  weapon_pick_count: number;
}

function formatPatchDate(value?: string) {
  return value ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "-";
}

function categoryLabel(category: string) {
  if (category === "ALL") return "전체 무기";
  return category === "CROSSBOW" ? "석궁류" : category;
}

// 분류를 골라도 같은 분류는 같은 색을 쓴다. 순서는 범례와 선을 그리는 순서다.
const CATEGORY_COLORS: Record<string, string> = {
  AR: "#338ced", DMR: "#e76624", SMG: "#00a888", SR: "#d28e05", SG: "#e24d8b", LMG: "#0aac23", CROSSBOW: "#9887ef",
};
const CATEGORY_ORDER = Object.keys(CATEGORY_COLORS);

function comparisonMetrics(weapon: WeaponComparisonItem) {
  const { pre_patch: pre, post_patch: post } = weapon;
  const periods = [pre, post];
  const hasPick = (period: typeof pre) => (period.active_pick_count ?? period.pick_share) > 0;
  const bothPicked = periods.every(hasPick);
  return {
    pick: periods.map(({ match_count, pick_share }) => match_count > 0 ? `${pick_share}%` : "자료 없음"),
    pickDelta: pre.match_count > 0 && post.match_count > 0 ? signedDelta(post.pick_share - pre.pick_share, 1, "%p") : undefined,
    damage: periods.map((period) => hasPick(period) ? `${period.avg_damage} HP` : "기록 없음"),
    damageDelta: bothPicked ? signedDelta(post.avg_damage - pre.avg_damage, 0, " HP") : undefined,
    burst: periods.map((period) => period.burst_available ? `${period.sustained_hits}발` : "표본 부족"),
    burstDelta: pre.burst_available && post.burst_available ? signedDelta(post.sustained_hits - pre.sustained_hits, 2, "발") : undefined,
    efficiency: periods.map((period) => hasPick(period) ? `${period.kill_efficiency}건` : "기록 없음"),
    efficiencyDelta: bothPicked ? signedDelta(post.kill_efficiency - pre.kill_efficiency, 1, "건") : undefined,
  };
}

const changeStyles = {
  up: { icon: ArrowUpRight, tone: "bg-teal-900 text-teal-100", label: "상승" },
  down: { icon: ArrowDownRight, tone: "bg-rose-900 text-rose-100", label: "하락" },
  flat: { icon: Minus, tone: "bg-slate-700 text-slate-200", label: "" },
};

function MetricChange({ values, delta, stacked }: { values: string[]; delta?: string; stacked?: boolean }) {
  const direction = delta?.startsWith("+") ? "up" : delta?.startsWith("-") ? "down" : "flat";
  const { icon: ChangeIcon, tone, label } = changeStyles[direction];
  return <span className={`inline-flex gap-x-2 gap-y-1.5 text-[15px] tabular-nums ${stacked ? "flex-col items-start" : "flex-wrap items-center"}`}>
    <span className="inline-flex items-center gap-1 leading-snug sm:gap-1.5">
      <span className="text-slate-300"><span className="sr-only">패치 전 </span>{values[0]}</span>
      <ArrowRight aria-hidden="true" className="size-3 shrink-0 text-slate-400" />
      <strong className="text-slate-50"><span className="sr-only">패치 후 </span>{values[1]}</strong>
    </span>
    {delta && <span data-direction={direction} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-sm font-semibold leading-5 ${tone}`}>
      <ChangeIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {label && <span className="sr-only">{label} </span>}{delta}
    </span>}
  </span>;
}

const axisScales = [[1, 0.25], [2, 0.5], [5, 1], [10, 2], [15, 5], [20, 5], [25, 5], [40, 10], [50, 10], [75, 25], [100, 25]] as const;
const signedDelta = (value: number, decimals: number, unit: string) => {
  const rounded = Number(value.toFixed(decimals));
  if (rounded === 0) return "변동 없음";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(decimals)}${unit}`;
};

export default function WeaponMetaDashboard() {
  const [preferredCategory, setCategory] = useUrlParam<string>("category", "ALL");
  const [selectedTrendWeapon, setSelectedTrendWeapon] = useUrlParam<string>("weapon", "ALL");
  const [metaMatchType, setMetaMatchType] = useUrlParam<WeaponMetaMatchType>("type", "all", ["all", "official", "competitive"]);
  const { data, loading, loadError, retry, selectedPatch, setSelectedPatch } = useWeaponMetaReport<WeaponMetaReportHeader & {
    preStartedAt?: string;
    preEndedAt?: string;
    postEndedAt?: string;
    timingStatus?: string;
    patchStartedAt?: string;
    weapons?: WeaponComparisonItem[];
    dailyWeaponTrend?: DailyWeaponTrendPoint[];
    scopePickShares?: ScopePickShare[];
    burstCollection?: { pre: { total: number; completed: number }; post: { total: number; completed: number } } | null;
  }>(metaMatchType, "메타 집계를 불러오지 못했습니다.");
  const weapons = useMemo(() => data?.weapons || [], [data?.weapons]);
  const categories = ["ALL", ...new Set(weapons.map((weapon) => weapon.weapon_category))];
  const selectedCategory = categories.includes(preferredCategory) ? preferredCategory : "ALL";
  const filteredWeapons = useMemo(() => weapons.filter((weapon) => selectedCategory === "ALL" || weapon.weapon_category === selectedCategory), [selectedCategory, weapons]);
  const activeWeapon = filteredWeapons.find(weapon => weapon.weapon_name === selectedTrendWeapon);
  const patchDay = data?.patchStartedAt ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(data.patchStartedAt)) : "";
  const dailyWeaponTrend = useMemo(() => (data?.dailyWeaponTrend || [])
    .filter((point) => activeWeapon
      ? point.scope === "weapon" && point.weapon_name === activeWeapon.weapon_name
      : point.scope === "category" && point.weapon_category === selectedCategory)
    .map((point) => ({
    ...point,
    label: point.date.slice(5).replace("-", "/") + (point.date === patchDay && point.period ? ` ${point.period === "pre" ? "전" : "후"}` : ""),
    weapon_pick_share: point.player_match_count > 0 ? Number(((point.weapon_pick_count / point.player_match_count) * 100).toFixed(1)) : 0,
  })), [activeWeapon, selectedCategory, data?.dailyWeaponTrend, patchDay]);
  // 전체 채용률은 "아무 무기로든 피해를 준 경기"라 늘 100%에 가깝다. 전체 보기에서는 분류별 선으로 나눠 보여 준다.
  const showCategories = !activeWeapon && selectedCategory === "ALL";
  const categoryTrend = useMemo(() => {
    const rows = new Map<string, Record<string, string | number>>();
    const present = new Set<string>();
    for (const point of data?.dailyWeaponTrend || []) {
      if (point.scope !== "category" || !(point.weapon_category in CATEGORY_COLORS) || point.player_match_count <= 0) continue;
      const label = point.date.slice(5).replace("-", "/") + (point.date === patchDay && point.period ? ` ${point.period === "pre" ? "전" : "후"}` : "");
      const row = rows.get(label) ?? { label, player_match_count: point.player_match_count };
      row[point.weapon_category] = Number((point.weapon_pick_count * 100 / point.player_match_count).toFixed(1));
      rows.set(label, row);
      present.add(point.weapon_category);
    }
    const categories = CATEGORY_ORDER.filter((category) => present.has(category));
    // 서버는 그날 한 번도 쓰이지 않은 분류의 행을 보내지 않으므로 0%로 채운다.
    const unused = Object.fromEntries(categories.map((category) => [category, 0]));
    return { rows: [...rows.values()].map((row) => ({ ...unused, ...row }) as Record<string, string | number>), categories };
  }, [data?.dailyWeaponTrend, patchDay]);
  const chartRows: Record<string, unknown>[] = showCategories ? categoryTrend.rows : dailyWeaponTrend;
  const maximumShare = Math.max(0, ...(showCategories
    ? categoryTrend.rows.flatMap((row) => categoryTrend.categories.map((category) => Number(row[category])))
    : dailyWeaponTrend.map((point) => point.weapon_pick_share)));
  const [axisTop, tickStep] = axisScales.find(([ceiling]) => ceiling >= maximumShare * 1.1) ?? [100, 25];
  const axisTicks = Array.from({ length: axisTop / tickStep + 1 }, (_, index) => tickStep * index);
  const patchMarker = dailyWeaponTrend.find(point => point.date === patchDay && point.period === "post")?.label;

  const metrics = useMemo(() => {
    const selectedScope = activeWeapon ? null : selectedCategory;
    const preScope = selectedScope ? data?.scopePickShares?.find((scope) => scope.weapon_category === selectedScope && scope.period === "pre") : null;
    const postScope = selectedScope ? data?.scopePickShares?.find((scope) => scope.weapon_category === selectedScope && scope.period === "post") : null;
    const preMatchCount = activeWeapon?.pre_patch.match_count ?? preScope?.player_match_count ?? data?.burstCollection?.pre.total ?? 0;
    const postMatchCount = activeWeapon?.post_patch.match_count ?? postScope?.player_match_count ?? data?.burstCollection?.post.total ?? 0;
    const preShare = activeWeapon?.pre_patch.pick_share ?? (preMatchCount > 0 ? (preScope?.weapon_pick_count ?? 0) * 100 / preMatchCount : 0);
    const postShare = activeWeapon?.post_patch.pick_share ?? (postMatchCount > 0 ? (postScope?.weapon_pick_count ?? 0) * 100 / postMatchCount : 0);
    const selectedScopeWeapons = activeWeapon ? [activeWeapon] : filteredWeapons;
    const comparableScopeWeapons = selectedScopeWeapons.filter((w) => w.pre_patch.burst_available && w.post_patch.burst_available);
    return {
      pick: [preMatchCount > 0 ? `${preShare.toFixed(1)}%` : "자료 없음", postMatchCount > 0 ? `${postShare.toFixed(1)}%` : "자료 없음"],
      pickDelta: preMatchCount > 0 && postMatchCount > 0 ? signedDelta(postShare - preShare, 1, "%p") : undefined,
      burst: comparableScopeWeapons.length ? (["pre_patch", "post_patch"] as const).map(period =>
        `${(comparableScopeWeapons.reduce((sum, weapon) => sum + weapon[period].sustained_hits, 0) / comparableScopeWeapons.length).toFixed(2)}발`) : null,
      efficiency: (["pre_patch", "post_patch"] as const).map(period => {
        const picked = selectedScopeWeapons.some(weapon => (weapon[period].active_pick_count ?? weapon[period].pick_share) > 0);
        return picked ? `${(selectedScopeWeapons.reduce((sum, weapon) => sum + weapon[period].kill_efficiency, 0) / selectedScopeWeapons.length).toFixed(1)}건` : "기록 없음";
      }),
      preMatchCount,
      postMatchCount,
    };
  }, [activeWeapon, data?.scopePickShares, data?.burstCollection, filteredWeapons, selectedCategory]);

  if (loading) {
    return (
      <div role="status" className="flex h-48 w-full items-center justify-center gap-2 text-sm text-zinc-300">
        <RefreshCw aria-hidden="true" className="size-4 motion-safe:animate-spin" /> 무기 메타 불러오는 중…
      </div>
    );
  }

  if (loadError) return <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-sm text-amber-100">
    <p>{loadError}</p><button className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={retry}>다시 불러오기</button>
  </div>;

  const controlClass = "min-h-11 min-w-0 w-full rounded-md border border-slate-600 bg-slate-950 px-2.5 text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400";
  const panelClass = "rounded-xl border border-slate-700/80 bg-slate-800/80";
  const disclosureClass = "flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 [&::-webkit-details-marker]:hidden";
  const statusIcon = <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-zinc-300 group-open:rotate-180" />;
  const comparison = filteredWeapons.map(weapon => ({ weapon, values: comparisonMetrics(weapon) }));
  const scopeName = activeWeapon?.weapon_name ?? categoryLabel(selectedCategory);
  const lineColor = activeWeapon ? "#fbbf24" : CATEGORY_COLORS[selectedCategory] ?? "#fbbf24";
  const categoryShare = (category: string, period: "pre" | "post") => {
    const scope = data?.scopePickShares?.find((item) => item.weapon_category === category && item.period === period);
    return scope && scope.player_match_count > 0 ? scope.weapon_pick_count * 100 / scope.player_match_count : null;
  };

  return (
    <div className="min-w-0 space-y-5 text-zinc-100 sm:space-y-7">
      <header>
        <h2 className="text-xl font-black leading-snug sm:text-2xl">PUBG {data?.patchVersion || "-"} 무기 메타</h2>
        <p className="mt-1.5 text-sm leading-snug text-zinc-300">BGMS 전적 검색과 벤치마커 수집 경기 기준</p>
      </header>

      <section className={`${panelClass} space-y-3 px-3 pt-3 sm:px-4`} aria-label="메타 필터">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-28 flex-1 space-y-1 text-sm font-medium text-zinc-300 sm:flex-initial">
            패치
            <select aria-label="패치 선택" value={selectedPatch || data?.patchVersion || ""} onChange={event => setSelectedPatch(event.target.value)} className={controlClass}>
              {(data?.patches || []).map(patch => <option key={patch.version} value={patch.version}>{patch.version} 패치</option>)}
            </select>
          </label>
          <div role="group" aria-label="경기 종류" className="inline-flex max-w-full gap-1 rounded-lg bg-slate-950 p-0.5">
            {([["all", "전체"], ["official", "일반전"], ["competitive", "경쟁전"]] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={metaMatchType === value} onClick={() => setMetaMatchType(value)}
                className="min-h-11 min-w-11 rounded-md px-2.5 text-sm font-semibold text-zinc-300 aria-pressed:bg-amber-400 aria-pressed:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">{label}</button>
            ))}
          </div>
        </div>
        {weapons.length > 0 && <div className="grid grid-cols-2 gap-2.5 sm:max-w-md">
          <label className="min-w-0 space-y-1 text-sm font-medium text-zinc-300">
            무기 분류
            <select id="weapon-meta-category" value={selectedCategory} onChange={event => { setCategory(event.target.value); setSelectedTrendWeapon("ALL"); }} className={controlClass}>
              {categories.map(category => <option key={category} value={category}>{categoryLabel(category)}</option>)}
            </select>
          </label>
          <label className="min-w-0 space-y-1 text-sm font-medium text-zinc-300">
            차트 무기
            <select id="weapon-meta-chart-weapon" value={activeWeapon?.weapon_name ?? "ALL"} onChange={event => setSelectedTrendWeapon(event.target.value)} className={controlClass}>
              <option value="ALL">분류 전체</option>
              {filteredWeapons.map(weapon => <option key={weapon.weapon_name} value={weapon.weapon_name}>{weapon.weapon_name}</option>)}
            </select>
          </label>
        </div>}
        <details className="group">
          <summary className={disclosureClass}>패치 비교 기간 {statusIcon}</summary>
          <div className="space-y-1 pb-2 text-sm leading-relaxed text-zinc-300">
            <p>패치 전 · {formatPatchDate(data?.preStartedAt)} ~ {formatPatchDate(data?.preEndedAt)}</p>
            <p>패치 후 · {formatPatchDate(data?.patchStartedAt)}{data?.timingStatus === "scheduled" ? " (점검 종료 예정)" : ""} ~ {data?.postEndedAt ? formatPatchDate(data.postEndedAt) : "이후 수집된 경기"}</p>
            <p>한국 시간 기준 · 점검 중 경기는 제외</p>
          </div>
        </details>
      </section>

      {data?.message && <p role="status" className="text-sm leading-6 text-zinc-200">{data.message}</p>}

      {weapons.length === 0 ? (
        <p className="py-4 text-base text-zinc-300">{data?.message ? "이 범위에서 비교할 무기가 없습니다." : "집계된 무기 데이터가 아직 없습니다."}</p>
      ) : <>
        <section className={`weapon-meta-chart min-w-0 p-3 sm:p-4 ${panelClass}`} style={{ touchAction: "pan-y" }} aria-labelledby="weapon-meta-trend-title">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 id="weapon-meta-trend-title" className="text-base font-bold sm:text-lg">일별 채용률 · {showCategories ? "무기 분류별" : scopeName}</h3>
            {chartRows.length > 0 && <span className="text-sm tabular-nums text-zinc-300">축 범위 0–{axisTop}%</span>}
          </div>
          {chartRows.length > 0 ? <>
            <p className="mt-1 text-sm text-zinc-300">{showCategories ? "각 분류의 무기로 피해를 준 경기의 비율 · 한 경기에 여러 분류가 함께 집계됩니다" : "해당 무기로 피해를 준 경기의 비율"}</p>
            <div className="mt-2 h-44 w-full sm:h-56" aria-label="일별 채용률 차트">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartRows} margin={{ top: 8, right: 20, left: 2, bottom: 4 }}>
                  <CartesianGrid stroke="#64748b55" vertical={false} />
                  <XAxis dataKey="label" minTickGap={24} tick={{ fill: "#cbd5e1", fontSize: 12 }} tickLine={false} axisLine={false} />
                  <YAxis domain={[0, axisTop]} ticks={axisTicks}
                    unit="%" tick={{ fill: "#cbd5e1", fontSize: 12 }} tickLine={false} axisLine={false} width={46} />
                  <Tooltip
                    contentStyle={{ background: "#18181b", border: "1px solid #52525b", borderRadius: 8, fontSize: 14 }}
                    labelFormatter={(label, payload) => `${label} · 표본 ${payload?.[0]?.payload.player_match_count ?? 0}경기`}
                    itemSorter={(item) => -Number(item.value ?? 0)}
                    itemStyle={{ color: "#e4e4e7", padding: 0 }}
                    formatter={(value, name, item) => [<React.Fragment key="share"><span aria-hidden="true" style={{ color: item.color }}>■ </span>{name} {value ?? 0}%</React.Fragment>, null]}
                  />
                  {patchMarker && <ReferenceLine x={patchMarker} stroke="#a1a1aa" strokeDasharray="4 4" />}
                  {showCategories ? categoryTrend.categories.map((category) => (
                    <Line key={category} type="linear" dataKey={category} name={categoryLabel(category)} stroke={CATEGORY_COLORS[category]} strokeWidth={2}
                      dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                  )) : <Line type="linear" dataKey="weapon_pick_share" name="채용률" stroke={lineColor} strokeWidth={2}
                    dot={{ r: 2.5, fill: lineColor }} activeDot={{ r: 5 }} isAnimationActive={false} />}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </> : <p className="mt-2 text-sm text-zinc-300">선택한 범위의 일별 자료가 없습니다.</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-700/80 pt-3">
            <span className="text-sm font-semibold text-sky-200">패치 전후</span>
            {!showCategories && <MetricChange values={metrics.pick} delta={metrics.pickDelta} />}
            <span className="text-sm tabular-nums text-zinc-300">표본 {metrics.preMatchCount} → {metrics.postMatchCount}경기</span>
          </div>
          {showCategories && categoryTrend.categories.length > 0 && <ul className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3" aria-label="분류별 채용률">
            {categoryTrend.categories.map((category) => {
              const pre = categoryShare(category, "pre");
              const post = categoryShare(category, "post");
              return <li key={category} className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="h-0.5 w-4 shrink-0" style={{ backgroundColor: CATEGORY_COLORS[category] }} />
                <span className="w-14 shrink-0 text-sm font-semibold text-slate-200">{categoryLabel(category)}</span>
                <MetricChange values={[pre, post].map((share) => share === null ? "자료 없음" : `${share.toFixed(1)}%`)}
                  delta={pre !== null && post !== null ? signedDelta(post - pre, 1, "%p") : undefined} />
              </li>;
            })}
          </ul>}
        </section>

        <section aria-labelledby="weapon-meta-compare-title" className="min-w-0">
          <h3 id="weapon-meta-compare-title" className="text-base font-bold sm:text-lg">무기별 비교 · {categoryLabel(selectedCategory)}</h3>
          <p className="mb-3 mt-1 text-sm text-zinc-300">패치 전 → 패치 후 · 피해량은 채용한 경기 평균</p>

          <ul role="list" className="space-y-2.5 lg:hidden" aria-label="무기별 모바일 비교">
            {comparison.map(({ weapon: w, values }) => (
              <li key={w.weapon_name} className={`${panelClass} px-3 pt-3`}>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                  <h4 className="break-words text-[17px] font-bold text-slate-50">{w.weapon_name}</h4>
                  <span className="text-sm text-sky-200">{categoryLabel(w.weapon_category)}</span>
                </div>
                <dl className="mt-2.5 grid grid-cols-2 divide-x divide-slate-700">
                  <div className="min-w-0 pr-2"><dt className="mb-1 text-sm font-medium text-slate-300">채용률</dt><dd><MetricChange values={values.pick} delta={values.pickDelta} stacked /></dd></div>
                  <div className="min-w-0 pl-3"><dt className="mb-1 text-sm font-medium text-slate-300">평균 피해</dt><dd><MetricChange values={values.damage} delta={values.damageDelta} stacked /></dd></div>
                </dl>
                <details className="group mt-1">
                  <summary className={disclosureClass}><span>상세 지표<span className="sr-only"> · {w.weapon_name}</span></span> {statusIcon}</summary>
                  <dl className="space-y-2 border-t border-slate-700/80 pb-3 pt-3">
                    <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-sm text-zinc-300">집계 표본</dt><dd><MetricChange values={[`${w.pre_patch.match_count}경기`, `${w.post_patch.match_count}경기`]} /></dd></div>
                    <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-sm text-zinc-300">지속 교전 명중</dt><dd><MetricChange values={values.burst} delta={values.burstDelta} /></dd></div>
                    <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-sm text-zinc-300">1,000 피해당 킬·기절</dt><dd><MetricChange values={values.efficiency} delta={values.efficiencyDelta} /></dd></div>
                  </dl>
                  {(!w.pre_patch.burst_available || !w.post_patch.burst_available) && <p className="pb-3 text-sm text-zinc-300">연사 표본 {w.pre_patch.burst_sample_count} → {w.post_patch.burst_sample_count}경기 · 20경기부터 비교 가능</p>}
                </details>
              </li>
            ))}
          </ul>

          <div className={`hidden lg:block ${panelClass}`}>
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-700/80 text-sky-100">
                <tr>
                  <th scope="col" className="px-2 py-3">무기</th>
                  <th scope="col" className="px-2 py-3">채용률</th>
                  <th scope="col" className="px-2 py-3">평균 피해</th>
                  <th scope="col" className="px-2 py-3">지속 교전 명중</th>
                  <th scope="col" className="px-2 py-3">1,000 피해당 킬·기절</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-700/80">
                {comparison.map(({ weapon: w, values }) => (
                  <tr key={w.weapon_name}>
                    <th scope="row" className="px-2 py-3 font-bold text-white">{w.weapon_name}<span className="mt-1 block font-normal text-zinc-300">{categoryLabel(w.weapon_category)}</span></th>
                    <td className="px-2 py-3"><MetricChange values={values.pick} delta={values.pickDelta} /><p className="mt-1 text-zinc-300">표본 {w.pre_patch.match_count} → {w.post_patch.match_count}경기</p></td>
                    <td className="px-2 py-3"><MetricChange values={values.damage} delta={values.damageDelta} /></td>
                    <td className="px-2 py-3"><MetricChange values={values.burst} delta={values.burstDelta} />{(!w.pre_patch.burst_available || !w.post_patch.burst_available) && <p className="mt-1 text-zinc-300">연사 표본 {w.pre_patch.burst_sample_count} → {w.post_patch.burst_sample_count}경기</p>}</td>
                    <td className="px-2 py-3"><MetricChange values={values.efficiency} delta={values.efficiencyDelta} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </>}

      {data && <RankerWeaponBurst highlight={activeWeapon?.weapon_name} />}

      {data?.burstCollection && (
        <details className="group border-b border-zinc-700/75">
          <summary className={disclosureClass}>집계 기준과 수집 현황 {statusIcon}</summary>
          <div className="space-y-2 pb-4 text-sm leading-relaxed text-zinc-300">
            <p>지속 교전 명중은 같은 적과 1~3초 이어진 교전에서 맞힌 탄 수입니다. 연사 표본 20경기부터 비교합니다.</p>
            {weapons.length > 0 && <p>{scopeName} 평균 · 지속 교전 명중 {metrics.burst ? <MetricChange values={metrics.burst} /> : "표본 부족"} · 1,000 피해당 킬·기절 <MetricChange values={metrics.efficiency} /></p>}
            <div className="space-y-1">
              <h4 className="font-semibold text-zinc-200">지속 연사 데이터 수집 현황</h4>
              {([["패치 전", data.burstCollection.pre], ["패치 후", data.burstCollection.post]] as const).map(([label, value]) => (
                <p key={label} className="flex flex-wrap justify-between gap-x-3 tabular-nums"><span>{label}</span><span>{value.completed} / {value.total}경기 ({value.total > 0 ? Math.round(value.completed / value.total * 100) : 0}%)</span></p>
              ))}
              <p>경기의 모든 무기에서 연사 지표를 확인한 경우 수집이 완료된 것으로 집계합니다.</p>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}
