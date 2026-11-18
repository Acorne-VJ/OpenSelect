import { describe, expect, test } from "bun:test";
import { tapUsageStream } from "../src/tokens";
import { createSseStructureObserver, type SseStructureRecord } from "../src/sse_structure";

const encoder = new TextEncoder();
async function observe(input: string, chunkSize = 7) {
  const bytes = encoder.encode(input);
  const records: SseStructureRecord[] = [];
  const observer = createSseStructureObserver((record) => records.push(record));
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize));
      c.close();
    },
  });
  const output = new Uint8Array(
    await new Response(
      tapUsageStream(source, () => {}, false, undefined, undefined, undefined, observer),
    ).arrayBuffer(),
  );
  return { bytes, output, records };
}
const start =
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"秘密-SENSITIVE_MARKER"}}\n\n';
const end = 'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n';

describe("SSE structure observation", () => {
  test("normal text and split UTF-8 preserve bytes without errors or sensitive values", async () => {
    const delta =
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"秘密-SENSITIVE_MARKER"}}\n\n';
    const { bytes, output, records } = await observe(start + delta + end, 1);
    expect(output).toEqual(bytes);
    expect(records).toHaveLength(3);
    expect(records.every((r) => r.error === undefined)).toBe(true);
    expect(JSON.stringify(records)).not.toContain("SENSITIVE_MARKER");
    expect(JSON.stringify(records)).not.toContain("秘密");
  });
  test("text block with input JSON delta reports fixed mismatch", async () => {
    const delta =
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"secret"}}\n\n';
    const { records } = await observe(start + delta);
    expect(records[1]?.error).toBe("BLOCK_DELTA_MISMATCH");
    expect(records[1]?.blockType).toBe("text");
    expect(records[1]?.deltaType).toBe("input_json_delta");
    expect(JSON.stringify(records)).not.toContain("secret");
  });
  test("multiline data and CRLF boundaries parse as a single event", async () => {
    const input =
      'event: content_block_start\r\ndata: {"type":"content_block_start",\r\ndata: "index":0,"content_block":{"type":"text"}}\r\n\r\n';
    const { bytes, output, records } = await observe(input, 2);
    expect(output).toEqual(bytes);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: "content_block_start",
      index: 0,
      blockType: "text",
      byteLength: bytes.length,
    });
  });
  test("unstarted index, missing required field and unknown strings remain sanitized", async () => {
    const input =
      'data: {"type":"content_block_delta","index":3,"delta":{"type":"text_delta"}}\n\ndata: {"type":"LEAK_ME","delta":{"type":"LEAK_ME"}}\n\n';
    const { records } = await observe(input);
    expect(records[0]?.error).toBe("INDEX_NOT_STARTED");
    expect(records[1]?.event).toBe("unknown");
    expect(JSON.stringify(records)).not.toContain("LEAK_ME");
    const missing = await observe(
      start + 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta"}}\n\n',
    );
    expect(missing.records[1]?.error).toBe("MISSING_DELTA_FIELD");
  });
  test("redacted data diagnostics expose only presence, type and byte length", async () => {
    const input =
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"秘密-SENSITIVE_MARKER","thinking":"PRIVATE","signature":"SIGNATURE"}}\n\n';
    const { records } = await observe(input);
    expect(records[0]).toMatchObject({
      blockType: "redacted_thinking",
      redactedDataPresent: true,
      redactedDataType: "string",
      redactedDataBytes: encoder.encode("秘密-SENSITIVE_MARKER").length,
      thinkingPresent: true,
      thinkingType: "string",
      thinkingBytes: 7,
      signaturePresent: true,
      signatureType: "string",
      signatureBytes: 9,
    });
    expect(JSON.stringify(records)).not.toContain("SENSITIVE_MARKER");
    expect(JSON.stringify(records)).not.toContain("PRIVATE");
    expect(JSON.stringify(records)).not.toContain("SIGNATURE");
    const missing = await observe(
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking"}}\n\n',
    );
    expect(missing.records[0]).toMatchObject({
      redactedDataPresent: false,
      redactedDataType: "missing",
      thinkingPresent: false,
      thinkingType: "missing",
      signaturePresent: false,
      signatureType: "missing",
    });
  });
  test("request trace logs sanitized structure on cancellation", async () => {
    const home = process.env.HOME ?? "";
    const root = process.env.OPENSELECT_TEST_ROOT ?? "";
    if (
      !root.startsWith("/tmp/openselect-stream-test.") ||
      !home.startsWith(`${root}/openselect-test-home-`) ||
      process.env.OPENSELECT_DB_PATH !== `${root}/home/test.sqlite` ||
      process.env.XDG_CONFIG_HOME !== `${root}/home/config` ||
      process.env.XDG_DATA_HOME !== `${root}/home/data`
    )
      throw new Error("isolated HOME, DB and credentials required");
    const { withRequestTrace } = await import("../src/request_trace");
    const logged: string[] = [];
    const previous = console.warn;
    console.warn = (...args: unknown[]) => {
      logged.push(args.join(" "));
    };
    const previousSseDiagnostics = process.env.OPENSELECT_SSE_DIAGNOSTICS;
    process.env.OPENSELECT_SSE_DIAGNOSTICS = "1";
    try {
      const source = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encoder.encode(start));
        },
      });
      const response = await withRequestTrace(
        new Request("http://localhost/v1/messages", { method: "POST" }),
        async () => new Response(source, { headers: { "content-type": "text/event-stream" } }),
      );
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("sse_structure");
      expect(logged[0]).toContain(response.headers.get("x-openselect-request-id")!);
      expect(logged[0]).not.toContain("SENSITIVE_MARKER");
    } finally {
      if (previousSseDiagnostics === undefined) {
        delete process.env.OPENSELECT_SSE_DIAGNOSTICS;
      } else {
        process.env.OPENSELECT_SSE_DIAGNOSTICS = previousSseDiagnostics;
      }
      console.warn = previous;
    }
  });
  test("diagnostics cap and callback failures never interrupt output", async () => {
    const input = start.repeat(100);
    const { records, bytes, output } = await observe(input, 31);
    expect(records.length).toBeLessThanOrEqual(64);
    expect(output).toEqual(bytes);
    const observer = createSseStructureObserver(() => {
      throw new Error("sink failed");
    });
    const source = new Response(input).body!;
    expect(
      await new Response(tapUsageStream(source, () => {}, false, undefined, undefined, undefined, observer)).text(),
    ).toBe(input);
  });
});
