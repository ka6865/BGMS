import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { buildSummaryCards } from "@/lib/pubg-analysis/aiSummaryCards";
import { createStatsRequestLedger } from "./helpers/statsBrowserHarness";

const enabled = process.env.RUN_SUMMARY_PARTIAL_BROWSER === "true";
const message = "일부 해석을 보류했습니다. 확인된 경기 기록과 분석을 표시합니다.";
const cards = buildSummaryCards({
  topics: ["화력", "교전 주도권", "포지셔닝"],
  context: { contextId: "partial-browser", gameMode: "squad", matchType: "competitive", tier: "A",
    userMatchCount: 5, benchmarkSampleCount: 12, filterVersion: 1, populationVersion: 1 },
  evidence: [
    { metricId: "damage_average", label: "평균 피해량", benchmarkTier: "S/B+/B/C+", userValue: "300", benchmarkValue: "250", benchmarkLabel: "상위권 평균", unit: "", sampleCount: 575 },
    { metricId: "initiative_rate", label: "교전 주도권 비율", userValue: "60%", benchmarkValue: null, benchmarkLabel: "비교 자료 없음", unit: "%", sampleCount: 5 },
    { metricId: "isolation_average", label: "평균 고립 거리", userValue: null, benchmarkValue: null, benchmarkLabel: "상위권 평균", unit: "", sampleCount: null },
  ],
});
const finalCards = cards.map((card, index) => index === 0
  ? { ...card, analysisStatus: "ready", winner: "kind", kindOpinion: "확인된 화력 해석입니다.", spicyOpinion: "교전 선택을 점검하세요.", evaluation: "정상", reason: "확인된 근거" }
  : { ...card, analysisStatus: "unavailable", analysisReason: "해석 보류" });

async function clickText(page: Page, text: string) {
  await page.evaluate((label) => {
    const button = [...document.querySelectorAll("button")].find((entry) => entry.textContent?.includes(label));
    if (!button) throw new Error(`Button missing: ${label}`);
    button.click();
  }, text);
}

