import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/types";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-home-dash-cg-"));

const { Runtime } = await import("../src/state");
const { startDashboard } = await import("../src/dashboard");
const { loadCatalog } = await import("../src/catalog");
const { saveConfig } = await import("../src/config");

test("ChatGPT 账号：面板拒绝粘贴 Key 添加，登录状态接口可查，页面带登录按钮", async () => {
  const cfg: Config = {
    version: 1,
    upstream: { base: "http://127.0.0.1:1" },
    proxy: { host: "127.0.0.1", port: 0 },
    dashboard: { host: "127.0.0.1", port: 0 },
    policy: { switchAt: 0.97, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
    monitor: { pollSec: 45 },
    opencode: { autoActivate: false },
    accounts: [],
  };
  await saveConfig(cfg);
  const rt = new Runtime(cfg, await loadCatalog());
  const d = startDashboard(rt);
  const base = `http://127.0.0.1:${d.server.port}`;
  try {
    const add = await fetch(`${base}/api/accounts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ integration: "chatgpt", key: "sk-whatever-123" }) });
    expect(add.status).toBe(400);
    expect(((await add.json()) as { error: string }).error).toContain("登录 ChatGPT");
    const st = (await (await fetch(`${base}/api/chatgpt/login`)).json()) as { status: string };
    expect(st.status).toBe("idle");
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="cgLoginBtn"');
    const state = (await (await fetch(`${base}/api/state`)).json()) as { integrationOptions: Array<{ id: string }> };
    expect(state.integrationOptions.some((o) => o.id === "chatgpt")).toBe(true);
  } finally {
    d.stop();
  }
});

test("隔离 POST 登录：失败、并发、持久化与未知套餐清除", async () => {
  const { loadConfig } = await import("../src/config");
  const cfg: Config = {
    version: 1, upstream: { base: "http://127.0.0.1:1" },
    proxy: { host: "127.0.0.1", port: 0 }, dashboard: { host: "127.0.0.1", port: 0 },
    policy: { switchAt: 0.97, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
    monitor: { pollSec: 45 }, opencode: { autoActivate: false }, accounts: [],
  };
  await saveConfig(cfg);
  const rt = new Runtime(cfg, { models: {}, limits: {} });
  const oauth = { accessToken: "test-access-token", refreshToken: "test-refresh", idToken: "test-id", accountId: "test-cg", expiresAt: Date.now()+3600000, lastRefresh: Date.now(), planType: "pro" };
  let mode = "fail", calls = 0;
  let resolve!: (o: typeof oauth) => void;
  let reject!: (e: Error) => void;
  const d = startDashboard(rt, { chatGptLoginDeps: {
    login: async (open) => {
      calls++;
      if (mode === "fail") throw new Error("测试启动失败");
      open("https://example.invalid/oauth");
      return new Promise<typeof oauth>((yes, no) => { resolve = yes; reject = no; });
    },
    usage: async () => ({ ok: false, status: 0, error: "测试禁止外网" }),
  } });
  const base = `http://127.0.0.1:${d.server.port}`;
  const post = () => fetch(`${base}/api/chatgpt/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const status = async () => (await (await fetch(`${base}/api/chatgpt/login`)).json()) as { status: string; error?: string };
  async function settled() {
    for (let i=0;i<100;i++) { const s = await status(); if(s.status!=="pending") return s; await Bun.sleep(5); }
    throw new Error("测试登录未收尾");
  }
  try {
    expect((await post()).status).toBe(500);
    expect((await status()).error).toContain("测试启动失败");
    mode = "pending";
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(409);
    expect(calls).toBe(2);
    reject(new Error("测试回调失败"));
    expect((await settled()).status).toBe("error");
    expect((await post()).status).toBe(200);
    resolve(oauth);
    expect((await settled()).status).toBe("ok");
    const first = (await loadConfig()).accounts[0]!;
    expect(first.plan).toBe("chatgpt-pro");
    expect(first.oauth?.accountId).toBe("test-cg");
    expect(rt.config.accounts[0]!.id).toBe(first.id);
    rt.state(first.id).invalid = true;
    expect((await post()).status).toBe(200);
    resolve({ ...oauth, planType: "unknown-plan", accessToken: "test-new-access" });
    expect((await settled()).status).toBe("ok");
    const saved = await loadConfig();
    expect(saved.accounts).toHaveLength(1);
    expect(saved.accounts[0]!.plan).toBeUndefined();
    expect(saved.accounts[0]!.key).toBe("test-new-access");
    expect(rt.state(first.id).invalid).toBe(false);
  } finally { d.stop(); }
});

test("登录轮询网络失败或超时会停止计时并恢复按钮", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/dashboard.ts", import.meta.url), "utf8");
  const handler = source.slice(source.indexOf('  document.getElementById("cgLoginBtn").onclick='), source.indexOf('  document.getElementById("setSwitch").oninput='));
  for (const fail of ["network", "http", "timeout"]) {
    const button: { disabled: boolean; onclick?: () => void } = { disabled: false };
    let tick!: () => void, cleared = false, now = 0;
    const messages: string[] = [];
    const api = async (method: string) => {
      if (method === "POST") return { status: 200, j: { ok: true, url: "https://example.invalid" } };
      if (fail === "network") throw new Error("断网");
      return { status: 503, j: {} };
    };
    new Function("document", "window", "api", "setMsg", "osT", "setInterval", "clearInterval", "refresh", "Date", handler)(
      { getElementById: () => button }, { open: () => ({ location: { href: "" }, close() {} }) }, api,
      (_id: string, text: string) => messages.push(text), (zh: string) => zh,
      (fn: () => void) => { tick = fn; return 1; }, () => { cleared = true; }, () => {}, { now: () => now },
    );
    button.onclick!();
    await Bun.sleep(0);
    expect(button.disabled).toBe(true);
    if (fail === "timeout") now = 12 * 60 * 1000;
    tick();
    await Bun.sleep(0);
    expect(cleared).toBe(true);
    expect(button.disabled).toBe(false);
    expect(messages.at(-1)).toContain("失败或超时");
  }
});
