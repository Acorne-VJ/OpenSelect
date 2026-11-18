import { expect, test } from "bun:test";
import { isAbsolute, resolve, sep } from "node:path";

// This check runs before importing any project module; the launcher also preloads
// isolated-test-guard.ts, which rejects non-isolated HOME/DB and blocks external fetch.
const root = process.env.OPENSELECT_TEST_ROOT;
if (!root || !isAbsolute(root) || !process.env.TMPDIR) throw new Error("synthetic test root required");
const inside = (p: string | undefined) => !!p && resolve(p).startsWith(resolve(root) + sep);
for (const key of ["HOME", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "CODEX_HOME", "OPENSELECT_DB_PATH"]) {
  if (!inside(process.env[key])) throw new Error(`synthetic ${key} required`);
}
if (!inside(process.cwd())) throw new Error("synthetic cwd required");
for (const key of Object.keys(process.env)) {
  if (/^(OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|DEEPSEEK|ZAI|MINIMAX|OLLAMA|AWS|OPENCODE|CHATGPT)_/i.test(key) || /(?:API_KEY|ACCESS_TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)) {
    throw new Error("provider credentials must be absent");
  }
}

const profileModule = await import("../src/context_profile");
const traces = await import("../src/request_trace");
const analyze = (body: unknown, protocol: "messages" | "chat_completions" | "responses" | "gemini") =>
  profileModule.analyzeContextProfile(body, protocol);
const secret = "SYNTHETIC_SECRET_DO_NOT_PERSIST_913";

function assertNoSecret(value: unknown) {
  expect(JSON.stringify(value)).not.toContain(secret);
}

test("ordinary multi-turn Messages count roles and their visible text volume", () => {
  const p = analyze({ system: "rules", messages: [
    { role: "user", content: "hello" }, { role: "assistant", content: "world" },
    { role: "user", content: "again" },
  ] }, "messages");
  expect(p).toMatchObject({ scope: "submitted_input_only", protocol: "messages", coverage: "visible_input_only" });
  expect(p.parts.system).toMatchObject({ count: 1, utf8Bytes: 5 });
  expect(p.parts.user).toMatchObject({ count: 2, utf8Bytes: 10 });
  expect(p.parts.assistant).toMatchObject({ count: 1, utf8Bytes: 5 });
  expect(p.estimate).toMatchObject({ method: "utf8_value_bytes_div_4", estimated: true, utf8Bytes: 20, tokens: 5 });
});

test("developer role, system blocks, tools and JSON tool results have independent volumes", () => {
  const p = analyze({ system: [{ type: "text", text: "policy" }], tools: [{ name: "f", input_schema: { type: "object" } }], messages: [
    { role: "developer", content: "guard" },
    { role: "assistant", content: [{ type: "tool_use", name: "f", input: { query: "abc" } }] },
    { role: "user", content: [{ type: "tool_result", content: { ok: true, rows: ["red", "blue"] } }] },
  ] }, "messages");
  expect(p.parts.system).toMatchObject({ count: 1, utf8Bytes: 6 });
  expect(p.parts.developer).toMatchObject({ count: 1, utf8Bytes: 5 });
  expect(p.parts.toolDefinitions.count).toBe(1);
  expect(p.parts.toolCalls).toMatchObject({ count: 1, utf8Bytes: 3 });
  expect(p.parts.toolResults).toMatchObject({ count: 1, utf8Bytes: 11 });
  expect(p.estimate.estimated).toBe(true);
});

test("unknown blocks are counted anonymously and observation does not change input", () => {
  const body = { messages: [{ role: "user", content: [{ type: secret, payload: secret }, { type: "text", text: "safe" }] }] };
  const before = structuredClone(body);
  const p = analyze(body, "messages");
  expect(p.parts.unknown.count).toBe(1);
  expect(p.parts.unknown.utf8Bytes).toBeGreaterThan(0);
  expect(body).toEqual(before);
  assertNoSecret(p);
});

