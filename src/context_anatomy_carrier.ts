import { type RequestTrace, traceContext } from "./trace_context";

export interface ToolAnatomyItem {
  /** 工具或 MCP 服务聚合名（仅保留安全标识符，如 mcp:playwright 或 Bash，绝不含用户正文） */
  key: string;
  kind: "mcp" | "builtin";
  defCount: number;
  defTokens: number;
  unusedDefTokens: number;
  callCount: number;
  resultTokens: number;
}

export interface PayloadAnatomy {
  protocol: string;
  /** 首轮对话不可逆哈希指纹（System + 首条用户消息，零明文），用于隔离同 session_id 的多开并发终端 */
  conversationFp: string | null;
  /** 客户端显式携带的 cache_control 断点标记数 */
  cacheControlCount: number;
  /** 用户自然对话轮数（user 文本提问轮数） */
  userTurns: number;
  /** 总交互步数（含工具往返轮次） */
  stepTurns: number;
  /** 用于 1/3/5/10/20 轮切片的有效轮数（多轮对话按自然轮，单轮长 Agent 循环按工具步） */
  effectiveTurns: number;
  turnMode: "user_turn" | "agent_step";
  messageCount: number;
  toolDefCount: number;
  usedToolCount: number;
  toolCallCount: number;
  toolResultCount: number;
  bloatedToolCount: number;
  duplicateBlockCount: number;
  noiseBlockCount: number;
  maxSingleToolTokens: number;
  /** 原始估算总输入 Token（落库后可按上游真实 promptTokens 等比校准） */
  rawEstTotalTokens: number;
  systemTokens: number;
  toolsTokens: number;
  unusedToolsTokens: number;
  userTokens: number;
  assistantTokens: number;
  thinkingTokens: number;
  toolCallsTokens: number;
  toolResultsTokens: number;
  /** 轮次窗口分布（不含 system + tools 固定底座） */
  last1TurnTokens: number;
  last3TurnsTokens: number;
  last5TurnsTokens: number;
  last10TurnsTokens: number;
  last20TurnsTokens: number;
  olderThan20TurnsTokens: number;
  /** 四类垃圾/低效载荷（按估算口径，支持按真实 promptTokens 缩放） */
  duplicateTokens: number;
  bloatedToolTokens: number;
  noiseTokens: number;
  /** Top 工具 / MCP 服务 Token 明细（<=12 项） */
  topTools: ToolAnatomyItem[];
  /** 本次请求由尾部防爆护栏主动省下的估算 Token（0 表示未触发） */
  tailSavedTokens: number;
}

const activeAnatomies = new WeakMap<RequestTrace, PayloadAnatomy>();
const observedTraces = new WeakSet<RequestTrace>();

export function markTraceAnatomyObserved(trace: RequestTrace): boolean {
  if (observedTraces.has(trace)) return false;
  observedTraces.add(trace);
  return true;
}

export function setActivePayloadAnatomy(trace: RequestTrace, anatomy: PayloadAnatomy): void {
  activeAnatomies.set(trace, anatomy);
}

export function getActivePayloadAnatomy(): PayloadAnatomy | undefined {
  const trace = traceContext.getStore();
  return trace ? activeAnatomies.get(trace) : undefined;
}

export function addActiveTailSavedTokens(savedTokens: number): void {
  if (!Number.isFinite(savedTokens) || savedTokens <= 0) return;
  const anatomy = getActivePayloadAnatomy();
  if (anatomy) anatomy.tailSavedTokens = (anatomy.tailSavedTokens || 0) + Math.round(savedTokens);
}
