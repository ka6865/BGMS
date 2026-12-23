import { isEarlyElimination } from "./benchmarkScore";
import { hasComparableBenchmarkMetric, type NormalizedBenchmark } from './benchmarkAdapter';
import { firstReplyLatencyMs, readFirstReplyEvidence, firstReplyFailureRate } from './firstReply';
import { UNSUPPORTED_PLAY_INTENT, requiresRescueOpportunityEvidence, isNegatedCoachingDirectiveTail } from './aiCoachingQuality';
import { buildMatchAiActionHints, matchesTeamFightDamage } from './matchAiScenes';

const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const display = (value: number) => Number(value.toFixed(1));

/** 후보가 있으면 선택 ID와 장면을 서버 근거로 확정한다. 자연어를 다시 판정하지 않아 캐시에도 같은 결과를 낸다. */
export function applyMatchAiActionPolicy(text: string, match: unknown, hints = buildMatchAiActionHints(match)): string {
  try {
    const record = JSON.parse(text);
    if (!record || typeof record !== 'object' || Array.isArray(record)) return text;
    if (hints.length === 0) {
      if (!Array.isArray(record.actionItems) || record.actionItems.length === 0) return text;
      // 후보가 없으면 행동 제안을 비운다. 수치를 인용해도 모델이 만든 조건·행동은 근거가 없다("1:1 승률 60%인 상황이 오면 → 엄폐 확보").
      record.actionItems = [];
    } else {
      const selected = Array.isArray(record.actionItems)
        ? record.actionItems.find((item: any) => hints.some((hint) => hint.id === item?.actionCandidateId)) : null;
      const hint = hints.find((item) => item.id === selected?.actionCandidateId) ?? hints[0];
      record.actionItems = [{
        icon: '🎯', title: hint.title, desc: hint.text, actionCandidateId: hint.id,
        ...(hint.sceneId ? { sceneId: hint.sceneId } : {}),
      }];
    }
    return JSON.stringify(record);
  } catch {
    return text;
  }
}

const OUTCOME = String.raw`(?:(?:피해|손실)(?:를|을)?\s*(?:크게\s*)?최소화(?:하는\s*데\s*(?:크게\s*)?(?:기여|성공))?|(?:전멸|붕괴)(?:을|를)\s*(?:막아\s*냈|막았|면했)|(?:전력|흐름)(?:을|를)\s*(?:\S+\s+)?(?:지켜\s*[냈낸]|보존|유지))`;
const UNMEASURED_OUTCOME = new RegExp(`${OUTCOME}(?!하세요|하십시오|해\\s*보)|덕분에[^.!?]{0,25}(?:이어갈|버틸|살아남을)\\s*수\\s*있었`, 'u');
const OUTCOME_TAIL = new RegExp(`(?:하여|해서|하며|해)\\s+[^,.!?]{0,20}${OUTCOME}(?:했|하였)?(습니다|네|어|잖아|지)`, 'u');

/** Reconcile known factual failure patterns against the canonical match on fresh/cache reads.
 * This is a bounded evidence policy, not a general verifier of arbitrary natural language.
 */
