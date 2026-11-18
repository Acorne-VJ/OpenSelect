import { afterAll, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { dirname, sep } from "node:path";
import type { Config, ModelInfo } from "../src/types";

// The runner must preload the isolation guard before these dynamic project imports.
const tmp = realpathSync(process.env.TMPDIR!);
for (const path of [process.env.HOME!, dirname(process.env.OPENSELECT_DB_PATH!), process.cwd()]) {
  const canonical = realpathSync(path);
  if (!(canonical === tmp || canonical.startsWith(tmp + sep))) throw new Error("isolated test paths required");
}
if (Object.keys(process.env).some((name) => /(?:API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(name))) {
  throw new Error("credential-free environment required");
}

const { loadCatalog } = await import("../src/catalog");
const { Runtime } = await import("../src/state");
const { handleProxyRequest, startProxy } = await import("../src/proxy");
const { startDashboard } = await import("../src/dashboard");
const { getDb } = await import("../src/db");

const fullUsage = {
  promptTokenCount: 90,
  cachedContentTokenCount: 30,
  candidatesTokenCount: 20,
  thoughtsTokenCount: 10,
  toolUsePromptTokenCount: 5,
  totalTokenCount: 125,
};
const firstUsage = { ...fullUsage, candidatesTokenCount: 10, thoughtsTokenCount: 3, totalTokenCount: 110 };
const opaque = { text: "仅合成数据", thoughtSignature: "synthetic-opaque", futurePart: { untouched: [1, "z"] } };
const jsonBody = (usage: object | null) =>
  `{ "candidates": [{"content":{"parts":[${JSON.stringify(opaque)}]}}], "futureTop": [1,2]${usage ? `, "usageMetadata": ${JSON.stringify(usage)}` : ""} }\n`;
const bodies: Record<string, string> = {
  full: jsonBody(fullUsage),
  partial: jsonBody({ promptTokenCount: 12, candidatesTokenCount: 3 }),
  missing: jsonBody(null),
  zero: jsonBody({
    promptTokenCount: 0,
    cachedContentTokenCount: 0,
    candidatesTokenCount: 0,
    thoughtsTokenCount: 0,
    toolUsePromptTokenCount: 0,
    totalTokenCount: 0,
  }),
  partialZero: jsonBody({ promptTokenCount: 0, candidatesTokenCount: 0 }),
  totalOnly: jsonBody({ totalTokenCount: 125 }),
  auxiliaryOnly: jsonBody({ thoughtsTokenCount: 0, toolUsePromptTokenCount: 5 }),
  fractional: jsonBody({
    promptTokenCount: 90.9,
    cachedContentTokenCount: 30.1,
    candidatesTokenCount: 20.9,
    thoughtsTokenCount: 10.1,
    toolUsePromptTokenCount: 5.2,
    totalTokenCount: 125.9,
  }),
  numericStrings: jsonBody({
    promptTokenCount: "90",
    cachedContentTokenCount: 30,
    candidatesTokenCount: "20",
    thoughtsTokenCount: "0",
    toolUsePromptTokenCount: 5,
    totalTokenCount: "125",
  }),
  stream: `data: ${jsonBody(firstUsage).trim()}\n\ndata: ${jsonBody(fullUsage).trim()}\n\n`,
};

const seen: Array<{ path: string; body: string; scenario: string }> = [];
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const body = await req.text();
    const scenario = (JSON.parse(body) as { findingCase: string }).findingCase;
    seen.push({ path: new URL(req.url).pathname, body, scenario });
    return new Response(bodies[scenario]!, {
      headers: { "content-type": scenario === "stream" ? "text/event-stream" : "application/json" },
    });
  },
});

const guardedFetch = globalThis.fetch;
const observedHttpBodies: Array<{ path: string; hasBody: boolean }> = [];
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const response = await guardedFetch(input, init);
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (url.port === String(upstream.port))
    observedHttpBodies.push({ path: url.pathname, hasBody: response.body !== null });
  return response;
}) as typeof fetch;

