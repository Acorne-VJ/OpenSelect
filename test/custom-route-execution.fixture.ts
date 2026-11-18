import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "openselect-custom-exec-"));
if (!home.startsWith(join(tmpdir(), "openselect-custom-exec-"))) throw new Error("isolated HOME required");
process.env.HOME = home;
process.env.OPENSELECT_DB_PATH = join(home, "test.sqlite");
if (!process.env.OPENSELECT_DB_PATH.startsWith(home + "/")) throw new Error("isolated DB required");
process.env.OPENSELECT_CHATGPT_PROXY = "";
const originalFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const target = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (!["127.0.0.1", "localhost"].includes(target.hostname)) throw new Error("test guard blocked nonlocal upstream");
  return originalFetch(input, init);
}) as typeof fetch;
const { defaultConfig } = await import("../src/config");
const { Runtime } = await import("../src/state");
const { handleProxyRequest } = await import("../src/proxy");
const calls: Array<{ model: string; key: string; body?: any }> = [];
const bodies: any[] = [];
let fail = "";
let failureStatus = 503;
let stream = false;
let hold: Promise<void> | undefined;
let holdModel = "glm-5.3-flash";
let notifyStart: (() => void) | undefined;
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as { model: string };
    const key =
      req.headers.get("authorization") ??
      (req.headers.has("x-api-key") ? `ApiKey ${req.headers.get("x-api-key")}` : "");
    bodies.push(body);
    calls.push(key === "Bearer test-chatgpt" ? { model: body.model, key, body } : { model: body.model, key });
    if (hold && body.model === holdModel) {
      notifyStart?.();
      await hold;
    }
    if (body.model === fail) return Response.json({ error: { message: "unavailable" } }, { status: failureStatus });
    if (new URL(req.url).pathname.endsWith("/chat/completions"))
      return Response.json({
        id: "chat",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    if (key === "Bearer test-chatgpt") {
      const result = {
        id: "resp_test",
        output: [{ type: "function_call", call_id: "call_1", name: "Read", arguments: '{"path":"x"}' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: result })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }
    if (stream)
      return new Response(
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"first"}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: body.model,
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  },
});
const cfg = defaultConfig();
cfg.policy.freeFirst = ["some-free-model"];
cfg.policy.clientAccounts = { unknown: "outside" };
cfg.accounts = ["a", "b", "outside"].map((id) => ({
  id,
  label: id,
  integration: "zai",
  key: `test-${id}`,
  enabled: true,
  addedAt: 0,
  baseUrl: `http://127.0.0.1:${upstream.port}`,
}));
const candidate = (id: string, model: string, account: string) => ({
  id,
  provider: "zai" as const,
  model,
  enabled: true,
  accounts: { mode: "ids" as const, ids: [account] },
});
cfg.upstream.base = `http://127.0.0.1:${upstream.port}`;
cfg.accounts.push({ id: "go", label: "go", integration: "opencode-go", key: "test-go", enabled: true, addedAt: 0 });
cfg.accounts.push({
  id: "cc",
  label: "cc",
  integration: "commandcode",
  key: "test-cc",
  enabled: true,
  addedAt: 0,
  baseUrl: `http://127.0.0.1:${upstream.port}`,
});
cfg.accounts.push({
  id: "cg",
  label: "cg",
  integration: "chatgpt",
  key: "test-chatgpt",
  enabled: true,
  addedAt: 0,
  baseUrl: `http://127.0.0.1:${upstream.port}`,
  oauth: {
    accessToken: "test-chatgpt",
    refreshToken: "test-refresh",
    idToken: "test-id",
    accountId: "test",
    expiresAt: Date.now() + 3600000,
    lastRefresh: Date.now(),
  },
});
cfg.customRoutes = [
  {
    id: "my/one",
    name: "One",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [candidate("a", "glm-5.3-flash", "a"), candidate("b", "glm-5.3", "b")],
  },
  {
    id: "my/two",
    name: "Two",
    enabled: true,
    version: 2,
    mode: "cross-model",
    candidates: [candidate("b", "glm-5.3", "b"), candidate("a", "glm-5.3-flash", "a")],
  },
  {
    id: "my/off",
    name: "Off",
    enabled: false,
    version: 1,
    mode: "cross-model",
    candidates: [candidate("a", "glm-5.3-flash", "a")],
  },
  {
    id: "my/tool",
    name: "Tool",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      { id: "cg", provider: "chatgpt", model: "gpt-5.5", enabled: true, accounts: { mode: "ids", ids: ["cg"] } },
      candidate("a", "glm-5.3-flash", "a"),
    ],
  },
  {
    id: "my/go",
    name: "Go",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "go",
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
        enabled: true,
        accounts: { mode: "ids", ids: ["go"] },
      },
    ],
  },
  {
    id: "my/s2b-go",
    name: "S2b Go",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "go",
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
        enabled: true,
        accounts: { mode: "ids", ids: ["go"] },
      },
      candidate("a", "glm-5.3-flash", "a"),
    ],
  },
  {
    id: "my/s2b-cc",
    name: "S2b CC",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "cc",
        provider: "commandcode",
        model: "z-ai/glm-5.3-flash",
        enabled: true,
        accounts: { mode: "ids", ids: ["cc"] },
      },
      candidate("a", "glm-5.3-flash", "a"),
    ],
  },
  {
    id: "my/s2b-go-native",
    name: "S2b Go Native",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "go-native",
        provider: "opencode-go",
        model: "qwen3.8-max",
        enabled: true,
        accounts: { mode: "ids", ids: ["go"] },
      },
      candidate("a", "glm-5.3-flash", "a"),
    ],
  },
  {
    id: "my/s2b-go-responses",
    name: "S2b Go Responses",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "go-responses",
        provider: "opencode-go",
        model: "grok-4.7",
        enabled: true,
        accounts: { mode: "ids", ids: ["go"] },
      },
    ],
  },
  {
    id: "my/s2b-google",
    name: "S2b Google",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "go-google",
        provider: "opencode-go",
        model: "gemini-4-argon-contributor",
        enabled: true,
        accounts: { mode: "ids", ids: ["go"] },
      },
      candidate("a", "glm-5.3-flash", "a"),
    ],
  },
];
const { loadLocalCatalog } = await import("../src/catalog");
const rt = new Runtime(cfg, await loadLocalCatalog());
const send = (model: string, session: string) =>
  handleProxyRequest(
    rt,
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": session },
      body: JSON.stringify({ model, max_tokens: 100, messages: [{ role: "user", content: "hi" }] }),
    }),
  );

