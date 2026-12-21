import { COACHING_JUDGMENT_WITHHELD, findDisallowedLatinWords } from "./aiCoachingQuality";
import { WEAPON_NAMES } from "./constants";
import { toSummarySpicyBanmal } from "./spicyPunchlines";
import { isFactBadge } from "./matchBadges";
import { categorizeWeapon } from "./weaponMetaBurst";

// 단일 경기 AI 코칭의 칭호·숫자·말투·영어를 서버 기록으로 정리한다.
// 새 응답과 캐시 응답에 같은 순서로 적용하며, 이미 정리된 텍스트에 다시 적용해도 결과가 같다.

const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

// 타임라인 무기 칸은 표시 이름이라 원본 키로 분류한 지정사수·저격 소총의 표시 이름 목록을 만든다.
const MARKSMAN_WEAPON_NAMES = new Set(Object.entries(WEAPON_NAMES)
  .filter(([raw]) => ["DMR", "SR"].includes(categorizeWeapon(raw)))
  .map(([, display]) => display));
const THROWABLE_WEAPON = /grenade|molotov|c4|sticky|수류탄|화염병|점착/iu;

// 기준값. 근거는 docs/operations/2026-11-14-match-ai-coaching-quality.md의 칭호 근거 검증 절에 적는다.
const SNIPER_RANGE_M = 150;
const MARKSMAN_EVENT_RANGE_M = 100;
const CLOSE_RANGE_M = 30;
const CLOSE_EVENT_MIN = 2;
const PERFECT_ACCURACY_PCT = 80;
const PERFECT_MIN_ATTEMPTS = 3;
const EXPLOSIVE_ACCURACY_PCT = 30;
const SLAYER_KILLS = 5;
const SURVIVOR_TOP_PCT = 20;

interface TitleRule {
  id: "sniper" | "perfect" | "slayer" | "survivor" | "explosive" | "melee";
  label: string;
  pattern: RegExp;
}

const TITLE_RULES: readonly TitleRule[] = [
  { id: "sniper", label: "저격·명사수·원거리·스나이퍼", pattern: /저격|명사수|원거리|장거리|스나이퍼/u },
  { id: "perfect", label: "백발백중", pattern: /백발백중|필중/u },
  { id: "slayer", label: "슬레이어", pattern: /슬레이어/u },
  { id: "survivor", label: "생존왕", pattern: /생존왕/u },
  { id: "explosive", label: "폭파·투척", pattern: /폭파|폭탄|투척|수류탄/u },
  { id: "melee", label: "백병전·근접·근거리", pattern: /백병전|근접|근거리|육탄/u },
];

type MatchRecord = Record<string, any>;

// 칭호와 칭호 근거에 쓰는 배지. 자기장 피해 같은 사실 배지는 칭찬 근거가 아니어서 뺀다.
const praiseBadges = (match: MatchRecord): any[] => (Array.isArray(match.badges) ? match.badges : []).filter((badge: unknown) => !isFactBadge(badge));

