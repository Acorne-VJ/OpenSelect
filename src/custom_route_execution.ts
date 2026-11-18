import type { Catalog } from "./catalog";
import { detectClient } from "./client";
import { withCustomRouteTraceContext } from "./custom_route_trace_context";
import { type CustomRoutePlan, customRouteBindingKey, planCustomRoute } from "./custom_routes";
import { logRequest } from "./db";
import { canTranslateAnthropicToGemini } from "./google_api";
import { accountPressure, eligibility } from "./policy";
import { handleProviderRequest, hasPendingQuotaReset } from "./provider_proxy";
import { recordCustomAttemptFailure, setCustomRouteTraceMetadata } from "./request_trace";
import { capabilityRejections, ROUTE_CAPABILITIES, requestRequirements } from "./route_capabilities";
import type { Runtime } from "./state";
import {
  expiringWindowUrgency,
  extractClientSessionFromBody,
  getPoolConversationAccount,
  quickConversationFingerprint,
  rememberPoolConversationAccount,
  resolveTokenOptimizer,
} from "./token_optimizer";
import { traceContext } from "./trace_context";
import { canTranslateAnthropicToChat } from "./translate";
import { canTranslateAnthropicToResponses } from "./translate_responses";
import type { CustomRoute, CustomRouteCandidate } from "./types";
import { truncate } from "./util";

export type CustomRouteProtocol = "messages" | "responses";
type Binding = { candidateId: string; accountId: string };

function isOpenCodeGptResponsesModel(rt: Runtime, model: string): boolean {
  const info = rt.catalog.models[model];
  return info?.family === "openai" && info.api === "responses" && model.startsWith("gpt-");
}

function isOpenCodeGoogleModel(rt: Runtime, model: string): boolean {
  const info = rt.catalog.models[model];
  return info?.family === "google" && (!info.provider || info.provider === "opencode-go");
}

/** Route capability lookup covering verified providers, ChatGPT Codex models, Google Gemini, and OpenCode Go GPT/Gemini models. */
function verifiedCapability(rt: Runtime, candidate: CustomRouteCandidate) {
  if (candidate.provider === "chatgpt") return ROUTE_CAPABILITIES.chatgpt;
  if (candidate.provider === "google") return ROUTE_CAPABILITIES.google;
  if (candidate.provider === "opencode-go") {
    if (candidate.model === "deepseek-v4.1-flash") return ROUTE_CAPABILITIES.opencode;
    if (isOpenCodeGptResponsesModel(rt, candidate.model)) return ROUTE_CAPABILITIES.chatgpt;
    if (isOpenCodeGoogleModel(rt, candidate.model)) return ROUTE_CAPABILITIES.google;
    return undefined;
  }
  if (candidate.provider === "zai" && (candidate.model === "glm-5.3-flash" || candidate.model === "glm-5.3"))
    return ROUTE_CAPABILITIES.zai;
  if (
    candidate.provider === "minimax" &&
    (candidate.model === "MiniMax-M3.1-Flash" || candidate.model === "MiniMax-M3")
  )
    return ROUTE_CAPABILITIES.minimax;
  if (candidate.provider === "opendesign" && candidate.model === "deepseek-v4.1-flash")
    return ROUTE_CAPABILITIES.opendesign;
  if (
    candidate.provider === "deepseek" &&
    (candidate.model === "deepseek-flash" || candidate.model === "deepseek-v4-pro")
  )
    return ROUTE_CAPABILITIES.deepseek;
  return undefined;
}

/** Select the preferred discovered ChatGPT upstream slug for built-in gpt-auto. */
export function preferredChatGptModel(catalog: Catalog): string {
  const slugs = Object.values(catalog.models).flatMap((m) =>
    m.provider === "chatgpt" && typeof m.upstreamModel === "string" && m.upstreamModel.length > 0
      ? [m.upstreamModel]
      : [],
  );
  const flagship = slugs.find((s) => !/-(?:mini|nano|spark)\b/i.test(s));
  return flagship ?? slugs[0] ?? "gpt-5.3-codex";
}

