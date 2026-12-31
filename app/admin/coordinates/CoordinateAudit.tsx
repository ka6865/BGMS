"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { elevationAt, useTerrain } from "@/hooks/useTerrain";
import { solveMortar } from "@/lib/mortar";
import {
  auditDistanceFiles, type Snapshot, auditMapName, auditMaps, comparePoints, imageMeters, replacePoint, project, readCoordinateAudit,
  separation, validPoint, worldMeters, type AuditMap, type AuditMatch, type Evidence, type Measurement, type Point,
} from "@/lib/pubg-analysis/coordinateAudit";
import { auditCsv, type RecordRow } from "./report";
import DistancePanel from "./DistancePanel";
import styles from "./audit.module.css";

const AuditTileMap = dynamic(() => import("./AuditMap"), { ssr: false, loading: () => <p>지도 준비 중…</p> });
const positions = { origin: "출발", target: "목표", observed: "관측" };
type Mode = keyof typeof positions;
const colors = { origin: "#38bdf8", target: "#fbbf24", observed: "#2dd4bf" };
const format = (n?: number | null) => n == null ? "—" : n.toFixed(2) + " m";
const clock = (ms: number) => Math.floor(ms / 60000) + ":" + (Math.floor(ms / 1000) % 60).toString().padStart(2, "0");
function download(rows: RecordRow[]) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", auditCsv(rows)], { type: "text/csv;charset=utf-8" }));
  link.download = "bgms-coordinate-audit.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function CoordinateAudit({ snapshot }: { snapshot: Snapshot }) {
  const [selected, setSelected] = useState<AuditMap | "all" | "live">("all");
  const [group, setGroup] = useState<Awaited<ReturnType<typeof auditDistanceFiles>> | null>(null);
  const [auto, setAuto] = useState(false);
  const [map, setMap] = useState<AuditMap>("Erangel");
  const [match, setMatch] = useState<AuditMatch | null>(null);
  const [batch, setBatch] = useState(0);
  const [source, setSource] = useState("수동");
  const [index, setIndex] = useState(0);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [entry, setEntry] = useState<Measurement>({});
  const [mode, setMode] = useState<Mode>("origin");
  const [focus, setFocus] = useState<Point | null>(null);
  const [drop, setDrop] = useState<Evidence | null>(null);
  const pendingImage = useRef<HTMLImageElement | null>(null);
  const [image, setImage] = useState("");
  const [opacity, setOpacity] = useState(0.5);
  const [showObjects, setShowObjects] = useState(true);
  const terrain = useTerrain(map);
  const shot = match?.shots[index];
  const objects = shot?.candidates ?? [];
  const evidence = [...(shot?.hits ?? []), ...(showObjects ? objects : [])];
  const d = comparePoints(entry);
  const side = worldMeters(map);
  const terrainAt = (p?: Point) => p ? elevationAt(terrain, map, ...project(p, imageMeters(map))) : null;
  const h1 = terrainAt(entry.origin), h2 = terrainAt(entry.target);
  const height = h1 === null || h2 === null ? null : h2 - h1;
  const spatial = d.planned !== null && height !== null ? Math.hypot(d.planned, height) : null;
  const predicted = d.planned !== null && height !== null ? solveMortar(d.planned, height).setting : null;

  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);

  function clearPendingImage() {
    const pending = pendingImage.current;
    if (!pending) return;
    pending.onload = pending.onerror = null;
    URL.revokeObjectURL(pending.src);
    pendingImage.current = null;
  }
  useEffect(() => clearPendingImage, []);

  function selectShot(data: AuditMatch | null, i: number) {
    const origin = data?.shots[i]?.origin;
    setIndex(i);
    setEntry({ origin });
    setFocus(origin ?? null);
    setMode(origin ? "target" : "origin");
    setDrop(null);
    setVersion(v => v + 1);
    setError("");
  }
  function load(data: AuditMatch | null, label: string, name: AuditMap) {
    setMap(name);
    setMatch(data);
    setSelected(data ? "live" : "all");
    setSource(label);
    if (data) setBatch(n => n + 1);
    clearPendingImage();
    setImage("");
    selectShot(data, 0);
  }
  async function openGroup(files: File[]) {
    setBusy(true);
    setError("");
    try {
      const result = await auditDistanceFiles(files);
      setGroup(result);
      setSelected("all");
    } catch (err) {
      setError(err instanceof Error ? err.message : "일괄 검증에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }
  async function open(file?: File, params?: FormData) {
    setBusy(true);
    setError("");
    try {
      if (file) {
        if (file.size > 100 * 1024 * 1024) throw new Error("100MB 이하의 JSON을 선택해 주세요.");
        const data = readCoordinateAudit(JSON.parse(await file.text()));
        load(data, "로컬 JSON", data.map);
      } else if (params) {
        const res = await fetch("/api/admin/coordinates", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform: params.get("platform"), matchId: String(params.get("matchId")).trim() }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "조회에 실패했습니다.");
        load(data, "공식 API", data.map);
      }
    } catch (err) {
      setError(err instanceof Error && !(err instanceof SyntaxError || err instanceof TypeError) ? err.message : "원본 JSON 또는 연결 상태를 확인해 주세요.");
    } finally { setBusy(false); }
  }
  function choose(p: Point) {
    if (!validPoint(p, side) || (mode === "origin" && shot)) return;
    setEntry(replacePoint(entry, mode, p));
    setDrop(null);
    setVersion(v => v + 1);
    setMode(mode === "origin" ? "target" : "observed");
  }
  function addRow() {
    const row: RecordRow = { ...entry, map, source, shot: shot ? index + 1 : undefined, time: shot?.time,
      batch: match ? batch : undefined, linkable: shot?.linkable, hits: shot?.linkable ? shot.hits.length : undefined,
      objects: shot?.candidates?.length, height, predicted, dropTime: drop?.time };
    setRows(prev => [...prev, row]);
    selectShot(match, index);
  }

  return <div className={styles.audit}>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-bold tracking-tight sm:text-2xl">좌표 정밀 검증</h1>
        <p>북서 원점 · 오른쪽 X, 아래쪽 Y · 단위 m　/　검증 기록은 현재 탭에서만 유지됩니다.</p></div>
      <div className="flex flex-wrap gap-2">
        <button aria-pressed={!auto} onClick={() => setAuto(false)}>수동 검증</button>
        <button aria-pressed={auto} onClick={() => setAuto(true)}>자동 검증</button>
        {!auto && <button disabled={!rows.length} onClick={() => download(rows)}>CSV 내보내기　{rows.length}</button>}
      </div>
    </div>

    <section className={styles.panel}>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void open(undefined, new FormData(e.currentTarget)); }}>
        <select hidden={auto} aria-label="전장" value={map} disabled={busy || !!match} onChange={e => load(null, "수동", e.target.value as AuditMap)}>
          {auditMaps.map(m => <option key={m} value={m}>{auditMapName(m)}</option>)}
        </select>
        <select name="platform" aria-label="플랫폼"><option value="steam">Steam</option><option value="kakao">Kakao</option></select>
        <input className="min-w-0 grow basis-52" aria-label="경기 ID" name="matchId" placeholder="경기 ID 입력" required maxLength={160} />
        <button className={styles.primary} disabled={busy}>{busy ? "분석 중…" : "경기 조회"}</button>
        <label className="flex min-h-11 cursor-pointer items-center rounded-lg border border-zinc-700 px-3 text-sm focus-within:ring-2">
          원본 JSON 열기<input className="sr-only" type="file" accept=".json" disabled={busy} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ""; if (file) void open(file);
          }}/></label>
        {match && <button type="button" disabled={busy} onClick={() => load(null, "수동", map)}>{auto ? "경기 닫기" : "수동 전환"}</button>}
      </form>
      <p className="mt-2">공식 조회는 최근 14일 대상입니다. 로컬 파일과 캡처는 서버에 전송되지 않습니다. 경기·발사 전환 전 필요한 측정을 기록하세요.</p>
      {auto && <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="flex min-h-11 cursor-pointer items-center rounded-lg border border-zinc-700 px-3 text-sm focus-within:ring-2">
          여러 경기 일괄 검증<input className="sr-only" type="file" accept=".json" multiple disabled={busy} onChange={e => {
            const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) void openGroup(files);
          }}/></label>
        {group && <button type="button" disabled={busy} onClick={() => { setGroup(null); setSelected("all"); }}>저장 표본 복원</button>}
        <small role="status">{group ? `로컬 ${group.snapshot.all.games}경기 · 중복 ${group.duplicates}건 · 읽기·형식 오류 ${group.failed}건` : "파일당 한 경기 · 최대 100MB · 같은 경기 ID는 한 번만 집계"}</small>
      </div>}
      {error && <p className={styles.error} role="alert">{error}　기존 화면을 유지합니다.</p>}
      {match && !auto && <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zinc-700 pt-3">
        <strong>경기 {batch} · {source} · {auditMapName(map)}</strong>
        {shot ? <select aria-label="발사 선택" value={index} onChange={e => selectShot(match, Number(e.target.value))}>
          {match.shots.map((s, i) => <option key={i} value={i}>#{i + 1}　{clock(s.time)}　{s.linkable ? "피해 " + s.hits.length + "건" : "연결 불가"}</option>)}
        </select> : <p className={styles.note}>유효한 박격포 발사 기록이 없습니다.</p>}
        <small>발사 {match.shots.length} · 연결 피해 {match.shots.reduce((n, s) => n + s.hits.length, 0)} · 파괴물 {match.objectCount} · 제외 발사 {match.skipped} · 미연결 피해 {match.unmatched}</small>
      </div>}
    </section>

    <div hidden={!auto}><DistancePanel selected={selected} setSelected={setSelected} snapshot={group?.snapshot ?? snapshot} local={!!group} match={match} source={source} /></div>
    {!auto && <>
    <div className="mt-4 grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className={styles.panel}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2>{auditMapName(map)}　<span className="text-xs font-normal text-zinc-400">{side.toLocaleString()}m × {side.toLocaleString()}m</span></h2>
          <button onClick={() => setFocus(null)}>전체 지도</button>
        </div>
        <div className="mb-3 grid grid-cols-3 gap-2">
          {(Object.keys(positions) as Mode[]).map(key => <button key={key} disabled={!!shot && key === "origin"} aria-pressed={mode === key}
            onClick={() => setMode(key)}><span style={{color:colors[key]}}>●</span> {positions[key]}{shot && key === "origin" ? " 고정" : ""}</button>)}
        </div>
        <div className={styles.canvas}>
          <AuditTileMap key={map} name={map} value={entry} evidence={evidence} focus={focus} image={image} opacity={opacity} pick={choose} />
        </div>
        <p className="mt-2" role="status">지도를 클릭해 <b style={{color: colors[mode]}}>{positions[mode]}점</b>을 지정하세요. 분홍색은 피해, 보라색은 파괴물입니다.</p>
        <details className="mt-3">
          <summary>좌표 직접 입력 · {positions[mode]}</summary>
          <form key={mode + version} className="mt-2 flex flex-wrap gap-2" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const p = { x: Number(form.get("x")), y: Number(form.get("y")) };
            choose(p); setFocus(p);
          }}>
            {(["x", "y"] as const).map(axis => <input key={axis} className="w-24 grow" name={axis} aria-label={axis.toUpperCase()} placeholder={axis.toUpperCase()} type="number"
              step="any" min={0} max={side} required defaultValue={entry[mode]?.[axis]} />)}
            <button>위치 적용</button>
          </form>
        </details>
        <details className="mt-3">
          <summary>게임 지도 캡처 겹치기</summary>
          <p className="mt-2">북쪽이 위인 정사각형 전체 지도만 잘라 사용하세요. 전장 범위에 맞춰 겹치므로 버전별 여백이 있으면 정밀 측정에 사용하지 마세요.</p>
          <input aria-label="지도 캡처" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.target.files?.[0]; e.target.value = "";
            if (!file) return;
            if (!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) {
              setError("20MB 이하의 PNG, JPEG, WebP를 선택해 주세요."); return;
            }
            clearPendingImage();
            const url = URL.createObjectURL(file);
            const probe = new Image();
            pendingImage.current = probe;
            probe.onload = () => {
              pendingImage.current = null;
              if (probe.naturalWidth !== probe.naturalHeight) {
                URL.revokeObjectURL(url);
                setError("정사각형 전체 지도만 겹칠 수 있습니다.");
              } else {
                setError("");
                setImage(url);
              }
            };
            probe.onerror = () => { clearPendingImage(); setError("캡처를 읽을 수 없습니다."); };
            probe.src = url;
          }} />
          {image && <div className="mt-2 flex items-center gap-3"><input aria-label="캡처 불투명도" className="min-w-0 grow" type="range" min={0} max={1} step={0.01} value={opacity}
            onChange={e => setOpacity(Number(e.target.value))}/><span>{Math.round(opacity*100)}%</span><button onClick={() => { clearPendingImage(); setImage(""); }}>제거</button></div>}
        </details>
      </section>

      <div className="grid min-w-0 gap-4">
        <section className={styles.panel}>
          <div className="mb-3 flex items-center justify-between"><h2>거리 대조</h2><button onClick={() => selectShot(match, index)}>선택 초기화</button></div>
          <div className="grid gap-1.5">
            {(Object.keys(positions) as Mode[]).map(key => {
              const p = entry[key];
              return <button key={key} className={styles.point} disabled={!p} onClick={() => setFocus(p ?? null)}>
                <span style={{color:colors[key]}}>{positions[key]}{key === "observed" && drop ? " · 드롭" : ""}</span>
                <span>{p ? p.x.toFixed(2) + " / " + p.y.toFixed(2) + (p.metersPerPixel ? " · " + p.metersPerPixel.toFixed(2) + "m/px" : "") : "미지정"}</span></button>;
            })}
          </div>
          <div className="my-4 grid grid-cols-2 gap-y-3">
            {([["목표 수평 거리", d.planned], ["관측 수평 거리", d.actual], ["목표 ↔ 관측 거리", d.miss], ["수평 거리 − 핑", d.pingDelta], ["지형 기준 입체 거리", spatial], ["입체 거리 − 핑", spatial !== null && entry.ping !== undefined ? spatial - entry.ping : null]] as const).map(([label, val]) =>
              <div key={label}><p>{label}</p><div className={styles.metric}>{format(val)}</div></div>)}
          </div>
          <p className="mb-2">지도 클릭 해상도는 확대에 따라 달라집니다. 목표–관측 거리는 조준·분산·클릭 오차를 모두 포함합니다.</p>
          <div className="grid grid-cols-2 gap-2">
            {(["ping", "setting"] as const).map(key => <label key={key}><small>{key === "ping" ? "화면 표시 핑 (m)" : "게임 설정값 (m)"}</small>
              <input className="w-full" type="number" min={0} step="any" key={key + version} defaultValue={entry[key]} placeholder="선택 입력" onChange={e => {
                const value = e.currentTarget.valueAsNumber;
                setEntry({ ...entry, [key]: Number.isFinite(value) && value >= 0 ? value : undefined });
              }} /></label>)}
          </div>
          <p className="mt-3">지형 높이차 {format(height)}　·　BGMS 설정 {predicted !== null ? predicted + " m" : terrain === undefined ? "불러오는 중" : height === null ? "자료 없음" : "범위 밖"}</p>
          <p>지형 기준 추정값입니다. 건물 높이와 지형 파괴는 반영되지 않습니다. 기록 후 선택이 초기화됩니다.</p>
          <button className={styles.primary + " mt-3 w-full"} disabled={d.planned === null || d.planned === 0} onClick={addRow}>현재 측정 기록</button>
        </section>
        <section className={styles.panel}>
          <h2>C · 텔레메트리 교차검증</h2>
          <p className={styles.note + " mt-2"}>피해·파괴 위치는 탄착점으로 확정하지 않습니다.</p>
          {!shot ? <p>경기를 불러오면 박격포 본체 위치, 피해와 주변 이벤트를 확인할 수 있습니다.</p> : <>
            {!shot.linkable && <p className={styles.error}>공격 ID 또는 발사자 누락·중복으로 피해 연결 불가</p>}
            <p>발사자와 공격 ID가 일치하는 60초 이내 피해만 연결합니다. 파괴물은 같은 발사자의 30초 이내 후보이며 여러 발에 중복될 수 있습니다.</p>
            <label className="flex min-h-11 items-center gap-2 text-xs"><input type="checkbox" disabled={!shot.candidates} checked={showObjects} onChange={e => setShowObjects(e.target.checked)}/>파괴물 후보 표시 · {shot.candidates?.length ?? "발사자 누락으로 확인 불가"}</label>
            {!evidence.length && <p>표시할 근거가 없습니다. 미명중으로 판단할 수 없습니다.</p>}
            <div className="grid max-h-60 gap-1 overflow-y-auto">
              {evidence.map((e, i) => <button key={i} className={styles.point} onClick={() => setFocus(e.point)}>
                <span style={{color:e.kind === "파괴물" ? "#c4b5fd" : "#fb7185"}}>{e.kind} +{((e.time-shot.time)/1000).toFixed(1)}초</span>
                <span>출발에서 {format(separation(shot.origin, e.point))}</span></button>)}
            </div>
            {shot.drops.length > 0 && <details className="mt-3"><summary>발사자 드롭 위치 확인</summary>
              <p>발사 후 3분 이내 기록입니다. 영상에서 직접 확인한 경우에만 관측점으로 선택하세요.</p>
              {shot.drops.map((e,i) => <div key={i} className="mt-2 flex gap-1">
                <button onClick={() => setFocus(e.point)}>{clock(e.time)} 위치</button>
                <button onClick={() => { setDrop(e); setEntry({ ...entry, observed:e.point }); setFocus(e.point); }}>관측점으로 선택</button>
              </div>)}
            </details>}
          </>}
        </section>
      </div>
    </div>

    <section className={styles.panel + " mt-4"}>
      <h2>세션 기록 · {rows.length}건</h2>
      {!rows.length && <p className="mt-2">목표를 지정한 뒤 측정을 기록하세요. 세션을 닫기 전에 CSV로 내보낼 수 있습니다.</p>}
      {auditMaps.map(m => {
        const values = rows.filter(r => r.map === m).map(r => comparePoints(r).miss).filter((n): n is number => n !== null);
        return values.length > 0 && <p key={m}>{auditMapName(m)} · 관측 {values.length}건 · 평균 목표–관측 거리 {format(values.reduce((a,b) => a+b,0) / values.length)}</p>;
      })}
      {rows.map((r,i) => <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-700 pt-2" key={i}>
        <small>{i + 1}. {auditMapName(r.map)} · {r.batch && "경기 " + r.batch} {r.source} {r.shot && "#" + r.shot}　목표 {format(comparePoints(r).planned)}　목표–관측 {format(comparePoints(r).miss)}</small>
        <button onClick={() => setRows(prev => prev.filter((_,j) => i !== j))}>삭제</button>
      </div>)}
    </section>
    </>}
  </div>;
}
