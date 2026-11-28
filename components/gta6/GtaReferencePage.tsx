import Link from "next/link";

const textLink = "font-medium text-amber-300 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300";

// 코드·미션·트로피처럼 외부 공략 자료를 모아 보여 주는 페이지의 공통 틀. 출처와 확인 날짜를 항상 함께 보여 준다.
export default function GtaReferencePage({ title, intro, sources, checkedAt, children }: {
  title: string; intro: React.ReactNode; sources: readonly string[]; checkedAt: string; children: React.ReactNode;
}) {
  return <div className="min-h-0 flex-1 overflow-y-auto">
    <article className="mx-auto w-full max-w-3xl px-4 py-6">
      <h1 className="text-xl font-black tracking-tight">{title}</h1>
      <div className="mt-1 text-sm leading-relaxed text-zinc-400">{intro}</div>
      {children}
      <footer className="mt-8 space-y-2 border-t border-white/10 pt-4 text-xs leading-relaxed text-zinc-500">
        <p>출시 후 공개된 공략 자료를 {checkedAt} 기준으로 교차 확인해 정리했습니다. 패치로 바뀌었거나 틀린 내용은 <Link href="/gta6/guides" className={textLink}>공략 게시판</Link>에 알려 주세요.</p>
        <p>참고 자료: {sources.map((url, index) => <span key={url}>{index > 0 && " · "}<a href={url} target="_blank" rel="noreferrer" className={textLink}>{new URL(url).hostname.replace(/^www\./, "")}</a></span>)}</p>
        <p>Rockstar Games 및 Take-Two Interactive와 관련 없는 팬 서비스입니다.</p>
      </footer>
    </article>
  </div>;
}
