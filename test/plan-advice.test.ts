import { describe, expect, test } from "bun:test";
import { aggregateDaily, buildPlanAdvice, buildQuotaAlerts } from "../src/plan_advice";
import type { AccountQuota } from "../src/subscription_quota";
import type { PlanMeterReport, ProviderMeter } from "../src/plan_meter";

const prov = (p: Partial<ProviderMeter> & { provider: string }): ProviderMeter => ({
  accounts: 1, monthlyUsd: 10, measuredMonthlyUsd: 100, basis: "month", promisedMonthlyUsd: 100, valuePerDollar: 10, partial: false, atLeast: false, ...p,
});
const report = (providers: ProviderMeter[], recentMonthlyUsd: number): PlanMeterReport => ({
  rows: [], providers, recentDailyUsd: recentMonthlyUsd / 30, recentMonthlyUsd,
  measuredSupplyUsd: providers.reduce((s, p) => s + (p.measuredMonthlyUsd ?? 0), 0),
  subscriptionMonthlyUsd: providers.reduce((s, p) => s + (p.monthlyUsd ?? 0), 0),
});

describe("充值建议", () => {
  test("有缺口时按性价比最高的订阅补，算出账号数和月费", () => {
    const m = report([prov({ provider: "opencode-go", accounts: 2, monthlyUsd: 20, measuredMonthlyUsd: 600, valuePerDollar: 30 }), prov({ provider: "zai", monthlyUsd: 168, measuredMonthlyUsd: 391, promisedMonthlyUsd: 442, valuePerDollar: 2.3 })], 2000);
    const a = buildPlanAdvice(m, { "opencode-go": 1, zai: 1 });
    expect(a[0]!.level).toBe("action");
    expect(a[0]!.zh).toContain("再开 4 个 opencode-go"); // 缺口 1009 ÷ 每个 300
    expect(a[0]!.zh).toContain("$40/月");
  });

  test("不如自费、远低于承诺、付费未用、未设套餐都会提示", () => {
    const m = report([
      prov({ provider: "a", valuePerDollar: 0.5, measuredMonthlyUsd: 5, promisedMonthlyUsd: 100 }),
      prov({ provider: "b" }),
      prov({ provider: "c", monthlyUsd: null, valuePerDollar: null }),
    ], 10);
    const text = buildPlanAdvice(m, { a: 1 }).map((x) => x.zh).join("\n");
    expect(text).toContain("a 每 $1 月费只换到 $0.50");
    expect(text).toContain("a 实测只有官方承诺的 5%");
    expect(text).toContain("b 最近 7 天没有用量");
    expect(text).toContain("c 的账号没有设置套餐");
    expect(text).toContain("暂不需要加订阅");
  });

  test("每日按供应商汇总用量与价值", () => {
    const rows = aggregateDaily([
      { day: "2026-11-08", provider: "zai", model: "glm", requests: 2, inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { day: "2026-11-08", provider: "zai", model: "x", requests: 1, inputTokens: 1e6, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ], (m, _p, t) => (m === "glm" ? (t.inputTokens + t.outputTokens) / 1e6 : null));
    expect(rows).toEqual([{ day: "2026-11-08", provider: "zai", requests: 3, totalTokens: 3e6, outputTokens: 1e6, valueUsd: null }]);
  });

  test("每日价值区分未知单价、免费和跨日混合", async () => {
    const { tokenStatsPage } = await import("../src/token_stats");
    const input = [
      { day: "2026-11-08", provider: "chatgpt", model: "unpriced", requests: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { day: "2026-11-08", provider: "free", model: "free", requests: 1, inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { day: "2026-11-09", provider: "chatgpt", model: "priced", requests: 1, inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    const rows = aggregateDaily(input, (m) => m === "unpriced" ? null : m === "free" ? 0 : 2);
    expect(rows.map((r) => r.valueUsd)).toEqual([null, 0, 2]);
    const html = tokenStatsPage();
    const script = html.slice(html.indexOf("function renderDaily(rows){"), html.indexOf("\nfunction load(){"));
    const els: Record<string, any> = {};
    const document = { getElementById: (id: string) => els[id] ??= {} };
    const render = new Function("document", "osT", "providerLabel", "providerColor", "fmtTok", "esc", script + ";return renderDaily;")(document, (zh: string) => zh, (p: string) => p, () => "#000", String, String);
    render(rows);
    expect(els.dailyLegend.innerHTML).toContain("chatgpt —");
    expect(els.dailyLegend.innerHTML).toContain("free $0");
    expect(els.dailyLegend.innerHTML).not.toContain("chatgpt $2");
  });

  test("额度预警：已用尽给出恢复时间；24 小时内会用尽提前提醒；充足时不提示", () => {
    const now = Date.parse("2026-11-10T00:00:00Z");
    const q = (p: Partial<AccountQuota>): AccountQuota => ({
      accountId: "od", label: "od", planId: "p", planName: "Plus", monthlyUsd: 20, anchorKnown: true,
      windowStart: now - 86400_000, windowEnd: now + 3 * 86400_000, billingEnd: now + 20 * 86400_000,
      windowUsd: 74, walletAtWindowStart: 20, walletUsd: 20, window: {} as AccountQuota["window"],
      official: { windowUsed: 10, walletUsed: 0, windowLeft: 64, walletLeft: 20, exhausted: false },
      promisedListUsd: 168, exhaustedAt: null, listUsdAtExhaust: null, measuredCreditsPerUsd: null, officialCreditsPerUsd: null,
      burnListUsdPerHour: 1, hoursLeft: 100, note: null, ...p,
    });
    const a = buildQuotaAlerts([q({ exhaustedAt: now - 3600_000 }), q({ label: "soon", hoursLeft: 5 }), q({ label: "fine" })], now);
    expect(a.length).toBe(2);
    expect(a[0]!.zh).toContain("已用尽");
    expect(a[0]!.zh).toContain("恢复");
    expect(a[1]!.zh).toContain("约 5 小时后用尽");
  });
});
