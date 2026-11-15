import { calculateFallbackLayout, calculateGraphLayout } from "./graphLayoutEngine";
import { graphLayoutCacheKey } from "./graphLayoutKey";
import type { GraphLayoutRequest } from "./graphTypes";

type WorkerRequest = { id: number; request: GraphLayoutRequest };
type WorkerResponse = { id: number; result?: Awaited<ReturnType<typeof calculateGraphLayout>>; error?: string };
const cancelled = new Set<number>();
const active = new Set<number>();

self.addEventListener("message", event => {
  const message = event.data as WorkerRequest | { type: "cancel"; id: number };
  if ("type" in message && message.type === "cancel") {
    if (active.has(message.id)) cancelled.add(message.id);
    return;
  }
  const { id, request } = message as WorkerRequest;
  active.add(id);
  const cacheKey = graphLayoutCacheKey(request);
  void calculateGraphLayout(request, cacheKey).catch(error => calculateFallbackLayout(request, error, cacheKey))
    .then(result => {
      active.delete(id);
      if (cancelled.delete(id)) return;
      self.postMessage({ id, result } satisfies WorkerResponse);
    }, error => {
      active.delete(id);
      if (cancelled.delete(id)) return;
      self.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies WorkerResponse);
    });
});
