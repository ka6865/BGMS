// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyMatchAiSceneRefs,
  applyMatchAiClockPolicy,
  buildMatchAiSceneContext,
  buildMatchAiSceneCatalog,
  findMatchAiScene,
  formatMatchAiSceneLine,
} from "@/lib/pubg-analysis/matchAiScenes";
import { applyMatchAiEvidencePolicy } from "@/lib/pubg-analysis/matchAiEvidence";
import { buildMatchAiCoachingPrompt } from "@/lib/pubg-analysis/matchAiCoachingPrompt";
import { MatchAiCoachingCard } from "@/components/stat/matches/MatchAiCoachingCard";

vi.mock("@/components/common/BgmsIcon", () => ({ BgmsIcon: () => null }));
afterEach(cleanup);

const knock = { ts: 312_450, type: "KNOCK", weapon: "M416", distance: 45.4, victim: "Enemy01", isMe: true, x: 120, y: 340 };
const downed = { ts: 900_000, type: "DOWNED", weapon: "Beryl M762", isMe: true, x: 200, y: 210 };
const teamKnock = { ts: 500_000, type: "TEAM_KNOCK", isMe: false, x: 10, y: 20 };
const match = {
  timeline: [
    { ts: 60_000, type: "PHASE_START", phase: 1 },
    knock,
    { ts: 400_000, type: "KILL", x: 0, y: 0 },
    { ts: 450_000, type: "ITEM_USE", weapon: "연막탄", x: 50, y: 50 },
    teamKnock,
    downed,
  ],
};

describe("AI 코칭 장면 목록", () => {
  it("같은 장면 자료를 재사용해도 프롬프트, 시각·거리, 장면 ID가 같다", () => {
    const matchData = { stats: {}, ...match };
    const scenes = buildMatchAiSceneContext(matchData);
    expect(buildMatchAiCoachingPrompt({ matchData, scenes })).toEqual(buildMatchAiCoachingPrompt({ matchData }));
    const text = JSON.stringify({ briefFeedback: ["5:12에 45m에서 기절시켰어.", "9:59에 83m에서 사격했어."], briefFeedbackSceneIds: ["KNOCK-312450", "bad"] });
    const checked = applyMatchAiClockPolicy(text, matchData, scenes);
    expect(checked).toBe(applyMatchAiClockPolicy(text, matchData));
    expect(applyMatchAiClockPolicy(checked, matchData, scenes)).toBe(checked);
    expect(applyMatchAiSceneRefs(checked, matchData, text, scenes.catalog)).toBe(applyMatchAiSceneRefs(checked, matchData, text));
    expect(buildMatchAiSceneContext({ timeline: [] }).catalog).toEqual([]);
  });

  it("위치가 있는 교전 장면만 ID를 받고 시간순으로 정렬한다", () => {
    const catalog = buildMatchAiSceneCatalog(match);
    expect(catalog.map((scene) => scene.id)).toEqual(["KNOCK-312450", "TEAM_KNOCK-500000", "DOWNED-900000"]);
    expect(formatMatchAiSceneLine(catalog[0])).toBe("- KNOCK-312450 | 5:12 | 적 기절 (M416, 45m)");
    expect(formatMatchAiSceneLine(catalog[0])).not.toContain("Enemy01");
  });

  it("목록이 넘치면 내 장면을 먼저 남긴다", () => {
    const team = Array.from({ length: 30 }, (_, index) => ({ ts: index * 1000, type: "TEAM_KNOCK", x: 1, y: 1 }));
    const catalog = buildMatchAiSceneCatalog({ timeline: [...team, downed] });
    expect(catalog).toHaveLength(24);
    expect(catalog.map((scene) => scene.id)).toContain("DOWNED-900000");
  });

  it("내 장면이 넘쳐도 마지막 기절·사망을 남기고 팀원 장면보다 내 장면을 먼저 채운다", () => {
    const kills = Array.from({ length: 30 }, (_, index) => ({ ts: 10_000 + index * 1000, type: "KILL", x: 1, y: 1 }));
    const died = { ts: 1_200_000, type: "DIED", x: 5, y: 5 };
    const catalog = buildMatchAiSceneCatalog({ timeline: [teamKnock, ...kills, downed, died] });
    const ids = catalog.map((scene) => scene.id);
    expect(catalog).toHaveLength(24);
    expect(ids).toContain("DIED-1200000");
    expect(ids).toContain("DOWNED-900000");
    expect(ids).not.toContain("TEAM_KNOCK-500000");
    expect(ids.filter((id) => id.startsWith("KILL-"))).toEqual(kills.slice(0, 22).map((kill) => `KILL-${kill.ts}`));
    expect(catalog.map((scene) => scene.ts)).toEqual([...catalog.map((scene) => scene.ts)].sort((a, b) => a - b));
  });

  it("타임라인이 없거나 형식이 다르면 빈 목록이다", () => {
    expect(buildMatchAiSceneCatalog(null)).toEqual([]);
    expect(buildMatchAiSceneCatalog({ timeline: "broken" })).toEqual([]);
    expect(findMatchAiScene(match.timeline, "KNOCK-1")).toBeNull();
    expect(findMatchAiScene(match.timeline, 3)).toBeNull();
    expect(findMatchAiScene(match.timeline, "KNOCK-312450")?.event).toBe(knock);
  });

  it("프롬프트에 장면 목록과 ID 선택 규칙을 넣는다", () => {
    const { fullPrompt } = buildMatchAiCoachingPrompt({ matchData: { stats: {}, ...match } });
    expect(fullPrompt).toContain("[장면 목록] (장면 ID | 경과 시각 | 사건)\n- KNOCK-312450 | 5:12 | 적 기절 (M416, 45m)");
    expect(fullPrompt).toContain('"briefFeedbackSceneIds"');
    expect(fullPrompt).toContain('"sceneId"');
    expect(buildMatchAiCoachingPrompt({ matchData: { stats: {} } }).fullPrompt).toContain("[장면 목록] (장면 ID | 경과 시각 | 사건)\n없음");
  });
});

