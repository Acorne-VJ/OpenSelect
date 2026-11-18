/**
 * Google AI Studio / Gemini Developer API 官方直连（generativelanguage.googleapis.com）。
 *
 * 设计要点：
 * 1. 仅使用官方公开 API（x-goog-api-key / Bearer），绝不触碰个人 Google OAuth 内部私有端点（零封号风险）。
 * 2. 支持 Google One AI Ultra 附赠月度云赠金的「月度预算软护栏」：按当月实测 Token 消耗实时折算，
 *    达到 switchAt 阈值自动标记接近阈值并切走，防止超支扣信用卡。
 * 3. 原生支持三协议：
 *    - /v1beta/models/*:generateContent & :streamGenerateContent 原生零损透传（100% 保留 thoughtSignature）
 *    - /v1/chat/completions → 官方 /v1beta/openai/chat/completions
 *    - /v1/messages ⇄ Gemini v1beta 双向互转（内置 tool_use_id → thoughtSignature 会话缓存 + Schema 清洗）
 */
import { randomUUID } from "node:crypto";
import { getDb } from "./db";
import type { TokenUsage } from "./tokens";
import type { Account, AccountUsage, ModelInfo, UsageWindow } from "./types";

type Rec = Record<string, unknown>;

export const GOOGLE_DEFAULT_BASE = "https://generativelanguage.googleapis.com";

/** 归一化 Google 官方根地址（剥离末尾 /v1beta/openai、/v1beta、/v1）。 */
export function googleRoot(base?: string): string {
  const raw = (base?.trim() || GOOGLE_DEFAULT_BASE).replace(/\/+$/, "");
  return raw
    .replace(/\/v1beta\/openai$/i, "")
    .replace(/\/v1beta$/i, "")
    .replace(/\/v1$/i, "");
}

/** 剥离客户端 URL 查询串中的 key / $key，保留 alt=sse 等其余参数。 */
export function stripGoogleClientKeyQuery(url: URL): string {
  const query = new URL(url.href).search;
  if (!query) return "";
  const kept = query
    .slice(1)
    .split("&")
    .filter((part) => {
      const equals = part.indexOf("=");
      const name = equals < 0 ? part : part.slice(0, equals);
      try {
        const decoded = decodeURIComponent(name.replace(/\+/g, " "));
        return decoded !== "key" && decoded !== "$key";
      } catch {
        return true;
      }
    });
  return kept.length ? `?${kept.join("&")}` : "";
}

/** 将 tapUsageStream 解析出的 Gemini usageMetadata 补全为可精确计费的 input/output（含思考 token）。 */
export function normalizeGoogleTokenUsage(u: TokenUsage): TokenUsage {
  if (!u.geminiUsage) return u;
  const prompt = u.geminiUsage.promptTokenCount ?? 0;
  const cached = u.geminiUsage.cachedContentTokenCount ?? 0;
  const candidates = u.geminiUsage.candidatesTokenCount ?? 0;
  const thoughts = u.geminiUsage.thoughtsTokenCount ?? 0;
  const input = Math.max(0, prompt - cached);
  const output = candidates + thoughts;
  return {
    ...u,
    input,
    output,
    cacheRead: cached,
    total: u.geminiUsage.totalTokenCount ?? prompt + output,
    inputKnown: u.geminiUsage.promptTokenCount != null,
    outputKnown: u.geminiUsage.candidatesTokenCount != null || u.geminiUsage.thoughtsTokenCount != null,
  };
}

/** Gemini 4 与常用官方模型基准单价（USD / 1M tokens；用于统计与月度赠金护栏折算）。 */
export const GOOGLE_BASELINE_MODELS: Record<
  string,
  { name: string; cost: { input: number; output: number; cacheRead: number } }
> = {
  "gemini-4-carbon": {
    name: "Gemini 4 Carbon（Google 官方旗舰推理）",
    cost: { input: 2.0, output: 10.0, cacheRead: 0.1 },
  },
  "gemini-4-argon": {
    name: "Gemini 4 Argon（Google 官方均衡主力）",
    cost: { input: 2.0, output: 10.0, cacheRead: 0.1 },
  },
  "gemini-4-hydrogen": {
    name: "Gemini 4 Hydrogen（Google 官方极速高吞吐）",
    cost: { input: 1.5, output: 7.5, cacheRead: 0.075 },
  },
};

