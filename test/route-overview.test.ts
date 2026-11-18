import { afterAll, beforeAll, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { Config } from "../src/types";
import { loadLocalCatalog } from "../src/catalog";
import { getDb } from "../src/db";
import { startDashboard } from "../src/dashboard";
import { Runtime } from "../src/state";

type Data = Record<string, any>;
type Fetcher = (path: string) => Promise<Response>;

const config: Config = {
  version: 1,
  upstream: { base: "http://127.0.0.1:1" },
  proxy: { host: "127.0.0.1", port: 0 },
  dashboard: { host: "127.0.0.1", port: 0 },
  policy: { switchAt: 0.97, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
  monitor: { pollSec: 45 },
  opencode: { autoActivate: false },
  accounts: [{ id: "s1-account", label: "合成账号 A", integration: "opencode-go", key: "never-show-this-key", enabled: true, addedAt: 0 }],
};
let base = "";
let stop: () => void;

beforeAll(async () => {
  const rt = new Runtime(config, await loadLocalCatalog());
  const dash = startDashboard(rt, { port: 0 });
  base = `http://127.0.0.1:${dash.server.port}`;
  stop = () => dash.stop();
});
afterAll(() => stop?.());

async function page(path: string): Promise<string> {
  return (await fetch(base + path)).text();
}

function mount(html: string, fetcher: Fetcher, lang = "zh", pathname = "/") {
  const match = html.match(/<script id="route-overview-script">([\s\S]*?)<\/script>/);
  expect(match).not.toBeNull();
  if (!match) throw new Error("route overview browser script missing");
  const content = { innerHTML: "", textContent: "" };
  const meta = { innerHTML: "", textContent: "" };
  let click: () => void = () => { throw new Error("refresh not bound"); };
  const refresh = { addEventListener(name: string, fn: () => void) { if (name === "click") click = fn; }, textContent: "", disabled: false };
  const elements: Data = { routeOverviewContent: content, routeOverviewMeta: meta, routeOverviewRefresh: refresh };
  for (const id of ["s1StatsSummary", "s1AccountsSummary", "s1AdviceSummary", "s1ModelsSummary", "s1BindingsSummary", "s1HistorySummary", "s1PrioritySummary", "s1CapabilitiesSummary", "s1PreviewSummary", "s1AdvancedSummary", "s1RoutesTitle", "s1RoutesSubtitle"]) {
    if (html.includes(`id="${id}"`)) elements[id] = { textContent: "" };
  }
  const document = { getElementById(id: string) { return elements[id] ?? null; } };
  runInNewContext(match[1]!, { document, location: { pathname }, fetch: fetcher, osT: (zh: string, en: string) => lang === "en" ? en : zh, osLang: lang, URLSearchParams, Date, Intl, Number, String, Array, Object, Math, isFinite, encodeURIComponent, Promise });
  return { content, meta, elements, click: () => click() };
}

async function until(predicate: () => boolean) {
  const end = Date.now() + 2500;
  while (!predicate() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(predicate()).toBe(true);
}

function response(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function mockFetch(list: Data, detail: Data, accounts: Data[] = []): Fetcher {
  return async (path) => path.startsWith("/api/traces?id=") ? response(detail) : path.startsWith("/api/traces") ? response(list) : response({ accounts });
}

const trace = (id: string, overrides: Data = {}) => ({ id, started_at: 1600000000000, state: "complete", status: 200, duration_ms: 1500, path: "/v1/messages", ...overrides });

test("both pages render the same actual API trace, 400 and its own attempt chain", async () => {
  const db = getDb();
  const now = Date.now();
  const insert = db.query("INSERT INTO request_traces (id,started_at,path,state,status,duration_ms,attempts) VALUES (?,?,?,?,?,?,?)");
  insert.run("s1-older", now - 3000, "/v1/messages", "complete", 200, 100, 1);
  insert.run("s1-failed", now - 2000, "/v1/messages", "complete", 400, 1200, 2);
  insert.run("s1-active", now - 1000, "/v1/messages", "active", null, null, 1);
  const attempt = db.query("INSERT INTO request_attempts (trace_id,ordinal,started_at,provider,model,account_id,header_status,failure_scope,failure_reason) VALUES (?,?,?,?,?,?,?,?,?)");
  attempt.run("s1-older", 1, now - 3000, "other-provider", "other-model", "other-account", 200, null, null);
  attempt.run("s1-failed", 1, now - 1900, "first-provider", "first-model", "s1-account", 429, "account", "HTTP 429");
  attempt.run("s1-failed", 2, now - 1800, "final-provider", "actual-model", "s1-account", 400, "request", "HTTP 400");
  const actual: Fetcher = (path) => fetch(base + path);
  for (const path of ["/", "/routes"]) {
    const ui = mount(await page(path), actual);
    await until(() => ui.content.innerHTML.includes("s1-failed"));
    const text = ui.content.innerHTML;
    expect(text).toContain("失败 · HTTP 400");
    expect(text).toContain("final-provider");
    expect(text).toContain("actual-model");
    expect(text).toContain("合成账号 A");
    expect(text).toContain("first-provider");
    expect(text).toContain("HTTP 429");
    expect(text).not.toContain("上游 HTTP 429 · HTTP 429");
    expect(text).toContain("查看详情与尝试链");
    expect(text.split("<details")[0]).toContain("2 次尝试");
    expect(text.split("<details")[0]).toContain("客户端验收未知");
    expect(text).not.toContain("other-provider");
    expect(text).not.toContain("other-model");
    expect(text).not.toContain("never-show-this-key");
  }
});

test("overview separates transport from HTTP outcome and does not guess missing selection or fallback reasons", async () => {
  const html = await page("/routes");
  const t = trace("observed-failure", { status: 400 });
  const attempts = [
    { ordinal: 1, started_at: t.started_at, provider: "first-provider", model: "first-model", account_id: "first-account", header_status: 429, failure_reason: "HTTP 429" },
    { ordinal: 2, started_at: t.started_at + 50, provider: "last-provider", model: "last-model", account_id: "last-account", header_status: 400, failure_reason: "HTTP 400" },
  ];
  const ui = mount(html, mockFetch({ traces: [t] }, { traces: [t], attempts, usage: null }));
  await until(() => ui.content.innerHTML.includes("observed-failure"));
  const text = ui.content.innerHTML;
  expect(text).toContain("传输：已结束");
  expect(text).toContain("响应：失败 · HTTP 400");
  expect(text).toContain("未记录选择原因");
  expect(text).toContain("是否回退：未知（未记录）");
  expect(text).toContain("尝试链（观察记录）");
  expect(text).toContain("first-provider / first-model");
  expect(text).toContain("last-provider / last-model");
  expect(text).toContain("HTTP 429");
  expect(text).not.toContain("complete 400");
});

test("overview distinguishes HTTP 200 from unknown client acceptance", async () => {
  const t = trace("observed-200");
  const ui = mount(await page("/"), mockFetch({ traces: [t] }, { traces: [t], attempts: [], usage: null }));
  await until(() => ui.content.innerHTML.includes("observed-200"));
  expect(ui.content.innerHTML).toContain("传输：已结束");
  expect(ui.content.innerHTML).toContain("响应：HTTP 200");
  expect(ui.content.innerHTML).toContain("客户端验收未知");
  expect(ui.content.innerHTML).not.toContain("成功 · HTTP 200");
});

test("request log renders transport and response separately for 400 and 200", async () => {
  const html = await page("/requests");
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((match) => match[1]!).find((text) => text.includes("function loadTraces()"));
  expect(script).toBeDefined();
  if (!script) throw new Error("request trace script missing");
  const source = script.split("document.getElementById('traceRows').addEventListener")[0]!;
  const elements: Data = { traceTitle: {}, traceHead: {}, traceSummary: {}, traceRows: { innerHTML: "" } };
  const document = { getElementById(id: string) { return elements[id] ?? null; } };
  const traces = [trace("log400", { status: 400 }), trace("log200", { status: 200 }), trace("log-unended", { state: "active", status: null })];
  runInNewContext(source + "\nloadTraces();", { document, fetch: async () => response({ traces, totals: { logical_requests: 2, upstream_attempts: 2 } }), osT: (zh: string) => zh, osLang: "zh", Date, Number, String, Array, Object, Math, isFinite, isNaN, encodeURIComponent, Promise });
  await until(() => elements.traceRows.innerHTML.includes("log200"));
  const rows: string[] = elements.traceRows.innerHTML.split("</tr>");
  const failed = rows.find((row) => row.includes("log400")) ?? "";
  const unknown = rows.find((row) => row.includes("log200")) ?? "";
  const unended = rows.find((row) => row.includes("log-unended")) ?? "";
  expect(unended).toContain("传输：结束状态未知");
  expect(unended).toContain("响应：未记录");
  expect(unended).not.toContain("进行中");
  expect(failed).toContain("传输：已结束");
  expect(failed).toContain("响应：失败 · HTTP 400");
  expect(failed).not.toContain("complete 400");
  expect(unknown).toContain("传输：已结束");
  expect(unknown).toContain("响应：HTTP 200");
  expect(unknown).toContain("客户端验收未知");
  expect(unknown).not.toContain("成功 · HTTP 200");
});

test("the index.html dashboard alias loads the same trace view", async () => {
  const t = trace("index-alias");
  const ui = mount(await page("/index.html"), mockFetch({ traces: [t] }, { traces: [t], attempts: [], usage: null }), "zh", "/index.html");
  await until(() => ui.content.innerHTML.includes("index-alias"));
});

test("empty list and active-only list do not pretend there is no history or a live route", async () => {
  const html = await page("/");
  for (const list of [{ traces: [] }, { traces: [trace("stale-active", { state: "active" })] }]) {
    const ui = mount(html, mockFetch(list, {}));
    await until(() => ui.content.innerHTML.includes("暂无可展示的已结束追踪"));
    expect(ui.content.innerHTML).not.toContain("正在使用");
    expect(ui.content.innerHTML).not.toContain("stale-active");
  }
});

test("200 means response ended, missing fields stay unknown, and usage is not fabricated", async () => {
  const html = await page("/");
  const t = trace("empty-fields");
  const ui = mount(html, mockFetch({ traces: [t] }, { traces: [t], attempts: [], usage: { inputTokens: null, outputTokens: null, completeness: "unknown", provenance: "unknown" } }));
  await until(() => ui.content.innerHTML.includes("empty-fields"));
  expect(ui.content.innerHTML).toContain("传输：已结束");
  expect(ui.content.innerHTML).toContain("响应：HTTP 200");
  expect(ui.content.innerHTML).toContain("未记录尝试");
  expect(ui.content.innerHTML).toContain("未记录");
  expect(ui.content.innerHTML).toContain("客户端验收未知");
  expect(ui.content.innerHTML).not.toContain("输入 0");
  expect(ui.content.innerHTML).not.toContain("成功 · HTTP 200");
});

test("new disclosure labels and request status follow the selected English locale", async () => {
  const t = trace("english-trace", { status: 400 });
  const fetcher = mockFetch({ traces: [t] }, { traces: [t], attempts: [], usage: null });
  const home = mount(await page("/"), fetcher, "en");
  const routes = mount(await page("/routes"), fetcher, "en");
  await until(() => routes.content.innerHTML.includes("english-trace"));
  expect(home.elements.s1AccountsSummary?.textContent).toBe("Accounts and management");
  expect(routes.elements.s1PrioritySummary?.textContent).toBe("Route priority and saving");
  expect(routes.elements.s1PreviewSummary?.textContent).toBe("Route preview (read-only, not an actual request)");
  expect(routes.content.innerHTML).toContain("Transport: ended");
  expect(routes.content.innerHTML).toContain("Response: failed · HTTP 400");
  expect(routes.content.innerHTML).toContain("Selection reason not recorded");
  expect(routes.content.innerHTML).toContain("Fallback: unknown (not recorded)");
});

test("failed streams and cancellation are not presented as HTTP 200 success, nor ambiguous usage summed", async () => {
  const html = await page("/");
  for (const [state, expected] of [["failed", "传输：失败"], ["cancelled", "传输：已取消"]]) {
    const t = trace(`case-${state}`, { state });
    const detail = { traces: [t], attempts: [{ ordinal: 1, provider: "p", model: "m", header_status: 200, failure_reason: "stream interrupted" }], usage: { inputTokens: 98765, outputTokens: 45678, completeness: "ambiguous", provenance: "estimated" } };
    const ui = mount(html, mockFetch({ traces: [t] }, detail));
    await until(() => ui.content.innerHTML.includes(t.id));
    expect(ui.content.innerHTML).toContain(expected);
    expect(ui.content.innerHTML).toContain("响应：HTTP 200");
    expect(ui.content.innerHTML).toContain("归属不明确");
    expect(ui.content.innerHTML).not.toContain("98,765");
    expect(ui.content.innerHTML).not.toContain("成功 · HTTP 200");
  }
});

test("old timestamp is visible and failed refresh retains data with last successful query time", async () => {
  const html = await page("/routes");
  const t = trace("old-request");
  let fail = false;
  const normal = mockFetch({ traces: [t] }, { traces: [t], attempts: [], usage: null });
  const ui = mount(html, (path) => fail && path === "/api/traces" ? Promise.resolve(response({}, 503)) : normal(path));
  await until(() => ui.content.innerHTML.includes("old-request"));
  expect(ui.content.innerHTML).toContain("2020");
  expect(ui.meta.textContent).toContain("上次查询");
  fail = true;
  ui.click();
  await until(() => ui.meta.textContent.includes("刷新失败"));
  expect(ui.meta.textContent).toContain("上次查询");
  expect(ui.content.innerHTML).toContain("old-request");
});

test("failed or mismatched APIs do not render an unrelated trace as the selected request", async () => {
  const html = await page("/");
  const bad = mount(html, async (path) => path === "/api/traces" ? response({}, 503) : response({ accounts: [] }));
  await until(() => bad.content.innerHTML.includes("读取失败"));
  expect(bad.content.innerHTML).not.toContain("暂无可展示的已结束追踪");
  const a = trace("selected-a");
  const b = trace("unrelated-b");
  const mismatch = mount(html, mockFetch({ traces: [a] }, { traces: [b], attempts: [{ ordinal: 1, provider: "wrong-provider" }] }));
  await until(() => mismatch.content.innerHTML.includes("读取失败"));
  expect(mismatch.content.innerHTML).not.toContain("wrong-provider");
});

test("slow older response cannot replace a newer refresh or mix usage from another request", async () => {
  const html = await page("/");
  const a = trace("older-a"), b = trace("newer-b", { started_at: 1600000001000 });
  let listCount = 0;
  let resolveA!: (r: Response) => void;
  const pendingA = new Promise<Response>((resolve) => { resolveA = resolve; });
  const ui = mount(html, async (path) => {
    if (path === "/api/traces") return response({ traces: [++listCount === 1 ? a : b] });
    if (path === "/api/traces?id=older-a") return pendingA;
    if (path === "/api/traces?id=newer-b") return response({ traces: [b], attempts: [{ ordinal: 1, provider: "provider-b", model: "model-b", account_id: "account-b", header_status: 200 }], usage: { inputTokens: 222, outputTokens: 12, provenance: "estimated", completeness: "unknown" } });
    return response({ accounts: [] });
  });
  await until(() => listCount === 1);
  ui.click();
  await until(() => ui.content.innerHTML.includes("newer-b"));
  resolveA(response({ traces: [a], attempts: [{ ordinal: 1, provider: "provider-a", model: "model-a" }], usage: { inputTokens: 999, provenance: "estimated", completeness: "unknown" } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ui.content.innerHTML).toContain("provider-b");
  expect(ui.content.innerHTML).toContain("222");
  expect(ui.content.innerHTML).toContain("估算");
  expect(ui.content.innerHTML).not.toContain("provider-a");
  expect(ui.content.innerHTML).not.toContain("999");
});