test("unknown wrappers never traverse redacted ciphertext or signature fields", () => {
  const wrapped = Object.defineProperty({ type: "redacted_thinking" }, "data", { enumerable: true, get() { throw new Error(secret); } });
  const block = Object.defineProperty({ type: "unrecognized", nested: wrapped }, "signature", { enumerable: true, get() { throw new Error(secret); } });
  const p = analyze({ messages: [{ role: "user", content: [block] }] }, "messages");
  expect(p.parts.unknown.count).toBe(1);
  assertNoSecret(p);
});

test("images and opaque blocks are counted without media, ciphertext, URL or signature", () => {
  const body = { messages: [
    { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: secret } },
      { type: "image", source: { type: "url", url: `https://example.invalid/${secret}` } }] },
    { role: "assistant", content: [{ type: "thinking", thinking: secret, signature: secret }, { type: "redacted_thinking", data: secret }] },
  ] };
  const p = analyze(body, "messages");
  expect(p.parts.images).toMatchObject({ count: 2, utf8Bytes: null, estimatedTokens: null });
  expect(p.parts.thinkingOpaque).toMatchObject({ count: 2, encodedCharacters: secret.length, estimatedTokens: null, unmeasuredCount: 1 });
  expect(p.estimate.excluded).toContain("images");
  expect(p.estimate.excluded).toContain("thinkingOpaque");
  assertNoSecret(p);
});

test("responses references only expose presence and submitted visible range", () => {
  const p = analyze({ previous_response_id: secret, conversation: { id: secret }, input: [
    { type: "item_reference", id: secret }, { role: "user", content: "new" },
  ] }, "responses");
  expect(p.coverage).toBe("visible_input_with_server_reference");
  expect(p.references).toMatchObject({ previousResponse: true, conversation: true, itemReferences: 1 });
  expect(p.parts.user).toMatchObject({ count: 1, utf8Bytes: 3 });
  assertNoSecret(p);
});

test("Chat tools and local estimates never become upstream usage, cache or billed cost", () => {
  const body = { usage: { prompt_tokens: 10000, cached_tokens: 9000 }, cost: 123, messages: [
    { role: "system", content: "1234" }, { role: "assistant", tool_calls: [{ type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", content: "result" },
  ] };
  const p = analyze(body, "chat_completions");
  expect(p.parts.toolCalls).toMatchObject({ count: 1, utf8Bytes: 2 });
  expect(p.parts.toolResults).toMatchObject({ count: 1, utf8Bytes: 6 });
  expect(p.estimate).toMatchObject({ estimated: true, method: "utf8_value_bytes_div_4", utf8Bytes: 12, tokens: 3 });
  expect(p.billing).toBeNull();
  expect(p).not.toHaveProperty("usage");
});

test("Gemini shape is analyzable without claiming a Gemini endpoint", () => {
  const p = analyze({ systemInstruction: { parts: [{ text: "rule" }] }, contents: [
    { role: "user", parts: [{ text: "hello" }, { inlineData: { mimeType: "image/png", data: secret } }] },
    { role: "model", parts: [{ functionCall: { name: "f", args: { q: "abc" } }, thoughtSignature: secret }] },
    { role: "user", parts: [{ functionResponse: { name: "f", response: { result: "ok" } } }] },
  ] }, "gemini");
  expect(p.parts.system).toMatchObject({ count: 1, utf8Bytes: 4 });
  expect(p.parts.user.count).toBe(2);
  expect(p.parts.assistant.count).toBe(1);
  expect(p.parts.images.count).toBe(1);
  expect(p.parts.toolCalls.count).toBe(1);
  expect(p.parts.toolResults.count).toBe(1);
  assertNoSecret(p);
});

test("external network guard rejects while a synthetic loopback upstream is reachable", async () => {
  expect(() => fetch("https://example.invalid/")).toThrow();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("local-ok") });
  try { expect(await (await fetch(`http://127.0.0.1:${server.port}`)).text()).toBe("local-ok"); }
  finally { server.stop(true); }
});

test("first outer observation wins over recursive converted inputs", async () => {
  expect(typeof traces.observeRequestContext).toBe("function");
  const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
    traces.observeRequestContext({ messages: [{ role: "user", content: "original" }] }, "/v1/messages");
    return traces.withRequestTrace(new Request("http://localhost/v1/chat/completions", { method: "POST" }), async () => {
      traces.observeRequestContext({ messages: [{ role: "assistant", content: "converted" }] }, "/v1/chat/completions");
      return new Response("ok");
    });
  });
  await res.text();
  const detail = traces.readTraces(res.headers.get("x-openselect-request-id")!) as any;
  expect(detail.contextProfile.protocol).toBe("messages");
  expect(detail.contextProfile.parts.user).toMatchObject({ count: 1, utf8Bytes: 8 });
  expect(detail.contextProfile.parts.assistant.count).toBe(0);
});

