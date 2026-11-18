import {
  chatGptHeaders,
  chatGptProxy,
  chatGptResponsesBody,
  completedResponseFromSse,
  ensureChatGptToken,
  usageFromCodexHeaders,
} from "./chatgpt_auth";
import { detectClient } from "./client";
import { logRequest, updateRequestContentTiming, updateRequestDuration, updateRequestTokens } from "./db";
import {
  anthropicToGeminiRequest,
  computeGoogleMonthlyUsage,
  geminiResponseToAnthropicMessage,
  geminiSseToAnthropicStream,
  googleRoot,
  normalizeGoogleTokenUsage,
  stripGoogleClientKeyQuery,
  UnsupportedGeminiContentError,
} from "./google_api";
import { accountPressure, eligibility, isRateLimited } from "./policy";
import { type ProviderCandidate, type ProviderRoute, providerBase, providerIntegration } from "./providers";
import { normalizeRedactedThinkingStream } from "./redacted_stream";
import { tracedFetch } from "./request_trace";
import { createSseStructureObserver } from "./sse_structure";
import type { Runtime } from "./state";
import {
  expiringWindowUrgency,
  extractClientSessionFromBody,
  resolveAdaptiveEffort,
  resolveTokenOptimizer,
} from "./token_optimizer";
import { parseTokenUsage, tapUsageStream } from "./tokens";
import { traceContext } from "./trace_context";
import {
  chatSseToAnthropicStream,
  countTokensResponse,
  translateAnthropicRequest,
  translateChatCompletion,
  translateOpenAiError,
  UnsupportedChatContentError,
} from "./translate";
import {
  anthropicToResponses,
  responsesSseToAnthropicStream,
  responseToAnthropicMessage,
  UnsupportedResponsesContentError,
} from "./translate_responses";
import type { Account, Effort, Family, RequestLogEntry } from "./types";
import { parseRetryAfter, truncate } from "./util";

const EFFORTS = new Set<Effort>(["low", "medium", "high", "xhigh", "max"]);
/** 供应商裸 429 多为瞬时并发/速率限制：只停 3s，不要按 5h 窗口冷却。 */
const PROVIDER_TRANSIENT_429_MS = 3_000;

type WireKind = "anthropic" | "openai-chat" | "openai-responses" | "gemini-native";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(status: number, type: string, message: string, detail?: string): Response {
  return json(status, { error: { type, message, ...(detail ? { detail } : {}) } });
}

function translatedError(status: number, text: string): Response {
  return json(status, translateOpenAiError(status, text));
}

function wireKindFor(url: URL): WireKind | null {
  const p = url.pathname.replace(/^\/v1beta(?=\/)/, "").replace(/^\/v1(?=\/)/, "");
  if (p === "/messages" || p === "/messages/count_tokens") return "anthropic";
  if (p === "/chat/completions") return "openai-chat";
  if (p === "/responses") return "openai-responses";
  if (/^\/models\/[^/?:]+:(?:generateContent|streamGenerateContent|countTokens)$/.test(p)) return "gemini-native";
  return null;
}

