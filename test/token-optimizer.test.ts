import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-token-opt-"));
process.env.OPENSELECT_DB_PATH = join(process.env.HOME, "optimizer.sqlite");
process.env.OPENSELECT_DISABLE_DESKTOP_NOTIFY = "1";

await import("./isolated-test-guard");
const { buildContextWasteReport, inspectRequestPayload } = await import("../src/context_anatomy");
const { setActivePayloadAnatomy } = await import("../src/context_anatomy_carrier");
const { getDb, logRequest, logSwitch, updateRequestContentTiming, updateRequestDuration } = await import("../src/db");
const { buildMoneyLedger } = await import("../src/money_ledger");
const { pickAccount } = await import("../src/policy");
const { accountActiveDays, buildProviderValue } = await import("../src/provider_value");
const { buildSpeedAnalysis } = await import("../src/speed_analysis");
const {
  applyCacheSafeTailGuard,
  applyPeakDodgeOrder,
  clearPoolConversationAffinity,
  expiringWindowUrgency,
  extractClientSessionFromBody,
  getPoolConversationAccount,
  quickConversationFingerprint,
  rememberPoolConversationAccount,
  resolveAdaptiveEffort,
  resolveTokenOptimizer,
} = await import("../src/token_optimizer");
const { traceContext } = await import("../src/trace_context");

import type { RequestTrace } from "../src/trace_context";
import type { Account, AccountState, AccountUsage } from "../src/types";

const DAY_MS = 86_400_000;

