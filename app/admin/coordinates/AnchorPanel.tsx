import { useState } from "react";
import { checkAnchors } from "@/lib/pubg-analysis/mapAnchors";
import { auditMapName } from "@/lib/pubg-analysis/coordinateAudit";
import styles from "./audit.module.css";

const meters = (n?: number) => n == null ? "—" : n.toFixed(2);
export default function AnchorPanel() {
  const [report, setReport] = useState<ReturnType<typeof checkAnchors>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function read(file: File) {
    setBusy(true);
    setReport(undefined);
    setError("");
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("5MB 이하 파일을 선택하세요.");
      setReport(checkAnchors(JSON.parse(await file.text())));
    } catch (err) {
      setError(err instanceof Error && !(err instanceof SyntaxError) ? err.message : "기준점 파일을 읽지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  return <section className={styles.panel}>
    <h2>독립 기준점 검증 · {report ? auditMapName(report.map) : "미검증"}</h2>
    <p>한 전장의 실제 월드 m와 타일에서 별도로 읽은 좌표를 대조합니다. 위 경기 표본과 독립적으로 계산하며 지도에 자동 적용하지 않습니다.</p>
    <label className="mt-2 inline-flex min-h-11 cursor-pointer items-center rounded-lg border border-zinc-700 px-3 focus-within:ring-2">
      {busy ? "검증 중…" : "기준점 JSON 열기"}
      <input type="file" accept="application/json" className="sr-only" disabled={busy} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) void read(file);
      }}/>
    </label>
    <details className="mt-3"><summary>입력 형식 및 판정 기준</summary>
      <p>양쪽 모두 북서 원점, X는 동쪽, Y는 남쪽입니다. tileX와 tileY는 8192칸 기준이며 Leaflet의 lat는 8192에서 빼세요. 아래는 형식 예시입니다.</p>
      <code className="block break-all text-xs">{JSON.stringify({ map:"Miramar", gameVersion:"예시", tileVersion:"예시", points:[
        { id:"A1", role:"fit", x:100, y:150, tileX:101, tileY:152, evidence:"장면 식별자", uncertaintyM:2 },
      ] })}</code>
      <p>가운데 30% 사각형과 네 모서리 35% 사각형마다 fit(보정용)과 check(검증용)를 각각 2개 이상 준비합니다. 같은 물체를 중복 입력하거나 계산한 타일 위치를 근거로 사용하지 마세요.</p>
      <p>검증점 P95 개선이 최대 판독 오차를 넘고 중앙값이 악화되지 않으며 모든 점의 악화가 개별 판독 오차 이내여야 후보 검토를 권합니다.</p>
    </details>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {report && <>
      <p>게임 {report.gameVersion} · 타일 {report.tileVersion} · 검증점 {report.results.length}개</p>
      <p>보정 / 검증　{report.coverage.map(r => r.name + " " + r.fit + "/" + r.check).join("　")}</p>
      {!report.tileMatches && <p role="alert" className={styles.error}>현재 타일 {report.currentTile}과 버전이 다릅니다. 아래 수치는 입력한 타일의 참고값이며 현행 보정 근거로 쓰지 마세요.</p>}
      <p className={styles.note}>{!report.tileMatches ? "현행 타일 미검증" : !report.complete ? "구역별 기준점 부족" : !report.candidate ? "축 방향 확인 필요" : report.improves ? "후보 검토 가능" : "현재 계수 유지"}</p>
      {report.candidate && <p>후보 {report.candidate.scale.toFixed(7)} m/칸 · X 이동 {meters(report.candidate.ox)}m · Y 이동 {meters(report.candidate.oy)}m</p>}
      {[report.current,report.next].map((s,i) => s && <p key={i}>{i ? "후보" : "현재"} · 중앙값 {meters(s.median)}m · P95 {meters(s.p95)}m · 최대 {meters(s.max)}m</p>)}
      <div className={styles.sheet}><table>
        <caption>타일 환산값 − 월드 좌표 · m</caption>
        <thead><tr>{["검증점","구역","판독 오차","현재 ΔX","현재 ΔY","현재 거리","후보 ΔX","후보 ΔY","후보 거리"].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{report.results.map(p => <tr key={p.id}><th scope="row">{p.id}</th><td>{p.region}</td>
          {[p.uncertaintyM,p.current.dx,p.current.dy,p.current.error,p.next?.dx,p.next?.dy,p.next?.error].map((v,i) => <td key={i}>{meters(v)}</td>)}</tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
