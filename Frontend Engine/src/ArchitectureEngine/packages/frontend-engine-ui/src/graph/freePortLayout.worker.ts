import { layoutFreePortGraphGpu, type AlgorithmGpuResult, type GpuLayoutProgress } from "./algorithmGpu/freePortLayoutGpu.ts";
import type { FreePortGraph } from "./freePortCore/freePortTypes.ts";

type LayoutMessage = { graph: FreePortGraph; options: { spacing: number; seed: number; population: number; generations: number; finalists: number } };
type LayoutResponse = { progress?: GpuLayoutProgress; result?: AlgorithmGpuResult; error?: string };

self.addEventListener("message", async (event: MessageEvent<LayoutMessage>) => {
  try {
    const result = await layoutFreePortGraphGpu(event.data.graph, {
      ...event.data.options,
      onProgress: progress => self.postMessage({ progress } satisfies LayoutResponse),
    });
    self.postMessage({ result } satisfies LayoutResponse);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies LayoutResponse);
  }
});
