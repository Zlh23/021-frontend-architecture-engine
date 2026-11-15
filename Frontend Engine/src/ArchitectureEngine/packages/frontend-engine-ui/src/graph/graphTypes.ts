import type { ElkNode } from "elkjs";

export type GraphInputNode = ElkNode & { graphBoundary?: boolean };
export type GraphLayoutMode = "project" | "environment";
export type GraphViewportSize = { width: number; height: number };
export type GraphLayoutRequest = {
  candidates: GraphInputNode[];
  viewport: GraphViewportSize;
  mode: GraphLayoutMode;
  measuredNodeSizes?: Record<string, { width: number; height: number }>;
  options?: Record<string, unknown>;
};
export type GraphLayoutResult = { graph: ElkNode; errors: string[]; cacheKey: string };