/** Synthesize the built-in gpt-auto composite route (ChatGPT subscription -> OpenCode Go GPT). */
export function buildGptAutoRoute(rt: Runtime, catalog: Catalog): CustomRoute {
  const goModel = catalog.models["gpt-6-luna"] ? "gpt-6-luna" : "gpt-5.6-luna";
  return {
    id: "gpt-auto",
    name: "GPT Auto",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "chatgpt-primary",
        provider: "chatgpt",
        model: preferredChatGptModel(catalog),
        enabled: rt.config.accounts.some((a) => a.integration === "chatgpt" && a.enabled),
        accounts: { mode: "all" },
      },
      {
        id: "opencode-gpt-fallback",
        provider: "opencode-go",
        model: goModel,
        enabled: rt.config.accounts.some((a) => a.integration === "opencode-go" && a.enabled),
        accounts: { mode: "all" },
      },
    ],
  };
}

/** Synthesize the built-in gemini-auto composite route (Google Carbon/Argon -> OpenCode Go Argon -> Google Hydrogen -> 1M fallback). */
export function buildGeminiAutoRoute(rt: Runtime, catalog: Catalog): CustomRoute {
  const hasGoogle = rt.config.accounts.some((a) => a.integration === "google-api" && a.enabled);
  const hasGo = rt.config.accounts.some((a) => a.integration === "opencode-go" && a.enabled);
  const hasOpenDesign = rt.config.accounts.some((a) => a.integration === "opendesign" && a.enabled);
  const goArgonModel = catalog.models["gemini-4-argon-contributor"]
    ? "gemini-4-argon-contributor"
    : (Object.entries(catalog.models).find(
        ([, m]) => m.family === "google" && (!m.provider || m.provider === "opencode-go"),
      )?.[0] ?? "gemini-4-argon-contributor");
  return {
    id: "gemini-auto",
    name: "Gemini Auto",
    enabled: true,
    version: 1,
    mode: "cross-model",
    candidates: [
      {
        id: "google-carbon",
        provider: "google",
        model: "gemini-4-carbon",
        enabled: hasGoogle,
        accounts: { mode: "all" },
      },
      {
        id: "google-argon",
        provider: "google",
        model: "gemini-4-argon",
        enabled: hasGoogle,
        accounts: { mode: "all" },
      },
      {
        id: "opencode-go-argon",
        provider: "opencode-go",
        model: goArgonModel,
        enabled: hasGo,
        accounts: { mode: "all" },
      },
      {
        id: "google-hydrogen",
        provider: "google",
        model: "gemini-4-hydrogen",
        enabled: hasGoogle,
        accounts: { mode: "all" },
      },
      {
        id: "opendesign-1m-fallback",
        provider: "opendesign",
        model: "deepseek-v4.1-flash",
        enabled: hasOpenDesign,
        accounts: { mode: "all" },
      },
    ],
  };
}

function containsType(value: unknown, types: ReadonlySet<string>): boolean {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    const record = current as Record<string, unknown>;
    if (typeof record.type === "string" && types.has(record.type)) return true;
    pending.push(...Object.values(record));
  }
  return false;
}

