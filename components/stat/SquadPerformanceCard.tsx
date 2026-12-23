import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { SQUAD_AI_MIN_MATCH_COUNT } from "@/lib/pubg-analysis/squadAiContract";
import { SQUAD_GRADE_CUTS, SQUAD_PROVISIONAL_MAX_MATCHES, type SquadGrade, type SquadPerformance } from "@/lib/pubg-analysis/squadScore";

export interface SquadResponseStats {
  avgTradeLatency: number | null;
  totalSmokeRescues: number | null;
  totalRevives: number | null;
  totalTeammateKnocks?: number | null;
  totalTradeKills?: number | null;
  // [계산 8] 새 방식으로 분석한 경기가 하나도 없으면 null이다.
  knockResponse?: { matchCount: number; assessable: number; responded: number; revives: number; trades: number; both: number; impossible: number } | null;
}

const GRADE_COLORS: Record<SquadGrade, { text: string; panel: string }> = {
  S: { text: "text-amber-300", panel: "border-amber-400/40 bg-amber-400/10" },
  A: { text: "text-violet-300", panel: "border-violet-400/40 bg-violet-400/10" },
  B: { text: "text-emerald-300", panel: "border-emerald-400/40 bg-emerald-400/10" },
  C: { text: "text-sky-300", panel: "border-sky-400/40 bg-sky-400/10" },
  D: { text: "text-zinc-200", panel: "border-zinc-500/50 bg-zinc-500/10" },
};

/** 점수 대신 결과를 말로 풀어 등급의 이유를 한 줄로 보여준다. */
function reasonOf({ enemyDowns, teamDowns, avgPlaceRatio }: SquadPerformance): string {
  const share = enemyDowns + teamDowns > 0 ? enemyDowns / (enemyDowns + teamDowns) : 0.5;
  const fight = share >= 0.65 ? 2 : share >= 0.55 ? 1 : share > 0.45 ? 0 : -1;
  const place = avgPlaceRatio <= 0.3 ? 1 : avgPlaceRatio <= 0.5 ? 0 : -1;
  const fightText = { 2: "적을 눕힌 횟수가 누운 횟수보다 훨씬 많", 1: "적을 눕힌 횟수가 누운 횟수보다 많", 0: "눕힌 횟수와 누운 횟수가 비슷하", [-1]: "누운 횟수가 적을 눕힌 횟수보다 많" }[fight]!;
  const placeText = { 1: "평균 순위도 상위권이에요", 0: "평균 순위는 중간보다 위예요", [-1]: "평균 순위는 중간보다 아래예요" }[place]!;
  const opposed = (fight > 0 && place < 0) || (fight < 0 && place >= 0);
  return `${fightText}${opposed ? "지만" : "고"}, ${opposed ? placeText.replace("순위도", "순위는") : placeText}.`;
}

function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-3 border-t border-zinc-800 px-5 py-5">
      <h5 className="flex flex-wrap items-baseline gap-x-2 text-sm font-bold text-zinc-100">
        {title}
        {note && <span className="text-xs font-medium text-zinc-400">{note}</span>}
      </h5>
      {children}
    </div>
  );
}

function Figure({ value, unit, label, tone = "text-zinc-50" }: { value: string | number; unit: string; label: string; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className={`mt-0.5 text-2xl font-black leading-none tabular-nums ${tone}`}>{value}<span className="ml-0.5 text-sm font-bold">{unit}</span></dd>
    </div>
  );
}

function FirstDownRow({ label, total, ahead }: { label: string; total: number; ahead: number }) {
  return total > 0 ? <li className="flex justify-between gap-3"><span>{label} {total}번</span><span className="shrink-0 font-bold text-zinc-100">{ahead}번 우세</span></li> : null;
}

