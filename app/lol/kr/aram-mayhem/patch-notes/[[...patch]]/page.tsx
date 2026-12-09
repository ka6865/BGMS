import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { requireLolPublicPage } from "@/lib/lol/publicAccess.server";
import { loadPublicMayhemPatchNotes } from "@/lib/lol/augments/patchNotes.server";
import type { MayhemPatchNote } from "@/lib/lol/augments/patchNotes";
import { MAYHEM_PATCH_NOTES_PATH, MAYHEM_PATH, mayhemMetadata, mayhemPatchNotesPath } from "@/lib/lol/mayhemSeo";
import LolMayhemPatchNotes from "@/components/lol/LolMayhemPatchNotes";

type Props = { params: Promise<{ patch?: string[] }> };

// 주소 없음은 최신 패치, 26-23 형식은 해당 패치다. 메타데이터와 본문이 같은 결과를 한 번만 읽는다.
const loadNote = cache(async (segments: string[] | undefined) => {
  const notes = await loadPublicMayhemPatchNotes();
  if (!segments) return notes[0] ? { notes, note: notes[0], latest: true } : null;
  if (segments.length !== 1 || !/^\d{2}-\d{1,2}$/.test(segments[0])) return null;
  const index = notes.findIndex(n => n.displayPatch === segments[0].replace("-", "."));
  return index < 0 ? null : { notes, note: notes[index], latest: index === 0 };
});

const pathOf = (note: MayhemPatchNote, latest: boolean) => latest ? MAYHEM_PATCH_NOTES_PATH : mayhemPatchNotesPath(note.displayPatch);
const names = (entries: { name: string }[]) => entries.slice(0, 4).map(e => e.name).join(", ") + (entries.length > 4 ? " 등" : "");

function summary(note: MayhemPatchNote) {
  return [note.added.length && `신규 ${note.added.length}개(${names(note.added)})`, note.changed.length && `변경 ${note.changed.length}개(${names(note.changed)})`,
    note.removed.length && `삭제 ${note.removed.length}개`].filter(Boolean).join(", ");
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  requireLolPublicPage();
  const found = await loadNote((await params).patch);
  if (!found) return { title: { absolute: "증바람 패치노트 - BGMS LoL" }, robots: { index: false, follow: false } };
  const { note, latest } = found;
  return mayhemMetadata(`증바람 ${note.displayPatch} 패치노트 - 증강 상향·하향 정리 | BGMS LoL`,
    `LoL 무작위 총력전: 아수라장(증바람) ${note.displayPatch} 패치 증강 변경 사항입니다. ${summary(note)}. 바뀐 수치를 패치 전후로 비교해 보여 줍니다.`,
    pathOf(note, latest));
}

export default async function LolMayhemPatchNotesPage({ params }: Props) {
  requireLolPublicPage();
  const segments = (await params).patch;
  const found = await loadNote(segments);
  if (!found) notFound();
  const { notes, note, latest } = found;
  // 최신 패치의 패치별 주소는 목록 주소와 내용이 같아 하나로 모은다.
  if (segments && latest) permanentRedirect(MAYHEM_PATCH_NOTES_PATH);
  const jsonLd = {
    "@context": "https://schema.org", "@type": "Article", headline: `증바람 ${note.displayPatch} 패치노트`, description: summary(note),
    url: pathOf(note, latest), inLanguage: "ko-KR", ...(note.publishedAt ? { datePublished: note.publishedAt } : {}),
    author: { "@type": "Organization", name: "BGMS" }, publisher: { "@type": "Organization", name: "BGMS" },
  };
  return <main className="mx-auto w-full max-w-5xl px-4 py-6 text-zinc-100 sm:px-6">
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
    <nav aria-label="이동 경로" className="text-sm text-zinc-400">
      <Link href={MAYHEM_PATH} className="hover:text-amber-300">증바람 증강</Link> · 패치노트
    </nav>
    <h1 className="mt-2 text-xl font-bold">증바람 {note.displayPatch} 패치노트</h1>
    <p className="mt-1 text-sm text-zinc-400">무작위 총력전: 아수라장 {note.displayPatch} 패치에서 추가·변경·삭제된 증강을 정리했습니다.</p>
    <LolMayhemPatchNotes notes={notes} note={note} />
  </main>;
}