describe("AI 코칭 장면 ID 후처리", () => {
  const response = (extra: Record<string, unknown>) => JSON.stringify({
    briefFeedback: ["a", "b", "c"], finalVerdict: "v", actionItems: [{ icon: "t", title: "t", desc: "d" }], ...extra,
  });

  it("목록에 없는 ID는 지우고 briefFeedback 길이에 맞춘다", () => {
    const out = JSON.parse(applyMatchAiSceneRefs(response({
      briefFeedbackSceneIds: ["KNOCK-312450", "KILL-400000", "KNOCK-1", "DOWNED-900000"],
      actionItems: [{ icon: "t", title: "t", desc: "d", sceneId: "DOWNED-900000" }, { icon: "t", title: "t", desc: "d", sceneId: "made-up" }],
    }), match));
    expect(out.briefFeedbackSceneIds).toEqual(["KNOCK-312450", null, null]);
    expect(out.actionItems[0].sceneId).toBe("DOWNED-900000");
    expect(out.actionItems[1]).not.toHaveProperty("sceneId");
  });

  it("유효한 ID가 없거나 구버전 응답이면 장면 필드를 남기지 않는다", () => {
    expect(JSON.parse(applyMatchAiSceneRefs(response({ briefFeedbackSceneIds: [null, "x"] }), match))).not.toHaveProperty("briefFeedbackSceneIds");
    expect(JSON.parse(applyMatchAiSceneRefs(response({ briefFeedbackSceneIds: "KNOCK-312450" }), match))).not.toHaveProperty("briefFeedbackSceneIds");
    expect(JSON.parse(applyMatchAiSceneRefs(response({}), match))).toEqual(JSON.parse(response({})));
    expect(applyMatchAiSceneRefs("마크다운 응답", match)).toBe("마크다운 응답");
    expect(applyMatchAiSceneRefs("[1,2]", match)).toBe("[1,2]");
  });

  it("근거 정책을 거친 뒤에도 ID가 유지되고 재적용해도 같다", () => {
    const raw = response({ briefFeedbackSceneIds: ["KNOCK-312450", null, null] });
    const once = applyMatchAiSceneRefs(applyMatchAiEvidencePolicy(raw, match), match);
    expect(JSON.parse(once).briefFeedbackSceneIds).toEqual(["KNOCK-312450", null, null]);
    expect(applyMatchAiSceneRefs(applyMatchAiEvidencePolicy(once, match), match)).toBe(once);
  });

  it("briefFeedback을 장면 시각 순으로 놓고 장면 ID도 같이 옮긴다", () => {
    const raw = JSON.stringify({
      briefFeedback: ["5:02 교전은 상대가 먼저 쐈어.", "26:10 교전은 우리가 이겼어.", "1:1 교전은 표본이 적어.", "11:40 시점에 원 밖이었어."],
      briefFeedbackSceneIds: [null, null, null, null],
      finalVerdict: "v",
    });
    const out = JSON.parse(applyMatchAiSceneRefs(raw, match));
    expect(out.briefFeedback).toEqual(["5:02 교전은 상대가 먼저 쐈어.", "11:40 시점에 원 밖이었어.", "26:10 교전은 우리가 이겼어.", "1:1 교전은 표본이 적어."]);
    expect(applyMatchAiSceneRefs(JSON.stringify(out), match)).toBe(JSON.stringify(out));
  });

  it("근거 정책이 바꾼 문장과 지운 행동 제안의 장면 ID를 버리고, 인덱스가 어긋나도 남은 항목의 ID는 유지한다", () => {
    const raw = JSON.stringify({
      briefFeedback: ["무리한 진입이 문제였습니다.", "둘째 문장"],
      briefFeedbackSceneIds: ["KNOCK-312450", "DOWNED-900000"],
      finalVerdict: "v",
      actionItems: [
        { icon: "t", title: "지울 항목", desc: "무책임한 플레이였습니다.", sceneId: "KNOCK-312450" },
        { icon: "t", title: "남길 항목", desc: "팁", sceneId: "DOWNED-900000" },
        { icon: "t", title: "바뀔 항목", desc: "무리한 진입을 줄이세요.", sceneId: "KNOCK-312450" },
      ],
    });
    const finalize = (text: string) => applyMatchAiSceneRefs(applyMatchAiEvidencePolicy(text, match), match, text);
    const once = finalize(raw);
    const out = JSON.parse(once);
    // 장면 시각이 있는 문장이 앞, 시각이 없는 문장이 뒤로 간다.
    expect(out.briefFeedback[0]).toBe("둘째 문장");
    expect(out.briefFeedback[1]).not.toBe("무리한 진입이 문제였습니다.");
    expect(out.briefFeedbackSceneIds).toEqual(["DOWNED-900000", null]);
    expect(out.actionItems.map((item: { title: string }) => item.title)).toEqual(["남길 항목", "바뀔 항목"]);
    expect(out.actionItems[0].sceneId).toBe("DOWNED-900000");
    expect(out.actionItems[1]).not.toHaveProperty("sceneId");
    expect(finalize(once)).toBe(once);
    expect(finalize("마크다운 응답")).toBe(applyMatchAiEvidencePolicy("마크다운 응답", match));
    expect(JSON.parse(finalize(response({})))).not.toHaveProperty("briefFeedbackSceneIds");
  });
});

