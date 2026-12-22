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

// 맵 이야기와 개인 최고 기록은 AI 캐시 키에 들어간다. 원문은 그대로 두고 화면에 내보낼 때만 끝 문장을 바꾼다.
const REPORT_TAILS: readonly (readonly string[])[] = [
  ["두 판 다 네가 한 거 맞지?", "이 두 판, 같은 계정 맞지?", "두 판 사이에 손이 바뀌었냐?", "한 판은 주연, 한 판은 관객이었네."],
  ["같은 팀 맞냐?", "팀이 둘인 줄 알았네.", "둘 중 어느 쪽이 본캐냐?", "두 판을 섞어 놓으면 우리도 다른 팀인 줄 알겠다."],
];
export function varyReportTail(text: string): string {
  const tails = REPORT_TAILS.find(([fixed]) => text.endsWith(fixed));
  return tails ? text.slice(0, -tails[0].length) + pickVariant(tails, text) : text;
}

// 공동 1위와 개인별 관계는 한 보고서에 최대 네 번 나온다. 겹치지 않게 네 개씩 둔다.
const KNOCK_QUIPS = [
  "상대팀 바닥 체험은 네가 다 시켜 줬네.", "상대팀 무릎은 네가 다 접어 놨네.",
  "네 앞에만 서면 다들 낮은 포복이네.", "상대팀 바닥 청소 담당은 네가 뽑았네.",
];
const ASSIST_QUIPS = [
  "킬 자랑하는 팀원 있으면 어시스트부터 보여 줘.", "남의 킬에 네 지분이 제일 많네.",
  "밥상은 네가 차리고 숟가락은 팀원이 들었네.", "킬로그 뒤의 공범 명단엔 네 이름이 제일 많아.",
];
const SHARED_ASSIST_QUIPS = [
  "킬 자랑할 때 네 이름도 같이 불러 달라 그래.", "팀원 킬에 네 도장도 찍혀 있네.",
  "킬 정산할 땐 네 몫부터 떼 달라 그래.", "남의 킬에 숟가락 얹은 게 아니라 밥상을 같이 차렸네.",
];
const REVIVE_QUIPS = [
  "팀원들아, 얘한테 구상 좀 챙겨 줘라. 너희 살리느라 바쁘잖아.", "이 팀 부활 버튼은 네가 들고 있네.",
  "팀원들 일으켜 세우느라 허리 나가겠다.", "구급상자값은 팀원들한테 청구해.",
];

