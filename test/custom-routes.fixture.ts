import { describe, expect, test } from "bun:test";
import { defaultConfig, normalizeConfig, saveConfig, loadConfig } from "../src/config";
import { planCustomRoute, validateCustomRoutes, customRouteBindingKey } from "../src/custom_routes";
import type { Account, CustomRoute } from "../src/types";

const account = (id: string, integration: string): Account => ({ id, label: id, integration, key: "test", enabled: true, addedAt: 0 });
const accounts = [account("go-1", "opencode-go"), account("go-2", "opencode-go"), account("cg-1", "chatgpt")];
const routes: CustomRoute[] = [
  { id: "my/gpt-main", name: "Main", enabled: true, version: 1, mode: "cross-model", candidates: [
    { id: "a", provider: "opencode-go", model: "m1", enabled: true, accounts: { mode: "all" } },
    { id: "b", provider: "chatgpt", model: "m2", enabled: true, accounts: { mode: "ids", ids: ["cg-1"] } },
  ] },
  { id: "my/code-balanced", name: "Code", enabled: true, version: 3, mode: "cross-model", candidates: [
    { id: "b", provider: "chatgpt", model: "m2", enabled: true, accounts: { mode: "ids", ids: ["cg-1"] } },
    { id: "a", provider: "opencode-go", model: "m1", enabled: true, accounts: { mode: "all" } },
  ] },
];
const input = { accounts, requiredCapabilities: ["text"], capability: () => "supported" as const, eligibility: () => "eligible" as const };

describe("custom routes", () => {
  test("isolates entry ordering and carries version snapshot", () => {
    const first = planCustomRoute(routes[0], input);
    const second = planCustomRoute(routes[1], input);
    expect(first.candidates.map(x => x.candidate.id)).toEqual(["a", "b"]);
    expect(second.candidates.map(x => x.candidate.id)).toEqual(["b", "a"]);
    expect([first.version, second.version]).toEqual([1, 3]);
  });
  test("rejects cross-provider account and invalid or nested definitions", () => {
    const bad = structuredClone(routes);
    bad[0].candidates[0].accounts = { mode: "ids", ids: ["cg-1"] };
    expect(() => validateCustomRoutes(bad, accounts)).toThrow();
    const nested = structuredClone(routes);
    nested[0].candidates[0].model = nested[1].id;
    expect(() => validateCustomRoutes(nested, accounts)).toThrow();
    expect(() => validateCustomRoutes([routes[0], routes[0]], accounts)).toThrow();
    expect(() => validateCustomRoutes([{ ...routes[0], candidates: [] }], accounts)).toThrow();
    expect(() => validateCustomRoutes([{ ...routes[0], candidates: [{ ...routes[0].candidates[0], provider: "bad" as never }] }], accounts)).toThrow();
    expect(() => validateCustomRoutes([{ ...routes[0], mode: "same-model" }], accounts)).toThrow();
  });
  test("skips disabled and unsupported, records unknown capability", () => {
    const route = structuredClone(routes[0]); route.candidates[0].enabled = false;
    const p = planCustomRoute(route, { ...input, capability: () => "unsupported" });
    expect(p.skipped.map(x => x.reason)).toEqual(["candidate-disabled", "capability-unsupported"]);
    const unknown = planCustomRoute(routes[0], { ...input, capability: () => "unknown" });
    expect(unknown.skipped.map(x => x.reason)).toEqual(["capability-unknown", "capability-unknown"]);
  });
  test("sticky account is preferred only when eligible; otherwise ordered fallback", () => {
    const binding = { candidateId: "b", accountId: "cg-1" };
    expect(planCustomRoute(routes[0], { ...input, binding }).candidates[0].candidate.id).toBe("b");
    const p = planCustomRoute(routes[0], { ...input, binding, eligibility: (a) => a.id === "cg-1" ? "ineligible" : "eligible" });
    expect(p.candidates.map(x => x.candidate.id)).toEqual(["a"]);
    expect(p.skipped.map(x => x.reason)).toEqual(["account-ineligible", "no-eligible-accounts"]);
    expect(customRouteBindingKey("my/gpt-main", "project", "session")).not.toBe(customRouteBindingKey("my/code-balanced", "project", "session"));
    expect(customRouteBindingKey("my/gpt-main", "project", "session")).not.toBe(customRouteBindingKey("my/gpt-main", "other-project", "session"));
  });
  test("explicit account pools cannot expand, even for a stale binding", () => {
    const route = structuredClone(routes[0]);
    route.candidates[0].accounts = { mode: "ids", ids: ["go-1"] };
    const plan = planCustomRoute(route, { ...input, binding: { candidateId: "a", accountId: "go-2" } });
    expect(plan.candidates[0].accountIds).toEqual(["go-1"]);
    expect(plan.candidates[1].accountIds).toEqual(["cg-1"]);
  });
  test("same-model requires explicit matching identities, not matching names", () => {
    const route = structuredClone(routes[0]); route.mode = "same-model";
    route.candidates.forEach(c => { c.model = "same-name"; });
    expect(() => validateCustomRoutes([route], accounts)).toThrow();
    route.candidates.forEach(c => { c.modelIdentity = "asserted-model-v1"; });
    expect(() => validateCustomRoutes([route], accounts)).not.toThrow();
    route.candidates[1].modelIdentity = "different";
    expect(() => validateCustomRoutes([route], accounts)).toThrow();
  });
  test("invalid config is rejected both on normalize and save", async () => {
    const cfg = defaultConfig(); cfg.accounts = accounts;
    cfg.customRoutes = [{ ...routes[0], candidates: [] }];
    expect(() => normalizeConfig(cfg)).toThrow();
    await expect(saveConfig(cfg)).rejects.toThrow();
  });
  test("old configuration remains compatible and custom config round trips", async () => {
    expect(normalizeConfig({}).customRoutes).toBeUndefined();
    const cfg = defaultConfig(); cfg.accounts = accounts; cfg.customRoutes = routes;
    await saveConfig(cfg);
    expect((await loadConfig()).customRoutes).toEqual(routes);
  });
});
