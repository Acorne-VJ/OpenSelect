import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-home-chatgpt-"));
process.env.OPENSELECT_DB_PATH = join(process.env.HOME, "chatgpt.sqlite");

const jwt = (p: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(p)).toString("base64url")}.s`;
const seen: Array<{ path: string; headers: Headers; body: Record<string, unknown> }> = [];
let reject401Once = false;
let refreshes = 0;
const SSE = [
  'data: {"type":"response.created","response":{"id":"r1"}}', "",
  'data: {"type":"response.output_text.delta","delta":"ok"}', "",
  'data: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[],"usage":{"input_tokens":7,"output_tokens":3,"total_tokens":10}}}', "", "",
].join("\n");

const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/oauth/token") {
      refreshes++;
      return Response.json({ access_token: jwt({ exp: Date.now() / 1000 + 3600, n: refreshes }), refresh_token: `r${refreshes + 1}` });
    }
    const body = (await req.json()) as Record<string, unknown>;
    seen.push({ path: url.pathname, headers: req.headers, body });
    if (reject401Once) { reject401Once = false; return new Response("expired", { status: 401 }); }
    return new Response(SSE, {
      headers: { "content-type": "text/event-stream", "x-codex-primary-used-percent": "12", "x-codex-secondary-used-percent": "34", "x-codex-primary-reset-at": String(Math.floor(Date.now() / 1000) + 600) },
    });
  },
});
process.env.OPENSELECT_CHATGPT_ISSUER = `http://127.0.0.1:${upstream.port}`;

const { Runtime } = await import("../src/state");
const { startProxy } = await import("../src/proxy");
const { loadLocalCatalog } = await import("../src/catalog");
const { saveConfig, loadConfig } = await import("../src/config");
import type { Account, Config } from "../src/types";

const account: Account = {
  id: "cg", label: "cg", integration: "chatgpt", key: "", enabled: true, addedAt: 0,
  baseUrl: `http://127.0.0.1:${upstream.port}/backend-api/codex`,
  oauth: { accessToken: jwt({ exp: Date.now() / 1000 + 3600 }), refreshToken: "r1", idToken: "", accountId: "acc-1", expiresAt: Date.now() + 3600_000, lastRefresh: Date.now() },
};
const cfg: Config = {
  version: 1,
  upstream: { base: `http://127.0.0.1:${upstream.port}` },
  proxy: { host: "127.0.0.1", port: 0 },
  dashboard: { host: "127.0.0.1", port: 0 },
  policy: { switchAt: 0.99, maxAttempts: 2, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
  monitor: { pollSec: 300 },
  opencode: { autoActivate: false },
  accounts: [account],
};
await saveConfig(cfg);
const rt = new Runtime(cfg, await loadLocalCatalog());
const proxy = startProxy(rt, { port: 0 });
const base = `http://127.0.0.1:${proxy.server.port}`;
afterAll(() => { proxy.server.stop(true); upstream.stop(true); });

const call = (path: string, body: Record<string, unknown>) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-session-id": "s1" }, body: JSON.stringify(body) });

describe("ChatGPT 订阅经代理", () => {
  test("Responses 请求带齐专用头，非流式聚合为最终 response，并记录额度", async () => {
    const res = await call("/v1/responses", { model: "chatgpt/gpt-5.5", input: "hi", max_output_tokens: 50 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "r1", status: "completed" });
    const s = seen.at(-1)!;
    expect(s.path).toBe("/backend-api/codex/responses");
    expect(s.headers.get("chatgpt-account-id")).toBe("acc-1");
    expect(s.headers.get("openai-beta")).toBe("responses=experimental");
    expect(s.headers.get("authorization")).toBe(`Bearer ${account.oauth!.accessToken}`);
    expect(s.body).toMatchObject({ model: "gpt-5.5", stream: true, store: false });
    expect(s.body.max_output_tokens).toBeUndefined();
    expect(rt.usages.get("cg")?.rolling.percent).toBeCloseTo(0.12, 5);
    expect(rt.usages.get("cg")?.weekly.percent).toBeCloseTo(0.34, 5);
  });

  test("流式请求原样转发 SSE", async () => {
    const res = await call("/v1/responses", { model: "chatgpt/gpt-5.5", input: "hi", stream: true });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toContain("response.completed");
  });

  test("上游 401 时强制刷新 token 并用同一账号重试", async () => {
    reject401Once = true;
    const before = seen.length;
    const res = await call("/v1/responses", { model: "chatgpt/gpt-5.5", input: "hi" });
    expect(res.status).toBe(200);
    expect(refreshes).toBe(1);
    expect(seen.length - before).toBe(2);
    expect(account.oauth!.refreshToken).toBe("r2");
    expect((await loadConfig()).accounts[0]?.oauth?.refreshToken).toBe("r2");
    expect(seen.at(-1)!.headers.get("authorization")).toBe(`Bearer ${account.oauth!.accessToken}`);
  });

  test("Anthropic 非流式：转成 Responses 发上游，结果转回 Anthropic message", async () => {
    const res = await call("/v1/messages", { model: "chatgpt/gpt-5.5", max_tokens: 10, system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ type: "message", role: "assistant", stop_reason: "end_turn", usage: { input_tokens: 7, output_tokens: 3 } });
    const s = seen.at(-1)!;
    expect(s.path).toBe("/backend-api/codex/responses");
    expect(s.body).toMatchObject({ model: "gpt-5.5", instructions: "sys", stream: true, store: false });
    expect(s.body.input).toEqual([{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }]);
    expect(s.body.max_tokens).toBeUndefined();
  });

  test("Anthropic 流式：返回 Anthropic SSE", async () => {
    const res = await call("/v1/messages", { model: "chatgpt/gpt-5.5", max_tokens: 10, stream: true, messages: [{ role: "user", content: "hi" }] });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("event: message_start");
    expect(text).toContain('"text_delta","text":"ok"');
    expect(text).toContain("event: message_stop");
  });

  test("count_tokens 本地估算，不打上游；Chat 端点给出明确错误", async () => {
    const before = seen.length;
    const ct = await call("/v1/messages/count_tokens", { model: "chatgpt/gpt-5.5", messages: [{ role: "user", content: "hi" }] });
    expect(ct.status).toBe(200);
    expect(((await ct.json()) as { input_tokens: number }).input_tokens).toBeGreaterThan(0);
    expect(seen.length).toBe(before);
    const chat = await call("/v1/chat/completions", { model: "chatgpt/gpt-5.5", messages: [{ role: "user", content: "hi" }] });
    expect(chat.status).toBe(400);
  });
});
