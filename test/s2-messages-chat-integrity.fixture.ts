import "./isolated-test-guard";
import { afterAll, expect, test } from "bun:test";

const { defaultConfig } = await import("../src/config");
const { Runtime } = await import("../src/state");
const { loadLocalCatalog } = await import("../src/catalog");
const { handleProxyRequest } = await import("../src/proxy");

type Captured = { path: string; body: Record<string, any> };
const calls: Captured[] = [];
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const body = await req.json() as Record<string, any>;
    const path = new URL(req.url).pathname;
    calls.push({ path, body });
    if (path.endsWith("/chat/completions")) {
      return Response.json({ id: "test-chat", choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }
    return Response.json({ id: "test-message", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
  },
});
afterAll(() => upstream.stop(true));

const cfg = defaultConfig();
cfg.upstream.base = `http://127.0.0.1:${upstream.port}`;
cfg.policy.freeFirst = [];
cfg.policy.freeFirstMode = "off";
cfg.accounts = [
  { id: "go", label: "test go", integration: "opencode-go", key: "fixture-go", enabled: true, addedAt: 0 },
  { id: "cc", label: "test cc", integration: "commandcode", key: "fixture-cc", enabled: true, addedAt: 0, baseUrl: `http://127.0.0.1:${upstream.port}` },
  { id: "native", label: "test native", integration: "zai", key: "fixture-native", enabled: true, addedAt: 0, baseUrl: `http://127.0.0.1:${upstream.port}` },
];
cfg.customRoutes = [{ id: "my/native", name: "Native", enabled: true, version: 1, mode: "cross-model", candidates: [
  { id: "native-candidate", provider: "zai", model: "glm-5.3-flash", enabled: true, accounts: { mode: "ids", ids: ["native"] } },
] }];
const rt = new Runtime(cfg, await loadLocalCatalog());
const send = (model: string, messages: unknown[], stream = false) => handleProxyRequest(rt, new Request("http://localhost/v1/messages", {
  method: "POST",
  headers: { "content-type": "application/json", "x-openselect-no-deepseek-fallback": "1" },
  body: JSON.stringify({ model, max_tokens: 100, stream, messages }),
}));

const history = [
  { role: "user", content: "start" },
  { role: "assistant", content: [
    { type: "text", text: "two calls" },
    { type: "tool_use", id: "call_a", name: "A", input: { x: 1 } },
    { type: "tool_use", id: "call_b", name: "B", input: { y: 2 } },
  ] },
  { role: "user", content: [
    { type: "tool_result", tool_use_id: "call_a", content: "result a" },
    { type: "tool_result", tool_use_id: "call_b", content: "result b" },
  ] },
  { role: "assistant", content: [{ type: "tool_use", id: "call_c", name: "C", input: { z: 3 } }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "call_c", content: "result c" }, { type: "text", text: "continue" }] },
];
const expectedMessages = [
  { role: "user", content: "start" },
  { role: "assistant", content: "two calls", tool_calls: [
    { id: "call_a", type: "function", function: { name: "A", arguments: '{"x":1}' } },
    { id: "call_b", type: "function", function: { name: "B", arguments: '{"y":2}' } },
  ] },
  { role: "tool", tool_call_id: "call_a", content: "result a" },
  { role: "tool", tool_call_id: "call_b", content: "result b" },
  { role: "assistant", content: null, tool_calls: [{ id: "call_c", type: "function", function: { name: "C", arguments: '{"z":3}' } }] },
  { role: "tool", tool_call_id: "call_c", content: "result c" },
  { role: "user", content: "continue" },
];
const expectedError = {
  type: "invalid_request_error",
  code: "openselect_unsupported_content_block",
  message: "Messages history contains content that cannot be converted to Chat without loss.",
};

for (const model of ["deepseek-v4.1-flash", "commandcode/glm-5.3-flash"]) {
  test(`${model}: text and multi-turn tool history reach local Chat upstream`, async () => {
    calls.length = 0;
    const original = structuredClone(history);
    const response = await send(model, history);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toEndWith("/chat/completions");
    expect(calls[0]!.body.messages).toEqual(expectedMessages);
    expect(history).toEqual(original);
  });

  for (const [label, block] of [
    ["redacted", { type: "redacted_thinking", data: "secret-redacted" }],
    ["unknown", { type: "future_extension", content: "secret-extension" }],
  ] as const) {
    for (const stream of [false, true]) {
      test(`${model}: mixed ${label} ${stream ? "stream" : "non-stream"} returns structured rejection before upstream`, async () => {
        calls.length = 0;
        const messages = [{ role: "user", content: "start" }, { role: "assistant", content: [{ type: "text", text: "visible" }, block] }];
        const original = structuredClone(messages);
        const response = await send(model, messages, stream);
        expect({ status: response.status, upstreamCalls: calls.length }).toEqual({ status: 400, upstreamCalls: 0 });
        const body = await response.json() as { error: unknown };
        expect(body.error).toEqual(expectedError);
        expect(messages).toEqual(original);
      });
    }
  }
}

test("native custom Messages route forwards opaque and unknown blocks unchanged", async () => {
  calls.length = 0;
  const messages = [{ role: "assistant", content: [
    { type: "redacted_thinking", data: "opaque-fixture" },
    { type: "future_extension", value: "opaque-extension" },
    { type: "text", text: "answer" },
  ] }, { role: "user", content: "continue" }];
  const original = structuredClone(messages);
  const response = await send("my/native", messages);
  expect(response.status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.path).toEndWith("/messages");
  expect(calls[0]!.body.messages).toEqual(original);
  expect(messages).toEqual(original);
});
