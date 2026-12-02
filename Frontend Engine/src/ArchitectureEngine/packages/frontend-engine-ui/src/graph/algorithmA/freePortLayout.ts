import { clearLayoutScoreCache, countImprovingNodeSwaps, countImprovingPortReorders, footprintOverflowAmount, footprintSize, isBetterLayoutScore, isMoreCompactLayout, layoutScore, layoutShapeCost, portReorderCandidates, TARGET_LAYOUT_ASPECT, totalRouteBends, INPUT_HEIGHT_LENGTH_EQUIVALENT } from "./freePortScoring.ts";
import { optimizeFromSeed } from "./freePortSeedSearch.ts";
import { COMPACT_EMERGENCY_EVAL_CEILING, refineCompactPositions } from "./freePortCompaction.ts";
import { searchJointLayoutDecisions } from "./freePortJointSearch.ts";
import { crossingRoutePairs } from "./freePortRouting.ts";
import { layoutSatisfiesHardGeometry, nodesPairwiseClearAt, routeIdsWithSubSpacingClearance } from "./freePortRouteQuality.ts";
import { containerGroupBounds, DIRECTIONS, geometryFor, GROUP_HEADER_HEIGHT, indexGraph, initialPortOrders, resolveDynamicOverlaps, type IndexedGraph } from "./freePortGeometry.ts";
import { collectSeedPositionCandidates, deterministicDirectedBfsNodeOrder, fitPositionsIntoCanvas, layoutNodeHeight, positionsAreValid } from "./freePortSeeds.ts";
import { countOrthogonalRouteCrossings, type PortPoint, type PortRoute, type PortRouteSection } from "./portOrdering.ts";
import { beginLayoutTiming, measureAtomicLayoutStep } from "./freePortTiming.ts";

export { freePortLayoutCanvasSize } from "./freePortSeeds.ts";
export { countFreePortTreeBends, freePortFanoutSingletonPartitions, isBetterFreePortFanoutScore } from "./freePortRouting.ts";
export { freePortRouteSpacingPreference } from "./freePortRouteQuality.ts";
export * from "./freePortTypes.ts";
export * from "./freePortGraph.ts";

import { DEFAULT_FREE_PORT_SPACING, deriveFreePortJunctions, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, measureFreePortNodeSize, measureFreePortTextWidth, resolveFreePortGraph, resolveFreePortPortRole, MIN_NODE_GAP_FOR_ROUTING, FREE_PORT_BEND_LENGTH_EQUIVALENT_PX } from "./freePortGraph.ts";

