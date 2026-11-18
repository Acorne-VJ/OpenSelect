import { AsyncLocalStorage } from "node:async_hooks";

export interface CustomRouteTraceContext {
  routeId: string;
  version: number;
  candidateId: string;
}

const context = new AsyncLocalStorage<CustomRouteTraceContext>();
/** Snapshot this synchronously when an upstream attempt starts. */
export function getCustomRouteTraceContext(): CustomRouteTraceContext | undefined {
  const value = context.getStore();
  return value ? { ...value } : undefined;
}
export function withCustomRouteTraceContext<T>(value: CustomRouteTraceContext, run: () => T): T {
  return context.run({ ...value }, run);
}
