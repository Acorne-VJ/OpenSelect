import type { Account } from "./types";
import type { PlanQuota, PlanTimeRule } from "./time_pricing";
import { planMatches } from "./routes";
import { getDb } from "./db";

/** 某段时间内按模型汇总的 Token。 */
export interface ModelTokens {
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface QuotaCost {
  /** 按供应商单价算的用量金额 */
  listUsd: number;
  /** 按官方扣除倍率折算的窗口额度 */
  credits: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  /** 没有单价的模型（无法折算） */
  unpricedModels: string[];
}

export interface AccountQuota {
  accountId: string;
  label: string;
  planId: string;
  planName: string;
  monthlyUsd: number | null;
  /** 订阅开始时间是否来自账号设置（否则用账号添加时间推算） */
  anchorKnown: boolean;
  windowStart: number;
  windowEnd: number;
  billingEnd: number;
  /** 本窗口额度上限（已扣除本计费月此前窗口占用的月度上限） */
  windowUsd: number;
  /** 本窗口开始时剩余的套餐额度 */
  walletAtWindowStart: number;
  walletUsd: number;
  window: QuotaCost;
  /** 官方规则下：窗口额度已用 / 套餐额度已用 / 剩余 */
  official: { windowUsed: number; walletUsed: number; windowLeft: number; walletLeft: number; exhausted: boolean };
  /** 官方规则下本窗口最多能用多少（供应商单价） */
  promisedListUsd: number;
  /** 上游实际返回「额度用尽」的时间与此前用量 */
  exhaustedAt: number | null;
  listUsdAtExhaust: number | null;
  /** 实测每 $1 用量扣多少额度；官方规则下的平均倍率 */
  measuredCreditsPerUsd: number | null;
  officialCreditsPerUsd: number | null;
  /** 最近 1 小时的用量速度（供应商单价 $/小时） */
  burnListUsdPerHour: number;
  /** 按最近 1 小时速度、官方规则还能用多少小时 */
  hoursLeft: number | null;
  note: string | null;
}

const DAY_MS = 86_400_000;

export function quotaCost(q: PlanQuota, rows: ModelTokens[]): QuotaCost {
  const out: QuotaCost = { listUsd: 0, credits: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0, unpricedModels: [] };
  for (const r of rows) {
    out.requests += r.requests;
    out.inputTokens += r.inputTokens;
    out.outputTokens += r.outputTokens;
    out.cacheReadTokens += r.cacheReadTokens;
    out.totalTokens += r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
    const p = q.prices[r.model];
    if (!p) { if (r.requests) out.unpricedModels.push(r.model); continue; }
    const usd = (r.inputTokens * p.input + r.outputTokens * p.output + r.cacheReadTokens * (p.cacheRead ?? p.input) + r.cacheWriteTokens * (p.cacheWrite ?? p.input)) / 1e6;
    out.listUsd += usd;
    out.credits += usd * (q.deductRates[r.model] ?? q.defaultDeductRate);
  }
  return out;
}

function addMonths(ts: number, n: number): number {
  const d = new Date(ts);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.getTime();
}

/** 订阅开始时间之后，包含 now 的计费月起止。 */
export function billingPeriod(anchor: number, now: number): { start: number; end: number } {
  let start = anchor;
  for (let i = 0; i < 600 && addMonths(anchor, i + 1) <= now; i++) start = addMonths(anchor, i + 1);
  return { start, end: addMonths(start, 1) };
}

/** 计费月内各个窗口 [start, end)，最后一个包含 now。 */
export function windowsInPeriod(periodStart: number, now: number, windowDays: number): Array<{ start: number; end: number }> {
  const w = windowDays * DAY_MS;
  const out: Array<{ start: number; end: number }> = [];
  for (let s = periodStart; s <= now; s += w) out.push({ start: s, end: s + w });
  return out;
}

export interface QuotaUsageSource {
  tokens(accountId: string, since: number, until: number): ModelTokens[];
  firstExhausted(accountId: string, since: number, until: number): number | null;
}

export function buildAccountQuota(account: Account, plan: PlanTimeRule & { quota: PlanQuota }, now: number, src: QuotaUsageSource): AccountQuota {
  const q = plan.quota;
  const anchor = account.periodStart ?? account.addedAt;
  const period = billingPeriod(anchor, now);
  const windows = windowsInPeriod(period.start, now, q.windowDays);
  const current = windows[windows.length - 1]!;
  // 此前窗口：窗口额度先扣，超出部分按 1× 扣套餐额度。
  let wallet = q.walletUsd;
  let monthlyLeft = q.monthlyWindowCapUsd ?? Number.POSITIVE_INFINITY;
  for (const w of windows.slice(0, -1)) {
    const c = quotaCost(q, src.tokens(account.id, w.start, w.end));
    const cap = Math.min(q.windowUsd, monthlyLeft);
    const used = Math.min(cap, c.credits);
    monthlyLeft -= used;
    if (c.credits > cap && c.credits > 0) wallet = Math.max(0, wallet - ((c.credits - cap) / c.credits) * c.listUsd);
  }
  const windowUsd = Math.max(0, Math.min(q.windowUsd, monthlyLeft));
  const win = quotaCost(q, src.tokens(account.id, current.start, now + 1));
  const avgRate = win.listUsd > 0 ? win.credits / win.listUsd : (q.deductRates[Object.keys(q.prices)[0] ?? ""] ?? q.defaultDeductRate);
  const windowUsed = Math.min(windowUsd, win.credits);
  const walletUsed = win.credits > windowUsd && avgRate > 0 ? Math.min(wallet, (win.credits - windowUsd) / avgRate) : 0;
  const windowLeft = windowUsd - windowUsed;
  const walletLeft = wallet - walletUsed;
  const promisedListUsd = (avgRate > 0 ? windowUsd / avgRate : 0) + wallet;

  const exhaustedAt = src.firstExhausted(account.id, current.start, now + 1);
  let listUsdAtExhaust: number | null = null;
  let measured: number | null = null;
  if (exhaustedAt != null) {
    listUsdAtExhaust = quotaCost(q, src.tokens(account.id, current.start, exhaustedAt)).listUsd;
    if (listUsdAtExhaust > 0) measured = (windowUsd + wallet) / listUsdAtExhaust;
  }
  const lastHour = quotaCost(q, src.tokens(account.id, now - 3600_000, now + 1)).listUsd;
  const leftList = (avgRate > 0 ? windowLeft / avgRate : 0) + walletLeft;
  const exhausted = exhaustedAt != null || (windowLeft <= 1e-9 && walletLeft <= 1e-9);
  return {
    accountId: account.id,
    label: account.label || account.id,
    planId: plan.id,
    planName: plan.name,
    monthlyUsd: plan.monthlyUsd,
    anchorKnown: account.periodStart != null,
    windowStart: current.start,
    windowEnd: current.end,
    billingEnd: period.end,
    windowUsd,
    walletAtWindowStart: wallet,
    walletUsd: q.walletUsd,
    window: win,
    official: { windowUsed, walletUsed, windowLeft, walletLeft, exhausted },
    promisedListUsd,
    exhaustedAt,
    listUsdAtExhaust,
    measuredCreditsPerUsd: measured ?? q.measuredCreditsPerUsd ?? null,
    officialCreditsPerUsd: win.listUsd > 0 ? win.credits / win.listUsd : null,
    burnListUsdPerHour: lastHour,
    hoursLeft: exhausted ? 0 : lastHour > 0 ? leftList / lastHour : null,
    note: q.note ?? null,
  };
}

export function quotaPlanFor(account: Account, plans: PlanTimeRule[]): (PlanTimeRule & { quota: PlanQuota }) | null {
  const plan = plans.find((p) => p.quota && p.provider === account.integration && planMatches(account, p));
  return plan ? (plan as PlanTimeRule & { quota: PlanQuota }) : null;
}

export const dbQuotaSource: QuotaUsageSource = {
  tokens(accountId, since, until) {
    return getDb()
      .query(
        `SELECT COALESCE(served_model, model, '') AS model, COUNT(*) AS requests,
          COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
          COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens, COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens
         FROM requests WHERE account_id = ? AND status = 200 AND ts >= ? AND ts < ? GROUP BY 1`,
      )
      .all(accountId, since, until) as ModelTokens[];
  },
  firstExhausted(accountId, since, until) {
    const r = getDb()
      .query("SELECT MIN(started_at) AS t FROM request_attempts WHERE account_id = ? AND header_status = 402 AND started_at >= ? AND started_at < ?")
      .get(accountId, since, until) as { t: number | null } | null;
    return r?.t ?? null;
  },
};

/** 所有已启用、套餐为窗口额度制的账号的额度对账。 */
export function buildSubscriptionQuotas(accounts: Account[], plans: PlanTimeRule[], now = Date.now(), src: QuotaUsageSource = dbQuotaSource): AccountQuota[] {
  const out: AccountQuota[] = [];
  for (const a of accounts) {
    if (!a.enabled) continue;
    const plan = quotaPlanFor(a, plans);
    if (plan) out.push(buildAccountQuota(a, plan, now, src));
  }
  return out;
}
