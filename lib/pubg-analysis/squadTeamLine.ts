import { UNSUPPORTED_PLAY_INTENT } from "./aiCoachingQuality";
import { hasUnsupportedSummaryInference } from "./aiSummaryJudgment";
import { hasUnsupportedSquadAbility } from "./squadAiPolicy";
import { pickVariant, squadCloserSeed, type SquadPunchline } from "./squadPunchlines";
import { squadCountLeader, squadHero, type SquadReview } from "./squadReview";

type Style = "spicy" | "mild";
type Topic = "win" | "rank" | "revive" | "trade" | "smoke" | "down" | "knock" | "assist" | "kill";
type TeamLineMaterial = { topic: Topic; fact: string; name?: string; expect?: RegExp; conflict?: RegExp };

const LACKING = /없|못|안\s|부족|느리|느려|늦|실패|외면|아끼|아껴/u;
const TOPICS: readonly [Topic, RegExp][] = [
  ["win", /치킨|우승|챔피언/u], ["rank", /순위|등수|시상대/u], ["revive", /소생|부활|살리|살려|살렸|살린|일으켜|일으키|일으킨|구급|응급/u],
  ["trade", /복수|갚|백업/u], ["smoke", /연막/u], ["assist", /어시|도움/u], ["kill", /킬|처치/u],
];
const DOWN = /눕|누웠|누워|누운|기절|쓰러|바닥/u;
// 비유는 반대말 없이도 기록을 뒤집을 수 있다. 재료마다 같은 방향의 표현(expect)이 있고 반대 표현(conflict)이 없을 때만 인정한다.
// 속도는 복수 성공률이 아니라 백업 속도 기록이 있을 때만 말할 수 있다.
const TEAM_MATERIALS: Record<string, { topic: Topic; expect?: RegExp; conflict?: RegExp }> = {
  wins_some: { topic: "win", expect: /먹었|먹은|먹어\s?본|맛|챙겼|챙긴|땄|거뒀|성공|단골|아는|확실|인정/u, conflict: /없|못|아직|굶|언제|구경|간판|냄새|멀|만\s/u },
  wins_zero: { topic: "win", expect: /없|못|아직|언제|간판|구경|냄새|멀|메뉴판|비었|텅|미루|기다리|굶|안\s|다음/u, conflict: /(?<!못\s?)(?:먹었|먹은|챙겼|땄|거뒀|우승했)|맛집|단골|아는|확실|인정|성공/u },
  best_rank_top: { topic: "rank", conflict: LACKING },
  revive_high: { topic: "revive", conflict: LACKING },
  smoke_rescue_high: { topic: "smoke", conflict: LACKING },
  trade_rate_high: { topic: "trade", expect: /잘|확실|꼬박|챙기|챙긴|챙겨|끝까지|사이다|시원|든든|성공|맛집|갚아|갚는|갚네/u, conflict: /없|못|안\s|부족|느리|느려|늦|실패|빠르|빨라|빠른|배송/u },
  trade_rate_low: { topic: "trade", expect: /없|못|안\s|다음|미루|미뤄|밀렸|넘어가|감감|답장|잊|까먹|싱겁|드물|부족/u, conflict: /확실|사이다|든든|빠르|빨라|빠른|늦|느리|느려|꼬박|깔끔|맛집/u },
  backup_fast: { topic: "trade", expect: /빠르|빨라|빠른|번개|배송|칼같|바로|금방|신속/u, conflict: LACKING },
  backup_slow: { topic: "trade", expect: /늦|느리|느려|느린|오래|한참|까먹|식겠|기다리|길/u, conflict: /빠르|빨라|빠른|신속|칼같|번개|즉시|바로|없|못|안\s/u },
  knocks_many: { topic: "down", expect: /자주|많|친하|친한|친해|단골|익숙|줄줄이|너무|바쁘/u, conflict: /드물|적[네어다게]|안\s|거의|모르|낯/u },
  knocks_few: { topic: "down", expect: /드물|적[네어다게은]|안\s|거의|모르|서운|심심|낯/u, conflict: /자주|많|단골|친하|친한|친해|익숙/u },
};