describe("Stage 1 · Per-account active lifespan proration & session affinity", () => {
  test("prorates newly added subscriptions by actual addedAt while preserving renewed old accounts", () => {
    const until = Date.UTC(2026, 10, 18, 0, 0, 0);
    const since = until - 30 * DAY_MS;

    // 7 天前刚添加的 $200/月 ChatGPT Pro：只应分摊 7 天（$46.67），绝不按 30 天（$200）虚增
    const recentPro: Account = {
      id: "cg-new",
      label: "ChatGPT Pro New",
      integration: "chatgpt",
      key: "tok",
      enabled: true,
      addedAt: until - 7 * DAY_MS,
      oauth: {
        accessToken: "a",
        refreshToken: "r",
        idToken: "i",
        accountId: "acc",
        planType: "pro",
        expiresAt: until + DAY_MS,
        lastRefresh: until,
      },
    };
    // 45 天前入驻、5 天前刚续费进入新周期的老账号：30 天窗口内一直付费在役，仍分摊满 30 天
    const renewedPlus: Account = {
      id: "od-old",
      label: "OpenDesign Old",
      integration: "opendesign",
      plan: "opendesign-plus",
      key: "tok2",
      enabled: true,
      addedAt: until - 45 * DAY_MS,
      periodStart: until - 5 * DAY_MS,
    };

    expect(accountActiveDays(recentPro, since, until)).toBeCloseTo(7, 5);
    expect(accountActiveDays(renewedPlus, since, until)).toBeCloseTo(30, 5);

    const plans = [
      {
        id: "chatgpt-pro",
        provider: "chatgpt",
        name: "ChatGPT Pro",
        monthlyUsd: 200,
        includedUsd: null,
        baseRatio: null,
        timeRule: "none" as const,
        source: "",
      },
      {
        id: "opendesign-plus",
        provider: "opendesign",
        name: "OpenDesign Go Plus",
        monthlyUsd: 20,
        includedUsd: 180,
        baseRatio: 0.11,
        timeRule: "none" as const,
        source: "",
      },
    ];

    const pv = buildProviderValue({
      since,
      until,
      firstRequestTs: since,
      accounts: [recentPro, renewedPlus],
      plans,
      byProvider: [],
    });
    const cgPv = pv.rows.find((r) => r.provider === "chatgpt")!;
    const odPv = pv.rows.find((r) => r.provider === "opendesign")!;
    expect(cgPv.periodCostUsd).toBeCloseTo((200 / 30) * 7, 3);
    expect(odPv.periodCostUsd).toBeCloseTo(20, 3);

    const ledger = buildMoneyLedger({
      now: until,
      since,
      until,
      firstRequestTs: since,
      accounts: [recentPro, renewedPlus],
      plans,
      latestUsage: () => null,
      accountState: () => undefined,
      switchAt: 0.97,
      byProvider: [],
      byModel: [],
      byClient: [],
      clientModels: [],
      dailyRows30d: [],
      quotas: [],
      speedAnalysis: buildSpeedAnalysis([], 100, 3_600_000),
      findModel: () => undefined,
    });
    const cgSrc = ledger.sources.find((s) => s.provider === "chatgpt")!;
    expect(cgSrc.committedCostUsd).toBeCloseTo((200 / 30) * 7, 3);
    expect(cgSrc.activeDays).toBeCloseTo(7, 3);
    const cgIdleWaste = ledger.wasteItems.find((w) => w.id === "idle-chatgpt")!;
    expect(cgIdleWaste.amountUsd).toBeCloseTo((200 / 30) * 7, 3);
    expect(cgIdleWaste.titleZh).toContain("在役 7.0 天");
  });

  test("extracts Claude Code metadata.user_id session and keeps stateless 1-turn payloads unbound", () => {
    expect(
      extractClientSessionFromBody({
        model: "custom-coder",
        metadata: { user_id: "user_99a1_account__session_f47ac10b-58cc-4372-a567" },
        messages: [{ role: "user", content: "hello" }],
      }),
    ).toBe("cc-sess-f47ac10b-58cc-4372-a567");

    expect(
      extractClientSessionFromBody({
        model: "gpt-auto",
        prompt_cache_key: "codex-win-42",
        input: "hi",
      }),
    ).toBe("pck-codex-win-42");

    // 单轮无 metadata 请求必须严格返回 null，不污染无会话路由契约
    expect(
      extractClientSessionFromBody({
        model: "my/one",
        max_tokens: 100,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).toBeNull();

    clearPoolConversationAffinity();
    const multiBody = {
      system: "You are a coding assistant.",
      messages: [
        { role: "user", content: "Refactor token_stats.ts" },
        { role: "assistant", content: "Reading file..." },
        { role: "user", content: "Proceed" },
      ],
    };
    const fp = quickConversationFingerprint(multiBody);
    expect(fp.multiTurn).toBe(true);
    expect(fp.fp).toBeTruthy();
    rememberPoolConversationAccount("custom-coder:od-cand", fp.fp, "od-acct-01", 1_000);
    expect(getPoolConversationAccount("custom-coder:od-cand", fp.fp, 5_000)).toBe("od-acct-01");
  });

  test("soft watermark steers new sessions away from >=88% accounts while preserving sticky sessions up to 97%", () => {
    const now = 10_000;
    const accounts: Account[] = [
      { id: "hot-91", label: "Hot 91%", integration: "opencode-go", key: "k1", enabled: true, addedAt: 0 },
      { id: "fresh-40", label: "Fresh 40%", integration: "opencode-go", key: "k2", enabled: true, addedAt: 0 },
    ];
    const states = new Map<string, AccountState>([
      ["hot-91", { accountId: "hot-91", cooldownUntil: 0, lastError: null, lastUsed: 100, invalid: false }],
      ["fresh-40", { accountId: "fresh-40", cooldownUntil: 0, lastError: null, lastUsed: 9_000, invalid: false }],
    ]);
    const usages = new Map<string, AccountUsage>([
      [
        "hot-91",
        {
          accountId: "hot-91",
          ts: now,
          rolling: { status: "active", percent: 0.91, resetsAt: new Date(now + 2 * 3_600_000).toISOString() },
          weekly: { status: "active", percent: 0.5, resetsAt: new Date(now + 3 * 3_600_000).toISOString() },
          monthly: { status: "active", percent: 0.3, resetsAt: null },
        },
      ],
      [
        "fresh-40",
        {
          accountId: "fresh-40",
          ts: now,
          rolling: { status: "active", percent: 0.4, resetsAt: null },
          weekly: { status: "active", percent: 0.4, resetsAt: null },
          monthly: { status: "active", percent: 0.2, resetsAt: null },
        },
      ],
    ]);

    // 已有热缓存的粘性会话继续锁在 hot-91（91% < 97%），绝不中途切号破缓存
    const stickyDecision = pickAccount({
      accounts,
      states,
      usages,
      sessionAccount: "hot-91",
      free: false,
      now,
      switchAt: 0.97,
      softWatermark: 0.88,
      expiringHarvester: true,
    });
    expect(stickyDecision?.accountId).toBe("hot-91");
    expect(stickyDecision?.reason).toBe("sticky");

    // 全新会话在 88% 软水位提前绕开 hot-91（即便 hot-91 临期奖励高且 lastUsed 更早），选 fresh-40
    const newDecision = pickAccount({
      accounts,
      states,
      usages,
      sessionAccount: null,
      free: false,
      now,
      switchAt: 0.97,
      softWatermark: 0.88,
      expiringHarvester: true,
    });
    expect(newDecision?.accountId).toBe("fresh-40");
  });
});

describe("Stage 2 · Tool/MCP leaderboard, thinking wait & retry-to-bust dissection", () => {
  test("identifies zombie MCP schemas, bloated tool outputs, long pre-token stalls, and switch busts", () => {
    const db = getDb();
    db.exec("DELETE FROM request_context_anatomy; DELETE FROM requests; DELETE FROM switches;");
    const baseTs = Date.now() - 120_000;

    const payload = {
      model: "deepseek-v4.1-flash",
      system: "Follow repository rules strictly.",
      tools: [
        {
          name: "mcp__playwright__browser_snapshot",
          description: "Capture full accessibility tree of current page ".repeat(40),
          input_schema: { type: "object", properties: { selector: { type: "string" } } },
        },
        {
          name: "mcp__playwright__browser_click",
          description: "Click element on page ".repeat(35),
          input_schema: { type: "object", properties: { ref: { type: "string" } } },
        },
        {
          name: "Bash",
          description: "Execute shell command",
          input_schema: { type: "object", properties: { command: { type: "string" } } },
        },
      ],
      messages: [
        { role: "user", content: "Inspect build output" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Let me inspect the logs carefully. ".repeat(30) },
            { type: "tool_use", id: "call_bash_1", name: "Bash", input: { command: "cat build.log" } },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_bash_1",
              content: "BUILD LINE OUTPUT 0123456789 ABCDEF\n".repeat(450),
            },
          ],
        },
      ],
    };

    const anatomy = inspectRequestPayload(payload, "/v1/messages")!;
    expect(anatomy).not.toBeNull();
    const mcpEntry = anatomy.topTools.find((t) => t.key === "mcp:playwright")!;
    const bashEntry = anatomy.topTools.find((t) => t.key === "Bash")!;
    expect(mcpEntry).toBeDefined();
    expect(mcpEntry.callCount).toBe(0);
    expect(mcpEntry.unusedDefTokens).toBeGreaterThan(200);
    expect(bashEntry.callCount).toBe(1);
    expect(bashEntry.resultTokens).toBeGreaterThan(3_000);

    const fakeTrace = { id: "tr-stage2", attempts: 1 } as unknown as RequestTrace;
    let id1 = 0;
    traceContext.run(fakeTrace, () => {
      anatomy.tailSavedTokens = 9_400;
      setActivePayloadAnatomy(fakeTrace, anatomy);
      id1 =
        logRequest({
          ts: baseTs,
          sessionId: "cc-sess-stage2",
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          family: "anthropic",
          accountId: "go-1",
          provider: "opencode-go",
          status: 200,
          attempts: 1,
          latencyMs: 22_000,
          error: null,
          path: "/v1/messages",
          inputTokens: 1_500,
          cacheReadTokens: 12_500,
          cacheReadKnown: true,
          cacheWriteTokens: 0,
          outputTokens: 400,
          totalTokens: 14_400,
          tokenEstimated: false,
        }) ?? 0;
    });
    updateRequestDuration(id1, 25_000);
    updateRequestContentTiming(id1, baseTs, baseTs + 22_000, baseTs + 25_000, 0);

    // 第二轮遭遇换号（go-1 -> go-2）+ 2 次尝试，触发破缓存
    logSwitch({
      ts: baseTs + 15_000,
      fromAccount: "go-1",
      toAccount: "go-2",
      reason: "429",
      detail: "rate limit",
      sessionId: "cc-sess-stage2",
    });
    const id2 =
      logRequest({
        ts: baseTs + 15_500,
        sessionId: "cc-sess-stage2",
        client: "claude-code",
        model: "deepseek-v4.1-flash",
        family: "anthropic",
        accountId: "go-2",
        provider: "opencode-go",
        status: 200,
        attempts: 2,
        latencyMs: 65_000,
        error: null,
        path: "/v1/messages",
        inputTokens: 15_200,
        cacheReadTokens: 0,
        cacheReadKnown: true,
        cacheWriteTokens: 0,
        outputTokens: 300,
        totalTokens: 15_500,
        tokenEstimated: false,
      }) ?? 0;
    updateRequestDuration(id2, 68_000);
    updateRequestContentTiming(id2, baseTs + 15_500, baseTs + 80_500, baseTs + 83_500, 1_200);

    // 紧接着 5s 后合成会话 openselect-shared 上并行子代理冷启动（验证 P1-3 不误判为 <5m 前缀突变）
    logRequest({
      ts: baseTs + 20_000,
      sessionId: "openselect-shared",
      client: "claude-code",
      model: "deepseek-v4.1-flash",
      family: "anthropic",
      accountId: "go-2",
      provider: "opencode-go",
      status: 200,
      attempts: 1,
      latencyMs: 1_000,
      error: null,
      path: "/v1/messages",
      inputTokens: 2_000,
      cacheReadTokens: 48_000,
      cacheReadKnown: true,
      cacheWriteTokens: 0,
      outputTokens: 200,
      totalTokens: 50_200,
      tokenEstimated: false,
    });
    logRequest({
      ts: baseTs + 25_000,
      sessionId: "openselect-shared",
      client: "claude-code",
      model: "deepseek-v4.1-flash",
      family: "anthropic",
      accountId: "go-2",
      provider: "opencode-go",
      status: 200,
      attempts: 1,
      latencyMs: 1_000,
      error: null,
      path: "/v1/messages",
      inputTokens: 51_000,
      cacheReadTokens: 0,
      cacheReadKnown: true,
      cacheWriteTokens: 0,
      outputTokens: 300,
      totalTokens: 51_300,
      tokenEstimated: false,
    });

    const report = buildContextWasteReport(baseTs - 1_000, baseTs + 60_000);
    expect(report.toolLeaderboard.tailGuardSavedTokens).toBe(9_400);
    expect(report.toolLeaderboard.items.some((i) => i.key === "mcp:playwright" && i.verdict === "zombie_mcp")).toBe(
      true,
    );
    expect(report.thinkingAndWaitAudit.over15sWaitRequests).toBe(2);
    expect(report.thinkingAndWaitAudit.over60sWaitRequests).toBe(1);
    expect(report.retryCongestionAudit.multiAttemptRequests).toBe(1);
    expect(report.retryCongestionAudit.extraAttempts).toBe(1);
    expect(report.retryCongestionAudit.switchEvents).toBe(1);
    expect(report.retryCongestionAudit.accountSwitchCacheBustTokens).toBe(14_400);
    // P1-3 验证：openselect-shared 上的并行冷启动被识别为新轨道首轮热身，0 误判为 <5m 前缀突变
    expect(report.cacheDeepDive.coldAndBustCauses.prefixMutationOrNoCacheTokens).toBe(0);
    expect(report.cacheDeepDive.coldAndBustCauses.firstTurnWarmupRequests).toBeGreaterThanOrEqual(1);
  });
});

