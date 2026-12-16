/** FreePort graph contract and versioned cache identity for Algorithm B. */
export * from "./freePortCore/freePortGraph.ts";
export * from "./freePortCore/freePortTypes.ts";
export { countOrthogonalRouteCrossings } from "./freePortCore/routeGeometry.ts";
export type { PortPoint, PortRoute, PortRouteSection } from "./freePortCore/routeGeometry.ts";

import {
  DEFAULT_FREE_PORT_SPACING,
  freePortEdgeTargets,
  resolveFreePortGraph,
} from "./freePortCore/freePortGraph.ts";
import type { FreePortGraph } from "./freePortCore/freePortTypes.ts";

export const FREE_PORT_LAYOUT_ALGORITHM = "021-algorithm-b-gpu-v10" as const;
export type FreePortLayoutSnapshot = {
  key: string;
  result: import("./freePortCore/freePortTypes.ts").FreePortLayoutResult;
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
  // The fan-out routing fix changes only snapshots whose graph actually has
  // shared target branches. Keep unrelated single-target snapshots reusable.
  const algorithm = routedGraph.edges.some(edge => freePortEdgeTargets(edge).length > 1)
    ? FREE_PORT_LAYOUT_ALGORITHM
    : "021-algorithm-b-gpu-v6";
  const source = stableLayoutJson({ algorithm, graph: routedGraph, spacing, seed: 90210, population: 512, generations: 6, finalists: 8 });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${algorithm}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