test("custom entry order is independent and explicitly selected pools cannot expand", async () => {
  calls.length = 0;
  fail = "";
  expect((await send("my/one", "one")).status).toBe(200);
  expect((await send("my/two", "two")).status).toBe(200);
  expect(calls).toEqual([
    { model: "glm-5.3-flash", key: "Bearer test-a" },
    { model: "glm-5.3", key: "Bearer test-b" },
  ]);
});

test("first candidate failure falls back only to configured next candidate", async () => {
  calls.length = 0;
  fail = "glm-5.3-flash";
  const result = await send("my/one", "fallback");
  expect(result.status).toBe(200);
  await result.text();
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b"]);
  const { readTraces } = await import("../src/request_trace");
  const trace = readTraces(result.headers.get("x-openselect-request-id")!) as any;
  expect(trace.traces[0]).toMatchObject({ route_id: "my/one", route_version: 1 });
  expect(trace.attempts.map((x: any) => [x.candidate_id, x.account_id, x.failure_scope, x.failure_reason])).toEqual([
    ["a", "a", "transient", "HTTP 503"],
    ["b", "b", null, null],
  ]);
});

test("disabled route fails without sending upstream", async () => {
  calls.length = 0;
  expect((await send("my/off", "disabled")).status).toBeGreaterThanOrEqual(400);
  expect(calls).toEqual([]);
});

test("in-flight route uses the original config and account pool", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  let release!: () => void, started!: () => void;
  hold = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (started = r));
  notifyStart = started;
  const pending = send("my/one", "snapshot");
  await ready;
  const previous = structuredClone(cfg.customRoutes![0]!);
  cfg.customRoutes![0]!.version = 2;
  cfg.customRoutes![0]!.candidates[1]!.accounts = { mode: "ids", ids: ["outside"] };
  release();
  const response = await pending;
  expect(response.status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b"]);
  cfg.customRoutes![0] = previous;
  hold = undefined;
  notifyStart = undefined;
  fail = "";
});

