import { describe, expect, test } from "bun:test";
import {
  authorizeUrl,
  chatGptResponsesBody,
  completedResponseFromSse,
  createPkce,
  ensureChatGptToken,
  oauthFromTokens,
  usageFromCodexHeaders,
  usageFromWham,
} from "../src/chatgpt_auth";
import { resolveProviderRoute } from "../src/providers";
import type { Account } from "../src/types";

const jwt = (payload: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const now = Date.parse("2026-11-11T00:00:00Z");
const idToken = jwt({ email: "u@example.com", "https://api.openai.com/auth": { chatgpt_account_id: "acc-1", chatgpt_plan_type: "plus" } });

describe("ChatGPT 登录", () => {
  test("授权链接带 PKCE、回调与 Codex client_id", () => {
    const { challenge, state, verifier } = createPkce();
    expect(verifier.length).toBeGreaterThan(43);
    const u = new URL(authorizeUrl(challenge, state));
    expect(u.origin + u.pathname).toBe("https://auth.openai.com/oauth/authorize");
    expect(u.searchParams.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:1455/auth/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("state")).toBe(state);
  });

  test("从 id_token 取账号 id、套餐、邮箱，从 access_token 取过期时间", () => {
    const o = oauthFromTokens({ id_token: idToken, access_token: jwt({ exp: now / 1000 + 3600 }), refresh_token: "r1" }, undefined, now);
    expect(o.accountId).toBe("acc-1");
    expect(o.planType).toBe("plus");
    expect(o.email).toBe("u@example.com");
    expect(o.expiresAt).toBe(now + 3600_000);
  });

  test("未过期不刷新；快过期刷新一次，并发只刷一次，没返回新 refresh_token 时沿用旧值", async () => {
    const fresh = oauthFromTokens({ id_token: idToken, access_token: jwt({ exp: now / 1000 + 3600 }), refresh_token: "r1" }, undefined, now);
    const acct: Account = { id: "cg", label: "cg", integration: "chatgpt", key: "", enabled: true, addedAt: 0, oauth: fresh };
    let calls = 0, saves = 0;
    const refresh = async () => { calls++; await Bun.sleep(5); return { access_token: jwt({ exp: now / 1000 + 7200 }) }; };
    const save = async () => { saves++; };
    await ensureChatGptToken(acct, { now, refresh, save });
    expect(calls).toBe(0);
    expect(acct.key).toBe(fresh.accessToken);

    const later = now + 3600_000 - 60_000; // 剩 1 分钟
    await Promise.all([ensureChatGptToken(acct, { now: later, refresh, save }), ensureChatGptToken(acct, { now: later, refresh, save })]);
    expect(calls).toBe(1);
    expect(saves).toBe(1);
    expect(acct.oauth!.refreshToken).toBe("r1");
    expect(acct.oauth!.expiresAt).toBe(now + 7200_000);
    expect(acct.key).toBe(acct.oauth!.accessToken);
  });

  test("没有登录信息时报错", async () => {
    const acct: Account = { id: "x", label: "x", integration: "chatgpt", key: "", enabled: true, addedAt: 0 };
    await expect(ensureChatGptToken(acct)).rejects.toThrow("login chatgpt");
  });
});

describe("ChatGPT 请求与额度", () => {
  test("请求体强制流式、不保存，删上游不接受的字段，system 改 developer", () => {
    const b = chatGptResponsesBody(
      { model: "chatgpt/gpt-5.5", stream: false, max_output_tokens: 100, input: [{ type: "message", role: "system", content: "s" }, { type: "message", role: "user", content: "u" }] },
      "gpt-5.5", "high", "sess-1",
    );
    expect(b).toMatchObject({ model: "gpt-5.5", stream: true, store: false, instructions: "", prompt_cache_key: "sess-1" });
    expect(b.max_output_tokens).toBeUndefined();
    expect((b.input as Array<{ role: string }>).map((m) => m.role)).toEqual(["developer", "user"]);
    expect(b.reasoning).toEqual({ effort: "high", summary: "auto" });
    expect(b.include).toContain("reasoning.encrypted_content");
    // 字符串 input 包成一条 user 消息
    const s = chatGptResponsesBody({ input: "hi" }, "m", null, "");
    expect(s.input).toEqual([{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }]);
  });

  test("响应头 primary → 5 小时窗口，secondary → 周窗口", () => {
    const h = new Headers({
      "x-codex-primary-used-percent": "42.5", "x-codex-primary-reset-at": String(now / 1000 + 600),
      "x-codex-secondary-used-percent": "100", "x-codex-secondary-reset-after-seconds": "3600",
    });
    const u = usageFromCodexHeaders("cg", h, now)!;
    expect(u.rolling.percent).toBeCloseTo(0.425, 5);
    expect(u.rolling.resetsAt).toBe(new Date(now + 600_000).toISOString());
    expect(u.weekly.status).toBe("rate-limited");
    expect(u.weekly.resetsAt).toBe(new Date(now + 3600_000).toISOString());
    expect(usageFromCodexHeaders("cg", new Headers(), now)).toBeNull();
  });

  test("wham/usage 解析", () => {
    const u = usageFromWham("cg", { plan_type: "plus", rate_limit: { primary_window: { used_percent: 10, reset_after_seconds: 60 }, secondary_window: { used_percent: 55, reset_at: now / 1000 + 86400 } } }, now);
    expect(u.rolling.percent).toBeCloseTo(0.1, 5);
    expect(u.weekly.percent).toBeCloseTo(0.55, 5);
    expect(u.weekly.resetsAt).toBe(new Date(now + 86400_000).toISOString());
  });

  test("非流式：从 SSE 里取 response.completed", () => {
    const sse = [
      'event: response.created', 'data: {"type":"response.created","response":{"id":"r"}}', "",
      'data: {"type":"response.output_text.delta","delta":"hi"}', "",
      'data: {"type":"response.completed","response":{"id":"r","status":"completed","usage":{"input_tokens":5,"output_tokens":2}}}', "",
    ].join("\n");
    expect(completedResponseFromSse(sse)).toMatchObject({ id: "r", status: "completed" });
    expect(completedResponseFromSse("data: nope\n")).toBeNull();
  });

  test("chatgpt/<模型> 路由到 ChatGPT 供应商", () => {
    expect(resolveProviderRoute("chatgpt/gpt-5.5")).toEqual({ id: "chatgpt/gpt-5.5", strict: true, candidates: [{ provider: "chatgpt", model: "gpt-5.5", effort: "high" }] });
    expect(resolveProviderRoute("chatgpt/")).toBeNull();
  });
});
