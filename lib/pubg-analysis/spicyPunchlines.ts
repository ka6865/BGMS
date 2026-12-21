import { isEarlyElimination } from "./benchmarkScore";

// 단일 경기·최근 요약 매운맛의 비꼬는 한마디. 스쿼드(squadPunchlines)와 같이 서버가 측정값으로 고른다.
// 한마디에는 확인된 생존 구간 외의 숫자, 의도·심리·소통·엄폐처럼 측정하지 않은 것을 쓰지 않는다. 수치는 사실 문장이 담는다.
// 못한 점만 비꼬고, 잘한 점은 비꼬지 않고 인정한다.

/** 같은 시드면 같은 한마디다. */
function pickVariant(variants: readonly string[], seed: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash ^ seed.charCodeAt(index)) >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return variants[hash % variants.length];
}

const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

// 단일 경기 매운맛 응답은 반말이라 한마디도 반말로 맞춘다.
const MATCH_JABS = {
  first_five: ["첫 5분도 못 채우고 로비에서 다음 판을 준비했네.", "생존 시계가 5분을 찍기 전에 이번 판이 끝났네."],
  first_ten: ["10분을 채우기 전에 이번 판 생존 기록이 멈췄네.", "생존 시계가 10분을 찍기 전에 멈췄네."],
  early_exit: ["자기장 구경도 제대로 못 하고 일찍 로비로 퇴근했네.", "낙하산 접고 짐 풀자마자 귀가한 판이었어."],
  duel_losing: ["1:1만 붙으면 상대 킬로그에 이름을 성실하게 올려 줬네.", "1:1 성적표는 거의 상대 하이라이트 영상 재료야."],
  quiet_gun: ["오래 살아남긴 했는데 총구는 끝까지 얌전했네.", "생존 시간은 긴데 딜량 칸은 관광 기록 수준이야."],
  far_from_team: ["팀원이랑 거리가 거의 장거리 연애 수준이었어."],
} as const;

const MATCH_HYPES = {
  // 킬 없이 이긴 판에도 쓰이므로 개인 공을 단정하는 말("치킨은 네 몫")은 쓰지 않는다.
  // 결론이 뒤이어 조언을 하므로 "할 말이 없다"처럼 지적을 막는 말은 쓰지 않고 결과만 인정한다(2026-12-09 운영 점검).
  chicken: ["치킨은 치킨이지. 결과는 인정.", "치킨 챙긴 판이네. 결과는 인정.", "치킨 먹은 판이니 결과는 인정이야."],
  recall_chicken: ["일찍 눕고도 블루칩으로 돌아와서 치킨까지 챙겼네. 팀원한테 고맙다고 해.", "한 번 로비 갈 뻔했는데 블루칩 타고 돌아와서 치킨이라니, 이건 인정."],
  // 조건은 3회 이상·승률 75% 이상이라 3승 1패도 걸린다. "붙는 족족"처럼 전승을 뜻하는 말은 쓰지 않는다.
  // "이건 인정."이 매운맛 결론 55건 중 27건에 붙어 끝맺음을 나눴다(2026-12-06 운영 점검).
  duel_winning: ["1:1은 진 것보다 이긴 게 훨씬 많았네.", "1:1 성적표는 자랑해도 되겠어.", "1:1에선 상대를 로비로 꽤 돌려보냈네. 이건 인정."],
  damage_carry: ["팀 딜 절반을 혼자 짊어진 화력 엔진이었어. 이건 인정.", "팀 딜 절반을 혼자 책임졌네. 여기엔 토 못 달겠다."],
} as const;

/** 내가 죽은 뒤 블루칩 등으로 다시 투입됐는지. 타임라인의 첫 사망 뒤 내 재투입 기록으로 본다. */
function recalledAfterDeath(match: any): boolean {
  const timeline: any[] = Array.isArray(match?.timeline) ? match.timeline : [];
  const death = timeline.find((event) => event?.type === "DIED" && finite(event?.ts) !== null);
  return !!death && timeline.some((event) => event?.type === "RECALL" && finite(event?.ts) !== null && event.ts > death.ts);
}

