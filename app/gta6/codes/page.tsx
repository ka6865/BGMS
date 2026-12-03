import type { Metadata } from "next";
import Link from "next/link";
import GtaReferencePage from "@/components/gta6/GtaReferencePage";
import { GTA6_OG_IMAGE, missionAnchor } from "@/lib/gta6/guides";
import data from "@/lib/gta6/data/codes.json";

const description = "GTA6 금고·문 비밀번호를 미션 중 코드와 자유 이동 중 코드로 나눠 정리했습니다. 코드 단서를 찾는 위치도 함께 적었습니다.";
export const metadata: Metadata = {
  title: { absolute: "GTA6 금고 코드 · 문 비밀번호 모음 | BGMS" },
  description,
  alternates: { canonical: "/gta6/codes" },
  openGraph: { title: "GTA6 금고 코드 모음 | BGMS", description, url: "/gta6/codes", type: "website", images: [GTA6_OG_IMAGE] },
};

export default function Gta6CodesPage() {
  const sources = [...new Set([...data.items.flatMap(item => item.sources), data.randomCodeSource])];
  const linkClass = "inline-flex min-h-11 items-center font-semibold text-amber-300 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-amber-300";
  const sections = [
    { title: "미션 중 고정 코드", items: data.items.filter(item => item.mission) },
    { title: "자유 이동 중 제보된 금고", items: data.items.filter(item => !item.mission) },
  ];
  return <GtaReferencePage title="GTA6 금고 코드 모음" sources={sources} checkedAt={data.checkedAt}
    intro={<>
      <p>금고·문 코드 {data.items.length}개입니다. 독립적인 자료 두 곳 이상에서 같은 장소와 코드가 나온 경우 <strong className="font-semibold text-zinc-200">교차 확인</strong>으로 표시합니다.</p>
      <p className="mt-2">자유 이동 중 일부 상점·은행 금고는 강도 시도마다 비밀번호가 바뀝니다. 해당 장소에서 단서를 확인하세요.</p>
    </>}>
    {sections.map(section => section.items.length > 0 && <section key={section.title} aria-label={section.title} className="mt-6">
      <h2 className="mb-2 text-sm font-bold text-zinc-200">{section.title}</h2>
      <ul className="divide-y divide-white/5 border-y border-white/10">
        {section.items.map(item => <li key={`${item.code}-${item.nameEn}`} className="flex gap-4 px-1 py-3">
          <span className="w-16 shrink-0 font-mono text-lg font-bold tabular-nums text-amber-300">{item.code}</span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-zinc-100">{item.name}
              <span className={`rounded px-1.5 text-[11px] font-semibold ${item.confirmed ? "bg-emerald-300/15 text-emerald-200" : "bg-zinc-800 text-zinc-400"}`}>{item.confirmed ? "교차 확인" : "확인 필요"}</span>
            </span>
            <span className="mt-0.5 block text-xs text-zinc-500">{item.nameEn} · {item.location}</span>
            <span className="mt-1 block text-xs leading-relaxed text-zinc-400">{item.howToFind}</span>
            {(item.mission || item.landmarkId) && <span className="flex flex-wrap gap-x-3 text-xs">
              {item.mission && <Link href={`/gta6/missions#${missionAnchor(item.mission)}`} className={linkClass}>{item.mission} 미션</Link>}
              {item.landmarkId && <Link href={`/gta6#${item.landmarkId}`} className={linkClass}>지도에서 보기</Link>}
            </span>}
          </span>
        </li>)}
      </ul>
    </section>)}
  </GtaReferencePage>;
}