/** 이 경기 기록으로 칭호 단어 묶음별 허용 여부를 판정한다. 근거 지표가 없으면 허용하지 않는다. */
export function judgeMatchTitleKeywords(match: unknown, storedPercentiles?: unknown): Record<TitleRule["id"], boolean> {
  const record = (match && typeof match === "object" ? match : {}) as MatchRecord;
  const stats = record.stats ?? {};
  const events = (Array.isArray(record.timeline) ? record.timeline : [])
    .filter((event: any) => (event?.type === "KILL" || event?.type === "KNOCK") && event?.isMe !== false);
  const distances = events.map((event: any) => finite(event.distance)).filter((value: number | null): value is number => value !== null);
  const longest = Math.max(finite(stats.longestKill) ?? 0, ...distances, 0);
  const marksmanAtRange = events.some((event: any) => MARKSMAN_WEAPON_NAMES.has(String(event.weapon ?? ""))
    && (finite(event.distance) ?? 0) >= MARKSMAN_EVENT_RANGE_M);
  const closeEvents = distances.filter((value: number) => value <= CLOSE_RANGE_M).length;

  const utility = record.combatPressure?.utilityStats ?? {};
  const lethal = finite(utility.lethalThrowCount);
  const hits = utility.accuracyStatus === "missing" ? null : finite(utility.hitCount);
  const accuracy = lethal !== null && lethal > 0 && hits !== null ? Math.min(hits, lethal) / lethal * 100 : null;
  const weaponStats = record.weaponStats && typeof record.weaponStats === "object" ? record.weaponStats : {};
  const throwableKill = Object.entries(weaponStats).some(([name, value]: [string, any]) => THROWABLE_WEAPON.test(name)
    && ((finite(value?.kills) ?? 0) + (finite(value?.dbnos) ?? 0)) > 0)
    || events.some((event: any) => THROWABLE_WEAPON.test(String(event.weapon ?? "")));

  const badgeIds = new Set(praiseBadges(record).map((badge: any) => badge?.id));
  const percentiles = Array.isArray(storedPercentiles) ? storedPercentiles : [];
  const survivalTop = percentiles.some((item: any) => item?.metric === "survival_time" && item?.direction === "top"
    && Number(item?.percent) <= SURVIVOR_TOP_PCT);

  const sniper = longest >= SNIPER_RANGE_M || marksmanAtRange;
  const melee = closeEvents >= CLOSE_EVENT_MIN;
  return {
    sniper,
    perfect: lethal !== null && lethal >= PERFECT_MIN_ATTEMPTS && accuracy !== null && accuracy >= PERFECT_ACCURACY_PCT,
    slayer: (finite(stats.kills) ?? 0) >= SLAYER_KILLS || badgeIds.has("slayer"),
    // 생존왕은 생존 시간 백분위로만 준다. 예전 배지는 자기장 피해량만 봐서 사망·자기장 사망 경기에도 붙었다.
    survivor: survivalTop,
    explosive: (hits !== null && hits > 0 && accuracy !== null && accuracy >= EXPLOSIVE_ACCURACY_PCT) || throwableKill,
    melee,
  };
}

/** 프롬프트용 칭호 키워드 안내. 백분위는 생성 직전에 계산한 값을 넘긴다. */
export function formatMatchTitleKeywordSection(match: unknown, percentiles?: unknown): string {
  const judged = judgeMatchTitleKeywords(match, percentiles);
  const allowed = TITLE_RULES.filter((rule) => judged[rule.id]).map((rule) => rule.label);
  const blocked = TITLE_RULES.filter((rule) => !judged[rule.id]).map((rule) => rule.label);
  return [
    "[칭호 키워드] 서버가 이 경기 기록으로 확인한 결과입니다. signature에는 근거가 확인된 키워드만 쓰십시오.",
    `- 근거 확인: ${allowed.length ? allowed.join(", ") : "없음"}`,
    `- 근거 없음(사용 금지): ${blocked.length ? blocked.join(", ") : "없음"}`,
    "- 근접 계열과 저격 계열을 한 칭호에 함께 쓰지 마십시오. 서버가 근거 없는 칭호를 기록 기반 칭호로 바꿉니다.",
  ].join("\n");
}

const sentencesOf = (value: string): string[] => value.split(/(?<=[.!?。！？])\s+|\n+/u).map((part) => part.trim()).filter(Boolean);

function blockedRules(title: string, judged: Record<TitleRule["id"], boolean>): TitleRule[] {
  const hits = TITLE_RULES.filter((rule) => rule.pattern.test(title));
  // 근접과 저격이 함께 있으면 둘 다 근거가 있어도 모순이라 둘 다 막는다.
  const contradiction = hits.some((rule) => rule.id === "sniper") && hits.some((rule) => rule.id === "melee");
  return hits.filter((rule) => !judged[rule.id] || (contradiction && (rule.id === "sniper" || rule.id === "melee")));
}

function safeTitle(match: MatchRecord): string {
  const badges = praiseBadges(match);
  const badge = ["slayer", "ace"].map((id) => badges.find((item: any) => item?.id === id)).find(Boolean);
  if (badge && typeof badge.name === "string") return badge.name;
  const damage = finite(match.stats?.damageDealt) ?? 0;
  if (damage >= 100) return "화력 기여형 플레이어";
  const seconds = Math.floor(finite(match.stats?.timeSurvived) ?? 0);
  if (seconds > 0) return `${seconds >= 60 ? Math.floor(seconds / 60) + "분 " : ""}${seconds % 60}초 생존 기록`;
  return "경기 기록 점검";
}