export default function SquadPerformanceCard({ performance, stats, matchCount, teamLabel }: {
  performance: SquadPerformance | null;
  stats: SquadResponseStats;
  matchCount: number;
  teamLabel: string;
}) {
  const color = performance && GRADE_COLORS[performance.grade];
  const next = performance && [...SQUAD_GRADE_CUTS].reverse().find(([, cut]) => cut > performance.score);
  const downs = performance ? performance.enemyDowns + performance.teamDowns : 0;
  const response = stats.knockResponse?.assessable ? stats.knockResponse : null;
  const first = performance?.firstDowns;
  const extras = [
    response && response.both > 0 && `한 번의 기절에서 살리고 적도 잡음 ${response.both}번`,
    typeof stats.avgTradeLatency === "number" && (stats.totalTradeKills ?? 0) > 0 && `되갚는 데 평균 ${(stats.avgTradeLatency / 1000).toFixed(1)}초`,
    (stats.totalSmokeRescues ?? 0) > 0 && `연막을 던진 뒤 살림 ${stats.totalSmokeRescues}번`,
  ].filter(Boolean);

  return (
    <section aria-label={`최근 ${teamLabel} 팀 성적`} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40 break-keep">
      <div className="flex items-center gap-4 p-5 sm:gap-6">
        <div className={`flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border sm:h-24 sm:w-24 ${color?.panel ?? "border-zinc-700 bg-zinc-950"}`}>
          <span className={performance ? `text-5xl font-black leading-none sm:text-6xl ${color!.text}` : "text-sm font-bold text-zinc-300"}>
            {performance ? performance.grade : "보류"}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="flex flex-wrap items-center gap-2 text-lg font-bold text-zinc-50">
            최근 팀 성적
            {performance?.provisional && <span className="rounded-md bg-amber-400/15 px-2 py-0.5 text-xs font-bold text-amber-200">임시</span>}
          </h4>
          {performance ? <>
            <p className="mt-1 text-sm leading-6 text-zinc-200">{reasonOf(performance)}</p>
            <p className="mt-1 text-xs leading-5 text-zinc-400">
              함께한 {performance.matchCount}경기 기준 · {performance.score}점{next && ` · ${next[0]}까지 ${next[1] - performance.score}점`}
            </p>
            {performance.provisional && <p className="text-xs leading-5 text-amber-200/90">경기가 적어서 몇 판만 더 해도 등급이 바뀔 수 있어요.</p>}
          </> : <>
            <p className="mt-1 text-sm font-semibold text-zinc-200">등급 보류</p>
            <p className="mt-1 text-xs leading-5 text-zinc-400">교전과 순위 기록이 모두 있는 경기가 {SQUAD_AI_MIN_MATCH_COUNT}판 쌓이면 등급이 나와요.</p>
          </>}
        </div>
      </div>

      {performance && (
        <div className="grid md:grid-cols-2 md:divide-x md:divide-zinc-800">
          <Block title="교전 손익" note="등급의 절반">
            <dl className="flex items-end justify-between gap-4">
              <Figure label="눕힌 적" value={performance.enemyDowns} unit="번" tone="text-emerald-300" />
              <div className="text-right"><Figure label="누운 아군" value={performance.teamDowns} unit="번" tone="text-rose-300" /></div>
            </dl>
            <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-zinc-800">
              {downs > 0 && <>
                <div className="bg-emerald-400" style={{ width: `${(performance.enemyDowns / downs) * 100}%` }} />
                <div className="flex-1 bg-rose-400" />
              </>}
            </div>
            {first && first.us + first.them > 0 && (
              <ul className="space-y-1 text-xs leading-5 text-zinc-300">
                <FirstDownRow label="먼저 눕힌 교전" total={first.them} ahead={first.themAhead} />
                <FirstDownRow label="먼저 누운 교전" total={first.us} ahead={first.usAhead} />
                {first.matchCount < performance.matchCount && <li className="text-zinc-400">누가 먼저 누웠는지는 최근 {first.matchCount}경기만 기록됐어요.</li>}
              </ul>
            )}
          </Block>
          <Block title="순위" note="등급의 절반">
            <dl className="flex items-end justify-between gap-4">
              <Figure label="평균 순위" value={performance.avgPlace} unit="위" />
              <div className="text-right"><Figure label="우승" value={performance.wins} unit="번" tone={performance.wins ? "text-amber-300" : undefined} /></div>
            </dl>
            <div aria-hidden className="h-2 overflow-hidden rounded-full bg-zinc-800">
              <div className="h-full rounded-full bg-violet-400" style={{ width: `${Math.max(2, (1 - performance.avgPlaceRatio) * 100)}%` }} />
            </div>
            <p className="text-xs leading-5 text-zinc-300">참가 팀 수로 보면 평균 상위 {Math.max(1, Math.round(performance.avgPlaceRatio * 100))}%예요.</p>
          </Block>
        </div>
      )}

      <Block title="기절 후 대응" note="등급에는 안 들어가요">
        {response ? <>
          <p className="text-sm leading-6 text-zinc-200">
            손쓸 수 있었던 아군 기절 <b className="text-zinc-50">{response.assessable}번</b> 중 <b className="text-emerald-300">{response.responded}번</b> 대응했어요.
          </p>
          <dl className="grid grid-cols-2 gap-4 sm:max-w-md">
            <Figure label="아군을 살림" value={response.revives} unit="번" />
            <Figure label="눕힌 적을 잡음" value={response.trades} unit="번" />
          </dl>
        </> : (
          <p className="text-sm leading-6 text-zinc-200">
            {typeof stats.totalTeammateKnocks === "number"
              ? `아군 기절 ${stats.totalTeammateKnocks}번 중 ${stats.totalRevives ?? 0}번 살렸고, 눕힌 적은 30초 안에 ${stats.totalTradeKills ?? 0}번 잡았어요.`
              : "팀 기절 기록이 없어요."}
          </p>
        )}
        {extras.length > 0 && <p className="text-xs leading-5 text-zinc-300">{extras.join(" · ")}</p>}
        <p className="text-xs leading-5 text-zinc-400">
          살리는 것과 눕힌 적을 잡는 것을 똑같이 좋은 대응으로 봐요.
          {response && response.impossible > 0 && ` 살리러 갈 시간이 없던 ${response.impossible}번은 뺐어요.`}
          {response && response.matchCount < matchCount && ` 이 기록은 새 방식으로 분석한 ${response.matchCount}경기 기준이에요.`}
          {!response && " 손쓸 수 있었던 기절만 따로 센 기록은 앞으로 분석하는 경기부터 쌓여요."}
        </p>
      </Block>

      <details className="group border-t border-zinc-800">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-5 py-3 text-xs font-bold text-zinc-300 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-400 [&::-webkit-details-marker]:hidden">
          등급은 이렇게 계산해요
          <ChevronDown aria-hidden className="h-4 w-4 group-open:rotate-180" />
        </summary>
        <ul className="list-disc space-y-1.5 px-5 pb-5 pl-9 text-xs leading-5 text-zinc-300">
          <li>교전 손익과 순위를 반반씩 봐요. 봇만 있던 교전은 빼요.</li>
          <li>실력 측정이 아니라 최근에 함께한 경기 결과의 요약이에요. 상대가 얼마나 강했는지는 반영하지 못해요.</li>
          <li>{SQUAD_GRADE_CUTS.map(([grade, cut]) => (cut ? `${grade} ${cut}점` : `그 아래는 ${grade}`)).join(", ")}예요. 다른 팀과 겨루는 순위가 아니라 정해진 기준이에요.</li>
          <li>경기가 적으면 점수를 보통 쪽으로 당기고, {SQUAD_PROVISIONAL_MAX_MATCHES}경기까지는 임시로 표시해요.</li>
        </ul>
      </details>
    </section>
  );
}
