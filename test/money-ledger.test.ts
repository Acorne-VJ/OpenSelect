import { describe, expect, test } from "bun:test";
import { buildMoneyLedger } from "../src/money_ledger";
import { buildSpeedAnalysis } from "../src/speed_analysis";
import { findModelInfo, tokenStatsPage } from "../src/token_stats";
import type { PlanTimeRule, ProviderTimeRule } from "../src/time_pricing";
import type { Account, AccountUsage, ModelInfo } from "../src/types";

const DAY = 86_400_000;

const plans: PlanTimeRule[] = [
  {
    id: "opencode-go",
    provider: "opencode",
    name: "OpenCode Go",
    monthlyUsd: 10,
    includedUsd: 100,
    baseRatio: 0.1,
    timeRule: "none",
    source: "",
  },
  {
    id: "zai-max",
    provider: "zai",
    name: "Z.ai Max",
    monthlyUsd: 168,
    includedUsd: 441.7,
    baseRatio: 0.38,
    timeRule: "none",
    source: "",
  },
  {
    id: "chatgpt-pro",
    provider: "chatgpt",
    name: "ChatGPT Pro",
    monthlyUsd: 200,
    includedUsd: null,
    baseRatio: null,
    timeRule: "none",
    source: "",
  },
];

const catalogModels: Record<string, ModelInfo> = {
  "deepseek-v4.1-flash": {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    family: "openai",
    free: false,
    provider: "opencode-go",
    upstreamModel: "deepseek-v4.1-flash",
    cost: { input: 0.3, output: 1.2, cacheRead: 0.03 },
  },
  "glm-5.3-flash": {
    id: "glm-5.3-flash",
    name: "GLM 5.3 Flash",
    family: "anthropic",
    free: false,
    provider: "zai",
    upstreamModel: "glm-5.3-flash",
    cost: { input: 1.0, output: 4.0, cacheRead: 0.1 },
  },
};

function mkAccount(id: string, integration: Account["integration"], extra: Partial<Account> = {}): Account {
  return {
    id,
    label: id,
    integration,
    key: "test-key",
    enabled: true,
    addedAt: 0,
    ...extra,
  };
}

function mkUsage(accountId: string, pct: number, now: number): AccountUsage {
  const resetsAt = new Date(now + 2 * DAY).toISOString();
  return {
    accountId,
    ts: now,
    rolling: { status: "active", percent: pct, resetsAt },
    weekly: { status: "active", percent: pct, resetsAt },
    monthly: { status: "active", percent: pct, resetsAt },
  };
}

