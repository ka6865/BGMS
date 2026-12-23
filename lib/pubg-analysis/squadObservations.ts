import type { SquadLinks } from "./squadLinks";
import type { KnockResponse, KnockResponseCounts } from "./knockResponse";
/** Team observations, independent of the player requesting the analysis. */
export const SQUAD_OBSERVATION_VERSION = 1;
export type SquadObservation = {
  version: number;
  scope: 'squad';
  teamAccountIds: string[];
  links?: SquadLinks["rows"];
  status: 'observed' | 'missing' | 'unsupported';
  issues: string[];
  knocks: number | null;
  revives: number | null;
  smokeRescues: number | null;
  tradeKills: number | null;
  tradeLatencyTotalMs: number | null;
  // 잡을 수 있었던 기절: 적 플레이어가 100m 안에서 눕힌 기절과, 그 적을 30초 안에 팀원이 잡은 수. 이전 분석 결과에는 없다.
  eligibleKnocks?: number | null;
  eligibleTradeKills?: number | null;
  // [계산 8] 기절 후 대응. 이전 분석 결과에는 없다.
  knockResponse?: KnockResponseCounts;
  firstKnocks?: KnockResponse["firstKnocks"];
};
// 공격자와 쓰러진 아군의 거리가 이 안이어야 백업으로 잡을 수 있었던 기절로 본다(cm).
const TRADE_ELIGIBLE_MAX_DISTANCE_CM = 10_000;
type Point = { x: number; y: number; z: number };
type Knock = { ts: number; point: Point | null; smokes: Array<{thrower:string; location:Point|null}> };
type TelemetryEvent = Record<string, any>;
const id = (actor: any): string | null => [actor?.accountId, actor?.playerId]
  .find(value => typeof value === 'string' && value.trim()) ?? null;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const point = (actor: any): Point | null => {
  const p = actor?.location ?? actor?.loc;
  return p && finite(p.x) && finite(p.y) && finite(p.z) && (p.x !== 0 || p.y !== 0) ? { x:p.x, y:p.y, z:p.z } : null;
};
const lifecycle = new Set(['LogPlayerCreate','LogPlayerRecall','LogPlayerRecallShip','LogPlayerRedeploy','LogPlayerRedeployBRStart','LogPlayerRedeployBrStart']);
const relevant = new Set(['LogMatchStart','LogMatchEnd','LogPlayerMakeGroggy','LogPlayerMakeDBNO','LogPlayerKill','LogPlayerKillV2','LogPlayerRevive','LogPlayerUseThrowable','LogThrowableUse',...lifecycle]);

