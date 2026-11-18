import { afterAll, beforeAll, expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { loadLocalCatalog } from "../src/catalog";
import { startDashboard } from "../src/dashboard";
import { Runtime } from "../src/state";
import type { Config } from "../src/types";

interface ElementStub {
  innerHTML?: string;
  textContent?: string;
  checked?: boolean;
  value?: string;
  open?: boolean;
  querySelectorAll?: () => unknown[];
}

let html = "";
let script = "";
let stop: (() => void) | undefined;

beforeAll(async () => {
  const cfg: Config = {
    version: 1,
    upstream: { base: "http://127.0.0.1:1" },
    proxy: { host: "127.0.0.1", port: 0 },
    dashboard: { host: "127.0.0.1", port: 0 },
    policy: { switchAt: 0.99, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
    monitor: { pollSec: 45 },
    opencode: { autoActivate: false },
    accounts: [],
  };
  const dash = startDashboard(new Runtime(cfg, await loadLocalCatalog()), { hostname: "127.0.0.1", port: 0 });
  stop = dash.stop;
  html = await (await fetch(`http://127.0.0.1:${dash.server.port}/`)).text();
  const main = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] ?? "")
    .find((s) => s.includes("function render(s)"));
  if (!main) throw new Error("dashboard script missing");
  script = main;
});

afterAll(() => stop?.());

test("first screen shows open core sections and provider status cards above historical request trace", () => {
  expect(html).toContain('<details class="secondary-disclosure" open data-disclosure="stats"');
  expect(html).toContain('<details class="secondary-disclosure" open data-disclosure="advice"');
  expect(html).toContain(
    '<details class="secondary-disclosure" open id="s1AccountsDetails" data-disclosure="accounts"',
  );
  expect(html.indexOf('id="providerCardsSection"')).toBeGreaterThan(0);
  expect(html.indexOf('id="providerCardsSection"')).toBeLessThan(html.indexOf('id="routeOverviewSection"'));
  expect(html.indexOf('id="s1AccountsDetails"')).toBeLessThan(html.indexOf('id="routeOverviewSection"'));
});

test("provider cards render supplier availability, sort ready accounts first, and click-filter accounts", () => {
  const from = script.indexOf("function esc(s)");
  const to = script.indexOf("function bindActions()");
  const elements: Record<string, ElementStub> = {
    providerCards: { innerHTML: "" },
    providerCardsTitle: { textContent: "" },
    providerCardsMeta: { textContent: "" },
    accounts: { innerHTML: "", querySelectorAll: () => [] },
    accCount: { textContent: "" },
    showAllAccounts: { checked: true },
    accountProviderFilter: { value: "", innerHTML: "" },
    accountProviderLabel: { textContent: "" },
    s1AccountsDetails: { open: false },
  };
  const ctx = createContext({
    document: { getElementById: (id: string) => elements[id] },
    osLang: "zh",
    osT: (zh: string, en: string) => zh || en,
    refresh: () => {},
    confirm: () => true,
    alert: () => {},
  });
  runInContext(script.slice(from, to), ctx);

  const now = 1794768342413;
  const win = (percent: number | null) => ({ percent, status: "active", resetsAt: null });
  const fixture = {
    now,
    current: { forcedAccountId: null },
    preferredAccountId: null,
    config: { switchAt: 0.99 },
    models: {},
    accounts: [
      {
        id: "go-exhausted",
        label: "go-exhausted",
        integration: "opencode-go",
        enabled: true,
        status: "接近阈值",
        fallbackOnly: false,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: "HTTP 429",
        pressure: 0.99,
        usage: { ts: now, rolling: win(0.99), weekly: win(0.99), monthly: win(0.99) },
        history: [],
      },
      {
        id: "go-healthy",
        label: "go-healthy",
        integration: "opencode-go",
        enabled: true,
        status: "正常",
        fallbackOnly: false,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: null,
        pressure: 0,
        usage: { ts: now, rolling: win(0), weekly: win(0), monthly: win(0) },
        history: [],
      },
      {
        id: "z-max",
        label: "Z.ai Max",
        integration: "zai",
        enabled: true,
        status: "正常",
        fallbackOnly: false,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: null,
        pressure: 0.01,
        usage: { ts: now, rolling: win(0.01), weekly: win(0.02), monthly: win(null) },
        history: [],
      },
      {
        id: "mm-1",
        label: "MiniMax M3.1",
        integration: "minimax",
        enabled: true,
        status: "正常",
        fallbackOnly: false,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: null,
        pressure: 0.01,
        usage: { ts: now, rolling: win(0.01), weekly: win(null), monthly: win(null) },
        history: [],
      },
      {
        id: "od-1",
        label: "od-1",
        integration: "opendesign",
        enabled: true,
        status: "正常",
        fallbackOnly: false,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: null,
        pressure: 0,
        usage: null,
        history: [],
      },
      {
        id: "ds-fb",
        label: "DeepSeek 官方兜底",
        integration: "deepseek-api",
        enabled: true,
        status: "正常",
        fallbackOnly: true,
        cooldownLeftMs: 0,
        lastUsed: 0,
        lastError: null,
        pressure: 0,
        usage: null,
        history: [],
      },
    ],
  };

  (ctx as Record<string, unknown>).fixture = fixture;
  runInContext("renderAccountSection(fixture)", ctx);

  expect(elements.providerCardsTitle.textContent).toBe("供应商实时状态");
  expect(elements.providerCardsMeta.textContent).toContain("可用供应商 5 / 5");
  expect(elements.providerCardsMeta.textContent).toContain("立即可用账号 5 / 6");
  expect(elements.providerCards.innerHTML).toContain("Z.ai");
  expect(elements.providerCards.innerHTML).toContain("MiniMax");
  expect(elements.providerCards.innerHTML).toContain("OpenCode Go");
  expect(elements.providerCards.innerHTML).toContain("1 / 2 可用");
  expect(elements.providerCards.innerHTML).toContain("达切换阈值 1 个");
  expect(elements.providerCards.innerHTML).toContain("1 / 1 无异常");
  expect(elements.providerCards.innerHTML).toContain("兜底 1 / 1");

  // Healthy OpenCode Go account is sorted above the 99% exhausted account
  const initialAccountsHtml = elements.accounts.innerHTML ?? "";
  expect(initialAccountsHtml.indexOf('data-account-id="go-healthy"')).toBeLessThan(
    initialAccountsHtml.indexOf('data-account-id="go-exhausted"'),
  );

  // Clicking Z.ai card filters #accounts to Z.ai and opens #s1AccountsDetails
  runInContext('selectProviderCard("zai")', ctx);
  expect(elements.s1AccountsDetails.open).toBe(true);
  expect(elements.accountProviderFilter.value).toBe("zai");
  expect(elements.accounts.innerHTML).toContain('data-account-id="z-max"');
  expect(elements.accounts.innerHTML).not.toContain('data-account-id="go-healthy"');

  // Clicking Z.ai card again clears filter
  runInContext('selectProviderCard("zai")', ctx);
  expect(elements.accountProviderFilter.value).toBe("");
  expect(elements.accounts.innerHTML).toContain('data-account-id="go-healthy"');
});
