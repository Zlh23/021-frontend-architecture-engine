import type { FreePortGraph, FreePortLayoutResult } from "./freePortLayout";
import type { AlgorithmGpuResult, GpuLayoutProgress } from "./algorithmGpu/freePortLayoutGpu.ts";

type LayoutResponse = { progress?: GpuLayoutProgress; result?: AlgorithmGpuResult; error?: string };

let layoutQueue: Promise<void> = Promise.resolve();

/** Run free-port placement and route optimization in an isolated browser Worker. */
export function calculateFreePortLayoutInWorker(
  graph: FreePortGraph,
  options: { spacing: number; seed: number; population: number; generations: number; finalists: number },
  signal?: AbortSignal,
  onProgress?: (progress: GpuLayoutProgress) => void,
): Promise<FreePortLayoutResult> {
  return calculateFreePortLayoutDetailedInWorker(graph, options, signal, onProgress).then(result => result.result);
}

/** Run Algorithm B in a browser Worker and retain device, timing, and search metrics. */
export function calculateFreePortLayoutDetailedInWorker(
  graph: FreePortGraph,
  options: { spacing: number; seed: number; population: number; generations: number; finalists: number },
  signal?: AbortSignal,
  onProgress?: (progress: GpuLayoutProgress) => void,
): Promise<AlgorithmGpuResult> {
  const result = layoutQueue.then(() => runLayoutWorker(graph, options, signal, onProgress));
  layoutQueue = result.then(() => undefined, () => undefined);
  return result;
}

function runLayoutWorker(
  graph: FreePortGraph,
  options: { spacing: number; seed: number; population: number; generations: number; finalists: number },
  signal?: AbortSignal,
  onProgress?: (progress: GpuLayoutProgress) => void,
): Promise<AlgorithmGpuResult> {
  if (typeof Worker === "undefined") return Promise.reject(new Error("Free-port graph layout requires a browser Worker."));
  if (signal?.aborted) return Promise.reject(new DOMException("Free-port graph layout was aborted.", "AbortError"));

  const worker = new Worker(new URL("./freePortLayout.worker.ts", import.meta.url), {
    type: "module",
    name: "021-free-port-layout",
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      worker.removeEventListener("messageerror", onMessageError);
      worker.terminate();
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const abort = () => finish(() => reject(new DOMException("Free-port graph layout was aborted.", "AbortError")));
    const onMessage = (event: MessageEvent<LayoutResponse>) => {
      const response = event.data;
      if (response.progress) { onProgress?.(response.progress); return; }
      if (response.result) finish(() => resolve(response.result!));
      else finish(() => reject(new Error(response.error || "Free-port graph Worker returned no layout.")));
    };
    const onError = (event: ErrorEvent) => finish(() => reject(new Error(event.message || "Free-port graph Worker failed.")));
    const onMessageError = () => finish(() => reject(new Error("Free-port graph Worker returned unreadable data.")));
    signal?.addEventListener("abort", abort, { once: true });
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onMessageError);
    try { worker.postMessage({ graph, options }); }
    catch (error) { finish(() => reject(error instanceof Error ? error : new Error(String(error)))); }
  });
}
