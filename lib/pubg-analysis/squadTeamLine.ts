import { UNSUPPORTED_PLAY_INTENT } from "./aiCoachingQuality";
import { hasUnsupportedSummaryInference } from "./aiSummaryJudgment";
import { hasUnsupportedSquadAbility } from "./squadAiPolicy";
import { type SquadCardEvidence, pickVariant, squadCloserSeed, winlessCardCount, type SquadPunchline } from "./squadPunchlines";
import { squadCountLeader, squadHero, type SquadReview } from "./squadReview";

type Style = "spicy" | "mild";
type Topic = "win" | "rank" | "revive" | "trade" | "smoke" | "down" | "knock" | "assist" | "kill";
type TeamLineMaterial = { topic: Topic; cue: string; name?: string; expect?: RegExp; conflict?: RegExp };

const LACKING = /없|못|안\s|부족|느리|느려|늦|실패|외면|아끼|아껴/u;
const TOPICS: readonly [Topic, RegExp][] = [
  ["win", /치킨|우승|챔피언/u], ["rank", /순위|등수|시상대/u], ["revive", /소생|부활|살리|살려|살렸|살린|일으켜|일으키|일으킨|구급|응급/u],
  ["trade", /복수|갚|백업/u], ["smoke", /연막/u], ["assist", /어시|도움/u], ["kill", /킬|처치/u],
];
const DOWN = /눕|누웠|누워|누운|기절|쓰러|바닥/u;
// 비유는 반대말 없이도 기록을 뒤집을 수 있다. 재료마다 같은 방향의 표현(expect)이 있고 반대 표현(conflict)이 없을 때만 인정한다.
// 속도는 기절 후 대응이 아니라 백업 속도 기록이 있을 때만 말할 수 있다.
const TEAM_MATERIALS: Record<string, { topic: Topic; cue: string; expect?: RegExp; conflict?: RegExp }> = {
  wins_some: { topic: "win", cue: '치킨을 먹어 본 팀이다. "맛, 먹었다, 챙겼다" 같은 말로 이룬 기록임을 드러낸다', expect: /먹었|먹은|먹어\s?본|맛|챙겼|챙긴|땄|거뒀|성공|단골|아는|확실|인정/u, conflict: /없|못|아직|굶|언제|구경|간판|냄새|멀|만\s/u },
  wins_zero: { topic: "win", cue: '치킨을 아직 못 먹은 팀이다. "아직, 못, 구경" 같은 말로 이루지 못한 기록임을 드러낸다', expect: /없|못|아직|언제|간판|구경|냄새|멀|메뉴판|비었|텅|미루|기다리|굶|안\s|다음/u, conflict: /(?<!못\s?)(?:먹었|먹은|챙겼|땄|거뒀|우승했)|맛집|단골|아는|확실|인정|성공/u },
  best_rank_top: { topic: "rank", cue: '높은 순위까지 올라가 본 팀이다', conflict: LACKING },
  smoke_rescue_high: { topic: "smoke", cue: '연막으로 팀원을 잘 구해 내는 팀이다', conflict: LACKING },
  knock_response_high: { topic: "trade", cue: '누운 팀원을 살리거나 복수를 잘 해내는 팀이다. "확실, 끝까지, 챙긴다" 같은 말을 쓰고 속도는 말하지 않는다', expect: /잘|확실|꼬박|챙기|챙긴|챙겨|끝까지|사이다|시원|든든|성공|맛집|갚아|갚는|갚네/u, conflict: /없|못|안\s|부족|느리|느려|늦|실패|빠르|빨라|빠른|배송/u },
  fight_balance_high: { topic: "knock", cue: '누운 횟수보다 상대를 눕힌 횟수가 많은 팀이다', conflict: LACKING },
  backup_fast: { topic: "trade", cue: '팀원의 복수가 빠른 팀이다. "빠르다, 금방, 바로" 같은 말을 쓴다', expect: /빠르|빨라|빠른|번개|배송|칼같|바로|금방|신속/u, conflict: LACKING },
  backup_slow: { topic: "trade", cue: '팀원의 복수가 느린 팀이다. "늦다, 오래, 기다리다" 같은 말을 쓴다', expect: /늦|느리|느려|느린|오래|한참|까먹|식겠|기다리|길/u, conflict: /빠르|빨라|빠른|신속|칼같|번개|즉시|바로|없|못|안\s/u },
  knocks_many: { topic: "down", cue: '우리 팀이 자주 눕는 팀이다. "자주, 너무, 친하다" 같은 말을 쓴다', expect: /자주|많|친하|친한|친해|단골|익숙|줄줄이|너무|바쁘/u, conflict: /드물|적[네어다게]|안\s|거의|모르|낯/u },
  knocks_few: { topic: "down", cue: '우리 팀이 잘 눕지 않는 팀이다. "드물다, 서운하다, 낯설다" 같은 말을 쓴다', expect: /드물|적[네어다게은]|안\s|거의|모르|서운|심심|낯/u, conflict: /자주|많|단골|친하|친한|친해|익숙/u },
};

