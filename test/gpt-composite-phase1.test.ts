import { expect, test } from "bun:test";
import { loadLocalCatalog } from "../src/catalog";
import { recentRequests } from "../src/db";
import { startDashboard } from "../src/dashboard";
import { handleProxyRequest } from "../src/proxy";
import { Runtime } from "../src/state";
import type { AccountUsage, Config } from "../src/types";

function mkUsage(accountId: string, percent: number): AccountUsage {
  const win = { status: "active", percent, resetsAt: null };
  return { accountId, ts: Date.now(), rolling: win, weekly: win, monthly: win };
}

test("gpt-auto and my/* unlock real ChatGPT + OpenCode Go GPT with tools, vision, least-pressure pool, and 1M escalation", async () => {
  const seen: Array<{ path: string; auth: string; model: string; hasTools: boolean; hasImage: boolean }> = [];
  let chatgptFail429 = false;

  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      const body = (await req.json()) as Record<string, unknown>;
      const model = String(body.model ?? "");
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const bodyText = JSON.stringify(body);
      const hasImage = bodyText.includes("input_image") || bodyText.includes('"type":"image"');
      seen.push({ path: url.pathname, auth, model, hasTools, hasImage });

      if (auth === "Bearer key-cg" && chatgptFail429) {
        return Response.json({ error: { message: "5-hour quota reached" } }, { status: 429 });
      }
      if (url.pathname.endsWith("/responses")) {
        const resp = {
          id: "resp_gpt_ok",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: `served-by:${model}:${auth}` }],
            },
          ],
          usage: { input_tokens: 20, output_tokens: 6, input_tokens_details: { cached_tokens: 4 } },
        };
        return new Response(`data: ${JSON.stringify({ type: "response.completed", response: resp })}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return Response.json({
        id: "msg_od",
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: `od:${model}` }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 4 },
      });
    },
  });

  try {
    const catalog = await loadLocalCatalog();
    // Simulate dynamically discovered real ChatGPT Codex slug (not hardcoded gpt-5.5)
    catalog.models["chatgpt/gpt-6.1-sol"] = {
      id: "chatgpt/gpt-6.1-sol",
      name: "gpt-6.1-sol (ChatGPT 订阅)",
      family: "openai",
      api: "responses",
      free: false,
      cost: { input: 0, output: 0 },
      provider: "chatgpt",
      upstreamModel: "gpt-6.1-sol",
    };

    const baseUrl = `http://127.0.0.1:${upstream.port}`;
    const cfg: Config = {
      version: 1,
      upstream: { base: baseUrl },
      proxy: { host: "127.0.0.1", port: 0 },
      dashboard: { host: "127.0.0.1", port: 0 },
      policy: { switchAt: 0.99, maxAttempts: 4, cooldownFallbackSec: 60, sessionTtlSec: 7200, freeFirstMode: "off" },
      monitor: { pollSec: 45 },
      opencode: { autoActivate: false },
      accounts: [
        {
          id: "cg-1",
          label: "ChatGPT Pro",
          integration: "chatgpt",
          key: "key-cg",
          baseUrl,
          enabled: true,
          addedAt: 0,
          oauth: {
            accessToken: "key-cg",
            refreshToken: "ref-cg",
            idToken: "id-cg",
            accountId: "acct-cg",
            expiresAt: Date.now() + 3600_000,
            lastRefresh: Date.now(),
          },
        },
        {
          id: "go-high",
          label: "Go High Pressure",
          integration: "opencode-go",
          key: "key-go-high",
          enabled: true,
          addedAt: 0,
        },
        {
          id: "go-low",
          label: "Go Low Pressure",
          integration: "opencode-go",
          key: "key-go-low",
          enabled: true,
          addedAt: 0,
        },
        {
          id: "od-1m",
          label: "OpenDesign 1M",
          integration: "opendesign",
          key: "key-od",
          baseUrl,
          enabled: true,
          addedAt: 0,
        },
      ],
      customRoutes: [
        {
          id: "my/gpt-coding",
          name: "GPT 优先混合编码",
          enabled: true,
          version: 1,
          mode: "cross-model",
          candidates: [
            { id: "c1", provider: "chatgpt", model: "gpt-6.1-sol", enabled: true, accounts: { mode: "all" } },
            { id: "c2", provider: "opencode-go", model: "gpt-6-luna", enabled: true, accounts: { mode: "all" } },
            {
              id: "c3",
              provider: "opendesign",
              model: "deepseek-v4.1-flash",
              enabled: true,
              accounts: { mode: "all" },
            },
          ],
        },
      ],
    };

    const rt = new Runtime(cfg, catalog);
    rt.usages.set("go-high", mkUsage("go-high", 0.85));
    rt.usages.set("go-low", mkUsage("go-low", 0.05));

    // 1) GET /v1/models lists built-in gpt-auto
    const modelsRes = await handleProxyRequest(rt, new Request("http://127.0.0.1/v1/models"));
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as { data: Array<{ id: string }> };
    expect(modelsJson.data.some((m) => m.id === "gpt-auto")).toBe(true);

    // 2) count_tokens on gpt-auto returns 200 locally with zero upstream calls
    const countRes = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages/count_tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-auto", messages: [{ role: "user", content: "hello gpt" }] }),
      }),
    );
    expect(countRes.status).toBe(200);
    expect(seen.length).toBe(0);

    // 3) gpt-auto on /v1/messages with tools + base64 image hits real ChatGPT model (gpt-6.1-sol)
    const msgPayload = {
      model: "gpt-auto",
      max_tokens: 128,
      tools: [{ name: "ReadFile", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "inspect screenshot" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
          ],
        },
      ],
    };
    const r1 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "sess-gpt-1" },
        body: JSON.stringify(msgPayload),
      }),
    );
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { content: Array<{ text?: string }> };
    expect(j1.content[0]?.text).toContain("served-by:gpt-6.1-sol:Bearer key-cg");
    expect(seen[0]).toMatchObject({ model: "gpt-6.1-sol", hasTools: true, hasImage: true });

    // 4) ChatGPT 429 fails over to OpenCode Go gpt-6-luna via /v1/messages⇄Responses and picks go-low (0.05 < 0.85)!
    chatgptFail429 = true;
    seen.length = 0;
    const r2 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "sess-gpt-failover" },
        body: JSON.stringify(msgPayload),
      }),
    );
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as { content: Array<{ text?: string }> };
    expect(j2.content[0]?.text).toContain("served-by:gpt-6-luna:Bearer key-go-low");
    expect(seen.map((s) => `${s.model}@${s.auth}`)).toEqual([
      "gpt-6.1-sol@Bearer key-cg",
      "gpt-6-luna@Bearer key-go-low",
    ]);

    // 5) Explicit 1M context window escalates past ChatGPT/GPT straight to 1M OpenDesign candidate
    chatgptFail429 = false;
    rt.states.clear();
    seen.length = 0;
    const r3 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openselect-context-window": "1000000",
          "x-session-id": "sess-1m",
        },
        body: JSON.stringify({
          model: "my/gpt-coding",
          max_tokens: 64,
          tools: [{ name: "ReadFile", input_schema: { type: "object" } }],
          messages: [{ role: "user", content: "long repo context" }],
        }),
      }),
    );
    expect(r3.status).toBe(200);
    expect(seen.map((s) => s.model)).toEqual(["deepseek-v4.1-flash"]);

    // 6) Zero-candidate 503 on gpt-auto writes to requests log
    for (const acc of rt.config.accounts) acc.enabled = false;
    const r4 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencode-session": "sess-gpt-empty-503" },
        body: JSON.stringify({ model: "gpt-auto", max_tokens: 32, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(r4.status).toBe(503);
    const logged503 = recentRequests(10).find((r) => r.sessionId === "sess-gpt-empty-503");
    expect(logged503?.model).toBe("gpt-auto");
    expect(logged503?.status).toBe(503);

    // 7) /api/my-models exposes gptAuto without leaking credentials
    const dash = startDashboard(rt, { hostname: "127.0.0.1", port: 0 });
    try {
      const apiText = await (await fetch(`http://127.0.0.1:${dash.server.port}/api/my-models`)).text();
      expect(apiText).not.toContain("key-cg");
      expect(apiText).not.toContain("ref-cg");
      const apiJson = JSON.parse(apiText) as { gptAuto?: { id: string } };
      expect(apiJson.gptAuto?.id).toBe("gpt-auto");
    } finally {
      dash.stop();
    }
  } finally {
    upstream.stop(true);
  }
});