describe("Stage 3 · Active Token Optimizer (Peak-Dodge, Expiring Harvester, Cache-Safe Tail Guard, Adaptive Effort)", () => {
  test("dodges OpenCode Go 2x weekday peak for new sessions while keeping sticky warm-cache sessions untouched", () => {
    const opt = resolveTokenOptimizer({ peakDodge: true });
    // 周三 02:30 UTC = 北京时间周三 10:30（OpenCode Go 2× 高峰，同时 Z.ai 0.5× 非高峰半价！）
    const wedMorningPeak = Date.UTC(2026, 10, 18, 2, 30, 0);
    const avail = new Set<"opencode" | "zai" | "minimax" | "opendesign" | "deepseek">([
      "opencode",
      "opendesign",
      "zai",
      "deepseek",
    ]);

    const resNew = applyPeakDodgeOrder(
      ["opencode", "zai", "opendesign", "deepseek"],
      avail,
      opt,
      false,
      wedMorningPeak,
    );
    expect(resNew.dodged).toBe(true);
    expect(resNew.order.slice(0, 3)).toEqual(["zai", "opendesign", "opencode"]);

    // 已有粘性缓存的老会话绝不中途切走破缓存
    const resSticky = applyPeakDodgeOrder(
      ["opencode", "zai", "opendesign", "deepseek"],
      avail,
      opt,
      true,
      wedMorningPeak,
    );
    expect(resSticky.dodged).toBe(false);
    expect(resSticky.order[0]).toBe("opencode");
  });

  test("prioritizes expiring subscription quota (<24h left with >25% unused)", () => {
    const now = Date.UTC(2026, 10, 18, 0, 0, 0);
    const expiringUsage: AccountUsage = {
      accountId: "exp-soon",
      ts: now,
      rolling: { status: "active", percent: 0.2, resetsAt: null },
      weekly: { status: "active", percent: 0.3, resetsAt: new Date(now + 4 * 3_600_000).toISOString() },
      monthly: { status: "active", percent: 0.2, resetsAt: null },
    };
    const sig = expiringWindowUrgency(expiringUsage, now);
    expect(sig.urgent).toBe(true);
    expect(sig.windowKind).toBe("weekly");
    expect(sig.bonus).toBeGreaterThan(0.2);
  });

  test("compacts oversized latest tool_result while keeping turns 1..N-1 100% byte-identical for Prompt Cache", () => {
    const turn1User = { role: "user", content: "Read src/index.ts and check exports" };
    const turn1Asst = {
      role: "assistant",
      content: [{ type: "tool_use", id: "t1", name: "Read", input: { path: "src/index.ts" } }],
    };
    const turn2HistoryTool = {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: "historical output ".repeat(800) }],
    };
    const turn2Asst = {
      role: "assistant",
      content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "bun build" } }],
    };
    const giantTailDump = "BUNDLE_CHUNK_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ_".repeat(2_200);
    const turn3Latest = {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t2", content: giantTailDump }],
    };

    const originalObj = {
      model: "deepseek-v4.1-flash",
      system: "Immutable system prompt for cache prefix",
      tools: [{ name: "Read", input_schema: { type: "object" } }],
      messages: [turn1User, turn1Asst, turn2HistoryTool, turn2Asst, turn3Latest],
    };
    const rawBuf = new TextEncoder().encode(JSON.stringify(originalObj)).buffer as ArrayBuffer;
    const res = applyCacheSafeTailGuard(rawBuf, "/v1/messages", 6_000);

    expect(res.triggered).toBe(true);
    expect(res.savedTokens).toBeGreaterThan(15_000);
    const afterObj = JSON.parse(new TextDecoder().decode(res.bodyBuf!)) as typeof originalObj;
    // 核心铁律验证：System、Tools 与前 4 条历史消息一字未改，100% 保住上游 Prompt Cache 前缀哈希！
    expect(afterObj.system).toBe(originalObj.system);
    expect(JSON.stringify(afterObj.tools)).toBe(JSON.stringify(originalObj.tools));
    expect(JSON.stringify(afterObj.messages.slice(0, 4))).toBe(JSON.stringify(originalObj.messages.slice(0, 4)));
    const lastBlocks = afterObj.messages[4]!.content as Array<{ content: string }>;
    expect(lastBlocks[0]!.content).toContain("OpenSelect Tail-Guard");
    expect(lastBlocks[0]!.content.length).toBeLessThan(giantTailDump.length * 0.35);
  });

  test("steps down default max effort on small routine tool continuations unless client explicitly set thinking", () => {
    const opt = resolveTokenOptimizer({ adaptiveEffort: true });
    const smallToolTurn = {
      messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "ok: 0 errors" }] }],
    };
    expect(resolveAdaptiveEffort("max", smallToolTurn, false, opt)).toBe("medium");
    expect(resolveAdaptiveEffort("max", smallToolTurn, true, opt)).toBe("max");
    expect(
      resolveAdaptiveEffort(
        "max",
        { ...smallToolTurn, thinking: { type: "enabled", budget_tokens: 8000 } },
        false,
        opt,
      ),
    ).toBe("max");
  });
});
