import { join } from "node:path";
import { readJson } from "./util";
import { loadConfig } from "./config";
import { fetchOllamaCatalogModels } from "./ollama";
import { fetchOpenDesignCatalogModels } from "./opendesign";
import { fetchChatGptModelNames } from "./chatgpt_auth";
import { fetchGoogleCatalogModels } from "./google_api";
import { providerCatalogModels } from "./providers";
import type { Family, ModelInfo, PlanLimit } from "./types";

const DATA_DIR = join(import.meta.dir, "..", "data");

/** 模型目录文件路径（sync-catalog 写盘目标）。 */
export const MODELS_PATH = join(DATA_DIR, "models.json");

export interface Catalog {
  models: Record<string, ModelInfo>;
  limits: Record<string, PlanLimit>;
}

let cache: Catalog | null = null;
/** 动态发现（Ollama / OpenDesign）失败时只短暂缓存，避免启动瞬间失败后整个进程都缺模型。 */
let cacheUntil = 0;
const DISCOVERY_RETRY_MS = 60_000;

let localLoad: Promise<Catalog> | null = null;
let discovery: Promise<Catalog> | null = null;

/** 仅磁盘与内置别名；启动使用，后续发现原位补充同一目录。 */
export function loadLocalCatalog(): Promise<Catalog> {
  if (cache) return Promise.resolve(cache);
  if (localLoad) return localLoad;
  const pending = readLocalCatalog();
  localLoad = pending;
  return pending;
}

async function readLocalCatalog(): Promise<Catalog> {
  const models = await readJson<Record<string, ModelInfo>>(MODELS_PATH, {});
  // OpenCode Go lists these models as vision-capable; leave unknown models unspecified.
  if (models["deepseek-v4.1-flash"]) models["deepseek-v4.1-flash"].inputModalities = ["text", "image"];
  if (models["gemini-4-argon-contributor"]) models["gemini-4-argon-contributor"].inputModalities = ["text", "image"];
  // 直连供应商的模型别名（zai/...、minimax/...、coding-auto、commandcode/...）动态并入目录，
  // 不写入 data/models.json，避免 sync-catalog 覆盖。
  for (const m of providerCatalogModels()) if (!models[m.id]) models[m.id] = m;
  const limits = await readJson<Record<string, PlanLimit>>(join(DATA_DIR, "plan-limits.json"), {});
  const result = { models, limits };
  cache = result;
  return result;
}

/** 普通调用仍等发现完成；并发请求共享一次探测。 */
export function loadCatalog(): Promise<Catalog> {
  if (cache && Date.now() < cacheUntil) return Promise.resolve(cache);
  if (discovery) return discovery;
  const pending = discoverCatalog().finally(() => {
    if (discovery === pending) discovery = null;
  });
  discovery = pending;
  return pending;
}