/** 단일 경기 매운맛 한마디. 비꼴 재료가 있으면 그것을, 없으면 인정할 재료를, 둘 다 없으면 null. */
export function matchSpicyJab(match: any): string | null {
  const stats = match?.stats ?? {};
  const seed = String(match?.matchId ?? "");
  const damage = finite(stats.processedDamageDealt) ?? finite(stats.damageDealt);
  const survived = finite(stats.timeSurvived);
  const duels = finite(match?.duelStats?.totalDuels), wins = finite(match?.duelStats?.wins);
  const teamDamage = finite(match?.teamImpact?.totalTeamDamage), damageShare = finite(match?.teamImpact?.teamDamageShare);
  const isolation = finite(match?.isolationData?.isolationIndex);
  const early = isEarlyElimination({
    survivalTime: survived, deathPhase: finite(match?.deathPhase),
    myDeathCount: typeof stats.deathType === "string" ? (stats.deathType === "alive" ? 0 : 1) : null,
  });
  const chicken = finite(stats.winPlace) === 1;
  const recalled = recalledAfterDeath(match);
  // 일찍 쓰러졌어도 재투입돼 끝까지 갔거나 팀이 우승했으면 "일찍 퇴근"이 아니다.
  if (early === true && chicken && recalled) return pickVariant(MATCH_HYPES.recall_chicken, seed);
  // 우선순위대로 하나만 쓴다. 표본·조건이 부족하면 재료로 만들지 않는다.
  if (!chicken && !recalled && survived !== null && survived >= 0 && survived < 600 && stats.deathType !== "alive") {
    return pickVariant(MATCH_JABS[survived < 120 ? "early_exit" : survived < 300 ? "first_five" : "first_ten"], seed);
  }
  const roast = duels !== null && wins !== null && duels >= 3 && wins / duels <= 1 / 3 ? "duel_losing"
    : damage !== null && survived !== null && damage < 100 && survived >= 900 ? "quiet_gun"
    : isolation !== null && isolation >= 2.5 ? "far_from_team"
    : null;
  if (roast) return pickVariant(MATCH_JABS[roast], seed);
  const hype = chicken ? "chicken"
    : duels !== null && wins !== null && duels >= 3 && wins / duels >= 0.75 ? "duel_winning"
    : teamDamage !== null && damageShare !== null && teamDamage >= 300 && damageShare >= 50 ? "damage_carry"
    : null;
  return hype ? pickVariant(MATCH_HYPES[hype], seed) : null;
}

// 더 쓰지 않는 한마디. 캐시에 남아 있으면 다시 읽을 때 지운다.
// 팀 딜 비중으로 깎아내리는 말(share_tiny)은 비중으로 비난하지 않는다는 방침에 맞지 않아 뺐다.
const RETIRED_MATCH_LINES: readonly string[] = [
  "1:1 붙는 족족 상대를 로비로 돌려보냈네. 이건 인정.",
  "팀 딜 그래프에서 네 몫은 돋보기로 찾아야 보여.",
  "치킨 챙긴 판이네. 이건 인정.",
  "치킨은 치킨이지. 이건 인정.",
  "치킨 챙긴 판이네. 할 말이 없다.",
  "치킨 먹은 판엔 토를 달 수가 없지.",
  "결국 치킨은 네 몫이었네. 이 판은 인정.",
  "1:1은 진 것보다 이긴 게 훨씬 많았네. 이건 인정.",
  "1:1 성적표는 자랑해도 되겠어. 이건 인정.",
];
const ALL_MATCH_LINES: readonly string[] = [...Object.values(MATCH_JABS), ...Object.values(MATCH_HYPES), RETIRED_MATCH_LINES].flat();