function sessionFor(req: Request, parsedBody?: unknown): string {
  const direct =
    req.headers.get("x-opencode-session") ?? req.headers.get("x-session-id") ?? req.headers.get("x-session-affinity");
  if (direct) return direct;
  const fromBody = parsedBody !== undefined ? extractClientSessionFromBody(parsedBody) : null;
  if (fromBody) return fromBody;
  const cred = req.headers.get("authorization") ?? req.headers.get("x-api-key") ?? "";
  if (!cred) return `openselect-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const ua = req.headers.get("user-agent") ?? "";
  const hash = new Bun.CryptoHasher("sha256").update(`${cred}|${ua}`).digest("hex").slice(0, 16);
  return `openselect-${hash}`;
}

/** 判断账号最近一次错误是否为尚未到达重置时刻的「HTTP 402 (额度用尽，MM/DD HH:mm 重置)」。 */
export function hasPendingQuotaReset(lastError: string | null | undefined, now = Date.now()): boolean {
  if (!lastError) return false;
  const m = /额度用尽，(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})\s*重置/.exec(lastError);
  if (!m) return false;
  const cur = new Date(now);
  const dt = new Date(cur.getFullYear(), Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), 0, 0);
  if (dt.getTime() < now - 180 * 86_400_000) dt.setFullYear(cur.getFullYear() + 1);
  return dt.getTime() > now;
}

function pickProviderAccount(
  rt: Runtime,
  provider: ProviderCandidate["provider"],
  upstreamModel: string,
  tried: Set<string>,
  sessionId: string,
  denyScope: string,
  allowFallbackOnly = false,
  clientAccountId?: string,
  allowedAccountIds?: Set<string>,
): Account | null {
  const now = Date.now();
  const integration = providerIntegration(provider);
  const candidates = rt.config.accounts.filter(
    (a) =>
      a.integration === integration &&
      (!allowedAccountIds || allowedAccountIds.has(a.id)) &&
      !tried.has(a.id) &&
      !rt.modelDenied(a.id, upstreamModel, denyScope) &&
      (allowFallbackOnly || !a.fallbackOnly) &&
      (!a.models?.length || a.models.includes(upstreamModel) || a.models.includes(`${provider}/${upstreamModel}`)),
  );
  const eligible = candidates.filter(
    (a) =>
      eligibility(a, rt.state(a.id), rt.usages.get(a.id), {
        free: false,
        now,
        switchAt: rt.config.policy.switchAt,
      }).eligible,
  );
  if (eligible.length === 0) return null;
  const pinned = clientAccountId ? eligible.find((a) => a.id === clientAccountId) : undefined;
  if (pinned) return pinned;
  if (rt.forcedAccountId) {
    const forced = eligible.find((a) => a.id === rt.forcedAccountId);
    if (forced) return forced;
  }
  const sticky = rt.getSessionAccount(sessionId);
  const hit = sticky ? eligible.find((a) => a.id === sticky) : undefined;
  if (hit) return hit;
  const opt = resolveTokenOptimizer(rt.config.policy.tokenOptimizer);
  const sw = opt.softWatermarkEnabled ? opt.softWatermark : null;
  eligible.sort((a, b) => {
    const ua = rt.usages.get(a.id);
    const ub = rt.usages.get(b.id);
    const pa = accountPressure(ua);
    const pb = accountPressure(ub);
    if (sw != null) {
      const overA = pa >= sw ? 1 : 0;
      const overB = pb >= sw ? 1 : 0;
      if (overA !== overB) return overA - overB;
    }
    const effPa = opt.expiringHarvester && (sw == null || pa < sw) ? pa - expiringWindowUrgency(ua, now).bonus : pa;
    const effPb = opt.expiringHarvester && (sw == null || pb < sw) ? pb - expiringWindowUrgency(ub, now).bonus : pb;
    if (effPa !== effPb) return effPa - effPb;
    if (pa !== pb) return pa - pb;
    const qa = hasPendingQuotaReset(rt.state(a.id).lastError, now) ? 1 : 0;
    const qb = hasPendingQuotaReset(rt.state(b.id).lastError, now) ? 1 : 0;
    if (qa !== qb) return qa - qb;
    return (rt.state(a.id).lastUsed ?? 0) - (rt.state(b.id).lastUsed ?? 0);
  });
  return eligible[0]!;
}

function effortFor(
  req: Request,
  account: Account,
  candidate: ProviderCandidate,
  rt: Runtime,
  parsedBody?: unknown,
): Effort {
  const raw = (req.headers.get("x-openselect-effort") ?? "").trim().toLowerCase();
  const hasExplicit = EFFORTS.has(raw as Effort);
  const base: Effort = hasExplicit ? (raw as Effort) : (account.defaultEffort ?? candidate.effort ?? "max");
  return resolveAdaptiveEffort(base, parsedBody, hasExplicit, resolveTokenOptimizer(rt.config.policy.tokenOptimizer));
}

/** 供应商端点：base 可能已经带 /v1，避免拼出 /v1/v1。 */
function providerUrl(
  account: Account,
  kind: WireKind,
  countTokens: boolean,
  candidateModel = "",
  inboundUrl?: URL,
  geminiStream = false,
): string {
  if (account.integration === "google-api") {
    const root = googleRoot(account.baseUrl);
    if (kind === "openai-chat") return `${root}/v1beta/openai/chat/completions`;
    if (kind === "gemini-native") {
      const m = inboundUrl?.pathname.match(/:(generateContent|streamGenerateContent|countTokens)$/);
      const action = m ? m[1] : "generateContent";
      const search = inboundUrl ? stripGoogleClientKeyQuery(inboundUrl) : "";
      return `${root}/v1beta/models/${encodeURIComponent(candidateModel)}:${action}${search}`;
    }
    return `${root}/v1beta/models/${encodeURIComponent(candidateModel)}:${geminiStream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  }
  let base = providerBase(account);
  if ((account.integration === "commandcode" || account.integration === "ollama") && !base.endsWith("/v1")) {
    base += "/v1";
  }
  let path: string;
  if (kind === "anthropic") {
    path = countTokens ? "/v1/messages/count_tokens" : "/v1/messages";
  } else if (kind === "openai-chat") {
    path = "/chat/completions";
  } else {
    path = "/responses";
  }
  if (base.endsWith("/v1") && path.startsWith("/v1/")) path = path.slice(3);
  return base + path;
}

