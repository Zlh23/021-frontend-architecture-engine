import { layoutFreePortGraph, type FreePortLayoutResult, type FreePortRoutedGraph } from "./freePortLayout";

type LayoutMessage = { graph: FreePortRoutedGraph; options: { width: number; height: number; spacing: number; seedCount?: number } };
type LayoutResponse = { result?: FreePortLayoutResult; error?: string };

self.addEventListener("message", (event: MessageEvent<LayoutMessage>) => {
  try {
    const result = layoutFreePortGraph(event.data.graph, event.data.options);
    self.postMessage({ result } satisfies LayoutResponse);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies LayoutResponse);
  }
});
