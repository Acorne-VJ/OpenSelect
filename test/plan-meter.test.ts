import { describe, expect, test } from "bun:test";
import { buildPlanMeters, type PlanMeterSource } from "../src/plan_meter";
import type { PlanTimeRule } from "../src/time_pricing";
import type { Account, AccountUsage } from "../src/types";

const now = Date.parse("2026-11-09T06:00:00Z");
const plans: PlanTimeRule[] = [
  { id: "zai-max", provider: "zai", name: "Z.ai Max", monthlyUsd: 168, includedUsd: 441.7, baseRatio: 0.38, timeRule: "zai", source: "" },
  { id: "opencode-go", provider: "opencode", name: "OpenCode Go", monthlyUsd: 10, includedUsd: 100, baseRatio: 0.1, timeRule: "opencode", source: "" },
];
const acct = (id: string, integration: Account["integration"], plan?: string): Account => ({ id, label: id, integration, key: "k", enabled: true, addedAt: 0, plan });
const win = (percent: number, resetsAt: string | null) => ({ status: "active", percent, resetsAt });
const tok = (usd: number) => [{ model: "m", requests: 10, inputTokens: usd * 1e6, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }];

function source(usage: Record<string, AccountUsage>, usd: Record<string, number>, firstTokenTs = 0): PlanMeterSource {
  return {
    latest: (id) => usage[id] ?? null,
    tokens: (id) => tok(usd[id] ?? 0),
    price: (_m, _p, t) => t.inputTokens / 1e6, // $1 / 百万
    firstTokenTs,
    recentUsd: 70,
  };
}

describe("各订阅实测额度", () => {
  test("周窗口按已用百分比反推，并外推到每月", () => {
    const u: AccountUsage = { accountId: "z", ts: now, rolling: win(0, null), weekly: win(0.5, "2026-11-11T09:53:00Z"), monthly: win(0, null) };
    const r = buildPlanMeters([acct("z", "zai", "zai-max")], plans, now, source({ z: u }, { z: 100 }));
    const week = r.rows.find((x) => x.window === "week")!;
    expect(week.impliedFullUsd).toBeCloseTo(200, 5);
    expect(week.atLeast).toBe(false);
    const p = r.providers[0]!;
    expect(p.measuredMonthlyUsd).toBeCloseTo(200 * 30 / 7, 5);
    expect(p.valuePerDollar).toBeCloseTo((200 * 30 / 7) / 168, 5);
    expect(r.recentDailyUsd).toBe(10);
  });

  test("百分比已封顶只当下限，不按百分比放大", () => {
    const u: AccountUsage = { accountId: "o", ts: now, rolling: win(0, null), weekly: win(0, "2026-11-16T00:00:00Z"), monthly: win(0.99, "2026-11-30T04:25:00Z") };
    const r = buildPlanMeters([acct("o", "opencode-go")], plans, now, source({ o: u }, { o: 780 }));
    const month = r.rows.find((x) => x.window === "month")!;
    expect(month.impliedFullUsd).toBe(780);
    expect(month.atLeast).toBe(true);
    expect(r.providers[0]!.atLeast).toBe(true);
    expect(r.providers[0]!.promisedMonthlyUsd).toBe(100);
  });

  test("窗口早于本地记录起点时标为记录不全", () => {
    const u: AccountUsage = { accountId: "z", ts: now, rolling: win(0, null), weekly: win(0.5, "2026-11-11T09:53:00Z"), monthly: win(0, null) };
    const r = buildPlanMeters([acct("z", "zai", "zai-max")], plans, now, source({ z: u }, { z: 100 }, now - 3600_000));
    expect(r.rows[0]!.partial).toBe(true);
    expect(r.rows[0]!.atLeast).toBe(true);
  });
});

describe("ChatGPT 官方百分比", () => {
  test("5 小时与每周窗口进入额度表，套餐按 oauth 套餐类型识别", () => {
    const cgPlans: PlanTimeRule[] = [{ id: "chatgpt-pro", provider: "chatgpt", name: "ChatGPT Pro", monthlyUsd: 200, includedUsd: null, baseRatio: null, timeRule: "none", source: "" }];
    const a: Account = { ...acct("cg", "chatgpt"), oauth: { planType: "pro" } as Account["oauth"] };
    const u: AccountUsage = { accountId: "cg", ts: now, rolling: win(0.2, "2026-11-09T08:00:00Z"), weekly: win(0.5, "2026-11-11T09:53:00Z"), monthly: win(0, null) };
    const r = buildPlanMeters([a], cgPlans, now, source({ cg: u }, { cg: 100 }));
    expect(r.rows.map((x) => x.window).sort()).toEqual(["5h", "week"]);
    expect(r.rows[0]!.planName).toBe("ChatGPT Pro");
    expect(r.providers.find((p) => p.provider === "chatgpt")!.monthlyUsd).toBe(200);
  });
});
