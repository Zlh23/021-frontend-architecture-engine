import { layoutScore } from "./freePortScoring.ts";
import { geometryFor, initialPortOrders, resolveDynamicOverlaps, type IndexedGraph } from "./freePortGeometry.ts";
import { searchJointLayoutDecisions } from "./freePortJointSearch.ts";
import type { PortPoint, PortRoute } from "./portOrdering.ts";
import type { FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";

/**
 * Refine one placement seed using the same global state search used by the
 * final layout pass. This function intentionally has no per-Node greedy
 * position/order/side sweeps: those can commit a locally attractive choice
 * before its coupled endpoint, route, or height decision is visible.
 */
export function optimizeFromSeed(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  startPositions: Record<string, PortPoint>,
  options: { width: number; height: number; spacing?: number },
  spacing: number,
  seedSideChoices: Record<string, FreePortSide> = {},
  lockedSideKeys: ReadonlySet<string> = new Set(),
  _runLabel = "单种子",
) {
  const positions = structuredClone(startPositions);
  const portOrders = initialPortOrders(graph);
  resolveDynamicOverlaps(graph, index, positions, portOrders, options.width, options.height);
  const geometry = geometryFor(graph, index, positions, portOrders, seedSideChoices);
  const sideChoices = { ...geometry.sides, ...seedSideChoices };
  // Keep partial routes and their failed-edge focus at the root of the search.
  // A strict all-routes score used to discard seeds before the joint search
  // could change the Node/Port decisions that make those routes feasible.
  const initialScore = layoutScore(graph, index, positions, portOrders, sideChoices, true, true, false);
  // An infeasible root must first spend its budget on reaching a routable
  // state. Keep that repair pass bounded while leaving enough evaluations for
  // a Port-order change to compose with a subsequent Node/side decision.
  const maxEvaluations = Number.isFinite(initialScore.crossings) ? 4096 : 64;

  const joint = searchJointLayoutDecisions(
    graph,
    index,
    positions,
    portOrders,
    sideChoices,
    initialScore,
    options,
    spacing,
    lockedSideKeys,
    {
      maxDepth: 4,
      maxEvaluations,
      moveSteps: [54, 27, 13, 6, 3],
    },
  );
  return {
    positions: joint.positions,
    portOrders: joint.orders,
    sideChoices: joint.sides,
    routeOverrides: joint.routeOverrides as Record<string, PortRoute>,
    score: joint.score,
  };
}
