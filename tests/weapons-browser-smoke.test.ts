import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { startOwnedStatsDevServer } from "./helpers/statsBrowserHarness";
import type { OfficialItem } from "@/lib/patch-notes/officialCatalog";
import officialWeapons from "./fixtures/catalog/simulator-weapons.json";
import storedAttachments from "./fixtures/catalog/simulator-attachments.json";

const viewports = [{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 1000 }];
const m416 = { ...officialWeapons.find((item) => item.key === "m416")!, category: { key: "ar", name: "돌격소총" } };
const akm = { ...officialWeapons.find((item) => item.key === "akm")!, category: { key: "ar", name: "돌격소총" } };
const items: OfficialItem[] = [m416, akm,
  ...Array.from({ length: 24 }, (_, index) => ({ ...m416, key: `fixture-${index}`, name: `연습 무기 ${index + 1}` })),
  { ...m416, key: "unlinked", name: "미연결 무기", category: { key: "etc", name: "기타" }, ammunition: null },
  { ...m416, key: "legacy", name: "분류 없는 구형 무기", category: undefined },
  ...["M249", "MG3", "RPD"].map((name) => ({
    ...m416, key: name.toLowerCase(), name, category: { key: "etc", name: "기타" }, ammunition: "7.62mm",
  })),
  { key: "revo7", name: "연발 석궁", category: { key: "etc", name: "기타" }, ammunition: "석궁용 볼트",
    updated: "2026-12-02", specs: { "발 당 데미지": "71" }, official: {} },
];
const weaponRows = [
  { id: "ar_m416", name: "M416", type: "AR", ammo: "5.56mm", damage: 41, bullet_speed: 880, patch_version: "업데이트 42.1", patch_applied_at: "2026-07-30T12:00:00Z" },
  { id: "ar_akm", name: "AKM", type: "AR", ammo: "7.62mm", damage: 48, bullet_speed: 715 },
];
const attachments = storedAttachments.map((part) => ({ type: "attachment", r2_key: null, ...part }));
const patchStartedAt = "2026-12-02T07:16:00Z";
const pickMetrics = { match_count: 30, active_pick_count: 1, pick_share: 3.3, avg_damage: 45, sustained_hits: 0, burst_sample_count: 1, burst_available: false, kill_efficiency: 0 };
const metaWeapons = [
  { weapon_name: "석궁", weapon_category: "CROSSBOW", pre_patch: pickMetrics, post_patch: { ...pickMetrics, pick_share: 2.3, avg_damage: 57 } },
  { weapon_name: "연발 석궁", weapon_category: "CROSSBOW", pre_patch: { ...pickMetrics, active_pick_count: 0, pick_share: 0 }, post_patch: pickMetrics },
  { weapon_name: "Kar98k", weapon_category: "SR", pre_patch: pickMetrics, post_patch: pickMetrics },
];