export class SquadObservationCollector {
  private readonly team: Set<string>;
  private readonly issues = new Set<string>();
  private readonly knocks = new Map<string, Knock>();
  private readonly revenge = new Map<string, { ts:number; victim:string; eligible:boolean }>();
  private readonly dead = new Set<string>();
  private readonly revived = new Set<string>();
  private readonly creditedKills = new Set<string>();
  private readonly throws = new Set<string>();
  private started = false;
  private ended = false;
  private lastTime = -Infinity;
  private knockCount = 0;
  private reviveCount = 0;
  private smokeCount = 0;
  private smokeComplete = true;
  private tradeCount = 0;
  private tradeTotalMs = 0;
  private eligibleKnockCount = 0;
  private eligibleTradeCount = 0;
  private eligibleComplete = true;
  constructor(teamAccountIds: ReadonlySet<string>, private readonly mode: string, private readonly links?: SquadLinks) {
    this.team = new Set([...teamAccountIds].filter(value=>typeof value==='string' && value.trim()));
  }
  observe(e: TelemetryEvent, ts: number): void {
    if (!relevant.has(e?._T)) return;
    if (!finite(ts)) { this.issues.add('invalid_timestamp'); return; }
    if (ts < this.lastTime) this.issues.add('out_of_order_events');
    this.lastTime = ts;
    const type = e._T;
    if (type === 'LogMatchStart') {
      if (this.started) this.issues.add('duplicate_match_start');
      this.started = true; return;
    }
    if (type === 'LogMatchEnd') { this.ended = true; return; }
    if (!this.started || this.ended) return;
    const victim = id(e.victim), attacker = id(e.attacker);
    if (lifecycle.has(type)) {
      const actors = [e.character, e.victim, e.recallingPlayer, e.recalledPlayer,
        ...(Array.isArray(e.characters) ? e.characters : []),
        ...(Array.isArray(e.recalledPlayers) ? e.recalledPlayers : [])]
        .map(actor=>actor?.character ?? actor).filter(Boolean);
      if (!actors.length) this.issues.add('missing_return_identity');
      for (const actor of actors) {
        const key = id(actor);
        if (!key) { this.issues.add('missing_return_identity'); continue; }
        this.dead.delete(key); this.revived.delete(key); this.creditedKills.delete(key); this.knocks.delete(key); this.revenge.delete(key);
        for (const [enemy, episode] of this.revenge) if (episode.victim===key) this.revenge.delete(enemy);
      }
      return;
    }
    if (type==='LogPlayerMakeGroggy' || type==='LogPlayerMakeDBNO') {
      if (!victim) { this.issues.add('missing_knock_identity'); return; }
      if (!this.team.has(victim) || this.knocks.has(victim) || this.dead.has(victim)) return;
      this.revived.delete(victim);
      this.knockCount++;
      this.knocks.set(victim,{ ts,point:point(e.victim),smokes:[] });
      if (attacker && !this.team.has(attacker)) {
        const from = point(e.attacker), to = point(e.victim);
        const distance = from && to ? Math.hypot(from.x-to.x,from.y-to.y,from.z-to.z)
          : finite(e.distance) && e.distance>=0 ? e.distance : null;
        if (distance===null) this.eligibleComplete = false;
        const eligible = distance!==null && distance<=TRADE_ELIGIBLE_MAX_DISTANCE_CM;
        if (eligible) this.eligibleKnockCount++;
        this.revenge.set(attacker,{ts,victim,eligible});
      }
      else if (!attacker && !/groggy|bluezone|redzone|fall|drown/i.test(e.damageTypeCategory||'')) this.issues.add('missing_knock_attacker');
      return;
    }
    if (type==='LogPlayerKill' || type==='LogPlayerKillV2') {
      if (!victim) { this.issues.add('missing_death_identity'); return; }
      const killer = id(e.killer);
      // An actor-less legacy kill may precede its attributed KillV2.
      if (killer && !this.creditedKills.has(victim)) {
        this.creditedKills.add(victim);
        const prior = this.revenge.get(victim);
        if (this.team.has(killer) && !this.team.has(victim) && prior && killer!==prior.victim
          && ts>=prior.ts && ts-prior.ts<30_000) {
          this.links?.add("trade", killer, prior.victim);
          this.tradeCount++; this.tradeTotalMs+=ts-prior.ts;
          if (prior.eligible) this.eligibleTradeCount++;
        }
        this.revenge.delete(victim);
      }
      this.dead.add(victim); this.revived.delete(victim); this.knocks.delete(victim);
      return;
    }
    if (type==='LogPlayerRevive') {
      if (!victim) { this.issues.add('missing_revive_identity'); return; }
      if (!this.team.has(victim)) { this.revenge.delete(victim); return; }
      const knock = this.knocks.get(victim);
      if (!knock) {
        if (this.dead.has(victim)) this.issues.add('revive_after_death');
        else if (!this.revived.has(victim)) this.issues.add('missing_knock_for_revive');
        return; // repeated revive events do not add another success
      }
      const reviver = id(e.reviver ?? e.attacker);
      if (!reviver || !this.team.has(reviver) || reviver===victim) { this.issues.add('missing_reviver_identity'); return; }
      this.links?.add("revive", reviver, victim);
      this.reviveCount++; this.revived.add(victim);
      if (ts-knock.ts <=30_000) {
        let missing = false;
        const credited = new Set<string>();
        for (const {thrower, location:p} of knock.smokes) {
          if (!p || !knock.point) missing = true;
          else if (Math.hypot(p.x-knock.point.x,p.y-knock.point.y,p.z-knock.point.z)<=10_000) {
            credited.add(thrower);
          }
        }
        for (const thrower of credited) this.links?.add("smoke", thrower, victim);
        if (credited.size) this.smokeCount++;
        else if (missing) this.smokeComplete=false;
      }
      this.knocks.delete(victim); this.dead.delete(victim);
      return;
    }
    if (type==='LogPlayerUseThrowable' || type==='LogThrowableUse') {
      const actor = e.attacker ?? e.character;
      const thrower = id(actor);
      const weapon = String(e.weapon?.itemId ?? e.weaponId ?? e.item?.itemId ?? '').toLowerCase();
      if (!/smoke|m79/.test(weapon) || !thrower || !this.team.has(thrower)) return;
      const attack = [e.attackId,e.attack_id,e.projectileId].find(v=>(finite(v)&&v>=0)||(typeof v==='string'&&v.trim()&&v!=='-1'));
      const key = `${thrower}:${attack??`${weapon}:${ts}`}`;
      if (this.throws.has(key)) return;
      this.throws.add(key);
      for (const knock of this.knocks.values()) if (ts>=knock.ts && ts-knock.ts<=15_000) knock.smokes.push({thrower, location:point(actor)});
    }
  }
  result(): SquadObservation {
    const issues = [...this.issues];
    if (!this.started || !this.ended) issues.push('incomplete_match_events');
    if (this.team.size<2) issues.push('missing_team_identity');
    const supported = ['squad','squad-fpp','duo','duo-fpp'].includes(this.mode);
    const status = !supported ? 'unsupported' : issues.length ? 'missing' : 'observed';
    const observed = status==='observed';
    return { version:SQUAD_OBSERVATION_VERSION,scope:'squad',teamAccountIds:[...this.team].sort(),status,issues,
      ...(observed && this.links ? {links:this.links.rows} : {}),
      knocks:observed?this.knockCount:null,revives:observed?this.reviveCount:null,
      smokeRescues:observed&&this.smokeComplete?this.smokeCount:null,
      tradeKills:observed?this.tradeCount:null,tradeLatencyTotalMs:observed?this.tradeTotalMs:null,
      eligibleKnocks:observed&&this.eligibleComplete?this.eligibleKnockCount:null,
      eligibleTradeKills:observed&&this.eligibleComplete?this.eligibleTradeCount:null };
  }
}

