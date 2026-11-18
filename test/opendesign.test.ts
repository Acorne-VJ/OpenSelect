import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-home-opendesign-"));
process.env.OPENSELECT_DB_PATH = join(process.env.HOME, "opendesign.sqlite");

const { Runtime } = await import("../src/state");
const { startProxy } = await import("../src/proxy");
const { loadCatalog } = await import("../src/catalog");
const { resolveProviderRoute, providerBase, isProviderIntegration } = await import("../src/providers");
const { fetchOpenDesignModelNames, openDesignCatalogModels } = await import("../src/opendesign");
const { fetchAccountUsage, fetchAccountModels } = await import("../src/usage");
const { recentRequests } = await import("../src/db");
const { buildRouteAdvice } = await import("../src/routes");
const { pricingTablesHtml } = await import("../src/pricing");

import type { Account, Config } from "../src/types";

interface Seen {
  path: string;
  auth: string;
  apiKey: string;
  body: string;
}
const seen: Seen[] = [];

const mock = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.text() : "";
    seen.push({
      path: url.pathname,
      auth: req.headers.get("authorization") ?? "",
      apiKey: req.headers.get("x-api-key") ?? "",
      body,
    });
    if (req.headers.get("x-api-key") !== "od-key" && req.headers.get("authorization") !== "Bearer zai-key") {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    if (url.pathname === "/v1/models") {
      return Response.json({ data: [{ id: "deepseek-v4.1-flash" }, { id: "text-embed-1" }, { id: "glm-5.3" }] });
    }
    if (url.pathname === "/v1/messages") {
      const model = (JSON.parse(body) as { model?: string }).model ?? "mock";
      return Response.json({
        id: "msg_mock",
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: "od-ok" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  },
});

const odBase = `http://127.0.0.1:${mock.port}`;

function mkAccount(key = "od-key", baseUrl = odBase, integration = "opendesign", id = "od-1"): Account {
  return { id, label: id, integration, key, enabled: true, addedAt: 0, baseUrl };
}

async function setup(accounts: Account[]) {
  const cfg: Config = {
    version: 1,
    upstream: { base: "http://127.0.0.1:1" },
    proxy: { host: "127.0.0.1", port: 0 },
    dashboard: { host: "127.0.0.1", port: 0 },
    policy: { switchAt: 0.99, maxAttempts: 4, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
    monitor: { pollSec: 300 },
    opencode: { autoActivate: false },
    accounts,
  };
  const rt = new Runtime(cfg, await loadCatalog());
  const proxy = startProxy(rt, { port: 0 });
  return { rt, base: `http://127.0.0.1:${proxy.server.port}` };
}

describe("OpenDesign Cloud", () => {
  test("是直连供应商，默认 Anthropic 根地址", () => {
    expect(isProviderIntegration("opendesign")).toBe(true);
    expect(providerBase(mkAccount("k", ""))).toBe("https://amr-link.open-design.ai");
    expect(resolveProviderRoute("opendesign/glm-5.3")).toMatchObject({
      strict: true,
      candidates: [{ provider: "opendesign", model: "glm-5.3" }],
    });
    expect(resolveProviderRoute("opendesign/")).toBeNull();
  });

  test("/v1/models 动态发现模型，过滤 embedding；Key 错误返回空", async () => {
    expect(await fetchOpenDesignModelNames(`${odBase}/v1`, "od-key")).toEqual(["deepseek-v4.1-flash", "glm-5.3"]);
    expect(await fetchOpenDesignModelNames(odBase, "bad-key")).toEqual([]);
    expect(await fetchOpenDesignModelNames(odBase, "")).toEqual([]);
    expect(openDesignCatalogModels(["glm-5.3"])[0]).toMatchObject({
      id: "opendesign/glm-5.3",
      family: "anthropic",
      provider: "opendesign",
    });
    expect(await fetchAccountModels("", mkAccount())).toEqual({
      ok: true,
      ids: ["opendesign/deepseek-v4.1-flash", "opendesign/glm-5.3"],
    });
    expect((await fetchAccountModels("", mkAccount("bad-key"))).ok).toBe(false);
  });

  test("套餐用量查询暂不支持时报告未知而不是伪造零额度", async () => {
    seen.length = 0;
    const r = await fetchAccountUsage("", mkAccount());
    expect(r).toEqual({ ok: false, status: 0, error: "OpenDesign 此接入暂未支持套餐用量查询" });
    expect(seen.length).toBe(0);
  });

  test("Anthropic /v1/messages 透传：x-api-key + Bearer、上游模型名、去掉 output_config", async () => {
    seen.length = 0;
    const { base } = await setup([mkAccount()]);
    const r = await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencode-session": "sess-od",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "opendesign/glm-5.3",
        max_tokens: 32,
        output_config: { effort: "max" },
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(r.status).toBe(200);
    const j = (await r.json()) as Record<string, any>;
    expect(j.content[0].text).toBe("od-ok");
    expect(seen.length).toBe(1);
    expect(seen[0]!.path).toBe("/v1/messages");
    expect(seen[0]!.apiKey).toBe("od-key");
    expect(seen[0]!.auth).toBe("Bearer od-key");
    const body = JSON.parse(seen[0]!.body) as Record<string, unknown>;
    expect(body.model).toBe("glm-5.3");
    expect(body.output_config).toBeUndefined();
    const row = recentRequests(1)[0]!;
    expect(row.provider).toBe("opendesign");
    expect(row.totalTokens).toBe(2);
  });

  test("OpenAI chat 请求返回 400（仅支持 Anthropic）", async () => {
    const { base } = await setup([mkAccount()]);
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencode-session": "sess-od-chat" },
      body: JSON.stringify({ model: "opendesign/glm-5.3", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(r.status).toBe(400);
  });

  test("coding-auto：OpenDesign 排第一时优先使用，失败再回退到下一条", async () => {
    const send = (base: string, session: string) =>
      fetch(`${base}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencode-session": session,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model: "coding-auto", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }),
      });
    seen.length = 0;
    const ok = await setup([mkAccount(), mkAccount("zai-key", odBase, "zai", "z-1")]);
    ok.rt.config.policy.codingAutoOrder = ["opendesign", "zai"];
    const r1 = await send(ok.base, "od-auto-1");
    expect(r1.status).toBe(200);
    await r1.text();
    expect(seen.map((x) => x.apiKey || x.auth)).toEqual(["od-key"]);
    expect(JSON.parse(seen[0]!.body).model).toBe("deepseek-v4.1-flash");

    seen.length = 0;
    const bad = await setup([mkAccount("bad-key-123"), mkAccount("zai-key", odBase, "zai", "z-1")]);
    bad.rt.config.policy.codingAutoOrder = ["opendesign", "zai"];
    const r2 = await send(bad.base, "od-auto-2");
    expect(r2.status).toBe(200);
    await r2.text();
    expect(seen.map((x) => x.apiKey || x.auth)).toEqual(["bad-key-123", "Bearer zai-key"]);
  });

  test("count_tokens 本地估算，不请求上游（OpenDesign 上游 404）", async () => {
    seen.length = 0;
    const { base } = await setup([mkAccount()]);
    const r = await fetch(`${base}/v1/messages/count_tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "opendesign/glm-5.3", messages: [{ role: "user", content: "hello world" }] }),
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { input_tokens?: number }).input_tokens).toBeGreaterThan(0);
    expect(seen.length).toBe(0);
  });

  test("线路排行包含 OpenDesign 套餐并按 plan 匹配账号；价格页列出 OpenDesign", async () => {
    const { rt } = await setup([{ ...mkAccount("od-key", odBase, "opendesign", "od-plan"), plan: "opendesign-plus" }]);
    const advice = await buildRouteAdvice(rt);
    const rows = advice.candidates.filter((c) => c.provider === "opendesign");
    expect(rows.map((c) => c.id).sort()).toEqual([
      "opendesign-go",
      "opendesign-max",
      "opendesign-plus",
      "opendesign-pro",
    ]);
    const plus = rows.find((c) => c.id === "opendesign-plus")!;
    expect(plus).toMatchObject({ available: true, accountId: "od-plan", providerName: "OpenDesign Cloud" });
    expect(plus.costPerM).toBeCloseTo(0.375 * (20 / 97), 3);
    expect(rows.find((c) => c.id === "opendesign-go")!.available).toBe(false);
    expect(advice.providers.some((p) => p.id === "opendesign")).toBe(true);
    const html = pricingTablesHtml();
    expect(html).toContain("OpenDesign Cloud");
    expect(html).toContain("https://open-design.ai/pricing/");
  });
});

describe("OpenDesign 额度用尽", () => {
  test("402 带重置时间：冷却到重置时间，最长 1 小时后再探测", async () => {
    const { quotaExhaustedCooldown } = await import("../src/provider_proxy");
    const now = Date.parse("2026-11-09T02:00:00Z");
    const msg =
      "[code=insufficient_balance] Coding Plan quota is exhausted ... Coding Plan quota resets at 2026-11-15T13:33:46Z; this does not replenish your wallet.";
    const cd = quotaExhaustedCooldown(msg, now);
    expect(cd.resetAt).toBe(Date.parse("2026-11-15T13:33:46Z"));
    expect(cd.until).toBe(now + 3600_000);
    expect(cd.reason).toContain("额度用尽");
    const soon = quotaExhaustedCooldown("quota resets at 2026-11-09T02:20:00Z", now);
    expect(soon.until).toBe(Date.parse("2026-11-09T02:20:00Z"));
    expect(quotaExhaustedCooldown("insufficient balance", now)).toMatchObject({ until: now + 300_000, resetAt: null });
  });
});
