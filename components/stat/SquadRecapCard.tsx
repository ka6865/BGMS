import type { Ref } from "react";
import type { SquadRecap } from "@/lib/pubg-analysis/squadRecap";

const THEMES = {
  spicy: { card: "border-red-400/40 bg-[#1b090c]", accent: "text-red-300", hero: "border-red-400/30 bg-red-500/15", bar: "border-red-400",
    tones: { good: "text-amber-200", team: "text-rose-200", roast: "text-red-300" } },
  mild: { card: "border-amber-300/40 bg-[#1e140a]", accent: "text-amber-200", hero: "border-amber-300/30 bg-amber-400/15", bar: "border-amber-300",
    tones: { good: "text-amber-200", team: "text-orange-200", roast: "text-orange-300" } },
};
const TRENDS = { up: { mark: "▲", label: "상승", color: "text-emerald-300" }, down: { mark: "▼", label: "하락", color: "text-sky-300" } };

// 이미지로 저장되는 영역이다. 화면 폭과 관계없이 한 장으로 읽히도록 단일 열만 쓴다.
export default function SquadRecapCard({ recap, teamLabel, cardRef }: { recap: SquadRecap; teamLabel: string; cardRef: Ref<HTMLDivElement> }) {
  const { recorded } = recap;
  const theme = THEMES[recap.style];
  const hero = recap.rows.find(row => row.hero);
  const rows = recap.rows.filter(row => row !== hero);
  const wins = recorded && recorded.ranked > 0
    ? `${recorded.ranked < recorded.total ? `순위 확인 ${recorded.ranked}판 중 ` : ""}치킨 ${recorded.wins}번` : null;
  return (
    <div ref={cardRef} className={`mx-auto w-full max-w-[420px] rounded-2xl border p-5 text-left break-keep ${theme.card}`} data-testid="squad-recap-card">
      <div className="flex items-start justify-between gap-3">
        <p className="text-lg font-black text-white">{teamLabel} 결산</p>
        <div className="shrink-0 text-center">
          <p className="text-3xl font-black leading-none text-white">{recap.grade ?? "보류"}</p>
          <p className={`mt-1 text-[11px] font-bold ${theme.accent}`}>{teamLabel} 등급</p>
        </div>
      </div>
      <p className="mt-2 text-xs font-semibold leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{recap.members.join(" · ")}</p>
      <p className="mt-2 text-xs leading-relaxed text-zinc-300">
        {recorded && <>최근 {recorded.days}일 함께한 {recorded.total}판{wins && ` · ${wins}`}<br /></>}
        상세 분석 {recap.analyzed}판 기준
      </p>
      {recap.quote && (
        <p className={`mt-4 border-l-4 pl-3 text-lg font-black leading-snug text-white [overflow-wrap:anywhere] ${theme.bar}`}>“{recap.quote}”</p>
      )}
      {hero && (
        <div className={`mt-4 rounded-xl border px-4 py-3 ${theme.hero}`}>
          <p className={`text-xs font-bold ${theme.accent}`}>{hero.title}</p>
          <p className="mt-0.5 text-xl font-black leading-tight text-white [overflow-wrap:anywhere]">{hero.name}</p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{hero.stat}</p>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-white/10 border-t border-white/10">
          {rows.map(row => {
            const trend = row.trend && TRENDS[row.trend];
            return (
              <li key={`${row.title}:${row.name}`} className="py-2.5">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className={`text-xs font-bold ${theme.tones[row.tone]}`}>{row.title}</span>
                  <span className="min-w-0 text-sm font-bold text-zinc-50 [overflow-wrap:anywhere]">{row.name}</span>
                  {trend && <span className={`text-xs font-black ${trend.color}`}><span aria-hidden="true">{trend.mark}</span> {trend.label}</span>}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-300 [overflow-wrap:anywhere]">{row.stat}</p>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 flex items-baseline justify-between border-t border-white/10 pt-3">
        <span className={`text-sm font-black tracking-wide ${theme.accent}`}>BGMS</span>
        <span className="text-xs font-bold text-zinc-300">bgms.kr</span>
      </p>
    </div>
  );
}