/** Missing/legacy/mixed records never borrow the requester's individual numbers. */
export function aggregateSquadObservations(matches: Array<{matchId:string;observation?:SquadObservation;expectedTeamAccountIds?:string[]}>) {
  const rows = new Map<string,SquadObservation | undefined>();
  let conflict = false;
  for (const match of matches) {
    if (match.expectedTeamAccountIds && (!match.expectedTeamAccountIds.every(v=>typeof v==='string'&&v.trim())
      || JSON.stringify([...new Set(match.expectedTeamAccountIds)].sort())!==JSON.stringify([...(match.observation?.teamAccountIds??[])].sort()))) conflict=true;
    if (!match.matchId || (rows.has(match.matchId) && JSON.stringify(rows.get(match.matchId))!==JSON.stringify(match.observation))) conflict=true;
    rows.set(match.matchId,match.observation);
  }
  const values = [...rows.values()];
  const team = values[0]?.teamAccountIds;
  const count = (v:unknown):v is number => finite(v)&&Number.isSafeInteger(v)&&v>=0;
  const valid = !conflict && values.length>0 && values.every(row=>row?.version===SQUAD_OBSERVATION_VERSION
    && row.scope==='squad' && row.status==='observed' && Array.isArray(row.issues) && row.issues.length===0
    && Array.isArray(row.teamAccountIds) && row.teamAccountIds.length>=2
    && new Set(row.teamAccountIds).size===row.teamAccountIds.length && row.teamAccountIds.every(v=>typeof v==='string'&&v.trim())
    && JSON.stringify([...row.teamAccountIds].sort())===JSON.stringify([...(team??[])].sort())
    && count(row.knocks) && count(row.revives) && row.revives<=row.knocks
    && count(row.tradeKills) && row.tradeKills<=row.knocks && count(row.tradeLatencyTotalMs)
    && (row.tradeKills===0 ? row.tradeLatencyTotalMs===0 : row.tradeLatencyTotalMs<row.tradeKills*30_000)
    && (row.smokeRescues===null || count(row.smokeRescues)&&row.smokeRescues<=row.revives)
    && ((row.eligibleKnocks ?? null)===null && (row.eligibleTradeKills ?? null)===null
      || count(row.eligibleKnocks) && count(row.eligibleTradeKills) && row.eligibleKnocks<=row.knocks
        && row.eligibleTradeKills<=row.eligibleKnocks && row.eligibleTradeKills<=row.tradeKills));
  const sum = (key:'knocks'|'revives'|'smokeRescues'|'tradeKills'|'tradeLatencyTotalMs'):number|null => {
    if (!valid || values.some(row=>row![key]===null)) return null;
    const total=values.reduce((n,row)=>n+row![key]!,0);
    return Number.isSafeInteger(total)?total:null;
  };
  const trades=sum('tradeKills'),latency=sum('tradeLatencyTotalMs');
  // 이전 분석 결과에는 잡을 수 있었던 기절 값이 없어, 값이 있는 경기만 따로 합친다.
  const eligibleRows = valid ? values.filter(row=>count(row!.eligibleKnocks)) : [];
  // [계산 8] 기절 후 대응도 값이 있는 경기만 합친다.
  const responses = valid ? values.flatMap(row => {
    const r = row!.knockResponse;
    return r && count(r.assessable) && finite(r.credits) && r.credits >= 0 && r.credits <= r.assessable * 1.5 ? [r] : [];
  }) : [];
  const responseSum = (key: keyof KnockResponseCounts) => responses.reduce((n, r) => n + (r[key] ?? 0), 0);
  const eligibleSum = (key:'eligibleKnocks'|'eligibleTradeKills') => eligibleRows.length ? eligibleRows.reduce((n,row)=>n+row![key]!,0) : null;
  return { scope:'squad' as const,version:SQUAD_OBSERVATION_VERSION,status:valid?'observed' as const:'missing' as const,
    matchCount:values.length,knocks:sum('knocks'),revives:sum('revives'),smokeRescues:sum('smokeRescues'),tradeKills:trades,
    avgTradeLatency:trades!==null&&trades>0&&latency!==null?latency/trades:null,
    eligibleMatchCount:eligibleRows.length,eligibleKnocks:eligibleSum('eligibleKnocks'),eligibleTradeKills:eligibleSum('eligibleTradeKills'),
    knockResponse: responses.length ? { matchCount: responses.length, credits: responseSum('credits'), assessable: responseSum('assessable'),
      responded: responseSum('responded'), revives: responseSum('revives'), trades: responseSum('trades'), both: responseSum('both'),
      impossible: responseSum('impossible') } : null };
}

