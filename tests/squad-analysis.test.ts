import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYSIS_CALCULATION_VERSION, POPULATION_EVIDENCE_VERSION, RESULT_VERSION } from "@/lib/pubg-analysis/constants";

const { mockCreateClient } = vi.hoisted(() => ({ mockCreateClient: vi.fn() }));
// squadAnalysis는 플레이어 테이블을 service role 클라이언트로 읽는다(동기 생성).
vi.mock("@/lib/server/serviceRoleSupabase.server", () => ({ createServiceRoleSupabase: mockCreateClient }));

type TeamMember = { name: string; playerId?: string; damageDealt?: number; kills?: number; assists?: number; DBNOs?: number };

function matchRow(index: number, team: TeamMember[]) {
  const matchId = `match-${index}`;
  const createdAt = new Date(Date.UTC(2026, 8, 1, 0, 0, 30 - index)).toISOString();
  return {
    match_id: matchId,
    player_id: "player_a",
    platform: "steam",
    updated_at: createdAt,
    data: {
      fullResult: {
        matchId,
        player_id: "player_a",
        platform: "steam",
        v: RESULT_VERSION,
        calculationVersion: ANALYSIS_CALCULATION_VERSION,
        populationEvidenceVersion: POPULATION_EVIDENCE_VERSION,
        createdAt,
        gameMode: "squad-fpp",
        matchType: "official",
        mapName: "Baltic_Main",
        benchmark: { tier: "B", score: 50 },
        stats: { name: "Player_A", winPlace: 3, damageDealt: 100 },
        team: [{ name: "Player_A", damageDealt: 100, kills: 1, assists: 0, DBNOs: 0 }, ...team],
      },
    },
  };
}

// 실제 getSquadAnalysisData가 읽는 processed_match_telemetry와 팀 비교 기준 조회만 제공한다
function configureRows(rows: unknown[]) {
  const processed: any = {};
  for (const method of ["select", "eq", "order", "limit", "in"]) processed[method] = vi.fn().mockReturnValue(processed);
  processed.then = (resolve: any, reject: any) => Promise.resolve({ data: rows, error: null }).then(resolve, reject);
  const teamBenchmark: any = {};
  for (const method of ["select", "eq", "in"]) teamBenchmark[method] = vi.fn().mockReturnValue(teamBenchmark);
  teamBenchmark.then = (resolve: any, reject: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject);
  mockCreateClient.mockReturnValue({
    from: vi.fn((table: string) => {
      if (table === "processed_match_telemetry") return processed;
      if (table === "pubg_team_benchmarks") return teamBenchmark;
      throw new Error(`unexpected table ${table}`);
    }),
  });
}

async function loadSquadAnalysis() {
  const { getSquadAnalysisData } = await import("@/lib/pubg-analysis/squadAnalysis");
  return getSquadAnalysisData;
}

beforeEach(() => {
  vi.resetModules();
  mockCreateClient.mockReset();
});