describe("AI 코칭 카드", () => {
  const card = (analysis: string, overrides: Partial<Parameters<typeof MatchAiCoachingCard>[0]> = {}) => render(createElement(MatchAiCoachingCard, {
    analysis, isAnalyzing: false, coachingStyle: "spicy", timeline: match.timeline, onSceneSelect: () => {}, ...overrides,
  }));
  const payload = (extra: Record<string, unknown> = {}) => JSON.stringify({
    coach: "매운맛 분석가", signature: "칭호", signatureSub: "이유", briefFeedback: ["첫 문장", "둘째 문장"],
    finalVerdict: "총평", actionItems: [{ icon: "t", title: "목표", desc: "팁" }], ...extra,
  });

  it("검증된 장면에 칩을 붙이고 누르면 그 이벤트를 넘긴다", () => {
    const onSceneSelect = vi.fn();
    card(payload({ briefFeedbackSceneIds: [null, "KNOCK-312450"], actionItems: [{ icon: "t", title: "목표", desc: "팁", sceneId: "DOWNED-900000" }] }), { onSceneSelect });
    const chips = screen.getAllByRole("button", { name: /장면을 경기 흐름 지도에서 보기/ });
    expect(chips.map((chip) => chip.textContent)).toEqual(["5:12 적 기절", "15:00 내 기절"]);
    expect(chips[0]).toHaveClass("min-h-11");
    fireEvent.click(chips[0]);
    expect(onSceneSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "KNOCK-312450", event: knock }));
  });

  it("구버전 응답과 타임라인에 없는 장면은 칩 없이 그린다", () => {
    card(payload());
    expect(screen.getByText("첫 문장")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-scene-chip")).not.toBeInTheDocument();
    cleanup();
    card(payload({ briefFeedbackSceneIds: ["KNOCK-312450"] }), { timeline: [] });
    expect(screen.queryByTestId("ai-scene-chip")).not.toBeInTheDocument();
  });

  it("스트리밍 중 덜 온 JSON은 로딩, 끝난 뒤 깨진 JSON과 일반 문장은 마크다운으로 그린다", () => {
    card('{"briefFeedback": ["첫', { isAnalyzing: true });
    expect(screen.getByText("AI 전술 데이터를 수신하고 있습니다...")).toBeInTheDocument();
    cleanup();
    card('{"briefFeedback": ["첫');
    expect(screen.getByText('{"briefFeedback": ["첫')).toBeInTheDocument();
    cleanup();
    card("## 요약\n- **핵심** 문장");
    expect(screen.getByRole("heading", { name: "요약" })).toBeInTheDocument();
  });

  it("스타일별 색 클래스는 완성된 문자열로 붙는다", () => {
    const { container } = card(payload(), { coachingStyle: "mild" });
    expect(container.querySelector(".from-emerald-500\\/10")).not.toBeNull();
    cleanup();
    const spicy = card('{"x', { isAnalyzing: true });
    expect(spicy.container.querySelector(".border-t-red-500")).not.toBeNull();
  });
});

it("평가 보류 칸을 이미 사용하지 않은 본인 장면으로 채우고 참조를 유지한다", () => {
  const match = { timeline: [{ type: "KILL", ts: 60000, x: 1, y: 1 }, { type: "KNOCK", ts: 180000, x: 2, y: 1 }] };
  const text = JSON.stringify({ briefFeedback: ["1:00에 처치했어.", "해당 평가는 행동 근거가 부족해 보류해."], briefFeedbackSceneIds: ["KILL-60000", null] });
  const result = applyMatchAiSceneRefs(text, match);
  expect(JSON.parse(result).briefFeedback[1]).toContain("기절시켰어");
  expect(JSON.parse(result).briefFeedbackSceneIds).toEqual(["KILL-60000", "KNOCK-180000"]);
  expect(applyMatchAiSceneRefs(result, match)).toBe(result);
});
