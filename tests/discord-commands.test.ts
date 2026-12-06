import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  resolve: vi.fn(),
  accountId: vi.fn(),
  cachedAccountId: vi.fn(),
  private: vi.fn(),
  saveLink: vi.fn(),
  deleteLink: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/discord/userResolver", () => ({ resolvePlayerNickname: mocks.resolve }));
vi.mock("@/lib/pubg/privatePlayerIdentity", () => ({ resolvePubgPlayerIdentity: mocks.accountId }));
vi.mock("@/lib/pubg/privatePlayers", () => ({ isPlayerPrivate: mocks.private }));
vi.mock("@/lib/pubg/privatePlayerCache", () => ({ resolveCachedPlayerAccountId: mocks.cachedAccountId }));
vi.mock("@/lib/discord/userLinkStore", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/discord/userLinkStore")>(),
  setDiscordUserLink: mocks.saveLink,
  deleteDiscordUserLink: mocks.deleteLink,
}));

import { handleStatsCommand } from "@/lib/discord/commands/stats";
import { handleRecentMatchCommand } from "@/lib/discord/commands/recentMatch";
import { handleLinkCommand, handleUnlinkCommand } from "@/lib/discord/commands/link";
import { clearDiscordPlayerIdentityCache } from "@/lib/discord/playerIdentity";

const appUrl = "https://bgms.kr";
const interaction = { data: { options: [{ name: "nickname", value: "Player" }] }, user: { id: "1486900099266248825" } };
const match = { match_id: "match-1234", map_name: "Baltic_Main", kills: 0, damage: 0, win_place: 8, played_at: "2026-10-14T01:00:00Z", created_at: "2026-10-15T01:00:00Z" };
const bucket = { roundsPlayed: 30, kills: 60, assists: 10, wins: 0, damageDealt: 9000, dBNOs: 0, deaths: 30 };

function query(data: unknown, error: unknown = null) {
  const result = { data, error };
  const chain: any = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  mocks.from.mockReturnValueOnce(chain);
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolve.mockResolvedValue({ nickname: "Player", platform: "steam" });
  mocks.accountId.mockResolvedValue({ accountId: "account.player", nickname: "Player" });
  mocks.cachedAccountId.mockResolvedValue(null);
  mocks.private.mockResolvedValue(false);
  clearDiscordPlayerIdentityCache();
});