function factSentence(match: MatchRecord): string {
  const badges = praiseBadges(match);
  const badge = badges.find((item: any) => typeof item?.name === "string" && typeof item?.desc === "string");
  if (badge) return `${badge.name} 배지(${badge.desc})를 획득했습니다.`;
  const kills = finite(match.stats?.kills) ?? 0, damage = finite(match.stats?.damageDealt) ?? 0;
  const rounded = Math.round(damage);
  // 숫자를 읽은 끝소리로 조사를 고른다(이·사·오·구로 끝나면 '를').
  return `이번 경기에서 ${kills}킬, 공식 피해량 ${rounded}${/[2459]$/u.test(String(rounded)) ? "를" : "을"} 기록했습니다.`;
}

// 근거 있는 칭호 단어가 여럿 섞이면("폭파·투척 백병전 생존왕") 서버가 이 순서로 하나만 고른다. 드문 근거를 앞에 둔다.
const TITLE_PRIORITY: readonly TitleRule["id"][] = ["slayer", "perfect", "sniper", "explosive", "melee", "survivor"];
const SINGLE_TITLE: Record<TitleRule["id"], string> = {
  slayer: "슬레이어", perfect: "백발백중", sniper: "저격수", explosive: "폭파 전문가", melee: "백병전 전문가", survivor: "생존왕",
};

/** 고른 칭호의 근거 문장. 부제가 다른 칭호 근거만 말하면 이 문장으로 바꾼다. */
function titleFactSentence(id: TitleRule["id"], match: MatchRecord, percentiles: unknown): string {
  const stats = match.stats ?? {};
  const utility = match.combatPressure?.utilityStats ?? {};
  const lethal = finite(utility.lethalThrowCount);
  const hits = utility.accuracyStatus === "missing" ? null : finite(utility.hitCount);
  const events = (Array.isArray(match.timeline) ? match.timeline : [])
    .filter((event: any) => (event?.type === "KILL" || event?.type === "KNOCK") && event?.isMe !== false);
  const distances = events.map((event: any) => finite(event.distance)).filter((value: number | null): value is number => value !== null);
  if (id === "slayer") return `이번 경기에서 ${finite(stats.kills) ?? 0}킬을 기록했습니다.`;
  if ((id === "explosive" || id === "perfect") && lethal !== null && lethal > 0 && hits !== null) {
    return `피해형 투척 ${lethal}회 중 ${Math.min(hits, lethal)}회를 맞혔습니다.`;
  }
  if (id === "sniper") {
    const longest = Math.max(finite(stats.longestKill) ?? 0, ...distances, 0);
    if (longest > 0) return `가장 먼 처치·기절 거리는 ${Math.round(longest)}m였습니다.`;
  }
  if (id === "melee") return `${CLOSE_RANGE_M}m 안에서 처치·기절을 ${distances.filter((value: number) => value <= CLOSE_RANGE_M).length}회 기록했습니다.`;
  if (id === "survivor") {
    const top = (Array.isArray(percentiles) ? percentiles : []).find((item: any) => item?.metric === "survival_time" && item?.direction === "top");
    if (top && Number(top.percent) <= SURVIVOR_TOP_PCT) return `BGMS 기록 기준 생존 시간 상위 ${top.percent}%를 기록했습니다.`;
  }
  // 칭호와 같은 배지가 있으면 그 배지를 근거로 쓴다. 다른 배지(예: 에이스)를 생존왕 근거로 붙이지 않는다.
  const own = praiseBadges(match)
    .find((badge: any) => badge?.id === id && typeof badge?.name === "string" && typeof badge?.desc === "string");
  if (own) return `${own.name} 배지(${own.desc})를 획득했습니다.`;
  return factSentence(match);
}

/** 근거 있는 칭호 단어가 둘 이상이거나 프롬프트 묶음 이름("백병전·근접·근거리")을 그대로 쓰면 하나로 줄이고, 부제도 그 칭호 근거에 맞춘다. */
function singleTitle(record: MatchRecord, match: MatchRecord): void {
  if (typeof record.signature !== "string") return;
  const hits = TITLE_RULES.filter((rule) => rule.pattern.test(record.signature));
  if (hits.length === 0 || (hits.length < 2 && !record.signature.includes("·"))) return;
  const chosen = TITLE_PRIORITY.find((id) => hits.some((rule) => rule.id === id))!;
  const chosenRule = TITLE_RULES.find((rule) => rule.id === chosen)!;
  const others = hits.filter((rule) => rule.id !== chosen);
  record.signature = SINGLE_TITLE[chosen];
  if (typeof record.signatureSub !== "string") return;
  const kept = sentencesOf(record.signatureSub)
    .filter((sentence) => chosenRule.pattern.test(sentence) && !others.some((rule) => rule.pattern.test(sentence)));
  record.signatureSub = kept.length ? kept.join(" ") : titleFactSentence(chosen, match, record.benchmarkPercentiles);
}

