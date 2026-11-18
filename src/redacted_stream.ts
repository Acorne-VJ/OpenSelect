// Repair one observed provider defect without decoding or discarding redacted data.
// Existing event bytes are retained; when necessary only the top-level index digits change.
type Block = { output: number; redacted: boolean; split: boolean };
const encoder = new TextEncoder();
const fixedError = encoder.encode('event: error\ndata: {"type":"error","error":{"type":"api_error","message":"Unsupported upstream redacted thinking delta"}}\n\n');
const makeEvent = (event: string, value: object) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);

/** Locate the last top-level index value; JSON.parse uses the last duplicate key. */
function indexSpan(json: string): [number, number] | undefined {
  let depth = 0, found: [number, number] | undefined;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      const start = i++;
      while (i < json.length) {
        if (json[i] === "\\") { i += 2; continue; }
        if (json[i] === '"') break;
        i++;
      }
      if (depth !== 1) continue;
      let key: unknown;
      try { key = JSON.parse(json.slice(start, i + 1)); } catch { continue; }
      let p = i + 1;
      while (/\s/.test(json[p] ?? "") && p < json.length) p++;
      if (key !== "index" || json[p] !== ":") continue;
      p++;
      while (/\s/.test(json[p] ?? "") && p < json.length) p++;
      const match = /^(?:0|[1-9]\d*)/.exec(json.slice(p));
      if (match) found = [p, p + match[0].length];
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return found;
}

function parseFrame(bytes: Uint8Array): { root: Record<string, any>; text: string; positions: number[]; json: string } | undefined {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return; }
  const parts: string[] = [], positions: number[] = [];
  const lines = /([^\r\n]*)(?:\r\n|\r|\n)/g;
  for (const m of text.matchAll(lines)) {
    const line = m[1]!;
    const colon = line.indexOf(":");
    if ((colon < 0 ? line : line.slice(0, colon)) !== "data") continue;
    let begin = colon < 0 ? line.length : colon + 1;
    if (line[begin] === " ") begin++;
    if (parts.length) positions.push(-1);
    const part = line.slice(begin);
    parts.push(part);
    for (let i = 0; i < part.length; i++) positions.push(m.index! + begin + i);
  }
  if (!parts.length) return;
  const json = parts.join("\n");
  try {
    const root: unknown = JSON.parse(json);
    if (!root || typeof root !== "object" || Array.isArray(root)) return;
    return { root: root as Record<string, any>, text, positions, json };
  } catch { return; }
}

function changeIndex(frame: ReturnType<typeof parseFrame>, output: number): Uint8Array | undefined {
  if (!frame) return;
  const span = indexSpan(frame.json);
  if (!span) return;
  const start = frame.positions[span[0]], end = frame.positions[span[1] - 1];
  if (start == null || end == null || start < 0 || end - start !== span[1] - span[0] - 1) return;
  return encoder.encode(frame.text.slice(0, start) + output + frame.text.slice(end + 1));
}

/** Only use for the OpenDesign Anthropic SSE passthrough. */
export function normalizeRedactedThinkingStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const blocks = new Map<number, Block>(), used = new Set<number>();
  let next = 0, changed = false, failed = false;
  let buffer = new Uint8Array(4096), length = 0, scan = 0, lineStart = 0;
  const allocate = () => { while (used.has(next)) next++; const n = next++; used.add(n); return n; };
  const transform = (bytes: Uint8Array): Uint8Array[] => {
    const frame = parseFrame(bytes);
    if (!frame) return [bytes];
    const { root } = frame;
    const index = root.index;
    if (!Number.isSafeInteger(index) || index < 0) return [bytes];
    const type = root.type;
    if (type === "content_block_start") {
      const output = changed ? allocate() : index;
      used.add(output); next = Math.max(next, output + 1);
      const redacted = root.content_block?.type === "redacted_thinking";
      blocks.set(index, { output, redacted, split: false });
      if (output !== index) {
        const mapped = changeIndex(frame, output);
        if (!mapped) { failed = true; return [fixedError]; }
        return [mapped];
      }
      return [bytes];
    }
    const block = blocks.get(index);
    if (!block) return [bytes];
    if (type === "content_block_delta" && block.redacted && !block.split) {
      const delta = root.delta;
      const valid = delta && ((delta.type === "thinking_delta" && typeof delta.thinking === "string") || (delta.type === "signature_delta" && typeof delta.signature === "string"));
      if (!valid) { failed = true; return [fixedError]; }
      const original = block.output;
      block.output = allocate(); block.split = true; changed = true;
      const mapped = changeIndex(frame, block.output);
      if (!mapped) { failed = true; return [fixedError]; }
      return [makeEvent("content_block_stop", { type: "content_block_stop", index: original }), makeEvent("content_block_start", { type: "content_block_start", index: block.output, content_block: { type: "thinking", thinking: "", signature: "" } }), mapped];
    }
    if (type === "content_block_delta" && block.redacted && block.split) {
      const d = root.delta;
      if (!d || !((d.type === "thinking_delta" && typeof d.thinking === "string") || (d.type === "signature_delta" && typeof d.signature === "string"))) { failed = true; return [fixedError]; }
    }
    if (type === "content_block_stop") blocks.delete(index);
    if (block.output !== index) {
      const mapped = changeIndex(frame, block.output);
      if (!mapped) { failed = true; return [fixedError]; }
      return [mapped];
    }
    return [bytes];
  };
  const append = (chunk: Uint8Array) => {
    if (length + chunk.length > buffer.length) {
      const grown = new Uint8Array(Math.max(length + chunk.length, buffer.length * 2));
      grown.set(buffer.subarray(0, length)); buffer = grown;
    }
    buffer.set(chunk, length); length += chunk.length;
  };
  const drain = (controller: ReadableStreamDefaultController<Uint8Array>, final: boolean): boolean => {
    let consumed = 0, emitted = false;
    while (scan < length) {
      const c = buffer[scan];
      if (c !== 10 && c !== 13) { scan++; continue; }
      if (c === 13 && scan + 1 === length && !final) break;
      const end = scan + (c === 13 && buffer[scan + 1] === 10 ? 2 : 1);
      if (scan === lineStart) {
        for (const chunk of transform(buffer.slice(consumed, end))) controller.enqueue(chunk);
        emitted = true;
        consumed = end;
        if (failed) break;
      }
      lineStart = end; scan = end;
    }
    if (consumed) { buffer.copyWithin(0, consumed, length); length -= consumed; scan -= consumed; lineStart -= consumed; }
    if (length > 1024 * 1024) { failed = true; controller.enqueue(fixedError); }
    if (final && length && !failed) { controller.enqueue(buffer.slice(0, length)); emitted = true; }
    return emitted;
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (true) {
          const item = await reader.read();
          if (item.done) { drain(controller, true); controller.close(); return; }
          append(item.value);
          const emitted = drain(controller, false);
          if (failed) { await reader.cancel(); controller.close(); return; }
          if (emitted) return;
        }
      } catch (error) { controller.error(error); }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}
