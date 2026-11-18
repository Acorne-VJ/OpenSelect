import {
  markTraceAnatomyObserved,
  type PayloadAnatomy,
  setActivePayloadAnatomy,
  type ToolAnatomyItem,
} from "./context_anatomy_carrier";
import { getDb } from "./db";
import { traceContext } from "./trace_context";

export type { PayloadAnatomy, ToolAnatomyItem };

export interface TurnWindowSlice {
  /** 固定底座：System 指令 + Tools 工具定义（轨迹模式下为首轮基线） */
  baseSystemAndToolsTokens: number;
  /** 最新 1 轮对话 Token */
  last1TurnTokens: number;
  /** 最近 3 轮对话累计 Token（含最新 1 轮） */
  last3TurnsTokens: number;
  /** 最近 5 轮对话累计 Token */
  last5TurnsTokens: number;
  /** 最近 10 轮对话累计 Token */
  last10TurnsTokens: number;
  /** 最近 20 轮对话累计 Token */
  last20TurnsTokens: number;
  /** 20 轮以前的陈旧历史尾巴 Token */
  olderThan20TurnsTokens: number;
}

export type CacheBustReason =
  | "none"
  | "account_switch"
  | "ttl_coffee_5_20m"
  | "ttl_expired"
  | "partial_prefix_mutation"
  | "no_cache_or_prefix"
  | "unreported";

export interface SingleRequestXRay {
  id: number;
  ts: number;
  client: string;
  provider: string;
  model: string;
  sourceMode: "payload_xray" | "trajectory";
  turnMode: "user_turn" | "agent_step";
  userTurns: number;
  stepTurns: number;
  effectiveTurns: number;
  messageCount: number | null;
  promptTokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheKnown: boolean;
  outputTokens: number;
  inputToOutputRatio: number;
  /** 本次请求相比上一轮真正新增的有效输入 */
  netNewTokens: number;
  /** 本次请求重发的历史旧上下文 */
  repeatedHistoryTokens: number;
  /** 历史旧上下文中未命中缓存、被迫按原价重算的浪费量（仅实报缓存子集） */
  cacheBustTokens: number;
  cacheBustReason: CacheBustReason;
  windows: TurnWindowSlice;
  /** 仅在 payload_xray 模式下提供报文内部角色与四大垃圾精确拆解 */
  payloadDetail: {
    systemTokens: number;
    toolsTokens: number;
    unusedToolsTokens: number;
    toolDefCount: number;
    usedToolCount: number;
    userTokens: number;
    assistantTokens: number;
    thinkingTokens: number;
    toolCallsTokens: number;
    toolResultsTokens: number;
    toolResultCount: number;
    duplicateTokens: number;
    duplicateBlockCount: number;
    bloatedToolTokens: number;
    bloatedToolCount: number;
    maxSingleToolTokens: number;
    noiseTokens: number;
    noiseBlockCount: number;
    cacheControlCount: number;
    totalGarbageTokens: number;
  } | null;
}

export interface DepthBucketRow {
  key: string;
  labelZh: string;
  labelEn: string;
  requests: number;
  avgPromptTokens: number;
  avgOutputTokens: number;
  bloatRatio: number;
  totalPromptTokens: number;
  repeatedShare: number;
  /** 仅在实报缓存子集上计算的真实缓存命中率；全为未上报记录时为 null */
  cacheHitShare: number | null;
  cacheBustTokens: number;
  avgWaitMs: number | null;
}

export interface CacheOffenderSlice {
  provider: string;
  model: string;
  client: string;
  requests: number;
  missTokens: number;
  avgHitRatio: number;
}

export interface CacheDeepDive {
  /** 第五层：实报子集覆盖率 vs 历史本地估算未报子集严格隔离 */
  coverage: {
    totalRequests: number;
    knownRequests: number;
    knownPromptTokens: number;
    knownCacheReadTokens: number;
    knownUncachedInputTokens: number;
    knownCacheWriteTokens: number;
    realHitShare: number | null;
    unreportedRequests: number;
    unreportedPromptTokens: number;
  };
  /** 第一层：命中完整度三段光谱（≥80% 高效命中 / 1%–79% 中段截断半命中 / 0% 零命中冷启动） */
  tiers: {
    highHitRequests: number;
    highHitCachedTokens: number;
    highHitTailDeltaTokens: number;
    partialHitRequests: number;
    partialHitCachedTokens: number;
    partialHitMissTokens: number;
    partialHitAvgRatio: number;
    partialTopOffenders: CacheOffenderSlice[];
    zeroHitRequests: number;
    zeroHitUncachedTokens: number;
  };
  /** 第二层：未命中与破缓存五维根因归因 */
  coldAndBustCauses: {
    firstTurnWarmupRequests: number;
    firstTurnWarmupTokens: number;
    ttlCoffeeBreak5to20mRequests: number;
    ttlCoffeeBreak5to20mTokens: number;
    ttlLongIdleOver20mRequests: number;
    ttlLongIdleOver20mTokens: number;
    accountSwitchCount: number;
    accountSwitchPenaltyTokens: number;
    avgTokensPerAccountSwitch: number;
    prefixMutationOrNoCacheRequests: number;
    prefixMutationOrNoCacheTokens: number;
  };
  /** 第三层：连续命中轮数寿命（Cache Streak） */
  streaks: {
    streakCount: number;
    avgStreakTurns: number;
    p90StreakTurns: number;
    maxStreakTurns: number;
  };
  /** 第四层：缓存写入附加税与回本线 */
  writeTax: {
    writeRequests: number;
    cacheWriteTokens: number;
    readToWriteRatio: number | null;
    zeroWriteTaxPromptShare: number;
    explicitBreakpointRequests: number;
  };
  fingerprintedRequests: number;
}

export interface ToolLeaderboardRow {
  key: string;
  kind: "mcp" | "builtin";
  requestsPresent: number;
  defCount: number;
  defTokens: number;
  unusedDefTokens: number;
  callCount: number;
  resultTokens: number;
  totalTokens: number;
  shareOfSampledPrompt: number;
  verdict: "zombie_mcp" | "unused_schema" | "result_hog" | "healthy";
}

export interface ThinkingWaitHotspot {
  provider: string;
  model: string;
  requests: number;
  over15sRequests: number;
  avgFirstContentMs: number;
  maxFirstContentMs: number;
}

export interface RetryCongestionHotspot {
  provider: string;
  model: string;
  requests: number;
  multiAttemptRequests: number;
  extraAttempts: number;
  http429Count: number;
  http402Count: number;
}

export interface ContextWasteReport {
  analyzedRequests: number;
  payloadProbedRequests: number;
  overview: {
    totalPromptTokens: number;
    totalOutputTokens: number;
    inputToOutputRatio: number;
    /** 真正新增的有效输入（首轮基线 + 每轮新增净增量） */
    trulyNewInputTokens: number;
    trulyNewShare: number;
    /** 跨请求反复重发的旧历史总量（含实报与未报缓存记录） */
    repeatedHistoryTokens: number;
    repeatedShare: number;
    /** 实报缓存子集的总输入与真实缓存命中率 */
    knownPromptTokens: number;
    knownCacheRequests: number;
    realKnownCacheHitShare: number | null;
    /** 历史本地估算 / 未报缓存子集（单独隔离，绝不混入破缓存浪费！） */
    unreportedCacheRequests: number;
    unreportedPromptTokens: number;
    unreportedRepeatTokens: number;
    /** 命中缓存的历史复读量（实报子集） */
    cachedRepeatTokens: number;
    cachedRepeatShare: number;
    /** 即便缓存打 1 折，复读老上下文依然白扣掉的全价当量 Token（0.1×） */
    cachedRepeatFullEquivTokens: number;
    /** 实报子集中：本是旧历史却未命中缓存、被迫按 100% 全价重算的真破缓存浪费量 */
    cacheBustWasteTokens: number;
    cacheBustShare: number;
    bustByAccountSwitchTokens: number;
    bustByTtlExpiryTokens: number;
    bustByCoffeeBreak5to20mTokens: number;
    bustByNoCacheOrPrefixTokens: number;
    /** 拖在 >20 轮长会话里反复陪跑的「20 轮前远古历史」总量 */
    ancientOver20TurnsTokens: number;
    ancientShareOfPrompt: number;
    over20TurnRequestCount: number;
    medianTurnDepth: number;
    p90TurnDepth: number;
    maxTurnDepth: number;
  };
  /** Prompt 缓存五层深度解剖（光谱 / 五维根因 / Streak 寿命 / 写入税 / 覆盖率隔离） */
  cacheDeepDive: CacheDeepDive;
  /** 全时段平均单次请求的轮次窗口剖面（只统计 ≥2 轮的多轮对话，避免单次短请求稀释长对话结构） */
  averageMultiTurnSlice: {
    sampleCount: number;
    avgPromptTokens: number;
    avgEffectiveTurns: number;
    windows: TurnWindowSlice;
  };
  /** 新探针已捕获请求的报文内部垃圾汇总 */
  payloadGarbageSummary: {
    sampledRequests: number;
    sampledPromptTokens: number;
    systemTokens: number;
    toolsTokens: number;
    unusedToolsTokens: number;
    toolResultsTokens: number;
    duplicateTokens: number;
    bloatedToolTokens: number;
    noiseTokens: number;
    totalGarbageTokens: number;
    garbageShare: number;
  };
  /** 工具与 MCP Server 吞金排行榜（精准定位零调用僵尸 MCP 与超长工具输出源头） */
  toolLeaderboard: {
    sampledRequests: number;
    totalToolSchemaTokens: number;
    totalUnusedSchemaTokens: number;
    totalToolResultTokens: number;
    tailGuardSavedTokens: number;
    tailGuardTriggeredRequests: number;
    items: ToolLeaderboardRow[];
  };
  /** 思考推理与首包预填充长等待剖析（同时覆盖全量历史计时与新探针历史思考块） */
  thinkingAndWaitAudit: {
    timedRequests: number;
    avgFirstContentMs: number;
    p90FirstContentMs: number;
    maxFirstContentMs: number;
    over15sWaitRequests: number;
    over60sWaitRequests: number;
    totalWaitHours: number;
    totalGenerationHours: number;
    waitShareOfTotalTime: number | null;
    historyThinkingTokens: number;
    historyThinkingShareOfAssistant: number | null;
    hotspots: ThinkingWaitHotspot[];
  };
  /** 429 拥堵 / 402 耗尽 / 跨号重试与破缓存归因链 */
  retryCongestionAudit: {
    totalRequests: number;
    multiAttemptRequests: number;
    extraAttempts: number;
    http429Count: number;
    http402Count: number;
    http5xxCount: number;
    totalRetryDelayMs: number;
    switchEvents: number;
    accountSwitchCacheBustTokens: number;
    hotspots: RetryCongestionHotspot[];
  };
  depthBuckets: DepthBucketRow[];
  /** 最近 30 条真实请求的单次解剖样本（前端支持逐条点击透视） */
  recentRequests: SingleRequestXRay[];
}

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;