test("explicit reselect returns only the chosen session to configured order", async () => {
  const { customRouteBindingKey } = await import("../src/custom_routes");
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  expect((await send("my/one", "reselect-a")).status).toBe(200);
  rt.states.clear();
  expect((await send("my/one", "reselect-b")).status).toBe(200);
  fail = "";
  rt.states.clear();
  expect(rt.clearCustomRouteBinding(customRouteBindingKey("my/one", "local-default", "reselect-a"))).toBe(true);
  expect((await send("my/one", "reselect-a")).status).toBe(200);
  expect((await send("my/one", "reselect-b")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual([
    "Bearer test-a",
    "Bearer test-b",
    "Bearer test-a",
    "Bearer test-b",
    "Bearer test-a",
    "Bearer test-b",
  ]);
});

test("reselect prevents an in-flight older request from restoring a binding", async () => {
  const { customRouteBindingKey } = await import("../src/custom_routes");
  const key = customRouteBindingKey("my/one", "local-default", "reselect-race");
  rt.states.clear();
  calls.length = 0;
  fail = "";
  let release!: () => void, started!: () => void;
  hold = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (started = r));
  notifyStart = started;
  const pending = send("my/one", "reselect-race");
  try {
    await ready;
    expect(rt.clearCustomRouteBinding(key)).toBe(false);
    release();
    expect((await pending).status).toBe(200);
    expect(rt.getCustomRouteBinding(key)).toBeUndefined();
  } finally {
    release();
    hold = undefined;
    notifyStart = undefined;
  }
});

test("client request errors do not try another account", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  failureStatus = 400;
  const response = await send("my/one", "bad-request");
  expect(response.status).toBe(400);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
  fail = "";
  failureStatus = 503;
});

test("sticky binding is isolated by logical route", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  expect((await send("my/one", "sticky")).status).toBe(200);
  fail = "";
  rt.states.clear();
  expect((await send("my/one", "sticky")).status).toBe(200);
  const route = cfg.customRoutes![1]!;
  route.candidates.reverse();
  try {
    expect((await send("my/two", "sticky")).status).toBe(200);
    expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b", "Bearer test-b", "Bearer test-a"]);
  } finally {
    route.candidates.reverse();
  }
});

test("client identity changes do not break a compatible session binding", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  const invoke = (client: string) =>
    handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "client-change", "x-openselect-client": client },
        body: JSON.stringify({ model: "my/one", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
  expect((await invoke("opencode")).status).toBe(200);
  fail = "";
  rt.states.clear();
  expect((await invoke("claude-code")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b", "Bearer test-b"]);
});

test("requests without a session never retain a custom binding", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  const invoke = () =>
    handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "my/one", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
  expect((await invoke()).status).toBe(200);
  fail = "";
  rt.states.clear();
  expect((await invoke()).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b", "Bearer test-a"]);
});

test("a bound candidate is skipped when new history is incompatible", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const invoke = (messages: unknown[], client: string) =>
    handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "bound-history", "x-openselect-client": client },
        body: JSON.stringify({ model: "my/tool", max_tokens: 100, messages }),
      }),
    );
  expect((await invoke([{ role: "user", content: "first" }], "opencode")).status).toBe(200);
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: [{ type: "thinking", thinking: "reason", signature: "opaque" }] },
    { role: "user", content: "continue" },
  ];
  expect((await invoke(messages, "claude-code")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-chatgpt", "Bearer test-a"]);
  expect(bodies[1].messages).toEqual(messages);
});

test("project namespaces do not share custom bindings", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "glm-5.3-flash";
  const project = (name: string) =>
    handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "same", "x-openselect-project": name },
        body: JSON.stringify({ model: "my/one", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
  expect((await project("a")).status).toBe(200);
  fail = "";
  rt.states.clear();
  expect((await project("b")).status).toBe(200);
  expect((await project("a")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a", "Bearer test-b", "Bearer test-a", "Bearer test-b"]);
});

test("unsupported endpoint and disabled model never hit upstream", async () => {
  calls.length = 0;
  const res = await handleProxyRequest(
    rt,
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "my/one", messages: [] }),
    }),
  );
  expect(res.status).toBe(400);
  expect(((await res.json()) as any).error.type).toBe("openselect_unsupported_protocol");
  expect(calls).toEqual([]);
});

