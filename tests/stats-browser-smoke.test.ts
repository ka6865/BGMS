import "@testing-library/jest-dom/vitest";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import puppeteer, { type Browser, type Page } from "puppeteer";
import {
  buildStatsApiRequest,
  createStatsQaClock,
  type StatsQaClock,
} from "./fixtures/stats/browserScenarios";
import {
  gotoStatsPage,
  startOwnedStatsDevServer,
  waitForStatsSelector,
  waitForStatsText,
  withStatsBrowserPage,
  type InstalledStatsDispatcher,
  type OwnedStatsDevServer,
} from "./helpers/statsBrowserHarness";

const describeBrowser = process.env.RUN_STATS_BROWSER_SMOKE === "true" ? describe : describe.skip;
const productionBrowserServer = process.env.STATS_SERVER_MODE === "production";

type Viewport = { width: number; height: number };
type RuntimeLog = { consoleErrors: string[]; pageErrors: string[]; requestFailures: string[] };

const FUNCTIONAL_VIEWPORTS: readonly Viewport[] = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const LAYOUT_VIEWPORTS: readonly Viewport[] = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
  { width: 1600, height: 900 },
];
const SCREENSHOT_VIEWPORTS: readonly Viewport[] = [
  { width: 375, height: 812 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];
const SEASON_ID = "division.bro.official.pc-2026-07";
const LONG_NICKNAME = `LongFixturePlayer-${"VeryLongNickname".repeat(12)}`;
type ControlState = "ready" | "detail-error" | "detail-expanded" | "squad";

function screenshotPath(name: string, viewport: Viewport): string {
  return join(process.cwd(), "tmp", "stats-browser-qa", `${name}-${viewport.width}x${viewport.height}.png`);
}

async function warmStatsRoutes(baseUrl: string): Promise<void> {
  for (const pathname of ["/stats", "/stats/steam/ExpiredPlayer"]) {
    const response = await fetch(`${baseUrl}${pathname}`);
    await response.arrayBuffer();
    if (!response.ok) throw new Error(`Could not warm ${pathname}: HTTP ${response.status}`);
  }
}

function playerSemanticKey(input: {
  nickname: string;
  platform: "steam" | "kakao";
  season?: string;
  refresh?: boolean;
}): string {
  const params = new URLSearchParams({ nickname: input.nickname, platform: input.platform });
  if (input.season) params.set("season", input.season);
  if (input.refresh) params.set("refresh", "true");
  return buildStatsApiRequest({
    recordId: 0,
    method: "GET",
    url: `/api/pubg/player?${params.toString()}`,
  }).semanticKey;
}

function summarySemanticKey(input: {
  matchIds: readonly string[];
  nickname: string;
  platform: "steam" | "kakao";
}): string {
  return buildStatsApiRequest({
    recordId: 0,
    method: "POST",
    url: "/api/pubg/matches-summary",
    body: input,
  }).semanticKey;
}

function detailSemanticKey(input: {
  matchId: string;
  nickname: string;
  platform: "steam" | "kakao";
}): string {
  const params = new URLSearchParams(input);
  return buildStatsApiRequest({
    recordId: 0,
    method: "GET",
    url: `/api/pubg/match?${params.toString()}`,
  }).semanticKey;
}

async function waitUntil(
  dispatcher: InstalledStatsDispatcher,
  predicate: () => boolean,
  label: string,
  timeoutMs = 30_000,
): Promise<void> {
  await dispatcher.withFatal(new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${label}`));
          return;
        }
        setTimeout(check, 25);
      } catch (error) {
        reject(error);
      }
    };
    check();
  }));
}

async function waitForWallClock(
  dispatcher: InstalledStatsDispatcher,
  durationMs: number,
): Promise<number> {
  const startedAt = Date.now();
  await dispatcher.withFatal(new Promise<void>((resolve) => {
    setTimeout(resolve, durationMs);
  }));
  return Date.now() - startedAt;
}

async function clickButtonText(page: Page, text: string): Promise<void> {
  await page.evaluate((expected) => {
    const buttons = [...document.querySelectorAll("button")]
      .filter((candidate) => candidate.textContent?.trim().includes(expected));
    const button = buttons.find((candidate) => candidate.textContent?.trim() === expected) ?? buttons[0];
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Button not found: ${expected}`);
    button.click();
  }, text);
}

async function clickLastButtonText(page: Page, text: string): Promise<void> {
  await page.evaluate((expected) => {
    const buttons = [...document.querySelectorAll("button")]
      .filter((candidate) => candidate.textContent?.trim().includes(expected));
    const button = buttons.at(-1);
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Button not found: ${expected}`);
    button.click();
  }, text);
}

async function isButtonDisabled(page: Page, text: string, last = false): Promise<boolean> {
  return page.evaluate(({ expected, useLast }) => {
    const buttons = [...document.querySelectorAll("button")]
      .filter((candidate) => candidate.textContent?.trim().includes(expected));
    const button = useLast ? buttons.at(-1) : buttons[0];
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Button not found: ${expected}`);
    return button.disabled;
  }, { expected: text, useLast: last });
}

async function waitForButtonEnabled(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  text: string,
  last = false,
  timeoutMs = 30_000,
): Promise<void> {
  await dispatcher.withFatal(page.waitForFunction(({ expected, useLast }) => {
    const buttons = [...document.querySelectorAll("button")]
      .filter((candidate) => candidate.textContent?.trim().includes(expected));
    const button = useLast ? buttons.at(-1) : buttons[0];
    return button instanceof HTMLButtonElement && !button.disabled;
  }, { timeout: timeoutMs }, { expected: text, useLast: last }));
}

