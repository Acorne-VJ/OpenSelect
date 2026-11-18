import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const project = join(import.meta.dir, "..");
const launcher = join(project, "scripts/w3-oauth-launch.sh");
const guard = join(project, "scripts/w3-oauth-guard.ts");

test("guard rejects a non-isolated launch", async () => {
  const p = Bun.spawn([process.execPath, "--preload", guard, "-e", "process.exit(0)"], { env: { HOME: "/", PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
  expect(await p.exited).not.toBe(0);
  expect(await new Response(p.stderr).text()).toContain("W3 isolation guard rejected");
});

test("real mode blocks unrelated network destinations before fetch", async () => {
  const root = mkdtempSync(join(tmpdir(), "openselect-w3-oauth."));
  mkdirSync(join(root, "home")); mkdirSync(join(root, "codex"));
  const p = Bun.spawn([process.execPath, "--preload", guard, "-e", "await fetch('https://example.invalid/');"], {
    env: { HOME: join(root, "home"), CODEX_HOME: join(root, "codex"), OPENSELECT_DB_PATH: join(root, "home/data.sqlite"), W3_ROOT: root, W3_MODE: "--real", TMPDIR: tmpdir(), PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe",
  });
  expect(await p.exited).not.toBe(0);
  expect(await new Response(p.stderr).text()).toContain("W3 network guard blocked request");
});

test("verify rejects non-isolated and empty isolated directories", async () => {
  const root = mkdtempSync(join(tmpdir(), "openselect-w3-oauth."));
  mkdirSync(join(root, "home")); mkdirSync(join(root, "codex"));
  for (const target of ["/", root]) {
    const p = Bun.spawn(["/bin/bash", launcher, "--verify-local", target, "http://127.0.0.1:12345"], {
      env: { W3_BUN: process.execPath, TMPDIR: tmpdir() }, stdout: "pipe", stderr: "pipe",
    });
    expect(await p.exited).not.toBe(0);
    expect(await new Response(p.stdout).text()).toBe("");
    const errors = await new Response(p.stderr).text();
    expect(errors).toContain(target === "/" ? "W3 isolation guard rejected" : "W3 verification failed");
  }
});

test("local placeholder completes CLI OAuth, stores account and checks usage", async () => {
  const calls: string[] = [];
  let usageFailed = false;
  const jwt = (v: object) => `x.${Buffer.from(JSON.stringify(v)).toString("base64url")}.x`;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname; calls.push(path);
    if (path === "/oauth/token") return Response.json({ access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 3600 }), refresh_token: "placeholder", id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "w3-placeholder", chatgpt_plan_type: "plus" } }) });
    if (path === "/backend-api/wham/usage") return usageFailed ? new Response("placeholder-secret", { status: 401 }) : Response.json({ rate_limit: { primary_window: { used_percent: 10 }, secondary_window: { used_percent: 20 } } });
    if (path === "/backend-api/codex/models") return Response.json({ models: [{ slug: "placeholder-model" }] });
    return new Response("unexpected", { status: 404 });
  } });
  const tmp = mkdtempSync(join(tmpdir(), "openselect-w3-test-"));
  const bin = join(tmp, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "open"), `#!/bin/sh\nexec "${process.execPath}" -e 'const u=new URL(process.argv[1]); const c=new URL(u.searchParams.get("redirect_uri")); c.hostname="127.0.0.1"; c.searchParams.set("state",u.searchParams.get("state")); c.searchParams.set("code","placeholder-code"); await fetch(c);' "$1"\n`, { mode: 0o700 });
  const p = Bun.spawn(["/bin/bash", launcher, "--local", `http://127.0.0.1:${server.port}`], { env: { ...process.env, W3_TEST_OPEN_DIR: bin, W3_BUN: process.execPath }, stdout: "pipe", stderr: "pipe" });
  try {
    const output = await new Response(p.stdout).text();
    const errors = await new Response(p.stderr).text();
    expect({ exit: await p.exited, errors }).toEqual({ exit: 0, errors: "" });
    expect(output).toContain("ChatGPT 已登录");
    expect(output).toContain("额度: 5 小时");
    expect(calls).toEqual(["/oauth/token", "/backend-api/wham/usage", "/backend-api/codex/models"]);
    const root = output.match(/^W3 isolation directory: (.+)$/m)?.[1];
    expect(root).toBeDefined();
    const config = JSON.parse(readFileSync(join(root!, "home/.openselect/config.json"), "utf8"));
    expect(config.accounts[0].oauth.accountId).toBe("w3-placeholder");
    const verify = Bun.spawn(["/bin/bash", launcher, "--verify-local", root!, `http://127.0.0.1:${server.port}`], { env: { ...process.env, W3_BUN: process.execPath }, stdout: "pipe", stderr: "pipe" });
    const summary = await new Response(verify.stdout).text();
    const verifyErrors = await new Response(verify.stderr).text();
    expect({ exit: await verify.exited, errors: verifyErrors }).toEqual({ exit: 0, errors: "" });
    expect(summary).toContain("account=enabled callback_saved=yes usage=ok");
    expect(summary).not.toContain("placeholder");
    expect(summary).not.toContain("http");
    expect(calls.filter((path) => path === "/backend-api/wham/usage")).toHaveLength(2);
    usageFailed = true;
    const failed = Bun.spawn(["/bin/bash", launcher, "--verify-local", root!, `http://127.0.0.1:${server.port}`], { env: { ...process.env, W3_BUN: process.execPath }, stdout: "pipe", stderr: "pipe" });
    const failedOutput = await new Response(failed.stdout).text();
    const failedErrors = await new Response(failed.stderr).text();
    expect(await failed.exited).not.toBe(0);
    expect(failedOutput).toBe("");
    expect(failedErrors).toContain("W3 verification failed");
    expect(failedErrors).not.toContain("placeholder-secret");
  } finally { server.stop(true); }
}, 15000);