/** 한줄평에 쓸 수 있는 기록. 착한맛에는 아쉬운 기록을 넘기지 않는다. */
export function squadTeamLineMaterials(punchlines: readonly SquadPunchline[], review: SquadReview | undefined, style: Style): TeamLineMaterial[] {
  const materials = punchlines.flatMap((item): TeamLineMaterial[] =>
    TEAM_MATERIALS[item.id] && (style === "spicy" || item.kind === "hype") ? [{ ...TEAM_MATERIALS[item.id], fact: item.fact }] : []);
  const members = review?.members ?? [];
  for (const [key, topic, label] of [["knocks", "knock", "적 기절"], ["assists", "assist", "어시스트"], ["revives", "revive", "소생"]] as const) {
    const leader = squadCountLeader(members, key);
    if (leader) materials.push({ topic, name: leader.name, fact: `${leader.name}: ${label} ${leader[key]}회 팀 최다`, conflict: LACKING });
  }
  const hero = squadHero(members);
  if (hero) materials.push({ topic: "kill", name: hero.name, fact: `${hero.name}: 한 경기 최다 킬, ${hero.game} ${hero.kills}킬`, conflict: LACKING });
  return materials;
}

const ANGLES = {
  spicy: ["일상 장면에 빗댄 비유", "친구에게 툭 던지는 질문", "끝에서 뒤집히는 반전", "예고편 자막 같은 한 줄", "단톡방에서 놀리는 한마디", "중계석에서 튀어나온 감탄", "가게 후기 같은 한 줄", "다음 판을 거는 내기"],
  mild: ["일상 장면에 빗댄 비유", "팀원에게 건네는 고마운 인사", "사진첩에 적는 한 줄", "다음 판이 기다려지는 응원", "곁에서 지켜본 사람의 감탄", "편지의 마지막 문장"],
} as const;

/** 같은 경기 묶음이면 같은 지시가 나오고, 새 경기가 더해지면 문장의 방향이 바뀐다. */
export function squadTeamLinePrompt(materials: readonly TeamLineMaterial[], style: Style,
  input: Parameters<typeof squadCloserSeed>[0], names: readonly string[]): string {
  if (!materials.length) return `[TEAM LINE]\nOutput an empty string ("") for teamLine.`;
  return `[TEAM LINE]
teamLine is the closing line shown on the share card. Write it yourself in fresh, natural spoken Korean from one or two of these records only:
${materials.map(({ fact }) => `- ${fact}`).join("\n")}
Angle for this team: ${pickVariant(ANGLES[style], squadCloserSeed(input, names))}
- One or two short sentences, 10 to 70 characters in total, ${style === "spicy" ? "every sentence in 반말, teasing the record like a close friend" : "every sentence in warm 존댓말, never teasing"}.
- Name the topic of the record you use (${style === "spicy" ? "치킨, 소생, 복수, 연막, 기절, 어시스트, 킬" : "치킨, 소생, 복수, 연막, 어시스트, 킬"}) so readers know what it is about.
- State the direction of the record plainly: a good record must read as good and a lacking record as lacking.
- Do NOT write any digit, count, English word, quote mark or emoji. The card already shows the numbers.
- Use a nickname only for the record listed under that nickname, one nickname per clause. Records without a nickname belong to the whole team.
- Do NOT add an action, reason, intent, feeling, place or skill that is not in the records. Do NOT insult a person.
- Do NOT copy a 한마디 or a sentence from another field, and avoid report words and stock praise such as 데이터, 지표, 평균, 분석, 시너지, 환상의 호흡, 최고의 팀워크, 앞으로가 기대.`;
}

const UNSUPPORTED = [
  // 뜻을 한 줄로 확인할 수 없는 수량과 단정
  /(?:두|세|네|다섯|여섯|일곱|여덟|아홉|열|몇)\s*(?:번|판|경기|명|킬|초|분|마리)|절반|한\s*번도|매번|매\s*판|항상|언제나|맨날|절대|무조건|전원|유일/u,
  // 기록에 없는 행동, 이유, 의도
  /일부러|욕심|겁|도망|숨어|숨었|포기|버리|버렸|방치|무시|소통|브리핑|오더|판단|운영|전략|작전|위치|거리|엄폐|자기장|차량|파밍|낙하|헬멧|탄약|저격|수류탄|때문|덕분|탓/u,
  // 딜 비중은 개인을 평가하는 근거로 쓰지 않는다
  /딜|피해량|데미지|대미지|화력|캐리|비중/u,
  /병신|새끼|멍청|바보|한심|쓰레기|노답|극혐|발컨|발로|트롤|민폐|짐짝|구멍|버스|무능|못하는\s*(?:팀|놈|애)|꺼져|닥쳐|죽어/u,
  // 돈 이야기에 빗댄 농담은 쓰지 않는다
  /영수증|보험|정산|청구|장부|더치페이|이자|지분|도장|치킨값|월급|배당/u,
  // 보고서 말투와 상투어
  /데이터|지표|수치|평균|분석|통계|측정|관측|효율|시너지|환상의|완벽|최고의|팀워크|찰떡|드림팀|화이팅|파이팅|앞으로가\s*기대|기대됩니다|인상적|돋보|발휘|트집|흠잡|나무랄/u,
];
const POLITE = /(?:니다|니까|요|죠)$/u;

