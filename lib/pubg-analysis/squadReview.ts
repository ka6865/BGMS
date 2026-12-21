import { summarizeSquadLinks, type SquadRelations } from "./squadLinks";
import { MAP_NAMES } from "./constants";
import type { SquadCauseScene } from "./squadCauseScenes";
import { normalizeName } from "./utils";

type Member = { name?: string; DBNOs?: number; assists?: number; timeSurvived?: number };
type Match = { matchId?: string; winPlace?: number; fullResult: { team?: Member[] } };
type Scene = Pick<SquadCauseScene, "type" | "confidence" | "mapName" | "displayTime">;

// 장면의 실제 관측 범위만 사용한다. 연막의 효과나 전원 사망 여부는 알 수 없다.
const scenes = {
  team_collapse: ["30초 안에 전원이 기절 또는 사망", "단체로 눕는 데 합 맞추지 말고, 첫 기절 직전에 어디로 빠질 수 있었는지 찍어 봐."],
  revive_save: ["기절 후 15초 안에 근처 연막, 30초 안에 소생 성공", "이건 다시 볼 만하다. 연막이 실제로 시야를 끊었는지 상대 각도에서 확인해 봐."],
  recall_recovery: ["사망 이후 리콜 또는 복귀 기록", "엔딩 크레딧 올라가다 말았네. 복귀 직후 어디서 다시 합류할 수 있었어?"],
  clutch_recovery: ["여러 아군의 기절·사망 기록 뒤 소생 또는 복귀", "로비행 취소 버튼을 찾았네. 다시 싸울 여유는 어디서 났는지 돌려 봐."],
  focus_fire_success: ["10초 안에 서로 다른 적에게 피해 기록", "딜량표 말고 적 위치를 봐. 같은 상대부터 노릴 각도 있었어?"],
};

export function buildSquadReview(matches: Match[], names: string[], events: Scene[]) {
  const scene = events.find(e => e.confidence !== "low" && Object.hasOwn(scenes, e.type)
    && Object.hasOwn(MAP_NAMES, e.mapName) && /^\d+:[0-5]\d$/.test(e.displayTime));
  const replay = scene ? scenes[scene.type as keyof typeof scenes] : null;
  const clip = scene && replay ? { fact: `${MAP_NAMES[scene.mapName]} ${scene.displayTime} · ${replay[0]}`, question: replay[1] } : null;
  const rows = matches.map(match => {
    const team = match.fullResult.team ?? [];
    return { rank: match.winPlace, members: names.map(name => team.find(m => normalizeName(m.name ?? "") === normalizeName(name))) };
  });
  const members = names.map((name, index) => {
    const records = rows.map(row => row.members[index]);
    const total = (key: "DBNOs" | "assists") => {
      const values = records.map(m => m?.[key]);
      return values.every((v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0)
        ? values.reduce((sum, value) => sum + value, 0) : null;
    };
    const times = records.map(m => m?.timeSurvived).filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0);
    return { name, knocks: total("DBNOs"), assists: total("assists"), played: times.length, survived: times.filter(t => t >= 300).length };
  });
  // 같은 조합 전원의 생존 시간이 있는 판만 비교한다. 리콜이 있어도 연속 생존으로 해석하지 않는다.
  const early = rows.flatMap(({rank, members}) => {
    const times = members.map(m => m?.timeSurvived);
    if (!rank || !Number.isInteger(rank) || rank < 1 || members.length < 2 ||
      !times.every((t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0)) return [];
    return [{ won: rank === 1, short: times.some(t => t < 300) }];
  });
  const wins = early.filter(r => r.won), others = early.filter(r => !r.won);
  const comparison = wins.length >= 3 && others.length >= 3
    ? `생존 시간이 5분 미만인 팀원이 나온 판은 우승 ${wins.length}판 중 ${wins.filter(r => r.short).length}판, 비우승 ${others.length}판 중 ${others.filter(r => r.short).length}판` : "";
  const links = summarizeSquadLinks(matches.map(({matchId, fullResult}) => ({matchId: matchId ?? "", fullResult})), names);
  return { members, clip, comparison, links };
}

export type SquadReview = ReturnType<typeof buildSquadReview>;

export function squadContributions({ members, links }: SquadReview) {
  const praise = new Map<string, string>();
  const leader = (key: "knocks" | "assists") => {
    if (members.length < 2 || members.some(m => m[key] === null)) return;
    const sum = members.reduce((total, m) => total + m[key]!, 0);
    if (sum < 10) return;
    return members.find(m => m[key]! >= 3 && members.every(other => other === m || m[key]! > other[key]!));
  };
  const knocks = leader("knocks"), assists = leader("assists");
  if (knocks) praise.set(knocks.name, `적 기절 ${knocks.knocks}회로 팀 최다. 상대팀 포복 훈련 교관이 여기 있었네.`);
  if (assists) praise.set(assists.name, assists === knocks
    ? `적 기절 ${knocks.knocks}회에 어시스트 ${assists.assists}회, 둘 다 팀 최다. 주연이랑 조연 출연료를 다 받아 가네.`
    : `어시스트 ${assists.assists}회로 팀 최다. 킬로그만 들고 자랑하는 놈 있으면 어시스트 장부부터 펼쳐라.`);
  // 한 보고서에서 같은 장면을 반복하지 않도록 개인별로 한 가지 관계만 강조한다.
  const highlighted = new Set<string>();
  for (const {from, to, kind, count, matches} of links) {
    if (kind === "focus" || count < 2 || highlighted.has(from)) continue;
    highlighted.add(from);
    const line = {
      revive: `${to} 소생 ${count}회. 이쯤 되면 구급상자에 단골 도장도 넣어 다녀라.`,
      trade: `${to}를 눕힌 적을 30초 안에 잡은 게 ${count}회. 킬로그에 복수 대행업체 차렸냐?`,
      smoke: `${to} 기절 뒤 네가 근처에서 연막을 쓰고 소생까지 이어진 장면이 ${count}건. 리플레이에서 그 연막이 누구 시야를 가렸나 보자.`,
    }[kind];
    praise.set(from, [praise.get(from), `관측 ${matches}판에서 ${line}`].filter(Boolean).join(" "));
  }
  const pair = relationTopic(links) || (knocks && assists && knocks !== assists
    ? `기절 최다는 ${knocks.name}, 어시스트 최다는 ${assists.name}. 둘이 같은 적을 때린 장면도 있었는지 킬로그 맞춰 봐.` : "");
  return { praise, pair };
}


function relationTopic(links: SquadRelations): string {
  for (const link of links) {
    const {kind, from, to, matches, count} = link;
    if (count < 2) continue;
    if (kind === "focus") {
      return `관측 ${matches}판에서 ${from}·${to} 둘이 5초 안에 같은 적에게 총을 맞힌 구간이 ${count}번. 상대 입장에선 청구서가 두 장씩 날아오네. 첫 탄은 누가 열었어?`;
    }
    if (kind === "revive") {
      const reverse = links.find(r => r.kind === kind && r.from === to && r.to === from);
      if (reverse) return `관측 ${matches}판 소생 장부는 ${from} → ${to} ${count}회, 반대 방향 ${reverse.count}회. 다음 판엔 둘 다 서서 끝내 볼래?`;
    }
  }
  return "";
}