test("supported version prefixes are observed", async () => {
  const versioned = await traces.withRequestTrace(new Request("http://localhost/v1beta/messages", { method: "POST" }), async () => {
    traces.observeRequestContext({ messages: [{ role: "user", content: "v1beta" }] }, "/v1beta/messages");
    return new Response("ok");
  });
  await versioned.text();
  expect((traces.readTraces(versioned.headers.get("x-openselect-request-id")!) as any).contextProfile?.parts.user.utf8Bytes).toBe(6);
});

test("unsupported outer requests cannot inherit a child profile", async () => {
  const other = await traces.withRequestTrace(new Request("http://localhost/v1beta/models/fixture:generateContent", { method: "POST" }), async () => {
    traces.observeRequestContext({ contents: [{ role: "user", parts: [{ text: "original" }] }] }, "/v1beta/models/fixture:generateContent");
    traces.observeRequestContext({ messages: [{ role: "user", content: "converted" }] }, "/v1/messages");
    return new Response("ok");
  });
  await other.text();
  expect((traces.readTraces(other.headers.get("x-openselect-request-id")!) as any).contextProfile).toBeNull();
});

test("an outer body not parsed at all cannot be replaced by a nested request", async () => {
  const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), () =>
    traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
      traces.observeRequestContext({ messages: [{ role: "user", content: "nested" }] }, "/v1/messages");
      return new Response("ok");
    }));
  await res.text();
  expect((traces.readTraces(res.headers.get("x-openselect-request-id")!) as any).contextProfile).toBeNull();
});

test("observer exceptions do not prevent the original handler from reaching upstream", async () => {
  expect(typeof traces.observeRequestContext).toBe("function");
  let hits = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { hits++; return new Response("upstream-ok"); } });
  try {
    const bad = Object.defineProperty({}, "messages", { get() { throw new Error(secret); } });
    const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
      traces.observeRequestContext(bad, "/v1/messages");
      return traces.tracedFetch(`http://127.0.0.1:${server.port}`, {}, { provider: "fixture", model: "fixture", accountId: "fixture" });
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("upstream-ok");
    expect(hits).toBe(1);
    const detail = traces.readTraces(res.headers.get("x-openselect-request-id")!) as any;
    expect(detail.contextProfile).toBeNull();
    assertNoSecret(detail);
  } finally { server.stop(true); }
});

test("real proxy trace profiles original JSON while unknown content reaches local native upstream unchanged", async () => {
  let received: any;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    received = await req.json();
    return Response.json({ type: "message", role: "assistant", content: [], usage: { input_tokens: 12, output_tokens: 7 } });
  } });
  try {
    const { defaultConfig } = await import("../src/config");
    const { Runtime } = await import("../src/state");
    const { handleProxyRequest } = await import("../src/proxy");
    const cfg = defaultConfig();
    cfg.accounts = [{ id: "synthetic", label: "synthetic", integration: "zai", key: "synthetic-only", enabled: true, addedAt: 0, baseUrl: `http://127.0.0.1:${server.port}` }];
    const body = { model: "zai/glm-5.3-flash", max_tokens: 32, messages: [{ role: "user", content: [{ type: secret, payload: secret }, { type: "text", text: "hi" }] }] };
    const before = structuredClone(body);
    const res = await handleProxyRequest(new Runtime(cfg, { models: {}, limits: {} }), new Request("http://localhost/v1/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(res.status).toBe(200);
    await res.text();
    expect(body).toEqual(before);
    expect(received.messages).toEqual(before.messages);
    const { startDashboard } = await import("../src/dashboard");
    const dash = startDashboard(new Runtime(cfg, { models: {}, limits: {} }), { hostname: "127.0.0.1", port: 0 });
    try {
      const api = await fetch(`http://127.0.0.1:${dash.server.port}/api/traces?id=${encodeURIComponent(res.headers.get("x-openselect-request-id")!)}`);
      expect(api.status).toBe(200);
      const detail = await api.json() as any;
      expect(detail.contextProfile).toMatchObject({ scope: "submitted_input_only", protocol: "messages" });
      expect(detail.contextProfile.parts.unknown.count).toBe(1);
      expect(detail.usage).toMatchObject({ inputTokens: 12, outputTokens: 7 });
      assertNoSecret(detail);
    } finally { dash.stop(); }
  } finally { server.stop(true); }
});