// 부제에서 칭호를 어떻게 정했는지 설명하는 문장("기본 칭호가 부여되었어", "칭호 근거가 없어 …")과 판단 보류 문구는 화면에 의미가 없다.
const TITLE_META = /칭호|배지\s*획득\s*없이/u;
function dropTitleMeta(record: MatchRecord, fallback: string): void {
  if (typeof record.signatureSub !== "string") return;
  const sentences = sentencesOf(record.signatureSub);
  const kept = sentences.filter((sentence) => !TITLE_META.test(sentence) && sentence !== COACHING_JUDGMENT_WITHHELD);
  if (kept.length !== sentences.length) record.signatureSub = kept.length ? kept.join(" ") : fallback;
}

/** 칭호 단어가 하나도 없는 칭호(보류 문구, "미라마 무사 통과 대원" 같은 지어낸 칭호)를 근거 있는 칭호로 바꾼다. 서버 칭호·배지 이름은 그대로 둔다. */
function replaceFreeTitle(record: MatchRecord, match: MatchRecord, judged: Record<TitleRule["id"], boolean>): boolean {
  const badges = praiseBadges(match).map((badge: any) => badge?.name).filter((name: unknown) => typeof name === "string");
  const serverTitles = new Set([...badges, safeTitle(match), "화력 기여형 플레이어", "경기 기록 점검"]);
  if (TITLE_RULES.some((rule) => rule.pattern.test(record.signature)) || serverTitles.has(record.signature.trim())) return false;
  const supported = TITLE_PRIORITY.find((id) => judged[id]);
  record.signature = supported ? SINGLE_TITLE[supported] : safeTitle(match);
  // 부제는 지어낸 칭호를 설명하던 문장이라 고른 칭호의 사실 문장으로 바꾼다.
  record.signatureSub = supported ? titleFactSentence(supported, match, record.benchmarkPercentiles) : factSentence(match);
  return true;
}

/** 근거 없는 단어가 든 칭호를 고친다. 남은 단어가 근거 있는 칭호면 그것을 쓰고, 아니면 서버 칭호로 바꾼다. */
function guardTitle(record: MatchRecord, match: MatchRecord): void {
  if (typeof record.signature !== "string") return;
  const judged = judgeMatchTitleKeywords(match, record.benchmarkPercentiles);
  if (replaceFreeTitle(record, match, judged)) return;
  const titleRule = TITLE_PRIORITY.find((id) => TITLE_RULES.find((rule) => rule.id === id)!.pattern.test(record.signature) && judged[id]);
  dropTitleMeta(record, titleRule ? titleFactSentence(titleRule, match, record.benchmarkPercentiles) : factSentence(match));
  const blocked = blockedRules(record.signature, judged);
  if (!blocked.length) return singleTitle(record, match);
  const words = record.signature.split(/\s+/u).filter(Boolean);
  const dropped = words.filter((word: string) => blocked.some((rule) => rule.pattern.test(word)));
  const rest = words.filter((word: string) => !dropped.includes(word)).join(" ");
  const restSupported = TITLE_RULES.some((rule) => rule.pattern.test(rest)) && blockedRules(rest, judged).length === 0;
  record.signature = restSupported ? rest : safeTitle(match);
  // signatureSub는 근거 정책을 거친 관측 문장이라 유지하고, 지운 칭호 단어를 직접 가리키는 문장만 뺀다.
  if (typeof record.signatureSub === "string") {
    const kept = sentencesOf(record.signatureSub).filter((sentence) => !dropped.some((word: string) => sentence.includes(word)));
    record.signatureSub = kept.length ? kept.join(" ") : factSentence(match);
  }
  singleTitle(record, match);
}

