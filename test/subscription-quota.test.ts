import { describe, expect, test } from "bun:test";
import { buildAccountQuota, billingPeriod, quotaCost, windowsInPeriod, type ModelTokens, type QuotaUsageSource } from "../src/subscription_quota";
import type { PlanQuota, PlanTimeRule } from "../src/time_pricing";
import type { Account } from "../src/types";

const quota: PlanQuota = {
  windowDays: 7,
  windowUsd: 74,
  monthlyWindowCapUsd: 290,
  walletUsd: 20,
  deductRates: { "deepseek-v4.1-flash": 0.5 },
  defaultDeductRate: 1,
  prices: { "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 0.006 } },
};
const plan = { id: "opendesign-plus", provider: "opendesign", name: "OpenDesign Go Plus", monthlyUsd: 20, includedUsd: 97, baseRatio: 0.2, timeRule: "none", source: "", quota } as PlanTimeRule & { quota: PlanQuota };
const anchor = Date.parse("2026-11-08T13:33:46Z");
const account: Account = { id: "od", label: "od", integration: "opendesign", key: "x", enabled: true, addedAt: anchor, plan: "opendesign-plus", periodStart: anchor };

// 2026-11-08 实测：18,080 次请求，耗尽于 18:01:33Z
const real: ModelTokens = { model: "deepseek-v4.1-flash", requests: 18080, inputTokens: 40.53e6, outputTokens: 12.81e6, cacheReadTokens: 5180.79e6, cacheWriteTokens: 0 };
const exhaustedAt = Date.parse("2026-11-08T18:01:33Z");

describe("订阅额度对账", () => {
  test("按 OpenDesign 单价与 0.5× 折算", () => {
    const c = quotaCost(quota, [real]);
    expect(c.listUsd).toBeCloseTo(58.61, 1);
    expect(c.credits).toBeCloseTo(29.3, 1);
  });

  test("窗口与计费月从订阅时间起算", () => {
    const now = Date.parse("2026-11-20T00:00:00Z");
    expect(billingPeriod(anchor, now).end).toBe(Date.parse("2026-12-08T13:33:46Z"));
    const ws = windowsInPeriod(anchor, now, 7);
    expect(ws.length).toBe(2);
    expect(ws[1]!.start).toBe(Date.parse("2026-11-15T13:33:46Z"));
  });

  test("上游已报额度用尽：算出只用到官方承诺的比例和实测扣费倍率", () => {
    const src: QuotaUsageSource = {
      tokens: (_id, _since, until) => (until > anchor + 3600_000 ? [real] : []),
      firstExhausted: () => exhaustedAt,
    };
    const q = buildAccountQuota(account, plan, Date.parse("2026-11-09T04:00:00Z"), src);
    expect(q.windowUsd).toBe(74);
    expect(q.official.windowUsed).toBeCloseTo(29.3, 1);
    expect(q.official.exhausted).toBe(true);
    expect(q.promisedListUsd).toBeCloseTo(168, 0);
    expect(q.listUsdAtExhaust).toBeCloseTo(58.61, 1);
    expect(q.measuredCreditsPerUsd!).toBeCloseTo(1.6, 1);
    expect(q.windowEnd).toBe(Date.parse("2026-11-15T13:33:46Z"));
  });

  test("未用尽：按最近 1 小时速度估算剩余时长", () => {
    const half: ModelTokens = { ...real, inputTokens: 0, outputTokens: 0, cacheReadTokens: 1000e6 }; // $6 → 3 额度
    const src: QuotaUsageSource = { tokens: () => [half], firstExhausted: () => null };
    const q = buildAccountQuota(account, plan, Date.parse("2026-11-09T04:00:00Z"), src);
    expect(q.official.windowLeft).toBeCloseTo(71, 5);
    // 剩余用量 = 71/0.5 + 20 = 162；每小时 $6 → 27 小时
    expect(q.hoursLeft!).toBeCloseTo(27, 5);
  });
});