test("Chat and Responses proxy inputs reach local upstream with separately queryable profiles", async () => {
  const seen: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push(path);
    await req.json();
    return path.endsWith("/responses")
      ? Response.json({ id: "fixture-response", output: [], usage: { input_tokens: 3, output_tokens: 1 } })
      : Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
  } });
  try {
    const { defaultConfig } = await import("../src/config");
    const { Runtime } = await import("../src/state");
    const { handleProxyRequest } = await import("../src/proxy");
    const cfg = defaultConfig();
    cfg.accounts = [{ id: "synthetic", label: "synthetic", integration: "commandcode", key: "synthetic-only", enabled: true, addedAt: 0, baseUrl: `http://127.0.0.1:${server.port}` }];
    const runtime = new Runtime(cfg, { models: {}, limits: {} });
    const send = (path: string, body: object) => handleProxyRequest(runtime, new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const chat = await send("/v1/chat/completions", { model: "commandcode/deepseek-v4.1-flash", messages: [{ role: "developer", content: "dev" }, { role: "user", content: "hi" }] });
    const responses = await send("/v1/responses", { model: "commandcode/deepseek-v4.1-flash", previous_response_id: secret, input: [{ role: "user", content: "next" }] });
    expect(chat.status).toBe(200);
    expect(responses.status).toBe(200);
    await Promise.all([chat.text(), responses.text()]);
    const c = (traces.readTraces(chat.headers.get("x-openselect-request-id")!) as any).contextProfile;
    const r = (traces.readTraces(responses.headers.get("x-openselect-request-id")!) as any).contextProfile;
    expect(c).toMatchObject({ protocol: "chat_completions", parts: { developer: { count: 1, utf8Bytes: 3 }, user: { count: 1, utf8Bytes: 2 } } });
    expect(r).toMatchObject({ protocol: "responses", coverage: "visible_input_with_server_reference", references: { previousResponse: true } });
    expect(seen.some(path => path.endsWith("/chat/completions"))).toBe(true);
    expect(seen.some(path => path.endsWith("/responses"))).toBe(true);
    assertNoSecret(r);
  } finally { server.stop(true); }
});

test("translated upstream still reports the original Messages structure", async () => {
  let received: any;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    received = await req.json();
    return Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 15, completion_tokens: 2 } });
  } });
  try {
    const { defaultConfig } = await import("../src/config");
    const { Runtime } = await import("../src/state");
    const { handleProxyRequest } = await import("../src/proxy");
    const cfg = defaultConfig();
    cfg.accounts = [{ id: "synthetic", label: "synthetic", integration: "commandcode", key: "synthetic-only", enabled: true, addedAt: 0, baseUrl: `http://127.0.0.1:${server.port}` }];
    const body = { model: "commandcode/deepseek-v4.1-flash", max_tokens: 32, system: "sys", messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "call", name: "lookup", input: { q: "ask" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call", content: "answer" }, { type: "text", text: "ok" }] },
    ] };
    const res = await handleProxyRequest(new Runtime(cfg, { models: {}, limits: {} }), new Request("http://localhost/v1/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(res.status).toBe(200);
    await res.text();
    expect(received.messages.some((m: any) => m.role === "tool")).toBe(true);
    const p = (traces.readTraces(res.headers.get("x-openselect-request-id")!) as any).contextProfile;
    expect(p.protocol).toBe("messages");
    expect(p.parts.user).toMatchObject({ count: 1, utf8Bytes: 2 });
    expect(p.parts.toolCalls.count).toBe(1);
    expect(p.parts.toolResults).toMatchObject({ count: 1, utf8Bytes: 6 });
  } finally { server.stop(true); }
});

