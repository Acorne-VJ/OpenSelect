import type { CodingAutoStep } from "./coding_auto";
import type { Account, AccountUsage, Effort, TokenOptimizerConfig } from "./types";

export interface ResolvedTokenOptimizer {
  peakDodge: boolean;
  expiringHarvester: boolean;
  softWatermarkEnabled: boolean;
  softWatermark: number;
  tailGuard: boolean;
  tailGuardMaxTokens: number;
  adaptiveEffort: boolean;
}

export function resolveTokenOptimizer(raw?: TokenOptimizerConfig | null): ResolvedTokenOptimizer {
  const sw = typeof raw?.softWatermark === "number" && Number.isFinite(raw.softWatermark) ? raw.softWatermark : 0.88;
  const tMax =
    typeof raw?.tailGuardMaxTokens === "number" && Number.isFinite(raw.tailGuardMaxTokens)
      ? raw.tailGuardMaxTokens
      : 16_000;
  return {
    peakDodge: raw?.peakDodge === true,
    expiringHarvester: raw?.expiringHarvester === true,
    softWatermarkEnabled: raw?.softWatermarkEnabled === true,
    softWatermark: Math.min(0.95, Math.max(0.7, sw)),
    tailGuard: raw?.tailGuard === true,
    tailGuardMaxTokens: Math.min(100_000, Math.max(4_000, Math.round(tMax))),
    adaptiveEffort: raw?.adaptiveEffort === true,
  };
}

const asObj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function shortTokenHash(input: string): string {
  const h = new Bun.CryptoHasher("sha256").update(input).digest("hex");
  return h.slice(0, 16);
}

/**
 * 从请求体提取客户端原生会话标识（零明文用户内容留存）：
 * - Claude Code: body.metadata.user_id 含 "..._session_<uuid>" 或 metadata.session_id
 * - OpenAI / Codex Responses: body.prompt_cache_key 或 body.conversation
 * 若请求体无显式会话元数据（如无状态单轮测试请求），严格返回 null。
 */
export function extractClientSessionFromBody(body: unknown): string | null {
  const root = asObj(body);
  if (!root) return null;

  const meta = asObj(root.metadata);
  if (meta) {
    if (typeof meta.session_id === "string") {
      const s = meta.session_id.trim();
      if (/^[A-Za-z0-9._:-]{6,120}$/.test(s)) return `cc-sess-${s}`;
    }
    if (typeof meta.user_id === "string") {
      const uid = meta.user_id.trim();
      const m = /(?:^|_)session_([A-Za-z0-9._-]{6,96})/i.exec(uid);
      if (m?.[1]) return `cc-sess-${m[1]}`;
      if (uid.length >= 16) return `cc-uid-${shortTokenHash(uid)}`;
    }
  }

  if (typeof root.prompt_cache_key === "string") {
    const k = root.prompt_cache_key.trim();
    if (k.length >= 4) {
      return /^[A-Za-z0-9._:-]{4,96}$/.test(k) ? `pck-${k}` : `pck-${shortTokenHash(k)}`;
    }
  }

  if (typeof root.conversation === "string") {
    const c = root.conversation.trim();
    if (c.length >= 4) return /^[A-Za-z0-9._:-]{4,96}$/.test(c) ? `conv-${c}` : `conv-${shortTokenHash(c)}`;
  } else {
    const convObj = asObj(root.conversation);
    if (typeof convObj?.id === "string" && convObj.id.trim().length >= 4) {
      const cid = convObj.id.trim();
      return /^[A-Za-z0-9._:-]{4,96}$/.test(cid) ? `conv-${cid}` : `conv-${shortTokenHash(cid)}`;
    }
  }

  return null;
}