export function applyMatchAiEvidencePolicy(text: string, match: any): string {
  const utility = match?.combatPressure?.utilityStats || {};
  const total = finite(utility.throwCount), lethal = finite(utility.lethalThrowCount);
  const hits = utility.accuracyStatus === 'missing' ? null : finite(utility.hitCount);
  const accuracy = hits !== null && lethal !== null && lethal > 0 ? display(hits / lethal * 100) : null;
  const isolation = finite(match?.isolationData?.isolationIndex);
  const throwFacts = `총 투척 ${total === null ? '측정 불가' : `${total}회`}, 피해형 투척 ${lethal === null ? '측정 불가' : `${lethal}회`}, 피해 적중 ${hits === null ? '측정 불가' : `${hits}회`}입니다. 피해형 투척 적중률은 ${accuracy === null ? '측정 불가' : `${accuracy}%`}입니다.`;
  // 투척 표본이 3회 미만이면 사용량·명중률을 늘리라는 행동 제안을 점검 질문으로 바꾼다.
  const smallThrowSample = total !== null && total < 3 && (lethal === null || lethal < 3);
  // 소표본일 때 행동 제안을 바꾸는 점검 문장과, 그 문장에 맞춘 중립 title.
  const throwUsageCheck = '다음 경기에서는 투척을 쓸 수 있었던 교전이 있었는지 확인해 보세요.';
  const throwUsageTitle = '투척 기회 확인';
  const duelCheck = '다음 교전에서는 1:1 상황이 어떻게 시작되고 끝났는지 확인해 보세요.';
  const lethalAccuracyCheck = /피해형 투척은 \d+회라 명중률을 판단하기 어렵습니다\./u;
  // 사용량·명중률을 늘리라는 권고인지. 부정된 지시("던지지 마세요", "사용하지 않아도")와 필요 없음은 권고가 아니다.
  // "무리하지 않으세요"처럼 사용 동작과 무관한 부정은 권고를 바꾸지 않는다.
  const isThrowUsageDirective = (sentence: string): boolean => (
    /(?:늘리|늘려|늘릴|높이|높여|높일|올리|올려|올릴|끌어올리|끌어올려|끌어올릴|향상|키우|키워|키울)/u.test(sentence) && /사용|빈도|횟수|명중|적중|정확|정밀|활용/u.test(sentence)
    || /(?:더\s*)?(?:많이|자주)\s*(?:던지|던져|쓰|써|사용|활용)/u.test(sentence)
    // "더 적극적으로 사용", "조금 더 시도", "활용 범위를 넓히" 같은 완곡한 증가 권고도 같은 지시로 본다.
    || /(?:적극적으로|적극|더)\s*(?:던지|던져|쓰|써|사용|활용|시도)|(?:범위|빈도|비중)[^.!?\n]{0,8}(?:넓히|넓혀|넓힐)/u.test(sentence)
  ) && !/필요(?:는|가|도)?\s*없|필요하지\s*않|말고|마세요|마십시오|않아도|않도록|(?:던지|쓰|사용하|활용하|늘리|높이|올리)지\s*(?:않|마|말)/u.test(sentence);
  const comparison = /(?:상위권|동일\s*티어|비교\s*평균|엘리트)[^.!?。！？]{0,40}(?:비해|보다|기준|수준|평균|부족|낮|높|느|뒤처)/u;
  const stats = match?.stats || {}, trade = match?.tradeStats || {};
  const duels = finite(match?.duelStats?.totalDuels), initiativeSamples = finite(match?.initiativeSampleCount);
  const firstReply = firstReplyLatencyMs(match);
  const contributionParts = ([
    [stats.kills, '처치'], [stats.assists, '어시스트'], [stats.DBNOs, '기절'], [trade.revCount, '소생'], [trade.enemyTeamWipes, '적 팀 전멸 기여'],
  ] as Array<[unknown, string]>).flatMap(([count, label]) => (finite(count) ?? 0) > 0 ? [`${label} ${count}회`] : []);
  const officialDamage = finite(stats.damageDealt);
  const damage = finite(stats.processedDamageDealt) ?? officialDamage;
  if (damage !== null && damage > 0) contributionParts.push(`${finite(stats.processedDamageDealt) === null ? '피해' : '유효 피해'} ${display(damage)}`);
  const duelWins = finite(match?.duelStats?.wins);
  if (duelWins !== null && duelWins > 0) contributionParts.push(`1:1 교전 승리 ${duelWins}회`);
  const contributionFacts = contributionParts.length ? `이번 경기에서 ${contributionParts.join(', ')}를 기록했습니다.` : null;
  const earlyElimination = isEarlyElimination({ survivalTime: finite(stats.timeSurvived), deathPhase: finite(match?.deathPhase), myDeathCount: typeof stats.deathType === 'string' ? (stats.deathType === 'alive' ? 0 : 1) : null });
  const negativeJudgment = /부족|미흡|저조|아쉽|아쉬|약점|한계|무너|형편없|느리|느린|개선이 필요|보완이 필요|개선의 여지|높여야|끌어올려야|채워야|보완해야|내지\s*못|못했|그쳤|그쳐|그친/u;
  // 투척 사용량이 적다는 판단. 표본이 작을 때만 쓰므로 다른 지표 규칙과 분리한다.
  const throwScarcityJudgment = /(?:빈도|사용량|횟수|활용)[^.!?\n]{0,12}(?:낮았|낮습|낮은|적었|적습|제한적)|그쳐|그쳤|그친/u;
  const negatedJudgment = /(?:부족|아쉬)(?:함|움)?(?:이|은|도)?\s*없|부족하지\s*않|아쉽지\s*않|느리지\s*않/u;
  const metricBenchmarks: Array<[RegExp, keyof NormalizedBenchmark]> = [
    [/(?:(?:대응|반응)\s*(?:사격)?\s*속도|반격\s*소요\s*시간)/u, 'avgFirstReplyLatency'],
    [/백업\s*속도/u, 'avgTradeLatency'], [/고립/u, 'avgIsolationIndex'],
    [/(?:피해량|딜량|화력)/u, 'avgDamage'],
  ];
  // 투척 판단 치환 앞에 붙는 "...했" 사실 구절. 판단어가 남아 있으면 버려야 재적용 때 다시 치환되지 않는다.
  const factPrefix = (sentence: string): string => {
    const prefix = sentence.match(/^(.+?했)으나[,，]?\s/u)?.[1];
    return prefix && !negativeJudgment.test(prefix) ? `${prefix}습니다. ` : '';
  };
  const clean = (value: string, key: string): string => {
    if (key === 'title' && /(?:복구|합류|지원)\s*(?:소요\s*)?시간\s*(?:단축|개선)/u.test(value)) return '아군 상태 확인';
    // Rewrite only matched sentences; untouched values keep their original line breaks.
    const sentences = value.split(/(?<=[.!?。！？])\s+|\n+/u);
    const rewritten: Array<string | null> = sentences.map(sentence => {
      if (UNSUPPORTED_PLAY_INTENT.test(sentence)) return null;
      // 침착함·경계·집중·판단력은 기록에 없다. 꾸밈말은 떼고, 소홀했다는 단정은 문장째 뺀다.
      if (/(?:경계|주의|확인)(?:를|을)?\s*소홀|집중(?:을|력을)\s*(?:놓|잃|유지)|집중하지\s*못/u.test(sentence)
        || (/판단력/u.test(sentence) && !/판단력[^.!?\n]{0,20}(?:않|없|어렵)/u.test(sentence))) return null;
      sentence = sentence.replace(/(?:침착|냉정|노련)하게\s+/gu, '').replace(/(\d{1,2}:\d{2})에\s+\1\s+/gu, '$1 ');
      // 하지 않았을 때와 비교해야 알 수 있는 결과(피해 최소화 등)는 측정하지 않는다. 앞의 사실은 남기고 그 구절만 뗀다.
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && UNMEASURED_OUTCOME.test(sentence)) {
        sentence = sentence.replace(OUTCOME_TAIL, '했$1');
        // 쉼표로 이어진 절에만 있으면 그 절만 뺀다.
        const [head, ...rest] = sentence.split(/,\s+/u);
        if (UNMEASURED_OUTCOME.test(sentence)) {
          if (UNMEASURED_OUTCOME.test(head) || !rest.length || !/(?:습니다|네|어|잖아|지)$/u.test(head)) return null;
          sentence = `${head}.`;
        }
      }
      // 소생·복수·연막 구출은 비율로 평가하지 않고, 비교 자료도 주지 않는다.
      if (/(?:소생|부활|복수|트레이드|구출)\s*(?:성공\s*)?률/u.test(sentence) || (comparison.test(sentence) && /소생|부활|복수|기절\s*후\s*대응/u.test(sentence))) return null;
      const place = finite(stats.winPlace);
      if (place !== null && place > 1 && !/다음\s*(?:판|경기)|교전\s*승리/u.test(sentence)
        && /(?:팀|스쿼드)(?:의|이|가)?\s*승리(?:에|를|했|하였)|(?:치킨을?\s*(?:먹었|뜯었|챙겼)|우승했|1등을?\s*(?:했|찍었))/u.test(sentence)) {
        return key === 'signature' ? '경기 기록 점검' : '최종 순위는 ' + place + '위입니다.';
      }
      if (/(?:투척|수류탄).{0,32}(?:너무하잖|좀 심했잖)/u.test(sentence)) return throwFacts;
      if (/(?:주변|주위|시야|전방)(?:을|를|도)?\s*(?:전혀\s*)?(?:살피|확인하|보)지\s*않|무작정\s*(?:이동|진입|돌진|달리|운전)(?!\s*(?:하)?지\s*(?:말|마))/u.test(sentence)) return null;
      if (/(?:투척|수류탄|폭탄|유틸리티)[^.!?]{0,24}(?:낭비|허비|실력.{0,8}(?:부족|형편없|없|떨어))/u.test(sentence) && !negatedJudgment.test(sentence)) {
        return key === 'signature' ? '경기 기록 점검' : throwFacts;
      }
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && officialDamage !== null) {
        const claims = /공식\s*피해량(?:\s*합계)?(?:은|이|을|으로)?\s*:?\s*(\d+(?:,\d{3})*(?:\.\d+)?)/gu;
        for (const claim of sentence.matchAll(claims)) {
          const amount = Math.round(Number(claim[1].replaceAll(',', '')));
          if (amount === Math.round(officialDamage)) continue;
          if (!matchesTeamFightDamage(match, sentence, amount)) return null;
          sentence = sentence.replace(claim[0], `우리 팀이 준 피해 ${amount}`);
        }
      }
      if (['signature', 'signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && /(?:대응|반응)\s*(?:사격)?\s*(?:속도|시간)|반격\s*소요\s*시간|반사신경/u.test(sentence) && firstReply === null && !/측정.{0,8}불가|평가.{0,8}보류|판단.{0,8}없/u.test(sentence)) {
        const evidence = readFirstReplyEvidence(match);
        return firstReplyFailureRate(match) === 100 ? `적격 교전 ${evidence!.eligibleCount}회에서 3초 안에 첫 반격이 관측되지 않았습니다. 반응 시간은 측정 불가입니다.`
          : '피격 전 사격을 구분할 근거가 부족하거나 이미 사격 중이던 교전이라 반응 속도 평가는 보류합니다.';
      }
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && earlyElimination === false && /조기\s*(?:탈락|사망)(?:했|하였|입니다|했습니다|으로|의|하여|해)/u.test(sentence)) {
        return `생존 시간은 ${stats.timeSurvived}초입니다. 조기 탈락 기준에 해당하지 않습니다.`;
      }
      // 측정하지 않은 능력(집중력)은 꾸밈말이면 빼고, 주장 자체면 문장을 뺀다.
      // 교전 결과로 집중력을 증명했다는 주장은 아래에서 실제 교전 수로 바꾼다.
      if (/집중력/u.test(sentence) && !/(?:높은|뛰어난|우수한|탁월한)\s*집중력(?:을|이)?\s*(?:보여|입증|증명)/u.test(sentence)
        && !/집중력[^.!?\n]{0,20}(?:의미하지\s*않|판단할\s*수\s*없|판단하기\s*어렵|알\s*수\s*없|측정하지|측정할\s*수\s*없|측정되지|평가할\s*수\s*없|관측되지)/u.test(sentence)) {
        // 꾸밈말(…집중력으로/집중력 있는)과 측정 지표와 나열된 "집중력과/와/및"만 지운다. 나머지 서술은 살린다.
        // 서술어를 이루는 표현은 문장째 뺀다.
        const stripped = sentence
          .replace(/(?:(?:멋진|뛰어난|높은|탁월한|놀라운|대단한|침착한)\s*)?집중력(?:을\s*바탕으로|으로|\s*있는|\s*있게)\s+/gu, '')
          .replace(/(?:교전\s*)?집중력\s*(?:과|와|및)\s+/gu, '');
        if (/집중력/u.test(stripped)) return null;
        // 나열을 뗀 뒤 남은 우열 서술은 비교 근거가 없으면 쓰지 않는다. 문장 자리에는 관측된 기여 사실을 쓰고, 짧은 칭호·제목은 뺀다.
        if (/(?:높|낮|우수|뛰어|탁월|훌륭|부족|양호|좋)/u.test(stripped) && !/비교|평균|상위|동일\s*티어/u.test(stripped)) {
          return key === 'signature' || key === 'title' ? null : contributionFacts;
        }
        return stripped;
      }
      if (/무책임|무능|민폐|한심|성의\s*없|게으른|이기적/u.test(sentence)) {
        return key === 'signature' ? '경기 기록 점검' : null;
      }
      if (contributionFacts && /(?:아무런|어떠한|아무)\s*(?:유효(?:한)?\s*)?(?:자산|기여|성과|도움|것)|기여(?:를|도)?\s*(?:남기지|하지)\s*못|기여가\s*(?:없|전무)|(?:화력|교전\s*성과|기여|성과)(?:는|가|이|도)?\s*(?:전무|없)|무의미한|남긴\s*것이\s*없/u.test(sentence)) {
        return key === 'signature' ? '경기 기록 점검' : contributionFacts;
      }
      if (isolation !== null && isolation < 2 && /고립/u.test(sentence) && /결여|부족|위험|문제|미흡|불리|겹쳐|탓|약점/u.test(sentence)) {
        return `고립 지수 ${display(isolation)}로 아군과 가까운 대열을 유지했습니다.`;
      }
      if (/무리한\s*(?:진입|돌격|돌진)|성급한\s*진입/u.test(sentence)) {
        return key === 'desc' ? '다음 교전 전에는 엄폐물과 아군 위치를 먼저 확인해 보세요.' : null;
      }
      // 1:1 표본이 적으면 승률을 올리라는 행동 제안도 점검 질문으로 바꾼다.
      if (key === 'desc' && duels !== null && duels < 3 && /1\s*(?::|대)\s*1|승률/u.test(sentence) && /높이|높여|올리|올려|끌어올|개선|보완/u.test(sentence)) return duelCheck;
      if (duels !== null && duels < 3 && /1\s*(?::|대)\s*1|교전\s*승률/u.test(sentence) && negativeJudgment.test(sentence) && !negatedJudgment.test(sentence)) {
        return key === 'desc' || key === 'title' ? null : `1:1 교전은 ${duels}회라 결정력을 평가하기에는 표본이 적습니다.`;
      }
      if (initiativeSamples !== null && initiativeSamples < 3 && /선제/u.test(sentence) && negativeJudgment.test(sentence) && !negatedJudgment.test(sentence)) {
        return key === 'desc' || key === 'title' ? null : `선제 시도는 ${initiativeSamples}회라 주도권을 평가하기에는 표본이 적습니다.`;
      }
      if (/(?:(?:대응|반응)\s*(?:사격)?\s*속도|반격\s*소요\s*시간)/u.test(sentence) && negativeJudgment.test(sentence) && !negatedJudgment.test(sentence)
        && !hasComparableBenchmarkMetric(match?.eliteBenchmark, 'avgFirstReplyLatency')
        && !/3초\s*(?:안|내)/u.test(sentence) && !/측정.{0,8}불가|평가.{0,8}보류|판단.{0,8}없/u.test(sentence)) {
        return firstReply === null ? null : `기습당한 교전에서 반격 소요 시간은 평균 ${(firstReply / 1000).toFixed(2)}초입니다. 비교 자료가 없어 빠르기 평가는 보류합니다.`;
      }
      if ((key === 'desc' || key === 'title') && lethal !== null && lethal > 0 && lethal < 3 && /투척/u.test(sentence) && /명중|적중|정밀|정확/u.test(sentence)) {
        return key === 'title' ? '투척 결과 확인' : `피해형 투척은 ${lethal}회라 명중률을 판단하기 어렵습니다. 다음 경기에서는 투척 후 피해가 들어갔는지 확인해 보세요.`;
      }
      // 행동 제안(desc)의 사용량·명중률 증가 지시는 표본 부족 시 점검 질문으로 바꾸고, 부정형 권고는 그대로 둔다.
      if (smallThrowSample && /투척|수류탄|유틸리티/u.test(sentence) && isThrowUsageDirective(sentence)) {
        if (key === 'desc') return throwUsageCheck;
        // 요약·판단 문장의 사용량 증가 지시는 표본이 부족하면 보류 문장으로 바꾼다. 점검 질문은 행동 제안에만 쓴다.
        if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key)) return `${factPrefix(sentence)}투척은 총 ${total}회라 사용량 증감을 판단하기에는 표본이 적습니다.`;
      }
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && /최전선|전방에서|선두에서|앞장서/u.test(sentence)) {
        return '관측 기록만으로 전방 위치나 교전 의도를 단정할 수 없습니다.';
      }
      if (!/(?:소생|부활)\s*(?:소요\s*)?시간/u.test(sentence) && /(?:복구|합류|지원|구출)[^.!?\n]{0,35}(?:소요되는\s*)?시간[^.!?\n]{0,30}(?:줄여|단축|개선|보완)/u.test(sentence)
        && !isNegatedCoachingDirectiveTail(sentence.slice(sentence.search(/줄여|단축|개선|보완/u) + 2))) {
        return '다음 교전에서는 아군의 상태를 확인하고 지원 가능한 상황인지 점검하세요.';
      }
      // 에임·조준·반동·집중도는 측정하지 않으므로 행동 제안에 쓰지 않고 관측 가능한 점검으로 바꾼다.
      if (key === 'desc' && /에임|조준|반동|집중도/u.test(sentence)) return '다음 교전에서는 교전이 시작된 위치와 결과를 확인해 보세요.';
      // "첫 타격 적중률"처럼 첫 발 명중을 따로 재는 지표는 없다. 선제 타격 성공률을 그렇게 바꿔 말한 문장도 같은 점검으로 바꾼다.
      if (/(?:첫|최초)\s*(?:타격|발|사격|공격)?\s*(?:적중률|명중률|정확도)/u.test(sentence)
        || (/선제[^.!?\n]{0,30}성공률/u.test(sentence) && /(?:첫|최초)[^.!?\n]{0,15}(?:명중률|정확도)/u.test(sentence))) {
        return '다음 교전에서는 선제 타격 이후 교전 결과를 확인해 보세요.';
      }
      if (/(?:(?:대응|반응)\s*(?:사격)?\s*속도|반격\s*소요\s*시간)/u.test(sentence) && /상위\s*(?:권|수준|\d+\s*%)/u.test(sentence)) {
        return firstReply === null ? null
          : `기습당한 교전에서 반격 소요 시간은 평균 ${(firstReply / 1000).toFixed(2)}초입니다. 백분위는 확인할 수 없습니다.`;
      }
      // 비교 자료가 없는 지표의 상대 평가 문장만 뺀다. 같은 값의 다른 사실 문장은 남긴다.
      if (comparison.test(sentence)) {
        const referenced = metricBenchmarks.filter(([pattern]) => pattern.test(sentence));
        if (!referenced.length || referenced.some(([, metric]) => !hasComparableBenchmarkMetric(match?.eliteBenchmark, metric))) return null;
      }
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && total !== null && total > 0 && total < 3 && (lethal === null || lethal < 3)
        && /유틸리티|투척/u.test(sentence) && (negativeJudgment.test(sentence) || throwScarcityJudgment.test(sentence)) && !negatedJudgment.test(sentence)) {
        return `${factPrefix(sentence)}투척은 총 ${total}회라 활용 능력을 평가하기에는 표본이 적습니다.`;
      }
      if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key) && lethal !== null && lethal > 0 && lethal < 3
        && /유틸리티|투척/u.test(sentence) && /저조|무너|부족|형편없|아쉬|아쉽|보완이 필요|개선이 필요|개선의 여지|끌어올려야|높여야|채워야/u.test(sentence)
        && !/(?:부족|아쉬)(?:함|움)?(?:이|은|도)?\s*없|부족하지\s*않|아쉽지\s*않/u.test(sentence)) {
        return `${factPrefix(sentence)}피해형 투척은 ${lethal}회로 표본이 적어 전반적인 활용 능력 평가는 보류합니다.`;
      }
      return sentence;
    });
    if (rewritten.some((sentence, index) => sentence !== sentences[index])) {
      // 치환문이 두 문장 이상이면 덩어리가 아니라 문장 단위로 중복을 제거해 재적용 시 문장이 늘지 않게 한다.
      const kept = rewritten.flatMap(sentence => (sentence ?? '').split(/(?<=[.!?。！？])\s+/u).map(part => part.trim()).filter(Boolean));
      // 모두 빠지면 필드를 비우지 않고 근거 있는 사실이나 보류 문장으로 채운다.
      value = kept.length ? [...new Set(kept)].join(' ')
        : key === 'signature' ? '경기 기록 점검'
          : key === 'title' ? '다음 경기 점검'
            : key === 'desc' ? ''
              : contributionFacts ?? '같은 조건의 비교 자료가 없어 상대 평가는 보류합니다.';
    }
    // Duel outcomes do not measure concentration. Keep adjacent factual prose
    // and use canonical counts instead of retaining the provider's inference.
    const concentrationClaim = /(?:높은|뛰어난|우수한|탁월한)\s*집중력(?:을|이)?\s*(?:보여|입증|증명)/u;
    if (concentrationClaim.test(value)) {
      const wins = finite(match?.duelStats?.wins), duels = finite(match?.duelStats?.totalDuels);
      const facts = wins !== null && duels !== null && duels > 0 && wins <= duels
        ? `관측된 1:1 교전 ${duels}회 중 ${wins}회 승리했습니다.`
        : '교전 결과만으로 집중력을 판단할 수 없습니다.';
      value = value.split(/(?<=[.!?。！？])\s+|\n+/u)
        .map(sentence => concentrationClaim.test(sentence) ? facts : sentence).join(' ');
    }
    // tradeLatencyMs ends at the revenge kill; revCount supplies no revive
    // duration. Do not turn that interval into a revive-speed coaching target.
    if (key === 'desc') {
      value = value.split(/(?<=[.!?。！？])\s+|\n+/u).map(sentence => {
        const directives = sentence.matchAll(/(?:소생|부활)\s*(?:소요\s*)?시간[^.!?\n]{0,30}?(?:줄여|단축)/gu);
        for (const directive of directives) {
          if (!isNegatedCoachingDirectiveTail(sentence.slice(directive.index + directive[0].length))) {
            return '다음 교전에서는 적 제압 후 아군의 상태를 확인하고 소생 가능한 상황인지 점검하세요.';
          }
        }
        return sentence;
      }).join(' ');
    }
    if (requiresRescueOpportunityEvidence(value)) {
      const opportunities = finite(match?.tradeStats?.teammateKnocks);
      const successes = finite(match?.tradeStats?.smokeRescues);
      if (opportunities === null || opportunities === 0 || successes === null) {
        return opportunities === 0
          ? '연막 구출 기회가 관측되지 않아 해당 평가는 보류합니다.'
          : '연막 구출 기록이 부족해 해당 평가는 보류합니다.';
      }
    }
    if (isolation !== null && isolation < 2 && /고립형|고독한|고립(?:이|도|\s*위험)?.{0,8}(?:심|높)|대열\s*이탈/u.test(value)) {
      return key === 'signature' ? '대열 유지형 플레이어' : `평균 고립 지수는 ${display(isolation)}입니다. 실제 교전 위치와 함께 확인해 보세요.`;
    }
    if (key === 'signature') value = value.replace(/(?:침착한|냉철한)\s*/gu, '').trim() || '경기 기록 점검';
    // 진입 위치·순서는 측정하지 않으므로 칭호에도 쓰지 않는다.
    if (key === 'signature' && /최전선|전방에서|선두에서|앞장서|돌격|선봉|돌진|전선|돌파|돌입|진입/u.test(value)) return '화력 기여형 플레이어';
    if (/숨어\s*다니|후방|아군\s*곁을\s*맴돌|몸을\s*사리/u.test(value)) {
      if (key === 'signature') return '화력 기여형 플레이어';
      return '관측 기록만으로 교전 의도나 대기 위치를 단정할 수 없습니다. 다음 교전에서는 아군과 함께 대응할 기회를 확인해 보세요.';
    }
    if (lethal === 0 && /유틸리티|투척/.test(value) && /보조.{0,15}(?:못|부족)|능력.{0,15}못/.test(value)) return throwFacts;
    if (/배지.{0,15}(?:없|전무)/.test(value) && /부족|실속|아쉬/.test(value)) return '배지 획득 여부만으로 경기 기여도를 평가하지 않습니다. 관측된 전투 기록을 함께 확인해 보세요.';
    // Restrict count repair to factual fields; action-item numeric targets are recommendations.
    if (['signatureSub', 'briefFeedback', 'finalVerdict'].includes(key)) {
      const lethalClaim = value.match(/피해형\s*투척(?:물)?\s*(\d+(?:\.\d+)?)\s*회/u);
      const totalClaim = value.match(/총\s*투척(?:물)?\s*(\d+(?:\.\d+)?)\s*회/u);
      const accuracyClaim = value.match(/(?:투척(?:물)?\s*)?적중률\s*(\d+(?:\.\d+)?)\s*%/u);
      if ((lethalClaim && Number(lethalClaim[1]) !== lethal)
        || (totalClaim && Number(totalClaim[1]) !== total)
        || (accuracyClaim && (accuracy === null || Math.abs(Number(accuracyClaim[1]) - accuracy) > 0.1))) return throwFacts;
      // 적중률이 100% 미만인데 '모두 유효하게/모두 맞혀' 같은 전부 표현이 붙으면 '모두'만 뗀다.
      if (accuracyClaim && Number(accuracyClaim[1]) < 100) {
        return value.replace(/모두\s*(?=(?:유효|적중|명중|맞))/gu, '');
      }
    }
    return value;
  };
  // desc가 소표본 점검 문장으로 바뀐 행동 제안은 title도 근거 수준에 맞는 중립 문장으로 맞춘다.
  // 표본이 충분하면 title과 desc를 그대로 둔다. desc 결과만 보므로 재적용해도 같은 값이 나온다.
  const syncSmallSampleTitle = (item: Record<string, unknown>): Record<string, unknown> => {
    if (typeof item.title !== 'string' || typeof item.desc !== 'string') return item;
    if (smallThrowSample && item.desc.includes(throwUsageCheck)) return { ...item, title: throwUsageTitle };
    if (item.desc === duelCheck) return { ...item, title: '1:1 교전 기록 확인' };
    if (lethal !== null && lethal > 0 && lethal < 3 && lethalAccuracyCheck.test(item.desc)) return { ...item, title: '투척 결과 확인' };
    return item;
  };
  const visit = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return clean(value, key);
    if (Array.isArray(value)) {
      const items = value.map(item => visit(item, key));
      // 근거가 모두 빠진 행동 제안은 상투 문장으로 채우지 않고 항목째 뺀다.
      return key === 'actionItems' ? items.filter(item => !(item && typeof item === 'object' && (item as Record<string, unknown>).desc === '')) : items;
    }
    if (value && typeof value === 'object') {
      const mapped = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, visit(item, name)]));
      return key === 'actionItems' ? syncSmallSampleTitle(mapped) : mapped;
    }
    return value;
  };
  try { return JSON.stringify(visit(JSON.parse(text))); } catch { return clean(text, 'briefFeedback'); }
}