// 모델이 프롬프트의 내부 항목 이름을 문장에 옮겨 쓰면 화면용 이름으로 바꾼다.
const INTERNAL_LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/유틸리티\s*(?:정밀도?|해석)/gu, "투척 기록"],
];
// 중간 백분위(30% 초과 70% 미만)는 상위·하위라는 말만으로 강점·약점처럼 읽힌다.
// 문장의 평가가 중간 백분위에만 기대면 평가를 지우고 수치를 중립 문장으로 남긴다. 강한 백분위(30% 이하·70% 이상)가 함께 있으면 표기만 밝힌다.
const PERCENTILE = /(공식 피해량|공식 피해|킬|생존 시간)\s*(상위|하위)\s*(\d{1,3})%/gu;
const HAS_PERCENTILE = new RegExp(PERCENTILE.source, "u");
const isMid = (percent: string) => Number(percent) > 30 && Number(percent) < 70;
const EVALUATION = /확실|제대로|톡톡|압도|대단|뽐|훌륭|화끈|시원|돋보|자랑|매서|든든|쌓아야|부족|아쉽|아쉬|모자|보완|늘려|올려|초라|머물|그쳤|그쳐|해냈|보여줬|챙겼/u;
const OVERSTATED = /\s*(?:확실히|확실하게|제대로|톡톡히|화끈하게|시원하게|압도적으로)(?=\s)/gu;
// 팀 딜·킬 비중을 근거로 한 비난은 비난 절을 지우고 비중 절을 실측 팀 비중의 중립 문장으로 바꾼다.
// 한정어만 떼면 "18%밖에 기록하지 못했어"가 "18% 기록하지 못했어"로 사실을 뒤집는다. 모델이 쓴 수치("50%를 넘지 못했어")는 실측값이 아닐 수 있어 쓰지 않는다.
// "팀"이 붙은 비중만 팀 비중으로 본다. "단독 킬 비중"처럼 분모가 다른 비중은 건드리지 않는다.
const SHARE = /팀\s*(?:내\s*)?(딜량|킬|피해량|딜)\s*비중\s*(\d+(?:\.\d+)?)%/u;
const SHARE_BLAME = /%\s*(?:만|밖에)(?=\s|[,.!?]|$)|그쳤|그쳐|그친|불과|못\s*(?:했|하|한)|하지\s*못|미미|초라|돋보기|존재감|부족|모자|낮았|낮은/u;
const topicParticle = (word: string) => (hasBatchim(word[word.length - 1]) ? "은" : "는");
const clausesOf = (sentence: string) => sentence.replace(/[.!?]$/u, "").split(/,\s*/u).filter(Boolean);
// 앞 절이 종결 어미로 끝나면 문장을 끊고, 연결 어미면 쉼표로 잇는다.
const TERMINAL = /(?:다|요|어|아|야|지|네|해|봐)$/u;
const joinClauses = (clauses: string[]) => clauses.filter(Boolean)
  .reduce((text, clause) => (!text ? clause : `${text}${TERMINAL.test(text) ? ". " : ", "}${clause}`), "")
  .replace(/([^.!?])$/u, "$1.");

type ShareFacts = { damage: number | null; kill: number | null };
function teamShareFacts(match: MatchRecord): ShareFacts {
  const impact = match.teamImpact ?? {};
  const share = (value: unknown) => (finite(value) === null ? null : Math.round(Number(value)));
  return { damage: share(impact.teamDamageShare), kill: share(impact.teamKillShare) };
}

// 비중 절에 걸리지 않은 조롱 절(같은 문장의 "존재감은 돋보기로…")도 비중 비난으로 본다. 다른 사건의 부정어("반격하지 못했어")는 건드리지 않는다.
const SHARE_MOCKERY = /미미|초라|돋보기|존재감/u;
// 남는 절이 연결 어미로 끝나면 과거형 종결로 닫는다("났고" → "났어"). 그 밖의 어미는 닫을 수 없어 쓰지 않는다.
function closeClause(clause: string): string | null {
  const match = clause.match(/([가-힣])고$/u);
  if (!match) return TERMINAL.test(clause) ? clause : null;
  const code = match[1].charCodeAt(0) - 0xac00;
  return code >= 0 && code % 28 === 20 ? `${clause.slice(0, -1)}어` : null;
}

// 비중 정리용 절 나누기. 쉼표와 연결 어미(-고·-며·-지만·-는데·-면서) 뒤 공백을 절 경계로 보고, 원래 구분자를 함께 둔다.
const CLAUSE_BOUNDARY = /,\s*|(?<=[가-힣](?:고|며|지만|는데|면서))\s+/gu;
function splitClauses(sentence: string): Array<{ text: string; sep: string }> {
  const body = sentence.replace(/[.!?]$/u, "");
  const parts: Array<{ text: string; sep: string }> = [];
  let last = 0;
  for (const match of body.matchAll(CLAUSE_BOUNDARY)) {
    parts.push({ text: body.slice(last, match.index), sep: match[0] });
    last = match.index! + match[0].length;
  }
  parts.push({ text: body.slice(last), sep: "" });
  return parts.filter((part) => part.text.trim());
}