describe.each([
  ["전적", handleStatsCommand], ["방금판", handleRecentMatchCommand],
] as const)("/%s privacy", (_name, handler) => {
  it("does not read stats or emit a link for private players, including a renamed account", async () => {
    mocks.private.mockImplementation(async (_platform: string, _nickname: string, accountId?: string) => accountId === "account.player");
    const result = await handler(interaction, appUrl);
    expect(mocks.private).toHaveBeenCalledWith("steam", "Player", "account.player");
    expect(result.data).toEqual({ content: expect.stringContaining("비공개"), flags: 64 });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("uses the cached account id without calling the PUBG API", async () => {
    mocks.cachedAccountId.mockResolvedValue("account.cached");
    mocks.private.mockImplementation(async (_platform: string, _nickname: string, accountId?: string) => accountId === "account.cached");
    const result = await handler(interaction, appUrl);
    expect(mocks.accountId).not.toHaveBeenCalled();
    expect(result.data).toEqual({ content: expect.stringContaining("비공개"), flags: 64 });
  });

  it("reuses an uncached PUBG account lookup for repeated commands but rechecks the registry", async () => {
    query(null); query(null);
    await handler(interaction, appUrl);
    mocks.private.mockImplementation(async (_platform: string, _nickname: string, accountId?: string) => accountId === "account.player");
    const result = await handler(interaction, appUrl);
    expect(mocks.accountId).toHaveBeenCalledTimes(1);
    expect(result.data).toEqual({ content: expect.stringContaining("비공개"), flags: 64 });
  });

  it.each(["identity", "privacy"])("fails closed when %s lookup fails", async (stage) => {
    (stage === "identity" ? mocks.accountId : mocks.private).mockRejectedValue(new Error("secret upstream error"));
    const result = await handler(interaction, appUrl);
    expect(result.data).toEqual({ content: expect.stringContaining("공개 범위를 확인하지 못했습니다"), flags: 64 });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("/방금판 saved records", () => {
  const playedAt = new Date(Date.now() - 86_400_000).toISOString();

  it.each([
    [125_500, "113.5"],
    [5_000, "0"],
    [null, null],
    [-1, null],
    [NaN, null],
    [86_413_000, null],
  ])("creates encoded replay links and uses the observed death time (%s)", async (atMs, startSeconds) => {
    const nickname = "한 글 &+?#";
    mocks.resolve.mockResolvedValue({ nickname, platform: "kakao" });
    query({ ...match, played_at: playedAt });
    query({ data: { fullResult: {
      stats: { name: nickname, timeSurvived: 150 },
      deathContext: { atKnock: { atMs: 100_000 }, atDeath: atMs === null ? null : { atMs } },
    } } });

    const payload = (await handleRecentMatchCommand(interaction, `${appUrl}/`)).data as any;
    const [, replay, death] = payload.components[0].components;
    expect(replay).toMatchObject({ style: 5, label: "리플레이 보기" });
    const url = new URL(replay.url);
    expect(url.origin).toBe(appUrl);
    expect(url.pathname).toBe("/maps/Erangel");
    expect(Object.fromEntries(url.searchParams)).toEqual({ playback: match.match_id, nickname, platform: "kakao", playedAt });
    expect(url.hash).toBe("");
    if (startSeconds === null) {
      expect(death).toBeUndefined();
    } else {
      url.searchParams.set("t", startSeconds);
      expect(death).toMatchObject({ style: 5, label: "사망 장면", url: url.href });
    }
  });

  it.each([
    ["expired", { played_at: new Date(Date.now() - 14 * 86_400_000).toISOString() }],
    ["unknown time", { played_at: null }],
    ["unknown map", { map_name: null }],
    ["unsupported map", { map_name: "Unmapped_Main" }],
  ])("keeps only the match detail link for %s", async (_reason, overrides) => {
    query({ ...match, played_at: playedAt, created_at: new Date().toISOString(), ...overrides });
    query({ data: { fullResult: { stats: { name: "Player" }, deathContext: { atDeath: { atMs: 125_500 } } } } });

    const payload = (await handleRecentMatchCommand(interaction, appUrl)).data as any;
    expect(payload.components[0].components).toEqual([
      expect.objectContaining({ url: `${appUrl}/stats/steam/Player/matches/match-1234` }),
    ]);
  });

  it("returns no record without inventing a match or falling back to an ID without stats", async () => {
    query(null);
    const result = await handleRecentMatchCommand(interaction, appUrl);
    expect(result.data).toEqual({ content: expect.stringContaining("저장된 경기 기록이 없습니다"), components: [expect.anything()], flags: 64 });
    expect((result.data as any).components[0].components[0]).toMatchObject({ style: 5, url: "https://bgms.kr/stats/steam/Player" });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("pubg_player_matches");
    expect(JSON.stringify(result)).not.toMatch(/에란겔|latest|0킬/);
  });

  it.each(["match", "telemetry"])("returns a safe failure for %s DB errors", async (stage) => {
    query(stage === "match" ? null : match, stage === "match" ? { message: "db secret" } : null);
    if (stage === "telemetry") query(null, { message: "db secret" });
    const result = await handleRecentMatchCommand(interaction, appUrl);
    expect(result.data).toEqual({ content: expect.stringContaining("조회하지 못했습니다"), flags: 64 });
    expect(JSON.stringify(result)).not.toContain("db secret");
  });

  it("handles a thrown DB transport failure", async () => {
    mocks.from.mockImplementation(() => { throw new Error("transport secret"); });
    expect((await handleRecentMatchCommand(interaction, appUrl)).data).toMatchObject({ content: expect.stringContaining("조회하지 못했습니다") });
  });

  it("shows saved basic stats and dates while leaving missing analysis unmeasured", async () => {
    const basic = query({ ...match, played_at: playedAt });
    const telemetry = query(null);
    const result = await handleRecentMatchCommand(interaction, appUrl);
    const payload = result.data as any;
    expect(payload.flags).toBe(0);
    expect(payload.embeds[0].title).toContain("#8위");
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "전투 성적", value: "0킬 / 딜량 0" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "팀 딜량 비중", value: "미측정" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "기록 저장 시각", value: expect.stringMatching(/^<t:/) }));
    expect(payload.components[0].components).toEqual([
      expect.objectContaining({ url: `${appUrl}/stats/steam/Player/matches/match-1234` }),
      expect.objectContaining({ label: "리플레이 보기" }),
    ]);
    expect(basic.eq.mock.calls).toEqual([["player_id", "player"], ["platform", "steam"]]);
    expect(telemetry.eq.mock.calls).toEqual([["match_id", "match-1234"], ["platform", "steam"], ["player_id", "player"]]);
  });

  it.each([0, null, -1])("distinguishes zero, unmeasured and invalid analysis values (%s)", async (value) => {
    query(match);
    query({ data: { fullResult: { stats: { name: "Player" }, player_id: "player", platform: "steam", teamImpact: { teamDamageShare: value }, tradeStats: { tradeLatencyMs: value }, duelStats: { duelWinRate: value } } } });
    const payload = (await handleRecentMatchCommand(interaction, appUrl)).data as any;
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "팀 딜량 비중", value: value === 0 ? "0%" : "미측정" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "1:1 교전 승률", value: value === 0 ? "0%" : "미측정" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "평균 복수 처치 시간", value: `${value === 0 ? "0.0초" : "미측정"}\n아군 기절 → 복수 처치` }));
  });

  it.each([[2 / 3 * 100, "66.7%"], [1 / 3 * 100, "33.3%"]])("rounds measured duel win rates to one decimal (%s)", async (duelWinRate, expected) => {
    query(match);
    query({ data: { fullResult: { stats: { name: "Player" }, duelStats: { duelWinRate } } } });
    const payload = (await handleRecentMatchCommand(interaction, appUrl)).data as any;
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "1:1 교전 승률", value: expected }));
  });

  it("keeps the replay link without exposing a copied death scene from another player's telemetry", async () => {
    query({ ...match, played_at: playedAt });
    query({ data: { fullResult: {
      stats: { name: "OtherPlayer" },
      teamImpact: { teamDamageShare: 99 },
      deathContext: { atDeath: { atMs: 125_500 } },
    } } });
    const payload = (await handleRecentMatchCommand(interaction, appUrl)).data as any;
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "팀 딜량 비중", value: "미측정" }));
    expect(payload.components[0].components.map((button: { label: string }) => button.label)).toEqual(["🎯 경기 상세 보기", "리플레이 보기"]);
  });

  it.each(["latest", ".", ".."])("does not build a link for an invalid saved match ID (%s)", async (matchId) => {
    query({ ...match, match_id: matchId });
    expect((await handleRecentMatchCommand(interaction, appUrl)).data).toMatchObject({ content: expect.stringContaining("조회하지 못했습니다") });
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });
});

