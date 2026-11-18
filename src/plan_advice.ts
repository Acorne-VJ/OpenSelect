import { getDb } from "./db";
import type { ModelTokens } from "./subscription_quota";
import type { PlanMeterReport } from "./plan_meter";
import type { AccountQuota } from "./subscription_quota";

/** 每天、每家供应商、每个模型的 Token（本地时区按天）。 */
export function dailyProviderModelTokens(since: number, until: number): Array<ModelTokens & { day: string; provider: string }> {
  return getDb()
    .query(
      `SELECT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day,
        COALESCE(NULLIF(provider,''),'unknown') AS provider,
        COALESCE(NULLIF(served_model,''), model, 'unknown') AS model,
        COUNT(*) AS requests,
        COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
        COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens, COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens
       FROM requests WHERE ts >= ?1 AND ts < ?2 AND status >= 200 AND status < 300
       GROUP BY 1, 2, 3 ORDER BY 1`,
    )
    .all(since, until) as Array<ModelTokens & { day: string; provider: string }>;
}

export interface DailyProviderRow {
  day: string;
  provider: string;
  requests: number;
  totalTokens: number;
  outputTokens: number;
  /** 任一模型缺少单价时整日价值未知。 */
  valueUsd: number | null;
}

export function aggregateDaily(
  rows: Array<ModelTokens & { day: string; provider: string }>,
  price: (model: string, provider: string, t: ModelTokens) => number | null,
): DailyProviderRow[] {
  const map = new Map<string, DailyProviderRow>();
  for (const r of rows) {
    const key = `${r.day}|${r.provider}`;
    const cur = map.get(key) ?? { day: r.day, provider: r.provider, requests: 0, totalTokens: 0, outputTokens: 0, valueUsd: 0 };
    cur.requests += r.requests;
    cur.totalTokens += r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
    cur.outputTokens += r.outputTokens;
    const value = price(r.model, r.provider, r);
    cur.valueUsd = cur.valueUsd == null || value == null ? null : cur.valueUsd + value;
    map.set(key, cur);
  }
  return [...map.values()];
}

