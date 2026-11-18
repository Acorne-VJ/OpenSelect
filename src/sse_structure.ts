// Bounded, privacy-preserving observation only: no upstream strings are retained in records.
const EVENTS = new Set(["message_start", "message_delta", "message_stop", "content_block_start", "content_block_delta", "content_block_stop", "ping", "error"]);
const BLOCKS = new Set(["text", "thinking", "redacted_thinking", "tool_use", "server_tool_use"]);
const DELTAS = new Set(["text_delta", "thinking_delta", "signature_delta", "input_json_delta", "citations_delta"]);
type StructureError = "INVALID_JSON" | "MISSING_INDEX" | "MISSING_BLOCK_TYPE" | "MISSING_DELTA_TYPE" | "MISSING_DELTA_FIELD" | "INDEX_NOT_STARTED" | "BLOCK_DELTA_MISMATCH";
export interface SseStructureRecord {
  event: string;
  sseEvent: string;
  byteLength: number;
  index?: number;
  blockType?: string;
  deltaType?: string;
  redactedDataPresent?: boolean;
  redactedDataType?: "missing" | "string" | "null" | "other";
  redactedDataBytes?: number;
  thinkingPresent?: boolean;
  thinkingType?: "missing" | "string" | "null" | "other";
  thinkingBytes?: number;
  signaturePresent?: boolean;
  signatureType?: "missing" | "string" | "null" | "other";
  signatureBytes?: number;
  error?: StructureError;
}
export interface SseStructureObserver { feed(chunk: Uint8Array): void; finish(): void }
const safe = (value: unknown, allowed: Set<string>): string => typeof value === "string" && allowed.has(value) ? value : "unknown";
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function createSseStructureObserver(sink: (record: SseStructureRecord) => void): SseStructureObserver {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const records: SseStructureRecord[] = [];
  const blocks = new Map<number, string>();
  let tracking = true, buffer = "", data: string[] = [], eventName = "", size = 0, dropping = false, done = false;
  const maxEvent = 256 * 1024;
  const keep = (record: SseStructureRecord) => { if (records.length === 64) records.shift(); records.push(record); };
  const dispatch = () => {
    if (!dropping && data.length) {
      const payload = data.join("\n");
      if (payload !== "[DONE]") {
        let root: Record<string, unknown> | undefined;
        try { root = object(JSON.parse(payload)); } catch { /* fixed diagnostic below */ }
        const event = safe(root?.type, EVENTS);
        const record: SseStructureRecord = { event, sseEvent: safe(eventName, EVENTS), byteLength: size };
        if (!root) record.error = "INVALID_JSON";
        const isBlockEvent = event === "content_block_start" || event === "content_block_delta" || event === "content_block_stop";
        const index = root?.index;
        if (isBlockEvent) {
          if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) record.error = "MISSING_INDEX";
          else {
            record.index = index;
            if (event === "content_block_start") {
              const block = object(root?.content_block);
              record.blockType = safe(block?.type, BLOCKS);
              if (record.blockType === "redacted_thinking") {
                const present = Object.hasOwn(block ?? {}, "data");
                record.redactedDataPresent = present;
                record.redactedDataType = !present ? "missing" : typeof block?.data === "string" ? "string" : block?.data === null ? "null" : "other";
                if (typeof block?.data === "string") record.redactedDataBytes = encoder.encode(block.data).byteLength;
                for (const name of ["thinking", "signature"] as const) {
                  const exists = Object.hasOwn(block ?? {}, name);
                  const value = block?.[name];
                  record[`${name}Present`] = exists;
                  record[`${name}Type`] = !exists ? "missing" : typeof value === "string" ? "string" : value === null ? "null" : "other";
                  if (typeof value === "string") record[`${name}Bytes`] = encoder.encode(value).byteLength;
                }
              }
              if (typeof block?.type !== "string") record.error = "MISSING_BLOCK_TYPE";
              if (blocks.size < 256 || blocks.has(index)) blocks.set(index, record.blockType);
              else tracking = false;
            } else {
              const blockType = blocks.get(index);
              if (blockType) record.blockType = blockType;
              else if (tracking) record.error = "INDEX_NOT_STARTED";
              if (event === "content_block_stop") blocks.delete(index);
              else {
                const delta = object(root?.delta);
                record.deltaType = safe(delta?.type, DELTAS);
                if (typeof delta?.type !== "string") record.error ??= "MISSING_DELTA_TYPE";
                const field = record.deltaType === "text_delta" ? "text" : record.deltaType === "input_json_delta" ? "partial_json" : record.deltaType === "thinking_delta" ? "thinking" : record.deltaType === "signature_delta" ? "signature" : undefined;
                const compatible = record.deltaType === "text_delta" ? ["text"] : record.deltaType === "input_json_delta" ? ["tool_use", "server_tool_use"] : record.deltaType === "thinking_delta" || record.deltaType === "signature_delta" ? ["thinking"] : undefined;
                if (blockType && blockType !== "unknown" && compatible && !compatible.includes(blockType)) record.error ??= "BLOCK_DELTA_MISMATCH";
                if (field && typeof delta?.[field] !== "string") record.error ??= "MISSING_DELTA_FIELD";
              }
            }
          }
        }
        keep(record);
      }
    }
    data = []; eventName = ""; size = 0; dropping = false;
  };
  const line = (value: string, newlineBytes: number) => {
    if (!value) { if (!dropping) size += newlineBytes; dispatch(); return; }
    if (dropping) return;
    size += encoder.encode(value).byteLength + newlineBytes;
    if (size > maxEvent) { dropping = true; data = []; return; }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0, colon);
    let content = colon < 0 ? "" : value.slice(colon + 1);
    if (content.startsWith(" ")) content = content.slice(1);
    if (field === "data") data.push(content);
    else if (field === "event") eventName = content;
  };
  const consume = (text: string, final = false) => {
    buffer += text;
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const ch = buffer.charCodeAt(i);
      if (ch !== 10 && ch !== 13) continue;
      if (ch === 13 && i === buffer.length - 1 && !final) break;
      const crlf = ch === 13 && buffer.charCodeAt(i + 1) === 10;
      line(buffer.slice(start, i), crlf ? 2 : 1);
      if (crlf) i++;
      start = i + 1;
    }
    buffer = buffer.slice(start);
    if (buffer.length > maxEvent) { buffer = ""; dropping = true; data = []; }
  };
  return {
    feed(chunk) { if (!done) consume(decoder.decode(chunk, { stream: true })); },
    finish() {
      if (done) return;
      done = true;
      consume(decoder.decode(), true);
      // SSE dispatch requires a blank line; incomplete events are not invented.
      for (const record of records) { try { sink(record); } catch { /* telemetry cannot affect stream */ } }
    },
  };
}
