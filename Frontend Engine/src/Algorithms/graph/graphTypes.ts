import type { ElkNode } from "elkjs";

export type GraphPortSide = "left" | "right" | "top" | "bottom";
export type GraphPortSlot = { id: string; x: number; y: number; side: GraphPortSide };
export type GraphPortConstraint = { side: GraphPortSide; slotId: string; reorderGroup?: string };
export type GraphInputNode = ElkNode & {
  graphBoundary?: boolean;
  /** Fixed port side; only the named legal ordering ranks on its owner may be exchanged. */
  graphPortConstraint?: GraphPortConstraint;
  /** Legal local slot ranks. Reordering changes only the coordinate along the owner side;
   * each fixed-size Port keeps its own cross-axis alignment from the input geometry. */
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
  optimization?: GraphOptimizationReport;
};
export type GraphOptimizationReport = {
  objective: { crossings: number; aspectRatioError: number; bends: number; routeLength: number; blankArea: number };
  crossingLowerBound: number;
  crossingGap: number | null;
  candidateGenerationComplete: boolean;
  candidateGenerationReasons: string[];
  routeOrderSchedules: number;
  routeCombinationComplete: boolean;
  exploredStates: number;
  stateBudget: number;
  routeSearchExpansions: number;
  routeSearchBudget: number;
  exact: boolean;
  crossingsProvenOptimal: boolean;
  termination: "state-space-exhausted" | "zero-crossing" | "budget-exhausted" | "route-budget-exhausted";
};
export type GraphLayoutInfeasible = {
  status: "infeasible";
  cacheKey: string;
  diagnostics: GraphLayoutDiagnostic[];
  conflicts: string[];
  searchComplete: boolean;
  search?: Omit<GraphOptimizationReport, "objective">;
};
export type GraphLayoutResult = GraphLayoutSuccess | GraphLayoutInfeasible;