(enabled ? describe : describe.skip)("RecentAISummary isolated authenticated browser", () => {
  let server: Server;
  let browser: Browser;
  let baseUrl: string;

  beforeAll(async () => {
    const mocks: Record<string, string> = {
      "next/navigation": "export const useRouter=()=>({push:()=>{}})",
      "@/components/AuthProvider": "export const useAuth=()=>({user:{id:'fixture-user'}})",
      "@/lib/supabase": "export const supabase={auth:{getSession:async()=>({data:{}})}}",
      "@/lib/analytics": "export const trackEvent=()=>{}",
      "@/lib/ai-management": "export const useAIStatus=()=>({isAnalyzing:false});let active=false;export const aiManager={startAnalysis:()=>{if(active)return false;active=true;return true},stopAnalysis:()=>{active=false}}",
      "sonner": "export const toast={error:()=>{}}",
    };
    const bundle = await build({
      stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import {RecentAISummary} from './components/stat/RecentAISummary';
        import {MatchPerformancePanel} from './components/stat/matches/MatchPerformancePanel';
        const root=createRoot(document.getElementById('root'));let nickname='FixturePlayer';let pending=0;window.pendingApplied=0;
        const state=new URLSearchParams(location.search).get('panel');
        const firstReplyEvidence=state==='raw'?undefined:{version:1,eligibleCount:1,alreadyFiringCount:0,unknownCount:0,within3sCount:state==='noReply'?0:1,latencySumMs:state==='noReply'?0:903,noReplyCount:state==='noReply'?1:0};
        const matchData={stats:{timeSurvived:1200,winPlace:5,deathType:'alive'},gameMode:'squad',totalTeams:25,tradeStats:{reactionLatencyMs:3},duelStats:{firstReplyEvidence},benchmark:{score:80,tier:'A',breakdown:{combat:30,tactical:30,survival:20}}};
        const render=()=>root.render(state?<MatchPerformancePanel matchData={matchData} isMobile={innerWidth<768} showTierDetails={true} onToggleTierDetails={()=>{}}/>:<RecentAISummary nickname={nickname} platform="steam" matchIds={['match-1','match-2']} isMobile={innerWidth<768} pendingMatchCount={pending} onApplyPendingMatches={()=>{window.pendingApplied++}}/>);
        window.resetSummary=()=>{nickname='OtherPlayer';render()};
        window.setPendingMatches=(count)=>{pending=count;render()};
        const realNow=Date.now;let offset=0;Date.now=()=>realNow()+offset;
        window.advanceSummaryTime=(seconds)=>{offset+=seconds*1000};render();`, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true, write: false, platform: "browser", jsx: "automatic", tsconfig: "tsconfig.json",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "summary-fixture-mocks", setup(builder) {
        builder.onResolve({ filter: /^(next\/navigation|@\/components\/AuthProvider|@\/lib\/(supabase|analytics|ai-management)|sonner)$/ }, (args) => ({ path: args.path, namespace: "summary-mock" }));
        builder.onLoad({ filter: /.*/, namespace: "summary-mock" }, (args) => ({ contents: mocks[args.path], loader: "js" }));
      } }],
    });
    const css = await postcss([tailwind()]).process(await readFile("app/globals.css", "utf8"), { from: join(process.cwd(), "app/globals.css") });
    const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{margin:0;padding:12px;background:#09090b;color:white}</style><div id="root"></div><script src="/app.js"></script></html>';
    server = createServer((request, response) => {
      response.setHeader("Content-Type", request.url === "/app.js" ? "application/javascript" : request.url === "/style.css" ? "text/css" : "text/html");
      response.end(request.url === "/app.js" ? bundle.outputFiles[0].text : request.url === "/style.css" ? css.css : html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture port unavailable");
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("expired and pending data errors fit at $width", async (viewport) => {
    for (const errorCode of ["PUBG_MATCH_DETAIL_EXPIRED", "PUBG_AI_CANONICAL_NOT_READY"]) {
      const page = await browser.newPage();
      await page.setViewport(viewport);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(String(error)));
      await page.setRequestInterception(true);
      page.on("request", async request => {
        if (!request.url().endsWith("/api/pubg/ai-summary")) return void await request.continue();
        await request.respond({status:errorCode === "PUBG_MATCH_DETAIL_EXPIRED" ? 410 : 409,contentType:"application/json",body:JSON.stringify({errorCode,error:"data unavailable"})});
      });
      try {
        await page.goto(baseUrl, {waitUntil:"networkidle0"});
        await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
        const title = errorCode === "PUBG_MATCH_DETAIL_EXPIRED" ? "분석할 경기의 상세 제공 기간이 지났습니다." : "최근 경기의 분석 데이터가 아직 준비되지 않았습니다.";
        await page.waitForFunction(text => document.body.innerText.includes(text), {}, title);
        expect(await page.evaluate(() => document.body.innerText)).not.toContain("서버가 바쁘거나 네트워크가 불안정");
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        expect(errors).toEqual([]);
        if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) await page.screenshot({path:join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR,`data-error-${errorCode}-${viewport.width}.png`)});
      } finally {await page.close();}
    }
  }, 30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("partial success, cooldown, facts, identity and overflow at $width", async (viewport) => {
    const page = await browser.newPage();
    const ledger = createStatsRequestLedger();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) {
        await request.continue();
        return;
      }
      const record = ledger.start({ method: request.method(), url: request.url(), pathname: "/api/pubg/ai-summary", query: {}, body: JSON.parse(request.postData() ?? "{}"), semanticKey: "summary", category: "stats-api" });
      const initiative = buildSummaryCards({
        topics: ["교전 주도권", "화력", "포지셔닝"], context: cards[0].context, evidence: [
          { metricId: "initiative_rate", label: "선제 타격 성공률", userValue: "60%", benchmarkValue: "70%", benchmarkLabel: "평균", unit: "%", sampleCount: 40, numerator: 6, denominator: 10 },
          { metricId: "pressure_index", label: "압박 지수", userValue: "3.6", benchmarkValue: "3", benchmarkLabel: "평균", unit: "", sampleCount: 40 },
        ],
      })[0];
      const result = [finalCards[0], { ...initiative, analysisStatus: "ready", winner: "draw", reason: "지표가 엇갈립니다.", evaluation: "무승부", kindOpinion: "압박 기록입니다.", spicyOpinion: "선제 타격 기록이야.",
        matchCase: "비교한 5경기에서 내가 먼저 맞힌 교전 10번 중 6번이 성공으로 기록됐습니다. 최근 5번째 판(미라마) 2/2회 · 최근 6번째 판(미라마) 1/2회" }, finalCards[2]];
      const lines = [
        { type: "visuals", data: { overallTier: "A" } },
        { type: "cards", data: [cards[0], initiative, cards[2]] },
        { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: result, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
        { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
      ledger.complete(record, 200, true);
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
      expect(ledger.records).toHaveLength(1);
      expect(await page.$eval('[role="status"] button', (button) => (button as HTMLButtonElement).disabled)).toBe(true);
      await clickText(page, "300초 후 다시 시도하기");
      expect(ledger.records).toHaveLength(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await clickText(page, "상세 분석 리포트 펼치기");
      await clickText(page, "평균 피해량이 얼마나 앞섰고");
      await page.waitForFunction(() => document.body.innerText.includes("확인된 화력 해석입니다."));
      expect(await page.evaluate(() => document.body.innerText)).toContain("점수대 S/B+/B/C+");
      expect(await page.evaluate(() => document.body.innerText)).toContain("비교 표본 575건");
      expect(await page.evaluate(() => document.body.innerText)).toContain("300");
      expect(await page.evaluate(() => document.body.innerText)).toContain("250");
      expect(await page.evaluate(() => document.body.innerText)).toContain("착한맛 지지 항목");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await clickText(page, "압박 지수는 높은데");
      await page.waitForFunction(() => document.body.innerText.includes("최근 6번째 판(미라마)"), { timeout: 5000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.evaluate(() => (window as unknown as { advanceSummaryTime(seconds: number): void }).advanceSummaryTime(300));
      await page.waitForFunction(() => !(document.querySelector('[role="status"] button') as HTMLButtonElement)?.disabled);
      expect(ledger.records).toHaveLength(1);
      await clickText(page, "다시 시도하기");
      await page.waitForFunction(() => (document.querySelector('[role="status"] button') as HTMLButtonElement)?.disabled);
      expect(ledger.records).toHaveLength(2);
      await page.evaluate(() => (window as unknown as { resetSummary(): void }).resetSummary());
      await page.waitForFunction(() => document.body.innerText.includes("최근 최대 10경기 AI 끝장 토론 시작"));
      expect(await page.$('[role="status"]')).toBeNull();
      expect(await page.evaluate(() => document.body.innerText)).not.toContain("확인된 화력 해석입니다.");
      expect(errors).toEqual([]);
      ledger.assertNoUnexpected();
    } finally {
      await page.close();
    }
  }, 30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("new recent match notice keeps the shown result and fits at $width", async (viewport) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    let requests = 0;
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) {
        await request.continue();
        return;
      }
      requests += 1;
      const lines = [
        { type: "visuals", data: { overallTier: "A" } },
        { type: "cards", data: cards },
        { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
        { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
      await page.evaluate(() => (window as unknown as { setPendingMatches(count: number): void }).setPendingMatches(3));
      const notice = "새로 저장된 최근 경기 3개가 있습니다. 현재 분석은 이전 경기 목록 기준이며, 반영하면 현재 결과를 닫고 다시 분석할 수 있습니다.";
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, notice);
      expect(await page.evaluate(() => document.body.innerText)).toContain(message);
      expect(await page.evaluate(() => (window as unknown as { pendingApplied: number }).pendingApplied)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `pending-notice-${viewport.width}.png`) });
      await clickText(page, "최신 경기 반영하기");
      expect(await page.evaluate(() => (window as unknown as { pendingApplied: number }).pendingApplied)).toBe(1);
      expect(requests).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("initial cache request and explicit regeneration at $width", async (viewport) => {
    const page = await browser.newPage();
    const forces: boolean[] = [];
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) return void await request.continue();
      forces.push(JSON.parse(request.postData() ?? "{}").force);
      const lines = [
        { type: "visuals", data: { overallTier: "A" } },
        { type: "cards", data: cards },
        { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "complete", cards: finalCards, signature: null, actionItems: [], finalVerdict: "확인된 기록입니다." }) },
        { type: "done", valid: true },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent?.includes("AI 다시 분석")));
      expect(forces).toEqual([false]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await clickText(page, "AI 다시 분석");
      await page.waitForFunction(() => document.body.innerText.includes("확인된 기록입니다."));
      expect(forces).toEqual([false, true]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("role identity evidence and badges fit at $width", async (viewport) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) {
        await request.continue();
        return;
      }
      const roleInfo = {
        primaryRole: "executor", secondaryRole: "pointMan", title: "선봉의 심판자", roleLabel: "처형자 (Executor) · 보조: 선봉대",
        description: "1:1 교전을 끝까지 이겨 내고, 불리한 교전도 뒤집습니다.",
        evidence: ["1:1 승률 상위 3%", "역전 승률 상위 12%"], badges: ["차량 교전", "Mk14 EBR 주력"],
        signatureWeapon: "Mk14 EBR", signatureWeaponStats: { kills: 12, dbnos: 9 }, scores: { executor: 97.5 },
      };
      const lines = [
        { type: "visuals", data: { overallTier: "A", roleInfo, reactionLatency:"측정 불가", reactionTier:"측정 불가" } },
        { type: "cards", data: cards },
        { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
        { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
      await clickText(page, "상세 분석 리포트 펼치기");
      // 상세 리포트는 펼침 애니메이션이 끝나야 보인다.
      await page.waitForSelector('[aria-label="칭호 근거"]', { visible: true });
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain("1:1 승률 상위 3% · 역전 승률 상위 12%");
      expect(text).toContain("Mk14 EBR 주력");
      await page.click('[aria-label="반격 소요 시간 측정 불가 사유"]');
      await page.waitForFunction(() => document.body.innerText.includes("측정 불가는 느린 반응이나 실력 부족을 뜻하지 않습니다."));
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
        await page.$eval('[aria-label="칭호 근거"]', (element) => element.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `role-identity-${viewport.width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("role evidence amount states fit at $width", async (viewport) => {
    const base = {
      primaryRole: "avenger", secondaryRole: "zoneController", title: "복수의 추적자", roleLabel: "복수자 (Avenger) · 보조: 전장 통제자",
      description: "아군을 기절시킨 적을 빠르게 찾아 처치합니다.", evidence: ["복수 처치율 상위 3%", "복수 속도 상위 3%"], badges: [],
      signatureWeapon: "M416", signatureWeaponStats: { kills: 3, dbnos: 2 }, scores: { avenger: 97.5 },
      verdict: { kind: "confirmed", matchCount: 3, judgedRoles: 11, totalRoles: 12, headline: "", label: "", detail: "", note: "", observations: [] },
    };
    const cases = [
      ["thin", { ...base, evidenceAmount: { strength: "thin", lines: ["복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인"], note: "판정에 쓰인 행동 기록이 지표마다 1회 이하라 관측 성향으로 봅니다. 경기가 쌓이면 바뀔 수 있습니다." } }],
      ["partial", { ...base, primaryRole: "executor", title: "결투의 제왕", roleLabel: "처형자 (Executor) · 보조: 복수자", description: "1:1 교전을 끝까지 이겨 내고, 불리한 교전도 뒤집습니다.",
        evidenceAmount: { strength: "partial", lines: ["1:1 교전 26승 / 28회 · 3경기에서 확인", "보조 복수자: 복수 처치 1회 / 아군 기절 3회 · 1경기에서 확인 (근거 적음)"], note: "역전 승률 기록 없이 1:1 승률만으로 판정했습니다." } }],
    ] as const;
    for (const [name, roleInfo] of cases) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      page.on("request", async (request) => {
        if (!request.url().endsWith("/api/pubg/ai-summary")) return void await request.continue();
        const lines = [
          { type: "visuals", data: { overallTier: "B", latestMatchCount: 3, bestMatchCount: 3, roleInfo } },
          { type: "cards", data: cards },
          { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
          { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
        ];
        await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
      });
      try {
        await page.goto(baseUrl, { waitUntil: "networkidle0" });
        await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
        await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
        await clickText(page, "상세 분석 리포트 펼치기");
        await page.waitForSelector('[data-testid="role-evidence-amount"]', { visible: true });
        const read = (testId: string) => page.$eval(`[data-testid="${testId}"]`, (element) => element.textContent?.trim() ?? "").catch(() => null);
        expect(await read("role-title")).toBe(roleInfo.title);
        expect(await read("role-evidence-amount")).toBe(`근거량: ${roleInfo.evidenceAmount.lines.join(" · ")}`);
        if (name === "thin") {
          expect(await read("role-kicker")).toBe("관측 성향");
          expect(await read("role-label")).toBe(`근거 적음 · ${roleInfo.roleLabel}`);
          expect(await read("role-description")).toBe(roleInfo.evidenceAmount.note);
        } else {
          expect(await read("role-kicker")).toBe("전술적 정체성");
          expect(await read("role-evidence-note")).toBe(roleInfo.evidenceAmount.note);
        }
        const layout = await page.evaluate(() => ({
          scrollOverflow: document.documentElement.scrollWidth > innerWidth,
          overflowing: ["role-title", "role-label", "role-evidence-amount", "role-evidence-note", "role-description", "role-scope"].filter((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`);
            if (!element) return false;
            const rect = element.getBoundingClientRect();
            return rect.left < 0 || rect.right > innerWidth + 0.5;
          }),
        }));
        console.log(JSON.stringify({ kind: "role-evidence-layout", name, viewport, ...layout }));
        expect(layout.scrollOverflow).toBe(false);
        expect(layout.overflowing).toEqual([]);
        if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
          await page.$eval('[data-testid="role-title"]', (element) => element.scrollIntoView({ block: "center" }));
          await page.waitForFunction(() => {
            const card = document.querySelector('[data-testid="role-title"]')?.closest(".animate-in");
            return !card || getComputedStyle(card).opacity === "1";
          }, { timeout: 5_000 });
          await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `role-evidence-${name}-${viewport.width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("role verdict states fit and clear on search switch at $width", async (viewport) => {
    const below = {
      primaryRole: "balanced", secondaryRole: null, title: "균형형 전술가", roleLabel: "균형형",
      description: "특정 역할이 다른 플레이어보다 두드러지지 않습니다. 여러 상황을 고르게 경험하고 있습니다.",
      evidence: [], badges: [], signatureWeapon: "M416", signatureWeaponStats: { kills: 3, dbnos: 2 }, scores: { brawler: 85 },
      verdict: { kind: "below_threshold", matchCount: 5, judgedRoles: 8, totalRoles: 12, headline: "뚜렷한 대표 역할 없음", label: "칭호 기준 미달 · 판정 역할 8/12",
        detail: "점수 상위 5판에서 판정한 역할 8개 모두 역할별 칭호 기준 83점(기준 표본에서 역할 하나가 상위 17% 수준)에 못 미쳤습니다(최고: 근접 난전가 82.96).",
        note: "판정에 필요한 기록이 부족하거나 없는 역할 3개, 비교 기준이 아직 준비되지 않은 역할 1개는 판정하지 않았습니다.",
        observations: ["근거리 피해 비중 상위 16%", "협공 처치 비중 상위 8%"] },
    };
    const insufficient = {
      primaryRole: "insufficient", secondaryRole: null, title: "전술 분석 중", roleLabel: "근거 수집 중",
      description: "역할을 판정할 만큼 교전·팀 기록이 쌓이지 않았습니다.", evidence: [], badges: [], signatureWeapon: "주먹", scores: {},
      verdict: { kind: "insufficient", matchCount: 1, judgedRoles: 0, totalRoles: 12, headline: "판정할 기록 부족", label: "근거 수집 중 · 판정 역할 0/12",
        detail: "점수 상위 1판에서 칭호를 판정할 만큼 기록이 쌓인 역할이 없습니다.",
        note: "판정에 필요한 기록이 부족하거나 없는 역할 12개는 판정하지 않았습니다.", observations: [] },
    };
    // 판정 상태가 없는 옛 응답은 기존 문구를 그대로 보여 준다.
    const legacy = { ...below, verdict: undefined };
    for (const [name, roleInfo] of [["below", below], ["insufficient", insufficient], ["legacy", legacy]] as const) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      let requests = 0;
      page.on("request", async (request) => {
        if (!request.url().endsWith("/api/pubg/ai-summary")) {
          await request.continue();
          return;
        }
        requests += 1;
        const lines = [
          { type: "visuals", data: { overallTier: "B", latestMatchCount: 10, bestMatchCount: roleInfo.verdict?.matchCount ?? 5, roleInfo } },
          { type: "cards", data: cards },
          { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
          { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
        ];
        await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
      });
      try {
        await page.goto(baseUrl, { waitUntil: "networkidle0" });
        await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
        await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작").catch(() => undefined);
        await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
        expect(requests).toBe(1);
        await clickText(page, "상세 분석 리포트 펼치기");
        await page.waitForSelector('[data-testid="role-title"]', { visible: true });
        const read = (testId: string) => page.$eval(`[data-testid="${testId}"]`, (element) => element.textContent?.trim() ?? "").catch(() => null);
        expect(await read("role-scope")).toBe(`칭호 판정: 최근 유효 10판 중 점수 상위 ${roleInfo.verdict?.matchCount ?? 5}판`);
        if (name === "legacy") {
          expect(await read("role-title")).toBe("균형형 전술가");
          expect(await read("role-label")).toBe("균형형");
          expect(await read("role-description")).toBe(legacy.description);
          expect(await read("role-note")).toBeNull();
          expect(await read("role-observations")).toBeNull();
        } else {
          const verdict = roleInfo.verdict!;
          expect(await read("role-title")).toBe(verdict.headline);
          expect(await read("role-label")).toBe(verdict.label);
          expect(await read("role-description")).toBe(verdict.detail);
          expect(await read("role-note")).toBe(verdict.note);
          expect(await read("role-observations")).toBe(verdict.observations.length > 0 ? `관측 성향(칭호 아님): ${verdict.observations.join(" · ")}` : null);
          const text = await page.evaluate(() => document.body.innerText);
          expect(text).not.toContain("균형형 전술가");
          expect(text).not.toContain("여러 상황을 고르게 경험");
          expect(text).not.toMatch(/85\.0|총기 교전|반사신경/);
        }
        const layout = await page.evaluate(() => {
          const lines = (testId: string) => {
            const element = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
            if (!element) return 0;
            const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 1;
            return Math.round(element.getBoundingClientRect().height / lineHeight);
          };
          const overflowing = ["role-title", "role-label", "role-description", "role-note", "role-observations"].filter((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`);
            if (!element) return false;
            const rect = element.getBoundingClientRect();
            return rect.left < 0 || rect.right > innerWidth + 0.5;
          });
          return { scrollOverflow: document.documentElement.scrollWidth > innerWidth, overflowing, descriptionLines: lines("role-description"), noteLines: lines("role-note") };
        });
        console.log(JSON.stringify({ kind: "role-verdict-layout", name, viewport, ...layout }));
        expect(layout.scrollOverflow).toBe(false);
        expect(layout.overflowing).toEqual([]);
        if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
          await page.$eval('[data-testid="role-title"]', (element) => element.scrollIntoView({ block: "center" }));
          // 카드 fade-in이 끝난 최종 화면을 찍는다.
          await page.waitForFunction(() => {
            const card = document.querySelector('[data-testid="role-title"]')?.closest(".animate-in");
            return !card || getComputedStyle(card).opacity === "1";
          }, { timeout: 5_000 });
          await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `role-verdict-${name}-${viewport.width}.png`) });
        }
        // 검색 대상이 바뀌면 이전 판정 설명이 남지 않고 새 요청도 자동으로 보내지 않는다.
        await page.evaluate(() => (window as unknown as { resetSummary(): void }).resetSummary());
        await page.waitForFunction(() => document.body.innerText.includes("최근 최대 10경기 AI 끝장 토론 시작"));
        expect(await page.$('[data-testid="role-title"]')).toBeNull();
        const afterSwitch = await page.evaluate(() => document.body.innerText);
        expect(afterSwitch).not.toContain(roleInfo.verdict?.headline ?? "균형형 전술가");
        expect(requests).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  it.each([{width:375,height:667},{width:390,height:844},{width:430,height:932},{width:1440,height:900}])('qualified single-match reply states at $width', async (viewport) => {
    const page=await browser.newPage();
    const errors:string[]=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.setViewport(viewport);
    try {
      for (const state of ['raw','valid','noReply']) {
        await page.goto(`${baseUrl}?panel=${state}`,{waitUntil:'networkidle0'});
        await page.waitForFunction(()=>document.body.innerText.includes('반격 소요 시간'));
        const text=await page.evaluate(()=>document.body.innerText);
        expect(text).toContain(state==='valid'?'0.90초':'측정 불가');
        expect(text).not.toContain('0.00초');
        expect(text).not.toContain('선제공격률');
        expect(text).toContain('선제 타격 성공률');
        expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
        if(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) await page.screenshot({path:join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR,`reply-${state}-${viewport.width}.png`),fullPage:true});
      }
      expect(errors).toEqual([]);
    } finally {await page.close();}
  },30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("score chart keeps unobserved axes out of the polygon at $width", async (viewport) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) {
        await request.continue();
        return;
      }
      const roleInfo = { primaryRole: "balanced", secondaryRole: null, title: "균형형 전술가", roleLabel: "균형형", description: "fixture", signatureWeapon: "M416", scores: {} };
      const lines = [
        { type: "visuals", data: { overallTier: "C+", roleInfo, tierScope: "team", tierMatchCount: 3,
          tierBreakdown: { combat: 15, tactical: 0, survival: null, total: 30 } } },
        { type: "cards", data: cards },
        { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
        { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
      await clickText(page, "상세 분석 리포트 펼치기");
      await page.waitForSelector('svg[aria-label$="3영역 점수 분포"]', { visible: true });
      const chartText = await page.$eval('svg[aria-label$="3영역 점수 분포"]', (svg) => svg.textContent ?? "");
      expect(chartText).toContain("15/40");
      expect(chartText).toContain("0/35");
      expect(chartText).toContain("측정 불가");
      expect(await page.$('svg[aria-label$="3영역 점수 분포"] path[stroke="#6366f1"]')).toBeNull();
      expect(await page.evaluate(() => document.body.innerText)).toContain("3경기 기준 · 3영역 점수 분포");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
        await page.$eval('svg[aria-label$="3영역 점수 분포"]', (element) => element.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `score-chart-${viewport.width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("trend cards withhold mixed-calculation win rate at $width", async (viewport) => {
    for (const name of ["withheld", "observed"] as const) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      page.on("request", async (request) => {
        if (!request.url().endsWith("/api/pubg/ai-summary")) {
          await request.continue();
          return;
        }
        // 계산 기준이 섞인 창은 승률 추세를 null로 보낸다. 딜량 추세는 그대로 남는다.
        const trends = name === "withheld"
          ? { dmgTrend: 80, winTrend: null, status: "📈 실력 상승세", recent: { damage: 459, winRate: null }, older: { damage: 379, winRate: null } }
          : { dmgTrend: 80, winTrend: -12.5, status: "📈 실력 상승세", recent: { damage: 459, winRate: 55 }, older: { damage: 379, winRate: 67.5 } };
        const lines = [
          { type: "visuals", data: { overallTier: "A", trends, reactionLatency: "측정 불가", reactionTier: "측정 불가" } },
          { type: "cards", data: cards },
          { type: "final", data: JSON.stringify({ schemaVersion: 2, analysisStatus: "partial", cards: finalCards, retryAfterSeconds: 300, signature: null, actionItems: null, finalVerdict: "확인된 항목만 평가했습니다." }) },
          { type: "done", valid: true, partial: true, retryAfterSeconds: 300 },
        ];
        await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
      });
      try {
        await page.goto(baseUrl, { waitUntil: "networkidle0" });
        await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
        await page.waitForFunction((text) => document.body.innerText.includes(text), {}, message);
        await clickText(page, "상세 분석 리포트 펼치기");
        await page.waitForFunction(() => document.body.innerText.includes("딜량 트렌드"));
        const text = await page.evaluate(() => document.body.innerText);
        expect(text).toContain("459");
        if (name === "withheld") {
          expect(text).toContain("변화 보류");
          expect(text).not.toContain("-12.5%");
        } else {
          expect(text).toContain("55%");
          expect(text).toContain("-12.5%");
          expect(text).not.toContain("변화 보류");
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
          await page.evaluate(() => [...document.querySelectorAll("span")].find((entry) => entry.textContent === "딜량 트렌드")?.scrollIntoView({ block: "center" }));
          await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `trend-${name}-${viewport.width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])("generation-disabled notice hides retry and fits at $width", async (viewport) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (!request.url().endsWith("/api/pubg/ai-summary")) {
        await request.continue();
        return;
      }
      // 서버 factsOnlyResponse와 같은 순서·형식으로 생성 중지 응답을 보낸다.
      const error = "AI 해석 생성이 잠시 중지되었습니다.";
      const lines = [
        { type: "visuals", data: { overallTier: "A", reactionLatency: "측정 불가", reactionTier: "측정 불가" } },
        { type: "cards", data: cards },
        { type: "error", error, errorCode: "PUBG_AI_GENERATION_DISABLED", retryable: false, retryAfterSeconds: 0 },
        { type: "done", valid: false, error, errorCode: "PUBG_AI_GENERATION_DISABLED", retryable: false, retryAfterSeconds: 0 },
      ];
      await request.respond({ status: 200, contentType: "application/x-ndjson", body: lines.map((line) => JSON.stringify(line)).join("\n") });
    });
    try {
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await clickText(page, "최근 최대 10경기 AI 끝장 토론 시작");
      await page.waitForFunction(() => document.body.innerText.includes("AI 해석은 잠시 중지되어 있어요."));
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain("확인된 기록은 아래에서 그대로 볼 수 있어요.");
      expect(text).not.toContain("다시 시도");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (process.env.SUMMARY_BROWSER_SCREENSHOT_DIR) {
        await page.screenshot({ path: join(process.env.SUMMARY_BROWSER_SCREENSHOT_DIR, `generation-disabled-${viewport.width}.png`) });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
});
