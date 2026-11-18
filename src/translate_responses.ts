/**
 * Anthropic Messages ⇄ OpenAI Responses 协议互转（ChatGPT 订阅 / Codex 后端用）。
 * 参考：CLIProxyAPI internal/translator/codex/claude（见 docs/OpenAI-ChatGPT登录接入.md）。
 *
 * 请求：system → instructions；messages 内嵌 system → developer 消息；
 *   user 文本/图片 → message(input_text/input_image)；tool_result → function_call_output（图片另附 user 消息）；
 *   assistant 文本 → message(output_text)；tool_use → function_call；不支持的 thinking 历史明确拒绝。
 *   tools → 扁平 function；工具名超过 64 字符时缩短，响应里还原。
 * 响应：reasoning 摘要 → thinking 块；output_text → text 块；function_call → tool_use 块；
 *   usage input 含缓存 → 拆成 input_tokens + cache_read_input_tokens。
 */
import { createHash } from "node:crypto";

type Rec = Record<string, unknown>;
const MAX_TOOL_NAME = 64;

/** Messages history contains content this Responses adapter cannot preserve. */
export class UnsupportedResponsesContentError extends Error {
  readonly code = "openselect_unsupported_content_block";

  constructor() {
    super("Unsupported thinking history or content block: cannot preserve it in Responses translation.");
    this.name = "UnsupportedResponsesContentError";
  }

  toAnthropicError(): Record<string, unknown> {
    return { type: "error", error: { type: "invalid_request_error", code: this.code, message: this.message } };
  }
}

function isTextBlock(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const block = value as Rec;
  return block.type === "text" && typeof block.text === "string";
}

function assertTextContent(content: unknown): void {
  if (content == null || typeof content === "string") return;
  if (!Array.isArray(content) || !content.every(isTextBlock)) throw new UnsupportedResponsesContentError();
}

function assertImageSource(block: Rec): void {
  const source = block.source;
  if (source === null || typeof source !== "object" || Array.isArray(source)) throw new UnsupportedResponsesContentError();
  const src = source as Rec;
  if (src.type === "url" && typeof src.url === "string") return;
  if (src.type === "base64" && typeof src.data === "string" && (src.media_type == null || typeof src.media_type === "string")) return;
  throw new UnsupportedResponsesContentError();
}

/** 校验转换器实际支持的内容；不读取工具参数、不改写输入。 */
function assertResponsesContentSupported(input: Rec): void {
  assertTextContent(input.system);
  if (input.messages == null) return;
  if (!Array.isArray(input.messages)) throw new UnsupportedResponsesContentError();
  for (const message of input.messages) {
    if (message === null || typeof message !== "object" || Array.isArray(message)) throw new UnsupportedResponsesContentError();
    const { role, content } = message as Rec;
    if (role !== "user" && role !== "assistant" && role !== "system") throw new UnsupportedResponsesContentError();
    if (role === "system") {
      assertTextContent(content);
      continue;
    }
    if (content == null || typeof content === "string") continue;
    if (!Array.isArray(content)) throw new UnsupportedResponsesContentError();
    for (const value of content) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) throw new UnsupportedResponsesContentError();
      const block = value as Rec;
      if (isTextBlock(block)) continue;
      if (role === "user" && block.type === "image") {
        assertImageSource(block);
        continue;
      }
      if (role === "assistant" && block.type === "tool_use") continue;
      if (role === "user" && block.type === "tool_result") {
        if (Array.isArray(block.content)) {
          for (const result of block.content) {
            if (isTextBlock(result)) continue;
            if (result !== null && typeof result === "object" && !Array.isArray(result) && (result as Rec).type === "image") {
              assertImageSource(result as Rec);
              continue;
            }
            throw new UnsupportedResponsesContentError();
          }
        }
        continue;
      }
      throw new UnsupportedResponsesContentError();
    }
  }
}

/** 供选路按 Responses 实际转换能力筛选；model 暂不改变该适配器的内容支持范围。 */
export function canTranslateAnthropicToResponses(input: Record<string, unknown>, model: string): boolean {
  try {
    assertResponsesContentSupported(input);
    return true;
  } catch (error) {
    if (error instanceof UnsupportedResponsesContentError) return false;
    throw error;
  }
}

