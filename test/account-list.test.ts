import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createContext, runInContext } from "node:vm";

// The dashboard module is imported only after this additional credential-free isolation check.
function requireSyntheticEnvironment() {
  const root = resolve(process.env.TMPDIR || "");
  if (!root.startsWith("/tmp/") && !root.startsWith("/private/tmp/")) throw new Error("synthetic TMPDIR required");
  for (const name of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "CODEX_HOME",
    "OPENSELECT_DB_PATH",
  ]) {
    const value = process.env[name];
    if (!value || !resolve(value).startsWith(root + sep)) throw new Error(`synthetic ${name} required`);
  }
  if (!realpathSync(process.cwd()).startsWith(realpathSync(root) + sep)) throw new Error("synthetic cwd required");
  if (Object.keys(process.env).some((name) => /(?:SECRET|TOKEN|PASSWORD|CREDENTIAL|API_KEY|AUTH)/i.test(name)))
    throw new Error("credential environment not permitted");
  for (const name of ["HOME", "XDG_CONFIG_HOME", "CODEX_HOME"]) {
    const path = process.env[name]!;
    if (!existsSync(path) || readdirSync(path).length)
      throw new Error(`empty synthetic ${name} required before import`);
  }
}

type Data = Record<string, any>;
let html = "";
let script = "";
let stop: (() => void) | undefined;

beforeAll(async () => {
  requireSyntheticEnvironment();
  const { startDashboard } = await import("../src/dashboard");
  const dashboard = startDashboard({} as any, { hostname: "127.0.0.1", port: 0 });
  stop = dashboard.stop;
  html = await (await fetch(`http://127.0.0.1:${dashboard.server.port}/`)).text();
  const main = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1]!)
    .find((s) => s.includes("function render(s)"));
  if (!main) throw new Error("dashboard browser script missing");
  script = main;
});
afterAll(() => stop?.());

const usage = (rolling: number | null, weekly: number | null, monthly: number | null) => ({
  ts: 1700000000000,
  rolling: { percent: rolling, status: "active", resetsAt: null },
  weekly: { percent: weekly, status: "active", resetsAt: null },
  monthly: { percent: monthly, status: "active", resetsAt: null },
});
const account = (id: string, integration = "opencode-go", overrides: Data = {}) => ({
  id,
  label: `合成账号 ${id}`,
  integration,
  enabled: true,
  status: "正常",
  plan: null,
  fallbackOnly: false,
  cooldownLeftMs: 0,
  lastUsed: 0,
  lastError: null,
  pressure: 0.4,
  usage: usage(0.1, 0.2, 0.4),
  history: [],
  keyMasked: "sk-DO-NOT-SHOW",
  ...overrides,
});
const state = (accounts: Data[], overrides: Data = {}) => ({
  accounts,
  now: 1700000000000,
  current: { forcedAccountId: null },
  preferredAccountId: null,
  config: { switchAt: 0.97 },
  models: {},
  ...overrides,
});

function mount(lang = "zh") {
  const from = script.indexOf("function esc(s)");
  const to = script.indexOf("function bindActions()");
  const renderFrom = script.indexOf('  var showAll = document.getElementById("showAllAccounts").checked;');
  const renderTo = script.indexOf("  var act=s.activity||{};", renderFrom);
  const hasAccountSection = script.includes("function renderAccountSection(s)");
  if (from < 0 || to < from || (!hasAccountSection && (renderFrom < 0 || renderTo < renderFrom)))
    throw new Error("account rendering boundaries missing");
  const renderBody = hasAccountSection ? "renderAccountSection(s);" : script.slice(renderFrom, renderTo);
  const elements: Data = {
    accounts: { innerHTML: "", querySelectorAll: () => [] },
    accCount: { textContent: "" },
    showAllAccounts: { checked: true },
    accountProviderFilter: { value: "", innerHTML: "" },
    accountProviderLabel: { textContent: "" },
  };
  const requests: Data[] = [];
  const context = createContext({
    document: { getElementById: (id: string) => elements[id] },
    osLang: lang,
    osT: (zh: string, en: string) => (lang === "en" ? en : zh),
    refresh: () => {},
    confirm: () => true,
    alert: () => {},
    fetch: async (url: string, init: Data) => {
      requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      return { status: 200, json: async () => ({ ok: true }) };
    },
  });
  runInContext(script.slice(from, to) + `\nfunction renderAccountsForTest(s) {\n${renderBody}\n}`, context);
  const render = (s: Data, all = true) => {
    elements.showAllAccounts.checked = all;
    (context as Data).renderAccountsForTest(s);
    return String(elements.accounts.innerHTML);
  };
  return { render, context, elements, requests };
}

