import type { FreePortGraph } from "@021/frontend-engine-ui/algorithms";
import type { BackendLayout } from "./algorithmBJobClient";

export type AlgorithmBExampleSnapshot = {
  id: string;
  label: string;
  graph: FreePortGraph;
  options: { spacing: number; seed: number; population: number; generations: number; finalists: number };
  hash: string;
  status: "queued" | "running" | "completed" | "failed";
  result?: BackendLayout;
  error?: string;
};

export async function readAlgorithmBExamples(signal: AbortSignal): Promise<AlgorithmBExampleSnapshot[]> {
  const response = await fetch("/api/algorithm-b/examples", { signal, cache: "no-store" });
  const payload = await response.json() as { examples?: AlgorithmBExampleSnapshot[]; error?: string };
  if (!response.ok) throw new Error(payload.error || `Unable to read backend examples (HTTP ${response.status}).`);
  if (!Array.isArray(payload.examples)) throw new Error("Algorithm B backend returned no example catalog.");
  return payload.examples;
}