/** 工具名超长时缩短为「前缀_哈希」，保证同名映射稳定。 */
export function shortToolName(name: string): string {
  if (name.length <= MAX_TOOL_NAME) return name;
  const h = createHash("sha256").update(name).digest("hex").slice(0, 8);
  return `${name.slice(0, MAX_TOOL_NAME - 9)}_${h}`;
}

function imageUrl(src: Rec): string {
  return src.type === "url" ? String(src.url ?? "") : `data:${String(src.media_type ?? "image/png")};base64,${String(src.data ?? "")}`;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Rec[]).filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n\n");
}

export interface AnthropicToResponses {
  body: Rec;
  stream: boolean;
  /** 缩短后的工具名 → 原名 */
  toolNames: Record<string, string>;
}

export function anthropicToResponses(input: Rec): AnthropicToResponses {
  assertResponsesContentSupported(input);
  const items: Rec[] = [];
  const toolNames: Record<string, string> = {};
  const tool = (name: string) => {
    const s = shortToolName(name);
    if (s !== name) toolNames[s] = name;
    return s;
  };

  for (const m of Array.isArray(input.messages) ? (input.messages as Rec[]) : []) {
    const role = m?.role === "assistant" ? "assistant" : m?.role === "system" ? "system" : "user";
    if (role === "system") {
      const t = textOf(m.content);
      if (t.trim()) items.push({ type: "message", role: "developer", content: [{ type: "input_text", text: t }] });
      continue;
    }
    const blocks: Rec[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? (m.content as Rec[]) : [];
    let parts: Rec[] = [];
    const flush = () => {
      if (parts.length) items.push({ type: "message", role, content: parts });
      parts = [];
    };
    for (const b of blocks) {
      if (b?.type === "text" && typeof b.text === "string") {
        if (b.text) parts.push({ type: role === "assistant" ? "output_text" : "input_text", text: b.text });
      } else if (b?.type === "image" && role === "user") {
        parts.push({ type: "input_image", image_url: imageUrl((b.source ?? {}) as Rec) });
      } else if (b?.type === "tool_use" && role === "assistant") {
        flush();
        items.push({ type: "function_call", call_id: String(b.id ?? ""), name: tool(String(b.name ?? "")), arguments: JSON.stringify(b.input ?? {}) });
      } else if (b?.type === "tool_result" && role === "user") {
        flush();
        const c = b.content;
        const images = Array.isArray(c) ? (c as Rec[]).filter((x) => x?.type === "image").map((x) => imageUrl((x.source ?? {}) as Rec)) : [];
        const text = typeof c === "string" ? c : Array.isArray(c) ? textOf(c) : c == null ? "" : JSON.stringify(c);
        items.push({ type: "function_call_output", call_id: String(b.tool_use_id ?? ""), output: b.is_error ? `[error] ${text}` : text });
        if (images.length) items.push({ type: "message", role: "user", content: images.map((u) => ({ type: "input_image", image_url: u })) });
      }
    }
    flush();
  }

  const body: Rec = { input: items, instructions: textOf(input.system), parallel_tool_calls: true };
  if (Array.isArray(input.tools) && input.tools.length) {
    const tools = (input.tools as Rec[])
      .filter((t) => t?.name && t?.input_schema)
      .map((t) => ({ type: "function", name: tool(String(t.name)), description: t.description ?? "", parameters: t.input_schema, strict: false }));
    if (tools.length) body.tools = tools;
  }
  const tc = input.tool_choice as Rec | undefined;
  if (tc?.type === "auto") body.tool_choice = "auto";
  else if (tc?.type === "any") body.tool_choice = "required";
  else if (tc?.type === "none") body.tool_choice = "none";
  else if (tc?.type === "tool" && tc.name) body.tool_choice = { type: "function", name: tool(String(tc.name)) };
  if (tc?.disable_parallel_tool_use === true) body.parallel_tool_calls = false;

  // 推理强度不跟客户端的 Anthropic effort 走（各 GPT 模型支持的取值不同，传错会 400），用账号默认值。
  if ((input.thinking as { type?: string } | undefined)?.type === "disabled") body.reasoning = { effort: "low" };
  return { body, stream: input.stream === true, toolNames };
}

function anthropicUsage(u: Rec | undefined): Rec {
  const input = Number(u?.input_tokens ?? 0);
  const cached = Number((u?.input_tokens_details as Rec | undefined)?.cached_tokens ?? 0);
  return { input_tokens: Math.max(0, input - cached), cache_read_input_tokens: cached, output_tokens: Number(u?.output_tokens ?? 0) };
}

function stopReason(resp: Rec | undefined, hasTool: boolean): string {
  if (hasTool) return "tool_use";
  const reason = (resp?.incomplete_details as Rec | undefined)?.reason;
  return reason === "max_output_tokens" ? "max_tokens" : "end_turn";
}

function parseArgs(s: unknown): unknown {
  try {
    return JSON.parse(String(s || "{}"));
  } catch {
    return {};
  }
}

/** 非流式：Responses 的最终 response → Anthropic message。 */
export function responseToAnthropicMessage(resp: Rec, model: string, toolNames: Record<string, string> = {}): Rec {
  const content: Rec[] = [];
  let hasTool = false;
  for (const it of Array.isArray(resp.output) ? (resp.output as Rec[]) : []) {
    if (it.type === "reasoning") {
      const text = (Array.isArray(it.summary) ? (it.summary as Rec[]) : []).map((s) => String(s.text ?? "")).join("\n\n");
      if (text) content.push({ type: "thinking", thinking: text, signature: String(it.encrypted_content ?? "") });
    } else if (it.type === "message") {
      const text = (Array.isArray(it.content) ? (it.content as Rec[]) : []).filter((c) => c.type === "output_text").map((c) => String(c.text ?? "")).join("");
      if (text) content.push({ type: "text", text });
    } else if (it.type === "function_call") {
      hasTool = true;
      const name = String(it.name ?? "");
      content.push({ type: "tool_use", id: String(it.call_id ?? it.id ?? ""), name: toolNames[name] ?? name, input: parseArgs(it.arguments) });
    }
  }
  return {
    id: String(resp.id ?? "msg_openselect"),
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stopReason(resp, hasTool),
    stop_sequence: null,
    usage: anthropicUsage(resp.usage as Rec | undefined),
  };
}

/** 流式：Responses SSE → Anthropic SSE。 */
export class ResponsesToAnthropicSse {
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();
  private buf = "";
  private data: string[] = [];
  private started = false;
  private finished = false;
  private next = 0;
  private hasTool = false;
  /** output_index → { Anthropic 块序号, 类型, 是否收到过参数增量 } */
  private open = new Map<number, { index: number; kind: "text" | "thinking" | "tool"; gotArgs: boolean }>();

  constructor(private readonly model: string, private readonly toolNames: Record<string, string> = {}) {}

  private ev(type: string, data: Rec): Uint8Array {
    return this.enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private start(out: Uint8Array[], id = "msg_openselect"): void {
    if (this.started) return;
    this.started = true;
    out.push(this.ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model: this.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }));
  }

  private openBlock(out: Uint8Array[], oi: number, kind: "text" | "thinking" | "tool", block: Rec) {
    const cur = this.open.get(oi);
    if (cur) return cur;
    this.start(out);
    const b = { index: this.next++, kind, gotArgs: false };
    this.open.set(oi, b);
    out.push(this.ev("content_block_start", { type: "content_block_start", index: b.index, content_block: block }));
    return b;
  }

  private close(out: Uint8Array[], oi: number): void {
    const b = this.open.get(oi);
    if (!b) return;
    this.open.delete(oi);
    out.push(this.ev("content_block_stop", { type: "content_block_stop", index: b.index }));
  }

  private finish(out: Uint8Array[], resp: Rec | undefined): void {
    if (this.finished) return;
    this.start(out);
    for (const oi of [...this.open.keys()]) this.close(out, oi);
    this.finished = true;
    const usage = anthropicUsage(resp?.usage as Rec | undefined);
    out.push(this.ev("message_delta", { type: "message_delta", delta: { stop_reason: stopReason(resp, this.hasTool), stop_sequence: null }, usage }));
    out.push(this.ev("message_stop", { type: "message_stop" }));
  }

  private handle(ev: Rec, out: Uint8Array[]): void {
    const oi = Number(ev.output_index ?? 0);
    switch (ev.type) {
      case "response.created":
        this.start(out, String((ev.response as Rec | undefined)?.id ?? "msg_openselect"));
        break;
      case "response.output_item.added": {
        const it = (ev.item ?? {}) as Rec;
        if (it.type === "function_call") {
          this.hasTool = true;
          const name = String(it.name ?? "");
          this.openBlock(out, oi, "tool", { type: "tool_use", id: String(it.call_id ?? it.id ?? ""), name: this.toolNames[name] ?? name, input: {} });
        }
        break;
      }
      case "response.output_text.delta": {
        const b = this.openBlock(out, oi, "text", { type: "text", text: "" });
        out.push(this.ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "text_delta", text: String(ev.delta ?? "") } }));
        break;
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta": {
        const b = this.openBlock(out, oi, "thinking", { type: "thinking", thinking: "", signature: "" });
        out.push(this.ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "thinking_delta", thinking: String(ev.delta ?? "") } }));
        break;
      }
      case "response.reasoning_summary_part.done": {
        // 多段摘要之间补空行
        const b = this.open.get(oi);
        if (b?.kind === "thinking") out.push(this.ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "thinking_delta", thinking: "\n\n" } }));
        break;
      }
      case "response.function_call_arguments.delta": {
        const b = this.open.get(oi);
        if (b?.kind === "tool") {
          b.gotArgs = true;
          out.push(this.ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "input_json_delta", partial_json: String(ev.delta ?? "") } }));
        }
        break;
      }
      case "response.output_item.done": {
        const it = (ev.item ?? {}) as Rec;
        const b = this.open.get(oi);
        if (it.type === "function_call") {
          const tb = b ?? this.openBlock(out, oi, "tool", { type: "tool_use", id: String(it.call_id ?? ""), name: this.toolNames[String(it.name)] ?? String(it.name ?? ""), input: {} });
          this.hasTool = true;
          if (!tb.gotArgs && it.arguments) out.push(this.ev("content_block_delta", { type: "content_block_delta", index: tb.index, delta: { type: "input_json_delta", partial_json: String(it.arguments) } }));
        } else if (it.type === "reasoning" && b?.kind === "thinking" && it.encrypted_content) {
          out.push(this.ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "signature_delta", signature: String(it.encrypted_content) } }));
        }
        this.close(out, oi);
        break;
      }
      case "response.completed":
      case "response.incomplete":
        this.finish(out, ev.response as Rec | undefined);
        break;
      case "response.failed":
      case "error": {
        const err = ((ev.response as Rec | undefined)?.error ?? ev.error ?? ev) as Rec;
        this.start(out);
        out.push(this.ev("error", { type: "error", error: { type: "api_error", message: String(err.message ?? "ChatGPT 上游返回错误") } }));
        this.finished = true;
        break;
      }
    }
  }

  private fail(out: Uint8Array[], message: string): void {
    if (this.finished) return;
    this.start(out);
    out.push(this.ev("error", { type: "error", error: { type: "api_error", message } }));
    this.finished = true;
  }

  push(chunk: Uint8Array | string): Uint8Array[] {
    this.buf += typeof chunk === "string" ? chunk : this.dec.decode(chunk, { stream: true });
    const out: Uint8Array[] = [];
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).replace(/\r$/, "");
      this.buf = this.buf.slice(nl + 1);
      if (this.finished) continue;
      if (!line) {
        const data = this.data.join("\n");
        this.data = [];
        if (!data || data === "[DONE]") continue;
        let event: Rec;
        try {
          event = JSON.parse(data) as Rec;
        } catch {
          this.fail(out, "Unreadable upstream stream event");
          continue;
        }
        this.handle(event, out);
      } else if (line === "data" || line.startsWith("data:")) {
        const value = line === "data" ? "" : line.slice(5);
        this.data.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    return out;
  }

  /** 未收到终止事件时报告上游截断，不伪造成功。 */
  flush(): Uint8Array[] {
    const out = this.push(this.dec.decode());
    if (!this.finished) this.fail(out, "Upstream stream ended before completion");
    return out;
  }
}

export function responsesSseToAnthropicStream(source: ReadableStream<Uint8Array>, model: string, toolNames: Record<string, string> = {}): ReadableStream<Uint8Array> {
  const tr = new ResponsesToAnthropicSse(model, toolNames);
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            for (const b of tr.flush()) controller.enqueue(b);
            controller.close();
            return;
          }
          const out = tr.push(value);
          if (!out.length) continue;
          for (const b of out) controller.enqueue(b);
          return;
        }
      } catch (e) {
        for (const b of tr.flush()) controller.enqueue(b);
        controller.error(e);
      }
    },
    cancel(reason) {
      void reader.cancel(reason).catch(() => {});
    },
  });
}