/** 计算多轮对话首轮指纹（System + 首条用户消息短哈希），用于无显式 session 的同候选池内账号缓存亲和。 */
export function quickConversationFingerprint(body: unknown): { fp: string | null; multiTurn: boolean } {
  const root = asObj(body);
  if (!root) return { fp: null, multiTurn: false };
  const msgs = Array.isArray(root.messages) ? root.messages : Array.isArray(root.input) ? root.input : [];
  if (msgs.length < 2) return { fp: null, multiTurn: false };

  const scalar = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) {
      for (const item of v) {
        const r = asObj(item);
        if (typeof r?.text === "string" && r.text.trim()) return r.text;
        if (typeof item === "string" && item.trim()) return item;
      }
    }
    return "";
  };

  const sysText = scalar(root.system ?? root.instructions).slice(0, 256);
  let firstUser = "";
  for (const raw of msgs) {
    const m = asObj(raw);
    if (!m) continue;
    if (m.role === "user") {
      const t = scalar(m.content).trim();
      if (t) {
        firstUser = t.slice(0, 256);
        break;
      }
    }
  }
  if (!firstUser && !sysText) return { fp: null, multiTurn: true };
  let h1 = 0x811c9dc5;
  const seed = `${sysText}||${firstUser}`;
  for (let i = 0; i < seed.length; i++) {
    h1 ^= seed.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return { fp: `cfp-${(h1 >>> 0).toString(36)}-${seed.length}`, multiTurn: true };
}

const POOL_AFFINITY_TTL_MS = 30 * 60_000;
const POOL_AFFINITY_MAX = 512;
const poolAffinityMap = new Map<string, { accountId: string; updatedAt: number }>();

export function rememberPoolConversationAccount(
  scopeKey: string,
  conversationFp: string | null,
  accountId: string,
  now = Date.now(),
): void {
  if (!conversationFp || !accountId) return;
  const k = `${scopeKey}\t${conversationFp}`;
  poolAffinityMap.set(k, { accountId, updatedAt: now });
  if (poolAffinityMap.size > POOL_AFFINITY_MAX) {
    for (const [key, entry] of poolAffinityMap.entries()) {
      if (now - entry.updatedAt > POOL_AFFINITY_TTL_MS) poolAffinityMap.delete(key);
    }
    if (poolAffinityMap.size > POOL_AFFINITY_MAX) {
      const oldest = poolAffinityMap.keys().next().value;
      if (oldest) poolAffinityMap.delete(oldest);
    }
  }
}

export function getPoolConversationAccount(
  scopeKey: string,
  conversationFp: string | null,
  now = Date.now(),
): string | null {
  if (!conversationFp) return null;
  const k = `${scopeKey}\t${conversationFp}`;
  const hit = poolAffinityMap.get(k);
  if (!hit) return null;
  if (now - hit.updatedAt > POOL_AFFINITY_TTL_MS) {
    poolAffinityMap.delete(k);
    return null;
  }
  return hit.accountId;
}

export function clearPoolConversationAffinity(): void {
  poolAffinityMap.clear();
}

export interface ExpiringWindowSignal {
  urgent: boolean;
  /** 负压力奖励值（0..0.45）：距离重置越近、剩余越多，奖励越大 */
  bonus: number;
  hoursLeft: number | null;
  unusedRatio: number;
  windowKind: "rolling" | "weekly" | "monthly" | null;
}

/**
 * 识别即将重置（<24h）但仍剩大量未用额度（已用 <75%）的包月窗口。
 */
export function expiringWindowUrgency(usage: AccountUsage | undefined, now = Date.now()): ExpiringWindowSignal {
  if (!usage) return { urgent: false, bonus: 0, hoursLeft: null, unusedRatio: 0, windowKind: null };
  let bestBonus = 0;
  let bestHours: number | null = null;
  let bestUnused = 0;
  let bestKind: ExpiringWindowSignal["windowKind"] = null;

  const candidates: Array<["rolling" | "weekly" | "monthly", AccountUsage["rolling"], number]> = [
    ["weekly", usage.weekly, 24],
    ["monthly", usage.monthly, 48],
    ["rolling", usage.rolling, 1.5],
  ];
  for (const [kind, w, horizonHours] of candidates) {
    if (!w?.resetsAt || w.status === "rate-limited" || !Number.isFinite(w.percent) || w.percent >= 0.75) continue;
    const resetMs = Date.parse(w.resetsAt);
    if (!Number.isFinite(resetMs) || resetMs <= now) continue;
    const hoursLeft = (resetMs - now) / 3_600_000;
    if (hoursLeft > horizonHours) continue;
    const unused = Math.max(0, 1 - Math.max(0, w.percent));
    const timeUrgency = 1 - hoursLeft / horizonHours;
    const weight = kind === "rolling" ? 0.22 : 0.45;
    const bonus = Number((unused * (0.35 + 0.65 * timeUrgency) * weight).toFixed(4));
    if (bonus > bestBonus) {
      bestBonus = bonus;
      bestHours = Number(hoursLeft.toFixed(1));
      bestUnused = unused;
      bestKind = kind;
    }
  }
  return {
    urgent: bestBonus >= 0.05,
    bonus: bestBonus,
    hoursLeft: bestHours,
    unusedRatio: bestUnused,
    windowKind: bestKind,
  };
}

