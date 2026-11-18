import { getDb } from "./db";
import { tapUsageStream, type GeminiReportedFields, type GeminiUsageMetadata } from "./tokens";
import { createSseStructureObserver } from "./sse_structure";
import { traceContext, type RequestTrace } from "./trace_context";
import { getCustomRouteTraceContext } from "./custom_route_trace_context";
import { analyzeContextProfile, type ContextProfile, type ContextProtocol } from "./context_profile";

// Profiles are process-local and bounded; they contain neither payloads nor paths.
const contextProfiles = new Map<string, ContextProfile>();
const geminiUsages = new Map<string, { usage: GeminiUsageMetadata; reported?: GeminiReportedFields }>();
const profiledTraces = new WeakSet<RequestTrace>();
const MAX_CONTEXT_PROFILES = 256;

/** Observe the first client input only; telemetry failures never affect the request. */
export function observeRequestContext(body: unknown, path: string): void {
  try {
    const trace = traceContext.getStore();
    if (!trace || profiledTraces.has(trace)) return;
    // The first outer input, even if unsupported or invalid, precludes child input.
    profiledTraces.add(trace);
    const normalized = path.replace(/^\/v1(?:beta)?(?=\/)/, "");
    const protocol: ContextProtocol | undefined =
      normalized === "/messages"
        ? "messages"
        : normalized === "/chat/completions"
          ? "chat_completions"
          : normalized === "/responses"
            ? "responses"
            : undefined;
    if (!protocol) return;
    const profile = analyzeContextProfile(body, protocol);
    contextProfiles.set(trace.id, profile);
    if (contextProfiles.size > MAX_CONTEXT_PROFILES) contextProfiles.delete(contextProfiles.keys().next().value!);
  } catch {
    /* observation is optional; original request processing continues */
  }
}

function telemetry(write: () => void): void {
  try {
    write();
  } catch {
    console.warn("[openselect] request trace telemetry unavailable");
  }
}

/** Route metadata is stored independently of any upstream attempt, including empty plans. */
export function setCustomRouteTraceMetadata(routeId: string, version: number): void {
  const trace = traceContext.getStore();
  if (trace)
    telemetry(() => {
      getDb().query("UPDATE request_traces SET route_id=?, route_version=? WHERE id=?").run(routeId, version, trace.id);
    });
}

/** Store only normalized scope/status, never upstream bodies, headers, or exception text. */
export function recordCustomAttemptFailure(scope: "account" | "model" | "request" | "transient", status: number): void {
  const trace = traceContext.getStore();
  const route = getCustomRouteTraceContext();
  if (!trace || !route || !trace.attempts) return;
  const ordinal = trace.attempts;
  const reason = status ? `HTTP ${status}` : "network error";
  telemetry(() => {
    getDb()
      .query(
        "UPDATE request_attempts SET failure_scope=?, failure_reason=? WHERE trace_id=? AND ordinal=? AND route_id=? AND route_version=? AND candidate_id=?",
      )
      .run(scope, reason, trace.id, ordinal, route.routeId, route.version, route.candidateId);
  });
}