describe("/전적 aggregation", () => {
  it("does not invent 20 matches for empty cache and history", async () => {
    query(null); query([]);
    const data = (await handleStatsCommand(interaction, appUrl)).data as any;
    expect(data).toEqual({ content: expect.stringContaining("기록이 없습니다"), components: [expect.anything()], flags: 64 });
    expect(data.components[0].components[0]).toMatchObject({ style: 5, url: "https://bgms.kr/stats/steam/Player" });
  });

  it.each(["cache", "history"])("checks %s Supabase errors without exposing their messages", async (stage) => {
    query(null, stage === "cache" ? { message: "db secret" } : null);
    if (stage === "history") query([], { message: "db secret" });
    const result = await handleStatsCommand(interaction, appUrl);
    expect(result.data).toMatchObject({ content: expect.stringContaining("조회하지 못했습니다"), flags: 64 });
    expect(JSON.stringify(result)).not.toContain("db secret");
  });

  it("labels season normal stats without borrowing a competitive rank", async () => {
    query({ last_season_id: "season-42", season_stats_data: { "season-42": {
      normal: { squad: bucket }, ranked: { squad: { ...bucket, roundsPlayed: 10, currentTier: { tier: "Diamond", subTier: 2 }, currentRankPoint: 2450 } },
    } } });
    const payload = (await handleStatsCommand(interaction, appUrl)).data as any;
    expect(payload.flags).toBe(0);
    expect(payload.embeds[0].description).toContain("시즌 42 · 일반전 · SQUAD");
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "집계 판수", value: "30경기" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "승률", value: "0.0%" }));
    expect(JSON.stringify(payload)).not.toMatch(/최근 20|Diamond|경쟁전 랭크/);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it("keeps competitive rank, mode, season and stats together, including stale provenance", async () => {
    query({ last_season_id: "season-42", season_stats_data: { "season-42": {
      ranked: { duo: { ...bucket, currentTier: { tier: "Gold", subTier: 0 }, currentRankPoint: 0 } },
      statsAvailability: { ranked: { status: "stale", updatedAt: "2026-10-13T01:00:00Z" } },
    } } });
    const payload = (await handleStatsCommand(interaction, appUrl)).data as any;
    expect(payload.embeds[0].description).toContain("시즌 42 · 경쟁전 · DUO");
    expect(payload.embeds[0].description).toContain("이전 저장 통계");
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "경쟁전 랭크 (집계 모드)", value: "Gold 0 (0 RP)" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "경쟁전 KDA", value: "2.33" }));
  });

  it("uses the actual season key when last_season_id is missing", async () => {
    query({ season_stats_data: { "season-41": { normal: { solo: bucket } } } });
    expect(((await handleStatsCommand(interaction, appUrl)).data as any).embeds[0].description).toContain("시즌 41 · 일반전 · SOLO");
  });

  it("falls back to another cached season when last_season_id has no cached stats", async () => {
    query({ last_season_id: "season-43", season_stats_data: { "season-42": { normal: { solo: bucket } } } });
    expect(((await handleStatsCommand(interaction, appUrl)).data as any).embeds[0].description).toContain("시즌 42 · 일반전 · SOLO");
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it("shows the saved-match fallback time range as Discord timestamps", async () => {
    query(null);
    query([
      { kills: 2, damage: 200, win_place: 3, played_at: "2026-10-14T01:00:00Z", game_mode: "squad", match_type: "official" },
      { kills: 1, damage: 100, win_place: 1, played_at: "2026-10-13T01:00:00Z", game_mode: "squad", match_type: "official" },
    ]);
    const description = ((await handleStatsCommand(interaction, appUrl)).data as any).embeds[0].description;
    expect(description).toContain("경기 시각: <t:1791853200:f> ~ <t:1791939600:f>");
    expect(description).not.toContain("2026-10-14T01:00:00Z");
  });

  it("does not invent a ratio when season death counts are unmeasured", async () => {
    query({ season_stats_data: { "season-42": { normal: { solo: { ...bucket, deaths: undefined } } } } });
    const payload = (await handleStatsCommand(interaction, appUrl)).data as any;
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "K/D", value: "—" }));
  });

  it("labels the limited saved history fallback separately with its real count and modes", async () => {
    query(null);
    const history = query([{ ...match, game_mode: "squad-fpp", match_type: "competitive" }, { ...match, game_mode: "solo", match_type: "official" }]);
    const payload = (await handleStatsCommand(interaction, appUrl)).data as any;
    expect(history.limit).toHaveBeenCalledWith(20);
    expect(payload.embeds[0].description).toContain("최근 저장 2경기(최대 20건)");
    expect(payload.embeds[0].description).toContain("squad-fpp, solo");
    expect(payload.embeds[0].description).toContain("competitive, official");
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "집계 판수", value: "2경기" }));
    expect(payload.embeds[0].fields).toContainEqual(expect.objectContaining({ name: "K/D", value: "0.00" }));
  });
});