function neutralizeShareBlame(sentence: string, facts: ShareFacts): string {
  const parts = splitClauses(sentence);
  const isShare = parts.map((part) => SHARE.test(part.text));
  if (!isShare.some(Boolean)) return sentence;
  const mockery = parts.map((part, index) => !isShare[index] && SHARE_MOCKERY.test(part.text));
  const blamed = parts.some((part, index) => isShare[index] && SHARE_BLAME.test(part.text)) || mockery.some(Boolean);
  if (!blamed) return sentence;
  // 문장의 팀 비중 절은 모두 각자의 실측 지표로 바꾼다(실측값이 없으면 뺀다). 조롱 절은 뺀다. 다른 사건 절은 원래 구분자로 그대로 둔다.
  const pieces: Array<{ text: string; sep: string; terminal: boolean }> = [];
  parts.forEach((part, index) => {
    if (mockery[index]) return;
    if (!isShare[index]) return pieces.push({ ...part, terminal: false });
    const kill = part.text.match(SHARE)![1] === "킬";
    const actual = kill ? facts.kill : facts.damage;
    if (actual !== null) pieces.push({ text: `팀 내 ${kill ? "킬" : "딜량"} 비중은 ${actual}%였습니다`, sep: "", terminal: true });
  });
  if (pieces.length === 0) return "팀 내 비중은 측정 기록이 없어 평가하지 않았습니다.";
  const tail = pieces[pieces.length - 1];
  if (!tail.terminal) {
    const closed = closeClause(tail.text.trim());
    if (!closed) return pieces.some((piece) => piece.terminal) ? sentencesFromPieces(pieces.filter((piece) => piece.terminal)) : "팀 내 비중은 측정 기록이 없어 평가하지 않았습니다.";
    pieces[pieces.length - 1] = { text: closed, sep: "", terminal: true };
  }
  return sentencesFromPieces(pieces);
}

// 종결된 조각 뒤는 문장을 끊고, 아니면 원래 구분자로 잇는다.
function sentencesFromPieces(pieces: Array<{ text: string; sep: string; terminal: boolean }>): string {
  return pieces.map((piece, index) => {
    const last = index === pieces.length - 1;
    if (piece.terminal || TERMINAL.test(piece.text.trim()) && !piece.sep.trim()) return `${piece.text.trim()}${last ? "." : ". "}`;
    return `${piece.text}${last ? "." : piece.sep || " "}`;
  }).join("").replace(/\s+\./gu, ".").trim();
}

// 비중 비난을 먼저 정리하고, 그 결과의 문장마다 같은 호출 안에서 백분위 규칙까지 적용한다.
function neutralizeSentence(sentence: string, facts: ShareFacts): string[] {
  return sentencesOf(neutralizeShareBlame(sentence, facts)).map(neutralizeMidPercentile);
}

function neutralizeMidPercentile(sentence: string): string {
  const percentiles = [...sentence.matchAll(PERCENTILE)];
  const mids = percentiles.filter((match) => isMid(match[3]));
  if (mids.length === 0 || sentence.includes("중간 수준")) return sentence;
  if (percentiles.length > mids.length || !EVALUATION.test(sentence)) {
    // 강한 백분위가 평가를 받치거나 평가가 없으면 중간 백분위 표기만 밝힌다.
    return sentence.replace(PERCENTILE, (token, label: string, direction: string, percent: string) => (
      isMid(percent) ? `${label} 중간 수준인 ${direction} ${percent}%` : token
    )).replace(OVERSTATED, "");
  }
  // 평가가 중간 백분위에만 기대면 백분위·평가 절을 지우고 수치만 중립 문장으로 남긴다.
  const kept = clausesOf(sentence).filter((clause) => !HAS_PERCENTILE.test(clause) && !EVALUATION.test(clause));
  const neutral = `BGMS 기록 기준 ${mids.map((match) => `${match[1]}${topicParticle(match[1])} ${match[2]} ${match[3]}%`).join(", ")}로 중간 수준이었습니다`;
  return joinClauses([...kept, neutral]);
}