const model = (id: string, family: ModelInfo["family"], provider?: ModelInfo["provider"]): ModelInfo => ({
  id,
  name: id,
  family,
  free: false,
  cost: { input: 0, output: 0 },
  ...(provider ? { provider } : {}),
});
const catalog = await loadCatalog();
catalog.models = {
  "gemini-native": model("gemini-native", "google"),
  "gemini-4-argon-contributor": model("gemini-4-argon-contributor", "google"),
  "native-no-prefix": model("native-no-prefix", "google"),
  "native-go": model("native-go", "google", "opencode-go"),
  "gemini-impostor": model("gemini-impostor", "openai"),
  "coding-auto": model("coding-auto", "google"),
  "custom-enabled": model("custom-enabled", "google"),
  "custom-disabled": model("custom-disabled", "google"),
  "opendesign/synthetic-gemini": model("opendesign/synthetic-gemini", "google"),
  "gemini-other": model("gemini-other", "google", "zai"),
  "gemini-native[1m]": model("gemini-native[1m]", "google"),
};
const config: Config = {
  version: 1,
  upstream: { base: `http://127.0.0.1:${upstream.port}/inference/go` },
  proxy: { host: "127.0.0.1", port: 0 },
  dashboard: { host: "127.0.0.1", port: 0 },
  policy: { switchAt: 0.97, maxAttempts: 1, cooldownFallbackSec: 5, sessionTtlSec: 60, alertAt: [] },
  monitor: { pollSec: 300 },
  opencode: { autoActivate: false },
  accounts: [
    {
      id: "synthetic-go",
      label: "synthetic-go",
      integration: "opencode-go",
      key: "fake-test-only",
      enabled: true,
      addedAt: 0,
    },
  ],
  customRoutes: [
    { id: "custom-enabled", name: "synthetic", enabled: true, version: 1, mode: "cross-model", candidates: [] },
    { id: "custom-disabled", name: "synthetic", enabled: false, version: 1, mode: "cross-model", candidates: [] },
  ],
};
const rt = new Runtime(config, catalog);
const proxy = startProxy(rt, { hostname: "127.0.0.1", port: 0 });
const dashboard = startDashboard(rt, { hostname: "127.0.0.1", port: 0 });
const proxyBase = `http://127.0.0.1:${proxy.server.port}`;
const dashboardBase = `http://127.0.0.1:${dashboard.server.port}`;
afterAll(() => {
  dashboard.stop();
  proxy.stop();
  upstream.stop(true);
  globalThis.fetch = guardedFetch;
});

function requestBody(scenario: string): string {
  return `{ "contents": [{"role":"user","parts":[${JSON.stringify(opaque)}]}], "findingCase": ${JSON.stringify(scenario)}, "futureRequest": {"preserve":true} }\n`;
}

