/** Privacy-preserving composition of one submitted request, not a conversation. */
export type ContextProtocol = "messages" | "chat_completions" | "responses" | "gemini";
type Role = "system" | "developer" | "user" | "assistant";
type MeasuredPart = Role | "toolCalls" | "toolResults" | "toolDefinitions";

interface TextPart {
  count: number;
  /** UTF-8 bytes of visible scalar values only; excludes JSON structure. */
  utf8Bytes: number;
  estimatedTokens: number;
}
interface UnestimatedPart {
  count: number;
  utf8Bytes: number;
  unmeasuredCount: number;
  estimatedTokens: null;
}

export interface ContextProfile {
  scope: "submitted_input_only";
  protocol: ContextProtocol;
  coverage: "visible_input_only" | "visible_input_with_server_reference";
  references: { previousResponse: boolean; conversation: boolean; cachedContent: boolean; itemReferences: number };
  parts: Record<MeasuredPart, TextPart> & {
    thinkingOpaque: UnestimatedPart & { encodedCharacters: number };
    unknown: UnestimatedPart;
    images: { count: number; utf8Bytes: null; encodedCharacters: number; unmeasuredCount: number; estimatedTokens: null };
  };
  estimate: {
    method: "utf8_value_bytes_div_4";
    estimated: true;
    utf8Bytes: number;
    tokens: number;
    excluded: readonly ["json_structure", "images", "thinkingOpaque", "unknown", "server_history", "unrecognized_fields"];
  };
  /** No authoritative provider bill is available from the submitted request. */
  billing: null;
}

type RecordValue = Record<string, unknown>;
const record = (v: unknown): RecordValue | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as RecordValue : null;
const hasReference = (v: unknown): boolean => typeof v === "string" ? v.length > 0 : v != null && typeof v === "object";
const scalarBytes = (v: string | number | boolean | null): number => Buffer.byteLength(v === null ? "null" : String(v), "utf8");

// Values are measured without serialization, storing values, reading signature
// fields, or building a second payload. Keys and JSON punctuation are excluded.
function valueBytes(value: unknown, omitType = false): number {
  const seen = new WeakSet<object>();
  function* children(v: object): Generator<unknown> {
    if (Array.isArray(v)) {
      for (const item of v) yield item;
    } else {
      const object = v as RecordValue;
      if (object.type === "redacted_thinking" || object.type === "reasoning" || object.type === "encrypted_content") return;
      for (const key in v) {
        if (!Object.prototype.hasOwnProperty.call(v, key)) continue;
        if (key === "signature" || key === "thoughtSignature" || key === "thought_signature" || key === "encrypted_content" || (omitType && key === "type")) continue;
        yield (v as RecordValue)[key];
      }
    }
  }
  function* initial(): Generator<unknown> { yield value; }
  const stack = [initial()];
  let bytes = 0;
  while (stack.length) {
    const item = stack[stack.length - 1]!.next();
    if (item.done) { stack.pop(); continue; }
    const v = item.value;
    if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) {
      bytes += scalarBytes(v);
    } else if (typeof v === "object" && !seen.has(v)) {
      seen.add(v);
      stack.push(children(v));
    }
  }
  return bytes;
}

