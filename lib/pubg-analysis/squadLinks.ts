import type { SquadObservation } from "./squadObservations";
import { aggregateSquadFocusFire, type SquadFocusFireObservation } from "./squadFocusFire";
import { normalizeName } from "./utils";

type Kind = "revive" | "trade" | "smoke" | "focus";
// squadObservation.teamAccountIds의 정렬 순번만 저장한다. focus는 방향 없는 조합이다.
type Link = [kind: Kind, from: number, to: number, count: number];

export class SquadLinks {
  private readonly ids: string[];
  readonly rows: Link[] = [];

  constructor(team: ReadonlySet<string>) {
    this.ids = [...team].sort();
  }

  add(kind: Kind, actor: string, target: string) {
    let from = this.ids.indexOf(actor), to = this.ids.indexOf(target);
    if (from < 0 || to < 0 || from === to || actor.startsWith("ai.") || target.startsWith("ai.")) return;
    if (kind === "focus" && from > to) [from, to] = [to, from];
    const row = this.rows.find(r => r[0] === kind && r[1] === from && r[2] === to);
    if (row) row[3]++;
    else this.rows.push([kind, from, to, 1]);
  }
}

type Result = {
  team?: { name?: string; accountId?: string; playerId?: string }[];
  squadObservation?: SquadObservation;
  squadFocusFire?: SquadFocusFireObservation;
};

export function summarizeSquadLinks(matches: {matchId: string; fullResult: Result}[], names: string[]) {
  const counts = new Map<string, {kind: Kind; from: string; to: string; count: number}>();
  const seen = new Set<string>();
  const samples = {revive:0, trade:0, smoke:0, focus:0};
  for (const {matchId, fullResult} of matches) {
    const { squadObservation: team, squadFocusFire: fire } = fullResult;
    if (!matchId || seen.has(matchId) || team?.status !== "observed" || !Array.isArray(team.teamAccountIds)) continue;
    seen.add(matchId);
    const rows = team.links;
    if (!Array.isArray(rows)) continue; // 기존 캐시의 미측정 경기를 0건으로 세지 않는다.
    const roster = [...team.teamAccountIds].sort().map(id => {
      const player = fullResult.team?.find(p => (p.accountId || p.playerId) === id);
      return names.find(name => normalizeName(name) === normalizeName(player?.name ?? ""));
    });
    if (roster.length !== names.length || roster.includes(undefined) || new Set(roster).size !== names.length) continue;
    samples.revive++;
    samples.trade++;
    if (team.smokeRescues != null) samples.smoke++;
    const focus = aggregateSquadFocusFire([{matchId, observation:fire}]).numerator !== null;
    if (focus) samples.focus++;
    const limits = { revive:team.revives, trade:team.tradeKills, smoke:team.smokeRescues, focus:focus ? fire?.numerator : null };
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 4) continue;
      const [kind, a, b, count] = row;
      if (!Object.hasOwn(samples, kind) || !Number.isSafeInteger(count) || count <= 0 || a === b ||
          !Number.isInteger(a) || !Number.isInteger(b)) continue;
      const limit = limits[kind];
      if (limit == null || count > limit) continue;
      const from = roster[a], to = roster[b];
      if (!from || !to) continue;
      const key = JSON.stringify([kind, from, to]);
      const previous = counts.get(key);
      if (previous) previous.count += count;
      else counts.set(key, { kind, from, to, count });
    }
  }
  return [...counts.values()].map(link => ({...link, matches:samples[link.kind]}))
    .sort((a,b) => b.count - a.count);
}

export type SquadRelations = ReturnType<typeof summarizeSquadLinks>;