// 결론이 "다음 판엔 …"처럼 조언으로 끝나면 한마디를 조언 앞에 넣어 조언으로 끝나게 한다.
// "다음엔·다음에는"은 제안·명령 어미로 끝날 때만 조언이다(2026-12-06 운영 사례: "다음에는 …집중해 봐." 뒤에 한마디가 붙었다).
// "그다음에 상대에게 기절했어" 같은 사건 서술은 조언이 아니다.
const ADVICE_SENTENCE = /다음\s*(?:판|경기|교전)/u;
const SOFT_ADVICE_SENTENCE = /(?:^|\s)다음\s*(?:엔|에는|에)\s.*(?:봐|보자|하자|해|줘|보렴|세요|십시오)[.!?]?$/u;
// "다음"이 없어도 권유형으로 끝나는 문장("교전 결정력을 좀 더 다듬어 봐.")은 조언이다. "-해."처럼 서술과 겹치는 어미는 넣지 않는다.
// 추측 종결("먼저였나 봐", "그랬던가 봐")은 권유가 아니다.
const SUGGESTION_ENDING = /(?:봐|보자|하자|줘|보렴)[.!]?$/u;
// 과거·관형 어간 뒤의 "-나/-가 봐"만 추측이다. "뒤쪽이나 봐"(또는 봐)는 권유다.
const GUESS_ENDING = /(?:[았었였했쐈갔왔졌됐겠]|는|던)(?:나|가)\s*봐[.!]?$|인가\s*봐[.!]?$/u;
const isAdvice = (sentence: string) => !GUESS_ENDING.test(sentence)
  && (ADVICE_SENTENCE.test(sentence) || SOFT_ADVICE_SENTENCE.test(sentence) || SUGGESTION_ENDING.test(sentence));
function insertJab(verdict: string, jab: string): string {
  const sentences = verdict.split(/(?<=[.!?])\s+/u).filter(Boolean);
  if (sentences.length >= 1 && isAdvice(sentences[sentences.length - 1])) {
    return [...sentences.slice(0, -1), jab, sentences[sentences.length - 1]].join(" ");
  }
  return `${verdict} ${jab}`.trim();
}

/**
 * 매운맛 단일 경기 응답의 finalVerdict에 한마디를 붙인다. 조언으로 끝나면 조언 앞에, 아니면 끝에 둔다. 이미 붙어 있으면 그대로 둔다(캐시 재적용).
 * 캐시에 예전 규칙으로 붙은 다른 한마디가 있으면 지우고 지금 규칙의 한마디로 바꾼다.
 */
export function applyMatchSpicyJab(text: string, match: any): string {
  const jab = matchSpicyJab(match);
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || typeof parsed.finalVerdict !== "string") return text;
    const chicken = finite(match?.stats?.winPlace) === 1;
    // 우승 판의 치킨 인정 변형은 시드가 달라도 같은 뜻이라 지우지 않는다.
    // 지금 짧은 문장이 은퇴한 긴 문장의 앞부분일 수 있어("…많았네." ⊂ "…많았네. 이건 인정.") 긴 문장부터 지운다.
    const stale = ALL_MATCH_LINES.filter((line) => line !== jab && parsed.finalVerdict.includes(line)
      && !(chicken && (MATCH_HYPES.chicken as readonly string[]).includes(line)))
      .sort((a, b) => b.length - a.length);
    const verdict = stale.reduce((current: string, line) => current.replace(line, ""), parsed.finalVerdict).replace(/\s{2,}/gu, " ").trim();
    // 캐시에 예전 위치(조언 뒤)로 붙은 같은 한마디는 떼었다가 지금 규칙의 위치에 다시 넣는다.
    const placed = jab && verdict.includes(jab) ? insertJab(verdict.replace(jab, "").replace(/\s{2,}/gu, " ").trim(), jab) : null;
    const withJab = placed ?? (!jab || (chicken && (
      MATCH_HYPES.chicken.some((variant) => verdict.includes(variant))
      || (MATCH_HYPES.chicken as readonly string[]).includes(jab) && /우승|치킨/u.test(verdict)
    )) ? verdict : insertJab(verdict, jab));
    return withJab === parsed.finalVerdict ? text : JSON.stringify({ ...parsed, finalVerdict: withJab });
  } catch {
    return text;
  }
}

