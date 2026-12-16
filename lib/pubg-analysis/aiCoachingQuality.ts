import { WEAPON_NAMES } from "./constants";

export interface AiCoachingQualitySignals {
  hasRawMilliseconds: boolean;
  hasUndefinedOrNaN: boolean;
  hasUnsupportedBackupBlame: boolean;
  hasUnsupportedTeamIntent: boolean;
  hasUnsupportedTeamDismissal: boolean;
  hasNicknameTransliteration: boolean;
  hasLowIsolationMisread: boolean;
  hasMissingDataLeak: boolean;
  hasUnsupportedUtilityIntent: boolean;
  hasRecoveryLanguage: boolean;
  hasUtilitySeparationLanguage: boolean;
}

export type AiCoachingQualitySignalName = keyof AiCoachingQualitySignals;

export interface AiCoachingQualityFinding {
  signalName: AiCoachingQualitySignalName;
  match: string;
  snippet: string;
  index: number;
}

const AI_COACHING_QUALITY_RULES: Array<{ signalName: AiCoachingQualitySignalName; pattern: RegExp }> = [
  { signalName: "hasRawMilliseconds", pattern: /\d{4,}ms/ },
  { signalName: "hasUndefinedOrNaN", pattern: /undefined|NaN/ },
  { signalName: "hasUnsupportedBackupBlame", pattern: /느린 백업|느린 방관|방관|성공이라기엔|교전 종료 후 소생.{0,50}치명적/ },
  { signalName: "hasUnsupportedTeamIntent", pattern: /팀원을 방패|팀원을 들러리|팀원을 방치|미끼|혼자 다 해먹|혼자서 모든 것을 해결|팀원들의 지원이 부족하다는 방증|팀 민폐|오만|팀원 등쳐먹|이기적 독식|팀원.{0,12}들러리/ },
  { signalName: "hasUnsupportedTeamDismissal", pattern: /팀 지원 지표가 바닥|나머지 팀원.{0,20}(전무|급격히 떨어질|무너)|팀 전체가 휘청|존재감이 희미/ },
  { signalName: "hasNicknameTransliteration", pattern: /강희성/ },
  { signalName: "hasLowIsolationMisread", pattern: /오합지졸|1인 솔로 4개|혼자 정글북|너무 멀리|독단적인 플레이(?!가 아닌)|독단 플레이(?!가 아닌)|고립될 위험/ },
  { signalName: "hasMissingDataLeak", pattern: /측정 불가.*비난|데이터 부족.*단정/ },
  { signalName: "hasUnsupportedUtilityIntent", pattern: /연막.{0,40}(?:아껴서|아꼈|안\s*썼|쓰지\s*않았|국\s*끓)/ },
  { signalName: "hasRecoveryLanguage", pattern: /복구|소생|백업/ },
  { signalName: "hasUtilitySeparationLanguage", pattern: /피해형 투척|연막/ },
];

const BLOCKING_AI_COACHING_SIGNAL_NAMES = new Set<AiCoachingQualitySignalName>([
  "hasRawMilliseconds",
  "hasUndefinedOrNaN",
  "hasUnsupportedBackupBlame",
  "hasUnsupportedTeamIntent",
  "hasUnsupportedTeamDismissal",
  "hasNicknameTransliteration",
  "hasLowIsolationMisread",
  "hasMissingDataLeak",
  "hasUnsupportedUtilityIntent",
]);

function testQualityRule(text: string, signalName: AiCoachingQualitySignalName): boolean {
  const rule = AI_COACHING_QUALITY_RULES.find((item) => item.signalName === signalName);
  return rule ? rule.pattern.test(text) : false;
}

