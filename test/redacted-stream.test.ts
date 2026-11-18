import { describe, expect, test } from "bun:test";
import { normalizeRedactedThinkingStream } from "../src/redacted_stream";

const enc = new TextEncoder();
const frame = (event: string, body: unknown) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
const start = (index: number, block: unknown) =>
  frame("content_block_start", { type: "content_block_start", index, content_block: block });
const delta = (index: number, d: unknown) =>
  frame("content_block_delta", { type: "content_block_delta", index, delta: d });
const stop = (index: number) => frame("content_block_stop", { type: "content_block_stop", index });
const redacted = { type: "redacted_thinking", data: "opaque秘密-NEVER_LOG", thinking: "", signature: "" };
async function run(input: string, chunkSize = 3) {
  const bytes = enc.encode(input);
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize));
      c.close();
    },
  });
  return new Response(normalizeRedactedThinkingStream(source)).text();
}
function events(text: string): any[] {
  return text
    .split(/\r?\n\r?\n/)
    .filter(Boolean)
    .map((e) =>
      JSON.parse(
        e
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n"),
      ),
    );
}

describe("redacted thinking stream normalization", () => {
  test("preserves actual redacted data and every thinking/signature delta in a new block", async () => {
    const input =
      start(0, redacted) +
      delta(0, { type: "thinking_delta", thinking: "思考α" }) +
      delta(0, { type: "thinking_delta", thinking: "second" }) +
      delta(0, { type: "signature_delta", signature: "opaque-signature" }) +
      stop(0);
    const output = await run(input, 1);
    const out = events(output);
    expect(out.map((e) => [e.type, e.index])).toEqual([
      ["content_block_start", 0],
      ["content_block_stop", 0],
      ["content_block_start", 1],
      ["content_block_delta", 1],
      ["content_block_delta", 1],
      ["content_block_delta", 1],
      ["content_block_stop", 1],
    ]);
    expect(out[0].content_block).toEqual(redacted);
    expect(out[2].content_block).toEqual({ type: "thinking", thinking: "", signature: "" });
    expect(out.slice(3, 6).map((e) => e.delta)).toEqual([
      { type: "thinking_delta", thinking: "思考α" },
      { type: "thinking_delta", thinking: "second" },
      { type: "signature_delta", signature: "opaque-signature" },
    ]);
    expect(output).toContain('"data":"opaque秘密-NEVER_LOG"');
  });
  test("legal redacted and thinking blocks remain byte-for-byte unchanged", async () => {
    const input =
      start(0, redacted) +
      stop(0) +
      start(1, { type: "thinking", thinking: "", signature: "" }) +
      delta(1, { type: "thinking_delta", thinking: "🧪" }) +
      stop(1);
    expect(await run(input, 1)).toBe(input);
  });
  test("later text and tool block indexes map without disturbing payload", async () => {
    const input =
      start(0, redacted) +
      delta(0, { type: "signature_delta", signature: "sig" }) +
      stop(0) +
      start(1, { type: "text", text: "" }) +
      delta(1, { type: "text_delta", text: "文本" }) +
      stop(1) +
      start(2, { type: "tool_use", id: "id", name: "tool", input: {} }) +
      delta(2, { type: "input_json_delta", partial_json: '{"key":"值"}' }) +
      stop(2);
    const out = events(await run(input));
    expect(out.map((e) => e.index)).toEqual([0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    expect(out[6].delta.text).toBe("文本");
    expect(out[9].delta.partial_json).toBe('{"key":"值"}');
  });
  test("multiline event and escaped payload preserve their original bytes", async () => {
    const first =
      'event: content_block_start\r\ndata: {"type":"content_block_start",\r\ndata: "index":0,"content_block":{"type":"redacted_thinking","data":"opaque\\u79d8","thinking":"","signature":""}}\r\n\r\n';
    const d =
      'event: content_block_delta\r\ndata: {"type":"content_block_delta",\r\ndata: "index":0,"delta":{"type":"thinking_delta","thinking":"\\u79d8"}}\r\n\r\n';
    const output = await run(first + d + stop(0), 2);
    expect(output.startsWith(first)).toBe(true);
    expect(output).toContain('"thinking":"\\u79d8"');
    expect(events(output)[3].delta.thinking).toBe("秘");
  });
  test("provider path emits normalized stream and retains upstream diagnostics", async () => {
    const root = process.env.OPENSELECT_TEST_ROOT ?? "",
      home = process.env.HOME ?? "";
    if (
      !root.startsWith("/tmp/openselect-stream-test.") ||
      !home.startsWith(`${root}/openselect-test-home-`) ||
      process.env.OPENSELECT_DB_PATH !== `${root}/home/test.sqlite` ||
      process.env.XDG_CONFIG_HOME !== `${root}/home/config` ||
      process.env.XDG_DATA_HOME !== `${root}/home/data`
    )
      throw new Error("isolated HOME, DB and credentials required");
    const { Runtime } = await import("../src/state");
    const { loadCatalog } = await import("../src/catalog");
    const { handleProviderRequest } = await import("../src/provider_proxy");
    const { withRequestTrace } = await import("../src/request_trace");
    const account = {
      id: "fixture",
      label: "fixture",
      integration: "opendesign",
      key: "fixture-only",
      enabled: true,
      addedAt: 0,
      baseUrl: "http://127.0.0.1:1",
    };
    const config: any = {
      version: 1,
      upstream: { base: "http://127.0.0.1:1" },
      proxy: { host: "127.0.0.1", port: 0 },
      dashboard: { host: "127.0.0.1", port: 0 },
      policy: { switchAt: 0.99, maxAttempts: 1, cooldownFallbackSec: 300, sessionTtlSec: 7200 },
      monitor: { pollSec: 300 },
      opencode: { autoActivate: false },
      accounts: [account],
    };
    const rt = new Runtime(config, await loadCatalog());
    const input =
      start(0, redacted) +
      delta(0, { type: "thinking_delta", thinking: "private-thinking" }) +
      delta(0, { type: "signature_delta", signature: "private-signature" }) +
      stop(0);
    const prevFetch = globalThis.fetch,
      prevWarn = console.warn,
      logs: string[] = [];
    globalThis.fetch = (async () =>
      new Response(input, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    console.warn = (...args: unknown[]) => {
      logs.push(args.join(" "));
    };
    const observedDiagnosticSources = new Set<unknown>();
    const captureWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      observedDiagnosticSources.add(args[0]);
      captureWarn(...args);
    };
    const previousSseDiagnostics = process.env.OPENSELECT_SSE_DIAGNOSTICS;
    delete process.env.OPENSELECT_SSE_DIAGNOSTICS;
    try {
      let defaultOutput: ReturnType<typeof events>;
      {
        const body = JSON.stringify({ model: "opendesign/deepseek-v4.1-flash", messages: [], stream: true });
        const req = new Request("http://localhost/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        const response = await withRequestTrace(req, () =>
          handleProviderRequest({
            req,
            url: new URL(req.url),
            bodyBuf: enc.encode(body).buffer,
            requestedModel: "opendesign/deepseek-v4.1-flash",
            route: {
              id: "fixture",
              strict: true,
              candidates: [{ provider: "opendesign", model: "deepseek-v4.1-flash", effort: "max" }],
            },
            rt,
          }),
        );
        defaultOutput = events(await response.text());
      }
      expect(logs).toHaveLength(0);
      process.env.OPENSELECT_SSE_DIAGNOSTICS = "1";
      const body = JSON.stringify({ model: "opendesign/deepseek-v4.1-flash", messages: [], stream: true });
      const req = new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      const response = await withRequestTrace(req, () =>
        handleProviderRequest({
          req,
          url: new URL(req.url),
          bodyBuf: enc.encode(body).buffer,
          requestedModel: "opendesign/deepseek-v4.1-flash",
          route: {
            id: "fixture",
            strict: true,
            candidates: [{ provider: "opendesign", model: "deepseek-v4.1-flash", effort: "max" }],
          },
          rt,
        }),
      );
      const output = events(await response.text());
      expect(output).toEqual(defaultOutput);
      expect(observedDiagnosticSources.size).toBe(2);
      expect(output.map((e) => e.index)).toEqual([0, 0, 1, 1, 1, 1]);
      expect(output[0].content_block.data).toBe(redacted.data);
      const upstream = logs.filter((s) => s.includes("sse_upstream_structure"));
      expect(upstream.some((s) => s.includes("BLOCK_DELTA_MISMATCH"))).toBe(true);
      expect(upstream.every((s) => !s.includes("private-thinking") && !s.includes("NEVER_LOG"))).toBe(true);
    } finally {
      if (previousSseDiagnostics === undefined) {
        delete process.env.OPENSELECT_SSE_DIAGNOSTICS;
      } else {
        process.env.OPENSELECT_SSE_DIAGNOSTICS = previousSseDiagnostics;
      }
      globalThis.fetch = prevFetch;
      console.warn = prevWarn;
    }
  });
  test("unsupported redacted delta returns a fixed error without leaking values", async () => {
    const output = await run(start(0, redacted) + delta(0, { type: "future_delta", data: "DO_NOT_LOG" }) + stop(0));
    expect(events(output).at(-1)).toEqual({
      type: "error",
      error: { type: "api_error", message: "Unsupported upstream redacted thinking delta" },
    });
    expect(output).not.toContain("DO_NOT_LOG");
  });
});
