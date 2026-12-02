import { layoutFreePortGraphGpu, type AlgorithmGpuResult, type GpuLayoutProgress } from "./freePortLayoutGpu.ts";
import type { FreePortGraph } from "../algorithmA/freePortTypes.ts";

type Request = { graph: FreePortGraph; options: { spacing: number; seed: number; population: number; generations: number; finalists: number } };
type Response = { progress?: GpuLayoutProgress; result?: AlgorithmGpuResult; error?: string };

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const result = await layoutFreePortGraphGpu(event.data.graph, { ...event.data.options, onProgress: progress => self.postMessage({ progress } satisfies Response) });
    self.postMessage({ result } satisfies Response);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies Response);
  }
};
