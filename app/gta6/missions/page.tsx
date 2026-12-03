import type { Metadata } from "next";
import GtaChecklist, { type ChecklistGroup } from "@/components/gta6/GtaChecklist";
import GtaReferencePage from "@/components/gta6/GtaReferencePage";
import { GTA6_OG_IMAGE, missionAnchor } from "@/lib/gta6/guides";
import data from "@/lib/gta6/data/missions.json";

const description = `GTA6 메인 스토리 미션 ${data.items.length}개를 챕터 순서대로 정리했습니다. 깬 미션을 체크해 진행도를 확인하세요.`;
export const metadata: Metadata = {
  title: { absolute: "GTA6 미션 목록 · 스토리 순서와 체크리스트 | BGMS" },
  description,
  alternates: { canonical: "/gta6/missions" },
  openGraph: { title: "GTA6 미션 목록 | BGMS", description, url: "/gta6/missions", type: "website", images: [GTA6_OG_IMAGE] },
};

const characterLabel: Record<string, string> = { Jason: "제이슨", Lucia: "루시아", Both: "제이슨·루시아" };

export default function Gta6MissionsPage() {
  const groups: ChecklistGroup[] = [];
  // 자료 순서가 바뀌어도 체크 기록이 어긋나지 않게 미션 이름을 ID로 쓴다.
  for (const mission of data.items) {
    const item = { id: mission.name, anchor: missionAnchor(mission.name), title: `${mission.order}. ${mission.name}`, badge: mission.character ? characterLabel[mission.character] : undefined };
    if (groups.at(-1)?.title === mission.chapter) groups.at(-1)!.items.push(item);
    else groups.push({ title: mission.chapter, items: [item] });
  }
  return <GtaReferencePage title="GTA6 미션 목록" sources={data.sources} checkedAt={data.checkedAt}
    intro={<p>메인 스토리 미션 {data.items.length}개를 챕터 순서대로 모았습니다. 짧은 스토리 과제도 포함해 자료마다 개수(91~120개)와 일부 순서가 다릅니다. 체크한 내용은 이 브라우저에만 저장됩니다.</p>}>
    <GtaChecklist list="missions" groups={groups} unit="개" />
  </GtaReferencePage>;
}