/** 모델이 만든 한줄평을 기록과 대조한다. 하나라도 확인되지 않으면 null이고 호출한 쪽이 기존 문구를 쓴다. */
export function verifySquadTeamLine(value: unknown, materials: readonly TeamLineMaterial[], names: readonly string[], style: Style): string | null {
  if (typeof value !== "string" || !materials.length) return null;
  const line = value.trim();
  // 닉네임은 글자·숫자를 가리지 않으므로 자리표시로 바꾼 뒤 나머지 글자를 검사한다. 긴 이름부터 바꿔 짧은 이름이 끼어들지 않게 한다.
  const ordered = [...names].filter(Boolean).sort((a, b) => b.length - a.length);
  const text = ordered.reduce((current, name, index) => current.split(name).join(String.fromCharCode(0xE000 + index)), line);
  const plain = text.replace(/[\uE000-\uF8FF]/gu, "");
  if (plain.length < 10 || line.length > 90 || !/^[가-힣\s.,!?~…]+$/u.test(plain)) return null;
  if (UNSUPPORTED.some(pattern => pattern.test(plain)) || UNSUPPORTED_PLAY_INTENT.test(plain)
    || hasUnsupportedSummaryInference(plain) || hasUnsupportedSquadAbility(plain)) return null;
  const sentences = plain.split(/[.!?~…]+/u).map(sentence => sentence.trim()).filter(Boolean);
  if (sentences.length > 2 || sentences.some(sentence => POLITE.test(sentence) !== (style === "mild"))) return null;

  // 절마다 말하는 기록을 찾는다. 기록이 없는 절은 앞 절에 붙여 "살리지는 | 못했네"처럼 갈라진 부정을 놓치지 않는다.
  const topicsOf = (clause: string): Topic[] => {
    const found = TOPICS.filter(([, pattern]) => pattern.test(clause)).map(([topic]) => topic);
    // 소생과 복수는 기절을 전제로 하므로 함께 나온 기절·처치는 따로 확인하지 않는다.
    if (found.includes("revive") || found.includes("trade")) return found.filter(topic => topic !== "kill");
    return DOWN.test(clause) && !found.includes("smoke") ? [...found, /적|상대|놈/u.test(clause) ? "knock" : "down"] : found;
  };
  const clauses: string[] = [];
  for (const part of text.split(/(?<=지만|데|반면|[가-힣]고|[가-힣]면)\s|[,.!?~…]+\s*/u).filter(Boolean)) {
    if (clauses.length && !topicsOf(part).length && !/[\uE000-\uF8FF]/u.test(part)) clauses[clauses.length - 1] += ` ${part}`;
    else clauses.push(part);
  }
  const supported = clauses.every((clause, index) => {
    const topics = topicsOf(clause);
    const mentioned = [...clause.matchAll(/([\uE000-\uF8FF])\s*(를|을|한테|에게)?/gu)];
    if (!topics.length) return index === 0 && clauses.length > 1 && !mentioned.length;
    // 두 사람이 함께 나오거나 도움을 받은 쪽이면 누가 한 기록인지 확인할 수 없다.
    if (mentioned.length > 1 || mentioned[0]?.[2]) return false;
    const name = mentioned[0] && ordered[mentioned[0][1].charCodeAt(0) - 0xE000];
    return topics.every(topic => materials.some(item => item.topic === topic && item.name === name && (item.expect?.test(clause) ?? true) && !item.conflict?.test(clause)));
  });
  return supported ? line : null;
}