const BLOATED_TOOL_THRESHOLD_TOKENS = 2_000;
const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;

/** CJK 与代码混合友好的轻量 Token 估算器（中/日/韩约 0.65 tok/字，ASCII/代码约 1 tok / 3.8 字符）。 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  const len = text.length;
  const step = len > 32_768 ? Math.ceil(len / 16_384) : 1;
  for (let i = 0; i < len; i += step) {
    if (text.charCodeAt(i) < 128) ascii += step;
    else nonAscii += step;
  }
  if (ascii + nonAscii > len) {
    const scale = len / (ascii + nonAscii);
    ascii *= scale;
    nonAscii *= scale;
  }
  return Math.max(1, Math.ceil(ascii / 3.8 + nonAscii * 0.65));
}

function estimateJsonValueTokens(val: unknown): number {
  if (val == null) return 0;
  if (typeof val === "string") return estimateTextTokens(val);
  if (typeof val === "number" || typeof val === "boolean") return 1;
  try {
    return estimateTextTokens(JSON.stringify(val));
  } catch {
    return 0;
  }
}

/** 64位双哈希（不可逆、零明文驻留），用于内容块去重与首轮对话指纹隔离。 */
function shortHash64(norm: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  const step = norm.length > 8192 ? Math.ceil(norm.length / 4096) : 1;
  for (let i = 0; i < norm.length; i += step) {
    const c = norm.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function fingerprintBlock(raw: string): string | null {
  const cleaned = raw.replace(REMINDER_RE, "").trim();
  if (cleaned.length < 160) return null;
  const norm = cleaned.replace(/\s+/g, " ");
  if (norm.length < 140) return null;
  return `${shortHash64(norm)}:${norm.length}`;
}

function detectProtocol(pathname: string): "messages" | "chat_completions" | "responses" | "gemini" | null {
  const clean = pathname.replace(/^\/v1(?:beta)?(?=\/)/, "");
  if (clean === "/messages") return "messages";
  if (clean === "/chat/completions") return "chat_completions";
  if (clean === "/responses") return "responses";
  if (/:(generateContent|streamGenerateContent)$/.test(pathname)) return "gemini";
  return null;
}

interface ParsedStepItem {
  isHumanUserStart: boolean;
  userTokens: number;
  assistantTokens: number;
  thinkingTokens: number;
  toolCallsTokens: number;
  toolResultsTokens: number;
  toolCallNames: string[];
  toolResultCount: number;
  bloatedToolTokens: number;
  bloatedToolCount: number;
  maxSingleToolTokens: number;
  duplicateTokens: number;
  duplicateBlockCount: number;
  noiseTokens: number;
  noiseBlockCount: number;
  errorToolTokens: number;
  errorToolCount: number;
}

/** 解剖单次请求 JSON 载荷结构（仅计算数值与不可逆短哈希，绝不留存任何用户文本或密钥）。 */
export function inspectRequestPayload(body: unknown, pathname: string): PayloadAnatomy | null {
  const root = asRec(body);
  if (!root) return null;
  const protocol = detectProtocol(pathname);
  if (!protocol) return null;

  const seenFingerprints = new Set<string>();
  let systemTokens = 0;
  let cacheControlCount = 0;
  let sysAnchorText = "";
  let firstUserAnchorText = "";

  const countCacheControls = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const el of v) countCacheControls(el);
      return;
    }
    const r = v as Rec;
    if (r.cache_control != null || r.cacheControl != null) cacheControlCount++;
  };

  const checkDuplicateAndNoise = (text: string): { dupTok: number; dupCnt: number; remTok: number; remCnt: number } => {
    if (!text) return { dupTok: 0, dupCnt: 0, remTok: 0, remCnt: 0 };
    let remTok = 0;
    let remCnt = 0;
    const matches = text.match(REMINDER_RE);
    if (matches) {
      for (const m of matches) {
        remCnt++;
        remTok += estimateTextTokens(m);
      }
    }
    let dupTok = 0;
    let dupCnt = 0;
    const wholeFp = fingerprintBlock(text);
    if (wholeFp) {
      if (seenFingerprints.has(wholeFp)) {
        dupCnt++;
        dupTok += estimateTextTokens(text.replace(REMINDER_RE, ""));
        return { dupTok, dupCnt, remTok, remCnt };
      }
      seenFingerprints.add(wholeFp);
    }
    if (text.length >= 900) {
      const chunks = text.split(/\n\s*\n/);
      if (chunks.length > 1 && chunks.length <= 120) {
        for (const ch of chunks) {
          if (ch.length < 260) continue;
          const cfp = fingerprintBlock(ch);
          if (!cfp) continue;
          if (seenFingerprints.has(cfp)) {
            dupCnt++;
            dupTok += estimateTextTokens(ch);
          } else {
            seenFingerprints.add(cfp);
          }
        }
      }
    }
    return { dupTok, dupCnt, remTok, remCnt };
  };

  // 1. System 提示词
  const extractScalarText = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map(extractScalarText).join("\n");
    const r = asRec(v);
    if (!r) return "";
    if (typeof r.text === "string") return r.text;
    if (typeof r.content === "string") return r.content;
    if (Array.isArray(r.parts)) return extractScalarText(r.parts);
    return "";
  };

  if (protocol === "gemini") {
    const sys = asRec(root.systemInstruction) ?? asRec(root.system_instruction);
    if (sys) {
      countCacheControls(sys.parts);
      const t = extractScalarText(sys.parts);
      sysAnchorText = t.slice(0, 1024);
      systemTokens += estimateTextTokens(t);
    }
  } else if (protocol === "responses") {
    if (typeof root.instructions === "string") {
      sysAnchorText = root.instructions.slice(0, 1024);
      systemTokens += estimateTextTokens(root.instructions);
    }
  } else if (root.system != null) {
    countCacheControls(root.system);
    const t = extractScalarText(root.system);
    sysAnchorText = t.slice(0, 1024);
    systemTokens += estimateTextTokens(t);
  }

  // 2. 扫描消息序列
  const rawItems: unknown[] =
    protocol === "gemini"
      ? Array.isArray(root.contents)
        ? root.contents
        : []
      : protocol === "responses"
        ? typeof root.input === "string"
          ? [{ role: "user", content: root.input }]
          : Array.isArray(root.input)
            ? root.input
            : []
        : Array.isArray(root.messages)
          ? root.messages
          : [];

  const parsedItems: ParsedStepItem[] = [];
  const usedTools = new Set<string>();
  const callIdToTool = new Map<string, string>();
  const toolStats = new Map<
    string,
    {
      kind: "mcp" | "builtin";
      defCount: number;
      defTokens: number;
      unusedDefTokens: number;
      callCount: number;
      resultTokens: number;
    }
  >();
  let messageCount = 0;

  const sanitizeToolKey = (raw: string): string => raw.replace(/[^A-Za-z0-9_.:/-]/g, "").slice(0, 56);
  const classifyToolGroup = (rawName: string): { key: string; kind: "mcp" | "builtin" } | null => {
    const clean = rawName.trim();
    if (!clean) return null;
    if (clean.startsWith("mcp__")) {
      const rest = clean.slice(5);
      const sep = rest.indexOf("__");
      const server = sep > 0 ? sanitizeToolKey(rest.slice(0, sep)) : sanitizeToolKey(rest);
      return server ? { key: `mcp:${server}`, kind: "mcp" } : null;
    }
    if (clean.startsWith("mcp_")) {
      const rest = clean.slice(4);
      const sep = rest.indexOf("_");
      const server = sep > 0 ? sanitizeToolKey(rest.slice(0, sep)) : sanitizeToolKey(rest);
      return server ? { key: `mcp:${server}`, kind: "mcp" } : null;
    }
    const safe = sanitizeToolKey(clean);
    return safe ? { key: safe, kind: "builtin" } : null;
  };
  const touchToolStat = (rawName: string) => {
    const g = classifyToolGroup(rawName);
    if (!g) return null;
    let st = toolStats.get(g.key);
    if (!st) {
      st = { kind: g.kind, defCount: 0, defTokens: 0, unusedDefTokens: 0, callCount: 0, resultTokens: 0 };
      toolStats.set(g.key, st);
    }
    return st;
  };

  for (const rawMsg of rawItems) {
    const m = asRec(rawMsg);
    if (!m) continue;
    messageCount++;
    countCacheControls(m);

    const item: ParsedStepItem = {
      isHumanUserStart: false,
      userTokens: 0,
      assistantTokens: 0,
      thinkingTokens: 0,
      toolCallsTokens: 0,
      toolResultsTokens: 0,
      toolCallNames: [],
      toolResultCount: 0,
      bloatedToolTokens: 0,
      bloatedToolCount: 0,
      maxSingleToolTokens: 0,
      duplicateTokens: 0,
      duplicateBlockCount: 0,
      noiseTokens: 0,
      noiseBlockCount: 0,
      errorToolTokens: 0,
      errorToolCount: 0,
    };

    const recordToolResultText = (txt: string, isErr: boolean, toolNameHint = "") => {
      const tok = estimateTextTokens(txt);
      item.toolResultCount++;
      item.toolResultsTokens += tok;
      if (toolNameHint) {
        const st = touchToolStat(toolNameHint);
        if (st) st.resultTokens += tok;
      }
      if (tok > item.maxSingleToolTokens) item.maxSingleToolTokens = tok;
      if (tok > BLOATED_TOOL_THRESHOLD_TOKENS) {
        item.bloatedToolCount++;
        item.bloatedToolTokens += tok - BLOATED_TOOL_THRESHOLD_TOKENS;
      }
      const dn = checkDuplicateAndNoise(txt);
      item.duplicateTokens += dn.dupTok;
      item.duplicateBlockCount += dn.dupCnt;
      item.noiseTokens += dn.remTok;
      item.noiseBlockCount += dn.remCnt;
      if (isErr) {
        item.errorToolCount++;
        item.errorToolTokens += tok;
      }
    };

    if (m.type === "function_call") {
      const name = typeof m.name === "string" ? m.name : "";
      if (name) {
        usedTools.add(name);
        item.toolCallNames.push(name);
        const st = touchToolStat(name);
        if (st) st.callCount++;
        if (typeof m.call_id === "string" && m.call_id) callIdToTool.set(m.call_id, name);
      }
      item.toolCallsTokens += estimateJsonValueTokens(m.arguments);
      parsedItems.push(item);
      continue;
    }
    if (m.type === "function_call_output") {
      const outTxt = typeof m.output === "string" ? m.output : JSON.stringify(m.output ?? "");
      const hint = typeof m.call_id === "string" ? (callIdToTool.get(m.call_id) ?? "") : "";
      recordToolResultText(outTxt, false, hint);
      parsedItems.push(item);
      continue;
    }
    if (m.type === "reasoning") {
      item.thinkingTokens += estimateJsonValueTokens(m.summary ?? m.content);
      parsedItems.push(item);
      continue;
    }

    const roleRaw = protocol === "gemini" && m.role === "model" ? "assistant" : m.role;
    if (roleRaw === "system" || roleRaw === "developer") {
      const sysTxt = extractScalarText(m.content);
      if (!sysAnchorText && sysTxt) sysAnchorText = sysTxt.slice(0, 1024);
      systemTokens += estimateTextTokens(sysTxt);
      continue;
    }
    if (roleRaw === "tool" || roleRaw === "function") {
      const outTxt =
        typeof m.content === "string" ? m.content : extractScalarText(m.content) || JSON.stringify(m.content ?? "");
      const hint =
        typeof m.name === "string" && m.name
          ? m.name
          : typeof m.tool_call_id === "string"
            ? (callIdToTool.get(m.tool_call_id) ?? "")
            : "";
      recordToolResultText(outTxt, false, hint);
      parsedItems.push(item);
      continue;
    }

    const isUser = roleRaw === "user";
    const blocksSource = protocol === "gemini" ? m.parts : m.content;
    let hasNonReminderUserText = false;

    const visitBlock = (blk: unknown) => {
      if (blk == null) return;
      if (typeof blk === "string") {
        const tok = estimateTextTokens(blk);
        const dn = checkDuplicateAndNoise(blk);
        item.duplicateTokens += dn.dupTok;
        item.duplicateBlockCount += dn.dupCnt;
        item.noiseTokens += dn.remTok;
        item.noiseBlockCount += dn.remCnt;
        if (isUser) {
          item.userTokens += tok;
          const cleanUsr = blk.replace(REMINDER_RE, "").trim();
          if (cleanUsr.length > 0) {
            hasNonReminderUserText = true;
            if (!firstUserAnchorText) firstUserAnchorText = cleanUsr.slice(0, 1024);
          }
        } else {
          item.assistantTokens += tok;
        }
        return;
      }
      if (Array.isArray(blk)) {
        for (const sub of blk) visitBlock(sub);
        return;
      }
      const b = asRec(blk);
      if (!b) return;
      if (b.cache_control != null || b.cacheControl != null) cacheControlCount++;
      const bType = b.type;
      if (bType === "tool_use" || bType === "function_call" || b.functionCall != null || b.function_call != null) {
        const fn = asRec(b.functionCall) ?? asRec(b.function_call);
        const name = typeof (fn?.name ?? b.name) === "string" ? String(fn?.name ?? b.name) : "";
        if (name) {
          usedTools.add(name);
          item.toolCallNames.push(name);
          const st = touchToolStat(name);
          if (st) st.callCount++;
          const cid = typeof b.id === "string" ? b.id : typeof b.call_id === "string" ? b.call_id : "";
          if (cid) callIdToTool.set(cid, name);
        }
        item.toolCallsTokens += estimateJsonValueTokens(fn ? (fn.args ?? fn.arguments) : (b.input ?? b.arguments));
      } else if (
        bType === "tool_result" ||
        bType === "function_call_output" ||
        b.functionResponse != null ||
        b.function_response != null
      ) {
        const fn = asRec(b.functionResponse) ?? asRec(b.function_response);
        const rawOut = fn ? fn.response : (b.content ?? b.output);
        const txt = typeof rawOut === "string" ? rawOut : extractScalarText(rawOut) || JSON.stringify(rawOut ?? "");
        const hint =
          typeof fn?.name === "string" && fn.name
            ? fn.name
            : typeof b.tool_use_id === "string"
              ? (callIdToTool.get(b.tool_use_id) ?? "")
              : typeof b.call_id === "string"
                ? (callIdToTool.get(b.call_id) ?? "")
                : "";
        recordToolResultText(txt, b.is_error === true, hint);
      } else if (bType === "thinking" || bType === "redacted_thinking" || b.thought === true) {
        const thTxt = typeof b.thinking === "string" ? b.thinking : typeof b.text === "string" ? b.text : "";
        item.thinkingTokens += thTxt ? estimateTextTokens(thTxt) : 64;
      } else if (typeof b.text === "string") {
        visitBlock(b.text);
      } else if (bType === "image" || bType === "image_url" || bType === "input_image" || b.inlineData != null) {
        if (isUser) {
          item.userTokens += 350;
          hasNonReminderUserText = true;
        } else {
          item.assistantTokens += 350;
        }
      }
    };

    visitBlock(blocksSource);
    if (typeof m.reasoning_content === "string") {
      item.thinkingTokens += estimateTextTokens(m.reasoning_content);
    }
    if (Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const tcRec = asRec(tc);
        const fn = asRec(tcRec?.function);
        const name = typeof fn?.name === "string" ? fn.name : "";
        if (name) {
          usedTools.add(name);
          item.toolCallNames.push(name);
          const st = touchToolStat(name);
          if (st) st.callCount++;
          if (typeof tcRec?.id === "string" && tcRec.id) callIdToTool.set(tcRec.id, name);
        }
        item.toolCallsTokens += estimateJsonValueTokens(fn?.arguments);
      }
    }
    if (isUser && hasNonReminderUserText && item.toolResultCount === 0) {
      item.isHumanUserStart = true;
    } else if (isUser && hasNonReminderUserText && parsedItems.length === 0) {
      item.isHumanUserStart = true;
    }
    parsedItems.push(item);
  }

  // 3. 工具定义与僵尸未用工具统计
  let toolDefCount = 0;
  let toolsTokens = 0;
  let unusedToolsTokens = 0;
  if (Array.isArray(root.tools)) {
    for (const rawTool of root.tools) {
      const tr = asRec(rawTool);
      if (!tr) continue;
      countCacheControls(tr);
      if (Array.isArray(tr.functionDeclarations)) {
        for (const fd of tr.functionDeclarations) {
          const fdr = asRec(fd);
          if (!fdr) continue;
          toolDefCount++;
          const tok = estimateJsonValueTokens(fdr);
          toolsTokens += tok;
          const tName = typeof fdr.name === "string" ? fdr.name : "";
          const isUnused = !tName || !usedTools.has(tName);
          if (isUnused) unusedToolsTokens += tok;
          const st = touchToolStat(tName || "anonymous_tool");
          if (st) {
            st.defCount++;
            st.defTokens += tok;
            if (isUnused) st.unusedDefTokens += tok;
          }
        }
        continue;
      }
      toolDefCount++;
      const tok = estimateJsonValueTokens(tr);
      toolsTokens += tok;
      const fn = asRec(tr.function);
      const tName = typeof (fn?.name ?? tr.name) === "string" ? String(fn?.name ?? tr.name) : "";
      const isUnused = !tName || !usedTools.has(tName);
      if (isUnused) unusedToolsTokens += tok;
      const st = touchToolStat(tName || "anonymous_tool");
      if (st) {
        st.defCount++;
        st.defTokens += tok;
        if (isUnused) st.unusedDefTokens += tok;
      }
    }
  }

  // 4. 聚合角色、垃圾与轮次分组
  let userTokens = 0;
  let assistantTokens = 0;
  let thinkingTokens = 0;
  let toolCallsTokens = 0;
  let toolResultsTokens = 0;
  let toolCallCount = 0;
  let toolResultCount = 0;
  let bloatedToolTokens = 0;
  let bloatedToolCount = 0;
  let maxSingleToolTokens = 0;
  let duplicateTokens = 0;
  let duplicateBlockCount = 0;
  let noiseTokens = 0;
  let noiseBlockCount = 0;

  const userTurnGroups: number[] = [];
  const stepTurnGroups: number[] = [];
  let curUserGroupTok = 0;
  let curStepGroupTok = 0;
  let lastWasAssistant = false;

  for (let idx = 0; idx < parsedItems.length; idx++) {
    const it = parsedItems[idx];
    if (!it) continue;
    const itemTok = it.userTokens + it.assistantTokens + it.thinkingTokens + it.toolCallsTokens + it.toolResultsTokens;
    userTokens += it.userTokens;
    assistantTokens += it.assistantTokens;
    thinkingTokens += it.thinkingTokens;
    toolCallsTokens += it.toolCallsTokens;
    toolResultsTokens += it.toolResultsTokens;
    toolCallCount += it.toolCallNames.length;
    toolResultCount += it.toolResultCount;
    bloatedToolTokens += it.bloatedToolTokens;
    bloatedToolCount += it.bloatedToolCount;
    if (it.maxSingleToolTokens > maxSingleToolTokens) maxSingleToolTokens = it.maxSingleToolTokens;
    duplicateTokens += it.duplicateTokens;
    duplicateBlockCount += it.duplicateBlockCount;
    noiseTokens += it.noiseTokens;
    noiseBlockCount += it.noiseBlockCount;
    if (idx < parsedItems.length - 1 && it.errorToolCount > 0) {
      noiseTokens += it.errorToolTokens;
      noiseBlockCount += it.errorToolCount;
    }

    if (it.isHumanUserStart && idx > 0 && curUserGroupTok > 0) {
      userTurnGroups.push(curUserGroupTok);
      curUserGroupTok = 0;
    }
    curUserGroupTok += itemTok;

    const isAssistantLike =
      it.assistantTokens + it.thinkingTokens + it.toolCallsTokens > 0 &&
      it.userTokens === 0 &&
      it.toolResultsTokens === 0;
    if (!isAssistantLike && lastWasAssistant && curStepGroupTok > 0) {
      stepTurnGroups.push(curStepGroupTok);
      curStepGroupTok = 0;
    }
    curStepGroupTok += itemTok;
    lastWasAssistant = isAssistantLike;
  }
  if (curUserGroupTok > 0) userTurnGroups.push(curUserGroupTok);
  if (curStepGroupTok > 0) stepTurnGroups.push(curStepGroupTok);

  const userTurns = Math.max(userTurnGroups.length, parsedItems.length > 0 ? 1 : 0);
  const stepTurns = Math.max(stepTurnGroups.length, userTurns);
  const useStepMode = userTurns < 4 && stepTurns > userTurns;
  const activeGroups = useStepMode ? stepTurnGroups : userTurnGroups;
  const sumTail = (n: number) => activeGroups.slice(-n).reduce((s, v) => s + v, 0);
  const olderThan20 = activeGroups.length > 20 ? activeGroups.slice(0, -20).reduce((s, v) => s + v, 0) : 0;

  const rawEstTotalTokens =
    systemTokens + toolsTokens + userTokens + assistantTokens + thinkingTokens + toolCallsTokens + toolResultsTokens;

  const fpAnchor = `${sysAnchorText.replace(REMINDER_RE, "").replace(/\s+/g, " ").trim().slice(0, 320)}||${firstUserAnchorText.replace(/\s+/g, " ").trim().slice(0, 320)}`;
  const conversationFp = firstUserAnchorText ? shortHash64(fpAnchor) : null;

  const topTools: ToolAnatomyItem[] = [...toolStats.entries()]
    .map(([key, v]) => ({ key, ...v }))
    .filter((t) => t.defTokens + t.resultTokens > 0)
    .sort((a, b) => b.defTokens + b.resultTokens - (a.defTokens + a.resultTokens))
    .slice(0, 12);

  return {
    protocol,
    conversationFp,
    cacheControlCount,
    userTurns,
    stepTurns,
    effectiveTurns: activeGroups.length,
    turnMode: useStepMode ? "agent_step" : "user_turn",
    messageCount,
    toolDefCount,
    usedToolCount: usedTools.size,
    toolCallCount,
    toolResultCount,
    bloatedToolCount,
    duplicateBlockCount,
    noiseBlockCount,
    maxSingleToolTokens,
    rawEstTotalTokens: Math.max(1, rawEstTotalTokens),
    systemTokens,
    toolsTokens,
    unusedToolsTokens,
    userTokens,
    assistantTokens,
    thinkingTokens,
    toolCallsTokens,
    toolResultsTokens,
    last1TurnTokens: sumTail(1),
    last3TurnsTokens: sumTail(3),
    last5TurnsTokens: sumTail(5),
    last10TurnsTokens: sumTail(10),
    last20TurnsTokens: sumTail(20),
    olderThan20TurnsTokens: olderThan20,
    duplicateTokens,
    bloatedToolTokens,
    noiseTokens,
    topTools,
    tailSavedTokens: 0,
  };
}