// 단일 경기 매운맛은 반말인데, 근거 정책이 바꿔 넣는 서버 문장은 존댓말로 만들어진다. 문장 끝만 반말로 맞춘다.
const END = "(?=[.!?]|$)";
const hasBatchim = (char: string) => {
  const code = char.charCodeAt(0) - 0xac00;
  return code < 0 || code > 11171 || code % 28 !== 0;
};
const MATCH_BANMAL_ENDINGS: ReadonlyArray<readonly [RegExp, string | ((...args: string[]) => string)]> = [
  [new RegExp(`(했|였|었|았|겠)습니다${END}`, "gu"), "$1어"],
  // 받침이 ㅆ인 과거형은 모두 "-어"로 맞춘다(2026-12-06 운영 사례: "화력을 보탰습니다").
  [new RegExp(`([가-힣])습니다${END}`, "gu"), (whole, prev) => (prev.charCodeAt(0) - 0xac00) % 28 === 20 ? `${prev}어` : whole],
  [new RegExp(`(없|있|적|많|같|높|낮|않)습니다${END}`, "gu"), (_m, stem) => `${stem}${["않", "많", "낮"].includes(stem) ? "아" : "어"}`],
  [new RegExp(`어렵습니다${END}`, "gu"), "어려워"],
  [new RegExp(`됩니다${END}`, "gu"), "돼"],
  [new RegExp(`합니다${END}`, "gu"), "해"],
  [new RegExp(`(\\S)입니다${END}`, "gu"), (_m, prev) => `${prev}${hasBatchim(prev) ? "이야" : "야"}`],
  [new RegExp(`보(?:세요|십시오)${END}`, "gu"), "봐"],
  [new RegExp(`하(?:세요|십시오)${END}`, "gu"), "해"],
  [new RegExp(`주(?:세요|십시오)${END}`, "gu"), "줘"],
];

function toMatchSpicyBanmal(text: string): string {
  return MATCH_BANMAL_ENDINGS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement as any), text);
}

/** 매운맛 단일 경기 응답의 문장 칸(칭호 설명·피드백·총평) 끝을 반말로 맞춘다. 이미 반말이면 그대로다. */
export function applyMatchSpicyBanmal(text: string): string {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    const next = { ...parsed };
    if (typeof next.signatureSub === "string") next.signatureSub = toMatchSpicyBanmal(next.signatureSub);
    if (typeof next.finalVerdict === "string") next.finalVerdict = toMatchSpicyBanmal(next.finalVerdict);
    if (Array.isArray(next.briefFeedback)) next.briefFeedback = next.briefFeedback.map((item: unknown) => typeof item === "string" ? toMatchSpicyBanmal(item) : item);
    const out = JSON.stringify(next);
    return out === JSON.stringify(parsed) ? text : out;
  } catch {
    return text;
  }
}

// 최근 요약 카드: 비교 평균에 못 미친 지표별 한마디. 단일 경기처럼 반말이다.
// 강도는 차이 크기로 정한다(aiSummaryCards의 SUMMARY_GAP_POLICY). 약은 가벼운 견제, 강만 센 놀림을 쓴다.
export type SummaryJabIntensity = "weak" | "mid" | "strong";
type TieredLines = Readonly<Record<SummaryJabIntensity, readonly string[]>>;