export { DEFAULT_FREE_PORT_SPACING, FREE_PORT_VERTICAL_PITCH } from "./freePortGraph.ts";
export { beginLayoutTiming, beginAtomicLayoutStep, measureAtomicLayoutStep } from "./freePortTiming.ts";
import type { FreePortBounds, FreePortContainerGroup, FreePortEdge, FreePortGraph, FreePortGroup, FreePortLayout, FreePortLayoutResult, FreePortNode, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";

function sideCandidates(direction: FreePortGroup["direction"]): FreePortSide[] {
  return direction === "output" ? ["west", "east"] : DIRECTIONS;
}

function sideDecisionEntries(groups: FreePortGroup[]) {
  return groups.flatMap(group => group.direction === "output"
    ? group.portIds.map(portId => ({ key: portId, direction: group.direction }))
    : [{ key: group.id, direction: group.direction }]);
}

type LayoutAcceptanceGoal = "route-quality" | "compactness" | "landscape";

/**
 * The single gate used by every improvement neighborhood. Search operators may
 * propose different kinds of moves, but none may bypass the routed geometry
 * contract or the incumbent crossing ceiling.
 */
function acceptsLayoutCandidate(
  candidate: ReturnType<typeof layoutScore>,
  current: ReturnType<typeof layoutScore>,
  goal: LayoutAcceptanceGoal,
  options: { crossingCeiling?: number; hardValid?: boolean } = {},
): boolean {
  const crossingCeiling = options.crossingCeiling ?? current.crossings;
  if (options.hardValid === false
    || !Number.isFinite(candidate.crossings)
    || candidate.crossings > crossingCeiling
    || candidate.laneViolations > current.laneViolations) return false;

  if (goal === "landscape") {
    return isBetterLayoutScore(candidate, current);
  }
  if (goal === "compactness") {
    return isBetterLayoutScore(candidate, current) || isMoreCompactLayout(candidate, current);
  }
  return isBetterLayoutScore(candidate, current);
}

/**
 * Push overlapping node pairs apart until pairwise spacing holds.
 * `axisMode`: "auto" (smaller push), "x", or "y" — callers may try all three
 * under a crossings cap instead of committing to one separation that forces
 * a worse route set.
 */
function repairNodePairwiseClearance(
  graph: FreePortRoutedGraph,
  positionsIn: Record<string, PortPoint>,
  spacing: number,
  axisMode: "auto" | "x" | "y" = "auto",
): Record<string, PortPoint> {
  const positions = structuredClone(positionsIn);
  const nodeGap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  for (let pass = 0; pass < 64; pass += 1) {
    let moved = false;
    for (let i = 0; i < graph.nodes.length; i += 1) {
      for (let j = i + 1; j < graph.nodes.length; j += 1) {
        const a = graph.nodes[i], b = graph.nodes[j];
        const pa = positions[a.id], pb = positions[b.id];
        const needX = (a.width + b.width) / 2 + nodeGap;
        const needY = (layoutNodeHeight(a) + layoutNodeHeight(b)) / 2 + nodeGap;
        const dx = Math.abs(pa.x - pb.x);
        const dy = Math.abs(pa.y - pb.y);
        if (dx + 1e-9 >= needX || dy + 1e-9 >= needY) continue;
        const pushX = needX - dx;
        const pushY = needY - dy;
        const preferX = axisMode === "x" || (axisMode === "auto" && pushX <= pushY);
        if (preferX) {
          const sign = pa.x <= pb.x ? -1 : 1;
          const half = pushX / 2 + 0.05;
          pa.x += sign * half;
          pb.x -= sign * half;
        } else {
          const sign = pa.y <= pb.y ? -1 : 1;
          const half = pushY / 2 + 0.05;
          pa.y += sign * half;
          pb.y -= sign * half;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  return positions;
}



/**
 * Try pairwise separation modes; never raise crossings above crossCap.
 * When `allowBendIncrease`, bends may rise to buy clearance (feasibility under an
 * external dataset crossing ceiling).
 */
function tryRepairPairwiseUnderCrossingCap(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  positionsIn: Record<string, PortPoint>,
  portOrders: Record<string, string[]>,
  sideChoicesIn: Record<string, FreePortSide>,
  scoreIn: ReturnType<typeof layoutScore>,
  spacing: number,
  options: { crossCap?: number; allowBendIncrease?: boolean } = {},
): { positions: Record<string, PortPoint>; score: ReturnType<typeof layoutScore>; sideChoices: Record<string, FreePortSide> } | null {
  if (nodesPairwiseClearAt(graph, positionsIn, spacing)) {
    return { positions: positionsIn, score: scoreIn, sideChoices: sideChoicesIn };
  }
  const crossCap = Number.isFinite(options.crossCap) ? options.crossCap! : scoreIn.crossings;
  const bendCap = options.allowBendIncrease ? Number.POSITIVE_INFINITY : totalRouteBends(scoreIn);
  let best: { positions: Record<string, PortPoint>; score: ReturnType<typeof layoutScore>; sideChoices: Record<string, FreePortSide> } | null = null;
  const consider = (candidate: Record<string, PortPoint>, sides: Record<string, FreePortSide>) => {
    if (!nodesPairwiseClearAt(graph, candidate, spacing)) return;
    const score = layoutScore(graph, index, candidate, portOrders, sides, true);
    if (!Number.isFinite(score.crossings) || score.crossings > crossCap) return;
    if (totalRouteBends(score) > bendCap) return;
    if (!best
      || score.crossings < best.score.crossings
      || (score.crossings === best.score.crossings && totalRouteBends(score) < totalRouteBends(best.score))
      || (score.crossings === best.score.crossings && totalRouteBends(score) === totalRouteBends(best.score)
        && footprintSize(score).area < footprintSize(best.score).area)) {
      best = { positions: candidate, score, sideChoices: { ...score.geometry.sides } };
    }
  };
  for (const mode of ["auto", "x", "y"] as const) {
    const candidate = repairNodePairwiseClearance(graph, positionsIn, spacing, mode);
    consider(candidate, sideChoicesIn);
    consider(candidate, {});
  }
  // Extra push margin: separate a bit farther than the minimum spacing.
  for (const mode of ["auto", "x", "y"] as const) {
    let candidate = repairNodePairwiseClearance(graph, positionsIn, spacing, mode);
    candidate = repairNodePairwiseClearance(graph, candidate, spacing * 1.15, mode);
    consider(candidate, sideChoicesIn);
    consider(candidate, {});
  }
  return best;
}



/**
 * Search small node nudges / side re-inference to clear glued parallel trunks
 * without raising crossings or bends above the incumbent caps.
 */
function tryRepairLanesUnderCrossingCap(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  positionsIn: Record<string, PortPoint>,
  portOrders: Record<string, string[]>,
  sideChoicesIn: Record<string, FreePortSide>,
  scoreIn: ReturnType<typeof layoutScore>,
  spacing: number,
  options: { crossCap?: number; allowBendIncrease?: boolean } = {},
): { positions: Record<string, PortPoint>; score: ReturnType<typeof layoutScore>; sideChoices: Record<string, FreePortSide> } | null {
  if (scoreIn.laneViolations === 0) {
    return { positions: positionsIn, score: scoreIn, sideChoices: sideChoicesIn };
  }
  const crossCap = Number.isFinite(options.crossCap) ? options.crossCap! : scoreIn.crossings;
  const bendCap = options.allowBendIncrease ? Number.POSITIVE_INFINITY : totalRouteBends(scoreIn);
  let best: { positions: Record<string, PortPoint>; score: ReturnType<typeof layoutScore>; sideChoices: Record<string, FreePortSide> } | null = null;
  const consider = (candidate: Record<string, PortPoint>, sides: Record<string, FreePortSide>) => {
    if (!nodesPairwiseClearAt(graph, candidate, spacing)) return;
    const score = layoutScore(graph, index, candidate, portOrders, sides, true);
    if (!Number.isFinite(score.crossings) || score.crossings > crossCap) return;
    if (totalRouteBends(score) > bendCap) return;
    if (score.laneViolations > 0) return;
    if (!best
      || score.crossings < best.score.crossings
      || (score.crossings === best.score.crossings && totalRouteBends(score) < totalRouteBends(best.score))
      || (score.crossings === best.score.crossings && totalRouteBends(score) === totalRouteBends(best.score)
        && footprintSize(score).area < footprintSize(best.score).area)) {
      best = { positions: candidate, score, sideChoices: { ...score.geometry.sides } };
    }
  };
  // Empty side lock → re-infer sides at same positions (often clears trunk glue).
  consider(positionsIn, {});
  consider(positionsIn, sideChoicesIn);
  const deltas = [-spacing, spacing, -2 * spacing, 2 * spacing, -3 * spacing, 3 * spacing, -spacing / 2, spacing / 2];
  for (const node of graph.nodes) {
    for (const dx of deltas) {
      for (const dy of [0, ...deltas]) {
        if (dx === 0 && dy === 0) continue;
        const candidate = structuredClone(positionsIn);
        candidate[node.id].x += dx;
        candidate[node.id].y += dy;
        consider(candidate, sideChoicesIn);
        consider(candidate, {});
      }
    }
    for (const dy of deltas) {
      const candidate = structuredClone(positionsIn);
      candidate[node.id].y += dy;
      consider(candidate, sideChoicesIn);
      consider(candidate, {});
    }
  }
  // Pairwise node swaps under the crossing cap can untangle glued trunks.
  for (let i = 0; i < graph.nodes.length; i += 1) {
    for (let j = i + 1; j < graph.nodes.length; j += 1) {
      const trial = structuredClone(positionsIn);
      const a = graph.nodes[i], b = graph.nodes[j];
      [trial[a.id], trial[b.id]] = [trial[b.id], trial[a.id]];
      consider(trial, sideChoicesIn);
      consider(trial, {});
    }
  }
  return best;
}

type LayoutState = {
  positions: Record<string, PortPoint>;
  portOrders: Record<string, string[]>;
  sideChoices: Record<string, FreePortSide>;
  routeOverrides: Record<string, PortRoute>;
  score: ReturnType<typeof layoutScore>;
  hardGeometry?: ReturnType<typeof layoutSatisfiesHardGeometry>;
};

export type FreePortSeedOptimizationResult = {
  seedIndex: number;
  run?: NonNullable<ReturnType<typeof optimizeFromSeed>>;
  error?: string;
};

function improveNodeSideAssignments(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  state: LayoutState,
): LayoutState {
  const sideChoices = { ...state.sideChoices };
  let score = state.score;
  const enumerate = (groups: FreePortGroup[], visit: (assignment: Record<string, FreePortSide>) => void) => {
    const entries = sideDecisionEntries(groups);
    const walk = (at: number, assignment: Record<string, FreePortSide>) => {
      if (at === entries.length) { visit(assignment); return; }
      const entry = entries[at];
      for (const side of sideCandidates(entry.direction)) walk(at + 1, { ...assignment, [entry.key]: side });
    };
    walk(0, {});
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const node of graph.nodes) {
      if (!node.groups.length) continue;
      measureAtomicLayoutStep(`Node ${node.id} 完整路线输入输出方向组合`, () => {
        let bestSides = sideChoices;
        let bestScore = score;
        enumerate(node.groups, assignment => {
          if (sideDecisionEntries(node.groups).every(entry => assignment[entry.key] === sideChoices[entry.key])) return;
          const candidateSides = { ...sideChoices, ...assignment };
          const candidateScore = layoutScore(graph, index, state.positions, state.portOrders, candidateSides, true);
          const candidateHard = layoutSatisfiesHardGeometry(
            graph, state.positions, candidateScore.routes, index.spacing,
            candidateScore.geometry.bounds, state.portOrders, candidateSides,
          );
          if (acceptsLayoutCandidate(candidateScore, bestScore, "route-quality", { hardValid: candidateHard.ok })) {
            bestSides = candidateSides;
            bestScore = candidateScore;
          }
        });
        if (bestSides !== sideChoices) {
          Object.assign(sideChoices, bestSides);
          score = bestScore;
          changed = true;
        }
      });
    }
  }
  return { ...state, sideChoices, score };
}

function findBestInitialState(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  seedCandidates: Record<string, PortPoint>[],
  options: { width: number; height: number; spacing?: number },
  spacing: number,
  precomputedSeedRuns?: ReadonlyMap<number, FreePortSeedOptimizationResult>,
): LayoutState {
  type OptRun = NonNullable<ReturnType<typeof optimizeFromSeed>>;
  const preferRun = (incumbent: OptRun, challenger: OptRun | null): OptRun => {
    if (!challenger) return incumbent;
    const hard = layoutSatisfiesHardGeometry(
      graph, challenger.positions, challenger.score.routes, spacing,
      challenger.score.geometry.bounds, challenger.portOrders, challenger.sideChoices,
    );
    if (!acceptsLayoutCandidate(challenger.score, incumbent.score, "route-quality", { hardValid: hard.ok })) return incumbent;
    return challenger;
  };
  const seedOrders = initialPortOrders(graph);
  const rankedSeeds = seedCandidates.map((seed, seedIndex) => measureAtomicLayoutStep(`初始种子 ${seedIndex + 1} · 适配画布并消解节点重叠`, () => {
    const trial = fitPositionsIntoCanvas(graph, structuredClone(seed), options.width, options.height, spacing);
    resolveDynamicOverlaps(graph, index, trial, seedOrders, options.width, options.height);
    const score = layoutScore(graph, index, trial, seedOrders, {}, true);
    return { seedIndex, seed: trial, score };
  }));
  rankedSeeds.sort((a, b) => isBetterLayoutScore(a.score, b.score) ? -1 : isBetterLayoutScore(b.score, a.score) ? 1 : a.seedIndex - b.seedIndex);
  // Keep every structurally distinct seed. Grouped graphs can begin with no
  // legal route at all (Infinity score) even though the seed is a useful
  // starting basin after node/Port optimization. Filtering those candidates
  // reduced a four-seed search to the single classic layout exactly on A-01.
  const selectedSeeds = rankedSeeds;
  let best: OptRun | null = null;
  const seedFailures: string[] = [];
  for (const candidate of selectedSeeds) {
    try {
      const prepared = precomputedSeedRuns?.get(candidate.seedIndex);
      if (prepared) {
        if (!prepared.run) {
          seedFailures.push(prepared.error || `Seed ${candidate.seedIndex + 1} Worker failed.`);
          continue;
        }
        best = best ? preferRun(best, prepared.run) : prepared.run;
        continue;
      }
      const run = optimizeFromSeed(graph, index, structuredClone(candidate.seed), options, spacing, {}, new Set(), `种子 ${candidate.seedIndex + 1}`);
      best = best ? preferRun(best, run) : run;
    } catch (error) {
      // A seed may leave one edge with no obstacle-free route even though a
      // different seed for the same graph is feasible. Treat that as a failed
      // candidate and keep searching; one infeasible basin must not abort all
      // remaining layouts.
      seedFailures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!best || !Number.isFinite(best.score.crossings)) {
    const detail = seedFailures.length ? ` ${seedFailures[0]}` : "";
    throw new Error(`No obstacle-free orthogonal routes could be found within the bounded component-layout search.${detail}`);
  }

  return best;
}

function improveLayoutState(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  best: LayoutState,
  options: { width: number; height: number; spacing?: number; allowHardGeometryFailure?: boolean },
  spacing: number,
): LayoutState {
  const joint = searchJointLayoutDecisions(
    graph,
    index,
    best.positions,
    best.portOrders,
    best.sideChoices,
    best.score,
    options,
    spacing,
    new Set(),
    {
      maxDepth: 4,
      maxEvaluations: 4096,
      moveSteps: [54, 27, 13, 6, 3],
      initialRouteOverrides: best.routeOverrides ?? {},
    },
  );
  let finalPositions = joint.positions;
  const finalOrders = joint.orders;
  let finalSides = joint.sides;
  let finalScore = joint.score;
  let finalRouteOverrides = joint.routeOverrides;

  // Algorithm A's final phase is a complete re-route compaction sweep. Keep
  // the joint-search topology and scoring, then accept only moves that retain
  // its crossing ceiling and hard spacing constraints while shrinking the
  // occupied footprint toward the 3:2 target.
  const compacted = measureAtomicLayoutStep("Algorithm A 最终布局压缩", () => refineCompactPositions(
    graph,
    index,
    finalPositions,
    finalOrders,
    finalSides,
    finalScore,
    options,
    spacing,
    COMPACT_EMERGENCY_EVAL_CEILING,
  ));
  finalPositions = compacted.positions;
  finalScore = compacted.score;
  finalSides = compacted.sideChoices;
  finalRouteOverrides = {};

  // A bounded joint search can end on a good-scoring state whose emitted boxes
  // still violate physical clearance. Run the existing clearance neighborhoods
  // before rejecting the layout; preserve the crossing ceiling and let spacing
  // take priority over bends while repairing hard geometry.
  if (!nodesPairwiseClearAt(graph, finalPositions, spacing, finalScore.geometry.bounds)) {
    const repaired = tryRepairPairwiseUnderCrossingCap(
      graph, index, finalPositions, finalOrders, finalSides, finalScore, spacing,
      { crossCap: finalScore.crossings, allowBendIncrease: true },
    );
    if (repaired) {
      finalPositions = repaired.positions;
      finalScore = repaired.score;
      finalSides = repaired.sideChoices;
      finalRouteOverrides = {};
    }
  }
  if (routeIdsWithSubSpacingClearance(finalScore.routes, spacing).length) {
    const repaired = tryRepairLanesUnderCrossingCap(
      graph, index, finalPositions, finalOrders, finalSides, finalScore, spacing,
      { crossCap: finalScore.crossings, allowBendIncrease: true },
    );
    if (repaired) {
      finalPositions = repaired.positions;
      finalScore = repaired.score;
      finalSides = repaired.sideChoices;
      finalRouteOverrides = {};
    }
  }
  const hardGeometry = layoutSatisfiesHardGeometry(
    graph,
    finalPositions,
    finalScore.routes,
    spacing,
    finalScore.geometry.bounds,
    finalOrders,
    finalSides,
  );
  if (!hardGeometry.ok && !options.allowHardGeometryFailure) {
    throw new Error(`A layout failed hard geometry acceptance (node clearance=${hardGeometry.pairwiseClear}, route lane spacing=${hardGeometry.laneClean}, output Port label clearance=${hardGeometry.portLabelsClean}, orthogonal routes=${hardGeometry.orthogonal}).`);
  }
  return {
    positions: finalPositions,
    portOrders: finalOrders,
    sideChoices: finalSides,
    routeOverrides: finalRouteOverrides,
    score: finalScore,
    hardGeometry,
  };
}

function serializeLayout(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  spacing: number,
  options: { width: number; height: number; spacing?: number },
  positionsToUse: Record<string, PortPoint>,
  score: ReturnType<typeof layoutScore>,
  ordersToUse: Record<string, string[]>,
  hardGeometry?: ReturnType<typeof layoutSatisfiesHardGeometry>,
): FreePortLayout {
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const finalPositions = Object.fromEntries(Object.entries(positionsToUse).map(([id, point]) => [id, { x: round(point.x), y: round(point.y) }]));
  const finalBounds = Object.fromEntries(Object.entries(score.geometry.bounds).map(([id, bounds]) => [id, {
    x: round(bounds.x), y: round(bounds.y), width: round(bounds.width), height: round(bounds.height),
  }]));
  const finalPorts = Object.fromEntries(Object.entries(score.geometry.ports).map(([id, point]) => [id, { x: round(point.x), y: round(point.y) }]));
  const finalRoutes = score.routes.map(route => ({
    id: route.id,
    points: route.points.map(point => ({ x: round(point.x), y: round(point.y) })),
    sections: route.sections?.map(section => ({ ...section, points: section.points.map(point => ({ x: round(point.x), y: round(point.y) })) })),
    junctions: route.junctions?.map(point => ({ x: round(point.x), y: round(point.y) })),
  }));
  const routePoints = finalRoutes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points);
  const extents = [
    ...Object.values(finalBounds).flatMap(bounds => [
      { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    ]),
    ...routePoints,
    ...Object.values(score.containerGroupBounds).flatMap(bounds => [
      { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    ]),
  ];
  const left = Math.min(...extents.map(point => point.x)) - spacing;
  const top = Math.min(...extents.map(point => point.y)) - spacing;
  const right = Math.max(...extents.map(point => point.x)) + spacing;
  const bottom = Math.max(...extents.map(point => point.y)) + spacing;
  return {
    positions: finalPositions, portOrders: structuredClone(ordersToUse), bounds: finalBounds,
    containerGroupBounds: Object.fromEntries(Object.entries(score.containerGroupBounds).map(([id, bounds]) => [id, {
      x: round(bounds.x), y: round(bounds.y), width: round(bounds.width), height: round(bounds.height),
    }])),
    graphBounds: { x: round(left), y: round(top), width: round(right - left), height: round(bottom - top) }, ports: finalPorts,
    improvingNodeSwaps: countImprovingNodeSwaps(graph, index, positionsToUse, ordersToUse, score.geometry.sides, options.width, options.height),
    improvingPortReorders: countImprovingPortReorders(graph, index, positionsToUse, ordersToUse, score.geometry.sides),
    portSides: Object.fromEntries(graph.nodes.flatMap(node => node.groups.flatMap(group =>
      group.portIds.map(portId => [portId, score.geometry.sides[portId]] as const)))),
    routes: finalRoutes, crossings: score.crossings,
    quality: {
      crossings: score.crossings,
      laneViolations: score.laneViolations,
      bends: score.bends,
      nodeOverlaps: score.nodeOverlaps,
      totalLength: Math.round(score.totalLength),
      routeCost: score.totalLength + score.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX
        + score.inputSideHeightPenalty * INPUT_HEIGHT_LENGTH_EQUIVALENT,
      shapeCost: layoutShapeCost(score),
      aspectRatioError: score.aspectRatioError,
      sideConflictPenalty: score.sideConflictPenalty,
      directionPreferencePenalty: score.directionPreferencePenalty,
      spacingPreference: score.spacingPreference,
      compactGapPenalty: score.compactGapPenalty,
    },
    ...(hardGeometry ? { geometryChecks: hardGeometry } : {}),
    totalLength: Math.round(score.totalLength),
  };
}

function layoutFreePortGraphInternal(
  graph: FreePortRoutedGraph,
  options: {
    width: number;
    height: number;
    spacing?: number;
    seedCount?: number;
    allowHardGeometryFailure?: boolean;
  },
  precomputedSeedRuns?: ReadonlyMap<number, FreePortSeedOptimizationResult>,
): FreePortLayoutResult {
  clearLayoutScoreCache(graph);
  const index = measureAtomicLayoutStep("构建图索引与端口几何", () => indexGraph(graph, options.spacing ?? DEFAULT_FREE_PORT_SPACING));
  const spacing = index.spacing;
  const seedCandidates = measureAtomicLayoutStep("生成初始 Node 位置种子", () => collectSeedPositionCandidates(graph, options.width, options.height, spacing, options.seedCount ?? 1));
  const initialPositions = structuredClone(seedCandidates[0]);
  const initialOrders = initialPortOrders(graph);
  resolveDynamicOverlaps(graph, index, initialPositions, initialOrders, options.width, options.height);
  const initialScore = measureAtomicLayoutStep("初始位置完整路线评分", () => layoutScore(graph, index, initialPositions, initialOrders));

  const best = findBestInitialState(graph, index, seedCandidates, options, spacing, precomputedSeedRuns);
  const optimizedState = improveLayoutState(graph, index, best, options, spacing);

  const initialLayout = measureAtomicLayoutStep("序列化初始布局输出", () => serializeLayout(graph, index, spacing, options, initialPositions, initialScore, initialOrders));
  const optimizedLayout = measureAtomicLayoutStep("序列化优化后布局输出", () => serializeLayout(
    graph, index, spacing, options,
    optimizedState.positions, optimizedState.score, optimizedState.portOrders,
    optimizedState.hardGeometry,
  ));
  {
    const emittedCross = countOrthogonalRouteCrossings(optimizedLayout.routes);
    optimizedLayout.crossings = emittedCross;
  }
  return { initial: initialLayout, optimized: optimizedLayout };
}

export function createFreePortLayoutSeedJobs(graph: FreePortRoutedGraph, options: {
  width: number;
  height: number;
  spacing?: number;
  seedCount?: number;
}): Array<{ seedIndex: number; positions: Record<string, PortPoint> }> {
  const index = measureAtomicLayoutStep("并行种子任务准备", () => indexGraph(graph, options.spacing ?? DEFAULT_FREE_PORT_SPACING));
  const spacing = index.spacing;
  const seedCandidates = measureAtomicLayoutStep("生成初始 Node 位置种子", () => collectSeedPositionCandidates(graph, options.width, options.height, spacing, options.seedCount ?? 1));
  const initialOrders = initialPortOrders(graph);
  return seedCandidates.map((seed, seedIndex) => {
    const trial = fitPositionsIntoCanvas(graph, structuredClone(seed), options.width, options.height, spacing);
    resolveDynamicOverlaps(graph, index, trial, initialOrders, options.width, options.height);
    return { seedIndex, positions: trial };
  });
}

export function layoutFreePortGraph(graph: FreePortRoutedGraph, options: {
  width: number;
  height: number;
  spacing?: number;
  seedCount?: number;
  allowHardGeometryFailure?: boolean;
}): FreePortLayoutResult {
  const retryableGeometryFailure = (error: unknown) => error instanceof Error
    && (error.message.startsWith("No obstacle-free orthogonal routes could be found")
      || error.message.startsWith("A layout failed hard geometry acceptance"));
  let lastError: unknown;
  for (const scale of [1, 1.5, 2]) {
    try {
      return layoutFreePortGraphInternal(graph, {
        ...options,
        width: Math.ceil(options.width * scale),
        height: Math.ceil(options.height * scale),
      });
    } catch (error) {
      lastError = error;
      if (options.allowHardGeometryFailure || !retryableGeometryFailure(error) || scale === 2) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Node-only async runner supplies independently optimized initial-seed basins. */
export function layoutFreePortGraphWithSeedRuns(
  graph: FreePortRoutedGraph,
  options: { width: number; height: number; spacing?: number; seedCount?: number; allowHardGeometryFailure?: boolean },
  seedRuns: readonly FreePortSeedOptimizationResult[],
): FreePortLayoutResult {
  return layoutFreePortGraphInternal(graph, options, new Map(seedRuns.map(run => [run.seedIndex, run])));
}

export function freePortNodeOverlaps(graph: FreePortGraph, layout: FreePortLayout): number {
  let overlaps = 0;
  for (let i = 0; i < graph.nodes.length; i += 1) for (let j = i + 1; j < graph.nodes.length; j += 1) {
    const a = layout.bounds[graph.nodes[i].id], b = layout.bounds[graph.nodes[j].id];
    if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) overlaps += 1;
  }
  return overlaps;
}