/** 在代理最外层捕获客户端原始请求结构画像；任何异常静默忽略，绝不影响真实转发。 */
export function observePayloadAnatomy(body: unknown, pathname: string): void {
  try {
    const trace = traceContext.getStore();
    if (!trace || !markTraceAnatomyObserved(trace)) return;
    const anatomy = inspectRequestPayload(body, pathname);
    if (anatomy) setActivePayloadAnatomy(trace, anatomy);
  } catch {
    /* telemetry never disrupts proxy traffic */
  }
}

interface ActiveTrack {
  ts: number;
  accountId: string;
  fp: string | null;
  prompt: number;
  out: number;
  lastCacheRead: number;
  baseTokens: number;
  stepDeltas: number[];
  turns: number;
  curStreak: number;
  touchedInRange: boolean;
}

interface StoredAnatomyRow {
  request_id: number;
  protocol: string;
  user_turns: number;
  step_turns: number;
  effective_turns: number;
  turn_mode: string;
  message_count: number;
  tool_def_count: number;
  used_tool_count: number;
  tool_call_count: number;
  tool_result_count: number;
  bloated_tool_count: number;
  duplicate_block_count: number;
  noise_block_count: number;
  max_single_tool_tokens: number;
  raw_est_total_tokens: number;
  system_tokens: number;
  tools_tokens: number;
  unused_tools_tokens: number;
  user_tokens: number;
  assistant_tokens: number;
  thinking_tokens: number;
  tool_calls_tokens: number;
  tool_results_tokens: number;
  last1_tokens: number;
  last3_tokens: number;
  last5_tokens: number;
  last10_tokens: number;
  last20_tokens: number;
  older20_tokens: number;
  duplicate_tokens: number;
  bloated_tool_tokens: number;
  noise_tokens: number;
  conversation_fp: string | null;
  cache_control_count: number;
  tools_json: string | null;
  tail_saved_tokens: number;
}

