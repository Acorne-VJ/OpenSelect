import { PROVIDER_LABELS, providerIntegration } from "./providers";
import type { Account, CustomRoute, CustomRouteCandidate, CustomRouteProvider } from "./types";

const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim() === v && v.length > 0;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("custom route: unexpected field");
}
function providerValid(value: unknown): value is CustomRouteProvider {
  return value === "opencode-go" || (typeof value === "string" && Object.hasOwn(PROVIDER_LABELS, value));
}
function integration(provider: CustomRouteProvider): string {
  return provider === "opencode-go" ? provider : providerIntegration(provider);
}

/** Reject invalid configuration rather than silently changing route semantics. */
export function validateCustomRoutes(
  value: unknown,
  accounts: readonly Account[],
  opts?: { allowBuiltinId?: boolean },
): asserts value is CustomRoute[] {
  if (!Array.isArray(value)) throw new Error("custom routes must be an array");
  const routeIds = new Set<string>();
  for (const route of value) {
    const validId =
      object(route) &&
      nonempty(route.id) &&
      (/^my\/[^\s/]+$/.test(route.id) ||
        (opts?.allowBuiltinId === true && (route.id === "gpt-auto" || route.id === "gemini-auto")));
    if (!validId || routeIds.has(route.id as string)) throw new Error("custom route: invalid or duplicate id");
    routeIds.add(route.id as string);
  }
  for (const route of value) {
    keys(route, ["id", "name", "enabled", "version", "mode", "candidates"]);
    if (
      !nonempty(route.name) ||
      typeof route.enabled !== "boolean" ||
      !Number.isSafeInteger(route.version) ||
      (route.version as number) < 1 ||
      (route.mode !== "same-model" && route.mode !== "cross-model") ||
      !Array.isArray(route.candidates) ||
      !route.candidates.length
    )
      throw new Error("custom route: invalid fields or empty candidates");
    const ids = new Set<string>();
    let identity: string | undefined;
    for (const candidate of route.candidates) {
      if (!object(candidate)) throw new Error("custom route: invalid candidate");
      keys(candidate, ["id", "provider", "model", "enabled", "accounts", "modelIdentity"]);
      if (
        !nonempty(candidate.id) ||
        ids.has(candidate.id) ||
        !providerValid(candidate.provider) ||
        !nonempty(candidate.model) ||
        typeof candidate.enabled !== "boolean"
      )
        throw new Error("custom route: invalid or duplicate candidate");
      ids.add(candidate.id);
      if (
        candidate.model.startsWith("my/") ||
        candidate.model === "coding-auto" ||
        candidate.model === "gpt-auto" ||
        candidate.model === "gemini-auto" ||
        routeIds.has(candidate.model)
      )
        throw new Error("custom route: nested logical model");
      if (candidate.modelIdentity !== undefined && !nonempty(candidate.modelIdentity))
        throw new Error("custom route: invalid model identity");
      if (route.mode === "same-model") {
        if (!nonempty(candidate.modelIdentity) || (identity !== undefined && identity !== candidate.modelIdentity))
          throw new Error("custom route: explicit same-model identity required");
        identity = candidate.modelIdentity;
      }
      if (!object(candidate.accounts)) throw new Error("custom route: invalid account selection");
      const selection = candidate.accounts;
      if (selection.mode === "all") keys(selection, ["mode"]);
      else if (selection.mode === "ids") {
        keys(selection, ["mode", "ids"]);
        if (
          !Array.isArray(selection.ids) ||
          !selection.ids.length ||
          selection.ids.some((id) => !nonempty(id)) ||
          new Set(selection.ids).size !== selection.ids.length
        )
          throw new Error("custom route: invalid account ids");
        for (const id of selection.ids) {
          const matches = accounts.filter((account) => account.id === id);
          if (matches.length !== 1 || matches[0].integration !== integration(candidate.provider))
            throw new Error("custom route: unknown or cross-provider account");
        }
      } else throw new Error("custom route: invalid account selection");
    }
  }
}

export type CapabilityResult = "supported" | "unsupported" | "unknown";
export type EligibilityResult = "eligible" | "ineligible" | "unknown";
export interface CustomRoutePlanInput {
  accounts: readonly Account[];
  requiredCapabilities: readonly string[];
  capability: (candidate: CustomRouteCandidate, capability: string) => CapabilityResult;
  eligibility: (account: Account, candidate: CustomRouteCandidate) => EligibilityResult;
  binding?: { candidateId: string; accountId: string };
}
export interface CustomRoutePlan {
  routeId: string;
  version: number;
  candidates: Array<{ candidate: CustomRouteCandidate; accountIds: string[] }>;
  skipped: Array<{ candidateId: string; reason: string; detail?: string }>;
}

/** A collision-free namespace: callers store binding and TTL separately. */
export function customRouteBindingKey(routeId: string, project: string, session: string): string {
  if (![routeId, project, session].every(nonempty)) throw new Error("custom route: binding namespace must be complete");
  return JSON.stringify([routeId, project, session]);
}

/** Pure per-request plan; retain this snapshot for the lifetime of the request. */
export function planCustomRoute(
  route: CustomRoute,
  input: CustomRoutePlanInput,
  opts?: { allowBuiltinId?: boolean },
): CustomRoutePlan {
  validateCustomRoutes([route], input.accounts, opts);
  const snapshot = structuredClone(route);
  const result: CustomRoutePlan = { routeId: snapshot.id, version: snapshot.version, candidates: [], skipped: [] };
  for (const candidate of snapshot.candidates) {
    const skip = (reason: string, detail?: string) =>
      result.skipped.push({ candidateId: candidate.id, reason, ...(detail ? { detail } : {}) });
    if (!snapshot.enabled) {
      skip("route-disabled");
      continue;
    }
    if (!candidate.enabled) {
      skip("candidate-disabled");
      continue;
    }
    const failed = input.requiredCapabilities
      .map((cap) => ({ cap, status: input.capability(candidate, cap) }))
      .find((x) => x.status !== "supported");
    if (failed) {
      skip(failed.status === "unsupported" ? "capability-unsupported" : "capability-unknown", failed.cap);
      continue;
    }
    const selected = candidate.accounts;
    const pool = input.accounts.filter(
      (a) =>
        a.integration === integration(candidate.provider) && (selected.mode === "all" || selected.ids.includes(a.id)),
    );
    const eligible: string[] = [];
    for (const account of pool) {
      if (!account.enabled || (account.models && !account.models.includes(candidate.model))) {
        skip("account-ineligible", account.id);
        continue;
      }
      const status = input.eligibility(account, candidate);
      if (status === "eligible") eligible.push(account.id);
      else skip(status === "ineligible" ? "account-ineligible" : "account-eligibility-unknown", account.id);
    }
    if (!eligible.length) {
      skip("no-eligible-accounts");
      continue;
    }
    if (input.binding?.candidateId === candidate.id && eligible.includes(input.binding.accountId)) {
      eligible.splice(eligible.indexOf(input.binding.accountId), 1);
      eligible.unshift(input.binding.accountId);
    }
    result.candidates.push({ candidate, accountIds: eligible });
  }
  const bound = result.candidates.findIndex(
    (item) => item.candidate.id === input.binding?.candidateId && item.accountIds.includes(input.binding.accountId),
  );
  if (bound > 0) result.candidates.unshift(...result.candidates.splice(bound, 1));
  return result;
}