/** 是否有 assistant 工具调用消息缺少非空 thinking 块。 */
function missingToolThinking(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some((m) => {
    const msg = m as { role?: string; content?: unknown };
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) return false;
    const blocks = msg.content as { type?: string; thinking?: unknown }[];
    if (!blocks.some((b) => b?.type === "tool_use")) return false;
    return !blocks.some((b) => b?.type === "thinking" && typeof b.thinking === "string" && b.thinking.length > 0);
  });
}

function rewriteBody(
  bodyBuf: ArrayBuffer | null,
  candidate: ProviderCandidate,
  effort: Effort,
  kind: WireKind,
  countTokens: boolean,
): string {
  if (!bodyBuf || bodyBuf.byteLength === 0) throw new Error("request body is required");
  const body = JSON.parse(new TextDecoder().decode(bodyBuf)) as Record<string, unknown>;
  body.model = candidate.model;
  if (countTokens || kind !== "anthropic") return JSON.stringify(body);

  if (candidate.provider === "zai" || candidate.provider === "deepseek") {
    const selected = (body.output_config as { effort?: string } | undefined)?.effort;
    delete body.output_config;
    const thinking = body.thinking as { type?: string } | undefined;
    if (!thinking || thinking.type === "adaptive") body.thinking = { type: "enabled" };
    if (!body.reasoning_effort && thinking?.type !== "disabled") {
      body.reasoning_effort =
        selected === "minimal" ? "low" : selected === "medium" || selected === "xhigh" ? "high" : selected || effort;
    }
    // DeepSeek thinking 模式要求历史工具调用回传 thinking；会话中途从别家切来时缺失，
    // 上游回 400「content[].thinking ... must be passed back」，此时改用非 thinking 模式。
    if (candidate.provider === "deepseek" && missingToolThinking(body.messages)) {
      body.thinking = { type: "disabled" };
      delete body.reasoning_effort;
    }
  } else if (
    candidate.provider === "commandcode" ||
    candidate.provider === "ollama" ||
    candidate.provider === "opendesign"
  ) {
    // Command Code / Ollama Cloud / OpenDesign Cloud 的 Anthropic 透传不接受 OpenCode 专用字段。
    delete body.output_config;
  } else {
    // MiniMax M Plan 使用 output_config.effort + thinking.adaptive。
    delete body.reasoning_effort;
    const outputConfig =
      body.output_config && typeof body.output_config === "object"
        ? (body.output_config as Record<string, unknown>)
        : {};
    if (!outputConfig.effort) outputConfig.effort = effort;
    body.output_config = outputConfig;
    if (candidate.model === "MiniMax-M3.1-Flash") {
      if ((body.thinking as { type?: string } | undefined)?.type === "disabled") {
        body.thinking = { type: "adaptive" };
      }
    } else if (!body.thinking) {
      body.thinking = { type: "adaptive" };
    }
  }
  return JSON.stringify(body);
}

function headersFor(req: Request, account: Account, kind: WireKind, sessionId = "", geminiStream = false): Headers {
  const h = new Headers();
  if (account.integration === "chatgpt") {
    for (const [k, v] of Object.entries(chatGptHeaders(account, sessionId))) h.set(k, v);
    h.set("authorization", `Bearer ${account.key}`);
    h.set("content-type", "application/json");
    h.set("user-agent", "openselect");
    return h;
  }
  if (account.integration === "google-api" && kind !== "openai-chat") {
    h.set("x-goog-api-key", account.key);
    h.set("content-type", req.headers.get("content-type") ?? "application/json");
    h.set(
      "accept",
      kind === "gemini-native"
        ? (req.headers.get("accept") ?? "application/json")
        : geminiStream
          ? "text/event-stream"
          : "application/json",
    );
    h.set("user-agent", "openselect");
    return h;
  }
  h.set("authorization", `Bearer ${account.key}`);
  h.set("content-type", "application/json");
  h.set("accept", req.headers.get("accept") ?? (kind === "anthropic" ? "application/json" : "application/json"));
  if (kind === "anthropic") {
    h.set("anthropic-version", req.headers.get("anthropic-version") ?? "2023-06-01");
    // OpenDesign Cloud 的 Anthropic 端点按标准 x-api-key 鉴权，同时保留 Bearer。
    if (account.integration === "opendesign") h.set("x-api-key", account.key);
    const beta = req.headers.get("anthropic-beta");
    if (beta) h.set("anthropic-beta", beta);
  }
  h.set("user-agent", "openselect");
  return h;
}