type RawReqRow = [
  number,
  string | null,
  string | null,
  number,
  string | null,
  string,
  string,
  number,
  number,
  number,
  number,
  number | null,
  number | null,
  number,
  number,
];

const BUCKET_DEFS = [
  { key: "1-3", min: 1, max: 3, zh: "1–3 轮（轻量起步）", en: "1–3 turns (fresh)" },
  { key: "4-5", min: 4, max: 5, zh: "4–5 轮（高效窗口）", en: "4–5 turns (lean)" },
  { key: "6-10", min: 6, max: 10, zh: "6–10 轮（常规膨胀）", en: "6–10 turns (growing)" },
  { key: "11-20", min: 11, max: 20, zh: "11–20 轮（建议 compact 临界点）", en: "11–20 turns (compact threshold)" },
  { key: "21-50", min: 21, max: 50, zh: "21–50 轮（历史包袱拖累区）", en: "21–50 turns (heavy tail)" },
  {
    key: "51+",
    min: 51,
    max: Number.POSITIVE_INFINITY,
    zh: ">50 轮（雪球失控重灾区）",
    en: "51+ turns (runaway snowball)",
  },
] as const;

/** 基于历史轨迹多轨还原 + 首轮指纹隔离 + 实时 Payload 解剖表，生成完整的上下文与五层缓存解剖报告。 */
export function buildContextWasteReport(since: number, until: number): ContextWasteReport {
  const db = getDb();

  const warmupSince = since > 0 ? Math.max(0, since - 6 * 3600_000) : 0;
  const warmupRows =
    since > 0
      ? (
          db
            .query(
              `SELECT id, session_id, client, ts, account_id, COALESCE(NULLIF(provider,''),'unknown'),
                    COALESCE(NULLIF(served_model,''), model, 'unknown'),
                    COALESCE(input_tokens,0), COALESCE(cache_read_tokens,0), COALESCE(cache_write_tokens,0),
                    COALESCE(output_tokens,0), first_content_ms, latency_ms,
                    COALESCE(token_estimated,0), COALESCE(cache_read_known,0)
             FROM requests
             WHERE ts >= ?1 AND ts < ?2 AND total_tokens > 0
             ORDER BY ts DESC, id DESC LIMIT 1200`,
            )
            .values(warmupSince, since) as RawReqRow[]
        ).reverse()
      : [];

  const mainRows = db
    .query(
      `SELECT id, session_id, client, ts, account_id, COALESCE(NULLIF(provider,''),'unknown'),
              COALESCE(NULLIF(served_model,''), model, 'unknown'),
              COALESCE(input_tokens,0), COALESCE(cache_read_tokens,0), COALESCE(cache_write_tokens,0),
              COALESCE(output_tokens,0), first_content_ms, latency_ms,
              COALESCE(token_estimated,0), COALESCE(cache_read_known,0)
       FROM requests
       WHERE ts >= ?1 AND ts < ?2 AND total_tokens > 0
       ORDER BY ts ASC, id ASC`,
    )
    .values(since, until) as RawReqRow[];

  const anatomyRows = db
    .query(
      `SELECT a.request_id, a.protocol, a.user_turns, a.step_turns, a.effective_turns, a.turn_mode,
              a.message_count, a.tool_def_count, a.used_tool_count, a.tool_call_count, a.tool_result_count,
              a.bloated_tool_count, a.duplicate_block_count, a.noise_block_count, a.max_single_tool_tokens,
              a.raw_est_total_tokens, a.system_tokens, a.tools_tokens, a.unused_tools_tokens,
              a.user_tokens, a.assistant_tokens, a.thinking_tokens, a.tool_calls_tokens, a.tool_results_tokens,
              a.last1_tokens, a.last3_tokens, a.last5_tokens, a.last10_tokens, a.last20_tokens, a.older20_tokens,
              a.duplicate_tokens, a.bloated_tool_tokens, a.noise_tokens,
              a.conversation_fp, COALESCE(a.cache_control_count, 0) AS cache_control_count,
              a.tools_json, COALESCE(a.tail_saved_tokens, 0) AS tail_saved_tokens
       FROM request_context_anatomy a
       WHERE a.ts >= ?1 AND a.ts < ?2`,
    )
    .all(warmupSince, until) as StoredAnatomyRow[];
  const anatomyMap = new Map<number, StoredAnatomyRow>(anatomyRows.map((r) => [r.request_id, r]));

  const tracksByKey = new Map<string, ActiveTrack[]>();

  let analyzedRequests = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let trulyNewInputTokens = 0;
  let repeatedHistoryTokens = 0;

  // 严格区分实报缓存子集 vs 历史未报缓存估算子集（修复 P0-1 失真）
  let knownCacheRequests = 0;
  let knownPromptTokens = 0;
  let knownCacheReadTokens = 0;
  let knownUncachedInputTokens = 0;
  let knownCacheWriteTokens = 0;
  let unreportedCacheRequests = 0;
  let unreportedPromptTokens = 0;
  let unreportedRepeatTokens = 0;

  let cachedRepeatTokens = 0;
  let cacheBustWasteTokens = 0;
  let bustByAccountSwitchTokens = 0;
  let bustByTtlExpiryTokens = 0;
  let bustByCoffeeBreak5to20mTokens = 0;
  let bustByNoCacheOrPrefixTokens = 0;
  let ancientOver20TurnsTokens = 0;
  let over20TurnRequestCount = 0;
  const turnDepths: number[] = [];

  // 五层深度缓存剖析累加器
  let highHitRequests = 0;
  let highHitCachedTokens = 0;
  let highHitTailDeltaTokens = 0;
  let partialHitRequests = 0;
  let partialHitCachedTokens = 0;
  let partialHitMissTokens = 0;
  let partialHitRatioSum = 0;
  let zeroHitRequests = 0;
  let zeroHitUncachedTokens = 0;
  const partialOffenders = new Map<string, CacheOffenderSlice & { ratioSum: number }>();

  let firstTurnWarmupRequests = 0;
  let firstTurnWarmupTokens = 0;
  let ttlCoffeeBreak5to20mRequests = 0;
  let ttlCoffeeBreak5to20mTokens = 0;
  let ttlLongIdleOver20mRequests = 0;
  let ttlLongIdleOver20mTokens = 0;
  let accountSwitchCount = 0;
  let accountSwitchPenaltyTokens = 0;
  let prefixMutationOrNoCacheRequests = 0;
  let prefixMutationOrNoCacheTokens = 0;

  const completedStreaks: number[] = [];
  let writeRequests = 0;
  let zeroWriteTaxPromptTokens = 0;
  let explicitBreakpointRequests = 0;
  let fingerprintedRequests = 0;

  let multiSampleCount = 0;
  let multiPromptSum = 0;
  let multiTurnsSum = 0;
  let multiBaseSum = 0;
  let multiL1Sum = 0;
  let multiL3Sum = 0;
  let multiL5Sum = 0;
  let multiL10Sum = 0;
  let multiL20Sum = 0;
  let multiOlderSum = 0;

  const bAgg = BUCKET_DEFS.map((d) => ({
    def: d,
    requests: 0,
    promptSum: 0,
    knownPromptSum: 0,
    outSum: 0,
    repSum: 0,
    cacheHitSum: 0,
    bustSum: 0,
    waitSum: 0,
    waitCount: 0,
  }));

  const recentRing: SingleRequestXRay[] = [];

  const stepTrack = (row: RawReqRow, inRange: boolean) => {
    const [
      id,
      sid,
      clientRaw,
      ts,
      accRaw,
      provider,
      model,
      inp,
      cr,
      cw,
      out,
      firstContentMs,
      latencyMs,
      tokenEst,
      cacheReadKnown,
    ] = row;
    const prompt = inp + cr + cw;
    if (prompt <= 0 && out <= 0) return;

    // 实报缓存子集判定：非流式本地估算，且上游明确报告了缓存字段（或历史迁移前记录本身带有非零缓存读写）
    const cacheKnown = tokenEst === 0 && (cacheReadKnown === 1 || cr > 0 || cw > 0);
    const stored = anatomyMap.get(id);
    const reqFp = stored?.conversation_fp ?? null;

    // 统一按 session_id / client 归桶，同时在轨道匹配阶段用首轮不可逆指纹（reqFp）严格排斥不同并发终端串轨，
    // 并保持旧历史无指纹记录与升级后带指纹记录之间的无缝连续衔接。
    const trackBucketKey = sid || clientRaw || "default";

    let tracks = tracksByKey.get(trackBucketKey);
    if (!tracks) {
      tracks = [];
      tracksByKey.set(trackBucketKey, tracks);
    }
    for (let i = tracks.length - 1; i >= 0; i--) {
      const tr = tracks[i];
      if (tr && ts - tr.ts > 6 * 3600_000) {
        if (tr.touchedInRange && tr.curStreak > 0) completedStreaks.push(tr.curStreak);
        tracks.splice(i, 1);
      }
    }

    const acc = accRaw ?? "";
    const isSynthSession = !sid || sid.startsWith("openselect-");
    let best: ActiveTrack | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const tr of tracks) {
      if (reqFp && tr.fp && tr.fp !== reqFp) continue;
      const fpVerified = Boolean(reqFp && tr.fp && reqFp === tr.fp);
      // 历史无指纹且共享合成 openselect-* 会话时：
      // 1) 收紧单步跃迁容差至 +35K，避免把并行大上下文终端误拼进同一轨道；
      // 2) 若同账号刚在 <60s 内命中 >32K 热缓存，突然出现 cr=0 的大请求且无指纹匹配，判定为新开的并行子代理冷启动而非 <5m 前缀突变。
      const maxJump = fpVerified ? 120_000 : isSynthSession ? 35_000 : 65_000;
      if (
        !fpVerified &&
        isSynthSession &&
        cacheKnown &&
        cr === 0 &&
        tr.lastCacheRead >= 32_000 &&
        acc === tr.accountId &&
        ts - tr.ts >= 0 &&
        ts - tr.ts < 60_000
      ) {
        continue;
      }
      const expected = tr.prompt + tr.out;
      if (prompt >= tr.prompt - 1500 && prompt <= expected + maxJump) {
        const fpBonus = fpVerified ? -50_000 : 0;
        const diff = Math.abs(prompt - expected) + fpBonus;
        if (diff < bestDiff) {
          bestDiff = diff;
          best = tr;
        }
      }
    }

    let netNew = prompt;
    let repeated = 0;
    let bust = 0;
    let bustReason: CacheBustReason = cacheKnown ? "none" : "unreported";
    let curTrack: ActiveTrack;
    let idleMs = 0;
    let switchedAccount = false;

    if (!best) {
      curTrack = {
        ts,
        accountId: acc,
        fp: reqFp,
        prompt,
        out,
        lastCacheRead: cacheKnown ? cr : 0,
        baseTokens: prompt,
        stepDeltas: [],
        turns: 1,
        curStreak: cacheKnown && prompt > 0 && cr / prompt >= 0.5 ? 1 : 0,
        touchedInRange: inRange,
      };
      tracks.push(curTrack);
      if (tracks.length > 16) {
        tracks.sort((a, b) => a.ts - b.ts);
        const evicted = tracks.shift();
        if (evicted?.touchedInRange && evicted.curStreak > 0) completedStreaks.push(evicted.curStreak);
      }
    } else {
      idleMs = Math.max(0, ts - best.ts);
      switchedAccount = Boolean(acc && best.accountId && acc !== best.accountId);
      const expectedRepeat = Math.min(prompt, best.prompt + best.out);
      netNew = Math.max(0, prompt - expectedRepeat);
      repeated = expectedRepeat;

      if (cacheKnown) {
        const hitRepeat = Math.min(expectedRepeat, cr);
        bust = Math.max(0, expectedRepeat - hitRepeat);
        if (bust > 0) {
          if (switchedAccount) bustReason = "account_switch";
          else if (idleMs > 300_000 && idleMs <= 1_200_000) bustReason = "ttl_coffee_5_20m";
          else if (idleMs > 1_200_000) bustReason = "ttl_expired";
          else if (cr > 0) bustReason = "partial_prefix_mutation";
          else bustReason = "no_cache_or_prefix";
        }
        if (prompt > 0 && cr / prompt >= 0.5) {
          best.curStreak += 1;
        } else {
          if ((best.touchedInRange || inRange) && best.curStreak > 0) {
            completedStreaks.push(best.curStreak);
          }
          best.curStreak = 0;
        }
      }

      const stepGrowth = Math.max(0, prompt - best.prompt);
      best.stepDeltas.push(stepGrowth);
      best.turns += 1;
      best.ts = ts;
      best.accountId = acc;
      if (reqFp && !best.fp) best.fp = reqFp;
      best.prompt = prompt;
      best.out = out;
      if (cacheKnown) best.lastCacheRead = cr;
      if (inRange) best.touchedInRange = true;
      curTrack = best;
    }

    if (!inRange) return;

    analyzedRequests++;
    totalPromptTokens += prompt;
    totalOutputTokens += out;
    trulyNewInputTokens += netNew;
    repeatedHistoryTokens += repeated;

    if (stored?.conversation_fp) fingerprintedRequests++;
    if ((stored?.cache_control_count ?? 0) > 0) explicitBreakpointRequests++;

    if (!cacheKnown) {
      unreportedCacheRequests++;
      unreportedPromptTokens += prompt;
      unreportedRepeatTokens += repeated;
    } else {
      knownCacheRequests++;
      knownPromptTokens += prompt;
      knownCacheReadTokens += cr;
      knownUncachedInputTokens += inp;
      knownCacheWriteTokens += cw;
      if (cw > 0) writeRequests++;
      else zeroWriteTaxPromptTokens += prompt;

      cachedRepeatTokens += Math.min(repeated, cr);
      cacheBustWasteTokens += bust;

      // 第一层：命中完整度光谱
      const hitRatio = prompt > 0 ? cr / prompt : 0;
      if (hitRatio >= 0.8) {
        highHitRequests++;
        highHitCachedTokens += cr;
        highHitTailDeltaTokens += inp;
      } else if (cr > 0) {
        partialHitRequests++;
        partialHitCachedTokens += cr;
        partialHitMissTokens += inp;
        partialHitRatioSum += hitRatio;
        const oKey = `${provider}\t${model}\t${clientRaw || "unknown"}`;
        const curOff = partialOffenders.get(oKey) ?? {
          provider,
          model,
          client: clientRaw || "unknown",
          requests: 0,
          missTokens: 0,
          avgHitRatio: 0,
          ratioSum: 0,
        };
        curOff.requests++;
        curOff.missTokens += inp;
        curOff.ratioSum += hitRatio;
        curOff.avgHitRatio = curOff.ratioSum / curOff.requests;
        partialOffenders.set(oKey, curOff);
      } else {
        zeroHitRequests++;
        zeroHitUncachedTokens += inp;
      }

      // 第二层：冷启动与破缓存根因五维归因
      if (curTrack.turns === 1 && cr === 0) {
        firstTurnWarmupRequests++;
        firstTurnWarmupTokens += inp;
      } else if (bust > 0) {
        if (bustReason === "account_switch") {
          accountSwitchCount++;
          accountSwitchPenaltyTokens += bust;
          bustByAccountSwitchTokens += bust;
        } else if (bustReason === "ttl_coffee_5_20m") {
          ttlCoffeeBreak5to20mRequests++;
          ttlCoffeeBreak5to20mTokens += bust;
          bustByCoffeeBreak5to20mTokens += bust;
          bustByTtlExpiryTokens += bust;
        } else if (bustReason === "ttl_expired") {
          ttlLongIdleOver20mRequests++;
          ttlLongIdleOver20mTokens += bust;
          bustByTtlExpiryTokens += bust;
        } else {
          prefixMutationOrNoCacheRequests++;
          prefixMutationOrNoCacheTokens += bust;
          bustByNoCacheOrPrefixTokens += bust;
        }
      }
    }

    let effectiveTurns = curTrack.turns;
    let userTurns = curTrack.turns;
    let stepTurns = curTrack.turns;
    let turnMode: "user_turn" | "agent_step" = "agent_step";
    let windows: TurnWindowSlice;
    let payloadDetail: SingleRequestXRay["payloadDetail"] = null;

    if (stored && stored.raw_est_total_tokens > 0) {
      const scale = prompt > 0 ? prompt / stored.raw_est_total_tokens : 1;
      const sc = (v: number) => Math.round(v * scale);
      effectiveTurns = Math.max(1, stored.effective_turns);
      userTurns = Math.max(1, stored.user_turns);
      stepTurns = Math.max(1, stored.step_turns);
      turnMode = stored.turn_mode === "user_turn" ? "user_turn" : "agent_step";
      windows = {
        baseSystemAndToolsTokens: sc(stored.system_tokens + stored.tools_tokens),
        last1TurnTokens: sc(stored.last1_tokens),
        last3TurnsTokens: sc(stored.last3_tokens),
        last5TurnsTokens: sc(stored.last5_tokens),
        last10TurnsTokens: sc(stored.last10_tokens),
        last20TurnsTokens: sc(stored.last20_tokens),
        olderThan20TurnsTokens: sc(stored.older20_tokens),
      };
      const dupScaled = sc(stored.duplicate_tokens);
      const bloatScaled = sc(stored.bloated_tool_tokens);
      const unusedScaled = sc(stored.unused_tools_tokens);
      const noiseScaled = sc(stored.noise_tokens);
      payloadDetail = {
        systemTokens: sc(stored.system_tokens),
        toolsTokens: sc(stored.tools_tokens),
        unusedToolsTokens: unusedScaled,
        toolDefCount: stored.tool_def_count,
        usedToolCount: stored.used_tool_count,
        userTokens: sc(stored.user_tokens),
        assistantTokens: sc(stored.assistant_tokens),
        thinkingTokens: sc(stored.thinking_tokens),
        toolCallsTokens: sc(stored.tool_calls_tokens),
        toolResultsTokens: sc(stored.tool_results_tokens),
        toolResultCount: stored.tool_result_count,
        duplicateTokens: dupScaled,
        duplicateBlockCount: stored.duplicate_block_count,
        bloatedToolTokens: bloatScaled,
        bloatedToolCount: stored.bloated_tool_count,
        maxSingleToolTokens: sc(stored.max_single_tool_tokens),
        noiseTokens: noiseScaled,
        noiseBlockCount: stored.noise_block_count,
        cacheControlCount: stored.cache_control_count,
        totalGarbageTokens: Math.min(prompt, dupScaled + bloatScaled + unusedScaled + noiseScaled),
      };
    } else {
      const ds = curTrack.stepDeltas;
      const sumTailD = (n: number) => (ds.length ? ds.slice(-n).reduce((s, x) => s + x, 0) : 0);
      const older = ds.length > 20 ? ds.slice(0, -20).reduce((s, x) => s + x, 0) : 0;
      windows = {
        baseSystemAndToolsTokens: curTrack.baseTokens,
        last1TurnTokens: ds.length ? sumTailD(1) : curTrack.baseTokens,
        last3TurnsTokens: ds.length ? sumTailD(3) : curTrack.baseTokens,
        last5TurnsTokens: ds.length ? sumTailD(5) : curTrack.baseTokens,
        last10TurnsTokens: ds.length ? sumTailD(10) : curTrack.baseTokens,
        last20TurnsTokens: ds.length ? sumTailD(20) : curTrack.baseTokens,
        olderThan20TurnsTokens: older,
      };
    }

    turnDepths.push(effectiveTurns);
    if (effectiveTurns > 20) {
      over20TurnRequestCount++;
      ancientOver20TurnsTokens += windows.olderThan20TurnsTokens;
    }

    if (effectiveTurns >= 2) {
      multiSampleCount++;
      multiPromptSum += prompt;
      multiTurnsSum += effectiveTurns;
      multiBaseSum += windows.baseSystemAndToolsTokens;
      multiL1Sum += windows.last1TurnTokens;
      multiL3Sum += windows.last3TurnsTokens;
      multiL5Sum += windows.last5TurnsTokens;
      multiL10Sum += windows.last10TurnsTokens;
      multiL20Sum += windows.last20TurnsTokens;
      multiOlderSum += windows.olderThan20TurnsTokens;
    }

    for (const b of bAgg) {
      if (effectiveTurns >= b.def.min && effectiveTurns <= b.def.max) {
        b.requests++;
        b.promptSum += prompt;
        if (cacheKnown) {
          b.knownPromptSum += prompt;
          b.cacheHitSum += cr;
          b.bustSum += bust;
        }
        b.outSum += out;
        b.repSum += repeated;
        const wMs = firstContentMs ?? latencyMs;
        if (wMs != null && wMs > 0) {
          b.waitSum += wMs;
          b.waitCount++;
        }
        break;
      }
    }

    if (recentRing.length >= 30) recentRing.shift();
    recentRing.push({
      id,
      ts,
      client: clientRaw || "unknown",
      provider,
      model,
      sourceMode: stored ? "payload_xray" : "trajectory",
      turnMode,
      userTurns,
      stepTurns,
      effectiveTurns,
      messageCount: stored ? stored.message_count : null,
      promptTokens: prompt,
      uncachedInputTokens: inp,
      cacheReadTokens: cr,
      cacheWriteTokens: cw,
      cacheKnown,
      outputTokens: out,
      inputToOutputRatio: out > 0 ? prompt / out : prompt,
      netNewTokens: netNew,
      repeatedHistoryTokens: repeated,
      cacheBustTokens: bust,
      cacheBustReason: bustReason,
      windows,
      payloadDetail,
    });
  };

  for (const r of warmupRows) stepTrack(r, false);
  for (const r of mainRows) stepTrack(r, true);

  // 收拢仍在活跃轨道上的连续缓存命中寿命
  for (const tracks of tracksByKey.values()) {
    for (const tr of tracks) {
      if (tr.touchedInRange && tr.curStreak > 0) completedStreaks.push(tr.curStreak);
    }
  }
  completedStreaks.sort((a, b) => a - b);
  const streakAt = (q: number) =>
    completedStreaks.length
      ? (completedStreaks[Math.min(completedStreaks.length - 1, Math.floor(completedStreaks.length * q))] ?? 0)
      : 0;
  const avgStreakTurns = completedStreaks.length
    ? Number((completedStreaks.reduce((s, v) => s + v, 0) / completedStreaks.length).toFixed(1))
    : 0;

  let pgSampledReqs = 0;
  let pgPromptSum = 0;
  let pgSys = 0;
  let pgTools = 0;
  let pgUnusedTools = 0;
  let pgToolResults = 0;
  let pgDup = 0;
  let pgBloat = 0;
  let pgNoise = 0;
  let pgThinking = 0;
  let pgAssistant = 0;
  let tailGuardSavedTokens = 0;
  let tailGuardTriggeredRequests = 0;
  const toolBoardMap = new Map<
    string,
    {
      key: string;
      kind: "mcp" | "builtin";
      requestsPresent: number;
      defCountSum: number;
      defTokens: number;
      unusedDefTokens: number;
      callCount: number;
      resultTokens: number;
    }
  >();

  const inRangeAnatomyRows = anatomyRows.filter((a) => mainRows.length > 0 && a.request_id >= (mainRows[0]?.[0] ?? 0));
  if (inRangeAnatomyRows.length > 0) {
    const actualPromptMap = new Map<number, number>();
    for (const r of mainRows) {
      actualPromptMap.set(r[0], r[7] + r[8] + r[9]);
    }
    for (const a of inRangeAnatomyRows) {
      if (!actualPromptMap.has(a.request_id) || a.raw_est_total_tokens <= 0) continue;
      const actualP = actualPromptMap.get(a.request_id) ?? a.raw_est_total_tokens;
      const k = actualP > 0 ? actualP / a.raw_est_total_tokens : 1;
      pgSampledReqs++;
      pgPromptSum += actualP;
      pgSys += Math.round(a.system_tokens * k);
      pgTools += Math.round(a.tools_tokens * k);
      pgUnusedTools += Math.round(a.unused_tools_tokens * k);
      pgToolResults += Math.round(a.tool_results_tokens * k);
      pgDup += Math.round(a.duplicate_tokens * k);
      pgBloat += Math.round(a.bloated_tool_tokens * k);
      pgNoise += Math.round(a.noise_tokens * k);
      pgThinking += Math.round(a.thinking_tokens * k);
      pgAssistant += Math.round(a.assistant_tokens * k);
      if ((a.tail_saved_tokens ?? 0) > 0) {
        tailGuardTriggeredRequests++;
        tailGuardSavedTokens += a.tail_saved_tokens;
      }
      if (a.tools_json) {
        try {
          const parsedTools = JSON.parse(a.tools_json) as ToolAnatomyItem[];
          if (Array.isArray(parsedTools)) {
            for (const t of parsedTools) {
              if (!t || typeof t.key !== "string" || !t.key) continue;
              const cur = toolBoardMap.get(t.key) ?? {
                key: t.key,
                kind: t.kind === "mcp" ? "mcp" : "builtin",
                requestsPresent: 0,
                defCountSum: 0,
                defTokens: 0,
                unusedDefTokens: 0,
                callCount: 0,
                resultTokens: 0,
              };
              cur.requestsPresent++;
              cur.defCountSum += Number(t.defCount || 0);
              cur.defTokens += Math.round(Number(t.defTokens || 0) * k);
              cur.unusedDefTokens += Math.round(Number(t.unusedDefTokens || 0) * k);
              cur.callCount += Number(t.callCount || 0);
              cur.resultTokens += Math.round(Number(t.resultTokens || 0) * k);
              toolBoardMap.set(t.key, cur);
            }
          }
        } catch {
          /* ignore malformed historical json */
        }
      }
    }
  }
  const pgTotalGarbage = Math.min(pgPromptSum, pgUnusedTools + pgDup + pgBloat + pgNoise);

  const toolLeaderboardItems: ToolLeaderboardRow[] = [...toolBoardMap.values()]
    .map((t) => {
      const totalTokens = t.defTokens + t.resultTokens;
      const avgDefs =
        t.requestsPresent > 0 ? Math.max(1, Math.round(t.defCountSum / t.requestsPresent)) : t.defCountSum;
      let verdict: ToolLeaderboardRow["verdict"] = "healthy";
      if (t.callCount === 0 && t.unusedDefTokens > 0) {
        verdict = t.kind === "mcp" ? "zombie_mcp" : "unused_schema";
      } else if (t.resultTokens > Math.max(8_000, t.defTokens * 3)) {
        verdict = "result_hog";
      }
      return {
        key: t.key,
        kind: t.kind,
        requestsPresent: t.requestsPresent,
        defCount: avgDefs,
        defTokens: t.defTokens,
        unusedDefTokens: t.unusedDefTokens,
        callCount: t.callCount,
        resultTokens: t.resultTokens,
        totalTokens,
        shareOfSampledPrompt: pgPromptSum > 0 ? totalTokens / pgPromptSum : 0,
        verdict,
      };
    })
    .sort(
      (a, b) =>
        b.unusedDefTokens + b.resultTokens - (a.unusedDefTokens + a.resultTokens) || b.totalTokens - a.totalTokens,
    )
    .slice(0, 10);

  // 思考推理与首包预填充等待剖析（全量历史计时 + 新探针思考块）
  const waitVals: number[] = [];
  let waitTotalMs = 0;
  let over15sWaitRequests = 0;
  let over60sWaitRequests = 0;
  const waitHotspotMap = new Map<
    string,
    { provider: string; model: string; requests: number; over15sRequests: number; sumMs: number; maxMs: number }
  >();
  for (const r of mainRows) {
    const fcMs = r[11];
    if (fcMs != null && fcMs > 0 && fcMs < 600_000) {
      waitVals.push(fcMs);
      waitTotalMs += fcMs;
      if (fcMs >= 15_000) over15sWaitRequests++;
      if (fcMs >= 60_000) over60sWaitRequests++;
      const prov = r[5];
      const mod = r[6];
      const hk = `${prov}\t${mod}`;
      const h = waitHotspotMap.get(hk) ?? {
        provider: prov,
        model: mod,
        requests: 0,
        over15sRequests: 0,
        sumMs: 0,
        maxMs: 0,
      };
      h.requests++;
      if (fcMs >= 15_000) h.over15sRequests++;
      h.sumMs += fcMs;
      if (fcMs > h.maxMs) h.maxMs = fcMs;
      waitHotspotMap.set(hk, h);
    }
  }
  waitVals.sort((a, b) => a - b);
  const waitAt = (q: number) =>
    waitVals.length ? (waitVals[Math.min(waitVals.length - 1, Math.floor(waitVals.length * q))] ?? 0) : 0;

  const genAgg = db
    .query(
      `SELECT COALESCE(SUM(CASE WHEN first_content_ms > 0 AND first_content_ms < 600000 THEN first_content_ms ELSE 0 END), 0) AS wait_ms,
              COALESCE(SUM(CASE WHEN generation_ms > 0 AND generation_ms < 600000 THEN generation_ms ELSE 0 END), 0) AS gen_ms
       FROM requests
       WHERE ts >= ?1 AND ts < ?2 AND status >= 200 AND status < 300`,
    )
    .get(since, until) as { wait_ms: number; gen_ms: number } | null;
  const sumWaitMs = Number(genAgg?.wait_ms ?? waitTotalMs);
  const sumGenMs = Number(genAgg?.gen_ms ?? 0);
  const waitPlusGen = sumWaitMs + sumGenMs;

  const waitHotspots: ThinkingWaitHotspot[] = [...waitHotspotMap.values()]
    .filter((h) => h.requests >= 2 || h.over15sRequests > 0)
    .map((h) => ({
      provider: h.provider,
      model: h.model,
      requests: h.requests,
      over15sRequests: h.over15sRequests,
      avgFirstContentMs: Math.round(h.sumMs / Math.max(1, h.requests)),
      maxFirstContentMs: Math.round(h.maxMs),
    }))
    .sort((a, b) => b.over15sRequests - a.over15sRequests || b.avgFirstContentMs - a.avgFirstContentMs)
    .slice(0, 5);

  // 429 拥堵 / 402 耗尽 / 多轮重试与破缓存归因链
  const retryTotals = db
    .query(
      `SELECT COUNT(*) AS total_reqs,
              COALESCE(SUM(CASE WHEN COALESCE(attempts, 1) > 1 THEN 1 ELSE 0 END), 0) AS multi_reqs,
              COALESCE(SUM(CASE WHEN COALESCE(attempts, 1) > 1 THEN COALESCE(attempts, 1) - 1 ELSE 0 END), 0) AS extra_attempts,
              COALESCE(SUM(CASE WHEN status = 429 THEN 1 ELSE 0 END), 0) AS c429,
              COALESCE(SUM(CASE WHEN status = 402 THEN 1 ELSE 0 END), 0) AS c402,
              COALESCE(SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END), 0) AS c5xx,
              COALESCE(SUM(CASE WHEN retry_ms > 0 AND retry_ms < 600000 THEN retry_ms ELSE 0 END), 0) AS retry_ms
       FROM requests
       WHERE ts >= ?1 AND ts < ?2`,
    )
    .get(since, until) as {
    total_reqs: number;
    multi_reqs: number;
    extra_attempts: number;
    c429: number;
    c402: number;
    c5xx: number;
    retry_ms: number;
  } | null;

  const switchRow = db.query(`SELECT COUNT(*) AS cnt FROM switches WHERE ts >= ?1 AND ts < ?2`).get(since, until) as {
    cnt: number;
  } | null;

  const retryHotspotRows = db
    .query(
      `SELECT COALESCE(NULLIF(provider,''),'unknown') AS provider,
              COALESCE(NULLIF(served_model,''), model, 'unknown') AS model,
              COUNT(*) AS reqs,
              SUM(CASE WHEN COALESCE(attempts, 1) > 1 THEN 1 ELSE 0 END) AS multi_reqs,
              SUM(CASE WHEN COALESCE(attempts, 1) > 1 THEN COALESCE(attempts, 1) - 1 ELSE 0 END) AS extra_attempts,
              SUM(CASE WHEN status = 429 THEN 1 ELSE 0 END) AS c429,
              SUM(CASE WHEN status = 402 THEN 1 ELSE 0 END) AS c402
       FROM requests
       WHERE ts >= ?1 AND ts < ?2
       GROUP BY 1, 2
       HAVING multi_reqs > 0 OR c429 > 0 OR c402 > 0
       ORDER BY (extra_attempts + c429 * 2 + c402 * 2) DESC, reqs DESC
       LIMIT 5`,
    )
    .all(since, until) as Array<{
    provider: string;
    model: string;
    reqs: number;
    multi_reqs: number;
    extra_attempts: number;
    c429: number;
    c402: number;
  }>;

  turnDepths.sort((a, b) => a - b);
  const depthAt = (q: number) =>
    turnDepths.length ? (turnDepths[Math.min(turnDepths.length - 1, Math.floor(turnDepths.length * q))] ?? 0) : 0;

  const safeDenom = Math.max(1, totalPromptTokens);
  const safeKnownDenom = Math.max(1, knownPromptTokens);
  const mDenom = Math.max(1, multiSampleCount);
  const realKnownHit = knownPromptTokens > 0 ? knownCacheReadTokens / safeKnownDenom : null;

  const topPartialOffenders = [...partialOffenders.values()]
    .map(({ ratioSum: _, ...rest }) => rest)
    .sort((a, b) => b.missTokens - a.missTokens || b.requests - a.requests)
    .slice(0, 4);

  return {
    analyzedRequests,
    payloadProbedRequests: pgSampledReqs,
    overview: {
      totalPromptTokens,
      totalOutputTokens,
      inputToOutputRatio: totalOutputTokens > 0 ? totalPromptTokens / totalOutputTokens : 0,
      trulyNewInputTokens,
      trulyNewShare: totalPromptTokens > 0 ? trulyNewInputTokens / safeDenom : 0,
      repeatedHistoryTokens,
      repeatedShare: totalPromptTokens > 0 ? repeatedHistoryTokens / safeDenom : 0,
      knownPromptTokens,
      knownCacheRequests,
      realKnownCacheHitShare: realKnownHit,
      unreportedCacheRequests,
      unreportedPromptTokens,
      unreportedRepeatTokens,
      cachedRepeatTokens,
      cachedRepeatShare: knownPromptTokens > 0 ? cachedRepeatTokens / safeKnownDenom : 0,
      cachedRepeatFullEquivTokens: Math.round(cachedRepeatTokens * 0.1),
      cacheBustWasteTokens,
      cacheBustShare: knownPromptTokens > 0 ? cacheBustWasteTokens / safeKnownDenom : 0,
      bustByAccountSwitchTokens,
      bustByTtlExpiryTokens,
      bustByCoffeeBreak5to20mTokens,
      bustByNoCacheOrPrefixTokens,
      ancientOver20TurnsTokens,
      ancientShareOfPrompt: totalPromptTokens > 0 ? ancientOver20TurnsTokens / safeDenom : 0,
      over20TurnRequestCount,
      medianTurnDepth: depthAt(0.5),
      p90TurnDepth: depthAt(0.9),
      maxTurnDepth: turnDepths.length ? (turnDepths[turnDepths.length - 1] ?? 0) : 0,
    },
    cacheDeepDive: {
      coverage: {
        totalRequests: analyzedRequests,
        knownRequests: knownCacheRequests,
        knownPromptTokens,
        knownCacheReadTokens,
        knownUncachedInputTokens,
        knownCacheWriteTokens,
        realHitShare: realKnownHit,
        unreportedRequests: unreportedCacheRequests,
        unreportedPromptTokens,
      },
      tiers: {
        highHitRequests,
        highHitCachedTokens,
        highHitTailDeltaTokens,
        partialHitRequests,
        partialHitCachedTokens,
        partialHitMissTokens,
        partialHitAvgRatio: partialHitRequests > 0 ? partialHitRatioSum / partialHitRequests : 0,
        partialTopOffenders: topPartialOffenders,
        zeroHitRequests,
        zeroHitUncachedTokens,
      },
      coldAndBustCauses: {
        firstTurnWarmupRequests,
        firstTurnWarmupTokens,
        ttlCoffeeBreak5to20mRequests,
        ttlCoffeeBreak5to20mTokens,
        ttlLongIdleOver20mRequests,
        ttlLongIdleOver20mTokens,
        accountSwitchCount,
        accountSwitchPenaltyTokens,
        avgTokensPerAccountSwitch:
          accountSwitchCount > 0 ? Math.round(accountSwitchPenaltyTokens / accountSwitchCount) : 0,
        prefixMutationOrNoCacheRequests,
        prefixMutationOrNoCacheTokens,
      },
      streaks: {
        streakCount: completedStreaks.length,
        avgStreakTurns,
        p90StreakTurns: streakAt(0.9),
        maxStreakTurns: completedStreaks.length ? (completedStreaks[completedStreaks.length - 1] ?? 0) : 0,
      },
      writeTax: {
        writeRequests,
        cacheWriteTokens: knownCacheWriteTokens,
        readToWriteRatio: knownCacheWriteTokens > 0 ? knownCacheReadTokens / knownCacheWriteTokens : null,
        zeroWriteTaxPromptShare: knownPromptTokens > 0 ? zeroWriteTaxPromptTokens / safeKnownDenom : 1,
        explicitBreakpointRequests,
      },
      fingerprintedRequests,
    },
    averageMultiTurnSlice: {
      sampleCount: multiSampleCount,
      avgPromptTokens: multiSampleCount ? Math.round(multiPromptSum / mDenom) : 0,
      avgEffectiveTurns: multiSampleCount ? Math.round(multiTurnsSum / mDenom) : 0,
      windows: {
        baseSystemAndToolsTokens: multiSampleCount ? Math.round(multiBaseSum / mDenom) : 0,
        last1TurnTokens: multiSampleCount ? Math.round(multiL1Sum / mDenom) : 0,
        last3TurnsTokens: multiSampleCount ? Math.round(multiL3Sum / mDenom) : 0,
        last5TurnsTokens: multiSampleCount ? Math.round(multiL5Sum / mDenom) : 0,
        last10TurnsTokens: multiSampleCount ? Math.round(multiL10Sum / mDenom) : 0,
        last20TurnsTokens: multiSampleCount ? Math.round(multiL20Sum / mDenom) : 0,
        olderThan20TurnsTokens: multiSampleCount ? Math.round(multiOlderSum / mDenom) : 0,
      },
    },
    payloadGarbageSummary: {
      sampledRequests: pgSampledReqs,
      sampledPromptTokens: pgPromptSum,
      systemTokens: pgSys,
      toolsTokens: pgTools,
      unusedToolsTokens: pgUnusedTools,
      toolResultsTokens: pgToolResults,
      duplicateTokens: pgDup,
      bloatedToolTokens: pgBloat,
      noiseTokens: pgNoise,
      totalGarbageTokens: pgTotalGarbage,
      garbageShare: pgPromptSum > 0 ? pgTotalGarbage / pgPromptSum : 0,
    },
    toolLeaderboard: {
      sampledRequests: pgSampledReqs,
      totalToolSchemaTokens: pgTools,
      totalUnusedSchemaTokens: pgUnusedTools,
      totalToolResultTokens: pgToolResults,
      tailGuardSavedTokens,
      tailGuardTriggeredRequests,
      items: toolLeaderboardItems,
    },
    thinkingAndWaitAudit: {
      timedRequests: waitVals.length,
      avgFirstContentMs: waitVals.length ? Math.round(waitTotalMs / waitVals.length) : 0,
      p90FirstContentMs: Math.round(waitAt(0.9)),
      maxFirstContentMs: waitVals.length ? Math.round(waitVals[waitVals.length - 1] ?? 0) : 0,
      over15sWaitRequests,
      over60sWaitRequests,
      totalWaitHours: Number((sumWaitMs / 3_600_000).toFixed(2)),
      totalGenerationHours: Number((sumGenMs / 3_600_000).toFixed(2)),
      waitShareOfTotalTime: waitPlusGen > 0 ? sumWaitMs / waitPlusGen : null,
      historyThinkingTokens: pgThinking,
      historyThinkingShareOfAssistant: pgThinking + pgAssistant > 0 ? pgThinking / (pgThinking + pgAssistant) : null,
      hotspots: waitHotspots,
    },
    retryCongestionAudit: {
      totalRequests: Number(retryTotals?.total_reqs ?? analyzedRequests),
      multiAttemptRequests: Number(retryTotals?.multi_reqs ?? 0),
      extraAttempts: Number(retryTotals?.extra_attempts ?? 0),
      http429Count: Number(retryTotals?.c429 ?? 0),
      http402Count: Number(retryTotals?.c402 ?? 0),
      http5xxCount: Number(retryTotals?.c5xx ?? 0),
      totalRetryDelayMs: Number(retryTotals?.retry_ms ?? 0),
      switchEvents: Number(switchRow?.cnt ?? 0),
      accountSwitchCacheBustTokens: bustByAccountSwitchTokens,
      hotspots: retryHotspotRows.map((h) => ({
        provider: h.provider,
        model: h.model,
        requests: Number(h.reqs || 0),
        multiAttemptRequests: Number(h.multi_reqs || 0),
        extraAttempts: Number(h.extra_attempts || 0),
        http429Count: Number(h.c429 || 0),
        http402Count: Number(h.c402 || 0),
      })),
    },
    depthBuckets: bAgg.map((b) => ({
      key: b.def.key,
      labelZh: b.def.zh,
      labelEn: b.def.en,
      requests: b.requests,
      avgPromptTokens: b.requests ? Math.round(b.promptSum / b.requests) : 0,
      avgOutputTokens: b.requests ? Math.round(b.outSum / b.requests) : 0,
      bloatRatio: b.outSum > 0 ? b.promptSum / b.outSum : 0,
      totalPromptTokens: b.promptSum,
      repeatedShare: b.promptSum > 0 ? b.repSum / b.promptSum : 0,
      cacheHitShare: b.knownPromptSum > 0 ? b.cacheHitSum / b.knownPromptSum : null,
      cacheBustTokens: b.bustSum,
      avgWaitMs: b.waitCount ? Math.round(b.waitSum / b.waitCount) : null,
    })),
    recentRequests: recentRing.reverse(),
  };
}
