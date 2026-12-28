import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYSIS_CALCULATION_VERSION, POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "@/lib/pubg-analysis/constants";
import { getSquadAnalysisData } from "@/lib/pubg-analysis/squadAnalysis";

const { createDb } = vi.hoisted(() => ({ createDb: vi.fn() }));
vi.mock("@/lib/server/serviceRoleSupabase.server", () => ({ createServiceRoleSupabase: createDb }));

const ID = { Alpha: "account.alpha", Beta: "account.beta" } as const;
type Name = keyof typeof ID;
const playedAt = (i: number) => new Date(Date.UTC(2026, 8, 1, 0, 30 - i)).toISOString();

const row = (i: number, holder: Name, initiative: [number, number], change: (result: any) => void = () => {}) => {
  const team = (["Alpha", "Beta"] as const).map((name, n) => ({ name, playerId: ID[name], damageDealt: 100 + n * 50 + i, kills: n, assists: 0, DBNOs: 1, timeSurvived: 600 + n }));
  const fullResult: any = {
    matchId: `m${i}`, player_id: holder.toLowerCase(), platform: "steam", v: RESULT_VERSION, calculationVersion: ANALYSIS_CALCULATION_VERSION,
    populationEvidenceVersion: POPULATION_EVIDENCE_VERSION, createdAt: playedAt(i), gameMode: "duo", matchType: "official", mapName: "Baltic_Main",
    totalTeams: 50, stats: { name: holder, playerId: ID[holder], winPlace: i + 1, damageDealt: 100 }, team,
    isolationData: { isolationIndex: 4.9 }, initiative_rate: initiative[0], initiativeSampleCount: initiative[1],
    matchReport: { bots: [], fights: [{ opponents: ["Enemy"], enemyDowns: 2, teamDowns: 1 }], landing: `${holder}-landing` },
  };
  change(fullResult);
  return { match_id: `m${i}`, player_id: holder.toLowerCase(), platform: "steam", updated_at: playedAt(i), data: { fullResult } };
};
const recorded = (count: number) => Array.from({ length: count }, (_, i) => (["Alpha", "Beta"] as const).map(name => ({
  match_id: `m${i}`, platform: "steam", player_id: name.toLowerCase(), account_id: ID[name], played_at: playedAt(i), game_mode: "duo", match_type: "official",
  win_place: i + 1, damage: 100, teammates: [name === "Alpha" ? { name: "Beta", account_id: ID.Beta } : { name: "Alpha", account_id: ID.Alpha }],
}))).flat();

/** eq·in 조건과 JSON 열 별칭을 실제처럼 적용하는 읽기 전용 DB. */
function configure(processed: any[], count: number, options: { privatePlayers?: unknown[]; failShared?: boolean } = {}) {
  const tables: Record<string, any[]> = {
    processed_match_telemetry: processed, pubg_player_matches: recorded(count),
    pubg_player_cache: (["Alpha", "Beta"] as const).map(name => ({ id: ID[name], platform: "steam", lower_nickname: name.toLowerCase() })),
    system_settings: options.privatePlayers ? [{ key: "private_players", value: JSON.stringify(options.privatePlayers) }] : [],
  };
  createDb.mockReturnValue({ from(table: string) {
    let rows = tables[table] ?? [], columns = "", shared = false;
    const q: any = { gte: () => q, order: () => q, limit: () => q };
    q.select = (value: string) => { columns = value; return q; };
    q.eq = (key: string, value: unknown) => { if (table !== "system_settings") rows = rows.filter(r => r[key] === value); return q; };
    q.in = (key: string, values: unknown[]) => { shared ||= key === "match_id"; if (table !== "pubg_player_matches" || key !== "game_mode") rows = rows.filter(r => values.includes(r[key])); return q; };
    const result = () => {
      if (options.failShared && shared) return { data: null, error: { message: "timeout" } };
      const aliases = [...columns.matchAll(/(\w+):data->fullResult->(\w+)/g)];
      return { data: aliases.length ? rows.map(r => ({ match_id: r.match_id, player_id: r.player_id, platform: r.platform,
        ...Object.fromEntries(aliases.map(([, alias, key]) => [alias, r.data.fullResult[key] ?? null])) })) : rows, error: null };
    };
    q.maybeSingle = async () => ({ data: result().data?.[0] ?? null, error: null });
    q.then = (resolve: (value: unknown) => void) => resolve(result());
    return q;
  } });
}
const open = (name: Name) => getSquadAnalysisData(name, "steam", `듀오 · ${name === "Alpha" ? "Beta" : "Alpha"}`) as Promise<any>;

