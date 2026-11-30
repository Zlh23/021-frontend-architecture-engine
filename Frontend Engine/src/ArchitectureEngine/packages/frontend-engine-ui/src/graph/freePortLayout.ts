/**
 * Public FreePort layout API backed by Algorithm A.
 * Algorithm A is kept as a self-contained source set so the browser Worker and
 * Node backend use the same placement, routing, scoring, and compaction code.
 */
export * from "./algorithmA/freePortLayout.ts";

import {
  DEFAULT_FREE_PORT_SPACING,
  freePortLayoutCanvasSize,
  resolveFreePortGraph,
  type FreePortGraph,
} from "./algorithmA/freePortLayout.ts";

export const FREE_PORT_LAYOUT_ALGORITHM = "021-algorithm-a-v11" as const;
export type FreePortLayoutSnapshot = {
  key: string;
  result: import("./algorithmA/freePortLayout.ts").FreePortLayoutResult;
};

function stableLayoutJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableLayoutJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableLayoutJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Cache identity includes Algorithm A and its fixed graph-derived search canvas. */
export function freePortLayoutSnapshotKey(graph: FreePortGraph, options: { seedCount?: number } = {}): string {
  const routedGraph = resolveFreePortGraph(graph);
  const spacing = DEFAULT_FREE_PORT_SPACING;
  const size = freePortLayoutCanvasSize(routedGraph, spacing);
  const seedCount = options.seedCount ?? 1;
  const source = stableLayoutJson({ algorithm: FREE_PORT_LAYOUT_ALGORITHM, graph: routedGraph, width: size.width, height: size.height, spacing, seedCount });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${FREE_PORT_LAYOUT_ALGORITHM}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
