import { expect, test } from "bun:test";
import { loadCatalog, resetCatalogCache } from "../src/catalog";
import { saveConfig } from "../src/config";
import { startDashboard } from "../src/dashboard";
import { handleProxyRequest } from "../src/proxy";
import { Runtime } from "../src/state";
import type { Config } from "../src/types";

interface SeenCall {
  method: string;
  path: string;
  search: string;
  googKey: string;
  bearer: string;
  rawBody: string;
}

test("Google AI Studio official (google-api): Ultra monthly credit guard, 3 protocols, thoughtSignature cache, and gemini-auto failover", async () => {
  const seen: SeenCall[] = [];
  let denyCarbon403 = false;
  let emitHeavyTokens = false;

  const mockServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const rawBody = req.method === "GET" ? "" : await req.text();
      seen.push({
        method: req.method,
        path: url.pathname,
        search: url.search,
        googKey: req.headers.get("x-goog-api-key") ?? "",
        bearer: req.headers.get("authorization") ?? "",
        rawBody,
      });

      // 1) Official GET /v1beta/models discovery
      if (req.method === "GET" && url.pathname === "/v1beta/models") {
        if (req.headers.get("x-goog-api-key") !== "test-google-ultra-key-01") {
          return Response.json(
            { error: { status: "INVALID_ARGUMENT", message: "API key not valid" } },
            { status: 400 },
          );
        }
        return Response.json({
          models: [
            {
              name: "models/gemini-4-carbon",
              displayName: "Gemini 4 Carbon",
              supportedGenerationMethods: ["generateContent", "countTokens"],
            },
            {
              name: "models/gemini-4-argon",
              displayName: "Gemini 4 Argon",
              supportedGenerationMethods: ["generateContent", "countTokens"],
            },
            {
              name: "models/gemini-4-hydrogen",
              displayName: "Gemini 4 Hydrogen",
              supportedGenerationMethods: ["generateContent", "countTokens"],
            },
            {
              name: "models/gemini-4-carbon-exp",
              displayName: "Gemini 4 Carbon Exp",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/text-embedding-004",
              displayName: "Text Embedding",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        });
      }

      // 2) OpenAI compatibility endpoint: POST /v1beta/openai/chat/completions
      if (req.method === "POST" && url.pathname === "/v1beta/openai/chat/completions") {
        const parsed = JSON.parse(rawBody) as { model?: string };
        return Response.json({
          id: "chatcmpl_google_1",
          object: "chat.completion",
          model: parsed.model ?? "gemini-4-hydrogen",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `openai-compat:${parsed.model}` },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        });
      }

      // 3) Native /v1beta/models/<slug>:<action>
      if (req.method === "POST" && url.pathname.startsWith("/v1beta/models/")) {
        if (denyCarbon403 && url.pathname.includes("gemini-4-carbon:")) {
          return Response.json(
            { error: { code: 403, status: "PERMISSION_DENIED", message: "Model gemini-4-carbon preview restricted" } },
            { status: 403 },
          );
        }
        if (url.pathname.endsWith(":streamGenerateContent")) {
          const parsed = JSON.parse(rawBody) as {
            contents?: Array<{ role?: string; parts?: Array<Record<string, unknown>> }>;
          };
          const hasToolResponse = (parsed.contents ?? []).some((c) =>
            (c.parts ?? []).some((p) => Boolean(p.functionResponse)),
          );
          if (!hasToolResponse && rawBody.includes("functionDeclarations")) {
            // Turn 1: emit thought + functionCall + thoughtSignature
            const chunk1 = {
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      { text: "Checking workspace...", thought: true, thoughtSignature: "sig_carbon_opaque_v4" },
                      {
                        functionCall: { name: "run_cmd", args: { cmd: "pwd" } },
                        thoughtSignature: "sig_carbon_opaque_v4",
                      },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
              usageMetadata: {
                promptTokenCount: 120,
                candidatesTokenCount: 30,
                thoughtsTokenCount: 50,
                totalTokenCount: 200,
              },
            };
            return new Response(`data: ${JSON.stringify(chunk1)}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            });
          }
          // Native Gemini CLI stream or Turn 2 stream
          const finalChunk = {
            candidates: [
              {
                content: { role: "model", parts: [{ text: "stream-ok-from-google" }] },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 200,
              candidatesTokenCount: 40,
              thoughtsTokenCount: 10,
              totalTokenCount: 250,
            },
          };
          return new Response(`data: ${JSON.stringify(finalChunk)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          });
        }

        // Non-streaming :generateContent
        const usageMeta = emitHeavyTokens
          ? {
              // On Argon ($2/M input, $10/M output): 2M input ($4) + 3.6M output ($36) = $40.00 (100% of $40 Ultra cap!)
              promptTokenCount: 2_000_000,
              candidatesTokenCount: 3_600_000,
              totalTokenCount: 5_600_000,
            }
          : {
              promptTokenCount: 100,
              candidatesTokenCount: 25,
              thoughtsTokenCount: 15,
              totalTokenCount: 140,
            };
        return Response.json({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: `gemini-ok:${url.pathname}` }],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: usageMeta,
        });
      }

      // 4) OpenDesign 1M emergency fallback: POST /v1/messages
      if (req.method === "POST" && url.pathname === "/v1/messages") {
        const parsed = JSON.parse(rawBody) as { model?: string };
        return Response.json({
          id: "msg_od_fallback",
          type: "message",
          role: "assistant",
          model: parsed.model ?? "deepseek-v4.1-flash",
          content: [{ type: "text", text: `opendesign-fallback:${parsed.model}` }],
          stop_reason: "end_turn",
          usage: { input_tokens: 30, output_tokens: 10 },
        });
      }

      return new Response("not found", { status: 404 });
    },
  });

  const baseUrl = `http://127.0.0.1:${mockServer.port}`;
  let dashStop: (() => void) | null = null;

  try {
    resetCatalogCache();
    const initCfg: Config = {
      version: 1,
      upstream: { base: baseUrl },
      proxy: { host: "127.0.0.1", port: 18788 },
      dashboard: { host: "127.0.0.1", port: 0 },
      policy: {
        switchAt: 0.99,
        maxAttempts: 4,
        cooldownFallbackSec: 60,
        sessionTtlSec: 300,
        freeFirstMode: "off",
        alertAt: [],
      },
      monitor: { pollSec: 300 },
      opencode: { autoActivate: false },
      zen: { enabled: false },
      accounts: [
        {
          id: "od-backup",
          label: "od-backup",
          integration: "opendesign",
          key: "test-od-fallback-key",
          baseUrl,
          enabled: true,
          addedAt: Date.now(),
        },
      ],
    };
    await saveConfig(initCfg);
    const rt = new Runtime(initCfg, await loadCatalog());
    const dash = startDashboard(rt, { hostname: "127.0.0.1", port: 0 });
    dashStop = dash.stop;
    const dashOrigin = `http://127.0.0.1:${dash.server.port}`;

    // Step 1: Onboard google-api account with Google One AI Ultra $40/mo guardrail via /api/accounts
    const addRes = await fetch(`${dashOrigin}/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: dashOrigin },
      body: JSON.stringify({
        integration: "google-api",
        label: "google-ultra",
        key: "test-google-ultra-key-01",
        plan: "google-ultra-40",
        baseUrl,
        connect: false,
      }),
    });
    expect(addRes.status).toBe(200);
    const addJson = (await addRes.json()) as {
      ok: boolean;
      added: boolean;
      account: { id: string; plan: string };
      usage: { monthly: { percent: number }; balance: { currency: string; total: number; available: boolean } };
    };
    expect(addJson.ok).toBe(true);
    expect(addJson.added).toBe(true);
    expect(addJson.account.plan).toBe("google-ultra-40");
    expect(addJson.usage.monthly.percent).toBe(0);
    expect(addJson.usage.balance).toEqual({ currency: "USD", total: 40, available: true });

    // Dynamic catalog discovery includes baseline + discovered gemini-4-carbon-exp (and excludes text-embedding-004)
    const catalog = await loadCatalog();
    rt.catalog = catalog;
    expect(Boolean(catalog.models["google/gemini-4-carbon"])).toBe(true);
    expect(Boolean(catalog.models["google/gemini-4-argon"])).toBe(true);
    expect(Boolean(catalog.models["google/gemini-4-hydrogen"])).toBe(true);
    expect(Boolean(catalog.models["google/gemini-4-carbon-exp"])).toBe(true);
    expect(Boolean(catalog.models["google/text-embedding-004"])).toBe(false);
    expect(Boolean(catalog.models["gemini-auto"])).toBe(true);

    // GET /v1beta/models exposes Google official slugs with snapshot header
    const v1betaList = await handleProxyRequest(rt, new Request("http://127.0.0.1:18788/v1beta/models"));
    expect(v1betaList.status).toBe(200);
    expect(v1betaList.headers.get("x-openselect-catalog-source")).toBe("snapshot");
    const v1betaBody = (await v1betaList.json()) as { models: Array<{ name: string }> };
    const modelNames = v1betaBody.models.map((m) => m.name);
    expect(modelNames).toContain("models/gemini-4-carbon");
    expect(modelNames).toContain("models/gemini-4-argon");
    expect(modelNames).toContain("models/gemini-4-hydrogen");
    expect(modelNames).toContain("models/gemini-4-carbon-exp");

    // Step 2: Claude Code /v1/messages streaming multi-turn tool call + Schema sanitizer + thoughtSignature cache
    const turn1Res = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session-id": "claude-gem-sess-1",
        },
        body: JSON.stringify({
          model: "google/gemini-4-carbon",
          stream: true,
          max_tokens: 2048,
          system: "You are an engineer.",
          thinking: { type: "enabled", budget_tokens: 4096 },
          tools: [
            {
              name: "run_cmd",
              description: "Run shell command",
              input_schema: {
                $schema: "http://json-schema.org/draft-07/schema#",
                type: "object",
                additionalProperties: false,
                properties: { cmd: { type: "string", description: "command" } },
                required: ["cmd", "nonexistent_prop"],
              },
            },
          ],
          messages: [{ role: "user", content: "Check pwd" }],
        }),
      }),
    );
    expect(turn1Res.status).toBe(200);
    const turn1Sse = await turn1Res.text();
    expect(turn1Sse).toContain('"type":"thinking_delta"');
    expect(turn1Sse).toContain('"signature":"sig_carbon_opaque_v4"');
    expect(turn1Sse).toContain('"type":"tool_use"');
    expect(turn1Sse).toContain('"stop_reason":"tool_use"');

    const turn1Upstream = seen.at(-1);
    expect(turn1Upstream?.path).toBe("/v1beta/models/gemini-4-carbon:streamGenerateContent");
    expect(turn1Upstream?.search).toBe("?alt=sse");
    expect(turn1Upstream?.googKey).toBe("test-google-ultra-key-01");
    const turn1SentJson = JSON.parse(turn1Upstream?.rawBody ?? "{}") as {
      tools?: Array<{ functionDeclarations?: Array<{ parameters?: Record<string, unknown> }> }>;
      generationConfig?: { thinkingConfig?: Record<string, unknown> };
    };
    const sentParams = turn1SentJson.tools?.[0]?.functionDeclarations?.[0]?.parameters ?? {};
    expect("$schema" in sentParams).toBe(false);
    expect("additionalProperties" in sentParams).toBe(false);
    expect(sentParams.type).toBe("OBJECT");
    expect(sentParams.required).toEqual(["cmd"]);
    expect(turn1SentJson.generationConfig?.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingBudget: 4096,
    });

    // Extract generated toolu_ ID from SSE
    const toolIdMatch = turn1Sse.match(/"id":"(toolu_[a-zA-Z0-9]+)"/);
    const toolUseId = toolIdMatch?.[1] ?? "";
    expect(toolUseId.startsWith("toolu_")).toBe(true);

    // Turn 2: Claude Code sends tool_use WITHOUT signature + tool_result -> proxy re-injects thoughtSignature!
    const turn2Res = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session-id": "claude-gem-sess-1",
        },
        body: JSON.stringify({
          model: "google/gemini-4-carbon",
          stream: true,
          max_tokens: 1024,
          messages: [
            { role: "user", content: "Check pwd" },
            {
              role: "assistant",
              content: [{ type: "tool_use", id: toolUseId, name: "run_cmd", input: { cmd: "pwd" } }],
            },
            {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: toolUseId, content: "/workspace/OpenSelect" }],
            },
          ],
        }),
      }),
    );
    expect(turn2Res.status).toBe(200);
    const turn2Sse = await turn2Res.text();
    expect(turn2Sse).toContain("stream-ok-from-google");

    const turn2Sent = JSON.parse(seen.at(-1)?.rawBody ?? "{}") as {
      contents?: Array<{ role?: string; parts?: Array<Record<string, unknown>> }>;
    };
    const modelTurnPart = turn2Sent.contents?.[1]?.parts?.[0] ?? {};
    expect(modelTurnPart.thoughtSignature).toBe("sig_carbon_opaque_v4");
    const fnRespPart = turn2Sent.contents?.[2]?.parts?.[0] as { functionResponse?: { name?: string } } | undefined;
    expect(fnRespPart?.functionResponse?.name).toBe("run_cmd");

    // Step 3: Native Gemini CLI /v1beta zero-byte payload mutation passthrough + key stripping
    const exactRawPayload =
      '{"contents":[{"role":"user","parts":[{"text":"hi"},{"thoughtSignature":"client_sig_99","functionCall":{"name":"ping","args":{}}},{"futureField":{"keep":1}}]}]}';
    const nativeRes = await handleProxyRequest(
      rt,
      new Request(
        "http://127.0.0.1:18788/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse&key=client-fake-key",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: exactRawPayload,
        },
      ),
    );
    expect(nativeRes.status).toBe(200);
    expect(await nativeRes.text()).toContain("stream-ok-from-google");
    const nativeCall = seen.at(-1);
    expect(nativeCall?.path).toBe("/v1beta/models/gemini-4-carbon:streamGenerateContent");
    expect(nativeCall?.search).toBe("?alt=sse");
    expect(nativeCall?.googKey).toBe("test-google-ultra-key-01");
    expect(nativeCall?.rawBody).toBe(exactRawPayload);

    // Step 4: OpenAI /v1/chat/completions compatibility
    const chatRes = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "google/gemini-4-hydrogen",
          messages: [{ role: "user", content: "hello hydrogen" }],
        }),
      }),
    );
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as { choices: Array<{ message: { content: string } }> };
    expect(chatJson.choices[0]?.message.content).toBe("openai-compat:gemini-4-hydrogen");
    expect(seen.at(-1)?.path).toBe("/v1beta/openai/chat/completions");
    expect(seen.at(-1)?.bearer).toBe("Bearer test-google-ultra-key-01");

    // Step 5: gemini-auto model step-down (Carbon 403 -> Argon 200) + Ultra $40 Monthly Credit Guard failover!
    denyCarbon403 = true;
    emitHeavyTokens = true;
    const auto1 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "gem-auto-sess" },
        body: JSON.stringify({
          model: "gemini-auto",
          max_tokens: 512,
          messages: [{ role: "user", content: "Run flagship task" }],
        }),
      }),
    );
    expect(auto1.status).toBe(200);
    const auto1Json = (await auto1.json()) as { content: Array<{ text: string }> };
    expect(auto1Json.content[0]?.text).toContain("/v1beta/models/gemini-4-argon:generateContent");

    // Verify Monthly Credit Guard immediately marked the Google account at >= 100% of $40 budget!
    const googleUsageAfter = rt.usages.get(addJson.account.id);
    expect((googleUsageAfter?.monthly.percent ?? 0) >= 1).toBe(true);
    expect(googleUsageAfter?.monthly.status).toBe("rate-limited");
    expect(googleUsageAfter?.balance?.total).toBe(0);
    expect(googleUsageAfter?.balance?.available).toBe(false);

    // Next gemini-auto call must make ZERO upstream calls to Google and fail over cleanly to OpenDesign 1M!
    const googleCallsBefore = seen.filter((s) => s.path.startsWith("/v1beta/")).length;
    const auto2 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "gem-auto-sess" },
        body: JSON.stringify({
          model: "gemini-auto",
          max_tokens: 512,
          messages: [{ role: "user", content: "Continue after monthly credit cap" }],
        }),
      }),
    );
    expect(auto2.status).toBe(200);
    const auto2Json = (await auto2.json()) as { content: Array<{ text: string }> };
    expect(auto2Json.content[0]?.text).toBe("opendesign-fallback:deepseek-v4.1-flash");
    const googleCallsAfter = seen.filter((s) => s.path.startsWith("/v1beta/")).length;
    expect(googleCallsAfter).toBe(googleCallsBefore);
  } finally {
    dashStop?.();
    mockServer.stop(true);
    resetCatalogCache();
  }
});

test("Plan 3 ($0 topup): gemini-auto and /v1/messages unlock OpenCode Go gemini-4-argon-contributor with workspace-privacy failover and thoughtSignature cache", async () => {
  const seen: Array<{ path: string; googKey: string; rawBody: string }> = [];
  let failAllGo429 = false;

  const mockGoServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const rawBody = req.method === "GET" ? "" : await req.text();
      const googKey = req.headers.get("x-goog-api-key") ?? "";
      seen.push({ path: url.pathname + url.search, googKey, rawBody });

      // OpenCode Go Google upstream: /inference/go/google/v1beta/models/gemini-4-argon-contributor:...
      if (url.pathname.startsWith("/inference/go/google/v1beta/models/gemini-4-argon-contributor:")) {
        if (failAllGo429) {
          return Response.json(
            { error: { type: "GoUsageLimitError", message: "5h limit", metadata: { limitName: "rolling" } } },
            { status: 429, headers: { "retry-after": "60" } },
          );
        }
        // Account go-1 has not enabled "Allow paid endpoints that train on request data" -> 400 privacy error!
        if (googKey === "test-go-privacy-off") {
          return Response.json(
            {
              error: {
                message: 'Workspace Privacy settings: please enable "Allow paid endpoints that train on request data"',
              },
            },
            { status: 400 },
          );
        }
        if (url.pathname.endsWith(":streamGenerateContent")) {
          const parsed = JSON.parse(rawBody) as {
            contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
          };
          const hasFnResp = (parsed.contents ?? []).some((c) =>
            (c.parts ?? []).some((p) => Boolean(p.functionResponse)),
          );
          if (!hasFnResp) {
            const chunk = {
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      { text: "Using Go Argon...", thought: true, thoughtSignature: "sig_go_argon_77" },
                      {
                        functionCall: { name: "read_file", args: { path: "README.md" } },
                        thoughtSignature: "sig_go_argon_77",
                      },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
              usageMetadata: {
                promptTokenCount: 80,
                candidatesTokenCount: 20,
                thoughtsTokenCount: 30,
                totalTokenCount: 130,
              },
            };
            return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            });
          }
          const doneChunk = {
            candidates: [
              {
                content: { role: "model", parts: [{ text: `go-argon-complete:${googKey}` }] },
                finishReason: "STOP",
              },
            ],
            usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 25, totalTokenCount: 145 },
          };
          return new Response(`data: ${JSON.stringify(doneChunk)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          });
        }
      }

      // OpenDesign 1M fallback
      if (url.pathname === "/v1/messages") {
        return Response.json({
          id: "msg_od_go_fb",
          type: "message",
          role: "assistant",
          model: "deepseek-v4.1-flash",
          content: [{ type: "text", text: "od-after-go-argon" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 20, output_tokens: 8 },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  try {
    resetCatalogCache();
    const goUpstreamBase = `http://127.0.0.1:${mockGoServer.port}/inference/go`;
    const odBase = `http://127.0.0.1:${mockGoServer.port}`;
    const cfg: Config = {
      version: 1,
      upstream: { base: goUpstreamBase },
      proxy: { host: "127.0.0.1", port: 18788 },
      dashboard: { host: "127.0.0.1", port: 0 },
      policy: {
        switchAt: 0.97,
        maxAttempts: 4,
        cooldownFallbackSec: 60,
        sessionTtlSec: 300,
        freeFirstMode: "off",
      },
      monitor: { pollSec: 300 },
      opencode: { autoActivate: false },
      zen: { enabled: false },
      // Notice: ZERO google-api accounts configured ($0 Google Cloud top-up)!
      accounts: [
        {
          id: "go-1",
          label: "go-1-privacy-off",
          integration: "opencode-go",
          key: "test-go-privacy-off",
          enabled: true,
          addedAt: Date.now(),
        },
        {
          id: "go-2",
          label: "go-2-ready",
          integration: "opencode-go",
          key: "oc_sk_go_ready",
          enabled: true,
          addedAt: Date.now(),
        },
        {
          id: "od-1",
          label: "od-1",
          integration: "opendesign",
          key: "sk-od-backup",
          baseUrl: odBase,
          enabled: true,
          addedAt: Date.now(),
        },
      ],
    };
    await saveConfig(cfg);
    const rt = new Runtime(cfg, await loadCatalog());
    seen.length = 0;

    // Turn 1 on gemini-auto: skips disabled google-api candidates, tries go-1 (400 privacy -> denied), succeeds on go-2!
    const t1 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "go-argon-sess-1" },
        body: JSON.stringify({
          model: "gemini-auto",
          stream: true,
          max_tokens: 1024,
          tools: [
            {
              name: "read_file",
              description: "Read file",
              input_schema: {
                $schema: "http://json-schema.org/draft-07/schema#",
                type: "object",
                additionalProperties: false,
                properties: { path: { type: "string" } },
                required: ["path"],
              },
            },
          ],
          messages: [{ role: "user", content: "Read README.md" }],
        }),
      }),
    );
    expect(t1.status).toBe(200);
    const t1Sse = await t1.text();
    expect(t1Sse).toContain("Using Go Argon...");
    expect(t1Sse).toContain('"type":"tool_use"');
    expect(seen.map((s) => s.googKey)).toEqual(["test-go-privacy-off", "oc_sk_go_ready"]);
    expect(seen.at(-1)?.path).toBe(
      "/inference/go/google/v1beta/models/gemini-4-argon-contributor:streamGenerateContent?alt=sse",
    );

    const toolId = t1Sse.match(/"id":"(toolu_[a-zA-Z0-9]+)"/)?.[1] ?? "";
    expect(toolId.startsWith("toolu_")).toBe(true);

    // Turn 2 on gemini-auto: sticky to go-2 AND automatically re-injects thoughtSignature "sig_go_argon_77"!
    const t2 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "go-argon-sess-1" },
        body: JSON.stringify({
          model: "gemini-auto",
          stream: true,
          max_tokens: 1024,
          messages: [
            { role: "user", content: "Read README.md" },
            {
              role: "assistant",
              content: [{ type: "tool_use", id: toolId, name: "read_file", input: { path: "README.md" } }],
            },
            { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "# OpenSelect" }] },
          ],
        }),
      }),
    );
    expect(t2.status).toBe(200);
    expect(await t2.text()).toContain("go-argon-complete:oc_sk_go_ready");
    const t2Sent = JSON.parse(seen.at(-1)?.rawBody ?? "{}") as {
      contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
    };
    expect(t2Sent.contents?.[1]?.parts?.[0]?.thoughtSignature).toBe("sig_go_argon_77");

    // When all OpenCode Go accounts exhaust quota (429), gemini-auto seamlessly falls back to OpenDesign 1M!
    failAllGo429 = true;
    const t3 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1:18788/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "go-argon-sess-2" },
        body: JSON.stringify({
          model: "gemini-auto",
          max_tokens: 512,
          messages: [{ role: "user", content: "Fallback check" }],
        }),
      }),
    );
    expect(t3.status).toBe(200);
    const t3Json = (await t3.json()) as { content: Array<{ text: string }> };
    expect(t3Json.content[0]?.text).toBe("od-after-go-argon");
  } finally {
    mockGoServer.stop(true);
    resetCatalogCache();
  }
});
