import type { Metadata } from "next";
import GtaChecklist from "@/components/gta6/GtaChecklist";
import GtaReferencePage from "@/components/gta6/GtaReferencePage";
import { GTA6_OG_IMAGE } from "@/lib/gta6/guides";
import data from "@/lib/gta6/data/trophies.json";

const description = `GTA6 트로피·도전 과제 ${data.items.length}개의 획득 조건을 한국어로 정리했습니다. 얻은 트로피를 체크해 100% 진행도를 확인하세요.`;
export const metadata: Metadata = {
  title: { absolute: "GTA6 트로피 목록 · 도전 과제 조건 체크리스트 | BGMS" },
  description,
  alternates: { canonical: "/gta6/trophies" },
  openGraph: { title: "GTA6 트로피 목록 | BGMS", description, url: "/gta6/trophies", type: "website", images: [GTA6_OG_IMAGE] },
};

const grades = [["platinum", "플래티넘"], ["gold", "골드"], ["silver", "실버"], ["bronze", "브론즈"]] as const;

export default function Gta6TrophiesPage() {
  const groups = grades.map(([grade, label]) => ({
    title: `${label} (${data.items.filter(item => item.grade === grade).length})`,
    items: data.items.filter(item => item.grade === grade)
      .map(item => ({ id: item.name, title: item.nameKo, subtitle: item.name, detail: item.description })),
  })).filter(group => group.items.length);
  return <GtaReferencePage title="GTA6 트로피 목록" sources={data.sources} checkedAt={data.checkedAt}
    intro={<p>트로피 {data.items.length}개(Xbox 도전 과제와 같음)의 조건입니다. 한국어 이름은 BGMS 번역이라 게임 속 표기와 다를 수 있습니다. 치트를 쓰면 그 세션에서는 트로피를 얻을 수 없습니다.</p>}>
    <GtaChecklist list="trophies" groups={groups} unit="개" />
  </GtaReferencePage>;
}
