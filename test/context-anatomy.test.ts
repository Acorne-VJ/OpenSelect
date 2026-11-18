import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-ctx-anatomy-"));
process.env.OPENSELECT_DB_PATH = join(process.env.HOME, "anatomy.sqlite");
process.env.OPENSELECT_DISABLE_DESKTOP_NOTIFY = "1";

const { inspectRequestPayload, observePayloadAnatomy, buildContextWasteReport } = await import(
  "../src/context_anatomy"
);
const { logRequest, getDb } = await import("../src/db");
const { traceContext } = await import("../src/trace_context");

describe("Token 与上下文深度解剖引擎 (context_anatomy)", () => {
  test("解剖 24 轮请求：精准拆分 1/3/5/10/20/>20 轮窗口并抓出重复文件、超长工具、僵尸 MCP 与提醒噪音", () => {
    const repeatedFileContent =
      "export function calculateTokenSnowball() {\n" +
      "  const line = 'repeated_source_code_line_1234567890';\n".repeat(18) +
      "}\n";
    const giantLogDump = "ERROR stack trace line at module.js:123:45 with verbose context payload\n".repeat(260);
    const messages: Array<Record<string, unknown>> = [];

    for (let t = 1; t <= 24; t++) {
      if (t === 3 || t === 12) {
        messages.push({
          role: "user",
          content: [
            {
              type: "text",
              text: `<system-reminder>Always obey global instructions and memory reminders here.</system-reminder>\n第 ${t} 轮用户提问：请检查模块状态`,
            },
          ],
        });
        messages.push({
          role: "assistant",
          content: [{ type: "tool_use", id: `tu_${t}`, name: "read_file", input: { path: "src/index.ts" } }],
        });
        messages.push({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: `tu_${t}`,
              content: t === 3 ? repeatedFileContent : repeatedFileContent,
            },
          ],
        });
        messages.push({
          role: "assistant",
          content: [{ type: "text", text: `已完成第 ${t} 轮读取分析。` }],
        });
      } else if (t === 8) {
        messages.push({ role: "user", content: "第 8 轮：跑一下构建日志" });
        messages.push({
          role: "assistant",
          content: [{ type: "tool_use", id: "tu_giant", name: "run_cmd", input: { cmd: "build" } }],
        });
        messages.push({
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_giant", is_error: true, content: giantLogDump }],
        });
        messages.push({ role: "assistant", content: "构建失败，已定位报错。" });
      } else {
        messages.push({ role: "user", content: `第 ${t} 轮简短指令：继续推进子任务 #${t}` });
        messages.push({ role: "assistant", content: `第 ${t} 轮简短回复：已完成 #${t}` });
      }
    }

    const tools = [
      {
        name: "read_file",
        description: "Read file contents from disk",
        input_schema: { type: "object", properties: { path: { type: "string" } } },
      },
      {
        name: "run_cmd",
        description: "Execute shell command",
        input_schema: { type: "object", properties: { cmd: { type: "string" } } },
      },
      ...Array.from({ length: 8 }, (_, i) => ({
        name: `unused_mcp_tool_${i}`,
        description: "Heavy unused MCP schema definition that sits in every turn eating tokens ".repeat(6),
        input_schema: { type: "object", properties: { query: { type: "string" }, filter: { type: "string" } } },
      })),
    ];

    const anatomy = inspectRequestPayload(
      {
        model: "coding-auto",
        system: "You are a senior software engineer.",
        tools,
        messages,
      },
      "/v1/messages",
    );

    expect(anatomy).not.toBeNull();
    expect(anatomy?.userTurns).toBe(24);
    expect(anatomy?.effectiveTurns).toBe(24);
    expect(anatomy?.turnMode).toBe("user_turn");
    expect(anatomy?.toolDefCount).toBe(10);
    expect(anatomy?.usedToolCount).toBe(2);
    expect(anatomy?.unusedToolsTokens).toBeGreaterThan(300);
    expect(anatomy?.duplicateBlockCount).toBeGreaterThanOrEqual(1);
    expect(anatomy?.duplicateTokens).toBeGreaterThan(100);
    expect(anatomy?.bloatedToolCount).toBe(1);
    expect(anatomy?.bloatedToolTokens).toBeGreaterThan(500);
    expect(anatomy?.noiseTokens).toBeGreaterThan(100);

    // 轮次阶梯单调递增，且 >20 轮以前的历史严格大于 0（包含第 3 轮的重复文件等）
    expect(anatomy?.last1TurnTokens).toBeLessThan(anatomy?.last3TurnsTokens ?? 0);
    expect(anatomy?.last3TurnsTokens).toBeLessThan(anatomy?.last5TurnsTokens ?? 0);
    expect(anatomy?.last5TurnsTokens).toBeLessThan(anatomy?.last10TurnsTokens ?? 0);
    expect(anatomy?.last10TurnsTokens).toBeLessThan(anatomy?.last20TurnsTokens ?? 0);
    expect(anatomy?.olderThan20TurnsTokens).toBeGreaterThan(100);
  });

  test("多轨会话还原与落库校准：准确区分缓存命中复读、换号破缓存、>5分钟过期破缓存", () => {
    const baseTs = Date.now() + 50 * 86_400_000;
    try {
      // 第 1 轮：初始 10,000 tok
      logRequest({
        ts: baseTs,
        sessionId: "sess-a",
        client: "claude-code",
        model: "deepseek-v4.1-flash",
        family: "anthropic",
        accountId: "acc-1",
        provider: "opendesign",
        status: 200,
        attempts: 1,
        latencyMs: 500,
        error: null,
        path: "/v1/messages",
        inputTokens: 10_000,
        cacheReadTokens: 0,
        outputTokens: 500,
        totalTokens: 10_500,
        cacheReadKnown: true,
        tokenEstimated: false,
      });

      // 第 2 轮（同账号 30 秒后）：命中缓存 10,500，新增 500
      logRequest({
        ts: baseTs + 30_000,
        sessionId: "sess-a",
        client: "claude-code",
        model: "deepseek-v4.1-flash",
        family: "anthropic",
        accountId: "acc-1",
        provider: "opendesign",
        status: 200,
        attempts: 1,
        latencyMs: 400,
        error: null,
        path: "/v1/messages",
        inputTokens: 500,
        cacheReadTokens: 10_500,
        outputTokens: 500,
        totalTokens: 11_500,
        cacheReadKnown: true,
        tokenEstimated: false,
      });

      // 第 3 轮（换到了 acc-2，破缓存！11,500 旧历史全部未中缓存按全价重算，新增 1,000）
      const traceObj = { id: "trace-ctx-test-3", started: baseTs + 60_000, attempts: 1 };
      traceContext.run(traceObj, () => {
        observePayloadAnatomy(
          {
            system: "System rules",
            tools: [{ name: "unused_tool", description: "Unused schema ".repeat(20) }],
            messages: [
              { role: "user", content: "Turn 1" },
              { role: "assistant", content: "Reply 1" },
              { role: "user", content: "Turn 2" },
              { role: "assistant", content: "Reply 2" },
              { role: "user", content: "Turn 3" },
            ],
          },
          "/v1/messages",
        );
        logRequest({
          ts: baseTs + 60_000,
          sessionId: "sess-a",
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          family: "anthropic",
          accountId: "acc-2",
          provider: "opendesign",
          status: 200,
          attempts: 1,
          latencyMs: 900,
          error: null,
          path: "/v1/messages",
          inputTokens: 12_500,
          cacheReadTokens: 0,
          outputTokens: 500,
          totalTokens: 13_000,
          cacheReadKnown: true,
          tokenEstimated: false,
        });
      });

      // 第 4 轮（同账号 acc-2，但停顿了 10 分钟 > 5m TTL，再次过期破缓存！）
      logRequest({
        ts: baseTs + 60_000 + 10 * 60_000,
        sessionId: "sess-a",
        client: "claude-code",
        model: "deepseek-v4.1-flash",
        family: "anthropic",
        accountId: "acc-2",
        provider: "opendesign",
        status: 200,
        attempts: 1,
        latencyMs: 950,
        error: null,
        path: "/v1/messages",
        inputTokens: 13_500,
        cacheReadTokens: 0,
        outputTokens: 500,
        totalTokens: 14_000,
        cacheReadKnown: true,
        tokenEstimated: false,
      });

      const report = buildContextWasteReport(baseTs - 1000, baseTs + 20 * 60_000);
      expect(report.analyzedRequests).toBe(4);
      expect(report.payloadProbedRequests).toBe(1);
      // 真正新增 = 10,000 + 500 + 1,000 + 500 = 12,000
      expect(report.overview.trulyNewInputTokens).toBe(12_000);
      // 缓存命中复读 = 10,500
      expect(report.overview.cachedRepeatTokens).toBe(10_500);
      // 破缓存重算浪费 = 11,500 (换号) + 13,000 (>5m TTL) = 24,500
      expect(report.overview.bustByAccountSwitchTokens).toBe(11_500);
      expect(report.overview.bustByTtlExpiryTokens).toBe(13_000);
      expect(report.overview.cacheBustWasteTokens).toBe(24_500);

      // 第 3 轮包含落库的 payload_xray 且等比校准到了 12,500 tok
      const xrayReq = report.recentRequests.find((r) => r.sourceMode === "payload_xray");
      expect(xrayReq).toBeDefined();
      expect(xrayReq?.payloadDetail?.unusedToolsTokens).toBeGreaterThan(0);
      // 第 4 轮停顿 10 分钟（落入 5–20 分钟喝水断档窗口）被精确归入 ttlCoffeeBreak5to20mTokens
      expect(report.cacheDeepDive.coldAndBustCauses.ttlCoffeeBreak5to20mTokens).toBe(13_000);
      expect(report.cacheDeepDive.coldAndBustCauses.avgTokensPerAccountSwitch).toBe(11_500);
    } finally {
      getDb()
        .query("DELETE FROM requests WHERE ts >= ?1")
        .run(baseTs - 1000);
      getDb()
        .query("DELETE FROM request_context_anatomy WHERE ts >= ?1")
        .run(baseTs - 1000);
    }
  });

  test("严格隔离历史流式估算未报缓存记录（P0-1）+ 抓出 1%–79% 中段截断 + 同 session 多终端首轮指纹隔离", () => {
    const baseTs = Date.now() + 80 * 86_400_000;
    try {
      // 1) 两条流式本地估算记录（tokenEstimated=true, cacheReadKnown=false）：第 2 轮重发 50,000 旧历史但绝不能算进破缓存浪费！
      logRequest({
        ts: baseTs,
        sessionId: "est-sess",
        client: "opencode",
        model: "deepseek-v4.1-flash",
        family: "openai",
        accountId: "go-1",
        provider: "opencode-go",
        status: 200,
        attempts: 1,
        latencyMs: 300,
        error: null,
        path: "/v1/chat/completions",
        inputTokens: 50_000,
        cacheReadTokens: 0,
        outputTokens: 500,
        totalTokens: 50_500,
        cacheReadKnown: false,
        tokenEstimated: true,
      });
      logRequest({
        ts: baseTs + 15_000,
        sessionId: "est-sess",
        client: "opencode",
        model: "deepseek-v4.1-flash",
        family: "openai",
        accountId: "go-1",
        provider: "opencode-go",
        status: 200,
        attempts: 1,
        latencyMs: 320,
        error: null,
        path: "/v1/chat/completions",
        inputTokens: 52_000,
        cacheReadTokens: 0,
        outputTokens: 500,
        totalTokens: 52_500,
        cacheReadKnown: false,
        tokenEstimated: true,
      });

      // 2) 两个并发终端共享同一个 sessionId="shared-cc"，但首条用户提问完全不同 -> 通过 conversationFp 零碰撞隔离，且模拟 50% 中段半命中截断
      traceContext.run({ id: "tr-term-a1", started: baseTs + 30_000, attempts: 1 }, () => {
        observePayloadAnatomy(
          {
            system: "Claude Code System",
            messages: [{ role: "user", content: "Terminal A: refactor authentication middleware" }],
          },
          "/v1/messages",
        );
        logRequest({
          ts: baseTs + 30_000,
          sessionId: "shared-cc",
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          family: "anthropic",
          accountId: "od-1",
          provider: "opendesign",
          status: 200,
          attempts: 1,
          latencyMs: 400,
          error: null,
          path: "/v1/messages",
          inputTokens: 20_000,
          cacheReadTokens: 0,
          outputTokens: 400,
          totalTokens: 20_400,
          cacheReadKnown: true,
          tokenEstimated: false,
        });
      });

      traceContext.run({ id: "tr-term-b1", started: baseTs + 31_000, attempts: 1 }, () => {
        observePayloadAnatomy(
          {
            system: "Claude Code System",
            messages: [{ role: "user", content: "Terminal B: write SQLite migration tests" }],
          },
          "/v1/messages",
        );
        logRequest({
          ts: baseTs + 31_000,
          sessionId: "shared-cc",
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          family: "anthropic",
          accountId: "od-2",
          provider: "opendesign",
          status: 200,
          attempts: 1,
          latencyMs: 410,
          error: null,
          path: "/v1/messages",
          inputTokens: 20_500,
          cacheReadTokens: 0,
          outputTokens: 400,
          totalTokens: 20_900,
          cacheReadKnown: true,
          tokenEstimated: false,
        });
      });

      // Terminal A 第 2 轮：同账号 od-1，50% 中段前缀截断（10,200 命中，11,000 未命中）
      traceContext.run({ id: "tr-term-a2", started: baseTs + 45_000, attempts: 1 }, () => {
        observePayloadAnatomy(
          {
            system: "Claude Code System",
            messages: [
              { role: "user", content: "Terminal A: refactor authentication middleware" },
              { role: "assistant", content: "Done step 1" },
              { role: "user", content: "Now add unit tests" },
            ],
          },
          "/v1/messages",
        );
        logRequest({
          ts: baseTs + 45_000,
          sessionId: "shared-cc",
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          family: "anthropic",
          accountId: "od-1",
          provider: "opendesign",
          status: 200,
          attempts: 1,
          latencyMs: 420,
          error: null,
          path: "/v1/messages",
          inputTokens: 11_000,
          cacheReadTokens: 10_200,
          outputTokens: 400,
          totalTokens: 21_600,
          cacheReadKnown: true,
          tokenEstimated: false,
        });
      });

      const rep = buildContextWasteReport(baseTs - 1000, baseTs + 60_000);
      expect(rep.overview.unreportedCacheRequests).toBe(2);
      expect(rep.overview.unreportedPromptTokens).toBe(102_000);
      // Terminal B 没有污染 Terminal A 的轨道（所以不会误报 od-1 -> od-2 换号破缓存！）
      expect(rep.overview.bustByAccountSwitchTokens).toBe(0);
      // Terminal A 第 2 轮只在自己的 20,400 轨道上计算中段破缓存：20,400 - 10,200 = 10,200（绝不会把估算的 50,500 算进来！）
      expect(rep.overview.cacheBustWasteTokens).toBe(10_200);
      expect(rep.cacheDeepDive.tiers.partialHitRequests).toBe(1);
      expect(rep.cacheDeepDive.tiers.partialHitMissTokens).toBe(11_000);
      expect(rep.cacheDeepDive.fingerprintedRequests).toBe(3);
    } finally {
      getDb()
        .query("DELETE FROM requests WHERE ts >= ?1")
        .run(baseTs - 1000);
      getDb()
        .query("DELETE FROM request_context_anatomy WHERE ts >= ?1")
        .run(baseTs - 1000);
    }
  });
});