/** 내부 이름, 중간 백분위 평가, 비중 비난을 정리한다. 이미 정리된 문장에 다시 적용해도 같다. */
export function tidyMatchAiProse(value: string, match: unknown = {}): string {
  const labeled = INTERNAL_LABELS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
  const sentences = sentencesOf(labeled);
  const facts = teamShareFacts((match && typeof match === "object" ? match : {}) as MatchRecord);
  // 중립 문장이 두 문장으로 나뉠 수 있어 다시 나눠 같은 결과가 나오게 한다(새 응답과 캐시 재적용이 같아야 한다).
  const tidied = sentences.flatMap((sentence) => neutralizeSentence(sentence, facts).flatMap(sentencesOf));
  // 바뀐 문장이 없으면 원문(줄바꿈 포함)을 그대로 둔다.
  return tidied.length === sentences.length && tidied.every((sentence, index) => sentence === sentences[index]) ? labeled : tidied.join(" ");
}

// 소수점 셋째 자리 이상 숫자는 표시 규칙으로 줄인다. 피해량·딜량은 정수, 나머지는 한 자리다.
const LONG_DECIMAL = /(\d+\.\d{3,})/gu;
function roundLongDecimals(text: string): string {
  return text.replace(LONG_DECIMAL, (token, _match, offset: number, whole: string) => {
    const before = whole.slice(Math.max(0, offset - 10), offset);
    return /피해|딜/u.test(before) ? String(Math.round(Number(token))) : String(Number(Number(token).toFixed(1)));
  });
}

// 받침 여부로 '이야/야'를 고른다.
const hasBatchim = (char: string): boolean => {
  const code = char.charCodeAt(0) - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 !== 0;
};
// 아·오 모음 어간은 '아', 그 밖은 '어'로 잇는다. 과거·추측 선어말 어미 뒤는 '어'다.
const banmalAfterStem = (stem: string): string => {
  if (/[았었였했겠]$/u.test(stem)) return `${stem}어`;
  const code = stem.charCodeAt(stem.length - 1) - 0xac00;
  const vowel = Math.floor((code % 588) / 28);
  return `${stem}${vowel === 0 || vowel === 8 ? "아" : "어"}`;
};
const END = "(?=[.!?]|$)";

/** 매운맛 문장 끝 존댓말을 반말로 바꾼다. 공용 어미 표 뒤에 남는 -습니다·-합니다·-입니다를 처리한다. */
export function toMatchSpicyBanmal(text: string): string {
  return toSummarySpicyBanmal(text)
    .replace(new RegExp(`([가-힣])습니다${END}`, "gu"), (_token, stem: string) => banmalAfterStem(stem))
    .replace(new RegExp(`합니다${END}`, "gu"), "해")
    .replace(new RegExp(`됩니다${END}`, "gu"), "돼")
    .replace(new RegExp(`([가-힣])입니다${END}`, "gu"), (_token, prev: string) => `${prev}${hasBatchim(prev) ? "이야" : "야"}`);
}

// 닉네임처럼 경기마다 다른 허용어. 이 경기 기록의 이름 칸에서 모은다.
const NAME_KEYS = /^(?:name|nickname|playerName|victim|attacker|killer|teamNames|opponents)$/u;
function collectNames(value: unknown, key = "", into = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (NAME_KEYS.test(key) && value.trim()) into.add(value.trim());
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectNames(item, key, into));
  } else if (value && typeof value === "object") {
    Object.entries(value).forEach(([name, item]) => collectNames(item, name, into));
  }
  return into;
}

/** 허용 목록 밖 영어 단어가 든 문장을 뺀다. 모두 빠지면 fallback을 쓴다. */
function dropLatinSentences(value: unknown, allowed: Set<string>, fallback: string): unknown {
  if (typeof value !== "string" || findDisallowedLatinWords(value, allowed).length === 0) return value;
  const kept = sentencesOf(value).filter((sentence) => findDisallowedLatinWords(sentence, allowed).length === 0);
  return kept.length ? kept.join(" ") : fallback;
}

const PROSE_KEYS = ["signature", "signatureSub", "finalVerdict"] as const;