function createSnippet(text: string, index: number, matchLength: number): string {
  const start = Math.max(0, index - 28);
  const end = Math.min(text.length, index + matchLength + 28);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

export function collectAiCoachingQualitySignals(text: string): AiCoachingQualitySignals {
  return {
    hasRawMilliseconds: testQualityRule(text, "hasRawMilliseconds"),
    hasUndefinedOrNaN: testQualityRule(text, "hasUndefinedOrNaN"),
    hasUnsupportedBackupBlame: testQualityRule(text, "hasUnsupportedBackupBlame"),
    hasUnsupportedTeamIntent: testQualityRule(text, "hasUnsupportedTeamIntent"),
    hasUnsupportedTeamDismissal: testQualityRule(text, "hasUnsupportedTeamDismissal"),
    hasNicknameTransliteration: testQualityRule(text, "hasNicknameTransliteration"),
    hasLowIsolationMisread: testQualityRule(text, "hasLowIsolationMisread"),
    hasMissingDataLeak: testQualityRule(text, "hasMissingDataLeak"),
    hasUnsupportedUtilityIntent: testQualityRule(text, "hasUnsupportedUtilityIntent"),
    hasRecoveryLanguage: testQualityRule(text, "hasRecoveryLanguage"),
    hasUtilitySeparationLanguage: testQualityRule(text, "hasUtilitySeparationLanguage"),
  };
}

export function isBlockingAiCoachingSignal(signalName: AiCoachingQualitySignalName): boolean {
  return BLOCKING_AI_COACHING_SIGNAL_NAMES.has(signalName);
}

export function findAiCoachingQualityFindings(text: string, options: { blockingOnly?: boolean } = {}): AiCoachingQualityFinding[] {
  const findings: AiCoachingQualityFinding[] = [];
  AI_COACHING_QUALITY_RULES.forEach((rule) => {
    if (options.blockingOnly && !isBlockingAiCoachingSignal(rule.signalName)) return;
    const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const pattern = new RegExp(rule.pattern.source, flags);
    for (const match of text.matchAll(pattern)) {
      const matchedText = match[0];
      const index = match.index ?? 0;
      findings.push({
        signalName: rule.signalName,
        match: matchedText,
        snippet: createSnippet(text, index, matchedText.length),
        index,
      });
    }
  });
  return findings.sort((a, b) => a.index - b.index || a.signalName.localeCompare(b.signalName));
}

export function hasBlockingAiCoachingQualityIssue(signals: AiCoachingQualitySignals): boolean {
  return Object.entries(signals).some(([key, value]) => isBlockingAiCoachingSignal(key as AiCoachingQualitySignalName) && value);
}

// 경기 결과로 의도나 관전 여부까지 알 수 없다.
export const UNSUPPORTED_PLAY_INTENT = /(?:때릴|버틸|싸울|쏠|이길|살아남을)\s*생각(?:은|도|을)?\s*(?:안\s*하|없)|의지만\s*앞서|뒤에서\s*구경만\s*(?:하|할|했)|매번\s*얻어맞|정신\s*(?:좀\s*)?차려/u;

export const COACHING_JUDGMENT_WITHHELD = "해당 평가는 행동 근거가 부족해 보류합니다.";

// Counts alone do not establish a rescue rate or rescue ability. Keep this
// narrow: an observed count or a conditional practice instruction is allowed.
export function requiresRescueOpportunityEvidence(text: string): boolean {
  return /연막.{0,30}(?:구출|구조).{0,20}(?:능력.{0,10}(?:부족|보완|낮|못)|(?:성공률|구출률|률).{0,10}(?:\d+(?:\.\d+)?\s*%|부족|낮))/u.test(text);
}

const UNSUPPORTED_JUDGMENT_SIGNALS: AiCoachingQualitySignalName[] = [
  "hasUnsupportedBackupBlame", "hasUnsupportedTeamIntent",
  "hasUnsupportedTeamDismissal", "hasUnsupportedUtilityIntent", "hasLowIsolationMisread",
];

// Identity and server-owned evidence are not provider prose. In particular,
// a nickname containing a flagged word must survive cache normalization.
const NON_PROSE_KEYS = new Set([
  "id", "name", "nickname", "playerId", "player_id", "topicId", "metricId",
  "contextId", "evidenceIds", "evidence", "context", "userStats", "benchmarkStats",
]);

// 운영 응답에서 확인된 모델 오타. 게임 코칭 문맥에 나올 수 없는 단어만 고친다.
// shortcut: 확인된 오타만 고정 목록으로 고친다. 같은 유형이 늘면 형태소 기반 검사로 바꾼다.
const KNOWN_TYPOS: ReadonlyArray<readonly [RegExp, string]> = [
  [/아들(?=과|와|의|이|을|에게|들)/gu, "아군"],
  [/다음\s*경지(?=에서|에는|에)/gu, "다음 경기"],
  [/배기지/gu, "배지"],
  [/쓰리게\s*만들/gu, "쓰러지게 만들"],
  [/눕은(?=\s*아군)/gu, "누운"],
  // 2026-12-06 운영 사례: "먼저 사겠했어도", "교전 직후 주변 경부터 철저히 해 봐".
  [/사겠했/gu, "사격했"],
  [/주변\s*경(?=부터|도)/gu, "주변 경계"],
  [/주변\s*경[을를]/gu, "주변 경계를"],
  // 2026-12-09 운영 사례: 프롬프트 라벨을 그대로 옮긴 "내가 한 소생률은 0%였어".
  [/내가\s*한\s*소생률/gu, "내 소생률"],
];

// 영어 프롬프트 표현이 출력에 옮겨진 사례(스쿼드 "global average 12.20초"). 뜻이 같은 한국어로 바꾼다.
// 모드 이름(solo·duo·squad)은 "solo kill" 같은 지표 문구를 보호하는 기존 모드 검사가 맡으므로 여기서 바꾸지 않는다.
const ENGLISH_TERMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bglobal\s+(?:revive\s+rate|average)\b/giu, "전체 팀 평균"],
  [/\bbenchmark\s+average\b/giu, "비교 평균"],
];