export interface ExpiringAccountSummary {
  accountId: string;
  label: string;
  integration: string;
  windowKind: "rolling" | "weekly" | "monthly";
  hoursLeft: number;
  unusedRatio: number;
}

export function scanExpiringAccounts(
  accounts: Account[],
  getUsage: (accountId: string) => AccountUsage | undefined | null,
  now = Date.now(),
): ExpiringAccountSummary[] {
  const out: ExpiringAccountSummary[] = [];
  for (const a of accounts) {
    if (!a.enabled || a.fallbackOnly) continue;
    const sig = expiringWindowUrgency(getUsage(a.id) ?? undefined, now);
    if (sig.urgent && sig.windowKind && sig.hoursLeft != null) {
      out.push({
        accountId: a.id,
        label: a.label || a.id,
        integration: a.integration,
        windowKind: sig.windowKind,
        hoursLeft: sig.hoursLeft,
        unusedRatio: sig.unusedRatio,
      });
    }
  }
  out.sort((a, b) => a.hoursLeft - b.hoursLeft || b.unusedRatio - a.unusedRatio);
  return out;
}

export interface PeakArbitrageState {
  /** OpenCode Go 当前是否处于工作日 2× 高峰（UTC 一至五 01:00–04:00 或 06:00–10:00，即北京时间 09:00–12:00 / 14:00–18:00） */
  opencodeIn2xPeak: boolean;
  /** Z.ai 当前是否处于 0.5× 非高峰半价期（除北京时间工作日 14:00–18:00 以外全时段） */
  zaiInHalfPriceOffPeak: boolean;
  statusZh: string;
  statusEn: string;
}

export function evaluatePeakArbitrage(now = Date.now()): PeakArbitrageState {
  const d = new Date(now);
  const utcDay = d.getUTCDay(); // 0=Sun .. 6=Sat
  const isUtcWeekday = utcDay >= 1 && utcDay <= 5;
  const utcMinutes = d.getUTCHours() * 60 + d.getUTCMinutes();

  const opencodeIn2xPeak =
    isUtcWeekday &&
    ((utcMinutes >= 60 && utcMinutes < 240) || // 01:00–04:00 UTC (09:00–12:00 CST)
      (utcMinutes >= 360 && utcMinutes < 600)); // 06:00–10:00 UTC (14:00–18:00 CST)

  // Z.ai 高峰：北京时间工作日 14:00–18:00 = UTC 06:00–10:00
  const zaiInPeak = isUtcWeekday && utcMinutes >= 360 && utcMinutes < 600;
  const zaiInHalfPriceOffPeak = !zaiInPeak;

  let statusZh = "当前为 OpenCode Go 1× 平价时段 + Z.ai 0.5× 半价时段";
  let statusEn = "Currently OpenCode Go 1× off-peak + Z.ai 0.5× half-price";
  if (opencodeIn2xPeak && zaiInHalfPriceOffPeak) {
    statusZh = "🔥 当前处于早高峰：OpenCode Go 2× 双倍扣费，而 OpenDesign 1× 平价、Z.ai 0.5× 半价（黄金错峰窗口！）";
    statusEn = "🔥 Morning peak: OpenCode Go is 2×, while OpenDesign is 1× flat and Z.ai is 0.5× half-price!";
  } else if (opencodeIn2xPeak) {
    statusZh = "⚠️ 当前处于午后双高峰：OpenCode Go 2× 双倍扣费，OpenDesign 仍保持 1× 全天平价";
    statusEn = "⚠️ Afternoon peak: OpenCode Go is 2×, while OpenDesign stays 1× flat";
  }
  return { opencodeIn2xPeak, zaiInHalfPriceOffPeak, statusZh, statusEn };
}

