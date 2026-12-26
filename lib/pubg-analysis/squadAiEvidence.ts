import { squadContributions, squadMildPraise, squadSignature, varyReportTail, type SquadAward, type SquadReview } from "./squadReview";
import { MAP_NAMES } from './constants';
import { UNSUPPORTED_PLAY_INTENT, COACHING_JUDGMENT_WITHHELD, findDisallowedLatinWords, requiresRescueOpportunityEvidence } from './aiCoachingQuality';
import { hasSquadFeedbackContent, isSquadWithheldCopy, SQUAD_SPICY_PASS_LINES, squadMetricWithheldCopy, squadWithheldCopy } from './squadAiPolicy';
import { selectSquadTeamLine, squadTeamLineMaterials, verifySquadTeamLine } from './squadTeamLine';
import { isSquadTradeLatencyEvaluable } from './squadEvidenceSamples';
import { SQUAD_INITIATIVE_MIN_ATTEMPTS, SQUAD_LOW_DAMAGE_MIN_MATCHES, friendlyFireLine, hasLowSurvivedDamage, squadMemberFaultFeedback, type SquadMemberRecords } from './squadMemberRecords';
import { type SquadCardEvidence, pickVariant, replaceRetiredJabs, squadCloserSeed, squadLineSeed, selectSquadMemberPunchlines, selectSquadPunchlines, squadMemberPraise, squadHighShareFloor, squadPunchlineJabVariants, squadSpicyCloser, squadOverallOpinion, toSpicySquadFact } from './squadPunchlines';

const BACKUP_SPEED_PATTERN = /백업|트레이드|복수.*(?:속도|시간)|trade.?latency|backup/i;

// Keep absent observations out of coaching, including results read from cache.
const metrics = [
  { key: "avgIsolation", label: "대열 유지", pattern: /고립|대열|이탈|isolation/i },
  { key: "avgTradeLatency", label: "백업 속도", pattern: BACKUP_SPEED_PATTERN },
  { key: "totalSmokeRescues", label: "연막 구출", pattern: /연막|smoke/i },
  { key: "totalRevives", label: "아군 소생", pattern: /소생|부활|revive/i },
  { key: "avgCoverRate", label: "엄호·집중사격", pattern: /엄호|커버|집중\s*(?:사격|화력)|동시\s*교전|화력\s*(?:집중|지원)|(?:지원|협동|교차)\s*사격|사격\s*지원|크로스\s*파이어|cover|focus.?fire|crossfire|supporting.?fire/i },
  { key: "totalTeamWipes", label: "전멸 기여", pattern: /전멸|team.?wipe/i },
] as const;

