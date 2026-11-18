import type { Account, ModelInfo } from "./types";

/** OpenDesign Cloud 的 Anthropic Messages 端点根地址（不带 /v1）；Key 需在控制台按 anthropic-messages 类型创建。 */
export const OPENDESIGN_DEFAULT_BASE = "https://amr-link.open-design.ai";

/** 把账号 baseUrl 统一成根地址（不带 /v1）。 */
export function openDesignRoot(base?: string): string {
  const raw = (base?.trim() || OPENDESIGN_DEFAULT_BASE).replace(/\/+$/, "");
  return raw.endsWith("/v1") ? raw.slice(0, -3) : raw;
}

/**
 * 读取账户可用模型（GET /v1/models）。模型清单因套餐而异，官方不公开固定列表。
 * Key 无效或服务不可达时返回空数组，不抛错。
 */
export async function fetchOpenDesignModelNames(base?: string, key?: string, timeoutMs = 8000): Promise<string[]> {
  const k = key?.trim();
  if (!k) return [];
  try {
    const res = await fetch(`${openDesignRoot(base)}/v1/models`, {
      headers: { authorization: `Bearer ${k}`, "x-api-key": k, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const j = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const out: string[] = [];
    for (const m of j.data ?? []) {
      const id = typeof m.id === "string" ? m.id.trim() : "";
      if (id && !/embed/i.test(id) && !out.includes(id)) out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

export function openDesignCatalogModels(names: string[]): ModelInfo[] {
  return names.map((name) => ({
    id: `opendesign/${name}`,
    name: `${name} (OpenDesign)`,
    family: "anthropic",
    free: false,
    cost: { input: 0, output: 0 },
    provider: "opendesign",
    upstreamModel: name,
  }));
}

export async function fetchOpenDesignCatalogModels(base?: string, key?: string): Promise<ModelInfo[]> {
  return openDesignCatalogModels(await fetchOpenDesignModelNames(base, key));
}

export async function fetchOpenDesignAccountModels(
  account: Account,
): Promise<{ ok: true; ids: string[] } | { ok: false; status: number; error: string }> {
  if (!account.key.trim()) return { ok: false, status: 401, error: "OpenDesign Cloud 需要 API Key" };
  const names = await fetchOpenDesignModelNames(account.baseUrl, account.key);
  if (names.length === 0) {
    return { ok: false, status: 0, error: "OpenDesign Cloud 不可达、Key 无效或没有可用模型" };
  }
  return { ok: true, ids: names.map((n) => `opendesign/${n}`) };
}