function passthrough(res: Response): Response {
  const headers = new Headers();
  for (const [k, v] of res.headers) {
    const lk = k.toLowerCase();
    if (lk === "content-encoding" || lk === "content-length" || lk === "transfer-encoding" || lk === "connection") {
      continue;
    }
    headers.set(k, v);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function provider429IsQuota(rt: Runtime, account: Account, res: Response, text: string): boolean {
  const usage = rt.usages.get(account.id);
  if (isRateLimited(usage)) return true;
  if (res.headers.get("retry-after")) return true;
  const s = text.toLowerCase();
  if (account.integration === "google-api" && /per[ _-]minute/i.test(s)) return false;
  return /limitname|quota|insufficient|usage limit|billing|token plan|plan limit|weekly|monthly|5[ -]hour/.test(s);
}

function cooldownMsFor(rt: Runtime, account: Account, res: Response, text: string): number {
  const retry = parseRetryAfter(res.headers.get("retry-after"));
  if (retry != null) return Math.max(1000, retry * 1000);
  const usage = rt.usages.get(account.id);
  const lower = text.toLowerCase();
  const window: "rolling" | "weekly" | "monthly" = /weekly|week/.test(lower)
    ? "weekly"
    : /monthly|month/.test(lower)
      ? "monthly"
      : "rolling";
  const reset = usage?.[window]?.resetsAt ? Date.parse(usage[window].resetsAt!) : NaN;
  if (Number.isFinite(reset)) return Math.max(60_000, reset - Date.now());
  return Math.max(60_000, rt.config.policy.cooldownFallbackSec * 1000);
}

/**
 * 直连供应商代理。
 * - Z.ai / MiniMax / DeepSeek：Anthropic Messages 原生透传。
 * - Command Code / Ollama Cloud：Anthropic /messages、OpenAI /chat/completions、/responses 原生透传。
 * - OpenDesign Cloud：仅 Anthropic /messages 原生透传（x-api-key + Bearer）。
 */
/** 每小时探测一次：用户中途充值也能在一小时内恢复。 */
const QUOTA_RESET_PROBE_MS = 60 * 60_000;

/**
 * 402 额度用尽：上游写明重置时间（如 OpenDesign 的 "quota resets at 2026-11-15T13:33:46Z"）时，
 * 冷却到重置时间（最长 1 小时后再探测），避免每 5 分钟白试一次；否则冷却 5 分钟。
 */
export function quotaExhaustedCooldown(
  text: string,
  now = Date.now(),
): { until: number; reason: string; resetAt: number | null } {
  const m = /resets? at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(text);
  const resetAt = m ? Date.parse(m[1]!) : NaN;
  if (Number.isFinite(resetAt) && resetAt > now) {
    const local = new Date(resetAt).toLocaleString("zh-CN", {
      hour12: false,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    return {
      until: Math.min(resetAt, now + QUOTA_RESET_PROBE_MS),
      reason: `HTTP 402 (额度用尽，${local} 重置)`,
      resetAt,
    };
  }
  return { until: now + 5 * 60_000, reason: "HTTP 402 (balance)", resetAt: null };
}

export async function handleProviderRequest(opts: {
  req: Request;
  url: URL;
  bodyBuf: ArrayBuffer | null;
  requestedModel: string;
  route: ProviderRoute;
  rt: Runtime;
  /** coding-auto 的最后一层：交给 opencode-go 通用路径（会做 Anthropic→chat 翻译）。 */
  fallback?: () => Promise<Response>;
  /** 显式点名 deepseek/... 或最后一层兜底时，允许 fallbackOnly 账号。 */
  allowFallbackOnly?: boolean;
  /** One explicitly planned account; never use legacy session or policy overrides. */
  customAccountId?: string;
  onCustomFailure?: (status: number, reason: string) => void;
}): Promise<Response> {
  const { req, url, bodyBuf, requestedModel, route, rt, fallback } = opts;
  const allowFallbackOnly = opts.allowFallbackOnly ?? route.strict;
  const started = Date.now();
  const kind = wireKindFor(url);
  if (!kind) return errorResponse(400, "invalid_request_error", `不支持的供应商端点：${url.pathname}`);
  const countTokens = kind === "anthropic" && url.pathname.replace(/^\/v1/, "") === "/messages/count_tokens";
  const family: Family = kind === "anthropic" ? "anthropic" : kind === "gemini-native" ? "google" : "openai";
  const denyScope =
    kind === "anthropic"
      ? "anthropic"
      : kind === "openai-responses"
        ? "responses"
        : kind === "gemini-native"
          ? "google"
          : "chat";
  let parsedInboundBody: unknown;
  if (bodyBuf && bodyBuf.byteLength > 0 && bodyBuf.byteLength < 4_000_000) {
    try {
      parsedInboundBody = JSON.parse(new TextDecoder().decode(bodyBuf));
    } catch {
      parsedInboundBody = undefined;
    }
  }
  const client = detectClient(req, url.pathname);
  const sessionId = sessionFor(req, parsedInboundBody);
  const maxAttempts = opts.customAccountId ? 1 : Math.max(1, rt.config.policy.maxAttempts);
  const tried = new Set<string>();
  const authRetried = new Set<string>();
  const attempted: string[] = [];
  let pendingFrom: string | null = null;
  let pendingReason = "";
  let pendingDetail: string | null = null;
  let lastStatus = 0;
  let lastText = "";

  // 本地估算 count_tokens：Command Code / Ollama / OpenDesign / Google 没有兼容 Anthropic count_tokens 端点，本地估算零上游请求。
  const first = route.candidates[0];
  if (
    countTokens &&
    first &&
    (first.provider === "commandcode" ||
      first.provider === "ollama" ||
      first.provider === "opendesign" ||
      first.provider === "chatgpt" ||
      first.provider === "google")
  ) {
    try {
      const body = bodyBuf ? (JSON.parse(new TextDecoder().decode(bodyBuf)) as unknown) : {};
      return json(200, countTokensResponse(body));
    } catch {
      return json(200, countTokensResponse({}));
    }
  }
  const log = (
    status: number,
    accountId: string,
    servedModel: string | null,
    error: string | null,
    extra: Partial<RequestLogEntry> = {},
  ): number | null => {
    const entry: RequestLogEntry = {
      ts: started,
      sessionId,
      model: requestedModel,
      servedModel,
      family,
      accountId,
      status,
      attempts: attempted.length,
      latencyMs: Date.now() - started,
      error,
      path: url.pathname,
      client,
      ...extra,
    };
    return logRequest(entry);
  };

  for (const candidate of route.candidates) {
    if (candidate.provider === "chatgpt") {
      if (kind !== "anthropic" && kind !== "openai-responses") continue;
    } else if (candidate.provider === "google") {
      if (kind !== "anthropic" && kind !== "openai-chat" && kind !== "gemini-native") continue;
    } else if (kind === "gemini-native") {
      continue;
    } else if (kind !== "anthropic" && candidate.provider !== "commandcode" && candidate.provider !== "ollama") {
      continue;
    }

    for (let i = 0; i < maxAttempts; i++) {
      const account = pickProviderAccount(
        rt,
        candidate.provider,
        candidate.model,
        tried,
        sessionId,
        candidate.provider === "commandcode" && kind === "anthropic" ? "chat" : denyScope,
        allowFallbackOnly,
        opts.customAccountId ? undefined : rt.config.policy.clientAccounts?.[client],
        opts.customAccountId ? new Set([opts.customAccountId]) : undefined,
      );
      if (!account) break;
      tried.add(account.id);
      attempted.push(account.id);
      const attemptStarted = Date.now();

      // ChatGPT 订阅：请求前确保 access_token 有效（快过期就刷新）。
      if (account.integration === "chatgpt") {
        try {
          await ensureChatGptToken(account);
        } catch (e) {
          rt.setInvalid(account.id, `ChatGPT 登录失效：${truncate(String(e), 120)}`);
          pendingFrom = account.id;
          pendingReason = "invalid:oauth";
          pendingDetail = truncate(String(e), 160);
          lastStatus = 401;
          lastText = String(e);
          continue;
        }
      }

      let body: string | ArrayBuffer | undefined;
      let commandStream = false;
      let commandInputTokens = 0;
      let chatGptClientStream = true;
      let chatGptToolNames: Record<string, string> = {};
      let geminiAnthropicStream = false;
      try {
        if (candidate.provider === "google") {
          if (kind === "gemini-native") {
            // 原生 /v1beta 零损透传：请求体一字节不改，完整保留 thoughtSignature / inlineData / cachedContent
            body = bodyBuf && bodyBuf.byteLength > 0 ? bodyBuf : undefined;
          } else if (kind === "anthropic") {
            if (!bodyBuf || bodyBuf.byteLength === 0) throw new Error("request body is required");
            const input = JSON.parse(new TextDecoder().decode(bodyBuf)) as Record<string, unknown>;
            const tr = anthropicToGeminiRequest(input, sessionId);
            body = JSON.stringify(tr.body);
            geminiAnthropicStream = tr.stream;
          } else {
            // OpenAI /v1/chat/completions → /v1beta/openai/chat/completions
            if (!bodyBuf || bodyBuf.byteLength === 0) throw new Error("request body is required");
            const input = JSON.parse(new TextDecoder().decode(bodyBuf)) as Record<string, unknown>;
            input.model = candidate.model;
            if (input.stream === true && !input.stream_options) input.stream_options = { include_usage: true };
            body = JSON.stringify(input);
          }
        } else if (candidate.provider === "chatgpt") {
          if (!bodyBuf || bodyBuf.byteLength === 0) throw new Error("request body is required");
          let input = JSON.parse(new TextDecoder().decode(bodyBuf)) as Record<string, unknown>;
          if (kind === "anthropic") {
            // Anthropic Messages → Responses
            const tr = anthropicToResponses(input);
            chatGptToolNames = tr.toolNames;
            input = { ...tr.body, stream: tr.stream };
          }
          chatGptClientStream = input.stream === true;
          body = JSON.stringify(
            chatGptResponsesBody(
              input,
              candidate.model,
              effortFor(req, account, candidate, rt, parsedInboundBody),
              sessionId,
            ),
          );
        } else if (candidate.provider === "commandcode" && kind === "anthropic") {
          if (!bodyBuf || bodyBuf.byteLength === 0) throw new Error("request body is required");
          const input = JSON.parse(new TextDecoder().decode(bodyBuf)) as Record<string, unknown>;
          const tr = translateAnthropicRequest(input, candidate.model);
          body = JSON.stringify(tr.body);
          commandStream = tr.stream;
          commandInputTokens = tr.approxInputTokens;
        } else if (opts.customAccountId && kind === "anthropic") {
          if (!bodyBuf?.byteLength) throw new Error("request body is required");
          body = JSON.stringify({ ...JSON.parse(new TextDecoder().decode(bodyBuf)), model: candidate.model });
        } else {
          body = rewriteBody(
            bodyBuf,
            candidate,
            effortFor(req, account, candidate, rt, parsedInboundBody),
            kind,
            countTokens,
          );
        }
      } catch (e) {
        if (
          e instanceof UnsupportedChatContentError ||
          e instanceof UnsupportedResponsesContentError ||
          e instanceof UnsupportedGeminiContentError
        )
          return json(400, e.toAnthropicError());
        return errorResponse(400, "invalid_request_error", String(e));
      }

      const upstreamKind: WireKind =
        candidate.provider === "chatgpt"
          ? "openai-responses"
          : candidate.provider === "commandcode" && kind === "anthropic"
            ? "openai-chat"
            : kind;
      let res: Response;
      try {
        res = await tracedFetch(
          providerUrl(account, upstreamKind, countTokens, candidate.model, url, geminiAnthropicStream),
          {
            method: req.method || "POST",
            headers: headersFor(req, account, upstreamKind, sessionId, geminiAnthropicStream),
            body,
            ...(account.integration === "chatgpt" ? { proxy: chatGptProxy() } : {}),
          },
          { provider: account.integration, model: candidate.model, accountId: account.id },
        );
      } catch (e) {
        lastStatus = 0;
        lastText = String(e);
        opts.onCustomFailure?.(0, "network");
        rt.setCooldown(account.id, Date.now() + 60_000, `provider network error`);
        pendingFrom = account.id;
        pendingReason = "network-error";
        pendingDetail = truncate(lastText, 160);
        continue;
      }

      if (account.integration === "chatgpt") {
        const u = usageFromCodexHeaders(account.id, res.headers);
        const prev = rt.usages.get(account.id);
        // 每次响应都带额度头；变化或超过 1 分钟才入库，避免每个请求写一行快照。
        if (
          u &&
          (!prev ||
            Date.now() - prev.ts > 60_000 ||
            prev.rolling.percent !== u.rolling.percent ||
            prev.weekly.percent !== u.weekly.percent)
        )
          rt.setUsage(u);
      }

      if (res.ok) {
        rt.touch(account.id);
        if (!opts.customAccountId) rt.bindSession(sessionId, account.id);
        if (pendingFrom) {
          rt.logSwitch(pendingFrom, account.id, pendingReason || "provider-failover", pendingDetail, sessionId);
        }
        if (candidate.provider === "google" && kind === "anthropic") {
          if (geminiAnthropicStream && res.body) {
            let logId: number | null = null;
            const translated = geminiSseToAnthropicStream(res.body, requestedModel, sessionId, (u) => {
              if (logId != null) {
                updateRequestTokens(logId, u);
                rt.setUsage(computeGoogleMonthlyUsage(account));
              }
            });
            const tapped = tapUsageStream(
              translated,
              () => {},
              false,
              () => {
                if (logId != null) updateRequestDuration(logId, Date.now() - started);
              },
              (first, last) => {
                if (logId != null)
                  updateRequestContentTiming(
                    logId,
                    started,
                    first,
                    last,
                    attempted.length > 1 ? attemptStarted - started : 0,
                  );
              },
            );
            logId = log(200, account.id, candidate.model, null, { provider: "google-api" });
            return new Response(tapped, {
              status: 200,
              headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
            });
          }
          const text = await res.text();
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            const { message, usage } = geminiResponseToAnthropicMessage(parsed, requestedModel, sessionId);
            const completedLogId = log(200, account.id, candidate.model, null, {
              provider: "google-api",
              ...(usage
                ? {
                    inputTokens: usage.input,
                    outputTokens: usage.output,
                    cacheReadTokens: usage.cacheRead,
                    cacheReadKnown: usage.cacheReadKnown,
                    cacheWriteTokens: usage.cacheWrite,
                    totalTokens: usage.total,
                    tokenEstimated: false,
                  }
                : {}),
            });
            if (completedLogId != null) updateRequestDuration(completedLogId, Date.now() - started);
            rt.setUsage(computeGoogleMonthlyUsage(account));
            return json(200, message);
          } catch {
            log(502, account.id, null, "invalid JSON from Google Gemini API", { provider: "google-api" });
            return translatedError(502, text);
          }
        }
        if (candidate.provider === "commandcode" && kind === "anthropic") {
          const ct = res.headers.get("content-type") ?? "";
          if (commandStream && ct.includes("text/event-stream") && res.body) {
            let logId: number | null = null;
            const translated = chatSseToAnthropicStream(res.body, {
              model: requestedModel,
              inputTokens: commandInputTokens,
            });
            const tapped = tapUsageStream(
              translated,
              (u) => {
                if (logId != null) updateRequestTokens(logId, u);
              },
              true,
              () => {
                if (logId != null) updateRequestDuration(logId, Date.now() - started);
              },
              (first, last) => {
                if (logId != null)
                  updateRequestContentTiming(
                    logId,
                    started,
                    first,
                    last,
                    attempted.length > 1 ? attemptStarted - started : 0,
                  );
              },
            );
            logId = log(200, account.id, opts.customAccountId ? candidate.model : requestedModel, null, {
              provider: "commandcode",
            });
            return new Response(tapped, {
              status: 200,
              headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
            });
          }
          const text = await res.text();
          try {
            const j = JSON.parse(text) as unknown;
            const usage = parseTokenUsage(j);
            const completedLogId = log(200, account.id, opts.customAccountId ? candidate.model : requestedModel, null, {
              provider: "commandcode",
              ...(usage
                ? {
                    inputTokens: usage.input,
                    outputTokens: usage.output,
                    cacheReadTokens: usage.cacheRead,
                    cacheReadKnown: usage.cacheReadKnown,
                    cacheWriteTokens: usage.cacheWrite,
                    totalTokens: usage.total,
                    tokenEstimated: usage.estimated ?? false,
                  }
                : {}),
            });
            if (completedLogId != null) updateRequestDuration(completedLogId, Date.now() - started);
            return json(200, translateChatCompletion(j, requestedModel));
          } catch {
            log(502, account.id, null, "invalid JSON from Command Code");
            return translatedError(502, text);
          }
        }
        // ChatGPT + Anthropic 客户端流式：Responses SSE → Anthropic SSE。
        if (candidate.provider === "chatgpt" && kind === "anthropic" && chatGptClientStream && res.body) {
          let logId: number | null = null;
          const translated = responsesSseToAnthropicStream(res.body, requestedModel, chatGptToolNames);
          const tapped = tapUsageStream(
            translated,
            (u) => {
              if (logId != null) updateRequestTokens(logId, u);
            },
            false,
            () => {
              if (logId != null) updateRequestDuration(logId, Date.now() - started);
            },
            (first, last) => {
              if (logId != null)
                updateRequestContentTiming(
                  logId,
                  started,
                  first,
                  last,
                  attempted.length > 1 ? attemptStarted - started : 0,
                );
            },
          );
          logId = log(200, account.id, candidate.model, null, { provider: "chatgpt" });
          return new Response(tapped, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
          });
        }
        // ChatGPT 上游总是 SSE；客户端要非流式时聚合成最终 response。
        if (candidate.provider === "chatgpt" && !chatGptClientStream) {
          const text = await res.text();
          const done = completedResponseFromSse(text);
          if (!done) {
            log(502, account.id, null, "ChatGPT SSE 中没有 response.completed", { provider: "chatgpt" });
            return errorResponse(502, "api_error", "ChatGPT 上游没有返回完整响应", truncate(text, 300));
          }
          const usage = parseTokenUsage(done);
          const id = log(200, account.id, candidate.model, null, {
            provider: "chatgpt",
            ...(usage
              ? {
                  inputTokens: usage.input,
                  outputTokens: usage.output,
                  cacheReadTokens: usage.cacheRead,
                  cacheReadKnown: usage.cacheReadKnown,
                  cacheWriteTokens: usage.cacheWrite,
                  totalTokens: usage.total,
                  tokenEstimated: usage.estimated ?? false,
                }
              : {}),
          });
          if (id != null) updateRequestDuration(id, Date.now() - started);
          return json(
            200,
            kind === "anthropic" ? responseToAnthropicMessage(done, requestedModel, chatGptToolNames) : done,
          );
        }
        let logId: number | null = null;
        let upstream = res.body;
        if (
          upstream &&
          candidate.provider === "opendesign" &&
          kind === "anthropic" &&
          (res.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")
        ) {
          const traceId = traceContext.getStore()?.id;
          const observer = traceId
            ? createSseStructureObserver((record) => {
                if (process.env.OPENSELECT_SSE_DIAGNOSTICS === "1") {
                  console.warn("[openselect] sse_upstream_structure", JSON.stringify({ traceId, ...record }));
                }
              })
            : undefined;
          upstream = normalizeRedactedThinkingStream(
            tapUsageStream(upstream, () => {}, false, undefined, undefined, undefined, observer),
          );
        }
        const tapped = upstream
          ? tapUsageStream(
              upstream,
              (u) => {
                const finalUsage = account.integration === "google-api" ? normalizeGoogleTokenUsage(u) : u;
                if (logId != null) updateRequestTokens(logId, finalUsage);
                if (account.integration === "google-api") rt.setUsage(computeGoogleMonthlyUsage(account));
              },
              false,
              () => {
                if (logId != null) updateRequestDuration(logId, Date.now() - started);
              },
              (first, last) => {
                if (logId != null)
                  updateRequestContentTiming(
                    logId,
                    started,
                    first,
                    last,
                    attempted.length > 1 ? attemptStarted - started : 0,
                  );
              },
            )
          : null;
        const out = new Response(tapped, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        });
        logId = log(res.status, account.id, candidate.model, null, {
          provider: account.integration === "google-api" ? "google-api" : candidate.provider,
        });
        return passthrough(out);
      }

      const text = await res.text().catch(() => "");
      const isGoogleInvalidKey =
        account.integration === "google-api" && res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(text);
      const effectiveStatus = isGoogleInvalidKey ? 401 : res.status;
      lastStatus = effectiveStatus;
      lastText = text;
      opts.onCustomFailure?.(effectiveStatus, text);
      const from = account.id;

      if (res.status === 401 && account.integration === "chatgpt" && !authRetried.has(account.id)) {
        // access_token 可能被提前作废：强制刷新一次后用同一账号重试。
        authRetried.add(account.id);
        try {
          await ensureChatGptToken(account, { force: true });
          tried.delete(account.id);
          attempted.pop();
          i--;
          continue;
        } catch (e) {
          lastText = `${text}\n${String(e)}`;
        }
      }
      if (effectiveStatus === 401) {
        rt.setInvalid(account.id, isGoogleInvalidKey ? "HTTP 400 (API_KEY_INVALID)" : "HTTP 401");
        pendingReason = "invalid:401";
        pendingDetail = "provider key rejected";
      } else if (res.status === 403) {
        rt.denyModel(
          account.id,
          candidate.model,
          res.status,
          text,
          15 * 60_000,
          candidate.provider === "commandcode" && kind === "anthropic" ? "chat" : denyScope,
        );
        pendingReason = "403";
        pendingDetail = `model-denied: ${candidate.model}`;
      } else if (res.status === 402) {
        const cd = quotaExhaustedCooldown(text);
        rt.setCooldown(account.id, cd.until, cd.reason);
        pendingReason = "402";
        pendingDetail = truncate(text, 120) || "insufficient balance";
      } else if (res.status === 429) {
        const quota = provider429IsQuota(rt, account, res, text);
        const cd = quota ? cooldownMsFor(rt, account, res, text) : PROVIDER_TRANSIENT_429_MS;
        rt.setCooldown(
          account.id,
          Date.now() + cd,
          quota ? "HTTP 429 (provider quota)" : "HTTP 429 (provider transient)",
        );
        pendingReason = "429";
        pendingDetail = quota
          ? `quota-cooldown=${Math.round(cd / 1000)}s`
          : `provider-cooldown=${Math.round(cd / 1000)}s; ${truncate(text, 80)}`;
      } else if (res.status >= 500) {
        rt.setCooldown(
          account.id,
          Date.now() + Math.min(60_000, rt.config.policy.cooldownFallbackSec * 1000),
          `HTTP ${res.status}`,
        );
        pendingReason = `HTTP ${res.status}`;
        pendingDetail = truncate(text, 160);
      } else {
        // 400/404 等请求级错误：换 provider 通常也无意义，直接透传。
        log(res.status, from, null, truncate(text, 300) || `HTTP ${res.status}`, {
          provider: candidate.provider,
        });
        if (
          (candidate.provider === "commandcode" ||
            candidate.provider === "chatgpt" ||
            candidate.provider === "google") &&
          kind === "anthropic"
        )
          return translatedError(res.status, text);
        return new Response(text, {
          status: res.status,
          statusText: res.statusText,
          headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
        });
      }

      pendingFrom = from;
      if (route.strict) {
      }
    }
  }

  if (!route.strict && fallback) return fallback();

  const providers = [...new Set(route.candidates.map((c) => c.provider))].join(" / ");
  log(lastStatus || 503, attempted.join(" → ") || "-", null, truncate(lastText, 300) || "no eligible account");
  if (kind === "anthropic" && route.strict && route.candidates[0]?.provider === "commandcode") {
    return translatedError(lastStatus || 503, lastText || "Command Code 不可用");
  }
  return errorResponse(
    lastStatus === 429 ? 429 : 503,
    "openselect_provider_unavailable",
    `模型 ${requestedModel} 暂无可用账号（${providers}）；可能是额度、冷却、阈值或未配置 key。`,
    truncate(lastText, 300) || undefined,
  );
}