async function generate(modelId: string, scenario: string, session: string) {
  const action = scenario === "stream" ? "streamGenerateContent?alt=sse" : "generateContent";
  const response = await fetch(`${proxyBase}/v1beta/models/${encodeURIComponent(modelId)}:${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencode-session": session },
    body: requestBody(scenario),
  });
  const body = new Uint8Array(await response.arrayBuffer());
  return { response, body, id: response.headers.get("x-openselect-request-id") };
}

async function details(scenario: string) {
  const session = `finding-${scenario}`;
  const sentBefore = seen.length;
  const tappedBefore = observedHttpBodies.length;
  const { response, body, id } = await generate("gemini-native", scenario, session);
  expect(response.status).toBe(200);
  expect(id).not.toBeNull();
  expect(body).toEqual(new TextEncoder().encode(bodies[scenario]!));
  expect(seen.length).toBe(sentBefore + 1);
  expect(seen.at(-1)!.body).toBe(requestBody(scenario));
  expect(observedHttpBodies.length).toBe(tappedBefore + 1);
  expect(observedHttpBodies.at(-1)!.hasBody).toBe(true);
  const row = getDb()
    .query(
      "SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, token_estimated, cache_read_known FROM requests WHERE trace_id=?",
    )
    .get(id!) as Record<string, number | null>;
  const trace = (await (await fetch(`${dashboardBase}/api/traces?id=${id}`)).json()) as {
    usage: Record<string, unknown>;
    geminiUsage: Record<string, unknown> | null;
    fieldProvenance?: Record<string, string>;
  };
  const requestList = (await (await fetch(`${dashboardBase}/api/requests?limit=100&q=${session}`)).json()) as {
    rows: Array<Record<string, unknown>>;
  };
  const request = requestList.rows.find((entry) => entry.sessionId === session);
  expect(request).toBeDefined();
  console.log(`OBSERVED ${scenario} ${JSON.stringify({ row, usage: trace.usage, geminiUsage: trace.geminiUsage })}`);
  return { id: id!, row, trace, request: request! };
}

const unknownProvenance = {
  "usage.inputTokens": "unknown",
  "usage.outputTokens": "unknown",
  "usage.cacheReadTokens": "unknown",
  "usage.cacheWriteTokens": "unknown",
  "usage.totalTokens": "unknown",
  "geminiUsage.promptTokenCount": "unknown",
  "geminiUsage.cachedContentTokenCount": "unknown",
  "geminiUsage.candidatesTokenCount": "unknown",
  "geminiUsage.thoughtsTokenCount": "unknown",
  "geminiUsage.toolUsePromptTokenCount": "unknown",
  "geminiUsage.totalTokenCount": "unknown",
};
const fullProvenance = {
  "usage.inputTokens": "derived",
  "usage.outputTokens": "reported",
  "usage.cacheReadTokens": "reported",
  "usage.cacheWriteTokens": "unknown",
  "usage.totalTokens": "reported",
  "geminiUsage.promptTokenCount": "reported",
  "geminiUsage.cachedContentTokenCount": "reported",
  "geminiUsage.candidatesTokenCount": "reported",
  "geminiUsage.thoughtsTokenCount": "reported",
  "geminiUsage.toolUsePromptTokenCount": "reported",
  "geminiUsage.totalTokenCount": "reported",
};

const expectedUsage = (input: number | null, output: number | null, cache: number | null, total: number | null) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: cache,
  cacheWriteTokens: null,
  totalTokens: total,
});

function assertRoundTrip(
  result: Awaited<ReturnType<typeof details>>,
  input: number | null,
  output: number | null,
  cache: number | null,
  total: number | null,
) {
  expect(result.row).toMatchObject({
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cache,
    cache_write_tokens: null,
    total_tokens: total,
  });
  expect(result.trace.usage).toMatchObject(expectedUsage(input, output, cache, total));
  expect(result.request).toMatchObject(expectedUsage(input, output, cache, total));
}

test("native catalog is a Go snapshot, excludes intercepted ids, and ignores temporary health", async () => {
  rt.state("synthetic-go").cooldownUntil = Date.now() + 60_000;
  rt.usages.set("synthetic-go", {
    accountId: "synthetic-go",
    ts: Date.now(),
    rolling: { percent: 0.99, status: "active", resetsAt: null },
    weekly: { percent: 0.99, status: "active", resetsAt: null },
    monthly: { percent: 0.99, status: "active", resetsAt: null },
  });
  try {
    const callsBefore = seen.length;
    const response = await fetch(`${proxyBase}/v1beta/models`);
    expect(response.headers.get("x-openselect-catalog-source")).toBe("snapshot");
    const listing = (await response.json()) as { models: Array<{ name: string; displayName: string }> };
    expect(listing.models.map((m) => m.name)).toEqual([
      "models/gemini-native",
      "models/gemini-4-argon-contributor",
      "models/native-no-prefix",
      "models/native-go",
    ]);
    expect(seen.length).toBe(callsBefore);
    const noGo = new Runtime({ ...config, accounts: [] }, catalog);
    const noGoResponse = await handleProxyRequest(noGo, new Request("http://127.0.0.1/v1beta/models"));
    expect(await noGoResponse.json()).toEqual({ models: [] });
    console.log(
      `OBSERVED catalog ${JSON.stringify({ listed: listing.models.map((m) => m.name), noGo: [], upstreamCalls: seen.length - callsBefore })}`,
    );
  } finally {
    rt.state("synthetic-go").cooldownUntil = 0;
    rt.usages.delete("synthetic-go");
  }
});

test("provider and custom route collisions are intercepted before the Go pool", async () => {
  for (const [id, status] of [
    ["coding-auto", 400],
    ["custom-enabled", 400],
    ["custom-disabled", 404],
    ["opendesign/synthetic-gemini", 400],
  ] as const) {
    const before = seen.length;
    const result = await generate(id, "full", `finding-route-${id}`);
    expect(result.response.status).toBe(status);
    expect(seen.length).toBe(before);
    console.log(`OBSERVED intercepted ${id} status=${status} upstreamCalls=0`);
  }
  // A differently attributed catalog entry can still be passed to a permissive fake Go server.
  // That is not evidence that the actual Go account serves that provider's model.
  const other = await generate("gemini-other", "full", "finding-other-provider");
  expect(other.response.status).toBe(200);
  expect(seen.at(-1)!.path).toContain("/models/gemini-other:generateContent");
  console.log("OBSERVED other-provider metadata excluded; permissive synthetic Go accepted direct request");
  const suffix = await generate("gemini-native[1m]", "full", "finding-literal-suffix");
  expect(suffix.response.status).toBe(200);
  expect(decodeURIComponent(seen.at(-1)!.path)).toContain("/models/gemini-native[1m]:generateContent");
  console.log("OBSERVED bracketed id excluded; permissive synthetic Go accepted literal path");
});

test("nonstream JSON HTTP body retains all observed usage and reported total", async () => {
  const result = await details("full");
  assertRoundTrip(result, 60, 20, 30, 125);
  expect(result.row).toMatchObject({ token_estimated: 0, cache_read_known: 1 });
  expect(result.trace.geminiUsage).toEqual(fullUsage);
  expect(result.trace.usage.provenance).toBe("unknown");
  expect(result.trace.fieldProvenance).toEqual(fullProvenance);
  expect(result.request.tokenEstimated).toBe(false);
});

test("SSE keeps only the latest snapshot and preserves the original response bytes", async () => {
  const result = await details("stream");
  assertRoundTrip(result, 60, 20, 30, 125);
  expect(result.trace.geminiUsage).toEqual(fullUsage);
  expect(result.trace.fieldProvenance).toEqual(fullProvenance);
});

test("partial and missing Gemini counts remain null through both HTTP read APIs", async () => {
  const partial = await details("partial");
  assertRoundTrip(partial, null, 3, null, null);
  expect(partial.row).toMatchObject({ token_estimated: 0, cache_read_known: 0 });
  expect(partial.trace.geminiUsage).toMatchObject({
    promptTokenCount: 12,
    candidatesTokenCount: 3,
    totalTokenCount: null,
  });
  expect(partial.trace.fieldProvenance).toEqual({
    ...unknownProvenance,
    "usage.outputTokens": "reported",
    "geminiUsage.promptTokenCount": "reported",
    "geminiUsage.candidatesTokenCount": "reported",
  });
  const missing = await details("missing");
  assertRoundTrip(missing, null, null, null, null);
  expect(missing.row).toMatchObject({ token_estimated: null, cache_read_known: null });
  expect(missing.trace.geminiUsage).toBeNull();
  expect(missing.trace.fieldProvenance).toEqual(unknownProvenance);
});

test("explicit zero is distinguishable from unreported zero-valued dimensions", async () => {
  const zero = await details("zero");
  assertRoundTrip(zero, 0, 0, 0, 0);
  expect(zero.row).toMatchObject({ token_estimated: 0, cache_read_known: 1 });
  expect(zero.trace.geminiUsage).toEqual({
    promptTokenCount: 0,
    cachedContentTokenCount: 0,
    candidatesTokenCount: 0,
    thoughtsTokenCount: 0,
    toolUsePromptTokenCount: 0,
    totalTokenCount: 0,
  });
  expect(zero.trace.fieldProvenance).toEqual(fullProvenance);
  const partial = await details("partialZero");
  assertRoundTrip(partial, null, 0, null, null);
  expect(partial.row).toMatchObject({ token_estimated: 0, cache_read_known: 0 });
  expect(partial.trace.fieldProvenance).toEqual({
    ...unknownProvenance,
    "usage.outputTokens": "reported",
    "geminiUsage.promptTokenCount": "reported",
    "geminiUsage.candidatesTokenCount": "reported",
  });
});

test("upstream reported total persists without reconstructing unknown components", async () => {
  const result = await details("totalOnly");
  assertRoundTrip(result, null, null, null, 125);
  expect(result.trace.geminiUsage).toMatchObject({ promptTokenCount: null, totalTokenCount: 125 });
  expect(result.trace.fieldProvenance).toEqual({
    ...unknownProvenance,
    "usage.totalTokens": "reported",
    "geminiUsage.totalTokenCount": "reported",
  });
});

test("thinking and tool counts are attributed separately without inventing other counts", async () => {
  const result = await details("auxiliaryOnly");
  assertRoundTrip(result, null, null, null, null);
  expect(result.trace.geminiUsage).toMatchObject({ thoughtsTokenCount: 0, toolUsePromptTokenCount: 5 });
  expect(result.trace.fieldProvenance).toEqual({
    ...unknownProvenance,
    "geminiUsage.thoughtsTokenCount": "reported",
    "geminiUsage.toolUsePromptTokenCount": "reported",
  });
});

test("normalized fractions and numeric strings are not claimed as direct reports", async () => {
  const fractional = await details("fractional");
  assertRoundTrip(fractional, 60, 20, 30, 125);
  expect(fractional.trace.geminiUsage).toEqual(fullUsage);
  expect(fractional.trace.fieldProvenance).toEqual(unknownProvenance);

  const mixed = await details("numericStrings");
  assertRoundTrip(mixed, 60, 20, 30, 125);
  expect(mixed.trace.fieldProvenance).toEqual({
    ...unknownProvenance,
    "usage.cacheReadTokens": "reported",
    "geminiUsage.cachedContentTokenCount": "reported",
    "geminiUsage.toolUsePromptTokenCount": "reported",
  });
});

test("estimated and ambiguous records never inherit upstream field attribution", async () => {
  const estimated = await details("full");
  getDb().query("UPDATE requests SET token_estimated=1 WHERE trace_id=?").run(estimated.id);
  const estimatedTrace = (await (await fetch(`${dashboardBase}/api/traces?id=${estimated.id}`)).json()) as {
    usage: { provenance: string };
    fieldProvenance: Record<string, string>;
  };
  expect(estimatedTrace.usage.provenance).toBe("estimated");
  expect(Object.values(estimatedTrace.fieldProvenance)).not.toContain("reported");
  expect(Object.values(estimatedTrace.fieldProvenance)).not.toContain("derived");

  const ambiguous = await details("full");
  getDb().query("INSERT INTO requests (ts, status, trace_id) VALUES (?, 200, ?)").run(Date.now(), ambiguous.id);
  const ambiguousTrace = (await (await fetch(`${dashboardBase}/api/traces?id=${ambiguous.id}`)).json()) as {
    usage: { completeness: string };
    fieldProvenance: Record<string, string>;
  };
  expect(ambiguousTrace.usage.completeness).toBe("ambiguous");
  expect(ambiguousTrace.fieldProvenance).toEqual(unknownProvenance);
});

test("historical Gemini rows without raw observations remain unknown", async () => {
  const id = `historical-${crypto.randomUUID()}`;
  getDb()
    .query("INSERT INTO request_traces (id, started_at, path, state) VALUES (?, ?, ?, 'complete')")
    .run(id, Date.now(), "/v1beta/models/gemini-native:generateContent");
  getDb()
    .query(
      "INSERT INTO requests (ts, status, trace_id, input_tokens, output_tokens, cache_read_tokens, total_tokens, token_estimated, cache_read_known) VALUES (?, 200, ?, 60, 20, 30, 125, 0, 1)",
    )
    .run(Date.now(), id);
  const trace = (await (await fetch(`${dashboardBase}/api/traces?id=${id}`)).json()) as {
    usage: Record<string, unknown>;
    geminiUsage: unknown;
    fieldProvenance: Record<string, string>;
  };
  expect(trace.usage).toMatchObject(expectedUsage(60, 20, 30, 125));
  expect(trace.geminiUsage).toBeNull();
  expect(trace.fieldProvenance).toEqual(unknownProvenance);
});