test("started stream never appends another candidate", async () => {
  rt.states.clear();
  calls.length = 0;
  stream = true;
  const res = await send("my/one", "stream");
  expect(res.status).toBe(200);
  try {
    await res.text();
  } catch {
    /* interrupted output is propagated */
  }
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
  stream = false;
});

test("an error after streamed content does not invoke a second candidate", async () => {
  rt.states.clear();
  const guarded = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = (async () => {
    attempts++;
    let sent = false;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(
              new TextEncoder().encode(
                'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"first"}}\n\n',
              ),
            );
          } else controller.error(new Error("mock stream interrupted"));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as unknown as typeof fetch;
  try {
    const response = await send("my/one", "broken-stream");
    expect(response.status).toBe(200);
    try {
      await response.text();
    } catch {
      /* expected interrupted stream */
    }
    expect(attempts).toBe(1);
    const { readTraces } = await import("../src/request_trace");
    const trace = readTraces(response.headers.get("x-openselect-request-id")!) as any;
    expect(trace.attempts[0]).toMatchObject({
      candidate_id: "a",
      failure_scope: "transient",
      failure_reason: "stream interrupted",
    });
  } finally {
    globalThis.fetch = guarded;
  }
});

test("model list exposes enabled route without claiming capabilities", async () => {
  const response = await handleProxyRequest(rt, new Request("http://localhost/v1/models"));
  const data = ((await response.json()) as any).data;
  const item = data.find((x: any) => x.id === "my/one");
  expect(item.display_name).toBe("One");
  expect(item.input_modalities).toBeUndefined();
  expect(data.some((x: any) => x.id === "my/off")).toBe(false);
});

test("custom Go candidate reuses the generic adapter without escaping its pool", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "";
  expect((await send("my/go", "go")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-go"]);
});

test("legacy direct and coding-auto routes still work", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "";
  expect((await send("zai/glm-5.3-flash", "legacy")).status).toBe(200);
  expect((await send("coding-auto", "legacy-auto")).status).toBe(200);
  expect(calls.length).toBe(2);
});

test("ChatGPT translates tool calls and next-turn tool results", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "";
  const tools = [{ name: "Read", input_schema: { type: "object", properties: { path: { type: "string" } } } }];
  const invoke = (messages: any[]) =>
    handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": "tools" },
        body: JSON.stringify({ model: "my/tool", max_tokens: 100, tools, messages }),
      }),
    );
  const first = await invoke([{ role: "user", content: "read x" }]);
  expect(first.status).toBe(200);
  const message = (await first.json()) as any;
  expect(message.content[0].type).toBe("tool_use");
  const next = await invoke([
    { role: "user", content: "read x" },
    { role: "assistant", content: message.content },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "file content" }] },
  ]);
  expect(next.status).toBe(200);
  const input = calls[1]!.body.input;
  expect(input.some((x: any) => x.type === "function_call" && x.call_id === "call_1")).toBe(true);
  expect(input.some((x: any) => x.type === "function_call_output" && x.output === "file content")).toBe(true);
});

test("native Responses preserves reasoning input", async () => {
  rt.states.clear();
  calls.length = 0;
  fail = "";
  const input = [
    { type: "reasoning", id: "rs_1", encrypted_content: "opaque" },
    { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
  ];
  const response = await handleProxyRequest(
    rt,
    new Request("http://localhost/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "my/tool", input }),
    }),
  );
  expect(response.status).toBe(200);
  expect(calls[0]!.body.input).toEqual(input);
});

test("unsupported thinking history is reported if no compatible candidate exists", async () => {
  const route = cfg.customRoutes![3]!;
  route.candidates[1]!.enabled = false;
  rt.states.clear();
  calls.length = 0;
  for (const block of [
    { type: "thinking", thinking: "self-produced", signature: "encrypted" },
    { type: "redacted_thinking", data: "opaque" },
  ]) {
    const body = {
      model: "my/tool",
      max_tokens: 100,
      messages: [
        { role: "user", content: "first" },
        { role: "assistant", content: [block, { type: "text", text: "answer" }] },
        { role: "user", content: "continue" },
      ],
    };
    const response = await handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as any).error.type).toBe("openselect_unsupported_history");
    expect(calls).toHaveLength(0);
  }
  route.candidates[1]!.enabled = true;
});