describe("PUBG Squad Synergy Analysis Tests", () => {
  // 픽스처 경기는 2026-09-01이다. 상세 보관 기간(14일) 안으로 시계를 고정한다.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-09-02T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("최근 전적과 상세 기록을 함께 읽고 조합 확정 후 두 비교 기준을 병렬 조회한다", async () => {
    const rows = [matchRow(1, [{ name: "Beta" }, { name: "Gamma" }])];
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mockCreateClient.mockReturnValue({
      from(table: string) {
        const query: any = {};
        for (const method of ["select", "eq", "order", "limit", "in", "gte"]) query[method] = () => query;
        query.then = async (resolve: (value: unknown) => void) => {
          started.push(table);
          if (table === "processed_match_telemetry") return resolve({ data: rows });
          if (table === "pubg_player_matches") return resolve({ data: [] });
          await gate;
          resolve({ data: [] });
        };
        return query;
      },
    });
    const load = await loadSquadAnalysis();
    const pending = load("Player_A", "steam", "Beta, Gamma");
    try {
      await vi.waitFor(() => expect(started.sort()).toEqual(["benchmark_stats_by_tier_v2", "processed_match_telemetry", "pubg_player_matches", "pubg_team_benchmarks"]));
    } finally {
      release();
    }
    expect(await pending).toMatchObject({ groupKey: "Beta, Gamma", matchCount: 1 });
  });

  it("닉변 전후의 상세·미분석 경기와 전적을 계정으로 묶고, 이전 닉네임을 인수한 계정은 분리한다", async () => {
    const old = matchRow(8, [{name:"Old", playerId:"account.friend", damageDealt:70}]);
    const newer = matchRow(7, [{name:"New", playerId:"account.friend", damageDealt:230}]);
    const unknown = matchRow(3, [{name:"Latest", damageDealt:500}]);
    const other = matchRow(1, [{name:"Old", playerId:"account.other", damageDealt:99}]);
    const history = Array.from({length: 502}, (_, i) => ({
      match_id: "game-" + i, game_mode: "squad", win_place: 1,
      played_at: new Date(Date.UTC(2026,8,1,1,0,0) - i * 60000).toISOString(),
      teammates: [{name:i < 500 ? "Latest" : "Old",account_id:"account.friend"}],
    }));
    mockCreateClient.mockReturnValue({from(table: string) {
      const q: any = {};
      for (const method of ["select","eq","order","in","gte","limit"]) q[method] = () => q;
      q.maybeSingle = () => ({data:null});
      q.range = (start:number, end:number) => ({data:history.slice(start,end+1)});
      q.then = (resolve: (value: unknown) => void) => resolve({data: table === "processed_match_telemetry"
        ? [old,other,newer,unknown] : table === "pubg_player_matches" ? history.slice(0,500) : []});
      return q;
    }});
    const get = await loadSquadAnalysis();
    const list = await get("Player_A","steam");
    expect(list.groups).toMatchObject([{groupKey:"Latest", matchCount:2, recordedMatchCount:504, pendingMatchIds:history.slice(0,20).map(r=>r.match_id)}]);
    expect(list.groups).toHaveLength(1);
    // 기록이 3판 미만인 조합은 목록에서만 빠지고 직접 열면 그대로 조회된다.
    expect(await get("Player_A","steam","Old")).toMatchObject({matchCount:1});
    expect(JSON.stringify(list.groups)).not.toContain("account.");
    const detail = await get("Player_A","steam","Latest");
    expect(detail).toMatchObject({recordedSummary:{total:502,wins:502}, roleProfiles:expect.arrayContaining([
      expect.objectContaining({name:"Latest",totalDamage:300}),
    ])});
    expect(old.data.fullResult.team[1].name).toBe("Old");
  });

  it("검색자 본인 닉변 전 기록은 계정이 검증된 경기에서만 현재 이름으로 합친다", async () => {
    const rows = [matchRow(1,[{name:"Beta",playerId:"account.beta"}]),matchRow(2,[{name:"Beta",playerId:"account.beta"}])];
    for (const [i,row] of rows.entries()) {
      const playerId = i ? "account.thief" : "account.mine";
      Object.assign(row.data.fullResult.stats,{playerId});
      Object.assign(row.data.fullResult.team[0],{playerId});
    }
    mockCreateClient.mockReturnValue({from(table:string) {
      const q:any={};
      for(const method of ["select","eq","order","limit","in","gte"]) q[method]=()=>q;
      q.maybeSingle=()=>({data:table==="pubg_player_cache"?{id:"account.mine"}:null});
      q.then=(resolve:(v:unknown)=>void)=>resolve({data:table==="processed_match_telemetry"?rows:table==="pubg_player_matches"?
        rows.map(r=>({match_id:r.match_id, platform:"steam",player_id:"player_a",account_id:"account.mine",
          played_at:r.updated_at,game_mode:"squad",teammates:[{name:"Beta",account_id:"account.beta"}]})):[]});
      return q;
    }});
    const get=await loadSquadAnalysis();
    expect(await get("Renamed","steam","Beta")).toMatchObject({matchCount:1,roleProfiles:expect.arrayContaining([
      expect.objectContaining({name:"Renamed",totalDamage:100}),
    ])});
  });

  it("groups squad matches by teammate composition and keeps the first-seen nickname casing", async () => {
    configureRows([
      matchRow(1, [{ name: "MiaeQ_Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
      matchRow(2, [{ name: "miaeq_q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
    ]);
    const getSquadAnalysisData = await loadSquadAnalysis();

    const result: any = await getSquadAnalysisData("Player_A", "steam");

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      groupKey: "MiaeQ_Q, PlayerC, PlayerD",
      members: ["MiaeQ_Q", "PlayerC", "PlayerD"],
      matchCount: 2,
    });
  });

  it("상세 보관 기간(14일)이 지난 경기는 그룹 목록과 경기 수에서 뺀다", async () => {
    const stale = matchRow(3, [{ name: "Old_One" }, { name: "PlayerC" }, { name: "PlayerD" }]);
    stale.data.fullResult.createdAt = "2026-08-01T00:00:00.000Z";
    configureRows([
      matchRow(1, [{ name: "MiaeQ_Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
      matchRow(2, [{ name: "MiaeQ_Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
      stale,
    ]);
    const getSquadAnalysisData = await loadSquadAnalysis();

    const result: any = await getSquadAnalysisData("Player_A", "steam");
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ groupKey: "MiaeQ_Q, PlayerC, PlayerD", matchCount: 2 });
  });

  it("모든 경기가 14일을 넘기면 그룹이 나타나지 않는다", async () => {
    configureRows([
      matchRow(1, [{ name: "MiaeQ_Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
      matchRow(2, [{ name: "MiaeQ_Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
    ]);
    const getSquadAnalysisData = await loadSquadAnalysis();

    vi.setSystemTime(new Date("2026-09-20T00:00:00Z"));
    const result: any = await getSquadAnalysisData("Player_A", "steam");
    expect(result.groups).toEqual([]);
  });

  it("keeps nicknames that differ only by special characters as different teammates", async () => {
    configureRows([
      matchRow(1, [{ name: "Mia.Q" }, { name: "PlayerC" }, { name: "PlayerD" }]),
      matchRow(2, [{ name: "MiaQ" }, { name: "PlayerC" }, { name: "PlayerD" }]),
    ]);
    const getSquadAnalysisData = await loadSquadAnalysis();

    const result: any = await getSquadAnalysisData("Player_A", "steam");

    expect(result.groups.map((group: any) => group.groupKey).sort()).toEqual([
      "Mia.Q, PlayerC, PlayerD",
      "MiaQ, PlayerC, PlayerD",
    ]);
  });

  it("assigns each member the role where they lead the squad share", async () => {
    // Player_A 행은 matchRow 기본값(딜량 100)이므로 딜량 1위가 되도록 덮어쓴다
    const rows = [matchRow(1, [
      { name: "Teammate_B", damageDealt: 200, kills: 1, assists: 0, DBNOs: 5 },
      { name: "Teammate_C", damageDealt: 300, kills: 5, assists: 0, DBNOs: 1 },
      { name: "Teammate_D", damageDealt: 150, kills: 0, assists: 8, DBNOs: 0 },
    ])];
    rows[0].data.fullResult.team[0] = { name: "Player_A", damageDealt: 800, kills: 2, assists: 1, DBNOs: 2 };
    configureRows(rows);
    const getSquadAnalysisData = await loadSquadAnalysis();

    const result: any = await getSquadAnalysisData("Player_A", "steam", "Teammate_B, Teammate_C, Teammate_D");
    const roleOf = (name: string) => result.roleProfiles.find((profile: any) => profile.name === name)?.role;

    expect(roleOf("Player_A")).toBe("메인 딜러");
    expect(roleOf("Teammate_B")).toBe("선봉장");
    expect(roleOf("Teammate_C")).toBe("해결사");
    expect(roleOf("Teammate_D")).toBe("지원가");
    expect(result.roleProfiles.find((profile: any) => profile.name === "Player_A")?.shares).toEqual({
      damage: 55, kill: 25, assist: 11, dbno: 25,
    });
  });
});

it("상세 0판에서도 같은 팀원과 한 듀오와 2인 스쿼드를 구별하고 만료·중복을 제외한다", async () => {
  const played_at = new Date(Date.now() - 60000).toISOString();
  const row = { played_at, game_mode: "duo", teammates: [{ name: "Mate", account_id: "account.mate" }], match_id: "d" };
  const recorded = [row, row,
    { ...row, match_id: "hidden", game_mode: "squad", teammates: [...row.teammates, { name: "Renamed", account_id: "account.hidden" }] },
    { ...row, match_id: "d2" }, { ...row, match_id: "d3" },
    { ...row, game_mode: "squad-fpp", match_id: "s" }, { ...row, game_mode: "squad", match_id: "s2" }, { ...row, game_mode: "squad", match_id: "s3" },
    { ...row, match_id: "few-1", teammates: [{ name: "Few", account_id: "account.few" }] }, { ...row, match_id: "few-2", teammates: [{ name: "Few", account_id: "account.few" }] },
    { ...row, played_at: "2001-01-01", match_id: "old" }, { ...row, teammates: [], match_id: "empty" }];
  mockCreateClient.mockReturnValue({ from: (table: string) => {
    const query: any = {};
    for (const method of ["select", "eq", "order", "in", "gte"]) query[method] = () => query;
    query.maybeSingle = () => ({ data: { value: JSON.stringify([{ platform: "steam", nickname: "Hidden", account_id: "account.hidden" }]) } });
    query.limit = () => ({ data: table === "pubg_player_matches" ? recorded : [] });
    return query;
  } });
  const get = await loadSquadAnalysis();
  expect((await get("Player_A", "steam")).groups).toMatchObject([
    { groupKey: "듀오 · Mate", teamMode: "duo", matchCount: 0, recordedMatchCount: 3, pendingMatchIds: ["d", "d2", "d3"] },
    { groupKey: "Mate", teamMode: "squad", matchCount: 0, recordedMatchCount: 3, pendingMatchIds: ["s", "s2", "s3"] },
  ]);
  expect((await get("Player_A", "steam")).groups).toHaveLength(2);
});

describe("조합별 최신 20경기", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-09-02T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  const friend = (id: string, name: string) => ({ name, playerId: id, damageDealt: 100 });
  const record = (index: number, id: string, name: string) => ({ match_id: `match-${index}`, game_mode: "squad", win_place: 3,
    played_at: new Date(Date.UTC(2026, 8, 1, 0, 0, 30 - index)).toISOString(), teammates: [{ name, account_id: id }] });
  function configure(details: any[], records: any[]) {
    const requested: string[][] = [];
    mockCreateClient.mockReturnValue({ from(table: string) {
      const q: any = {};
      let ids: string[] | null = null, limit = Infinity;
      for (const method of ["select", "eq", "order", "gte"]) q[method] = () => q;
      q.in = (column: string, values: string[]) => { if (column === "match_id") { ids = values; requested.push(values); } return q; };
      q.limit = (value: number) => { limit = value; return q; };
      q.maybeSingle = () => ({ data: null });
      q.then = (resolve: (value: unknown) => void) => resolve({ data: table === "processed_match_telemetry"
        ? details.filter(row => !ids || ids.includes(row.match_id)).slice(0, limit) : table === "pubg_player_matches" ? records : [] });
      return q;
    } });
    return requested;
  }

  it.each([[10, 10], [11, 11], [20, 20], [21, 20]])("분석된 %i경기 중 최신 %i경기를 쓴다", async (count, used) => {
    const requested = configure(Array.from({ length: count }, (_, i) => matchRow(i, [friend("account.beta", "Beta")])),
      Array.from({ length: count }, (_, i) => record(i, "account.beta", "Beta")));
    const get = await loadSquadAnalysis();
    const [group] = (await get("Player_A", "steam")).groups as any[];
    expect(group).toMatchObject({ matchCount: used, recordedMatchCount: count });
    expect(group.pendingMatchIds).toBeUndefined();
    const detail: any = await get("Player_A", "steam", "Beta");
    expect(detail.selectedMatchIds).toEqual(Array.from({ length: used }, (_, i) => `match-${i}`));
    expect(detail.recordedSummary).toMatchObject({ total: count, analyzed: used });
    // 상한에 닿지 않으면 추가 조회를 하지 않는다.
    expect(requested).toEqual([]);
  });

  it("다른 조합이 전체 상한을 채워도 선택한 조합의 최신 경기를 ID로 읽는다", async () => {
    const other = Array.from({ length: 100 }, (_, i) => matchRow(i, [friend("account.other", "Other")]));
    const beta = Array.from({ length: 21 }, (_, i) => matchRow(200 + i, [friend("account.beta", "Beta")]));
    const requested = configure([...other, ...beta], [
      ...other.map((_, i) => record(i, "account.other", "Other")), ...beta.map((_, i) => record(200 + i, "account.beta", "Beta"))]);
    const get = await loadSquadAnalysis();
    const groups = (await get("Player_A", "steam")).groups as any[];
    expect(groups.find(group => group.groupKey === "Beta")).toMatchObject({ matchCount: 20, recordedMatchCount: 21 });
    requested.length = 0;
    expect(await get("Player_A", "steam", "Beta")).toMatchObject({ matchCount: 20 });
    expect(requested).toEqual([Array.from({ length: 20 }, (_, i) => `match-${200 + i}`)]);
  });

  it("최신 1판이 미분석이면 오래된 경기로 20판을 채우고 미분석을 따로 알린다", async () => {
    configure(Array.from({ length: 20 }, (_, i) => matchRow(i + 1, [friend("account.beta", "Beta")])),
      Array.from({ length: 21 }, (_, i) => record(i, "account.beta", "Beta")));
    const get = await loadSquadAnalysis();
    expect((await get("Player_A", "steam")).groups).toEqual([expect.objectContaining({
      matchCount: 20, recordedMatchCount: 21, pendingMatchIds: ["match-0"], matchIds: Array.from({ length: 20 }, (_, i) => `match-${i + 1}`) })]);
  });
});