async function discoverCatalog(): Promise<Catalog> {
  const target = await loadLocalCatalog();
  const models = target.models;
  let discoveryFailed = false;
  // Ollama Cloud 模型名来自 ollama.com，只有配置了 Ollama 账号才探测，避免未使用时的启动延迟。
  const cfg = await loadConfig();
  const ollamaAccount =
    cfg.accounts.find((a) => a.integration === "ollama" && a.enabled) ??
    cfg.accounts.find((a) => a.integration === "ollama");
  if (ollamaAccount?.key.trim()) {
    const found = await fetchOllamaCatalogModels(ollamaAccount.baseUrl, ollamaAccount.key);
    if (!found.length) discoveryFailed = true;
    for (const m of found) if (!models[m.id]) models[m.id] = m;
  }
  // OpenDesign Cloud 模型清单因套餐而异，同样只在配置了账号时探测。
  const odAccount =
    cfg.accounts.find((a) => a.integration === "opendesign" && a.enabled) ??
    cfg.accounts.find((a) => a.integration === "opendesign");
  if (odAccount?.key.trim()) {
    const found = await fetchOpenDesignCatalogModels(odAccount.baseUrl, odAccount.key);
    if (!found.length) discoveryFailed = true;
    for (const m of found) if (!models[m.id]) models[m.id] = m;
  }
  // ChatGPT 订阅：模型因套餐而异，从 Codex 后端 /models 拉取；只走 Responses 端点。
  const cgAccount = cfg.accounts.find((a) => a.integration === "chatgpt" && a.enabled && a.oauth);
  if (cgAccount) {
    try {
      const names = await fetchChatGptModelNames(cgAccount);
      if (!names.length) discoveryFailed = true;
      for (const name of names) {
        const id = `chatgpt/${name}`;
        // ModelInfo.cost 必填；零值在 estimateCost 中表示未知单价（free:false），不是免费。
        if (!models[id])
          models[id] = {
            id,
            name: `${name} (ChatGPT 订阅)`,
            family: "openai",
            api: "responses",
            free: false,
            cost: { input: 0, output: 0 },
            provider: "chatgpt",
            upstreamModel: name,
          };
      }
    } catch {
      discoveryFailed = true;
    }
  }
  // Google AI Studio 官方：配置了 google-api 账号时从 GET /v1beta/models 动态补全可用 Gemini 模型。
  const googleAccount =
    cfg.accounts.find((a) => a.integration === "google-api" && a.enabled) ??
    cfg.accounts.find((a) => a.integration === "google-api");
  if (googleAccount?.key.trim()) {
    const found = await fetchGoogleCatalogModels(googleAccount.baseUrl, googleAccount.key);
    if (!found.length) discoveryFailed = true;
    for (const m of found) if (!models[m.id]) models[m.id] = m;
  }
  if (cache === target) cacheUntil = discoveryFailed ? Date.now() + DISCOVERY_RETRY_MS : Number.POSITIVE_INFINITY;
  return target;
}

/** 清空模块级缓存（同进程内改写 models.json 后必须调用）。 */
export function resetCatalogCache(): void {
  cache = null;
  cacheUntil = 0;
  localLoad = null;
  discovery = null;
}

/** Strip a leading version segment (/v1, /v1beta) so standard client paths ("/v1/messages")
 *  and base-URL-relative SDK paths ("/messages") normalize to the same family route. */
export function stripVersionPrefix(pathname: string): string {
  if (pathname === "/v1" || pathname === "/v1beta") return "/";
  if (pathname.startsWith("/v1/")) return pathname.slice(3);
  if (pathname.startsWith("/v1beta/")) return pathname.slice(7);
  return pathname;
}

export function familyFromPath(pathname: string): Family {
  const p = stripVersionPrefix(pathname);
  if (p.startsWith("/messages")) return "anthropic";
  if (p.startsWith("/responses")) return "openai";
  if (p.startsWith("/models/") || p.includes(":generateContent") || p.includes(":streamGenerateContent")) {
    return "google";
  }
  return "openai";
}

export function familyFromModel(catalog: Catalog, modelId: string | null): Family {
  if (!modelId) return "openai";
  const m = catalog.models[modelId];
  return m?.family ?? "openai";
}

export function isFreeModel(catalog: Catalog, modelId: string | null): boolean {
  if (!modelId) return false;
  return catalog.models[modelId]?.free ?? false;
}

/**
 * 免费优先候选资格：目录内标记 free，且属于 openai/chat 家族（协议可被代理替换）。
 * 代理与控制台校验共用此判定，避免两端口径不一致导致「静默无效」的配置。
 */
export function isFreeFirstEligible(catalog: Catalog, modelId: string): boolean {
  const info = catalog.models[modelId];
  if (!info || !info.free) return false;
  return info.family === "openai" && (info.api ?? "chat") === "chat";
}

export function modelName(catalog: Catalog, modelId: string | null): string {
  if (!modelId) return "-";
  return catalog.models[modelId]?.name ?? modelId;
}