/** 한줄평에 쓸 수 있는 기록. 착한맛에는 아쉬운 기록을 넘기지 않는다. */
export function squadTeamLineMaterials(punchlines: readonly SquadPunchline[], review: SquadReview | undefined, style: Style,
  evidence?: SquadCardEvidence): TeamLineMaterial[] {
  const materials = punchlines.flatMap((item): TeamLineMaterial[] =>
    (item.id !== "wins_zero" || (evidence && winlessCardCount(evidence))) && TEAM_MATERIALS[item.id] && (style === "spicy" || item.kind === "hype") ? [TEAM_MATERIALS[item.id]] : []);
  const members = review?.members ?? [];
  for (const [key, topic, label] of [["knocks", "knock", "상대를 가장 많이 눕힌 사람"], ["assists", "assist", "어시스트가 가장 많은 사람"], ["revives", "revive", "팀원을 가장 많이 살린 사람"]] as const) {
    const leader = squadCountLeader(members, key);
    if (leader) materials.push({ topic, name: leader.name, cue: `${leader.name}: 이 팀에서 ${label}이다`, conflict: LACKING });
  }
  const hero = squadHero(members);
  if (hero) materials.push({ topic: "kill", name: hero.name, cue: `${hero.name}: 한 경기 킬 최고 기록의 주인이다`, conflict: LACKING });
  return materials;
}

const ANGLES = {
  spicy: ["일상 장면에 빗댄 비유", "친구에게 툭 던지는 질문", "끝에서 뒤집히는 반전", "예고편 자막 같은 한 줄", "단톡방에서 놀리는 한마디", "중계석에서 튀어나온 감탄", "가게 후기 같은 한 줄", "다음 판을 거는 내기"],
  mild: ["일상 장면에 빗댄 비유", "팀원에게 건네는 고마운 인사", "사진첩에 적는 한 줄", "다음 판이 기다려지는 응원", "곁에서 지켜본 사람의 감탄", "편지의 마지막 문장"],
} as const;

const CANDIDATE_COUNT = 3;
const TOPIC_WORDS: Record<Topic, string> = { win: '"치킨"', rank: '"순위"', revive: '"살리다" 또는 "소생"', trade: '"복수"', smoke: '"연막"', down: '"바닥" 또는 "눕다"', knock: '"상대"와 "눕다"', assist: '"어시스트"', kill: '"킬"' };
const rotate = <T,>(items: readonly T[], seed: string): T[] => {
  const start = Number(pickVariant(items.map((_, index) => String(index)), seed));
  return [...items.slice(start), ...items.slice(0, start)];
};

/**
 * 후보마다 재료 하나와 각도 하나를 정해 준다. 수치를 베끼지 않도록 재료에는 숫자를 넣지 않는다.
 * 같은 경기 묶음이면 같은 지시가 나오고, 새 경기가 더해지면 배정이 바뀐다.
 */