export interface AdviceItem {
  level: "action" | "warn" | "info";
  zh: string;
  en: string;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/**
 * 充值/续费建议：只用实测数字，给出具体动作。
 * recentByProvider：最近 7 天各供应商按官方单价的用量价值。
 */
export function buildPlanAdvice(m: PlanMeterReport, recentByProvider: Record<string, number>, label: (p: string) => string = (p) => p): AdviceItem[] {
  const out: AdviceItem[] = [];
  const priced = m.providers.filter((p) => p.valuePerDollar != null && p.monthlyUsd);
  const best = [...priced].sort((a, b) => b.valuePerDollar! - a.valuePerDollar!)[0];

  // 1. 供需缺口：按性价比最高的订阅补，和自己按量付费对比。
  const supply = m.measuredSupplyUsd ?? 0;
  const gap = m.recentMonthlyUsd - supply;
  const lowerBound = m.providers.some((p) => p.atLeast);
  if (gap > 1 && best && best.measuredMonthlyUsd && best.accounts) {
    const perAccount = best.measuredMonthlyUsd / best.accounts;
    const perFee = best.monthlyUsd! / best.accounts;
    const n = Math.ceil(gap / perAccount);
    const hedge = lowerBound ? "（部分订阅的实测额度只是下限，实际缺口可能更小）" : "";
    const hedgeEn = lowerBound ? " (some measured capacities are lower bounds, so the real gap may be smaller)" : "";
    out.push({
      level: "action",
      zh: `按最近 7 天的用量，每月约需 ${usd(m.recentMonthlyUsd)}，现有订阅实测约 ${usd(supply)}，缺口 ${usd(gap)}${hedge}。最省钱的补法：再开 ${n} 个 ${label(best.provider)}（约 ${usd(n * perFee)}/月，每个实测约 ${usd(perAccount)}）；同样缺口自己按量付费约 ${usd(gap)}（DeepSeek 等非高峰可再省一半）。`,
      en: `Last 7 days imply ~${usd(m.recentMonthlyUsd)}/month of usage; subscriptions supply ~${usd(supply)}, short ${usd(gap)}${hedgeEn}. Cheapest fix: ${n} more ${label(best.provider)} account(s) (~${usd(n * perFee)}/mo, ~${usd(perAccount)} each); paying the gap as you go costs ~${usd(gap)}.`,
    });
  } else if (gap <= 1 && supply > 0) {
    out.push({
      level: "info",
      zh: `现有订阅实测每月约 ${usd(supply)}，够覆盖最近 7 天折合的 ${usd(m.recentMonthlyUsd)}/月，暂不需要加订阅。`,
      en: `Subscriptions supply ~${usd(supply)}/month, covering the recent ${usd(m.recentMonthlyUsd)}/month. No need to add more.`,
    });
  }

  for (const p of m.providers) {
    if (!p.monthlyUsd) {
      out.push({ level: "warn", zh: `${label(p.provider)} 的账号没有设置套餐，无法计算性价比：到控制台账号上选择套餐。`, en: `${label(p.provider)} account has no plan set; choose one in the console to compare it.` });
      continue;
    }
    // 2. 不如自费：建议到期不续。
    if (p.valuePerDollar != null && p.valuePerDollar < 1 && !p.atLeast) {
      out.push({ level: "action", zh: `${label(p.provider)} 每 $1 月费只换到 $${p.valuePerDollar.toFixed(2)} 的用量，不如自己按量付费，建议到期不续。`, en: `${label(p.provider)} returns only $${p.valuePerDollar.toFixed(2)} per $1 of fee — worse than pay-as-you-go; don't renew.` });
    }
    // 3. 远低于官方承诺：先别加量，向官方核实。
    if (p.promisedMonthlyUsd && p.measuredMonthlyUsd != null && !p.atLeast && p.measuredMonthlyUsd < p.promisedMonthlyUsd * 0.6) {
      out.push({ level: "warn", zh: `${label(p.provider)} 实测只有官方承诺的 ${Math.round((p.measuredMonthlyUsd / p.promisedMonthlyUsd) * 100)}%（${usd(p.measuredMonthlyUsd)} / ${usd(p.promisedMonthlyUsd)}），加购前先向官方核实扣费。`, en: `${label(p.provider)} delivers only ${Math.round((p.measuredMonthlyUsd / p.promisedMonthlyUsd) * 100)}% of the promised amount; verify billing before buying more.` });
    }
    // 4. 付了钱但最近 7 天没用。
    if ((recentByProvider[p.provider] ?? 0) <= 0) {
      out.push({ level: "warn", zh: `${label(p.provider)} 最近 7 天没有用量，但每月在付 ${usd(p.monthlyUsd)}：检查线路是否把它排除了，或考虑停订。`, en: `${label(p.provider)} had no usage in 7 days but costs ${usd(p.monthlyUsd)}/month: check routing or cancel.` });
    }
  }
  return out;
}

const when = (t: number, locale: string) =>
  new Date(t).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** 窗口额度预警：已用尽（何时恢复）、按最近 1 小时速度 24 小时内用尽。 */
export function buildQuotaAlerts(quotas: AccountQuota[], now: number, soonHours = 24): AdviceItem[] {
  const out: AdviceItem[] = [];
  for (const q of quotas) {
    const name = `${q.label}（${q.planName}）`;
    if (q.exhaustedAt != null || q.official.exhausted) {
      const reset = q.windowEnd > now ? q.windowEnd : null;
      out.push({
        level: "warn",
        zh: `${name} 本窗口额度已用尽${reset ? `，${when(reset, "zh-CN")} 恢复` : ""}；期间请求会转到其它订阅或按量线路。`,
        en: `${q.label} (${q.planName}) is out of quota for this window${reset ? `; resets ${when(reset, "en-US")}` : ""}. Requests fall back to other routes meanwhile.`,
      });
    } else if (q.hoursLeft != null && q.hoursLeft < soonHours && q.windowEnd - now > q.hoursLeft * 3600_000) {
      const h = Math.max(1, Math.round(q.hoursLeft));
      out.push({
        level: "warn",
        zh: `${name} 按最近 1 小时的速度，约 ${h} 小时后用尽，早于窗口重置（${when(q.windowEnd, "zh-CN")}）。`,
        en: `${q.label} (${q.planName}) will run out in ~${h}h at the current rate, before the window resets (${when(q.windowEnd, "en-US")}).`,
      });
    }
  }
  return out;
}
