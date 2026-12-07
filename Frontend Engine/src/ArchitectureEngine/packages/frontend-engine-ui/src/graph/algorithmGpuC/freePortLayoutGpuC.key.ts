import { DEFAULT_FREE_PORT_SPACING, resolveFreePortGraph } from "../algorithmA/freePortGraph.ts";
import type { FreePortGraph } from "../algorithmA/freePortTypes.ts";
import { FREE_PORT_LAYOUT_ALGORITHM_C } from "./freePortLayoutGpuC.ts";

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Cache identity is isolated from Algorithm B and changes with C's search contract. */
export function freePortLayoutGpuCKey(graph: FreePortGraph, options: { spacing?: number; seed?: number; population?: number; generations?: number; finalists?: number; searchPortDirections?: boolean } = {}): string {
  const contract = {
    algorithm: FREE_PORT_LAYOUT_ALGORITHM_C,
    graph: resolveFreePortGraph(graph),
    spacing: options.spacing ?? DEFAULT_FREE_PORT_SPACING,
    seed: options.seed ?? 90210,
    population: Math.max(64, Math.min(1024, options.population ?? 1024)),
    generations: Math.max(4, Math.min(32, options.generations ?? 32)),
    finalists: Math.max(1, Math.min(64, options.finalists ?? 32)),
    ...(options.searchPortDirections ? { searchPortDirections: true } : {}),
  };
  const source = stableJson(contract);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${FREE_PORT_LAYOUT_ALGORITHM_C}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
