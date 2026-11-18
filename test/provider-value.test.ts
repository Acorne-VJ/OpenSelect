import { describe, expect, test } from "bun:test";
import { buildProviderValue } from "../src/provider_value";
import type { Account } from "../src/types";

const DAY = 86_400_000;
const acc = (id: string, integration: string, extra: Partial<Account> = {}): Account =>
  ({ id, label: id, integration, key: "k", enabled: true, addedAt: 0, ...extra }) as Account;
const stat = (provider: string, out: number, total: number, cost: number | null, requests = 10) => ({
  provider, requests, tokenRequests: requests, estimatedRequests: 0, inputTokens: total - out, outputTokens: out,
  outputTokensPerSecond: 50, speedRequests: requests, cacheReadTokens: 0, cacheKnownRequests: 0, cacheKnownInputTokens: 0,
  cacheKnownReadTokens: 0, cacheWriteTokens: 0, totalTokens: total, errors: 1, avgLatencyMs: 0, lastTs: 0, costUsd: cost,
});
const plans = [
  { id: "opencode-go", provider: "opencode", name: "OpenCode Go", monthlyUsd: 10, includedUsd: 100, baseRatio: 0.1, timeRule: "none", source: "" },
  { id: "opendesign-plus", provider: "opendesign", name: "OpenDesign Go Plus", monthlyUsd: 20, includedUsd: 180, baseRatio: 0.11, timeRule: "none", source: "" },
];

describe("供应商性价比", () => {
  test("订阅按天分摊、按量取单价费用，按每百万输出成本排序并标出最划算", () => {
    const now = 100 * DAY;
    const r = buildProviderValue({
      since: now - 30 * DAY, until: now, firstRequestTs: 0, plans,
      accounts: [acc("g1", "opencode-go"), acc("g2", "opencode-go"), acc("od", "opendesign", { plan: "opendesign-plus" }),
        acc("ds", "deepseek-api"), acc("mm", "minimax"), acc("off", "zai", { enabled: false })],
      byProvider: [stat("opencode-go", 1_000_000, 10_000_000, 30), stat("opendesign", 4_000_000, 40_000_000, null), stat("deepseek", 1_000_000, 5_000_000, 6)],
    });
    expect(r.periodDays).toBeCloseTo(30, 5);
    const by = Object.fromEntries(r.rows.map((x) => [x.provider, x]));
    expect(by["opencode-go"]).toMatchObject({ billing: "subscription", monthlyUsd: 20, plans: ["OpenCode Go ×2"] });
    expect(by["opencode-go"]!.periodCostUsd).toBeCloseTo(20, 5);
    expect(by["opencode-go"]!.costPerMOutput).toBeCloseTo(20, 5);
    expect(by["opencode-go"]!.valueMultiple).toBeCloseTo(1.5, 5);
    expect(by.opendesign!.costPerMOutput).toBeCloseTo(5, 5);
    expect(by.deepseek).toMatchObject({ billing: "payg", periodCostUsd: 6, costPerMOutput: 6 });
    expect(by.minimax).toMatchObject({ unpricedAccounts: ["mm"], periodCostUsd: null, requests: 0 });
    expect(by.zai).toBeUndefined();
    expect(r.rows[0]!.provider).toBe("opendesign");
    expect(r.bestByOutput).toBe("opendesign");
    expect(r.bestByTotal).toBe("opendesign");
  });

  test("MiniMax 设置套餐后按公开月费计算；数据库晚于时间段起点时按实际天数分摊", () => {
    const now = 100 * DAY;
    const r = buildProviderValue({
      since: 0, until: now, firstRequestTs: now - 3 * DAY, plans,
      accounts: [acc("mm", "minimax", { plan: "minimax-go" })],
      byProvider: [stat("minimax", 1_000_000, 2_000_000, null)],
    });
    expect(r.periodDays).toBeCloseTo(3, 5);
    expect(r.rows[0]).toMatchObject({ plans: ["M Plan Go"], monthlyUsd: 22 });
    expect(r.rows[0]!.periodCostUsd).toBeCloseTo(2.2, 5);
  });
});

describe("ChatGPT 订阅", () => {
  test("按登录时的套餐类型计月费，未设 plan 也能匹配", () => {
    const now = 100 * DAY;
    const cgPlans = [
      { id: "chatgpt-plus", provider: "chatgpt", name: "ChatGPT Plus", monthlyUsd: 20, includedUsd: null, baseRatio: null, timeRule: "none", source: "" },
      { id: "chatgpt-pro", provider: "chatgpt", name: "ChatGPT Pro", monthlyUsd: 200, includedUsd: null, baseRatio: null, timeRule: "none", source: "" },
    ];
    const r = buildProviderValue({
      since: now - 30 * DAY, until: now, firstRequestTs: 0, plans: cgPlans,
      accounts: [acc("cg", "chatgpt", { oauth: { planType: "pro" } as Account["oauth"] })],
      byProvider: [stat("chatgpt", 1_000_000, 2_000_000, null)],
    });
    expect(r.rows[0]).toMatchObject({ provider: "chatgpt", billing: "subscription", monthlyUsd: 200, plans: ["ChatGPT Pro"], unpricedAccounts: [] });
    expect(r.rows[0]!.periodCostUsd).toBeCloseTo(200, 5);
    // 没有官方按量单价：价值未知，不当 0
    expect(r.rows[0]!.apiValueUsd).toBeNull();
  });
});
