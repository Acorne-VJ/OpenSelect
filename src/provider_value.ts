import type { ProviderTokenStat } from "./db";
import { planMatches } from "./routes";
import type { PlanTimeRule } from "./time_pricing";
import type { Account } from "./types";

/** 套餐表没有统一美元额度、但月费已公开的档位（来源见 pricing.ts）。 */
export const EXTRA_PLAN_MONTHLY: Record<string, { name: string; monthlyUsd: number }> = {
  "minimax-go": { name: "M Plan Go", monthlyUsd: 22 },
  "minimax-explore": { name: "M Plan Explore", monthlyUsd: 55 },
  "minimax-build": { name: "M Plan Build", monthlyUsd: 132 },
  "google-ultra-40": { name: "Google Ultra 赠金 ($40护栏)", monthlyUsd: 0 },
  "google-ultra-80": { name: "Google Ultra 赠金 ($80护栏)", monthlyUsd: 0 },
  "google-ultra-100": { name: "Google Ultra 赠金 ($100护栏)", monthlyUsd: 0 },
  "google-pro-10": { name: "Google Pro 赠金 ($10护栏)", monthlyUsd: 0 },
};

/** 订阅制供应商：请求记录里的 provider → time-pricing 的 plan.provider。 */
export const PLAN_PROVIDER: Record<string, string> = {
  "opencode-go": "opencode",
  zai: "zai",
  minimax: "minimax",
  commandcode: "commandcode",
  ollama: "ollama",
  opendesign: "opendesign",
  chatgpt: "chatgpt",
};
/** 按量计费：实际花费就是按官方单价算出的费用。 */
const PAYG = new Set(["deepseek"]);
const FREE = new Set(["zen"]);
const POOL_INTEGRATIONS = new Set([...Object.keys(PLAN_PROVIDER), "deepseek-api"]);

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30;

export interface ProviderValueRow {
  provider: string;
  billing: "subscription" | "payg" | "free";
  /** 已启用的账号数 / 套餐明细，如 "OpenCode Go ×6" */
  accounts: number;
  plans: string[];
  /** 未识别出套餐月费的已启用账号 */
  unpricedAccounts: string[];
  monthlyUsd: number | null;
  /** 所选时间段内分摊的花费（订阅按天折算；按量取单价费用） */
  periodCostUsd: number | null;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  outputTokensPerSecond: number | null;
  /** 同样用量按官方按量单价算的价值（目录有单价时） */
  apiValueUsd: number | null;
  costPerMTotal: number | null;
  costPerMOutput: number | null;
  /** 按量价值 ÷ 实际花费，>1 表示订阅比按量划算 */
  valueMultiple: number | null;
}

export interface ProviderValueReport {
  periodDays: number;
  rows: ProviderValueRow[];
  bestByTotal: string | null;
  bestByOutput: string | null;
}

export function requestProvider(integration: string): string {
  return integration === "deepseek-api" ? "deepseek" : integration;
}

export function accountPlan(
  account: Account,
  plans: PlanTimeRule[],
  planProvider: string,
): { name: string; monthlyUsd: number } | null {
  if (account.plan && EXTRA_PLAN_MONTHLY[account.plan]) return EXTRA_PLAN_MONTHLY[account.plan]!;
  const plan = plans.find((p) => p.provider === planProvider && p.monthlyUsd != null && planMatches(account, p));
  return plan ? { name: plan.name, monthlyUsd: plan.monthlyUsd! } : null;
}

/**
 * 计算单个订阅账号在 [windowStart, windowEnd] 内的真实在役天数：
 * - 若账号带有真实 addedAt (>0) 或更早的 periodStart (>0)，仅从入驻时刻起分摊沉没月费，
 *   避免把 7 天前刚添加的 $200/月套餐按全库最早记录（如 27 天）虚增近 4 倍花费；
 * - 若 addedAt=0 且未设 periodStart（单测合成账号），平滑沿用完整 [windowStart, windowEnd]。
 */
export function accountActiveDays(
  account: Pick<Account, "addedAt" | "periodStart">,
  windowStart: number,
  windowEnd: number,
): number {
  const hasAdded = typeof account.addedAt === "number" && account.addedAt > 0;
  const hasPeriod = typeof account.periodStart === "number" && account.periodStart > 0;
  const birthTs =
    hasAdded && hasPeriod
      ? Math.min(account.addedAt, account.periodStart!)
      : hasAdded
        ? account.addedAt
        : hasPeriod
          ? account.periodStart!
          : windowStart;
  const effStart = Math.max(windowStart, birthTs);
  if (windowEnd <= effStart) return 0;
  return Math.max(1 / 24, (windowEnd - effStart) / DAY_MS);
}

