import type { ClientTokenStat, ModelTokenStat, ProviderTokenStat } from "./db";
import { googleCostFor, googlePlanBudgetUsd } from "./google_api";
import { accountPressure } from "./policy";
import { accountActiveDays, accountPlan, EXTRA_PLAN_MONTHLY, PLAN_PROVIDER, requestProvider } from "./provider_value";
import type { buildSpeedAnalysis } from "./speed_analysis";
import type { AccountQuota } from "./subscription_quota";
import type { PlanTimeRule, ProviderTimeRule } from "./time_pricing";
import type { Account, AccountState, AccountUsage, ModelInfo } from "./types";

export interface UnitRate {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  free?: boolean;
  estimatedRef?: boolean;
  tierThreshold?: number;
  tierRate?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface ClientModelSlice {
  client: string;
  model: string;
  provider: string;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface DailyModelSlice {
  day: string;
  provider: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface RouteTelemetrySlice {
  provider: string;
  model: string;
  /** token_estimated = 1 的本地估算输入 Token（未收到上游 cache_read_tokens） */
  estimatedInputTokens: number;
  estimatedRequests: number;
  /** 实报缓存子集（token_estimated=0 且 cache_read_known=1 或 cache_read>0） */
  knownUncachedInputTokens: number;
  knownCacheReadTokens: number;
  knownRequests: number;
  /** 按供应商分时规则切分的高峰 / 非高峰总 Token */
  peakTokens: number;
  offPeakTokens: number;
  peakRequests: number;
  /** 单次总输入 > 200K 的超长上下文阶梯请求 */
  over200kRequests: number;
  over200kPromptTokens: number;
  over200kOutputTokens: number;
}

export interface PlanOptionChoice {
  id: string;
  labelZh: string;
  labelEn: string;
  monthlyUsd: number | null;
}

export interface UnpricedAccountItem {
  accountId: string;
  label: string;
  integration: string;
  provider: string;
  requests30d: number;
  apiValue30dUsd: number;
  options: PlanOptionChoice[];
}

export type SourceFundingKind = "subscription" | "promo_credit" | "payg" | "free";
export type SourceVerdictTag =
  | "super_roi"
  | "healthy_roi"
  | "under_roi"
  | "severe_idle"
  | "unpriced"
  | "promo"
  | "payg"
  | "free";

export interface MoneySourceRow {
  provider: string;
  fundingKind: SourceFundingKind;
  accounts: number;
  readyAccounts: number;
  plansLabel: string;
  unpricedAccounts: string[];
  /** 固定月租（包月制） */
  monthlyUsd: number | null;
  /** 官方赠金月度护栏上限（Google Ultra/Pro，$0 自付） */
  promoBudgetUsd: number | null;
  /** 本统计区间实付沉没/按量成本（包月按各账号真实在役天数实摊，不因未用而少算，亦不虚增新号历史天数） */
  committedCostUsd: number | null;
  /** 本区间加权平均账号在役分摊天数（新接入订阅 < 区间总长时用于精确提示） */
  activeDays?: number | null;
  /** 校准后真实跑出的等价官方 API 价值（对未上报缓存的流式估算记录按该渠道实测命中率折算，剔除虚高） */
  apiValueUsd: number;
  /** 未校准原始标价面值（把所有未上报缓存估算行当 100% 无缓存算时的旧口径，仅供对比排雷） */
  rawUncalibratedApiValueUsd: number;
  wasCalibrated: boolean;
  /** 是否含参考估价（如 ChatGPT 官方订阅无公开按量价时按同档旗舰估算） */
  valueEstimatedRef: boolean;
  /** 本统计区间因缓存命中折价减免的面值 */
  cacheSavedUsd: number;
  /** 净盈亏 = 校准产出价值 - 实付成本 */
  netGainUsd: number | null;
  /** 回本倍数 = 校准产出价值 ÷ 实付成本 */
  roiMultiple: number | null;
  /** 当前实时窗口平均空闲率（0~1，1 表示 100% 空闲未用） */
  liveIdleRatio: number | null;
  requests: number;
  totalTokens: number;
  outputTokens: number;
  errors: number;
  /** 实付每百万总 Token 成本 */
  effectiveUsdPerMTotal: number | null;
  /** 实付每百万输出 Token 成本 */
  effectiveUsdPerMOutput: number | null;
  verdictTag: SourceVerdictTag;
}

export interface MoneyClientRow {
  client: string;
  requests: number;
  errors: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  apiValueUsd: number;
  cacheSavedUsd: number;
  uncachedInputCostUsd: number;
  shareOfValue: number;
  shareOfTokens: number;
  cacheHitRatio: number | null;
}

export interface MoneyModelRow {
  model: string;
  provider: string;
  requests: number;
  totalTokens: number;
  outputTokens: number;
  apiValueUsd: number;
  cacheSavedUsd: number;
  uncachedInputCostUsd: number;
  shareOfValue: number;
  cacheHitRatio: number | null;
  outputTokensPerSecond: number | null;
}

export interface UnifiedModelConcentrationItem {
  model: string;
  totalTokens: number;
  outputTokens: number;
  requests: number;
  share: number;
  providersCount: number;
  providersLabelZh: string;
  providersLabelEn: string;
}

export interface ConcentrationOverview {
  totalTokens: number;
  totalOutputTokens: number;
  top1Model: string | null;
  top1ModelShare: number;
  top2RoutesShare: number;
  activeRouteCount: number;
  overallEffectiveUsdPerMTotal: number | null;
  overallEffectiveUsdPerMOutput: number | null;
  bestRouteLabelZh: string | null;
  bestRouteLabelEn: string | null;
  bestUsdPerMTotal: number | null;
  peakApplicableTokens: number;
  peakTokens: number;
  offPeakTokens: number;
  offPeakShare: number | null;
  over200kRequests: number;
  over200kPromptTokens: number;
  unifiedModels: UnifiedModelConcentrationItem[];
}

export interface ConcentrationMatrixRow {
  provider: string;
  model: string;
  fundingKind: SourceFundingKind;
  requests: number;
  totalTokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  globalTokenShare: number;
  cumulativeTokenShare: number;
  realCacheHitRatio: number | null;
  estimatedRequests: number;
  hasPeakRule: boolean;
  peakTokenShare: number | null;
  offPeakTokenShare: number | null;
  timeRuleZh: string;
  timeRuleEn: string;
  channelRateZh: string;
  channelRateEn: string;
  deductRuleZh: string;
  deductRuleEn: string;
  over200kRequests: number;
  allocatedSpendUsd: number | null;
  calibratedApiValueUsd: number;
  rawApiValueUsd: number;
  wasCalibrated: boolean;
  effectiveUsdPerMTotal: number | null;
  effectiveUsdPerMOutput: number | null;
  vsBestMultiple: number | null;
  outputTokensPerSecond: number | null;
  verdictZh: string;
  verdictEn: string;
  verdictLevel: "best" | "ok" | "warn" | "bad" | "info";
}

export interface WasteDiagnosisItem {
  id: string;
  severity: "critical" | "warn" | "good";
  category: "unpriced" | "idle_sub" | "under_roi" | "payg_leak" | "routing_congestion" | "cache_saving";
  amountUsd: number | null;
  monthlyImpactUsd: number | null;
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
  actionHref?: string;
  actionLabelZh?: string;
  actionLabelEn?: string;
  unpricedAccount?: UnpricedAccountItem;
}

export interface MoneyLedgerSummary {
  monthlySubscriptionUsd: number;
  monthlyPromoCreditUsd: number;
  unpricedAccountCount: number;
  periodDays: number;
  periodCommittedUsd: number;
  periodPaygUsd: number;
  periodApiValueUsd: number;
  periodRawApiValueUsd: number;
  calibratedEstimatedTokens: number;
  periodCacheSavedUsd: number;
  audit30dDays: number;
  audit30dCommittedUsd: number;
  audit30dApiValueUsd: number;
  audit30dRawApiValueUsd: number;
  audit30dCacheSavedUsd: number;
  audit30dWastedUsd: number;
  monthlySaveableUsd: number;
  overallRoi30d: number | null;
  restSubsRoi30d: number | null;
  topRoiProvider30d: string | null;
}

export interface MoneyLedgerReport {
  summary: MoneyLedgerSummary;
  concentrationOverview: ConcentrationOverview;
  concentrationMatrix: ConcentrationMatrixRow[];
  unpricedAccounts: UnpricedAccountItem[];
  sources: MoneySourceRow[];
  clients: MoneyClientRow[];
  models: MoneyModelRow[];
  wasteItems: WasteDiagnosisItem[];
}

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30;

/** 供前端页内一键补齐套餐的选项表。 */
export const INLINE_PLAN_CHOICES: Record<string, PlanOptionChoice[]> = {
  minimax: [
    { id: "minimax-go", labelZh: "M Plan Go ($22/月)", labelEn: "M Plan Go ($22/mo)", monthlyUsd: 22 },
    { id: "minimax-explore", labelZh: "M Plan Explore ($55/月)", labelEn: "M Plan Explore ($55/mo)", monthlyUsd: 55 },
    { id: "minimax-build", labelZh: "M Plan Build ($132/月)", labelEn: "M Plan Build ($132/mo)", monthlyUsd: 132 },
  ],
  zai: [
    { id: "zai-lite", labelZh: "Z.ai Lite ($18/月)", labelEn: "Z.ai Lite ($18/mo)", monthlyUsd: 18 },
    { id: "zai-pro", labelZh: "Z.ai Pro ($80/月)", labelEn: "Z.ai Pro ($80/mo)", monthlyUsd: 80 },
    { id: "zai-max", labelZh: "Z.ai Max ($168/月)", labelEn: "Z.ai Max ($168/mo)", monthlyUsd: 168 },
  ],
  opendesign: [
    { id: "opendesign-go", labelZh: "OpenDesign Go ($10/月)", labelEn: "OpenDesign Go ($10/mo)", monthlyUsd: 10 },
    {
      id: "opendesign-plus",
      labelZh: "OpenDesign Go Plus ($20/月)",
      labelEn: "OpenDesign Go Plus ($20/mo)",
      monthlyUsd: 20,
    },
    {
      id: "opendesign-pro",
      labelZh: "OpenDesign Go Pro ($100/月)",
      labelEn: "OpenDesign Go Pro ($100/mo)",
      monthlyUsd: 100,
    },
    {
      id: "opendesign-max",
      labelZh: "OpenDesign Go Max ($200/月)",
      labelEn: "OpenDesign Go Max ($200/mo)",
      monthlyUsd: 200,
    },
  ],
  "opencode-go": [
    { id: "opencode-go", labelZh: "OpenCode Go ($10/月)", labelEn: "OpenCode Go ($10/mo)", monthlyUsd: 10 },
    { id: "opencode-plus", labelZh: "OpenCode Go Plus ($40/月)", labelEn: "OpenCode Go Plus ($40/mo)", monthlyUsd: 40 },
    {
      id: "opencode-teams",
      labelZh: "OpenCode Go Teams ($20/月)",
      labelEn: "OpenCode Go Teams ($20/mo)",
      monthlyUsd: 20,
    },
  ],
  chatgpt: [
    { id: "chatgpt-plus", labelZh: "ChatGPT Plus ($20/月)", labelEn: "ChatGPT Plus ($20/mo)", monthlyUsd: 20 },
    { id: "chatgpt-pro", labelZh: "ChatGPT Pro ($200/月)", labelEn: "ChatGPT Pro ($200/mo)", monthlyUsd: 200 },
  ],
  "google-api": [
    {
      id: "google-ultra-40",
      labelZh: "Ultra 赠金 ($40/月护栏 · $0自付)",
      labelEn: "Ultra Credit ($40/mo cap · $0)",
      monthlyUsd: 0,
    },
    {
      id: "google-ultra-80",
      labelZh: "Ultra 赠金 ($80/月护栏 · $0自付)",
      labelEn: "Ultra Credit ($80/mo cap · $0)",
      monthlyUsd: 0,
    },
    {
      id: "google-ultra-100",
      labelZh: "Ultra 赠金 ($100/月护栏 · $0自付)",
      labelEn: "Ultra Credit ($100/mo cap · $0)",
      monthlyUsd: 0,
    },
    {
      id: "google-pro-10",
      labelZh: "Pro 赠金 ($10/月护栏 · $0自付)",
      labelEn: "Pro Credit ($10/mo cap · $0)",
      monthlyUsd: 0,
    },
    { id: "google-payg", labelZh: "Google 按量直付 (无上限)", labelEn: "Google Pay-as-you-go", monthlyUsd: null },
  ],
  ollama: [
    { id: "ollama-pro", labelZh: "Ollama Pro ($20/月)", labelEn: "Ollama Pro ($20/mo)", monthlyUsd: 20 },
    { id: "ollama-max", labelZh: "Ollama Max ($100/月)", labelEn: "Ollama Max ($100/mo)", monthlyUsd: 100 },
  ],
  commandcode: [
    { id: "commandcode-go", labelZh: "Command Code Go ($1/月)", labelEn: "Command Code Go ($1/mo)", monthlyUsd: 1 },
    {
      id: "commandcode-goat",
      labelZh: "Command Code GOAT ($10/月)",
      labelEn: "Command Code GOAT ($10/mo)",
      monthlyUsd: 10,
    },
    {
      id: "commandcode-pro",
      labelZh: "Command Code Pro ($20/月)",
      labelEn: "Command Code Pro ($20/mo)",
      monthlyUsd: 20,
    },
  ],
};

const PROVIDER_DISPLAY: Record<string, { zh: string; en: string }> = {
  "opencode-go": { zh: "OpenCode Go", en: "OpenCode Go" },
  opendesign: { zh: "OpenDesign Cloud", en: "OpenDesign Cloud" },
  zai: { zh: "Z.ai (GLM)", en: "Z.ai (GLM)" },
  minimax: { zh: "MiniMax", en: "MiniMax" },
  chatgpt: { zh: "ChatGPT 订阅", en: "ChatGPT Subscription" },
  deepseek: { zh: "DeepSeek 官方", en: "DeepSeek Official" },
  "google-api": { zh: "Google 官方 (AI Studio)", en: "Google Official (AI Studio)" },
  google: { zh: "Google 官方 (AI Studio)", en: "Google Official (AI Studio)" },
  commandcode: { zh: "Command Code", en: "Command Code" },
  ollama: { zh: "Ollama Cloud", en: "Ollama Cloud" },
  zen: { zh: "Zen 免费池", en: "Zen Free" },
};

function provName(p: string, lang: "zh" | "en"): string {
  return PROVIDER_DISPLAY[p]?.[lang] ?? p;
}

function fmtUnit(v: number): string {
  if (v === 0) return "$0";
  if (v < 0.01) return `$${v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  if (v < 0.1) return `$${v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${v.toFixed(2).replace(/\.00$/, "")}`;
}

/** 提取模型的输入/输出/缓存单价及 >200K 超长上下文阶梯价。 */
export function resolveUnitRate(info: ModelInfo | undefined, model: string, provider: string): UnitRate | null {
  if (info?.free || provider === "zen") {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true };
  }
  if (info?.cost && (info.cost.input > 0 || info.cost.output > 0 || info.cost.cacheRead || info.cost.cacheWrite)) {
    const rawTier = (
      info.cost.tiers as Array<{
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        tier?: { size?: number };
      }>
    )?.[0];
    return {
      input: info.cost.input,
      output: info.cost.output,
      cacheRead: info.cost.cacheRead ?? info.cost.input,
      cacheWrite: info.cost.cacheWrite ?? info.cost.input,
      tierThreshold: rawTier?.tier?.size ?? (rawTier ? 200_000 : undefined),
      tierRate: rawTier
        ? {
            input: rawTier.input,
            output: rawTier.output,
            cacheRead: rawTier.cacheRead ?? rawTier.input,
            cacheWrite: rawTier.cacheWrite ?? rawTier.input,
          }
        : undefined,
    };
  }
  if (provider === "google-api" || provider === "google" || model.toLowerCase().includes("gemini")) {
    const g = googleCostFor(model);
    return { input: g.input, output: g.output, cacheRead: g.cacheRead ?? g.input * 0.1, cacheWrite: g.input };
  }
  if (provider === "chatgpt" || model.startsWith("gpt-")) {
    return { input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0, estimatedRef: true };
  }
  return null;
}

export function calcTokenMoney(
  rate: UnitRate | null,
  t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number },
  over200k?: { promptTokens: number; outputTokens: number },
): { valueUsd: number; cacheSavedUsd: number; uncachedInputCostUsd: number; estimatedRef: boolean } {
  if (!rate || rate.free) {
    return { valueUsd: 0, cacheSavedUsd: 0, uncachedInputCostUsd: 0, estimatedRef: false };
  }
  const uncachedInputCostUsd = (t.inputTokens / 1_000_000) * rate.input;
  const outputCost = (t.outputTokens / 1_000_000) * rate.output;
  const cacheReadCost = (t.cacheReadTokens / 1_000_000) * rate.cacheRead;
  const cacheWriteCost = (t.cacheWriteTokens / 1_000_000) * rate.cacheWrite;
  let tierSurcharge = 0;
  if (rate.tierRate && over200k && (over200k.promptTokens > 0 || over200k.outputTokens > 0)) {
    const totalPrompt = Math.max(1, t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens);
    const overShare = Math.min(1, over200k.promptTokens / totalPrompt);
    tierSurcharge +=
      ((t.inputTokens * overShare) / 1_000_000) * Math.max(0, rate.tierRate.input - rate.input) +
      ((t.cacheReadTokens * overShare) / 1_000_000) * Math.max(0, rate.tierRate.cacheRead - rate.cacheRead) +
      (over200k.outputTokens / 1_000_000) * Math.max(0, rate.tierRate.output - rate.output);
  }
  const cacheSavedUsd = (t.cacheReadTokens / 1_000_000) * Math.max(0, rate.input - rate.cacheRead);
  return {
    valueUsd: uncachedInputCostUsd + outputCost + cacheReadCost + cacheWriteCost + tierSurcharge,
    cacheSavedUsd,
    uncachedInputCostUsd,
    estimatedRef: Boolean(rate.estimatedRef),
  };
}

/**
 * 校准历史未报缓存估算记录的价值：
 * 当某渠道同模型已有明确实测缓存命中率 h（如 OpenCode Go 94.1%），对 token_estimated=1 的未报缓存输入按 h 比例拆分为缓存读与未命中输入，
 * 彻底消除「把 15B 未报缓存流式请求全部按 100% 原价计入产出」造成的 $2,563 虚高幻觉。
 */
function calcCalibratedMoney(
  rate: UnitRate | null,
  t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number },
  estimatedInputTokens: number,
  knownHitRatio: number | null,
  over200k?: { promptTokens: number; outputTokens: number },
): {
  calibrated: { valueUsd: number; cacheSavedUsd: number; uncachedInputCostUsd: number; estimatedRef: boolean };
  raw: { valueUsd: number; cacheSavedUsd: number; uncachedInputCostUsd: number; estimatedRef: boolean };
  calibratedEstTokens: number;
} {
  const raw = calcTokenMoney(rate, t, over200k);
  const estIn = Math.min(t.inputTokens, Math.max(0, estimatedInputTokens));
  if (!rate || rate.free || estIn <= 0 || knownHitRatio == null || knownHitRatio <= 0.05) {
    return { calibrated: raw, raw, calibratedEstTokens: 0 };
  }
  const inferredCacheRead = Math.round(estIn * knownHitRatio);
  const adjusted = calcTokenMoney(
    rate,
    {
      inputTokens: Math.max(0, t.inputTokens - inferredCacheRead),
      outputTokens: t.outputTokens,
      cacheReadTokens: t.cacheReadTokens + inferredCacheRead,
      cacheWriteTokens: t.cacheWriteTokens,
    },
    over200k,
  );
  // 注意：cacheSavedUsd 仅保留实报缓存减免，不把推断缓存混进表面省钱额
  return {
    calibrated: { ...adjusted, cacheSavedUsd: raw.cacheSavedUsd },
    raw,
    calibratedEstTokens: estIn,
  };
}

function normalizeLedgerProvider(raw: string): string {
  if (raw === "deepseek-api") return "deepseek";
  if (raw === "google") return "google-api";
  return raw;
}

/** 判断某 (provider, model) 是否受分时高峰规则约束，并返回中英说明。 */
export function describeRouteRateAndTime(
  provider: string,
  model: string,
  baseRate: UnitRate | null,
  plans: PlanTimeRule[],
  providerTimeRules: ProviderTimeRule[],
): {
  hasPeakRule: boolean;
  timeRuleZh: string;
  timeRuleEn: string;
  channelRateZh: string;
  channelRateEn: string;
  deductRuleZh: string;
  deductRuleEn: string;
} {
  const normProv = normalizeLedgerProvider(provider);
  const timeRuleId = normProv === "opencode-go" ? "opencode" : normProv;
  const pRule = providerTimeRules.find((r) => r.id === timeRuleId);
  const modelLower = model.toLowerCase();

  // OpenCode Go 仅 DeepSeek V4.1 Flash / V4 Pro 有高峰翻倍
  const opencodePeakApplies =
    normProv !== "opencode-go" || modelLower.includes("deepseek-v4.1-flash") || modelLower.includes("deepseek-v4-pro");
  const hasPeakRule = Boolean(pRule && pRule.peak.length > 0 && opencodePeakApplies);

  let timeRuleZh = "全天平价（无分时）";
  let timeRuleEn = "Flat 24/7";
  if (hasPeakRule && pRule) {
    if (normProv === "opencode-go" || normProv === "deepseek") {
      timeRuleZh = "工作日 09–12 / 14–18 (UTC+8) 高峰 2×";
      timeRuleEn = "Mon–Fri 01–04 / 06–10 UTC Peak 2×";
    } else if (normProv === "zai") {
      timeRuleZh = "工作日 14–18 (UTC+8) 高峰 · 其余非高峰 0.5× credits";
      timeRuleEn = "Mon–Fri 14–18 SGT Peak · Off-peak 0.5× credits";
    } else if (normProv === "ollama") {
      timeRuleZh = "工作日 20–02 (UTC+8) 高峰 · 其余非高峰 5 折";
      timeRuleEn = "Mon–Fri 12–18 UTC Peak · Off-peak 0.5×";
    } else {
      timeRuleZh = pRule.note || "存在分时计费";
      timeRuleEn = "Peak / Off-peak pricing";
    }
  }

  // OpenDesign 渠道自身标价与扣减倍率
  if (normProv === "opendesign") {
    const odPlan = plans.find((p) => p.provider === "opendesign" && p.quota?.prices?.[model]);
    const odPrice = odPlan?.quota?.prices?.[model];
    const deduct = odPlan?.quota?.deductRates?.[model] ?? odPlan?.quota?.defaultDeductRate ?? 1;
    const measured = odPlan?.quota?.measuredCreditsPerUsd;
    if (odPrice) {
      return {
        hasPeakRule: false,
        timeRuleZh: "7天滚动窗口（全天平价）",
        timeRuleEn: "7d window (flat 24/7)",
        channelRateZh: `渠道标价 ${fmtUnit(odPrice.input)} / ${fmtUnit(odPrice.output)} / 缓${fmtUnit(odPrice.cacheRead ?? odPrice.input)}`,
        channelRateEn: `Channel ${fmtUnit(odPrice.input)} / ${fmtUnit(odPrice.output)} / cache ${fmtUnit(odPrice.cacheRead ?? odPrice.input)}`,
        deductRuleZh: `官方扣 ${deduct}× 额度${measured ? ` · 实测约 ${measured}×/$1` : ""}`,
        deductRuleEn: `Official ${deduct}× deduct${measured ? ` · measured ~${measured}×/$1` : ""}`,
      };
    }
  }

  if (!baseRate || baseRate.free) {
    return {
      hasPeakRule: false,
      timeRuleZh: "免费通道",
      timeRuleEn: "Free tier",
      channelRateZh: "$0 / M",
      channelRateEn: "$0 / M",
      deductRuleZh: "不扣额度",
      deductRuleEn: "Zero quota burn",
    };
  }

  const tierBadgeZh = baseRate.tierThreshold ? ` · >${Math.round(baseRate.tierThreshold / 1000)}K 翻倍` : "";
  const tierBadgeEn = baseRate.tierThreshold ? ` · >${Math.round(baseRate.tierThreshold / 1000)}K 2×` : "";
  const refBadgeZh = baseRate.estimatedRef ? " (旗舰参考)" : "";
  const refBadgeEn = baseRate.estimatedRef ? " (ref)" : "";

  const channelRateZh = `${fmtUnit(baseRate.input)} / ${fmtUnit(baseRate.output)} / 缓${fmtUnit(baseRate.cacheRead)}${refBadgeZh}${tierBadgeZh}`;
  const channelRateEn = `${fmtUnit(baseRate.input)} / ${fmtUnit(baseRate.output)} / cache ${fmtUnit(baseRate.cacheRead)}${refBadgeEn}${tierBadgeEn}`;

  let deductRuleZh = "1× 标准抵扣";
  let deductRuleEn = "1× standard";
  if (normProv === "opencode-go") {
    deductRuleZh = hasPeakRule ? "非高峰 1× / 高峰 2× 扣月度池" : "1× 扣月度池";
    deductRuleEn = hasPeakRule ? "Off-peak 1× / Peak 2× pool" : "1× monthly pool";
  } else if (normProv === "zai") {
    deductRuleZh = "非高峰 0.5× credits / 高峰 1×";
    deductRuleEn = "Off-peak 0.5× / Peak 1× credits";
  } else if (normProv === "deepseek") {
    deductRuleZh = "按量扣账户现金（高峰 2×）";
    deductRuleEn = "PAYG cash (Peak 2×)";
  } else if (normProv === "chatgpt") {
    deductRuleZh = "5h + 7d 百分比窗口限额";
    deductRuleEn = "5h + 7d % window cap";
  } else if (normProv === "minimax") {
    deductRuleZh = "5h + 周度 M Plan 窗口";
    deductRuleEn = "5h + weekly M Plan window";
  } else if (normProv === "google-api") {
    deductRuleZh = "优先抵扣月度赠金护栏";
    deductRuleEn = "Deducts monthly promo credit";
  }

  return {
    hasPeakRule,
    timeRuleZh,
    timeRuleEn,
    channelRateZh,
    channelRateEn,
    deductRuleZh,
    deductRuleEn,
  };
}

export function buildMoneyLedger(input: {
  now: number;
  since: number;
  until: number;
  firstRequestTs: number | null;
  accounts: Account[];
  plans: PlanTimeRule[];
  providerTimeRules?: ProviderTimeRule[];
  latestUsage: (accountId: string) => AccountUsage | null;
  accountState: (accountId: string) => AccountState | undefined;
  switchAt: number;
  byProvider: Array<ProviderTokenStat & { costUsd: number | null }>;
  byModel: Array<ModelTokenStat & { costUsd: number | null }>;
  byClient: ClientTokenStat[];
  clientModels: ClientModelSlice[];
  dailyRows30d: DailyModelSlice[];
  routeTelemetry?: RouteTelemetrySlice[];
  routeTelemetry30d?: RouteTelemetrySlice[];
  quotas: AccountQuota[];
  speedAnalysis: ReturnType<typeof buildSpeedAnalysis>;
  findModel: (model: string, provider: string) => ModelInfo | undefined;
}): MoneyLedgerReport {
  const { now, accounts, plans } = input;
  const providerTimeRules = input.providerTimeRules ?? [];
  const start = Math.max(input.since, input.firstRequestTs ?? input.since);
  const periodDays = Math.max(1 / 24, (input.until - start) / DAY_MS);

  const since30d = now - 30 * DAY_MS;
  const start30d = Math.max(since30d, input.firstRequestTs ?? since30d);
  const audit30dDays = Math.max(1, Math.min(30, (now - start30d) / DAY_MS));

  const rateFor = (model: string, provider: string) =>
    resolveUnitRate(input.findModel(model, provider), model, provider);

  // 建立 (provider, model) 遥测与实测缓存命中率索引
  const teleMap = new Map<string, RouteTelemetrySlice>();
  for (const rt of input.routeTelemetry ?? []) {
    teleMap.set(`${normalizeLedgerProvider(rt.provider)}\t${rt.model}`, rt);
  }
  const tele30dMap = new Map<string, RouteTelemetrySlice>();
  for (const rt of input.routeTelemetry30d ?? input.routeTelemetry ?? []) {
    tele30dMap.set(`${normalizeLedgerProvider(rt.provider)}\t${rt.model}`, rt);
  }

  // 从 byModel 提取每个 (provider, model) 的已知缓存命中率（即使未传 routeTelemetry 的纯单测也能自动校准）
  const knownHitByRoute = new Map<string, number>();
  for (const m of input.byModel) {
    const kProv = normalizeLedgerProvider(m.provider);
    const rt = teleMap.get(`${kProv}\t${m.model}`);
    const kIn = rt ? rt.knownUncachedInputTokens : m.cacheKnownInputTokens;
    const kRead = rt ? rt.knownCacheReadTokens : m.cacheKnownReadTokens;
    if (kIn + kRead >= 5_000) {
      knownHitByRoute.set(`${kProv}\t${m.model}`, kRead / (kIn + kRead));
    }
  }
  for (const [k, rt] of tele30dMap.entries()) {
    if (!knownHitByRoute.has(k) && rt.knownUncachedInputTokens + rt.knownCacheReadTokens >= 5_000) {
      knownHitByRoute.set(k, rt.knownCacheReadTokens / (rt.knownUncachedInputTokens + rt.knownCacheReadTokens));
    }
  }

  // 1. 聚合 30 天各渠道真实跑出价值（校准后 vs 原始标价）
  const raw30dAggByRoute = new Map<
    string,
    {
      provider: string;
      model: string;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }
  >();
  for (const r of input.dailyRows30d) {
    const p = normalizeLedgerProvider(r.provider);
    if (!p || p === "unknown") continue;
    const rk = `${p}\t${r.model}`;
    const cur = raw30dAggByRoute.get(rk) ?? {
      provider: p,
      model: r.model,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    cur.requests += r.requests;
    cur.inputTokens += r.inputTokens;
    cur.outputTokens += r.outputTokens;
    cur.cacheReadTokens += r.cacheReadTokens;
    cur.cacheWriteTokens += r.cacheWriteTokens;
    raw30dAggByRoute.set(rk, cur);
  }

  const val30dByProv = new Map<
    string,
    { valueUsd: number; rawValueUsd: number; cacheSavedUsd: number; requests: number; estimatedRef: boolean }
  >();
  let audit30dApiValueUsd = 0;
  let audit30dRawApiValueUsd = 0;
  let audit30dCacheSavedUsd = 0;
  for (const [rk, agg] of raw30dAggByRoute.entries()) {
    const rt30 = tele30dMap.get(rk);
    const hit30 = knownHitByRoute.get(rk) ?? null;
    const estIn30 = rt30 ? rt30.estimatedInputTokens : 0;
    const over200k30 = rt30
      ? { promptTokens: rt30.over200kPromptTokens, outputTokens: rt30.over200kOutputTokens }
      : undefined;
    const cm = calcCalibratedMoney(rateFor(agg.model, agg.provider), agg, estIn30, hit30, over200k30);
    const cur = val30dByProv.get(agg.provider) ?? {
      valueUsd: 0,
      rawValueUsd: 0,
      cacheSavedUsd: 0,
      requests: 0,
      estimatedRef: false,
    };
    cur.valueUsd += cm.calibrated.valueUsd;
    cur.rawValueUsd += cm.raw.valueUsd;
    cur.cacheSavedUsd += cm.calibrated.cacheSavedUsd;
    cur.requests += agg.requests;
    cur.estimatedRef ||= cm.calibrated.estimatedRef;
    val30dByProv.set(agg.provider, cur);
    audit30dApiValueUsd += cm.calibrated.valueUsd;
    audit30dRawApiValueUsd += cm.raw.valueUsd;
    audit30dCacheSavedUsd += cm.calibrated.cacheSavedUsd;
  }

  // 2. 聚合当前所选时间段的模型与渠道金钱流（含缓存校准）
  const periodByProv = new Map<
    string,
    {
      valueUsd: number;
      rawValueUsd: number;
      wasCalibrated: boolean;
      cacheSavedUsd: number;
      uncachedInputCostUsd: number;
      estimatedRef: boolean;
      requests: number;
      errors: number;
      totalTokens: number;
      outputTokens: number;
    }
  >();
  for (const p of input.byProvider) {
    const key = normalizeLedgerProvider(p.provider);
    if (!key || key === "unknown") continue;
    const cur = periodByProv.get(key) ?? {
      valueUsd: 0,
      rawValueUsd: 0,
      wasCalibrated: false,
      cacheSavedUsd: 0,
      uncachedInputCostUsd: 0,
      estimatedRef: false,
      requests: 0,
      errors: 0,
      totalTokens: 0,
      outputTokens: 0,
    };
    cur.requests += p.requests;
    cur.errors += p.errors;
    cur.totalTokens += p.totalTokens;
    cur.outputTokens += p.outputTokens;
    periodByProv.set(key, cur);
  }

  let periodApiValueUsd = 0;
  let periodRawApiValueUsd = 0;
  let calibratedEstimatedTokens = 0;
  let periodCacheSavedUsd = 0;

  interface InternalRouteAcc {
    provider: string;
    model: string;
    requests: number;
    estimatedRequests: number;
    totalTokens: number;
    uncachedInputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    knownIn: number;
    knownRead: number;
    calibratedApiValueUsd: number;
    rawApiValueUsd: number;
    wasCalibrated: boolean;
    cacheSavedUsd: number;
    uncachedInputCostUsd: number;
    speedWeightedSum: number;
    speedSamples: number;
  }
  const routeAccMap = new Map<string, InternalRouteAcc>();

  for (const m of input.byModel) {
    const prov = normalizeLedgerProvider(m.provider);
    const keyProv = prov || m.provider;
    const rk = `${keyProv}\t${m.model}`;
    const rt = teleMap.get(rk);
    const fallbackEstIn = m.estimatedRequests > 0 ? Math.max(0, m.inputTokens - m.cacheKnownInputTokens) : 0;
    const estIn = rt ? rt.estimatedInputTokens : fallbackEstIn;
    const hit = knownHitByRoute.get(rk) ?? null;
    const over200k = rt ? { promptTokens: rt.over200kPromptTokens, outputTokens: rt.over200kOutputTokens } : undefined;
    const cm = calcCalibratedMoney(rateFor(m.model, m.provider), m, estIn, hit, over200k);
    const didCalibrate = cm.raw.valueUsd - cm.calibrated.valueUsd > 0.05;

    if (prov && prov !== "unknown") {
      const cur = periodByProv.get(prov) ?? {
        valueUsd: 0,
        rawValueUsd: 0,
        wasCalibrated: false,
        cacheSavedUsd: 0,
        uncachedInputCostUsd: 0,
        estimatedRef: false,
        requests: m.requests,
        errors: m.errors,
        totalTokens: m.totalTokens,
        outputTokens: m.outputTokens,
      };
      cur.valueUsd += cm.calibrated.valueUsd;
      cur.rawValueUsd += cm.raw.valueUsd;
      cur.wasCalibrated ||= didCalibrate;
      cur.cacheSavedUsd += cm.calibrated.cacheSavedUsd;
      cur.uncachedInputCostUsd += cm.calibrated.uncachedInputCostUsd;
      cur.estimatedRef ||= cm.calibrated.estimatedRef;
      periodByProv.set(prov, cur);
    }
    periodApiValueUsd += cm.calibrated.valueUsd;
    periodRawApiValueUsd += cm.raw.valueUsd;
    calibratedEstimatedTokens += cm.calibratedEstTokens;
    periodCacheSavedUsd += cm.calibrated.cacheSavedUsd;

    const kIn = rt ? rt.knownUncachedInputTokens : m.cacheKnownInputTokens;
    const kRead = rt ? rt.knownCacheReadTokens : m.cacheKnownReadTokens;
    const existing = routeAccMap.get(rk);
    if (existing) {
      existing.requests += m.requests;
      existing.estimatedRequests += m.estimatedRequests;
      existing.totalTokens += m.totalTokens;
      existing.uncachedInputTokens += m.inputTokens;
      existing.cacheReadTokens += m.cacheReadTokens;
      existing.outputTokens += m.outputTokens;
      existing.knownIn += kIn;
      existing.knownRead += kRead;
      existing.calibratedApiValueUsd += cm.calibrated.valueUsd;
      existing.rawApiValueUsd += cm.raw.valueUsd;
      existing.wasCalibrated ||= didCalibrate;
      existing.cacheSavedUsd += cm.calibrated.cacheSavedUsd;
      existing.uncachedInputCostUsd += cm.calibrated.uncachedInputCostUsd;
      if (m.outputTokensPerSecond != null && m.speedRequests > 0) {
        existing.speedWeightedSum += m.outputTokensPerSecond * m.speedRequests;
        existing.speedSamples += m.speedRequests;
      }
    } else {
      routeAccMap.set(rk, {
        provider: keyProv,
        model: m.model,
        requests: m.requests,
        estimatedRequests: m.estimatedRequests,
        totalTokens: m.totalTokens,
        uncachedInputTokens: m.inputTokens,
        cacheReadTokens: m.cacheReadTokens,
        outputTokens: m.outputTokens,
        knownIn: kIn,
        knownRead: kRead,
        calibratedApiValueUsd: cm.calibrated.valueUsd,
        rawApiValueUsd: cm.raw.valueUsd,
        wasCalibrated: didCalibrate,
        cacheSavedUsd: cm.calibrated.cacheSavedUsd,
        uncachedInputCostUsd: cm.calibrated.uncachedInputCostUsd,
        speedWeightedSum:
          m.outputTokensPerSecond != null && m.speedRequests > 0 ? m.outputTokensPerSecond * m.speedRequests : 0,
        speedSamples: m.outputTokensPerSecond != null && m.speedRequests > 0 ? m.speedRequests : 0,
      });
    }
  }

  const modelRowsRaw: MoneyModelRow[] = [...routeAccMap.values()].map((v) => {
    const denom = v.knownIn + v.knownRead;
    return {
      model: v.model,
      provider: v.provider,
      requests: v.requests,
      totalTokens: v.totalTokens,
      outputTokens: v.outputTokens,
      apiValueUsd: v.calibratedApiValueUsd,
      cacheSavedUsd: v.cacheSavedUsd,
      uncachedInputCostUsd: v.uncachedInputCostUsd,
      shareOfValue: periodApiValueUsd > 0 ? v.calibratedApiValueUsd / periodApiValueUsd : 0,
      cacheHitRatio: denom > 0 ? v.knownRead / denom : null,
      outputTokensPerSecond: v.speedSamples > 0 ? v.speedWeightedSum / v.speedSamples : null,
    };
  });
  modelRowsRaw.sort((a, b) => b.apiValueUsd - a.apiValueUsd || b.totalTokens - a.totalTokens);

  if (periodDays <= 31) {
    let recomputed30dVal = 0;
    let recomputed30dRaw = 0;
    let recomputed30dCache = 0;
    const mergedKeys = new Set<string>([...val30dByProv.keys(), ...periodByProv.keys()]);
    for (const k of mergedKeys) {
      const c30 = val30dByProv.get(k);
      const cp = periodByProv.get(k);
      const merged = {
        valueUsd: Math.max(c30?.valueUsd ?? 0, cp?.valueUsd ?? 0),
        rawValueUsd: Math.max(c30?.rawValueUsd ?? 0, cp?.rawValueUsd ?? 0),
        cacheSavedUsd: Math.max(c30?.cacheSavedUsd ?? 0, cp?.cacheSavedUsd ?? 0),
        requests: Math.max(c30?.requests ?? 0, cp?.requests ?? 0),
        estimatedRef: Boolean(c30?.estimatedRef || cp?.estimatedRef),
      };
      val30dByProv.set(k, merged);
      recomputed30dVal += merged.valueUsd;
      recomputed30dRaw += merged.rawValueUsd;
      recomputed30dCache += merged.cacheSavedUsd;
    }
    audit30dApiValueUsd = Math.max(audit30dApiValueUsd, recomputed30dVal);
    audit30dRawApiValueUsd = Math.max(audit30dRawApiValueUsd, recomputed30dRaw);
    audit30dCacheSavedUsd = Math.max(audit30dCacheSavedUsd, recomputed30dCache);
  }

  // 3. 聚合客户端（出口）精确美金消费（同样按渠道实测命中率校准未报缓存的流式客户端，避免把 opencode 客户端虚增 5 倍）
  const clientAgg = new Map<string, { valueUsd: number; cacheSavedUsd: number; uncachedInputCostUsd: number }>();
  for (const cm of input.clientModels) {
    const kProv = normalizeLedgerProvider(cm.provider);
    const rk = `${kProv}\t${cm.model}`;
    const hit = knownHitByRoute.get(rk) ?? null;
    // 若客户端切片本身 cacheReadTokens === 0 而该渠道已知命中率 >50%，按渠道未报比例做平滑校准
    const routeAcc = routeAccMap.get(rk);
    const estShareOnRoute =
      routeAcc && routeAcc.uncachedInputTokens > 0
        ? Math.min(1, Math.max(0, routeAcc.uncachedInputTokens - routeAcc.knownIn) / routeAcc.uncachedInputTokens)
        : 0;
    const estInForClient =
      cm.cacheReadTokens === 0 && estShareOnRoute > 0 ? Math.round(cm.inputTokens * estShareOnRoute) : 0;
    const money = calcCalibratedMoney(rateFor(cm.model, cm.provider), cm, estInForClient, hit).calibrated;
    const cur = clientAgg.get(cm.client) ?? { valueUsd: 0, cacheSavedUsd: 0, uncachedInputCostUsd: 0 };
    cur.valueUsd += money.valueUsd;
    cur.cacheSavedUsd += money.cacheSavedUsd;
    cur.uncachedInputCostUsd += money.uncachedInputCostUsd;
    clientAgg.set(cm.client, cur);
  }
  const totalClientVal = [...clientAgg.values()].reduce((s, v) => s + v.valueUsd, 0);
  const totalClientTokens = input.byClient.reduce((s, c) => s + c.totalTokens, 0);
  const clients: MoneyClientRow[] = input.byClient
    .filter((c) => c.requests > 0)
    .map((c) => {
      const m = clientAgg.get(c.client) ?? { valueUsd: 0, cacheSavedUsd: 0, uncachedInputCostUsd: 0 };
      const denom = c.cacheKnownInputTokens + c.cacheKnownReadTokens;
      return {
        client: c.client,
        requests: c.requests,
        errors: c.errors,
        totalTokens: c.totalTokens,
        inputTokens: c.inputTokens,
        outputTokens: c.outputTokens,
        cacheReadTokens: c.cacheReadTokens,
        apiValueUsd: m.valueUsd,
        cacheSavedUsd: m.cacheSavedUsd,
        uncachedInputCostUsd: m.uncachedInputCostUsd,
        shareOfValue: totalClientVal > 0 ? m.valueUsd / totalClientVal : 0,
        shareOfTokens: totalClientTokens > 0 ? c.totalTokens / totalClientTokens : 0,
        cacheHitRatio: denom > 0 ? c.cacheKnownReadTokens / denom : null,
      };
    })
    .sort((a, b) => b.apiValueUsd - a.apiValueUsd || b.totalTokens - a.totalTokens || b.requests - a.requests);

  // 4. 盘点所有资金池账号
  const quotaMap = new Map(input.quotas.map((q) => [q.accountId, q]));
  const allProviders = new Set<string>(periodByProv.keys());
  for (const p of val30dByProv.keys()) allProviders.add(p);
  for (const a of accounts) {
    if (!a.enabled) continue;
    const p = normalizeLedgerProvider(requestProvider(a.integration));
    if (PLAN_PROVIDER[a.integration] || a.integration === "deepseek-api" || a.integration === "google-api") {
      allProviders.add(p);
    }
  }

  let monthlySubscriptionUsd = 0;
  let monthlyPromoCreditUsd = 0;
  let periodCommittedUsd = 0;
  let periodPaygUsd = 0;
  let audit30dCommittedUsd = 0;
  const unpricedAccounts: UnpricedAccountItem[] = [];
  const sources: MoneySourceRow[] = [];
  const sub30dCostByProv = new Map<string, { cost30d: number; activeDays30d: number }>();

  for (const provider of allProviders) {
    if (!provider || provider === "unknown") continue;
    const enabledAccs = accounts.filter(
      (a) => a.enabled && normalizeLedgerProvider(requestProvider(a.integration)) === provider,
    );
    const pStat = periodByProv.get(provider);
    const stat30 = val30dByProv.get(provider);

    let fundingKind: SourceFundingKind = "subscription";
    if (provider === "zen") fundingKind = "free";
    else if (provider === "deepseek") fundingKind = "payg";
    else if (provider === "google-api") {
      const allPayg = enabledAccs.length > 0 && enabledAccs.every((a) => a.plan === "google-payg");
      fundingKind = allPayg ? "payg" : "promo_credit";
    } else if (!PLAN_PROVIDER[provider]) {
      fundingKind = "payg";
    }

    const planCounts = new Map<string, number>();
    const provUnpriced: string[] = [];
    let provMonthlyUsd: number | null = null;
    let provPeriodSubCostUsd = 0;
    let prov30dSubCostUsd = 0;
    let provPeriodDaysWeighted = 0;
    let prov30dDaysWeighted = 0;
    let provPromoUsd: number | null = null;
    let readyCount = 0;
    const idleSamples: number[] = [];

    for (const a of enabledAccs) {
      const st = input.accountState(a.id);
      const u = input.latestUsage(a.id);
      const q = quotaMap.get(a.id);
      const cooling = Boolean(st && st.cooldownUntil > now);
      const invalid = Boolean(st?.invalid);
      const qExhausted = Boolean(q && (q.exhaustedAt != null || q.official.exhausted));
      const p = u ? accountPressure(u) : 0;
      const overSwitch = p >= input.switchAt;
      if (!cooling && !invalid && !qExhausted && !overSwitch) readyCount++;

      if (q) {
        const totalCap = q.windowUsd + q.walletAtWindowStart;
        const leftCap = q.official.windowLeft + q.official.walletLeft;
        idleSamples.push(qExhausted ? 0 : totalCap > 0 ? Math.max(0, Math.min(1, leftCap / totalCap)) : 0);
      } else if (u) {
        idleSamples.push(Math.max(0, Math.min(1, 1 - p)));
      }

      if (fundingKind === "promo_credit") {
        const cap = googlePlanBudgetUsd(a);
        if (cap != null) {
          provPromoUsd = (provPromoUsd ?? 0) + cap;
          planCounts.set(`赠金护栏 $${cap}/月`, (planCounts.get(`赠金护栏 $${cap}/月`) ?? 0) + 1);
        } else if (a.plan === "google-payg") {
          planCounts.set("按量直付", (planCounts.get("按量直付") ?? 0) + 1);
        } else {
          provUnpriced.push(a.label || a.id);
          unpricedAccounts.push({
            accountId: a.id,
            label: a.label || a.id,
            integration: a.integration,
            provider,
            requests30d: stat30?.requests ?? 0,
            apiValue30dUsd: stat30?.valueUsd ?? 0,
            options: INLINE_PLAN_CHOICES["google-api"] ?? [],
          });
        }
      } else if (fundingKind === "subscription") {
        const planProvider = PLAN_PROVIDER[a.integration] ?? provider;
        const extraPlan = a.plan ? EXTRA_PLAN_MONTHLY[a.plan] : undefined;
        const resolved = extraPlan ?? accountPlan(a, plans, planProvider);
        if (!resolved) {
          provUnpriced.push(a.label || a.id);
          unpricedAccounts.push({
            accountId: a.id,
            label: a.label || a.id,
            integration: a.integration,
            provider,
            requests30d: stat30?.requests ?? 0,
            apiValue30dUsd: stat30?.valueUsd ?? 0,
            options: INLINE_PLAN_CHOICES[a.integration] ?? [],
          });
        } else {
          const accPeriodDays = accountActiveDays(a, start, input.until);
          const acc30dDays = Math.min(audit30dDays, accountActiveDays(a, start30d, now));
          provMonthlyUsd = (provMonthlyUsd ?? 0) + resolved.monthlyUsd;
          provPeriodSubCostUsd += (resolved.monthlyUsd / MONTH_DAYS) * accPeriodDays;
          prov30dSubCostUsd += (resolved.monthlyUsd / MONTH_DAYS) * acc30dDays;
          provPeriodDaysWeighted += resolved.monthlyUsd * accPeriodDays;
          prov30dDaysWeighted += resolved.monthlyUsd * acc30dDays;
          planCounts.set(resolved.name, (planCounts.get(resolved.name) ?? 0) + 1);
        }
      }
    }

    if (provMonthlyUsd != null) monthlySubscriptionUsd += provMonthlyUsd;
    if (provPromoUsd != null) monthlyPromoCreditUsd += provPromoUsd;

    const apiVal = pStat?.valueUsd ?? 0;
    const rawApiVal = pStat?.rawValueUsd ?? apiVal;
    const cacheSaved = pStat?.cacheSavedUsd ?? 0;
    let committedCostUsd: number | null = null;
    let activeDays: number | null = null;
    if (fundingKind === "free" || fundingKind === "promo_credit") {
      committedCostUsd = 0;
    } else if (fundingKind === "payg") {
      committedCostUsd = apiVal;
      periodPaygUsd += apiVal;
      periodCommittedUsd += apiVal;
      audit30dCommittedUsd += stat30?.valueUsd ?? 0;
    } else if (provMonthlyUsd != null) {
      committedCostUsd = provPeriodSubCostUsd;
      activeDays = provMonthlyUsd > 0 ? provPeriodDaysWeighted / provMonthlyUsd : periodDays;
      periodCommittedUsd += committedCostUsd;
      audit30dCommittedUsd += prov30dSubCostUsd;
      sub30dCostByProv.set(provider, {
        cost30d: prov30dSubCostUsd,
        activeDays30d: provMonthlyUsd > 0 ? prov30dDaysWeighted / provMonthlyUsd : audit30dDays,
      });
    }

    const roiMultiple = committedCostUsd != null && committedCostUsd > 0 ? apiVal / committedCostUsd : null;
    const netGainUsd = committedCostUsd != null ? apiVal - committedCostUsd : null;
    const liveIdleRatio = idleSamples.length > 0 ? idleSamples.reduce((s, x) => s + x, 0) / idleSamples.length : null;
    const pTotTok = pStat?.totalTokens ?? 0;
    const pOutTok = pStat?.outputTokens ?? 0;
    const effectiveUsdPerMTotal =
      committedCostUsd != null && pTotTok > 0 ? committedCostUsd / (pTotTok / 1_000_000) : null;
    const effectiveUsdPerMOutput =
      committedCostUsd != null && pOutTok > 0 ? committedCostUsd / (pOutTok / 1_000_000) : null;

    let verdictTag: SourceVerdictTag = "healthy_roi";
    if (fundingKind === "free") verdictTag = "free";
    else if (fundingKind === "promo_credit") verdictTag = provUnpriced.length ? "unpriced" : "promo";
    else if (fundingKind === "payg") verdictTag = "payg";
    else if (provUnpriced.length && provMonthlyUsd == null) verdictTag = "unpriced";
    else if (committedCostUsd != null && committedCostUsd >= 1) {
      if ((pStat?.requests ?? 0) < 30 && (roiMultiple ?? 0) < 0.15) verdictTag = "severe_idle";
      else if ((roiMultiple ?? 0) < 1) verdictTag = "under_roi";
      else if ((roiMultiple ?? 0) >= 3) verdictTag = "super_roi";
      else verdictTag = "healthy_roi";
    }

    const plansLabel =
      fundingKind === "free"
        ? "免费公共池"
        : fundingKind === "payg"
          ? "按量现金直付"
          : [...planCounts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(" + ") ||
            (provUnpriced.length ? "待设置套餐" : "无活跃账号");

    sources.push({
      provider,
      fundingKind,
      accounts: enabledAccs.length,
      readyAccounts: readyCount,
      plansLabel,
      unpricedAccounts: provUnpriced,
      monthlyUsd: provMonthlyUsd,
      promoBudgetUsd: provPromoUsd,
      committedCostUsd,
      activeDays,
      apiValueUsd: apiVal,
      rawUncalibratedApiValueUsd: rawApiVal,
      wasCalibrated: Boolean(pStat?.wasCalibrated),
      valueEstimatedRef: Boolean(pStat?.estimatedRef),
      cacheSavedUsd: cacheSaved,
      netGainUsd,
      roiMultiple,
      liveIdleRatio,
      requests: pStat?.requests ?? 0,
      totalTokens: pTotTok,
      outputTokens: pOutTok,
      errors: pStat?.errors ?? 0,
      effectiveUsdPerMTotal,
      effectiveUsdPerMOutput,
      verdictTag,
    });
  }

  const sourceByProv = new Map(sources.map((s) => [s.provider, s]));

  // 4b. 构建「全局算力集中度 × 供应商费率 × 高峰占比 × 真实实付 $/1M 矩阵」
  const globalTotalTokens = [...routeAccMap.values()].reduce((s, r) => s + r.totalTokens, 0);
  const globalOutputTokens = [...routeAccMap.values()].reduce((s, r) => s + r.outputTokens, 0);
  const provValueSum = new Map<string, number>();
  const provTokSum = new Map<string, number>();
  for (const r of routeAccMap.values()) {
    provValueSum.set(r.provider, (provValueSum.get(r.provider) ?? 0) + r.calibratedApiValueUsd);
    provTokSum.set(r.provider, (provTokSum.get(r.provider) ?? 0) + r.totalTokens);
  }

  let peakApplicableTokens = 0;
  let peakTokensTotal = 0;
  let offPeakTokensTotal = 0;
  let over200kTotalReqs = 0;
  let over200kTotalPrompt = 0;

  const matrixDraft: ConcentrationMatrixRow[] = [];
  for (const r of routeAccMap.values()) {
    if (r.totalTokens <= 0 || !r.provider || r.provider === "unknown") continue;
    const src = sourceByProv.get(r.provider);
    const fKind: SourceFundingKind = src?.fundingKind ?? "payg";
    const baseRate = rateFor(r.model, r.provider);
    const meta = describeRouteRateAndTime(r.provider, r.model, baseRate, plans, providerTimeRules);
    const rt = teleMap.get(`${r.provider}\t${r.model}`);
    const kDenom = r.knownIn + r.knownRead;
    const realCacheHitRatio = kDenom > 0 ? r.knownRead / kDenom : null;

    let allocatedSpendUsd: number | null = null;
    if (src?.committedCostUsd != null) {
      if (fKind === "payg") {
        allocatedSpendUsd = r.calibratedApiValueUsd;
      } else {
        const pv = provValueSum.get(r.provider) ?? 0;
        const pt = provTokSum.get(r.provider) ?? 0;
        const weight = pv > 0 ? r.calibratedApiValueUsd / pv : pt > 0 ? r.totalTokens / pt : 1;
        allocatedSpendUsd = src.committedCostUsd * weight;
      }
    }

    const effTotal =
      allocatedSpendUsd != null && r.totalTokens > 0 ? allocatedSpendUsd / (r.totalTokens / 1_000_000) : null;
    const effOut =
      allocatedSpendUsd != null && r.outputTokens > 0 ? allocatedSpendUsd / (r.outputTokens / 1_000_000) : null;

    let peakShare: number | null = null;
    let offPeakShare: number | null = null;
    if (meta.hasPeakRule && rt && rt.peakTokens + rt.offPeakTokens > 0) {
      const pkTot = rt.peakTokens + rt.offPeakTokens;
      peakShare = rt.peakTokens / pkTot;
      offPeakShare = rt.offPeakTokens / pkTot;
      peakApplicableTokens += pkTot;
      peakTokensTotal += rt.peakTokens;
      offPeakTokensTotal += rt.offPeakTokens;
    }
    if (rt) {
      over200kTotalReqs += rt.over200kRequests;
      over200kTotalPrompt += rt.over200kPromptTokens;
    }

    matrixDraft.push({
      provider: r.provider,
      model: r.model,
      fundingKind: fKind,
      requests: r.requests,
      totalTokens: r.totalTokens,
      uncachedInputTokens: r.uncachedInputTokens,
      cacheReadTokens: r.cacheReadTokens,
      outputTokens: r.outputTokens,
      globalTokenShare: globalTotalTokens > 0 ? r.totalTokens / globalTotalTokens : 0,
      cumulativeTokenShare: 0,
      realCacheHitRatio,
      estimatedRequests: r.estimatedRequests,
      hasPeakRule: meta.hasPeakRule,
      peakTokenShare: peakShare,
      offPeakTokenShare: offPeakShare,
      timeRuleZh: meta.timeRuleZh,
      timeRuleEn: meta.timeRuleEn,
      channelRateZh: meta.channelRateZh,
      channelRateEn: meta.channelRateEn,
      deductRuleZh: meta.deductRuleZh,
      deductRuleEn: meta.deductRuleEn,
      over200kRequests: rt?.over200kRequests ?? 0,
      allocatedSpendUsd,
      calibratedApiValueUsd: r.calibratedApiValueUsd,
      rawApiValueUsd: r.rawApiValueUsd,
      wasCalibrated: r.wasCalibrated,
      effectiveUsdPerMTotal: effTotal,
      effectiveUsdPerMOutput: effOut,
      vsBestMultiple: null,
      outputTokensPerSecond: r.speedSamples > 0 ? r.speedWeightedSum / r.speedSamples : null,
      verdictZh: "",
      verdictEn: "",
      verdictLevel: "ok",
    });
  }

  // 把付了月费或赠金但本周期 0 流量的闲置渠道也挂入全局矩阵底部，绝不漏掉沉没黑洞
  for (const s of sources) {
    if (s.totalTokens > 0) continue;
    if ((s.committedCostUsd ?? 0) <= 0 && (s.promoBudgetUsd ?? 0) <= 0) continue;
    matrixDraft.push({
      provider: s.provider,
      model: s.fundingKind === "promo_credit" ? "gemini-3.1-pro / flash (闲置)" : "(零流量空转)",
      fundingKind: s.fundingKind,
      requests: 0,
      totalTokens: 0,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      globalTokenShare: 0,
      cumulativeTokenShare: 1,
      realCacheHitRatio: null,
      estimatedRequests: 0,
      hasPeakRule: false,
      peakTokenShare: null,
      offPeakTokenShare: null,
      timeRuleZh: "零调用",
      timeRuleEn: "0 calls",
      channelRateZh: s.plansLabel,
      channelRateEn: s.plansLabel,
      deductRuleZh: s.fundingKind === "promo_credit" ? "赠金未动用" : "包月白交未动用",
      deductRuleEn: s.fundingKind === "promo_credit" ? "Unused credit" : "Unused sunk fee",
      over200kRequests: 0,
      allocatedSpendUsd: s.committedCostUsd,
      calibratedApiValueUsd: 0,
      rawApiValueUsd: 0,
      wasCalibrated: false,
      effectiveUsdPerMTotal: null,
      effectiveUsdPerMOutput: null,
      vsBestMultiple: null,
      outputTokensPerSecond: null,
      verdictZh: s.fundingKind === "promo_credit" ? "🎁 赠金闲置待用" : "🚨 零流量纯亏",
      verdictEn: s.fundingKind === "promo_credit" ? "🎁 Idle promo" : "🚨 100% idle loss",
      verdictLevel: s.fundingKind === "promo_credit" ? "info" : "bad",
    });
  }

  matrixDraft.sort((a, b) => b.totalTokens - a.totalTokens || (b.allocatedSpendUsd ?? 0) - (a.allocatedSpendUsd ?? 0));

  // 找出实付单价最低的主力付费路线（>0 实付且总 Token ≥ 1M）
  let bestRow: ConcentrationMatrixRow | null = null;
  for (const row of matrixDraft) {
    if (
      row.effectiveUsdPerMTotal != null &&
      row.effectiveUsdPerMTotal > 0 &&
      row.totalTokens >= 1_000_000 &&
      (bestRow == null || row.effectiveUsdPerMTotal < (bestRow.effectiveUsdPerMTotal ?? Infinity))
    ) {
      bestRow = row;
    }
  }

  let cumShare = 0;
  for (const row of matrixDraft) {
    if (row.totalTokens > 0) {
      cumShare = Math.min(1, cumShare + row.globalTokenShare);
      row.cumulativeTokenShare = cumShare;
    }
    if (bestRow?.effectiveUsdPerMTotal && row.effectiveUsdPerMTotal != null && row.effectiveUsdPerMTotal > 0) {
      row.vsBestMultiple = row.effectiveUsdPerMTotal / bestRow.effectiveUsdPerMTotal;
    }
    if (row.totalTokens === 0) continue;

    if (row.fundingKind === "promo_credit") {
      row.verdictZh = "🎁 赠金 $0 实付";
      row.verdictEn = "🎁 $0 Promo";
      row.verdictLevel = "info";
    } else if (row.fundingKind === "free") {
      row.verdictZh = "💚 免费算力";
      row.verdictEn = "💚 Free";
      row.verdictLevel = "best";
    } else if (row.allocatedSpendUsd == null) {
      row.verdictZh = "❓ 待补套餐档位";
      row.verdictEn = "❓ Set plan tier";
      row.verdictLevel = "warn";
    } else if (bestRow && row === bestRow) {
      row.verdictZh = "★ 全场最低单价王牌";
      row.verdictEn = "★ Cheapest Workhorse";
      row.verdictLevel = "best";
    } else if (row.vsBestMultiple != null && row.vsBestMultiple <= 1.35) {
      row.verdictZh = `✓ 主力极优 (${row.vsBestMultiple.toFixed(1)}×)`;
      row.verdictEn = `✓ Optimal (${row.vsBestMultiple.toFixed(1)}×)`;
      row.verdictLevel = "best";
    } else if (row.fundingKind === "payg") {
      row.verdictZh =
        row.vsBestMultiple != null ? `💸 按量现金 (贵 ${row.vsBestMultiple.toFixed(1)}×)` : "💸 按量现金兜底";
      row.verdictEn =
        row.vsBestMultiple != null ? `💸 PAYG (${row.vsBestMultiple.toFixed(1)}× pricier)` : "💸 PAYG fallback";
      row.verdictLevel = "warn";
    } else if (row.vsBestMultiple != null && row.vsBestMultiple >= 10) {
      const multTxt =
        row.vsBestMultiple >= 100
          ? `${Math.round(row.vsBestMultiple).toLocaleString()}×`
          : `${row.vsBestMultiple.toFixed(0)}×`;
      row.verdictZh = `🚨 闲置摊薄贵 ${multTxt}`;
      row.verdictEn = `🚨 Idle-inflated ${multTxt}`;
      row.verdictLevel = "bad";
    } else if ((row.allocatedSpendUsd ?? 0) > row.calibratedApiValueUsd) {
      row.verdictZh = "⚠️ 未跑回月租";
      row.verdictEn = "⚠️ Under ROI";
      row.verdictLevel = "warn";
    } else {
      row.verdictZh = "✓ 健康回本";
      row.verdictEn = "✓ Healthy ROI";
      row.verdictLevel = "ok";
    }
  }

  // 聚合跨供应商统一模型集中度（回答“Token 集中在什么模型”）
  const unifiedModelMap = new Map<
    string,
    { model: string; totalTokens: number; outputTokens: number; requests: number; provs: Map<string, number> }
  >();
  for (const r of routeAccMap.values()) {
    if (r.totalTokens <= 0) continue;
    const normModel = r.model === "deepseek-flash" ? "deepseek-flash (官方直连)" : r.model;
    const cur = unifiedModelMap.get(normModel) ?? {
      model: normModel,
      totalTokens: 0,
      outputTokens: 0,
      requests: 0,
      provs: new Map<string, number>(),
    };
    cur.totalTokens += r.totalTokens;
    cur.outputTokens += r.outputTokens;
    cur.requests += r.requests;
    cur.provs.set(r.provider, (cur.provs.get(r.provider) ?? 0) + r.totalTokens);
    unifiedModelMap.set(normModel, cur);
  }
  const unifiedModels: UnifiedModelConcentrationItem[] = [...unifiedModelMap.values()]
    .filter((u) => u.totalTokens >= 500 || globalTotalTokens < 5_000)
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .map((u) => {
      const pSorted = [...u.provs.entries()].sort((a, b) => b[1] - a[1]);
      const pSignificant = pSorted.filter(([, tok], i) => i === 0 || tok / Math.max(1, u.totalTokens) >= 0.005);
      return {
        model: u.model,
        totalTokens: u.totalTokens,
        outputTokens: u.outputTokens,
        requests: u.requests,
        share: globalTotalTokens > 0 ? u.totalTokens / globalTotalTokens : 0,
        providersCount: pSorted.length,
        providersLabelZh: pSignificant
          .map(([p, tok]) => `${provName(p, "zh")} ${((tok / Math.max(1, u.totalTokens)) * 100).toFixed(0)}%`)
          .join(" + "),
        providersLabelEn: pSignificant
          .map(([p, tok]) => `${provName(p, "en")} ${((tok / Math.max(1, u.totalTokens)) * 100).toFixed(0)}%`)
          .join(" + "),
      };
    });

  const activeMatrixRows = matrixDraft.filter((r) => r.totalTokens > 0);
  const top2RoutesShare = activeMatrixRows.slice(0, 2).reduce((s, r) => s + r.globalTokenShare, 0);

  const concentrationOverview: ConcentrationOverview = {
    totalTokens: globalTotalTokens,
    totalOutputTokens: globalOutputTokens,
    top1Model: unifiedModels[0]?.model ?? null,
    top1ModelShare: unifiedModels[0]?.share ?? 0,
    top2RoutesShare,
    activeRouteCount: activeMatrixRows.length,
    overallEffectiveUsdPerMTotal: globalTotalTokens > 0 ? periodCommittedUsd / (globalTotalTokens / 1_000_000) : null,
    overallEffectiveUsdPerMOutput:
      globalOutputTokens > 0 ? periodCommittedUsd / (globalOutputTokens / 1_000_000) : null,
    bestRouteLabelZh: bestRow ? `${provName(bestRow.provider, "zh")} · ${bestRow.model}` : null,
    bestRouteLabelEn: bestRow ? `${provName(bestRow.provider, "en")} · ${bestRow.model}` : null,
    bestUsdPerMTotal: bestRow?.effectiveUsdPerMTotal ?? null,
    peakApplicableTokens,
    peakTokens: peakTokensTotal,
    offPeakTokens: offPeakTokensTotal,
    offPeakShare: peakApplicableTokens > 0 ? offPeakTokensTotal / peakApplicableTokens : null,
    over200kRequests: over200kTotalReqs,
    over200kPromptTokens: over200kTotalPrompt,
    unifiedModels: unifiedModels.slice(0, 6),
  };

  // 排序渠道卡片：先排亏钱最多/未设套餐的订阅，再排高投入渠道
  const sourcePriority = (r: MoneySourceRow): number => {
    if (r.verdictTag === "severe_idle") return 0;
    if (r.verdictTag === "under_roi") return 1;
    if (r.verdictTag === "unpriced") return 2;
    if (r.verdictTag === "payg" && r.apiValueUsd > 0) return 3;
    if (r.verdictTag === "super_roi") return 4;
    return 5;
  };
  sources.sort(
    (a, b) =>
      sourcePriority(a) - sourcePriority(b) ||
      (a.netGainUsd ?? 0) - (b.netGainUsd ?? 0) ||
      (b.committedCostUsd ?? 0) - (a.committedCostUsd ?? 0) ||
      b.apiValueUsd - a.apiValueUsd,
  );

  // 5. 计算 30 天真实浪费金额、回本拆解与可执行止损清单
  const wasteItems: WasteDiagnosisItem[] = [];
  let audit30dWastedUsd = 0;
  let monthlySaveableUsd = 0;

  for (const u of unpricedAccounts) {
    wasteItems.push({
      id: `unpriced-${u.accountId}`,
      severity: "warn",
      category: "unpriced",
      amountUsd: null,
      monthlyImpactUsd: null,
      titleZh: `成本盲区：「${u.label}」（${provName(u.provider, "zh")}）尚未登记月费档位`,
      titleEn: `Blindspot: "${u.label}" (${provName(u.provider, "en")}) has no monthly plan set`,
      detailZh:
        u.requests30d > 0
          ? `近 30 天已跑 ${u.requests30d.toLocaleString()} 次请求（产出等价算力 $${u.apiValue30dUsd.toFixed(2)}），但未选套餐导致无法核算它是回本还是亏钱与每百万实付单价。请在下方直接选择档位：`
          : `该账号已启用但未选套餐档位，选择后即可纳入全局单价与浪费监控：`,
      detailEn:
        u.requests30d > 0
          ? `Served ${u.requests30d.toLocaleString()} requests ($${u.apiValue30dUsd.toFixed(2)} value) in 30d without a plan tier. Pick its tier right here:`
          : `Enabled without a plan tier. Select one below to track ROI and unit cost:`,
      unpricedAccount: u,
    });
  }

  let topRoiProv: string | null = null;
  let topRoiVal = -1;
  const subAuditRows: Array<{
    provider: string;
    monthlyUsd: number;
    cost30d: number;
    val30d: number;
    req30d: number;
    idle: number | null;
    ready: number;
  }> = [];

  for (const s of sources) {
    if (s.fundingKind !== "subscription" || !s.monthlyUsd || s.monthlyUsd <= 0) continue;
    const sub30 = sub30dCostByProv.get(s.provider);
    const cost30d = sub30 ? sub30.cost30d : (s.monthlyUsd / MONTH_DAYS) * audit30dDays;
    const effDays30d = Math.max(1 / 24, sub30 ? sub30.activeDays30d : audit30dDays);
    const spanZh =
      effDays30d < audit30dDays * 0.9 ? `在役 ${effDays30d.toFixed(1)} 天` : `近 ${Math.round(audit30dDays)} 天`;
    const spanEn =
      effDays30d < audit30dDays * 0.9 ? `${effDays30d.toFixed(1)}d active` : `${Math.round(audit30dDays)}d`;
    const st30 = val30dByProv.get(s.provider) ?? {
      valueUsd: 0,
      rawValueUsd: 0,
      cacheSavedUsd: 0,
      requests: 0,
      estimatedRef: false,
    };
    subAuditRows.push({
      provider: s.provider,
      monthlyUsd: s.monthlyUsd,
      cost30d,
      val30d: st30.valueUsd,
      req30d: st30.requests,
      idle: s.liveIdleRatio,
      ready: s.readyAccounts,
    });
    const roi = cost30d > 0 ? st30.valueUsd / cost30d : 0;
    if (roi > topRoiVal && st30.valueUsd > 20) {
      topRoiVal = roi;
      topRoiProv = s.provider;
    }

    if (cost30d > st30.valueUsd + 1) {
      const lost30d = cost30d - st30.valueUsd;
      const lostMonthly = Math.max(0, s.monthlyUsd - (st30.valueUsd / Math.max(1, effDays30d)) * MONTH_DAYS);
      audit30dWastedUsd += lost30d;
      monthlySaveableUsd += lostMonthly;

      const idleStrZh = s.liveIdleRatio != null ? `，当前实时窗口空闲 ${(s.liveIdleRatio * 100).toFixed(0)}%` : "";
      const idleStrEn = s.liveIdleRatio != null ? `, currently ${(s.liveIdleRatio * 100).toFixed(0)}% idle` : "";

      if (st30.requests < 50 || st30.valueUsd < cost30d * 0.15) {
        wasteItems.push({
          id: `idle-${s.provider}`,
          severity: "critical",
          category: "idle_sub",
          amountUsd: lost30d,
          monthlyImpactUsd: lostMonthly,
          titleZh: `严重闲置浪费：${provName(s.provider, "zh")}（$${s.monthlyUsd}/月）${spanZh}白白浪费 $${lost30d.toFixed(2)}`,
          titleEn: `Severe idle waste: ${provName(s.provider, "en")} ($${s.monthlyUsd}/mo) wasted $${lost30d.toFixed(2)} (${spanEn})`,
          detailZh: `按账号真实入驻时长实摊 $${cost30d.toFixed(2)}（${spanZh}），但只跑了 ${st30.requests} 次请求（等价算力仅 $${st30.valueUsd.toFixed(2)}${idleStrZh}），几乎全额打水漂！止损方案：① 去「我的模型」把该渠道拖到第 1 顺位先把沉没月租烧完；② 若无需使用，下个账单日降档或停订立省 ~$${Math.round(lostMonthly)}/月。`,
          detailEn: `Prorated fee over ${spanEn} is $${cost30d.toFixed(2)} with only ${st30.requests} requests ($${st30.valueUsd.toFixed(2)} value${idleStrEn}). Move it to #1 in My Models to burn paid quota, or downgrade/cancel to save ~$${Math.round(lostMonthly)}/mo.`,
          actionHref: "/my-models",
          actionLabelZh: "去线路画布前移顺位烧回本 →",
          actionLabelEn: "Prioritize in Route Canvas →",
        });
      } else {
        const roiPct = Math.round((st30.valueUsd / cost30d) * 100);
        const effHintZh =
          s.effectiveUsdPerMTotal != null ? `（实付单价被摊薄至 $${s.effectiveUsdPerMTotal.toFixed(4)}/M）` : "";
        wasteItems.push({
          id: `under-roi-${s.provider}`,
          severity: lost30d >= 25 ? "critical" : "warn",
          category: "under_roi",
          amountUsd: lost30d,
          monthlyImpactUsd: lostMonthly,
          titleZh: `包月未跑回本：${provName(s.provider, "zh")}（$${s.monthlyUsd}/月）${spanZh}仅回本 ${roiPct}%，净亏 $${lost30d.toFixed(2)}`,
          titleEn: `Negative ROI: ${provName(s.provider, "en")} ($${s.monthlyUsd}/mo) recovered ${roiPct}% (${spanEn}), losing $${lost30d.toFixed(2)}`,
          detailZh: `${spanZh}实付分摊 $${cost30d.toFixed(2)}，仅换回 $${st30.valueUsd.toFixed(2)} 等价算力${effHintZh}${idleStrZh}。建议在「我的模型 · 活动卡片画布」提高 ${provName(s.provider, "zh")} 优先级吃满闲置额度，或下月降为低档套餐。`,
          detailEn: `Paid $${cost30d.toFixed(2)} prorated (${spanEn}) for $${st30.valueUsd.toFixed(2)} value${idleStrEn}. Raise its priority in My Models or downgrade next billing cycle.`,
          actionHref: "/my-models",
          actionLabelZh: "去画布调高该渠道顺位 →",
          actionLabelEn: "Boost route priority →",
        });
      }
    }
  }

  const idlePaidPools = sources.filter(
    (s) =>
      (s.fundingKind === "subscription" || s.fundingKind === "promo_credit") &&
      s.readyAccounts > 0 &&
      (s.liveIdleRatio == null || s.liveIdleRatio >= 0.5),
  );
  const payg30dUsd = [...val30dByProv.entries()]
    .filter(([prov]) => prov === "deepseek")
    .reduce((sum, [, v]) => sum + v.valueUsd, 0);
  if (payg30dUsd >= 0.5 && idlePaidPools.length > 0) {
    audit30dWastedUsd += payg30dUsd;
    const poolNamesZh = idlePaidPools
      .slice(0, 3)
      .map((s) => `${provName(s.provider, "zh")}（${s.readyAccounts}号可用）`)
      .join("、");
    const poolNamesEn = idlePaidPools
      .slice(0, 3)
      .map((s) => `${provName(s.provider, "en")} (${s.readyAccounts} ready)`)
      .join(", ");
    wasteItems.push({
      id: "payg-leak",
      severity: "warn",
      category: "payg_leak",
      amountUsd: payg30dUsd,
      monthlyImpactUsd: (payg30dUsd / audit30dDays) * MONTH_DAYS,
      titleZh: `按量现金漏出：有空闲包月不用，却在 DeepSeek 官方按量多花了 $${payg30dUsd.toFixed(2)}`,
      titleEn: `Avoidable PAYG spend: $${payg30dUsd.toFixed(2)} billed on pay-as-you-go while subscriptions sit idle`,
      detailZh: `你手头已有包月/赠金池（${poolNamesZh}）处于低压力空闲状态，但近 ${Math.round(audit30dDays)} 天仍有流量落到按量扣现兜底线。请确认按量渠道仅排在画布最后一张兜底卡！`,
      detailEn: `Idle paid/promo pools (${poolNamesEn}) are available, yet requests hit pay-as-you-go fallback. Keep PAYG strictly at the bottom of your route canvas.`,
      actionHref: "/my-models",
      actionLabelZh: "检查兜底卡顺序 →",
      actionLabelEn: "Check fallback order →",
    });
  }

  const activeProviders = input.byProvider.filter((p) => p.provider !== "unknown" && p.requests > 0);
  const totalKnownReqs = activeProviders.reduce((s, p) => s + p.requests, 0);
  const dominant = activeProviders[0];
  if (dominant && totalKnownReqs >= 30 && dominant.requests / totalKnownReqs >= 0.8) {
    const domProv = normalizeLedgerProvider(dominant.provider);
    const otherIdle = idlePaidPools.filter((s) => s.provider !== domProv && (s.liveIdleRatio ?? 0) >= 0.7);
    const waitMs = input.speedAnalysis.overall.medianWaitMs ?? 0;
    const slowShare = input.speedAnalysis.overall.slowShare ?? 0;
    const hasExhaustedQuota = input.quotas.some((q) => q.exhaustedAt != null || q.official.exhausted);
    if (otherIdle.length > 0 && (waitMs >= 2500 || slowShare >= 0.1 || hasExhaustedQuota)) {
      const othersZh = otherIdle
        .map((s) => `${provName(s.provider, "zh")}（空闲 ${Math.round((s.liveIdleRatio ?? 1) * 100)}%）`)
        .join("、");
      const othersEn = otherIdle
        .map((s) => `${provName(s.provider, "en")} (${Math.round((s.liveIdleRatio ?? 1) * 100)}% idle)`)
        .join(", ");
      wasteItems.push({
        id: "routing-congestion",
        severity: "warn",
        category: "routing_congestion",
        amountUsd: null,
        monthlyImpactUsd: null,
        titleZh: `流量偏科拥堵：${((dominant.requests / totalKnownReqs) * 100).toFixed(0)}% 请求挤在 ${provName(domProv, "zh")}，其余包月池正闲置空转`,
        titleEn: `Traffic bottleneck: ${((dominant.requests / totalKnownReqs) * 100).toFixed(0)}% of requests crowd onto ${provName(domProv, "en")} while other paid pools sit idle`,
        detailZh: `本时段首包等待中位数 ${(waitMs / 1000).toFixed(1)}s（慢请求占 ${(slowShare * 100).toFixed(1)}%${hasExhaustedQuota ? "，且已有单号触发 402 限流" : ""}），与此同时你已付费的 ${othersZh} 几乎没排上活！去画布调整首选顺序即可同时提速并烧掉闲置月租。`,
        detailEn: `Median wait is ${(waitMs / 1000).toFixed(1)}s (${(slowShare * 100).toFixed(1)}% slow${hasExhaustedQuota ? ", with 402 account exhaustion" : ""}) while paid ${othersEn} sit unused. Rebalance in My Models.`,
        actionHref: "/my-models",
        actionLabelZh: "去我的模型分流提速 →",
        actionLabelEn: "Rebalance routes →",
      });
    }
  }

  if (periodCacheSavedUsd > 0.05) {
    wasteItems.push({
      id: "cache-saving",
      severity: "warn",
      category: "cache_saving",
      amountUsd: periodCacheSavedUsd,
      monthlyImpactUsd: null,
      titleZh: `缓存假象警示：表面抵扣了 $${periodCacheSavedUsd.toFixed(2)}，实为海量旧历史在反复空转`,
      titleEn: `Cache illusion warning: $${periodCacheSavedUsd.toFixed(2)} discount masks massive repeated history`,
      detailZh: `虽然缓存让重复发送的旧上下文打了折，但缓存读取仍在持续消耗订阅窗口额度（约 0.1×），且一旦遭遇 5–20 分钟停顿或换号就会按 10 倍全价重算！请结合上方「缓存五层解剖台」与「上下文解剖台」止损。`,
      detailEn: `Cache hits still burn subscription quota (~0.1×) and explode to 10× full price on >5m idle or account failover. Check the 5-Layer Cache & Context panels above.`,
    });
  }

  const severityOrder = { critical: 0, warn: 1, good: 2 };
  wasteItems.sort(
    (a, b) => severityOrder[a.severity] - severityOrder[b.severity] || (b.amountUsd ?? 0) - (a.amountUsd ?? 0),
  );

  let restCost = 0;
  let restVal = 0;
  for (const r of subAuditRows) {
    if (r.provider === topRoiProv && subAuditRows.length > 1) continue;
    restCost += r.cost30d;
    restVal += r.val30d;
  }
  const overallRoi30d = audit30dCommittedUsd > 0 ? audit30dApiValueUsd / audit30dCommittedUsd : null;
  const restSubsRoi30d = subAuditRows.length > 1 && restCost > 0 ? restVal / restCost : null;

  return {
    summary: {
      monthlySubscriptionUsd,
      monthlyPromoCreditUsd,
      unpricedAccountCount: unpricedAccounts.length,
      periodDays,
      periodCommittedUsd,
      periodPaygUsd,
      periodApiValueUsd,
      periodRawApiValueUsd,
      calibratedEstimatedTokens,
      periodCacheSavedUsd,
      audit30dDays,
      audit30dCommittedUsd,
      audit30dApiValueUsd,
      audit30dRawApiValueUsd,
      audit30dCacheSavedUsd,
      audit30dWastedUsd,
      monthlySaveableUsd,
      overallRoi30d,
      restSubsRoi30d,
      topRoiProvider30d: topRoiProv,
    },
    concentrationOverview,
    concentrationMatrix: matrixDraft,
    unpricedAccounts,
    sources,
    clients,
    models: modelRowsRaw.slice(0, 10),
    wasteItems,
  };
}