const SUMMARY_METRIC_JABS: Readonly<Record<string, TieredLines>> = {
  damage_average: {
    weak: [
      "딜량 칸에서 딱 한 숟갈 덜었네.",
      "딜량이 참 아슬아슬하게 내 잔소리를 부르네.",
      "딜 차이가 아슬아슬하네. 오늘은 눈썹만 올릴게.",
    ],
    mid: [
      "다정 코치, 포장 그만해. 포장지가 딜량보다 두껍잖아.",
      "아깝다는 말로 딜량 채우면 나도 프로야.",
      "다정 코치가 엄폐해 줘도 딜 차이는 보이는데?",
      "딜량은 감성으로 보정 안 돼. 숫자 그대로 보자.",
      "딜량에 칭찬 얹어 봐야 딜은 안 늘어.",
      "딜량 얘기만 나오면 왜 갑자기 다큐가 돼? 숫자 보자.",
    ],
    strong: [
      "딜량 이거 체험판이야? 정식 버전은 언제 나와?",
      "딜량 칸에 소음기까지 달 필요는 없잖아.",
      "이 딜량이면 떨어지는 보급 상자가 더 위협적이겠다.",
      "이 딜 차이는 전차 뒤에 세워도 안 가려져.",
      "이 딜량을 포장하라고? 보급 상자째 가져와도 안 들어가.",
      "딜량으로 기선제압은 했네. 내가 말문이 막혔어.",
    ],
  },
  initiative_rate: {
    weak: [
      "선제 타격은 코끝 차이네.",
      "첫 타격은 한 끗 아깝다.",
      "선제 타격, 사진 판독까지 가고 싶겠는데?",
    ],
    mid: [
      "첫 타격 성적표에선 기선제압이 안 되네.",
      "선제 타격 얘기 나오니까 칭찬이 급제동을 거네.",
      "선제 타격은 아깝다고 넘기기엔 좀 벌어졌어.",
      "첫 타격 점수에 선착순 보너스는 없어.",
      "선제 타격 성적표부터 똑바로 보자. 눈 피하지 말고.",
      "기선제압 얘기는 선제 타격 기록부터 보고 하자.",
    ],
    strong: [
      "이 선제 타격 기록은 방탄모 쓰고 읽어야겠다.",
      "선제 타격 칸은 왜 혼자 평화 협정 맺었냐?",
      "첫 타격 기록한테 내가 선빵을 맞았네.",
      "선제 타격 성적표가 이러면 선제라는 말에 사과해야겠는데?",
      "이 선제 타격 기록에 기선제압을 갖다 붙이면 사기야.",
      "첫 타격 성적표 펼치자마자 다정 코치부터 기절하겠어.",
    ],
  },
  pressure_index: {
    weak: [
      "압박 지수에 힘 한 숟갈만 더 얹자.",
      "압박은 한 끗 아깝네.",
      "압박 지수가 살짝 순한데?",
    ],
    mid: [
      "압박 지수까지 순한맛일 필요는 없잖아.",
      "이게 압박이야, 정중한 요청이야?",
      "압박 지수에 힘 좀 줘. 글씨만 굵게 하지 말고.",
      "압박 얘긴데 숫자가 참 공손하네.",
      "다정 코치, 압박 지수까지 감싸니까 더 부드럽잖아.",
      "압박 지수에 매운맛 주문했는데 순한맛이 왔어.",
    ],
    strong: [
      "압박이야, 안부 인사야? 예의 하나는 끝내주네.",
      "이 압박 지수면 적이 아니라 내 뒷목이 눌리겠어.",
      "압박 지수에 무소음 모드라도 켰냐?",
      "이 압박 지수에 겁먹을 건 내 혈압밖에 없겠다.",
      "압박은 어디 갔고 지수만 덩그러니 남았냐?",
      "이 정도 압박이면 마사지도 환불이야.",
    ],
  },
  counter_failure_rate: {
    weak: [
      "기습 대응 실패율은 살짝만 내려가도 좋겠네.",
      "기습 대응은 한 끗 아깝다.",
      "기습 대응 쪽은 살짝 걸리네.",
    ],
    mid: [
      "하필 앞서간 게 기습 대응 실패율이네.",
      "기습 대응 실패율은 욕심낼 숫자가 아니잖아.",
      "기습 대응 실패율까지 경쟁할 필요는 없어.",
      "이쪽은 내리막이 정답이야. 실패율 말이야.",
      "기습 대응 실패율이 앞섰다고 박수 쳐 줄 순 없지.",
      "기습 대응 실패율은 자랑할 때 맨 뒤로 빼자.",
    ],
    strong: [
      "기습 대응 실패율 보고 내가 기습당했어.",
      "실패율이 이렇게 치고 나가면 누가 말리냐?",
      "기습 대응 실패율에 부스터 박은 것 같은데 방향이 반대잖아.",
      "실패율이 제일 신났네. 여기가 축제냐?",
      "기습 대응 실패율로 시상대 노릴 일 있어?",
      "이 실패율은 축하 대신 비상벨을 울려야겠어.",
    ],
  },
  reaction_latency: {
    weak: [
      "첫 반격이 반 박자 아쉽네.",
      "반격까지 딱 한 끗이 길어.",
      "첫 반격 시간, 조금만 더 줄여 보자.",
    ],
    mid: [
      "첫 반격까지 뜸이 좀 길다.",
      "반격이야, 예약 발송이야?",
      "첫 반격 기다리다 할 말이 하나 더 생겼어.",
      "반격까지 걸린 시간은 편집으로 잘라 줄 수가 없어.",
      "첫 반격 전에 광고 한 편 넣자는 건 아니지?",
      "반격 시간 줄이는 쪽에 욕심 좀 내자. 분량은 충분해.",
    ],
    strong: [
      "첫 반격까지 초시계가 야근했네.",
      "첫 반격은 등기우편으로 보냈냐?",
      "반격 기다리다 해설진이 다음 경기 소개하겠다.",
      "첫 반격에 결재 도장 몇 개가 필요한 거야?",
      "첫 반격 시간 보고 영상 배속부터 확인했어.",
      "첫 반격 한 번 하는 데 주민등록등본까지 떼야 하냐?",
    ],
  },
  duel_win_rate: {
    weak: [
      "맞대결 성적은 한 끗 아쉽네.",
      "맞대결 승률, 살짝만 더 욕심내자.",
      "맞대결 쪽은 아깝다는 말이 딱이네.",
    ],
    mid: [
      "맞대결 승률 얘기에서 페이지 넘기지 마.",
      "맞대결 승률, 박빙이라고 하기엔 좀 벌어졌어.",
      "맞대결 성적표는 다정 코치한테 넘겨도 그대로야.",
      "맞대결 승률에 명승부 가산점은 없어.",
      "맞대결은 멋으로 판정 안 해. 승률 보자.",
      "맞대결 승률 얘기할 때만 자막 끄기 없기다.",
    ],
    strong: [
      "맞대결 승률이 이러면 상대가 재대결 버튼부터 찾겠어.",
      "맞대결 승률 칸이 내 눈을 피하네.",
      "맞대결 성적표는 모자이크가 시급하다.",
      "맞대결 승률이 이 정도로 밀리면 다정 코치도 수건 던지겠다.",
      "맞대결 승률 좀 봐. 상대가 너한테 보급 상자 핑 찍겠다.",
      "이 승률로 맞대결 홍보하면 상대편만 줄 서겠다.",
    ],
  },
  solo_kill_share: {
    weak: [
      "단독 마무리 비중은 살짝 아쉽네.",
      "직접 마무리는 아주 조금 모자랐어.",
      "단독 마무리가 한 끗 아쉬웠네.",
    ],
    mid: [
      "단독 마무리 비중이 조연에 만족한 모양인데?",
      "단독 마무리 얘기에서 볼륨 낮추지 마.",
      "단독 마무리 비중, 주연상 주긴 어렵겠어.",
      "마침표 얘기하자. 단독 마무리 비중 말이야.",
      "단독 마무리 비중이 이러면 단독 인터뷰는 보류야.",
      "단독 마무리 비중까진 다정 코치도 못 올려 줘.",
    ],
    strong: [
      "단독 마무리 비중은 특별 출연이냐?",
      "단독 마무리 비중 찾으려고 화면 확대할 뻔했어.",
      "단독 마무리 비중이 엔딩 크레딧보다 존재감이 약하네.",
      "단독 마무리 비중이 카메오 분량이잖아.",
      "단독 마무리 비중에 스포트라이트 켜 봐. 너무 어둡다.",
      "단독 마무리 비중, 이래서야 단독 콘서트는 취소야.",
    ],
  },
  death_phase: {
    weak: [
      "사망 페이즈가 살짝 이르네.",
      "생존 페이즈가 한 끗 모자랐어.",
      "페이즈 차이는 아깝다고 해 줄게.",
    ],
    mid: [
      "사망 페이즈 보니까 퇴장 시간이 좀 이른데?",
      "자기장보다 퇴장 시계가 앞서가네.",
      "사망 페이즈는 조기 퇴장 할인도 없어.",
      "생존 얘기하려다 사망 페이즈에서 멈칫했어.",
      "사망 페이즈도 성적표야. 슬쩍 접지 마.",
      "사망 페이즈 보니까 엔딩 얘긴 일단 미루자.",
    ],
    strong: [
      "사망 페이즈로 얼리버드 할인이라도 받냐?",
      "사망 페이즈 보니 로비가 월세 받아도 되겠어.",
      "퇴장 시계에 급행 버튼 달았냐?",
      "사망 페이즈 이거 예고편이야? 본편은 어디 갔어?",
      "이 사망 페이즈면 로비에 전입 신고부터 해야겠는데?",
      "이 사망 페이즈면 자기장이 서운하겠다.",
    ],
  },
  isolation_average: {
    weak: [
      "고립 지수가 살짝 높네.",
      "고립 지수는 조금만 낮춰 보자.",
      "고립 지수 쪽이 한 끗 걸려.",
    ],
    mid: [
      "고립 지수는 혼자 앞서가도 반갑지 않네.",
      "고립 지수까지 욕심낼 필요는 없잖아.",
      "고립 지수 쪽은 다정 코치도 그냥 못 넘기겠는데?",
      "고립 지수에 독주상은 없어.",
      "고립 지수, 여기서 선두 경쟁할 이유가 있냐?",
      "고립 지수에 개인 기록 세우자는 건 아니지?",
    ],
    strong: [
      "고립 지수랑 평균이 장거리 연애 중이네.",
      "고립 지수에 독립 선언문이라도 붙여 줄까?",
      "고립 지수만 보면 팀원끼리 시차도 있겠어.",
      "이 고립 지수면 팀원한테 안부도 엽서로 묻겠어.",
      "고립 지수에다 망원 조준경 달아야 팀이 보이겠는데?",
      "고립 지수만 보면 팀원이랑 국제 전화로 브리핑하겠다.",
    ],
  },
  trade_success_rate: {
    weak: [
      "복수 성공률은 살짝 아쉽네.",
      "복수 기록이 한 끗 모자랐어.",
      "복수 성공률은 조금만 더 챙기자.",
    ],
    mid: [
      "복수 성공률은 시원하게 갚았다고 하긴 어렵네.",
      "복수 성공률이 왜 이렇게 밋밋해?",
      "복수 성공률, 사이다 기대했는데 탄산이 좀 빠졌어.",
      "복수 성공률에 통쾌하다는 말은 아껴 둘게.",
      "복수 성공률 보고 나니까 복수극 제목을 바꾸고 싶네.",
      "복수 성공률에 해피엔딩 붙이긴 어렵겠다.",
    ],
    strong: [
      "복수 성공률 보니까 이건 복수극이 아니라 고구마 먹방이야.",
      "이 성공률로 복수극 찍으면 관객이 먼저 복수하겠다.",
      "복수 성공률이 내 뒤통수를 제대로 치네.",
      "복수 성공률이 이러니 내 속이 다 막히네.",
      "복수 성공률, 이래서야 예고편에 쓸 장면부터 걱정이다.",
      "복수 성공률 보고 통쾌한 건 내 잔소리뿐이네.",
    ],
  },
  backup_latency: {
    weak: [
      "복수까지 반 박자 아쉽네.",
      "복수까지 한 끗 더 걸렸어.",
      "복수 처치 시간은 조금만 당겨 보자.",
    ],
    mid: [
      "갚긴 갚았는데 복수에 이자가 붙겠어.",
      "복수 처치까지 뜸이 꽤 길다.",
      "복수 처치 시간은 다정 코치도 빨리 감고 싶겠는데?",
      "복수는 성공했어. 근데 왜 이렇게 장편이야?",
      "복수 처치까지 뜸 들이는 건 감독판에서나 보자.",
      "복수 처치까지 시계를 너무 오래 보게 하잖아.",
    ],
    strong: [
      "복수 처치까지 몇 부작이냐? 결말은 봐서 다행이다.",
      "복수는 했는데 기다리다 원한부터 식겠다.",
      "복수 처치 시간 보니까 복수극에 중간 광고도 넣겠어.",
      "복수 처치까지 초시계가 퇴근을 못 하잖아.",
      "갚긴 갚았지. 근데 복수할 때 할부로 긁었냐?",
      "복수는 성공했는데 이쯤 되면 지연 이자도 줘야지.",
    ],
  },
  // 연막 구출은 구할 수 없는 상황이 섞여 있어 강하게 놀리지 않는다.
  smoke_opportunity_rate: {
    weak: ["연막 구출 기록이 살짝 적었네.", "연막 구출은 한 끗 아쉬웠어.", "연막 구출이 조금 모자랐네."],
    mid: ["연막 구출 기록이 평균보다 적었어.", "연막 구출은 조용한 편이었네.", "연막 구출 기록이 아쉬웠어."],
    strong: ["연막 구출률 차이는 크지만 장면부터 보자.", "연막 구출률만 보고 잔소리하긴 이르지.", "연막 구출률은 차이가 커도 상황은 따져 봐야지."],
  },
};
const SUMMARY_HYPES: TieredLines = {
  weak: ["평균보다 살짝 앞섰네. 이 정도는 인정할게.", "한 끗 차이지만 이번 관측에서는 인정할게.", "조금이라도 앞섰으니 이번 관측 범위에서 인정."],
  mid: ["이번엔 내가 한발 물러날게. 이번 관측에선 인정.", "다정 코치 말에 한 표. 이번 관측에선 인정이야.", "평균보다 확실히 앞섰네. 이번 관측에서는 인정."],
  strong: ["이건 트집 잡기 힘들 만큼 앞섰네. 이번 관측에서는 인정.", "준비한 잔소리는 집어넣을게. 이번 관측에선 인정이야.", "이 지표는 매운맛도 할 말이 없네. 이번 관측에서는 인정."],
};

