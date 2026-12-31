import { comparePoints, type AuditMap, type Measurement } from "@/lib/pubg-analysis/coordinateAudit";

export type RecordRow = Measurement & {
  map: AuditMap; source: string; batch?: number; shot?: number; time?: number; linkable?: boolean;
  hits?: number; objects?: number; dropTime?: number; height: number | null; predicted: number | null;
};

export function auditCsv(rows: RecordRow[]) {
  const header = [
    "맵", "출처", "세션경기번호", "발사순번", "경기시작후발사ms", "출발X_m", "출발Y_m", "목표X_m", "목표Y_m",
    "관측X_m", "관측Y_m", "목표거리_m", "관측거리_m", "목표관측거리_m", "관측빼기목표X_m", "관측빼기목표Y_m",
    "표시핑_m", "수평거리빼기핑_m", "지형높이차_m", "설정상태", "BGMS설정_m", "게임설정_m", "피해연결상태",
    "연결피해수", "동일발사자30초파괴물후보수", "경기시작후선택드롭ms", "출발_m_per_px", "목표_m_per_px", "관측_m_per_px", "지형입체거리_m", "지형입체거리빼기핑_m",
  ];
  const data = rows.map(r => {
    const d = comparePoints(r);
    const spatial = d.planned !== null && r.height !== null ? Math.hypot(d.planned, r.height) : null;
    const status = r.height === null ? "자료 없음" : r.predicted === null ? "범위 밖" : "계산됨";
    return [r.map, r.source, r.batch, r.shot, r.time, r.origin?.x, r.origin?.y, r.target?.x, r.target?.y,
      r.observed?.x, r.observed?.y, d.planned, d.actual, d.miss,
      r.observed && r.target ? r.observed.x - r.target.x : null,
      r.observed && r.target ? r.observed.y - r.target.y : null,
      r.ping, d.pingDelta, r.height, status, r.predicted, r.setting,
      r.linkable === undefined ? "해당 없음" : r.linkable ? "연결 가능" : "연결 불가",
      r.hits, r.objects, r.dropTime, r.origin?.metersPerPixel, r.target?.metersPerPixel, r.observed?.metersPerPixel, spatial,
      spatial !== null && r.ping !== undefined ? spatial - r.ping : null,
    ].join(",");
  });
  return [header.join(","), ...data].join("\r\n");
}
