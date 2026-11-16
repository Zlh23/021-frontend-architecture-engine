import type { ElkNode } from "elkjs";

export type GraphPortSide = "left" | "right" | "top" | "bottom";
export type GraphPortSlot = { id: string; x: number; y: number; side: GraphPortSide };
export type GraphPortConstraint = { side: GraphPortSide; slotId: string; reorderGroup?: string };
export type GraphInputNode = ElkNode & {
  graphBoundary?: boolean;
  /** Fixed port side; only the named legal slots on its owner may be exchanged. */
  graphPortConstraint?: GraphPortConstraint;
  /** Legal local positions for child ports. Positions and IDs are immutable. */
  graphPortSlots?: GraphPortSlot[];
};
export type GraphLayoutMode = "project" | "environment";
export type GraphViewportSize = { width: number; height: number };
export type GraphLayoutOptions = Record<string, unknown>;
export type GraphLayoutRequest = {
  candidates: GraphInputNode[];
  viewport: GraphViewportSize;
  mode: GraphLayoutMode;
  measuredNodeSizes?: Record<string, { width: number; height: number }>;
  options?: GraphLayoutOptions;
};
export type GraphLayoutDiagnostic = {
  code: string;
  message: string;
  edgeIds: string[];
  nodeIds: string[];
};
export type GraphLayoutSuccess = {
  status: "success";
  graph: ElkNode;
  cacheKey: string;
  diagnostics: [];
  errors: [];
};
export type GraphLayoutInfeasible = {
  status: "infeasible";
  cacheKey: string;
  diagnostics: GraphLayoutDiagnostic[];
  conflicts: string[];
  searchComplete: boolean;
};
export type GraphLayoutResult = GraphLayoutSuccess | GraphLayoutInfeasible;