// 고정 하단 내비게이션 아래에 걸친 버튼을 화면 중앙으로 옮긴 뒤 실제 포인터로 클릭한다.
async function clickVisibleButton(page: Page, selector: string): Promise<void> {
  await page.$eval(selector, element => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForFunction((target) => {
    const element = document.querySelector(target);
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return Boolean(hit && element.contains(hit));
  }, {}, selector);
  await page.click(selector);
}

async function clickRefresh(page: Page): Promise<void> {
  await clickVisibleButton(page, 'button[aria-label="전적 갱신"], button[aria-label="최신 전적"]');
}

async function waitForSearchCooldownReleased(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
): Promise<void> {
  await dispatcher.withFatal(page.waitForFunction(() => ![...document.querySelectorAll("button")]
    .some((button) => button.textContent?.trim() === "쿨타임")));
}

async function fillNickname(page: Page, dispatcher: InstalledStatsDispatcher, nickname: string): Promise<void> {
  // shortcut: SSR 입력과 React state를 비공개 props로 동기화 확인; 공개 hydration 신호가 생기면 교체.
  await dispatcher.withFatal(page.waitForFunction(() => {
    const input = document.querySelector<HTMLInputElement>('input[name="nickname"]');
    return input && Object.keys(input).some((key) =>
      key.startsWith("__reactProps$") && typeof Reflect.get(input, key)?.onChange === "function",
    );
  }));
  await page.$eval('input[name="nickname"]', (element) => {
    const input = element as HTMLInputElement;
    input.focus();
    input.select();
  });
  await page.keyboard.press("Backspace");
  await dispatcher.withFatal(page.waitForFunction(() => (
    document.querySelector<HTMLInputElement>('input[name="nickname"]')?.value === ""
  )));
  await page.keyboard.type(nickname);
  await dispatcher.withFatal(page.waitForFunction((expected) => {
    const input = document.querySelector<HTMLInputElement>('input[name="nickname"]');
    return input?.value === expected && Object.keys(input).some((key) =>
      key.startsWith("__reactProps$") && Reflect.get(input, key)?.value === expected,
    );
  }, {}, nickname));
}

async function goToLanding(page: Page, dispatcher: InstalledStatsDispatcher, baseUrl: string): Promise<void> {
  await gotoStatsPage({ dispatcher, page, url: `${baseUrl}/stats` });
  await waitForStatsSelector({ dispatcher, page, selector: 'select[name="platform"]' });
  await waitForStatsSelector({ dispatcher, page, selector: 'input[name="nickname"]' });
}

async function goToPlayer(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  baseUrl: string,
  platform: "steam" | "kakao",
  nickname: string,
  query = "",
): Promise<void> {
  await gotoStatsPage({
    dispatcher,
    page,
    url: `${baseUrl}/stats/${platform}/${encodeURIComponent(nickname)}${query}`,
  });
  await waitForStatsSelector({ dispatcher, page, selector: ".stats-page" });
}

async function searchStatsClientRoute(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  nickname: string,
  pathname: string,
): Promise<void> {
  await waitForSearchCooldownReleased(page, dispatcher);
  await fillNickname(page, dispatcher, nickname);
  await waitForButtonEnabled(page, dispatcher, "검색");
  await clickButtonText(page, "검색");
  await dispatcher.withFatal(page.waitForFunction(
    (expectedPathname) => location.pathname === expectedPathname,
    {},
    pathname,
  ));
  await waitForStatsSelector({ dispatcher, page, selector: ".stats-page" });
}

async function backStatsClientRoute(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  pathname: string,
): Promise<void> {
  const response = await dispatcher.withFatal(page.goBack({ waitUntil: "domcontentloaded" }));
  expect(response, "same-document App Router history back response").toBeNull();
  await dispatcher.withFatal(page.waitForFunction(
    (expectedPathname) => location.pathname === expectedPathname,
    {},
    pathname,
  ));
  await waitForStatsSelector({ dispatcher, page, selector: ".stats-page" });
}

async function waitForPlayerSuccess(
  dispatcher: InstalledStatsDispatcher,
  nickname: string,
  platform: "steam" | "kakao",
  options: { season?: string; refresh?: boolean; afterRecordId?: number } = {},
): Promise<void> {
  await dispatcher.waitForTerminal({
    selector: {
      pathname: "/api/pubg/player",
      method: "GET",
      semanticKey: playerSemanticKey({ nickname, platform, ...options }),
      state: "completed",
      successful: true,
      afterRecordId: options.afterRecordId,
    },
    count: 1,
  });
}

async function waitForPlayerTerminal(
  dispatcher: InstalledStatsDispatcher,
  nickname: string,
  platform: "steam" | "kakao",
  options: { season?: string; refresh?: boolean } = {},
): Promise<void> {
  await dispatcher.waitForTerminal({
    selector: {
      pathname: "/api/pubg/player",
      method: "GET",
      semanticKey: playerSemanticKey({ nickname, platform, ...options }),
      state: "completed",
    },
    count: 1,
  });
}

async function waitForSummarySuccess(
  dispatcher: InstalledStatsDispatcher,
  nickname: string,
  platform: "steam" | "kakao",
  matchIds: readonly string[] = ["match-fixture-1"],
  afterRecordId?: number,
): Promise<void> {
  await dispatcher.waitForTerminal({
    selector: {
      pathname: "/api/pubg/matches-summary",
      method: "POST",
      semanticKey: summarySemanticKey({ matchIds, nickname, platform }),
      state: "completed",
      successful: true,
      afterRecordId,
    },
    count: 1,
  });
}

async function waitForDetailSuccess(
  dispatcher: InstalledStatsDispatcher,
  nickname: string,
  platform: "steam" | "kakao",
  matchId = "match-fixture-1",
  afterRecordId?: number,
): Promise<void> {
  await dispatcher.waitForTerminal({
    selector: {
      pathname: "/api/pubg/match",
      method: "GET",
      semanticKey: detailSemanticKey({ matchId, nickname, platform }),
      state: "completed",
      successful: true,
      afterRecordId,
    },
    count: 1,
  });
}

function attachRuntimeLog(page: Page): RuntimeLog {
  const log: RuntimeLog = { consoleErrors: [], pageErrors: [], requestFailures: [] };
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) log.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => log.pageErrors.push(error instanceof Error ? error.message : String(error)));
  page.on("requestfailed", (request) => log.requestFailures.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "unknown"}`));
  return log;
}

async function assertNoOverlay(page: Page): Promise<void> {
  const overlay = await page.evaluate(() => Boolean(document.querySelector(
    "[data-nextjs-dialog], .next-error-h1, .nextjs-container-errors, [data-nextjs-toast]",
  )));
  expect(overlay, "Next error overlay").toBe(false);
}

function playerRecords(dispatcher: InstalledStatsDispatcher, nickname: string, platform: string) {
  return dispatcher.ledger.records.filter((record) =>
    record.pathname === "/api/pubg/player"
    && record.query.nickname === nickname
    && record.query.platform === platform,
  );
}

async function markStableStatsShell(page: Page): Promise<void> {
  await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>(".stats-page");
    if (!shell) throw new Error("Stats Shell marker target is missing");
    const marker = "stats-route-race-shell";
    shell.dataset.statsRouteRaceMarker = marker;
    const raceWindow = window as typeof window & {
      __statsRouteRaceWitness?: {
        shell: HTMLElement;
        document: Document;
        marker: string;
        navigationEntryCount: number;
      };
    };
    raceWindow.__statsRouteRaceWitness = {
      shell,
      document,
      marker,
      navigationEntryCount: performance.getEntriesByType("navigation").length,
    };
  });
}

async function assertStatsShellRemounted(page: Page) {
  const evidence = await page.evaluate(() => {
    const raceWindow = window as typeof window & {
      __statsRouteRaceWitness?: {
        shell: HTMLElement;
        document: Document;
        marker: string;
        navigationEntryCount: number;
      };
    };
    const witness = raceWindow.__statsRouteRaceWitness;
    const shell = document.querySelector<HTMLElement>(".stats-page");
    return {
      witnessPresent: Boolean(witness),
      sameDocument: witness?.document === document,
      sameShell: witness?.shell === shell,
      markerPreserved: shell?.dataset.statsRouteRaceMarker === witness?.marker,
      navigationEntryCount: performance.getEntriesByType("navigation").length,
      initialNavigationEntryCount: witness?.navigationEntryCount ?? null,
    };
  });
  expect(evidence).toMatchObject({
    witnessPresent: true,
    sameDocument: true,
    sameShell: false,
    markerPreserved: false,
    navigationEntryCount: 1,
    initialNavigationEntryCount: 1,
  });
  return evidence;
}

function latestRecordId(dispatcher: InstalledStatsDispatcher): number {
  return Math.max(0, ...dispatcher.ledger.records.map((record) => record.id));
}

async function assertRouteRaceSettledOnB(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  label: string,
  input: { raceAfterRecordId: number; returningBAfterRecordId: number },
): Promise<void> {
  const observedMs = await waitForWallClock(dispatcher, 800);
  expect(observedMs).toBeGreaterThanOrEqual(800);
  await waitUntil(
    dispatcher,
    () => {
      const records = playerRecords(dispatcher, "PlayerA", "steam")
        .filter((record) => record.id > input.raceAfterRecordId);
      return records.length > 0 && records.every((record) => record.terminal);
    },
    `${label} PlayerA terminal after delayed response window`,
  );
  const aRecords = playerRecords(dispatcher, "PlayerA", "steam")
    .filter((record) => record.id > input.raceAfterRecordId);
  const bRecords = playerRecords(dispatcher, "PlayerB", "steam")
    .filter((record) => record.id > input.returningBAfterRecordId);
  expect(aRecords.length).toBeGreaterThanOrEqual(1);
  // Next dev StrictMode의 effect setup/cleanup 한 쌍만 허용한다.
  expect(aRecords.length).toBeLessThanOrEqual(2);
  expect(aRecords.filter((record) => record.successful)).toHaveLength(0);
  for (const record of aRecords) {
    expect(record).toMatchObject({ state: "aborted", terminalSource: "fetch-signal" });
    expect(record.terminalSource).not.toBe("main-frame-navigation");
  }
  expect(bRecords.filter((record) => record.state === "completed" && record.successful)).toHaveLength(1);
  await waitForStatsSelector({ dispatcher, page, selector: 'h2[title="PlayerB"]' });
  expect(await page.$('h2[title="PlayerA"]')).toBeNull();
  expect(page.url()).toContain("/stats/steam/PlayerB");
  console.log(JSON.stringify({ kind: "stats-browser-route-race-terminal", label, observedMs, aRecords, bRecords }));
}

async function executeRouteRemountRace(input: {
  page: Page;
  dispatcher: InstalledStatsDispatcher;
  baseUrl: string;
  label: string;
}): Promise<void> {
  const { page, dispatcher, baseUrl, label } = input;
  await goToPlayer(page, dispatcher, baseUrl, "steam", "PlayerB");
  await waitForPlayerSuccess(dispatcher, "PlayerB", "steam");
  await waitForSummarySuccess(dispatcher, "PlayerB", "steam");
  await waitForStatsSelector({ dispatcher, page, selector: 'h2[title="PlayerB"]' });
  expect(playerRecords(dispatcher, "PlayerB", "steam").filter((record) => record.successful)).toHaveLength(1);
  await markStableStatsShell(page);
  const initialBLastRecordId = latestRecordId(dispatcher);
  const raceAfterRecordId = initialBLastRecordId;

  await searchStatsClientRoute(page, dispatcher, "PlayerA", "/stats/steam/PlayerA");
  await waitUntil(
    dispatcher,
    () => playerRecords(dispatcher, "PlayerA", "steam")
      .some((record) => record.id > raceAfterRecordId && record.state === "started"),
    `${label} PlayerA client-route request start`,
  );
  const atA = await assertStatsShellRemounted(page);
  const returningBAfterRecordId = latestRecordId(dispatcher);

  await backStatsClientRoute(page, dispatcher, "/stats/steam/PlayerB");
  await waitForPlayerSuccess(dispatcher, "PlayerB", "steam", { afterRecordId: returningBAfterRecordId });
  await waitForSummarySuccess(dispatcher, "PlayerB", "steam", ["match-fixture-1"], returningBAfterRecordId);
  const atB = await assertStatsShellRemounted(page);
  await assertRouteRaceSettledOnB(page, dispatcher, label, {
    raceAfterRecordId,
    returningBAfterRecordId,
  });
  console.log(JSON.stringify({
    kind: "stats-browser-route-remount-race",
    label,
    transition: "initial B ready -> actual search button router.push A -> Puppeteer page.goBack B",
    initialBLastRecordId,
    raceAfterRecordId,
    returningBAfterRecordId,
    atA,
    atB,
  }));
}

async function recordScenarioEvidence(
  label: string,
  viewport: Viewport,
  dispatcher: InstalledStatsDispatcher,
  log: RuntimeLog,
): Promise<void> {
  dispatcher.ledger.throwIfUnexpected();
  const records = dispatcher.ledger.records;
  const adExternal = records.filter((record) => record.category === "ad-external");
  if (productionBrowserServer) {
    expect(adExternal.length, `${label} production advertising initialization`).toBeGreaterThan(0);
    for (const record of adExternal) {
      expect(record, `${label} advertising network remains blocked`)
        .toMatchObject({ state: "aborted", successful: false, terminalSource: "external-block" });
    }
  } else {
    expect(adExternal, `${label} local advertising external requests`).toHaveLength(0);
  }
  console.log(JSON.stringify({
    kind: "stats-browser-scenario",
    label,
    viewport,
    records,
    consoleErrors: log.consoleErrors,
    pageErrors: log.pageErrors,
    external: {
      ad: adExternal.length,
      analytics: records.filter((record) => record.category === "analytics-external").length,
      other: records.filter((record) => record.category === "other").length,
    },
  }));
}

async function controlEvidence(page: Page, state: ControlState) {
  return page.evaluate((currentState) => {
    type Group = { name: string; elements: Element[] };
    const groups: Group[] = [];
    const add = (name: string, elements: Iterable<Element>) => {
      groups.push({ name, elements: [...elements] });
    };
    const query = (selector: string, root: ParentNode = document) => root.querySelectorAll(selector);
    const commonGroups = () => {
      add("search-platform", query('select[name="platform"]'));
      add("search-nickname", query('input[name="nickname"]'));
      add("search-submit", [...query("button")].filter((element) => /^(검색|쿨타임|검색중\.\.\.)$/.test(element.textContent?.trim() ?? "")));
      add("profile-refresh", query('button[aria-label="전적 갱신"], button[aria-label="최신 전적"]'));
      add("profile-favorite", query('header[aria-label="플레이어 프로필"] button[aria-label*="즐겨찾기"]'));
      add("profile-compare", query('button[aria-label="전적 비교"]'));
      add("profile-weapons", query('button[aria-label="무기 분석"]'));
      add("profile-season", query('select[aria-label="시즌 선택"]'));
      add("section-tab", query('[role="group"][aria-label="전적 분석 섹션"] button'));
      add("stats-mode", query('[role="group"][aria-label="현재 시즌 모드 필터"] button'));
      add("party-size", query('[role="group"][aria-label="현재 시즌 파티 필터"] button'));
      add("match-filter", query('[role="group"][aria-label="매치 유형 필터"] button'));
      add("match-expand", query('button[aria-label="매치 상세 펼치기"], button[aria-label="매치 상세 접기"]'));
      add("bottom-nav", query('nav[class*="fixed"][class*="bottom-0"] button, nav[class*="fixed"][class*="bottom-0"] a'));
    };

    commonGroups();
    if (currentState === "ready") {
      const deleteButtons = [...query('button[aria-label*="최근 검색 삭제"]')];
      add("recent-remove", deleteButtons);
      add("recent-quick", deleteButtons.flatMap((button) => {
        const row = button.parentElement;
        const candidate = row?.querySelector('button[aria-label$="로 검색"]');
        return candidate ? [candidate] : [];
      }));
      add("recent-favorite", deleteButtons.flatMap((button) => {
        const row = button.parentElement;
        const candidate = row?.querySelector('button[aria-label*="즐겨찾기"]');
        return candidate ? [candidate] : [];
      }));
    }
    if (currentState === "detail-error") {
      const alert = document.querySelector('[data-testid="expanded-match-details"] [role="alert"]');
      add("detail-retry", alert ? query("button", alert) : []);
    }
    if (currentState === "detail-expanded") {
      const detail = document.querySelector('[data-testid="expanded-match-details"]');
      add("detail-control", detail ? query("button", detail) : []);
      add("replay-control", query('button[aria-label="3D 전술 리플레이"], button[aria-label="2D 맵 리플레이"]'));
    }
    if (currentState === "squad") {
      const selector = document.querySelector('button[aria-label^="팀 선택 ·"]');
      const squadRoot = selector?.closest("div.space-y-6") ?? selector?.parentElement?.parentElement?.parentElement;
      add("squad-group", selector ? [selector] : []);
      add("squad-control", squadRoot ? query("button", squadRoot) : []);
    }

    const records = groups.flatMap((group) => group.elements.map((element, index) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
      const label = element.getAttribute("aria-label")
        ?? element.textContent?.replace(/\s+/g, " ").trim()
        ?? element.tagName.toLowerCase();
      return {
        name: `${group.name}:${index + 1}:${label}`,
        group: group.name,
        index,
        label,
        role: element.getAttribute("role") ?? element.tagName.toLowerCase(),
        visible,
        width: visible ? Math.round(rect.width * 100) / 100 : 0,
        height: visible ? Math.round(rect.height * 100) / 100 : 0,
        violates44: visible && (rect.width < 44 || rect.height < 44),
      };
    }));
    return {
      state: currentState,
      records,
      groups: groups.map((group) => ({
        name: group.name,
        matchedCount: group.elements.length,
        visibleCount: records.filter((record) => record.group === group.name && record.visible).length,
      })),
    };
  }, state);
}

function assertControlEvidence(input: {
  evidence: Awaited<ReturnType<typeof controlEvidence>>;
  requiredGroups: readonly string[];
  allowedLegacyViolationGroups: readonly string[];
  viewport: Viewport;
}): void {
  const { evidence, requiredGroups, allowedLegacyViolationGroups, viewport } = input;
  for (const groupName of requiredGroups) {
    const group = evidence.groups.find((candidate) => candidate.name === groupName);
    expect(group?.visibleCount, `${evidence.state} visible control group ${groupName}`).toBeGreaterThan(0);
  }
  const visibleRecords = evidence.records.filter((record) => record.visible);
  expect(new Set(visibleRecords.map((record) => record.name)).size).toBe(visibleRecords.length);
  const violations = visibleRecords.filter((record) => record.violates44);
  const primaryViolations = violations.filter((record) => !allowedLegacyViolationGroups.includes(record.group));
  expect(primaryViolations, `${evidence.state} primary 44px violations`).toEqual([]);
  console.log(JSON.stringify({
    kind: "stats-browser-controls",
    viewport,
    state: evidence.state,
    groups: evidence.groups,
    records: visibleRecords,
    classification: {
      primaryViolations,
      legacyViolations: violations.filter((record) => allowedLegacyViolationGroups.includes(record.group)),
      hiddenOrMissing: evidence.groups.filter((group) => group.visibleCount === 0),
    },
  }));
}

async function layoutEvidence(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>(".stats-page");
    const grid = document.querySelector<HTMLElement>(".stats-result-grid");
    const topSlot = document.querySelector<HTMLElement>('[data-ad-placement="stats-top"]');
    const nav = document.querySelector<HTMLElement>('nav[class*="fixed"][class*="bottom-0"]');
    const shellRect = shell?.getBoundingClientRect();
    const visible = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return !element.classList.contains("sr-only")
        && style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const internalOverflow = [...(shell?.querySelectorAll<HTMLElement>("*") ?? [])]
      .filter(visible)
      .flatMap((element) => {
        const rect = element.getBoundingClientRect();
        const overScroll = element.scrollWidth - element.clientWidth;
        const overRight = rect.right - (shellRect?.right ?? rect.right);
        return overScroll > 1 || overRight > 1
          ? [{
              tag: element.tagName,
              className: String(element.className),
              adRailSide: element.closest<HTMLElement>('[data-ad-rail="manual"]')?.dataset.adRailSide ?? null,
              left: rect.left,
              right: rect.right,
              overScroll,
              overRight,
            }]
          : [];
      })
      .slice(0, 20);
    const sequenceSpecs = [
      ["profile", '[aria-label="플레이어 프로필"]'],
      ["tabs", '[aria-label="전적 분석 섹션"]'],
      ["ai", '[role="region"][aria-label="AI 분석"]'],
      ["match", '[aria-label="최근 매치"]'],
      ["overview", ".stats-overview-rail"],
      ["top-ad", '[data-ad-placement="stats-top"]'],
    ] as const;
    const sequence = sequenceSpecs.flatMap(([name, selector]) => {
      const element = shell?.querySelector<HTMLElement>(selector);
      if (!element) return [];
      const rect = element.getBoundingClientRect();
      return [{
        name,
        top: Math.round(rect.top * 100) / 100,
        bottom: Math.round(rect.bottom * 100) / 100,
        inFirstViewport: rect.top < window.innerHeight && rect.bottom > 0,
      }];
    });
    // 수동 광고 레일은 콘텐츠 영역 바깥 여백에 두는 설계라 따로 모은다.
    const adRails = [...document.querySelectorAll<HTMLElement>('[data-ad-rail="manual"]')]
      .filter(visible)
      .map((rail) => {
        const rect = rail.getBoundingClientRect();
        return { side: rail.dataset.adRailSide ?? null, left: rect.left, right: rect.right };
      });
    const bottomPadding = shell ? Number.parseFloat(getComputedStyle(shell).paddingBottom) : 0;
    const navRect = nav?.getBoundingClientRect();
    const gridColumns = grid ? getComputedStyle(grid).gridTemplateColumns : "missing";
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollY: window.scrollY,
      globalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      internalOverflow,
      adRails,
      shellLeft: shellRect?.left ?? 0,
      shellRight: shellRect?.right ?? 0,
      shellWidth: shellRect?.width ?? 0,
      shellCapOk: (shellRect?.width ?? 0) <= 1200.5,
      gridColumns,
      gridColumnCount: gridColumns === "missing" ? 0 : gridColumns.trim().split(/\s+/).length,
      topReservation: topSlot?.getBoundingClientRect().height ?? 0,
      topProvider: topSlot?.getAttribute("data-ad-provider") ?? "missing",
      topState: topSlot?.getAttribute("data-ad-state") ?? "missing",
      topPlacement: topSlot?.getAttribute("data-ad-placement") ?? "missing",
      fluidReservations: [...(shell?.querySelectorAll<HTMLElement>(".stats-ad-slot--fluid-infeed") ?? [])]
        .filter(visible)
        .map((element) => Math.round(element.getBoundingClientRect().height)),
      adEvidence: [...(shell?.querySelectorAll<HTMLElement>("[data-ad-placement]") ?? [])]
        .map((element) => ({
          placement: element.getAttribute("data-ad-placement"),
          provider: element.getAttribute("data-ad-provider"),
          state: element.getAttribute("data-ad-state"),
          visibility: element.getAttribute("data-ad-visibility"),
          display: getComputedStyle(element).display,
          childOwnerKeys: [...element.querySelectorAll<HTMLElement>(":scope > [data-ad-owner-key]")]
            .map((child) => child.getAttribute("data-ad-owner-key")),
          providerCreativeCount: element.querySelectorAll("ins[data-ad-owner-key]").length,
        })),
      feedSequence: [...(shell?.querySelectorAll<HTMLElement>("[data-feed-sequence]") ?? [])]
        .map((element) => element.getAttribute("data-feed-sequence")),
      mobileBottomNavVisible: Boolean(nav && navRect && navRect.height > 0),
      bottomPadding,
      bottomNavHeight: navRect?.height ?? 0,
      bottomSafePaddingOk: !navRect || bottomPadding >= navRect.height,
      sequence,
      nicknameOverflow: [...(shell?.querySelectorAll<HTMLElement>("h2[title]") ?? [])].map((element) => ({
        title: element.getAttribute("title"),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        textOverflow: getComputedStyle(element).textOverflow,
        whiteSpace: getComputedStyle(element).whiteSpace,
        overflowX: getComputedStyle(element).overflowX,
      })),
    };
  });
}

function assertMountedCreativeEvidence(
  evidence: Awaited<ReturnType<typeof layoutEvidence>>,
  width: number,
): void {
  const expected = width < 768
    ? [
        ["stats-mobile-after-6", "adsense"],
        ["stats-top", "adsense"],
      ]
    : [
        ["stats-after-5", "adsense"],
        ["stats-after-15", "adsense"],
        ["stats-top", "adsense"],
      ];
  expect(evidence.adEvidence.map(({ placement, provider }) => [placement, provider]), "광고 목록 불일치").toEqual(expected);
  for (const creative of evidence.adEvidence) {
    expect(creative.state, `${creative.placement} mounted state`).toBe("mounted");
    expect(creative.display, `${creative.placement} active display`).not.toBe("none");
    expect(creative.childOwnerKeys, `${creative.placement} provider child`).toHaveLength(1);
    expect(creative.providerCreativeCount, `${creative.placement} duplicate provider creative`).toBeLessThanOrEqual(1);
    expect(creative.childOwnerKeys[0], `${creative.placement} owner key`).toContain(`${creative.placement}:`);
  }
  const topOwner = evidence.adEvidence.find((creative) => creative.placement === "stats-top")?.childOwnerKeys[0];
  expect(topOwner).toContain(width < 768 ? "320x100" : "728x90");
}

function assertNoUnexpectedViewportOverflow(
  evidence: Awaited<ReturnType<typeof layoutEvidence>>,
  width: number,
): void {
  // 광고 레일 안의 요소는 레일이 화면 안에 있고 콘텐츠와 겹치지 않으면 의도한 배치다.
  const isInsideAllowedRail = (item: { adRailSide: string | null; left: number; right: number }) =>
    item.adRailSide === "right"
      ? item.left >= evidence.shellRight - 0.5 && item.right <= width + 0.5
      : item.adRailSide === "left"
        ? item.left >= -0.5 && item.right <= evidence.shellLeft + 0.5
        : false;
  const unexpectedOverflow = evidence.internalOverflow.filter((item) => !isInsideAllowedRail(item));
  expect(unexpectedOverflow).toEqual([]);
  expect(evidence.globalOverflow).toBe(0);
  for (const rail of evidence.adRails) {
    expect(rail.left, `${rail.side} rail left`).toBeGreaterThanOrEqual(-0.5);
    expect(rail.right, `${rail.side} rail right`).toBeLessThanOrEqual(width + 0.5);
    if (rail.side === "right") expect(rail.left).toBeGreaterThanOrEqual(evidence.shellRight - 0.5);
    if (rail.side === "left") expect(rail.right).toBeLessThanOrEqual(evidence.shellLeft + 0.5);
  }
}

function assertLayoutContract(
  evidence: Awaited<ReturnType<typeof layoutEvidence>>,
  width: number,
): void {
  assertNoUnexpectedViewportOverflow(evidence, width);
  expect(evidence.shellCapOk).toBe(true);
  expect(evidence.gridColumnCount).toBe(width < 1024 ? 1 : 2);
  expect(evidence.sequence.map((item) => item.name)).toEqual([
    "profile", "tabs", "ai", "match", "overview", "top-ad",
  ]);
  const [profile, tabs, ai, match, overview, ad] = evidence.sequence;
  expect(profile.bottom).toBeLessThanOrEqual(tabs.top);
  expect(tabs.bottom).toBeLessThanOrEqual(ai.top);
  expect(ai.bottom).toBeLessThanOrEqual(match.top);
  if (width < 1024) {
    expect(match.bottom).toBeLessThanOrEqual(overview.top);
  } else {
    expect(Math.abs(match.top - overview.top)).toBeLessThanOrEqual(1);
  }
  expect(Math.max(match.bottom, overview.bottom)).toBeLessThanOrEqual(ad.top);
  expect(evidence.topReservation).toBe(width < 768 ? 100 : 90);
  expect(evidence.topState).toBe("mounted");
  expect(evidence.bottomSafePaddingOk).toBe(true);
  expect(evidence.fluidReservations.every((height) => height >= 130)).toBe(true);
  assertMountedCreativeEvidence(evidence, width);
}

async function setStatsViewportAndWait(
  page: Page,
  dispatcher: InstalledStatsDispatcher,
  viewport: Viewport,
): Promise<void> {
  await page.setViewport(viewport);
  const expectedPlacements = viewport.width < 768
    ? ["stats-mobile-after-6", "stats-top"]
    : ["stats-after-5", "stats-after-15", "stats-top"];
  await dispatcher.withFatal(page.waitForFunction((expected) => {
    const grid = document.querySelector<HTMLElement>(".stats-result-grid");
    const top = document.querySelector<HTMLElement>('[data-ad-placement="stats-top"]');
    const placements = [...document.querySelectorAll<HTMLElement>("[data-ad-placement]")]
      .map((element) => element.getAttribute("data-ad-placement"));
    const childrenReady = [...document.querySelectorAll<HTMLElement>("[data-ad-placement]")]
      .every((element) => element.querySelectorAll(":scope > [data-ad-owner-key]").length === 1);
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 0;
    return window.innerWidth === expected.width
      && top?.getBoundingClientRect().height === expected.topHeight
      && JSON.stringify(placements) === JSON.stringify(expected.placements)
      && columns === expected.columns
      && childrenReady;
  }, {}, {
    width: viewport.width,
    topHeight: viewport.width < 768 ? 100 : 90,
    placements: expectedPlacements,
    columns: viewport.width < 1024 ? 1 : 2,
  }));
}

describeBrowser("stats browser smoke", () => {
  let browser: Browser;
  let ownedServer: OwnedStatsDevServer | undefined;
  let baseUrl = "";
  let clock: StatsQaClock;

  beforeAll(async () => {
    mkdirSync(join(process.cwd(), "tmp", "stats-browser-qa"), { recursive: true });
    clock = createStatsQaClock();
    if (process.env.STATS_BASE_URL) {
      baseUrl = process.env.STATS_BASE_URL.replace(/\/$/, "");
    } else {
      ownedServer = await startOwnedStatsDevServer();
      baseUrl = ownedServer.baseUrl;
    }
    await warmStatsRoutes(baseUrl);
    browser = await puppeteer.launch({
      headless: true,
      pipe: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    console.log(JSON.stringify({ kind: "stats-browser-clock", nowIso: clock.nowIso, baseUrl, ownedPid: ownedServer?.pid ?? null }));
  }, 130_000);

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await ownedServer?.stop();
      vi.unstubAllEnvs();
    }
  }, 30_000);
  it("모바일 리플레이에서 킬 로그와 아군 기절 5건을 표시하고 마커에서 끌 수 있다", async () => {
    const replay = "/learn/replays/2026-09-22-squad.json";
    const { identity } = JSON.parse(readFileSync(join(process.cwd(), "public", replay), "utf8"));
    await withStatsBrowserPage({ browser, baseUrl, scenarioName: "ready", clock, viewport: { width: 375, height: 667 },
      run: async ({ page }) => {
        await page.setViewport({ width: 375, height: 667, hasTouch: true, isMobile: true });
        await page.evaluateOnNewDocument((data, downloadUrl) => {
          localStorage.setItem("bgms.replay.helpSeen", "1");
          const original = window.fetch;
          window.fetch = (url, init) => String(url).includes("/api/pubg/telemetry?")
            ? Promise.resolve(Response.json({ identity: data, downloadUrl }))
            : original(url, init);
        }, identity, replay);
        const query = new URLSearchParams({ playback: identity.matchId, nickname: "You1shuo1-_-", platform: "steam", mode: "full", t: "782" });
        // 공개 스쿼드의 실제 지도는 에란겔이다. 잘못된 주소를 고쳐도 같은 시각으로 간다.
        await page.goto(baseUrl + "/maps/miramar?" + query, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("[data-event-ms]", { visible: true });
        expect(new URL(page.url()).pathname).toBe("/maps/erangel");
        await page.waitForFunction(() =>
          document.querySelector<HTMLSelectElement>('[aria-label="따라갈 선수"]')?.value.toLowerCase() === "you1shuo1-_-");
        const mapLeft = await page.$eval("[data-replay-panel]", el => el.getBoundingClientRect().left);
        await page.tap('[aria-label="팀 목록 열기"]');
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "팀 목록 닫기");
        await page.keyboard.press("ArrowRight");
        // 패널 끝에 버튼을 추가해 첫 항목과 마지막 항목 사이의 초점 순환을 확인한다.
        await page.$eval('[role="dialog"][aria-label="팀 목록"]', panel => {
          const last = document.createElement("button");
          last.textContent = "마지막";
          last.id = "test-last-control";
          panel.append(last);
          last.style.position = "absolute";
          last.style.bottom = "0";
        });
        await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        await page.keyboard.up("Shift");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("test-last-control");
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("팀 목록 닫기");
        await page.$eval("#test-last-control", button => button.remove());
        expect(await page.$eval("[data-replay-time]", el => (el as HTMLInputElement).value)).toBe("782000");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "팀 목록 열기"
          && document.activeElement.getAttribute("aria-expanded") === "false");
        expect(await page.$eval("[data-replay-panel]", el => el.getBoundingClientRect().left)).toBeCloseTo(mapLeft);
        await page.waitForFunction(() => Array.from(document.querySelectorAll("span")).some(el => {
          if (el.textContent !== "tinney_dad") return false;
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.width > 0 && hit?.contains(el) && !!hit.closest("[data-replay-feed]");
        }));
        await page.click('[aria-label="리플레이 설정"]');
        await page.waitForSelector("[data-replay-feed]", { hidden: true });
        expect(await page.$$eval("[data-analysis] button[aria-expanded]", buttons =>
          buttons.some(button => button.textContent?.includes("팀 교전 기록")))).toBe(true);
        expect(await page.$eval('[aria-label="재생 종료"]', button => {
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.right - 5, r.bottom - 5));
        })).toBe(true);
        for (const label of ["처치", "기절"]) {
          await page.evaluate(text => {
            const filter = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"))
              .find(button => button.textContent?.trim() === text);
            if (!filter) throw new Error(text);
            filter.click();
          }, label);
        }
        await page.waitForFunction(() => document.querySelectorAll("[data-combat][data-event-ms]").length === 5);
        const marker = await page.$eval("[data-event-ms]", el => el.getBoundingClientRect().toJSON());
        await page.mouse.move(marker.x + 1, marker.y + 5);
        await page.mouse.down();
        await page.mouse.move(280, marker.y + 5, { steps: 5 });
        await page.mouse.up();
        await page.waitForFunction(() => {
          const input = document.querySelector<HTMLInputElement>("[data-replay-time]")!;
          const rect = input.getBoundingClientRect();
          const cursor = rect.left + rect.width * input.valueAsNumber / Number(input.max);
          return Math.abs(cursor - 280) < 2;
        }, { timeout: 5000 });

        for (const mode of ["2D", "3D"]) {
          if (mode === "3D") {
            query.delete("playback");
            query.set("matchId", identity.matchId);
            await page.goto(baseUrl + "/replay/3d?" + query, { waitUntil: "domcontentloaded" });
            await page.waitForSelector("[data-event-ms]", { visible: true });
          }
          const start = await page.$eval("[data-event-ms]", el => {
            const track = el.parentElement!;
            track.addEventListener("pointercancel", () => { track.dataset.cancelled = "true"; }, { once: true });
            const rect = el.getBoundingClientRect();
            return { x: rect.left + 1, y: rect.top + 4 };
          });
          await page.touchscreen.touchStart(start.x, start.y);
          await page.touchscreen.touchMove(180, start.y);
          await page.touchscreen.touchMove(275, start.y);
          await page.touchscreen.touchEnd();
          expect(await page.$('[data-cancelled="true"]'), mode).toBeNull();
          await page.waitForFunction(() => {
            const track = document.querySelector("[data-event-ms]")!.parentElement!.getBoundingClientRect();
            const input = document.querySelector<HTMLInputElement>("[data-replay-time]")!;
            return Math.abs(track.left + track.width * input.valueAsNumber / Number(input.max) - 275) < 2;
          }, { timeout: 5000 });
          if (mode === "2D") await page.click('[aria-label="리플레이 설정"]');
          await page.click('[data-replay-panel] button[aria-expanded]');
          const first = await page.$eval("[data-event-ms]", marker => Number(marker.getAttribute("data-event-ms")));
          await page.select('[aria-label="사건 목록"]', "0");
          await page.waitForFunction(expected =>
            document.querySelector<HTMLInputElement>("[data-replay-time]")?.valueAsNumber === expected, {}, first);
          await page.click('[data-sidebar-close]');
          await page.click('[title="조작부 숨기기"]');
          await page.waitForSelector("[data-replay-panel]", { hidden: true });
          await page.click('[aria-label="조작부 표시"]');
        }
        await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
          configurable: true, value: { writeText: async (url: string) => { document.body.dataset.copiedUrl = url; } },
        }));
        await page.tap('[aria-label="3D 장면 링크 복사"]');
        await page.waitForFunction(() => document.body.dataset.copiedUrl?.includes("/replay/3d?"));
        await page.tap('button[title="패널 열기"]');
        await page.waitForSelector("[data-sidebar-close]", { visible: true });
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("title") === "패널 열기");
      },
    });
  }, 90_000);


  it.each([{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }])(
    "filters arcade history and opens basic demolition records at $width x $height", async viewport => {
      await withStatsBrowserPage({ browser, baseUrl, scenarioName: "arcade-filter", clock, viewport,
        run: async ({ page, dispatcher }) => {
          const filterButtons = '[aria-label="매치 유형 필터"] button';
          const selectFilter = (label: string) => page.$$eval(filterButtons, (buttons, value) => {
            const button = buttons.find(element => element.textContent?.trim() === value);
            if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing match filter: ${value}`);
            button.click();
          }, label);
          await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
          await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-normal"]' });
          await selectFilter("아케이드");
          await waitForStatsText({ dispatcher, page, text: "저장된 전적 3경기" });
          const cards = () => page.$$eval("[data-compact-match-id]", rows => rows.map(row => row.getAttribute("data-compact-match-id")));
          expect(await cards()).toEqual(["match-demolition", "match-intense", "match-team-deathmatch"]);
          const demolition = '[data-compact-match-id="match-demolition"]';
          const demolitionText = await page.$eval(demolition, row => row.textContent);
          expect(demolitionText).toContain("폭파모드");
          expect(demolitionText).toContain("5대5 1인칭");
          expect(demolitionText).not.toContain("티어 미산정");
          await page.click(`${demolition} button[aria-label="매치 상세 펼치기"]`);
          await waitForStatsText({ dispatcher, page, text: "이 아케이드 모드는 기본 전적만 제공됩니다." });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          const fits = await page.$$eval(filterButtons, buttons => buttons.every(button => {
            const bounds = button.getBoundingClientRect();
            const group = button.parentElement!.getBoundingClientRect();
            return bounds.left >= group.left && bounds.right <= group.right && bounds.height >= 44;
          }));
          expect(fits).toBe(true);
          await page.screenshot({ path: screenshotPath("arcade-filter", viewport), fullPage: true });
          await selectFilter("TDM");
          await waitForStatsText({ dispatcher, page, text: "저장된 전적 1경기" });
          expect(await cards()).toEqual(["match-team-deathmatch"]);
          await selectFilter("일반전");
          await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-normal"]' });
          expect(await cards()).toEqual(["match-normal"]);
          expect(dispatcher.ledger.count({ pathname: "/api/pubg/match" })).toBe(0);
          dispatcher.ledger.assertNoUnexpected();
        },
      });
    }, 60_000,
  );

  it.each([{width:375,height:667},{width:390,height:844},{width:430,height:932},{width:1440,height:900}])('missing stats remain distinct from zero at $width x $height', async (viewport) => {
    await withStatsBrowserPage({ browser, baseUrl, scenarioName: 'missing-stats', clock, viewport,
      run: async ({ page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, 'steam', 'FixturePlayer');
        await waitForSummarySuccess(dispatcher, 'FixturePlayer', 'steam');
        await page.click('[data-compact-match-id="match-fixture-1"] button[aria-label="매치 상세 펼치기"]');
        await waitForDetailSuccess(dispatcher, 'FixturePlayer', 'steam');
        await clickButtonText(page, '팀원 · 경기 전체');
        const detail = await page.$eval('[data-testid="expanded-match-details"]', (root) => {
          const labels = ['헤드샷', '어시스트', '기절', '생존시간', '킬', '기절', '피해량'];
          return Array.from(root.querySelectorAll('span')).filter(node => labels.includes(node.textContent || '')).map(label => {
            const cell = label.parentElement!;
            const value = cell.lastElementChild!;
            const box = cell.getBoundingClientRect();
            const text = value.getBoundingClientRect();
            return { label: label.textContent, value: value.textContent,
              fits: text.left >= box.left - 1 && text.right <= box.right + 1 && text.bottom <= box.bottom + 1 };
          });
        });
        expect(detail.slice(0, 4).map(cell => cell.value)).toEqual(['—', '0', '—', '—']);
        expect(detail.slice(4, 8).map(cell => cell.value)).toEqual(Array(4).fill('—'));
        expect(detail.slice(8).map(cell => cell.value)).toEqual(Array(4).fill('0'));
        expect(detail.every(cell => cell.fits)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: screenshotPath('missing-stats-detail', viewport), fullPage: true });
        await page.click('[data-compact-match-id="match-fixture-1"] button[aria-haspopup="dialog"]');
        await waitForStatsSelector({ dispatcher, page, selector: 'section[aria-label="매치 성과 및 티어 근거"]' });
        if (viewport.width < 768) await clickButtonText(page, '상세 근거 보기');
        const evidence = await page.$eval('[data-testid="match-tier-tooltip"]', root => {
          const labels = ['고립 페널티', '조기 탈락 보정', '5분 미만 0점 룰'];
          return Array.from(root.querySelectorAll('span')).filter(node => labels.includes(node.textContent || '')).map(node => node.parentElement!.textContent);
        });
        expect(evidence).toHaveLength(3);
        expect(evidence.every(text => text?.includes('기록 없음') && !text.includes('0분 생존'))).toBe(true);
        await page.$eval('[data-testid="match-tier-tooltip"]', root => { root.scrollTop = root.scrollHeight; });
        await page.screenshot({ path: screenshotPath('missing-stats-evidence', viewport), fullPage: true });
        dispatcher.ledger.assertNoUnexpected();
        dispatcher.ledger.assertNoUnauthenticatedAi();
      },
    });
  }, 60_000);

  it.each([{width:375,height:667},{width:390,height:844},{width:430,height:932},{width:1440,height:900}])('match verdict with collapsed flow at $width x $height', async (viewport) => {
    await withStatsBrowserPage({ browser, baseUrl, scenarioName: 'ready', clock, viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, 'steam', 'FixturePlayer');
        await waitForSummarySuccess(dispatcher, 'FixturePlayer', 'steam');
        await page.click('[data-compact-match-id="match-fixture-1"] button[aria-label="매치 상세 펼치기"]');
        await waitForDetailSuccess(dispatcher, 'FixturePlayer', 'steam');
        await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="match-verdict"]' });
        const verdict = await page.$eval('[data-testid="match-verdict"]', (root) => {
          const box = root.getBoundingClientRect();
          const overflow = Array.from(root.querySelectorAll('*')).filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && (rect.left < box.left - 1 || rect.right > box.right + 1);
          }).length;
          const flow = Array.from(document.querySelectorAll('button[aria-expanded]')).find((node) => node.textContent?.startsWith('경기 흐름'));
          return { text: root.textContent, overflow, flowExpanded: flow?.getAttribute('aria-expanded'),
            hasMap: Boolean(document.querySelector('[data-testid="match-tactical-map"]')),
            hasReplay: Boolean(document.querySelector('button[aria-label="교전1 리플레이에서 보기"]')) };
        });
        expect(verdict.text).toContain('사망 23:25');
        expect(verdict.text).toContain('S 티어 · 82 / 100점');
        expect(verdict.text).toContain('좋았던 점전투 34 / 40점');
        expect(verdict.overflow).toBe(0);
        expect(verdict.flowExpanded).toBe('false');
        expect(verdict.hasMap).toBe(false);
        expect(verdict.hasReplay).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.$eval('[data-testid="match-verdict"]', (root) => root.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: screenshotPath('match-verdict', viewport) });
        await recordScenarioEvidence('match-verdict', viewport, dispatcher, log);
        dispatcher.ledger.assertNoUnexpected();
        dispatcher.ledger.assertNoUnauthenticatedAi();
      },
    });
  }, 60_000);

  it.each([{width:375,height:667},{width:390,height:844},{width:430,height:932},{width:1440,height:900}])('phase1 glossary definitions at $width x $height', async (viewport) => {
    await withStatsBrowserPage({browser,baseUrl,scenarioName:'ready',clock,viewport,
      run:async ({page,dispatcher})=>{
        const log=attachRuntimeLog(page);
        await goToPlayer(page,dispatcher,baseUrl,'steam','FixturePlayer');
        await waitForSummarySuccess(dispatcher,'FixturePlayer','steam');
        await page.evaluate(()=>{
          // 가이드는 AI 분석 영역 안에 있으므로 비로그인으로 접힌 영역을 먼저 펼친다
          const details=document.querySelector<HTMLDetailsElement>('[aria-label="AI 분석"] details');
          if(details&&!details.open) details.querySelector('summary')?.click();
          const button=[...document.querySelectorAll('button')].find(node=>node.textContent?.includes('BGMS AI 전술 분석 가이드'));
          if(!button) throw new Error('Glossary button missing');
          button.click();
        });
        await dispatcher.withFatal(page.waitForFunction(()=>document.body.innerText.includes('반사신경을 직접 측정한 값은 아닙니다.')));
        const text=await page.evaluate(()=>document.body.innerText);
        expect(text).toContain('반격 소요 시간');
        expect(text).toContain('선제 타격 성공률');
        expect(text).toContain('전체 교전에서 먼저 발사한 비율은 아닙니다.');
        expect(text).not.toContain('순수 피지컬');
        expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
        expect(log.pageErrors).toEqual([]);
        await page.screenshot({path:screenshotPath('phase1-glossary',viewport),fullPage:true});
        await recordScenarioEvidence('phase1-glossary',viewport,dispatcher,log);
      }});
  },90_000);

  it.each([
    { width: 375, height: 667 }, { width: 390, height: 844 },
    { width: 430, height: 932 }, { width: 1440, height: 900 },
  ])("teammate names survive both response orders at $width x $height", async (viewport) => {
    for (const scenarioName of ["teammates-history-first", "teammates-summary-first"] as const) {
      await withStatsBrowserPage({
        browser, baseUrl, scenarioName, clock, viewport,
        run: async ({ page, dispatcher }) => {
          const log = attachRuntimeLog(page);
          await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
          await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
          await dispatcher.waitForTerminal({ selector: { pathname: "/api/pubg/player/matches", successful: true }, count: 1 });
          // 두 응답이 모두 React 상태에 반영된 뒤 표시 여부를 확인한다.
          await dispatcher.withFatal(page.waitForFunction(() => !document.querySelector('[aria-label="최근 매치"] [role="status"]')));
          const selector = viewport.width < 768 ? '[data-testid="match-row-teammates-inline"]' : '[data-testid="match-row-teammates"]';
          await dispatcher.withFatal(page.waitForSelector(selector, { visible: true }));
          expect(await page.$eval(selector, node => node.textContent)).toContain("TeammateA");
          expect(await page.$eval(selector, node => node.textContent)).toContain("TeammateB");
          expect(await page.$eval(selector, node => node.textContent)).toContain("TeammateC");
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(dispatcher.ledger.count({ pathname: "/api/pubg/match" })).toBe(0);
          expect(log.pageErrors).toEqual([]);
          await page.$eval('[data-compact-match-id="match-fixture-1"]', node => node.scrollIntoView({ block: "center", behavior: "instant" }));
          await page.screenshot({ path: screenshotPath(scenarioName, viewport) });
          await recordScenarioEvidence(scenarioName, viewport, dispatcher, log);
        },
      });
    }
  }, 90_000);

  it.each(LAYOUT_VIEWPORTS)("landing metadata and search guidance at $width x $height", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToLanding(page, dispatcher, baseUrl);
        expect(await page.title()).toBe("배그 전적 검색 – 스팀·카카오 | BGMS");
        expect(await page.$eval(".stats-page h1", (heading) => heading.textContent?.trim())).toBe("배그 전적 검색");
        const guidance = await page.$eval(".stats-page h1 + p", (element) => {
          const bounds = element.getBoundingClientRect();
          return {
            text: element.textContent?.trim(),
            visible: bounds.width > 0 && bounds.height > 0,
            fits: bounds.left >= 0 && bounds.right <= innerWidth && element.scrollWidth <= element.clientWidth,
            bottom: bounds.bottom,
          };
        });
        expect(guidance.text).toBe("스팀 또는 카카오를 선택하고 배그 닉네임을 입력하세요.");
        expect(guidance.visible && guidance.fits).toBe(true);
        const platformTop = await page.$eval('select[name="platform"]', (element) => element.getBoundingClientRect().top);
        expect(platformTop).toBeGreaterThanOrEqual(guidance.bottom);
        await page.screenshot({ path: screenshotPath("landing-search", viewport), fullPage: true });
        const bodyText = await page.$eval("body", (body) => body.innerText.trim());
        expect(bodyText.length).toBeGreaterThan(30);
        await assertNoOverlay(page);
        expect(log.pageErrors).toEqual([]);
        expect(log.consoleErrors.filter((message) => /hydration|text content|mismatch/i.test(message))).toEqual([]);
        expect(await page.$('select[name="platform"]')).not.toBeNull();
        expect(await page.$('input[name="nickname"]')).not.toBeNull();
        expect(await page.$('button:not([disabled])')).not.toBeNull();
        dispatcher.ledger.throwIfUnexpected();
        console.log(JSON.stringify({ kind: "stats-browser-dev-check", bodyLength: bodyText.length, log }));
      },
    });
  }, 60_000);

  it.each([
    {width: 375, height: 667}, {width: 390, height: 844},
    {width: 430, height: 932}, {width: 1440, height: 900},
  ])("sync failure notice wraps within the viewport at $width x $height", async (viewport) => {
    await withStatsBrowserPage({
      browser, baseUrl, scenarioName: "sync-failure", clock, viewport,
      run: async ({page, dispatcher}) => {
        const log = attachRuntimeLog(page);
        await gotoStatsPage({page, dispatcher, url: baseUrl + "/stats/steam/FixturePlayer"});
        try {
          await waitForStatsText({page, dispatcher, text: "불러온 전적을 저장하지 못했습니다"});
        } catch (error) {
          console.log(JSON.stringify({kind: "sync-notice-failure", viewport, log,
            text: await page.$eval("body", body => body.innerText.slice(0, 2000)),
            records: dispatcher.ledger.records}));
          throw error;
        }
        await waitForStatsText({page, dispatcher, text: "일부 경기가 빠질 수"});
        const evidence = await page.evaluate(() => {
          const notice = [...document.querySelectorAll<HTMLElement>('[role="status"]')]
            .find(element => element.textContent?.includes("불러온 전적을 저장하지 못했습니다"));
          if (!notice) throw new Error("Missing sync failure notice");
          const bounds = notice.getBoundingClientRect();
          return {left: bounds.left, right: bounds.right, width: innerWidth,
            scrollWidth: notice.scrollWidth, clientWidth: notice.clientWidth, text: notice.innerText};
        });
        expect(evidence.left).toBeGreaterThanOrEqual(0);
        expect(evidence.right).toBeLessThanOrEqual(evidence.width);
        expect(evidence.scrollWidth).toBeLessThanOrEqual(evidence.clientWidth + 1);
        expect(log.pageErrors).toEqual([]);
        dispatcher.ledger.assertNoUnexpected();
        console.log(JSON.stringify({kind: "sync-notice-layout", viewport, evidence}));
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("functional ready/double-submit/control flow at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await waitForStatsSelector({ dispatcher, page, selector: 'h2[title="FixturePlayer"]' });
        await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-fixture-1"]' });
        expect(await page.$eval('h2[title="FixturePlayer"]', (node) => node.textContent)).toBe("FixturePlayer");
        expect(await page.$eval('[data-ad-placement="stats-top"]', (node) => node.getAttribute("data-ad-state"))).toBe("mounted");
        const before = playerRecords(dispatcher, "FixturePlayer", "steam").filter((record) => record.successful).length;
        await fillNickname(page, dispatcher, "FixturePlayer");
        await page.evaluate(() => {
          const search = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "검색");
          search?.click();
          search?.click();
        });
        expect(playerRecords(dispatcher, "FixturePlayer", "steam").filter((record) => record.successful)).toHaveLength(before);
        await page.focus('input[name="nickname"]');
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label*="최근 검색 삭제"]' });
        if (viewport.width < 768) {
          await dispatcher.withFatal(page.waitForFunction(() => {
            const buttons = document.querySelectorAll<HTMLElement>('nav[class*="fixed"][class*="bottom-0"] button');
            return [...buttons].some((button) => {
              const rect = button.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            });
          }));
        }
        const controls = await controlEvidence(page, "ready");
        assertControlEvidence({
          evidence: controls,
          requiredGroups: [
            "search-platform",
            "search-nickname",
            "search-submit",
            "recent-quick",
            "recent-favorite",
            "recent-remove",
            "profile-refresh",
            "profile-favorite",
            "profile-compare",
            "profile-weapons",
            "profile-season",
            "section-tab",
            "stats-mode",
            "party-size",
            "match-filter",
            "match-expand",
            ...(viewport.width < 768 ? ["bottom-nav"] : []),
          ],
          allowedLegacyViolationGroups: ["match-filter", "bottom-nav"],
          viewport,
        });
        if (viewport.width >= 768) {
          expect(controls.groups.find((group) => group.name === "bottom-nav")?.visibleCount).toBe(0);
        }
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/ai-summary" })).toBe(0);
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/ai-analyze" })).toBe(0);
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/ai-squad" })).toBe(0);
        console.log(JSON.stringify({ kind: "stats-browser-ai-request-guard", viewport }));
        await recordScenarioEvidence("ready", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("Steam/Kakao identity and dynamic route at %sx%s", async (viewport) => {
    for (const identity of [
      { platform: "steam" as const, nickname: "FixturePlayer", label: "Steam" },
      { platform: "kakao" as const, nickname: "KakaoPlayer", label: "Kakao" },
    ]) {
      await withStatsBrowserPage({
        browser,
        baseUrl,
        scenarioName: "ready",
        clock,
        viewport,
        run: async ({ page, dispatcher }) => {
          const log = attachRuntimeLog(page);
          await goToPlayer(page, dispatcher, baseUrl, identity.platform, identity.nickname);
          await waitForPlayerSuccess(dispatcher, identity.nickname, identity.platform);
          await waitForSummarySuccess(dispatcher, identity.nickname, identity.platform);
          await waitForStatsSelector({ dispatcher, page, selector: `h2[title="${identity.nickname}"]` });
        expect(await page.$eval(".stats-page", (node, expectedLabel) => node.textContent?.includes(expectedLabel), identity.label)).toBe(true);
          await recordScenarioEvidence(`identity-${identity.platform}`, viewport, dispatcher, log);
        },
      });
    }
  }, 120_000);

  it.each(FUNCTIONAL_VIEWPORTS)("empty submit sends zero player requests at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        await goToLanding(page, dispatcher, baseUrl);
        expect(await page.evaluate(() => {
          const button = [...document.querySelectorAll("button")]
            .find((candidate) => candidate.textContent?.trim() === "검색");
          return button instanceof HTMLButtonElement && button.disabled;
        })).toBe(true);
        await page.evaluate(() => {
          const button = [...document.querySelectorAll("button")]
            .find((candidate) => candidate.textContent?.trim() === "검색");
          (button as HTMLButtonElement | undefined)?.click();
        });
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/player" })).toBe(0);
        await recordScenarioEvidence("empty-submit", viewport, dispatcher, { consoleErrors: [], pageErrors: [], requestFailures: [] });
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("404 suggestion A→B uses returned Kakao identity at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "not-found-then-ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToLanding(page, dispatcher, baseUrl);
        await fillNickname(page, dispatcher, "MissingPlayer");
        await waitForButtonEnabled(page, dispatcher, "검색");
        await clickButtonText(page, "검색");
        await waitForPlayerTerminal(dispatcher, "MissingPlayer", "steam");
        await waitForStatsText({ dispatcher, page, text: "플레이어를 찾을 수 없습니다" });
        expect(playerRecords(dispatcher, "MissingPlayer", "steam").some((record) => record.status === 404)).toBe(true);
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label="KakaoPlayer 카카오로 검색"]' });
        await page.click('button[aria-label="KakaoPlayer 카카오로 검색"]');
        await waitForPlayerSuccess(dispatcher, "KakaoPlayer", "kakao");
        await waitForSummarySuccess(dispatcher, "KakaoPlayer", "kakao");
        await waitForStatsSelector({ dispatcher, page, selector: 'h2[title="KakaoPlayer"]' });
        await recordScenarioEvidence("not-found-then-ready", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("429 Retry-After blocks success until deadline at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "rate-limit",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        const observationStartedAt = Date.now();
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerTerminal(dispatcher, "FixturePlayer", "steam");
        await waitForStatsText({ dispatcher, page, text: "전적을 불러오지 못했습니다" });
        const rateLimit = playerRecords(dispatcher, "FixturePlayer", "steam").find((record) => record.status === 429);
        expect(rateLimit?.status).toBe(429);
        expect(rateLimit?.successful).toBe(false);
        expect(dispatcher.ledger.records.filter((record) => record.pathname === "/api/pubg/player" && record.successful)).toHaveLength(0);
        expect(await isButtonDisabled(page, "다시 시도", true)).toBe(true);
        const remainingObservationMs = Math.max(0, 900 - (Date.now() - observationStartedAt));
        await waitForWallClock(dispatcher, remainingObservationMs);
        const observedMs = Date.now() - observationStartedAt;
        expect(observedMs).toBeGreaterThanOrEqual(900);
        expect(dispatcher.ledger.records.filter((record) => record.pathname === "/api/pubg/player" && record.successful)).toHaveLength(0);
        expect(await isButtonDisabled(page, "다시 시도", true)).toBe(true);
        await waitForButtonEnabled(page, dispatcher, "다시 시도", true, 5_000);
        await clickLastButtonText(page, "다시 시도");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await recordScenarioEvidence("rate-limit", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("500 player retry is query-aware 500→200 at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "player-retry",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForStatsSelector({ dispatcher, page, selector: '[role="status"]' });
        await waitForPlayerTerminal(dispatcher, "FixturePlayer", "steam");
        await waitForStatsText({ dispatcher, page, text: "전적을 불러오지 못했습니다" });
        expect(playerRecords(dispatcher, "FixturePlayer", "steam").some((record) => record.status === 500)).toBe(true);
        await waitForButtonEnabled(page, dispatcher, "다시 시도", true);
        await clickLastButtonText(page, "다시 시도");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        expect(playerRecords(dispatcher, "FixturePlayer", "steam").filter((record) => record.successful)).toHaveLength(1);
        await recordScenarioEvidence("player-retry", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("summary inline retry is query-aware 500→200 at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "summary-retry",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await dispatcher.waitForTerminal({
          selector: { pathname: "/api/pubg/matches-summary", method: "POST", semanticKey: summarySemanticKey({ matchIds: ["match-fixture-1"], nickname: "FixturePlayer", platform: "steam" }), state: "completed" },
          count: 1,
        });
        await waitForStatsText({ dispatcher, page, text: "1경기를 불러오지 못했습니다. 다시 시도해 주세요." });
        await waitForButtonEnabled(page, dispatcher, "매치 요약 다시 시도");
        await clickButtonText(page, "매치 요약 다시 시도");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-fixture-1"]' });
        const summaryRecords = dispatcher.ledger.records.filter((record) =>
          record.pathname === "/api/pubg/matches-summary"
          && record.semanticKey === summarySemanticKey({ matchIds: ["match-fixture-1"], nickname: "FixturePlayer", platform: "steam" }),
        );
        expect(summaryRecords.map((record) => record.status)).toEqual([500, 200]);
        expect(summaryRecords.filter((record) => record.successful)).toHaveLength(1);
        await recordScenarioEvidence("summary-retry", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("detail expand error and row-local retry recover at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "detail-retry",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        const detailButtonSelector = '[data-compact-match-id="match-fixture-1"] button[aria-label="매치 상세 펼치기"]';
        await page.$eval(detailButtonSelector, (button) => button.scrollIntoView({ block: "center", inline: "center" }));
        await page.click(detailButtonSelector);
        await dispatcher.waitForTerminal({
          selector: { pathname: "/api/pubg/match", method: "GET", semanticKey: detailSemanticKey({ matchId: "match-fixture-1", nickname: "FixturePlayer", platform: "steam" }), state: "completed" },
          count: 1,
        });
        await waitForStatsText({ dispatcher, page, text: "상세 정보를 불러오지 못했습니다" });
        await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="expanded-match-details"] [role="alert"]' });
        const errorControls = await controlEvidence(page, "detail-error");
        assertControlEvidence({
          evidence: errorControls,
          requiredGroups: ["detail-retry"],
          allowedLegacyViolationGroups: ["match-filter", "bottom-nav", "detail-retry"],
          viewport,
        });
        await clickButtonText(page, "상세 다시 시도");
        await waitForDetailSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="expanded-match-details"]' });
        await recordScenarioEvidence("detail-retry", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("favorite and recent storage stay inside a fresh scenario at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await clickVisibleButton(page, 'button[aria-label="즐겨찾기 추가"]');
        const storage = await page.evaluate(() => ({
          recent: localStorage.getItem("pubg_recent_searches_v3"),
          favorites: localStorage.getItem("pubg_favorites_v3"),
        }));
        expect(storage.recent).toContain("FixturePlayer");
        expect(storage.favorites).toContain("FixturePlayer");
        await recordScenarioEvidence("storage", viewport, dispatcher, log);
      },
    });
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        await goToLanding(page, dispatcher, baseUrl);
        const storage = await page.evaluate(() => ({
          recent: localStorage.getItem("pubg_recent_searches_v3"),
          favorites: localStorage.getItem("pubg_favorites_v3"),
        }));
        expect(storage.recent).toBeNull();
        expect(storage.favorites).toBeNull();
        await recordScenarioEvidence("storage-fresh-context", viewport, dispatcher, { consoleErrors: [], pageErrors: [], requestFailures: [] });
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("autocomplete aborts stale q and renders latest q at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "autocomplete-abort",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToLanding(page, dispatcher, baseUrl);
        await fillNickname(page, dispatcher, "Old");
        await waitUntil(dispatcher, () => dispatcher.ledger.records.some((record) => record.pathname === "/api/pubg/suggest" && record.query.q === "Old"), "old autocomplete request start");
        await fillNickname(page, dispatcher, "Latest");
        await waitForStatsSelector({ dispatcher, page, selector: 'input[role="combobox"][aria-expanded="true"][aria-controls]' });
        await dispatcher.withFatal(page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')]
            .some((option) => option.innerText.includes("LatestPlayer") && option.innerText.includes("카카오")),
        ));
        expect(await page.$$eval('[role="listbox"] [role="option"]', (options) =>
          options.some((option) => {
            const label = option.textContent ?? "";
            return label.includes("OldPlayer") && label.includes("스팀");
          }),
        )).toBe(false);
        await waitUntil(dispatcher, () => dispatcher.ledger.records.some((record) => record.pathname === "/api/pubg/suggest" && record.query.q === "Old" && record.state === "aborted"), "old autocomplete abort");
        await recordScenarioEvidence("autocomplete-abort", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("season and force refresh use distinct query-aware responses at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "season-refresh",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        const beforeSeason = dispatcher.ledger.records.at(-1)?.id ?? 0;
        await page.select('select[aria-label="시즌 선택"]', SEASON_ID);
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam", { season: SEASON_ID, afterRecordId: beforeSeason });
        const beforeRefresh = dispatcher.ledger.records.at(-1)?.id ?? 0;
        await dispatcher.withFatal(page.waitForFunction(() => {
          const button = document.querySelector<HTMLButtonElement>('button[aria-label="전적 갱신"], button[aria-label="최신 전적"]');
          return Boolean(button && !button.disabled);
        }));
        await waitForSearchCooldownReleased(page, dispatcher);
        await clickRefresh(page);
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam", {
          season: SEASON_ID,
          refresh: true,
          afterRecordId: beforeRefresh,
        });
        const semanticKeys = dispatcher.ledger.records
          .filter((record) => record.pathname === "/api/pubg/player" && record.successful)
          .map((record) => record.semanticKey);
        expect(new Set(semanticKeys).size).toBe(3);
        await recordScenarioEvidence("season-refresh", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("squad list/groupKey/history and unauthenticated AI boundaries at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "squad",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer", "?tab=squad&groupKey=g2");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await dispatcher.waitForTerminal({ selector: { pathname: "/api/pubg/squad-analyze", method: "GET", query: { nickname: "FixturePlayer", platform: "steam" }, state: "completed", successful: true }, count: 1 });
        await dispatcher.waitForTerminal({ selector: { pathname: "/api/pubg/squad-analyze", method: "GET", query: { nickname: "FixturePlayer", platform: "steam", groupKey: "g2" }, state: "completed", successful: true }, count: 1 });
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label^="팀 선택 ·"]' });
        expect(await page.$eval('button[aria-label^="팀 선택 ·"]', (node) => (node as HTMLButtonElement).value)).toBe("g2");
        await page.click('button[aria-label^="팀 선택 ·"]');
        await page.click('[aria-label="팀 목록"] button[value="g1"]');
        await dispatcher.waitForTerminal({ selector: { pathname: "/api/pubg/squad-analyze", method: "GET", query: { nickname: "FixturePlayer", platform: "steam", groupKey: "g1" }, state: "completed", successful: true }, count: 1 });
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/squad-analyze", query: { nickname: "FixturePlayer", platform: "steam" } })).toBeGreaterThanOrEqual(1);
        const squadControls = await controlEvidence(page, "squad");
        assertControlEvidence({
          evidence: squadControls,
          requiredGroups: ["squad-group", "squad-control"],
          allowedLegacyViolationGroups: ["bottom-nav", "squad-group", "squad-control"],
          viewport,
        });
        expect(squadControls.records.some((record) => (
          record.visible
          && record.group === "squad-control"
          && record.label.includes("AI 코칭 보고서 생성")
        ))).toBe(true);
        await clickButtonText(page, "AI 코칭 보고서 생성");
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/ai-squad" })).toBe(0);
        await clickButtonText(page, "개인 분석 개요");
        await waitForStatsSelector({ dispatcher, page, selector: '[aria-label="최근 매치"]' });
        await clickButtonText(page, "스쿼드 시너지");
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label^="팀 선택 ·"][value="g1"]' });
        dispatcher.ledger.assertNoUnauthenticatedAi();
        await recordScenarioEvidence("squad", viewport, dispatcher, log);
      },
    });
  }, 90_000);

  it.each([
    { width: 375, height: 667 }, { width: 390, height: 844 },
    { width: 430, height: 932 }, { width: 1440, height: 900 },
  ])("13-day detail remains available while 15/91-day matches preserve summary only at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "expired",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "ExpiredPlayer");
        try {
          await waitForPlayerSuccess(dispatcher, "ExpiredPlayer", "steam");
        } catch (error) {
          const runtime = await page.evaluate(() => ({
            readyState: document.readyState,
            scripts: [...document.scripts].map((script) => script.src).filter(Boolean),
            bodyText: document.body.innerText.slice(0, 1200),
          }));
          console.error(JSON.stringify({ kind: "expired-browser-diagnostic", viewport, runtime, consoleErrors: log.consoleErrors, pageErrors: log.pageErrors, requestFailures: log.requestFailures, records: dispatcher.ledger.records }));
          throw error;
        }
        await waitForSummarySuccess(dispatcher, "ExpiredPlayer", "steam", ["match-age-13", "match-age-15", "match-age-91"]);
        await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-age-13"]' });
        for (const matchId of ["match-age-13", "match-age-15", "match-age-91"]) {
          await page.click(`[data-compact-match-id="${matchId}"] button[aria-label="매치 상세 펼치기"]`);
        }
        await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="match-detail-expired"]' });
        await waitForDetailSuccess(dispatcher, "ExpiredPlayer", "steam", "match-age-13");
        expect(await page.$$('[data-testid="match-detail-expired"]')).toHaveLength(2);
        for (const matchId of ["match-age-15", "match-age-91"]) {
          expect(dispatcher.ledger.records.some((record) => record.pathname === "/api/pubg/match" && record.url.includes(matchId))).toBe(false);
        }
        for (const matchId of ["match-age-13"]) {
          await page.click(`[data-compact-match-id="${matchId}"] button[aria-label="매치 상세 접기"]`);
          await page.click(`[data-compact-match-id="${matchId}"] button[aria-label="매치 상세 펼치기"]`);
        }
        expect(dispatcher.ledger.records.filter((record) => record.pathname === "/api/pubg/match" && record.successful)).toHaveLength(1);
        expect(log.pageErrors).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: screenshotPath("historical", viewport) });
        await recordScenarioEvidence("expired", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each([...LAYOUT_VIEWPORTS.slice(0, 3), FUNCTIONAL_VIEWPORTS[1]])("연발 석궁 0킬 경기 무기 기록 $width×$height", async (viewport) => {
    await withStatsBrowserPage({
      browser, baseUrl, scenarioName: "ready", clock, viewport,
      run: async ({ page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await page.click('[data-compact-match-id="match-fixture-1"] button[aria-label="매치 상세 펼치기"]');
        await waitForDetailSuccess(dispatcher, "FixturePlayer", "steam");
        await clickButtonText(page, "무기 기록");
        await waitForStatsText({ dispatcher, page, text: "연발 석궁" });
        const weapon = await page.$eval('h5::-p-text(연발 석궁)', (heading) => heading.parentElement?.parentElement?.textContent);
        expect(weapon).toContain("35 딜");
        expect(weapon).toContain("기절 1 · 0킬");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("controls preserve match filters, replay controls availability, and AI zero-request boundary at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await page.click('[role="group"][aria-label="현재 시즌 모드 필터"] button:nth-child(2)');
        await page.click('[role="group"][aria-label="현재 시즌 파티 필터"] button:nth-child(1)');
        await dispatcher.withFatal(page.waitForFunction(() => (
          document.querySelector('[role="group"][aria-label="현재 시즌 모드 필터"] button:nth-child(2)')?.getAttribute("aria-pressed") === "true"
          && document.querySelector('[role="group"][aria-label="현재 시즌 파티 필터"] button:nth-child(1)')?.getAttribute("aria-pressed") === "true"
        )));
        expect(await page.$$('[data-compact-match-id="match-fixture-1"]')).toHaveLength(1);
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/player", successful: true })).toBe(1);
        expect(await page.$eval('[role="group"][aria-label="매치 유형 필터"] button[aria-pressed="true"]', (button) => button.textContent?.trim())).toBe("전체");
        await recordScenarioEvidence("controls-overview", viewport, dispatcher, log);
      },
    });

    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ browserContext, page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "FixturePlayer");
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "FixturePlayer", "steam");
        await page.click('[data-compact-match-id="match-fixture-1"] button[aria-label="매치 상세 펼치기"]');
        await waitForDetailSuccess(dispatcher, "FixturePlayer", "steam");
        // 봇 수가 있는 분석 결과는 참가자 구성 줄을 함께 보여 준다.
        await waitForStatsText({ dispatcher, page, text: "봇 12 (19%)" });
        // 경기 흐름·경기 전체 섹션은 분석 결과의 matchReport로 그린다.
        await waitForStatsText({ dispatcher, page, text: "다른 팀 개입 · 최근 1분간 2팀 교전" });
        // 펼친 경기의 사망 요약에서 상대 이름을 누르면 그 사람 전적이 새 탭으로 열린다.
        const killerTab = browserContext.waitForTarget((target) => decodeURIComponent(target.url()).endsWith("/stats/steam/Enemy07"), { timeout: 10_000 });
        await page.click('[data-testid="match-death-killer"]');
        await (await (await killerTab).page())?.close();
        await clickButtonText(page, "경기 흐름");
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label="교전1 리플레이에서 보기"]' });
        await waitForStatsSelector({ dispatcher, page, selector: 'ul[aria-label="내 처치"]' });
        await waitForStatsSelector({ dispatcher, page, selector: 'ul[aria-label="나를 맞힌 것"]' });
        await waitForStatsText({ dispatcher, page, text: "사람 팀 기준 #2" });
        await clickButtonText(page, "팀원 · 경기 전체");
        await waitForStatsSelector({ dispatcher, page, selector: 'ol[aria-label="팀 순위"]' });
        const tierButtonSelector = '[data-compact-match-id="match-fixture-1"] button[aria-haspopup="dialog"]';
        await page.click(tierButtonSelector);
        await waitForStatsSelector({ dispatcher, page, selector: 'section[aria-label="매치 성과 및 티어 근거"]' });
        await page.click(viewport.width < 768 ? 'button[aria-label="티어 근거 닫기"]' : tierButtonSelector);
        await dispatcher.withFatal(page.waitForFunction(() => !document.querySelector('[data-testid="match-tier-tooltip"]')));
        await clickButtonText(page, "무기 기록");
        await waitForStatsText({ dispatcher, page, text: "내 무기 상세 스탯" });
        await waitForStatsText({ dispatcher, page, text: "지도와 전체 이벤트 보기" });
        await clickButtonText(page, "AI 코칭");
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label="이 매치 정밀 분석 시작하기"]' });
        await page.click('button[aria-label="이 매치 정밀 분석 시작하기"]');
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/ai-analyze" })).toBe(0);
        await page.click('button[aria-label="리플레이 분석"]');
        await waitForStatsSelector({ dispatcher, page, selector: 'button[aria-label="3D 전술 리플레이"]' });
        const replayControls = await page.evaluate(() => [
          "3D 전술 리플레이",
          "2D 맵 리플레이",
          "고정밀 리플레이",
        ].map((label) => {
          const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
          return { label, present: Boolean(button), disabled: button?.disabled ?? false };
        }));
        expect(replayControls).toEqual([
          { label: "3D 전술 리플레이", present: true, disabled: false },
          { label: "2D 맵 리플레이", present: true, disabled: false },
          // 2D 진입점은 하나로 합쳤다. 아군 전멸 뒤는 재생 화면에서 full로 이어 본다.
          { label: "고정밀 리플레이", present: false, disabled: false },
        ]);
        const detailControls = await controlEvidence(page, "detail-expanded");
        assertControlEvidence({
          evidence: detailControls,
          requiredGroups: ["detail-control", "replay-control"],
          allowedLegacyViolationGroups: ["match-filter", "bottom-nav", "detail-control", "replay-control"],
          viewport,
        });
        for (const label of [
          "이 매치 정밀 분석 시작하기",
          "리플레이 분석",
          "3D 전술 리플레이",
          "2D 맵 리플레이",
        ]) {
          expect(detailControls.records.some((record) => record.visible && record.label.includes(label)), label).toBe(true);
        }
        console.log(JSON.stringify({
          kind: "stats-browser-replay-controls",
          viewport,
          controls: replayControls,
          navigation: "unverified: telemetry-backed replay routes are outside the deterministic fixture contract",
        }));
        await recordScenarioEvidence("controls-replay-ai", viewport, dispatcher, log);
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("invalid platform redirects without player request and client route remount race keeps B at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await gotoStatsPage({ dispatcher, page, url: `${baseUrl}/stats/xbox/FixturePlayer` });
        await dispatcher.withFatal(page.waitForFunction(() => location.pathname === "/stats"));
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/player" })).toBe(0);
        await recordScenarioEvidence("invalid-platform", viewport, dispatcher, log);
      },
    });
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "route-race",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await executeRouteRemountRace({
          page,
          dispatcher,
          baseUrl,
          label: `route-race-${viewport.width}x${viewport.height}`,
        });
        await recordScenarioEvidence("route-race", viewport, dispatcher, log);
      },
    });
  }, 90_000);

  it("browser-only regression audit rows STATS-011/012/013/014/016 execute with exact ledger evidence", async () => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport: { width: 1440, height: 900 },
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToLanding(page, dispatcher, baseUrl);
        await page.evaluate(() => localStorage.setItem("pubg_recent_searches_v3", JSON.stringify(["StoredPlayer"])));
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForStatsSelector({ dispatcher, page, selector: 'input[name="nickname"]' });
        expect(log.pageErrors.filter((message) => /hydration|mismatch/i.test(message))).toEqual([]);
        await gotoStatsPage({ dispatcher, page, url: `${baseUrl}/stats/steam/FixturePlayer` });
        await waitForPlayerSuccess(dispatcher, "FixturePlayer", "steam");
        const firstDynamicUrl = page.url();
        await dispatcher.withFatal(page.waitForFunction(() => document.title.includes("FixturePlayer")));
        await page.goBack({ waitUntil: "domcontentloaded" });
        await dispatcher.withFatal(page.waitForFunction(() => location.pathname === "/stats"));
        await page.goForward({ waitUntil: "domcontentloaded" });
        await dispatcher.withFatal(page.waitForFunction(() => location.pathname.includes("/stats/steam/FixturePlayer")));
        const canonical = await page.$eval('link[rel="canonical"]', (node) => node.getAttribute("href"));
        const ogUrl = await page.$eval('meta[property="og:url"]', (node) => node.getAttribute("content"));
        expect(canonical).toContain("/stats/steam/FixturePlayer");
        expect(ogUrl).toBe(canonical);
        expect(firstDynamicUrl).toContain("/stats/steam/FixturePlayer");
        await recordScenarioEvidence("STATS-011-012", { width: 1440, height: 900 }, dispatcher, log);
      },
    });

    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport: { width: 1440, height: 900 },
      run: async ({ page, dispatcher }) => {
        await gotoStatsPage({ dispatcher, page, url: `${baseUrl}/stats/xbox/FixturePlayer` });
        await dispatcher.withFatal(page.waitForFunction(() => location.pathname === "/stats"));
        expect(dispatcher.ledger.count({ pathname: "/api/pubg/player" })).toBe(0);
        await recordScenarioEvidence("STATS-013", { width: 1440, height: 900 }, dispatcher, { consoleErrors: [], pageErrors: [], requestFailures: [] });
      },
    });

    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "season-refresh",
      clock,
      viewport: { width: 1440, height: 900 },
      run: async ({ page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, "steam", "SeasonFailurePlayer");
        await waitForPlayerSuccess(dispatcher, "SeasonFailurePlayer", "steam");
        await waitForSummarySuccess(dispatcher, "SeasonFailurePlayer", "steam");
        const beforeFailure = await page.evaluate(() => {
          const profile = document.querySelector<HTMLElement>('header[aria-label="플레이어 프로필"]');
          const row = document.querySelector<HTMLElement>('[data-compact-match-id="match-fixture-1"]');
          return {
            profileTitle: profile?.querySelector("h2")?.getAttribute("title") ?? null,
            profileNickname: profile?.querySelector("h2")?.textContent?.trim() ?? null,
            platformLabel: profile?.querySelector("span")?.textContent?.trim() ?? null,
            matchId: row?.getAttribute("data-compact-match-id") ?? null,
            matchRowText: row?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          };
        });
        await page.select('select[aria-label="시즌 선택"]', SEASON_ID);
        await dispatcher.waitForTerminal({ selector: { pathname: "/api/pubg/player", method: "GET", semanticKey: playerSemanticKey({ nickname: "SeasonFailurePlayer", platform: "steam", season: SEASON_ID }), state: "completed" }, count: 1 });
        await waitForStatsText({ dispatcher, page, text: "전적을 불러오지 못했습니다" });
        const afterFailure = await page.evaluate(() => {
          const profile = document.querySelector<HTMLElement>('header[aria-label="플레이어 프로필"]');
          const row = document.querySelector<HTMLElement>('[data-compact-match-id="match-fixture-1"]');
          return {
            profileTitle: profile?.querySelector("h2")?.getAttribute("title") ?? null,
            profileNickname: profile?.querySelector("h2")?.textContent?.trim() ?? null,
            platformLabel: profile?.querySelector("span")?.textContent?.trim() ?? null,
            matchId: row?.getAttribute("data-compact-match-id") ?? null,
            matchRowText: row?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          };
        });
        expect(beforeFailure).toEqual({
          profileTitle: "SeasonFailurePlayer",
          profileNickname: "SeasonFailurePlayer",
          platformLabel: "Steam",
          matchId: "match-fixture-1",
          matchRowText: expect.any(String),
        });
        expect(afterFailure).toEqual(beforeFailure);
        await recordScenarioEvidence("STATS-014", { width: 1440, height: 900 }, dispatcher, { consoleErrors: [], pageErrors: [], requestFailures: [] });
      },
    });

    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "route-race",
      clock,
      viewport: { width: 1440, height: 900 },
      run: async ({ page, dispatcher }) => {
        await executeRouteRemountRace({ page, dispatcher, baseUrl, label: "STATS-016" });
        await recordScenarioEvidence("STATS-016", { width: 1440, height: 900 }, dispatcher, { consoleErrors: [], pageErrors: [], requestFailures: [] });
      },
    });
  }, 120_000);

  it.each(LAYOUT_VIEWPORTS)("layout/ad evidence at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        const log = attachRuntimeLog(page);
        await goToPlayer(page, dispatcher, baseUrl, "steam", "ManyMatches");
        await waitForPlayerSuccess(dispatcher, "ManyMatches", "steam");
        await waitForSummarySuccess(dispatcher, "ManyMatches", "steam", Array.from({ length: 16 }, (_, index) => `match-many-${index + 1}`));
        await waitForStatsSelector({ dispatcher, page, selector: '[data-compact-match-id="match-many-1"]' });
        const evidence = await layoutEvidence(page);
        assertLayoutContract(evidence, viewport.width);
        if (viewport.width < 768) {
          expect(evidence.feedSequence).toContain("ad-stats-mobile-after-6");
          expect(evidence.feedSequence).not.toContain("ad-stats-after-5");
        } else {
          expect(evidence.feedSequence).toContain("ad-stats-after-5");
          expect(evidence.feedSequence).toContain("ad-stats-after-15");
        }
        if (viewport.width === 1440 && viewport.height === 900) {
          expect(evidence.scrollY).toBe(0);
          for (const zone of evidence.sequence.slice(0, 2)) {
            expect(zone.top, `${zone.name} starts in the first viewport`).toBeGreaterThanOrEqual(0);
            expect(zone.top, `${zone.name} starts in the first viewport`).toBeLessThan(viewport.height);
            expect(zone.inFirstViewport, JSON.stringify(zone)).toBe(true);
          }
          for (const [name, selector] of [
            ["tabs", '[aria-label="전적 분석 섹션"]'],
            ["overview", ".stats-overview-rail"],
            ["match", '[aria-label="최근 매치"]'],
          ] as const) {
            await dispatcher.withFatal(page.$eval(selector, (element) => element.scrollIntoView({ behavior: "instant", block: "start" })));
            await dispatcher.withFatal(page.waitForFunction((zoneSelector) => {
              const element = document.querySelector<HTMLElement>(zoneSelector);
              if (!element) return false;
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return style.display !== "none" && style.visibility === "visible"
                && rect.width > 0 && rect.height > 0
                && rect.top < window.innerHeight && rect.bottom > 0;
            }, {}, selector));
            const scrolledEvidence = await layoutEvidence(page);
            expect(scrolledEvidence.scrollY, `${name} reached by scrolling`).toBeGreaterThan(0);
            expect(scrolledEvidence.sequence.find((zone) => zone.name === name), JSON.stringify(scrolledEvidence.sequence))
              .toMatchObject({ inFirstViewport: true });
            assertLayoutContract(scrolledEvidence, viewport.width);
            console.log(JSON.stringify({ kind: "stats-browser-scrolled-zone", name, evidence: scrolledEvidence }));
          }
        }
        console.log(JSON.stringify({ kind: "stats-browser-layout", evidence }));
        await recordScenarioEvidence(`layout-${viewport.width}x${viewport.height}`, viewport, dispatcher, log);
      },
    });
    if ([390, 1440].includes(viewport.width)) {
      await withStatsBrowserPage({
        browser,
        baseUrl,
        scenarioName: "ready",
        clock,
        viewport,
        run: async ({ page, dispatcher }) => {
          const log = attachRuntimeLog(page);
          await goToPlayer(page, dispatcher, baseUrl, "steam", LONG_NICKNAME);
          await waitForPlayerSuccess(dispatcher, LONG_NICKNAME, "steam");
          await waitForSummarySuccess(dispatcher, LONG_NICKNAME, "steam");
          await waitForStatsSelector({ dispatcher, page, selector: `h2[title="${LONG_NICKNAME}"]` });
          const evidence = await layoutEvidence(page);
          expect(evidence.nicknameOverflow).toHaveLength(1);
          expect(evidence.nicknameOverflow[0]).toMatchObject({
            title: LONG_NICKNAME,
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            overflowX: "hidden",
          });
          expect(evidence.nicknameOverflow[0].scrollWidth).toBeGreaterThan(evidence.nicknameOverflow[0].clientWidth);
          console.log(JSON.stringify({ kind: "stats-browser-long-nickname", viewport, evidence: evidence.nicknameOverflow[0] }));
          await recordScenarioEvidence(`long-nickname-${viewport.width}x${viewport.height}`, viewport, dispatcher, log);
        },
      });
    }
  }, 60_000);

  it.each([
    { label: "767→768→767", from: { width: 767, height: 900 }, to: { width: 768, height: 900 } },
    { label: "1023→1024→1023", from: { width: 1023, height: 900 }, to: { width: 1024, height: 900 } },
  ])("fresh bidirectional resize evidence $label", async ({ from, to }) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport: from,
      run: async ({ page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, "steam", "ManyMatches");
        await waitForPlayerSuccess(dispatcher, "ManyMatches", "steam");
        await waitForSummarySuccess(dispatcher, "ManyMatches", "steam", Array.from({ length: 16 }, (_, index) => `match-many-${index + 1}`));
        const before = await layoutEvidence(page);
        assertLayoutContract(before, from.width);
        await setStatsViewportAndWait(page, dispatcher, to);
        const after = await layoutEvidence(page);
        assertLayoutContract(after, to.width);
        await setStatsViewportAndWait(page, dispatcher, from);
        const returned = await layoutEvidence(page);
        assertLayoutContract(returned, from.width);
        expect(returned.adEvidence).toEqual(before.adEvidence);
        if (from.width === 767) {
          expect(before.adEvidence.some((creative) => creative.placement === "stats-mobile-after-6")).toBe(true);
          expect(after.adEvidence.some((creative) => creative.placement === "stats-mobile-after-6")).toBe(false);
        } else {
          expect(after.adEvidence).toEqual(before.adEvidence);
          expect(before.gridColumnCount).toBe(1);
          expect(after.gridColumnCount).toBe(2);
          expect(returned.gridColumnCount).toBe(1);
        }
        console.log(JSON.stringify({ kind: "stats-browser-resize", from, to, returnedTo: from, before, after, returned }));
        dispatcher.ledger.throwIfUnexpected();
      },
    });
  }, 60_000);

  it.each(SCREENSHOT_VIEWPORTS)("screenshot-only evidence at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, "steam", "ManyMatches");
        await waitForPlayerSuccess(dispatcher, "ManyMatches", "steam");
        await waitForSummarySuccess(dispatcher, "ManyMatches", "steam", Array.from({ length: 16 }, (_, index) => `match-many-${index + 1}`));
        await page.screenshot({ path: screenshotPath("stats-screenshot", viewport), fullPage: true });
        const evidence = await layoutEvidence(page);
        assertNoUnexpectedViewportOverflow(evidence, viewport.width);
        console.log(JSON.stringify({ kind: "stats-browser-screenshot", viewport, path: screenshotPath("stats-screenshot", viewport), evidence }));
        dispatcher.ledger.throwIfUnexpected();
      },
    });
  }, 60_000);

  it.each(FUNCTIONAL_VIEWPORTS)("collapsed row killer name opens that player in a new tab at %sx%s", async (viewport) => {
    await withStatsBrowserPage({
      browser,
      baseUrl,
      scenarioName: "ready",
      clock,
      viewport,
      run: async ({ browserContext, page, dispatcher }) => {
        await goToPlayer(page, dispatcher, baseUrl, "steam", "ManyMatches");
        await waitForPlayerSuccess(dispatcher, "ManyMatches", "steam");
        await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="match-row-death"] button' });
        if (viewport.width < 640) {
          // 휴대폰에서는 접힌 행의 사망 줄을 숨기고 펼친 경기에서만 보여 준다.
          expect(await page.$$eval('[data-testid="match-row-death"]', (nodes) => nodes.filter((node) => (node as HTMLElement).offsetParent).length)).toBe(0);
          // 반복 사망 표시는 펼친 경기의 사망 요약에 나온다. match-many-4는 FixtureRival에게 두 번째로 죽은 경기다.
          await page.click('[data-compact-match-id="match-many-4"] button[aria-label="매치 상세 펼치기"]');
          await waitForStatsSelector({ dispatcher, page, selector: '[data-testid="match-death-repeat-killer"]' });
          expect(await page.$eval('[data-testid="match-death-repeat-killer"]', (node) => node.textContent?.trim())).toBe("이 상대에게 2번째");
          return;
        }
        // fixture에서 FixtureRival에게 죽은 경기는 match-many-1·4·7·10·13·16이므로 2번째부터 5곳에 표시된다.
        expect(await page.$$eval('[data-testid="match-row-repeat-killer"]', (nodes) => nodes.map((node) => node.textContent?.trim()).sort()))
          .toEqual(["이 상대에게 2번째", "이 상대에게 3번째", "이 상대에게 4번째", "이 상대에게 5번째", "이 상대에게 6번째"]);
        const before = new URL(page.url()).pathname;
        const opened = browserContext.waitForTarget((target) => decodeURIComponent(target.url()).endsWith("/stats/steam/FixtureRival"), { timeout: 10_000 });
        await page.click('[data-testid="match-row-death"] button');
        // 행을 펼치지 않고 상대 전적을 새 탭으로 열며, 보던 전적은 그대로 둔다.
        const newTab = await (await opened).page();
        await newTab?.close();
        expect(new URL(page.url()).pathname).toBe(before);
        expect(await page.$$eval('[aria-expanded="true"][aria-label="매치 상세 접기"]', (nodes) => nodes.length)).toBe(0);
      },
    });
  }, 60_000);
});
