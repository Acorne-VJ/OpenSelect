import { describe, expect, test } from "bun:test";
import { anthropicToResponses, canTranslateAnthropicToResponses, responseToAnthropicMessage, ResponsesToAnthropicSse, shortToolName, UnsupportedResponsesContentError } from "../src/translate_responses";

const longName = "mcp__some_very_long_server_name__and_an_even_longer_tool_name_that_exceeds_limit";

describe("Anthropic → Responses 请求", () => {
  test("system、文本、图片、工具调用与结果都转换到位", () => {
    const r = anthropicToResponses({
      system: [{ type: "text", text: "你是助手", cache_control: { type: "ephemeral" } }],
      stream: true,
      messages: [
        { role: "user", content: [{ type: "text", text: "看图", cache_control: { type: "ephemeral" } }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] },
        { role: "assistant", content: [{ type: "text", text: "调用工具" }, { type: "tool_use", id: "call_1", name: longName, input: { a: 1 } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text: "结果", cache_control: { type: "ephemeral" } }] }] },
        { role: "system", content: [{ type: "text", text: "中途指令", cache_control: { type: "ephemeral" } }] },
      ],
      tools: [{ name: longName, description: "d", input_schema: { type: "object" } }],
      tool_choice: { type: "any" },
    });
    expect(r.stream).toBe(true);
    expect(r.body.instructions).toBe("你是助手");
    const short = shortToolName(longName);
    expect(short.length).toBeLessThanOrEqual(64);
    expect(r.toolNames[short]).toBe(longName);
    expect(r.body.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "看图" }, { type: "input_image", image_url: "data:image/png;base64,AAA" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "调用工具" }] },
      { type: "function_call", call_id: "call_1", name: short, arguments: '{"a":1}' },
      { type: "function_call_output", call_id: "call_1", output: "结果" },
      { type: "message", role: "developer", content: [{ type: "input_text", text: "中途指令" }] },
    ]);
    expect(r.body.tools).toEqual([{ type: "function", name: short, description: "d", parameters: { type: "object" }, strict: false }]);
    expect(r.body.tool_choice).toBe("required");
  });

  test("多轮工具、URL 图片和结构化工具结果按 Responses 现有能力保留", () => {
    const input = {
      system: [{ type: "text", text: "system" }],
      messages: [
        { role: "user", content: [{ type: "text", text: "look" }, { type: "image", source: { type: "url", url: "https://example.invalid/image.png" } }] },
        { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "Read", input: { path: "one" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text: "first" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] }] },
        { role: "assistant", content: [{ type: "tool_use", id: "call_2", name: "Read", input: { path: "two" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_2", content: { type: "json_data", value: "second" } }] },
      ],
    };
    const original = structuredClone(input);
    expect(canTranslateAnthropicToResponses(input, "gpt-5.5")).toBe(true);
    expect(canTranslateAnthropicToResponses(input, "deepseek")).toBe(true);
    expect(input).toEqual(original);
    expect(anthropicToResponses(input).body.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: "https://example.invalid/image.png" }] },
      { type: "function_call", call_id: "call_1", name: "Read", arguments: '{"path":"one"}' },
      { type: "function_call_output", call_id: "call_1", output: "first" },
      { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAA" }] },
      { type: "function_call", call_id: "call_2", name: "Read", arguments: '{"path":"two"}' },
      { type: "function_call_output", call_id: "call_2", output: '{"type":"json_data","value":"second"}' },
    ]);
    expect(input).toEqual(original);
  });

  const unsupportedCases = [
    { name: "用户混合文本及未知块", input: { messages: [{ role: "user", content: [{ type: "text", text: "before" }, { type: "document", secret: "do-not-leak" }] }] } },
    { name: "助手混合文本及未知块", input: { messages: [{ role: "assistant", content: [{ type: "text", text: "answer" }, { type: "future_block", value: "do-not-leak" }] }] } },
    { name: "多轮工具结果嵌套未知块", input: { messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "Read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c2", name: "Read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c2", content: [{ type: "text", text: "before" }, { type: "future_block", value: "do-not-leak" }] }] },
    ] } },
    { name: "顶层 system 混合未知块", input: { system: [{ type: "text", text: "system" }, { type: "document", data: "do-not-leak" }], messages: [] } },
    { name: "内嵌 system 混合未知块", input: { messages: [{ role: "system", content: [{ type: "text", text: "system" }, { type: "future_block", data: "do-not-leak" }] }] } },
    { name: "非数组顶层 system 内容块", input: { system: { type: "text", text: "do-not-leak" }, messages: [] } },
    { name: "工具结果嵌套不支持的图片来源", input: { messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "image", source: { type: "file", file_id: "do-not-leak" } }] }] }] } },
    { name: "不支持的消息角色", input: { messages: [{ role: "developer", content: "do-not-leak" }] } },
    { name: "不支持的图片来源", input: { messages: [{ role: "user", content: [{ type: "image", source: { type: "file", file_id: "do-not-leak" } }] }] } },
    { name: "助手图片块", input: { messages: [{ role: "assistant", content: [{ type: "image", source: { type: "url", url: "https://example.invalid/image.png" } }] }] } },
    { name: "用户工具调用块", input: { messages: [{ role: "user", content: [{ type: "tool_use", id: "c1", name: "Read", input: {} }] }] } },
    { name: "助手工具结果块", input: { messages: [{ role: "assistant", content: [{ type: "tool_result", tool_use_id: "c1", content: "result" }] }] } },
    { name: "非数组消息内容块", input: { messages: [{ role: "user", content: { type: "text", text: "do-not-leak" } }] } },
    { name: "非字符串文本块", input: { messages: [{ role: "user", content: [{ type: "text", text: { value: "do-not-leak" } }] }] } },
  ];
  for (const { name, input } of unsupportedCases) {
    test(`不支持块红测：${name} 必须拒绝且不修改历史`, () => {
      const original = structuredClone(input);
      expect(canTranslateAnthropicToResponses(input, "gpt-5.5")).toBe(false);
      expect(() => anthropicToResponses(input)).toThrow(UnsupportedResponsesContentError);
      expect(input).toEqual(original);
    });
  }

  for (const block of [{ type: "thinking", thinking: "private", signature: "opaque" }, { type: "redacted_thinking", data: "opaque" }]) {
    test(`多轮历史含 ${block.type} 时明确拒绝，不静默删除`, () => {
      const messages = [
        { role: "user", content: "first" },
        { role: "assistant", content: [block, { type: "text", text: "answer" }] },
        { role: "user", content: "continue" },
      ];
      expect(canTranslateAnthropicToResponses({ messages }, "gpt-5.5")).toBe(false);
      expect(() => anthropicToResponses({ messages })).toThrow(/unsupported.*thinking.*history/i);
      expect(() => anthropicToResponses({ messages })).toThrow(UnsupportedResponsesContentError);
    });
  }

  test("错误契约固定且不回显未知类型或内容", () => {
    const messages = [{ role: "user", content: [{ type: "sentinel-unknown-type", value: "sentinel-private-value" }] }];
    let caught: unknown;
    try {
      anthropicToResponses({ messages });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnsupportedResponsesContentError);
    const error = caught as UnsupportedResponsesContentError;
    expect(error.code).toBe("openselect_unsupported_content_block");
    expect(error.toAnthropicError()).toEqual({ type: "error", error: { type: "invalid_request_error", code: error.code, message: error.message } });
    expect(JSON.stringify(error.toAnthropicError())).not.toContain("sentinel-unknown-type");
    expect(JSON.stringify(error.toAnthropicError())).not.toContain("sentinel-private-value");
  });

  test("前置验证先于任何内容转换，纯检查不吞其他异常", () => {
    const unexpected = new Error("unexpected getter");
    const input = { messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "Read", input: { toJSON() { throw unexpected; } } }] },
      { role: "user", content: [{ type: "future_block", value: "private" }] },
    ] };
    expect(canTranslateAnthropicToResponses(input, "gpt-5.5")).toBe(false);
    expect(() => anthropicToResponses(input)).toThrow(UnsupportedResponsesContentError);
    const unrelated = { get system(): unknown { throw unexpected; }, messages: [] };
    expect(() => canTranslateAnthropicToResponses(unrelated, "gpt-5.5")).toThrow(unexpected);
  });

  test("短工具名不改，字符串内容当文本", () => {
    const r = anthropicToResponses({ messages: [{ role: "user", content: "hi" }], tools: [{ name: "Read", input_schema: {} }] });
    expect(r.toolNames).toEqual({});
    expect((r.body.tools as Array<{ name: string }>)[0]!.name).toBe("Read");
    expect(r.body.input).toEqual([{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }]);
  });
});

