import { summarizeSquadLinks, type SquadRelations } from "./squadLinks";
import { MAP_NAMES } from "./constants";
import type { SquadCauseScene } from "./squadCauseScenes";
import { pickVariant } from "./squadPunchlines";
import { normalizeName } from "./utils";

type Member = { name?: string; DBNOs?: number; assists?: number; kills?: number; damageDealt?: number; revives?: number; timeSurvived?: number };
type Match = { matchId?: string; mapName?: string; winPlace?: number; fullResult: { team?: Member[]; mapName?: string } };
type Scene = Pick<SquadCauseScene, "type" | "confidence" | "mapName" | "displayTime">;

// 저장된 결과에는 내부 맵 ID와 한글 맵명이 섞여 있다. 둘 다 한글 맵명으로 맞추고 그 밖의 값은 버린다.
const KOREAN_MAPS = new Set(Object.values(MAP_NAMES));
export function squadMapLabel(name: unknown): string | null {
  if (typeof name !== "string" || !name) return null;
  if (Object.hasOwn(MAP_NAMES, name)) return MAP_NAMES[name];
  return KOREAN_MAPS.has(name) ? name : null;
}

// 장면의 실제 관측 범위만 사용한다. 연막의 효과, 전원 사망 여부, 퇴로와 원인은 알 수 없다.
const scenes = {
  team_collapse: ["30초 안에 전원이 기절 또는 사망", "단체 관광 출발 장면이다. 이 장면 5초 전에 멈추고 각자 어디 있었는지만 말해 봐."],
  revive_save: ["기절 후 15초 안에 근처 연막, 30초 안에 소생 성공", "이건 하이라이트 각이다. 디코에 클립 올리고 연막 던진 사람 이름 불러 줘."],
  recall_recovery: ["사망 이후 리콜 또는 복귀 기록", "엔딩 크레딧 올라가다 말았네. 돌아와서 팀이랑 다시 붙기까지 몇 초 걸렸는지만 재 봐."],
  clutch_recovery: ["여러 아군의 기절·사망 기록 뒤 소생 또는 복귀", "로비행 취소 버튼을 찾았네. 그 판 끝까지 버틴 사람한테 박수 한 번 쳐 줘."],
  // 아군의 기절·처치 기록만 보는 장면이다. 한 명이 다 했을 수도 있고 총 외의 수단일 수도 있어 누가 무엇으로 했는지는 말하지 않는다.
  focus_fire_success: ["10초 안에 서로 다른 적 2명 이상 기절 또는 처치", "10초 만에 적 여러 명이 바닥에 누웠다. 누가 눕혔는지 리플레이로 확인하고 그 사람한테 박수 쳐 줘."],
};

const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const SHORT_LIFE_SECONDS = 300;

type Row = { map: string | null; rank: number | null; members: (Member | undefined)[] };

/** 팀원 전원의 생존 시간이 유효할 때만 가장 짧은 생존 시간을 돌려준다. 한 명이라도 빠지면 5분 미만 비율의 분모에 넣지 않는다. */
function shortestLife(members: Row["members"]): number | null {
  const times = members.map(m => m?.timeSurvived);
  return members.length > 1 && times.every(t => valid(t) && t > 0) ? Math.min(...(times as number[])) : null;
}