describe("资金去向与浪费体检账本 (money_ledger)", () => {
  test("统一核算包月沉没费、Google 赠金、按量漏出、未标月费盲区与剔除王牌后的真实回本率", () => {
    const now = 100 * DAY;
    const since = now - 30 * DAY;
    const accounts: Account[] = [
      mkAccount("go-1", "opencode-go", { plan: "opencode-go" }),
      mkAccount("zai-1", "zai", { plan: "zai-max" }),
      mkAccount("cg-pro", "chatgpt", { oauth: { planType: "pro" } as Account["oauth"] }),
      mkAccount("mm-unpriced", "minimax", { label: "MiniMax 主力号" }),
      mkAccount("g-ultra", "google-api", { plan: "google-ultra-80" }),
      mkAccount("ds-payg", "deepseek-api"),
    ];
    const usageMap: Record<string, AccountUsage> = {
      "go-1": mkUsage("go-1", 0.1, now),
      "zai-1": mkUsage("zai-1", 0.01, now),
      "cg-pro": mkUsage("cg-pro", 0.01, now),
      "mm-unpriced": mkUsage("mm-unpriced", 0.02, now),
      "g-ultra": mkUsage("g-ultra", 0.25, now),
    };

    const byModel = [
      {
        model: "deepseek-v4.1-flash",
        provider: "opencode-go",
        requests: 5000,
        tokenRequests: 5000,
        estimatedRequests: 0,
        inputTokens: 100_000_000, // $30
        outputTokens: 200_000_000, // $240
        outputTokensPerSecond: 65,
        speedRequests: 5000,
        cacheReadTokens: 1_000_000_000, // $30 (saves $270 vs $0.30 input!)
        cacheKnownRequests: 5000,
        cacheKnownInputTokens: 100_000_000,
        cacheKnownReadTokens: 1_000_000_000,
        cacheWriteTokens: 0,
        totalTokens: 1_300_000_000,
        errors: 0,
        avgLatencyMs: 800,
        lastTs: now,
        costUsd: 300,
      },
      {
        model: "glm-5.3-flash",
        provider: "zai",
        requests: 400,
        tokenRequests: 400,
        estimatedRequests: 0,
        inputTokens: 40_000_000, // $40
        outputTokens: 10_000_000, // $40
        outputTokensPerSecond: 45,
        speedRequests: 400,
        cacheReadTokens: 0,
        cacheKnownRequests: 400,
        cacheKnownInputTokens: 40_000_000,
        cacheKnownReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 50_000_000,
        errors: 0,
        avgLatencyMs: 600,
        lastTs: now,
        costUsd: 80,
      },
      {
        model: "gpt-6.1-sol",
        provider: "chatgpt",
        requests: 5,
        tokenRequests: 5,
        estimatedRequests: 0,
        inputTokens: 50_000,
        outputTokens: 10_000,
        outputTokensPerSecond: 20,
        speedRequests: 5,
        cacheReadTokens: 0,
        cacheKnownRequests: 5,
        cacheKnownInputTokens: 50_000,
        cacheKnownReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 60_000,
        errors: 0,
        avgLatencyMs: 1200,
        lastTs: now,
        costUsd: null,
      },
      {
        model: "deepseek-v4.1-flash",
        provider: "deepseek",
        requests: 300,
        tokenRequests: 300,
        estimatedRequests: 0,
        inputTokens: 10_000_000, // $3
        outputTokens: 5_000_000, // $6
        outputTokensPerSecond: 90,
        speedRequests: 300,
        cacheReadTokens: 0,
        cacheKnownRequests: 300,
        cacheKnownInputTokens: 10_000_000,
        cacheKnownReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15_000_000,
        errors: 0,
        avgLatencyMs: 500,
        lastTs: now,
        costUsd: 9,
      },
      {
        model: "gemini-4-carbon",
        provider: "google-api",
        requests: 100,
        tokenRequests: 100,
        estimatedRequests: 0,
        inputTokens: 5_000_000, // $10
        outputTokens: 1_000_000, // $10
        outputTokensPerSecond: 75,
        speedRequests: 100,
        cacheReadTokens: 0,
        cacheKnownRequests: 100,
        cacheKnownInputTokens: 5_000_000,
        cacheKnownReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 6_000_000,
        errors: 0,
        avgLatencyMs: 700,
        lastTs: now,
        costUsd: 20,
      },
    ];

    const byProvider = byModel.map((m) => ({
      provider: m.provider,
      requests: m.requests,
      tokenRequests: m.tokenRequests,
      estimatedRequests: 0,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      outputTokensPerSecond: m.outputTokensPerSecond,
      speedRequests: m.speedRequests,
      cacheReadTokens: m.cacheReadTokens,
      cacheKnownRequests: m.cacheKnownRequests,
      cacheKnownInputTokens: m.cacheKnownInputTokens,
      cacheKnownReadTokens: m.cacheKnownReadTokens,
      cacheWriteTokens: 0,
      totalTokens: m.totalTokens,
      errors: 0,
      avgLatencyMs: m.avgLatencyMs,
      lastTs: now,
      costUsd: m.costUsd,
    }));

    const report = buildMoneyLedger({
      now,
      since,
      until: now,
      firstRequestTs: 0,
      accounts,
      plans,
      latestUsage: (id) => usageMap[id] ?? null,
      accountState: () => undefined,
      switchAt: 0.97,
      byProvider,
      byModel,
      byClient: [
        {
          client: "claude-code",
          requests: 5505,
          tokenRequests: 5505,
          estimatedRequests: 0,
          inputTokens: 145_050_000,
          outputTokens: 211_010_000,
          outputTokensPerSecond: 62,
          speedRequests: 5505,
          cacheReadTokens: 1_000_000_000,
          cacheKnownRequests: 5505,
          cacheKnownInputTokens: 145_050_000,
          cacheKnownReadTokens: 1_000_000_000,
          cacheWriteTokens: 0,
          totalTokens: 1_356_060_000,
          errors: 0,
          avgLatencyMs: 750,
          lastTs: now,
        },
        {
          client: "opencode",
          requests: 300,
          tokenRequests: 300,
          estimatedRequests: 0,
          inputTokens: 10_000_000,
          outputTokens: 5_000_000,
          outputTokensPerSecond: 90,
          speedRequests: 300,
          cacheReadTokens: 0,
          cacheKnownRequests: 300,
          cacheKnownInputTokens: 10_000_000,
          cacheKnownReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 15_000_000,
          errors: 0,
          avgLatencyMs: 500,
          lastTs: now,
        },
      ],
      clientModels: [
        {
          client: "claude-code",
          model: "deepseek-v4.1-flash",
          provider: "opencode-go",
          requests: 5000,
          errors: 0,
          inputTokens: 100_000_000,
          outputTokens: 200_000_000,
          cacheReadTokens: 1_000_000_000,
          cacheWriteTokens: 0,
          totalTokens: 1_300_000_000,
        },
        {
          client: "opencode",
          model: "deepseek-v4.1-flash",
          provider: "deepseek",
          requests: 300,
          errors: 0,
          inputTokens: 10_000_000,
          outputTokens: 5_000_000,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 15_000_000,
        },
      ],
      dailyRows30d: [],
      quotas: [],
      speedAnalysis: buildSpeedAnalysis([], 100, DAY),
      findModel: (m) => catalogModels[m],
    });

    // 1. 固定月租 = $10 (OpenCode) + $168 (Z.ai) + $200 (ChatGPT Pro) = $378/月；Google 赠金 = $80/月（$0 自付）
    expect(report.summary.monthlySubscriptionUsd).toBe(378);
    expect(report.summary.monthlyPromoCreditUsd).toBe(80);
    expect(report.summary.unpricedAccountCount).toBe(1);
    expect(report.unpricedAccounts[0]?.label).toBe("MiniMax 主力号");
    expect(report.unpricedAccounts[0]?.options.map((o) => o.id)).toContain("minimax-go");

    // 2. Prompt 缓存省钱 = 1,000M * ($0.30 - $0.03) = $270
    expect(report.summary.periodCacheSavedUsd).toBeCloseTo(270, 3);

    // 3. 整体回本 vs 剔除王牌后的真实回本率（戳破平均数幻觉）
    expect(report.summary.topRoiProvider30d).toBe("opencode-go");
    expect(report.summary.overallRoi30d ?? 0).toBeGreaterThan(1);
    // 剔除 opencode-go ($300) 后，Z.ai ($168) + ChatGPT Pro ($200) = $368 成本只产出了 ~$80.18 -> 回本率 ~21.8% (< 1)
    expect(report.summary.restSubsRoi30d ?? 0).toBeCloseTo(80.18 / 368, 2);

    // 4. 浪费诊断必须同时抓出：ChatGPT 严重闲置、Z.ai 未跑回本、MiniMax 缺月费、DeepSeek 按量漏出、缓存省钱
    const cats = report.wasteItems.map((w) => w.category);
    expect(cats).toContain("idle_sub");
    expect(cats).toContain("under_roi");
    expect(cats).toContain("unpriced");
    expect(cats).toContain("payg_leak");
    expect(cats).toContain("cache_saving");

    // 30 天浪费真金白银 = ChatGPT 亏 (~$199.82) + Z.ai 亏 ($88) + DeepSeek 按量漏出 ($9) = ~$296.82
    expect(report.summary.audit30dWastedUsd).toBeCloseTo(199.82 + 88 + 9, 1);

    // 5. Google 官方赠金池归类为 promo_credit，实付现金为 $0，但正确展示 $20 产出价值
    const gRow = report.sources.find((s) => s.provider === "google-api");
    expect(gRow).toMatchObject({
      fundingKind: "promo_credit",
      committedCostUsd: 0,
      promoBudgetUsd: 80,
      apiValueUsd: 20,
      verdictTag: "promo",
    });

    // 6. 客户端美金归因精确对应
    const ccClient = report.clients.find((c) => c.client === "claude-code");
    expect(ccClient?.apiValueUsd).toBeCloseTo(300, 3);
    expect(ccClient?.cacheSavedUsd).toBeCloseTo(270, 3);
  });

  test("校准流式未报缓存虚高价值（P0-1）+ 全局算力集中度 × 供应商费率 × 高峰占比 × 实付 $/1M 矩阵（P1-1）", () => {
    const now = 100 * DAY;
    const since = now - 30 * DAY;
    const accounts: Account[] = [
      mkAccount("go-1", "opencode-go", { plan: "opencode-go" }), // $10/mo
      mkAccount("zai-1", "zai", { plan: "zai-max" }), // $168/mo
    ];
    const providerTimeRules: ProviderTimeRule[] = [
      {
        id: "opencode",
        name: "OpenCode Go",
        timezone: "UTC",
        appliesTo: "subscription",
        peak: [{ days: [1, 2, 3, 4, 5], start: "01:00", end: "04:00" }],
        offPeakDiscount: 0.5,
        note: "",
        source: "",
        confidence: "collected",
      },
    ];
    const odPlans: PlanTimeRule[] = [
      ...plans,
      {
        id: "opendesign-plus",
        provider: "opendesign",
        name: "OpenDesign Go Plus",
        monthlyUsd: 20,
        includedUsd: 97,
        baseRatio: 0.2,
        timeRule: "none",
        source: "",
        quota: {
          windowDays: 7,
          windowUsd: 74,
          walletUsd: 20,
          deductRates: { "deepseek-v4.1-flash": 0.5 },
          defaultDeductRate: 1,
          measuredCreditsPerUsd: 1.6,
          prices: { "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 0.006 } },
        },
      },
    ];
    accounts.push(mkAccount("od-1", "opendesign", { plan: "opendesign-plus" }));

    // opencode-go 有 1,000M 未上报估算输入 + 100M 实报未中 + 900M 实报命中（实测命中率 90%）
    const byModel = [
      {
        model: "deepseek-v4.1-flash",
        provider: "opencode-go",
        requests: 2000,
        tokenRequests: 2000,
        estimatedRequests: 1000,
        inputTokens: 1_100_000_000,
        outputTokens: 10_000_000,
        outputTokensPerSecond: 70,
        speedRequests: 1000,
        cacheReadTokens: 900_000_000,
        cacheKnownRequests: 1000,
        cacheKnownInputTokens: 100_000_000,
        cacheKnownReadTokens: 900_000_000,
        cacheWriteTokens: 0,
        totalTokens: 2_010_000_000,
        errors: 0,
        avgLatencyMs: 600,
        lastTs: now,
        costUsd: null,
      },
      {
        model: "deepseek-v4.1-flash",
        provider: "opendesign",
        requests: 800,
        tokenRequests: 800,
        estimatedRequests: 0,
        inputTokens: 50_000_000,
        outputTokens: 5_000_000,
        outputTokensPerSecond: 80,
        speedRequests: 800,
        cacheReadTokens: 445_000_000,
        cacheKnownRequests: 800,
        cacheKnownInputTokens: 50_000_000,
        cacheKnownReadTokens: 445_000_000,
        cacheWriteTokens: 0,
        totalTokens: 500_000_000,
        errors: 0,
        avgLatencyMs: 500,
        lastTs: now,
        costUsd: null,
      },
    ];
    const byProvider = byModel.map((m) => ({ ...m }));

    const rep = buildMoneyLedger({
      now,
      since,
      until: now,
      firstRequestTs: 0,
      accounts,
      plans: odPlans,
      providerTimeRules,
      latestUsage: () => null,
      accountState: () => undefined,
      switchAt: 0.97,
      byProvider,
      byModel,
      byClient: [],
      clientModels: [],
      dailyRows30d: [],
      routeTelemetry: [
        {
          provider: "opencode-go",
          model: "deepseek-v4.1-flash",
          estimatedInputTokens: 1_000_000_000,
          estimatedRequests: 1000,
          knownUncachedInputTokens: 100_000_000,
          knownCacheReadTokens: 900_000_000,
          knownRequests: 1000,
          peakTokens: 201_000_000,
          offPeakTokens: 1_809_000_000,
          peakRequests: 200,
          over200kRequests: 2,
          over200kPromptTokens: 500_000,
          over200kOutputTokens: 4_000,
        },
      ],
      quotas: [],
      speedAnalysis: buildSpeedAnalysis([], 100, DAY),
      findModel: (m) => catalogModels[m],
    });

    // 未校准面值会把 1,000M 估算输入按 $0.30/M 算成 $300；按 90% 实测缓存率校准后应减少 900M * ($0.30 - $0.03) = $243 水分！
    expect(rep.summary.periodRawApiValueUsd - rep.summary.periodApiValueUsd).toBeCloseTo(243, 1);
    expect(rep.concentrationOverview.top1Model).toBe("deepseek-v4.1-flash");
    expect(rep.concentrationOverview.top1ModelShare).toBeCloseTo(1, 3);
    expect(rep.concentrationOverview.offPeakShare).toBeCloseTo(0.9, 3);

    const goRow = rep.concentrationMatrix.find((r) => r.provider === "opencode-go");
    const odRow = rep.concentrationMatrix.find((r) => r.provider === "opendesign");
    const zaiIdleRow = rep.concentrationMatrix.find((r) => r.provider === "zai");
    expect(goRow?.wasCalibrated).toBe(true);
    expect(goRow?.effectiveUsdPerMTotal).toBeCloseTo(10 / 2010, 5);
    expect(odRow?.channelRateZh).toContain("$0.3");
    expect(odRow?.deductRuleZh).toContain("0.5×");
    // 0 流量但付了 $168/月 的 Z.ai 也被挂入全局矩阵底部抓现行
    expect(zaiIdleRow?.totalTokens).toBe(0);
    expect(zaiIdleRow?.verdictLevel).toBe("bad");

    // 验证 findModelInfo 优先命中带有效单价的供应商专属模型（如 ollama/deepseek-v4.1-flash $0.30 vs 通用 $0.15）
    const cat = {
      models: {
        "deepseek-v4.1-flash": {
          id: "deepseek-v4.1-flash",
          name: "Base",
          family: "openai" as const,
          free: false,
          cost: { input: 0.15, output: 0.6 },
        },
        "ollama/deepseek-v4.1-flash": {
          id: "ollama/deepseek-v4.1-flash",
          name: "Ollama",
          family: "openai" as const,
          free: false,
          provider: "ollama" as const,
          upstreamModel: "deepseek-v4.1-flash",
          cost: { input: 0.3, output: 1.2 },
        },
      },
      limits: {},
    };
    expect(findModelInfo(cat, "deepseek-v4.1-flash", "ollama")?.cost.input).toBe(0.3);
    expect(findModelInfo(cat, "deepseek-v4.1-flash", "opencode-go")?.cost.input).toBe(0.15);
  });

  test("tokenStatsPage 所有内联脚本语法合法且包含上帝视角四大战区与原始抽屉", () => {
    const html = tokenStatsPage();
    expect(html).toContain("godEyeMasterStrip");
    expect(html).toContain("concentrationCockpit");
    expect(html).toContain("cacheAnatomyCockpit");
    expect(html).toContain("contextAnatomyCockpit");
    expect(html).toContain("moneyCockpit");
    expect(html).toContain("rawMetricsDrawer");
    expect(html).toContain("saveInlinePlan");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    for (const s of scripts) {
      expect(() => new Function(s)).not.toThrow();
    }
  });
});
