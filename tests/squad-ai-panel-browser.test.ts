import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import puppeteer, { type Browser } from "puppeteer";
import type { SquadRecap, SquadRecapRow } from "@/lib/pubg-analysis/squadRecap";
import squadReady from "./fixtures/stats/squad-ready.json";
import { SQUAD_AI_FACTS_ONLY_ERROR_CODE, SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE } from "@/lib/pubg-analysis/squadAiContract";

// 스쿼드 AI 패널의 사실 응답·경기 부족 상태를 실제 브라우저 레이아웃으로 확인한다. 외부 요청은 모두 fixture로 응답한다.
const enabled = process.env.RUN_SQUAD_PANEL_BROWSER === "true";
const viewports = [{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }];

(enabled ? describe : describe.skip)("SquadAnalysisPanel isolated browser", () => {
  let server: Server;
  let browser: Browser;
  let baseUrl: string;

  beforeAll(async () => {
    const mocks: Record<string, string> = {
      "next/navigation": "export const useRouter=()=>({push:()=>{}})",
      "next/dynamic": "export default function dynamic(){return function Empty(){return null}}",
      "@/components/AuthProvider": "export const useAuth=()=>({user:{id:'fixture-user'}})",
      "@/lib/supabase": "export const supabase={auth:{getSession:async()=>({data:{}})}}",
      "@/lib/analytics": "export const trackEvent=()=>{}",
      "@/lib/ai-management": "export const useAIStatus=()=>({isAnalyzing:false});let active=false;export const aiManager={startAnalysis:()=>{if(active)return false;active=true;return true},stopAnalysis:()=>{active=false}}",
      "sonner": "export const toast={error:()=>{},success:()=>{}}",
      "squad-2d-map": "export default function Squad2DMap(){return null}",
    };
    const bundle = await build({
      stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import SquadAnalysisPanel from './components/stat/SquadAnalysisPanel';
        function Fixture() {
          const [key, setKey] = React.useState(new URLSearchParams(location.search).get('key') ?? 'g1');
          return <SquadAnalysisPanel nickname="FixturePlayer" platform="steam" groupKey={key} onGroupKeyChange={setKey}/>;
        }
        createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(), loader: "tsx" },
      bundle: true, write: false, platform: "browser", jsx: "automatic", tsconfig: "tsconfig.json",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "squad-fixture-mocks", setup(builder) {
        builder.onResolve({ filter: /^(next\/navigation|next\/dynamic|@\/components\/AuthProvider|@\/lib\/(supabase|analytics|ai-management)|sonner)$/ }, (args) => ({ path: args.path, namespace: "squad-mock" }));
        // 2D 지도는 동적 import라 이 확인과 무관하다. leaflet CSS·이미지를 번들하지 않게 빈 모듈로 대신한다.
        builder.onResolve({ filter: /\/Squad2DMap$/ }, () => ({ path: "squad-2d-map", namespace: "squad-mock" }));
        builder.onLoad({ filter: /.*/, namespace: "squad-mock" }, (args) => ({ contents: mocks[args.path], loader: "js" }));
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
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each(viewports)("미분석 듀오를 선택해 상세 기록만 채운다 $width", async (viewport) => {
    const page = await browser.newPage();
    const ids: string[] = [];
    const errors: string[] = [];
    try {
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      page.on("pageerror", error => errors.push(String(error)));
      page.on("request", async request => {
        const url = new URL(request.url());
        const json = (body: unknown) => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
        if (url.pathname === "/api/pubg/match") {
          ids.push(url.searchParams.get("matchId")!);
          return json({});
        }
        if (url.pathname === "/api/pubg/squad-analyze") {
          if (url.searchParams.has("groupKey")) {
            if (url.searchParams.get("groupKey") === "g1") return json({ ...squadReady.details.g1, teamMode: "squad" });
            if (!ids.length) errors.push("상세 기록 준비 전 조회");
            return json({ ...squadReady.details.g2, matchCount: ids.length, teamMode: "duo" });
          }
          return json({ groups: [
            { groupKey: "g1", teamMode: "squad", members: ["Alpha"], matchCount: 20, recordedMatchCount: 154, pendingMatchIds: ["x"] },
            { groupKey: "g2", teamMode: "duo", members: ["Alpha"], matchCount: ids.length, matchIds: ids, pendingMatchIds: ids.length ? [] : ["a", "b", "c"] },
            { groupKey: "g3", teamMode: "squad", members: ["LongNickname_100", "LongNickname_200", "LongNickname_300"], matchCount: 0, pendingMatchIds: ["other"] },
          ] });
        }
        if (url.pathname === "/api/pubg/ai-squad") { errors.push("AI 자동 생성"); return json({}); }
        return request.continue();
      });
      await page.goto(baseUrl);
      const picker = 'button[aria-label^="팀 선택 ·"]';
      await page.waitForSelector(picker);
      await page.click(picker);
      await page.keyboard.press("Escape");
      expect(await page.$eval(picker, b => b.getAttribute("aria-expanded"))).toBe("false");
      await page.click(picker);
      const list = '[aria-label="팀 목록"]';
      expect(await page.$eval(list + ' button[value="g1"]', el => el.textContent)).toContain("14일 기록 154판 · 상세 분석 20판 · 최신 20판 중 미분석 1판");
      expect(await page.evaluate(() => document.body.innerText)).toContain("최신 20경기 중 최대 4판씩");
      expect(await page.$eval(list, el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
        await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `picker-${viewport.width}.png`) });
      }
      await page.click(list + ' button[value="g2"]');
      await page.waitForFunction(() => document.body.innerText.includes("상세 분석 3판 채우기"), { timeout: 5000 });
      expect(await page.$eval(picker, b => (b as HTMLButtonElement).value)).toBe("g2");
      if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
        await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `pending-${viewport.width}.png`) });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.evaluate(() => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "상세 분석 3판 채우기")!.click());
      await page.waitForFunction(() => document.body.innerText.includes("AI 듀오 분석 피드백"), { timeout: 5000 });
      expect(ids).toEqual(["a", "b", "c"]);
      expect(await page.evaluate(() => document.body.innerText.includes("3경기를 팀 분석에 반영했습니다."))).toBe(true);
      if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
        await (await page.$('section[aria-label$="팀 성적"]'))!.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `withheld-${viewport.width}.png`) });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it.each(viewports)("목록에 없는 공유 조합은 안내만 하고 직접 고르게 한다 $width", async (viewport) => {
    const page = await browser.newPage();
    const keys: string[] = [];
    const errors: string[] = [];
    try {
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      page.on("pageerror", error => errors.push(String(error)));
      page.on("request", async request => {
        const url = new URL(request.url());
        if (url.pathname !== "/api/pubg/squad-analyze") return request.continue();
        const key = url.searchParams.get("groupKey");
        if (key) keys.push(key);
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(key
          ? { ...squadReady.details.g1, teamMode: "squad" }
          : { groups: [{ groupKey: "g1", teamMode: "squad", members: ["Alpha"], matchCount: 20, recordedMatchCount: 21, pendingMatchIds: ["x"] }] }) });
      });
      await page.goto(`${baseUrl}/?key=gone`);
      await page.waitForFunction(() => document.body.innerText.includes("지정한 팀 조합을 목록에서 찾을 수 없습니다"), { timeout: 5000 });
      expect(keys).toEqual([]);
      const capture = async (name: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `${name}-${viewport.width}.png`) });
      };
      await capture("missing");
      await page.click('button[aria-label="팀 선택 · 선택한 팀 없음"]');
      await page.click('[aria-label="팀 목록"] button[value="g1"]');
      await page.waitForFunction(() => document.body.innerText.includes("더 오래된 경기가 들어 있어"), { timeout: 5000 });
      await page.waitForFunction(() => document.body.innerText.includes("최근 팀 성적"), { timeout: 5000 });
      expect(keys).toEqual(["g1"]);
      await capture("older");
      // 등급 카드는 접힌 설명을 펼쳐도 폭을 넘지 않고, 글자가 잘리지 않아야 한다.
      const card = (await page.$('section[aria-label$="팀 성적"]'))!;
      await card.evaluate(el => { el.querySelector("details")!.open = true; });
      expect(await card.evaluate(el => [...el.querySelectorAll<HTMLElement>("p, dt, dd, li, h4, h5, span")].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== "inline").map(node => node.textContent))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
        await card.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `performance-${viewport.width}.png`) });
        await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `full-${viewport.width}.png`), fullPage: true });
      }
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it.each(viewports)("member feedback, facts-only and too-few states fit at $width", async (viewport) => {
    for (const name of ["facts-only", "too-few", "members", "mild"] as const) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewport(viewport);
      await page.setRequestInterception(true);
      page.on("request", async (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/pubg/squad-analyze") {
          const groupKey = url.searchParams.get("groupKey");
          const body = groupKey ? (squadReady.details as Record<string, unknown>)[groupKey] : { groups: squadReady.groups };
          await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
          return;
        }
        if (url.pathname === "/api/pubg/ai-squad") {
          const response = name === "members"
            ? { status: 200, body: { summary: "팀 기록", strength: "우승 1회", memberFeedbacks: [
              { name: "EmptyFixture", praise: "", fault: " ", advice: "" },
              { name: "ActiveFixture", praise: "", fault: "", advice: "다음 경기의 기록도 확인해 봐." },
            ] } }
            : name === "mild"
            ? { status: 200, body: { summary: "팀 기록", strength: "", weakness: "복수 성공률 10%입니다.", memberFeedbacks: [
              { name: "MildFixture", praise: "이번 10판 최고 기록은 에란겔 3등 판의 5킬입니다.", fault: "", advice: "다음 교전 전에 아군 위치를 확인해 보세요." },
            ] } }
            : name === "facts-only"
            ? { status: 200, body: { mode: "facts_only", reason: "timeout", errorCode: SQUAD_AI_FACTS_ONLY_ERROR_CODE, message: "AI 해석을 완료하지 못했습니다. 계산된 팀 지표는 그대로 확인할 수 있습니다. 잠시 후 다시 시도해 주세요.", retryable: true } }
            : { status: 409, body: { error: "too few", errorCode: SQUAD_AI_TOO_FEW_MATCHES_ERROR_CODE, retryable: false } };
          await request.respond({ status: response.status, contentType: "application/json", body: JSON.stringify(response.body) });
          return;
        }
        await request.continue();
      });
      try {
        await page.goto(baseUrl, { waitUntil: "networkidle0" });
        await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("AI 코칭 보고서 생성")), { timeout: 15_000 });
        if (name === "mild") await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("다정한 맛"))!.click());
        await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("AI 코칭 보고서 생성"))!.click());
        const expected = name === "members" ? "다음 경기의 기록도" : name === "mild" ? "에란겔 3등 판의 5킬" : name === "facts-only" ? "계산된 팀 지표는 그대로" : "3경기 이상 함께 플레이하면";
        await page.waitForFunction((text) => document.body.innerText.includes(text), { timeout: 15_000 }, expected);
        // 경기 부족은 다시 눌러도 같은 결과라 생성 버튼을 막고, 사실 응답은 다시 시도할 수 있게 둔다.
        const generateDisabled = await page.evaluate(() => (([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("AI 코칭 보고서 생성")) as HTMLButtonElement | undefined)?.disabled));
        if (name === "members") {
          const content = await page.evaluate(() => document.body.innerText);
          expect(content).toContain("ActiveFixture");
          expect(content).not.toContain("EmptyFixture");
        } else if (name === "mild") {
          const content = await page.evaluate(() => document.body.innerText);
          expect(content).toContain("함께 점검할 기록");
          expect(content).not.toMatch(/협동 강점|취약점|못한 점/u);
        } else expect(generateDisabled).toBe(name === "too-few");
        if (name === "facts-only") expect(await page.evaluate(() => document.body.innerText.includes("다시 시도"))).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
          await page.evaluate((text) => [...document.querySelectorAll("p")].find((p) => p.textContent?.includes(text))?.scrollIntoView({ block: "center" }), expected);
          await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `squad-${name}-${viewport.width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 90_000);

  it.each(viewports)("결산 카드를 미리 보고 누를 때만 실제 PNG로 저장·공유한다 $width", async (viewport) => {
    const rows = (style: string): SquadRecapRow[] => [
      { tone: "good", hero: true, title: "오늘의 주인공", name: "LongNickname_100", stat: "분석 18판 중 한 경기 최다 킬 · 미라마 치킨 판 8킬" },
      { tone: "good", title: style === "mild" ? "믿음직한 화력" : "포복 훈련 교관", name: "LongNickname_100", stat: "적 기절 27회 팀 최다" },
      { tone: "good", title: style === "mild" ? "최고의 도우미" : "어시스트 공장장", name: "LongNickname_200", stat: "어시스트 18회 팀 최다" },
      ...(style === "mild" ? [{ tone: "good" as const, trend: "up" as const, title: "요즘 폼", name: "LongNickname_200", stat: "평균 피해량 직전 10판 207 → 최근 10판 278 (상세 분석 기준). 최근 기록이 올라갔습니다." }] : [
        { tone: "team" as const, title: "소생 짝사랑", name: "LongNickname_300 → LongNickname_400", stat: "관측 18판에서 살려 준 횟수 7 대 1. 숫자만 보면 짝사랑이네." },
        { tone: "roast" as const, trend: "down" as const, title: "요즘 폼", name: "LongNickname_200", stat: "평균 피해량 직전 10판 339 → 최근 10판 227 (기본 전적 기준). 지난번에 같이 하던 애 바꿔 줘. 닉네임은 너랑 같아." },
        { tone: "roast" as const, title: "팀 흑역사", name: "론도 10:07", stat: "30초 안에 전원이 쓰러졌어. 사망 3명, 기절 1명. 퇴근 시간은 칼같이 맞췄네." },
      ]),
    ];
    const downloads = await mkdtemp(join(tmpdir(), "squad-recap-"));
    try {
      for (const style of ["spicy", "mild"]) {
        const page = await browser.newPage();
        const errors: string[] = [], outside: string[] = [];
        try {
          await page.setViewport(viewport);
          await page.evaluateOnNewDocument(() => {
            const store = window as unknown as { shared: { name: string; type: string; size: number }[] };
            store.shared = [];
            Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
            Object.defineProperty(navigator, "share", { configurable: true, value: async ({ files }: { files: File[] }) => {
              store.shared.push({ name: files[0].name, type: files[0].type, size: files[0].size });
            } });
          });
          const client = await page.createCDPSession();
          await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
          await page.setRequestInterception(true);
          page.on("pageerror", error => errors.push(String(error)));
          page.on("request", request => {
            const url = new URL(request.url());
            const json = (body: unknown) => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
            if (url.pathname === "/api/pubg/squad-analyze") return json(url.searchParams.has("groupKey") ? squadReady.details.g1 : { groups: squadReady.groups });
            if (url.pathname === "/api/pubg/ai-squad") return json({ squadGrade: "B+", summary: "팀 기록", strength: "우승 1회", recap: {
              style: style as "spicy" | "mild", members: ["LongNickname_100", "LongNickname_200", "LongNickname_300", "LongNickname_400"], grade: "B+", analyzed: 18,
              recorded: { days: 14, total: 63, ranked: 60, wins: 6 }, rows: rows(style),
              quote: "LongNickname_100의 미라마 치킨 판, LongNickname_300의 론도 치킨 판. 치킨 맛집을 두 군데나 뚫어 놨네." } satisfies SquadRecap });
            if (!["data:", "blob:"].includes(url.protocol) && url.origin !== baseUrl) outside.push(url.href);
            return request.continue();
          });
          const click = (text: string) => page.evaluate(label => [...document.querySelectorAll("button")].find(b => b.textContent?.includes(label))!.click(), text);
          await page.goto(baseUrl);
          await page.waitForFunction(() => [...document.querySelectorAll("button")].some(b => b.textContent?.includes("AI 코칭 보고서 생성")));
          if (style === "mild") await click("다정한 맛");
          await click("AI 코칭 보고서 생성");
          const card = await page.waitForSelector('[data-testid="squad-recap-card"]');
          const text = await card!.evaluate(el => (el as HTMLElement).innerText);
          for (const part of ["최근 14일 함께한 63판", "순위 확인 60판 중 치킨 6번", "상세 분석 18판 기준", "B+", "BGMS", "bgms.kr", "오늘의 주인공", style === "mild" ? "▲ 상승" : "▼ 하락"]) expect(text).toContain(part);
          // 매운맛은 붉은 바탕, 착한맛은 따뜻한 바탕이고 한줄평과 주인공 이름이 다른 줄보다 크다.
          const [red, green, blue] = await card!.evaluate(el => getComputedStyle(el).backgroundColor.match(/\d+/gu)!.map(Number));
          expect(style === "mild" ? green > blue : blue >= green).toBe(true);
          expect(red).toBeGreaterThan(Math.max(green, blue));
          const size = (label: string) => card!.evaluate((el, value) => parseFloat(getComputedStyle([...el.querySelectorAll("p, span")].filter(node => node.textContent?.trim().startsWith(value)).at(-1)!).fontSize), label);
          expect(await size("“LongNickname_100")).toBeGreaterThan(await size("LongNickname_200"));
          if (style === "mild") expect(text).not.toMatch(/흑역사|짝사랑/u);
          expect(await card!.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
          // 누르기 전에는 저장·공유가 일어나지 않는다. 기존 보고서 공유 버튼은 그대로 있다.
          expect(await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared.length)).toBe(0);
          expect(await readdir(downloads)).toEqual([]);
          for (const label of ["링크 공유", "링크 복사", "이미지 공유", "이미지 저장"]) {
            expect(await page.evaluate(value => [...document.querySelectorAll("button")].some(b => b.textContent?.trim() === value), label)).toBe(true);
          }

          await click("카드 저장");
          await page.waitForFunction(() => document.body.innerText.includes("결산 카드를 저장했어요."));
          const file = join(downloads, "bgms-squad-recap-FixturePlayer.png");
          await expect.poll(() => stat(file).then(info => info.size, () => 0), { timeout: 5000 }).toBeGreaterThan(10_000);
          const png = await readFile(file);
          expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
          const box = (await card!.boundingBox())!;
          expect(Math.abs(png.readUInt32BE(16) - box.width * 3)).toBeLessThanOrEqual(3);
          expect(Math.abs(png.readUInt32BE(20) - box.height * 3)).toBeLessThanOrEqual(3);
          // 빈 이미지가 아닌지 네 구역마다 밝은 글자 픽셀을 센다.
          const bright = await page.evaluate(async (base64) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width; canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return [0, 1, 2, 3].map(part => {
              const { data } = context.getImageData(0, Math.floor(image.height * part / 4), image.width, Math.floor(image.height / 4));
              let count = 0;
              for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 450) count++;
              return count;
            });
          }, png.toString("base64"));
          expect(Math.min(...bright)).toBeGreaterThan(500);
          // 저장된 이미지도 화면과 같은 바탕색이어야 한다. 왼쪽 여백 가운데 점을 읽는다.
          const saved = await page.evaluate(async (base64) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width; canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return [...context.getImageData(24, Math.floor(image.height / 2), 1, 1).data].slice(0, 3);
          }, png.toString("base64"));
          saved.forEach((value, index) => expect(Math.abs(value - [red, green, blue][index])).toBeLessThanOrEqual(3));
          if (process.env.SQUAD_PANEL_SCREENSHOT_DIR) {
            await copyFile(file, join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `recap-card-${style}-${viewport.width}.png`));
            await card!.evaluate(el => el.scrollIntoView({ block: "start" }));
            await page.screenshot({ path: join(process.env.SQUAD_PANEL_SCREENSHOT_DIR, `recap-screen-${style}-${viewport.width}.png`) });
          }
          await rm(file);

          await click("카드 공유");
          await page.waitForFunction(() => (window as unknown as { shared: unknown[] }).shared.length === 1);
          expect(await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared[0])).toMatchObject({ name: "bgms-squad-recap-FixturePlayer.png", type: "image/png" });
          expect(outside).toEqual([]);
          expect(errors).toEqual([]);
        } finally { await page.close(); }
      }
    } finally { await rm(downloads, { recursive: true, force: true }); }
  }, 90_000);
});