/** Records only routing metadata, never request bodies, headers, or credentials. */
export async function tracedFetch(
  url: string,
  init: RequestInit & { timeout?: number },
  meta: { provider: string; model: string; accountId: string },
): Promise<Response> {
  const trace = traceContext.getStore();
  if (!trace) return fetch(url, init);
  const ordinal = ++trace.attempts,
    started = Date.now();
  const custom = getCustomRouteTraceContext(); // immutable attempt-start snapshot
  trace.lastAttempt = { started, provider: meta.provider, model: meta.model };
  telemetry(() => {
    getDb()
      .query(
        `INSERT INTO request_attempts (trace_id, ordinal, started_at, provider, model, account_id, route_id, route_version, candidate_id) VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        trace.id,
        ordinal,
        started,
        meta.provider,
        meta.model,
        meta.accountId,
        custom?.routeId ?? null,
        custom?.version ?? null,
        custom?.candidateId ?? null,
      );
    getDb().query("UPDATE request_traces SET attempts=? WHERE id=?").run(ordinal, trace.id);
  });
  const finish = (status: number) =>
    telemetry(() => {
      getDb()
        .query(`UPDATE request_attempts SET header_status=?, header_ms=? WHERE trace_id=? AND ordinal=?`)
        .run(status, Date.now() - started, trace.id, ordinal);
    });
  try {
    const response = await fetch(url, init);
    finish(response.status);
    return response;
  } catch (error) {
    finish(0);
    throw error;
  }
}

/** One outer lifecycle spans all recursive provider fallbacks and stream reads. */
export async function withRequestTrace(req: Request, handler: () => Promise<Response>): Promise<Response> {
  const path = new URL(req.url).pathname;
  const current = traceContext.getStore();
  if (current) {
    profiledTraces.add(current);
    return handler();
  }
  if (req.method !== "POST" || path.endsWith("/count_tokens") || path.includes("/tools/")) return handler();
  const trace: RequestTrace = { id: crypto.randomUUID(), started: Date.now(), attempts: 0 };
  return traceContext.run(trace, async () => {
    telemetry(() => {
      getDb()
        .query(`INSERT INTO request_traces (id, started_at, path, state, attempts) VALUES (?,?,?,'active',0)`)
        .run(trace.id, trace.started, new URL(req.url).pathname);
    });
    let finished = false,
      streamError = false;
    const finish = (status: number, state: string) => {
      if (finished) return;
      finished = true;
      const retry = trace.attempts > 1 && trace.lastAttempt ? trace.lastAttempt.started - trace.started : 0;
      telemetry(() => {
        getDb()
          .query(
            `UPDATE request_traces SET state=?, status=?, duration_ms=?, attempts=?, final_provider=?, final_model=?, first_content_ms=?, generation_ms=?, retry_ms=? WHERE id=?`,
          )
          .run(
            state,
            status,
            Date.now() - trace.started,
            trace.attempts,
            trace.lastAttempt?.provider ?? null,
            trace.lastAttempt?.model ?? null,
            trace.firstContentMs ?? null,
            trace.generationMs ?? null,
            retry,
            trace.id,
          );
      });
      if (state === "complete" && status >= 200 && status < 300)
        telemetry(() => {
          getDb()
            .query(`UPDATE requests SET duration_ms=?, first_content_ms=?, generation_ms=?, retry_ms=?, attempts=?
          WHERE id=(SELECT MAX(id) FROM requests WHERE trace_id=? AND status>=200 AND status<300)`)
            .run(
              Date.now() - trace.started,
              trace.firstContentMs ?? null,
              trace.generationMs ?? null,
              retry,
              trace.attempts,
              trace.id,
            );
        });
      if (state === "failed" && trace.attempts)
        telemetry(() => {
          getDb()
            .query(
              "UPDATE request_attempts SET failure_scope=COALESCE(failure_scope,'transient'), failure_reason=COALESCE(failure_reason,'stream interrupted') WHERE trace_id=? AND ordinal=? AND candidate_id IS NOT NULL",
            )
            .run(trace.id, trace.attempts);
        });
      if (state === "failed" || state === "cancelled")
        telemetry(() => {
          getDb()
            .query("UPDATE requests SET duration_ms=NULL WHERE trace_id=? AND status>=200 AND status<300")
            .run(trace.id);
        });
    };
    let response: Response;
    try {
      response = await handler();
    } catch {
      finish(500, "failed");
      return Response.json(
        { error: { type: "api_error", message: "Internal proxy error" } },
        { status: 500, headers: { "x-openselect-request-id": trace.id } },
      );
    }
    const headers = new Headers(response.headers);
    headers.set("x-openselect-request-id", trace.id);
    if (!response.body) {
      finish(response.status, "complete");
      return new Response(null, { status: response.status, headers });
    }
    const structureObserver =
      path.endsWith("/messages") && response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")
        ? createSseStructureObserver((record) => {
            if (process.env.OPENSELECT_SSE_DIAGNOSTICS === "1") {
              console.warn("[openselect] sse_structure", JSON.stringify({ traceId: trace.id, ...record }));
            }
          })
        : undefined;
    const tapped = tapUsageStream(
      response.body,
      (usage) => {
        if (usage.geminiUsage) {
          geminiUsages.set(trace.id, { usage: usage.geminiUsage, reported: usage.geminiReported });
          if (geminiUsages.size > MAX_CONTEXT_PROFILES) geminiUsages.delete(geminiUsages.keys().next().value!);
        }
      },
      false,
      () => finish(streamError ? 502 : response.status, streamError ? "failed" : "complete"),
      (first, last) => {
        trace.firstContentMs = first - trace.started;
        trace.generationMs = last > first ? last - first : undefined;
      },
      () => {
        streamError = true;
      },
      structureObserver,
    ).getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await tapped.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          finish(502, "failed");
          controller.error(error);
        }
      },
      async cancel(reason) {
        finish(499, "cancelled");
        await tapped.cancel(reason);
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  });
}

export function readTraces(id?: string) {
  const db = getDb();
  const traces = id
    ? db.query("SELECT * FROM request_traces WHERE id=?").all(id)
    : db.query("SELECT * FROM request_traces ORDER BY started_at DESC LIMIT 30").all();
  const totals = db
    .query(`SELECT COUNT(*) logical_requests, SUM(attempts) upstream_attempts FROM request_traces WHERE started_at>=?`)
    .get(Date.now() - 86400_000);
  const attempts = id
    ? db
        .query(
          "SELECT ordinal, started_at, provider, model, account_id, header_status, header_ms, route_id, route_version, candidate_id, failure_scope, failure_reason FROM request_attempts WHERE trace_id=? ORDER BY ordinal",
        )
        .all(id)
    : [];
  if (!id) return { traces, attempts, totals };
  // Never aggregate handler rows: failed attempts may have consumed unknown usage,
  // and more than one successful row cannot be attributed unambiguously.
  const rows = db
    .query(`SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, token_estimated
    FROM requests WHERE trace_id=? AND status>=200 AND status<300 ORDER BY id`)
    .all(id) as Array<{
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    cache_write_tokens: number | null;
    total_tokens: number | null;
    token_estimated: number | null;
  }>;
  const trace = traces[0] as { state?: string; path?: string } | undefined;
  const row = rows.length === 1 ? rows[0] : undefined;
  const completeness =
    rows.length > 1
      ? "ambiguous"
      : trace?.state === "active"
        ? "in_progress"
        : trace?.state === "failed" || trace?.state === "cancelled"
          ? "interrupted"
          : "unknown";
  const usage = {
    inputTokens: row?.input_tokens ?? null,
    outputTokens: row?.output_tokens ?? null,
    cacheReadTokens: row?.cache_read_tokens ?? null,
    cacheWriteTokens: row?.cache_write_tokens ?? null,
    totalTokens: row?.total_tokens ?? null,
    provenance: row?.token_estimated === 1 ? "estimated" : "unknown",
    completeness,
    successfulRecords: rows.length,
  };
  const geminiObservation = traces.length ? geminiUsages.get(id) : undefined;
  const geminiUsage = geminiObservation?.usage ?? null;
  const isGemini = /\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/.test(trace?.path ?? "");
  // Raw Gemini observations are process-local. Without a single non-estimated row,
  // attribution is ambiguous; do not infer it from persisted counts alone.
  const reported = (field: keyof GeminiUsageMetadata) =>
    geminiObservation?.reported?.[field] && row?.token_estimated === 0 ? "reported" : "unknown";
  const direct = (stored: number | null | undefined, field: keyof GeminiUsageMetadata) => {
    const raw = geminiUsage?.[field];
    return raw != null && stored === raw ? reported(field) : "unknown";
  };
  const prompt = geminiUsage?.promptTokenCount;
  const cached = geminiUsage?.cachedContentTokenCount;
  const inputSource =
    reported("promptTokenCount") === "reported" &&
    reported("cachedContentTokenCount") === "reported" &&
    prompt != null &&
    cached != null &&
    cached <= prompt &&
    row?.input_tokens === prompt - cached
      ? "derived"
      : "unknown";
  const fieldProvenance = isGemini
    ? {
        "usage.inputTokens": inputSource,
        "usage.outputTokens": direct(row?.output_tokens, "candidatesTokenCount"),
        "usage.cacheReadTokens": direct(row?.cache_read_tokens, "cachedContentTokenCount"),
        "usage.cacheWriteTokens": "unknown",
        "usage.totalTokens": direct(row?.total_tokens, "totalTokenCount"),
        "geminiUsage.promptTokenCount": reported("promptTokenCount"),
        "geminiUsage.cachedContentTokenCount": reported("cachedContentTokenCount"),
        "geminiUsage.candidatesTokenCount": reported("candidatesTokenCount"),
        "geminiUsage.thoughtsTokenCount": reported("thoughtsTokenCount"),
        "geminiUsage.toolUsePromptTokenCount": reported("toolUsePromptTokenCount"),
        "geminiUsage.totalTokenCount": reported("totalTokenCount"),
      }
    : undefined;
  return {
    traces,
    attempts,
    totals,
    usage,
    contextProfile: traces.length ? (contextProfiles.get(id) ?? null) : null,
    geminiUsage,
    ...(fieldProvenance ? { fieldProvenance } : {}),
  };
}