describe("Responses → Anthropic 响应", () => {
  test("非流式：推理摘要、文本、工具调用、缓存用量", () => {
    const m = responseToAnthropicMessage({
      id: "resp_1",
      output: [
        { type: "reasoning", summary: [{ type: "summary_text", text: "想" }], encrypted_content: "enc" },
        { type: "message", content: [{ type: "output_text", text: "好" }] },
        { type: "function_call", call_id: "c1", name: shortToolName(longName), arguments: '{"x":2}' },
      ],
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 7 },
    }, "chatgpt/gpt-5.5", { [shortToolName(longName)]: longName });
    expect(m.content).toEqual([
      { type: "thinking", thinking: "想", signature: "enc" },
      { type: "text", text: "好" },
      { type: "tool_use", id: "c1", name: longName, input: { x: 2 } },
    ]);
    expect(m.stop_reason).toBe("tool_use");
    expect(m.usage).toEqual({ input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 7 });
  });

  test("流式：事件顺序正确，工具参数逐段下发，结尾带用量", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const lines = [
      { type: "response.created", response: { id: "r1" } },
      { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "想" },
      { type: "response.output_item.done", output_index: 0, item: { type: "reasoning", encrypted_content: "enc" } },
      { type: "response.output_text.delta", output_index: 1, delta: "你" },
      { type: "response.output_text.delta", output_index: 1, delta: "好" },
      { type: "response.output_item.done", output_index: 1, item: { type: "message" } },
      { type: "response.output_item.added", output_index: 2, item: { type: "function_call", call_id: "c1", name: "Read" } },
      { type: "response.function_call_arguments.delta", output_index: 2, delta: '{"p":' },
      { type: "response.function_call_arguments.delta", output_index: 2, delta: '"a"}' },
      { type: "response.output_item.done", output_index: 2, item: { type: "function_call", call_id: "c1", name: "Read", arguments: '{"p":"a"}' } },
      { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 } } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    // 拆成两半，验证半行缓冲
    const half = Math.floor(lines.length / 2);
    const out = [...tr.push(lines.slice(0, half)), ...tr.push(lines.slice(half)), ...tr.flush()].map((b) => new TextDecoder().decode(b));
    const events = out.map((s) => JSON.parse(s.split("data: ")[1]!) as Record<string, any>);
    expect(events.map((e) => e.type)).toEqual([
      "message_start",
      "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop",
      "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop",
      "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop",
      "message_delta", "message_stop",
    ]);
    expect(events[3]!.delta).toEqual({ type: "signature_delta", signature: "enc" });
    expect(events[9]!.content_block).toEqual({ type: "tool_use", id: "c1", name: "Read", input: {} });
    expect(events[10]!.delta.partial_json + events[11]!.delta.partial_json).toBe('{"p":"a"}');
    expect(events[13]!.delta.stop_reason).toBe("tool_use");
    expect(events[13]!.usage.output_tokens).toBe(5);
  });

  for (const eol of ["\n", "\r\n"]) {
    test(`多行 SSE 数据合并并处理任意字节分块 ${JSON.stringify(eol)}`, () => {
      const tr = new ResponsesToAnthropicSse("m");
      const wire = [
        ': keepalive',
        'event: response.output_text.delta',
        'data: {"type":"response.output_text.delta",',
        'data: "output_index":0,"delta":"你好"}',
        '',
        'data: {"type":"response.completed","response":{}}',
        '', '',
      ].join(eol);
      const bytes = new TextEncoder().encode(wire);
      const out: Uint8Array[] = [];
      for (const byte of bytes) out.push(...tr.push(new Uint8Array([byte])));
      out.push(...tr.flush());
      const events = out.map((b) => JSON.parse(new TextDecoder().decode(b).split("data: ")[1]!) as Record<string, any>);
      expect(events.find((e) => e.type === "content_block_delta")?.delta.text).toBe("你好");
      expect(events.at(-1)?.type).toBe("message_stop");
    });
  }

  test("单行 SSE 的多字节字符跨字节块保持完整", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const bytes = new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"你好"}\n\ndata: {"type":"response.completed","response":{}}\n\n');
    const out: Uint8Array[] = [];
    for (const byte of bytes) out.push(...tr.push(new Uint8Array([byte])));
    out.push(...tr.flush());
    const events = out.map((b) => JSON.parse(new TextDecoder().decode(b).split("data: ")[1]!) as Record<string, any>);
    expect(events.find((e) => e.type === "content_block_delta")?.delta.text).toBe("你好");
  });

  test("上游错误不伪造成功结束", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const out = [...tr.push('data: {"type":"error","error":{"message":"upstream failed"}}\n\n'), ...tr.flush()].map((b) => new TextDecoder().decode(b));
    expect(out.some((s) => s.includes('upstream failed'))).toBe(true);
    expect(out.some((s) => s.includes('message_stop'))).toBe(false);
  });

  test("上游中途断开不伪造成功结束", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const out = [...tr.push('data: {"type":"response.output_text.delta","output_index":0,"delta":"x"}\n\n'), ...tr.flush()].map((b) => new TextDecoder().decode(b));
    expect(out.some((s) => s.includes('event: error'))).toBe(true);
    expect(out.some((s) => s.includes('message_stop'))).toBe(false);
  });

  test("格式错误的完整 SSE 事件明确报错", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const out = [...tr.push('data: not-json\n\ndata: {"type":"response.completed"}\n\n'), ...tr.flush()].map((b) => new TextDecoder().decode(b));
    expect(out.some((s) => s.includes('Unreadable upstream stream event'))).toBe(true);
    expect(out.some((s) => s.includes('message_stop'))).toBe(false);
  });

  test("截断 JSON 不伪造成功结束", () => {
    const tr = new ResponsesToAnthropicSse("m");
    const out = [...tr.push('data: {"type":"response.completed"'), ...tr.flush()].map((b) => new TextDecoder().decode(b));
    expect(out.some((s) => s.includes('event: error'))).toBe(true);
    expect(out.some((s) => s.includes('message_stop'))).toBe(false);
  });
});
