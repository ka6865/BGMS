import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  trailingSlash: false,
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    ...(process.env.BGMS_TAILSCALE_DEV_HOST ? [process.env.BGMS_TAILSCALE_DEV_HOST] : []),
  ],
  images: {
    // 원본 캐시가 1시간인 도감 이미지를 계속 다시 변환하지 않도록 7일간 보관한다.
    minimumCacheTTL: 604800,
    /*
      허용 호스트를 와일드카드로 열어두면 제3자가 임의 외부 이미지를
      우리 이미지 최적화 쿼터로 변환할 수 있다. 실제 사용 호스트만 허용한다.
    */
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'kolwueoejdasoqyopkao.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
      {
        protocol: 'https',
        hostname: 'wstatic-prod-boc.krafton.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.daumcdn.net',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'wstatic-prod.pubg.com',
        pathname: '/web/live/static/game-info/**',
      },
    ],
  },
  async headers() {
    return [{ source: '/lol/augment-art/:path*', headers: [
      { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ] }, { source: '/gta6/tiles/:path*', headers: [
      // 타일 경로에 지도 버전이 들어 있어 내용이 바뀌지 않는다.
      { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ] }, { source: '/api/rankings', headers: [
      { key: 'X-Robots-Tag', value: 'noindex' },
    ] }];
  },
  async rewrites() {
    // 우리들의 조각 앱 소개. BGMS 화면 틀과 광고가 붙지 않도록 정적 파일로 둔다.
    return [{ source: '/woori', destination: '/woori/index.html' }];
  },
  async redirects() {
    return [
      // 총기 메타 시험 페이지는 무기도감 안의 대시보드로 통합했다.
      { source: '/meta', destination: '/weapons', permanent: true },
    ];
  },
};

export default nextConfig;