function isObserved(stats: Record<string, unknown>, key: string): boolean {
  const value = stats[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && (key !== "avgCoverRate" || value <= 1);
}

export function hasSquadObservations(stats: Record<string, unknown>): boolean {
  return metrics.some(({ key }) => isObserved(stats, key));
}

export interface SquadEvidencePolicyOptions {
  review?: SquadReview;
  teamMode?: "duo" | "squad";
  // "spicy"만 넘김 문장으로 바꾼다. 그 밖의 값은 기존 보류 문구를 쓴다.
  coachingStyle?: string;
  benchmarkStats?: Record<string, unknown> | null;
  performance?: { enemyDowns?: unknown; teamDowns?: unknown } | null;
  matchesSummary?: ReadonlyArray<{ winPlace?: unknown; matchId?: unknown }> | null;
  analyzedMatchCount?: number;
  cardEvidence?: SquadCardEvidence;
}

// 살리지 않는 것이 맞는 상황이 많아 소생·연막의 비율과 능력 평가는 말하지 않는다. 횟수와 기절 후 대응 기록은 그대로 둔다.
const RESCUE_ABILITY_PATTERN = /생존\s*케어|(?:소생|부활|연막|구출|복구).{0,20}(?:능력|우수|부족|잘하|못하|훌륭|평균\s*대비)/i;
const RESCUE_RATE_PATTERN = /(?:소생|부활|연막|구출|복구).{0,20}(?:성공률|확률|비율|률|퍼센트|%)/i;
// 복수가 "늦었다"는 시간 판정. 백업 속도가 실제로 느린 재료(backup_slow)가 있을 때만 남긴다. 기절 후 대응은 횟수라 시간 표현의 근거가 아니다.
const LATE_TRADE_PATTERN = /(?:복수|백업).{0,20}(?:늦게|늦었|느리게|느렸)|덜\s*기다리게/u;

const TIME_FOLLOWUP = /^(?:무려\s*)?\d+(?:\.\d+)?\s*초(?:나|가|씩|밖에|도)?\s*(?:걸|소요|늦|느|야|다|입니다)/u;

function isBackupTiming(sentence: string): boolean {
  return !isSquadWithheldCopy(sentence) && (BACKUP_SPEED_PATTERN.test(sentence)
    || /복수.{0,24}(?:느리|느려|느렸|느린|늦|걸렸|걸린|지연)|(?:느린|늦은)\s*복수/u.test(sentence));
}

const ANALYZED_SCOPE = /(?:최근 \d+경기 중 )?상세 분석 가능한 \d+경기(?:\s*(?:기준|동안|에서|중))?(?:으로|에서)?,?\s*/u;
const SCOPE_BEFORE_RECENT = new RegExp(`${ANALYZED_SCOPE.source}(?=최근 \\d+경기)`, "gu");
// 자모로 풀어 "했어, 봤어, 거뒀네"처럼 ㅆ 받침 뒤의 종결 어미를 한 번에 본다.
const FINITE_ENDING = new RegExp(`(?:\u11BB(?:${"어|다|네".normalize("NFD")})|${"낮아|높아|많아|적어|느려|빨라|니다|이야".normalize("NFD")})$`, "u");
const WIN_COUNT = /우승(?:\s*기록)?(?:은|이|을)?\s*(?:\d+|한|두|세|네)\s*(?:회|번|차례)|(?:\d+|한|두|세|네)\s*(?:회|번|차례)(?:의)?\s*우승/u;

/** 상세 분석 경기 수에 붙은 우승을 순위가 있는 전체 경기 기준으로 바로잡는다. 종결 표현이 아니라 문장 안의 범위로 판정한다. */
function correctWinScope(text: string, scope: string, total: number, wins: number): string {
  const count = `최근 ${total}경기에서 우승 ${wins}회`;
  return text.split(/(?<=[.!?。！？])\s+/u).map(sentence => {
    const win = WIN_COUNT.exec(sentence);
    if (!win || !ANALYZED_SCOPE.test(sentence.slice(0, win.index))) return sentence;
    const before = sentence.slice(0, win.index).replace(new RegExp(`${ANALYZED_SCOPE.source}$`, "u"), "");
    // 이미 전체 경기 범위가 우승 바로 앞에 있으면 그대로 둔다.
    if (/최근 \d+경기(?:\s*(?:에서|중|동안|기준))?\s*$/u.test(before)) return sentence;
    const tail = sentence.slice(win.index + win[0].length).replace(/^을/u, "를");
    if (before.trim()) return `${before}${count}${tail}`;
    // 뒤에 다른 팀 지표가 이어지면 문장을 나누고 원래 범위를 돌려준다.
    const next = /^[^\d,]{0,12}?(?:고|며|지만|는데|으나|면서),?\s+(?=.*\d)(.+)$/u.exec(tail);
    if (next) return `${count}를 기록했습니다. ${/^최근 \d+경기|^상세 분석/u.test(next[1]) ? "" : scope}${next[1]}`;
    return /^[^\d]{0,14}$/u.test(tail) ? `${count}를 기록했습니다.` : `${count}${tail}`;
  }).join(" ");
}

const REVIVE_TOPIC = /소생|부활|구조(?!물)|(?:아군|팀원|짝꿍|기절|누운)[^.!?]{0,20}(?:살[려리린렸]|일으[키켜킨])/u;
const MEASURED_CLAIM = /률|율|%|퍼센트|확률|\d+\s*(?:회|번|명)|낮|높|부족|못|없/u;
const OTHER_TOPIC = /복수|백업|우승|치킨|순위|TOP|\d+등|경기당|피해량|딜|킬|교전|생존/u;

/** 소생 기록만 말하는 문장인지 본다. 다른 지표를 말하는 절이 함께 있으면 약점에 남긴다. */
function onlyRevives(sentence: string): boolean {
  return !isSquadWithheldCopy(sentence) && REVIVE_TOPIC.test(sentence) && MEASURED_CLAIM.test(sentence)
    && !sentence.split(/지만|는데|반면|그러나|이고|[았었했]고|으?며|,/u).some(clause => !REVIVE_TOPIC.test(clause) && OTHER_TOPIC.test(clause));
}

const TEAM_PRAISE = /우수|뛰어[난나]|훌륭|탁월|완벽|증명|입증|자랑|압도|돋보|빛나|놀라|대단|협동력|팀워크|호흡/u;

/**
 * 코칭 칸에 나갈 맵 이야기를 약점 문장이 되풀이하는지 본다. 이야기 문장을 그대로 옮겼거나,
 * 같은 "N판 중 M판"을 다시 말하면서 새 숫자·맵·내용이 없을 때만 반복이다. 새 정보가 섞인 문장은 남긴다.
 */
function repeatsStory(sentence: string, story: string): boolean {
  const compact = (text: string) => text.replace(/[\s.,!?~]+/gu, "");
  const told = compact(story);
  const line = compact(sentence);
  if (line.length >= 8 && told.includes(line)) return true;
  const ratio = /\d+판중\d+판/u.exec(line)?.[0];
  if (!ratio || !told.includes(ratio)) return false;
  const numbers = new Set(story.match(/\d+(?:\.\d+)?/gu));
  if ((sentence.match(/\d+(?:\.\d+)?/gu) ?? []).some(value => !numbers.has(value))) return false;
  if (Object.values(MAP_NAMES).some(map => sentence.includes(map) && !story.includes(map))) return false;
  // 어미만 바꾼 표현은 앞 두 글자로 같은 말로 본다. 처음 나온 말은 하나("미만", "넘겼어")까지만 허용한다.
  const fresh = (sentence.replace(/\d\S*/gu, " ").match(/[가-힣]{2,}/gu) ?? []).filter(word => !told.includes(word.slice(0, 2)));
  return fresh.length <= 1;
}

/** 모델 원본과 정책 적용 결과를 비교해 바뀐 칸 이름만 돌려준다. 문장 내용은 담지 않아 로그에 남겨도 된다. */
export function listReplacedSquadFields(raw: unknown, processed: unknown): string[] {
  const before = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const after = (processed && typeof processed === "object" ? processed : {}) as Record<string, any>;
  const changed: string[] = [];
  for (const field of ["summary", "strength", "weakness", "coaching", "overallOpinion"]) {
    if (typeof before[field] === "string" && before[field] !== after[field]) changed.push(field);
  }
  if (Array.isArray(before.teamLines) && before.teamLines.length > 0 && !after.teamLine) changed.push("teamLines");
  if (Array.isArray(before.memberFeedbacks)) {
    before.memberFeedbacks.forEach((member: any, index: number) => {
      for (const field of ["praise", "fault", "advice"]) {
        if (typeof member?.[field] === "string" && member[field] !== after.memberFeedbacks?.[index]?.[field]) changed.push(`memberFeedbacks[${index}].${field}`);
      }
    });
  }
  return changed;
}

// 약점 기준을 통과하지 않은 개인에게는 관측 범위와 복기할 장면만 제안한다.
function memberReview(records: SquadMemberRecords | null | undefined, spicy: boolean, used: Set<string>, seed: string, life?: SquadReview["members"][number]): string {
  const { initiative, damage, firstDeaths: first } = records ?? {};
  const distinct = (...lines: string[]) => {
    const line = pickVariant(lines.filter(value => !used.has(value)), seed) ?? lines[0];
    used.add(line);
    return line;
  };
  const review = (fact: string, scene: string) => spicy
    ? `${fact}야. ${scene} 돌아봐.`
    : `${fact}입니다. ${scene} 돌아보세요.`;
  if (initiative && Number.isInteger(initiative.attempts) && initiative.attempts >= SQUAD_INITIATIVE_MIN_ATTEMPTS
    && Number.isInteger(initiative.successes) && initiative.successes >= 0 && initiative.successes <= initiative.attempts) {
    if (spicy) {
      const fact = `선제 타격 ${initiative.attempts}회 중 ${initiative.successes}회 성공.`;
      // 시도 자체가 먼저 맞힌 교전이다. 성공으로 집계되지 않아도 상대 선타나 패배로 볼 수 없다.
      const missed = initiative.attempts - initiative.successes;
      if (!missed) return `${fact} ${distinct(
        "인사 한 번 빠르네. 다음엔 첫발 맞히자마자 핑도 찍어서 팀원들한테 소개해 줘.",
        "선빵 출석률 만점. 다음엔 첫발 넣고 바로 엄폐해서 답장은 받지 말자.",
      )}`;
      return `${fact} 나머지 ${missed}회도 먼저 맞히긴 했어. ${distinct(
        "한 대 맞혔다고 바로 뛰어가진 마. 바위 뒤에 걔 친구도 있으면 어쩌려고.",
        "첫발 맞히면 핑 좀 찍어 줘. 팀원들도 킬 맛 좀 보자.",
        "다음엔 적이 숨은 바위 끝에 조준점 대 놔. 궁금해서 꼭 한 번 더 내다보더라.",
      )}`;
    }
    return `선제 타격 성공은 ${initiative.attempts}회 중 ${initiative.successes}회입니다. ${distinct(
      "먼저 맞힌 뒤에는 바로 따라가기보다 엄폐물에서 상대의 다음 움직임을 확인해 보세요.",
      "먼저 맞힌 뒤에는 상대 위치를 핑으로 찍어 팀원과 함께 노려 보세요.",
      "먼저 맞힌 뒤에는 상대가 가린 엄폐물 끝에 조준점을 미리 맞춰 보세요.",
      "먼저 맞힌 뒤에는 옆으로 옮겨 다른 각도에서 다시 쏴 보세요.",
    )}`;
  }
  if (spicy && life && life.played >= 5 && !initiative && first && first.matches >= 3) {
    const shortest = first.count ? `, 팀에서 생존 시간이 가장 짧았던 판은 비교 가능한 ${first.matches}판 중 ${first.count}판` : "";
    const task = distinct(
      "착륙하자마자 총부터 챙겨. 신발은 치킨 먹고 쇼핑하자.",
      "다음 판엔 내릴 집부터 핑 찍자. 주소를 알아야 팀원도 찾아오지.",
      "다음엔 뛰기 전에 숨을 곳부터 찍어. 평지 한가운데서 연막 찾으면 이미 늦어.",
      "다음엔 착륙 전에 옆집에 몇 명 내리는지 불러 줘. 이웃 소개는 네 담당이야.",
    );
    return `5분 이상 버틴 판은 ${life.played}판 중 ${life.survived}판${shortest}. ${task}`;
  }
  if (damage && Number.isInteger(damage.matches) && damage.matches >= SQUAD_LOW_DAMAGE_MIN_MATCHES && Number.isFinite(damage.avg) && damage.avg >= 0) {
    const fact = `5분 이상 생존한 ${damage.matches}경기의 평균 피해량은 ${damage.avg}`;
    if (spicy && damage.avg > 0) {
      const task = distinct(
        "첫 탄 맞힌 장면에서 멈춰 봐. 상대가 엄폐하기 전에 한 발 더 꽂을 각이 있었어?",
        "딜량표는 잠깐 접어 둬. 네가 쏜 적을 아군도 볼 수 있었는지 팀원 시점으로 돌려 봐.",
        "다음엔 한 대 맞히자마자 방향도 불러 줘. “쟤 딸피”만 들으면 팀원은 “쟤가 누군데”부터 물어봐야 돼.",
        "다음엔 같은 창문에서 두 번 쏘지 마. 두 번째엔 상대도 거기 조준하고 있겠다.",
        "상대가 바위 뒤로 숨으면 어느 쪽으로 갔는지 불러 줘. 숨바꼭질은 술래가 많아야 재밌지.",
        "첫 탄 맞히고 바로 장전할 땐 엄폐부터 해. 장전 중에 눈 마주치면 진짜 민망하다.",
      );
      return `${fact}. ${task}`;
    }
    if (damage.avg > 0) return `${fact}입니다. ${distinct(
      "다음 판에서는 첫 탄을 맞힌 뒤 적의 방향을 팀원에게 알려 보세요.",
      "다음 판에서는 같은 자리에서 다시 쏘기 전에 옆 엄폐물로 옮겨 보세요.",
      "다음 판에서는 장전하기 전에 엄폐물 뒤로 먼저 들어가 보세요.",
      "다음 판에서는 팀원이 보고 있는 적을 함께 조준해 보세요.",
    )}`;
    const scene = "처음 적을 볼 기회가 있었는지";
    return spicy ? `${fact}. ${scene} 돌아봐.` : `${fact}입니다. ${scene} 돌아보세요.`;
  }
  if (!first || !Number.isInteger(first.matches) || first.matches < 3 || !Number.isInteger(first.count) || first.count < 0 || first.count > first.matches) return "";
  // firstDeaths는 생존 시간이 기록된 팀원 중 생존 시간이 가장 짧았던 횟수다. 사망 순서나 탈락 시각으로 말하지 않는다.
  return review(`비교한 ${first.matches}경기 중 생존 시간 팀 내 최단은 ${first.count}회`,
    first.count > 0 ? "생존 시간이 가장 짧았던 판의 마지막 교전 장면을" : "가장 일찍 끝난 판의 마지막 교전 장면을");
}

export function applySquadEvidencePolicy<T>(result: T, stats: Record<string, unknown>, grade: string | null, scores?: Record<string, unknown>, roleProfiles: Array<{ name: string; shares?: Record<string, number | null>; totalKills?: number | null; records?: SquadMemberRecords | null }> = [], options: SquadEvidencePolicyOptions = {}): T & { awards?: SquadAward[]; roasts?: SquadAward[] } {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid squad coaching result");
  const coachingStyle = options.coachingStyle;
  const review = coachingStyle === "spicy" ? options.review : undefined;
  const mildReview = coachingStyle === "mild" ? options.review : undefined;
  // 백업 속도는 복수 표본이 기준 미만이면 관측되지 않은 것으로 보고, 해당 문장을 보류한다.
  const tradeLatencyEvaluable = isSquadTradeLatencyEvaluable(stats);
  const missing = metrics.filter(({ key }) => !isObserved(stats, key)
    || (key === "avgTradeLatency" && !tradeLatencyEvaluable)
    || (key === "avgCoverRate" && scores !== undefined && !isObserved(scores, "focusFire")));
  // 새 응답과 캐시에서 같은 canonical 기록으로 재료를 한 번만 고른다.
  const lineSeed = squadLineSeed(options);
  const teamPunchlines = selectSquadPunchlines({ teamMode: options.teamMode, stats, performance: options.performance, benchmarkStats: options.benchmarkStats, matchesSummary: options.matchesSummary, roleProfiles })
    // 착한맛은 우승이 없다는 사실을 요약이나 점검할 기록으로 내세우지 않는다.
    .filter(item => !mildReview || item.id !== "wins_zero");
  const backupSlow = teamPunchlines.some(item => item.id === "backup_slow");
  // 닉네임은 라틴 문자여도 허용한다. 그 밖의 영어 단어가 남은 문장은 화면에 내보내지 않는다.
  const memberNames = roleProfiles.map(profile => profile.name);
  // 저장된 답변에는 라벨만 지워져 사실과 한마디가 마침표 없이 붙은 문장이 있다. 앞이 종결 어미일 때만 나눈다.
  const jabOpenings = teamPunchlines.flatMap(item => squadPunchlineJabVariants(item.id)).map(jab => jab.split(/(?<=[.!?])\s+/u)[0]);
  const splitBeforeJab = (text: string) => jabOpenings.reduce((value, jab) => value.split(` ${jab}`)
    .reduce((left, right) => `${left}${FINITE_ENDING.test(left.slice(-3).normalize("NFD")) ? "." : ""} ${jab}${right}`), text);
  const clean = (text: unknown, field?: string): unknown => {
    if (typeof text !== "string") return text;
    // Split at sentence ends, not decimal points (e.g. 5.36 seconds).
    let sentences = splitBeforeJab(coachingStyle === "spicy" ? replaceRetiredJabs(text) : text).split(/(?<=[.!?。])\s+|\n+/);
    // 다른 약점과 한 문장에 섞여도 속도 판정을 먼저 거른다. 뒤에 딸린 시간만 남기지 않는다.
    if (field === "weakness" && coachingStyle === "spicy" && !backupSlow) {
      sentences = sentences.filter((sentence, i, all) => !isBackupTiming(sentence)
        && !(i > 0 && isBackupTiming(all[i - 1]) && TIME_FOLLOWUP.test(sentence.trim())));
    }
    return [...new Set(sentences.map((sentence) => {
      if (options.teamMode === "duo" && /스쿼드|(?:^|[^\d])[34]\s*(?:인|명)|[세네]\s*명|나머지 팀원들|다른 두 명|한 명은.{0,18}다른 한 명은|(?:엄호|견제)하면서\s*(?:동시에\s*)?소생|소생하면서\s*(?:엄호|견제)/u.test(sentence)) return "";
      if (options.teamMode === "squad" && (/듀오/u.test(sentence)
        || (roleProfiles.length < 4 && /(?:^|[^\d])4\s*(?:인|명)|네 명/u.test(sentence)))) return "";
      if (findDisallowedLatinWords(sentence, memberNames).length > 0) return "";
      if (!backupSlow && LATE_TRADE_PATTERN.test(sentence)) return "";
      // 이미 보류 문구인 문장은 다시 판정하지 않아 캐시를 여러 번 읽어도 결과가 같다.
      if (isSquadWithheldCopy(sentence)) return sentence;
      if (requiresRescueOpportunityEvidence(sentence)
        && (!isObserved(stats, "totalTeammateKnocks") || stats.totalTeammateKnocks === 0 || !isObserved(stats, "totalSmokeRescues"))) {
        return stats.totalTeammateKnocks === 0
          ? squadWithheldCopy(coachingStyle, "rescueNoOpportunity")
          : squadWithheldCopy(coachingStyle, "rescueLow");
      }
      if (/독립\s*운동가/u.test(sentence) || UNSUPPORTED_PLAY_INTENT.test(sentence)) return "";
      if (/연막\s*(?:구출|구조|소생|복구)[^.!?]{0,25}\d+\s*(?:회|건|번)[^.!?]{0,12}(?:그[침쳤치]|불과|뿐|밖에|고작|부족|아쉽)/u.test(sentence)) return "";
      if (/연막.{0,35}(?:아껴|아꼈|안\s*쓰|쓰지\s*않|국\s*끓)/.test(sentence)) return "연막 구출 성공 횟수만으로 연막 사용 여부나 구출 의도를 판단할 수 없습니다.";
      const unavailable = missing.find(({ pattern }) => pattern.test(sentence));
      if (unavailable) return squadMetricWithheldCopy(coachingStyle, unavailable.label);
      if (scores !== undefined && (RESCUE_ABILITY_PATTERN.test(sentence) || RESCUE_RATE_PATTERN.test(sentence))) {
        return "";
      }
      if (!grade && /(?:종합|스쿼드|협동|전체|시너지)\s*(?:등급|평가|점수)|총점|[SABCD][+-]?\s*(?:등급|Grade|급)|\b[SABCD][+-]?(?:입니다|라고\s*평가)/i.test(sentence)) {
        return squadWithheldCopy(coachingStyle, "grade");
      }
      return sentence;
    }).filter(sentence => sentence.trim() !== ""))].join(" ");
  };
  const data = result as Record<string, unknown>;
  const output: Record<string, unknown> = { ...data, squadGrade: grade };
  for (const field of ["summary", "strength", "weakness", "coaching", "overallOpinion"]) {
    output[field] = clean(data[field], field);
  }
  // 칸 성격에 맞지 않는 문장을 뺀다. 약점 칸의 칭찬 재료, 강점 칸의 놀림 재료, 코칭 칸의 재료 사실·한마디와 점수만 되읽는 문장이다.
  // 재료는 사실 문장(범위 머리말·끝맺음 제외)이나 그 재료의 한마디가 문장에 들어 있으면 같은 재료로 본다.
  const compact = (text: string) => text.replace(/\s+/gu, "");
  const factCore = (fact: string) => compact(fact.replace(/^(?:최근 \d+경기 중 )?상세 분석 가능한 \d+경기 기준\s*/u, "")
    .replace(/(?:느립니다|빠릅니다|높습니다|낮습니다|많습니다|적습니다|입니다|했습니다)\.$/u, ""));
  const jabSentences = (id: string) => squadPunchlineJabVariants(id).flatMap(jab => jab.split(/(?<=[.!?])\s+/u)).map(compact);
  const citesPunchline = (sentence: string, kinds: readonly string[]) => teamPunchlines.some(item => kinds.includes(item.kind)
    && (compact(sentence).includes(factCore(item.fact)) || jabSentences(item.id).some(jab => compact(sentence).includes(jab))));
  // 대조가 든 문장("우승 1회를 기록했지만 나머지 두 경기에서는 …")은 뒤 절이 칸에 맞는 내용일 수 있어 남긴다.
  const CONTRAST = /지만|는데|반면|그러나|하지만/u;
  // 전체 팀 평균보다 느린 백업은 강점이 아니다("0.47초 느리지만 빠른 복구가 돋보여"). 다른 지표가 섞인 문장은 건드리지 않는다.
  const slowerBackup = tradeLatencyEvaluable && Number(options.benchmarkStats?.avgTradeLatency) > 0
    && Number(stats.avgTradeLatency) > Number(options.benchmarkStats?.avgTradeLatency);
  const onlyBackup = (sentence: string) => BACKUP_SPEED_PATTERN.test(sentence) && !isSquadWithheldCopy(sentence)
    && !REVIVE_TOPIC.test(sentence) && !OTHER_TOPIC.test(sentence.replace(/백업/gu, ""));
  const misplaced: Record<string, (sentence: string) => boolean> = {
    strength: sentence => (slowerBackup && onlyBackup(sentence)) || (!CONTRAST.test(sentence) && citesPunchline(sentence, ["roast"])),
    // 소생률은 높을 때 칭찬으로만 쓴다. 낮아도 확킬이나 포기한 판단이 섞여 약점이 아니다.
    weakness: sentence => onlyRevives(sentence) || /연막\s*(?:구출|구조|소생|복구)[^.!?]{0,20}(?:\d+\s*(?:회|건|번)|없었|없습니다|못했|한\s*번도)/u.test(sentence)
      || (!CONTRAST.test(sentence) && citesPunchline(sentence, ["hype"])),
    coaching: sentence => (!CONTRAST.test(sentence) && citesPunchline(sentence, ["roast", "hype"])) || /점수\S*\s*\d+(?:\.\d+)?\s*점/u.test(sentence),
  };
  // 프롬프트의 캐리 별명 틀을 이름 없이 그대로 옮긴 조각("화력의 49%를 혼자 떠안은 캐리")은 문장이 아니라 뺀다.
  const NICKNAME_FRAGMENT = /^화력의\s*\d+(?:\.\d+)?%를\s*혼자\s*떠안은\s*캐리[.!]?$/u;
  // 매운맛은 일반 보류 문구가 넘김 문장으로 바뀌어 들어온다(sanitizeSquadAbilityClaims). 두 말투의 일반 보류 문구를 같이 본다.
  const genericWithheld = new Set<string>([COACHING_JUDGMENT_WITHHELD, ...SQUAD_SPICY_PASS_LINES]);
  // 피해량 지적 기준에 걸린 팀원을 캐리·화력 엔진으로 부르는 문장은 개인 칸 지적과 모순이라 뺀다(2026-12-06 운영 점검, 개인 칭찬과 같은 기준).
  const lowDamageNames = roleProfiles.filter(profile => hasLowSurvivedDamage(profile.records)).map(profile => profile.name.toLowerCase());
  // 이름이 화력 별명과 같은 절에 있을 때만 본다. 대조 접속으로 나뉜 다른 팀원의 캐리, 킬 몫 칭찬, 이름이 더 긴 다른 팀원(AceKing)은 남긴다.
  // 소수점("54.5%")은 문장 끝이 아니다.
  const DAMAGE_CARRY = /화력\s*엔진|화력의\s*중심|(?:화력|딜)(?:[^,.!?]|\.(?=\d))*?(?:혼자\s*떠안|캐리)/u;
  // 별명을 받은 주어인지 본다: 이름 뒤에 주격·주제·관형 조사가 오거나 "캐리 이름" 꼴이다. "Ace 대신 Bravo가 …"의 Ace는 아니다.
  const namedIn = (clause: string, name: string) => {
    const lower = clause.toLowerCase();
    for (let at = lower.indexOf(name); at >= 0; at = lower.indexOf(name, at + 1)) {
      const before = lower[at - 1] ?? "", after = lower.slice(at + name.length);
      if (/[a-z0-9_-]/u.test(before) || /^[a-z0-9_-]/u.test(after)) continue;
      if (/^(?:은|는|이|가|의)/u.test(after) || /캐리\s*$/u.test(lower.slice(0, at))) return true;
    }
    return false;
  };
  const carryOfLowDamage = (sentence: string) => sentence.split(/지만|는데|반면|그러나|하지만|,/u)
    .some(clause => DAMAGE_CARRY.test(clause) && lowDamageNames.some(name => namedIn(clause, name)));
  // 균등 몫과 큰 차이가 없는 딜 비중(4인 31%)을 혼자 떠안았다고 부르는 문장도 뺀다.
  const carryOfEvenShare = (sentence: string) => roleProfiles.length > 0 && sentence.split(/지만|는데|반면|그러나|하지만|,/u).some(clause => {
    const share = /(\d+(?:\.\d+)?)\s*%/u.exec(clause);
    return share !== null && DAMAGE_CARRY.test(clause) && Number(share[1]) < squadHighShareFloor(roleProfiles.length);
  });
  for (const field of ["summary", "strength", "weakness", "coaching"]) {
    if (typeof output[field] !== "string") continue;
    const sentences = (output[field] as string).split(/(?<=[.!?。！？])\s+/u).map(sentence => sentence.trim()).filter(Boolean);
    // 보류 문구는 대신 쓸 팀 재료가 있을 때만 뺀다. 재료가 없으면 근거 없는 판단을 막은 흔적으로 남긴다.
    output[field] = sentences.filter((sentence) => !(teamPunchlines.length > 0 && genericWithheld.has(sentence))
      && !misplaced[field]?.(sentence)
      && !NICKNAME_FRAGMENT.test(sentence) && !carryOfLowDamage(sentence) && !carryOfEvenShare(sentence)).join(" ");
  }
  // 요약이 모두 빠지면 첫 팀 재료로 채운다. 순위·우승 밖의 재료는 상세 분석 범위를 붙인다. 다시 읽을 때는 요약이 차 있어 결과가 같다.
  const scope = options.analyzedMatchCount && (options.matchesSummary?.length ?? 0) > options.analyzedMatchCount
    ? `최근 ${options.matchesSummary!.length}경기 중 상세 분석 가능한 ${options.analyzedMatchCount}경기 기준 ` : "";
  const firstPunchline = teamPunchlines[0];
  if (typeof output.summary === "string" && !output.summary.trim() && firstPunchline) {
    const fact = `${scope && !["wins", "bestRank"].includes(firstPunchline.metric) ? scope : ""}${firstPunchline.fact}`;
    output.summary = coachingStyle === "spicy" ? toSpicySquadFact(fact) : fact;
  }
  // 우승이 1회 이상이면 뒤 사실과 대조가 아니므로 "기록했지만"으로 잇지 않고 문장을 나눈다. 0회 뒤의 대조는 그대로 둔다.
  const splitFalseContrast = (text: unknown) => typeof text === "string"
    ? text.replace(/우승\s*([1-9]\d*)\s*회를?\s*(?:기록했|거두었|거뒀|달성했)지만\s*/gu, coachingStyle === "spicy" ? "우승 $1회를 기록했네. " : "우승 $1회를 기록했습니다. ")
    : text;
  // 수치 뒤에 바로 "~면서"를 붙인 어색한 연결("기록이 5회면서")은 "~이고"로 고친다.
  const fixNumericMyeonseo = (text: unknown) => typeof text === "string" ? text.replace(/(\d+(?:\.\d+)?\s*(?:회|%|초|경기))면서\s/gu, "$1이고 ") : text;
  for (const field of ["summary", "strength", "overallOpinion"]) output[field] = fixNumericMyeonseo(splitFalseContrast(output[field]));
  // 순위·우승은 전체 최근 경기 기준이라 상세 분석 범위를 앞에 붙이면 기준 경기 수가 두 개가 된다. 뒤에 다른 범위가 오면 앞 범위를 뗀다.
  for (const field of ["summary", "strength", "weakness", "coaching", "overallOpinion"]) {
    if (typeof output[field] === "string") output[field] = (output[field] as string).replace(SCOPE_BEFORE_RECENT, "");
  }
  // 착한맛에서 상세 분석 범위를 우승에 붙인 문장은 우승 기준 경기 수로 바로잡는다. 뒤에 이어진 팀 지표에는 원래 범위를 돌려준다.
  if (mildReview && scope) {
    const places = options.matchesSummary!.map(match => match.winPlace);
    for (const field of ["summary", "strength", "overallOpinion"]) {
      if (typeof output[field] === "string") output[field] = correctWinScope(output[field] as string, scope, places.length, places.filter(place => place === 1).length);
    }
  }
  // 백업 속도 차이가 칭찬 기준(30%)보다 작으면 착한맛에서 우수함의 근거로 쓰지 않고 측정값만 남긴다. 다른 지표가 섞인 문장은 건드리지 않는다.
  if (coachingStyle === "mild" && tradeLatencyEvaluable && !teamPunchlines.some(item => item.id === "backup_fast")) {
    const average = Number(options.benchmarkStats?.avgTradeLatency);
    const fact = `백업 속도 평균은 ${(Number(stats.avgTradeLatency) / 1000).toFixed(2)}초${average > 0 ? `, 전체 팀 평균은 ${(average / 1000).toFixed(2)}초` : ""}입니다.`;
    for (const field of ["summary", "strength", "overallOpinion"]) {
      if (typeof output[field] !== "string") continue;
      output[field] = (output[field] as string).split(/(?<=[.!?。！？])\s+/u).map(sentence =>
        onlyBackup(sentence) && TEAM_PRAISE.test(sentence)
          ? `${ANALYZED_SCOPE.exec(sentence)?.[0].trim().concat(" ") ?? scope}${fact}` : sentence).join(" ");
    }
  }
  // 앞 칸에 이미 나온 문장은 뒤 칸에서 뺀다(요약=강점, 약점=코칭 반복). 분석 범위 머리말 차이는 같은 문장으로 본다.
  const sentenceKey = (sentence: string) => sentence.replace(/^(?:최근 \d+경기 중 )?상세 분석 가능한 \d+경기 기준\s*/u, "").replace(/\s+/gu, "");
  const seenSentences = new Set<string>();
  for (const field of ["summary", "strength", "weakness", "coaching"]) {
    if (typeof output[field] !== "string") continue;
    output[field] = (output[field] as string).split(/(?<=[.!?。！？])\s+/u).filter((sentence) => {
      const key = sentenceKey(sentence.trim());
      if (!key || seenSentences.has(key)) return false;
      seenSentences.add(key);
      return true;
    }).join(" ");
  }
  // 이전 캐시는 한줄평으로 총평을 덮어썼다. 카드 후보는 그대로 재검증한다.
  if (typeof data.teamLine === "string" && data.teamLine.trim() && data.overallOpinion === data.teamLine) {
    output.overallOpinion = coachingStyle === "spicy" ? "" : "다음 경기에서도 지금의 호흡을 이어가 보세요.";
  }
  // 총평이 다른 칸 문장을 그대로 반복하면 그 문장을 빼고, 남는 게 없으면 맛에 맞는 마무리 한마디를 쓴다.
  if (typeof output.overallOpinion === "string" && output.overallOpinion.trim()) {
    const used = new Set(["summary", "strength", "weakness", "coaching"].flatMap(field => typeof output[field] === "string"
      ? (output[field] as string).split(/(?<=[.!?。！？])\s+/u).map(sentence => sentence.trim()).filter(Boolean) : []));
    // 보류 문구만 남은 총평도 마무리 한마디로 바꾼다. 총평 자리의 보류 문구는 읽는 사람에게 의미가 없다.
    // 첫머리 접속사("하지만 …")를 떼고 비교해야 같은 문장 반복을 놓치지 않고, 앞 문장이 빠져도 접속사만 남지 않는다.
    const kept = output.overallOpinion.split(/(?<=[.!?。！？])\s+/u)
      .map(sentence => sentence.trim().replace(/^(?:하지만|그러나|그리고|또한|그래도)\s*,?\s*/u, ""))
      .filter(sentence => sentence && !used.has(sentence) && sentence !== COACHING_JUDGMENT_WITHHELD);
    output.overallOpinion = kept.length ? kept.join(" ")
      // 매운맛은 아래 마무리 한마디가 채우고, 재료가 없을 때만 짧은 마감 문장을 쓴다.
      : coachingStyle === "spicy" ? "" : "다음 경기에서도 지금의 호흡을 이어가 보세요.";
  }
  // 보류 문구만 남은 강점은 보여 줄 내용이 없어 비운다. 총평의 반복 확인이 끝난 뒤에 비워야 같은 보류 문구가 총평에 남지 않는다.
  if (typeof output.strength === "string" && !hasSquadFeedbackContent(output.strength)) output.strength = "";
  const scopedPunchlines = teamPunchlines.map(item => scope && !["wins", "bestRank"].includes(item.metric)
    ? { ...item, fact: `${scope}${item.fact}` } : item);
  // 기절 후 대응과 연막 구출은 선택기에서 칭찬 재료만 만든다. 딜 분배는 재료가 아니다.
  const gaps = scopedPunchlines.filter(item => item.kind === "roast");
  // 아직 보여 주지 않은 약점을 먼저 쓰고, 전부 나온 경우에는 행동만 남긴다.
  const stated = `${output.summary ?? ""}${output.strength ?? ""}`.replace(/\s+/gu, "");
  const gap = gaps.find(item => !stated.includes(factCore(item.fact))) ?? gaps[0];
  const gapStated = Boolean(gap && stated.includes(factCore(gap.fact)));
  if (mildReview) {
    // 모델이 만든 약점과 과제 대신, 기준에 걸린 팀 기록 하나와 행동 하나만 쓴다. 해당 기록이 없으면 비운다.
    const advice: Record<string, string> = {
      fight_balance_low: "먼저 누운 교전 하나를 골라, 그때 팀원들이 서 있던 자리를 함께 확인해 보세요.",
      knocks_many: "첫 교전 전에 가까운 엄폐물과 팀원 위치를 함께 확인해 보세요.",
      backup_slow: "아군이 기절하면 쓰러뜨린 적의 위치부터 함께 확인해 보세요.",
    };
    output.weakness = gap && !gapStated ? gap.fact : "";
    output.coaching = gap ? advice[gap.id] ?? "" : "";
  }
  // 숫자가 더 자세한 맵 이야기는 코칭에 남기고, 같은 말을 되풀이한 모델 약점 문장만 뺀다. 빠진 자리는 아래 팀 기록이 채운다.
  if (review && Array.isArray(review.stories) && typeof output.weakness === "string") {
    const stories = review.stories.map(story => `${story} ${varyReportTail(story)}`);
    output.weakness = output.weakness.split(/(?<=[.!?。！？])\s+/u)
      .filter(sentence => !stories.some(story => repeatsStory(sentence, story))).join(" ");
  }
  if (coachingStyle === "spicy" && gap && typeof output.weakness === "string") {
    const repeated = gaps.filter(item => stated.includes(factCore(item.fact)));
    const kept = output.weakness.split(/(?<=[.!?。！？])\s+/u)
      .filter(sentence => !repeated.some(item => compact(sentence).includes(factCore(item.fact))
        || jabSentences(item.id).includes(compact(sentence)))).join(" ").trim();
    const weakness = kept || (gapStated ? "" : [toSpicySquadFact(gap.fact),
      gap.jab && !String(output.summary).includes(gap.jab) ? gap.jab : ""].filter(Boolean).join(" "));
    output.weakness = weakness;
    // 약점이 이 격차를 말할 때만 코칭을 채운다. 코칭이 약점 문장을 반복해 위에서 빠졌어도 같은 기준으로 채운다.
    if (typeof output.coaching === "string" && (weakness ? weakness.replace(/\s+/gu, "").includes(factCore(gap.fact)) : gapStated)) {
      const advice: Record<string, string> = {
        fight_balance_low: "먼저 누운 교전 하나만 골라서, 그때 다들 어디 서 있었는지 같이 돌려 봐.",
        knocks_many: "다음 경기에도 기절이 반복된다면, 쓰러지기 직전의 기록부터 함께 확인해 봐.",
        backup_slow: "다음에도 복수가 늦어진다면, 아군 기절부터 복수까지 걸린 시간을 함께 확인해 봐.",
        wins_zero: "다음 경기에도 우승이 없다면, 마지막 교전 기록부터 함께 점검해 봐.",
      };
      if (options.teamMode === "duo") {
        advice.fight_balance_low = "먼저 누운 교전 하나만 골라서, 그때 짝꿍이 같은 적을 볼 수 있었는지 돌려 봐.";
        advice.knocks_many = "먼저 쓰러진 순간에 짝꿍이 같은 적을 볼 수 있는 거리였는지 돌아봐.";
        advice.backup_slow = "짝꿍이 기절한 뒤 같은 적에게 다시 사격할 기회가 언제 생겼는지 확인해 봐.";
      } else if (options.teamMode === "squad" && roleProfiles.length >= 3) {
        advice.knocks_many = "첫 기절 직후 남은 팀원 중 누가 사선을 막고 누가 소생할 수 있었는지 확인해 봐.";
      }
      // 이전 캐시의 고정 조언만 새 약점과 맞춘다. 모델 코칭은 유지한다.
      if (!output.coaching.trim() || Object.values(advice).includes(output.coaching.trim())) {
        output.coaching = advice[gap.id] ?? "";
      }
    }
  }
  // 약점이 없더라도 선택기의 근거가 있으면 다음에 재현할 장면을 제안한다.
  if (!gap && typeof output.coaching === "string" && !output.coaching.trim() && !output.weakness) {
    const focus: Record<string, string> = {
      wins: "우승한 판에서 마지막 이동 전에 어디까지 보였는지",
      bestRank: "가장 순위가 높았던 판에서 마지막 이동 경로를",
      avgTradeLatency: "복수 처치에 성공한 장면에서 아군과의 거리를",
      fightBalance: "가장 크게 이긴 교전에서 팀원들이 서 있던 자리를",
      knockResponse: "아군이 누운 뒤 살리거나 되갚은 장면에서 각자 서 있던 자리를",
      smokeRescueRate: "연막 구출에 성공한 장면에서 연막을 던진 시점을",
      knocksPerMatch: "첫 교전 전 팀원 사이의 간격을",
    };
    const scene = scopedPunchlines.find(item => item.kind === "hype" && focus[item.metric]);
    if (scene) output.coaching = focus[scene.metric] + (coachingStyle === "spicy" ? " 같이 확인해 봐." : " 함께 확인해 보세요.");
  }
  // 개인 기록을 가진 roleProfiles면 못한 점과 조언은 모델 문장 대신 서버가 고정 기준으로 쓴 문장으로 확정한다.
  // 모델이 없는 기준을 만들거나 비꼬는 말투를 지우는 일을 막고, 후보가 없는 팀원은 빈 칸으로 둔다.
  const recordsAware = roleProfiles.length > 0 && roleProfiles.every(profile => profile.records !== undefined);
  const fixedFeedback = recordsAware ? squadMemberFaultFeedback(roleProfiles, coachingStyle === "spicy" ? "spicy" : "mild", lineSeed, options.review) : null;
  const opinionCandidates = scopedPunchlines;
  // 다른 칸에 이미 나온 사실은 총평에서 다시 말하지 않는다. 서버가 채운 약점도 같은 화면에 보이므로 포함한다.
  const statedElsewhere = ["summary", "strength", "weakness", "coaching"].map(field => typeof output[field] === "string" ? (output[field] as string).replace(/\s+/gu, "") : "").join("|");
  const opinionFacts = opinionCandidates.filter(item => !statedElsewhere.includes(factCore(item.fact))).slice(0, 2);
  // 이 조합의 기록으로 만든 마무리를 먼저 쓰고, 근거가 없을 때만 일반 마무리로 돌아간다.
  const closerSeed = squadCloserSeed(options, roleProfiles.map(profile => profile.name));
  const signature = options.review && (coachingStyle === "spicy" || coachingStyle === "mild")
    ? squadSignature(options.review, coachingStyle, closerSeed) : null;
  if (typeof output.overallOpinion === "string" && opinionCandidates.length > 0) {
    // 약점 칸이나 팀원 못한 점이 있으면 팀 재료가 칭찬뿐이어도 "트집 잡을 데가 없다"는 마무리를 쓰지 않는다.
    const visibleFault = [...(fixedFeedback?.values() ?? [])].some(item => item.fault)
      || (typeof output.weakness === "string" && output.weakness.trim() !== "");
    // 팀 재료에는 놀림이 없고 팀원 못한 점만 있으면 "팀은 좋았고 개인 기록이 남았다"는 마무리를 쓴다.
    const teamFault = opinionCandidates.some(item => item.kind === "roast")
      || (typeof output.weakness === "string" && output.weakness.trim() !== "");
    const closer = coachingStyle === "spicy"
      ? visibleFault && !teamFault ? squadSpicyCloser([{ kind: "member_fault" as const }], closerSeed)
        : squadSpicyCloser(visibleFault ? [...opinionCandidates, { kind: "roast" as const }] : opinionCandidates, closerSeed)
      : "다음 경기에서도 이 기록을 바탕으로 함께 점검해 보세요.";
    // 이미 보여 준 숫자를 되풀이하는 대신 해당 기록을 확인할 장면을 짚는다.
    const reviews: Record<string, string> = {
      avgTradeLatency: "아군이 기절한 시점부터 복수 처치까지 걸린 시간",
      fightBalance: "가장 많이 눕힌 교전에서 팀원들이 서 있던 자리",
      knocksPerMatch: "첫 기절 전후의 팀원 위치",
      knockResponse: "아군이 누운 뒤 살리거나 되갚은 장면",
      smokeRescueRate: "아군이 기절했을 때 연막으로 가릴 수 있었던 구간",
    };
    const review = reviews[(gap ?? opinionCandidates[0]).metric] ?? "가장 높은 순위를 기록한 판의 마지막 교전";
    const takeaway = coachingStyle === "spicy" ? "다음 판엔 " + review + "부터 같이 돌아봐." : "다음 경기에서는 " + review + "부터 함께 돌아보세요.";
    const punch = coachingStyle === "spicy" && (!visibleFault || teamFault)
      ? opinionFacts.slice(0, 2).find(item => item.jab && (!visibleFault || item.kind === "roast")
        && !statedElsewhere.includes(compact(item.jab)))?.jab : null;
    const goodResponse = coachingStyle === "spicy" && !visibleFault && !teamFault
      && opinionCandidates.some(item => item.id === "knock_response_high");
    const closing = goodResponse
      ? options.teamMode === "duo"
        ? "짝꿍 눕히면 살리든 갚든 하나는 돌려주네. 둘이 우정 테스트 하러 와서 상대 혈압까지 테스트하냐?"
        : "너희 팀원 한 명 눕히면 왜 상대가 손해 보는 기분이냐? 살리든 갚든 하나는 꼭 하고 가네."
      : signature ?? punch ?? closer;
    output.overallOpinion = opinionFacts.length
      ? `${squadOverallOpinion(opinionFacts, coachingStyle)} ${closing ?? ""}`.trim()
      : goodResponse || signature ? closing : takeaway;
  } else if (signature && typeof output.overallOpinion === "string") {
    output.overallOpinion = signature;
  } else if (coachingStyle === "spicy" && typeof output.overallOpinion === "string") {
    output.overallOpinion = output.overallOpinion.trim() || "기록부는 여기까지야.";
  }
  // 공유 카드의 한줄평과 보고서 총평은 별도로 유지한다.
  const lineStyle = coachingStyle === "spicy" || coachingStyle === "mild" ? coachingStyle : null;
  // review는 매운맛 전용이므로 프롬프트와 같은 원본 기록을 넘긴다.
  const lineMaterials = lineStyle ? squadTeamLineMaterials(teamPunchlines, options.review, lineStyle, options.cardEvidence ?? options) : [];
  const teamLine = lineStyle && selectSquadTeamLine(data, closerSeed, value => {
    const line = verifySquadTeamLine(value, lineMaterials, roleProfiles.map(profile => profile.name), lineStyle);
    return line && !["summary", "strength", "weakness", "coaching", "overallOpinion"].some(field => typeof output[field] === "string" && compact(output[field] as string).includes(compact(line))) ? line : null;
  });
  // 고르지 않은 후보는 응답과 캐시에 남기지 않는다.
  delete output.teamLines;
  if (teamLine) output.teamLine = teamLine;
  else delete output.teamLine;
  const contributions = review && squadContributions(review);
  const mildPraise = mildReview && squadMildPraise(mildReview);
  // 화면 문단 구분은 아래에서 현재 근거로만 만든다. 모델이나 캐시가 넘긴 값은 쓰지 않는다.
  delete output.coachingParts;
  if (review && typeof output.coaching === "string") {
    // 실제 장면 하나, 맵 이야기(최대 둘), 팀원 관계 하나를 쓴다. 근거가 없는 고정 숙제는 붙이지 않는다.
    const { clip, stories } = review;
    const replay = clip && varyReportTail(`${clip.fact}. ${clip.question}`);
    const detail = [replay, ...(Array.isArray(stories) ? stories.map(varyReportTail) : []), contributions?.pair].filter((text): text is string => Boolean(text));
    if (detail.length) output.coaching = detail.join(" ");
    if (detail.length > 1) output.coachingParts = detail;
  }
  // 모델이나 캐시가 넘긴 수상자는 신뢰하지 않고 현재 팀 기록으로 매번 확정한다.
  if (contributions?.awards.length) output.awards = contributions.awards;
  else delete output.awards;
  const roasts = [...(fixedFeedback?.values() ?? [])].flatMap(item => item.roast ? [item.roast] : []);
  if (review?.runnerUp) roasts.push(review.runnerUp);
  if (roasts.length) output.roasts = roasts;
  else delete output.roasts;
  if (Array.isArray(data.memberFeedbacks)) {
    const cleanMember = (text: unknown) => {
      if (typeof text !== "string") return text;
      // Apply metric cleanup before the member guard, so generated withholding
      // copy cannot change classification on the next cache read.
      const cleaned = clean(text);
      if (typeof cleaned !== "string") return cleaned;
      if (/고립|대열|이탈|백업|엄호|커버|연막|소생|부활|후방|위치\s*선정|소극|적극|몸\s*사리|숨어|(?:연계|협공|시너지).{0,20}(?:부족|아쉬|떨어)|혼자\s*앞서|킬을?\s*주워/.test(cleaned)) {
        return squadWithheldCopy(coachingStyle, "member", cleaned);
      }
      return cleaned;
    };
    // 낮은 비중도 중립 기록으로 확정해 모델의 과찬과 잘못된 수치를 남기지 않는다.
    const memberPunchlines = new Map(selectSquadMemberPunchlines({ roleProfiles }).map(item => [item.name, item]));
    const usedReviews = new Set<string>();
    output.memberFeedbacks = data.memberFeedbacks.map((source) => {
      const member = { ...source };
      delete member.adviceParts;
      const profile = roleProfiles.find(profile => profile.name.toLowerCase() === String(member.name).toLowerCase());
      const checkShare = (value: unknown) => {
        const cleaned = cleanMember(value);
        if (typeof cleaned !== "string" || !profile) return cleaned;
        const keys: Record<string, string> = { 킬: "kill", 기절: "dbno", 녹다운: "dbno", 어시스트: "assist", 딜량: "damage", 데미지: "damage", 대미지: "damage", 피해량: "damage" };
        const reconcile = (whole: string, metric: string, count: string) => {
          const actual = profile.shares?.[keys[metric]];
          if (typeof actual !== "number" || !Number.isFinite(actual)) return `${metric} 비중 측정 불가`;
          return Number(count) === actual ? whole : `${metric} 비중 ${actual}%`;
        };
        return cleaned
          .replace(/(\d+(?:\.\d+)?)%\s*(?:의\s*)?(?:높은\s*)?(킬|기절|녹다운|어시스트|딜량|데미지|대미지|피해량)\s*(?:지분|비중|기여도)/g, (whole, count, metric) => reconcile(whole, metric, count))
          .replace(/(킬|기절|녹다운|어시스트|딜량|데미지|대미지|피해량)\s*(?:지분|비중|기여도)\s*(\d+(?:\.\d+)?)%/g, reconcile);
      };
      const fixed = profile ? fixedFeedback?.get(profile.name) : undefined;
      const punchline = profile && memberPunchlines.get(profile.name);
      const praise = mildPraise ? mildPraise.get(profile?.name ?? "") ?? "" : contributions?.praise.get(profile?.name ?? "") ?? (punchline ? squadMemberPraise(punchline, coachingStyle === "spicy" ? "spicy" : "mild", profile?.shares, hasLowSurvivedDamage(profile?.records), lineSeed, roleProfiles.length) : "");
      if (fixed) {
        const life = !praise ? review?.members.find(m => m.name === profile?.name) : undefined;
        const advice = fixed.advice || memberReview(profile?.records, coachingStyle === "spicy", usedReviews, lineSeed + member.name, life);
        const friendly = friendlyFireLine(profile?.records, coachingStyle === "spicy", lineSeed + member.name);
        return { ...member, praise, fault: fixed.fault, advice: [friendly, advice].filter(Boolean).join(" "), ...(friendly && advice ? { adviceParts: [friendly, advice] } : {}) };
      }
      return { ...member, praise, fault: checkShare(member.fault), advice: checkShare(member.advice) };
    });
  }
  return output as T & { awards?: SquadAward[]; roasts?: SquadAward[]; coachingParts?: string[] };
}
