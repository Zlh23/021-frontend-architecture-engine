import { graphLayoutCacheKey } from "./graphLayoutKey";
import type { GraphLayoutRequest, GraphLayoutResult } from "./graphTypes";

export type { GraphInputNode, GraphLayoutDiagnostic, GraphLayoutInfeasible, GraphLayoutMode, GraphLayoutOptions, GraphLayoutRequest, GraphLayoutResult, GraphLayoutSuccess, GraphPortConstraint, GraphPortSide, GraphPortSlot, GraphViewportSize } from "./graphTypes";

const CACHE_LIMIT = 8;
const CACHE_BYTES_LIMIT = 5 * 1024 * 1024;
const resultCache = new Map<string, { result: GraphLayoutResult; bytes: number }>();
let nextClientId = 1;

type PendingRequest = { resolve: (result: GraphLayoutResult) => void; reject: (error: Error) => void; cleanup?: () => void };
type WorkerResponse = { id: number; result?: GraphLayoutResult; error?: string };

function cloneResult(result: GraphLayoutResult): GraphLayoutResult {
  return structuredClone(result);
}

function cachedResult(key: string): GraphLayoutResult | undefined {
  const entry = resultCache.get(key);
  if (!entry) return undefined;
  resultCache.delete(key);
  resultCache.set(key, entry);
  return cloneResult(entry.result);
}

function saveResult(key: string, result: GraphLayoutResult): void {
  const bytes = (key.length + JSON.stringify(result).length) * 2;
  if (bytes > CACHE_BYTES_LIMIT) return;
  resultCache.delete(key);
  resultCache.set(key, { result: cloneResult(result), bytes });
  let total = [...resultCache.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  while (resultCache.size > CACHE_LIMIT || total > CACHE_BYTES_LIMIT) {
    const oldestKey = resultCache.keys().next().value;
    if (oldestKey === undefined) break;
    total -= resultCache.get(oldestKey)?.bytes || 0;
    resultCache.delete(oldestKey);
  }
}

/** Create one isolated module Worker. Call from an effect or another browser-only entry point. */
export function createGraphLayoutClient(): GraphLayoutClient {
  if (typeof Worker === "undefined") throw new Error("Graph layout is available in a browser Worker only.");
  return new GraphLayoutClient();
}

class GraphLayoutClient {
  private readonly worker: Worker;
  private readonly clientId = nextClientId++;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private destroyed = false;

  constructor() {
    this.worker = new Worker(new URL("./graphLayout.worker.ts", import.meta.url), { type: "module", name: `021-graph-layout-${this.clientId}` });
    this.worker.addEventListener("message", this.onMessage);
    this.worker.addEventListener("error", this.onError);
    this.worker.addEventListener("messageerror", this.onMessageError);
  }

  layout(request: GraphLayoutRequest, signal?: AbortSignal): Promise<GraphLayoutResult> {
    if (this.destroyed) return Promise.reject(new Error("Graph layout client has been destroyed."));
    if (!request.candidates.length) return Promise.reject(new Error("At least one layout candidate is required."));
    if (signal?.aborted) return Promise.reject(new DOMException("Graph layout was aborted.", "AbortError"));
    const key = graphLayoutCacheKey(request);
    const cached = cachedResult(key);
    if (cached) return Promise.resolve(cached);

    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.worker.postMessage({ type: "cancel", id });
        reject(new DOMException("Graph layout was aborted.", "AbortError"));
      };
      this.pending.set(id, { resolve, reject, cleanup: () => signal?.removeEventListener("abort", abort) });
      signal?.addEventListener("abort", abort, { once: true });
      this.worker.postMessage({ id, request: structuredClone(request) });
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.worker.removeEventListener("message", this.onMessage);
    this.worker.removeEventListener("error", this.onError);
    this.worker.removeEventListener("messageerror", this.onMessageError);
    this.worker.terminate();
    for (const request of this.pending.values()) { request.cleanup?.(); request.reject(new DOMException("Graph layout client was destroyed.", "AbortError")); }
    this.pending.clear();
  }

  private onMessage = (event: MessageEvent<WorkerResponse>) => {
    const { id, result, error } = event.data;
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    request.cleanup?.();
    if (result) {
      saveResult(result.cacheKey, result);
      request.resolve(cloneResult(result));
    } else request.reject(new Error(error || "Graph layout worker failed."));
  };

  private onError = (event: ErrorEvent) => this.rejectAll(new Error(event.message || "Graph layout worker failed."));
  private onMessageError = () => this.rejectAll(new Error("Graph layout worker returned an unreadable result."));

  private rejectAll(error: Error): void {
    for (const request of this.pending.values()) { request.cleanup?.(); request.reject(error); }
    this.pending.clear();
  }
}

export { graphLayoutCacheKey } from "./graphLayoutKey";
