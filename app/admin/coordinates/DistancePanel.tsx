import AnchorPanel from "./AnchorPanel";
import { auditMaps, auditMapName, type AuditMatch, type AuditMap, type Snapshot } from "@/lib/pubg-analysis/coordinateAudit";
import type { DistanceSummary } from "@/lib/pubg-analysis/distanceAudit";
import styles from "./audit.module.css";

const number = (n: number) => n.toLocaleString("ko-KR");
const meters = (n?: number) => n == null ? "—" : n < 0.000001 ? "<0.000001" : n.toFixed(n < 0.001 ? 7 : 3);

type Selection = AuditMap | "all" | "live";
export default function DistancePanel({ snapshot, match, source, local, selected, setSelected }: {
  source: string; local: boolean; snapshot: Snapshot; match: AuditMatch | null;
  selected: Selection; setSelected: (value: Selection) => void;
}) {
  const live = selected === "live" && match;
  const data = live ? live.distances : snapshot[selected === "live" ? "all" : selected];
  const title = live ? auditMapName(live.map) + " · 조회 경기" : selected === "all" || selected === "live" ? "전맵" : auditMapName(selected);
  const cols = ["평균", "중앙값", "P95", "최대"];
  const row = (label: string, s: DistanceSummary["after"]) => <tr key={label}>
    <th scope="row">{label}</th>{[s?.mean, s?.median, s?.p95, s?.max].map((v, i) => <td key={i}>{meters(v)}</td>)}
  </tr>;
  return <div className="mt-4 grid gap-4">
    <section className={styles.panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>자동 검증 · 총기 기절 거리</h2>
        <small>{live ? "조회 경기 1경기 · 출처 " + source : local ? "로컬 일괄 검증 · " + snapshot.all.games + "경기" : "저장 표본 · 2026.12.16–29 KST · R2 111경기 + 공식 원본 29경기"}</small>
      </div>
      <div className="my-3 flex flex-wrap gap-2">
        {match && <button aria-pressed={!!live} onClick={() => setSelected("live")}>조회 경기</button>}
        <button aria-pressed={selected === "all"} onClick={() => setSelected("all")}>전맵</button>
        {auditMaps.map(m => <button key={m} aria-pressed={selected === m} onClick={() => setSelected(m)}>{auditMapName(m)}</button>)}
      </div>
      <p>경기 ID나 원본 JSON을 열면 해당 경기의 결과를 자동 계산합니다. 전맵과 전장별 표본에는 합산하지 않습니다.</p>
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-live="polite">
        {[[title, data.games + "경기"], ["기절 표본", number(data.count) + "건"], ["기본 환산 P95", meters(data.before?.p95)], ["왕복 환산 P95", meters(data.after?.p95)]].map(([k,v]) =>
          <div key={k} className="rounded-lg bg-black/20 p-3"><small>{k}</small><div className={styles.metric}>{v}</div></div>)}
      </div>
      {!data.count && <p className={styles.note}>비교할 총기 기절 표본이 없습니다.</p>}
      <p className={styles.note}>단위 m · 기록 거리와 계산 거리의 절대 차이입니다. 지도 위치, 화면 핑, 박격포 탄착 정확도는 별도 검증이 필요합니다.</p>
      <div className={styles.sheet}><table>
        <caption>거리 계산 방식별 절대 차이</caption>
        <thead><tr><th>비교 기준</th>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{row("원본 XY", data.flat)}{row("원본 XYZ", data.raw)}{row("기본 환산 + 높이", data.before)}{row("왕복 환산 + 높이", data.after)}</tbody>
      </table></div>
      <p>기본 환산은 이미지 칸에 리플레이 기본 단위를 적용합니다. 왕복 환산에서는 같은 배율이 상쇄되므로 이 값으로 타일 축척을 입증할 수 없습니다. 두 계산은 같은 높이차를 사용합니다. P95는 표본의 95%가 이 값 이하라는 뜻입니다.</p>
      <p>원본 XY와 왕복 환산 수평 거리의 최대 차이　{meters(data.roundTrip?.max)} m</p>
    </section>
    <AnchorPanel />
    {selected === "all" && <section className={styles.panel}>
      <h2>전장별 비교 · m</h2>
      <div className={styles.sheet}><table>
        <thead><tr>{["전장","경기","기절","기본 P95","왕복 P95","왕복 최대"].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{auditMaps.map(m => {
          const s = snapshot[m];
          return <tr key={m}><th scope="row">{auditMapName(m)}</th><td>{s.games}</td><td>{number(s.count)}</td>
            <td>{meters(s.before?.p95)}</td><td>{meters(s.after?.p95)}</td><td>{meters(s.after?.max)}</td></tr>;
        })}</tbody>
      </table></div>
    </section>}
    <section className={styles.panel}>
      <h2>{title} · 기록 거리 구간별 비교 · m</h2>
      <div className={styles.sheet}><table>
        <thead><tr>{["시작 거리","기절","기본 P95","왕복 P95",...cols.filter(c => c !== "P95").map(c => "왕복 " + c)].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{data.ranges.map((r,i) => <tr key={r.min}><th scope="row">{r.min} 이상 {data.ranges[i+1] ? data.ranges[i+1].min + " 미만" : ""}</th>
          <td>{number(r.count)}</td>{[r.before?.p95,r.after?.p95,r.after?.mean,r.after?.median,r.after?.max].map((v,j) => <td key={j}>{meters(v)}</td>)}</tr>)}</tbody>
      </table></div>
      <p>기절 제외 · 총기 외 또는 유형 누락 {number(data.other)}건 · 본인 피해, 식별자 누락, 경기 시간 밖, 잘못된 거리·좌표 {number(data.invalid)}건</p>
      <p>처치 별도 비교 · 총기 {number(data.killCount)}건 · 원본 XYZ 차이 P95 {meters(data.kill?.p95)} m · 제외 {number(data.excludedKills)}건</p>
      <p>처치 좌표는 기절 당시 위치와 달라질 수 있어 기절 거리 통계에서 제외합니다.</p>
    </section>
  </div>;
}
