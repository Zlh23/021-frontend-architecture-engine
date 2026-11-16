import type { GraphLayoutRequest } from "./graphTypes";

export const GRAPH_LAYOUT_ENGINE_VERSION = "graph-worker-layout-v4-constrained-planar";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort()
    .map(key => [key, stableValue((value as Record<string, unknown>)[key])]));
}

export function graphLayoutCacheKey(request: GraphLayoutRequest): string {
  return `${GRAPH_LAYOUT_ENGINE_VERSION}:${JSON.stringify(stableValue({
    mode: request.mode,
    viewport: request.viewport,
    candidates: request.candidates,
    measuredNodeSizes: request.measuredNodeSizes || {},
    options: request.options || {},
  }))}`;
}