describe("/연동 and registration", () => {
  it("links the exact cached nickname without calling the PUBG API", async () => {
    const lookup = query({ id: "account.cached", nickname: "PlayerCase" });
    mocks.saveLink.mockResolvedValue({ pubg_nickname: "PlayerCase", pubg_platform: "steam" });
    expect((await handleLinkCommand(interaction)).data).toMatchObject({ embeds: expect.any(Array), flags: 64 });
    expect(lookup.eq).toHaveBeenCalledWith("lower_nickname", "player");
    expect(mocks.accountId).not.toHaveBeenCalled();
    expect(mocks.saveLink).toHaveBeenCalledWith(interaction.user.id, "PlayerCase", "steam", "account.cached");
  });

  it("links the exact PUBG nickname when the player is not cached", async () => {
    query(null);
    mocks.accountId.mockResolvedValue({ accountId: "account.player", nickname: "PLAYER" });
    mocks.saveLink.mockResolvedValue({ pubg_nickname: "PLAYER", pubg_platform: "kakao" });
    const kakao = { ...interaction, data: { options: [{ name: "nickname", value: "player" }, { name: "platform", value: "kakao" }] } };
    await handleLinkCommand(kakao);
    expect(mocks.accountId).toHaveBeenCalledWith("kakao", "player");
    expect(mocks.saveLink).toHaveBeenCalledWith(interaction.user.id, "PLAYER", "kakao", "account.player");
  });

  it("does not link a nickname that PUBG cannot find", async () => {
    query(null);
    mocks.accountId.mockResolvedValue(null);
    const result = await handleLinkCommand(interaction);
    expect(result.data).toEqual({ content: expect.stringContaining("찾지 못해 연동하지 않았습니다"), flags: 64 });
    expect(mocks.saveLink).not.toHaveBeenCalled();
  });

  it.each(["api", "cache"])("blocks linking when the %s lookup fails", async (stage) => {
    query(null, stage === "cache" ? { message: "db secret" } : null);
    if (stage === "api") mocks.accountId.mockRejectedValue(new Error("rate limit secret"));
    const result = await handleLinkCommand(interaction);
    expect(result.data).toEqual({ content: expect.stringContaining("확인하지 못해 연동하지 않았습니다"), flags: 64 });
    expect(mocks.saveLink).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("rejects an unsupported platform before any lookup", async () => {
    const xbox = { ...interaction, data: { options: [{ name: "nickname", value: "Player" }, { name: "platform", value: "xbox" }] } };
    expect((await handleLinkCommand(xbox)).data).toEqual({ content: expect.stringContaining("지원하지 않는 플랫폼"), flags: 64 });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.accountId).not.toHaveBeenCalled();
  });

  it("does not expose a link storage error", async () => {
    query({ nickname: "Player" });
    mocks.saveLink.mockRejectedValue(new Error("service role secret"));
    const result = await handleLinkCommand(interaction);
    expect(result.data).toMatchObject({ content: expect.stringContaining("연동하지 못했습니다"), flags: 64 });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("unlinks the caller and reports the removed account privately", async () => {
    mocks.deleteLink.mockResolvedValue({ pubg_nickname: "Player_1", pubg_platform: "steam" });
    const result = await handleUnlinkCommand(interaction);
    expect(mocks.deleteLink).toHaveBeenCalledWith(interaction.user.id);
    expect(result.data).toEqual({ content: expect.stringContaining("Player\\_1** (STEAM) 계정 연동을 해제했습니다"), flags: 64 });
  });

  it("reports when there is no link to remove", async () => {
    mocks.deleteLink.mockResolvedValue(null);
    expect((await handleUnlinkCommand(interaction)).data).toEqual({ content: "연동된 배틀그라운드 계정이 없습니다.", flags: 64 });
  });

  it("does not expose an unlink storage error", async () => {
    mocks.deleteLink.mockRejectedValue(new Error("service role secret"));
    const result = await handleUnlinkCommand(interaction);
    expect(result.data).toEqual({ content: expect.stringContaining("해제하지 못했습니다"), flags: 64 });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("declares only supported choices without executing registration", () => {
    const source = readFileSync(new URL("../scripts/register_discord_commands.ts", import.meta.url), "utf8");
    expect(source.match(/value: "steam"/g)).toHaveLength(4);
    expect(source.match(/value: "kakao"/g)).toHaveLength(4);
    expect(source).not.toMatch(/value: "(?:xbox|psn)"|최근 20경기 전적/);
    expect(source).toContain('name: "연동해제"');
  });
});