describe.skipIf(process.env.RUN_WEAPONS_BROWSER_SMOKE !== "true")("도감 실제 Next 페이지 fixture 브라우저", { timeout: 45_000 }, () => {
  let stub: Server;
  let server: Awaited<ReturnType<typeof startOwnedStatsDevServer>>;
  let browser: Browser;
  let failCatalog = false;
  let emptyCatalog = false;
  const writes: string[] = [];

  beforeAll(async () => {
    stub = createServer((request, response) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Access-Control-Allow-Headers", "*");
      if (request.method === "OPTIONS") { response.end(); return; }
      if (request.method !== "GET") { writes.push(`${request.method} ${request.url}`); response.writeHead(405); response.end("{}"); return; }
      const url = new URL(request.url ?? "/", "http://localhost");
      let value: unknown = [];
      if (url.pathname === "/rest/v1/official_game_catalog") {
        if (failCatalog) { response.writeHead(503, { "Content-Type": "application/json" }); response.end(JSON.stringify({ message: "fixture error" })); return; }
        const vehicles = url.searchParams.get("category") === "eq.vehicles";
        const rows = vehicles ? [
          { ...m416, key: "buggy", name: "버기", ammunition: null, category: { key: "land", name: "지상" }, official: {} },
          { ...m416, key: "boat", name: "보트", ammunition: null, category: { key: "water", name: "수상" }, official: {} },
        ] : items;
        value = { items: emptyCatalog ? [] : rows, source_url: `https://pubg.com/ko/game-info/${vehicles ? "vehicles/land" : "weapons/etc"}`, fetched_at: "2026-11-15T01:02:03Z" };
      } else if (url.pathname === "/rest/v1/weapons") value = weaponRows;
      else if (url.pathname === "/rest/v1/attachments") value = attachments;
      if (!Array.isArray(value) && !request.headers.accept?.includes("object")) value = [value];
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    });
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    const address = stub.address();
    if (!address || typeof address === "string") throw new Error("fixture 포트 없음");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "local-browser-qa-anon-key");
    server = await startOwnedStatsDevServer();
    browser = await puppeteer.launch({ headless: true, pipe: true });
    await mkdir("tmp/weapons-browser-qa", { recursive: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
    if (stub) await new Promise<void>((resolve) => stub.close(() => resolve()));
    vi.unstubAllEnvs();
    expect(writes).toEqual([]);
  }, 30_000);

  async function open(viewport: { width: number; height: number }) {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    page.setDefaultTimeout(12_000);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (request.isInterceptResolutionHandled()) return;
      const url = new URL(request.url());
      if (url.origin !== server.baseUrl && url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) { await request.abort(); return; }
      if (url.pathname === "/api/pubg/meta") {
        await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true,
          patchVersion: url.searchParams.get("patch") ?? "44.2",
          patchStartedAt,
          patches: [{ version: "44.2", startsAt: patchStartedAt }, { version: "44.1", startsAt: "2026-11-18T07:16:00Z" }],
          weapons: metaWeapons,
          rankerLoadouts: url.searchParams.get("matchType") === "official" ? undefined
            : url.searchParams.get("patch") === "44.1" ? [] : [
              { weapon_name: "M416", sample_count: 10, combinations: [
                {
                  parts: ["Item_Attach_Weapon_Upper_DotSight_01_C", "Item_Attach_Weapon_Lower_ThumbGrip_C",
                    "Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C", "Item_Attach_Weapon_Stock_AR_Composite_C",
                    "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C"], votes: 6,
                },
                {
                  parts: ["Item_Attach_Weapon_Upper_Scope3x_C", "Item_Attach_Weapon_Muzzle_Compensator_Large_C"], votes: 4,
                },
              ] },
              { weapon_name: "AUG", sample_count: 3, combinations: [{ parts: [], votes: 3 }] },
              { weapon_name: "M24", sample_count: 1, combinations: [{ parts: ["Item_Attach_Weapon_Upper_CQBSS_C"], votes: 1 }] },
            ],
          rankerPartBurst: url.searchParams.get("matchType") === "official" ? undefined
            : url.searchParams.get("patch") === "44.1" ? [] : [
              { weapon_name: "AUG", matches: 30, parts: [
                { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_Compensator_C", band: "near", engagements: 700, damage: 39_200, knocks: 280, players: 50 },
              ] },
              { weapon_name: "M416", matches: 20, parts: [
                { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_Compensator_C", band: "near", engagements: 320, damage: 16_000, knocks: 128, players: 25 },
                { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_Compensator_C", band: "far", engagements: 80, damage: 3_200, knocks: 16, players: 8 },
                { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C", band: "near", engagements: 150, damage: 7_200, knocks: 60, players: 12 },
              ], combinations: [
                { basis: "Muzzle,Lower", parts: ["Item_Attach_Weapon_Muzzle_Compensator_C", "Item_Attach_Weapon_Lower_TiltedGrip_C"], band: "near", engagements: 310, damage: 15_500, knocks: 124, players: 24 },
              ] },
            ],
          rankerPartAccuracy: url.searchParams.get("matchType") === "official" ? undefined
            : url.searchParams.get("patch") === "44.1" ? [] : [{ weapon_name: "M416", matches: 14, shots: 5200, parts: [
              { slot: "Muzzle", part: null, shots: 1200, hits: 120, players: 9 },
              { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_Compensator_C", shots: 2600, hits: 338, players: 22 },
              { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C", shots: 1300, hits: 156, players: 11 },
              { slot: "Muzzle", part: "Item_Attach_Weapon_Muzzle_FlashHider_C", shots: 100, hits: 30, players: 2 },
              { slot: "Lower", part: "Item_Attach_Weapon_Lower_ThumbGrip_C", shots: 5200, hits: 644, players: 40 },
            ], hits: 644, combinations: [
              { basis: "Muzzle,Lower", parts: ["Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C", "Item_Attach_Weapon_Lower_TiltedGrip_C"], shots: 1300, hits: 156, players: 11 },
              { basis: "Muzzle,Lower", parts: ["Item_Attach_Weapon_Muzzle_Compensator_C", "Item_Attach_Weapon_Lower_Foregrip_C"], shots: 1600, hits: 224, players: 12 },
              { basis: "Muzzle,Lower", parts: ["Item_Attach_Weapon_Muzzle_Compensator_C", "Item_Attach_Weapon_Lower_HalfGrip_C"], shots: 1000, hits: 114, players: 10 },
              { basis: "Muzzle,Lower", parts: [null, null], shots: 1300, hits: 150, players: 11 },
              ...([[2080, "DotSight_01", "ExtendedQuickDraw_Large"], [1040, "DotSight_01", "Extended_Large"], [520, "Holosight", "ExtendedQuickDraw_Large"]] as const).map(([shots, sight, magazine]) => ({
                basis: "", shots, hits: 200, players: 10, parts: [`Upper_${sight}`, "Lower_ThumbGrip", `Magazine_${magazine}`, "Stock_AR_Composite", "Muzzle_AR_MuzzleBrake"].map(part => `Item_Attach_Weapon_${part}_C`),
              })),
              { basis: "", parts: ["Item_Attach_Weapon_Upper_Scope3x_C", "Item_Attach_Weapon_Muzzle_Compensator_Large_C"], shots: 1560, hits: 44, players: 10 },
            ] }],
          dailyWeaponTrend: [
            ...["ALL", "CROSSBOW"].map((category) => ({ scope: "category", weapon_name: category, weapon_category: category })),
            ...metaWeapons.map(({ weapon_name, weapon_category }) => ({ scope: "weapon", weapon_name, weapon_category })),
          ].map((point) => ({ ...point, date: "2026-12-02", period: "post", player_match_count: 30, weapon_pick_count: 2 })),
        }) }); return;
      }
      if (url.pathname.startsWith("/api/")) {
        await request.respond({ status: 200, contentType: "application/json", body: "{}" }); return;
      }
      await request.continue();
    });
    await page.goto(`${server.baseUrl}/weapons`, { waitUntil: "domcontentloaded", timeout: 40_000 });
    return page;
  }
  const catalog = 'section[aria-label="무기 목록"]';
  const list = `${catalog} [aria-label="항목 선택"]`;
  const search = `${catalog} input[type="search"]`;
  async function input(page: Page, value: string) {
    await page.$eval(search, (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  }
  async function button(page: Page, text: string, scope = "") {
    const element = await page.waitForSelector(`${scope}::-p-text(${text})`);
    if (!element) throw new Error(`button 없음: ${text}`);
    await element.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await element.click();
  }
  async function checkLayout(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.$$eval('button,select,input', (elements) => elements.filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left < -1;
    }).map((element) => element.textContent))).toEqual([]);
  }

  it.each(viewports)("검색·필터·복귀·선택 연결·키보드·스크롤 $width×$height", async (viewport) => {
    failCatalog = false; emptyCatalog = false;
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${list} button`);
      await input(page, "결과없음");
      await page.waitForFunction(() => document.body.innerText.includes("검색·필터 결과가 없습니다."));
      await input(page, "");
      const type = `${catalog} select`;
      await page.select(type, "ar");
      await page.select(`${catalog} label:nth-child(2) select`, "5.56mm");
      await page.waitForFunction((selector: string) => document.querySelectorAll(selector + " button").length === 25, {}, list);
      if (viewport.width < 1024) {
        await page.$eval(list, (element) => { element.scrollTop = 300; });
        await page.$eval(`${list} button:nth-child(12)`, (element) => element.scrollIntoView({ block: "center" }));
        const before = await page.$eval(list, (element) => ({ top: element.scrollTop, page: scrollY }));
        await page.click(`${list} button:nth-child(12)`);
        await page.waitForSelector(`${catalog} article`, { visible: true });
        await page.waitForFunction(() => document.activeElement?.tagName === "ARTICLE");
        expect(await page.$eval(list, (element) => getComputedStyle(element).display)).toBe("none");
        await button(page, "목록으로 돌아가기", catalog);
        await page.waitForSelector(`${list} button`, { visible: true });
        expect(await page.$eval(list, (element) => element.scrollTop)).toBe(before.top);
        expect(await page.evaluate(() => scrollY)).toBe(before.page);
        expect(await page.$eval(`${list} button:nth-child(12)`, (element) => element === document.activeElement && element.getAttribute("aria-pressed") === "true")).toBe(true);
      }
      await page.select(type, "");
      await page.select(`${catalog} label:nth-child(2) select`, "");
      await input(page, "M416");
      await page.waitForFunction((selector: string) => document.querySelectorAll(selector + " button").length === 1, {}, list);
      await page.focus(`${list} button`); await page.keyboard.press("Enter");
      await page.waitForSelector(`${catalog} article`, { visible: true });
      await button(page, "비교에 추가", catalog);
      await page.waitForSelector(`${catalog} button[aria-pressed="true"]::-p-text(비교에서 빼기)`);
      await button(page, "이 무기로 파츠 설정", catalog);
      await page.waitForSelector('[aria-label="탄창 파츠 선택"]');
      expect(await page.$eval('[aria-label="무기 파츠 조작 영역"] h2', (element) => element.textContent)).toContain("M416");
      expect(await page.$eval('#weapon-simulator', (element) => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
      expect(await page.$$eval('[data-slot]', (elements) => elements.map((element) => element.getAttribute("data-slot")))).toEqual(["sight", "muzzle", "grip", "magazine", "stock"]);
      await page.click('[aria-label="총구 파츠 선택"]');
      await button(page, "AR 보정기", "button");
      await page.waitForFunction(() => document.querySelector('#weapon-simulator')?.textContent?.includes("수직 반동 지표85"));
      await page.click('[aria-label="조준경 파츠 선택"]');
      expect(await page.$('button::-p-text(8배율 CQBSS 스코프)')).toBeNull();
      await button(page, "4배율 ACOG 스코프", "button");
      // 장착 후 다음 프레임에 조준경 슬롯으로 포커스가 돌아온 뒤 탄창 슬롯으로 옮긴다.
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "조준경 파츠 선택");
      await page.focus('[aria-label="탄창 파츠 선택"]'); await page.keyboard.press("Enter");
      await button(page, "대용량 퀵드로우 탄창", "button");
      await page.waitForSelector('[aria-label="탄창 파츠 선택"][aria-expanded="false"]');
      await page.waitForFunction(() => document.querySelector('#weapon-simulator')?.textContent?.includes("40발"));
      expect(await page.$eval('#weapon-simulator', (element) => element.textContent)).toContain("재장전 시간 지표70");
      await checkLayout(page);
      await page.screenshot({ path: `tmp/weapons-browser-qa/simulator-${viewport.width}.png`, fullPage: true });
      // 도감 항목과 시뮬레이터 구성을 한 비교표에 모은다. 넓은 표는 자체 가로 스크롤로 처리한다.
      await button(page, "현재 구성 비교에 추가", "#weapon-simulator");
      await page.waitForFunction(() => document.querySelectorAll('section[aria-labelledby="weapon-compare-title"] thead th').length === 3);
      expect(await page.$eval('#weapon-compare-title', (element) => element.textContent)).toContain("(2/4)");
      expect(await page.$eval('section[aria-labelledby="weapon-compare-title"]', (element) => element.textContent)).toContain("4배율 ACOG 스코프, AR 보정기, 대용량 퀵드로우 탄창");
      await checkLayout(page);
      const compare = await page.$('section[aria-labelledby="weapon-compare-title"]');
      await compare!.screenshot({ path: `tmp/weapons-browser-qa/compare-${viewport.width}.png` });
      await button(page, "다른 무기 선택·BGMS 수치 보기", "summary");
      await checkLayout(page);
      const choose = await page.waitForSelector('details button[aria-label="AKM 파츠 설정"]', { visible: true });
      await choose!.focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('[aria-label="무기 파츠 조작 영역"] h2')?.textContent?.includes("AKM"));
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "무기 파츠 조작 영역");
      expect(await page.$eval('[aria-label="무기 파츠 조작 영역"]', (element) => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(60);
      const restore = await page.waitForSelector('details button[aria-label="M416 파츠 설정"]', { visible: true });
      await restore!.focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('[aria-label="무기 파츠 조작 영역"] h2')?.textContent?.includes("M416"));
      expect(await page.$eval('#weapon-simulator', (element) => element.textContent)).toContain("40발");
      await button(page, "다른 무기 선택·BGMS 수치 보기", "summary");
      // 탭을 왕복해도 도감 검색/필터와 파츠 선택을 보존한다.
      await button(page, "탈것", 'nav[aria-label="도감 분류"] button');
      // 탈것은 탭을 처음 열 때 조회하므로 목록이 채워진 뒤 필터를 고른다.
      await page.waitForSelector('section[aria-label="탈것 목록"] [aria-label="항목 선택"] button');
      await page.select('section[aria-label="탈것 목록"] select', "water");
      expect(await page.$$eval('section[aria-label="탈것 목록"] [aria-label="항목 선택"] button', (elements) => elements.map((element) => element.textContent?.trim()))).toEqual(["보트"]);
      await button(page, "무기", 'nav[aria-label="도감 분류"] button');
      expect(await page.$eval(search, (element) => (element as HTMLInputElement).value)).toBe("M416");
      if (viewport.width < 1024) await button(page, "목록으로 돌아가기", catalog);
      await input(page, "미연결");
      await page.click(`${list} button`);
      await button(page, "이 무기로 파츠 설정", catalog);
      await page.waitForFunction(() => document.querySelector('#weapon-simulator [role="status"]')?.textContent?.includes("미연결 무기"));
      expect(await page.$('[aria-label="무기 파츠 조작 영역"] h2')).toBeNull();
      await checkLayout(page);
      await page.screenshot({ path: `tmp/weapons-browser-qa/unlinked-${viewport.width}.png`, fullPage: true });
    } catch (error) {
      await page.screenshot({ path: `tmp/weapons-browser-qa/failure-${viewport.width}.png`, fullPage: true });
      throw error;
    } finally { await page.close(); }
  });

  it.each(viewports)("기관총 분류와 연발 석궁 출시 제원 $width×$height", async (viewport) => {
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${list} button`);
      await page.select(`${catalog} select`, "lmg");
      expect(await page.$$eval(`${list} button`, (buttons) => buttons.map((button) => button.textContent?.trim())))
        .toEqual(["M249", "MG3", "RPD"]);
      await button(page, "MG3", `${list} button`);
      const lmgDetail = await page.waitForSelector('article[aria-label="MG3 상세 정보"]', { visible: true });
      expect(await lmgDetail!.evaluate((detail) => detail.textContent)).toContain("기관총 (LMG)");
      if (viewport.width < 1024) await button(page, "목록으로 돌아가기", catalog);
      await page.select(`${catalog} select`, "etc");
      await page.select(`${catalog} label:nth-child(2) select`, "석궁용 볼트");
      await input(page, "연발 석궁");
      const weapon = `${list} button`;
      await page.waitForFunction((selector) => (
        document.querySelectorAll(selector).length === 1 && document.querySelector(selector)?.textContent?.trim() === "연발 석궁"
      ), {}, weapon);
      await page.$eval(weapon, (element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.click(weapon);
      const detail = await page.waitForSelector('article[aria-label="연발 석궁 상세 정보"]', { visible: true });
      expect(await detail!.$eval("dl", (element) => element.textContent)).toContain("발 당 데미지71");
      const patchSpecs = await detail!.$eval('a[href="https://pubg.com/ko/news/11419"]', (element) => element.parentElement?.textContent);
      expect(patchSpecs).toContain("장전 7발 · 발사 속도 80 RPM · 초속 160 m/s");
      expect(patchSpecs).toContain("전술 개머리판만 장착 가능 · 중량형 및 탄창 장착 불가 · 조준경 최대 6배율");
      await checkLayout(page);
    } finally { await page.close(); }
  });

  it.each(viewports)("파츠별 명중률 보기 전환 및 파츠·조합별 표 $width×$height", async (viewport) => {
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${list} button`);
      await button(page, "파츠 조합", 'nav[aria-label="도감 분류"] button');
      const loadouts = 'section[aria-labelledby="weapon-loadout-title"]';
      await page.waitForSelector(`${loadouts} ol`);
      const views = '[aria-label="파츠 조합 보기"] button';
      expect(await page.$eval("#part-accuracy", el => el.hasAttribute("hidden"))).toBe(true);
      // 모바일과 데스크톱이 같은 보기 전환을 쓴다.
      expect(await page.$$eval(views, buttons => buttons.every(button => button.getBoundingClientRect().height >= 44))).toBe(true);
      await page.focus(`${views}:nth-child(2)`);
      await page.keyboard.press("Enter");
      await page.waitForSelector(`${views}:nth-child(2)[aria-pressed="true"]`);
      await page.waitForSelector('#part-accuracy table', { visible: true });
      expect(await page.$$eval("#part-accuracy tbody tr", (rows) => rows.map((row) =>
        Array.from(row.querySelectorAll("th,td"), (cell) => cell.textContent?.trim())))).toEqual([
        ["보정기", "13.0%", "+0.6%p", "2,600", "338", "22"],
        ["제동기", "12.0%", "−0.4%p", "1,300", "156", "11"],
        ["미장착", "10.0%", "−2.4%p", "1,200", "120", "9"],
        ["소염기", "표본 부족", "—비교 불가", "100", "30", "2"],
      ]);
      expect(await page.$$eval("#part-accuracy tbody span[style]", bars => bars.map(bar => (bar as HTMLElement).style.width)))
        .toEqual(["13%", "12%", "10%"]);
      await checkLayout(page);
      expect(await page.$eval("#part-accuracy thead th:nth-child(4)", cell =>
        cell.getBoundingClientRect().right <= cell.closest('[role="region"]')!.getBoundingClientRect().right)).toBe(true);
      await page.$eval(loadouts, (section) => section.scrollIntoView({ block: "start", behavior: "instant" }));
      await page.screenshot({ path: `tmp/weapons-browser-qa/part-accuracy-${viewport.width}.png` });
      await button(page, "조합별", '[aria-label="명중률 집계 단위"] button');
      await page.waitForSelector('#part-accuracy caption::-p-text(조합별 명중률)');
      expect(await page.$$eval("#part-accuracy tbody th", (cells) => cells.map((cell) => cell.textContent)))
        .toEqual(["보정기 + 수직 손잡이", "제동기 + 틸티드 그립", "총구 없음 + 손잡이 없음", "보정기 + 하프 그립"]);
      expect(await page.$eval("#part-accuracy tbody td", el => el.textContent)).toBe("14.0%");
      await checkLayout(page);
      await button(page, "랭커 조합", views);
      await page.waitForSelector(`${loadouts} ol li`, { visible: true });
      await button(page, "파츠별 명중률", views);
      await page.waitForSelector("#part-accuracy table", { visible: true });
      await page.select(`${loadouts} label:nth-child(2) select`, "AUG");
      await page.waitForSelector(`${loadouts} ::-p-text(AUG의 명중률 표본이 아직 없습니다.)`);
      await page.select(`${loadouts} [aria-label="패치 선택"]`, "44.1");
      await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.includes("집계된 파츠 조합이 아직 없습니다"), {}, loadouts);
      await checkLayout(page);
    } finally { await page.close(); }
  });

  it.each(viewports)("첫 1초 피해 보기 전환 및 파츠별 표 $width×$height", async (viewport) => {
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${list} button`);
      await button(page, "파츠 조합", 'nav[aria-label="도감 분류"] button');
      const loadouts = 'section[aria-labelledby="weapon-loadout-title"]';
      await page.waitForSelector(`${loadouts} ol`);
      expect(await page.$eval("#part-burst", el => el.hasAttribute("hidden"))).toBe(true);
      await button(page, "첫 1초 피해", '[aria-label="파츠 조합 보기"] button');
      await page.waitForSelector("#part-burst table", { visible: true });
      const rows = (caption: string) => page.$$eval(`#part-burst table`, (tables, text) => {
        const table = tables.find(item => item.querySelector("caption")?.textContent?.includes(text as string));
        return Array.from(table?.querySelectorAll("tbody tr") ?? [], row => Array.from(row.querySelectorAll("th,td"), cell => cell.textContent?.trim()));
      }, caption);
      expect(await rows("무기별")).toEqual([]);
      expect(await rows("파츠별")).toEqual([["보정기", "48.0", "36.0%", "400", "33"], ["제동기", "표본 부족", "—비교 불가", "150", "12"]]);
      await checkLayout(page);
      await page.$eval(loadouts, (section) => section.scrollIntoView({ block: "start", behavior: "instant" }));
      await page.screenshot({ path: `tmp/weapons-browser-qa/part-burst-${viewport.width}.png` });
      await button(page, "50m 미만", '[aria-label="교전 거리"] button');
      expect((await rows("파츠별"))[0]).toEqual(["보정기", "50.0", "40.0%", "320", "25"]);
      await checkLayout(page);
      await button(page, "조합별", '[aria-label="첫 1초 피해 집계 단위"] button');
      expect(await rows("조합별")).toEqual([["보정기 + 틸티드 그립", "50.0", "40.0%", "310", "24"]]);
      await page.screenshot({ path: `tmp/weapons-browser-qa/part-burst-combos-${viewport.width}.png` });
      await checkLayout(page);
      // 무기끼리 비교한 순위는 메타 탭으로 옮겼다.
      await button(page, "메타 탭", "#part-burst button");
      await page.waitForSelector("#weapon-meta-compare-title");
    } finally { await page.close(); }
  });

  it.each(viewports)("44.2 무기 메타 석궁류 필터와 개별 추세 $width×$height", async (viewport) => {
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${list} button`);
      await button(page, "메타", 'nav[aria-label="도감 분류"] button');
      await page.waitForFunction(() => document.querySelector('[aria-label="패치 선택"]')?.textContent?.includes("44.2"));
      const loadouts = 'section[aria-labelledby="weapon-loadout-title"]';
      expect(await page.$(loadouts)).toBeNull();
      await page.waitForSelector("#weapon-meta-compare-title");
      await button(page, "파츠 조합", 'nav[aria-label="도감 분류"] button');
      await page.waitForSelector(`${loadouts} ol`);
      expect(await page.$("#weapon-meta-compare-title")).toBeNull();
      expect(await page.$('[aria-label="경기 종류"]')).toBeNull();
      expect(await page.$eval(loadouts, section => section.textContent)).toContain("표본 10건");
      const combos = () => page.$$eval(`${loadouts} ol li`, items => items.map(item => item.textContent));
      expect(await combos()).toEqual([
        "1제동기 · 엄지 그립 · 전술 개머리판 · 도트·홀로그램70.0%",
        "2보정기 · 손잡이 없음 · 개머리판 없음 · 3배율 스코프30.0%",
      ]);
      await checkLayout(page);
      await page.$eval(loadouts, section => section.scrollIntoView({ block: "center", behavior: "instant" }));
      await (await page.$(loadouts))!.screenshot({ path: `tmp/weapons-browser-qa/ranker-loadouts-${viewport.width}.png` });
      await button(page, "나눠 보기", '[aria-label="탄창"] button');
      await button(page, "나눠 보기", '[aria-label="도트·홀로그램"] button');
      expect((await combos()).map(text => text?.slice(-5))).toEqual(["40.0%", "30.0%", "20.0%", "10.0%"]);
      await checkLayout(page);
      await (await page.$(loadouts))!.screenshot({ path: `tmp/weapons-browser-qa/ranker-loadouts-split-${viewport.width}.png` });
      expect(await page.$$eval(`${loadouts} label:nth-child(2) option`, options => options.map(option => option.textContent)))
        .toEqual(["M416", "AUG"]);
      await page.select(`${loadouts} label:nth-child(2) select`, "AUG");
      await page.waitForFunction(selector => document.querySelectorAll(`${selector} tbody .sr-only`).length === 5, {}, loadouts);
      // 전체 조합 자료가 없는 무기는 기존 상위 조합 표를 쓴다.
      expect(await page.$$eval(`${loadouts} thead th`, cells => cells.map(cell => cell.textContent)))
        .toEqual(["순위", "총구", "손잡이", "탄창", "개머리판", "조준기", "사용 비율"]);
      await checkLayout(page);
      await page.select(`${loadouts} [aria-label="패치 선택"]`, "44.1");
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("집계된 파츠 조합이 아직 없습니다"), {}, loadouts);
      await page.select(`${loadouts} [aria-label="패치 선택"]`, "44.2");
      await page.waitForSelector(`${loadouts} table`);
      await button(page, "메타", 'nav[aria-label="도감 분류"] button');
      await page.waitForSelector("#weapon-meta-compare-title");
      expect(await page.$(loadouts)).toBeNull();
      await button(page, "랭커 첫 1초 피해", "summary");
      await page.waitForSelector("table::-p-text(AUG)");
      expect(await page.$$eval("details table tbody tr", rows => rows.map(row => Array.from(row.querySelectorAll("th,td"), cell => cell.textContent?.trim()))))
        .toEqual([["AUG", "56.0", "40.0%", "700", "50"], ["M416", "48.0", "37.1%", "550", "45"]]);
      await checkLayout(page);
      await page.select("#weapon-meta-category", "CROSSBOW");
      expect(await page.$$eval("#weapon-meta-chart-weapon option", (options) => options.map((option) => option.textContent)))
        .toEqual(["분류 전체", "석궁", "연발 석궁"]);
      await page.waitForFunction(() => document.querySelector("#weapon-meta-trend-title")?.textContent === "일별 채용률 · 석궁류");
      await page.select("#weapon-meta-chart-weapon", "연발 석궁");
      await page.waitForFunction(() => document.querySelector("#weapon-meta-trend-title")?.textContent === "일별 채용률 · 연발 석궁");
      expect(await page.$eval(".weapon-meta-chart", (chart) => chart.textContent)).toContain("축 범위 0–10%");
      const rowNames = viewport.width < 1024 ? '[aria-label="무기별 모바일 비교"] h4' : "#weapon-meta-compare-title ~ div table tbody th";
      expect(await page.$$eval(rowNames, (cells) => cells.map((cell) => cell.firstChild?.textContent)))
        .toEqual(["석궁", "연발 석궁"]);
      const rows = viewport.width < 1024 ? '[aria-label="무기별 모바일 비교"] li' : "#weapon-meta-compare-title ~ div table tbody tr";
      const changes = await page.$$eval(rows, (items) => items.map((row) =>
        Array.from(row.querySelectorAll<HTMLElement>("[data-direction]"), (change) => [change.dataset.direction, change.lastChild?.textContent]),
      ));
      expect(changes[0]).toEqual(expect.arrayContaining([["down", "-1.0%p"], ["up", "+12 HP"]]));
      expect(changes[1]).toEqual([["up", "+3.3%p"]]);
      if (viewport.width < 1024) {
        const mobileRow = '[aria-label="무기별 모바일 비교"] li:nth-child(2)';
        expect(await page.$eval(mobileRow, (row) => row.scrollWidth <= row.clientWidth)).toBe(true);
        expect(await page.$eval(`${mobileRow} details`, (details) => (details as HTMLDetailsElement).open)).toBe(false);
        await page.click(`${mobileRow} summary`);
        expect(await page.$eval(`${mobileRow} details`, (details) => (details as HTMLDetailsElement).open)).toBe(true);
      }
      await checkLayout(page);
    } finally { await page.close(); }
  });

  it.each(viewports)("오류 재시도·미등록 빈 상태 $width×$height", async (viewport) => {
    failCatalog = true; emptyCatalog = false;
    const page = await open(viewport);
    try {
      await page.waitForSelector(`${catalog} [role="alert"]`);
      await checkLayout(page);
      failCatalog = false;
      await button(page, "다시 시도", catalog);
      await page.waitForSelector(`${list} button`);
      emptyCatalog = true;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.innerText.includes("아직 등록된 공식 정보가 없습니다."));
      await checkLayout(page);
    } finally { emptyCatalog = false; failCatalog = false; await page.close(); }
  });
});