test("failed ChatGPT candidate sends complete tool history to native fallback", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "gpt-5.5";
  const messages = [
    { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "Read", input: { path: "x" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "file content" }] },
  ];
  const tools = [{ name: "Read", input_schema: { type: "object" } }];
  const response = await handleProxyRequest(
    rt,
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "my/tool", max_tokens: 100, messages, tools }),
    }),
  );
  expect(response.status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-chatgpt", "Bearer test-a"]);
  expect(bodies[1].messages).toEqual(messages);
  expect(bodies[1].tools).toEqual(tools);
  fail = "";
});

test("thinking history is explicitly incompatible with ChatGPT and is preserved on native fallback", async () => {
  const { previewCustomRoute } = await import("../src/custom_route_execution");
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  for (const block of [
    { type: "thinking", thinking: "reason", signature: "opaque" },
    { type: "redacted_thinking", data: "opaque" },
  ]) {
    rt.states.clear();
    calls.length = 0;
    bodies.length = 0;
    const body = {
      model: "my/tool",
      max_tokens: 100,
      messages: [
        { role: "user", content: "first" },
        { role: "assistant", content: [block, { type: "tool_use", id: "call_1", name: "Read", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "ok" }] },
      ],
      tools: [{ name: "Read", input_schema: { type: "object" } }],
    };
    const plan = previewCustomRoute(rt, cfg.customRoutes![3]!, body, "messages");
    expect(plan.skipped.some((x) => x.reason === "unsupported-history")).toBe(true);
    const response = await handleProxyRequest(
      rt,
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(200);
    expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
    expect(bodies[0].messages).toEqual(body.messages);
    expect(bodies[0].tools).toEqual(body.tools);
  }
});

test("per-attempt trace context stays isolated across concurrent asynchronous work", async () => {
  const { withCustomRouteTraceContext, getCustomRouteTraceContext } = await import("../src/custom_route_trace_context");
  const run = (candidateId: string, delay: number) =>
    withCustomRouteTraceContext({ routeId: "my/one", version: 7, candidateId }, async () => {
      const snapshot = getCustomRouteTraceContext();
      await Bun.sleep(delay);
      return [snapshot, getCustomRouteTraceContext()];
    });
  const [a, b] = await Promise.all([run("a", 10), run("b", 1)]);
  expect(a).toEqual([
    { routeId: "my/one", version: 7, candidateId: "a" },
    { routeId: "my/one", version: 7, candidateId: "a" },
  ]);
  expect(b).toEqual([
    { routeId: "my/one", version: 7, candidateId: "b" },
    { routeId: "my/one", version: 7, candidateId: "b" },
  ]);
});

const s2bSend = (model: string, messages: unknown[], session: string, project = "local-default") =>
  handleProxyRequest(
    rt,
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": session, "x-openselect-project": project },
      body: JSON.stringify({ model, max_tokens: 100, messages }),
    }),
  );
const s2bHistory = (block: unknown) => [
  { role: "user", content: "first" },
  { role: "assistant", content: [{ type: "text", text: "answer" }, block] },
  { role: "user", content: "continue" },
];