export function squadTeamLinePrompt(materials: readonly TeamLineMaterial[], style: Style,
  input: Parameters<typeof squadCloserSeed>[0], names: readonly string[]): string {
  if (!materials.length) return "[한줄평 후보]\nteamLines에는 빈 배열 []을 출력한다.";
  const seed = squadCloserSeed(input, names);
  const picked = rotate(materials, `${seed}|material`), angles = rotate(ANGLES[style], `${seed}|angle`);
  return `[한줄평 후보]
teamLines는 공유 카드에 크게 실리는 한줄평이다. 아래 배정대로 서로 다른 후보를 정확히 ${CANDIDATE_COUNT}개 쓴다. 이 칸에는 앞의 수치 인용, 분석 범위, 한마디 규칙을 적용하지 않고 아래 규칙만 따른다.
${Array.from({ length: CANDIDATE_COUNT }, (_, index) => {
    const item = picked[index % picked.length];
    return `후보 ${index + 1}
- 재료: ${item.cue}
- 꼭 넣을 말: ${item.name ? `"${item.name}", ` : ""}${TOPIC_WORDS[item.topic]}
- 쓰는 방식: ${angles[index]}`;
  }).join("\n")}
규칙
1. 후보 하나에는 배정된 재료 하나만 쓴다. 다른 재료를 섞거나 비교하지 않는다. 팀원 이름은 꼭 넣을 말에 있을 때만 그대로 쓰고, 이름 앞에 "닉네임"이라는 말을 붙이지 않는다.
2. ${style === "spicy" ? "친한 친구를 놀리는 반말로 쓴다. 모든 문장을 ~네, ~냐, ~다, ~자처럼 끝낸다. 사람을 비하하지 않는다." : "따뜻한 존댓말로 쓴다. 모든 문장을 ~습니다, ~네요, ~세요처럼 끝낸다. 놀리지 않는다."}
3. 한 문장이나 두 문장, 공백을 포함해 15자에서 50자로 쓴다. 닉네임을 뺀 글자는 한글과 마침표, 쉼표, 물음표, 느낌표만 쓴다.
4. 수량을 쓰지 않는다. 숫자는 물론 "한 번, 한 판, 두 명, 여러 번, 횟수, 매번, 항상"도 쓰지 않는다. 가장 많다는 기록이 전부 해냈다는 뜻은 아니므로 "전부, 모두, 모든, 싹, 다 살린다"도 쓰지 않는다. 수치는 카드에 이미 있다.
5. "덕분에, 때문에, 그래서 이겼다"처럼 원인을 말하지 않는다. 재료에 없는 행동, 의도, 성격, 실력, 장소도 말하지 않는다.
6. 돈 이야기와 "기록했습니다, 데이터, 평균, 분석, 시너지, 헌신, 최고의 팀워크, 환상의 호흡" 같은 보고서 말투와 상투어를 쓰지 않는다.
7. 다른 칸의 문장이나 한마디를 옮기지 않는다. 재료 설명을 그대로 베끼지 말고 새 비유나 장면으로 바꿔 쓴다.`;
}

const UNSUPPORTED = [
  // 뜻을 한 줄로 확인할 수 없는 수량과 단정
  /(?:한|두|세|네|여러|다섯|여섯|일곱|여덟|아홉|열|몇)\s*(?:번|판|경기|명|킬|초|분|마리)|절반|횟수|겨우|고작|매번|매\s*판|항상|언제나|맨날|절대|무조건|전원|유일/u,
  // 최다 기록이나 높은 비율은 전부 해냈다는 뜻이 아니다. "다시, 다음, 다 같이"는 막지 않는다
  /전부|모두|모든|모조리|몽땅|죄다|족족|빠짐없이|남김없이|하나도|(?<![가-힣])싹|(?<![가-힣])다(?=\s+(?!같이|함께)|살[리려렸]|일으|눕|구해|갚|잡)/u,
  // 기록에 없는 행동, 이유, 의도
  /일부러|욕심|겁|도망|숨어|숨었|포기|버리|버렸|방치|무시|소통|브리핑|오더|판단|운영|전략|작전|위치|거리|엄폐|자기장|차량|파밍|낙하|헬멧|탄약|저격|수류탄|때문|덕분|덕에|덕택|탓에|헌신|희생|노력|집중|침착/u,
  // 딜 비중은 개인을 평가하는 근거로 쓰지 않는다
  /딜|피해량|데미지|대미지|화력|캐리|비중/u,
  /병신|새끼|멍청|바보|한심|쓰레기|노답|극혐|발컨|발로|트롤|민폐|짐짝|구멍|버스|셔틀|노예|하인|심부름|따까리|시다바리|호구|무능|못하는\s*(?:팀|놈|애)|꺼져|닥쳐|죽어/u,
  // 돈 이야기에 빗댄 농담은 쓰지 않는다
  /지갑|영수증|보험|정산|청구|장부|더치페이|이자|지분|도장|치킨값|월급|배당/u,
  /숟가락|아메리카노|요리사|식사 시간/u,
  // 보고서 말투와 상투어
  /닉네임|기록했|기록하였|데이터|지표|수치|평균|분석|통계|측정|관측|효율|시너지|환상의|완벽|최고의|팀워크|찰떡|드림팀|화이팅|파이팅|앞으로가\s*기대|기대됩니다|인상적|돋보|발휘|트집|흠잡|나무랄/u,
];
const POLITE = /(?:니다|니까|요|죠)$/u;