function pickAwards(members: ReviewMember[]): Award[] {
  if (members.length < 2) return [];
  const awards: Award[] = [];
  const tied: Award[] = [];
  const used = new Set<string>();
  const give = (member: ReviewMember | undefined, title: string, stat: string, quip: string) => {
    if (member && !awards.some(a => a.name === member.name)) awards.push({ name: member.name, title, stat, quip });
  };
  const countAward = (key: "knocks" | "assists" | "revives", label: string, title: string, quips: readonly string[]) => {
    if (members.some(m => m[key] === null)) return;
    const values = members.map(m => m[key]!);
    const max = Math.max(...values);
    if (max < (key === "revives" ? 2 : 3) || values.reduce((a, b) => a + b, 0) < (key === "revives" ? 3 : 10)) return;
    const leaders = members.filter(m => m[key] === max);
    if (leaders.length === 1) return give(leaders[0], title, `${label} ${max}회 팀 최다`, freshLine(used, quips, leaders[0].name + key + max));
    for (const member of leaders) {
      const stat = `${label} ${max}회 공동 1위`;
      const quip = freshLine(used, key === "assists" ? SHARED_ASSIST_QUIPS : quips, member.name + key + max);
      tied.push({ name: member.name, title: key === "assists" ? "킬로그 공동 저작권자" : title, stat, quip: `${stat}. ${quip}` });
    }
  };
  countAward("knocks", "적 기절", "포복 훈련 교관", KNOCK_QUIPS);
  countAward("assists", "어시스트", "어시스트 장부 관리인", ASSIST_QUIPS);
  countAward("revives", "소생", "전담 구급대원", REVIVE_QUIPS);
  // 경기 수가 같아야 평균 생존 시간을 비교한다. 1분 넘게 차이 날 때만 상을 준다.
  if (members.every(m => m.played >= 5 && m.played === members[0].played && m.avgSurvival !== null)) {
    const survivor = members.find(m => members.every(other => other === m || m.avgSurvival! > other.avgSurvival! + 60));
    give(survivor, "끝까지 살아남기", `평균 생존 ${clock(survivor?.avgSurvival ?? 0)} 팀 최장`, "팀원들아, 오래 사는 법은 얘한테 물어봐.");
  }
  // 딜과 킬 비중이 모두 n분의 1에 3%p 이내면 "인간 더치페이"다. 팀 킬이 적으면 비중이 흔들려 보지 않는다.
  const teamKills = members.every(m => m.kills !== null) ? members.reduce((a, m) => a + m.kills!, 0) : 0;
  const teamDamage = members.every(m => m.damage !== null) ? members.reduce((a, m) => a + m.damage!, 0) : 0;
  if (members.length >= 3 && teamKills >= 10 && teamDamage > 0) {
    const fair = 100 / members.length;
    const even = members.map(m => ({ m, d: Math.round(m.damage! / teamDamage * 100), k: Math.round(m.kills! / teamKills * 100) }))
      .filter(({ d, k }) => Math.abs(d - fair) <= 3 && Math.abs(k - fair) <= 3)
      .sort((a, b) => Math.abs(a.d - a.k) - Math.abs(b.d - b.k))[0];
    if (even) give(even.m, "인간 더치페이", `딜 ${even.d}%, 킬 ${even.k}%`, "딜도 킬도 딱 네 몫이네. 회식비 정산도 너한테 맡기자.");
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
    "{to} 소생 {n}회. 구급상자에 {to} 전용 단골 도장 찍어 줘라.",
    "{to} {n}번 일으켜 세웠네. 이쯤 되면 둘이 보험 하나로 묶어.",
    "{to} 소생 {n}회. 다음 치킨값은 {to} 앞으로 달아 두자.",
    "{to} {n}번 살려 냈네. 생명의 은인 대접은 받고 다니냐?",
  ],
  trade: [
    "{to} 눕힌 적을 30초 안에 잡은 게 {n}회. 복수 대행업체 사장님 오셨다.",
    "{to} 건드린 놈은 {n}번이나 바로 정산당했어. {to}한텐 경호원이 붙어 있네.",
    "{to} 눕힌 적을 30초 안에 잡은 게 {n}회. 팀원 눕힌 놈한테 관전석까지 같이 가자고 했냐?",
    "{to} 눕힌 적한테 30초 안에 {n}번 갚아 줬네. 이자 붙기 전에 끝냈어.",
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
  "한 명한테 영수증을 두 장 끊어 줬네. 다음에도 계산은 둘이 같이 하자.",
];

export function squadContributions({ members, links }: SquadReview) {
  const praise = new Map<string, string>();
  const awards = pickAwards(members);
  for (const award of awards) praise.set(award.name, `${award.title}. ${award.quip}`);
  for (const member of members) {
    if (member.highlight) praise.set(member.name, [praise.get(member.name), varyReportTail(member.highlight)].filter(Boolean).join(" "));
  }
  // 한 보고서에서 같은 관계를 두 번 말하지 않도록 개인별로 한 가지 관계만 강조하고, 쓴 관계는 팀 화제에서 뺀다.
  const highlighted = new Set<string>();
  const used = new Set<string>();
  const usedLines = new Set<string>();
  for (const {from, to, kind, count, matches} of links) {
    if (kind === "focus" || count < 2 || highlighted.has(from)) continue;
    highlighted.add(from);
    used.add(`${kind}:${from}:${to}`);
    const line = freshLine(usedLines, RELATION_LINES[kind], from + to + kind)
      .replaceAll("{to}", () => to).replaceAll("{n}", String(count));
    praise.set(from, [praise.get(from), `관측 ${matches}판 기준 ${line}`].filter(Boolean).join(" "));
  }
  const knocks = awards.find(a => a.title === "포복 훈련 교관"), assists = awards.find(a => a.title === "어시스트 장부 관리인");
  const pair = relationTopic(links, used) || (knocks && assists
    ? `다음 판은 "${knocks.name} 눕히고 ${assists.name} 마무리" 콤보로 가 보자.` : "");
  return { praise, pair, awards: awards.map(({ name, title, stat }) => ({ name, title, stat })) };
}

const MILD_RELATIONS = {
  revive: "{to} 님을 {n}번 소생했습니다.",
  trade: "{to} 님을 기절시킨 적을 30초 안에 {n}번 처치했습니다.",
  smoke: "{to} 님이 기절한 뒤 근처 연막과 소생까지 이어진 장면이 {n}번 있었습니다.",
} as const;
const MILD_TAILS = ["팀을 챙긴 고마운 기록입니다.", "팀원에게 힘이 되는 기록입니다.", "팀워크가 보이는 기록입니다.", "다음 경기에서도 이어 가면 좋겠습니다."];

/** 착한맛 개인 칭찬. 최고 경기와 팀원을 도운 기록(없으면 팀 최다 기록)만 쓰고, 근거가 없는 팀원은 넣지 않는다. */
export function squadMildPraise({ members, links }: SquadReview): Map<string, string> {
  const awards = pickAwards(members);
  const usedTails = new Set<string>();
  return new Map(members.flatMap(({ name, highlight, played }): Array<[string, string]> => {
    // 반전(0킬 0딜) 문장은 놀림이라 최고 기록 문장만 쓴다.
    const best = /^(이번 \d+판 최고 기록은 .+?)에서 (\d+킬|피해량 \d+)\./u.exec(highlight);
    const link = links.find(({ from, kind, count }) => from === name && kind !== "focus" && count >= 2);
    // 딜·킬 비중으로 주는 상은 칭찬 근거로 쓰지 않는다.
    const award = awards.find(item => item.name === name && !item.stat.includes("%"));
    const team = link && link.kind !== "focus"
      ? `관측 ${link.matches}판에서 ${MILD_RELATIONS[link.kind].replace("{to}", () => link.to).replace("{n}", String(link.count))} ${freshLine(usedTails, MILD_TAILS, name + link.to + link.kind)}`
      : award && `이번 ${played}판 기준 ${award.stat.replace(/(회|초) (팀|공동)/gu, "$1로 $2")}입니다.`;
    const praise = [best && `${best[1]}의 ${best[2]}입니다.`, team].filter(Boolean).join(" ");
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
