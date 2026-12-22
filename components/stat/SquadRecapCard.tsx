import type { Ref } from "react";
import type { SquadRecap } from "@/lib/pubg-analysis/squadRecap";

const TONES = { good: "text-amber-200", team: "text-sky-200", roast: "text-orange-300" };

// 이미지로 저장되는 영역이다. 화면 폭과 관계없이 한 장으로 읽히도록 단일 열만 쓴다.
export default function SquadRecapCard({ recap, teamLabel, cardRef }: { recap: SquadRecap; teamLabel: string; cardRef: Ref<HTMLDivElement> }) {
  const { recorded } = recap;
  const wins = recorded && recorded.ranked > 0
    ? `${recorded.ranked < recorded.total ? `순위 확인 ${recorded.ranked}판 중 ` : ""}치킨 ${recorded.wins}번` : null;
  return (
    <div ref={cardRef} className="mx-auto w-full max-w-[420px] rounded-2xl border border-purple-400/30 bg-[#0c0a1f] p-5 text-left break-keep" data-testid="squad-recap-card">
      <div className="flex items-start justify-between gap-3">
        <p className="text-lg font-black text-purple-200">{teamLabel} 결산</p>
        <div className="shrink-0 text-center">
          <p className="text-3xl font-black leading-none text-white">{recap.grade ?? "보류"}</p>
          <p className="mt-1 text-[11px] font-bold text-purple-300">{teamLabel} 등급</p>
        </div>
      </div>
      <p className="mt-2 text-xs font-semibold leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{recap.members.join(" · ")}</p>
      <p className="mt-2 text-xs leading-relaxed text-zinc-300">
        {recorded && <>최근 {recorded.days}일 함께한 {recorded.total}판{wins && ` · ${wins}`}<br /></>}
        상세 분석 {recap.analyzed}판 기준
      </p>
      {recap.rows.length > 0 && (
        <ul className="mt-3 divide-y divide-white/10 border-y border-white/10">
          {recap.rows.map(row => (
            <li key={`${row.title}:${row.name}`} className="py-2.5">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className={`text-xs font-bold ${TONES[row.tone]}`}>{row.title}</span>
                <span className="min-w-0 text-sm font-bold text-zinc-50 [overflow-wrap:anywhere]">{row.name}</span>
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-300 [overflow-wrap:anywhere]">{row.stat}</p>
            </li>
          ))}
        </ul>
      )}
      {recap.quote && <p className="mt-3 text-sm font-bold leading-relaxed text-white [overflow-wrap:anywhere]">“{recap.quote}”</p>}
      <p className="mt-4 text-right text-xs font-black text-purple-300">bgms.kr</p>
    </div>
  );
}