test("observation failures do not turn a handler failure into success or a later profile", async () => {
  const bad = Object.defineProperty({}, "messages", { get() { throw new Error(secret); } });
  const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
    traces.observeRequestContext(bad, "/v1/messages");
    traces.observeRequestContext({ messages: [{ role: "user", content: "converted" }] }, "/v1/messages");
    throw new Error("synthetic original failure");
  });
  expect(res.status).toBe(500);
  await res.text();
  expect((traces.readTraces(res.headers.get("x-openselect-request-id")!) as any).contextProfile).toBeNull();
});

test("concurrent traces are isolated and missing historical IDs are null", async () => {
  expect(typeof traces.observeRequestContext).toBe("function");
  const run = (text: string, delay: number) => traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
    traces.observeRequestContext({ messages: [{ role: "user", content: text }] }, "/v1/messages");
    await Bun.sleep(delay);
    return new Response("ok");
  });
  const [a, b] = await Promise.all([run("abc", 15), run("123456789", 1)]);
  await Promise.all([a.text(), b.text()]);
  const pa = (traces.readTraces(a.headers.get("x-openselect-request-id")!) as any).contextProfile;
  const pb = (traces.readTraces(b.headers.get("x-openselect-request-id")!) as any).contextProfile;
  expect(pa.parts.user.utf8Bytes).toBe(3);
  expect(pb.parts.user.utf8Bytes).toBe(9);
  expect((traces.readTraces("synthetic-historical-missing") as any).contextProfile).toBeNull();
});

test("bounded cache eviction yields null instead of fabricated empty profile", async () => {
  expect(typeof traces.observeRequestContext).toBe("function");
  let first = "", last = "";
  for (let i = 0; i < 260; i++) {
    const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
      traces.observeRequestContext({ messages: [{ role: "user", content: "a" }] }, "/v1/messages");
      return new Response("ok");
    });
    await res.text();
    last = res.headers.get("x-openselect-request-id")!;
    if (!i) first = last;
  }
  expect((traces.readTraces(first) as any).contextProfile).toBeNull();
  expect((traces.readTraces(last) as any).contextProfile.parts.user.utf8Bytes).toBe(1);
});

test("a fresh process sees an old trace but no in-memory profile", async () => {
  expect(typeof traces.observeRequestContext).toBe("function");
  const res = await traces.withRequestTrace(new Request("http://localhost/v1/messages", { method: "POST" }), async () => {
    traces.observeRequestContext({ messages: [{ role: "user", content: "a" }] }, "/v1/messages");
    return new Response("ok");
  });
  await res.text();
  const id = res.headers.get("x-openselect-request-id")!;
  const source = `if(!process.env.OPENSELECT_TEST_ROOT || !process.env.HOME?.startsWith(process.env.OPENSELECT_TEST_ROOT + '/') || !process.env.OPENSELECT_DB_PATH?.startsWith(process.env.OPENSELECT_TEST_ROOT + '/')) throw new Error('isolation missing'); for(const k of Object.keys(process.env)) if(/^(OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|DEEPSEEK|ZAI|MINIMAX|OLLAMA|AWS|OPENCODE|CHATGPT)_/i.test(k) || /(?:API_KEY|ACCESS_TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k)) throw new Error('credential variable'); await import(${JSON.stringify(resolve(import.meta.dir, "isolated-test-guard.ts"))}); const {readTraces}=await import(${JSON.stringify(resolve(import.meta.dir, "../src/request_trace.ts"))}); const d=readTraces(${JSON.stringify(id)}); if(d.traces.length!==1 || d.contextProfile!==null) throw new Error('restart profile mismatch'); console.log('restart-null-ok');`;
  const child = Bun.spawn({ cmd: [process.execPath, "-e", source], cwd: process.cwd(), env: process.env, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ code, out: out.trim(), err }).toEqual({ code: 0, out: "restart-null-ok", err: "" });
});