/** Shared by preview and execution. Reads runtime state but does not modify it or send requests. */
export function previewCustomRoute(
  rt: Runtime,
  route: CustomRoute,
  body: Record<string, unknown>,
  protocol: CustomRouteProtocol,
  binding?: Binding,
  contextHeader?: string | null,
  opts?: { allowBuiltinId?: boolean },
): CustomRoutePlan {
  const requirements = requestRequirements(body, contextHeader);
  const requirementsList = ["protocol", "text"];
  const history = body.messages ?? body.input;
  if (protocol === "messages") requirementsList.push("history");
  if (
    (Array.isArray(body.tools) ? body.tools.length > 0 : !!body.tools) ||
    body.tool_choice ||
    containsType(history, new Set(["tool_use", "tool_result", "function_call", "function_call_output"]))
  )
    requirementsList.push("tools");
  if (protocol === "responses" && containsType(history, new Set(["input_image", "image_url"])))
    requirementsList.push("responses-image");
  if (
    requirements.imageSources.length ||
    requirements.thinking !== "unspecified" ||
    requirements.requiredContextTokens != null
  )
    requirementsList.push("capabilities");
  const now = Date.now();
  const opt = resolveTokenOptimizer(rt.config.policy.tokenOptimizer);
  const sw = opt.softWatermarkEnabled ? opt.softWatermark : null;
  // Sort pool accounts by softWatermark -> expiring bonus -> lowest real-time pressure -> healthy before pending-402-reset -> oldest lastUsed -> config index.
  const orderedAccounts = rt.config.accounts
    .map((acc, index) => {
      const u = acc.integration === "opendesign" ? undefined : rt.usages.get(acc.id);
      const pressure = acc.integration === "opendesign" ? 0 : accountPressure(u);
      const overSoft = sw != null && pressure >= sw ? 1 : 0;
      const effPressure =
        opt.expiringHarvester && (sw == null || pressure < sw)
          ? pressure - expiringWindowUrgency(u, now).bonus
          : pressure;
      return {
        acc,
        index,
        overSoft,
        effPressure,
        pressure,
        pending402: hasPendingQuotaReset(rt.states.get(acc.id)?.lastError, now) ? 1 : 0,
        lastUsed: rt.states.get(acc.id)?.lastUsed ?? 0,
      };
    })
    .sort(
      (a, b) =>
        a.overSoft - b.overSoft ||
        a.effPressure - b.effPressure ||
        a.pressure - b.pressure ||
        a.pending402 - b.pending402 ||
        a.lastUsed - b.lastUsed ||
        a.index - b.index,
    )
    .map((x) => x.acc);

  const plan = planCustomRoute(
    route,
    {
      accounts: orderedAccounts,
      requiredCapabilities: requirementsList,
      binding,
      capability(candidate, capability) {
        if (capability === "protocol") {
          if (protocol === "responses")
            return candidate.provider === "chatgpt" ||
              candidate.provider === "commandcode" ||
              candidate.provider === "ollama" ||
              (candidate.provider === "opencode-go" && rt.catalog.models[candidate.model]?.api === "responses")
              ? "supported"
              : "unsupported";
          if (candidate.provider === "opencode-go") {
            const info = rt.catalog.models[candidate.model];
            if (isOpenCodeGptResponsesModel(rt, candidate.model)) return "supported";
            if (isOpenCodeGoogleModel(rt, candidate.model)) return "supported";
            return info && !(info.family === "openai" && info.api === "responses") && info.family !== "google"
              ? "supported"
              : "unknown";
          }
          return "supported";
        }
        if (capability === "history") {
          if (candidate.provider === "google") return canTranslateAnthropicToGemini(body) ? "supported" : "unsupported";
          if (candidate.provider === "chatgpt")
            return canTranslateAnthropicToResponses(body, candidate.model) ? "supported" : "unsupported";
          if (candidate.provider === "commandcode")
            return canTranslateAnthropicToChat(body, candidate.model) ? "supported" : "unsupported";
          if (candidate.provider === "opencode-go") {
            const info = rt.catalog.models[candidate.model];
            if (info?.family === "anthropic") return "supported";
            if (isOpenCodeGptResponsesModel(rt, candidate.model))
              return canTranslateAnthropicToResponses(body, candidate.model) ? "supported" : "unsupported";
            if (isOpenCodeGoogleModel(rt, candidate.model))
              return canTranslateAnthropicToGemini(body) ? "supported" : "unsupported";
            if (info?.family === "openai" && info.api !== "responses")
              return canTranslateAnthropicToChat(body, candidate.model) ? "supported" : "unsupported";
            return "unknown";
          }
          return "supported";
        }
        if (capability === "responses-image") {
          if (
            candidate.provider === "chatgpt" ||
            (candidate.provider === "opencode-go" && isOpenCodeGptResponsesModel(rt, candidate.model))
          )
            return "supported";
          return "unknown";
        }
        if (capability === "tools") {
          if (
            protocol === "messages" &&
            Array.isArray(body.tools) &&
            body.tools.some(
              (t) =>
                !t ||
                typeof t !== "object" ||
                !(t as Record<string, unknown>).name ||
                !(t as Record<string, unknown>).input_schema,
            )
          ) {
            return "unsupported";
          }
          if (candidate.provider === "chatgpt") return "supported";
          if (
            protocol === "messages" &&
            (candidate.provider === "zai" ||
              candidate.provider === "minimax" ||
              candidate.provider === "opendesign" ||
              candidate.provider === "deepseek" ||
              candidate.provider === "commandcode" ||
              candidate.provider === "google")
          ) {
            return "supported";
          }
          if (candidate.provider === "opencode-go") {
            const info = rt.catalog.models[candidate.model];
            if (protocol === "responses" && info?.api === "responses") return "supported";
            if (
              protocol === "messages" &&
              (info?.family === "anthropic" ||
                isOpenCodeGoogleModel(rt, candidate.model) ||
                (info?.family === "openai" &&
                  (info.api !== "responses" || isOpenCodeGptResponsesModel(rt, candidate.model))))
            ) {
              return "supported";
            }
          }
          return "unknown";
        }
        if (capability === "capabilities") {
          const info = verifiedCapability(rt, candidate);
          if (!info) return "unknown";
          return capabilityRejections(info, requirements).length ? "unsupported" : "supported";
        }
        return "supported";
      },
      eligibility(account, candidate) {
        const scope =
          protocol === "responses" ||
          (candidate.provider === "opencode-go" && isOpenCodeGptResponsesModel(rt, candidate.model))
            ? "responses"
            : candidate.provider === "opencode-go" && isOpenCodeGoogleModel(rt, candidate.model)
              ? "google"
              : candidate.provider === "commandcode" || candidate.provider === "opencode-go"
                ? "chat"
                : "anthropic";
        const denied = rt.modelDeny.get(`${account.id}:${candidate.model}:${scope}`);
        if (denied && denied.until > now) return "ineligible";
        return eligibility(account, rt.states.get(account.id), rt.usages.get(account.id), {
          free: false,
          now,
          switchAt: rt.config.policy.switchAt,
        }).eligible
          ? "eligible"
          : "ineligible";
      },
    },
    opts,
  );
  for (const skipped of plan.skipped) if (skipped.detail === "history") skipped.reason = "unsupported-history";
  return plan;
}

