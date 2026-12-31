import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Ellipsis, Link2, Maximize, Minimize, PanelRight, Users, X } from "lucide-react";
import ReplayTimeline, { type ReplayTimelineProps } from "./ReplayTimeline";
import { FightControls } from "./FightControls";
import { metersPerUnit } from "@/lib/replay/replayCamera";
import { collectMoments, kinds, type Moment, ReplayMoments } from "./ReplayMoments";

type Tab = "사건" | "선수" | "설정";
type Props = {
  children: React.ReactNode;
  timeline: ReplayTimelineProps;
  events: readonly any[];
  ready?: boolean;
  mapName?: string;
  alive?: React.ReactNode;
  zone?: React.ReactNode;
  follow?: React.ReactNode;
  feed?: React.ReactNode;
  guide?: boolean;
  mode: "2D" | "3D";
  onBack: () => void;
  onSwitch?: () => void;
  share: () => void;
  shareStatus?: string;
  content: (tab: "선수" | "설정", close: () => void) => React.ReactNode;
};

export default function ReplayFrame({ children, timeline: t, events, ready = true, mapName, alive, zone, follow,
  feed, guide, mode, onBack, onSwitch, share, shareStatus, content }: Props) {
  const [tab, setTab] = useState<Tab | null>(guide ? "선수" : "사건");
  const [mobile, setMobile] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [extras, setExtras] = useState<Moment["kind"][]>([]);
  const [large, setLarge] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const tap = useRef<{x: number; y: number} | null>(null);
  const swipe = useRef<number | null>(null);
  const moments = useMemo(() => collectMoments(events, t.timelineMarkers, t.maxTimeMs, metersPerUnit(mapName)), [events, t.timelineMarkers, t.maxTimeMs, mapName]);
  const extraMarkers = useMemo(() => moments.filter(row => extras.includes(row.kind)), [moments, extras]);
  const is3D = mode === "3D";
  const modal = ready && mobile && tab === "선수" && !hidden;
  const roster = guide ? "전술 해설" : is3D ? "선수 패널" : "팀 목록";

  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => {
      setMobile(query.matches);
      setTab(query.matches || window.innerHeight <= 480 ? null : guide ? "선수" : "사건");
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, [guide]);

  const close = useCallback(() => {
    setTab(null);
    setLarge(false);
  }, []);
  useEffect(() => {
    if (!tab) {
      opener.current?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [tab]);
  function open(next: Tab, trigger?: HTMLElement) {
    if (trigger) opener.current = trigger;
    setTab(next);
  }
  useEffect(() => {
    if (modal) panel.current?.querySelector<HTMLButtonElement>("[data-sidebar-close]")?.focus({ preventScroll: true });
  }, [modal]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]:not([data-analysis])')) return;
      if (event.key === "Escape") {
        if (hidden) setHidden(false);
        else if (tab) close();
      }
      if (!modal || event.key !== "Tab") return;
      const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(
        'button:enabled, a[href], input:enabled, select:enabled, [tabindex="0"]'
      ) ?? []).filter(el => el.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (!panel.current?.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [hidden, tab, close, modal]);

  const visible = !hidden && ready;
  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => tab ? close() : open(guide ? "선수" : "사건", event.currentTarget);
  const button = "grid size-11 shrink-0 place-items-center rounded-lg hover:bg-white/10";
  return (
    <div data-replay-shell="" className="fixed inset-0 z-[5500] flex flex-col overflow-hidden bg-[#101318] text-white">
      {visible && <div inert={modal} className="flex shrink-0 items-center justify-between border-b border-white/10 px-1 pb-1 pt-[max(4px,env(safe-area-inset-top))] text-xs font-bold md:px-4 md:pb-2 md:pt-2">
        <div className="flex items-center md:gap-4">
          <button className={button} onClick={onBack} aria-label={is3D ? "이전으로" : "재생 종료"}><ChevronLeft size={20}/></button>
          <span className="hidden text-xl font-black italic tracking-tighter text-amber-400 md:inline">BGMS</span>
          <span className="hidden md:inline">{mapName}</span>
          <div className="flex rounded-xl bg-[#232830]">
            {(["2D","3D"] as const).map(view => <button key={view} disabled={mode === view || !onSwitch} aria-pressed={mode === view}
              aria-label={mode === view ? view : is3D ? "이 장면을 2D로 보기" : "이 장면을 3D 전체 경기로 보기"}
              className="h-11 min-w-11 rounded-xl text-zinc-300 aria-pressed:bg-amber-400 aria-pressed:text-black disabled:aria-[pressed=false]:opacity-40"
              onClick={onSwitch}>{view}</button>)}
          </div>
        </div>
        <div className="flex items-center gap-1 whitespace-nowrap md:gap-3"><Users size={15} className="text-zinc-400"/>{alive}{zone}</div>
        <div className="flex items-center">
          <button className={button + (is3D ? " max-[360px]:hidden" : " max-[420px]:hidden")} onClick={share} aria-label={is3D ? "3D 장면 링크 복사" : "이 장면 링크 복사"}>
            {shareStatus ? <span role="status">{shareStatus}</span> : <Link2 size={17}/>}
          </button>
          <button className={button} title="조작부 숨기기" onClick={() => setHidden(true)}><Maximize size={17}/></button>
          <button className={button + " md:hidden"} aria-label="리플레이 설정" aria-expanded={tab === "설정"} onClick={e => tab === "설정" ? close() : open("설정", e.currentTarget)}><Ellipsis size={19}/></button>
          <button className="hidden h-11 items-center gap-2 px-3 md:flex" aria-expanded={!!tab} onClick={toggle}><PanelRight size={17}/>분석</button>
        </div>
      </div>}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" inert={modal}
          onPointerDownCapture={e => {
            tap.current = ready && e.isPrimary && e.button === 0 && !(e.target as HTMLElement).closest("button,select,input,a,summary,details,[data-replay-feed],.leaflet-control")
              ? {x:e.clientX,y:e.clientY} : null;
          }}
          onPointerMoveCapture={e => {
            if (tap.current && Math.hypot(e.clientX-tap.current.x,e.clientY-tap.current.y)>6) tap.current = null;
          }}
          onPointerCancelCapture={() => { tap.current = null; }}
          onPointerUpCapture={() => {
            if (tap.current && (hidden || !mobile || !tab)) setHidden(v => !v);
            tap.current = null;
          }}>
          {children}
          {visible && <>
            <div className="absolute left-3 top-3 z-[1000] flex items-center rounded-xl border border-white/15 bg-[#0c1018]/95 text-xs font-bold">
              {follow}
              <button className={button} title={tab === "선수" ? "패널 닫기" : "패널 열기"} aria-expanded={tab === "선수"}
                aria-label={roster + " 열기"} onClick={e => tab === "선수" ? close() : open("선수", e.currentTarget)}><Users size={17}/></button>
            </div>
            <div className={mobile && tab ? "hidden" : "contents"}>{feed}</div>
          </>}
          {hidden && <button aria-label="조작부 표시" onClick={() => setHidden(false)} className="absolute right-3 top-3 z-[1200] flex h-11 items-center gap-2 rounded-lg bg-black/75 px-3 font-mono text-xs"><Minimize size={16}/>{t.formatTime(t.currentTimeMs)}</button>}
        </div>
        {visible && tab && (
          <aside data-analysis="" ref={panel} role={modal ? "dialog" : undefined} aria-modal={modal || undefined} aria-label={tab === "선수" ? roster : tab}
            className={`flex shrink-0 flex-col overflow-hidden rounded-t-2xl border-white/10 bg-[#13171d] md:h-full md:w-80 md:rounded-none md:border-l ${large ? "h-[78%]" : "h-[min(38dvh,55%)]"}`}
            onKeyDown={e => { if (["ArrowLeft","ArrowRight"," ","?"].includes(e.key)) e.stopPropagation(); }}>
            <div className="flex shrink-0 touch-none items-center border-b border-white/10 px-2 text-sm font-bold"
              onClickCapture={e => {
                if (swipe.current === null && e.detail) e.stopPropagation();
              }}
              onPointerDown={e => { swipe.current = e.clientY; }}
              onPointerUp={e => {
                if (!mobile || swipe.current === null || Math.abs(e.clientY-swipe.current)<36) return;
                if (e.clientY < swipe.current) setLarge(true);
                else if (large) setLarge(false);
                else close();
                swipe.current = null;
              }}>
              <button className={button + " order-last"} data-sidebar-close="" aria-label={tab === "선수" ? roster + " 닫기" : "패널 닫기"} onClick={close}><X size={17}/></button>
              {(["사건","선수","설정"] as const).map(key => <button className="h-12 flex-1 border-b-2 border-transparent text-zinc-400 aria-pressed:border-amber-400 aria-pressed:text-amber-400"
                key={key} aria-pressed={tab === key} onClick={() => open(key)}>{guide && key === "선수" ? "해설" : key}</button>)}
              <button className={button + " md:hidden"} aria-label={large ? "패널 축소" : "패널 확대"} onClick={() => setLarge(!large)}>{large ? "−" : "+"}</button>
            </div>
            <div key={tab} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {tab === "사건" ? <>
                <ReplayMoments moments={moments} timeline={t}/>
                <FightControls markers={t.timelineMarkers} getMomentMs={t.getMomentMs} loopRange={t.loopRange} setLoopRange={t.setLoopRange}
                  max={t.maxTimeMs} setSpeed={t.setPlaybackSpeed} deathMs={t.deathMs} setPlaying={t.setIsPlaying}
                  formatTime={t.formatTime} time={t.currentTimeMs} seek={t.setCurrentTimeMs}/>
              </> : <>
                {tab === "설정" && <fieldset aria-label="타임라인 추가 마커" className="border-b border-white/10 px-4 pb-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold">타임라인 추가 마커</span>
                    <button className="min-h-11 text-amber-400" onClick={share}>{shareStatus || "장면 링크 복사"}</button>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2">
                    {(["ride", "leave", "revive", "create"] as const).map(kind => {
                      const [label, Icon, color] = kinds[kind];
                      return <label key={kind} className="flex min-h-11 cursor-pointer items-center gap-2">
                        <input type="checkbox" className="size-4 accent-amber-400" checked={extras.includes(kind)}
                          onChange={() => setExtras(prev => prev.includes(kind) ? prev.filter(k => k !== kind) : [...prev, kind])}/>
                        <Icon size={15} className={color}/>{label}
                      </label>;
                    })}
                  </div>
                </fieldset>}
                {content(tab, close)}
              </>}
            </div>
          </aside>
        )}
      </div>
      {ready && <div hidden={hidden} inert={modal}><ReplayTimeline {...t} moments={extraMarkers} expanded={!!tab} onToggle={toggle}/></div>}
    </div>
  );
}
