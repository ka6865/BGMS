"use client";

import React, { useEffect, useState, useMemo } from "react";
import { Layers, TrendingUp, Target, Zap, RefreshCw, ArrowRight } from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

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
  return category === "CROSSBOW" ? "석궁류" : category;
}

export default function WeaponMetaDashboard() {
  const [data, setData] = useState<{ patches?: { version: string; startsAt: string }[]; preStartedAt?: string; preEndedAt?: string; postEndedAt?: string; timingStatus?: string; patchVersion?: string; patchStartedAt?: string; weapons?: WeaponComparisonItem[]; dailyWeaponTrend?: DailyWeaponTrendPoint[]; scopePickShares?: ScopePickShare[]; burstCollection?: { pre: { total: number; completed: number }; post: { total: number; completed: number } } | null; status?: string; message?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterCategory, setFilterCategory] = useState<string>("ALL");
  const [preferredTrendCategory, setSelectedTrendCategory] = useState<string>("LMG");
  const [selectedTrendWeapon, setSelectedTrendWeapon] = useState<string>("ALL");
  const [metaMatchType, setMetaMatchType] = useState<"all" | "official" | "competitive">("all");

  const [selectedPatch, setSelectedPatch] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    fetch(`/api/pubg/meta?matchType=${metaMatchType}${selectedPatch ? `&patch=${encodeURIComponent(selectedPatch)}` : ""}`, { signal: controller.signal })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok || body.success === false) throw new Error(body.message || "메타 집계를 불러오지 못했습니다.");
        return body;
      })
      .then((resData) => {
        if (!controller.signal.aborted) setData(resData);
      })
      .catch((error) => { if (!controller.signal.aborted) { setData(null); setLoadError(error instanceof Error ? error.message : "메타 집계를 불러오지 못했습니다."); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [metaMatchType, selectedPatch, reload]);
  const preAvailable = (data?.burstCollection?.pre.total ?? 0) > 0;
  const postAvailable = (data?.burstCollection?.post.total ?? 0) > 0;
  const hasComparableBaseline = (data?.burstCollection?.pre.total ?? 0) > 0 && (data?.burstCollection?.post.total ?? 0) > 0;


  const weapons = useMemo(() => data?.weapons || [], [data?.weapons]);
  const trendCategories = ["ALL", ...Array.from(new Set(weapons.map((weapon) => weapon.weapon_category)))];
  const selectedTrendCategory = trendCategories.includes(preferredTrendCategory) ? preferredTrendCategory : "ALL";
  const trendWeapons = weapons.filter((weapon) => selectedTrendCategory === "ALL" || weapon.weapon_category === selectedTrendCategory);
  const activeWeapon = trendWeapons.some(weapon => weapon.weapon_name === selectedTrendWeapon) ? selectedTrendWeapon : "";
  const patchDay = data?.patchStartedAt ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(data.patchStartedAt)) : "";
  const dailyWeaponTrend = useMemo(() => (data?.dailyWeaponTrend || [])
    .filter((point) => activeWeapon
      ? point.scope === "weapon" && point.weapon_name === activeWeapon
      : point.scope === "category" && point.weapon_category === (selectedTrendCategory === "ALL" ? "ALL" : selectedTrendCategory))
    .map((point) => ({
    ...point,
    label: point.date.slice(5).replace("-", "/") + (point.date === patchDay && point.period ? ` ${point.period === "pre" ? "전" : "후"}` : ""),
    weapon_pick_share: point.player_match_count > 0 ? Number(((point.weapon_pick_count / point.player_match_count) * 100).toFixed(1)) : 0,
  })), [activeWeapon, selectedTrendCategory, data?.dailyWeaponTrend, patchDay]);

  const selectedScopeWeapons = useMemo(() => weapons.filter((weapon) => (
    activeWeapon ? weapon.weapon_name === activeWeapon : selectedTrendCategory === "ALL" || weapon.weapon_category === selectedTrendCategory
  )), [activeWeapon, selectedTrendCategory, weapons]);

  const metrics = useMemo(() => {
    const selectedScope = activeWeapon ? null : selectedTrendCategory;
    const preScope = selectedScope ? data?.scopePickShares?.find((scope) => scope.weapon_category === selectedScope && scope.period === "pre") : null;
    const postScope = selectedScope ? data?.scopePickShares?.find((scope) => scope.weapon_category === selectedScope && scope.period === "post") : null;
    const preMatchCount = activeWeapon ? selectedScopeWeapons[0]?.pre_patch.match_count || 0 : preScope?.player_match_count ?? data?.burstCollection?.pre.total ?? 0;
    const postMatchCount = activeWeapon ? selectedScopeWeapons[0]?.post_patch.match_count || 0 : postScope?.player_match_count ?? data?.burstCollection?.post.total ?? 0;
    const preShare = activeWeapon ? selectedScopeWeapons[0]?.pre_patch.pick_share || 0 : preMatchCount > 0 ? Number(((preScope?.weapon_pick_count || 0) / preMatchCount * 100).toFixed(1)) : 0;
    const postShare = activeWeapon ? selectedScopeWeapons[0]?.post_patch.pick_share || 0 : postMatchCount > 0 ? Number(((postScope?.weapon_pick_count || 0) / postMatchCount * 100).toFixed(1)) : 0;
    const shareDiffNum = postShare - preShare;
    const shareDiffStr = shareDiffNum >= 0 ? `+${shareDiffNum.toFixed(1)}%` : `${shareDiffNum.toFixed(1)}%`;

    const comparableScopeWeapons = selectedScopeWeapons.filter((w) => w.pre_patch.burst_available && w.post_patch.burst_available);
    const hasBurstComparison = comparableScopeWeapons.length > 0;
    const lmgPreHits = comparableScopeWeapons.length > 0 ? comparableScopeWeapons.reduce((acc, w) => acc + w.pre_patch.sustained_hits, 0) / comparableScopeWeapons.length : 0;
    const lmgPostHits = comparableScopeWeapons.length > 0 ? comparableScopeWeapons.reduce((acc, w) => acc + w.post_patch.sustained_hits, 0) / comparableScopeWeapons.length : 0;
    const hitsDiff = lmgPostHits - lmgPreHits;

    const preEffAvg = selectedScopeWeapons.length > 0 ? (selectedScopeWeapons.reduce((acc, w) => acc + w.pre_patch.kill_efficiency, 0) / selectedScopeWeapons.length).toFixed(1) : "0";
    const postEffAvg = selectedScopeWeapons.length > 0 ? (selectedScopeWeapons.reduce((acc, w) => acc + w.post_patch.kill_efficiency, 0) / selectedScopeWeapons.length).toFixed(1) : "0";

    return {
      lmgPreShare: `${preShare.toFixed(1)}%`,
      lmgPostShare: `${postShare.toFixed(1)}%`,
      lmgShareDiff: shareDiffStr,
      lmgPreHits,
      lmgPostHits,
      lmgHitsDiff: `${hitsDiff >= 0 ? "+" : ""}${hitsDiff.toFixed(2)}발`,
      efficiencyPre: preEffAvg,
      efficiencyPost: postEffAvg,
      hasBurstComparison,
      preMatchCount,
      postMatchCount,
    };
  }, [activeWeapon, data?.scopePickShares, data?.burstCollection, selectedScopeWeapons, selectedTrendCategory]);

  if (loading) {
    return (
      <div className="flex h-48 w-full items-center justify-center rounded-2xl border border-white/10 bg-[#161616]">
        <RefreshCw className="h-6 w-6 animate-spin text-indigo-400" />
      </div>
    );
  }

  if (loadError) return <div role="alert" className="rounded-xl border border-amber-700/40 p-4 text-sm text-amber-100">
    <p>{loadError}</p><button className="mt-3 min-h-11 rounded-lg bg-white/10 px-4" onClick={() => setReload(value => value + 1)}>다시 불러오기</button>
  </div>;

  const categories = ["ALL", "LMG", "AR", "DMR", "SR", "SG", "SMG", "CROSSBOW"];
  const filteredWeapons = filterCategory === "ALL"
    ? weapons
    : weapons.filter((w) => w.weapon_category === filterCategory);

  return (
    <div className="space-y-4 rounded-2xl border border-white/10 bg-[#161616] p-3 text-white shadow-xl sm:space-y-6 sm:p-6">
      {/* 헤더 */}
      <div className="flex min-w-0 items-start justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-400">
            <Layers className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="break-words text-base font-black leading-snug tracking-tight text-white sm:text-lg">PUBG {data?.patchVersion || "-"} 패치 전후 총기 메타 리포트</h2>
            <p className="mt-1 break-words text-[11px] text-zinc-400 sm:text-xs">전적 검색과 벤치마커 분석 경기 기준입니다. 전체 PUBG 유저 통계는 아닙니다.</p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" aria-label="경기 종류 필터">
        {([['all', '전체'], ['official', '일반전'], ['competitive', '경쟁전']] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setMetaMatchType(value)} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-bold ${metaMatchType === value ? "bg-indigo-600 text-white" : "bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-white"}`}>{label}</button>
        ))}
      </div>

      <section className="space-y-3 rounded-xl border border-zinc-700 bg-zinc-900/50 p-4" aria-label="패치별 비교">
        <label className="flex flex-wrap items-center gap-3 text-sm text-zinc-200">패치 선택
          <select aria-label="패치 선택" value={selectedPatch || data?.patchVersion || ""} onChange={event => setSelectedPatch(event.target.value)} className="min-h-11 max-w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-sm">
            {(data?.patches || []).map(patch => <option key={patch.version} value={patch.version}>{patch.version} 패치</option>)}
          </select>
        </label>
        <div className="text-xs leading-6 text-zinc-400">
          <p>패치 전: {formatPatchDate(data?.preStartedAt)} ~ {formatPatchDate(data?.preEndedAt)}</p>
          <p>패치 후: {formatPatchDate(data?.patchStartedAt)}{data?.timingStatus === "scheduled" ? " (점검 종료 예정)" : ""} ~ {data?.postEndedAt ? formatPatchDate(data.postEndedAt) : "이후 수집된 경기"}</p>
          <p>한국 시간 기준 · 수집된 경기로 비교하며, 점검 중 경기는 제외합니다.</p>
        </div>
      </section>

      {data?.message && <p role="status" className="text-sm leading-6 text-zinc-300">{data.message}</p>}

      {dailyWeaponTrend.length > 0 && <section className="weapon-meta-chart rounded-xl border border-white/10 bg-black/20 p-3 sm:p-4" style={{ touchAction: "pan-y" }}>
        <div className="mb-3">
          <h3 className="text-sm font-black text-white">총기별 일별 채용률 추세</h3>
          <p className="mt-1 text-[11px] text-zinc-500">카테고리 전체 또는 선택한 총기의 피해가 기록된 경기 비율입니다. 툴팁에서 일별 표본 수를 확인하세요. 패치 당일은 적용 전·후를 나누어 표시합니다.</p>
          <div className="mt-3 grid max-w-md gap-2 sm:grid-cols-2">
            <select aria-label="추세 카테고리" value={selectedTrendCategory} onChange={(event) => { setSelectedTrendCategory(event.target.value); setSelectedTrendWeapon("ALL"); }} className="min-w-0 rounded-md border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white">
              {trendCategories.map((category) => <option key={category} value={category}>{category === "ALL" ? "카테고리 전체" : categoryLabel(category)}</option>)}
            </select>
            <select aria-label="추세 총기" value={activeWeapon || "ALL"} onChange={(event) => setSelectedTrendWeapon(event.target.value)} className="min-w-0 rounded-md border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white">
              <option value="ALL">총기 전체</option>
              {trendWeapons.map((weapon) => <option key={weapon.weapon_name} value={weapon.weapon_name}>{weapon.weapon_name}</option>)}
            </select>
          </div>
        </div>
        <div className="h-56 w-full" aria-label="총기별 일별 채용률 차트">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={dailyWeaponTrend} margin={{ top: 8, right: 12, left: 8, bottom: 4 }}>
              <CartesianGrid stroke="#ffffff12" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#a1a1aa", fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis domain={[0, 100]} unit="%" tick={{ fill: "#a1a1aa", fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
              <Tooltip
                contentStyle={{ background: "#18181b", border: "1px solid #3f3f46", borderRadius: 8, fontSize: 12 }}
                labelFormatter={(_, payload) => payload?.[0]?.payload?.label || ""}
                formatter={(value, _name, item) => [`${value ?? 0}% · 표본 ${item.payload.player_match_count}경기`, `${activeWeapon || categoryLabel(selectedTrendCategory)} 채용률`]}
              />
              {data?.patchStartedAt && <ReferenceLine x={dailyWeaponTrend.find(point => point.date === patchDay && point.period === "post")?.label || dailyWeaponTrend.find(point => point.date === patchDay)?.label || patchDay.slice(5).replace("-", "/")} stroke="#818cf8" strokeDasharray="4 4" />}
              <Line type="monotone" dataKey="weapon_pick_share" stroke="#34d399" strokeWidth={2} dot={{ r: 3, fill: "#34d399" }} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>}

      {data?.burstCollection && <section className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
        <h3 className="text-sm font-black text-amber-100">지속 연사 데이터 수집 현황</h3>
        <p className="mt-1 text-[11px] text-zinc-400">선택된 자료의 전체 표본 기준입니다. 한 플레이어 경기의 모든 무기에서 연사 지표가 측정된 경우 완료로 집계합니다.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {[{ label: "패치 전", value: data.burstCollection.pre }, { label: "패치 후", value: data.burstCollection.post }].map(({ label, value }) => {
            const rate = value.total > 0 ? Math.round((value.completed / value.total) * 100) : 0;
            return <div key={label} className="rounded-lg bg-black/20 p-3">
              <div className="flex justify-between text-xs"><span className="text-zinc-300">{label}</span><span className="font-bold text-white">{value.completed} / {value.total}경기 ({rate}%)</span></div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-amber-400" style={{ width: `${rate}%` }} /></div>
            </div>;
          })}
        </div>
      </section>}

      {weapons.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-black/20 p-6 text-sm text-zinc-400">
          {data?.message || "집계된 무기 데이터가 아직 없습니다."}
          <p className="mt-2 text-xs text-zinc-500">예시 수치나 추정치는 표시하지 않습니다.</p>
        </div>
      ) : <>
      {/* 요약 카드 */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="flex flex-col justify-between rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-emerald-300">유저 선호도 · {activeWeapon || `${categoryLabel(selectedTrendCategory)} 전체`}</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
              <TrendingUp className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-xs text-zinc-400">{preAvailable ? metrics.lmgPreShare : "자료 없음"}</span>
            <ArrowRight className="h-3 w-3 text-zinc-500" />
            <span className="text-lg font-black text-emerald-400">{postAvailable ? metrics.lmgPostShare : "자료 없음"}</span>
            {hasComparableBaseline && <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
              ({metrics.lmgShareDiff})
            </span>}
          </div>
          <p className="mt-1 text-[10px] text-emerald-200/60">표본: {metrics.preMatchCount}경기 → {metrics.postMatchCount}경기</p>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-amber-500/20 bg-amber-500/10 p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-amber-300">지속 교전 명중 평균</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/20 text-amber-400">
              <Zap className="h-4 w-4" />
            </div>
          </div>
          {metrics.hasBurstComparison ? <div className="mt-3 flex items-baseline gap-2">
            <span className="text-xs text-zinc-400">{metrics.lmgPreHits.toFixed(2)}발</span>
            <ArrowRight className="h-3 w-3 text-zinc-500" />
            <span className="text-lg font-black text-amber-300">{metrics.lmgPostHits.toFixed(2)}발</span>
            {hasComparableBaseline && <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
              ({metrics.lmgHitsDiff})
            </span>}
          </div> : <p className="mt-3 text-sm font-bold text-amber-200">연사 표본 20경기부터 비교 가능</p>}
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-indigo-500/20 bg-indigo-500/10 p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-indigo-300">적 눕히는 결정력 (1k딜당 킬/기절)</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400">
              <Target className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-xs text-zinc-400">{preAvailable ? `${metrics.efficiencyPre}건` : "자료 없음"}</span>
            <ArrowRight className="h-3 w-3 text-zinc-500" />
            <span className="text-lg font-black text-indigo-300">{postAvailable ? `${metrics.efficiencyPost}건` : "자료 없음"}</span>
            {hasComparableBaseline && selectedScopeWeapons.every(w => (w.pre_patch.active_pick_count ?? w.pre_patch.pick_share) > 0 && (w.post_patch.active_pick_count ?? w.post_patch.pick_share) > 0) && <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">
              ({Number(metrics.efficiencyPost) >= Number(metrics.efficiencyPre) ? "상승" : "하락"})
            </span>}
          </div>
        </div>
      </div>

      {/* 필터 탭 */}
      <div className="flex flex-wrap gap-2">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setFilterCategory(cat)}
            className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
              filterCategory === cat ? "bg-indigo-600 text-white" : "bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-white"
            }`}
          >
            {categoryLabel(cat)}
          </button>
        ))}
      </div>

      {/* 1:1 비교 표 */}
      <div className="weapon-meta-scroll overflow-x-auto rounded-xl border border-white/10 bg-black/20" style={{ touchAction: "pan-x pan-y", WebkitOverflowScrolling: "touch" }}>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-white/5 font-black uppercase text-zinc-400">
            <tr>
              <th className="p-3">무기명</th>
              <th className="p-3">카테고리</th>
              <th className="p-3">
                <div>채용 지분율</div>
                <div className="text-[10px] font-normal text-zinc-500">유저 선호도 (전 → 후)</div>
              </th>
              <th className="p-3">
                <div>채용 경기당 평균 딜량</div>
                <div className="text-[10px] font-normal text-zinc-500">무기 피해가 기록된 경기 기준 (전 → 후)</div>
              </th>
              <th className="p-3">
                <div>지속 교전 명중 평균</div>
                <div className="text-[10px] font-normal text-zinc-500">같은 적과 1~3초 이어진 교전에서 맞힌 탄 수</div>
              </th>
              <th className="p-3">
                <div>적 눕히는 결정력</div>
                <div className="text-[10px] font-normal text-zinc-500">1k딜당 킬·기절 발생 건수</div>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {filteredWeapons.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-zinc-500">비교 데이터가 아직 없습니다.</td>
              </tr>
            ) : (
              filteredWeapons.map((w) => {
                const shareDiff = (w.post_patch.pick_share - w.pre_patch.pick_share).toFixed(1);
                const isShareUp = Number(shareDiff) >= 0;

                const hasDamageComparison = hasComparableBaseline && (w.pre_patch.active_pick_count ?? w.pre_patch.pick_share) > 0 && (w.post_patch.active_pick_count ?? w.post_patch.pick_share) > 0;
                const damageDiff = w.post_patch.avg_damage - w.pre_patch.avg_damage;
                const isDmgUp = damageDiff >= 0;

                const hitsDiff = w.post_patch.sustained_hits - w.pre_patch.sustained_hits;
                const isHitsUp = hitsDiff >= 0;

                return (
                  <tr key={w.id || w.weapon_name} className="hover:bg-white/5">
                    <td className="p-3 font-bold text-white">{w.weapon_name}</td>
                    <td className="p-3">
                      <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] font-black text-indigo-300">
                        {categoryLabel(w.weapon_category)}
                      </span>
                    </td>
                    <td className="p-3">
                      <div className="flex items-center gap-1.5">
                        <span className="text-zinc-400">{w.pre_patch.match_count ? `${w.pre_patch.pick_share}%` : "자료 없음"}</span>
                        <ArrowRight className="h-3 w-3 text-zinc-600" />
                        <span className="font-bold text-white">{w.post_patch.match_count ? `${w.post_patch.pick_share}%` : "자료 없음"}</span>
                        {hasComparableBaseline && <span className={`text-[10px] font-bold ${isShareUp ? "text-emerald-400" : "text-rose-400"}`}>
                          ({isShareUp ? "+" : ""}{shareDiff}%)
                        </span>}
                      </div>
                      <div className="mt-1 text-[10px] text-zinc-500">표본: {w.pre_patch.match_count}경기 → {w.post_patch.match_count}경기</div>
                    </td>
                    <td className="p-3">
                      <div className="flex items-center gap-1.5">
                        <span className="text-zinc-400">{(w.pre_patch.active_pick_count ?? w.pre_patch.pick_share) > 0 ? w.pre_patch.avg_damage : "기록 없음"}</span>
                        <ArrowRight className="h-3 w-3 text-zinc-600" />
                        <span className="font-bold text-white">{(w.post_patch.active_pick_count ?? w.post_patch.pick_share) > 0 ? `${w.post_patch.avg_damage} HP` : "기록 없음"}</span>
                        {hasDamageComparison && <span className={`text-[10px] font-bold ${isDmgUp ? "text-emerald-400" : "text-rose-400"}`}>
                          ({isDmgUp ? "+" : ""}{damageDiff})
                        </span>}
                      </div>
                    </td>
                    <td className="p-3">
                      {w.pre_patch.burst_available && w.post_patch.burst_available ? <div className="flex items-center gap-1.5">
                        <span className="text-zinc-400">{w.pre_patch.sustained_hits}발</span>
                        <ArrowRight className="h-3 w-3 text-zinc-600" />
                        <span className="font-bold text-amber-300">{w.post_patch.sustained_hits}발</span>
                        {hasComparableBaseline && <span className={`text-[10px] font-bold ${isHitsUp ? "text-emerald-400" : "text-rose-400"}`}>
                          ({isHitsUp ? "+" : ""}{hitsDiff})
                        </span>}
                      </div> : <span className="text-zinc-500">수집 중 · 연사 표본 {w.pre_patch.burst_sample_count} → {w.post_patch.burst_sample_count}경기</span>}
                    </td>
                    <td className="p-3 font-semibold text-indigo-300">
                      {(w.pre_patch.active_pick_count ?? w.pre_patch.pick_share) > 0 ? `${w.pre_patch.kill_efficiency}건` : "기록 없음"} → {(w.post_patch.active_pick_count ?? w.post_patch.pick_share) > 0 ? `${w.post_patch.kill_efficiency}건` : "기록 없음"}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      </>}
    </div>
  );
}
