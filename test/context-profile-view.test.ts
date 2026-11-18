import { expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { runInNewContext } from "node:vm";

// This runs before importing application code, even when Bun is invoked without the preloader.
const root = process.env.OPENSELECT_TEST_ROOT;
if (!root || realpathSync(process.cwd()) !== realpathSync(root)) throw new Error("isolated synthetic cwd required");
const isolated = (path: string | undefined) => !!path && realpathSync(path).startsWith(realpathSync(root) + sep);
for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "CODEX_HOME"]) {
  if (!isolated(process.env[key])) throw new Error(`isolated ${key} required`);
}
if (!process.env.OPENSELECT_DB_PATH || !isolated(dirname(resolve(process.env.OPENSELECT_DB_PATH)))) throw new Error("isolated DB required");
for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY"]) {
  if (process.env[key]) throw new Error(`credential ${key} must be absent`);
}
for (const path of [resolve(process.env.HOME!, ".codex/auth.json"), resolve(process.env.CODEX_HOME!, "auth.json")]) {
  if (existsSync(path)) throw new Error("credential file must be absent");
}
const { ROUTE_OVERVIEW_SCRIPT, ROUTE_OVERVIEW_CSS } = await import("../src/route_overview");

type Data = Record<string, any>;
type Fetcher = (path: string) => Promise<Response>;
const trace = (id: string, started_at = 1600000000000) => ({ id, started_at, state: "complete", status: 200, duration_ms: 1200, path: "/v1/messages" });
const response = (data: unknown) => Response.json(data);
const measured = (count: number, utf8Bytes: number) => ({ count, utf8Bytes, estimatedTokens: Math.ceil(utf8Bytes / 4) });
const fixture = () => ({
  scope: "submitted_input_only", protocol: "messages", coverage: "visible_input_only",
  references: { previousResponse: false, conversation: false, cachedContent: false, itemReferences: 0 },
  parts: {
    system: measured(1, 101), developer: measured(2, 202), user: measured(3, 303), assistant: measured(4, 404),
    toolCalls: measured(5, 505), toolResults: measured(6, 606), toolDefinitions: measured(7, 707),
    images: { count: 8, utf8Bytes: null, encodedCharacters: 808, unmeasuredCount: 8, estimatedTokens: null },
    thinkingOpaque: { count: 9, utf8Bytes: 909, encodedCharacters: 910, unmeasuredCount: 2, estimatedTokens: null },
    unknown: { count: 10, utf8Bytes: 1001, unmeasuredCount: 3, estimatedTokens: null },
  },
  estimate: { method: "utf8_value_bytes_div_4", estimated: true, utf8Bytes: 2828, tokens: 707, excluded: ["json_structure", "images", "thinkingOpaque", "unknown", "server_history", "unrecognized_fields"] },
  billing: null,
});
function mount(fetcher: Fetcher, lang = "zh") {
  const script = ROUTE_OVERVIEW_SCRIPT.match(/<script id="route-overview-script">([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("route overview script missing");
  const content = { innerHTML: "" }, meta = { textContent: "" };
  let click: () => void = () => { throw new Error("refresh not bound"); };
  const refresh = { textContent: "", addEventListener(name: string, fn: () => void) { if (name === "click") click = fn; } };
  const elements: Data = { routeOverviewContent: content, routeOverviewMeta: meta, routeOverviewRefresh: refresh };
  const document = { getElementById(id: string) { return elements[id] ?? null; } };
  runInNewContext(script, { document, location: { pathname: "/routes" }, fetch: fetcher, osT: (zh: string, en: string) => lang === "en" ? en : zh, osLang: lang, Date, Intl, Number, String, Array, Object, Math, isFinite, isNaN, encodeURIComponent, Promise });
  return { content, meta, click: () => click() };
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 2000;
  while (!predicate() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  expect(predicate()).toBe(true);
}
async function renderProfile(profile: unknown, extra: Data = {}, lang = "zh") {
  const t = trace("test-trace"), paths: string[] = [];
  const ui = mount(async (path) => {
    paths.push(path);
    if (path === "/api/traces") return response({ traces: [t] });
    if (path === "/api/state?view=dashboard") return response({ accounts: [] });
    if (path === "/api/traces?id=test-trace") return response({ traces: [t], attempts: [], usage: null, contextProfile: profile, ...extra });
    throw new Error(`unexpected fetch: ${path}`);
  }, lang);
  await until(() => ui.content.innerHTML.includes("test-trace"));
  return { html: ui.content.innerHTML, paths };
}
function row(html: string, label: string) {
  return (html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? []).find((line) => line.includes(`>${label}</th>`)) ?? "";
}

test("shows only the selected request profile inside a nested disclosure without another API call", async () => {
  const { html, paths } = await renderProfile(fixture());
  expect(html).toContain("查看详情与尝试链");
  expect(html).toContain("上下文构成");
  expect(html.indexOf("上下文构成")).toBeGreaterThan(html.indexOf("查看详情与尝试链"));
  expect(html.match(/<details\b/g)?.length).toBe(2);
  expect(paths.sort()).toEqual(["/api/state?view=dashboard", "/api/traces", "/api/traces?id=test-trace"].sort());
  expect(html).toContain("本次可见输入，不等于完整会话/服务端历史");
});

test("labels role messages, tool blocks, images, opaque and unknown with their own numeric measurements", async () => {
  const { html } = await renderProfile(fixture());
  for (const [label, count, size] of [
    ["系统指令/消息", "1", "101"], ["开发者消息", "2", "202"], ["用户消息", "3", "303"], ["助手消息", "4", "404"],
    ["工具调用", "5", "505"], ["工具结果", "6", "606"], ["工具定义", "7", "707"], ["图片", "8", "808"],
    ["思考/不透明", "9", "909"], ["未知块", "10", "1,001"],
  ]) {
    const line = row(html, label!);
    expect(line).toContain(`<td>${count} 项</td>`);
    expect(line).toContain(size!);
  }
  expect(html).toContain("编码字符");
  expect(html).toContain("未测量");
});

test("qualifies the rough local token estimate and never presents it as billing, cache or a capacity percentage", async () => {
  const { html } = await renderProfile(fixture());
  expect(html).toContain("707");
  expect(html).toContain("估算");
  expect(html).toContain("UTF-8 字节 ÷ 4");
  expect(html).toContain("模型 tokenizer");
  expect(html).toContain("上游计费或缓存");
  expect(html).not.toContain("%");
  expect(html).not.toContain("实际计费：707");
});

test("null or missing profile gives a concise unavailable message and possible causes without fabricated zero rows", async () => {
  for (const p of [null, undefined]) {
    const { html } = await renderProfile(p);
    expect(html).toContain("该请求暂无本进程画像");
    expect(html).toContain("历史请求");
    expect(html).toContain("重启");
    expect(html).toContain("进程分离");
    expect(html).not.toContain("系统指令/消息");
    expect(html).not.toContain("UTF-8 字节 ÷ 4");
  }
});

test("partial profile reports missing numbers instead of filling zeros", async () => {
  const { html } = await renderProfile({ scope: "submitted_input_only", parts: { user: { count: 2 } }, estimate: {} });
  const line = row(html, "用户消息");
  expect(line).toContain("2");
  expect(line).toContain("未记录");
  expect(line).not.toContain("0 字节");
  expect(html).toContain("估算方法未知");
  expect(html).not.toContain("该请求暂无本进程画像");
});

test("unknown estimate methods never expose arbitrary strings or unverified token figures", async () => {
  const p = fixture() as Data;
  p.estimate = { method: '<img src=x onerror="alert(19)">', estimated: true, tokens: 87654321 };
  p.parts.user.estimatedTokens = 87654321;
  const { html } = await renderProfile(p);
  expect(html).toContain("估算方法未知");
  expect(html).not.toContain("87654321");
  expect(html).not.toContain("87,654,321");
  expect(html).not.toContain("onerror");
  expect(html).not.toContain("<img");
});

test("server-side references are labeled as restricted visible scope, without displaying their contents", async () => {
  const p = fixture();
  p.coverage = "visible_input_with_server_reference";
  p.references.previousResponse = true;
  p.references.conversation = true;
  p.references.itemReferences = 2;
  const { html } = await renderProfile(p);
  expect(html).toContain("服务端引用");
  expect(html).toContain("可见范围受限");
  expect(html).toContain("previous_response");
  expect(html).toContain("引用项");
});

test("fixed mappings suppress unknown type and sensitive payload text while existing trace labels remain escaped", async () => {
  const p = fixture() as Data;
  p.protocol = '<script>alert("protocol")</script>';
  p.parts['<img src=x onerror="boom">'] = { count: 33, utf8Bytes: 33 };
  p.parts.user.secret = 'private prompt tool arguments signature ciphertext';
  const t = trace("escape-label");
  const ui = mount(async (path) => path === "/api/traces" ? response({ traces: [t] })
    : path.startsWith("/api/traces?id=") ? response({ traces: [t], attempts: [{ ordinal: 1, provider: '<img src=x onerror="boom">', model: 'a'.repeat(350) + '<script>alert(1)</script>' }], contextProfile: p })
    : response({ accounts: [] }));
  await until(() => ui.content.innerHTML.includes("escape-label"));
  const html = ui.content.innerHTML;
  expect(html).toContain("&lt;img");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain("<script>alert");
  expect(html).not.toContain("private prompt tool arguments signature ciphertext");
  expect(html).not.toContain("protocol");
});

test("a late older detail response cannot replace or leak its profile into the newer request", async () => {
  const a = trace("old-a"), b = trace("new-b", 1600000001000);
  let resolveA!: (r: Response) => void, lists = 0;
  const slow = new Promise<Response>((r) => { resolveA = r; });
  const pa = fixture(), pb = fixture();
  pa.parts.user.utf8Bytes = 111111; pb.parts.user.utf8Bytes = 222222;
  const ui = mount(async (path) => {
    if (path === "/api/traces") return response({ traces: [++lists === 1 ? a : b] });
    if (path === "/api/traces?id=old-a") return slow;
    if (path === "/api/traces?id=new-b") return response({ traces: [b], attempts: [], contextProfile: pb });
    return response({ accounts: [] });
  });
  await until(() => lists === 1);
  ui.click();
  await until(() => ui.content.innerHTML.includes("new-b"));
  resolveA(response({ traces: [a], attempts: [], contextProfile: pa }));
  await new Promise((r) => setTimeout(r, 20));
  expect(ui.content.innerHTML).toContain("222,222");
  expect(ui.content.innerHTML).not.toContain("111,111");
  expect(ui.content.innerHTML).not.toContain("old-a");
});

test("native nested summaries and focus styling support keyboard access and narrow layout", async () => {
  const { html } = await renderProfile(fixture());
  expect(html).toMatch(/<details[^>]*class="[^"]*context-profile/);
  expect(html).toMatch(/<summary[^>]*>上下文构成<\/summary>/);
  expect(html).toMatch(/<table[\s>]/);
  expect(ROUTE_OVERVIEW_CSS).toMatch(/context-profile[^\n]*:focus-visible/);
  expect(ROUTE_OVERVIEW_CSS).toMatch(/\.context-profile__table th, \.context-profile__table td \{[^}]*white-space:\s*normal/);
  expect(ROUTE_OVERVIEW_CSS).toContain("@media (max-width:620px)");
});

test("profile labels and limitations follow the English locale", async () => {
  const { html } = await renderProfile(fixture(), {}, "en");
  expect(html).toContain("Context composition");
  expect(html).toContain("visible input");
  expect(html).toContain("UTF-8 bytes ÷ 4");
  expect(html).toContain("not upstream billing or cache");
});
