import { expect, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { loadLocalCatalog } from "../src/catalog";
import { getDb, recentRequests } from "../src/db";
import { handleProxyRequest } from "../src/proxy";
import { Runtime } from "../src/state";
import type { AccountUsage, Config } from "../src/types";

function mkOverThresholdUsage(accountId: string): AccountUsage {
  const win = { status: "active", percent: 0.99, resetsAt: null };
  return { accountId, ts: Date.now(), rolling: win, weekly: win, monthly: win };
}

test("coding-auto strict 503 writes requests log linked to trace_id and reports per-route unavailability reasons", async () => {
  const catalog = await loadLocalCatalog();
  const resetServer = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => resetServer.listen(0, "127.0.0.1", () => resolve()));
  const resetBase = `http://127.0.0.1:${(resetServer.address() as AddressInfo).port}`;

  try {
    const config: Config = {
      version: 1,
      upstream: { base: resetBase },
      proxy: { host: "127.0.0.1", port: 0 },
      dashboard: { host: "127.0.0.1", port: 0 },
      policy: {
        switchAt: 0.99,
        maxAttempts: 4,
        cooldownFallbackSec: 300,
        sessionTtlSec: 7200,
        codingAutoOrder: ["opendesign", "opencode"],
        freeFirstMode: "off",
      },
      monitor: { pollSec: 45 },
      opencode: { autoActivate: false },
      accounts: [
        {
          id: "od-1",
          label: "od-1",
          integration: "opendesign",
          key: "synthetic-od-1",
          baseUrl: resetBase,
          enabled: true,
          addedAt: 0,
        },
        {
          id: "go-over",
          label: "go-over",
          integration: "opencode-go",
          key: "synthetic-go-over",
          enabled: true,
          addedAt: 0,
        },
        {
          id: "go-cool",
          label: "go-cool",
          integration: "opencode-go",
          key: "synthetic-go-cool",
          enabled: true,
          addedAt: 0,
        },
      ],
    };

    const rt = new Runtime(config, catalog);
    rt.usages.set("go-over", mkOverThresholdUsage("go-over"));
    rt.setCooldown("go-cool", Date.now() + 30_000, "network: synthetic");

    // Case 1: opendesign fails mid-request (1 upstream attempt -> 60s cooldown), then falls through to opencode (0 eligible)
    const res1 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencode-session": "sess-coding-auto-503-mid",
        },
        body: JSON.stringify({
          model: "coding-auto",
          max_tokens: 32,
          messages: [{ role: "user", content: "ping" }],
        }),
      }),
    );
    expect(res1.status).toBe(503);
    const body1 = (await res1.json()) as { error?: { type?: string; message?: string } };
    expect(body1.error?.type).toBe("openselect_provider_unavailable");
    expect(body1.error?.message).toContain("opendesign: cooldown");
    expect(body1.error?.message).toContain("opencode: over-threshold,cooldown");

    const row1 = recentRequests(10).find((r) => r.sessionId === "sess-coding-auto-503-mid");
    expect(row1).toBeDefined();
    expect(row1?.model).toBe("coding-auto");
    expect(row1?.status).toBe(503);
    expect(row1?.attempts).toBe(1);
    expect(row1?.error).toContain("opendesign: cooldown");

    const traceLink1 = getDb()
      .query(
        "SELECT r.trace_id, t.status, t.attempts FROM requests r JOIN request_traces t ON t.id = r.trace_id WHERE r.session_id = ?",
      )
      .get("sess-coding-auto-503-mid") as { trace_id: string; status: number; attempts: number } | null;
    expect(traceLink1).not.toBeNull();
    expect(traceLink1?.status).toBe(503);
    expect(traceLink1?.attempts).toBe(1);

    // Case 2: subsequent request while both opendesign and opencode are already ineligible (0 upstream attempts)
    const res2 = await handleProxyRequest(
      rt,
      new Request("http://127.0.0.1/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencode-session": "sess-coding-auto-503-zero",
        },
        body: JSON.stringify({
          model: "coding-auto",
          max_tokens: 32,
          messages: [{ role: "user", content: "ping" }],
        }),
      }),
    );
    expect(res2.status).toBe(503);
    const row2 = recentRequests(10).find((r) => r.sessionId === "sess-coding-auto-503-zero");
    expect(row2).toBeDefined();
    expect(row2?.status).toBe(503);
    expect(row2?.attempts).toBe(0);
    expect(row2?.error).toContain("opendesign: cooldown");
  } finally {
    await new Promise<void>((resolve) => resetServer.close(() => resolve()));
  }
});