function teamKills(members: Row["members"]): number | null {
  const kills = members.map(m => m?.kills);
  return kills.every(valid) ? kills.reduce((a, b) => a + b, 0) : null;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}분 ${String(Math.floor(seconds % 60)).padStart(2, "0")}초`;

/** 경기 기록에서 맵별 반전·흑역사, 최고/최저 경기를 고른다. 생존 시간은 사실로만 쓰고 원인이나 책임자를 붙이지 않는다. */
function pickStories(rows: Row[]): string[] {
  // 순위 분모(ranked)와 생존 시간 분모(timed)는 따로 센다. 순위가 없어도 생존 시간이 모두 있으면 생존 분모에 들어간다.
  const byMap = new Map<string, { ranked: number; top4: number; wins: number; timed: number; short: Row[] }>();
  for (const row of rows) {
    if (!row.map) continue;
    const entry = byMap.get(row.map) ?? { ranked: 0, top4: 0, wins: 0, timed: 0, short: [] };
    if (row.rank !== null) {
      entry.ranked++;
      if (row.rank <= 4) entry.top4++;
      if (row.rank === 1) entry.wins++;
    }
    const life = shortestLife(row.members);
    if (life !== null) {
      entry.timed++;
      if (life < SHORT_LIFE_SECONDS) entry.short.push(row);
    }
    byMap.set(row.map, entry);
  }
  const maps = [...byMap];
  const hot = maps.filter(([, e]) => e.ranked >= 3 && e.top4 >= 3 && e.top4 / e.ranked >= 0.6)
    .sort((a, b) => b[1].wins - a[1].wins || b[1].top4 / b[1].ranked - a[1].top4 / a[1].ranked)[0];
  const cursed = maps.filter(([map, e]) => map !== hot?.[0] && e.timed >= 3 && e.short.length >= 2 && e.short.length / e.timed >= 0.6)
    .sort((a, b) => b[1].short.length / b[1].timed - a[1].short.length / a[1].timed)[0];
  const stories: string[] = [];
  if (hot) {
    const [map, e] = hot;
    stories.push(`${map} ${e.ranked}판 중 TOP4 ${e.top4}번${e.wins ? `, 치킨 ${e.wins}번` : ""}. ${map}만 가면 사람이 바뀌네.`);
  }
  if (cursed) {
    const [map, e] = cursed;
    // 가장 짧게 끝난 판 하나를 실제 기록으로 짚는다. 누가 먼저 죽었는지는 쓰지 않는다.
    const worst = e.short.reduce((a, b) => shortestLife(b.members)! < shortestLife(a.members)! ? b : a);
    const kills = teamKills(worst.members);
    // 최단 생존 시간은 탈락 순서나 탈락 시각이 아니다(리콜·복귀가 있을 수 있다). 기록 그대로 적는다.
    const detail = `그중 최단 생존 기록은 ${clock(shortestLife(worst.members)!)}${kills !== null ? `, 그 판 팀 킬 ${kills}` : ""}${worst.rank !== null ? `, 최종 ${worst.rank}등` : ""}.`;
    stories.push(`${map} ${e.timed}판 중 ${e.short.length}판은 누군가 5분도 못 버텼어. ${detail} ${map} 뜨면 낙하산 펴기 전에 보험부터 들어.`);
  }
  // 맵 이야기가 하나 이하일 때만 최고·최저 경기를 붙인다. 같은 맵의 1등과 꼴찌도 반전으로 본다.
  const ranked = rows.filter((row): row is Row & { map: string; rank: number } => !!row.map && row.rank !== null);
  if (stories.length < 2 && ranked.length >= 3) {
    const best = ranked.reduce((a, b) => b.rank < a.rank ? b : a);
    const worst = ranked.reduce((a, b) => b.rank > a.rank ? b : a);
    if (best.rank <= 4 && worst.rank - best.rank >= 10) {
      const bestKills = teamKills(best.members), worstKills = teamKills(worst.members);
      const kills = bestKills !== null && worstKills !== null ? ` 팀 킬은 ${bestKills} 대 ${worstKills}.` : "";
      stories.push(best.map === worst.map
        ? `같은 ${best.map}에서 ${best.rank}등도 찍고 ${worst.rank}등도 찍었네.${kills} 잘한 판만 디코에 올리면 우리도 속겠다.`
        : `최고 경기는 ${best.map} ${best.rank}등, 최저는 ${worst.map} ${worst.rank}등.${kills} 같은 팀 맞냐?`);
    }
  }
  return stories;
}

// 같은 표본에서 확인된 개인 최고 기록만 쓴다. 0킬만으로 활약이 없었다고 보지 않는다.
function personalHighlight(rows: Row[], index: number, allowContrast: boolean): string {
  if (rows.length < 3) return "";
  const games = rows.map(({ map, rank, members }) => {
    const player = members[index];
    return { map, rank, kills: player?.kills, damage: player?.damageDealt };
  });
  const describe = (game: typeof games[number]) => game.map && game.rank
    ? `${game.map} ${game.rank === 1 ? "치킨" : game.rank + "등"} 판` : "";
  for (const key of ["kills", "damage"] as const) {
    if (!games.every(game => valid(game[key]))) continue;
    const best = games.reduce((a, b) => b[key]! > a[key]! ? b : a);
    const peak = best[key]!;
    if (!describe(best) || peak < (key === "kills" ? 3 : 300)) continue;
    const stat = key === "kills" ? `${peak}킬` : `피해량 ${Math.round(peak)}`;
    const quiet = allowContrast && games.find(game => game.kills === 0 && game.damage === 0 && describe(game)
      && describe(game) !== describe(best));
    const fact = `이번 ${rows.length}판 최고 기록은 ${describe(best)}에서 ${stat}.`;
    if (quiet) return `${fact} ${describe(quiet)}에선 0킬 0딜. 두 판 다 네가 한 거 맞지?`;
    return fact;
  }
  return "";
}

export function buildSquadReview(matches: Match[], names: string[], events: Scene[]) {
  const scene = events.find(e => e.confidence !== "low" && Object.hasOwn(scenes, e.type)
    && squadMapLabel(e.mapName) && /^\d+:[0-5]\d$/.test(e.displayTime));
  const replay = scene ? scenes[scene.type as keyof typeof scenes] : null;
  const clip = scene && replay ? { fact: `${squadMapLabel(scene.mapName)} ${scene.displayTime} · ${replay[0]}`, question: replay[1] } : null;
  const rows = matches.map(match => {
    const team = match.fullResult.team ?? [];
    const rank = Number.isInteger(match.winPlace) && match.winPlace! >= 1 ? match.winPlace! : null;
    return { map: squadMapLabel(match.mapName ?? match.fullResult.mapName), rank,
      members: names.map(name => team.find(m => normalizeName(m.name ?? "") === normalizeName(name))) };
  });
  // 0킬 0딜 반전은 한 보고서에서 한 번만 쓴다.
  const contrastKills = names.map((_, index) => {
    const games = rows.map(row => row.members[index]);
    return games.some(m => m?.kills === 0 && m.damageDealt === 0)
      ? Math.max(...games.map(m => m?.kills ?? 0)) : -1;
  });
  const mostKills = contrastKills.indexOf(Math.max(...contrastKills));
  const members = names.map((name, index) => {
    const records = rows.map(row => row.members[index]);
    // 한 경기라도 기록이 빠지면 합계를 만들지 않는다. 일부 경기만 더한 값을 팀 최다로 비교하지 않기 위해서다.
    const total = (key: "DBNOs" | "assists" | "kills" | "damageDealt" | "revives") => {
      const values = records.map(m => m?.[key]);
      return values.length > 0 && values.every(valid) ? values.reduce((sum, value) => sum + value, 0) : null;
    };
    const times = records.map(m => m?.timeSurvived).filter((t): t is number => valid(t) && t > 0);
    const combat = records.filter(m => valid(m?.kills) && valid(m?.damageDealt));
    const longGames = records.filter(m => valid(m?.damageDealt) && valid(m.timeSurvived) && m.timeSurvived >= 600);
    const repeats = {
      short: times.filter(t => t < 180).length,
      empty: combat.filter(m => m?.kills === 0 && m.damageDealt === 0).length,
      measured: combat.length,
      longCount: longGames.length,
      longDamage: longGames.reduce((sum, m) => sum + m!.damageDealt!, 0),
    };
    return { name, repeats, highlight: personalHighlight(rows, index, index === mostKills), knocks: total("DBNOs"), assists: total("assists"), kills: total("kills"), damage: total("damageDealt"),
      revives: total("revives"), played: times.length, survived: times.filter(t => t >= SHORT_LIFE_SECONDS).length,
      avgSurvival: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null };
  });
  const stories = pickStories(rows);
  const links = summarizeSquadLinks(matches.map(({matchId, fullResult}) => ({matchId: matchId ?? "", fullResult})), names);
  const ranked = rows.filter(row => row.rank !== null);
  const seconds = ranked.filter(row => row.rank === 2).length;
  const runnerUp = seconds >= 3 && seconds / ranked.length >= 0.3
    ? { name: "팀 전체", title: "치킨 냄새만 맡은 상", stat: `${ranked.length}판 중 준우승 ${seconds}번` } : null;
  return { members, clip, stories, links, runnerUp };
}

export type SquadReview = ReturnType<typeof buildSquadReview>;
type ReviewMember = SquadReview["members"][number];

export type SquadAward = { name: string; title: string; stat: string };
type Award = SquadAward & { quip: string };

// 한 보고서에서 이미 쓴 문구는 빼고 고른다. 같은 기록이면 항상 같은 문구가 나온다.
function freshLine(used: Set<string>, lines: readonly string[], seed: string): string {
  const line = pickVariant(lines.filter(value => !used.has(value)), seed) ?? pickVariant(lines, seed)!;
  used.add(line);
  return line;
}

// 장면, 맵 이야기, 개인 최고 기록은 AI 캐시 키에 들어간다. 원문은 그대로 두고 화면에 내보낼 때만 끝 문장을 바꾼다.
const REPORT_TAILS: readonly { fixed: string; tails: readonly string[] }[] = [
  { fixed: "두 판 다 네가 한 거 맞지?", tails: ["두 판 다 네가 한 거 맞지?", "이 두 판, 같은 계정 맞지?", "두 판 사이에 손이 바뀌었냐?", "한 판은 주연, 한 판은 관객이었네."] },
  { fixed: "같은 팀 맞냐?", tails: ["같은 팀 맞냐?", "팀이 둘인 줄 알았네.", "둘 중 어느 쪽이 본캐냐?", "두 판을 섞어 놓으면 우리도 다른 팀인 줄 알겠다."] },
  { fixed: "잘한 판만 디코에 올리면 우리도 속겠다.", tails: ["잘한 판만 디코에 올리면 우리도 속겠다.", "이 정도 낙차면 놀이공원 차려도 되겠다.", "같은 맵인데 리플레이 제목은 다르게 달아야겠다.", "맵은 그대로인데 장르가 바뀌었네."] },
  { fixed: "낙하산 펴기 전에 보험부터 들어.", tails: ["내릴 곳부터 다 같이 다시 고르자.", "자랑은 5분 넘긴 다음에 하자.", "5분 알람부터 맞추고 뛰어내려.", "5분 넘긴 사람이 다음 핑 찍자."] },
  { fixed: scenes.team_collapse[1], tails: [scenes.team_collapse[1], "퇴근도 다 같이 하는 팀이네. 5초 전으로 돌려서 각자 뭘 보고 있었는지 말해 봐.", "이럴 때만 박자가 딱딱 맞네. 5초 전 화면부터 같이 틀어 봐.", "눕는 타이밍 하나는 합이 맞았네. 5초 전에 서로 보이는 자리였는지만 확인해 봐."] },
  { fixed: scenes.clutch_recovery[1], tails: [scenes.clutch_recovery[1], "끝난 줄 알았는데 2부가 있었네. 이 장면은 다 같이 한 번 더 틀어 봐.", "엔딩 음악 깔렸는데 주인공들이 다시 나왔네. 이 판은 두고두고 자랑해도 돼.", "상대는 김 좀 빠졌겠다. 이 장면은 클립으로 남겨 둬."] },
];
export function varyReportTail(text: string): string {
  const group = REPORT_TAILS.find(({ fixed }) => text.endsWith(fixed));
  return group ? text.slice(0, -group.fixed.length) + pickVariant(group.tails, text) : text;
}

// 공동 1위와 개인별 관계는 한 보고서에 최대 네 번 나온다. 새 경기가 쌓일 때 같은 문구가 이어지지 않도록 여덟 개씩 둔다.
const KNOCK_QUIPS = [
  "상대팀한테 무릎 보호대부터 채워 줘야겠다.",
  "네 앞에만 서면 다들 낮은 포복이네.",
  "상대팀 바닥 청소 담당은 네가 뽑았네.",
  "상대팀은 네 이름만 봐도 무릎부터 시리겠다.",
  "적 눕히기 반장 선거 하면 네가 당선이다.",
  "상대한테 낮잠 시간표를 나눠 주고 다니네.",
  "상대팀 단체 스쿼트는 네 구령에 맞춘 거냐?",
  "인사 한번 했는데 상대가 큰절로 받네.",
];
const ASSIST_QUIPS = [
  "킬 자랑하는 팀원 있으면 어시스트부터 보여 줘.",
  "팀원 킬 옆에 네 이름이 제일 자주 붙어 있네.",
  "밥상은 네가 차리고 숟가락은 팀원이 들었네.",
  "킬로그 뒤의 공범 명단엔 네 이름이 제일 많아.",
  "팀원들 킬 영상엔 제작 지원으로 네 이름 넣어야지.",
  "팀원 킬 사진마다 뒤쪽에 네가 찍혀 있네.",
  "골은 팀원이 넣고 패스는 네가 찔러 줬네.",
  "팀원 킬 얘기는 네가 옆에서 해설해라.",
];
const SHARED_ASSIST_QUIPS = [
  "킬 자랑할 때 네 이름도 같이 불러 달라 그래.",
  "팀원 킬로그마다 조연상 후보로 올라오네.",
  "팀원이 킬 자랑하면 옆에서 헛기침 한 번 해.",
  "남의 킬에 숟가락 얹은 게 아니라 밥상을 같이 차렸네.",
  "팀원 킬 영상 틀면 너도 카메오로 나오네.",
  "팀원 킬 뒤에서 박수 말고 손을 보탰네.",
  "엔딩 크레딧 올라갈 때 네 이름 나올 때까지 기다려.",
  "킬은 팀원이 찍었는데 밑줄은 네가 그어 놨네.",
];
const REVIVE_QUIPS = [
  "팀원들아, 얘한테 구상 좀 챙겨 줘라. 너희 살리느라 바쁘잖아.",
  "이 팀 부활 버튼은 네가 들고 있네.",
  "팀원들 일으켜 세우느라 허리 나가겠다.",
  "팀원들아, 눕기 전에 얘 위치부터 봐 둬.",
  "팀원들 알람 시계냐? 누우면 네가 깨우네.",
  "팀원들 사이에선 네가 충전기로 통하겠다.",
  "팀원들아, 명절 선물은 얘한테 먼저 보내라.",
  "누운 팀원 귀에는 네 발소리가 제일 반갑겠다.",
];

// 별명이 없는 팀원의 최고 기록에 붙인다. 5킬 이상과 그 밖의 기록을 나눠 실적만큼만 띄운다.
const BIG_GAME_QUIPS = [
  "이 판은 단톡방 대문에 걸어도 인정.",
  "상대팀이 네 닉네임은 외우고 갔겠다.",
  "이 판 얘기는 세 번까지 들어 줄게.",
  "이날 하이라이트는 네가 편집해라.",
  "이 판 킬로그는 네 일기장이네.",
  "이 판은 액자 값 아끼지 마라.",
  "이날은 로비 음악도 네 등장곡이었겠다.",
  "이 판 녹화 없으면 네가 제일 억울하겠다.",
];
const GOOD_GAME_QUIPS = [
  "이 판은 어깨 좀 펴도 돼.",
  "이 판 얘기 나오면 마이크는 네 거다.",
  "이 정도면 디코에서 한마디 할 자격 있지.",
  "이 판은 네가 먼저 틀자고 해도 봐줄게.",
  "이 판 스크린샷은 지우지 마라.",
  "이날 저녁 메뉴는 네가 골라도 되겠다.",
  "이 판은 자랑해도 한 번은 참아 줄게.",
  "이 판만큼은 핑계 폴더 말고 자랑 폴더다.",
];

const SURVIVOR_QUIPS = [
  "팀원들아, 오래 사는 법은 얘한테 물어봐.", "팀원들 관전 화면엔 네가 제일 오래 나왔겠다.",
  "마지막까지 문단속하고 나오는 사람이 너였네.", "팀원들이 로비에서 네 이름 부르다 목쉬겠다.",
  "이 팀 막차 시간표는 네가 정하네.", "다들 퇴근했는데 야근은 네가 하네.",
  "끝까지 남아서 불 끄고 나가는 사람이네.", "장수 비결 강의 열면 팀원들부터 앉혀라.",
];
const SCALE_QUIPS = [
  "딜도 킬도 딱 네 몫이네. 저울 달고 쏘냐?", "케이크 칼 쥐여 주면 조각이 다 똑같겠다.",
  "피자 나눌 때 너를 부르면 싸움은 안 나겠네.", "넘치지도 모자라지도 않게, 계량컵 들고 왔냐?",
  "시소에 앉혀 놓으면 양쪽이 다 떠 있겠다.", "반반 메뉴 시키면 네가 갈라라.",
  "딜이랑 킬이 발맞춰 걷네. 누가 구령 붙이냐?", "네 몫은 정확히 챙기네. 자로 재고 다니냐?",
];

const KNOCK_TITLE = "포복 훈련 교관", ASSIST_TITLE = "어시스트 공장장";

type CountKey = "knocks" | "assists" | "revives";
/** 전원 기록과 최소 횟수를 채웠을 때만 1위(공동 포함)를 돌려준다. */
function countLeaders(members: ReviewMember[], key: CountKey): ReviewMember[] {
  if (members.length < 2 || members.some(m => m[key] === null)) return [];
  const values = members.map(m => m[key]!);
  const max = Math.max(...values);
  if (max < (key === "revives" ? 2 : 3) || values.reduce((a, b) => a + b, 0) < (key === "revives" ? 3 : 10)) return [];
  // 두 판에 한 번도 안 되는 기절·어시스트는 1위라도 특기라고 부르지 않는다.
  if (key !== "revives" && max < Math.max(...members.map(m => m.played)) * 0.5) return [];
  const leaders = members.filter(m => m[key] === max);
  // 전원이 같으면 돋보이는 사람이 없다.
  if (leaders.length === members.length) return [];
  // 한 번 차이거나 10%도 안 벌어진 1위는 다음 판에 뒤집힐 수 있어 상을 주지 않는다.
  const second = Math.max(...values.filter(value => value !== max), 0);
  return leaders.length === 1 && max - second < Math.max(2, max * 0.1) ? [] : leaders;
}

/** 공동 1위를 뺀 단독 1위. */
export function squadCountLeader(members: ReviewMember[], key: CountKey): ReviewMember | undefined {
  const leaders = countLeaders(members, key);
  return leaders.length === 1 ? leaders[0] : undefined;
}

const HERO_MIN_KILLS = 5;
/** 한 경기 최다 킬의 주인. 공동 1위이거나 더 잘한 팀원이 있을 수 있으면 정하지 않는다. */
export function squadHero(members: ReviewMember[]): { name: string; game: string; kills: number } | null {
  const games = members.flatMap(({ name, highlight }) => {
    const found = /최고 기록은 (.+? 판)에서 (\d+)킬/u.exec(highlight);
    return found ? [{ name, game: found[1], kills: Number(found[2]) }] : [];
  }).sort((a, b) => b.kills - a.kills);
  const [best, next] = games;
  if (!best || best.kills < HERO_MIN_KILLS || best.kills === next?.kills) return null;
  // 최고 판을 확인하지 못한 팀원이 더 잘했을 가능성이 남으면 주인공을 정하지 않는다.
  return members.some(m => m.kills === null || (m.kills >= best.kills && !games.some(game => game.name === m.name))) ? null : best;
}

function pickAwards(members: ReviewMember[]): Award[] {
  if (members.length < 2) return [];
  const awards: Award[] = [];
  const tied: Award[] = [];
  const used = new Set<string>();
  const give = (member: ReviewMember | undefined, title: string, stat: string, quip: string) => {
    if (member && !awards.some(a => a.name === member.name)) awards.push({ name: member.name, title, stat, quip });
  };
  const countAward = (key: CountKey, label: string, title: string, quips: readonly string[]) => {
    const leaders = countLeaders(members, key);
    const max = leaders[0]?.[key];
    if (leaders.length === 1) return give(leaders[0], title, `${label} ${max}회 팀 최다`, freshLine(used, quips, leaders[0].name + key + max + leaders[0].damage));
    for (const member of leaders) {
      const stat = `${label} ${max}회 공동 1위`;
      const quip = freshLine(used, key === "assists" ? SHARED_ASSIST_QUIPS : quips, member.name + key + max + member.damage);
      tied.push({ name: member.name, title: key === "assists" ? "킬로그 공동 저작권자" : title, stat, quip: `${stat}. ${quip}` });
    }
  };
  countAward("knocks", "적 기절", KNOCK_TITLE, KNOCK_QUIPS);
  countAward("assists", "어시스트", ASSIST_TITLE, ASSIST_QUIPS);
  countAward("revives", "소생", "전담 구급대원", REVIVE_QUIPS);
  // 경기 수가 같아야 평균 생존 시간을 비교한다. 1분 넘게 차이 날 때만 상을 준다.
  if (members.every(m => m.played >= 5 && m.played === members[0].played && m.avgSurvival !== null)) {
    const survivor = members.find(m => members.every(other => other === m || m.avgSurvival! > other.avgSurvival! + 60));
    give(survivor, "끝까지 살아남기", `평균 생존 ${clock(survivor?.avgSurvival ?? 0)} 팀 최장`, pickVariant(SURVIVOR_QUIPS, `${survivor?.name}${survivor?.avgSurvival}`)!);
  }
  // 딜과 킬 비중이 모두 n분의 1에 3%p 이내면 "인간 저울"이다. 팀 킬이 적으면 비중이 흔들려 보지 않는다.
  const teamKills = members.every(m => m.kills !== null) ? members.reduce((a, m) => a + m.kills!, 0) : 0;
  const teamDamage = members.every(m => m.damage !== null) ? members.reduce((a, m) => a + m.damage!, 0) : 0;
  if (members.length >= 3 && teamKills >= 10 && teamDamage > 0) {
    const fair = 100 / members.length;
    // 여러 명이 고르게 나눴으면 한 명만 골라 부르지 않는다.
    const evens = members.map(m => ({ m, d: Math.round(m.damage! / teamDamage * 100), k: Math.round(m.kills! / teamKills * 100) }))
      .filter(({ d, k }) => Math.abs(d - fair) <= 3 && Math.abs(k - fair) <= 3);
    const even = evens.length === 1 ? evens[0] : undefined;
    if (even) give(even.m, "인간 저울", `딜 ${even.d}%, 킬 ${even.k}%`, pickVariant(SCALE_QUIPS, `${even.m.name}${even.m.damage}`)!);
  }
  // 단독 기록과 다른 특기를 먼저 살리고 공동 1위도 빠뜨리지 않는다.
  for (const award of tied) {
    const existing = awards.find(a => a.name === award.name);
    if (!existing) awards.push(award);
    else existing.stat += ` · ${award.stat}`;
  }
  return awards;
}

// {to}는 상대 팀원, {n}은 횟수다. 닉네임 뒤에는 받침에 따라 달라지는 조사를 붙이지 않는다.
const RELATION_LINES = {
  revive: [
    "{to} 소생 {n}회. {to} 비상 연락처엔 네 닉네임부터 적어야겠다.",
    "{to} {n}번 일으켜 세웠네. {to} 다음 장면들은 네가 살려 놓은 거다.",
    "{to} 소생 {n}회. 이쯤 되면 {to} 전담 주치의 명함 파도 되겠다.",
    "{to} {n}번 살려 냈네. 생명의 은인 대접은 받고 다니냐?",
  ],
  trade: [
    "{to} 눕힌 적을 30초 안에 잡은 게 {n}회. 복수 대행업체 사장님 오셨다.",
    "{to} 눕힌 적이 30초를 못 넘긴 게 {n}번. {to}한텐 경호원이 붙어 있네.",
    "{to} 눕힌 적을 30초 안에 잡은 게 {n}회. 팀원 눕힌 놈한테 관전석까지 같이 가자고 했냐?",
    "{to} 눕힌 적한테 30초 안에 {n}번 갚아 줬네. {to} 건드리면 너부터 온다고 소문나겠다.",
  ],
  smoke: [
    "{to} 기절 뒤 근처 연막에 소생까지 이어진 게 {n}건. 연막 배달 기사 인정.",
    "{to} 기절 뒤 근처 연막에 소생까지 이어진 게 {n}건. 다음 판에 얘가 주운 연막은 다 네 거다.",
    "{to} 기절 뒤 근처 연막에 소생까지 이어진 게 {n}건. 얘는 화면 하얘지면 이제 안심하겠다.",
    "{to} 기절 뒤 근처 연막에 소생까지 이어진 게 {n}건. 커튼 치고 진료하는 집이네.",
  ],
} as const;
const FOCUS_TAILS = [
  "상대 입장에선 누가 쏘나 봤더니 둘이네. 다음에도 핑 하나에 둘이 쏴.",
  "상대는 1대1인 줄 알았을 텐데. 다음에도 둘이 같은 놈부터 보자.",
  "상대는 한 명인 줄 알고 고개 내밀었을 텐데 총구가 두 개네.",
  "한 놈한테 둘이 같이 인사하러 갔네. 다음에도 인사는 같이 가자.",
];

export function squadContributions({ members, links }: SquadReview) {
  const praise = new Map<string, string>();
  const awards = pickAwards(members);
  for (const award of awards) praise.set(award.name, `${award.title}. ${award.quip}`);
  const usedQuips = new Set<string>();
  for (const member of members) {
    if (!member.highlight) continue;
    const highlight = varyReportTail(member.highlight);
    // 별명도 반전도 없으면 기록만 덩그러니 남는다. 그때와 7킬 이상일 때만 실적에 맞는 한마디를 붙인다.
    const kills = Number(/판에서 (\d+)킬\.$/u.exec(highlight)?.[1] ?? 0);
    // 하위권에서 3~4킬한 판까지 띄우지 않는다. 4등 안이거나 5킬, 피해량 500 이상일 때만 붙인다.
    const worth = kills >= 5 || /(?:치킨|\b[2-4]등) 판에서/u.test(highlight) || Number(/피해량 (\d+)\.$/u.exec(highlight)?.[1] ?? 0) >= 500;
    const quip = worth && (!praise.has(member.name) || kills >= 7) && highlight === member.highlight && /판에서 (?:\d+킬|피해량 \d+)\.$/u.test(highlight)
      ? freshLine(usedQuips, kills >= 5 ? BIG_GAME_QUIPS : GOOD_GAME_QUIPS, member.name + highlight) : "";
    praise.set(member.name, [praise.get(member.name), highlight, quip].filter(Boolean).join(" "));
  }
  // 한 보고서에서 같은 관계를 두 번 말하지 않도록 개인별로 한 가지 관계만 강조하고, 쓴 관계는 팀 화제에서 뺀다.
  const highlighted = new Set<string>();
  const used = new Set<string>();
  const usedLines = new Set<string>();
  for (const {from, to, kind, count, matches} of links) {
    if (kind === "focus" || count < 2 || highlighted.has(from)) continue;
    highlighted.add(from);
    used.add(`${kind}:${from}:${to}`);
    // 같은 표본에서 소생과 복수가 모두 두 번 이상이면 둘을 한 문장으로 묶는다.
    const other = kind === "smoke" ? undefined : links.find(link => link.from === from && link.to === to && link.count >= 2
      && link.matches === matches && link.kind === (kind === "revive" ? "trade" : "revive"));
    const [revives, trades] = kind === "revive" ? [count, other?.count] : [other?.count, count];
    if (other) used.add(`${other.kind}:${from}:${to}`);
    const line = other ? `${to} 소생 ${revives}회에 ${to} 눕힌 적 30초 안 처치도 ${trades}회. 소생도 복수도 ${to} 전담이네.`
      : freshLine(usedLines, RELATION_LINES[kind], from + to + kind).replaceAll("{to}", () => to).replaceAll("{n}", String(count));
    praise.set(from, [praise.get(from), `관측 ${matches}판 기준 ${line}`].filter(Boolean).join(" "));
  }
  const knocks = awards.find(a => a.title === KNOCK_TITLE), assists = awards.find(a => a.title === ASSIST_TITLE);
  const pair = relationTopic(links, used) || (knocks && assists
    ? `다음 판은 "${knocks.name} 눕히고 ${assists.name} 마무리" 콤보로 가 보자.` : "");
  return { praise, pair, awards: awards.map(({ name, title, stat }) => ({ name, title, stat })) };
}

// {a}는 적 기절 단독 1위, {b}는 소생 단독 1위, {k}와 {r}은 두 사람의 횟수다. {game}과 {other}는 4등 안에 든 개인 최고 기록 판이다.
// 마지막 말은 앞에 적은 횟수나 판을 받아야 한다. 어느 팀에나 붙는 농담은 쓰지 않는다.
const SIGNATURES = {
  spicy: {
    bothWon: [
      "{a}의 {game}, {b}의 {other}. 치킨 맛집을 두 군데나 뚫어 놨네.",
      "{a}의 {game}이냐, {b}의 {other}이냐. 둘 다 치킨이라 뭐부터 틀지 싸우겠다.",
    ],
    oneWon: [
      "{a}의 {game}, {b}의 {other}. 한 편은 해피엔딩인데 한 편은 결말이 아깝다.",
      "{a}의 {game} 옆에 {b}의 {other}. 치킨 쪽만 틀면 나머지 한 명이 리모컨 뺏겠다.",
    ],
    noneWon: [
      "{a}의 {game}, {b}의 {other}. 둘 다 잘 싸웠는데 치킨만 쏙 빠졌네.",
      "{a}의 {game}, {b}의 {other}. 예고편은 두 개나 찍었으니 본편은 치킨으로 가자.",
    ],
    scene: [
      "{a}의 {game} 다음엔 {b}의 소생 {r}번을 이어 붙여. 앞은 액션, 뒤는 감동이네.",
      "하이라이트는 {a}의 {game}, 숨은 명장면은 {b}의 소생 {r}번. 편집할 때 뒤쪽 자르면 서운해한다.",
    ],
    pair: [
      "{a} 앞에서 적이 {k}번 눕고, {b} 옆에서 팀원이 {r}번 일어났네. 바닥이 제일 바빴겠다.",
      "{a}의 적 기절 {k}번, {b}의 소생 {r}번. 누운 쪽은 상대인데 바쁜 건 너희 둘이네.",
    ],
    solo: [
      "적을 {k}번 눕힌 것도, 팀원을 {r}번 일으킨 것도 {a}. 이 드라마는 1인 2역이네.",
      "{a} 적 기절 {k}번에 소생 {r}번. 둘 다 팀 최다면 몸이 두 개냐?",
      "눕힌 적 {k}번, 일으킨 팀원 {r}번. 둘 다 {a} 이름이 맨 위야. 다음 판엔 앉을 틈 좀 주자.",
    ],
    game: [
      "이 조합 대표작은 {a}의 {game}. 속편은 언제 나오냐?",
      "{a}의 {game}, 이 팀 예고편은 이걸로 가자. 본편도 이만큼만 뽑아 와.",
      "이 팀 소개 영상엔 {a}의 {game}부터 넣자. 다음 판엔 분량 좀 늘려 와.",
    ],
    lead: [
      "눕히기 1등은 {a}. 이 자리 탐나면 다음 판에 뺏어 가라.",
      "적을 제일 많이 눕힌 건 {a}. 다음 판엔 {a} 혼자 바쁘게 두지 말자.",
    ],
  },
  mild: {
    bothWon: ["{a} 님의 {game}, {b} 님의 {other}. 두 번의 치킨에 두 분의 활약이 하나씩 남았습니다."],
    oneWon: ["{a} 님의 {game}, {b} 님의 {other}. 한 판은 치킨이고 한 판은 아쉬웠지만, 두 분의 활약은 모두 빛났습니다."],
    noneWon: ["{a} 님의 {game}, {b} 님의 {other}. 우승은 아니어도 두 분의 활약이 또렷하게 남은 경기입니다."],
    scene: ["{a} 님의 {game}도, {b} 님의 소생 {r}번도 이 조합이 함께 기억할 순간입니다."],
    pair: ["{a} 님은 적을 {k}번 눕히고, {b} 님은 팀원을 {r}번 일으켜 주셨습니다. 함께라서 더 든든한 기록입니다."],
    solo: ["적을 {k}번 눕히고 팀원을 {r}번 일으킨 {a} 님, 두 기록 모두 팀 최다입니다. 오늘은 {a} 님께 고맙다고 한마디 전해 주세요."],
    game: [
      "{a} 님의 {game}, 이 조합이 오래 기억할 만한 경기입니다.",
      "이 조합의 대표 경기로 {a} 님의 {game}을 꼽고 싶습니다. 다음 대표작도 기대하겠습니다.",
    ],
    lead: ["적을 가장 많이 눕힌 {a} 님의 기록이 이 팀의 든든한 자랑거리입니다."],
  },
} as const;
// 원인이나 의도를 붙이지 않고 장면 기록이 말하는 범위만 풀어 쓴다. 전원이 쓰러진 장면은 착한맛에서 꺼내지 않는다.
const MILD_SCENES: Partial<Record<keyof typeof scenes, string>> = {
  revive_save: "기절한 팀원을 30초 안에 다시 일으켰습니다. 함께 자랑해도 좋은 장면입니다.",
  recall_recovery: "사망한 뒤에도 다시 돌아온 기록이 있습니다. 끝까지 이어 간 경기라 더 반갑습니다.",
  clutch_recovery: "여러 아군이 쓰러진 뒤에도 소생이나 복귀로 경기를 이어 갔습니다. 박수를 보내고 싶은 장면입니다.",
  focus_fire_success: "10초 안에 적을 두 명 이상 쓰러뜨렸습니다. 다시 봐도 멋진 장면입니다.",
};

/** 이 조합의 기록으로만 만드는 총평 마무리. 근거가 없으면 null이라 호출한 쪽의 일반 마무리를 쓴다. */
export function squadSignature({ members, clip }: SquadReview, style: "spicy" | "mild", seed: string): string | null {
  if (style === "mild" && clip) {
    const [at, fact] = clip.fact.split(" · ");
    const type = (Object.keys(scenes) as (keyof typeof scenes)[]).find(key => scenes[key][0] === fact);
    const scene = type && MILD_SCENES[type];
    if (scene) return `${at}, ${scene}`;
  }
  // 공동 1위는 "가장 많이"라고 부르지 않는다. 상은 한 사람에 하나라 상 목록 대신 기록에서 직접 찾는다.
  const a = squadCountLeader(members, "knocks"), b = squadCountLeader(members, "revives");
  const lines = SIGNATURES[style];
  const fill = (variants: readonly string[], values: Record<string, string | number>) =>
    pickVariant(variants, seed)!.replace(/\{(\w+)\}/gu, (_, key: string) => String(values[key]));
  const games = members.flatMap(({ name, highlight }) => {
    const found = /최고 기록은 (.+? 판)에서 (\d+)킬/u.exec(highlight);
    return found && /치킨|\b[2-4]등/u.test(found[1]) ? [{ name, game: found[1], kills: Number(found[2]) }] : [];
  }).sort((x, y) => y.kills - x.kills);
  if (a && b) {
    const values = { a: a.name, b: b.name, k: a.knocks!, r: b.revives! };
    if (a === b) return fill(lines.solo, values);
    // 두 사람의 판이 서로 다르면 횟수 없이 장면만 쓴다. 이름이 같은 판은 같은 경기인지 알 수 없어 나란히 놓지 않는다.
    const game = games.find(({ name }) => name === a.name)?.game, other = games.find(({ name }) => name === b.name)?.game;
    if (!game) return fill(lines.pair, values);
    if (!other || other === game) return fill(lines.scene, { ...values, game });
    const wins = [game, other].filter(label => label.includes("치킨")).length;
    return fill(wins === 2 ? lines.bothWon : wins ? lines.oneWon : lines.noneWon, { ...values, game, other });
  }
  if (games[0]) return fill(lines.game, { a: games[0].name, game: games[0].game });
  return a ? fill(lines.lead, { a: a.name }) : null;
}

const MILD_RELATIONS = {
  revive: "{to} 님이 쓰러졌을 때 {n}번 다시 일으켜 주셨습니다.",
  trade: "{to} 님을 기절시킨 적을 30초 안에 {n}번 처치해 주셨습니다.",
  smoke: "{to} 님이 기절한 뒤 근처 연막과 소생까지 이어진 장면이 {n}번 있었습니다.",
} as const;
const MILD_TAILS = ["팀을 챙긴 고마운 기록입니다.", "팀원에게 힘이 되는 기록입니다.", "팀워크가 보이는 기록입니다.", "곁에 있으면 든든한 팀원입니다.",
  "받은 분이 오래 기억할 도움입니다.", "다음에도 함께하고 싶어지는 기록입니다.", "곁에 있어 주신 기록이 숫자로 남았습니다.", "고맙다는 인사를 받을 만한 기록입니다."];
// {stat} 뒤에는 숫자에 따라 달라지는 조사를 붙이지 않는다.
const MILD_BEST = [
  "이번 {n}판에서 가장 빛난 순간은 {game}의 {stat}입니다.",
  "{game}에서 남긴 {stat}, 이번 {n}판 중 본인 최고의 활약입니다.",
  "{game}의 {stat}, 이번 {n}판을 돌아볼 때 가장 먼저 떠올릴 만한 기록입니다.",
  "이번 {n}판의 자랑거리는 {game}에서 올린 {stat}입니다.",
];
// 1위 기록이 여러 개면 위에 있는 것 하나만 쓴다. 팀원을 도운 기록이 먼저다.
const MILD_AWARDS: readonly { key: CountKey; label: string; lines: readonly string[] }[] = [
  { key: "revives", label: "소생", lines: ["쓰러진 팀원에게 손을 내밀어 주셔서 고맙습니다.", "팀원이 다시 일어날 수 있게 도와주셨습니다.", "팀을 다시 일으켜 세운 따뜻한 기록입니다.", "팀원 입장에서는 참 고마운 기록입니다.",
    "쓰러진 자리에서 가장 반가운 얼굴이셨겠습니다.", "팀원에게 한 번 더 뛸 기회를 만들어 주셨습니다.", "오늘 고맙다는 말은 이분께 먼저 전해 주세요.", "팀원이 다시 웃을 수 있게 해 주셨습니다."] },
  { key: "assists", label: "어시스트", lines: ["팀원의 킬 뒤에 이 도움이 함께 있었습니다.", "킬 기록만으로는 보이지 않는 소중한 도움입니다.",
    "팀원의 킬을 함께 완성해 주셨습니다.", "눈에 덜 띄어도 꼭 짚어 드리고 싶은 기록입니다.", "팀원이 자랑한 킬에는 이 도움도 들어 있습니다.", "함께 만든 킬이라 더 반갑습니다.",
    "앞에 나온 이름 뒤에서 든든히 받쳐 주셨습니다.", "박수를 나눠 받을 자격이 충분합니다."] },
  { key: "knocks", label: "적 기절", lines: ["교전에서 큰 몫을 해 주셨습니다.", "팀이 믿고 기댈 만한 화력입니다.",
    "팀의 교전 기록을 앞에서 이끌어 주셨습니다.", "팀에서 가장 많은 상대를 쓰러뜨려 주셨습니다.", "교전 기록에서 가장 먼저 눈에 들어옵니다.", "함께 싸운 팀원들이 든든했겠습니다.",
    "한 번 한 번이 차곡차곡 쌓인 기록입니다.", "팀 기록에서 한 번 더 읽게 되는 대목입니다."] },
];

/** 착한맛 개인 칭찬. 최고 경기와 팀원을 도운 기록(없으면 팀 최다 기록)만 쓰고, 근거가 없는 팀원은 넣지 않는다. */
export function squadMildPraise({ members, links }: SquadReview): Map<string, string> {
  const awards = pickAwards(members);
  const usedTails = new Set<string>();
  return new Map(members.flatMap(({ name, highlight, played }): Array<[string, string]> => {
    // 반전(0킬 0딜) 문장은 놀림이라 최고 기록 문장만 쓴다.
    const best = /^이번 (\d+)판 최고 기록은 (.+?)에서 (\d+킬|피해량 \d+)\./u.exec(highlight);
    const link = links.find(({ from, kind, count }) => from === name && kind !== "focus" && count >= 2);
    // 딜·킬 비중으로 주는 상은 칭찬 근거로 쓰지 않는다.
    const survival = awards.find(item => item.name === name && item.stat.startsWith("평균 생존"));
    const award = MILD_AWARDS.flatMap(({ key, label, lines }) => {
      const leaders = countLeaders(members, key), leader = leaders.find(m => m.name === name);
      return leader ? [{ stat: `${label} ${leader[key]}회로 ${leaders.length === 1 ? "팀 최다" : "공동 1위"}`, lines }] : [];
    })[0] ?? (survival && { stat: survival.stat.replace("초 팀", "초로 팀"), lines: ["팀에서 가장 오래 버텨 주셨습니다."] });
    const team = link && link.kind !== "focus"
      ? `관측 ${link.matches}판에서 ${MILD_RELATIONS[link.kind].replace("{to}", () => link.to).replace("{n}", String(link.count))} ${freshLine(usedTails, MILD_TAILS, name + link.to + link.kind)}`
      : award && `${best ? "" : `이번 ${played}판 동안 `}${award.stat}입니다. ${freshLine(usedTails, award.lines, name + award.stat)}`;
    const praise = [best && freshLine(usedTails, MILD_BEST, name + highlight).replace("{n}", best[1]).replace("{game}", best[2]).replace("{stat}", best[3]), team].filter(Boolean).join(" ");
    return praise ? [[name, praise]] : [];
  }));
}

function relationTopic(links: SquadRelations, used: ReadonlySet<string>): string {
  for (const link of links) {
    const {kind, from, to, matches, count} = link;
    if (count < 2) continue;
    if (kind === "focus") {
      return `관측 ${matches}판에서 ${from}·${to} 둘이 5초 안에 같은 적을 때린 게 ${count}번. ${pickVariant(FOCUS_TAILS, `${from}${to}${matches}:${count}`)}`;
    }
    if (kind === "revive" && !used.has(`revive:${from}:${to}`)) {
      const reverse = links.find(r => r.kind === kind && r.from === to && r.to === from && !used.has(`revive:${to}:${from}`));
      if (reverse) return `${from}·${to} 둘이 서로 ${count}번, ${reverse.count}번 살려 줬어. 다음 판엔 둘 다 서서 끝내 보자.`;
    }
  }
  return "";
}