// 요약 카드 매운맛 의견의 서버 문장(비교·점검)과 모델 점검 문장은 존댓말로 만들어지므로 문장 끝만 반말로 바꾼다.
// 관측 한계와 중립 비교도 매운 코치의 반말 어미로 맞춘다.
const BANMAL_ENDINGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/비슷한 수준입니다(?=[.!?]|$)/gu, "비슷한 수준이야"],
  [/보류합니다(?=[.!?]|$)/gu, "보류할게"],
  [/견주지 않습니다(?=[.!?]|$)/gu, "견주지 않을게"],
  [/확인했습니다(?=[.!?]|$)/gu, "확인했어"],
  [/돌아보(?:세요|십시오)(?=[.!?]|$)/gu, "돌아봐"],
  [/살펴보(?:세요|십시오)(?=[.!?]|$)/gu, "살펴봐"],
  [/해\s*보(?:세요|십시오)(?=[.!?]|$)/gu, "해 봐"],
  [/하(?:세요|십시오)(?=[.!?]|$)/gu, "해"],
  [/높습니다(?=[.!?]|$)/gu, "높아"],
  [/낮습니다(?=[.!?]|$)/gu, "낮아"],
  [/빠릅니다(?=[.!?]|$)/gu, "빨라"],
  [/느립니다(?=[.!?]|$)/gu, "느려"],
  [/같습니다(?=[.!?]|$)/gu, "같아"],
];

