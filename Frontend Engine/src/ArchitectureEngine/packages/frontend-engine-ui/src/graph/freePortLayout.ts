/**
 * FreePort graph contract and versioned cache identity for the public canvas.
 * The canvas's only layout execution path is the GPU-native Algorithm B Worker.
 */
export * from "./algorithmA/freePortLayout.ts";

import {
  DEFAULT_FREE_PORT_SPACING,
  resolveFreePortGraph,
  type FreePortGraph,
} from "./algorithmA/freePortLayout.ts";

export const FREE_PORT_LAYOUT_ALGORITHM = "021-algorithm-b-gpu-v1" as const;
export type FreePortLayoutSnapshot = {
  key: string;
  result: import("./algorithmA/freePortTypes.ts").FreePortLayoutResult;
};

function stableLayoutJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableLayoutJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableLayoutJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Cache identity changes whenever Algorithm B's fixed search contract changes. */
export function freePortLayoutSnapshotKey(graph: FreePortGraph): string {
  const routedGraph = resolveFreePortGraph(graph);
  const spacing = DEFAULT_FREE_PORT_SPACING;
  const source = stableLayoutJson({ algorithm: FREE_PORT_LAYOUT_ALGORITHM, graph: routedGraph, spacing, seed: 90210, population: 512, generations: 6, finalists: 24 });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${FREE_PORT_LAYOUT_ALGORITHM}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