// 먼저 기절한 기록은 점수에 넣지 않고 여러 판에서 반복될 때만 횟수로 보여준다.
const FIRST_KNOCK_MIN_MATCHES = 5;
const FIRST_KNOCK_MIN_COUNT = 5;
const FIRST_KNOCK_MIN_COLLAPSED = 3;
const FIRST_KNOCK_FAIR_RATIO = 1.3;

/** 반복해서 먼저 기절한 팀원의 계정별 횟수. 기준에 못 미치면 비어 있다. */
export function repeatedFirstKnocks(observations: ReadonlyArray<SquadObservation | null | undefined>): Map<string, { matchCount: number; count: number; collapsed: number }> {
  const rows = observations.filter((row): row is SquadObservation => row?.status === 'observed' && Array.isArray(row.firstKnocks) && Array.isArray(row.teamAccountIds));
  const totals = new Map<string, { matchCount: number; count: number; collapsed: number }>();
  if (rows.length < FIRST_KNOCK_MIN_MATCHES) return totals;
  let teamCount = 0;
  for (const row of rows) for (const [member, count, collapsed] of row.firstKnocks!) {
    const accountId = row.teamAccountIds[member];
    if (!accountId || !finite(count) || !finite(collapsed)) continue;
    const total = totals.get(accountId) ?? { matchCount: rows.length, count: 0, collapsed: 0 };
    totals.set(accountId, { ...total, count: total.count + count, collapsed: total.collapsed + collapsed });
    teamCount += count;
  }
  const fairShare = teamCount / rows[0].teamAccountIds.length;
  return new Map([...totals].filter(([, total]) => total.count >= FIRST_KNOCK_MIN_COUNT
    && total.collapsed >= FIRST_KNOCK_MIN_COLLAPSED && total.count >= fairShare * FIRST_KNOCK_FAIR_RATIO));
}