/**
 * 在不打断已有粘性会话缓存的前提下，于 OpenCode Go 2× 高峰时段把可用平价/半价路线前移。
 */
export function applyPeakDodgeOrder(
  order: CodingAutoStep[],
  availableRoutes: ReadonlySet<CodingAutoStep>,
  opt: ResolvedTokenOptimizer,
  hasStickySession: boolean,
  now = Date.now(),
): { order: CodingAutoStep[]; dodged: boolean } {
  if (!opt.peakDodge || hasStickySession) return { order, dodged: false };
  const arb = evaluatePeakArbitrage(now);
  if (!arb.opencodeIn2xPeak) return { order, dodged: false };
  const ocIdx = order.indexOf("opencode");
  if (ocIdx < 0) return { order, dodged: false };

  const promoted: CodingAutoStep[] = [];
  for (let i = ocIdx + 1; i < order.length; i++) {
    const step = order[i]!;
    if (!availableRoutes.has(step)) continue;
    if (step === "opendesign" || (step === "zai" && arb.zaiInHalfPriceOffPeak)) {
      promoted.push(step);
    }
  }
  if (promoted.length === 0) return { order, dodged: false };
  const promotedSet = new Set(promoted);
  const head = order.slice(0, ocIdx);
  const tail = order.slice(ocIdx).filter((s) => !promotedSet.has(s));
  return { order: [...head, ...promoted, ...tail], dodged: true };
}

function approxTokensFast(s: string): number {
  if (!s) return 0;
  let ascii = 0;
  let nonAscii = 0;
  const len = s.length;
  const step = len > 16_384 ? Math.ceil(len / 8_192) : 1;
  for (let i = 0; i < len; i += step) {
    if (s.charCodeAt(i) < 128) ascii += step;
    else nonAscii += step;
  }
  if (ascii + nonAscii > len) {
    const k = len / (ascii + nonAscii);
    ascii *= k;
    nonAscii *= k;
  }
  return Math.ceil(ascii / 3.8 + nonAscii * 0.65);
}

function compactTailString(raw: string, maxTokens: number): { compacted: string; savedTokens: number } | null {
  const estTok = approxTokensFast(raw);
  if (estTok <= maxTokens) return null;
  const ratio = maxTokens / estTok;
  const budgetChars = Math.max(1_600, Math.floor(raw.length * ratio * 0.88));
  if (budgetChars >= raw.length - 400) return null;
  const headChars = Math.floor(budgetChars * 0.58);
  const tailChars = Math.floor(budgetChars * 0.36);
  const omittedChars = Math.max(0, raw.length - headChars - tailChars);
  const marker = `\n\n... [OpenSelect Tail-Guard: truncated ${omittedChars.toLocaleString()} middle chars (~${Math.max(1, estTok - maxTokens).toLocaleString()} tokens) from oversized latest tool output; all prior turns 1..N-1 untouched for 100% Prompt Cache hit] ...\n\n`;
  const compacted = raw.slice(0, headChars) + marker + raw.slice(raw.length - tailChars);
  const afterTok = approxTokensFast(compacted);
  const saved = Math.max(0, estTok - afterTok);
  if (saved < 200) return null;
  return { compacted, savedTokens: saved };
}

/**
 * 缓存零损的尾部超大工具输出折叠器：
 * 只检查并压缩**最后一条消息**（本轮刚追加的新 tool_result / tool 输出），
 * 绝对不改动 system、tools 以及 messages[0 .. length-2] 的哪怕一个字节，100% 保住上游前缀缓存命中！
 */