for (const model of ["my/s2b-go", "my/s2b-cc"]) {
  for (const [label, block] of [
    ["redacted", { type: "redacted_thinking", data: "opaque-fixture" }],
    ["unknown", { type: "future_extension", value: "extension-fixture" }],
  ] as const) {
    test(`S2b ${model}: ${label} skips incompatible Chat and preserves history on native Messages`, async () => {
      rt.states.clear();
      calls.length = 0;
      bodies.length = 0;
      fail = "";
      const messages = s2bHistory(block);
      const original = structuredClone(messages);
      const response = await s2bSend(model, messages, `fallback-${model}-${label}`);
      expect(response.status).toBe(200);
      expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
      expect(bodies[0].messages).toEqual(original);
      expect(messages).toEqual(original);
    });
  }

  test(`S2b ${model}: all incompatible candidates fail before inference with stable history error`, async () => {
    rt.states.clear();
    calls.length = 0;
    bodies.length = 0;
    fail = "";
    const route = cfg.customRoutes!.find((x) => x.id === model)!;
    route.candidates[1]!.enabled = false;
    try {
      const response = await s2bSend(
        model,
        s2bHistory({ type: "future_extension", value: "secret-fixture" }),
        `only-${model}`,
      );
      const payload = (await response.json()) as any;
      expect(response.status).toBe(400);
      expect(payload.error.type).toBe("openselect_unsupported_history");
      expect(payload.error.message).toBe("No eligible candidate can preserve this message history");
      expect(JSON.stringify(payload)).not.toContain("secret-fixture");
      expect(calls).toHaveLength(0);
    } finally {
      route.candidates[1]!.enabled = true;
    }
  });

  test(`S2b ${model}: bound Chat candidate is rechecked when unknown history appears`, async () => {
    rt.states.clear();
    calls.length = 0;
    bodies.length = 0;
    fail = "";
    const session = `bound-${model}`;
    expect((await s2bSend(model, [{ role: "user", content: "first" }], session)).status).toBe(200);
    const messages = s2bHistory({ type: "future_extension", value: "opaque" });
    expect((await s2bSend(model, messages, session)).status).toBe(200);
    expect(calls.map((x) => x.key)).toEqual([
      model === "my/s2b-go" ? "Bearer test-go" : "Bearer test-cc",
      "Bearer test-a",
    ]);
    expect(bodies[1].messages).toEqual(messages);
  });
}

test("S2b compatible unsigned DeepSeek thinking still reaches its Chat candidate", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const messages = s2bHistory({ type: "thinking", thinking: "reasoning", signature: "" });
  expect((await s2bSend("my/s2b-go", messages, "thinking-compatible")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-go"]);
  expect(bodies[0].messages[1]).toMatchObject({ role: "assistant", content: "answer", reasoning_content: "reasoning" });
});

test("S2b native Anthropic on OpenCode Go preserves redacted history without Chat conversion", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const messages = s2bHistory({ type: "redacted_thinking", data: "opaque" });
  expect((await s2bSend("my/s2b-go-native", messages, "native-go")).status).toBe(200);
  expect(calls).toEqual([{ model: "qwen3.8-max", key: "ApiKey test-go" }]);
  expect(bodies[0].messages).toEqual(messages);
});

test("S2b native Responses input is not treated as Messages→Chat history", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const input = [
    { type: "reasoning", id: "r1", encrypted_content: "opaque" },
    { type: "message", role: "user", content: "continue" },
  ];
  const response = await handleProxyRequest(
    rt,
    new Request("http://localhost/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "my/s2b-go-responses", input }),
    }),
  );
  expect(response.status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-go"]);
  expect(bodies[0].input).toEqual(input);
});

test("S2b opaque future_extension history skips Gemini Messages candidate to native Messages fallback", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const { previewCustomRoute } = await import("../src/custom_route_execution");
  const messages = s2bHistory({ type: "future_extension", value: "opaque" });
  const route = cfg.customRoutes!.find((x) => x.id === "my/s2b-google")!;
  const plan = previewCustomRoute(rt, route, { messages }, "messages");
  expect(
    plan.skipped.some(
      (x) => x.candidateId === "go-google" && x.reason === "unsupported-history" && x.detail === "history",
    ),
  ).toBe(true);
  expect((await s2bSend("my/s2b-google", messages, "gemini-unverified")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
  expect(bodies[0].messages).toEqual(messages);
});

test("S2b normal text and supported native tool history keep their existing first candidate", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  expect((await s2bSend("my/s2b-go", [{ role: "user", content: "hello" }], "normal-chat")).status).toBe(200);
  const tools = [
    { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "Read", input: { path: "x" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "ok" }] },
  ];
  expect((await s2bSend("my/one", tools, "normal-tools")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual(["Bearer test-go", "Bearer test-a"]);
  expect(bodies[1].messages).toEqual(tools);
});

test("S2b new fallback binding remains isolated by project and session", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const text = [{ role: "user", content: "hello" }];
  const opaque = s2bHistory({ type: "future_extension", value: "opaque" });
  expect((await s2bSend("my/s2b-go", text, "same", "project-a")).status).toBe(200);
  expect((await s2bSend("my/s2b-go", opaque, "same", "project-b")).status).toBe(200);
  expect((await s2bSend("my/s2b-go", text, "same", "project-a")).status).toBe(200);
  expect((await s2bSend("my/s2b-go", text, "same", "project-b")).status).toBe(200);
  expect((await s2bSend("my/s2b-go", text, "other", "project-b")).status).toBe(200);
  expect(calls.map((x) => x.key)).toEqual([
    "Bearer test-go",
    "Bearer test-a",
    "Bearer test-go",
    "Bearer test-a",
    "Bearer test-go",
  ]);
});

