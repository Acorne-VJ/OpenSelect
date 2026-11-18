import { loadCatalog } from "./catalog";
import { buildContextWasteReport, type ContextWasteReport } from "./context_anatomy";
import {
  type AccountTokenStat,
  type ClientTokenStat,
  getDb,
  latestUsage,
  type ModelTokenStat,
  type ProviderTokenStat,
  requestSpeedSamples,
  type TimeTokenStat,
  type TokenTotals,
  tokenStatsByTime,
} from "./db";
import { googleCostFor } from "./google_api";
import {
  buildMoneyLedger,
  type ClientModelSlice,
  type MoneyLedgerReport,
  type RouteTelemetrySlice,
} from "./money_ledger";
import { PAGE_LOCALE } from "./page_locale";
import {
  type AdviceItem,
  aggregateDaily,
  buildPlanAdvice,
  buildQuotaAlerts,
  type DailyProviderRow,
  dailyProviderModelTokens,
} from "./plan_advice";
import { buildPlanMeters, type PlanMeterReport } from "./plan_meter";
import { buildProviderValue, type ProviderValueReport } from "./provider_value";
import { buildSpeedAnalysis } from "./speed_analysis";
import type { Runtime } from "./state";
import {
  type AccountQuota,
  buildSubscriptionQuotas,
  dbQuotaSource,
  quotaCost,
  quotaPlanFor,
} from "./subscription_quota";
import { isPeak, loadTimePricing, type ProviderTimeRule } from "./time_pricing";
import {
  type ExpiringAccountSummary,
  evaluatePeakArbitrage,
  type PeakArbitrageState,
  type ResolvedTokenOptimizer,
  resolveTokenOptimizer,
  scanExpiringAccounts,
} from "./token_optimizer";
import type { ModelInfo } from "./types";
import { navHtml } from "./ui";

export interface CostedTotals extends TokenTotals {
  costUsd: number | null;
}

export interface CostedProviderTokenStat extends ProviderTokenStat {
  costUsd: number | null;
}

export interface CostedModelTokenStat extends ModelTokenStat {
  costUsd: number | null;
}

export interface TokenStatsData {
  now: number;
  range: string;
  bucket: "hour" | "day";
  since: number;
  totals: CostedTotals;
  speedAnalysis: ReturnType<typeof buildSpeedAnalysis>;
  byProvider: CostedProviderTokenStat[];
  providerValue: ProviderValueReport;
  quotas: AccountQuota[];
  planMeters: PlanMeterReport;
  dailyByProvider: DailyProviderRow[];
  advice: AdviceItem[];
  previous: { since: number; until: number; requests: number; totalTokens: number; costUsd: number | null } | null;
  byModel: CostedModelTokenStat[];
  byAccount: AccountTokenStat[];
  byTime: TimeTokenStat[];
  activity: TimeTokenStat[];
  rhythm: TimeTokenStat[];
  byClient: ClientTokenStat[];
  moneyLedger: MoneyLedgerReport;
  contextWaste: ContextWasteReport;
  tokenOptimizer?: {
    config: ResolvedTokenOptimizer;
    peakArbitrage: PeakArbitrageState;
    expiringAccounts: ExpiringAccountSummary[];
  };
  accounts: Array<{ id: string; label: string; integration: string; enabled: boolean; plan?: string }>;
}

function parseRange(raw: string | null, now = Date.now()): { range: string; since: number; bucket: "hour" | "day" } {
  const range = raw === "today" || raw === "7d" || raw === "30d" || raw === "24h" || raw === "all" ? raw : "24h";
  let since = now - 24 * 3600_000;
  if (range === "today") {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    since = d.getTime();
  } else if (range === "7d") {
    since = now - 7 * 24 * 3600_000;
  } else if (range === "30d") {
    since = now - 30 * 24 * 3600_000;
  } else if (range === "all") {
    since = 0;
  }
  return { range, since, bucket: range === "7d" || range === "30d" || range === "all" ? "day" : "hour" };
}

/** 优先匹配带有效单价的供应商专属目录项（如 ollama/deepseek-v4.1-flash），避免被同名通用模型短路覆盖。 */
export function findModelInfo(
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
  model: string,
  provider: string,
): ModelInfo | undefined {
  const catalogProvider = provider === "google-api" ? "google" : provider === "deepseek-api" ? "deepseek" : provider;
  if (catalogProvider) {
    const prefixed = catalog.models[`${catalogProvider}/${model}`];
    if (prefixed && (prefixed.free || prefixed.cost.input > 0 || prefixed.cost.output > 0)) {
      return prefixed;
    }
    const byProv = Object.values(catalog.models).find(
      (m) =>
        m.provider === catalogProvider &&
        m.upstreamModel === model &&
        (m.free || m.cost.input > 0 || m.cost.output > 0),
    );
    if (byProv) return byProv;
  }
  const direct = catalog.models[model];
  if (direct) return direct;
  return Object.values(catalog.models).find(
    (m) => m.upstreamModel === model && (m.provider === catalogProvider || !m.provider),
  );
}

function estimateCost(info: ModelInfo | undefined, t: TokenTotals, model = "", provider = ""): number | null {
  let inp = t.inputTokens;
  let cr = t.cacheReadTokens;
  const cw = t.cacheWriteTokens;
  const out = t.outputTokens;

  // 若包含流式本地估算记录（未上报 cache_read_tokens），按同渠道实测缓存命中率校准，杜绝把 15B 估算输入全部当成 100% 无缓存虚增面值
  if ((t.estimatedRequests ?? 0) > 0 && (t.cacheKnownInputTokens ?? 0) + (t.cacheKnownReadTokens ?? 0) >= 5_000) {
    const knownDenom = (t.cacheKnownInputTokens ?? 0) + (t.cacheKnownReadTokens ?? 0);
    const hitRatio = (t.cacheKnownReadTokens ?? 0) / knownDenom;
    const unreportedIn = Math.max(0, inp - (t.cacheKnownInputTokens ?? 0));
    if (hitRatio > 0.05 && unreportedIn > 0) {
      const inferredCache = Math.round(unreportedIn * hitRatio);
      inp = Math.max(0, inp - inferredCache);
      cr += inferredCache;
    }
  }

  if (!info) {
    if (provider === "google-api" || provider === "google") {
      const g = googleCostFor(model);
      return (
        (inp / 1_000_000) * g.input +
        (out / 1_000_000) * g.output +
        (cr / 1_000_000) * (g.cacheRead ?? g.input * 0.1) +
        (cw / 1_000_000) * g.input
      );
    }
    return null;
  }
  if (info.free) return 0;
  const c = info.cost;
  if (!c || (c.input === 0 && c.output === 0 && !c.cacheRead && !c.cacheWrite)) return null;
  return (
    (inp / 1_000_000) * c.input +
    (out / 1_000_000) * c.output +
    (cr / 1_000_000) * (c.cacheRead ?? c.input) +
    (cw / 1_000_000) * (c.cacheWrite ?? c.input)
  );
}

/**
 * 按 15 分钟时间桶在 SQLite C 引擎内一次聚合各 (provider, model) 的：
 * 1) 高峰 vs 非高峰精确 Token 分布；
 * 2) 实报缓存子集 vs 历史估算未报子集；
 * 3) >200K 超长上下文阶梯触发次数与 Token。
 */
function queryRouteTelemetry(
  since: number,
  until: number,
  providerTimeRules: ProviderTimeRule[],
): RouteTelemetrySlice[] {
  const ruleMap = new Map(providerTimeRules.map((r) => [r.id, r]));
  const rows = getDb()
    .query(
      `SELECT COALESCE(NULLIF(provider,''),'unknown') AS provider,
              COALESCE(NULLIF(served_model,''), model, 'unknown') AS model,
              CAST(ts / 900000 AS INTEGER) AS qbucket,
              COUNT(*) AS reqs,
              SUM(COALESCE(total_tokens,0)) AS total_tok,
              SUM(CASE WHEN COALESCE(token_estimated,0)=1 THEN 1 ELSE 0 END) AS est_reqs,
              SUM(CASE WHEN COALESCE(token_estimated,0)=1 THEN COALESCE(input_tokens,0) ELSE 0 END) AS est_in,
              SUM(CASE WHEN COALESCE(token_estimated,0)=0 AND (COALESCE(cache_read_known,0)=1 OR COALESCE(cache_read_tokens,0)>0 OR COALESCE(cache_write_tokens,0)>0) THEN 1 ELSE 0 END) AS known_reqs,
              SUM(CASE WHEN COALESCE(token_estimated,0)=0 AND (COALESCE(cache_read_known,0)=1 OR COALESCE(cache_read_tokens,0)>0 OR COALESCE(cache_write_tokens,0)>0) THEN COALESCE(input_tokens,0) ELSE 0 END) AS known_in,
              SUM(CASE WHEN COALESCE(token_estimated,0)=0 AND (COALESCE(cache_read_known,0)=1 OR COALESCE(cache_read_tokens,0)>0 OR COALESCE(cache_write_tokens,0)>0) THEN COALESCE(cache_read_tokens,0) ELSE 0 END) AS known_read,
              SUM(CASE WHEN COALESCE(input_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0) > 200000 THEN 1 ELSE 0 END) AS over200k_reqs,
              SUM(CASE WHEN COALESCE(input_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0) > 200000 THEN COALESCE(input_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0) ELSE 0 END) AS over200k_prompt,
              SUM(CASE WHEN COALESCE(input_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0) > 200000 THEN COALESCE(output_tokens,0) ELSE 0 END) AS over200k_out
       FROM requests
       WHERE ts >= ?1 AND ts < ?2 AND total_tokens > 0
       GROUP BY 1, 2, 3`,
    )
    .all(since, until) as Array<{
    provider: string;
    model: string;
    qbucket: number;
    reqs: number;
    total_tok: number;
    est_reqs: number;
    est_in: number;
    known_reqs: number;
    known_in: number;
    known_read: number;
    over200k_reqs: number;
    over200k_prompt: number;
    over200k_out: number;
  }>;

  const peakMemo = new Map<string, boolean>();
  const checkPeak = (rule: ProviderTimeRule, qbucket: number): boolean => {
    const mk = `${rule.id}:${qbucket}`;
    const hit = peakMemo.get(mk);
    if (hit !== undefined) return hit;
    const res = isPeak(rule, new Date(qbucket * 900_000 + 60_000));
    peakMemo.set(mk, res);
    return res;
  };

  const outMap = new Map<string, RouteTelemetrySlice>();
  for (const r of rows) {
    const normProv = r.provider === "deepseek-api" ? "deepseek" : r.provider === "google" ? "google-api" : r.provider;
    const ruleId = normProv === "opencode-go" ? "opencode" : normProv;
    const rule = ruleMap.get(ruleId);
    const mLow = r.model.toLowerCase();
    const peakApplies =
      Boolean(rule && rule.peak.length > 0) &&
      (normProv !== "opencode-go" || mLow.includes("deepseek-v4.1-flash") || mLow.includes("deepseek-v4-pro"));
    const inPeak = peakApplies && rule ? checkPeak(rule, Number(r.qbucket)) : false;

    const k = `${normProv}\t${r.model}`;
    const cur = outMap.get(k) ?? {
      provider: normProv,
      model: r.model,
      estimatedInputTokens: 0,
      estimatedRequests: 0,
      knownUncachedInputTokens: 0,
      knownCacheReadTokens: 0,
      knownRequests: 0,
      peakTokens: 0,
      offPeakTokens: 0,
      peakRequests: 0,
      over200kRequests: 0,
      over200kPromptTokens: 0,
      over200kOutputTokens: 0,
    };
    cur.estimatedRequests += Number(r.est_reqs || 0);
    cur.estimatedInputTokens += Number(r.est_in || 0);
    cur.knownRequests += Number(r.known_reqs || 0);
    cur.knownUncachedInputTokens += Number(r.known_in || 0);
    cur.knownCacheReadTokens += Number(r.known_read || 0);
    if (peakApplies) {
      if (inPeak) {
        cur.peakTokens += Number(r.total_tok || 0);
        cur.peakRequests += Number(r.reqs || 0);
      } else {
        cur.offPeakTokens += Number(r.total_tok || 0);
      }
    }
    cur.over200kRequests += Number(r.over200k_reqs || 0);
    cur.over200kPromptTokens += Number(r.over200k_prompt || 0);
    cur.over200kOutputTokens += Number(r.over200k_out || 0);
    outMap.set(k, cur);
  }
  return [...outMap.values()];
}

const PROVIDER_NAMES: Record<string, string> = {
  "opencode-go": "OpenCode Go",
  zai: "Z.ai",
  minimax: "MiniMax",
  deepseek: "DeepSeek 官方",
  opendesign: "OpenDesign",
  commandcode: "Command Code",
  ollama: "Ollama Cloud",
  chatgpt: "ChatGPT",
  "google-api": "Google 官方",
};

const TOKEN_STATS_CACHE_MS = 2000;
const tokenStatsCache = new WeakMap<
  Runtime,
  Map<
    string,
    {
      version: string;
      catalog: Awaited<ReturnType<typeof loadCatalog>>;
      data: TokenStatsData;
      expires: number;
    }
  >
>();

function statsDbVersion(): string {
  const db = getDb();
  const own = db.query("SELECT total_changes() AS value").get() as { value: number };
  const other = db.query("PRAGMA data_version").get() as { data_version: number };
  return `${own.value}:${other.data_version}`;
}

const HISTORY_CACHE_MS = 5 * 60_000;
const historyCache = new Map<string, { expires: number; value: unknown }>();
function memoHistory<T>(key: string, fn: () => T, now = Date.now()): T {
  const hit = historyCache.get(key);
  if (hit && hit.expires > now) return hit.value as T;
  const value = fn();
  if (historyCache.size >= 64) historyCache.clear();
  historyCache.set(key, { expires: now + HISTORY_CACHE_MS, value });
  return value;
}

function periodModelTokens(since: number, until: number) {
  return getDb()
    .query(
      `SELECT COALESCE(NULLIF(served_model,''), model, 'unknown') AS model, COALESCE(NULLIF(provider,''),'unknown') AS provider,
        COUNT(*) AS requests, COALESCE(SUM(total_tokens),0) AS totalTokens,
        COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
        COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens, COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens
       FROM requests WHERE ts >= ?1 AND ts < ?2 GROUP BY 1, 2`,
    )
    .all(since, until) as Array<{
    model: string;
    provider: string;
    requests: number;
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  }>;
}

function groupedTokenStats(
  since: number,
  until: number,
): {
  totals: TokenTotals;
  models: ModelTokenStat[];
  providers: ProviderTokenStat[];
  accounts: AccountTokenStat[];
  clients: ClientTokenStat[];
  clientModels: ClientModelSlice[];
} {
  const agg = `COUNT(*) requests, COUNT(total_tokens) token_requests,
    SUM(CASE WHEN token_estimated=1 THEN 1 ELSE 0 END) estimated_requests,
    SUM(COALESCE(input_tokens,0)) input_tokens, SUM(COALESCE(output_tokens,0)) output_tokens,
    SUM(CASE WHEN duration_ms>0 AND output_tokens>0 AND token_estimated=0 AND status>=200 AND status<300 THEN output_tokens ELSE 0 END) speed_output,
    SUM(CASE WHEN duration_ms>0 AND output_tokens>0 AND token_estimated=0 AND status>=200 AND status<300 THEN duration_ms ELSE 0 END) speed_duration,
    SUM(CASE WHEN duration_ms>0 AND output_tokens>0 AND token_estimated=0 AND status>=200 AND status<300 THEN 1 ELSE 0 END) speed_requests,
    SUM(COALESCE(cache_read_tokens,0)) cache_read_tokens,
    SUM(CASE WHEN cache_read_known=1 AND COALESCE(token_estimated,0)=0 THEN 1 ELSE 0 END) cache_known_requests,
    SUM(CASE WHEN cache_read_known=1 AND COALESCE(token_estimated,0)=0 THEN COALESCE(input_tokens,0) ELSE 0 END) cache_known_input,
    SUM(CASE WHEN cache_read_known=1 AND COALESCE(token_estimated,0)=0 THEN COALESCE(cache_read_tokens,0) ELSE 0 END) cache_known_read,
    SUM(COALESCE(cache_write_tokens,0)) cache_write_tokens, SUM(COALESCE(total_tokens,0)) total_tokens,
    SUM(CASE WHEN status>=400 THEN 1 ELSE 0 END) errors, AVG(latency_ms) avg_latency, MAX(ts) last_ts`;
  const source = `WITH base AS MATERIALIZED (SELECT ts, model, served_model, provider, account_id, client, status, latency_ms,
      input_tokens, output_tokens, cache_read_tokens, cache_read_known, cache_write_tokens, total_tokens, token_estimated, duration_ms
      FROM requests WHERE ts>=?1 AND ts<?2) `;
  const statements = [
    `SELECT 't' kind, NULL k1, NULL k2, ${agg} FROM base`,
    `SELECT 'm', COALESCE(NULLIF(served_model,''),model,'unknown'), COALESCE(NULLIF(provider,''),'unknown'), ${agg} FROM base GROUP BY model, provider`,
    `SELECT 'p', COALESCE(NULLIF(provider,''),'unknown'), NULL, ${agg} FROM base GROUP BY provider`,
    `SELECT 'a', account_id, COALESCE(NULLIF(provider,''),'unknown'), ${agg} FROM base GROUP BY account_id, provider`,
    `SELECT 'c', COALESCE(NULLIF(client,''),'unknown'), NULL, ${agg} FROM base GROUP BY client`,
    `SELECT 'cm', COALESCE(NULLIF(client,''),'unknown'), COALESCE(NULLIF(served_model,''),model,'unknown') || char(9) || COALESCE(NULLIF(provider,''),'unknown'), ${agg} FROM base GROUP BY COALESCE(NULLIF(client,''),'unknown'), COALESCE(NULLIF(served_model,''),model,'unknown'), COALESCE(NULLIF(provider,''),'unknown')`,
  ];
  type Row = { kind: string; k1: string; k2: string; [k: string]: string | number | null };
  const rows = getDb()
    .query(source + statements.join(" UNION ALL "))
    .all(since, until) as Row[];
  const cast = (r: Row): TokenTotals => ({
    requests: Number(r.requests),
    tokenRequests: Number(r.token_requests),
    estimatedRequests: Number(r.estimated_requests ?? 0),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    outputTokensPerSecond: r.speed_duration ? (Number(r.speed_output ?? 0) * 1000) / Number(r.speed_duration) : null,
    speedRequests: Number(r.speed_requests ?? 0),
    cacheReadTokens: Number(r.cache_read_tokens ?? 0),
    cacheKnownRequests: Number(r.cache_known_requests ?? 0),
    cacheKnownInputTokens: Number(r.cache_known_input ?? 0),
    cacheKnownReadTokens: Number(r.cache_known_read ?? 0),
    cacheWriteTokens: Number(r.cache_write_tokens ?? 0),
    totalTokens: Number(r.total_tokens ?? 0),
    errors: Number(r.errors ?? 0),
    avgLatencyMs: Number(r.avg_latency ?? 0),
    lastTs: Number(r.last_ts ?? 0),
  });
  const tRow = rows.find((r) => r.kind === "t");
  const totals = cast(tRow ?? { kind: "t", k1: "", k2: "" });
  const models = rows.filter((r) => r.kind === "m").map((r) => ({ model: r.k1, provider: r.k2, ...cast(r) }));
  const providers = rows.filter((r) => r.kind === "p").map((r) => ({ provider: r.k1, ...cast(r) }));
  const accounts = rows.filter((r) => r.kind === "a").map((r) => ({ accountId: r.k1, provider: r.k2, ...cast(r) }));
  const clients = rows.filter((r) => r.kind === "c").map((r) => ({ client: r.k1, ...cast(r) }));
  const clientModels: ClientModelSlice[] = rows
    .filter((r) => r.kind === "cm")
    .map((r) => {
      const sep = String(r.k2 ?? "").indexOf("\t");
      const model = sep >= 0 ? String(r.k2).slice(0, sep) : String(r.k2 ?? "unknown");
      const provider = sep >= 0 ? String(r.k2).slice(sep + 1) : "unknown";
      const c = cast(r);
      return {
        client: r.k1,
        model,
        provider,
        requests: c.requests,
        errors: c.errors,
        inputTokens: c.inputTokens,
        outputTokens: c.outputTokens,
        cacheReadTokens: c.cacheReadTokens,
        cacheWriteTokens: c.cacheWriteTokens,
        totalTokens: c.totalTokens,
      };
    });
  const sort = (a: TokenTotals, b: TokenTotals) => b.totalTokens - a.totalTokens || b.requests - a.requests;
  const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  models.sort((a, b) => sort(a, b) || compareText(a.model, b.model));
  providers.sort(sort);
  accounts.sort((a, b) => sort(a, b) || compareText(a.accountId ?? "", b.accountId ?? ""));
  clients.sort(sort);
  return { totals, models, providers, accounts, clients, clientModels };
}

export async function buildTokenStats(rt: Runtime, url: URL): Promise<TokenStatsData> {
  const now = Date.now();
  const { range, since, bucket: defaultBucket } = parseRange(url.searchParams.get("range"), now);
  const bucket =
    url.searchParams.get("bucket") === "hour"
      ? "hour"
      : url.searchParams.get("bucket") === "day"
        ? "day"
        : defaultBucket;
  const until = now + 1;

  const catalog = await loadCatalog();
  const minOutput =
    [0, 100, 500].includes(Number(url.searchParams.get("speedMin"))) && url.searchParams.has("speedMin")
      ? Number(url.searchParams.get("speedMin"))
      : 100;
  const accountsSig = rt.config.accounts
    .map(
      (a) =>
        `${a.id}:${a.enabled ? 1 : 0}:${a.plan ?? ""}:${a.monthlyBudgetUsd ?? ""}:${a.oauth?.planType ?? ""}:${a.addedAt ?? 0}`,
    )
    .join("|");
  const optSig = JSON.stringify(rt.config.policy?.tokenOptimizer ?? null);
  const key = `${range}:${bucket}:${minOutput}:${accountsSig}:${optSig}`;
  const version = statsDbVersion();
  let cache = tokenStatsCache.get(rt);
  if (!cache) {
    cache = new Map();
    tokenStatsCache.set(rt, cache);
  }
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now() && cached.version === version && cached.catalog === catalog) {
    return {
      ...cached.data,
      accounts: rt.config.accounts.map((a) => ({
        id: a.id,
        label: a.label,
        integration: a.integration,
        enabled: a.enabled,
        plan: a.plan,
      })),
    };
  }
  const grouped = groupedTokenStats(since, until);
  const totals = grouped.totals;
  const byModel = grouped.models.map((m) => ({
    ...m,
    costUsd: estimateCost(findModelInfo(catalog, m.model, m.provider), m, m.model, m.provider),
  }));
  const byProvider = grouped.providers.map((p) => {
    let cost: number | null = null;
    for (const m of byModel) {
      if (m.provider !== p.provider || m.costUsd == null) continue;
      cost = (cost ?? 0) + m.costUsd;
    }
    return { ...p, costUsd: cost };
  });
  let totalCost: number | null = null;
  for (const m of byModel) {
    if (m.costUsd == null) continue;
    totalCost = (totalCost ?? 0) + m.costUsd;
  }

  const firstRow = memoHistory(
    "firstTs",
    () => getDb().query("SELECT MIN(ts) AS ts FROM requests").get() as { ts: number | null } | null,
  );
  const timePricing = await loadTimePricing();
  const plans = timePricing.plans;
  const providerTimeRules = timePricing.providers;

  const quotaCostByProvider: Record<string, number> = {};
  for (const a of rt.config.accounts) {
    const plan = a.enabled ? quotaPlanFor(a, plans) : null;
    if (!plan || plan.monthlyUsd == null) continue;
    const q = plan.quota;
    const c = quotaCost(q, dbQuotaSource.tokens(a.id, since, until));
    const credits = q.measuredCreditsPerUsd != null ? c.listUsd * q.measuredCreditsPerUsd : c.credits;
    const monthlyCredits = (q.monthlyWindowCapUsd ?? q.windowUsd * 4) + q.walletUsd;
    const share = Math.min(1, monthlyCredits > 0 ? credits / monthlyCredits : 1);
    quotaCostByProvider[a.integration] = (quotaCostByProvider[a.integration] ?? 0) + plan.monthlyUsd * share;
  }
  const providerValue = buildProviderValue({
    since,
    until,
    firstRequestTs: firstRow?.ts ?? null,
    accounts: rt.config.accounts,
    plans,
    byProvider,
    quotaCostByProvider,
  });
  const quotas = buildSubscriptionQuotas(rt.config.accounts, plans, now);
  const recent =
    range === "7d"
      ? byModel
      : memoHistory("recent7d", () =>
          groupedTokenStats(now - 7 * 24 * 3600_000, until).models.map((m) => ({
            ...m,
            costUsd: estimateCost(findModelInfo(catalog, m.model, m.provider), m, m.model, m.provider),
          })),
        );
  const tokenStart = memoHistory(
    "tokenStart",
    () =>
      getDb()
        .query("SELECT MIN(ts) AS ts FROM requests WHERE total_tokens IS NOT NULL AND account_id IS NOT NULL")
        .get() as { ts: number | null } | null,
  );
  const planMeters = buildPlanMeters(rt.config.accounts, plans, now, {
    latest: latestUsage,
    tokens: dbQuotaSource.tokens,
    price: (model, provider, t) =>
      estimateCost(
        findModelInfo(catalog, model, provider),
        { ...t, totalTokens: 0 } as unknown as TokenTotals,
        model,
        provider,
      ),
    firstTokenTs: tokenStart?.ts ?? null,
    recentUsd: recent.reduce((s, m) => s + (m.costUsd ?? 0), 0),
  });
  const priceOf = (
    model: string,
    provider: string,
    t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number },
  ) =>
    estimateCost(
      findModelInfo(catalog, model, provider),
      { ...t, totalTokens: 0 } as unknown as TokenTotals,
      model,
      provider,
    );
  const dailyRows30d = memoHistory("rawDaily30d", () => dailyProviderModelTokens(now - 30 * 24 * 3600_000, until));
  const dailyByProvider = memoHistory("daily30d", () => aggregateDaily(dailyRows30d, priceOf));
  const recentByProvider: Record<string, number> = {};
  for (const m of recent)
    recentByProvider[m.provider] =
      (recentByProvider[m.provider] ?? 0) + (m.costUsd ?? 0) + (m.totalTokens > 0 ? 1e-9 : 0);
  const advice = [
    ...buildQuotaAlerts(quotas, now),
    ...buildPlanAdvice(planMeters, recentByProvider, (p) => PROVIDER_NAMES[p] ?? p),
  ];
  const previous =
    range === "all" || since <= 0
      ? null
      : memoHistory(`prev:${range}`, () => {
          const len = until - since;
          let requests = 0,
            totalTokens = 0,
            costUsd: number | null = null;
          for (const r of periodModelTokens(since - len, since)) {
            requests += r.requests;
            totalTokens += r.totalTokens;
            const c = priceOf(r.model, r.provider, r);
            if (c != null) costUsd = (costUsd ?? 0) + c;
          }
          return { since: since - len, until: since, requests, totalTokens, costUsd };
        });

  const byTime = tokenStatsByTime(since, until, bucket);
  const rhythm = range === "24h" && bucket === "hour" ? byTime : tokenStatsByTime(now - 24 * 3600_000, until, "hour");
  const speedAnalysis = buildSpeedAnalysis(
    requestSpeedSamples(since, until),
    minOutput,
    bucket === "hour" ? 3600_000 : 86400_000,
  );
  const routeTelemetry =
    range === "30d" || range === "all"
      ? memoHistory(`routeTele:${range}:${version}`, () => queryRouteTelemetry(since, until, providerTimeRules))
      : queryRouteTelemetry(since, until, providerTimeRules);
  const routeTelemetry30d =
    range === "30d"
      ? routeTelemetry
      : memoHistory("routeTele30d", () => queryRouteTelemetry(now - 30 * 24 * 3600_000, until, providerTimeRules));

  const moneyLedger = buildMoneyLedger({
    now,
    since,
    until,
    firstRequestTs: firstRow?.ts ?? null,
    accounts: rt.config.accounts,
    plans,
    providerTimeRules,
    latestUsage,
    accountState: (id) => (typeof rt.state === "function" ? rt.state(id) : undefined),
    switchAt: rt.config.policy?.switchAt ?? 0.97,
    byProvider,
    byModel,
    byClient: grouped.clients,
    clientModels: grouped.clientModels,
    dailyRows30d,
    routeTelemetry,
    routeTelemetry30d,
    quotas,
    speedAnalysis,
    findModel: (model, provider) => findModelInfo(catalog, model, provider),
  });
  const contextWaste =
    range === "30d" || range === "all"
      ? memoHistory(`ctxWaste:${range}:${version}`, () => buildContextWasteReport(since, until))
      : buildContextWasteReport(since, until);
  const data: TokenStatsData = {
    now,
    range,
    bucket,
    since,
    totals: { ...totals, costUsd: totalCost },
    speedAnalysis,
    byProvider,
    providerValue,
    quotas,
    planMeters,
    dailyByProvider,
    advice,
    byModel,
    byAccount: grouped.accounts,
    byTime,
    previous,
    activity: memoHistory("activity91d", () => tokenStatsByTime(now - 91 * 24 * 3600_000, until, "day")),
    rhythm,
    byClient: grouped.clients,
    moneyLedger,
    contextWaste,
    tokenOptimizer: {
      config: resolveTokenOptimizer(rt.config.policy?.tokenOptimizer),
      peakArbitrage: evaluatePeakArbitrage(now),
      expiringAccounts: scanExpiringAccounts(rt.config.accounts, (id) => rt.usages?.get(id) ?? latestUsage(id), now),
    },
    accounts: rt.config.accounts.map((a) => ({
      id: a.id,
      label: a.label,
      integration: a.integration,
      enabled: a.enabled,
      plan: a.plan,
    })),
  };
  if (statsDbVersion() === version) {
    if (cache.size >= 32) cache.clear();
    cache.set(key, { version, catalog, data, expires: Date.now() + TOKEN_STATS_CACHE_MS });
  }
  return data;
}

