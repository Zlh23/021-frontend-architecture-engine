export type AlgorithmBRouterMetrics = {
  routeCandidateCalls: number;
  jointProposalRankEvaluations: number;
  jointProposalRankElapsedUs: number;
  routeTargets: number;
  routeGridSearches: number;
  directRouteShortcuts?: number;
  fallbackSearches: number;
  astarExpandedStates: number;
  obstacleSegmentChecks: number;
  obstacleIndexedEdges?: number;
  segmentPairChecks: number;
  segmentRelationChecks?: number;
  routeCandidateElapsedUs: number;
  geometryElapsedUs: number;
  routeSearchElapsedUs: number;
  validationElapsedUs: number;
};

export type BackendLayout = {
  diagnostics: ReturnType<typeof import("../ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/adaptiveLayout").diagnostics>;
  contractVersion: number;
  algorithm: string;
  result: import("@021/frontend-engine-ui").FreePortLayoutResult;
  elapsedMs: number;
  gpuDevice: string;
  gpuElapsedMs: number;
  gpuCandidates: number;
  exactCandidates: number;
  hardValid: boolean;
  routerMetrics?: AlgorithmBRouterMetrics;
  stageTimings?: Array<{
    order: number;
    stage: string;
    elapsedMs: number;
    operations: number;
  }>;
};

type JobSnapshot = {
  hash: string;
  status: "queued" | "running" | "completed" | "failed";
  cacheHit: boolean;
  result?: BackendLayout;
  error?: string;
};

type LayoutRequest = { contractVersion: number; graph: unknown; options: unknown };

function abortableDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    const timer = window.setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { window.clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function requestAlgorithmBLayout(
  request: LayoutRequest,
  signal: AbortSignal,
  onProgress: (message: string, hash?: string, cacheHit?: boolean) => void,
): Promise<BackendLayout> {
  const submitted = await fetch("/api/algorithm-b/layout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify(request),
    cache: "no-store",
  });
  const first = await submitted.json() as JobSnapshot & { error?: string };
  if (!submitted.ok) throw new Error(first.error || `Node.js backend returned HTTP ${submitted.status}`);

  let snapshot: JobSnapshot = first;
  const cacheHitAtSubmit = first.cacheHit;
  while (snapshot.status === "queued" || snapshot.status === "running") {
    onProgress(snapshot.status === "queued" ? "布局任务已进入 Node.js 后端队列…" : "Node.js 后端正在生成布局并保存本地结果…", snapshot.hash, snapshot.cacheHit);
    await abortableDelay(1200, signal);
    const response = await fetch(`/api/algorithm-b/layout/${encodeURIComponent(snapshot.hash)}`, { signal, cache: "no-store" });
    snapshot = await response.json() as JobSnapshot & { error?: string };
    if (!response.ok) throw new Error(snapshot.error || `Layout status returned HTTP ${response.status}`);
  }
  if (snapshot.status === "failed") throw new Error(snapshot.error || "Algorithm B background layout failed.");
  if (!snapshot.result) throw new Error("Algorithm B completed without a saved layout result.");
  onProgress(cacheHitAtSubmit ? "已读取本地哈希缓存结果。" : "布局已完成并保存到后端本地缓存。", snapshot.hash, cacheHitAtSubmit);
  return snapshot.result;
}

export async function clearAlgorithmBLayoutCache(request: LayoutRequest, signal: AbortSignal) {
  const response = await fetch("/api/algorithm-b/layout/cache/clear", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    signal,
    cache: "no-store",
  });
  const payload = await response.json() as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof payload.error === "string" ? payload.error : `Cache clear returned HTTP ${response.status}`;
    throw new Error(message);
  }
  if (typeof payload.hash !== "string" || typeof payload.cleared !== "boolean") {
    throw new Error("Algorithm B cache clear returned an invalid response.");
  }
  return { hash: payload.hash, cleared: payload.cleared };
}