export function googleCostFor(modelId: string): { input: number; output: number; cacheRead?: number } {
  const slug = modelId
    .replace(/^google\//, "")
    .replace(/^models\//, "")
    .toLowerCase();
  if (slug.startsWith("gemini-4-carbon")) return { input: 2.0, output: 10.0, cacheRead: 0.1 };
  if (slug.startsWith("gemini-4-argon")) return { input: 2.0, output: 10.0, cacheRead: 0.1 };
  if (slug.startsWith("gemini-4-hydrogen")) return { input: 1.5, output: 7.5, cacheRead: 0.075 };
  if (slug.startsWith("gemini-2.5-pro") || slug.startsWith("gemini-3-pro")) {
    return { input: 1.25, output: 10.0, cacheRead: 0.125 };
  }
  if (slug.startsWith("gemini-2.5-flash") || slug.startsWith("gemini-3-flash")) {
    return { input: 0.3, output: 2.5, cacheRead: 0.03 };
  }
  return { input: 2.0, output: 10.0, cacheRead: 0.1 };
}

/** 根据账号显式 monthlyBudgetUsd 或套餐档位推导当月赠金预算上限（USD；null=不设上限）。 */
export function googlePlanBudgetUsd(account: Pick<Account, "monthlyBudgetUsd" | "plan">): number | null {
  if (
    typeof account.monthlyBudgetUsd === "number" &&
    Number.isFinite(account.monthlyBudgetUsd) &&
    account.monthlyBudgetUsd > 0
  ) {
    return account.monthlyBudgetUsd;
  }
  switch (account.plan) {
    case "google-ultra-40":
      return 40;
    case "google-ultra-80":
      return 80;
    case "google-ultra-100":
      return 100;
    case "google-pro-10":
      return 10;
    case "google-payg":
      return null;
    default:
      return null;
  }
}

function zeroWin(): UsageWindow {
  return { status: "active", percent: 0, resetsAt: null };
}

/** 从本地 requests 台账汇总该 Google 账号在当前自然月的实测 Token 费用，生成预算护栏快照。 */
export function computeGoogleMonthlyUsage(account: Account, now = Date.now()): AccountUsage {
  const cur = new Date(now);
  const monthStart = new Date(cur.getFullYear(), cur.getMonth(), 1).getTime();
  const nextMonthIso = new Date(cur.getFullYear(), cur.getMonth() + 1, 1).toISOString();

  let spentUsd = 0;
  try {
    const rows = getDb()
      .query(
        `SELECT COALESCE(served_model, model) AS m,
                SUM(COALESCE(input_tokens, 0)) AS inp,
                SUM(COALESCE(cache_read_tokens, 0)) AS cr,
                SUM(COALESCE(output_tokens, 0)) AS outp
         FROM requests
         WHERE account_id = ?1 AND ts >= ?2 AND status >= 200 AND status < 300
         GROUP BY COALESCE(served_model, model)`,
      )
      .all(account.id, monthStart) as Array<{ m: string | null; inp: number; cr: number; outp: number }>;

    for (const r of rows) {
      const rate = googleCostFor(r.m ?? "gemini-4-carbon");
      spentUsd +=
        (Math.max(0, Number(r.inp || 0)) / 1_000_000) * rate.input +
        (Math.max(0, Number(r.cr || 0)) / 1_000_000) * (rate.cacheRead ?? rate.input * 0.1) +
        (Math.max(0, Number(r.outp || 0)) / 1_000_000) * rate.output;
    }
  } catch {
    /* db unavailable in pure synthetic contexts */
  }

  const budgetUsd = googlePlanBudgetUsd(account);
  if (budgetUsd !== null && budgetUsd > 0) {
    const pct = Math.max(0, Math.min(1.5, spentUsd / budgetUsd));
    const remaining = Math.max(0, Math.round((budgetUsd - spentUsd) * 100) / 100);
    return {
      accountId: account.id,
      ts: now,
      rolling: zeroWin(),
      weekly: zeroWin(),
      monthly: {
        status: pct >= 1 ? "rate-limited" : "active",
        percent: pct,
        resetsAt: nextMonthIso,
      },
      balance: {
        currency: "USD",
        total: remaining,
        available: spentUsd < budgetUsd,
      },
    };
  }

  return {
    accountId: account.id,
    ts: now,
    rolling: zeroWin(),
    weekly: zeroWin(),
    monthly: zeroWin(),
  };
}

/** 调用官方 GET /v1beta/models 发现可用生成模型（剥离 models/ 前缀，过滤嵌入/图像专用端点）。 */
export async function fetchGoogleModelList(
  base?: string,
  key?: string,
  timeoutMs = 8000,
): Promise<
  { ok: true; models: Array<{ slug: string; displayName: string }> } | { ok: false; status: number; error: string }
> {
  const trimmedKey = key?.trim() ?? "";
  if (!trimmedKey) return { ok: false, status: 401, error: "Google 官方 API 需要填写 API Key" };
  const root = googleRoot(base);
  try {
    const res = await fetch(`${root}/v1beta/models?pageSize=200`, {
      headers: { "x-goog-api-key": trimmedKey, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const isInvalidKey =
        res.status === 401 || (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(text));
      return {
        ok: false,
        status: isInvalidKey ? 401 : res.status,
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ""}`,
      };
    }
    const j = (await res.json()) as {
      models?: Array<{
        name?: unknown;
        displayName?: unknown;
        supportedGenerationMethods?: unknown;
      }>;
    };
    const seen = new Set<string>();
    const out: Array<{ slug: string; displayName: string }> = [];
    for (const item of j.models ?? []) {
      const rawName = typeof item.name === "string" ? item.name.trim() : "";
      if (!rawName) continue;
      const slug = rawName.replace(/^models\//, "");
      if (!slug || seen.has(slug)) continue;
      const methods = Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods : null;
      if (methods && !methods.includes("generateContent")) continue;
      if (/embed|aqa|imagen|veo|tts/i.test(slug)) continue;
      seen.add(slug);
      out.push({
        slug,
        displayName: typeof item.displayName === "string" && item.displayName.trim() ? item.displayName.trim() : slug,
      });
    }
    return { ok: true, models: out };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
}

export async function fetchGoogleCatalogModels(base?: string, key?: string): Promise<ModelInfo[]> {
  const r = await fetchGoogleModelList(base, key, 4000);
  if (!r.ok) return [];
  return r.models.map((m) => ({
    id: `google/${m.slug}`,
    name: `${m.displayName} (Google 官方)`,
    family: "google" as const,
    free: false,
    cost: googleCostFor(m.slug),
    provider: "google" as const,
    upstreamModel: m.slug,
    inputModalities: ["text", "image"],
  }));
}

export async function fetchGoogleAccountModels(
  account: Account,
): Promise<{ ok: true; ids: string[] } | { ok: false; status: number; error: string }> {
  const r = await fetchGoogleModelList(account.baseUrl, account.key);
  if (!r.ok) return r;
  if (!r.models.length) return { ok: false, status: 0, error: "Google 官方未返回可用生成模型" };
  return { ok: true, ids: r.models.map((m) => `google/${m.slug}`) };
}

export async function fetchGoogleAccountUsage(
  account: Account,
): Promise<{ ok: true; usage: AccountUsage } | { ok: false; status: number; error: string }> {
  const r = await fetchGoogleModelList(account.baseUrl, account.key);
  if (!r.ok) return r;
  return { ok: true, usage: computeGoogleMonthlyUsage(account) };
}

// ============================================================================
// Anthropic Messages ⇄ Gemini v1beta generateContent 协议互转与 thoughtSignature 缓存
// ============================================================================

const MAX_SIG_CACHE = 2048;
const thoughtSigCache = new Map<string, string>();
const toolNameCache = new Map<string, string>();

export function rememberGeminiThoughtSignature(sessionId: string, toolUseId: string, signature: string): void {
  if (!sessionId || !toolUseId || !signature) return;
  const k = `${sessionId}::${toolUseId}`;
  thoughtSigCache.delete(k);
  thoughtSigCache.set(k, signature);
  if (thoughtSigCache.size > MAX_SIG_CACHE) {
    const oldest = thoughtSigCache.keys().next().value;
    if (oldest !== undefined) thoughtSigCache.delete(oldest);
  }
}

export function lookupGeminiThoughtSignature(sessionId: string, toolUseId: string): string | undefined {
  if (!sessionId || !toolUseId) return undefined;
  return thoughtSigCache.get(`${sessionId}::${toolUseId}`);
}

function rememberToolName(sessionId: string, toolUseId: string, name: string): void {
  if (!sessionId || !toolUseId || !name) return;
  const k = `${sessionId}::${toolUseId}`;
  toolNameCache.delete(k);
  toolNameCache.set(k, name);
  if (toolNameCache.size > MAX_SIG_CACHE) {
    const oldest = toolNameCache.keys().next().value;
    if (oldest !== undefined) toolNameCache.delete(oldest);
  }
}

export class UnsupportedGeminiContentError extends Error {
  readonly code = "openselect_unsupported_content_block";
  constructor(message = "Unsupported content block or image source for Gemini translation.") {
    super(message);
    this.name = "UnsupportedGeminiContentError";
  }
  toAnthropicError(): Rec {
    return { type: "error", error: { type: "invalid_request_error", code: this.code, message: this.message } };
  }
}

/** 递归清洗 Claude/JSON Schema 中不被 Gemini v1beta FunctionDeclaration 接受的关键字。 */
export function sanitizeGeminiSchema(schema: unknown): Rec {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return { type: "OBJECT" };
  const src = schema as Rec;
  const out: Rec = {};
  if (Array.isArray(src.type)) {
    const nonNull = src.type.filter((t) => t !== "null" && typeof t === "string");
    if (nonNull[0]) out.type = String(nonNull[0]).toUpperCase();
    if (src.type.includes("null")) out.nullable = true;
  } else if (typeof src.type === "string") {
    out.type = src.type.toUpperCase();
  }
  if (typeof src.description === "string") out.description = src.description;
  if (Array.isArray(src.enum)) out.enum = src.enum.map(String);
  if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
    const props: Rec = {};
    for (const [k, v] of Object.entries(src.properties as Rec)) {
      props[k] = sanitizeGeminiSchema(v);
    }
    out.properties = props;
    if (!out.type) out.type = "OBJECT";
  }
  if (Array.isArray(src.required) && src.required.length > 0 && out.properties && typeof out.properties === "object") {
    const allowed = new Set(Object.keys(out.properties as Rec));
    const req = src.required.filter((r): r is string => typeof r === "string" && allowed.has(r));
    if (req.length) out.required = req;
  }
  if (src.items && typeof src.items === "object") {
    out.items = sanitizeGeminiSchema(src.items);
    if (!out.type) out.type = "ARRAY";
  }
  if (Array.isArray(src.anyOf)) {
    const nonNull = src.anyOf.filter((x) => !(x && typeof x === "object" && (x as Rec).type === "null"));
    if (nonNull.length === 1) {
      const merged = sanitizeGeminiSchema(nonNull[0]);
      if (nonNull.length < src.anyOf.length) merged.nullable = true;
      return merged;
    }
  }
  if (!out.type) out.type = "STRING";
  return out;
}

function extractTextBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Rec[])
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n\n");
}

function assertGeminiContentSupported(input: Rec): void {
  if (input.system != null && typeof input.system !== "string") {
    if (
      !Array.isArray(input.system) ||
      !input.system.every((b) => b && typeof b === "object" && (b as Rec).type === "text")
    ) {
      throw new UnsupportedGeminiContentError();
    }
  }
  if (input.messages == null) return;
  if (!Array.isArray(input.messages)) throw new UnsupportedGeminiContentError();
  for (const msg of input.messages) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new UnsupportedGeminiContentError();
    const { role, content } = msg as Rec;
    if (role !== "user" && role !== "assistant" && role !== "system") throw new UnsupportedGeminiContentError();
    if (content == null || typeof content === "string") continue;
    if (!Array.isArray(content)) throw new UnsupportedGeminiContentError();
    for (const item of content) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new UnsupportedGeminiContentError();
      const b = item as Rec;
      if (b.type === "text" && typeof b.text === "string") continue;
      if (role === "user" && b.type === "image") {
        const src = b.source as Rec | undefined;
        if (src?.type === "base64" && typeof src.data === "string") continue;
        throw new UnsupportedGeminiContentError("Gemini Messages translation requires base64 image source.");
      }
      if (role === "assistant" && b.type === "thinking" && typeof b.thinking === "string") continue;
      if (role === "assistant" && b.type === "tool_use" && typeof b.name === "string") continue;
      if (role === "user" && b.type === "tool_result" && typeof b.tool_use_id === "string") {
        if (Array.isArray(b.content)) {
          for (const sub of b.content) {
            if (!sub || typeof sub !== "object") throw new UnsupportedGeminiContentError();
            const sb = sub as Rec;
            if (sb.type === "text" && typeof sb.text === "string") continue;
            if (sb.type === "image" && (sb.source as Rec | undefined)?.type === "base64") continue;
            throw new UnsupportedGeminiContentError();
          }
        }
        continue;
      }
      throw new UnsupportedGeminiContentError();
    }
  }
}

export function canTranslateAnthropicToGemini(input: Rec): boolean {
  try {
    assertGeminiContentSupported(input);
    return true;
  } catch (e) {
    if (e instanceof UnsupportedGeminiContentError) return false;
    throw e;
  }
}

export function anthropicToGeminiRequest(input: Rec, sessionId: string): { body: Rec; stream: boolean } {
  assertGeminiContentSupported(input);
  const sysParts: string[] = [];
  const topSys = extractTextBlocks(input.system);
  if (topSys.trim()) sysParts.push(topSys);

  // Build tool_use_id -> functionName lookup from this conversation + session cache
  const idToName = new Map<string, string>();
  for (const m of Array.isArray(input.messages) ? (input.messages as Rec[]) : []) {
    if (m?.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content as Rec[]) {
        if (b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
          idToName.set(b.id, b.name);
        }
      }
    }
  }

  const contents: Rec[] = [];
  for (const m of Array.isArray(input.messages) ? (input.messages as Rec[]) : []) {
    if (m.role === "system") {
      const st = extractTextBlocks(m.content);
      if (st.trim()) sysParts.push(st);
      continue;
    }
    const geminiRole = m.role === "assistant" ? "model" : "user";
    const blocks: Rec[] =
      typeof m.content === "string"
        ? [{ type: "text", text: m.content }]
        : Array.isArray(m.content)
          ? (m.content as Rec[])
          : [];
    const parts: Rec[] = [];
    for (const b of blocks) {
      if (b.type === "text" && typeof b.text === "string") {
        if (b.text.length > 0) parts.push({ text: b.text });
      } else if (b.type === "thinking" && geminiRole === "model" && typeof b.thinking === "string") {
        if (b.thinking.length > 0) {
          parts.push({
            text: b.thinking,
            thought: true,
            ...(typeof b.signature === "string" && b.signature ? { thoughtSignature: b.signature } : {}),
          });
        }
      } else if (b.type === "image" && geminiRole === "user") {
        const src = b.source as Rec;
        parts.push({
          inlineData: {
            mimeType: typeof src.media_type === "string" ? src.media_type : "image/png",
            data: String(src.data),
          },
        });
      } else if (b.type === "tool_use" && geminiRole === "model") {
        const callId = String(b.id ?? "");
        const fnName = String(b.name ?? "");
        const sig = (typeof b.signature === "string" && b.signature) || lookupGeminiThoughtSignature(sessionId, callId);
        parts.push({
          functionCall: {
            name: fnName,
            args: b.input && typeof b.input === "object" && !Array.isArray(b.input) ? b.input : {},
          },
          ...(sig ? { thoughtSignature: sig } : {}),
        });
      } else if (b.type === "tool_result" && geminiRole === "user") {
        const callId = String(b.tool_use_id ?? "");
        const fnName = idToName.get(callId) ?? toolNameCache.get(`${sessionId}::${callId}`) ?? "tool";
        const c = b.content;
        const resultText =
          typeof c === "string" ? c : Array.isArray(c) ? extractTextBlocks(c) : c == null ? "" : JSON.stringify(c);
        parts.push({
          functionResponse: {
            name: fnName,
            response: b.is_error ? { error: resultText } : { result: resultText },
          },
        });
        if (Array.isArray(c)) {
          for (const sub of c as Rec[]) {
            if (sub?.type === "image") {
              const src = sub.source as Rec;
              parts.push({
                inlineData: {
                  mimeType: typeof src.media_type === "string" ? src.media_type : "image/png",
                  data: String(src.data ?? ""),
                },
              });
            }
          }
        }
      }
    }
    if (parts.length > 0) {
      const prev = contents[contents.length - 1];
      if (prev && prev.role === geminiRole && Array.isArray(prev.parts)) {
        (prev.parts as Rec[]).push(...parts);
      } else {
        contents.push({ role: geminiRole, parts });
      }
    }
  }

  const body: Rec = { contents };
  if (sysParts.length > 0) {
    body.systemInstruction = { parts: [{ text: sysParts.join("\n\n") }] };
  }
  if (Array.isArray(input.tools) && input.tools.length > 0) {
    const decls = (input.tools as Rec[])
      .filter((t) => t && typeof t.name === "string" && t.input_schema)
      .map((t) => ({
        name: String(t.name),
        description: typeof t.description === "string" ? t.description : "",
        parameters: sanitizeGeminiSchema(t.input_schema),
      }));
    if (decls.length > 0) body.tools = [{ functionDeclarations: decls }];
  }
  const tc = input.tool_choice as Rec | undefined;
  if (tc?.type === "auto") body.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
  else if (tc?.type === "any") body.toolConfig = { functionCallingConfig: { mode: "ANY" } };
  else if (tc?.type === "none") body.toolConfig = { functionCallingConfig: { mode: "NONE" } };
  else if (tc?.type === "tool" && typeof tc.name === "string") {
    body.toolConfig = { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [tc.name] } };
  }

  const genCfg: Rec = {};
  if (typeof input.max_tokens === "number" && input.max_tokens > 0) genCfg.maxOutputTokens = input.max_tokens;
  if (typeof input.temperature === "number") genCfg.temperature = input.temperature;
  if (typeof input.top_p === "number") genCfg.topP = input.top_p;
  if (Array.isArray(input.stop_sequences) && input.stop_sequences.length > 0)
    genCfg.stopSequences = input.stop_sequences;

  const thinking = input.thinking as { type?: string; budget_tokens?: number } | undefined;
  if (thinking?.type === "disabled") {
    genCfg.thinkingConfig = { thinkingBudget: 0 };
  } else if (thinking?.type === "enabled" || thinking?.type === "adaptive") {
    genCfg.thinkingConfig = {
      includeThoughts: true,
      ...(typeof thinking.budget_tokens === "number" && thinking.budget_tokens > 0
        ? { thinkingBudget: thinking.budget_tokens }
        : {}),
    };
  }
  if (Object.keys(genCfg).length > 0) body.generationConfig = genCfg;

  return { body, stream: input.stream === true };
}

export function extractGeminiTokenUsage(usageMeta: Rec | undefined): TokenUsage | null {
  if (!usageMeta) return null;
  const prompt = Number(usageMeta.promptTokenCount ?? 0);
  const cached = Number(usageMeta.cachedContentTokenCount ?? 0);
  const candidates = Number(usageMeta.candidatesTokenCount ?? 0);
  const thoughts = Number(usageMeta.thoughtsTokenCount ?? 0);
  const uncachedInput = Math.max(0, prompt - cached);
  const output = candidates + thoughts;
  const total = Number(usageMeta.totalTokenCount ?? prompt + output);
  return {
    input: uncachedInput,
    output,
    cacheRead: cached,
    cacheReadKnown: usageMeta.cachedContentTokenCount !== undefined,
    cacheWrite: 0,
    total,
    inputKnown: usageMeta.promptTokenCount !== undefined,
    outputKnown: usageMeta.candidatesTokenCount !== undefined,
  };
}

function mapStopReason(finishReason: unknown, hasTool: boolean): string {
  if (hasTool) return "tool_use";
  const r = String(finishReason ?? "");
  if (r === "MAX_TOKENS") return "max_tokens";
  return "end_turn";
}

export function geminiResponseToAnthropicMessage(
  resp: Rec,
  model: string,
  sessionId: string,
): { message: Rec; usage: TokenUsage | null } {
  const candidates = Array.isArray(resp.candidates) ? (resp.candidates as Rec[]) : [];
  const cand = candidates[0] ?? {};
  const contentObj = (cand.content ?? {}) as Rec;
  const parts = Array.isArray(contentObj.parts) ? (contentObj.parts as Rec[]) : [];
  const content: Rec[] = [];
  let hasTool = false;
  let lastThoughtSig = "";

  for (const p of parts) {
    if (typeof p.thoughtSignature === "string" && p.thoughtSignature) {
      lastThoughtSig = p.thoughtSignature;
    }
    if (p.thought === true && typeof p.text === "string") {
      content.push({
        type: "thinking",
        thinking: p.text,
        signature: typeof p.thoughtSignature === "string" ? p.thoughtSignature : "",
      });
    } else if (typeof p.text === "string" && p.text.length > 0) {
      content.push({ type: "text", text: p.text });
    } else if (p.functionCall && typeof p.functionCall === "object") {
      hasTool = true;
      const fc = p.functionCall as Rec;
      const callId = `toolu_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const fnName = String(fc.name ?? "");
      const sig = (typeof p.thoughtSignature === "string" && p.thoughtSignature) || lastThoughtSig;
      if (sig) rememberGeminiThoughtSignature(sessionId, callId, sig);
      rememberToolName(sessionId, callId, fnName);
      content.push({
        type: "tool_use",
        id: callId,
        name: fnName,
        input: fc.args && typeof fc.args === "object" ? fc.args : {},
      });
    }
  }

  const u = extractGeminiTokenUsage(resp.usageMetadata as Rec | undefined);
  return {
    message: {
      id: `msg_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: mapStopReason(cand.finishReason, hasTool),
      stop_sequence: null,
      usage: {
        input_tokens: u?.input ?? 0,
        cache_read_input_tokens: u?.cacheRead ?? 0,
        output_tokens: u?.output ?? 0,
      },
    },
    usage: u,
  };
}

/** 流式：Gemini SSE (?alt=sse) → Anthropic Messages SSE，保留并缓存 thoughtSignature。 */
export function geminiSseToAnthropicStream(
  source: ReadableStream<Uint8Array>,
  model: string,
  sessionId: string,
  onUsage?: (u: TokenUsage) => void,
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const reader = source.getReader();
  let buf = "";
  let dataLines: string[] = [];
  let started = false;
  let finished = false;
  let blockIndex = 0;
  let openKind: "thinking" | "text" | null = null;
  let hasTool = false;
  let lastFinishReason: unknown = null;
  let lastUsage: TokenUsage | null = null;
  let lastThoughtSig = "";

  const emit = (type: string, payload: Rec) => enc.encode(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);

  const ensureStart = (chunks: Uint8Array[]) => {
    if (started) return;
    started = true;
    chunks.push(
      emit("message_start", {
        type: "message_start",
        message: {
          id: `msg_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      }),
    );
  };

  const closeOpenBlock = (chunks: Uint8Array[]) => {
    if (openKind === null) return;
    chunks.push(emit("content_block_stop", { type: "content_block_stop", index: blockIndex }));
    blockIndex++;
    openKind = null;
  };

  const handleEvent = (ev: Rec, chunks: Uint8Array[]) => {
    if (ev.error && typeof ev.error === "object") {
      ensureStart(chunks);
      closeOpenBlock(chunks);
      chunks.push(
        emit("error", {
          type: "error",
          error: { type: "api_error", message: String((ev.error as Rec).message ?? "Gemini stream error") },
        }),
      );
      finished = true;
      return;
    }
    const u = extractGeminiTokenUsage(ev.usageMetadata as Rec | undefined);
    if (u) lastUsage = u;

    const candidates = Array.isArray(ev.candidates) ? (ev.candidates as Rec[]) : [];
    const cand = candidates[0];
    if (!cand) return;
    if (cand.finishReason) lastFinishReason = cand.finishReason;
    const parts = Array.isArray((cand.content as Rec | undefined)?.parts)
      ? ((cand.content as Rec).parts as unknown[] as Rec[])
      : [];

    for (const p of parts) {
      ensureStart(chunks);
      if (typeof p.thoughtSignature === "string" && p.thoughtSignature) {
        lastThoughtSig = p.thoughtSignature;
      }
      if (p.thought === true && typeof p.text === "string") {
        if (openKind !== "thinking") {
          closeOpenBlock(chunks);
          openKind = "thinking";
          chunks.push(
            emit("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "thinking", thinking: "", signature: "" },
            }),
          );
        }
        if (p.text) {
          chunks.push(
            emit("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "thinking_delta", thinking: p.text },
            }),
          );
        }
        if (typeof p.thoughtSignature === "string" && p.thoughtSignature) {
          chunks.push(
            emit("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "signature_delta", signature: p.thoughtSignature },
            }),
          );
        }
      } else if (typeof p.text === "string") {
        if (openKind !== "text") {
          closeOpenBlock(chunks);
          openKind = "text";
          chunks.push(
            emit("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "text", text: "" },
            }),
          );
        }
        if (p.text) {
          chunks.push(
            emit("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "text_delta", text: p.text },
            }),
          );
        }
      } else if (p.functionCall && typeof p.functionCall === "object") {
        closeOpenBlock(chunks);
        hasTool = true;
        const fc = p.functionCall as Rec;
        const callId = `toolu_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
        const fnName = String(fc.name ?? "");
        const sig = (typeof p.thoughtSignature === "string" && p.thoughtSignature) || lastThoughtSig;
        if (sig) rememberGeminiThoughtSignature(sessionId, callId, sig);
        rememberToolName(sessionId, callId, fnName);
        chunks.push(
          emit("content_block_start", {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "tool_use", id: callId, name: fnName, input: {} },
          }),
        );
        const argsJson = JSON.stringify(fc.args && typeof fc.args === "object" ? fc.args : {});
        chunks.push(
          emit("content_block_delta", {
            type: "content_block_delta",
            index: blockIndex,
            delta: { type: "input_json_delta", partial_json: argsJson },
          }),
        );
        chunks.push(emit("content_block_stop", { type: "content_block_stop", index: blockIndex }));
        blockIndex++;
      }
    }
  };

  const finishStream = (chunks: Uint8Array[]) => {
    if (finished) return;
    finished = true;
    ensureStart(chunks);
    closeOpenBlock(chunks);
    if (lastUsage && onUsage) onUsage(lastUsage);
    chunks.push(
      emit("message_delta", {
        type: "message_delta",
        delta: { stop_reason: mapStopReason(lastFinishReason, hasTool), stop_sequence: null },
        usage: {
          input_tokens: lastUsage?.input ?? 0,
          cache_read_input_tokens: lastUsage?.cacheRead ?? 0,
          output_tokens: lastUsage?.output ?? 0,
        },
      }),
    );
    chunks.push(emit("message_stop", { type: "message_stop" }));
  };

  const processBuffer = (flushEnd: boolean): Uint8Array[] => {
    const chunks: Uint8Array[] = [];
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (!finished) {
        if (!line) {
          const joined = dataLines.join("\n").trim();
          dataLines = [];
          if (joined && joined !== "[DONE]") {
            try {
              handleEvent(JSON.parse(joined) as Rec, chunks);
            } catch {
              ensureStart(chunks);
              closeOpenBlock(chunks);
              chunks.push(
                emit("error", { type: "error", error: { type: "api_error", message: "Unreadable Gemini SSE event" } }),
              );
              finished = true;
            }
          }
        } else if (line === "data" || line.startsWith("data:")) {
          const val = line === "data" ? "" : line.slice(5);
          dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
        }
      }
      nl = buf.indexOf("\n");
    }
    if (flushEnd && !finished) {
      const rest = (dataLines.join("\n") + (buf.trim() ? `\n${buf.trim()}` : "")).trim();
      dataLines = [];
      buf = "";
      if (rest && rest !== "[DONE]") {
        const clean = rest.startsWith("data:") ? rest.slice(5).trim() : rest;
        try {
          handleEvent(JSON.parse(clean) as Rec, chunks);
        } catch {
          /* ignore trailing whitespace */
        }
      }
      finishStream(chunks);
    }
    return chunks;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            buf += dec.decode();
            for (const c of processBuffer(true)) controller.enqueue(c);
            controller.close();
            return;
          }
          buf += dec.decode(value, { stream: true });
          const out = processBuffer(false);
          if (!out.length) continue;
          for (const c of out) controller.enqueue(c);
          return;
        }
      } catch (e) {
        controller.error(e);
      }
    },
    cancel(reason) {
      void reader.cancel(reason).catch(() => {});
    },
  });
}