function error(status: number, type: string, message: string, details?: unknown): Response {
  return Response.json({ error: { type, message, ...(details ? { details } : {}) } }, { status });
}

/** Classification is deliberately bounded: input errors never trigger account failover, except OpenCode Go Google workspace-privacy 400s. */
export function classifyCustomRouteFailure(
  status: number,
  text: string,
): "account" | "model" | "request" | "transient" {
  if (status === 401 || status === 402 || status === 429) return "account";
  if (
    status === 403 ||
    (status === 404 && /model|endpoint/i.test(text)) ||
    (status === 400 && /allow paid endpoints|train on.*data|privacy settings/i.test(text))
  )
    return "model";
  if (status === 0 || status === 408 || status === 425 || status >= 500) return "transient";
  return "request";
}

export async function executeCustomRoute(
  rt: Runtime,
  req: Request,
  bodyBuf: ArrayBuffer | null,
  route: CustomRoute,
  runGo: (rt: Runtime, req: Request, accountId: string, logicalId: string) => Promise<Response>,
  opts?: { allowBuiltinId?: boolean },
): Promise<Response> {
  const started = Date.now();
  const reqUrl = new URL(req.url);
  const path = reqUrl.pathname.replace(/^\/v1(?=\/)/, "");
  const family = path === "/messages" ? "anthropic" : "openai";
  const clientKind = detectClient(req, reqUrl.pathname);
  const sessionHeader =
    req.headers.get("x-opencode-session") ?? req.headers.get("x-session-id") ?? req.headers.get("x-session-affinity");
  const logEarlyFailure = (status: number, errMsg: string) => {
    logRequest({
      ts: started,
      sessionId: sessionHeader,
      model: route.id,
      family,
      accountId: "-",
      status,
      attempts: traceContext.getStore()?.attempts ?? 0,
      latencyMs: Date.now() - started,
      error: truncate(errMsg, 300),
      path: reqUrl.pathname,
      client: clientKind,
    });
  };
  setCustomRouteTraceMetadata(route.id, route.version);
  if (!route.enabled) {
    const msg = `Custom route ${route.id} is disabled`;
    logEarlyFailure(404, msg);
    return error(404, "openselect_route_disabled", msg);
  }
  if (req.method !== "POST" || (path !== "/messages" && path !== "/responses")) {
    const msg = "Custom routes support only /v1/messages and /v1/responses";
    logEarlyFailure(400, msg);
    return error(400, "openselect_unsupported_protocol", msg);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(new TextDecoder().decode(bodyBuf ?? new ArrayBuffer(0)));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("object required");
    if (req.headers.has("x-openselect-context-window"))
      requestRequirements(body, req.headers.get("x-openselect-context-window"));
  } catch {
    const msg = "Invalid JSON body or context window";
    logEarlyFailure(400, msg);
    return error(400, "invalid_request_error", msg);
  }
  // Clone configuration once: asynchronous attempts must never observe a new candidate or account pool.
  const snapshotRt: Runtime = Object.create(rt);
  snapshotRt.config = structuredClone(rt.config);
  const snapshot = structuredClone(route);
  // Extract native client session (e.g. Claude Code metadata.user_id _session_<uuid> or prompt_cache_key)
  // while strictly leaving sessionless stateless requests unbound.
  const session = sessionHeader ?? extractClientSessionFromBody(body);
  const convHint = !session ? quickConversationFingerprint(body) : { fp: null, multiTurn: false };
  const project = req.headers.get("x-openselect-project") || "local-default";
  const key = session ? customRouteBindingKey(snapshot.id, project, session) : null;
  const binding = key ? rt.getCustomRouteBinding(key) : undefined;
  const generation = key ? rt.customRouteGeneration(key) : 0;
  const context = req.headers.get("x-openselect-context-window");
  let plan: CustomRoutePlan;
  try {
    plan = previewCustomRoute(
      snapshotRt,
      snapshot,
      body,
      path === "/messages" ? "messages" : "responses",
      binding,
      context,
      opts,
    );
  } catch (e) {
    const msg = String(e);
    logEarlyFailure(400, msg);
    return error(400, "openselect_route_config", msg);
  }
  if (!plan.candidates.length) {
    const incompatibleHistory = plan.skipped.some((item) => item.reason === "unsupported-history");
    const status = incompatibleHistory ? 400 : 503;
    const skipSummary = plan.skipped
      .map((s) => `${s.candidateId}:${s.reason}${s.detail ? `(${s.detail})` : ""}`)
      .join(", ");
    const msg = incompatibleHistory
      ? "No eligible candidate can preserve this message history"
      : "No eligible candidate satisfies this request";
    logEarlyFailure(status, skipSummary ? `${msg} [${skipSummary}]` : msg);
    return error(
      status,
      incompatibleHistory ? "openselect_unsupported_history" : "openselect_custom_route_unavailable",
      msg,
      plan.skipped,
    );
  }
  const maxAttempts = Math.max(1, snapshotRt.config.policy.maxAttempts);
  let attempts = 0;
  const failures: Array<{ candidateId: string; accountId: string; scope: string; status: number }> = [];
  for (const item of plan.candidates) {
    const poolScope = `${plan.routeId}:${item.candidate.id}`;
    const preferredPoolAcc =
      !session && convHint.multiTurn && convHint.fp && item.accountIds.length > 1
        ? getPoolConversationAccount(poolScope, convHint.fp)
        : null;
    const poolAccountIds =
      preferredPoolAcc && item.accountIds.includes(preferredPoolAcc)
        ? [preferredPoolAcc, ...item.accountIds.filter((id) => id !== preferredPoolAcc)]
        : item.accountIds;
    for (const accountId of poolAccountIds) {
      if (attempts >= maxAttempts) break;
      const candidate = item.candidate;
      const account = snapshotRt.config.accounts.find((a) => a.id === accountId);
      const denyScope =
        path === "/responses" ||
        (candidate.provider === "opencode-go" && isOpenCodeGptResponsesModel(snapshotRt, candidate.model))
          ? "responses"
          : candidate.provider === "opencode-go" && isOpenCodeGoogleModel(snapshotRt, candidate.model)
            ? "google"
            : candidate.provider === "commandcode" || candidate.provider === "opencode-go"
              ? "chat"
              : "anthropic";
      const denied = snapshotRt.modelDeny.get(`${accountId}:${candidate.model}:${denyScope}`);
      if (
        !account ||
        (denied && denied.until > Date.now()) ||
        !eligibility(account, snapshotRt.states.get(accountId), snapshotRt.usages.get(accountId), {
          free: false,
          now: Date.now(),
          switchAt: snapshotRt.config.policy.switchAt,
        }).eligible
      )
        continue;
      attempts++;
      let upstreamStatus = 0,
        upstreamText = "";
      const response = await withCustomRouteTraceContext(
        { routeId: plan.routeId, version: plan.version, candidateId: candidate.id },
        async () => {
          if (candidate.provider === "opencode-go") {
            const headers = new Headers(req.headers);
            headers.delete("content-length");
            headers.set("x-openselect-no-deepseek-fallback", "1");
            const child = new Request(req.url, {
              method: "POST",
              headers,
              body: JSON.stringify({ ...body, model: candidate.model }),
            });
            const response = await runGo(snapshotRt, child, accountId, snapshot.id);
            if (!response.ok) {
              const text = await response
                .clone()
                .text()
                .catch(() => "");
              recordCustomAttemptFailure(classifyCustomRouteFailure(response.status, text), response.status);
            }
            return response;
          }
          const attemptsBefore = traceContext.getStore()?.attempts ?? 0;
          const response = await handleProviderRequest({
            req,
            url: new URL(req.url),
            bodyBuf,
            requestedModel: snapshot.id,
            rt: snapshotRt,
            route: {
              id: snapshot.id,
              strict: true,
              candidates: [{ provider: candidate.provider, model: candidate.model, effort: "max" }],
            },
            allowFallbackOnly: true,
            customAccountId: accountId,
            onCustomFailure(status, reason) {
              upstreamStatus = status;
              upstreamText = reason;
              recordCustomAttemptFailure(classifyCustomRouteFailure(status, reason), status);
            },
          });
          if (
            !response.ok &&
            !upstreamStatus &&
            upstreamText !== "network" &&
            (traceContext.getStore()?.attempts ?? 0) > attemptsBefore
          ) {
            recordCustomAttemptFailure(classifyCustomRouteFailure(response.status, ""), response.status);
          }
          return response;
        },
      );
      if (response.ok) {
        if (key) rt.bindCustomRoute(key, candidate.id, accountId, generation);
        else if (convHint.multiTurn && convHint.fp) {
          rememberPoolConversationAccount(poolScope, convHint.fp, accountId);
        }
        return response;
      }
      const text = await response
        .clone()
        .text()
        .catch(() => "");
      const status = upstreamStatus || response.status;
      const scope = classifyCustomRouteFailure(status, upstreamText || text);
      failures.push({ candidateId: candidate.id, accountId, scope, status });
      if (scope === "request") return response;
      await response.body?.cancel().catch(() => {});
    }
  }
  if (attempts === 0) logEarlyFailure(503, "No safe candidate remains");
  return error(503, "openselect_custom_route_exhausted", "No safe candidate remains", {
    failures,
    skipped: plan.skipped,
  });
}
