import type { ElkNode } from "elkjs";

export type GraphInputNode = ElkNode & { graphBoundary?: boolean };
export type GraphLayoutMode = "project" | "environment";
export type GraphViewportSize = { width: number; height: number };
export type GraphLayoutOptions = Record<string, unknown> & {
  /** Default compact vertical gap between interfaces owned by one Domain. */
  environmentInterfaceGap?: number;
};
export type GraphLayoutRequest = {
  candidates: GraphInputNode[];
  viewport: GraphViewportSize;
  mode: GraphLayoutMode;
  measuredNodeSizes?: Record<string, { width: number; height: number }>;
  options?: GraphLayoutOptions;
};
export type GraphLayoutResult = { graph: ElkNode; errors: string[]; cacheKey: string };
