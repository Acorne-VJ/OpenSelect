import type { Account, AccountUsage } from "./types";
import type { PlanTimeRule } from "./time_pricing";
import type { ModelTokens } from "./subscription_quota";
import { EXTRA_PLAN_MONTHLY, PLAN_PROVIDER, requestProvider } from "./provider_value";
import { planMatches } from "./routes";

/**
 * 用供应商官方返回的「已用百分比」反推套餐实际额度：
 * 窗口内经 OpenSelect 的用量（按官方按量单价）÷ 已用百分比 ≈ 整个窗口能用多少。
 */

export type MeterWindow = "5h" | "week" | "month";

export interface PlanMeterRow {
  accountId: string;
  label: string;
  provider: string;
  planName: string | null;
  monthlyUsd: number | null;
  window: MeterWindow;
  percent: number;
  start: number;
  resetsAt: number;
  usedUsd: number;
  usedTokens: number;
  requests: number;
  /** 用量 ÷ 已用百分比；百分比太小（<5%）时不估；已封顶（≥95%）时取已用量 */
  impliedFullUsd: number | null;
  /** 估值只是下限：百分比已封顶，或窗口早于本地记录起点 */
  atLeast: boolean;
  /** 窗口起点早于本地 Token 记录起点，用量偏少 */
  partial: boolean;
}

export interface ProviderMeter {
  provider: string;
  accounts: number;
  monthlyUsd: number | null;
  /** 实测每月能用（按官方按量单价），多账号合计 */
  measuredMonthlyUsd: number | null;
  /** 依据：month / week×30/7 / 5h 不外推 */
  basis: MeterWindow | null;
  /** 官方/目录承诺的每月额度（time-pricing includedUsd 合计） */
  promisedMonthlyUsd: number | null;
  /** 每 $1 月费实测换到多少按量价值；>1 表示比自己按量付费划算 */
  valuePerDollar: number | null;
  partial: boolean;
  /** 实测值只是下限 */
  atLeast: boolean;
}

export interface PlanMeterReport {
  rows: PlanMeterRow[];
  providers: ProviderMeter[];
  /** 最近 7 天日均按量价值与折合每月 */
  recentDailyUsd: number;
  recentMonthlyUsd: number;
  /** 当前订阅实测每月可提供的按量价值合计 */
  measuredSupplyUsd: number | null;
  subscriptionMonthlyUsd: number;
}

const HOUR = 3600_000;
const WINDOW_MS: Record<MeterWindow, number> = { "5h": 5 * HOUR, week: 7 * 24 * HOUR, month: 0 };
const MIN_PERCENT = 0.05;
/** 百分比到这里基本封顶（OpenCode 月度停在 99% 仍正常出 Token），只能当下限 */
const SATURATED = 0.95;

function windowStart(w: MeterWindow, reset: number): number {
  if (w !== "month") return reset - WINDOW_MS[w];
  const d = new Date(reset);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.getTime();
}

export interface PlanMeterSource {
  latest(accountId: string): AccountUsage | null;
  tokens(accountId: string, since: number, until: number): ModelTokens[];
  /** 按官方按量单价估算费用；没有单价返回 null */
  price(model: string, provider: string, t: ModelTokens): number | null;
  /** 本地开始记录 Token 的时间 */
  firstTokenTs: number | null;
  /** 最近 7 天所有请求的按量价值 */
  recentUsd: number;
}