export function applyCacheSafeTailGuard(
  bodyBuf: ArrayBuffer | null,
  pathname: string,
  maxTokens: number,
): { bodyBuf: ArrayBuffer | null; savedTokens: number; triggered: boolean } {
  if (!bodyBuf || bodyBuf.byteLength < Math.max(8_000, maxTokens * 2.2)) {
    return { bodyBuf, savedTokens: 0, triggered: false };
  }
  const clean = pathname.replace(/^\/v1(?:beta)?(?=\/)/, "");
  if (clean !== "/messages" && clean !== "/chat/completions" && clean !== "/responses") {
    return { bodyBuf, savedTokens: 0, triggered: false };
  }

  let root: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bodyBuf));
    const obj = asObj(parsed);
    if (!obj) return { bodyBuf, savedTokens: 0, triggered: false };
    root = obj;
  } catch {
    return { bodyBuf, savedTokens: 0, triggered: false };
  }

  let savedTotal = 0;

  if (clean === "/responses" && Array.isArray(root.input) && root.input.length > 0) {
    const last = asObj(root.input[root.input.length - 1]);
    if (last && last.type === "function_call_output" && typeof last.output === "string") {
      const res = compactTailString(last.output, maxTokens);
      if (res) {
        last.output = res.compacted;
        savedTotal += res.savedTokens;
      }
    }
  } else if (Array.isArray(root.messages) && root.messages.length > 0) {
    const last = asObj(root.messages[root.messages.length - 1]);
    if (last) {
      if ((last.role === "tool" || last.role === "function") && typeof last.content === "string") {
        const res = compactTailString(last.content, maxTokens);
        if (res) {
          last.content = res.compacted;
          savedTotal += res.savedTokens;
        }
      } else if (last.role === "user" && Array.isArray(last.content)) {
        for (const blk of last.content) {
          const b = asObj(blk);
          if (!b || b.type !== "tool_result") continue;
          if (typeof b.content === "string") {
            const res = compactTailString(b.content, maxTokens);
            if (res) {
              b.content = res.compacted;
              savedTotal += res.savedTokens;
            }
          } else if (Array.isArray(b.content)) {
            for (const sub of b.content) {
              const sb = asObj(sub);
              if (sb && sb.type === "text" && typeof sb.text === "string") {
                const res = compactTailString(sb.text, maxTokens);
                if (res) {
                  sb.text = res.compacted;
                  savedTotal += res.savedTokens;
                }
              }
            }
          }
        }
      }
    }
  }

  if (savedTotal <= 0) return { bodyBuf, savedTokens: 0, triggered: false };
  const encoded = new TextEncoder().encode(JSON.stringify(root)).buffer as ArrayBuffer;
  return { bodyBuf: encoded, savedTokens: savedTotal, triggered: true };
}

/**
 * 自适应推理强度：客户端未显式要求高强度思考，且最后一轮仅为小型工具结果回传或极短确认时，
 * 将默认硬编码的 max 降为 medium，减少 60–100s 长思考空转与隐藏推理输出 Token。
 */
export function resolveAdaptiveEffort(
  baseEffort: Effort,
  body: unknown,
  hasExplicitEffortHeader: boolean,
  opt: ResolvedTokenOptimizer,
): Effort {
  if (!opt.adaptiveEffort || hasExplicitEffortHeader || baseEffort !== "max") return baseEffort;
  const root = asObj(body);
  if (!root) return baseEffort;
  const thinking = asObj(root.thinking);
  if (thinking?.type === "enabled" || typeof thinking?.budget_tokens === "number") return baseEffort;
  if (root.reasoning_effort != null || asObj(root.output_config)?.effort != null) return baseEffort;

  const msgs = Array.isArray(root.messages) ? root.messages : [];
  if (msgs.length === 0) return baseEffort;
  const last = asObj(msgs[msgs.length - 1]);
  if (!last) return baseEffort;

  if (last.role === "tool") {
    const c = typeof last.content === "string" ? last.content : "";
    if (c.length > 0 && c.length < 4_500) return "medium";
  } else if (last.role === "user") {
    if (typeof last.content === "string" && last.content.trim().length < 140) {
      return "medium";
    }
    if (Array.isArray(last.content) && last.content.length > 0) {
      const allToolRes = last.content.every((x) => asObj(x)?.type === "tool_result");
      if (allToolRes) {
        const size = JSON.stringify(last.content).length;
        if (size < 6_000) return "medium";
      }
    }
  }
  return baseEffort;
}