function accountRow(markup: string, id: string) {
  const start = markup.indexOf(`data-account-id="${id}"`);
  if (start < 0) return "";
  const end = markup.indexOf('data-account-id="', start + 17);
  return markup.slice(start, end < 0 ? undefined : end);
}
function unescapeAttribute(value: string) {
  const entities: Data = { "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
  return value.replace(/&quot;|&#39;|&lt;|&gt;|&amp;/g, (entity) => entities[entity]);
}
function handler(markup: string, prefix: string) {
  const handlers = [...markup.matchAll(/(?:onclick|onchange)="([^"]+)"/g)].map((m) => unescapeAttribute(m[1]!));
  const found = handlers.find((s) => s.startsWith(prefix));
  if (!found) throw new Error(`missing ${prefix} handler`);
  return found;
}
async function invoke(context: ReturnType<typeof createContext>, code: string, value = "") {
  (context as Data).__value = value;
  runInContext(`(function(){ ${code} }).call({value: __value})`, context);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("provider filter is visible and defaults to all suppliers", () => {
  expect(html).toContain('for="accountProviderFilter"');
  expect(html).toContain('id="accountProviderFilter"');
  expect(html).toContain("供应商");
  expect(html).toContain("全部供应商");
});

test("supplier selection filters rows locally, counts matches, and clearing restores all", async () => {
  const ui = mount();
  const data = state([account("go", "opencode-go"), account("z1", "zai"), account("z2", "zai")]);
  const initial = ui.render(data);
  expect(ui.elements.accountProviderFilter.value).toBe("");
  expect(ui.elements.accountProviderFilter.innerHTML).toContain('<option value="">全部供应商</option>');
  expect(ui.elements.accountProviderFilter.innerHTML).toContain('<option value="opencode-go">OpenCode Go</option>');
  expect(ui.elements.accountProviderFilter.innerHTML).toContain('<option value="zai">Z.ai</option>');
  expect(ui.elements.accCount.textContent).toContain("显示 3 / 3 个账号");
  expect((initial.match(/class="account-row"/g) || []).length).toBe(3);

  ui.elements.accountProviderFilter.value = "zai";
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  expect(ui.elements.accounts.innerHTML).toContain('data-account-id="z1"');
  expect(ui.elements.accounts.innerHTML).toContain('data-account-id="z2"');
  expect(ui.elements.accounts.innerHTML).not.toContain('data-account-id="go"');
  expect((ui.elements.accounts.innerHTML.match(/class="account-group"/g) || []).length).toBe(1);
  expect(ui.elements.accCount.textContent).toContain("显示 2 / 3 个账号");

  ui.elements.accountProviderFilter.value = "";
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  expect(ui.elements.accCount.textContent).toContain("显示 3 / 3 个账号");
  expect(ui.elements.accounts.innerHTML).toContain('data-account-id="go"');
  expect(ui.requests).toEqual([]);
});

test("supplier filtering combines with usable-only visibility and exposes an actionable empty state", async () => {
  const ui = mount();
  const data = state([
    account("go", "opencode-go"),
    account("disabled", "zai", { enabled: false, status: "已禁用" }),
    account("cooling", "zai", { status: "冷却中", cooldownLeftMs: 90000 }),
  ]);
  ui.render(data, false);
  expect(ui.elements.accountProviderFilter.innerHTML).toContain('value="zai"');
  ui.elements.accountProviderFilter.value = "zai";
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  expect(ui.elements.accCount.textContent).toContain("显示 0 / 3 个账号");
  expect(ui.elements.accCount.textContent).toContain("已隐藏 2 个");
  expect(ui.elements.accounts.innerHTML).toContain("没有匹配的账号");
  expect(ui.elements.accounts.innerHTML).toContain("显示全部供应商");
  expect(ui.elements.accounts.innerHTML).not.toContain('class="account-row"');

  await invoke(ui.context, handler(ui.elements.accounts.innerHTML, "clearAccountProviderFilter("));
  expect(ui.elements.accountProviderFilter.value).toBe("");
  expect(ui.elements.showAllAccounts.checked).toBe(false);
  expect(ui.elements.accCount.textContent).toContain("显示 1 / 3 个账号");
  expect(ui.elements.accounts.innerHTML).toContain('data-account-id="go"');
  expect(ui.elements.accounts.innerHTML).not.toContain('data-account-id="disabled"');
  expect(ui.requests).toEqual([]);
});

test("refresh retains a valid supplier and expanded details, then resets a removed supplier", async () => {
  const ui = mount();
  const data = state([account("open", "zai"), account("go", "opencode-go")]);
  ui.render(data);
  ui.elements.accountProviderFilter.value = "zai";
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  ui.elements.accounts.querySelectorAll = () => [{ parentElement: { getAttribute: () => "open" } }];
  let result = ui.render(data);
  expect(ui.elements.accountProviderFilter.value).toBe("zai");
  expect(accountRow(result, "open")).toContain('<details class="account-details" open>');
  expect(accountRow(result, "open")).toContain("<summary>");
  expect(result).not.toContain('data-account-id="go"');
  expect(ui.elements.accCount.textContent).toContain("显示 1 / 2 个账号");
  result = ui.render(state([account("go", "opencode-go")]));
  expect(ui.elements.accountProviderFilter.value).toBe("");
  expect(result).toContain('data-account-id="go"');
  expect(ui.elements.accCount.textContent).toContain("显示 1 / 1 个账号");
  expect(ui.requests).toEqual([]);
});

test("long and hostile supplier option values and labels are escaped", async () => {
  const ui = mount();
  const hostile = '\"><img src=x onerror="alert(1)">&\'' + "长".repeat(160);
  runInContext("isPoolAcct = function(){ return true; }", ui.context);
  expect(runInContext('isPoolAcct({integration:"hostile"})', ui.context)).toBe(true);
  ui.render(state([account("bad", hostile), account("normal", "opencode-go")]));
  const options = String(ui.elements.accountProviderFilter.innerHTML);
  expect(options).toContain("&quot;&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;");
  expect(options).not.toContain('<img src=x onerror="alert(1)">');
  expect(options).toContain('<option value="opencode-go">OpenCode Go</option>');
  ui.elements.accountProviderFilter.value = hostile;
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  expect(ui.elements.accountProviderFilter.value).toBe(hostile);
  expect(ui.elements.accounts.innerHTML).toContain("&quot;&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(ui.elements.accounts.innerHTML).not.toContain('<img src=x onerror="alert(1)">');
  expect(ui.elements.accounts.innerHTML).not.toContain('data-account-id="normal"');
  expect(ui.elements.accCount.textContent).toContain("显示 1 / 2 个账号");
  expect(ui.requests).toEqual([]);
});

test("supplier filter labels are localized", () => {
  const ui = mount("en");
  ui.render(state([account("go", "opencode-go")]));
  expect(ui.elements.accountProviderLabel.textContent).toBe("Provider");
  expect(ui.elements.accountProviderFilter.innerHTML).toContain('<option value="">All providers</option>');
  expect(ui.elements.accCount.textContent).toContain("Showing 1 / 1 accounts");
});

test("fourteen synthetic accounts become compact, ordered supplier groups with folded windows", () => {
  const integrations = ["zai", "opencode-go", "minimax", "chatgpt", "opendesign", "commandcode", "ollama"];
  const accounts = Array.from({ length: 14 }, (_, i) => account(`a${i}`, integrations[i % integrations.length]));
  const result = mount().render(state(accounts));
  expect((result.match(/class="account-row"/g) || []).length).toBe(14);
  expect((result.match(/class="account-group"/g) || []).length).toBe(7);
  expect(result.indexOf("OpenCode Go")).toBeLessThan(result.indexOf("Z.ai"));
  expect(result).not.toContain('class="card acc"');
  for (let i = 0; i < 14; i++) {
    const row = accountRow(result, `a${i}`);
    expect(row).toContain(`合成账号 a${i}`);
    expect(row).toContain('<details class="account-details"');
    expect((row.match(/class="account-window"/g) || []).length).toBe(3);
  }
});

test("availability, quota and an untimed historical error remain separate", () => {
  const a = account("separate", "opencode-go", {
    lastError: "HTTP 429 (old)",
    usage: usage(0.1, 0.3, 0.99),
    lastUsed: 1700000000000,
  });
  const row = accountRow(mount().render(state([a])), "separate");
  expect(row).toContain("可用性未知");
  expect(row).toContain("状态：无已知异常");
  expect(row).toContain("状态时间未记录");
  expect(row).toContain("月已用 99.0%");
  expect(row).toContain("额度采集");
  expect(row).toContain("最近使用");
  expect(row).toContain("历史错误 · 时间未记录");
  expect(row.indexOf("HTTP 429 (old)")).toBeGreaterThan(row.indexOf('<details class="account-details"'));
  expect(row).not.toContain('class="account-status bad"');
});

test("missing data is unknown rather than zero and measured zero is not a green health claim", () => {
  const absent = account("missing", "zai", { usage: null, pressure: 0, lastError: null });
  const zero = account("zero", "zai", { usage: usage(0, null, null), pressure: 0 });
  const result = mount().render(state([absent, zero]));
  const missingRow = accountRow(result, "missing"),
    zeroRow = accountRow(result, "zero");
  expect(missingRow).toContain("可用性未知");
  expect(missingRow).toContain("额度未知");
  expect(missingRow).not.toContain("0.0%");
  expect(zeroRow).toContain("5小时已用 0.0%");
  expect(zeroRow).toContain("可用性未知");
  expect(zeroRow).not.toContain('class="account-status ok"');
});

test("OpenDesign source normal means no known issue, not verified upstream availability", () => {
  const normal = account("od-normal", "opendesign", {
    usage: null,
    status: "正常",
    lastError: "HTTP 524 (historical)",
  });
  const cooling = account("od-cooling", "opendesign", { usage: null, status: "冷却中", cooldownLeftMs: 90000 });
  const unknown = account("od-unknown", "opendesign", { usage: null, status: "未知" });
  const markup = mount().render(state([normal, cooling, unknown]));
  const normalRow = accountRow(markup, "od-normal");
  expect(normalRow).toContain('class="account-status"><div class="account-primary">无已知异常</div>');
  expect(normalRow).toContain("上游可用性未验证");
  expect(normalRow).toContain("额度未知");
  expect(normalRow).toContain("历史错误 · 时间未记录");
  expect(normalRow).toContain("HTTP 524 (historical)");
  expect(accountRow(markup, "od-cooling")).toContain('class="account-primary">冷却中</div>');
  expect(accountRow(markup, "od-unknown")).toContain('class="account-primary">可用性未知</div>');
});

test("OpenDesign official usage entry is visible without sensitive query parameters", () => {
  const markup = mount().render(state([account("od-link", "opendesign", { usage: null }), account("z-link", "zai")]));
  const row = accountRow(markup, "od-link"),
    other = accountRow(markup, "z-link");
  expect(row).toContain('href="https://open-design.ai/cloud/dashboard"');
  expect(row).toContain('href="https://open-design.ai/zh/help/billing/"');
  expect(row).toContain('target="_blank" rel="noopener noreferrer"');
  expect(row).toContain("选择工作空间 → Usage（用量）");
  expect(other).not.toContain("https://open-design.ai/cloud/dashboard");
  const english = accountRow(mount("en").render(state([account("od-en", "opendesign", { usage: null })])), "od-en");
  expect(english).toContain("Select workspace → Usage");
  expect(english).toContain("https://open-design.ai/cloud/dashboard");
});

test("OpenDesign historical synthetic zero is not displayed as measured quota", () => {
  const a = account("od-old", "opendesign", {
    status: "冷却中",
    cooldownLeftMs: 90000,
    lastError: "HTTP 402 (historical)",
    usage: { ...usage(0, 0, 0), ts: 1700000000000 },
    history: [{ ts: 1700000000000, rolling: 0, weekly: 0, monthly: 0 }],
  });
  const row = accountRow(mount().render(state([a], { now: 1700000001000 })), "od-old");
  expect(row).toContain("额度未知");
  expect(row).toContain("此接入暂未支持套餐用量查询");
  expect(row).toContain("额度采集时间未记录");
  expect(row).toContain("冷却中");
  expect(row).toContain("历史错误 · 时间未记录");
  expect(row).toContain("HTTP 402 (historical)");
  expect(row).not.toContain("0.0%");
  expect(row).not.toContain("account-curve");
});

test("fresh measured values and zero remain visible, missing windows and expired snapshots are unknown", () => {
  const ts = 1700000000000;
  const fresh = account("fresh", "zai", { usage: usage(0, 0.27, null) });
  const stale = account("stale", "zai", { usage: { ...usage(0.45, 0, null), ts: ts - 86400001 } });
  const markup = mount().render(state([fresh, stale], { now: ts }));
  const freshRow = accountRow(markup, "fresh"),
    staleRow = accountRow(markup, "stale");
  expect(freshRow).toContain("周已用 27.0%");
  expect(freshRow).toContain("5小时已用 0.0%");
  expect(freshRow).toContain("月已用 未知");
  expect(staleRow).toContain("额度未知");
  expect(staleRow).toContain("采集已过期");
  expect(staleRow).toContain("额度采集");
  expect(staleRow).not.toContain("45.0%");
  expect(staleRow).not.toContain("0.0%");
});

function usageFixtureConfig(accounts: Data[]): Data {
  return {
    version: 1,
    upstream: { base: "http://127.0.0.1:1" },
    proxy: { host: "127.0.0.1", port: 0 },
    dashboard: { host: "127.0.0.1", port: 0 },
    policy: { switchAt: 0.97, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
    monitor: { pollSec: 45 },
    opencode: { autoActivate: false },
    accounts,
  };
}

const runtimeAccount = (id: string, integration: string) => ({
  id,
  label: id,
  integration,
  key: "synthetic-key",
  enabled: true,
  addedAt: 0,
});

test("restart ignores old OpenDesign synthetic usage without deleting its stored history", async () => {
  const { Runtime } = await import("../src/state");
  const { loadCatalog } = await import("../src/catalog");
  const { latestUsage } = await import("../src/db");
  const cfg = usageFixtureConfig([
    runtimeAccount("od-seed", "opendesign"),
    runtimeAccount("normal-seed", "opencode-go"),
  ]);
  const first = new Runtime(cfg as any, await loadCatalog());
  first.setUsage({ accountId: "od-seed", ...usage(0, 0, 0), ts: Date.now() } as any);
  first.setUsage({ accountId: "normal-seed", ...usage(0.2, 0, 0), ts: Date.now() } as any);
  const restored = new Runtime(cfg as any, await loadCatalog());
  expect(restored.usages.has("od-seed")).toBe(false);
  expect(restored.usages.get("normal-seed")?.rolling.percent).toBe(0.2);
  expect(latestUsage("od-seed")).not.toBeNull();
});

test("state projection hides old OpenDesign synthetic quota and history, not measured provider data", async () => {
  const { Runtime } = await import("../src/state");
  const { loadCatalog } = await import("../src/catalog");
  const { startDashboard } = await import("../src/dashboard");
  const cfg = usageFixtureConfig([
    runtimeAccount("od-projection", "opendesign"),
    runtimeAccount("normal-projection", "opencode-go"),
  ]);
  const rt = new Runtime(cfg as any, await loadCatalog());
  rt.setUsage({ accountId: "od-projection", ...usage(0, 0, 0), ts: Date.now() } as any);
  rt.setUsage({ accountId: "normal-projection", ...usage(0, 0.27, 0.4), ts: Date.now() } as any);
  const dashboard = startDashboard(rt, { hostname: "127.0.0.1", port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${dashboard.server.port}/api/state`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Data;
    const od = data.accounts.find((a: Data) => a.id === "od-projection");
    const normal = data.accounts.find((a: Data) => a.id === "normal-projection");
    expect(od.usage).toBeNull();
    expect(od.history).toEqual([]);
    expect(normal.usage.rolling.percent).toBe(0);
    expect(normal.usage.weekly.percent).toBe(0.27);
    expect(normal.history.length).toBeGreaterThan(0);
  } finally {
    dashboard.stop();
  }
});

test("failed synthetic upstream usage fetch preserves the old snapshot and its timestamp", async () => {
  const { Runtime } = await import("../src/state");
  const { loadCatalog } = await import("../src/catalog");
  const { pollAll } = await import("../src/usage");
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 503 }) });
  const cfg = usageFixtureConfig([runtimeAccount("failed-poll", "opencode-go")]);
  cfg.upstream.base = `http://127.0.0.1:${upstream.port}`;
  const rt = new Runtime(cfg as any, await loadCatalog());
  const old = { accountId: "failed-poll", ...usage(0.45, 0, 0) } as import("../src/types").AccountUsage;
  rt.setUsage(old);
  try {
    const result = (await pollAll(rt)).get("failed-poll");
    expect(result).toEqual({ ok: false, status: 503, error: "HTTP 503" });
    expect(rt.usages.get("failed-poll")).toEqual(old);
  } finally {
    upstream.stop();
  }
});

test("CLI accounts and status do not revive historical OpenDesign synthetic zero", async () => {
  const { Runtime } = await import("../src/state");
  const { loadLocalCatalog } = await import("../src/catalog");
  const { saveConfig } = await import("../src/config");
  const cfg = usageFixtureConfig([runtimeAccount("od-cli", "opendesign"), runtimeAccount("normal-cli", "opencode-go")]);
  await saveConfig(cfg as any);
  const rt = new Runtime(cfg as any, await loadLocalCatalog());
  rt.setUsage({ accountId: "od-cli", ...usage(0, 0, 0), ts: Date.now() } as any);
  rt.setUsage({ accountId: "normal-cli", ...usage(0.42, 0, 0), ts: Date.now() } as any);
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const guard = new URL("./isolated-test-guard.ts", import.meta.url).pathname;
  for (const command of ["accounts", "status"]) {
    for (const json of [true, false]) {
      const p = Bun.spawn([process.execPath, "--preload", guard, cli, command, ...(json ? ["--json"] : [])], {
        cwd: process.cwd(),
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const text = await new Response(p.stdout).text();
      expect(await p.exited).toBe(0);
      if (json) {
        const data = JSON.parse(text);
        const accounts = Array.isArray(data) ? data : data.accounts;
        expect(accounts.find((a: Data) => a.id === "od-cli").usage).toBeNull();
        expect(accounts.find((a: Data) => a.id === "normal-cli").usage.rolling.percent).toBe(0.42);
      } else {
        const odLine = text.split("\n").find((line) => line.trimStart().startsWith("od-cli ")) || "";
        expect(odLine).toContain("无数据");
        expect(odLine).not.toContain("0.0%");
      }
    }
  }
});

test("dashboard route recommendation labels OpenDesign pressure as unknown", async () => {
  const from = script.indexOf("function refreshBestRoute(){");
  const to = script.indexOf("var refreshing = false;", from);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  const card = { innerHTML: "" };
  const best = {
    provider: "opendesign",
    providerName: "OpenDesign",
    kind: "plan",
    name: "Synthetic",
    accountLabel: "Synthetic",
    reason: "reason",
    window: "无分时",
    nextChange: "无分时切换",
    pressure: 0,
    quality: 0.8,
    reliability: 0.9,
    latencyMs: 10,
    costPerM: 1,
  };
  const context = createContext({
    document: { getElementById: () => card },
    fetch: async () => ({ json: async () => ({ best }) }),
    osLang: "zh",
    osT: (zh: string) => zh,
    esc: String,
    pct: (n: number) => (n * 100).toFixed(1) + "%",
    usd: () => "$1",
  });
  runInContext("var routeRefreshing=false;\n" + script.slice(from, to) + "\nrefreshBestRoute();", context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(card.innerHTML).toContain("压力 未知");
  expect(card.innerHTML).not.toContain("压力 0.0%");
});

test("routes page and preview do not present synthetic OpenDesign pressure as measured zero", async () => {
  const { routesPage } = await import("../src/routes");
  const routeScript = [...routesPage().matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]!)
    .find((text) => text.includes("function previewReason(value)"));
  if (!routeScript) throw new Error("routes script missing");
  const start = routeScript.indexOf("function esc(s)"),
    end = routeScript.indexOf("function load(){", start);
  if (start < 0 || end < start) throw new Error("routes script boundaries missing");
  const elements: Data = {},
    listeners: Data = {};
  const document = {
    querySelectorAll: () => [],
    getElementById(id: string) {
      if (!elements[id])
        elements[id] = {
          innerHTML: "",
          textContent: "",
          value: "",
          options: [],
          addEventListener: (event: string, fn: unknown) => {
            listeners[`${id}:${event}`] = fn;
          },
        };
      return elements[id];
    },
  };
  const candidate = (provider: string, providerName: string) => ({
    provider,
    providerName,
    name: providerName,
    kind: "plan",
    available: true,
    pressure: 0,
    quality: 0.8,
    reliability: 0.9,
    samples: 2,
    costPerM: 1,
    window: "无分时",
    nextChange: "无分时切换",
    reason: "reason",
  });
  const preview = {
    selectedRoute: "opendesign",
    rows: ["opendesign", "zai"].map((route) => ({
      route,
      available: true,
      reasons: [],
      selectionReason: "least-pressure",
      selectedAccount: route,
      accounts: [{ id: route, label: route, reason: "ok", pressure: 0 }],
      score: null,
      samples: 0,
    })),
  };
  const context = createContext({
    document,
    URLSearchParams,
    osLang: "zh",
    osT: (zh: string) => zh,
    fetch: async () => ({ ok: true, json: async () => preview }),
  });
  runInContext(routeScript.slice(start, end), context);
  (context as Data).fixture = {
    now: 1700000000000,
    timezone: "UTC",
    proxyPort: 1,
    base: { usdPerMillion: 1 },
    best: candidate("opendesign", "OpenDesign"),
    candidates: [candidate("opendesign", "OpenDesign"), candidate("zai", "Z.ai")],
    providers: [],
    plans: [],
    codingAutoOrder: ["opendesign", "zai"],
  };
  runInContext("render(fixture)", context);
  const [odRow, zaiRow] = String(elements.candidateRows.innerHTML).split("</tr>");
  expect(elements.bestSub.textContent).toContain("压力 未知");
  expect(odRow).toContain("未知");
  expect(odRow).not.toContain("width:0%");
  expect(zaiRow).toContain("0.0%");
  listeners["previewRun:click"]();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const [odPreview, zaiPreview] = String(elements.previewRows.innerHTML).split("</tr>");
  expect(odPreview).toContain("未知");
  expect(odPreview).not.toContain("0.0%");
  expect(zaiPreview).toContain("0.0%");
});

test("manual preference and last policy selection are not called the current account", () => {
  const forced = account("forced"),
    selected = account("selected");
  const result = mount().render(
    state([forced, selected], { current: { forcedAccountId: "forced" }, preferredAccountId: "selected" }),
  );
  expect(accountRow(result, "forced")).toContain("配置首选");
  expect(accountRow(result, "forced")).toContain("取消首选");
  expect(accountRow(result, "selected")).toContain("策略上次选择");
  expect(result).not.toContain("当前使用");
  expect(result).not.toContain("当前账号");
});

test("long and hostile names and errors are escaped; masked credentials are never displayed", () => {
  const badName = '<img src=x onerror="alert(1)">超长账号' + "长".repeat(120);
  const id = `long-${"a".repeat(160)}`;
  const a = account(id, "zai", { label: badName, lastError: "<script>alert(7)</script> HTTP 429" });
  const result = mount().render(state([a]));
  expect(result).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(result).toContain("&lt;script&gt;alert(7)&lt;/script&gt;");
  expect(result).not.toContain('<img src=x onerror="alert(1)">');
  expect(result).not.toContain("<script>alert(7)</script>");
  expect(result).not.toContain("sk-DO-NOT-SHOW");
});

test("existing selectors, usable-only filtering and account action payloads are preserved", async () => {
  expect(html).toContain('id="accounts"');
  expect(html).toContain('id="showAllAccounts" checked');
  const id = `id-'\"<&-${"x".repeat(80)}`;
  const active = account(id, "opencode-go", { cooldownLeftMs: 90000, status: "冷却中", plan: "opencode-go" });
  const disabled = account("disabled", "zai", { enabled: false, status: "已禁用" });
  const ui = mount();
  const result = ui.render(state([active, disabled]));
  expect(result).toContain("已禁用");
  expect(ui.render(state([active, disabled]), false)).not.toContain("合成账号 disabled");
  ui.render(state([active, disabled]));
  ui.elements.accountProviderFilter.value = "opencode-go";
  await invoke(ui.context, handler(html, "accountProviderChanged("));
  const filtered = ui.elements.accounts.innerHTML;
  expect(filtered).not.toContain("合成账号 disabled");
  await invoke(ui.context, handler(filtered, "setPlan("), "opencode-plus");
  await invoke(ui.context, handler(filtered, "forceAcct("));
  await invoke(ui.context, handler(filtered, "clearCooldown("));
  await invoke(ui.context, handler(filtered, "delAcct("));
  expect(ui.requests).toEqual([
    { url: `/api/accounts/${encodeURIComponent(id)}`, method: "POST", body: { plan: "opencode-plus" } },
    { url: "/api/accounts/force", method: "POST", body: { accountId: id } },
    { url: `/api/accounts/${encodeURIComponent(id)}`, method: "POST", body: { clearCooldown: true } },
    { url: `/api/accounts/${encodeURIComponent(id)}`, method: "DELETE", body: undefined },
  ]);
});

test("quota limit and balance do not invent usage and malformed reset times are unknown", () => {
  const limited = account("limited", "zai", {
    usage: {
      ts: 0,
      rolling: { percent: 0, status: "rate-limited", resetsAt: "not-a-date" },
      weekly: null,
      monthly: null,
    },
  });
  const balance = account("balance", "deepseek-api", {
    usage: { ts: 0, balance: { currency: "CNY", total: 12.5, available: true } },
  });
  const result = mount().render(state([limited, balance]));
  const limitRow = accountRow(result, "limited");
  expect(limitRow).toContain("5小时已用 0.0% · 限流");
  expect(limitRow).toContain("额度采集时间未记录");
  expect(limitRow).toContain("重置：未记录");
  expect(limitRow).not.toContain("Invalid Date");
  expect(accountRow(result, "balance")).toContain("余额 CNY 12.50");
});

test("expanded details survive a refresh and error credentials are redacted", () => {
  const ui = mount();
  ui.elements.accounts.querySelectorAll = () => [{ parentElement: { getAttribute: () => "open" } }];
  const result = ui.render(
    state([account("open", "zai", { lastError: "HTTP 429 Authorization: Bearer secret-value sk-abcdefgh" })]),
  );
  expect(accountRow(result, "open")).toContain('<details class="account-details" open>');
  expect(result).not.toContain("secret-value");
  expect(result).not.toContain("sk-abcdefgh");
  expect(result).toContain("[hidden]");
});

test("English account rendering retains unknown and preference distinctions", () => {
  const result = mount("en").render(
    state([account("english", "zai", { usage: null, lastError: "HTTP 429" })], {
      current: { forcedAccountId: "english" },
    }),
  );
  expect(result).toContain("Availability unknown");
  expect(result).toContain("Quota unknown");
  expect(result).toContain("Configured preference");
  expect(result).toContain("Historical error · time not recorded");
  expect(result).not.toContain("Current account");
});

test("account layout includes a narrow, wrapping presentation without removing S1", () => {
  expect(html).toContain('id="routeOverviewContent"');
  expect(html).toContain('id="route-overview-script"');
  expect(html).toContain(".account-row");
  const gridRule = html.match(/\.account-column-heads, \.account-row\s*\{([^}]+)\}/)?.[1] || "";
  expect((gridRule.match(/minmax\(0,/g) || []).length).toBe(5);
  expect(html).toMatch(/@media\s*\(max-width:\s*840px\)/);
  expect(html).toContain("overflow-wrap:anywhere");
});
