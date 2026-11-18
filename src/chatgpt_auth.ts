import { createHash, randomBytes, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Account, AccountUsage, ChatGptOAuth, UsageWindow } from "./types";

/**
 * ChatGPT 账号登录（OAuth + PKCE），复用官方 Codex CLI 的公开 client_id。
 * 依据：docs/OpenAI-ChatGPT登录接入.md（openai/codex、ChatMock、CLIProxyAPI 源码）。
 */
export const CHATGPT_ISSUER = "https://auth.openai.com";
/** 测试可用 OPENSELECT_CHATGPT_ISSUER 指向本地模拟服务（每次调用时读取） */
const issuer = () => process.env.OPENSELECT_CHATGPT_ISSUER || CHATGPT_ISSUER;
export const CHATGPT_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CHATGPT_CODEX_BASE = "https://chatgpt.com/backend-api/codex";
export const CHATGPT_CALLBACK_PORT = 1455;
export const CHATGPT_REDIRECT_URI = `http://localhost:${CHATGPT_CALLBACK_PORT}/auth/callback`;
export const CHATGPT_ORIGINATOR = "codex_cli_rs";
const SCOPE = "openid profile email offline_access";
/** access_token 剩余不足 5 分钟就刷新 */
const REFRESH_MARGIN_MS = 5 * 60_000;

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function createPkce(): { verifier: string; challenge: string; state: string } {
  const verifier = b64url(randomBytes(64));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: b64url(randomBytes(24)) };
}

export function authorizeUrl(challenge: string, state: string, redirectUri = CHATGPT_REDIRECT_URI): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CHATGPT_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state,
    originator: CHATGPT_ORIGINATOR,
  });
  return `${CHATGPT_ISSUER}/oauth/authorize?${q}`;
}

