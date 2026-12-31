import React, { useEffect, useRef } from "react";
import { CarFront, Crosshair, Flag, HeartPulse, Plane } from "lucide-react";
import { isSeatChange } from "@/lib/replay/vehicleGroups";
import { isAirplane } from "@/lib/replay/replay3dHelpers";
import { lastReplayEvent } from "@/lib/replay/orderedEvents";
import type { ReplayTimelineProps } from "./ReplayTimeline";

export const kinds = {
  kill: ["처치", Crosshair, "text-red-400"],
  groggy: ["기절", Crosshair, "text-orange-400"],
  ride: ["차량 탑승", CarFront, "text-amber-400"],
  leave: ["차량 하차", Flag, "text-emerald-400"],
  revive: ["소생", HeartPulse, "text-emerald-400"],
  create: ["재투입", Plane, "text-sky-400"],
} as const;

export type Moment = { relativeTimeMs: number; kind: keyof typeof kinds; who: string; team?: number; follow?: string };

export function collectMoments(events: readonly any[], markers: readonly any[], maxTimeMs: number, unit: number) {
  const dead = new Set<string>();
  const rows: Moment[] = [];
  const combat = new Set(markers);
  const exits = new Map<string, { event: any; row: Moment }>();
  const swaps = new Set<Moment>();
  for (const e of events) {
    if (!Number.isFinite(e.relativeTimeMs) || e.relativeTimeMs < 0 || e.relativeTimeMs > maxTimeMs) continue;
    const key = typeof e.name === "string" ? e.name.trim().toLowerCase() : "";
    if (e.type === "kill" && typeof e.victim === "string") dead.add(e.victim.trim().toLowerCase());
    if (e.type === "create") {
      if (!dead.delete(key)) continue;
      const previous = rows.at(-1);
      if (previous?.kind === "create" && e.teamId != null && e.teamId === previous.team &&
          e.relativeTimeMs - previous.relativeTimeMs < 1000) {
        previous.who += " · " + e.name;
        continue;
      }
    } else if (e.type === "ride" || e.type === "leave") {
      if (!key || !e.isTeam || !e.vehicle || isAirplane(e.vehicle)) continue;
      const last = exits.get(key);
      exits.delete(key);
      if (e.type === "ride" && last && isSeatChange(last.event, e, unit) &&
          (last.event.vehicleUniqueId == null || e.vehicleUniqueId == null || last.event.vehicleUniqueId === e.vehicleUniqueId)) {
        swaps.add(last.row);
        continue;
      }
    } else if (e.type === "revive") {
      if (!e.isTeamVictim && !e.isTeamAttacker) continue;
    } else if (!combat.has(e)) continue;
    const row: Moment = {
      relativeTimeMs: e.relativeTimeMs, kind: e.type, team: e.teamId,
      who: e.name || [e.attackerName ?? e.attacker, e.victim].filter(Boolean).join(" → "),
      follow: e.type === "create" ? e.name : undefined,
    };
    if (e.type === "leave") exits.set(key, { event: e, row });
    rows.push(row);
  }
  return rows.filter(row => !swaps.has(row));
}

export function ReplayMoments({ moments, timeline: t }: { moments: Moment[]; timeline: ReplayTimelineProps }) {
  const list = useRef<HTMLDivElement>(null);
  const current = lastReplayEvent(moments, t.currentTimeMs);
  useEffect(() => {
    const item = list.current?.children[current] as HTMLElement | undefined;
    const viewport = list.current?.parentElement;
    if (item && viewport) viewport.scrollTop = item.offsetTop - (viewport.clientHeight - item.offsetHeight) / 2;
  }, [current]);

  return <div ref={list}>
    {moments.map((row, i) => {
      const [label, Icon, color] = kinds[row.kind];
      return <button key={i} aria-current={current === i ? "step" : undefined}
        className="flex w-full items-center gap-3 border-l-2 border-transparent px-4 py-3 text-left text-sm hover:bg-white/5 aria-[current=step]:border-amber-400 aria-[current=step]:bg-amber-400/10"
        onClick={() => { t.setIsPlaying(false); t.setCurrentTimeMs(row.relativeTimeMs); if (row.follow) t.onFollow?.(row.follow); }}>
        <span className={`font-mono text-xs ${current === i ? "text-amber-400" : "text-zinc-400"}`}>{t.formatTime(row.relativeTimeMs)}</span>
        <Icon size={17} className={"shrink-0 " + color}/>
        <span className="min-w-0 font-bold">{row.kind === "create" && row.team != null ? row.team + "팀 " : ""}{label}
          <span className="mt-1 block break-words text-xs font-normal text-zinc-400">{row.who}</span>
        </span>
      </button>;
    })}
    {!moments.length && <p className="p-4 text-sm text-zinc-400">표시할 사건이 없습니다.</p>}
  </div>;
}