/** 요약 카드 매운맛 의견의 문장 끝을 반말로 바꾼다. 이미 반말이면 그대로라 여러 번 적용해도 같다. */
export function toSummarySpicyBanmal(text: string): string {
  return BANMAL_ENDINGS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

/**
 * 요약 카드 매운맛 한마디. 못 미친 지표가 있으면 첫 지표를 강도에 맞춰 비꼬고, 비교 지표가 모두 평균 이상이면 인정한다.
 * unfavorableMetricIds가 비고 favorable이 false면(비교 불가) null. 강도를 모르면 중간 단계를 쓴다.
 */
export function summaryCardSpicyJab(unfavorableMetricIds: readonly string[], allFavorable: boolean, seed: string, intensity: SummaryJabIntensity | null = null): string | null {
  const level = intensity ?? "mid";
  const metricId = unfavorableMetricIds.find(id => SUMMARY_METRIC_JABS[id]);
  if (metricId) return pickVariant(SUMMARY_METRIC_JABS[metricId][level], `${seed}:${metricId}`);
  return allFavorable ? pickVariant(SUMMARY_HYPES[level], seed) : null;
}

/** 강한 놀림 문장. 약한 차이에 모델이 이런 표현을 쓰면 강도 위반으로 본다. */
// 2026-12-09 운영 사례: 차이가 작은 연막 구출률 카드에 "아무것도 못 하고 있잖아", "하나도 없잖아", "안 깔면 어떡해".
export const SUMMARY_STRONG_JAB_PATTERN = /관전|로비|다음\s*생|장례식|국룰|실종|소문|하이라이트|백지|빈칸|장거리\s*연애|전설|회의|퇴근|귀가|낙제|변명|아무것도\s*못|하나도\s*없|어떡해|너무\s*부족/u;