test("opencode-go transient network and first-byte stream errors cap cooldown at 60s when cooldownFallbackSec is 300s", async () => {
  const catalog = await loadLocalCatalog();
  const resetServer = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => resetServer.listen(0, "127.0.0.1", () => resolve()));
  const resetBase = `http://127.0.0.1:${(resetServer.address() as AddressInfo).port}`;

  const brokenStreamUpstream = createServer((socket) => {
    socket.once("data", () => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 100\r\n\r\n");
      setTimeout(() => socket.destroy(), 15);
    });
  });
  await new Promise<void>((resolve) => brokenStreamUpstream.listen(0, "127.0.0.1", () => resolve()));
  const brokenPort = (brokenStreamUpstream.address() as AddressInfo).port;

  try {
    // 1) Network connect/reset failure against local RST socket
    const netRt = new Runtime(
      {
        version: 1,
        upstream: { base: resetBase },
        proxy: { host: "127.0.0.1", port: 0 },
        dashboard: { host: "127.0.0.1", port: 0 },
        policy: { switchAt: 0.99, maxAttempts: 1, cooldownFallbackSec: 300, sessionTtlSec: 7200, freeFirstMode: "off" },
        monitor: { pollSec: 45 },
        opencode: { autoActivate: false },
        accounts: [
          {
            id: "go-net",
            label: "go-net",
            integration: "opencode-go",
            key: "synthetic-net",
            enabled: true,
            addedAt: 0,
          },
        ],
      },
      catalog,
    );

    const beforeNet = Date.now();
    const netRes = await handleProxyRequest(
      netRt,
      new Request("http://127.0.0.1/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencode-session": "sess-go-net-cd" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(netRes.status).toBeGreaterThanOrEqual(500);
    const netCooldownMs = netRt.state("go-net").cooldownUntil - beforeNet;
    expect(netCooldownMs).toBeGreaterThan(0);
    expect(netCooldownMs).toBeLessThanOrEqual(62_000);

    // 2) Stream failure before first byte against raw TCP server closing mid-body
    const streamRt = new Runtime(
      {
        version: 1,
        upstream: { base: `http://127.0.0.1:${brokenPort}` },
        proxy: { host: "127.0.0.1", port: 0 },
        dashboard: { host: "127.0.0.1", port: 0 },
        policy: { switchAt: 0.99, maxAttempts: 1, cooldownFallbackSec: 300, sessionTtlSec: 7200, freeFirstMode: "off" },
        monitor: { pollSec: 45 },
        opencode: { autoActivate: false },
        accounts: [
          {
            id: "go-stream",
            label: "go-stream",
            integration: "opencode-go",
            key: "synthetic-stream",
            enabled: true,
            addedAt: 0,
          },
        ],
      },
      catalog,
    );

    const beforeStream = Date.now();
    const streamRes = await handleProxyRequest(
      streamRt,
      new Request("http://127.0.0.1/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencode-session": "sess-go-stream-cd",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    );
    expect(streamRes.status).toBeGreaterThanOrEqual(500);
    const streamCooldownMs = streamRt.state("go-stream").cooldownUntil - beforeStream;
    expect(streamCooldownMs).toBeGreaterThan(0);
    expect(streamCooldownMs).toBeLessThanOrEqual(62_000);
    expect(streamRt.state("go-stream").lastError).toContain("stream:");
  } finally {
    await new Promise<void>((resolve) => resetServer.close(() => resolve()));
    await new Promise<void>((resolve) => brokenStreamUpstream.close(() => resolve()));
  }
});