/**
 * 每家供应商在所选时间段的实际花费与产出。
 * 订阅费按已启用账号的套餐月费 ÷ 30 × 天数分摊（不管用没用都在付）。
 */
export function buildProviderValue(input: {
  since: number;
  until: number;
  firstRequestTs: number | null;
  accounts: Account[];
  plans: PlanTimeRule[];
  byProvider: Array<ProviderTokenStat & { costUsd: number | null }>;
  /** 窗口额度制订阅：本时段烧掉的额度折合的月费（覆盖按天平摊） */
  quotaCostByProvider?: Record<string, number>;
}): ProviderValueReport {
  const start = Math.max(input.since, input.firstRequestTs ?? input.since);
  const periodDays = Math.max(1 / 24, (input.until - start) / DAY_MS);
  const stats = new Map(input.byProvider.map((p) => [p.provider, p]));
  const providers = new Set<string>();
  for (const p of input.byProvider)
    if (p.provider && p.provider !== "unknown" && p.requests > 0) providers.add(p.provider);
  for (const a of input.accounts)
    if (a.enabled && POOL_INTEGRATIONS.has(a.integration)) providers.add(requestProvider(a.integration));

  const rows: ProviderValueRow[] = [];
  for (const provider of providers) {
    const s = stats.get(provider);
    const enabled = input.accounts.filter((a) => a.enabled && requestProvider(a.integration) === provider);
    const planProvider = PLAN_PROVIDER[provider];
    const billing: ProviderValueRow["billing"] = FREE.has(provider)
      ? "free"
      : PAYG.has(provider) || !planProvider
        ? "payg"
        : "subscription";
    const planCount = new Map<string, number>();
    const unpriced: string[] = [];
    let monthly: number | null = null;
    let proratedSubCost = 0;
    if (billing === "subscription") {
      for (const a of enabled) {
        const plan = accountPlan(a, input.plans, planProvider!);
        if (!plan) {
          unpriced.push(a.label || a.id);
          continue;
        }
        monthly = (monthly ?? 0) + plan.monthlyUsd;
        proratedSubCost += (plan.monthlyUsd / MONTH_DAYS) * accountActiveDays(a, start, input.until);
        planCount.set(plan.name, (planCount.get(plan.name) ?? 0) + 1);
      }
    }
    const apiValue = s?.costUsd ?? null;
    let periodCost: number | null;
    if (billing === "free") periodCost = 0;
    else if (billing === "payg") periodCost = apiValue;
    else if (input.quotaCostByProvider?.[provider] != null) periodCost = input.quotaCostByProvider[provider]!;
    else periodCost = monthly == null || unpriced.length ? null : proratedSubCost;
    const total = s?.totalTokens ?? 0;
    const output = s?.outputTokens ?? 0;
    rows.push({
      provider,
      billing,
      accounts: enabled.length,
      plans: [...planCount].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)),
      unpricedAccounts: unpriced,
      monthlyUsd: monthly,
      periodCostUsd: periodCost,
      requests: s?.requests ?? 0,
      errors: s?.errors ?? 0,
      inputTokens: s?.inputTokens ?? 0,
      outputTokens: output,
      cacheReadTokens: s?.cacheReadTokens ?? 0,
      totalTokens: total,
      outputTokensPerSecond: s?.outputTokensPerSecond ?? null,
      apiValueUsd: apiValue,
      costPerMTotal: periodCost != null && total > 0 ? periodCost / (total / 1e6) : null,
      costPerMOutput: periodCost != null && output > 0 ? periodCost / (output / 1e6) : null,
      valueMultiple: periodCost != null && periodCost > 0 && apiValue != null ? apiValue / periodCost : null,
    });
  }
  const rank = (v: number | null) => (v == null ? Number.POSITIVE_INFINITY : v);
  rows.sort((a, b) => rank(a.costPerMOutput) - rank(b.costPerMOutput) || b.totalTokens - a.totalTokens);
  const best = (key: "costPerMTotal" | "costPerMOutput") => {
    const priced = rows.filter((r) => r.billing !== "free" && r[key] != null && r[key]! > 0);
    priced.sort((a, b) => a[key]! - b[key]!);
    return priced[0]?.provider ?? null;
  };
  return { periodDays, rows, bestByTotal: best("costPerMTotal"), bestByOutput: best("costPerMOutput") };
}