describe("팀원이 저장한 같은 팀 경기", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-09-02T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  const rows = () => [row(0, "Alpha", [50, 4]), row(1, "Alpha", [50, 4]), row(1, "Beta", [0, 6]), row(2, "Beta", [0, 6]), row(3, "Beta", [0, 6])];

  it("누가 검색해도 경기·등급·팀원별 개인 기록이 같다", async () => {
    configure(rows(), 5);
    const [a, b] = [await open("Alpha"), await open("Beta")];
    expect(a.selectedMatchIds).toEqual(["m0", "m1", "m2", "m3"]);
    expect(b.selectedMatchIds).toEqual(a.selectedMatchIds);
    expect(a.performance).toMatchObject({ matchCount: 4, enemyDowns: 8, teamDowns: 4 });
    expect(b.performance).toEqual(a.performance);
    const records = (data: any) => Object.fromEntries(data.roleProfiles.map((p: any) => [p.name, p.records]));
    expect(records(b)).toEqual(records(a));
    expect(records(a)).toMatchObject({ Alpha: { initiative: { successes: 4, attempts: 8, matches: 2 } }, Beta: { initiative: { successes: 0, attempts: 18, matches: 3 } } });
    // 목록은 팀원이 분석한 경기를 미분석으로 세지 않는다.
    expect((await getSquadAnalysisData("Alpha", "steam") as any).groups).toMatchObject([{ matchCount: 4, recordedMatchCount: 5, pendingMatchIds: ["m4"] }]);
  });

  it("팀원의 개인 지표를 검색한 사람의 결과로 넣지 않는다", async () => {
    configure(rows(), 4);
    const text = JSON.stringify(await open("Alpha"));
    expect(text).not.toContain("Beta-landing");
    expect(text).not.toContain("4.90");
  });

  it.each([
    ["닉네임만 같고 계정이 다른 행", (r: any) => { r.team[1].playerId = "account.thief"; }],
    ["검색한 계정이 없는 팀", (r: any) => { r.team[0].playerId = "account.other"; }],
    ["지원하지 않는 계산 버전", (r: any) => { r.calculationVersion = 1; }],
    ["분석 버전이 다른 행", (r: any) => { r.v = RESULT_VERSION - 1; }],
  ])("%s은 쓰지 않는다", async (_name, change) => {
    configure([row(0, "Alpha", [50, 4]), row(1, "Beta", [0, 6], change)], 3);
    const data = await open("Alpha");
    expect(data.selectedMatchIds).toEqual(["m0"]);
  });

  it("비공개 팀원의 기록은 읽지 않는다", async () => {
    configure(rows(), 4, { privatePlayers: [{ platform: "steam", nickname: "Beta", lower_nickname: "beta", account_id: ID.Beta, created_at: playedAt(0) }] });
    expect((await getSquadAnalysisData("Alpha", "steam") as any).groups).toEqual([]);
    await expect(open("Alpha")).rejects.toThrow("not found");
  });

  it("팀원 기록 조회가 실패하면 검색한 사람의 기록만 쓴다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    configure(rows(), 4, { failShared: true });
    expect((await open("Alpha")).selectedMatchIds).toEqual(["m0", "m1"]);
    warn.mockRestore();
  });
});