/** Analyze known input shapes. Gemini here describes a shape, not endpoint support. */
export function analyzeContextProfile(input: unknown, protocol: ContextProtocol): ContextProfile {
  const root = record(input);
  if (!root) throw new Error("request body is not an object");
  const textPart = (): TextPart => ({ count: 0, utf8Bytes: 0, estimatedTokens: 0 });
  const parts: ContextProfile["parts"] = {
    system: textPart(), developer: textPart(), user: textPart(), assistant: textPart(),
    toolCalls: textPart(), toolResults: textPart(), toolDefinitions: textPart(),
    thinkingOpaque: { count: 0, utf8Bytes: 0, encodedCharacters: 0, unmeasuredCount: 0, estimatedTokens: null },
    unknown: { count: 0, utf8Bytes: 0, unmeasuredCount: 0, estimatedTokens: null },
    images: { count: 0, utf8Bytes: null, encodedCharacters: 0, unmeasuredCount: 0, estimatedTokens: null },
  };
  const references = {
    previousResponse: hasReference(root.previous_response_id),
    conversation: hasReference(root.conversation),
    cachedContent: hasReference(root.cachedContent) || hasReference(root.cached_content),
    itemReferences: 0,
  };
  const unknown = (value: unknown) => {
    parts.unknown.count++;
    if (value == null) parts.unknown.unmeasuredCount++;
    else parts.unknown.utf8Bytes += valueBytes(value, true);
  };
  const image = (v: RecordValue) => {
    parts.images.count++;
    // Encoded payload length is not pixel size or image token usage. URLs are not read.
    const source = record(v.source);
    const inline = record(v.inlineData) ?? record(v.inline_data);
    const data = source?.type === "base64" ? source.data : inline?.data;
    if (typeof data === "string") parts.images.encodedCharacters += data.length;
    parts.images.unmeasuredCount++;
  };
  const opaque = (v: RecordValue) => {
    parts.thinkingOpaque.count++;
    // Count ciphertext encoding characters only; do not decode it or read signatures.
    if (v.type === "redacted_thinking" && typeof v.data === "string") parts.thinkingOpaque.encodedCharacters += v.data.length;
    if (typeof v.thinking === "string") parts.thinkingOpaque.utf8Bytes += scalarBytes(v.thinking);
    else if (v.thought === true && typeof v.text === "string") parts.thinkingOpaque.utf8Bytes += scalarBytes(v.text);
    else parts.thinkingOpaque.unmeasuredCount++;
  };
  const addText = (part: MeasuredPart, value: unknown) => { parts[part].utf8Bytes += valueBytes(value); };

  // Content blocks are classified, not rewritten. A tool-result block remains a
  // single result even when it contains multiple text/image blocks.
  const content = (value: unknown, part: MeasuredPart): void => {
    if (typeof value === "string") { addText(part, value); return; }
    if (value == null) return;
    if (Array.isArray(value)) {
      for (const block of value) content(block, part);
      return;
    }
    const b = record(value);
    if (!b) { unknown(value); return; }
    if ("thoughtSignature" in b || "thought_signature" in b) {
      parts.thinkingOpaque.count++;
      parts.thinkingOpaque.unmeasuredCount++;
    }
    const type = b.type;
    if ((type === "text" || type === "input_text" || type === "output_text") && typeof b.text === "string") {
      addText(part, b.text);
    } else if (b.thought === true && typeof b.text === "string") {
      opaque(b);
    } else if (typeof b.text === "string" && type == null) {
      addText(part, b.text);
    } else if (type === "image" || type === "image_url" || type === "input_image" || b.inlineData != null || b.inline_data != null || b.fileData != null || b.file_data != null) {
      image(b);
    } else if (type === "thinking" || type === "redacted_thinking" || type === "reasoning" || type === "encrypted_content") {
      opaque(b);
    } else if (type === "tool_use" || type === "function_call" || b.functionCall != null || b.function_call != null) {
      parts.toolCalls.count++;
      const fn = record(b.functionCall) ?? record(b.function_call);
      addText("toolCalls", fn ? (fn.args ?? fn.arguments) : (b.input ?? b.arguments));
    } else if (type === "tool_result" || type === "function_call_output" || b.functionResponse != null || b.function_response != null) {
      parts.toolResults.count++;
      const fn = record(b.functionResponse) ?? record(b.function_response);
      const output = fn ? fn.response : (b.content ?? b.output);
      // Untyped JSON objects are valid tool results, not unknown content blocks.
      if (record(output) && !("type" in (output as RecordValue))) addText("toolResults", output);
      else content(output, "toolResults");
    } else if (type === "item_reference") {
      references.itemReferences++;
    } else {
      unknown(b);
    }
  };

  const message = (value: unknown, gemini = false): void => {
    const m = record(value);
    if (!m) { unknown(value); return; }
    if (m.type === "item_reference" || m.type === "function_call" || m.type === "function_call_output" || m.type === "reasoning") {
      content(m, "user");
      return;
    }
    const role = gemini && m.role === "model" ? "assistant" : m.role;
    if (role === "tool" || role === "function") {
      parts.toolResults.count++;
      if (record(m.content) && !("type" in (m.content as RecordValue))) addText("toolResults", m.content);
      else content(m.content, "toolResults");
      return;
    }
    if (role !== "system" && role !== "developer" && role !== "user" && role !== "assistant") { unknown(m); return; }
    parts[role].count++;
    content(gemini ? m.parts : m.content, role);
    if (typeof m.reasoning_content === "string") opaque({ thinking: m.reasoning_content });
    if (Array.isArray(m.tool_calls)) {
      for (const raw of m.tool_calls) {
        const fn = record(record(raw)?.function);
        parts.toolCalls.count++;
        addText("toolCalls", fn?.arguments);
      }
    }
    if (record(m.function_call)) {
      parts.toolCalls.count++;
      addText("toolCalls", record(m.function_call)?.arguments);
    }
  };

  if (Array.isArray(root.tools)) {
    for (const tool of root.tools) { parts.toolDefinitions.count++; addText("toolDefinitions", tool); }
  }
  if (protocol === "gemini") {
    const system = record(root.systemInstruction) ?? record(root.system_instruction);
    if (system) { parts.system.count++; content(system.parts, "system"); }
    if (Array.isArray(root.contents)) for (const item of root.contents) message(item, true);
  } else if (protocol === "responses") {
    if (typeof root.instructions === "string") { parts.system.count++; content(root.instructions, "system"); }
    if (typeof root.input === "string") { parts.user.count++; content(root.input, "user"); }
    else if (Array.isArray(root.input)) for (const item of root.input) message(item);
  } else {
    if (root.system != null) { parts.system.count++; content(root.system, "system"); }
    if (Array.isArray(root.messages)) for (const item of root.messages) message(item);
  }

  const measured: MeasuredPart[] = ["system", "developer", "user", "assistant", "toolCalls", "toolResults", "toolDefinitions"];
  let utf8Bytes = 0;
  for (const name of measured) {
    const p = parts[name];
    p.estimatedTokens = Math.ceil(p.utf8Bytes / 4);
    utf8Bytes += p.utf8Bytes;
  }
  return {
    scope: "submitted_input_only", protocol,
    coverage: references.previousResponse || references.conversation || references.cachedContent || references.itemReferences > 0
      ? "visible_input_with_server_reference" : "visible_input_only",
    references, parts,
    estimate: { method: "utf8_value_bytes_div_4", estimated: true, utf8Bytes, tokens: Math.ceil(utf8Bytes / 4),
      excluded: ["json_structure", "images", "thinkingOpaque", "unknown", "server_history", "unrecognized_fields"] },
    billing: null,
  };
}