test("S2b reselect generation prevents old in-flight Chat from replacing new native binding", async () => {
  const { customRouteBindingKey } = await import("../src/custom_routes");
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const session = "s2b-generation",
    key = customRouteBindingKey("my/s2b-go", "local-default", session);
  let release!: () => void, started!: () => void;
  holdModel = "deepseek-v4.1-flash";
  hold = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (started = r));
  notifyStart = started;
  const old = s2bSend("my/s2b-go", [{ role: "user", content: "hello" }], session);
  try {
    await ready;
    rt.clearCustomRouteBinding(key);
    const next = await s2bSend("my/s2b-go", s2bHistory({ type: "future_extension", value: "opaque" }), session);
    expect(next.status).toBe(200);
    expect(rt.getCustomRouteBinding(key)?.candidateId).toBe("a");
    release();
    expect((await old).status).toBe(200);
    expect(rt.getCustomRouteBinding(key)?.candidateId).toBe("a");
    expect(calls.map((x) => x.key)).toEqual(["Bearer test-go", "Bearer test-a"]);
  } finally {
    release();
    await old.catch(() => {});
    hold = undefined;
    holdModel = "glm-5.3-flash";
    notifyStart = undefined;
  }
});

for (const [label, block] of [
  ["redacted", { type: "redacted_thinking", data: "opaque" }],
  ["unknown", { type: "future_extension", value: "secret-fixture" }],
] as const) {
  test(`S2b Responses ${label}: skip incompatible conversion and preserve native Messages history`, async () => {
    rt.states.clear();
    calls.length = 0;
    bodies.length = 0;
    fail = "";
    const messages = s2bHistory(block);
    const original = structuredClone(messages);
    const response = await s2bSend("my/tool", messages, `responses-fallback-${label}`);
    expect(response.status).toBe(200);
    expect(calls.map((x) => x.key)).toEqual(["Bearer test-a"]);
    expect(bodies[0].messages).toEqual(original);
    expect(messages).toEqual(original);
  });
}

test("S2b Responses unknown history with no native candidate fails before inference", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const route = cfg.customRoutes!.find((x) => x.id === "my/tool")!;
  route.candidates[1]!.enabled = false;
  try {
    const response = await s2bSend(
      "my/tool",
      s2bHistory({ type: "future_extension", value: "secret-fixture" }),
      "responses-only-unknown",
    );
    const payload = (await response.json()) as any;
    expect(response.status).toBe(400);
    expect(payload.error.type).toBe("openselect_unsupported_history");
    expect(payload.error.message).toBe("No eligible candidate can preserve this message history");
    expect(JSON.stringify(payload)).not.toContain("secret-fixture");
    expect(calls).toHaveLength(0);
  } finally {
    route.candidates[1]!.enabled = true;
  }
});

test("S2b Responses direct Messages conversion returns target-specific structured error before inference", async () => {
  rt.states.clear();
  calls.length = 0;
  bodies.length = 0;
  fail = "";
  const messages: string[] = [];
  for (const block of [
    { type: "future_extension", value: "secret-fixture" },
    { type: "redacted_thinking", data: "opaque-fixture" },
  ]) {
    const response = await s2bSend("chatgpt/gpt-5.5", s2bHistory(block), "responses-direct-unknown");
    const payload = (await response.json()) as any;
    expect(response.status).toBe(400);
    expect(payload.error).toMatchObject({
      type: "invalid_request_error",
      code: "openselect_unsupported_content_block",
    });
    expect(payload.error.message).toBe(
      "Unsupported thinking history or content block: cannot preserve it in Responses translation.",
    );
    expect(JSON.stringify(payload)).not.toContain("secret-fixture");
    expect(JSON.stringify(payload)).not.toContain("opaque-fixture");
    expect(calls).toHaveLength(0);
    messages.push(payload.error.message);
  }
  expect(messages[0]).toBe(messages[1]);
});

process.on("exit", () => upstream.stop(true));
