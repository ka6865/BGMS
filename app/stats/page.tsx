import { Metadata } from 'next';
import { getTabSeo } from '@/lib/seo-config';
import StatSearch from '@/components/stat/StatSearch';

export function generateMetadata(): Metadata {
  const seo = getTabSeo("Stats");
  const title = "배그 전적 검색 – 스팀·카카오 | BGMS";
  const description = "스팀·카카오 배틀그라운드 닉네임으로 시즌 전적, 평균 딜량, 최근 경기 기록을 확인하세요. AI 경기 코칭과 스쿼드 분석도 볼 수 있습니다.";

  return {
    ...seo,
    title: { absolute: title },
    description,
    openGraph: { ...seo.openGraph, title, description },
    twitter: { card: "summary_large_image", title, description, images: ["/logo.png"] },
  };
}

export default function StatsPage() {
  return <StatSearch />;
}