/** 每天 × 供应商 × 模型的用量 CSV，方便自己对账。 */
export async function tokenDailyCsv(days: number, now = Date.now()): Promise<string> {
  const catalog = await loadCatalog();
  const n = Math.min(366, Math.max(1, Math.floor(days) || 30));
  const rows = dailyProviderModelTokens(now - n * 24 * 3600_000, now + 1);
  const cell = (v: string | number) => {
    const t = String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [
    "day,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,list_usd",
  ];
  for (const r of rows) {
    const usd = estimateCost(
      findModelInfo(catalog, r.model, r.provider),
      { ...r, totalTokens: 0 } as unknown as TokenTotals,
      r.model,
      r.provider,
    );
    lines.push(
      [
        r.day,
        r.provider,
        r.model,
        r.requests,
        r.inputTokens,
        r.outputTokens,
        r.cacheReadTokens,
        r.cacheWriteTokens,
        usd == null ? "" : usd.toFixed(4),
      ]
        .map(cell)
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function tokenStatsPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>OpenSelect · Token 消费统计</title>
<style>
  :root { color-scheme: dark; --bg:#080c14; --panel:#111824; --panel2:#0d1420; --line:#23324a; --text:#e6edf3; --muted:#8b98a9; --blue:#4c8dff; --cyan:#36d6c3; --purple:#a879ff; --green:#3fb950; --red:#f85149; --amber:#d29922; }
  * { box-sizing: border-box; scroll-behavior: smooth; }
  body { margin:0; background: radial-gradient(1400px 620px at 12% -8%, #152542 0%, var(--bg) 48%, #06090f 100%); color:var(--text); font:14px/1.5 -apple-system, "PingFang SC", "Segoe UI", sans-serif; }
  a { color:inherit; text-decoration:none; }
  header.top { position:sticky; top:0; z-index:20; display:flex; align-items:center; gap:18px; padding:13px 26px; background:rgba(8,12,20,.88); backdrop-filter:blur(16px); border-bottom:1px solid rgba(35,50,74,.85); flex-wrap:wrap; }
  .brand { font-weight:800; letter-spacing:.3px; font-size:16px; }
  .brand span { color:var(--blue); }
  nav { display:flex; gap:6px; flex-wrap:wrap; }
  nav a { padding:7px 12px; border-radius:9px; color:var(--muted); font-size:13px; }
  nav a:hover { color:var(--text); background:#182235; }
  nav a.active { color:#fff; background:#1b2a45; box-shadow:inset 0 0 0 1px #2c4b7d; }
  .top .right { margin-left:auto; display:flex; gap:8px; align-items:center; }
  .btn { border:1px solid var(--line); background:#172235; color:var(--text); border-radius:9px; padding:7px 12px; font-size:12.5px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; }
  .btn:hover { background:#1d2b43; }
  .btn.primary { background:#1e5eff; border-color:#3b7bff; color:#fff; }
  .btn.primary:hover { background:#2f6bff; }
  .btn.sm { padding:4px 10px; font-size:12px; border-radius:7px; }
  main { max-width:1540px; margin:0 auto; padding:22px 26px 76px; }
  .hero { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; flex-wrap:wrap; margin:2px 0 14px; }
  .hero h1 { margin:0; font-size:27px; letter-spacing:-.45px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .hero p { margin:5px 0 0; color:var(--muted); font-size:12.5px; }
  .hero-kicker { display:inline-flex; align-items:center; gap:6px; font-size:11.5px; color:#9ec8ff; background:linear-gradient(90deg, rgba(30,94,255,.22), rgba(54,214,195,.14)); border:1px solid rgba(76,141,255,.42); padding:3px 10px; border-radius:999px; margin-bottom:6px; font-weight:650; }
  .filters { display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:9px 12px; background:rgba(17,24,36,.85); border:1px solid var(--line); border-radius:12px; }
  .filters label { color:var(--muted); font-size:12px; display:flex; gap:6px; align-items:center; }
  .qtabs { display:inline-flex; gap:4px; background:#090f19; padding:3px; border-radius:9px; border:1px solid #24344d; }
  .qtab { border:0; background:transparent; color:var(--muted); padding:5px 10px; border-radius:6px; font-size:12px; cursor:pointer; font-weight:500; }
  .qtab:hover { color:var(--text); }
  .qtab.active { background:#1e5eff; color:#fff; font-weight:600; }
  select { background:#090f19; color:var(--text); border:1px solid #2a3a54; border-radius:7px; padding:6px 8px; font-size:12.5px; }
  .msg { color:var(--muted); font-size:12px; }
  .msg.bad { color:var(--red); }

  /* 上帝视角锚点导航条 */
  .jump-bar { position:sticky; top:57px; z-index:15; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:9px 12px; margin:0 0 16px; background:rgba(10,16,27,.9); backdrop-filter:blur(14px); border:1px solid #263a59; border-radius:12px; box-shadow:0 8px 24px rgba(0,0,0,.35); }
  .jump-chip { padding:5px 11px; border-radius:8px; font-size:12px; font-weight:600; color:#b9cae0; background:rgba(24,36,56,.72); border:1px solid rgba(52,77,115,.55); transition:all .15s; white-space:nowrap; }
  .jump-chip:hover { color:#fff; background:#1e3558; border-color:#4c8dff; }
  .jump-right { margin-left:auto; display:flex; align-items:center; gap:8px; }

  /* 顶部 6 大全局总控 KPI 面板 */
  .master-strip { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:11px; margin:0 0 20px; }
  .mcard { background:linear-gradient(180deg, rgba(18,27,43,.94), rgba(11,17,27,.96)); border:1px solid #253855; border-radius:13px; padding:13px 14px 11px; position:relative; overflow:hidden; min-width:0; }
  .mcard:before { content:""; position:absolute; inset:0 0 auto 0; height:3px; background:var(--blue); }
  .mcard.green:before { background:var(--green); }
  .mcard.red:before { background:var(--red); }
  .mcard.cyan:before { background:var(--cyan); }
  .mcard.amber:before { background:var(--amber); }
  .mcard.purple:before { background:var(--purple); }
  .mcard .mlbl { font-size:11.5px; color:#9cb1c9; display:flex; justify-content:space-between; align-items:center; gap:5px; }
  .mcard .mbig { font-size:24px; font-weight:800; letter-spacing:-.6px; margin:5px 0 4px; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .mcard.red .mbig { color:#ff7b72; }
  .mcard.green .mbig { color:#56d364; }
  .mcard.cyan .mbig { color:#36d6c3; }
  .mcard.amber .mbig { color:#f2cc60; }
  .mcard.purple .mbig { color:#c29dff; }
  .mcard .msub { font-size:11.2px; color:#8b98a9; line-height:1.48; }

  /* 四大战区通用容器 */
  .zone { border-radius:16px; padding:18px 20px 20px; margin:0 0 22px; box-shadow:0 12px 34px rgba(0,0,0,.34); scroll-margin-top:116px; }
  .zone-conc { background:linear-gradient(180deg, rgba(16,30,52,.95), rgba(10,16,26,.98)); border:1px solid #2d4b78; }
  .zone-cache { background:linear-gradient(180deg, rgba(14,34,38,.94), rgba(10,16,26,.98)); border:1px solid #255a60; }
  .zone-ctx { background:linear-gradient(180deg, rgba(25,20,46,.94), rgba(10,16,26,.98)); border:1px solid #3f3573; }
  .zone-money { background:linear-gradient(180deg, rgba(24,29,44,.94), rgba(10,16,26,.98)); border:1px solid #354766; }

  .cockpit-head { display:flex; justify-content:space-between; align-items:baseline; gap:12px; flex-wrap:wrap; margin-bottom:13px; }
  .cockpit-title { font-size:17px; font-weight:780; color:#f0f6fc; display:flex; align-items:center; gap:8px; }
  .cockpit-sub { font-size:12px; color:#9cb1c9; }
  .integrity-banner { padding:9px 13px; margin:0 0 13px; border-radius:10px; background:rgba(54,214,195,.08); border:1px solid rgba(54,214,195,.32); color:#b9ece5; font-size:12px; line-height:1.55; }
  .calib-banner { padding:9px 13px; margin:0 0 13px; border-radius:10px; background:rgba(76,141,255,.1); border:1px solid rgba(76,141,255,.35); color:#c2dcff; font-size:12px; line-height:1.55; }

  .radar-grid { display:grid; grid-template-columns:1.15fr 1fr; gap:13px; margin-bottom:15px; min-width:0; }
  .sub-panel { background:rgba(9,15,25,.82); border:1px solid #243652; border-radius:12px; padding:13px 15px; min-width:0; }
  .sub-panel h3 { margin:0 0 9px; font-size:13px; color:#e6edf3; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
  .sub-panel h3 span { font-size:11px; font-weight:400; color:var(--muted); }
  .pareto-stack { display:flex; height:12px; border-radius:6px; overflow:hidden; background:#162234; margin:4px 0 11px; gap:1px; }
  .pareto-stack i { display:block; height:100%; }

  .cache-3col { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:13px; min-width:0; }

  .waste-box { margin:4px 0 16px; }
  .waste-head { font-size:13.5px; font-weight:700; color:#dce7f5; margin:0 0 10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .waste-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap:10px; }
  .witem { background:rgba(13,20,32,.92); border:1px solid #263750; border-left:4px solid var(--amber); border-radius:11px; padding:12px 14px; display:flex; flex-direction:column; gap:6px; }
  .witem.critical { border-left-color:var(--red); background:linear-gradient(90deg, rgba(248,81,73,.09), rgba(13,20,32,.95) 42%); }
  .witem.good { border-left-color:var(--green); background:linear-gradient(90deg, rgba(63,185,80,.08), rgba(13,20,32,.95) 42%); }
  .witem-top { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; }
  .witem-title { font-weight:700; font-size:13px; color:#f0f6fc; line-height:1.45; }
  .witem-badge { flex:0 0 auto; font-size:11px; font-weight:700; padding:2px 8px; border-radius:999px; white-space:nowrap; }
  .witem.critical .witem-badge { color:#ffa198; background:rgba(248,81,73,.18); border:1px solid rgba(248,81,73,.4); }
  .witem.warn .witem-badge { color:#f2cc60; background:rgba(210,153,34,.16); border:1px solid rgba(210,153,34,.4); }
  .witem.good .witem-badge { color:#7ee787; background:rgba(63,185,80,.16); border:1px solid rgba(63,185,80,.4); }
  .witem-desc { font-size:12px; color:#9cb1c9; line-height:1.55; }
  .witem-act { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:3px; }

  .flow-grid { display:grid; grid-template-columns:1.35fr 1fr 1.1fr; gap:12px; min-width:0; }
  .flow-col { background:rgba(9,15,25,.82); border:1px solid #24354f; border-radius:12px; padding:13px 14px; min-width:0; }
  .flow-col h3 { margin:0 0 10px; font-size:13px; color:#dce7f5; display:flex; justify-content:space-between; align-items:center; gap:6px; }
  .flow-col h3 span { font-size:11px; font-weight:400; color:var(--muted); }
  .frow { padding:8px 0; border-bottom:1px solid rgba(36,53,79,.65); font-size:12px; }
  .frow:last-child { border-bottom:0; padding-bottom:2px; }
  .frow-top { display:flex; justify-content:space-between; align-items:center; gap:8px; }
  .frow-name { font-weight:650; color:#e6edf3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
  .frow-val { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-weight:700; white-space:nowrap; }
  .frow-bar { height:6px; background:#192538; border-radius:4px; overflow:hidden; margin:5px 0 4px; }
  .frow-bar i { display:block; height:100%; border-radius:4px; }
  .frow-sub { display:flex; justify-content:space-between; gap:8px; color:var(--muted); font-size:11px; flex-wrap:wrap; }
  .vtag { display:inline-block; padding:1px 6px; border-radius:5px; font-size:10.5px; font-weight:600; }
  .vtag.bad { color:#ffa198; background:rgba(248,81,73,.16); border:1px solid rgba(248,81,73,.35); }
  .vtag.warn { color:#f2cc60; background:rgba(210,153,34,.15); border:1px solid rgba(210,153,34,.35); }
  .vtag.ok { color:#7ee787; background:rgba(63,185,80,.15); border:1px solid rgba(63,185,80,.35); }
  .vtag.best { color:#56d364; background:rgba(63,185,80,.2); border:1px solid rgba(86,211,100,.5); }
  .vtag.info { color:#8cc0ff; background:rgba(76,141,255,.15); border:1px solid rgba(76,141,255,.35); }

  .xray-bar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin:0 0 12px; padding:10px 13px; background:rgba(9,15,25,.86); border:1px solid #283a58; border-radius:11px; }
  .xray-grid { display:grid; grid-template-columns:1.22fr 1fr; gap:14px; min-width:0; margin-bottom:16px; }
  .xray-box { background:rgba(9,15,25,.84); border:1px solid #263752; border-radius:12px; padding:14px 15px; min-width:0; }
  .xray-box h3 { margin:0 0 8px; font-size:13.5px; color:#e6edf3; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
  .xray-meta { font-size:12px; color:#9cb1c9; margin-bottom:10px; line-height:1.55; padding:8px 10px; background:rgba(20,30,48,.65); border-radius:8px; border:1px solid rgba(46,68,102,.5); }
  .tstep { padding:7px 0; border-bottom:1px solid rgba(36,53,79,.55); font-size:12px; }
  .tstep:last-child { border-bottom:0; }
  .tstep-top { display:flex; justify-content:space-between; align-items:center; gap:8px; }
  .tstep-bar { height:7px; background:#162032; border-radius:5px; overflow:hidden; margin:4px 0 2px; }
  .tstep-bar i { display:block; height:100%; border-radius:5px; }

  /* 主动省 Token 与智能错峰中枢 */
  .opt-bar { border:1px solid #2b4c3d; border-radius:14px; padding:13px 16px; margin:0 0 18px; background:linear-gradient(160deg, rgba(14,28,23,.92), rgba(11,18,28,.95)); box-shadow:0 8px 26px rgba(0,0,0,.24); }
  .opt-top { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
  .opt-title { font-size:14px; font-weight:800; color:#e6edf3; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .opt-grid { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:9px; min-width:0; }
  .opt-card { background:rgba(9,16,25,.85); border:1px solid #263952; border-radius:10px; padding:9px 10px; display:flex; flex-direction:column; justify-content:space-between; gap:5px; cursor:pointer; transition:border-color .15s, background .15s; min-width:0; }
  .opt-card:hover { border-color:#4c8dff; }
  .opt-card.on { border-color:#2ea043; background:rgba(16,34,26,.78); }
  .opt-card-hd { display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:12px; font-weight:700; color:#f0f6fc; }
  .opt-card-desc { font-size:11px; color:#9cb1c9; line-height:1.42; }

  /* 进阶原始明细折叠抽屉 */
  details.raw-drawer { border:1px solid #263956; border-radius:14px; background:rgba(11,17,27,.72); padding:14px 18px; margin-top:18px; scroll-margin-top:116px; }
  details.raw-drawer > summary { cursor:pointer; font-size:14px; font-weight:700; color:#d2e2f6; display:flex; justify-content:space-between; align-items:center; gap:10px; list-style:none; padding:4px 2px; }
  details.raw-drawer > summary::-webkit-details-marker { display:none; }
  details.raw-drawer[open] > summary { padding-bottom:14px; margin-bottom:14px; border-bottom:1px solid rgba(38,57,86,.75); }

  .cards { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:14px; margin:16px 0 20px; }
  .card { background:linear-gradient(180deg, rgba(20,29,44,.95), rgba(14,21,32,.95)); border:1px solid var(--line); border-radius:14px; padding:16px 16px 12px; min-width:0; overflow:hidden; position:relative; }
  .card:before { content:""; position:absolute; inset:0 0 auto 0; height:2px; background:linear-gradient(90deg, var(--blue), transparent); opacity:.8; }
  .card.purple:before { background:linear-gradient(90deg, var(--purple), transparent); }
  .card.cyan:before { background:linear-gradient(90deg, var(--cyan), transparent); }
  .card.green:before { background:linear-gradient(90deg, var(--green), transparent); }
  .lbl { color:var(--muted); font-size:12px; display:flex; justify-content:space-between; gap:8px; }
  .big { font-size:28px; font-weight:800; letter-spacing:-.8px; margin:5px 0 2px; }
  .sub { color:var(--muted); font-size:11.5px; min-height:18px; }
  .spark { width:100%; height:34px; display:block; margin-top:6px; opacity:.9; }
  h2 { font-size:14px; color:#c7d3e3; margin:24px 0 10px; font-weight:600; }
  h2 .muted { font-size:11.5px; font-weight:400; }
  .tablewrap { overflow-x:auto; border:1px solid var(--line); border-radius:12px; background:rgba(12,18,29,.82); min-width:0; max-width:100%; }
  table { width:100%; border-collapse:collapse; font-size:12.3px; }
  th,td { text-align:left; padding:8px 10px; border-bottom:1px solid rgba(34,48,71,.7); white-space:nowrap; vertical-align:middle; }
  table.conc-table th, table.conc-table td { padding:6px 6px; font-size:11.6px; white-space:normal; line-height:1.36; }
  table.conc-table .nw { white-space:nowrap; }
  th { color:#9db0c7; font-weight:600; background:rgba(18,26,40,.82); font-size:11.8px; }
  tbody tr:hover { background:rgba(29,43,67,.38); }
  tbody tr:last-child td { border-bottom:0; }
  .mono { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; }
  .muted { color:var(--muted); }
  .ok { color:var(--green); }
  .bad { color:var(--red); }
  .best { color:#56d364; font-weight:700; }
  .verdict { font-size:13px; color:var(--text); }
  .mini-bar { display:inline-block; width:68px; height:6px; border-radius:4px; background:#19263a; overflow:hidden; vertical-align:middle; margin-right:6px; }
  .mini-bar i { display:block; height:100%; border-radius:4px; }
  .qcard { border:1px solid var(--line); border-radius:12px; background:rgba(15,22,33,.72); padding:12px 14px; margin-bottom:10px; font-size:12.5px; }
  .qhead { font-size:13.5px; margin-bottom:8px; }
  .qrow { padding:4px 0; line-height:1.7; }
  .qbar { display:inline-block; width:90px; height:7px; border-radius:4px; background:rgba(34,48,71,.9); margin:0 6px; vertical-align:middle; overflow:hidden; }
  .advice { margin:6px 0 10px; padding-left:18px; font-size:12.5px; line-height:1.8; }
  .advice .action::marker { color:var(--green); } .advice .warn::marker { color:var(--amber); }
  .qbar i { display:block; height:100%; background:var(--amber); }
  .warn { color:var(--amber); }
  .pill { display:inline-block; padding:1px 7px; border-radius:999px; font-size:10.5px; border:1px solid #2a3a54; color:var(--muted); white-space:nowrap; }
  .dot { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:7px; vertical-align:1px; }
  .split { display:grid; grid-template-columns:1fr 1fr; gap:14px; min-width:0; }
  .split > div { min-width:0; }
  .chart { padding:12px 12px 6px; }
  .heatmap { display:grid; grid-template-columns:repeat(13,minmax(0,1fr)); grid-template-rows:repeat(7,15px); grid-auto-flow:column; gap:3px; margin-top:10px; }
  .heat { border-radius:3px; background:#182235; border:1px solid #1f2c42; min-width:0; }
  .heat.l1 { background:#17335c; border-color:#1f4477; }
  .heat.l2 { background:#1e5eff; border-color:#2f6bff; }
  .heat.l3 { background:#4c8dff; border-color:#6ba0ff; }
  .heat.l4 { background:#8cc0ff; border-color:#a8d0ff; }
  .heat.future { background:transparent; border-color:transparent; }
  .heat-legend { display:flex; gap:6px; align-items:center; margin-top:8px; color:var(--muted); font-size:10.5px; }
  .heat-legend i { width:11px; height:11px; border-radius:2px; display:inline-block; }
  .rhythm { display:flex; align-items:flex-end; gap:4px; height:150px; margin-top:10px; padding:8px 4px 0; border-bottom:1px solid #223047; }
  .rhythm .rb { flex:1; min-width:3px; height:100%; display:flex; align-items:flex-end; }
  .rhythm .rf { display:block; width:100%; background:linear-gradient(180deg,#4c8dff,#1e5eff); border-radius:3px 3px 0 0; min-height:2px; opacity:.9; }
  .rhythm-labels { display:flex; justify-content:space-between; color:var(--muted); font-size:10px; margin-top:4px; }
  .heat-meta { color:var(--muted); font-size:11px; margin-top:8px; }
  .chart svg { width:100%; height:240px; display:block; }
  .chart .empty { color:var(--muted); padding:40px 10px; text-align:center; }
  .chart-tip { position:fixed; z-index:1000; max-width:min(360px, calc(100vw - 16px)); padding:9px 12px; border:1px solid #3d5980; border-radius:8px; background:#111d2d; color:#e8f1ff; font-size:12px; box-shadow:0 6px 22px #0008; pointer-events:none; }
  .chart-tip[hidden] { display:none; }
  [data-chart-tip] { cursor:crosshair; }
  [data-chart-tip]:focus-visible { outline:2px solid #8cc0ff; outline-offset:2px; }
  .note { color:var(--muted); font-size:11.5px; margin-top:8px; line-height:1.7; }
  footer { color:var(--muted); font-size:11.5px; text-align:center; padding:20px 0 0; }
  @media (max-width: 1320px) { .master-strip { grid-template-columns:repeat(3, minmax(0, 1fr)); } }
  @media (max-width: 1120px) { .cards, .opt-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } .cache-3col, .split, .flow-grid, .radar-grid, .xray-grid { grid-template-columns:1fr; } .jump-bar { position:static; } }
  @media (max-width: 640px) {
    main { padding:16px 13px 50px; }
    .cards, .master-strip { grid-template-columns:1fr; }
    .hero h1 { font-size:21px; }
    header.top { padding:12px 14px; }
    .top .right { display:none; }
    nav { order:3; width:100%; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; }
    nav::-webkit-scrollbar { display:none; }
    nav a { flex:0 0 auto; }
  }
</style>
</head>
<body>
${navHtml("tokens")}
<main id="godEyeTop">
  <div class="hero">
    <div>
      <div class="hero-kicker" id="heroKicker">🌐 上帝视角全局掌控 · 算力去向集中度 × 供应商费率 × 五层缓存 × 上下文轮次 × 实付盈亏</div>
      <h1>Token 消费统计 <span class="pill" style="font-size:12px;color:#9ec8ff;border-color:#35598f" id="heroModeTag">全局上帝视角总控台</span></h1>
      <p>一眼掌控：Token 集中在哪个模型与供应商、各家费率与高峰错峰规则、缓存五层解剖、单次上下文 1·3·5·10·20 轮切片及真实每百万实付成本。</p>
    </div>
    <div class="filters">
      <div class="qtabs" id="quickRangeTabs" role="group" aria-label="快速时间视角">
        <button type="button" class="qtab" data-r="today">今日</button>
        <button type="button" class="qtab" data-r="24h">24h 实时</button>
        <button type="button" class="qtab" data-r="7d">近 7 天</button>
        <button type="button" class="qtab active" data-r="30d">近 30 天月账</button>
        <button type="button" class="qtab" data-r="all">全部</button>
      </div>
      <label>范围
        <select id="range">
          <option value="today">今天</option>
          <option value="24h">最近 24 小时</option>
          <option value="7d">最近 7 天</option>
          <option value="30d" selected>最近 30 天</option>
          <option value="all">全部历史</option>
        </select>
      </label>
      <label>粒度
        <select id="bucket">
          <option value="hour">按小时</option>
          <option value="day" selected>按天</option>
        </select>
      </label>
      <button class="btn primary" id="refresh">刷新</button>
      <span class="msg" id="msg"></span>
    </div>
  </div>

  <div class="jump-bar" id="godEyeJumpBar">
    <a class="jump-chip" href="#concentrationCockpit" id="jmpConc">🌐 1. 去向集中度 × 供应商费率矩阵</a>
    <a class="jump-chip" href="#cacheAnatomyCockpit" id="jmpCache">⚡ 2. 缓存五层深度解剖</a>
    <a class="jump-chip" href="#contextAnatomyCockpit" id="jmpCtx">🔬 3. 上下文轮次与单次 X 光</a>
    <a class="jump-chip" href="#moneyCockpit" id="jmpMoney">💰 4. 订阅盈亏与一键止损</a>
    <a class="jump-chip" href="#rawMetricsDrawer" id="jmpRaw">📊 5. 窗口对账与原始台账</a>
    <div class="jump-right">
      <a class="btn sm primary" href="/my-models" id="jumpCanvasBtn">⚡ 去「我的模型」画布调配路由 →</a>
    </div>
  </div>

  <!-- 顶部 6 大全局总控 KPI -->
  <div class="master-strip" id="godEyeMasterStrip">
    <div class="mcard">
      <div class="mlbl"><span id="gkTotalLbl">全局总吞吐 &amp; 集中度</span><span class="pill" id="gkTotalPill">—</span></div>
      <div class="mbig" id="gkTotalBig">—</div>
      <div class="msub" id="gkTotalSub1">—</div>
      <div class="msub" id="gkTotalSub2">—</div>
    </div>
    <div class="mcard green">
      <div class="mlbl"><span id="gkUnitLbl">真金白银实付每百万单价</span><span class="pill" id="gkUnitPill">—</span></div>
      <div class="mbig" id="gkUnitBig">—</div>
      <div class="msub" id="gkUnitSub1">—</div>
      <div class="msub" id="gkUnitSub2">—</div>
    </div>
    <div class="mcard red">
      <div class="mlbl"><span id="gkWasteLbl">闲置浪费 vs 校准总回本</span><span class="pill" id="gkWastePill">—</span></div>
      <div class="mbig" id="gkWasteBig">—</div>
      <div class="msub" id="gkWasteSub1">—</div>
      <div class="msub" id="gkWasteSub2">—</div>
    </div>
    <div class="mcard cyan">
      <div class="mlbl"><span id="gkCacheLbl">实报缓存真命中率</span><span class="pill" id="gkCachePill">—</span></div>
      <div class="mbig" id="gkCacheBig">—</div>
      <div class="msub" id="gkCacheSub1">—</div>
      <div class="msub" id="gkCacheSub2">—</div>
    </div>
    <div class="mcard purple">
      <div class="mlbl"><span id="gkPeakLbl">分时错峰执行率</span><span class="pill" id="gkPeakPill">—</span></div>
      <div class="mbig" id="gkPeakBig">—</div>
      <div class="msub" id="gkPeakSub1">—</div>
      <div class="msub" id="gkPeakSub2">—</div>
    </div>
    <div class="mcard amber">
      <div class="mlbl"><span id="gkCtxLbl">跨轮历史复读 &amp; 远古尾巴</span><span class="pill" id="gkCtxPill">—</span></div>
      <div class="mbig" id="gkCtxBig">—</div>
      <div class="msub" id="gkCtxSub1">—</div>
      <div class="msub" id="gkCtxSub2">—</div>
    </div>
  </div>

  <!-- 主动省 Token 与智能错峰调度中枢（Stage 3 Active Optimizer） -->
  <section class="opt-bar" id="activeOptimizerCockpit">
    <div class="opt-top">
      <div class="opt-title">
        <span id="optCockpitTitle">⚡ 主动省 Token 与智能错峰调度引擎（Active Token Optimizer）</span>
        <span class="pill" id="optStatusBadge">—</span>
        <span class="muted" style="font-size:11.5px;font-weight:400" id="optArbitrageBanner"></span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="msg" id="optSaveMsg" style="font-size:11.5px"></span>
        <button type="button" class="btn sm primary" id="optEnableRecBtn">⚡ 一键开启推荐省钱护栏</button>
      </div>
    </div>
    <div class="opt-grid" id="optSwitchesGrid"></div>
  </section>

  <!-- 战区 ①：全局算力集中度 × 供应商费率 × 分时错峰 × 实付 $/1M 矩阵 -->
  <section class="zone zone-conc" id="concentrationCockpit">
    <div class="cockpit-head">
      <div class="cockpit-title" id="concTitle">🌐 战区一 · 全局 Token 去向集中度 × 供应商费率规则 × 真实每百万实付单价矩阵</div>
      <div class="cockpit-sub" id="concSub">打通「模型集中度 + 渠道标价/扣减倍率 + 高峰/非高峰分时占比 + 真实实付 $/1M」，一眼看穿哪条线是主力王牌、哪条线闲置贵出几十倍</div>
    </div>

    <div class="radar-grid">
      <div class="sub-panel">
        <h3><b id="unifiedModelTitle">🧠 模型集中度聚光灯（Token 到底去哪个模型了？）</b><span id="unifiedModelMeta"></span></h3>
        <div class="pareto-stack" id="unifiedModelBar"></div>
        <div id="unifiedModelList"></div>
      </div>
      <div class="sub-panel">
        <h3><b id="peakRadarTitle">⏱️ 供应商分时费率错峰雷达 &amp; &gt;200K 长上下文阶梯监控</b><span id="peakRadarMeta"></span></h3>
        <div id="peakRadarBody"></div>
      </div>
    </div>

    <div class="tablewrap">
      <table class="conc-table">
        <thead id="concMatrixHead"></thead>
        <tbody id="concMatrixRows"></tbody>
      </table>
    </div>
  </section>

  <!-- 战区 ②：Prompt 缓存五层深度解剖台 -->
  <section class="zone zone-cache" id="cacheAnatomyCockpit">
    <div class="cockpit-head">
      <div class="cockpit-title" id="cacheCockpitTitle">⚡ 战区二 · Prompt 缓存五层深度解剖台（光谱 / 五维根因 / 连击寿命 / 写入附加税 / 覆盖隔离）</div>
      <div class="cockpit-sub" id="cacheCockpitSub">不止看总命中率：拆解 1%–79% 中段动态前缀截断、5–20 分钟喝水断档 TTL 过期、换号切线冷启动税与缓存写入回本线</div>
    </div>
    <div class="integrity-banner" id="cacheIntegrityBanner">—</div>
    <div class="cache-3col">
      <div class="sub-panel">
        <h3><b id="cL1Title">① 命中完整度三段光谱</b><span id="cL1Meta"></span></h3>
        <div id="cL1Body"></div>
      </div>
      <div class="sub-panel">
        <h3><b id="cL2Title">② 未命中与破缓存五维根因</b><span id="cL2Meta"></span></h3>
        <div id="cL2Body"></div>
      </div>
      <div class="sub-panel">
        <h3><b id="cL3Title">③ 连击寿命 Streak · 写入税 · 多终端隔离</b><span id="cL3Meta"></span></h3>
        <div id="cL3Body"></div>
      </div>
    </div>
  </section>

  <!-- 战区 ③：上下文轮次阶梯 & 单次请求 X 光解剖镜 -->
  <section class="zone zone-ctx" id="contextAnatomyCockpit">
    <div class="cockpit-head">
      <div class="cockpit-title" id="ctxCockpitTitle">🔬 战区三 · 上下文轮次阶梯（1·3·5·10·20·&gt;20 轮）&amp; 单次请求 X 光解剖镜</div>
      <div class="cockpit-sub" id="ctxCockpitSub">透视任意单次请求：究竟带了多少轮历史？最近 1·3·5·10·20 轮各占多少 Token？跨轮重复块、&gt;2K 工具倾倒与僵尸 MCP 工具各占多少？</div>
    </div>

    <div class="xray-bar">
      <div style="font-weight:700;font-size:13.3px;color:#f0f6fc" id="xrayPickerTitle">🔍 单次请求上下文 X 光透视镜（支持切换「全时段多轮均值」或任意最近真实请求样本）</div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <label class="muted" style="font-size:12px" id="xraySelLabel">透视目标：</label>
        <select id="xraySelect" style="max-width:480px"></select>
      </div>
    </div>

    <div class="xray-grid">
      <div class="xray-box">
        <h3><span id="xrayLeftTitle">📏 单次请求轮次用度阶梯（最近 1 / 3 / 5 / 10 / 20 轮 vs &gt;20 轮远古历史）</span><span class="pill" id="xrayModeBadge">—</span></h3>
        <div class="xray-meta" id="xraySummaryMeta">—</div>
        <div id="xrayTurnLadder"></div>
      </div>
      <div class="xray-box">
        <h3><span id="xrayRightTitle">🗑️ 单次请求重复、破缓存与四大垃圾信息透视</span><span class="pill" id="xrayGarbageBadge">—</span></h3>
        <div id="xrayGarbageBody"></div>
      </div>
    </div>

    <!-- Stage 2 深挖三联榜：工具/MCP 吞金榜 · 思考首字等待剖析 · 429 重试破缓存归因 -->
    <div class="cache-3col" id="stage2DeepAuditGrid" style="margin-bottom:16px">
      <div class="sub-panel">
        <h3><b id="toolBoardTitle">🛠️ 工具与僵尸 MCP 吞金榜</b><span id="toolBoardMeta"></span></h3>
        <div id="toolBoardBody"></div>
      </div>
      <div class="sub-panel">
        <h3><b id="thinkWaitTitle">🧠 思考推理与首字等待剖析</b><span id="thinkWaitMeta"></span></h3>
        <div id="thinkWaitBody"></div>
      </div>
      <div class="sub-panel">
        <h3><b id="retryBustTitle">🔄 429 拥堵 / 跨号重试破缓存链</b><span id="retryBustMeta"></span></h3>
        <div id="retryBustBody"></div>
      </div>
    </div>

    <div class="waste-head" style="margin-top:4px">
      <span id="depthTableTitle">📈 会话轮数 vs Token 雪球爆炸规律（实测不同对话轮数下的单次开销、膨胀比与真实缓存命中）</span>
      <span class="muted" style="font-weight:400;font-size:11.5px" id="depthTableHint">超过 15–20 轮后立即 /compact 或新开会话，可直接斩断 O(N²) 历史包袱</span>
    </div>
    <div class="tablewrap">
      <table>
        <thead id="depthBucketHead"></thead>
        <tbody id="depthBucketRows"></tbody>
      </table>
    </div>
  </section>

  <!-- 战区 ④：资金来源回本红黑榜、出口归因与一键止损行动单 -->
  <section class="zone zone-money" id="moneyCockpit">
    <div class="cockpit-head">
      <div class="cockpit-title" id="cockpitTitle">💰 战区四 · 订阅回本红黑榜、客户端归因与一键止损行动单</div>
      <div class="cockpit-sub" id="cockpitSub">把包月沉没费、Google 官方赠金、按量现金、客户端消耗合在一张校准总账里对账，直接在页内补套餐或跳转画布调顺位</div>
    </div>

    <div class="calib-banner" id="moneyCalibBanner" hidden></div>

    <div class="waste-box" id="wasteSection">
      <div class="waste-head">
        <span id="wasteHeadTitle">🔍 浪费体检与一键止损清单（按金额影响排序）</span>
        <span class="muted" id="wasteHeadMeta" style="font-weight:400;font-size:12px"></span>
      </div>
      <div class="waste-grid" id="wasteGrid"></div>
    </div>

    <div class="flow-grid" id="moneyFlowSection">
      <div class="flow-col">
        <h3><b id="flowCol1Title">① 钱从哪来 · 各渠道实付 vs 校准产出盈亏</b><span id="flowCol1Meta"></span></h3>
        <div id="flowSources"></div>
      </div>
      <div class="flow-col">
        <h3><b id="flowCol2Title">② 出口统一 · 被哪个软件吃掉的</b><span id="flowCol2Meta"></span></h3>
        <div id="flowClients"></div>
      </div>
      <div class="flow-col">
        <h3><b id="flowCol3Title">③ 模型统一 · 按校准算力价值排行</b><span id="flowCol3Meta"></span></h3>
        <div id="flowModels"></div>
      </div>
    </div>
  </section>

  <!-- 战区 ⑤：可折叠原始台账、窗口对账与速度分布明细 -->
  <details class="raw-drawer" id="rawMetricsDrawer">
    <summary>
      <span id="techDividerTitle">📊 战区五 · 展开查看：7天/5h 窗口额度对账 · 输出速度分位 · 30天日历堆叠 · 原始供应商/账号/客户端明细表</span>
      <span class="pill" id="rawDrawerPill">点击展开 / 收起明细 ▾</span>
    </summary>

    <div class="cards">
      <div class="card">
        <div class="lbl"><span>总 Token</span><span class="pill" id="tokenRows">—</span></div>
        <div class="big" id="totalTokens">—</div>
        <div class="sub" id="totalSub">输入 — / 输出 —</div>
        <div class="sub" id="totalPrev"></div>
        <svg class="spark" id="sparkTotal" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </div>
      <div class="card purple">
        <div class="lbl"><span>校准参考价值</span><span class="pill">已知单价</span></div>
        <div class="big" id="totalCost">—</div>
        <div class="sub" id="costSub">不含订阅费 / 税费</div>
        <div class="sub" id="costPrev"></div>
        <svg class="spark" id="sparkCost" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </div>
      <div class="card cyan">
        <div class="lbl"><span>缓存命中</span><span class="pill" id="cachePill">—</span></div>
        <div class="big" id="cacheHit">—</div>
        <div class="sub" id="cacheSub">缓存读取 —</div>
        <svg class="spark" id="sparkCache" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </div>
      <div class="card green">
        <div class="lbl"><span>活跃账号 / 模型</span><span class="pill" id="reqPill">—</span></div>
        <div class="big" id="active">—</div>
        <div class="sub" id="activeSub">连接数 —</div>
        <svg class="spark" id="sparkReq" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </div>
      <div class="card">
        <div class="lbl"><span id="speedLabel">平均输出速度</span><span class="pill" id="speedPill">—</span></div>
        <div class="big" id="speed">—</div>
        <div class="sub" id="speedSub">输出 Token / 完整耗时（含等待）</div>
      </div>
    </div>

    <section id="quotaSection" hidden>
      <h2 id="quotaTitle">订阅额度对账</h2>
      <div id="quotaCards"></div>
      <p class="note" id="quotaNote"></p>
    </section>

    <section id="meterSection" hidden>
      <h2 id="meterTitle">各订阅实测额度 · 自费比对</h2>
      <p class="note"><span class="verdict" id="meterVerdict"></span></p>
      <ul class="advice" id="adviceList"></ul>
      <div class="tablewrap"><table><thead id="meterHead"></thead><tbody id="meterRows"></tbody></table></div>
      <details style="margin-top:8px"><summary class="muted" id="meterDetailSum">逐账号窗口明细</summary>
        <div class="tablewrap" style="margin-top:6px"><table><thead id="meterAccHead"></thead><tbody id="meterAccRows"></tbody></table></div>
      </details>
      <p class="note" id="meterNote"></p>
    </section>

    <section id="dailySection" hidden>
      <h2><span id="dailyTitle">最近 30 天每天用了谁</span> <a class="btn" id="dailyCsv" href="/api/tokens/daily.csv?days=30" download style="font-size:12px;margin-left:8px">导出 CSV</a></h2>
      <div class="card"><div id="dailyLegend" class="muted" style="font-size:12px;margin-bottom:6px"></div><div id="dailyChart"></div></div>
    </section>

    <section id="valueSection">
      <h2 id="valueTitle">供应商性价比</h2>
      <p class="note" id="valueVerdict"></p>
      <div class="tablewrap"><table><thead id="valueHead"></thead><tbody id="valueRows"></tbody></table></div>
      <p class="note" id="valueNote"></p>
    </section>

    <section id="speedAnalysis">
      <h2 id="analysisTitle">输出速度分析</h2>
      <div class="filters">
        <label><span id="analysisModelLabel">模型 / 供应商</span> <select id="analysisModel"><option value="">全部</option></select></label>
        <label><span id="analysisMinLabel">最少输出 Token</span> <select id="analysisMin"><option value="100" selected>100</option><option value="0">0</option><option value="500">500</option></select></label>
      </div>
      <p class="note" id="analysisScope"></p>
      <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr))">
        <div class="card"><div id="analysisMedianLabel" class="lbl"></div><div id="analysisMedian" class="big">—</div><div id="analysisSpread" class="sub"></div></div>
        <div class="card"><div id="analysisSlowLabel" class="lbl"></div><div id="analysisSlow" class="big">—</div><div id="analysisSlowCount" class="sub"></div></div>
        <div class="card"><div id="analysisWaitLabel" class="lbl"></div><div id="analysisWait" class="big">—</div><div id="analysisWaitCount" class="sub"></div></div>
        <div class="card"><div class="lbl" id="contentWaitLabel"></div><div class="big" id="contentWait">—</div><div class="sub" id="contentSamples"></div></div>
        <div class="card"><div class="lbl" id="generationLabel"></div><div class="big" id="generationSpeed">—</div><div class="sub" id="generationSamples"></div></div>
        <div class="card"><div id="analysisRetryLabel" class="lbl"></div><div id="analysisRetry" class="big">—</div><div id="analysisRetryCount" class="sub"></div></div>
      </div>
      <p id="analysisInsight" class="note"></p>
      <div class="split">
        <div class="card"><h2 id="distributionTitle" style="margin-top:0"></h2><div id="speedDistribution" class="rhythm"></div><div class="rhythm-labels"><span>&lt;20</span><span>20–50</span><span>50–100</span><span>100–150</span><span>≥150 tokens/s</span></div></div>
        <div class="card"><h2 id="speedTrendTitle" style="margin-top:0"></h2><div id="speedTrend" class="chart"></div></div>
      </div>
      <h2 id="speedCompareTitle"></h2>
      <div class="tablewrap"><table><thead id="speedCompareHead"></thead><tbody id="speedCompareRows"></tbody></table></div>
      <h2 id="slowRequestsTitle"></h2>
      <div class="tablewrap"><table><thead id="slowRequestsHead"></thead><tbody id="slowRequestsRows"></tbody></table></div>
    </section>

    <div class="split" style="margin-top:16px">
      <div class="card">
        <h2 style="margin-top:0">活跃度 <span class="muted" id="heatMeta"></span></h2>
        <div class="heatmap" id="heatmap"></div>
        <div class="heat-legend"><span id="heatLess">少</span><i class="heat"></i><i class="heat l1"></i><i class="heat l2"></i><i class="heat l3"></i><i class="heat l4"></i><span id="heatMore">多</span><span id="heatLegend" style="margin-left:auto"></span></div>
      </div>
      <div class="card">
        <h2 style="margin-top:0">24 小时节奏 <span class="muted" id="rhythmMeta"></span></h2>
        <div class="rhythm" id="rhythm"></div>
        <div class="rhythm-labels"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>
      </div>
    </div>

    <h2>供应商消费 <span class="muted" id="providerMeta"></span></h2>
    <div class="tablewrap">
      <table>
        <thead><tr><th>供应商</th><th>连接数</th><th>输入</th><th>输出</th><th>缓存读</th><th>总 Token</th><th>占比</th><th>估算支出</th></tr></thead>
        <tbody id="providerRows"></tbody>
      </table>
    </div>

    <div class="split">
      <div>
        <h2>账号消费排行 <span class="muted" id="accountMeta"></span></h2>
        <div class="tablewrap">
          <table>
            <thead><tr><th>账号</th><th>供应商</th><th>连接数</th><th>总 Token</th><th>占比</th></tr></thead>
            <tbody id="accountRows"></tbody>
          </table>
        </div>
      </div>
      <div>
        <h2>模型消费排行 <span class="muted" id="modelMeta"></span></h2>
        <div class="tablewrap">
          <table>
            <thead><tr><th>模型</th><th>供应商</th><th>连接数</th><th>总 Token</th><th>缓存命中</th><th id="speedColumn">输出速度</th><th>估算支出</th></tr></thead>
            <tbody id="modelRows"></tbody>
          </table>
        </div>
      </div>
    </div>

    <h2>Token 趋势 <span class="muted" id="trendMeta"></span></h2>
    <div class="card chart" id="trend"></div>

    <h2>接入（客户端）消费</h2>
    <div class="tablewrap">
      <table>
        <thead><tr><th>客户端</th><th>连接数</th><th>有 usage</th><th>总 Token</th><th>占比</th></tr></thead>
        <tbody id="clientRows"></tbody>
      </table>
    </div>
  </details>

  <div class="note">
    Token 口径：input 为未命中缓存的输入，cacheRead 为命中缓存的输入，output 为输出；total = input + cacheRead + cacheWrite + output。
    流式翻译优先使用上游返回的用量；历史未请求 stream usage 的本地估算记录已与实报缓存子集严格隔离，绝不混入破缓存浪费，并在算力价值评估中按同渠道实测命中率自动校准。
    <span id="speedNote"></span>
  </div>
  <footer id="foot">OpenSelect · Token 统计 · 每 15 秒自动刷新</footer>
</main>
<div id="chartTip" class="chart-tip" role="tooltip" hidden></div>
<script>
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c];}); }
function num(n){ return (n==null||isNaN(n))?"0":Number(n).toLocaleString("zh-CN"); }
function fmtTok(n){ n=Number(n)||0; if(n>=1e9) return (n/1e9).toFixed(2)+"B"; if(n>=1e6) return (n/1e6).toFixed(2)+"M"; if(n>=1e3) return (n/1e3).toFixed(1)+"K"; return String(Math.round(n)); }
function fmtUsd(n){ if(n==null||!isFinite(n)) return "—"; return "$"+Number(n).toFixed(2); }
function fmtUnitUsd(n){ if(n==null||!isFinite(n)) return "—"; if(n===0) return "$0"; if(n<0.01) return "$"+Number(n).toFixed(4); if(n<1) return "$"+Number(n).toFixed(3); return "$"+Number(n).toFixed(2); }
function pct(p){ return (p==null||!isFinite(p))?"—":(p*100).toFixed(1)+"%"; }
function fmtT(ts){ if(!ts) return "—"; var d=new Date(ts); return d.toLocaleString("zh-CN",{hour12:false,month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}); }
function short(s,n){ s=String(s||""); return s.length>n?s.slice(0,n-1)+"…":s; }
function providerLabel(p){ return {"opencode-go":"OpenCode Go","zai":"Z.ai","minimax":"MiniMax","deepseek":osT("DeepSeek 官方","DeepSeek official"),"deepseek-api":osT("DeepSeek 官方","DeepSeek official"),"commandcode":"Command Code","ollama":"Ollama Cloud","opendesign":"OpenDesign","chatgpt":osT("ChatGPT 订阅","ChatGPT"),"zen":osT("Zen 免费","Zen free"),"google-api":osT("Google 官方","Google official"),"google":osT("Google 官方","Google official"),"anthropic":"Anthropic","openai":"OpenAI","xai":"xAI","unknown":osT("未标记","Unknown")}[p]||p||osT("未标记","Unknown"); }
function providerColor(p){ return {"opencode-go":"#4c8dff","zai":"#36d6c3","minimax":"#a879ff","deepseek":"#f0883e","deepseek-api":"#f0883e","commandcode":"#f778ba","ollama":"#3fb950","opendesign":"#d29922","chatgpt":"#10a37f","google-api":"#4285f4","google":"#4285f4","zen":"#8b98a9","unknown":"#8b98a9"}[p]||"#8b98a9"; }
function clientLabel(c){ return {"opencode":"OpenCode","claude-code":"Claude Code","anthropic-compat":osT("Anthropic 兼容端","Anthropic-compat"),"openai-compat":osT("OpenAI 兼容端","OpenAI-compat"),"openai-responses":osT("Codex / Responses","Codex / Responses"),"codex":"Codex","cursor":"Cursor","gemini-cli":"Gemini CLI","unknown":osT("未标记客户端","Unknown client")}[c]||c||osT("未标记","Unknown"); }
function empty(cols){ return '<tr><td colspan="'+cols+'" class="muted">'+osT('暂无数据','No data')+'</td></tr>'; }
function cardSpark(id, rows, key){
  var el=document.getElementById(id); if(!el) return;
  var vals=(rows||[]).map(function(r){return Number(r[key])||0;});
  if(vals.length<2){ el.innerHTML=""; return; }
  var max=Math.max.apply(null,vals.concat([1])), w=240,h=34,step=w/(vals.length-1);
  var pts=vals.map(function(v,i){return (i*step).toFixed(1)+","+(h-2-(v/max)*(h-6)).toFixed(1);}).join(" ");
  el.innerHTML='<polyline fill="none" stroke="#4c8dff" stroke-width="1.6" points="'+pts+'" opacity="0.95"></polyline>';
}
function dayKey(d){
  var y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,"0"), day=String(d.getDate()).padStart(2,"0");
  return y+"-"+m+"-"+day;
}
document.getElementById("heatLess").textContent=osT("少","Less");
document.getElementById("heatMore").textContent=osT("多","More");
function renderHeatmap(rows){
  var el=document.getElementById("heatmap"), meta=document.getElementById("heatMeta"), legend=document.getElementById("heatLegend");
  if(!el) return;
  var map={}; (rows||[]).forEach(function(r){ map[r.bucket]=r; });
  var today=new Date(); today.setHours(0,0,0,0);
  var end=new Date(today); end.setDate(end.getDate()+(6-end.getDay()));
  var start=new Date(end); start.setDate(start.getDate()-90);
  var cells=[], max=0, total=0;
  for(var i=0;i<91;i++){
    var d=new Date(start); d.setDate(start.getDate()+i);
    var future=d>today;
    var k=dayKey(d), r=map[k]||{totalTokens:0,requests:0};
    if(!future){ max=Math.max(max, Number(r.totalTokens)||0); total+=Number(r.totalTokens)||0; }
    cells.push({k:k,v:future?0:Number(r.totalTokens)||0,req:future?0:Number(r.requests)||0,future:future});
  }
  el.innerHTML=cells.map(function(c){
    var lv=c.v===0?0:Math.min(4,Math.max(1,Math.ceil(c.v/Math.max(1,max)*4)));
    var tip=c.k+(c.future?osT(' · 未来',' · future'):' · '+num(c.v)+' tokens · '+num(c.req)+osT(' 次请求',' requests'));
    return '<span class="heat '+(c.future?'future ':'')+'l'+lv+'"'+(c.future?'':' data-chart-tip="'+esc(tip)+'" tabindex="0" role="img" aria-label="'+esc(tip)+'"')+'></span>';
  }).join("");
  meta.textContent=osT(" · 91 天 · "," · 91 days · ")+fmtTok(total)+" tokens";
  if(legend) legend.textContent=osT("峰值 ","Peak ")+fmtTok(max);
}
function renderRhythm(rows){
  var el=document.getElementById("rhythm"), meta=document.getElementById("rhythmMeta");
  if(!el) return;
  var hours=new Array(24).fill(0), reqs=new Array(24).fill(0);
  (rows||[]).forEach(function(r){
    var h=Number(String(r.bucket||"").slice(-5,-3));
    if(h>=0&&h<24){ hours[h]+=Number(r.totalTokens)||0; reqs[h]+=Number(r.requests)||0; }
  });
  var max=Math.max.apply(null,hours.concat([1]));
  el.innerHTML=hours.map(function(v,i){
    var h=Math.round((v/max)*100);
    var start=String(i).padStart(2,"0")+":00", end=String((i+1)%24).padStart(2,"0")+":00";
    var tip=start+"–"+end+osT("（本地时间）"," (local time)")+" · "+num(v)+" tokens · "+num(reqs[i])+osT(" 次请求"," requests");
    return '<span class="rb" data-chart-tip="'+esc(tip)+'" tabindex="0" role="img" aria-label="'+esc(tip)+'"><span class="rf" style="height:'+Math.max(2,h)+'%"></span></span>';
  }).join("");
  var peak=hours.indexOf(Math.max.apply(null,hours));
  meta.textContent=osT(" · 峰值 "," · Peak ")+String(peak).padStart(2,"0")+":00 · "+fmtTok(hours[peak]);
}
function renderTrend(rows){
  var el=document.getElementById("trend");
  if(!rows||!rows.length){ el.innerHTML='<div class="empty">'+osT('暂无 Token 数据 —— 先发一条请求，usage 会写入台账','No token data yet. Send a request to record usage.')+'</div>'; return; }
  var max=Math.max.apply(null,rows.map(function(r){return Number(r.totalTokens)||0;}).concat([1]));
  var w=1000,h=220,padL=48,padR=18,padT=14,padB=30, innerW=w-padL-padR, innerH=h-padT-padB;
  var bw=Math.max(2,innerW/rows.length*0.62);
  var bars=rows.map(function(r,i){
    var v=Number(r.totalTokens)||0, bh=(v/max)*innerH, x=padL+(i+0.5)*(innerW/rows.length)-bw/2, y=padT+innerH-bh;
    var tip=String(r.bucket||"")+osT("（本地时间）"," (local time)")+" · "+num(v)+" tokens · "+num(r.requests)+osT(" 次请求"," requests");
    var hitX=padL+i*(innerW/rows.length), hitW=innerW/rows.length;
    return '<g data-chart-tip="'+esc(tip)+'" tabindex="0" role="img" aria-label="'+esc(tip)+'"><rect x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+Math.max(0,bh).toFixed(1)+'" rx="3" fill="url(#barGrad)"></rect><rect x="'+hitX.toFixed(1)+'" y="'+padT+'" width="'+hitW.toFixed(1)+'" height="'+innerH+'" fill="transparent" pointer-events="all"></rect></g>';
  }).join("");
  var grid="";
  for(var g=0;g<=4;g++){ var gy=padT+innerH-(innerH*g/4); var gv=Math.round(max*g/4); grid+='<line x1="'+padL+'" y1="'+gy+'" x2="'+(w-padR)+'" y2="'+gy+'" stroke="#223047" stroke-width="1" stroke-dasharray="3 5"></line><text x="'+(padL-8)+'" y="'+(gy+3)+'" fill="#8b98a9" font-size="10" text-anchor="end">'+fmtTok(gv)+'</text>'; }
  var step=Math.max(1,Math.ceil(rows.length/8));
  var labels=rows.map(function(r,i){ if(i%step!==0 && i!==rows.length-1) return ""; var x=padL+(i+0.5)*(innerW/rows.length); return '<text x="'+x.toFixed(1)+'" y="'+(h-8)+'" fill="#8b98a9" font-size="10" text-anchor="middle">'+esc(r.bucket.slice(5))+'</text>'; }).join("");
  el.innerHTML='<svg viewBox="0 0 1000 220" preserveAspectRatio="none"><defs><linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4c8dff"/><stop offset="1" stop-color="#1e5eff"/></linearGradient></defs>'+grid+bars+labels+'</svg>';
}
var chartTip=document.getElementById("chartTip");
function positionChartTip(x,y){
  var margin=8, left=Math.min(x+14,window.innerWidth-chartTip.offsetWidth-margin), top=Math.min(y+14,window.innerHeight-chartTip.offsetHeight-margin);
  chartTip.style.left=Math.max(margin,left)+"px";
  chartTip.style.top=Math.max(margin,top)+"px";
}
function showChartTip(target,x,y){
  chartTip.textContent=target.getAttribute("data-chart-tip")||"";
  chartTip.hidden=false;
  var rect=target.getBoundingClientRect();
  positionChartTip(x==null?rect.left+rect.width/2:x,y==null?rect.top:y);
}
document.querySelectorAll("#heatmap,#rhythm,#trend,#speedDistribution,#speedTrend").forEach(function(chart){
  chart.addEventListener("pointerover",function(e){var t=e.target.closest("[data-chart-tip]");if(t&&chart.contains(t)) showChartTip(t,e.clientX,e.clientY);});
  chart.addEventListener("pointermove",function(e){if(!chartTip.hidden) positionChartTip(e.clientX,e.clientY);});
  chart.addEventListener("pointerout",function(e){var t=e.target.closest("[data-chart-tip]");if(t&&(!e.relatedTarget||!t.contains(e.relatedTarget))) chartTip.hidden=true;});
  chart.addEventListener("focusin",function(e){var t=e.target.closest("[data-chart-tip]");if(t) showChartTip(t);});
  chart.addEventListener("focusout",function(){chartTip.hidden=true;});
  chart.addEventListener("click",function(e){var t=e.target.closest("[data-chart-tip]");if(t) showChartTip(t,e.clientX,e.clientY);});
});
document.addEventListener("keydown",function(e){if(e.key==="Escape") chartTip.hidden=true;});
var speedData=null;
function speedValue(v){return v==null?"—":Number(v).toFixed(1);}
function speedSeconds(v){return v==null?"—":(v/1000).toFixed(1)+" s";}
function renderSpeedAnalysis(){
  if(!speedData) return;
  var select=document.getElementById("analysisModel"), chosen=select.value, groups=speedData.byModel||[];
  select.innerHTML='<option value="">'+osT("全部模型","All models")+'</option>'+groups.map(function(g){return '<option value="'+esc(g.key)+'">'+esc(providerLabel(g.provider)+" / "+g.model)+'</option>';}).join("");
  select.value=chosen;
  if(select.selectedIndex<0) select.value="";
  var selected=groups.find(function(g){return g.key===select.value;});
  var a=selected||speedData.overall;
  var labels={analysisTitle:osT("输出速度分析","Output speed analysis"),analysisModelLabel:osT("模型 / 供应商","Model / provider"),analysisMinLabel:osT("最少输出 Token","Minimum output tokens"),analysisMedianLabel:osT("速度中位数","Median speed"),analysisSlowLabel:osT("慢请求比例（<20 tokens/s）","Slow requests (<20 tokens/s)"),analysisWaitLabel:osT("响应前等待中位数","Median response wait"),analysisRetryLabel:osT("发生重试的请求","Requests with retries"),distributionTitle:osT("速度分布 · 悬停查看请求数","Speed distribution · Hover for counts"),speedTrendTitle:osT("速度趋势 · tokens/s","Speed over time · tokens/s"),speedCompareTitle:osT("模型 / 供应商速度对比","Speed by model / provider"),slowRequestsTitle:osT("最近慢请求 · 最多 20 条","Recent slow requests · Up to 20")};
  Object.keys(labels).forEach(function(id){document.getElementById(id).textContent=labels[id];});
  document.getElementById("analysisScope").textContent=osT("跟随上方时间范围；完整成功响应、上游真实用量，输出 ≥ ","Uses the time range above; completed successful requests with provider-reported usage, output ≥ ")+speedData.minimumOutput+osT(" Token。速度含等待和重试，不能当作模型纯生成速度。"," tokens. Speed includes waiting and retries, not pure model generation speed.")+osT(" 当前样本："," Samples: ")+num(a.samples)+osT("；未满足条件或历史缺少耗时的记录不参与。","; incomplete measurements and older records are excluded.");
  document.getElementById("analysisMedian").textContent=speedValue(a.median)+" tokens/s";
  document.getElementById("analysisSpread").textContent="P10 "+speedValue(a.p10)+" / P90 "+speedValue(a.p90)+" tokens/s";
  document.getElementById("analysisSlow").textContent=pct(a.slowShare);
  document.getElementById("analysisSlowCount").textContent=num(a.slowCount)+" / "+num(a.samples)+osT(" 次请求"," requests");
  document.getElementById("analysisWait").textContent=speedSeconds(a.medianWaitMs);
  document.getElementById("analysisWaitCount").textContent=num(a.waitSamples)+osT(" 个等待时间样本（首批响应）"," wait samples (initial response)");
  document.getElementById("contentWaitLabel").textContent=osT("首个内容等待","Time to first content");
  document.getElementById("generationLabel").textContent=osT("流式输出阶段速度中位数","Median streaming output speed");
  document.getElementById("contentWait").textContent=speedSeconds(a.medianFirstContentMs);
  document.getElementById("generationSpeed").textContent=speedValue(a.medianGenerationSpeed)+" tokens/s";
  document.getElementById("contentSamples").textContent=num(a.contentTimingSamples||0)+osT(" 个实测样本；历史未知"," measured samples; older records unknown");
  document.getElementById("generationSamples").textContent=num(a.generationSamples||0)+osT(" 个样本；首末内容间隔"," samples; first-to-last content interval");
  document.getElementById("analysisRetry").textContent=a.samples?pct(a.retryCount/a.samples):"—";
  document.getElementById("analysisRetryCount").textContent=num(a.retryCount)+" / "+num(a.samples)+osT(" 次请求；重试耗时中位数 "," requests; median retry time ")+speedSeconds(a.medianRetryMs);
  document.getElementById("analysisInsight").textContent=!a.samples?osT("暂无符合条件的速度数据；新请求完成后会自动更新。","No matching speed measurements yet; updates as requests finish."):a.slowCount?osT("慢请求中，响应前等待占总耗时 ","For slow requests, initial waiting accounts for ")+pct(a.slowWaitShare)+osT("；其中 ","; ")+num(a.slowRetryCount)+osT(" 次发生重试。等待可能含网络、排队、预处理和故障切换，现有数据不能确定具体上游线路。"," had retries. Waiting can include network, queuing, preprocessing and failover; these measurements cannot identify the internal upstream route."):osT("当前筛选没有低于 20 tokens/s 的请求。","No requests below 20 tokens/s in this selection.");
  var maxCount=Math.max.apply(null,a.histogram.map(function(b){return b.count;}).concat([1]));
  document.getElementById("speedDistribution").innerHTML=a.histogram.map(function(b){
    var label=b.max==null?"≥"+b.min:b.min+"–"+b.max, tip=label+" tokens/s · "+num(b.count)+osT(" 次请求"," requests")+" · "+pct(a.samples?b.count/a.samples:0);
    return '<span class="rb" tabindex="0" role="img" aria-label="'+esc(tip)+'" data-chart-tip="'+esc(tip)+'"><span class="rf" style="height:'+Math.max(2,b.count/maxCount*100)+'%"></span></span>';
  }).join("");
  var trend=a.trend||[], maxSpeed=Math.max.apply(null,trend.map(function(t){return t.tokensPerSecond;}).concat([1]));
  document.getElementById("speedTrend").innerHTML=!trend.length?'<div class="empty">'+osT("暂无数据","No data")+'</div>':'<svg viewBox="0 0 1000 220" preserveAspectRatio="none">'+[0,1,2].map(function(i){var y=180-i*75;return '<text x="45" y="'+y+'" fill="#8b98a9" font-size="12" text-anchor="end">'+speedValue(maxSpeed*i/2)+'</text><line x1="55" y1="'+y+'" x2="990" y2="'+y+'" stroke="#223047"/>';}).join("")+trend.map(function(t,i){
    var w=935/trend.length,x=55+i*w,h=t.tokensPerSecond/maxSpeed*150,tip=fmtT(t.ts)+" · "+speedValue(t.tokensPerSecond)+" tokens/s · "+num(t.samples)+osT(" 个样本"," samples");
    return '<g tabindex="0" role="img" aria-label="'+esc(tip)+'" data-chart-tip="'+esc(tip)+'"><rect x="'+(x+w*.2)+'" y="'+(180-h)+'" width="'+(w*.6)+'" height="'+h+'" fill="#4c8dff" rx="2"/><rect x="'+x+'" y="20" width="'+w+'" height="160" fill="transparent"/>'+(i===0||i===trend.length-1?'<text x="'+(x+w/2)+'" y="210" fill="#8b98a9" font-size="12" text-anchor="middle">'+esc(fmtT(t.ts))+'</text>':"")+'</g>';
  }).join("")+'</svg>';
  document.getElementById("speedCompareHead").innerHTML="<tr>"+[osT("模型 / 供应商","Model / provider"),osT("样本","Samples"),osT("中位数 tokens/s","Median tokens/s"),"P10 / P90",osT("慢请求比例","Slow share"),osT("等待中位数","Median wait"),osT("重试比例","Retry share")].map(function(v){return "<th>"+v+"</th>";}).join("")+"</tr>";
  var compared=selected?[selected]:groups;
  document.getElementById("speedCompareRows").innerHTML=compared.map(function(g){return "<tr><td>"+esc(g.model)+"<br><span class=muted>"+esc(providerLabel(g.provider))+"</span></td><td>"+num(g.samples)+"</td><td>"+speedValue(g.median)+"</td><td>"+speedValue(g.p10)+" / "+speedValue(g.p90)+"</td><td>"+pct(g.slowShare)+"</td><td>"+speedSeconds(g.medianWaitMs)+"</td><td>"+pct(g.samples?g.retryCount/g.samples:null)+"</td></tr>";}).join("")||empty(7);
  document.getElementById("slowRequestsHead").innerHTML="<tr>"+[osT("时间","Time"),osT("模型 / 供应商","Model / provider"),"tokens/s",osT("输出 Token","Output tokens"),osT("总耗时","Total time"),osT("响应前等待","Initial wait"),osT("重试耗时","Retry time"),osT("尝试次数","Attempts")].map(function(v){return "<th>"+v+"</th>";}).join("")+"</tr>";
  document.getElementById("slowRequestsRows").innerHTML=a.slowRequests.map(function(s){return "<tr><td>"+esc(fmtT(s.ts))+"</td><td>"+esc(s.model)+"<br><span class=muted>"+esc(providerLabel(s.provider))+"</span></td><td>"+speedValue(s.tokensPerSecond)+"</td><td>"+num(s.outputTokens)+"</td><td>"+speedSeconds(s.durationMs)+"</td><td>"+speedSeconds(s.waitMs)+"</td><td>"+speedSeconds(s.retryMs)+"</td><td>"+num(s.attempts)+"</td></tr>";}).join("")||empty(8);
}
document.getElementById("analysisModel").addEventListener("change",renderSpeedAnalysis);
document.getElementById("analysisMin").addEventListener("change",load);
function renderValue(v){
  v=v||{rows:[]};
  var days=v.periodDays||0;
  document.getElementById("valueTitle").textContent=osT("供应商性价比 · 花多少钱、产出多少 Token","Provider value · What you paid vs tokens produced");
  document.getElementById("valueHead").innerHTML='<tr><th>'+[osT("供应商 / 套餐","Provider / plan"),osT("本时段花费","Cost in range"),osT("请求","Requests"),osT("输出 Token","Output tokens"),osT("总 Token（含缓存）","Total tokens (incl. cache)"),osT("每百万输出 Token 花费","Cost per 1M output"),osT("每百万总 Token 花费","Cost per 1M total"),osT("按量等价 / 值回倍数","Pay-as-you-go value / multiple"),osT("输出速度","Output speed"),osT("错误率","Error rate")].join('</th><th>')+'</th></tr>';
  var bill=function(r){
    if(r.billing==="free") return osT("免费","Free");
    if(r.billing==="payg") return osT("按量付费","Pay as you go");
    if(r.unpricedAccounts.length) return '<span class="bad">'+osT("未设置套餐：","Plan not set: ")+esc(r.unpricedAccounts.join("、"))+'</span>';
    return esc(r.plans.join(" + "))+' · $'+Number(r.monthlyUsd||0).toFixed(0)+osT("/月","/mo");
  };
  var usd4=function(n){ if(n==null||!isFinite(n)) return "—"; return n<0.1?"$"+n.toFixed(4):"$"+n.toFixed(2); };
  document.getElementById("valueRows").innerHTML=(v.rows||[]).map(function(r){
    var bestOut=r.provider===v.bestByOutput, bestTot=r.provider===v.bestByTotal;
    var mult=r.valueMultiple==null?"—":r.valueMultiple.toFixed(1)+"×";
    var err=r.requests?r.errors/r.requests:null;
    return '<tr><td><span class="dot" style="background:'+providerColor(r.provider)+'"></span><b>'+esc(providerLabel(r.provider))+'</b><br><span class="muted">'+bill(r)+'</span></td>'
      +'<td class="mono">'+fmtUsd(r.periodCostUsd)+'</td><td>'+num(r.requests)+'</td><td class="mono">'+fmtTok(r.outputTokens)+'</td><td class="mono">'+fmtTok(r.totalTokens)+'</td>'
      +'<td class="mono'+(bestOut?' best':'')+'">'+usd4(r.costPerMOutput)+(bestOut?' ★':'')+'</td>'
      +'<td class="mono'+(bestTot?' best':'')+'">'+usd4(r.costPerMTotal)+(bestTot?' ★':'')+'</td>'
      +'<td class="mono">'+fmtUsd(r.apiValueUsd)+' / '+mult+'</td>'
      +'<td class="mono">'+(r.outputTokensPerSecond==null?"—":r.outputTokensPerSecond.toFixed(1)+" tokens/s")+'</td><td>'+pct(err)+'</td></tr>';
  }).join("")||empty(10);
  var name=function(p){return p?providerLabel(p):"—";};
  var row=function(p){return (v.rows||[]).filter(function(r){return r.provider===p;})[0];};
  var verdict="";
  if(v.bestByOutput){
    var b=row(v.bestByOutput);
    verdict=osT("本时段产出最便宜：","Cheapest output in range: ")+'<b class="best">'+esc(name(v.bestByOutput))+"</b>"+osT("，每百万输出 Token ",", ")+usd4(b.costPerMOutput)+osT(""," per 1M output tokens");
    if(v.bestByTotal&&v.bestByTotal!==v.bestByOutput) verdict+=osT("；按总 Token（含缓存）算最便宜："," ; cheapest by total tokens (incl. cache): ")+"<b>"+esc(name(v.bestByTotal))+"</b>";
    var idle=(v.rows||[]).filter(function(r){return r.billing==="subscription"&&r.requests===0&&r.monthlyUsd;});
    if(idle.length) verdict+=osT("。付了月费但本时段没用：",". Paid but unused in range: ")+idle.map(function(r){return esc(name(r.provider));}).join("、");
  } else verdict=osT("本时段还没有可计算成本的用量。","No priced usage in this range yet.");
  document.getElementById("valueVerdict").innerHTML='<span class="verdict">'+verdict+'</span>';
  document.getElementById("valueNote").textContent=osT("订阅费按已启用账号的套餐月费 ÷ 30 × 本时段天数（","Subscriptions: monthly fee of enabled accounts ÷ 30 × days in range (")+days.toFixed(days<2?2:1)+osT(" 天）分摊，不管用没用都在付；OpenDesign 这类按 7 天窗口发额度的套餐，按本时段实际烧掉的额度占每月总额度的比例折算月费；按量付费取官方单价算出的费用。"," days), whether used or not; window-quota plans are charged by share of monthly credits burned; pay-as-you-go uses official unit prices.");
}
function renderQuotas(list){
  list=list||[];
  var sec=document.getElementById("quotaSection");
  sec.hidden=!list.length; if(!list.length) return;
  document.getElementById("quotaTitle").textContent=osT("订阅额度对账 · 本周期用了多少、还剩多少、和官方说的是否一致","Subscription quota · used, left, and whether it matches the official terms");
  var u=function(n){return n==null||!isFinite(n)?"—":"$"+n.toFixed(2);};
  var d=function(ts){return new Date(ts).toLocaleString(undefined,{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});};
  var bar=function(used,total){var p=total>0?Math.min(1,used/total):1;return '<div class="qbar"><i style="width:'+(p*100).toFixed(1)+'%"></i></div>';};
  document.getElementById("quotaCards").innerHTML=list.map(function(q){
    var o=q.official, w=q.window, left=Math.max(0,q.windowEnd-Date.now());
    var resetIn=Math.floor(left/86400000)+osT(" 天 "," d ")+Math.floor(left%86400000/3600000)+osT(" 小时"," h");
    var status=q.exhaustedAt!=null
      ? '<span class="bad">'+osT("已用尽（上游返回额度不足）","Exhausted (upstream says out of quota)")+'</span> · '+osT("用尽于 ","at ")+esc(d(q.exhaustedAt))
      : (o.exhausted?'<span class="bad">'+osT("按官方规则已用尽","Exhausted by official terms")+'</span>':'<span class="ok">'+osT("可用","Available")+'</span>');
    var lines=[];
    lines.push('<div class="qrow"><b>'+osT("本周期","This window")+'</b> '+esc(d(q.windowStart))+' → '+esc(d(q.windowEnd))+' · '+osT("还有 ","resets in ")+resetIn+osT(" 重置","")+(q.anchorKnown?'':' <span class="muted">'+osT("（订阅时间未设置，按账号添加时间推算）","(subscription time not set; using when the account was added)")+'</span>')+'</div>');
    lines.push('<div class="qrow"><b>'+osT("实际用量","Actual usage")+'</b> '+num(w.requests)+osT(" 次请求 · 输出 "," requests · output ")+fmtTok(w.outputTokens)+osT(" · 缓存读 "," · cache read ")+fmtTok(w.cacheReadTokens)+osT(" · 总 "," · total ")+fmtTok(w.totalTokens)+osT(" Token · 按 OpenDesign 单价值 "," tokens · worth ")+'<b>'+u(w.listUsd)+'</b>'+(w.unpricedModels.length?' <span class="bad">'+osT("（无单价：","(no price: ")+esc(w.unpricedModels.join(", "))+'）</span>':'')+'</div>');
    lines.push('<div class="qrow"><b>'+osT("按官方规则","Official terms")+'</b> '+osT("窗口额度 ","Window ")+u(o.windowUsed)+' / '+u(q.windowUsd)+bar(o.windowUsed,q.windowUsd)+osT(" · 套餐额度 "," · Plan credit ")+u(o.walletUsed)+' / '+u(q.walletAtWindowStart)+bar(o.walletUsed,q.walletAtWindowStart)+osT(" · 本周期最多可用 "," · max usage this window ")+'<b>'+u(q.promisedListUsd)+'</b>'+osT(" 的用量（平均扣除 "," (avg deduction ")+(q.officialCreditsPerUsd==null?"—":q.officialCreditsPerUsd.toFixed(2)+"×")+osT("）",")")+'</div>');
    if(q.exhaustedAt!=null&&q.listUsdAtExhaust!=null){
      var pctP=q.promisedListUsd>0?q.listUsdAtExhaust/q.promisedListUsd:null;
      lines.push('<div class="qrow verdict"><b>'+osT("实测对账","Measured")+'</b> '+osT("只用了 ","Ran out after ")+'<b>'+u(q.listUsdAtExhaust)+'</b>'+osT(" 的用量就用尽，是官方承诺的 "," of usage — ")+'<b class="bad">'+pct(pctP)+'</b>'+osT("；实测每 $1 用量扣 "," of the official amount; measured ")+'<b>'+(q.measuredCreditsPerUsd==null?"—":q.measuredCreditsPerUsd.toFixed(2))+'</b>'+osT(" 额度（官方 "," credits per $1 (official ")+(q.officialCreditsPerUsd==null?"—":q.officialCreditsPerUsd.toFixed(2))+osT("）",")")+'</div>');
    } else {
      lines.push('<div class="qrow"><b>'+osT("剩余","Left")+'</b> '+osT("按官方规则还能用 ","by official terms ")+u((q.officialCreditsPerUsd?o.windowLeft/q.officialCreditsPerUsd:0)+o.walletLeft)+osT(" 的用量；最近 1 小时用了 ","; last hour used ")+u(q.burnListUsdPerHour)+(q.hoursLeft==null?"":osT("，照此速度约 ",", about ")+q.hoursLeft.toFixed(1)+osT(" 小时用完"," h left"))+(q.measuredCreditsPerUsd?'<br><span class="muted">'+osT("按以往实测扣费（每 $1 扣 ","Based on measured deduction (")+q.measuredCreditsPerUsd.toFixed(2)+osT("），实际可能只剩约 ","/$1), may actually have about ")+u(Math.max(0,(q.windowUsd-w.listUsd*q.measuredCreditsPerUsd))/q.measuredCreditsPerUsd)+osT(" 的用量"," of usage left")+'</span>':'')+'</div>');
    }
    if(q.monthlyUsd) lines.push('<div class="qrow muted">'+osT("月费 ","Monthly fee ")+'$'+q.monthlyUsd+osT(" · 计费月结束 "," · billing month ends ")+esc(d(q.billingEnd))+(w.totalTokens?osT(" · 本周期每 $1 月费换到 "," · tokens per $1 of fee this window: ")+fmtTok(w.totalTokens/q.monthlyUsd)+" Token":"")+'</div>');
    return '<div class="qcard"><div class="qhead"><span class="dot" style="background:'+providerColor("opendesign")+'"></span><b>'+esc(q.label)+'</b> · '+esc(q.planName)+' · '+status+'</div>'+lines.join("")+'</div>';
  }).join("");
  document.getElementById("quotaNote").textContent=osT("用量按供应商自己的单价计；「按官方规则」用官方公布的额度和扣除倍率换算；「实测」以上游首次返回额度不足（HTTP 402）为准。","Usage priced at the provider's own rates; official terms use published quota and deduction rates; measured uses the first upstream HTTP 402.");
}
function renderMeters(m){
  var sec=document.getElementById("meterSection");
  if(!m||!m.providers||!m.providers.length){sec.hidden=true;return;}
  sec.hidden=false;
  document.getElementById("meterTitle").textContent=osT("各订阅实测额度 · 和自己按量付费比","Measured plan capacity · vs paying as you go");
  var u0=function(n){return n==null||!isFinite(n)?"—":"$"+Math.round(n).toLocaleString();};
  var ge=function(b){return b?"≥ ":"";};
  var wn={"5h":osT("5 小时","5h"),week:osT("每周","Weekly"),month:osT("每月","Monthly")};
  document.getElementById("meterHead").innerHTML="<tr><th>"+[osT("供应商","Provider"),osT("账号","Accounts"),osT("月费","Monthly fee"),osT("官方承诺每月可用","Promised / month"),osT("实测每月可用","Measured / month"),osT("每 $1 月费换到","Value per $1 fee"),osT("结论","Verdict")].join("</th><th>")+"</th></tr>";
  document.getElementById("meterRows").innerHTML=m.providers.map(function(p){
    var basis=p.basis?osT("（按","(by ")+wn[p.basis]+(p.basis==="week"?osT("窗口×30/7）"," window ×30/7)"):osT("窗口）"," window)")):"";
    var verdict=p.valuePerDollar==null?'<span class="muted">'+(p.monthlyUsd==null?osT("账号未设置套餐，无法比较","Plan not set"):osT("数据不足","Not enough data"))+'</span>'
      :p.valuePerDollar>=1.5?'<span class="ok">'+osT("比自费划算 ","Beats pay-as-you-go ")+ge(p.atLeast)+p.valuePerDollar.toFixed(1)+osT(" 倍","×")+'</span>'
      :p.valuePerDollar>=1?'<span class="warn">'+osT("和自费差不多","About the same as pay-as-you-go")+'</span>'
      :'<span class="bad">'+osT("不如自费","Worse than pay-as-you-go")+'</span>';
    var gap=p.promisedMonthlyUsd&&p.measuredMonthlyUsd!=null&&!p.atLeast?' <span class="'+(p.measuredMonthlyUsd<p.promisedMonthlyUsd*0.8?'bad':'muted')+'">('+Math.round(p.measuredMonthlyUsd/p.promisedMonthlyUsd*100)+'%)</span>':'';
    return '<tr><td><span class="dot" style="background:'+providerColor(p.provider)+'"></span><b>'+esc(providerLabel(p.provider))+'</b></td><td>'+p.accounts+'</td><td class="mono">'+u0(p.monthlyUsd)+'</td><td class="mono">'+u0(p.promisedMonthlyUsd)+'</td><td class="mono">'+ge(p.atLeast)+u0(p.measuredMonthlyUsd)+gap+'<br><span class="muted">'+basis+'</span></td><td class="mono">'+(p.valuePerDollar==null?"—":ge(p.atLeast)+"$"+p.valuePerDollar.toFixed(1))+'</td><td>'+verdict+'</td></tr>';
  }).join("");
  var need=m.recentMonthlyUsd, sup=m.measuredSupplyUsd, anyLow=m.providers.some(function(p){return p.atLeast;});
  var v=osT("最近 7 天日均用量按官方单价值 ","Last 7 days: ")+"<b>"+u0(m.recentDailyUsd)+"</b>"+osT("，折合每月 "," per day, about ")+"<b>"+u0(need)+"</b>"+osT("（全部自己按量付费要花这么多）。当前订阅月费合计 "," per month if paid as you go. Subscriptions cost ")+"<b>"+u0(m.subscriptionMonthlyUsd)+"</b>"+osT("，实测每月能提供约 ",", and measured capacity is about ")+"<b>"+ge(anyLow)+u0(sup)+"</b>";
  if(sup!=null&&!anyLow&&need>sup) v+=osT("，每月缺口约 ",", short by about ")+'<b class="bad">'+u0(need-sup)+"</b>"+osT("，需要加订阅或按量补足。"," per month.");
  else v+=osT("。","." );
  document.getElementById("meterVerdict").innerHTML=v;
  document.getElementById("meterDetailSum").textContent=osT("逐账号窗口明细（官方已用百分比 + 本地用量）","Per-account windows (official % used + local usage)");
  document.getElementById("meterAccHead").innerHTML="<tr><th>"+[osT("账号","Account"),osT("窗口","Window"),osT("官方已用","Official used"),osT("本窗口用量（官方单价）","Usage (list price)"),osT("反推满额","Implied full"),osT("请求","Requests"),osT("重置","Resets")].join("</th><th>")+"</th></tr>";
  var d=function(ts){return new Date(ts).toLocaleString(undefined,{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});};
  document.getElementById("meterAccRows").innerHTML=m.rows.filter(function(r){return r.percent>0||r.usedUsd>0;}).map(function(r){
    return '<tr><td><span class="dot" style="background:'+providerColor(r.provider)+'"></span>'+esc(r.label)+'<br><span class="muted">'+esc(r.planName||osT("未设置套餐","Plan not set"))+'</span></td><td>'+wn[r.window]+'</td><td>'+pct(r.percent)+(r.percent>=0.95?' <span class="warn">'+osT("已封顶","capped")+'</span>':'')+'</td><td class="mono">'+u0(r.usedUsd)+(r.partial?' <span class="muted">'+osT("（记录不全）","(partial)")+'</span>':'')+'</td><td class="mono">'+(r.impliedFullUsd==null?"—":ge(r.atLeast)+u0(r.impliedFullUsd))+'</td><td>'+num(r.requests)+'</td><td class="muted">'+esc(d(r.resetsAt))+'</td></tr>';
  }).join("")||empty(7);
  document.getElementById("meterNote").textContent=osT("「实测每月可用」= 本窗口经 OpenSelect 的用量（按各模型官方按量单价）÷ 供应商返回的已用百分比。","Measured = usage through OpenSelect in the window (official list prices) ÷ the provider's reported % used.");
}
function renderAdvice(list){
  document.getElementById("adviceList").innerHTML=(list||[]).map(function(a){return '<li class="'+a.level+'">'+(a.level==="action"?"<b>"+osT("建议","Do")+"</b> ":"")+esc(osT(a.zh,a.en))+'</li>';}).join("");
}
function saveInlinePlan(accountId, selectId, btnEl){
  var sel=document.getElementById(selectId);
  if(!sel||!sel.value){ alert(osT("请先选择一个套餐档位","Please select a plan tier first")); return; }
  if(btnEl) btnEl.disabled=true;
  var msg=document.getElementById("msg");
  msg.textContent=osT("正在保存套餐并重算账单…","Saving plan & recalculating…");
  fetch("/api/accounts/"+encodeURIComponent(accountId),{
    method:"POST",
    headers:{"content-type":"application/json"},
    body:JSON.stringify({plan:sel.value})
  }).then(function(r){ return r.json().then(function(j){ if(!r.ok||!j.ok) throw new Error(j.error||("HTTP "+r.status)); return j; }); })
    .then(function(){ load(); })
    .catch(function(e){ if(btnEl) btnEl.disabled=false; msg.textContent=osT("保存失败：","Save failed: ")+e.message; msg.className="msg bad"; });
}

function syncRangeTabs(val){
  document.querySelectorAll("#quickRangeTabs .qtab").forEach(function(b){
    b.classList.toggle("active", b.getAttribute("data-r")===val);
  });
}

/* 顶部上帝视角 6 大总控 KPI + 战区一（去向集中度 × 供应商费率矩阵） */
function renderGodEyeMasterAndMatrix(ml, cw, range){
  if(!ml||!ml.summary||!cw||!cw.overview) return;
  var s=ml.summary, co=ml.concentrationOverview||{}, ov=cw.overview, cd=cw.cacheDeepDive||{coverage:{},tiers:{},coldAndBustCauses:{}};
  var rangeText={today:osT("今日","Today"),"24h":osT("近 24h","Last 24h"),"7d":osT("近 7 天","Last 7d"),"30d":osT("近 30 天","Last 30d"),all:osT("全部历史","All time")}[range]||range;

  // 导航文案国际化
  document.getElementById("heroKicker").textContent=osT("🌐 上帝视角全局掌控 · 算力去向集中度 × 供应商费率 × 五层缓存 × 上下文轮次 × 实付盈亏","🌐 God's-Eye Command · Concentration × Provider Rates × 5-Layer Cache × Context Turns × True ROI");
  document.getElementById("heroModeTag").textContent=osT("全局上帝视角总控台","God's-Eye Master Console");
  document.getElementById("jmpConc").textContent=osT("🌐 1. 去向集中度 × 费率矩阵","🌐 1. Concentration & Rates");
  document.getElementById("jmpCache").textContent=osT("⚡ 2. 缓存五层解剖","⚡ 2. 5-Layer Cache");
  document.getElementById("jmpCtx").textContent=osT("🔬 3. 轮次阶梯 & X光","🔬 3. Turn X-Ray");
  document.getElementById("jmpMoney").textContent=osT("💰 4. 订阅盈亏与止损","💰 4. ROI & Stop-Loss");
  document.getElementById("jmpRaw").textContent=osT("📊 5. 窗口与原始明细","📊 5. Raw Ledgers");
  document.getElementById("jumpCanvasBtn").textContent=osT("⚡ 去「我的模型」画布调配路由 →","⚡ Rebalance in Route Canvas →");

  // KPI 1: 全局总吞吐 & 模型集中度
  document.getElementById("gkTotalLbl").textContent=osT("全局总吞吐 & 模型集中度","Global Volume & Concentration");
  document.getElementById("gkTotalPill").textContent=osT("膨胀 ","Bloat ")+Math.round(ov.inputToOutputRatio||0)+":1";
  document.getElementById("gkTotalBig").textContent=fmtTok(co.totalTokens||0);
  document.getElementById("gkTotalSub1").innerHTML=co.top1Model
    ? osT("Top1 模型占 ","Top1 model: ")+'<b class="ok">'+pct(co.top1ModelShare)+'</b> ('+esc(short(co.top1Model,20))+')'
    : osT("暂无模型流量","No model traffic");
  document.getElementById("gkTotalSub2").textContent=osT("前 2 条主力线承接 ","Top 2 routes carry ")+pct(co.top2RoutesShare||0)+osT(" · 输出 "," · Out ")+fmtTok(co.totalOutputTokens||0);

  // KPI 2: 真金白银实付每百万单价
  document.getElementById("gkUnitLbl").textContent=osT("真实实付每百万单价","Real Paid $ / 1M Tokens");
  document.getElementById("gkUnitPill").textContent="$"+Math.round(s.monthlySubscriptionUsd)+osT("/月","/mo");
  document.getElementById("gkUnitBig").textContent=co.overallEffectiveUsdPerMTotal!=null?(fmtUnitUsd(co.overallEffectiveUsdPerMTotal)+" / M"):"—";
  document.getElementById("gkUnitSub1").innerHTML=osT(rangeText+"实摊 ",rangeText+" paid ")+'<b>'+fmtUsd(s.periodCommittedUsd)+'</b>'+(s.monthlyPromoCreditUsd>0?osT("（另有 $"+Math.round(s.monthlyPromoCreditUsd)+" 赠金）"," (+$"+Math.round(s.monthlyPromoCreditUsd)+" promo)"):"");
  document.getElementById("gkUnitSub2").innerHTML=co.bestUsdPerMTotal!=null
    ? osT("主力最优 ","Best ")+'<b class="ok">'+fmtUnitUsd(co.bestUsdPerMTotal)+'/M</b> ('+esc(short(osT(co.bestRouteLabelZh,co.bestRouteLabelEn),38))+')'
    : osT("输出均价 ","Per 1M out ")+fmtUnitUsd(co.overallEffectiveUsdPerMOutput);

  // KPI 3: 闲置浪费 vs 校准回本
  var calRoi=s.periodCommittedUsd>0?(s.periodApiValueUsd/s.periodCommittedUsd):null;
  document.getElementById("gkWasteLbl").textContent=osT("30天闲置浪费 vs 校准回本","30d Idle Waste vs True ROI");
  document.getElementById("gkWastePill").textContent=calRoi!=null?(osT("真实回本 ","True ROI ")+calRoi.toFixed(2)+"×"):osT("0现金","$0 cash");
  document.getElementById("gkWasteBig").textContent=fmtUsd(s.audit30dWastedUsd);
  document.getElementById("gkWasteSub1").innerHTML=s.monthlySaveableUsd>=1
    ? '<span class="bad">'+osT("可立即止损 ~$" + Math.round(s.monthlySaveableUsd) + "/月","Save ~$" + Math.round(s.monthlySaveableUsd) + "/mo now")+'</span> · '+osT("校准产出 ","True val ")+fmtUsd(s.periodApiValueUsd)
    : '<span class="ok">'+osT("校准真实产出 ","Calibrated value ")+fmtUsd(s.periodApiValueUsd)+'</span>';
  document.getElementById("gkWasteSub2").textContent=s.unpricedAccountCount>0
    ? osT("⚠️ 另有 "+s.unpricedAccountCount+" 个账号待补月费档位","⚠️ "+s.unpricedAccountCount+" account(s) missing plan tier")
    : (s.restSubsRoi30d!=null&&s.topRoiProvider30d?osT("剔除 "+providerLabel(s.topRoiProvider30d)+" 后其余回本 "+(s.restSubsRoi30d*100).toFixed(0)+"%","Excl. top1, rest ROI "+(s.restSubsRoi30d*100).toFixed(0)+"%"):osT("全部账号已纳入真实成本对账","All active accounts audited"));

  // KPI 4: 实报缓存真命中率（已隔离估算子集）
  document.getElementById("gkCacheLbl").textContent=osT("实报缓存真命中率","Verified Cache Hit Rate");
  document.getElementById("gkCachePill").textContent=num(ov.knownCacheRequests||0)+osT(" 条实报"," known");
  document.getElementById("gkCacheBig").textContent=ov.realKnownCacheHitShare==null?"—":pct(ov.realKnownCacheHitShare);
  document.getElementById("gkCacheSub1").innerHTML=osT("真破缓存重算 ","True bust ")+'<b class="'+(ov.cacheBustWasteTokens>1e8?"bad":"warn")+'">'+fmtTok(ov.cacheBustWasteTokens)+'</b> · '+osT("半命中截断 ","Mid-miss ")+fmtTok((cd.tiers||{}).partialHitMissTokens||0);
  document.getElementById("gkCacheSub2").textContent=ov.unreportedCacheRequests>0
    ? osT("已隔离 "+num(ov.unreportedCacheRequests)+" 条未报估算 ("+fmtTok(ov.unreportedPromptTokens)+")","Isolated "+num(ov.unreportedCacheRequests)+" unreported est ("+fmtTok(ov.unreportedPromptTokens)+")")
    : osT("100% 请求均具备上游缓存回执","100% upstream cache reported");

  // KPI 5: 分时错峰执行率
  document.getElementById("gkPeakLbl").textContent=osT("分时错峰执行率（非高峰）","Off-Peak Execution Share");
  document.getElementById("gkPeakPill").textContent=co.over200kRequests>0?(num(co.over200kRequests)+osT(" 次>200K"," >200K")):osT("分时监控","Time-Priced");
  document.getElementById("gkPeakBig").textContent=co.offPeakShare==null?osT("全天平价","Flat 24/7"):pct(co.offPeakShare);
  document.getElementById("gkPeakSub1").innerHTML=co.offPeakShare!=null
    ? osT("错峰半价/1×消耗 ","Off-peak ")+'<b class="ok">'+fmtTok(co.offPeakTokens||0)+'</b> · '+osT("高峰翻倍 ","Peak 2× ")+'<b class="warn">'+fmtTok(co.peakTokens||0)+'</b>'
    : osT("当前活跃路线均无高峰加价","Active routes have flat 24/7 pricing");
  document.getElementById("gkPeakSub2").textContent=co.over200kRequests>0
    ? osT("⚠️ 触发 >200K 翻倍阶梯 "+num(co.over200kRequests)+" 次 ("+fmtTok(co.over200kPromptTokens)+")","⚠️ >200K cliff hit "+num(co.over200kRequests)+"x ("+fmtTok(co.over200kPromptTokens)+")")
    : osT("✓ 零次触发 >200K 超长上下文翻倍阶梯","✓ Zero >200K long-context cliff hits");

  // KPI 6: 上下文复读率 & >20轮尾巴
  document.getElementById("gkCtxLbl").textContent=osT("历史复读率 & 远古尾巴","History Repeat & Stale Tail");
  document.getElementById("gkCtxPill").textContent="P50 "+ov.medianTurnDepth+" / P90 "+ov.p90TurnDepth+osT("轮","t");
  document.getElementById("gkCtxBig").textContent=pct(ov.repeatedShare);
  document.getElementById("gkCtxSub1").innerHTML=osT("真正新增信息仅 ","Net new input only ")+'<b class="ok">'+pct(ov.trulyNewShare)+' ('+fmtTok(ov.trulyNewInputTokens)+')</b>';
  document.getElementById("gkCtxSub2").innerHTML=osT(">20轮死历史陪跑 ",">20t stale tail ")+'<b class="bad">'+fmtTok(ov.ancientOver20TurnsTokens)+' ('+pct(ov.ancientShareOfPrompt)+')</b>';

  // 战区一标题与聚光灯
  document.getElementById("concTitle").textContent=osT("🌐 战区一 · 全局 Token 去向集中度 × 供应商费率规则 × 真实每百万实付单价矩阵","🌐 Zone 1 · Global Concentration × Provider Rate Rules × Real Effective $/1M Matrix");
  document.getElementById("concSub").textContent=osT("打通「模型集中度 + 渠道标价/扣减倍率 + 高峰/非高峰分时占比 + 真实实付 $/1M」，一眼看穿哪条线是主力王牌、哪条线闲置贵出几十倍","Unifies model concentration, channel unit rates & deduct multipliers, peak/off-peak share, and real paid $/1M");

  var uModels=co.unifiedModels||[];
  var mPalette=["#4c8dff","#36d6c3","#a879ff","#f0883e","#3fb950","#f778ba"];
  document.getElementById("unifiedModelTitle").textContent=osT("🧠 模型集中度聚光灯（Token 到底集中在哪个模型？）","🧠 Unified Model Concentration (Where Do Tokens Go?)");
  document.getElementById("unifiedModelMeta").textContent=co.activeRouteCount+osT(" 条活跃路线"," active routes");
  document.getElementById("unifiedModelBar").innerHTML=uModels.map(function(u,idx){
    var w=Math.max(1.5, (u.share||0)*100);
    return '<i style="width:'+w.toFixed(1)+'%;background:'+mPalette[idx%mPalette.length]+'" title="'+esc(u.model+" · "+pct(u.share))+'"></i>';
  }).join("");
  document.getElementById("unifiedModelList").innerHTML=uModels.length?uModels.map(function(u,idx){
    return '<div class="frow"><div class="frow-top"><span class="frow-name"><span class="dot" style="background:'+mPalette[idx%mPalette.length]+'"></span><b>'+esc(u.model)+'</b></span><span class="frow-val">'+fmtTok(u.totalTokens)+' <span class="ok">('+pct(u.share)+')</span></span></div>'
      +'<div class="frow-sub"><span>'+esc(osT(u.providersLabelZh,u.providersLabelEn))+'</span><span>'+num(u.requests)+osT(" 次 · 输出 "," reqs · out ")+fmtTok(u.outputTokens)+'</span></div></div>';
  }).join(""):'<div class="muted">'+osT("本时段暂无模型流量","No model traffic in range")+'</div>';

  // 右侧：分时费率错峰雷达
  document.getElementById("peakRadarTitle").textContent=osT("⏱️ 供应商分时费率错峰雷达 & >200K 阶梯监控","⏱️ Provider Peak/Off-Peak Radar & >200K Cliff Monitor");
  document.getElementById("peakRadarMeta").textContent=co.offPeakShare!=null?(osT("综合错峰率 ","Overall off-peak ")+pct(co.offPeakShare)):osT("平价周期","Flat window");
  var mat=ml.concentrationMatrix||[];
  var peakRows=mat.filter(function(r){return r.hasPeakRule && r.totalTokens>0;});
  var radarHtml="";
  if(peakRows.length){
    radarHtml+=peakRows.map(function(r){
      var offP=r.offPeakTokenShare!=null?r.offPeakTokenShare:1;
      var pkP=r.peakTokenShare!=null?r.peakTokenShare:0;
      return '<div class="frow"><div class="frow-top"><span class="frow-name"><span class="dot" style="background:'+providerColor(r.provider)+'"></span><b>'+esc(providerLabel(r.provider))+'</b> · <span class="muted">'+esc(short(r.model,22))+'</span></span>'
        +'<span class="mono"><b class="ok">'+osT("错峰 ","Off-peak ")+pct(offP)+'</b> / <span class="'+(pkP>0.25?"bad":"warn")+'">'+osT("高峰 ","Peak ")+pct(pkP)+'</span></span></div>'
        +'<div class="pareto-stack" style="height:7px;margin:5px 0 4px"><i style="width:'+(offP*100).toFixed(1)+'%;background:#3fb950"></i><i style="width:'+(pkP*100).toFixed(1)+'%;background:#f0883e"></i></div>'
        +'<div class="frow-sub"><span>'+esc(osT(r.timeRuleZh,r.timeRuleEn))+'</span><span>'+esc(osT(r.deductRuleZh,r.deductRuleEn))+'</span></div></div>';
    }).join("");
  } else {
    radarHtml+='<div class="muted" style="padding:8px 0">'+osT("本时段活跃渠道均为全天平价窗口制（无高峰翻倍扣费）。","All active providers in this period use flat 24/7 window pricing.")+'</div>';
  }
  radarHtml+='<div class="xray-meta" style="margin:8px 0 0">'
    +(co.over200kRequests>0
      ? '<b class="warn">'+osT("⚠️ 超长上下文阶梯预警：","⚠️ >200K Context Cliff Alert: ")+'</b>'+osT("共 ","")+num(co.over200kRequests)+osT(" 次单次请求超过 200K Token（共 "," requests exceeded 200K prompt tokens (")+fmtTok(co.over200kPromptTokens)+osT("），在支持阶梯加价的模型上会触发 2× 输入/输出翻倍计费！","), which triggers 2× tier pricing on cliff-tiered models!")
      : '<b class="ok">'+osT("✓ >200K 阶梯安全：","✓ >200K Cliff Safe: ")+'</b>'+osT("本时段 0 次请求越过 200K 单次上下文翻倍红线；OpenDesign 渠道 V4.1 Flash 标价为官方 2× ($0.30/$1.20)，官方 0.5× 扣额度（实测约 1.6×/$1）。","0 requests crossed the 200K context cliff; OpenDesign prices V4.1 Flash at 2× base ($0.30/$1.20) with 0.5× official (1.6× measured) deduction."))
    +'</div>';
  document.getElementById("peakRadarBody").innerHTML=radarHtml;

  // 主矩阵表（7 列紧凑全屏无横滚设计，1440px 一屏尽览全部费率、错峰与真实每百万单价）
  document.getElementById("concMatrixHead").innerHTML="<tr><th>"+[
    osT("供应商 × 模型路线","Provider × Model Route"),
    osT("总吞吐 · 占比 (累计)","Volume · Share (Cum%)"),
    osT("渠道标价 & 扣减规则","Channel Rate & Rule"),
    osT("错峰率 / 真缓存率","Off-Peak / Cache Hit"),
    osT("本段实摊 → 校准产出","Paid → Calibrated Val"),
    osT("真实实付单价 ($/1M)","Real Paid $ / 1M"),
    osT("速度 & 全局诊断","Speed & Verdict")
  ].join("</th><th>")+"</th></tr>";

  document.getElementById("concMatrixRows").innerHTML=mat.length?mat.map(function(r){
    var fTag=r.fundingKind==="promo_credit"?'<span class="vtag info">'+osT("赠金$0","Promo")+'</span>'
      :r.fundingKind==="payg"?'<span class="vtag warn">'+osT("按量","PAYG")+'</span>'
      :r.fundingKind==="free"?'<span class="vtag best">'+osT("免费","Free")+'</span>'
      :'<span class="pill">'+osT("包月","Sub")+'</span>';
    var barW=Math.max(2, Math.round((r.globalTokenShare||0)*100));
    var pkPart=r.hasPeakRule && r.offPeakTokenShare!=null
      ? osT("错峰 ","Off-pk ")+'<b class="ok">'+pct(r.offPeakTokenShare)+'</b>'
      : '<span class="muted">'+osT("平价","Flat")+'</span>';
    var hitPart=r.realCacheHitRatio==null
      ? (r.totalTokens>0?'<span class="muted">'+osT("缓存未报","Unrep")+'</span>':'—')
      : osT("缓 ","Hit ")+'<b class="'+(r.realCacheHitRatio>=0.85?"ok":(r.realCacheHitRatio<0.5?"bad":""))+'">'+pct(r.realCacheHitRatio)+'</b>';
    var pkSub=r.hasPeakRule && r.peakTokenShare!=null
      ? osT("高峰2×占 ","Peak 2× ")+pct(r.peakTokenShare)+(r.estimatedRequests>0?(" · +"+fmtTok(r.estimatedRequests)+osT("条估算"," est")):"")
      : (r.estimatedRequests>0?osT("另隔离 "+num(r.estimatedRequests)+" 条估算","+"+num(r.estimatedRequests)+" est"):esc(osT(r.timeRuleZh,r.timeRuleEn)));
    var calHint=r.wasCalibrated?'<br><span class="muted" style="font-size:10.5px">'+osT("未去水分前 "+fmtUsd(r.rawApiValueUsd),"raw "+fmtUsd(r.rawApiValueUsd))+'</span>':'';
    var vCls=r.verdictLevel==="best"?"best":(r.verdictLevel==="ok"?"ok":(r.verdictLevel==="bad"?"bad":(r.verdictLevel==="info"?"info":"warn")));
    var spdTxt=r.outputTokensPerSecond!=null?(r.outputTokensPerSecond.toFixed(1)+" tok/s"):"";
    return '<tr>'
      +'<td class="nw"><span class="dot" style="background:'+providerColor(r.provider)+'"></span><b>'+esc(providerLabel(r.provider))+'</b> '+fTag+'<br><span class="mono muted">'+esc(short(r.model,28))+'</span>'+(r.over200kRequests>0?' <span class="vtag warn">&gt;200K×'+fmtTok(r.over200kRequests)+'</span>':'')+'</td>'
      +'<td class="mono nw"><b>'+fmtTok(r.totalTokens)+'</b> ('+pct(r.globalTokenShare)+')<br><span class="mini-bar"><i style="width:'+barW+'%;background:'+providerColor(r.provider)+'"></i></span><span class="muted" style="font-size:10.5px">'+osT("累计 ","Cum ")+pct(r.cumulativeTokenShare)+' · '+fmtTok(r.requests)+osT("次","x")+'</span></td>'
      +'<td><span class="mono nw">'+esc(osT(r.channelRateZh,r.channelRateEn))+'</span><br><span class="muted" style="font-size:10.8px">'+esc(osT(r.deductRuleZh,r.deductRuleEn))+'</span></td>'
      +'<td class="nw"><span class="mono">'+pkPart+' · '+hitPart+'</span><br><span class="muted" style="font-size:10.5px">'+pkSub+'</span></td>'
      +'<td class="mono nw">'+fmtUsd(r.allocatedSpendUsd)+' → <b>'+fmtUsd(r.calibratedApiValueUsd)+'</b>'+calHint+'</td>'
      +'<td class="mono nw '+(r.verdictLevel==="best"?"best":(r.verdictLevel==="bad"?"bad":""))+'"><b>'+fmtUnitUsd(r.effectiveUsdPerMTotal)+osT(" / M 总"," / M tot")+'</b><br><span class="muted" style="font-size:10.5px;font-weight:400">'+osT("输出 ","Out ")+fmtUnitUsd(r.effectiveUsdPerMOutput)+'/M</span></td>'
      +'<td class="nw">'+(spdTxt?'<span class="mono muted" style="font-size:11px">'+spdTxt+'</span><br>':'')+'<span class="vtag '+vCls+'">'+esc(osT(r.verdictZh,r.verdictEn))+'</span></td>'
      +'</tr>';
  }).join("") : empty(7);
}

/* 战区二：Prompt 缓存五层深度解剖台 */
function renderCacheDeepDive(cw){
  if(!cw||!cw.cacheDeepDive) return;
  var cd=cw.cacheDeepDive, cov=cd.coverage||{}, tr=cd.tiers||{}, cb=cd.coldAndBustCauses||{}, st=cd.streaks||{}, wt=cd.writeTax||{};
  document.getElementById("cacheCockpitTitle").textContent=osT("⚡ 战区二 · Prompt 缓存五层深度解剖台（光谱 / 五维根因 / 连击寿命 / 写入附加税 / 覆盖隔离）","⚡ Zone 2 · 5-Layer Prompt Cache Dissection");
  document.getElementById("cacheCockpitSub").textContent=osT("不止看总命中率：精准定位 1%–79% 中段动态前缀截断、5–20 分钟喝水断档 TTL 过期、换号切线冷启动税与缓存写入回本线","Dissects 1%–79% mid-prompt truncation, 5–20m coffee-break TTL expiry, failover switch tax, and cache-write break-even");

  var bannerEl=document.getElementById("cacheIntegrityBanner");
  if((cov.unreportedRequests||0)>0){
    bannerEl.innerHTML='🛡️ <b>'+osT("数据净化已生效（消除假破缓存失真）：","Data Purification Active (Zero Fake Bust): ")+'</b>'
      +osT("共检测 ","Analyzed ")+'<b>'+num(cov.totalRequests)+'</b>'+osT(" 次请求，其中上游明确上报缓存的实测子集为 "," requests: upstream-verified cache subset is ")+'<b>'+num(cov.knownRequests)+osT(" 次（"," reqs (")+fmtTok(cov.knownPromptTokens)+' tok'+osT("，真实命中率 ",", true hit rate ")+'<span class="ok">'+pct(cov.realHitShare)+'</span>'+osT("）",")")+'</b>；'
      +osT("其余 ","the remaining ")+'<b>'+num(cov.unreportedRequests)+osT(" 次历史流式估算记录（"," historical locally-estimated reqs (")+fmtTok(cov.unreportedPromptTokens)+osT("，因早期未传 stream_options 未返回缓存字段）已严格独立隔离，不再误判为破缓存浪费！",", missing upstream cache field) are strictly isolated and never miscounted as cache-bust waste!");
  } else {
    bannerEl.innerHTML='🛡️ <b>'+osT("100% 实报缓存覆盖：","100% Verified Cache Telemetry: ")+'</b>'
      +osT("当前区间全部 ","All ")+'<b>'+num(cov.knownRequests)+'</b>'+osT(" 次请求均具备上游真实缓存回执，综合实测命中率 "," requests have upstream cache receipts, real hit rate ")+'<b class="ok">'+pct(cov.realHitShare)+'</b>。';
  }

  // 第一层：三段光谱
  var kReqs=Math.max(1, cov.knownRequests||1);
  document.getElementById("cL1Title").textContent=osT("① 命中完整度三段光谱","① Hit Completeness Spectrum");
  document.getElementById("cL1Meta").textContent=num(cov.knownRequests||0)+osT(" 条实测"," verified");
  var offList=(tr.partialTopOffenders||[]).map(function(o){
    return '<div class="muted" style="font-size:11px;margin-top:2px">↳ '+esc(providerLabel(o.provider))+' / '+esc(short(o.model,28))+' ('+esc(clientLabel(o.client))+'): <b>'+fmtTok(o.missTokens)+'</b> '+osT("漏损 · 均中 ","miss · avg hit ")+pct(o.avgHitRatio)+'</div>';
  }).join("");
  document.getElementById("cL1Body").innerHTML=[
    '<div class="tstep"><div class="tstep-top"><span>🟢 '+osT("高效前缀命中 (≥80%)","High Prefix Hit (≥80%)")+'</span><span class="mono"><b class="ok">'+num(tr.highHitRequests||0)+osT(" 次","x")+'</b> ('+pct((tr.highHitRequests||0)/kReqs)+')</span></div>'
      +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round((tr.highHitRequests||0)/kReqs*100))+'%;background:#3fb950"></i></div>'
      +'<div class="muted" style="font-size:11px">'+osT("复用缓存 ","Cached ")+'<b>'+fmtTok(tr.highHitCachedTokens)+'</b> · '+osT("正常尾部新增 ","normal tail delta ")+fmtTok(tr.highHitTailDeltaTokens)+'</div></div>',
    '<div class="tstep"><div class="tstep-top"><span>🟡 '+osT("中段截断 / 半命中漏损 (1%–79%)","Mid-Prompt Truncation (1%–79%)")+'</span><span class="mono"><b class="warn">'+num(tr.partialHitRequests||0)+osT(" 次","x")+'</b> · '+osT("漏损 ","miss ")+'<b class="warn">'+fmtTok(tr.partialHitMissTokens)+'</b></span></div>'
      +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round((tr.partialHitRequests||0)/kReqs*100))+'%;background:#d29922"></i></div>'
      +'<div class="muted" style="font-size:11px">'+osT("平均仅命中前半截 ","Avg prefix hit ")+pct(tr.partialHitAvgRatio)+osT("（诱因：System 动态时间戳、MCP 工具顺序抖动或修改中段消息）"," (caused by dynamic system timestamps, tool order jitter, or mid-history edits)")+'</div>'+offList+'</div>',
    '<div class="tstep"><div class="tstep-top"><span>🔴 '+osT("零命中冷启动 / 全失效 (0%)","Zero-Hit Cold Start (0%)")+'</span><span class="mono"><b class="bad">'+num(tr.zeroHitRequests||0)+osT(" 次","x")+'</b> · <b>'+fmtTok(tr.zeroHitUncachedTokens)+'</b></span></div>'
      +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round((tr.zeroHitRequests||0)/kReqs*100))+'%;background:#f85149"></i></div>'
      +'<div class="muted" style="font-size:11px">'+osT("100% 按未缓存全价计费（具体死因见右侧第二层拆解 →）","100% billed at uncached full rate (see root causes in Layer ② →)")+'</div></div>'
  ].join("");

  // 第二层：五维根因
  var totColdAndBust=Math.max(1, (cb.firstTurnWarmupTokens||0)+(cb.ttlCoffeeBreak5to20mTokens||0)+(cb.ttlLongIdleOver20mTokens||0)+(cb.accountSwitchPenaltyTokens||0)+(cb.prefixMutationOrNoCacheTokens||0));
  document.getElementById("cL2Title").textContent=osT("② 未命中与破缓存五维根因","② 5 Root Causes of Cache Miss & Bust");
  document.getElementById("cL2Meta").textContent=osT("精准追凶","Root-cause");
  var causeRows=[
    [osT("☕ 5–20 分钟“喝水断档” TTL 刚过期","☕ 5–20m Coffee-Break TTL Cliff"), cb.ttlCoffeeBreak5to20mTokens||0, num(cb.ttlCoffeeBreak5to20mRequests||0)+osT(" 次 · 最冤！刚超 5m 缓存寿命就发下一句，集中提问可立省","x · Fixable! Paused 5–20m right past 5m TTL cliff"), "#f85149"],
    [osT("🔀 换号切线冷启动税（Failover 惩罚）","🔀 Account Switch Cold-Start Tax"), cb.accountSwitchPenaltyTokens||0, num(cb.accountSwitchCount||0)+osT(" 次换号破缓存 · 每次换号平均白烧 "," switch busts · avg ")+fmtTok(cb.avgTokensPerAccountSwitch||0)+osT("/次","/switch"), "#ff7b72"],
    [osT("🧬 <5m 同账号前缀改写 / 无缓存通道","🧬 <5m Same-Account Prefix Mutation"), cb.prefixMutationOrNoCacheTokens||0, num(cb.prefixMutationOrNoCacheRequests||0)+osT(" 次 · 5 分钟内同号却未命中前缀","x · <5m same account yet prefix busted"), "#d29922"],
    [osT("🌙 >20 分钟长歇自然过期","🌙 >20m Long Idle Natural Expiry"), cb.ttlLongIdleOver20mTokens||0, num(cb.ttlLongIdleOver20mRequests||0)+osT(" 次 · 长暂停回来若旧任务已完建议直接 /clear","x · Clear session after long breaks instead of re-warming"), "#a879ff"],
    [osT("🌱 新对话第 1 轮正常开场冷启动","🌱 Legitimate Turn-1 Initial Warmup"), cb.firstTurnWarmupTokens||0, num(cb.firstTurnWarmupRequests||0)+osT(" 次新会话首轮必要开销（非浪费）","x normal first-turn baseline (expected)"), "#4c8dff"]
  ];
  document.getElementById("cL2Body").innerHTML=causeRows.map(function(r){
    var sh=Math.min(1, r[1]/totColdAndBust);
    return '<div class="tstep"><div class="tstep-top"><span>'+esc(r[0])+'</span><span class="mono"><b>'+fmtTok(r[1])+'</b> ('+pct(sh)+')</span></div>'
      +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(sh*100))+'%;background:'+r[3]+'"></i></div>'
      +'<div class="muted" style="font-size:11px">'+esc(r[2])+'</div></div>';
  }).join("");

  // 第三~五层：Streak + Write Tax + 指纹隔离
  document.getElementById("cL3Title").textContent=osT("③ 连击寿命 · 写入附加税 · 终端隔离","③ Streak Lifespan · Write Tax · Isolation");
  document.getElementById("cL3Meta").textContent=osT("深度机制","Deep mechanics");
  var rwTxt=wt.readToWriteRatio!=null?(wt.readToWriteRatio.toFixed(1)+" : 1"):osT("零写入税协议","Zero write tax");
  var rwGood=wt.readToWriteRatio==null || wt.readToWriteRatio>=2;
  document.getElementById("cL3Body").innerHTML=[
    '<div class="xray-meta" style="margin-bottom:9px"><b>🔥 '+osT("连续缓存命中寿命（Cache Streak）：","Consecutive Cache-Hit Streak:")+'</b><br>'
      +osT("每次建好缓存平均连续命中 ","Avg streak before bust: ")+'<b class="ok">'+(st.avgStreakTurns||0)+osT(" 轮"," turns")+'</b> · P90 <b>'+(st.p90StreakTurns||0)+osT(" 轮"," turns")+'</b> · '+osT("最长连中 ","Max ")+'<b>'+(st.maxStreakTurns||0)+osT(" 轮"," turns")+'</b>（'+num(st.streakCount||0)+osT(" 段连击轨迹"," streaks")+'）</div>',
    '<div class="xray-meta" style="margin-bottom:9px"><b>⚖️ '+osT("第四层 · 缓存写入附加税与回本审计：","Layer ④ · Cache Write Surcharge & Break-Even:")+'</b><br>'
      +osT("免写入税自动前缀缓存占 ","Zero-surcharge auto prefix cache: ")+'<b class="ok">'+pct(wt.zeroWriteTaxPromptShare)+'</b> · '
      +osT("显式写入 (cache_write) ","Explicit cache_write: ")+'<b>'+fmtTok(wt.cacheWriteTokens||0)+'</b> ('+num(wt.writeRequests||0)+osT(" 次","x")+')<br>'
      +osT("读/写复用比：","Read/Write ratio: ")+'<b class="'+(rwGood?"ok":"bad")+'">'+rwTxt+'</b> '
      +(wt.cacheWriteTokens>0?(rwGood?osT("（✓ 远超 1.25× 写入税 2 轮回本线）","(✓ Profitable above 2x break-even)"):osT("（⚠️ 低于 2 轮回本线，写多读少反亏 25% 写入税！）","(⚠️ Below 2x break-even, losing money on 1.25x write surcharge!)")):osT("（主力 DeepSeek/Z.ai/OpenAI 自动缓存零写入附加费）","(Auto prefix cache has 0% write surcharge)"))+'</div>',
    '<div class="xray-meta" style="margin-bottom:0"><b>🛡️ '+osT("第五层 · 多开并发终端首轮指纹隔离：","Layer ⑤ · Parallel Terminal Fingerprint Isolation:")+'</b><br>'
      +osT("已启用 64 位不可逆首轮哈希（System + 首条用户指令，零明文落盘），已精准隔离 ","64-bit irreversible firstTurnHash active (zero plaintext stored), isolated ")+'<b>'+num(cd.fingerprintedRequests||0)+'</b>'+osT(" 条新过境请求，同机多开 Claude Code 窗口绝不串轨。", " new requests across concurrent terminals.")
      +(wt.explicitBreakpointRequests>0?osT("（捕获客户端显式 cache_control 断点请求 "+num(wt.explicitBreakpointRequests)+" 次）"," ("+num(wt.explicitBreakpointRequests)+" explicit cache_control reqs)"):"")+'</div>'
  ].join("");
}

/* 战区三：单次请求 X 光 + 轮深雪球表 */
var ctxWasteData=null;
function renderXRaySelection(){
  if(!ctxWasteData) return;
  var sel=document.getElementById("xraySelect");
  var val=sel?sel.value:"avg";
  var recList=ctxWasteData.recentRequests||[];
  var avg=ctxWasteData.averageMultiTurnSlice||{sampleCount:0,avgPromptTokens:0,avgEffectiveTurns:0,windows:{baseSystemAndToolsTokens:0,last1TurnTokens:0,last3TurnsTokens:0,last5TurnsTokens:0,last10TurnsTokens:0,last20TurnsTokens:0,olderThan20TurnsTokens:0}};
  var picked=val==="avg"?null:recList.find(function(r){return String(r.id)===val;});
  var w, totalP, turns, modeBadge, summaryHtml, rightBadge, rightHtml;

  if(picked){
    w=picked.windows;
    totalP=Math.max(1, picked.promptTokens||1);
    turns=picked.effectiveTurns;
    var tUnit=picked.turnMode==="user_turn"?osT(" 轮对话"," dialogue turns"):osT(" 轮交互步"," agent steps");
    modeBadge=picked.sourceMode==="payload_xray"?osT("Payload 深度解剖","Payload X-Ray"):osT("会话轨迹还原","Session Trajectory");
    var repPct=picked.promptTokens>0?pct(picked.repeatedHistoryTokens/picked.promptTokens):"0%";
    var hitTxt=picked.cacheKnown?(num(picked.cacheReadTokens)+" tok ("+pct(picked.cacheReadTokens/totalP)+")"):osT("历史未上报缓存（流式估算）","Unreported (legacy stream est)");
    summaryHtml="<b>#"+picked.id+"</b> ("+esc(fmtT(picked.ts))+" · "+esc(clientLabel(picked.client))+" · "+esc(providerLabel(picked.provider))+" / "+esc(picked.model)+")<br>"
      +osT("单次总输入：","Prompt: ")+"<b>"+num(picked.promptTokens)+" tok</b> · "+osT("上下文深度：第 ","Depth: ")+"<b>"+num(turns)+"</b>"+tUnit
      +(picked.messageCount!=null?osT("（共 "," (")+num(picked.messageCount)+osT(" 条消息）"," msgs)"):"")
      +" · "+osT("实际输出：","Output: ")+"<b>"+num(picked.outputTokens)+" tok</b>"+osT("（输入膨胀 "," (bloat ")+"<b>"+Math.round(picked.inputToOutputRatio)+":1</b>"+osT("）",")")+"<br>"
      +osT("本轮真正新增：","Net new: ")+"<b class='ok'>"+num(picked.netNewTokens)+" tok</b> · "
      +osT("重复发送旧历史：","Repeated history: ")+"<b class='warn'>"+num(picked.repeatedHistoryTokens)+" tok ("+repPct+")</b> · "
      +osT("缓存命中：","Cache hit: ")+"<b>"+esc(hitTxt)+"</b>"
      +(picked.cacheBustTokens>0?" · <b class='bad'>"+osT("破缓存原价重算：","Cache-bust waste: ")+num(picked.cacheBustTokens)+" tok</b>":"");

    if(picked.payloadDetail){
      var pd=picked.payloadDetail;
      rightBadge=osT("实测垃圾 ","Measured garbage ")+fmtTok(pd.totalGarbageTokens)+" ("+pct(pd.totalGarbageTokens/totalP)+")";
      var gRows=[
        [osT("🗑️ 同请求跨轮重复内容（重复读同文件/重复段落）","🗑️ Duplicate blocks inside prompt"), pd.duplicateTokens, pd.duplicateBlockCount+osT(" 处重复块"," dup blocks"), "#f85149"],
        [osT("📦 >2K 未裁剪巨型工具输出膨胀","📦 Uncompacted >2K tool output bloat"), pd.bloatedToolTokens, pd.bloatedToolCount+osT(" 条超长返回 · 单条最大 "," oversized · max ")+fmtTok(pd.maxSingleToolTokens), "#d29922"],
        [osT("🔌 挂载却从未调用的僵尸 MCP 工具 Schema","🔌 Unused MCP tool definitions"), pd.unusedToolsTokens, osT("挂了 ","Loaded ")+pd.toolDefCount+osT(" 个工具，仅用 "," tools, used ")+pd.usedToolCount+osT(" 个",""), "#a879ff"],
        [osT("📢 <system-reminder> 与历史报错残骸","📢 Injected reminders & stale error outputs"), pd.noiseTokens, pd.noiseBlockCount+osT(" 处噪音残留"," noise items")+((pd.cacheControlCount||0)>0?(" · "+pd.cacheControlCount+osT(" 个显式缓存断点"," cache_control")):""), "#f0883e"],
        [osT("🧰 角色底盘：System 指令 / 工具结果总占","🧰 Role base: System / All tool results"), pd.systemTokens+pd.toolResultsTokens, "System "+fmtTok(pd.systemTokens)+" + ToolResult "+fmtTok(pd.toolResultsTokens), "#4c8dff"]
      ];
      rightHtml=gRows.map(function(gr){
        var pShare=Math.min(1, gr[1]/totalP);
        return '<div class="tstep"><div class="tstep-top"><span>'+esc(gr[0])+'</span><span class="mono"><b>'+fmtTok(gr[1])+'</b> ('+pct(pShare)+')</span></div>'
          +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(pShare*100))+'%;background:'+gr[3]+'"></i></div>'
          +'<div class="muted" style="font-size:11px">'+esc(gr[2])+'</div></div>';
      }).join("");
    } else {
      var bustLbl={
        none:osT("✓ 历史复读部分已命中缓存（仍在消耗约 0.1× 窗口额度）","✓ Repeated history hit cache (still consumes ~0.1× window quota)"),
        account_switch:osT("🚨 换号切线导致缓存全失效重算","🚨 Account failover busted cache"),
        ttl_coffee_5_20m:osT("☕ 停顿 5–20 分钟刚好越过 TTL 导致缓存过期重算","☕ 5–20m pause expired upstream cache TTL"),
        ttl_expired:osT("🌙 停顿 >20 分钟导致上游缓存过期重算","🌙 >20m idle expired upstream cache"),
        partial_prefix_mutation:osT("🟡 中段前缀被动态内容截断导致半命中漏损","🟡 Mid-prompt prefix mutation caused partial miss"),
        no_cache_or_prefix:osT("🚨 头部前缀变动或无缓存通道全价重算","🚨 Prefix mutated or uncached route"),
        unreported:osT("ℹ️ 历史流式本地估算记录（上游未返回缓存字段，已隔离不计入破缓存）","ℹ️ Historical stream-estimated record (cache unreported, excluded from bust)")
      }[picked.cacheBustReason]||"";
      rightBadge=osT("历史复读 ","Repeated ")+pct(picked.repeatedHistoryTokens/totalP);
      var tRows=[
        [osT("✨ 本轮真正新增有效信息（当前提问+新返回）","✨ Net new information added this turn"), picked.netNewTokens, "#3fb950"],
        [osT("♻️ 跨轮重复携带的旧历史（实报命中缓存）","♻️ Repeated old history (verified cache hit)"), picked.cacheKnown?Math.min(picked.repeatedHistoryTokens, picked.cacheReadTokens):0, "#d29922"],
        [osT("🔥 破缓存全价重算的旧历史（实报真浪费）","🔥 Cache-busted repeated history (verified waste)"), picked.cacheBustTokens, "#f85149"],
        [osT("🦴 其中 >20 轮以前的远古死历史尾巴","🦴 Ancient >20-turn dead history tail"), w.olderThan20TurnsTokens, "#ff7b72"]
      ];
      rightHtml='<div class="xray-meta" style="margin-bottom:8px">'+esc(bustLbl)+'<br><span class="muted">'+osT("注：该记录为历史台账轨迹还原；经 :8788 新发起的请求将自动展示 JSON 报文内部「重复文件块 / >2K工具膨胀 / 僵尸MCP工具 / 提醒噪音」四项精确拆解。","Historical trajectory record; new requests through :8788 automatically include full JSON payload 4-garbage breakdown.")+'</span></div>'
        +tRows.map(function(tr){
          var pShare=Math.min(1, tr[1]/totalP);
          return '<div class="tstep"><div class="tstep-top"><span>'+esc(tr[0])+'</span><span class="mono"><b>'+fmtTok(tr[1])+'</b> ('+pct(pShare)+')</span></div>'
            +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(pShare*100))+'%;background:'+tr[2]+'"></i></div></div>';
        }).join("");
    }
  } else {
    w=avg.windows;
    totalP=Math.max(1, avg.avgPromptTokens||1);
    turns=avg.avgEffectiveTurns;
    modeBadge=num(avg.sampleCount)+osT(" 条多轮样本均值"," multi-turn avg");
    summaryHtml=osT("多轮对话单次请求平均总输入：","Avg multi-turn prompt: ")+"<b>"+num(avg.avgPromptTokens)+" tok</b> · "
      +osT("平均所处轮数：第 ","Avg turn depth: ")+"<b>"+num(turns)+osT(" 轮"," turns")+"</b><br>"
      +osT("铁律：最近 3–5 轮真正干活的上下文占比极小，绝大多数 Token 都花在搬运固定底座与 >20 轮陈旧历史上。","Only a tiny fraction is recent 3–5 turns; most tokens haul static schemas and >20-turn stale history.");
    var pg=ctxWasteData.payloadGarbageSummary||{sampledRequests:0};
    if(pg.sampledRequests>0){
      var pgTot=Math.max(1, pg.sampledPromptTokens||1);
      rightBadge=num(pg.sampledRequests)+osT(" 条报文实测"," probed reqs");
      rightHtml=[
        [osT("🗑️ 跨轮重复内容（重复读文件/段落）","🗑️ Duplicate blocks"), pg.duplicateTokens, "#f85149"],
        [osT("📦 >2K 未裁剪巨型工具输出膨胀","📦 >2K bloated tool outputs"), pg.bloatedToolTokens, "#d29922"],
        [osT("🔌 挂载未用的僵尸 MCP 工具定义","🔌 Unused MCP tool schemas"), pg.unusedToolsTokens, "#a879ff"],
        [osT("📢 <system-reminder> 与报错残骸","📢 Reminders & error residue"), pg.noiseTokens, "#f0883e"],
        [osT("🧰 全部工具返回结果合计 (Tool Results)","🧰 All tool results total"), pg.toolResultsTokens, "#4c8dff"]
      ].map(function(gr){
        var pShare=Math.min(1, gr[1]/pgTot);
        return '<div class="tstep"><div class="tstep-top"><span>'+esc(gr[0])+'</span><span class="mono"><b>'+fmtTok(gr[1])+'</b> ('+pct(pShare)+')</span></div>'
          +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(pShare*100))+'%;background:'+gr[2]+'"></i></div></div>';
      }).join("");
    } else {
      var ov=ctxWasteData.overview||{};
      var ovTot=Math.max(1, ov.totalPromptTokens||1);
      rightBadge=osT("全时段净化构成","Purified composition");
      rightHtml=[
        [osT("✨ 全时段真正新增有效输入","✨ Truly new net input"), ov.trulyNewInputTokens||0, "#3fb950"],
        [osT("♻️ 实报命中缓存的旧历史复读（耗 0.1× 配额）","♻️ Verified cached history repeat (0.1× quota)"), ov.cachedRepeatTokens||0, "#36d6c3"],
        [osT("🔥 实报真破缓存 100% 原价重算浪费","🔥 Verified cache-bust full-price waste"), ov.cacheBustWasteTokens||0, "#f85149"],
        [osT("📦 历史未报缓存流式估算子集（已隔离）","📦 Historical unreported stream subset (isolated)"), ov.unreportedPromptTokens||0, "#8b98a9"],
        [osT("🦴 >20 轮远古死历史累计搬运量","🦴 >20-turn ancient history hauled"), ov.ancientOver20TurnsTokens||0, "#ff7b72"]
      ].map(function(gr){
        var pShare=Math.min(1, gr[1]/ovTot);
        return '<div class="tstep"><div class="tstep-top"><span>'+esc(gr[0])+'</span><span class="mono"><b>'+fmtTok(gr[1])+'</b> ('+pct(pShare)+')</span></div>'
          +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(pShare*100))+'%;background:'+gr[2]+'"></i></div></div>';
      }).join("");
    }
  }

  document.getElementById("xrayModeBadge").textContent=modeBadge;
  document.getElementById("xraySummaryMeta").innerHTML=summaryHtml;
  document.getElementById("xrayGarbageBadge").textContent=rightBadge;
  document.getElementById("xrayGarbageBody").innerHTML=rightHtml;

  var ladder=[
    [osT("🧱 固定底座（System 提示词 + 工具定义 / 首轮基线）","🧱 Base (System prompt + Tool schemas / Turn 1)"), w.baseSystemAndToolsTokens, "#4c8dff"],
    [osT("⚡ 当前最新 1 轮对话用度","⚡ Latest 1 turn"), w.last1TurnTokens, "#3fb950"],
    [osT("💬 最近 3 轮对话合计","💬 Last 3 turns cumulative"), w.last3TurnsTokens, "#36d6c3"],
    [osT("💬 最近 5 轮对话合计","💬 Last 5 turns cumulative"), w.last5TurnsTokens, "#58a6ff"],
    [osT("📂 最近 10 轮对话合计","📂 Last 10 turns cumulative"), w.last10TurnsTokens, "#a879ff"],
    [osT("📚 最近 20 轮对话合计","📚 Last 20 turns cumulative"), w.last20TurnsTokens, "#d29922"],
    [osT("🚨 20 轮以前的陈旧死历史（每发一句都在陪葬重发！）","🚨 Older than 20 turns (stale history dragged every turn!)"), w.olderThan20TurnsTokens, "#f85149"]
  ];
  document.getElementById("xrayTurnLadder").innerHTML=ladder.map(function(row){
    var share=Math.min(1, (row[1]||0)/totalP);
    return '<div class="tstep"><div class="tstep-top"><span>'+esc(row[0])+'</span><span class="mono"><b>'+num(row[1]||0)+' tok</b> ('+pct(share)+')</span></div>'
      +'<div class="tstep-bar"><i style="width:'+Math.max(2,Math.round(share*100))+'%;background:'+row[2]+'"></i></div></div>';
  }).join("");
}

var latestOptimizerCfg=null;
function saveOptimizerPatch(patch){
  var msgEl=document.getElementById("optSaveMsg");
  if(msgEl){ msgEl.textContent=osT("保存中…","Saving…"); msgEl.className="msg"; }
  fetch("/api/token-optimizer",{
    method:"POST",
    headers:{"content-type":"application/json"},
    body:JSON.stringify(patch||{})
  }).then(function(r){ return r.json().then(function(j){ return {ok:r.ok, j:j}; }); })
    .then(function(res){
      if(!res.ok||!res.j||!res.j.ok) throw new Error((res.j&&res.j.error)||"Save failed");
      if(msgEl){ msgEl.textContent=osT("✓ 省钱策略已热生效","✓ Optimizer applied live"); msgEl.className="msg ok"; }
      load();
    }).catch(function(e){
      if(msgEl){ msgEl.textContent=osT("保存失败：","Failed: ")+e.message; msgEl.className="msg bad"; }
    });
}

function renderActiveOptimizer(d){
  var optWrap=d.tokenOptimizer||{};
  var cfg=optWrap.config||{peakDodge:false,expiringHarvester:false,softWatermarkEnabled:false,softWatermark:0.88,tailGuard:false,tailGuardMaxTokens:16000,adaptiveEffort:false};
  latestOptimizerCfg=cfg;
  var arb=optWrap.peakArbitrage||{opencodeIn2xPeak:false,zaiInHalfPriceOffPeak:true,statusZh:"",statusEn:""};
  var expAccs=optWrap.expiringAccounts||[];
  var tl=(d.contextWaste&&d.contextWaste.toolLeaderboard)||{};
  var enabledCount=[cfg.peakDodge,cfg.expiringHarvester,cfg.softWatermarkEnabled,cfg.tailGuard,cfg.adaptiveEffort].filter(Boolean).length;

  document.getElementById("optCockpitTitle").textContent=osT("⚡ 主动省 Token 与智能错峰调度引擎（Active Token Optimizer）","⚡ Active Token Optimizer & Peak-Dodge Engine");
  var badgeEl=document.getElementById("optStatusBadge");
  badgeEl.textContent=enabledCount+"/5 "+osT("项护栏开启","guards active");
  badgeEl.className="pill "+(enabledCount>=3?"ok":(enabledCount>0?"warn":""));

  var expTxt=expAccs.length>0
    ? (" · 🎯 "+osT("发现 "+expAccs.length+" 个临期未烧完包月窗口（最近 "+expAccs[0].label+" 剩 "+Math.round(expAccs[0].unusedRatio*100)+"% 额度、"+expAccs[0].hoursLeft+"h 后作废）","Found "+expAccs.length+" expiring window(s) ("+expAccs[0].label+" "+Math.round(expAccs[0].unusedRatio*100)+"% left, resets in "+expAccs[0].hoursLeft+"h)"))
    : "";
  document.getElementById("optArbitrageBanner").textContent=osT(arb.statusZh||"", arb.statusEn||"")+expTxt;

  var recBtn=document.getElementById("optEnableRecBtn");
  var allRecOn=cfg.peakDodge && cfg.expiringHarvester && cfg.softWatermarkEnabled && cfg.tailGuard;
  recBtn.textContent=allRecOn ? osT("✓ 推荐四重护栏运行中","✓ 4 Core Guards Active") : osT("⚡ 一键开启推荐省钱护栏","⚡ Enable 4 Safe Guards");
  recBtn.onclick=function(){
    saveOptimizerPatch({peakDodge:true, expiringHarvester:true, softWatermarkEnabled:true, softWatermark:0.88, tailGuard:true, tailGuardMaxTokens:16000});
  };

  var savedTail=tl.tailGuardSavedTokens||0;
  var items=[
    {k:"peakDodge", on:!!cfg.peakDodge, t:osT("⏱️ 高峰 2× 自动错峰","⏱️ 2× Peak Auto-Dodge"), d:osT("OpenCode Go 工作日 2× 高峰时段，新会话自动前移 1× 平价 OpenDesign / 0.5× 半价 Z.ai（不拆热缓存）","During OpenCode 2× peak, route new sessions to 1× OpenDesign / 0.5× Z.ai without breaking warm cache")},
    {k:"expiringHarvester", on:!!cfg.expiringHarvester, t:osT("🌾 临期额度收割机","🌾 Expiring Quota Harvester"), d:osT("距重置 <24h 且剩余 >25% 的包月窗口自动提权，优先烧完即将作废的沉没月租","Prioritize subscription windows resetting in <24h with >25% unused capacity")},
    {k:"softWatermarkEnabled", on:!!cfg.softWatermarkEnabled, t:osT("🛡️ 88% 软水位保缓存","🛡️ 88% Soft-Watermark Pin"), d:osT("新会话在 "+Math.round((cfg.softWatermark||0.88)*100)+"% 提前绕行，把 88%–97% 缓冲留给已建缓存长对话跑完，防中途换号破缓存","Steer new sessions away at "+Math.round((cfg.softWatermark||0.88)*100)+"% so cached chats finish before hitting 97% hard switch")},
    {k:"tailGuard", on:!!cfg.tailGuard, t:osT("✂️ >16K 尾部零损折叠","✂️ >16K Cache-Safe Tail Guard"), d:osT("仅折叠最后一轮刚追加的超 16K 巨型工具倾倒，前序 1..N-1 字节零改动 100% 保缓存"+(savedTail>0?"（已省 "+fmtTok(savedTail)+"）":""),"Compact only the latest >16K tool dump; turns 1..N-1 stay 100% untouched for cache"+(savedTail>0?" (saved "+fmtTok(savedTail)+")":""))},
    {k:"adaptiveEffort", on:!!cfg.adaptiveEffort, t:osT("🧠 轻量轮次自适应推理","🧠 Adaptive Effort Step-Down"), d:osT("客户端未显式开启 thinking 时，短工具回传由默认 max 降为 medium，砍掉 60–100s 长思考空转","Step down default max effort to medium on routine small tool continuations")}
  ];
  var grid=document.getElementById("optSwitchesGrid");
  grid.innerHTML=items.map(function(it){
    return '<div class="opt-card '+(it.on?"on":"")+'" data-opt-toggle="'+esc(it.k)+'" role="button" tabindex="0">'
      +'<div class="opt-card-hd"><span>'+esc(it.t)+'</span><span class="vtag '+(it.on?"best":"")+'">'+(it.on?osT("已开启 ON","ON"):osT("关闭 OFF","OFF"))+'</span></div>'
      +'<div class="opt-card-desc">'+esc(it.d)+'</div></div>';
  }).join("");
  grid.querySelectorAll("[data-opt-toggle]").forEach(function(el){
    el.addEventListener("click",function(){
      var key=el.getAttribute("data-opt-toggle");
      var patch={}; patch[key]=!(latestOptimizerCfg && latestOptimizerCfg[key]);
      saveOptimizerPatch(patch);
    });
  });
}

function renderStage2Audits(cw){
  if(!cw) return;
  var tl=cw.toolLeaderboard||{items:[],sampledRequests:0,totalToolSchemaTokens:0,totalUnusedSchemaTokens:0,totalToolResultTokens:0,tailGuardSavedTokens:0,tailGuardTriggeredRequests:0};
  var tw=cw.thinkingAndWaitAudit||{timedRequests:0,avgFirstContentMs:0,p90FirstContentMs:0,maxFirstContentMs:0,over15sWaitRequests:0,over60sWaitRequests:0,totalWaitHours:0,totalGenerationHours:0,waitShareOfTotalTime:null,historyThinkingTokens:0,historyThinkingShareOfAssistant:null,hotspots:[]};
  var rc=cw.retryCongestionAudit||{totalRequests:0,multiAttemptRequests:0,extraAttempts:0,http429Count:0,http402Count:0,http5xxCount:0,totalRetryDelayMs:0,switchEvents:0,accountSwitchCacheBustTokens:0,hotspots:[]};

  // 1) 工具与僵尸 MCP 吞金榜
  document.getElementById("toolBoardTitle").textContent=osT("🛠️ 工具与僵尸 MCP 吞金榜","🛠️ Tool & Zombie MCP Leaderboard");
  document.getElementById("toolBoardMeta").textContent=tl.sampledRequests>0?(num(tl.sampledRequests)+osT(" 条探针样本"," probed")):osT("实时采集中","Collecting");
  if((tl.items||[]).length>0){
    var maxToolTok=Math.max.apply(null, tl.items.map(function(x){return x.totalTokens||1;}).concat([1]));
    var headBanner='<div class="xray-meta" style="margin-bottom:8px">'+osT("Schema 总重 ","Schema ")+'<b>'+fmtTok(tl.totalToolSchemaTokens)+'</b>'+osT("（其中未调用白挂 "," (unused ")+'<b class="warn">'+fmtTok(tl.totalUnusedSchemaTokens)+'</b>'+osT("） · 工具返回 "," ) · Results ")+'<b>'+fmtTok(tl.totalToolResultTokens)+'</b>'+(tl.tailGuardSavedTokens>0?(' · <b class="ok">'+osT("尾部折叠已省 ","Tail-Guard saved ")+fmtTok(tl.tailGuardSavedTokens)+'</b>'):'')+'</div>';
    document.getElementById("toolBoardBody").innerHTML=headBanner+tl.items.slice(0,6).map(function(it){
      var vBadge=it.verdict==="zombie_mcp"?'<span class="vtag bad">'+osT("🧟 僵尸MCP(0调用)","🧟 Zombie MCP")+'</span>'
        :it.verdict==="unused_schema"?'<span class="vtag warn">'+osT("未用定义","Unused def")+'</span>'
        :it.verdict==="result_hog"?'<span class="vtag warn">'+osT("📦 返回膨胀","📦 Output hog")+'</span>'
        :'<span class="vtag ok">'+num(it.callCount)+osT("次调用"," calls")+'</span>';
      var bw=Math.max(3, Math.round((it.totalTokens||0)/maxToolTok*100));
      var col=it.verdict==="zombie_mcp"?"#f85149":(it.verdict==="result_hog"?"#d29922":"#4c8dff");
      return '<div class="tstep"><div class="tstep-top"><span class="mono" style="font-size:11.5px"><b>'+esc(short(it.key,28))+'</b> '+vBadge+'</span><span class="mono"><b>'+fmtTok(it.totalTokens)+'</b></span></div>'
        +'<div class="tstep-bar"><i style="width:'+bw+'%;background:'+col+'"></i></div>'
        +'<div class="muted" style="font-size:10.8px">'+osT("定义 ","Def ")+fmtTok(it.defTokens)+(it.unusedDefTokens>0?osT(" (白挂 "+fmtTok(it.unusedDefTokens)+")"," (unused "+fmtTok(it.unusedDefTokens)+")"):"")+' · '+osT("返回 ","Res ")+fmtTok(it.resultTokens)+'</div></div>';
    }).join("");
  } else {
    document.getElementById("toolBoardBody").innerHTML='<div class="xray-meta">'+osT("当前区间暂无新探针工具级明细（切换到「今日 / 24h」或经 :8788 发起带 tools 的请求后，立即列出每个 MCP Server 的僵尸 Schema 与输出膨胀排行）。","Switch to Today/24h or send a tool-enabled request via :8788 to populate per-MCP server schema & output rankings.")+'</div>';
  }

  // 2) 思考推理耗时与首字长等待剖析
  document.getElementById("thinkWaitTitle").textContent=osT("🧠 思考推理耗时 & 首字长等待剖析","🧠 Thinking & First-Token Stall Audit");
  document.getElementById("thinkWaitMeta").textContent=num(tw.timedRequests||0)+osT(" 条计时样本"," timed");
  var waitShareTxt=tw.waitShareOfTotalTime!=null?pct(tw.waitShareOfTotalTime):"—";
  var thShareTxt=tw.historyThinkingShareOfAssistant!=null?(pct(tw.historyThinkingShareOfAssistant)+" ("+fmtTok(tw.historyThinkingTokens)+")"):osT("待新会话采样","Pending sample");
  var hotWaitHtml=(tw.hotspots||[]).slice(0,3).map(function(h){
    return '<div class="muted" style="font-size:11px;margin-top:3px">↳ '+esc(providerLabel(h.provider))+' · <span class="mono">'+esc(short(h.model,24))+'</span>: '+osT("均值 ","avg ")+'<b>'+(h.avgFirstContentMs/1000).toFixed(1)+'s</b> · '+osT("峰值 ","max ")+'<b class="'+(h.maxFirstContentMs>=60000?"bad":"warn")+'">'+(h.maxFirstContentMs/1000).toFixed(1)+'s</b> (&gt;15s ×'+num(h.over15sRequests)+')</div>';
  }).join("");
  document.getElementById("thinkWaitBody").innerHTML=[
    '<div class="xray-meta" style="margin-bottom:8px"><b>⏳ '+osT("首字前思考 / 预填充等待分布：","Pre-Content Thinking / Prefill Wait:")+'</b><br>'
      +osT("均值 ","Avg ")+'<b>'+((tw.avgFirstContentMs||0)/1000).toFixed(1)+'s</b> · P90 <b class="warn">'+((tw.p90FirstContentMs||0)/1000).toFixed(1)+'s</b> · '+osT("最长卡顿 ","Max stall ")+'<b class="bad">'+((tw.maxFirstContentMs||0)/1000).toFixed(1)+'s</b><br>'
      +osT("&gt;15s 长思考请求 ","&gt;15s stalls: ")+'<b class="warn">'+num(tw.over15sWaitRequests||0)+osT(" 次","x")+'</b> · '+osT("&gt;60s 深度卡死 ","&gt;60s stalls: ")+'<b class="bad">'+num(tw.over60sWaitRequests||0)+osT(" 次","x")+'</b></div>',
    '<div class="xray-meta" style="margin-bottom:0"><b>⚖️ '+osT("总等待 vs 真正吐字耗时：","Wait Time vs Text Generation:")+'</b><br>'
      +osT("首字前空等累计 ","Total pre-token wait ")+'<b>'+(tw.totalWaitHours||0)+'h</b> vs '+osT("实际吐字 ","actual streaming ")+'<b>'+(tw.totalGenerationHours||0)+'h</b>（'+osT("等待占 ","wait is ")+'<b class="'+((tw.waitShareOfTotalTime||0)>0.65?"warn":"ok")+'">'+waitShareTxt+'</b>）<br>'
      +osT("历史消息内回传 Thinking 块占助手载荷：","History thinking block share: ")+'<b>'+thShareTxt+'</b>'+hotWaitHtml+'</div>'
  ].join("");

  // 3) 429 拥堵 / 402 耗尽 → 跨号重试破缓存归因链
  document.getElementById("retryBustTitle").textContent=osT("🔄 429 拥堵 / 跨号重试 → 破缓存链","🔄 429 Congestion & Retry → Cache-Bust Chain");
  document.getElementById("retryBustMeta").textContent=num(rc.switchEvents||0)+osT(" 次切号记录"," switches");
  var hotRetryHtml=(rc.hotspots||[]).slice(0,4).map(function(h){
    return '<div class="tstep" style="padding:5px 0"><div class="tstep-top"><span><span class="dot" style="background:'+providerColor(h.provider)+'"></span><b>'+esc(providerLabel(h.provider))+'</b> · <span class="mono muted">'+esc(short(h.model,20))+'</span></span><span class="mono warn">+'+num(h.extraAttempts)+osT(" 次重试"," retries")+'</span></div>'
      +'<div class="muted" style="font-size:10.8px">'+osT("多轮尝试请求 ","Multi-attempt reqs ")+num(h.multiAttemptRequests)+' / '+num(h.requests)+(h.http429Count>0?(' · <b class="bad">429×'+num(h.http429Count)+'</b>'):'')+(h.http402Count>0?(' · <b class="warn">402×'+num(h.http402Count)+'</b>'):'')+'</div></div>';
  }).join("");
  document.getElementById("retryBustBody").innerHTML=
    '<div class="xray-meta" style="margin-bottom:8px">'
    +osT("多轮重试请求 ","Multi-attempt reqs: ")+'<b>'+num(rc.multiAttemptRequests||0)+'</b>'+osT(" 次（额外多打上游 "," (+")+'<b class="warn">'+num(rc.extraAttempts||0)+'</b>'+osT(" 次尝试）"," extra upstream hits)")+'<br>'
    +osT("最终错误：","Final errors: ")+'429 限流 <b class="'+(rc.http429Count>0?"bad":"")+'">'+num(rc.http429Count||0)+'</b> · 402 耗尽 <b class="'+(rc.http402Count>0?"warn":"")+'">'+num(rc.http402Count||0)+'</b> · 5xx <b>'+num(rc.http5xxCount||0)+'</b><br>'
    +osT("连锁代价：","Cascade cost: ")+'<b>'+num(rc.switchEvents||0)+'</b>'+osT(" 次切号直接触发 "," switches caused ")+'<b class="bad">'+fmtTok(rc.accountSwitchCacheBustTokens||0)+'</b>'+osT(" 历史上下文破缓存重算！（开启上方 88% 软水位可提前分流防爆）"," cache-busted prompt tokens! (Enable 88% Soft-Watermark above to prevent mid-chat switches)")
    +'</div>'+(hotRetryHtml||'<div class="muted" style="font-size:11.5px">'+osT("✓ 本时段零重试拥堵热点。","✓ Zero retry congestion hotspots in this window.")+'</div>');
}

function renderContextAnatomy(cw){
  if(!cw||!cw.overview) return;
  ctxWasteData=cw;
  document.getElementById("ctxCockpitTitle").textContent=osT("🔬 战区三 · 上下文轮次阶梯（1·3·5·10·20·>20 轮）& 单次请求 X 光解剖镜","🔬 Zone 3 · Context Turn Ladder (1·3·5·10·20·>20 Turns) & Single-Request X-Ray");
  document.getElementById("ctxCockpitSub").textContent=osT("透视任意单次请求：究竟带了多少轮历史？最近 1·3·5·10·20 轮各占多少 Token？跨轮重复块、>2K 工具倾倒与僵尸 MCP 工具各占多少？","Inspect any single request: turn depth, 1·3·5·10·20-turn cumulative tokens, duplicate blocks, >2K tool dumps, and unused MCP tools");

  var sel=document.getElementById("xraySelect"), prevVal=sel.value;
  var recs=cw.recentRequests||[];
  var defaultPick=recs.find(function(r){return r.sourceMode==="payload_xray";})||recs.find(function(r){return r.effectiveTurns>=10;})||recs[0];
  var opts=['<option value="avg">'+esc(osT("📌 全时段多轮请求平均剖面（"+num((cw.averageMultiTurnSlice||{}).sampleCount||0)+" 条多轮均值）","📌 Multi-turn average profile"))+'</option>'];
  recs.forEach(function(r){
    var tag=r.sourceMode==="payload_xray"?"[Payload解剖] ":"";
    opts.push('<option value="'+r.id+'">'+esc(tag+"#"+r.id+" · "+fmtT(r.ts)+" · 第"+r.effectiveTurns+"轮 · "+fmtTok(r.promptTokens)+" tok ("+r.model+")")+'</option>');
  });
  sel.innerHTML=opts.join("");
  if(prevVal && (prevVal==="avg" || recs.some(function(r){return String(r.id)===prevVal;}))){
    sel.value=prevVal;
  } else if(defaultPick){
    sel.value=String(defaultPick.id);
  }
  renderXRaySelection();

  document.getElementById("depthBucketHead").innerHTML="<tr><th>"+[
    osT("所处对话轮数区间","Turn Depth Bucket"),
    osT("请求次数","Requests"),
    osT("单次平均输入上下文","Avg Prompt / Req"),
    osT("单次平均输出","Avg Output / Req"),
    osT("输入:输出膨胀比","In:Out Bloat"),
    osT("旧历史复读占比","Repeated Share"),
    osT("实报缓存命中率","Real Cache Hit %"),
    osT("真破缓存重算浪费","Verified Bust Waste"),
    osT("平均首字/响应耗时","Avg Wait")
  ].join("</th><th>")+"</th></tr>";
  document.getElementById("depthBucketRows").innerHTML=(cw.depthBuckets||[]).map(function(b){
    var warnCls=b.key==="21-50"?"warn":(b.key==="51+"?"bad":"");
    var hitCell=!b.requests?"—":(b.cacheHitShare==null?'<span class="muted">'+osT("未上报","Unreported")+'</span>':pct(b.cacheHitShare));
    return '<tr><td class="'+warnCls+'"><b>'+esc(osT(b.labelZh,b.labelEn))+'</b></td>'
      +'<td>'+num(b.requests)+'</td>'
      +'<td class="mono"><b>'+(b.requests?fmtTok(b.avgPromptTokens):"—")+'</b></td>'
      +'<td class="mono">'+(b.requests?fmtTok(b.avgOutputTokens):"—")+'</td>'
      +'<td class="mono '+(b.bloatRatio>200?"bad":(b.bloatRatio>80?"warn":""))+'">'+(b.requests?Math.round(b.bloatRatio)+" : 1":"—")+'</td>'
      +'<td>'+(b.requests?pct(b.repeatedShare):"—")+'</td>'
      +'<td>'+hitCell+'</td>'
      +'<td class="mono '+(b.cacheBustTokens>100000?"bad":"")+'">'+(b.requests?fmtTok(b.cacheBustTokens):"—")+'</td>'
      +'<td class="mono">'+(b.avgWaitMs==null?"—":(b.avgWaitMs/1000).toFixed(1)+" s")+'</td></tr>';
  }).join("")||empty(9);
}
document.getElementById("xraySelect").addEventListener("change", renderXRaySelection);

/* 战区四：订阅盈亏、出口归因与一键止损 */
function renderMoneyLedger(ml, range){
  if(!ml||!ml.summary) return;
  var s=ml.summary;
  var rangeText={today:osT("今日","Today"),"24h":osT("近 24 小时","Last 24h"),"7d":osT("近 7 天","Last 7d"),"30d":osT("近 30 天","Last 30d"),all:osT("全部历史","All time")}[range]||range;
  document.getElementById("cockpitTitle").textContent=osT("💰 战区四 · 订阅回本红黑榜、客户端归因与一键止损行动单","💰 Zone 4 · Subscription ROI, Client Attribution & 1-Click Stop-Loss");
  document.getElementById("cockpitSub").textContent=osT("把包月沉没费、Google 官方赠金、按量现金与客户端消耗放在同一校准口径下对账","Unifies sunk monthly fees, Google promo credits, PAYG cash, and client consumption on calibrated value");
  document.getElementById("techDividerTitle").textContent=osT("📊 战区五 · 展开查看：7天/5h 窗口额度对账 · 输出速度分位 · 30天日历堆叠 · 原始供应商/账号/客户端明细表","📊 Zone 5 · Expand Raw Details: Window Quotas · Output Speed · 30d Daily Stack · Raw Tables");

  var calBanner=document.getElementById("moneyCalibBanner");
  var diffCal=(s.periodRawApiValueUsd||0)-(s.periodApiValueUsd||0);
  if(diffCal>1){
    calBanner.hidden=false;
    calBanner.innerHTML='⚖️ <b>'+osT("价值去水分校准说明：","Value Calibration Note: ")+'</b>'
      +osT("本时段原始未校准按量面值为 ","Uncalibrated raw list value was ")+'<b>'+fmtUsd(s.periodRawApiValueUsd)+'</b>'
      +osT("（因包含 "," (due to ")+fmtTok(s.calibratedEstimatedTokens)+osT(" 未上报缓存的流式估算输入）；按同渠道实测缓存命中率折算后，真实等价算力价值校准为 "," unreported stream-estimated input); calibrated with measured channel cache hit rate, true API value is ")
      +'<b class="ok">'+fmtUsd(s.periodApiValueUsd)+'</b>'+osT("，已自动剔除 "," — stripped ")+'<b>'+fmtUsd(diffCal)+'</b>'+osT(" 虚高水分！"," of artificial inflation!");
  } else {
    calBanner.hidden=true;
  }

  var issueCount=(ml.wasteItems||[]).filter(function(w){return w.severity!=="good";}).length;
  document.getElementById("wasteHeadTitle").textContent=osT("🔍 浪费体检与一键止损清单（按金额影响排序）","🔍 Waste Diagnosis & 1-Click Stop-Loss Actions");
  document.getElementById("wasteHeadMeta").textContent=issueCount
    ? osT("共发现 "+issueCount+" 个省钱/提速切入点","Found "+issueCount+" optimization point(s)")
    : osT("未发现明显资金浪费","No money leaks detected");
  var items=ml.wasteItems||[];
  document.getElementById("wasteGrid").innerHTML=items.length?items.map(function(w, idx){
    var badge=w.category==="unpriced"?osT("❓ 缺月费档位","❓ Plan Missing")
      :w.severity==="good"?osT("💚 省下 ","💚 Saved ")+fmtUsd(w.amountUsd)
      :w.amountUsd!=null?(w.severity==="critical"?osT("🚨 白亏 ","🚨 Wasted "):osT("⚠️ 多花 ","⚠️ Leak "))+fmtUsd(w.amountUsd)
      :osT("🚦 拥堵偏科","🚦 Bottleneck");
    var actHtml="";
    if(w.unpricedAccount && w.unpricedAccount.options && w.unpricedAccount.options.length){
      var selId="inlinePlan_"+idx;
      var opts='<option value="">'+osT("— 选择该账号实际月费档位 —","— Pick monthly plan tier —")+'</option>'+w.unpricedAccount.options.map(function(o){
        return '<option value="'+esc(o.id)+'">'+esc(osT(o.labelZh,o.labelEn))+'</option>';
      }).join("");
      actHtml='<div class="witem-act"><select id="'+selId+'" aria-label="'+esc(w.unpricedAccount.label)+'">'+opts+'</select>'
        +'<button type="button" class="btn primary sm" data-save-acc="'+esc(w.unpricedAccount.accountId)+'" data-sel="'+selId+'">'+osT("保存并立即重算账单","Save & Recalculate")+'</button></div>';
    } else if(w.actionHref){
      actHtml='<div class="witem-act"><a class="btn primary sm" href="'+esc(w.actionHref)+'">'+esc(osT(w.actionLabelZh||"立即处理 →",w.actionLabelEn||"Fix now →"))+'</a></div>';
    }
    return '<div class="witem '+esc(w.severity)+'"><div class="witem-top"><div class="witem-title">'+esc(osT(w.titleZh,w.titleEn))+'</div><span class="witem-badge">'+badge+'</span></div><div class="witem-desc">'+esc(osT(w.detailZh,w.detailEn))+'</div>'+actHtml+'</div>';
  }).join(""):'<div class="muted">'+osT("当前无浪费告警。","No waste warnings right now.")+'</div>';

  document.querySelectorAll("[data-save-acc]").forEach(function(btn){
    btn.addEventListener("click",function(){
      saveInlinePlan(btn.getAttribute("data-save-acc"), btn.getAttribute("data-sel"), btn);
    });
  });

  // 三列归因
  document.getElementById("flowCol1Title").textContent=osT("① 钱从哪来 · 各渠道实付 vs 校准产出盈亏","① Money Sources · Spend vs Calibrated Value");
  document.getElementById("flowCol1Meta").textContent=rangeText;
  var srcs=ml.sources||[];
  var maxSrcBar=Math.max.apply(null,srcs.map(function(x){return Math.max(x.committedCostUsd||0,x.apiValueUsd||0);}).concat([1]));
  document.getElementById("flowSources").innerHTML=srcs.length?srcs.map(function(r){
    var fBadge=r.fundingKind==="promo_credit"?'<span class="vtag info">'+osT("赠金 $0自付","Promo $0")+'</span>'
      :r.fundingKind==="payg"?'<span class="vtag warn">'+osT("按量扣现","PAYG")+'</span>'
      :r.fundingKind==="free"?'<span class="vtag ok">'+osT("免费","Free")+'</span>'
      :r.monthlyUsd!=null?'<span class="muted">$'+Math.round(r.monthlyUsd)+osT("/月","/mo")+'</span>'
      :'<span class="vtag warn">'+osT("未设月费","No plan")+'</span>';
    var vHtml="";
    if(r.verdictTag==="severe_idle") vHtml='<span class="vtag bad">'+osT("🚨 闲置净亏 ","🚨 Idle loss ")+fmtUsd(Math.abs(r.netGainUsd||0))+'</span>';
    else if(r.verdictTag==="under_roi") vHtml='<span class="vtag warn">'+osT("⚠️ 亏 ","⚠️ Loss ")+fmtUsd(Math.abs(r.netGainUsd||0))+" ("+(r.roiMultiple?r.roiMultiple.toFixed(2)+"×":"—")+')</span>';
    else if(r.verdictTag==="super_roi") vHtml='<span class="vtag ok">'+osT("🔥 赚 +","🔥 Gain +")+fmtUsd(r.netGainUsd||0)+" ("+(r.roiMultiple?r.roiMultiple.toFixed(1)+"×":"")+')</span>';
    else if(r.verdictTag==="healthy_roi") vHtml='<span class="vtag ok">'+osT("✓ 回本 ","✓ ROI ")+(r.roiMultiple?r.roiMultiple.toFixed(1)+"×":"—")+'</span>';
    else if(r.verdictTag==="unpriced") vHtml='<span class="vtag warn">'+osT("❓ 产出 ","❓ Value ")+fmtUsd(r.apiValueUsd)+'</span>';
    else if(r.verdictTag==="promo") vHtml='<span class="vtag info">'+osT("🎁 抵扣 ","🎁 Promo ")+fmtUsd(r.apiValueUsd)+'</span>';
    else if(r.verdictTag==="payg") vHtml='<span class="vtag warn">'+osT("💸 实扣 ","💸 Billed ")+fmtUsd(r.committedCostUsd)+'</span>';
    else vHtml='<span class="muted">'+fmtUsd(r.apiValueUsd)+'</span>';
    var wPct=Math.max(3,Math.round(Math.max(r.committedCostUsd||0,r.apiValueUsd||0)/maxSrcBar*100));
    var barCol=(r.verdictTag==="severe_idle")?"#f85149":(r.verdictTag==="under_roi")?"#d29922":providerColor(r.provider);
    var unitTxt=r.effectiveUsdPerMTotal!=null?(fmtUnitUsd(r.effectiveUsdPerMTotal)+"/M · "):"";
    var idleTxt=r.liveIdleRatio!=null?osT("空闲 ","Idle ")+Math.round(r.liveIdleRatio*100)+"% · "+r.readyAccounts+"/"+r.accounts+osT(" 可用"," ready"):(r.accounts?r.readyAccounts+"/"+r.accounts+osT(" 可用"," ready"):"");
    var spanHint=(r.activeDays!=null && s.periodDays>1 && r.activeDays<s.periodDays*0.9)?osT(" ("+r.activeDays.toFixed(1)+"天在役)"," ("+r.activeDays.toFixed(1)+"d active)"):"";
    return '<div class="frow"><div class="frow-top"><span class="frow-name"><span class="dot" style="background:'+providerColor(r.provider)+'"></span>'+esc(providerLabel(r.provider))+' '+fBadge+'</span>'+vHtml+'</div>'
      +'<div class="frow-bar"><i style="width:'+wPct+'%;background:'+barCol+'"></i></div>'
      +'<div class="frow-sub"><span>'+osT("实摊 ","Paid ")+fmtUsd(r.committedCostUsd)+spanHint+osT(" → 校准产出 "," → True val ")+fmtUsd(r.apiValueUsd)+(r.wasCalibrated?osT(" (已去水分)"," (cal)"):"")+'</span><span>'+esc(unitTxt+idleTxt)+'</span></div></div>';
  }).join(""):'<div class="muted">'+osT("暂无渠道数据","No source data")+'</div>';

  document.getElementById("flowCol2Title").textContent=osT("② 出口统一 · 被哪个软件吃掉的","② Unified Exit · By Client App");
  document.getElementById("flowCol2Meta").textContent=osT("按校准价值归因","By calibrated value");
  var clis=ml.clients||[];
  document.getElementById("flowClients").innerHTML=clis.length?clis.map(function(c){
    var share=c.apiValueUsd>0?c.shareOfValue:c.shareOfTokens;
    var wPct=Math.max(3,Math.round(share*100));
    return '<div class="frow"><div class="frow-top"><span class="frow-name">'+esc(clientLabel(c.client))+'</span><span class="frow-val">'+fmtUsd(c.apiValueUsd)+' <span class="muted">('+pct(share)+')</span></span></div>'
      +'<div class="frow-bar"><i style="width:'+wPct+'%;background:#4c8dff"></i></div>'
      +'<div class="frow-sub"><span>'+num(c.requests)+osT(" 次 · "," reqs · ")+fmtTok(c.totalTokens)+' tok</span><span>'+osT("实报命中 ","Hit ")+pct(c.cacheHitRatio)+(c.errors>0?' · <b class="bad">'+num(c.errors)+osT(" 错"," err")+'</b>':'')+'</span></div></div>';
  }).join(""):'<div class="muted">'+osT("暂无客户端记录","No client records")+'</div>';

  document.getElementById("flowCol3Title").textContent=osT("③ 模型统一 · 按校准算力价值排行","③ Unified Models · Calibrated Value");
  document.getElementById("flowCol3Meta").textContent="Top "+(ml.models||[]).length;
  var mods=(ml.models||[]).slice(0,7);
  document.getElementById("flowModels").innerHTML=mods.length?mods.map(function(m){
    var wPct=Math.max(3,Math.round((m.shareOfValue||0)*100));
    return '<div class="frow"><div class="frow-top"><span class="frow-name" title="'+esc(m.model)+'">'+esc(short(m.model,26))+' <span class="muted">· '+esc(providerLabel(m.provider))+'</span></span><span class="frow-val">'+fmtUsd(m.apiValueUsd)+'</span></div>'
      +'<div class="frow-bar"><i style="width:'+wPct+'%;background:#a879ff"></i></div>'
      +'<div class="frow-sub"><span>'+num(m.requests)+osT(" 次 · "," reqs · ")+fmtTok(m.totalTokens)+' tok</span><span>'+osT("命中 ","Hit ")+pct(m.cacheHitRatio)+'</span></div></div>';
  }).join(""):'<div class="muted">'+osT("暂无模型消费记录","No model usage")+'</div>';
}
function renderDaily(rows){
  var sec=document.getElementById("dailySection");
  rows=rows||[]; sec.hidden=!rows.length; if(!rows.length) return;
  document.getElementById("dailyTitle").textContent=osT("最近 30 天每天用了谁 · 按官方按量单价折算","Last 30 days by provider · at list prices");
  document.getElementById("dailyCsv").textContent=osT("导出 CSV","Export CSV");
  var days=[], provs=[], byDay={};
  rows.forEach(function(r){ if(days.indexOf(r.day)<0) days.push(r.day); if(provs.indexOf(r.provider)<0) provs.push(r.provider); (byDay[r.day]=byDay[r.day]||{})[r.provider]=r; });
  days.sort();
  var tot={}; rows.forEach(function(r){if(!(r.provider in tot)) tot[r.provider]=0; tot[r.provider]=tot[r.provider]==null||r.valueUsd==null?null:tot[r.provider]+r.valueUsd;});
  provs.sort(function(a,b){return (tot[b]||0)-(tot[a]||0);});
  var max=Math.max.apply(null,days.map(function(d){return provs.reduce(function(s,p){return s+((byDay[d][p]||{}).valueUsd||0);},0);}).concat([1]));
  var W=800, H=160, step=W/days.length, bw=Math.max(4,Math.min(40,step-6)), every=Math.ceil(days.length/8);
  var svg='<svg viewBox="0 0 '+W+' '+(H+18)+'" style="width:100%;height:auto;display:block">';
  days.forEach(function(d,i){
    var x=i*step+(step-bw)/2, y=H, sum=0, tip=[d];
    provs.forEach(function(p){ var r=byDay[d][p]; if(!r||r.valueUsd<=0) return; var h=r.valueUsd/max*H; y-=h; sum+=r.valueUsd;
      tip.push(providerLabel(p)+" $"+r.valueUsd.toFixed(2)+" · "+fmtTok(r.totalTokens));
      svg+='<rect x="'+x+'" y="'+y.toFixed(1)+'" width="'+bw+'" height="'+h.toFixed(1)+'" fill="'+providerColor(p)+'"><title>'+esc(tip[0]+" · "+tip[tip.length-1])+'</title></rect>'; });
    if(i%every===0) svg+='<text x="'+(x+bw/2)+'" y="'+(H+14)+'" font-size="10" text-anchor="middle" fill="currentColor" opacity=".6">'+d.slice(5)+'</text>';
  });
  svg+='</svg>';
  document.getElementById("dailyChart").innerHTML=svg;
  document.getElementById("dailyLegend").innerHTML=provs.map(function(p){return '<span style="margin-right:12px"><span class="dot" style="background:'+providerColor(p)+'"></span>'+esc(providerLabel(p))+' '+(tot[p]==null?'—':'$'+Math.round(tot[p]).toLocaleString())+'</span>';}).join("")+osT(" · 30 天合计"," · 30-day total");
}
function load(){
  var range=document.getElementById("range").value;
  var bucket=document.getElementById("bucket").value;
  var msg=document.getElementById("msg"); msg.textContent=osT("加载中…","Loading…"); msg.className="msg";
  fetch("/api/tokens?range="+encodeURIComponent(range)+"&bucket="+encodeURIComponent(bucket)+"&speedMin="+document.getElementById("analysisMin").value)
    .then(function(r){ if(!r.ok) throw new Error("HTTP "+r.status); return r.json(); })
    .then(function(d){ render(d); msg.textContent=""; })
    .catch(function(e){ msg.textContent=osT("加载失败：","Load failed: ")+e.message; msg.className="msg bad"; });
}
function prevDelta(cur,prev){
  if(prev==null||cur==null)return "";
  if(!prev)return cur?osT("上一时段为 0","previous period was 0"):"";
  var r=(cur-prev)/prev, up=r>=0;
  return '<span class="'+(up?"warn":"ok")+'">'+(up?"↑ ":"↓ ")+Math.abs(r*100).toFixed(0)+'%</span>';
}
function renderPrev(p,t){
  var a=document.getElementById("totalPrev"), b=document.getElementById("costPrev");
  if(!p){a.innerHTML="";b.innerHTML="";return;}
  var lbl=osT("比上一同长时段 ","vs previous period ");
  a.innerHTML=lbl+prevDelta(t.totalTokens||0,p.totalTokens)+' <span class="muted">('+fmtTok(p.totalTokens)+')</span>';
  b.innerHTML=lbl+prevDelta(t.costUsd,p.costUsd)+' <span class="muted">('+fmtUsd(p.costUsd)+')</span>';
}
function render(d){
  syncRangeTabs(d.range);
  renderGodEyeMasterAndMatrix(d.moneyLedger, d.contextWaste, d.range);
  renderActiveOptimizer(d);
  renderCacheDeepDive(d.contextWaste);
  renderStage2Audits(d.contextWaste);
  renderContextAnatomy(d.contextWaste);
  renderMoneyLedger(d.moneyLedger, d.range);
  speedData=d.speedAnalysis; renderSpeedAnalysis();
  renderValue(d.providerValue);
  renderQuotas(d.quotas);
  renderMeters(d.planMeters);
  renderAdvice(d.advice);
  renderDaily(d.dailyByProvider);
  var t=d.totals||{};
  var total=t.totalTokens||0;
  document.getElementById("totalTokens").textContent=fmtTok(total);
  document.getElementById("totalTokens").title=num(total);
  document.getElementById("totalSub").textContent=osT("输入 ","Input ")+fmtTok(t.inputTokens)+osT(" / 输出 "," / Output ")+fmtTok(t.outputTokens)+osT(" · 已上报缓存 "," · Reported cache ")+((t.cacheKnownRequests||0)?fmtTok(t.cacheKnownReadTokens):osT("未知","Unknown"));
  document.getElementById("tokenRows").textContent=(t.tokenRequests||0)+osT(" 条用量 · 其中估算 "," with usage · estimated ")+(t.estimatedRequests||0);
  document.getElementById("totalCost").textContent=fmtUsd(t.costUsd);
  document.getElementById("costSub").textContent=osT("已按渠道实测命中率校准估算记录 · 非实际账单","Calibrated with measured cache hit · Not a bill");
  renderPrev(d.previous,t);
  var denom=(t.cacheKnownInputTokens||0)+(t.cacheKnownReadTokens||0);
  var hit=denom?((t.cacheKnownReadTokens||0)/denom):null;
  document.getElementById("cacheHit").textContent=hit==null?"—":pct(hit);
  document.getElementById("cacheSub").textContent=osT("已上报缓存的请求 ","Requests reporting cache ")+num(t.cacheKnownRequests||0)+" / "+num(t.requests||0)+osT("；其余未知","; others unknown");
  document.getElementById("cachePill").textContent=(t.cacheKnownRequests||0)?osT("部分或全部已上报","Reported subset"):osT("未知","Unknown");
  renderHeatmap(d.activity||[]);
  renderRhythm(d.rhythm||[]);
  var providers=(d.byProvider||[]).filter(function(p){return p.totalTokens>0 || (p.requests>0 && p.provider!=="unknown");});
  var activeAccounts=(d.byAccount||[]).filter(function(a){return a.totalTokens>0;}).length;
  var activeModels=(d.byModel||[]).filter(function(m){return m.totalTokens>0;}).length;
  document.getElementById("active").textContent=activeAccounts+" / "+activeModels;
  document.getElementById("activeSub").textContent=osT("账号 / 模型 · 连接数 ","Accounts / models · Connections ")+num(t.requests);
  document.getElementById("reqPill").textContent=num(t.requests)+osT(" 次"," requests");
  document.getElementById("speedLabel").textContent=osT("平均输出速度","Average output speed");
  document.getElementById("speedColumn").textContent=osT("输出速度","Output speed");
  document.getElementById("speed").textContent=t.outputTokensPerSecond==null?"—":t.outputTokensPerSecond.toFixed(1)+" tokens/s";
  document.getElementById("speedPill").textContent=num(t.speedRequests||0)+osT(" 个样本"," samples");
  document.getElementById("speedSub").textContent=osT("输出 Token / 完整耗时（含等待）","Output tokens / total time (includes waiting)");
  document.getElementById("speedNote").textContent=osT("输出速度仅统计成功完成且上游上报输出用量的请求；历史请求缺少完整耗时，无法计算。","Output speed includes completed requests with provider-reported output usage; older requests lack total duration.");
  document.getElementById("providerMeta").textContent=" · "+providers.length+osT(" 个供应商 · 记录 "," providers · Recorded ")+num(t.tokenRequests)+osT(" / 估算 "," / Estimated ")+num(t.estimatedRequests);
  document.getElementById("providerRows").innerHTML=providers.map(function(p){
    var share=total?(p.totalTokens/total):0;
    return '<tr><td><span class="dot" style="background:'+providerColor(p.provider)+'"></span><b>'+esc(providerLabel(p.provider))+'</b></td><td>'+num(p.requests)+'</td><td class="mono">'+fmtTok(p.inputTokens)+'</td><td class="mono">'+fmtTok(p.outputTokens)+'</td><td class="mono">'+(p.cacheKnownRequests?fmtTok(p.cacheKnownReadTokens):'—')+'</td><td class="mono"><b>'+fmtTok(p.totalTokens)+'</b></td><td>'+pct(share)+'</td><td class="mono">'+fmtUsd(p.costUsd)+'</td></tr>';
  }).join("")||empty(8);

  var labels={}; (d.accounts||[]).forEach(function(a){labels[a.id]=a.label||a.id;});
  var accounts=(d.byAccount||[]).filter(function(a){return a.totalTokens>0;}).slice(0,12);
  document.getElementById("accountMeta").textContent=" · "+accounts.length+osT(" 个账号/来源"," accounts / sources");
  document.getElementById("accountRows").innerHTML=accounts.map(function(a){
    var share=total?(a.totalTokens/total):0;
    return '<tr><td>'+esc(labels[a.accountId]||a.accountId)+'</td><td class="muted">'+esc(providerLabel(a.provider))+'</td><td>'+num(a.requests)+'</td><td class="mono"><b>'+fmtTok(a.totalTokens)+'</b><br><span class="muted">'+num(a.totalTokens)+'</span></td><td>'+pct(share)+'</td></tr>';
  }).join("")||empty(5);

  var models=(d.byModel||[]).filter(function(m){return m.totalTokens>0;}).slice(0,12);
  document.getElementById("modelMeta").textContent=" · "+models.length+osT(" 个模型"," models");
  document.getElementById("modelRows").innerHTML=models.map(function(m){
    var dnm=(m.cacheKnownInputTokens||0)+(m.cacheKnownReadTokens||0);
    var ch=dnm?((m.cacheKnownReadTokens||0)/dnm):null;
    var speed=m.outputTokensPerSecond==null?"—":m.outputTokensPerSecond.toFixed(1)+" tokens/s";
    return '<tr><td><b>'+esc(short(m.model,32))+'</b></td><td class="muted">'+esc(providerLabel(m.provider))+'</td><td>'+num(m.requests)+'</td><td class="mono">'+fmtTok(m.totalTokens)+'</td><td>'+pct(ch)+'</td><td class="mono">'+speed+'<br><span class="muted">'+num(m.speedRequests||0)+osT(" 个样本"," samples")+'</span></td><td class="mono">'+fmtUsd(m.costUsd)+'</td></tr>';
  }).join("")||empty(7);

  var clients=(d.byClient||[]).filter(function(c){return c.totalTokens>0;});
  document.getElementById("clientRows").innerHTML=clients.map(function(c){
    var share=total?(c.totalTokens/total):0;
    return '<tr><td>'+esc(clientLabel(c.client))+'</td><td>'+num(c.requests)+'</td><td>'+num(c.tokenRequests)+'</td><td class="mono">'+fmtTok(c.totalTokens)+'</td><td>'+pct(share)+'</td></tr>';
  }).join("")||empty(5);

  document.getElementById("trendMeta").textContent=" · "+(d.bucket==="hour"?osT("按小时","Hourly"):osT("按天","Daily"))+osT(" · 峰值 "," · Peak ")+fmtTok(Math.max.apply(null,(d.byTime||[]).map(function(x){return x.totalTokens||0;}).concat([0])));
  renderTrend(d.byTime||[]);
  cardSpark("sparkTotal",d.byTime,"totalTokens");
  cardSpark("sparkReq",d.byTime,"requests");
  document.getElementById("foot").textContent=osT("OpenSelect · Token 统计 · 更新于 ","OpenSelect · Token usage · Updated ")+fmtT(d.now)+osT(" · 每 15 秒自动刷新"," · Refreshes every 15 seconds");
}
document.querySelectorAll("#quickRangeTabs .qtab").forEach(function(b){
  var enMap={today:"Today","24h":"24h Live","7d":"7 Days","30d":"30d Bill",all:"All"};
  if(osLang==="en" && enMap[b.getAttribute("data-r")]) b.textContent=enMap[b.getAttribute("data-r")];
  b.addEventListener("click",function(){
    var rv=b.getAttribute("data-r");
    document.getElementById("range").value=rv;
    document.getElementById("bucket").value=(rv==="7d"||rv==="30d"||rv==="all")?"day":"hour";
    syncRangeTabs(rv);
    load();
  });
});
document.getElementById("range").onchange=function(){ syncRangeTabs(this.value); document.getElementById("bucket").value=(this.value==="7d"||this.value==="30d"||this.value==="all")?"day":"hour"; load(); };
document.getElementById("bucket").onchange=load;
document.getElementById("refresh").onclick=load;
load();
setInterval(load,15000);
</script>
${PAGE_LOCALE}
</body>
</html>`;
}
