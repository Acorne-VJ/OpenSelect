import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

// Establish isolation before importing configuration or starting any server.
const home = mkdtempSync(join(tmpdir(), "openselect-auth-integration-"));
process.env.HOME = home;
process.env.OPENSELECT_DB_PATH = join(home, "test.sqlite");
process.env.OPENSELECT_CHATGPT_PROXY = "";
const { loginWithBrowser, authorizeUrl, CHATGPT_CLIENT_ID } = await import("../src/chatgpt_auth");
const { saveConfig, loadConfig } = await import("../src/config");
const { Runtime } = await import("../src/state");
const { startDashboard } = await import("../src/dashboard");

const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const token = { access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 3600 }), refresh_token: "fake-refresh", id_token: jwt({ email: "fake@example.invalid", "https://api.openai.com/auth": { chatgpt_account_id: "fake-account", chatgpt_plan_type: "plus" } }) };
const cfg = () => ({ version: 1 as const, upstream: { base: "http://127.0.0.1:1" }, proxy: { host: "127.0.0.1", port: 0 }, dashboard: { host: "127.0.0.1", port: 0 }, policy: { switchAt: 0.97, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 }, monitor: { pollSec: 45 }, opencode: { autoActivate: false }, accounts: [] });

async function assertReleased(port: number) {
  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("ok") });
  server.stop(true);
}

test("随机端口回调可传入授权链接", () => {
  expect(new URL(authorizeUrl("challenge", "state", "http://localhost:12345/auth/callback")).searchParams.get("redirect_uri")).toBe("http://localhost:12345/auth/callback");
});

test("真实回调服务：PKCE、state、token 交换及面板落盘", async () => {
  let body: URLSearchParams | undefined;
  const issuer = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    expect(new URL(req.url).pathname).toBe("/oauth/token");
    body = new URLSearchParams(await req.text());
    return Response.json(token);
  } });
  process.env.OPENSELECT_CHATGPT_ISSUER = `http://127.0.0.1:${issuer.port}`;
  await saveConfig(cfg());
  const rt = new Runtime(cfg(), { models: {}, limits: {} });
  const dashboard = startDashboard(rt, { chatGptLoginDeps: {
    login: (open) => loginWithBrowser(open, 2000, 0),
    usage: async () => ({ ok: false, status: 0, error: "offline test" }),
  } });
  try {
    const base = `http://127.0.0.1:${dashboard.server.port}`;
    const start = await fetch(`${base}/api/chatgpt/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(start.status).toBe(200);
    const auth = new URL(((await start.json()) as { url: string }).url);
    const redirect = new URL(auth.searchParams.get("redirect_uri")!);
    expect(redirect.hostname).toBe("localhost");
    expect(Number(redirect.port)).not.toBe(1455);
    const callback = `http://127.0.0.1:${redirect.port}${redirect.pathname}`;
    expect((await fetch(`${callback}?code=bad&state=wrong`)).status).toBe(400);
    expect(body).toBeUndefined();
    expect((await fetch(`${callback}?code=ok&state=${auth.searchParams.get("state")}`)).status).toBe(200);
    let status = "pending";
    for (let i = 0; i < 100 && status === "pending"; i++) {
      await Bun.sleep(10);
      status = ((await (await fetch(`${base}/api/chatgpt/login`)).json()) as { status: string }).status;
    }
    expect(status).toBe("ok");
    const other = startDashboard(new Runtime(cfg(), { models: {}, limits: {} }));
    try {
      const second = `http://127.0.0.1:${other.server.port}`;
      expect(((await (await fetch(`${second}/api/chatgpt/login`)).json()) as { status: string }).status).toBe("idle");
      expect(((await (await fetch(`${base}/api/chatgpt/login`)).json()) as { status: string }).status).toBe("ok");
    } finally { other.stop(); }
    expect(body?.get("code")).toBe("ok");
    expect(body?.get("grant_type")).toBe("authorization_code");
    expect(body?.get("client_id")).toBe(CHATGPT_CLIENT_ID);
    expect(body?.get("redirect_uri")).toBe(redirect.toString());
    expect(createHash("sha256").update(body!.get("code_verifier")!).digest("base64url")).toBe(auth.searchParams.get("code_challenge")!);
    expect((await loadConfig()).accounts[0]).toMatchObject({ integration: "chatgpt", key: token.access_token, oauth: { accountId: "fake-account", refreshToken: "fake-refresh" } });
    await assertReleased(Number(redirect.port));
  } finally { dashboard.stop(); issuer.stop(true); }
});

test("错误回调必须匹配 state；有效错误终止并释放端口", async () => {
  let auth!: URL;
  const job = loginWithBrowser((url) => { auth = new URL(url); }, 2000, 0);
  const port = Number(new URL(auth.searchParams.get("redirect_uri")!).port);
  const callback = `http://127.0.0.1:${port}/auth/callback`;
  try {
    expect((await fetch(`${callback}?error=access_denied&state=wrong`)).status).toBe(400);
    const rejection = job.then(() => "unexpected success", (error: Error) => error.message);
    expect((await fetch(`${callback}?error=access_denied&state=${auth.searchParams.get("state")}`)).status).toBe(200);
    expect(await rejection).toContain("access_denied");
    await assertReleased(port);
  } finally { await job.catch(() => {}); }
});