export function buildPlanMeters(accounts: Account[], plans: PlanTimeRule[], now: number, src: PlanMeterSource): PlanMeterReport {
  const rows: PlanMeterRow[] = [];
  const planOf = new Map<string, { name: string; monthlyUsd: number | null; includedUsd: number | null }>();
  for (const a of accounts) {
    if (!a.enabled) continue;
    const provider = requestProvider(a.integration);
    const planProvider = PLAN_PROVIDER[a.integration];
    if (!planProvider || a.integration === "opendesign") continue; // OpenDesign 没有官方百分比，走额度对账
    const extra = a.plan ? EXTRA_PLAN_MONTHLY[a.plan] : undefined;
    const p = extra ? null : plans.find((x) => x.provider === planProvider && planMatches(a, x));
    const plan = extra ? { name: extra.name, monthlyUsd: extra.monthlyUsd, includedUsd: null } : p ? { name: p.name, monthlyUsd: p.monthlyUsd, includedUsd: p.includedUsd } : null;
    if (plan) planOf.set(a.id, plan);
    const u = src.latest(a.id);
    if (!u) continue;
    const wins: Array<[MeterWindow, AccountUsage["rolling"]]> = [["5h", u.rolling], ["week", u.weekly], ["month", u.monthly]];
    for (const [w, win] of wins) {
      const reset = win?.resetsAt ? Date.parse(win.resetsAt) : NaN;
      if (!Number.isFinite(reset) || reset <= now - HOUR) continue;
      const start = windowStart(w, reset);
      let usedUsd = 0, usedTokens = 0, requests = 0;
      for (const t of src.tokens(a.id, start, now + 1)) {
        usedUsd += src.price(t.model, provider, t) ?? 0;
        usedTokens += t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
        requests += t.requests;
      }
      const percent = win.percent;
      rows.push({
        accountId: a.id,
        label: a.label || a.id,
        provider,
        planName: plan?.name ?? null,
        monthlyUsd: plan?.monthlyUsd ?? null,
        window: w,
        percent,
        start,
        resetsAt: reset,
        usedUsd,
        usedTokens,
        requests,
        impliedFullUsd: percent >= MIN_PERCENT && usedUsd > 0 ? (percent >= SATURATED ? usedUsd : usedUsd / percent) : null,
        atLeast: percent >= SATURATED || src.firstTokenTs == null || start < src.firstTokenTs,
        partial: src.firstTokenTs == null || start < src.firstTokenTs,
      });
    }
  }

  const byProvider = new Map<string, PlanMeterRow[]>();
  for (const r of rows) byProvider.set(r.provider, [...(byProvider.get(r.provider) ?? []), r]);
  const providers: ProviderMeter[] = [];
  const enabledByProvider = new Map<string, Account[]>();
  for (const a of accounts) {
    if (!a.enabled || !PLAN_PROVIDER[a.integration] || a.integration === "opendesign") continue;
    const p = requestProvider(a.integration);
    enabledByProvider.set(p, [...(enabledByProvider.get(p) ?? []), a]);
  }
  for (const [provider, accs] of enabledByProvider) {
    const list = byProvider.get(provider) ?? [];
    let monthly: number | null = null, promised: number | null = null;
    for (const a of accs) {
      const pl = planOf.get(a.id);
      if (pl?.monthlyUsd != null) monthly = (monthly ?? 0) + pl.monthlyUsd;
      if (pl?.includedUsd != null) promised = (promised ?? 0) + pl.includedUsd;
    }
    // 每个账号取最可靠的窗口：月 > 周（×30/7）；只有 5h 时不外推。
    let measured: number | null = null, basis: MeterWindow | null = null, partial = false, atLeast = false;
    for (const a of accs) {
      const mine = list.filter((r) => r.accountId === a.id && r.impliedFullUsd != null);
      const pick = mine.find((r) => r.window === "month" && !r.atLeast) ?? mine.find((r) => r.window === "week" && !r.atLeast) ?? mine.find((r) => r.window === "month") ?? mine.find((r) => r.window === "week");
      if (!pick) continue;
      const perMonth = pick.window === "month" ? pick.impliedFullUsd! : pick.impliedFullUsd! * (30 / 7);
      measured = (measured ?? 0) + perMonth;
      if (basis == null || pick.window === "month") basis = pick.window;
      partial ||= pick.partial;
      atLeast ||= pick.atLeast;
    }
    providers.push({
      provider,
      accounts: accs.length,
      monthlyUsd: monthly,
      measuredMonthlyUsd: measured,
      basis,
      promisedMonthlyUsd: promised,
      valuePerDollar: measured != null && monthly ? measured / monthly : null,
      partial,
      atLeast,
    });
  }
  // OpenDesign 等窗口额度制：没有官方百分比，用额度对账校准过的 includedUsd（实测）与官方规则折算的承诺值。
  const quotaAgg = new Map<string, ProviderMeter>();
  for (const a of accounts) {
    if (!a.enabled) continue;
    const p = plans.find((x) => x.quota && x.provider === a.integration && planMatches(a, x));
    if (!p?.quota || p.includedUsd == null || p.monthlyUsd == null) continue;
    const q = p.quota;
    const cap = q.monthlyWindowCapUsd ?? q.windowUsd * 4;
    const k = q.measuredCreditsPerUsd ? (p.includedUsd * q.measuredCreditsPerUsd) / (cap + q.walletUsd) : 1;
    const rate = Math.min(q.defaultDeductRate, ...Object.values(q.deductRates).filter((r) => r >= 0.5));
    const promised = (cap / rate + q.walletUsd) * k;
    const cur = quotaAgg.get(a.integration) ?? { provider: a.integration, accounts: 0, monthlyUsd: 0, measuredMonthlyUsd: 0, basis: "week" as MeterWindow, promisedMonthlyUsd: 0, valuePerDollar: null, partial: false, atLeast: false };
    cur.accounts++;
    cur.monthlyUsd! += p.monthlyUsd;
    cur.measuredMonthlyUsd! += p.includedUsd;
    cur.promisedMonthlyUsd! += promised;
    cur.valuePerDollar = cur.measuredMonthlyUsd! / cur.monthlyUsd!;
    quotaAgg.set(a.integration, cur);
  }
  providers.push(...quotaAgg.values());
  providers.sort((a, b) => (b.valuePerDollar ?? -1) - (a.valuePerDollar ?? -1));
  let supply: number | null = null, subMonthly = 0;
  for (const p of providers) {
    if (p.measuredMonthlyUsd != null) supply = (supply ?? 0) + p.measuredMonthlyUsd;
    subMonthly += p.monthlyUsd ?? 0;
  }
  const recentDailyUsd = src.recentUsd / 7;
  return { rows, providers, recentDailyUsd, recentMonthlyUsd: recentDailyUsd * 30, measuredSupplyUsd: supply, subscriptionMonthlyUsd: subMonthly };
}