// 사용자 문장에 나와도 되는 라틴 문자: 무기·차량 이름, 단위, 등급, 서비스 이름.
const ALLOWED_LATIN = new Set(
  [...Object.values(WEAPON_NAMES).flatMap((name) => name.match(/[A-Za-z][A-Za-z0-9-]*/gu) ?? []), "BGMS", "PUBG", "HP", "m", "s", "km", "AI"]
    .map((word) => word.toLowerCase()),
);

/**
 * 허용 목록 밖의 라틴 문자 단어를 돌려준다. 닉네임처럼 요청마다 다른 허용어는 extraAllowed로 넘긴다.
 * 등급 표기(A-, B+)와 숫자가 섞인 무기 표기(M416)는 허용한다.
 */
export function findDisallowedLatinWords(text: string, extraAllowed: Iterable<string> = []): string[] {
  const extra = new Set(Array.from(extraAllowed, (word) => word.toLowerCase()));
  // 닉네임은 밑줄·숫자를 포함하므로 단어 단위가 아니라 원문 그대로 먼저 지운다.
  // 긴 닉네임부터 지운다. "Ace"를 먼저 지우면 "AceKing"의 나머지 "King"이 미허용 단어로 남는다.
  const stripped = Array.from(extra).sort((a, b) => b.length - a.length).reduce((current, word) => word ? current.split(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu")).join(" ") : current, text);
  return (stripped.match(/[A-Za-z][A-Za-z0-9_-]*/gu) ?? []).filter((word) => {
    const lower = word.toLowerCase();
    return !ALLOWED_LATIN.has(lower) && !/^[A-D][+-]?$/u.test(word) && !/\d/u.test(word);
  });
}

export function sanitizeAiCoachingLanguageText(text: string): string {
  // Some callers pass the entire JSON response, others a single prose field.
  // Never sentence-split serialized JSON: it can erase fields or corrupt IDs.
  if (/^\s*[\[{]/u.test(text)) {
    try {
      const parsed: unknown = JSON.parse(text);
      return JSON.stringify(sanitizeAiCoachingLanguage(parsed));
    } catch {
      // Malformed JSON is still rejected by the caller's schema boundary.
      // Do not turn malformed structured content into valid-looking prose.
      return text;
    }
  }
  const typoFixed = [...KNOWN_TYPOS, ...ENGLISH_TERMS].reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), text);
  const sentences = typoFixed.split(/(?<=[.!?。！？])\s+|\n+/u);
  let changed = typoFixed !== text;
  const cleaned = sentences.map((sentence) => {
    if (UNSUPPORTED_JUDGMENT_SIGNALS.some((signal) => testQualityRule(sentence, signal))) {
      changed = true;
      return COACHING_JUDGMENT_WITHHELD;
    }
    return sentence;
  });
  if (!changed) return text;
  // 오타만 고친 경우는 원래 줄바꿈을 유지한다.
  if (cleaned.every((sentence, index) => sentence === sentences[index])) return typoFixed;
  return cleaned.filter((sentence, index) => sentence !== COACHING_JUDGMENT_WITHHELD
    || cleaned[index - 1] !== sentence).join(" ");
}

export function sanitizeAiCoachingLanguage<T>(value: T): T {
  if (typeof value === "string") {
    return sanitizeAiCoachingLanguageText(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAiCoachingLanguage(item)) as T;
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, NON_PROSE_KEYS.has(key) ? item : sanitizeAiCoachingLanguage(item)])
    ) as T;
  }

  return value;
}

/** Negation immediately following a matched coaching verb, scoped to its clause. */
export function isNegatedCoachingDirectiveTail(tail: string): boolean {
  const continuation = tail.trimStart().replace(/^(?:해야|하여야|야)\s*/u, '');
  return /^(?:(?:한다는|하는|하라는|한다)\s*)?(?:뜻|의미|것)(?:은|는|이)?\s*(?:(?:결코|전혀)\s*)?(?:아니|아닙|아닌|아닐)/u.test(continuation)
    || /^할\s*필요(?:가|는)?\s*없/u.test(continuation)
    || /^(?:해야|한다|한)?고\s*(?:단정|판단|평가)할\s*수\s*없/u.test(continuation)
    || /^(?:해서|하여서|서)는\s*안\s*(?:됩|되)/u.test(continuation);
}