// 배지의 달성 기준은 실제 처치 수와 다를 수 있다. 본인 경기 합계만 교정한다.
function reconcileMatchTotals(text: string, match: MatchRecord, subtitle = false): string {
  return text.replace(/(?:[^.!?。！？\n]|\.(?=\d))+/gu, sentence => {
    if (!subtitle && !/(?:이번|이)\s*(?:경기|판)|경기\s*전체/u.test(sentence)) return sentence;
    if (/팀|아군|상대|적이|적에게|교전|장면|구간|페이즈|무기|헤드샷|근거리|원거리|연속|당했|당한|평균|추가|더\s|필요|부족|모자라|남았|[~～–-]|\d:\d|배지|목표|다음|이상|이하|미만|조건|하면|노려/u.test(sentence)) return sentence;
    return sentence.replace(/(?<![\d.,])\d+\s*(킬|기절|녹다운|처치)(?=(?:[을를]?\s*(?:달성|기록|확보|올렸)|[과와,]\s*\d+\s*(?:킬|기절|녹다운|처치)))/gu, (whole, unit, offset: number) => {
      // 무기명·시간대 등 부분 기록의 수식어를 전부 열거할 수 없으므로 합계 문맥만 허용한다.
      const prefix = sentence.slice(0, offset).trim();
      const totals = /^(?:(?:이번|이)\s*(?:경기|판)(?:에서|에|은|는)?|경기\s*전체(?:에서|로)?)?\s*(?:총\s*)?(?:\d+\s*(?:킬|기절|녹다운|처치)[과와,]\s*)*$/u;
      const percentile = /^(?:BGMS\s*기록\s*기준\s*)?공식\s*피해량\s*상위\s*\d+(?:\.\d+)?%\s*와$/u;
      if (!totals.test(prefix) && !(subtitle && percentile.test(prefix))) return whole;
      const actual = finite(unit === "킬" || unit === "처치" ? match.stats?.kills : match.stats?.DBNOs);
      return actual !== null && Number.isInteger(actual) ? `${actual}${unit}` : whole;
    });
  });
}

/** 칭호 근거, 긴 소수, 매운맛 결론 반말, 영어 단어를 정리한다. JSON이 아니면 그대로 둔다. */
export function applyMatchAiTitlePolicy(text: string, match: unknown, coachingStyle: string): string {
  let record: MatchRecord;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    record = { ...parsed };
  } catch {
    return text;
  }
  const source = (match && typeof match === "object" ? match : {}) as MatchRecord;
  const fact = factSentence(source);
  const names = collectNames(source);

  for (const key of PROSE_KEYS) {
    if (typeof record[key] !== "string") continue;
    const fallback = key === "signature" ? safeTitle(source) : fact;
    const cleaned = dropLatinSentences(roundLongDecimals(record[key]), names, fallback);
    record[key] = key !== "signature" && typeof cleaned === "string" ? tidyMatchAiProse(cleaned, source) : cleaned;
  }
  if (Array.isArray(record.briefFeedback)) {
    record.briefFeedback = record.briefFeedback.map((item: unknown) => {
      if (typeof item !== "string") return item;
      const cleaned = dropLatinSentences(roundLongDecimals(item), names, fact);
      if (typeof cleaned !== "string") return cleaned;
      const feedback = reconcileMatchTotals(tidyMatchAiProse(cleaned, source), source);
      // 장면 연결 뒤에 과거형(종성 ㅆ)으로 끝난 연결 어미만 고친다.
      return feedback.replace(/([가-힣])는데[.。]?\s*$/u, (whole, syllable) =>
        (syllable.charCodeAt(0) - 0xac00) % 28 === 20 ? syllable + (coachingStyle === "spicy" ? "어." : "습니다.") : whole);
    });
  }
  if (Array.isArray(record.actionItems)) {
    record.actionItems = record.actionItems.flatMap((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [item];
      const next = { ...(item as MatchRecord) };
      if (typeof next.title === "string") next.title = dropLatinSentences(roundLongDecimals(next.title), names, "다음 경기 점검");
      if (typeof next.desc === "string") next.desc = dropLatinSentences(roundLongDecimals(next.desc), names, "");
      // 설명이 모두 빠진 행동 제안은 근거 정책과 같이 항목째 뺀다.
      return next.desc === "" ? [] : [next];
    });
  }
  guardTitle(record, source);
  if (record.signature === "경기 기록 점검") {
    record.signature = safeTitle(source);
  }
  for (const key of ["signatureSub", "finalVerdict"]) {
    if (typeof record[key] === "string") record[key] = reconcileMatchTotals(record[key], source, key === "signatureSub");
  }
  if (coachingStyle === "spicy") {
    if (typeof record.finalVerdict === "string") record.finalVerdict = toMatchSpicyBanmal(record.finalVerdict);
    if (typeof record.signatureSub === "string") record.signatureSub = toMatchSpicyBanmal(record.signatureSub);
  }
  const next = JSON.stringify(record);
  return next === JSON.stringify(JSON.parse(text)) ? text : next;
}