/** 只解析 JWT 载荷（不验签，签名由上游校验）。 */
export function decodeJwt(token: string | undefined): Record<string, unknown> | null {
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

function authClaim(idToken: string | undefined): Record<string, unknown> {
  const c = decodeJwt(idToken)?.["https://api.openai.com/auth"];
  return c && typeof c === "object" ? (c as Record<string, unknown>) : {};
}

interface TokenResponse {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
}

/** token 端点响应 → 账号里保存的 OAuth 信息；没返回的字段沿用旧值（refresh_token 可能不轮换）。 */
export function oauthFromTokens(t: TokenResponse, prev?: ChatGptOAuth, now = Date.now()): ChatGptOAuth {
  const idToken = t.id_token ?? prev?.idToken ?? "";
  const accessToken = t.access_token ?? prev?.accessToken ?? "";
  const claim = authClaim(idToken);
  const exp = Number(decodeJwt(accessToken)?.exp);
  const email = decodeJwt(idToken)?.email;
  return {
    accessToken,
    refreshToken: t.refresh_token ?? prev?.refreshToken ?? "",
    idToken,
    accountId: typeof claim.chatgpt_account_id === "string" ? claim.chatgpt_account_id : (prev?.accountId ?? ""),
    planType: typeof claim.chatgpt_plan_type === "string" ? claim.chatgpt_plan_type : prev?.planType,
    email: typeof email === "string" ? email : prev?.email,
    expiresAt: Number.isFinite(exp) && exp > 0 ? exp * 1000 : now + 55 * 60_000,
    lastRefresh: now,
  };
}

async function postToken(form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${issuer()}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(20_000),
    proxy: chatGptProxy(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`token 端点 HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as TokenResponse;
}

export async function exchangeCode(
  code: string,
  verifier: string,
  redirectUri = CHATGPT_REDIRECT_URI,
): Promise<ChatGptOAuth> {
  return oauthFromTokens(
    await postToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: CHATGPT_CLIENT_ID,
      code_verifier: verifier,
    }),
  );
}

/** 读取官方 Codex CLI 的 ~/.codex/auth.json（或 $CODEX_HOME/auth.json）。 */
export async function readCodexAuth(
  path = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json"),
): Promise<ChatGptOAuth | null> {
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  const j = (await f.json()) as {
    tokens?: { id_token?: string; access_token?: string; refresh_token?: string; account_id?: string };
    last_refresh?: string;
  };
  if (!j.tokens?.refresh_token) return null;
  const o = oauthFromTokens(j.tokens, undefined, Date.parse(j.last_refresh ?? "") || Date.now());
  if (!o.accountId && j.tokens.account_id) o.accountId = j.tokens.account_id;
  return o;
}

/** 刷新后把新 token 写回配置文件里同 id 的账号（refresh_token 会轮换，必须落盘）。 */
async function persist(account: Account, previous: Pick<ChatGptOAuth, "refreshToken" | "accessToken">): Promise<void> {
  const { mutateConfig, ConfigConflict } = await import("./config");
  await mutateConfig((cfg) => {
    const a = cfg.accounts?.find((x) => x.id === account.id);
    if (!a) throw new ConfigConflict("Config conflict: account was deleted during token refresh");
    if (a.oauth?.refreshToken !== previous.refreshToken || a.oauth?.accessToken !== previous.accessToken)
      throw new ConfigConflict("Config conflict: account token changed during refresh");
    a.oauth = account.oauth;
    a.key = account.key;
  });
}

const inflight = new Map<string, Promise<ChatGptOAuth>>();

/**
 * 确保 access_token 有效：快过期或 force 时刷新。同一账号同时只刷新一次（避免 refresh_token 轮换后互相作废）。
 * 刷新结果直接写回传入的账号对象，并落盘。
 */
export async function ensureChatGptToken(
  account: Account,
  opts: {
    force?: boolean;
    now?: number;
    refresh?: (rt: string) => Promise<TokenResponse>;
    save?: (a: Account) => Promise<void>;
  } = {},
): Promise<void> {
  const o = account.oauth;
  if (!o?.refreshToken) throw new Error("该账号没有 ChatGPT 登录信息，请运行 openselect login chatgpt");
  const now = opts.now ?? Date.now();
  if (!opts.force && o.accessToken && o.expiresAt - now > REFRESH_MARGIN_MS) {
    account.key = o.accessToken;
    return;
  }
  let job = inflight.get(account.id);
  if (!job) {
    job = (async () => {
      const refresh =
        opts.refresh ??
        ((rt: string) =>
          postToken({
            grant_type: "refresh_token",
            refresh_token: rt,
            client_id: CHATGPT_CLIENT_ID,
            scope: "openid profile email",
          }));
      // Injected persistence remains independent of the local config, as in existing callers/tests.
      if (opts.save) {
        const next = oauthFromTokens(await refresh(o.refreshToken), o, now);
        await opts.save({ ...account, oauth: next, key: next.accessToken });
        return next;
      }
      const { loadConfig, withAccountRefreshLock, ConfigConflict } = await import("./config");
      return withAccountRefreshLock(account.id, async () => {
        const latest = (await loadConfig()).accounts.find((a) => a.id === account.id);
        if (!latest?.oauth?.refreshToken)
          throw new ConfigConflict("Config conflict: account was deleted or logged out during token refresh");
        const current = latest.oauth;
        const changed = current.accessToken !== o.accessToken || current.refreshToken !== o.refreshToken;
        if ((!opts.force || changed) && current.accessToken && current.expiresAt - Date.now() > REFRESH_MARGIN_MS)
          return current;
        const next = oauthFromTokens(await refresh(current.refreshToken), current, now);
        const saved = { ...latest, oauth: next, key: next.accessToken };
        await persist(saved, current);
        return next;
      });
    })().finally(() => inflight.delete(account.id));
    inflight.set(account.id, job);
  }
  const updated = await job;
  account.oauth = structuredClone(updated);
  account.key = updated.accessToken;
}

/** 上游请求头（除 Authorization 外 ChatGPT 后端要求的几项）。 */
export function chatGptHeaders(account: Account, sessionId: string): Record<string, string> {
  return {
    "chatgpt-account-id": account.oauth?.accountId ?? "",
    "openai-beta": "responses=experimental",
    originator: CHATGPT_ORIGINATOR,
    session_id: sessionId || randomUUID(),
    accept: "text/event-stream",
  };
}

/**
 * Responses 请求体改写：强制 stream/store=false，删上游不接受的字段，system → developer，
 * 补 reasoning 与加密推理内容（store=false 时保留推理上下文）。
 */
export function chatGptResponsesBody(
  body: Record<string, unknown>,
  model: string,
  effort: string | null,
  sessionId: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model, stream: true, store: false };
  delete out.max_output_tokens;
  delete out.max_completion_tokens;
  delete out.max_tokens;
  delete out.previous_response_id;
  if (typeof out.input === "string")
    out.input = [{ type: "message", role: "user", content: [{ type: "input_text", text: out.input }] }];
  if (Array.isArray(out.input)) {
    out.input = (out.input as Array<Record<string, unknown>>).map((m) =>
      m?.role === "system" ? { ...m, role: "developer" } : m,
    );
  }
  if (typeof out.instructions !== "string") out.instructions = "";
  const reasoning = (
    out.reasoning && typeof out.reasoning === "object" ? { ...(out.reasoning as Record<string, unknown>) } : {}
  ) as Record<string, unknown>;
  if (effort && !reasoning.effort) reasoning.effort = effort;
  if (!reasoning.summary) reasoning.summary = "auto";
  out.reasoning = reasoning;
  const include = new Set(Array.isArray(out.include) ? (out.include as string[]) : []);
  include.add("reasoning.encrypted_content");
  out.include = [...include];
  if (!out.prompt_cache_key && sessionId) out.prompt_cache_key = sessionId;
  return out;
}

function windowFrom(h: Headers, prefix: string, now: number): UsageWindow | null {
  const pct = Number(h.get(`${prefix}-used-percent`));
  if (!h.has(`${prefix}-used-percent`) || !Number.isFinite(pct)) return null;
  const at = Number(h.get(`${prefix}-reset-at`));
  const after = Number(h.get(`${prefix}-reset-after-seconds`));
  const reset =
    Number.isFinite(at) && at > 0 ? at * 1000 : Number.isFinite(after) && after >= 0 ? now + after * 1000 : null;
  return {
    status: pct >= 100 ? "rate-limited" : "active",
    percent: Math.max(0, Math.min(1, pct / 100)),
    resetsAt: reset ? new Date(reset).toISOString() : null,
  };
}

/** 响应头 x-codex-primary-*（短窗口，通常 5 小时）→ rolling，x-codex-secondary-*（通常一周）→ weekly。 */
export function usageFromCodexHeaders(accountId: string, h: Headers, now = Date.now()): AccountUsage | null {
  const primary = windowFrom(h, "x-codex-primary", now);
  const secondary = windowFrom(h, "x-codex-secondary", now);
  if (!primary && !secondary) return null;
  const zero: UsageWindow = { status: "active", percent: 0, resetsAt: null };
  return { accountId, ts: now, rolling: primary ?? zero, weekly: secondary ?? zero, monthly: zero };
}

/** GET /backend-api/wham/usage：后台轮询额度（字段随官方版本可能变化）。 */
export function usageFromWham(accountId: string, j: Record<string, unknown>, now = Date.now()): AccountUsage {
  const rl = (j.rate_limit ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const win = (w: Record<string, unknown> | undefined): UsageWindow => {
    if (!w) return { status: "active", percent: 0, resetsAt: null };
    const pct = Number(w.used_percent);
    const at = Number(w.reset_at);
    const after = Number(w.reset_after_seconds);
    const reset = Number.isFinite(at) && at > 0 ? at * 1000 : Number.isFinite(after) ? now + after * 1000 : null;
    const p = Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0;
    return {
      status: p >= 1 ? "rate-limited" : "active",
      percent: p,
      resetsAt: reset ? new Date(reset).toISOString() : null,
    };
  };
  return {
    accountId,
    ts: now,
    rolling: win(rl.primary_window),
    weekly: win(rl.secondary_window),
    monthly: { status: "active", percent: 0, resetsAt: null },
  };
}

/** 从 Responses SSE 文本里取 response.completed 的完整 response（客户端要非流式时用）。 */
export function completedResponseFromSse(text: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const ev = JSON.parse(data) as { type?: string; response?: Record<string, unknown> };
      if (
        (ev.type === "response.completed" || ev.type === "response.incomplete" || ev.type === "response.failed") &&
        ev.response
      )
        found = ev.response;
    } catch {
      /* 忽略非 JSON 行 */
    }
  }
  return found;
}

/**
 * 浏览器登录：本地监听 1455 接收回调，用户在浏览器里自己完成登录。
 * 端口被占用（如官方 codex 正在登录）时抛错，可改用 --manual 粘贴回调 URL。
 */
export async function loginWithBrowser(
  open: (url: string) => void,
  timeoutMs = 10 * 60_000,
  callbackPort = CHATGPT_CALLBACK_PORT,
): Promise<ChatGptOAuth> {
  const { verifier, challenge, state } = createPkce();
  let done!: (code: string) => void;
  let fail!: (e: Error) => void;
  const got = new Promise<string>((res, rej) => {
    done = res;
    fail = rej;
  });
  const server = Bun.serve({
    port: callbackPort,
    hostname: "127.0.0.1",
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname !== "/auth/callback") return new Response("Not found", { status: 404 });
      if (u.searchParams.get("state") !== state) return new Response("state 不匹配", { status: 400 });
      const err = u.searchParams.get("error");
      if (err) {
        fail(new Error(`登录失败：${err}`));
        return new Response("登录失败，可以关闭此页。", { headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      done(u.searchParams.get("code") ?? "");
      return new Response("OpenSelect 已收到 ChatGPT 登录，可以关闭此页。", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    },
  });
  const redirectUri =
    callbackPort === CHATGPT_CALLBACK_PORT ? CHATGPT_REDIRECT_URI : `http://localhost:${server.port}/auth/callback`;
  const timer = setTimeout(() => fail(new Error("等待登录超时")), timeoutMs);
  try {
    open(authorizeUrl(challenge, state, redirectUri));
    const code = await got;
    if (!code) throw new Error("回调里没有 code");
    return await exchangeCode(code, verifier, redirectUri);
  } finally {
    clearTimeout(timer);
    server.stop();
  }
}

/** 手动模式：打印授权链接，用户把浏览器最后跳转到的 localhost 回调 URL 粘贴回来。 */
export async function loginManual(prompt: (url: string) => Promise<string>): Promise<ChatGptOAuth> {
  const { verifier, challenge, state } = createPkce();
  const pasted = (await prompt(authorizeUrl(challenge, state))).trim();
  const u = new URL(pasted);
  if (u.searchParams.get("state") !== state) throw new Error("回调 URL 的 state 不匹配");
  const code = u.searchParams.get("code");
  if (!code) throw new Error("回调 URL 里没有 code");
  return exchangeCode(code, verifier);
}

/** /codex/models 需要 client_version；过旧可能拿不到新模型。 */
/** 后端按 client_version 隐藏新模型：优先用本机 codex 的版本，取不到用内置值。 */
const FALLBACK_CODEX_VERSION = "0.166.0";
let codexVersion: string | null = null;
export function codexClientVersion(): string {
  if (codexVersion) return codexVersion;
  codexVersion = FALLBACK_CODEX_VERSION;
  try {
    const out = Bun.spawnSync(["codex", "--version"], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
    const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
    if (m && cmpVersion(m[0], FALLBACK_CODEX_VERSION) > 0) codexVersion = m[0];
  } catch {
    /* 没装 codex */
  }
  return codexVersion;
}
function cmpVersion(a: string, b: string): number {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** launchd 拉起的服务不继承终端代理；install 时把代理写进 OPENSELECT_CHATGPT_PROXY，只给 ChatGPT 请求用。 */
export function chatGptProxy(): string | undefined {
  return process.env.OPENSELECT_CHATGPT_PROXY || undefined;
}

async function chatGptGet(account: Account, url: string): Promise<Response> {
  await ensureChatGptToken(account);
  const h = {
    authorization: `Bearer ${account.key}`,
    "chatgpt-account-id": account.oauth?.accountId ?? "",
    originator: CHATGPT_ORIGINATOR,
    "user-agent": "openselect",
    accept: "application/json",
  };
  let res = await fetch(url, { headers: h, signal: AbortSignal.timeout(20_000), proxy: chatGptProxy() });
  if (res.status === 401) {
    await ensureChatGptToken(account, { force: true });
    res = await fetch(url, {
      headers: { ...h, authorization: `Bearer ${account.key}` },
      signal: AbortSignal.timeout(20_000),
      proxy: chatGptProxy(),
    });
  }
  return res;
}

/** 账号可用模型（visibility=list），返回不带前缀的模型名。 */
export async function fetchChatGptModelNames(account: Account): Promise<string[]> {
  const res = await chatGptGet(account, `${CHATGPT_CODEX_BASE}/models?client_version=${codexClientVersion()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as { models?: Array<{ slug?: unknown; visibility?: unknown }> };
  return (j.models ?? [])
    .filter((m) => typeof m.slug === "string" && (m.visibility == null || m.visibility === "list"))
    .map((m) => m.slug as string);
}

export async function fetchChatGptUsage(
  account: Account,
): Promise<{ ok: true; usage: AccountUsage } | { ok: false; status: number; error: string }> {
  try {
    const res = await chatGptGet(account, "https://chatgpt.com/backend-api/wham/usage");
    if (!res.ok) return { ok: false, status: res.status === 401 ? 401 : 0, error: `HTTP ${res.status}` };
    return { ok: true, usage: usageFromWham(account.id, (await res.json()) as Record<string, unknown>) };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
}
