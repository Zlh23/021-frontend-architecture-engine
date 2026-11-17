import { layoutFreePortGraph, type FreePortGraph, type FreePortLayoutResult } from "./freePortLayout";

type LayoutMessage = { graph: FreePortGraph; options: { width: number; height: number; spacing: number } };
type LayoutResponse = { result?: FreePortLayoutResult; error?: string };

self.addEventListener("message", (event: MessageEvent<LayoutMessage>) => {
  try {
    const result = layoutFreePortGraph(event.data.graph, event.data.options);
    self.postMessage({ result } satisfies LayoutResponse);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies LayoutResponse);
  }
});