/** 모델이 만든 한줄평을 기록과 대조한다. 하나라도 확인되지 않으면 null이고 호출한 쪽이 기존 문구를 쓴다. */
export function verifySquadTeamLine(value: unknown, materials: readonly TeamLineMaterial[], names: readonly string[], style: Style): string | null {
  if (typeof value !== "string" || !materials.length) return null;
  // 닉네임은 글자·숫자를 가리지 않으므로 자리표시로 바꾼 뒤 나머지 글자를 검사한다. 긴 이름부터 바꿔 짧은 이름이 끼어들지 않게 한다.
  const ordered = [...names].filter(Boolean).sort((a, b) => b.length - a.length);
  const masked = ordered.reduce((current, name, index) => current.split(name).join(String.fromCharCode(0xE000 + index)), value.trim());
  // 모델이 옮겨 적은 "닉네임" 라벨은 확인된 이름 바로 앞에 있을 때만 뗀다. 이름 안의 글자는 자리표시로 가려져 바뀌지 않는다.
  const text = masked.replace(/(?<![가-힣])닉네임\s+(?=[\uE000-\uF8FF])/gu, "");
  const line = text.replace(/[\uE000-\uF8FF]/gu, mark => ordered[mark.charCodeAt(0) - 0xE000]);
  const plain = text.replace(/[\uE000-\uF8FF]/gu, "");
  if (plain.length < 10 || line.length > 90 || !/^[가-힣\s.,!?~…]+$/u.test(plain)) return null;
  if (UNSUPPORTED.some(pattern => pattern.test(plain)) || UNSUPPORTED_PLAY_INTENT.test(plain)
    || hasUnsupportedSummaryInference(plain) || hasUnsupportedSquadAbility(plain)) return null;
  const sentences = plain.split(/[.!?~…]+/u).map(sentence => sentence.trim()).filter(Boolean);
  if (sentences.length > 2 || sentences.some(sentence => POLITE.test(sentence) !== (style === "mild"))) return null;

  // 한 문장에는 근거 하나만 인정한다. 소생과 복수는 기절을, 연막 구출은 소생을 전제로 하므로 함께 나온 말은 따로 세지 않는다.
  let topics = TOPICS.filter(([, pattern]) => pattern.test(text)).map(([topic]) => topic);
  if (topics.includes("smoke")) topics = topics.filter(topic => topic !== "revive");
  if (topics.includes("trade")) topics = topics.filter(topic => topic !== "kill");
  else if (DOWN.test(text)) {
    const enemy = /적|상대|놈/u.test(text);
    if (enemy || !(topics.includes("revive") || topics.includes("smoke"))) topics.push(enemy ? "knock" : "down");
  }
  const mentioned = [...text.matchAll(/([\uE000-\uF8FF])\s*님?\s*(를|을|한테|에게|께(?!서))?/gu)];
  // 두 사람이 함께 나오거나 도움을 받은 쪽이면 누가 한 기록인지 확인할 수 없다.
  if (topics.length !== 1 || new Set(mentioned.map(match => match[1])).size > 1 || mentioned.some(match => match[2])) return null;
  const name = mentioned[0] && ordered[mentioned[0][1].charCodeAt(0) - 0xE000];
  return materials.some(item => item.topic === topics[0] && item.name === name
    && (item.expect?.test(plain) ?? true) && !item.conflict?.test(plain)) ? line : null;
}

/** 새 응답은 후보 중 통과한 것 하나를 고르고, 캐시는 이미 고른 문장만 다시 확인한다. */
export function selectSquadTeamLine(raw: { teamLines?: unknown; teamLine?: unknown }, seed: string, verify: (value: unknown) => string | null): string | null {
  const candidates = Array.isArray(raw.teamLines) ? raw.teamLines.slice(0, CANDIDATE_COUNT) : [raw.teamLine];
  return pickVariant([...new Set(candidates.map(verify).filter(line => line !== null))], seed);
}
