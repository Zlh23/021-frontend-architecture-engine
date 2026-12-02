import { FREE_PORT_BEND_LENGTH_EQUIVALENT_PX, FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_VERTICAL_PITCH, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, MIN_NODE_GAP_FOR_ROUTING } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortEdge, FreePortNode, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { countFreePortTreeBendsWithBranchTurns } from "./freePortRouting.ts";
import { analyzeOrthogonalRouteSet, type PortPoint, type PortRoute } from "./portOrdering.ts";
import { countOrthogonalPathBends, scoreRouteSet, sectionsOf } from "./freePortRouteQuality.ts";
import { routeGraph } from "./freePortRouteSearch.ts";
import { containerGroupBounds, externalNodesAvoidGroups, facingSide, geometryFor, nodePortOrderKey, type IndexedGraph, visibleNodePortIds } from "./freePortGeometry.ts";
import { recordLayoutScoringCall } from "./freePortTiming.ts";
import { positionsAreValidAt } from "./freePortRouteQuality.ts";



function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const results: T[][] = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const suffix of permutations(rest)) results.push([items[index], ...suffix]);
  }
  return results;
}


export function portReorderCandidates<T>(order: T[]): T[][] {
  if (order.length <= 7) return permutations(order);
  const candidates: T[][] = [];
  for (let from = 0; from < order.length; from += 1) for (let to = 0; to < order.length; to += 1) {
    if (from === to) continue;
    const candidate = [...order], [port] = candidate.splice(from, 1);
    candidate.splice(to, 0, port);
    candidates.push(candidate);
  }
  return candidates;
}


/** Target graphBounds width/height for FreePort placement (3:2 landscape preference). */
export const TARGET_LAYOUT_ASPECT = 1.5;
// A factor-two aspect-ratio error costs as much as a four-fold area reduction.
// Both terms are dimensionless in log space and are evaluated together.
export const ASPECT_AREA_SCORE_WEIGHT = 2;
// One px of input-induced Node height is initially valued at 1.75 px of route
// length. With the fixed 22 px Port pitch, one extra height step costs 38.5 px.
export const INPUT_HEIGHT_LENGTH_EQUIVALENT = 1.75;

function routedAestheticCost(score: {
  totalLength: number;
  bends: number;
  inputSideHeightPenalty: number;
}): number {
  return score.totalLength
    + score.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX
    + score.inputSideHeightPenalty * INPUT_HEIGHT_LENGTH_EQUIVALENT;
}


function aspectRatioError(width: number, height: number): number {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.abs(Math.log((width / height) / TARGET_LAYOUT_ASPECT));
}


function infeasibleLayoutScore(
  geometry: ReturnType<typeof geometryFor>,
  containerGroupBounds: Record<string, FreePortBounds>,
  repair: { distance: number; focusNodeIds: string[] },
  failedEdgeIds: string[] = [],
  partialRoutes: PortRoute[] = [],
  spacing = 0,
) {
  const partialMetrics = analyzeOrthogonalRouteSet(partialRoutes, spacing);
  const partialLength = partialRoutes.reduce((sum, route) => sum + sectionsOf(route).reduce((part, section) => part + section.points.slice(1).reduce((length, point, i) => length + Math.hypot(point.x - section.points[i].x, point.y - section.points[i].y), 0), 0), 0);
  const partialBends = partialRoutes.reduce((sum, route) => sum + (route.sections
    ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
    : countOrthogonalPathBends(route.points)), 0);
  return {
    geometry,
    containerGroupBounds,
    routes: partialRoutes,
    // These fields rank only beam-search intermediates. A partial or invalid
    // state remains infeasible and is never accepted as a layout result.
    repairStage: partialRoutes.length || failedEdgeIds.length ? 1 : 0,
    repairDistance: repair.distance,
    repairMissingRoutes: failedEdgeIds.length,
    failedEdgeIds,
    repairFocusNodeIds: repair.focusNodeIds,
    repairCrossings: partialMetrics.crossings,
    repairLaneViolations: partialMetrics.laneViolationRouteIds.length,
    repairRouteCost: partialLength + partialBends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX,
    crossings: Number.POSITIVE_INFINITY,
    laneViolations: Number.POSITIVE_INFINITY,
    laneViolationRouteIds: [] as string[],
    directionPreferencePenalty: Number.POSITIVE_INFINITY,
    inputSideHeightPenalty: Number.POSITIVE_INFINITY,
    aspectRatioError: Number.POSITIVE_INFINITY,
    sideConflictPenalty: Number.POSITIVE_INFINITY,
    spacingPreference: Number.POSITIVE_INFINITY,
    nodeOverlaps: Number.POSITIVE_INFINITY,
    compactGapPenalty: Number.POSITIVE_INFINITY,
    bends: Number.POSITIVE_INFINITY,
    totalLength: Number.POSITIVE_INFINITY,
  };
}


type LayoutScoreResult = ReturnType<typeof computeLayoutScore>;
type LayoutScoreCache = { values: Map<string, LayoutScoreResult>; hits: number; misses: number; evictions: number };
const MAX_LAYOUT_SCORE_CACHE_ENTRIES = 256;
const groupBoundaryRoleCache = new WeakMap<FreePortRoutedGraph, { groupId: string; incoming: Set<string>; outgoing: Set<string> }>();

/** Softly prefer inbound peers left of the Group and outbound peers right of it. */
function groupBoundaryDirectionPenalty(
  graph: FreePortRoutedGraph,
  nodeBounds: Record<string, FreePortBounds>,
  groupBounds: Record<string, FreePortBounds>,
): number {
  const groupId = graph.containerGroups?.[0]?.id;
  if (!groupId) return 0;
  let roles = groupBoundaryRoleCache.get(graph);
  if (!roles || roles.groupId !== groupId) {
    const nodeByPort = new Map(graph.nodes.flatMap(node =>
      node.groups.flatMap(group => group.portIds.map(portId => [portId, node] as const))));
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const edge of graph.edges) {
      const source = nodeByPort.get(edge.sourcePortId);
      if (!source) continue;
      for (const targetPortId of freePortEdgeTargets(edge)) {
        const target = nodeByPort.get(targetPortId);
        if (!target || source.containerGroupId === target.containerGroupId) continue;
        if (source.containerGroupId === groupId && target.containerGroupId !== groupId) outgoing.add(target.id);
        else if (source.containerGroupId !== groupId && target.containerGroupId === groupId) incoming.add(source.id);
      }
    }
    roles = { groupId, incoming, outgoing };
    groupBoundaryRoleCache.set(graph, roles);
  }
  const frame = groupBounds[groupId];
  if (!frame) return 0;
  const middleX = frame.x + frame.width / 2;
  let penalty = 0;
  for (const nodeId of roles.incoming) {
    const bounds = nodeBounds[nodeId];
    if (bounds && bounds.x + bounds.width / 2 >= middleX) penalty += 1;
  }
  for (const nodeId of roles.outgoing) {
    const bounds = nodeBounds[nodeId];
    if (bounds && bounds.x + bounds.width / 2 <= middleX) penalty += 1;
  }
  return penalty;
}

const layoutScoreCaches = new WeakMap<FreePortRoutedGraph, LayoutScoreCache>();

function recordKey<T>(record: Record<string, T>, mapValue: (value: T) => unknown = value => value): unknown[] {
  return Object.keys(record).sort().map(key => [key, mapValue(record[key])]);
}

function scoreCacheKey(
  index: IndexedGraph,
  positions: Record<string, PortPoint>,
  portOrders: Record<string, string[]>,
  sideChoices: Record<string, FreePortSide>,
  refineGlobalCrossings: boolean,
  allowPartialRoutesForSearch: boolean,
  refineAestheticRoutes: boolean,
  routeOverrides: Record<string, PortRoute>,
  routePriorityIds: readonly string[],
  portPositionOverrides: Record<string, PortPoint>,
): string {
  return JSON.stringify([
    index.spacing,
    recordKey(positions, point => [point.x === 0 ? 0 : point.x, point.y === 0 ? 0 : point.y]),
    recordKey(portOrders, order => order),
    recordKey(sideChoices),
    refineGlobalCrossings,
    allowPartialRoutesForSearch,
    refineAestheticRoutes,
    Object.keys(routeOverrides).sort().map(id => [id, routeOverrides[id].points.map(point => [point.x, point.y])]),
    [...routePriorityIds].sort(),
    recordKey(portPositionOverrides, point => [point.x, point.y]),
  ]);
}

/**
 * Exact bounded memoization for repeated full-state evaluations inside one
 * layout run. The cache is per graph identity, cleared at each top-level run,
 * and capped so large randomized samples cannot retain unbounded route trees.
 */
export function clearLayoutScoreCache(graph: FreePortRoutedGraph): void {
  layoutScoreCaches.set(graph, { values: new Map(), hits: 0, misses: 0, evictions: 0 });
}

export function layoutScoreCacheStats(graph: FreePortRoutedGraph): { hits: number; misses: number; evictions: number; entries: number } {
  const cache = layoutScoreCaches.get(graph);
  return { hits: cache?.hits ?? 0, misses: cache?.misses ?? 0, evictions: cache?.evictions ?? 0, entries: cache?.values.size ?? 0 };
}

export function mergeExternalLayoutScoreCacheStats(
  graph: FreePortRoutedGraph,
  external: Pick<ReturnType<typeof layoutScoreCacheStats>, "hits" | "misses" | "evictions">,
): void {
  const cache = layoutScoreCaches.get(graph);
  if (!cache) return;
  cache.hits += external.hits;
  cache.misses += external.misses;
  cache.evictions += external.evictions;
}

export function layoutScore(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide> = {}, refineGlobalCrossings = false, allowPartialRoutesForSearch = false, refineAestheticRoutes = true, routeOverrides: Record<string, PortRoute> = {}, routePriorityIds: readonly string[] = [], portPositionOverrides: Record<string, PortPoint> = {}): LayoutScoreResult {
  const startedAt = performance.now();
  let cache = layoutScoreCaches.get(graph);
  if (!cache) {
    clearLayoutScoreCache(graph);
    cache = layoutScoreCaches.get(graph)!;
  }
  const key = scoreCacheKey(index, positions, portOrders, sideChoices, refineGlobalCrossings, allowPartialRoutesForSearch, refineAestheticRoutes, routeOverrides, routePriorityIds, portPositionOverrides);
  const cached = cache.values.get(key);
  if (cached) {
    cache.hits += 1;
    cache.values.delete(key);
    cache.values.set(key, cached);
    recordLayoutScoringCall(performance.now() - startedAt, true);
    return cached;
  }
  cache.misses += 1;
  const score = computeLayoutScore(graph, index, positions, portOrders, sideChoices, refineGlobalCrossings, allowPartialRoutesForSearch, refineAestheticRoutes, routeOverrides, routePriorityIds, portPositionOverrides);
  cache.values.set(key, score);
  if (cache.values.size > MAX_LAYOUT_SCORE_CACHE_ENTRIES) {
    const oldestKey = cache.values.keys().next().value;
    if (oldestKey !== undefined) {
      cache.values.delete(oldestKey);
      cache.evictions += 1;
    }
  }
  recordLayoutScoringCall(performance.now() - startedAt, false);
  return score;
}

function computeLayoutScore(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide> = {}, refineGlobalCrossings = false, allowPartialRoutesForSearch = false, refineAestheticRoutes = true, routeOverrides: Record<string, PortRoute> = {}, routePriorityIds: readonly string[] = [], portPositionOverrides: Record<string, PortPoint> = {}) {
  const geometry = geometryFor(graph, index, positions, portOrders, sideChoices, portPositionOverrides);
  const containerGroups = containerGroupBounds(graph, geometry.bounds, index.spacing);
  const nodeClearance = MIN_NODE_GAP_FOR_ROUTING(index.spacing);
  const axisGap = (a: FreePortBounds, b: FreePortBounds) => ({
    x: Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width)),
    y: Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height)),
  });
  const repair = { distance: 0, focusNodeIds: new Set<string>() };
  const addClearanceDeficit = (a: FreePortBounds, b: FreePortBounds, aId: string, bId: string, clearance: number) => {
    const gap = axisGap(a, b);
    if (gap.x >= clearance || gap.y >= clearance) return;
    repair.distance += Math.min(clearance - gap.x, clearance - gap.y);
    repair.focusNodeIds.add(aId);
    repair.focusNodeIds.add(bId);
  };
  for (let i = 0; i < graph.nodes.length; i += 1) for (let j = i + 1; j < graph.nodes.length; j += 1) {
    const a = graph.nodes[i], b = graph.nodes[j];
    addClearanceDeficit(geometry.bounds[a.id], geometry.bounds[b.id], a.id, b.id, nodeClearance);
  }
  for (const node of graph.nodes) {
    if (node.containerGroupId) continue;
    for (const [groupId, groupBounds] of Object.entries(containerGroups)) {
      const before = repair.distance;
      addClearanceDeficit(geometry.bounds[node.id], groupBounds, node.id, groupId, index.spacing);
      // Group bounds are derived from member nodes and therefore aren't movable
      // as an independent node; keep focus on the external Node only.
      if (repair.distance > before) repair.focusNodeIds.add(node.id);
    }
  }
  const repairInfo = { distance: repair.distance, focusNodeIds: [...repair.focusNodeIds].filter(id => graph.nodes.some(node => node.id === id)) };
  if (!externalNodesAvoidGroups(graph, geometry.bounds, containerGroups, index.spacing) || repair.distance > 0.001) {
    return infeasibleLayoutScore(geometry, containerGroups, repairInfo, [], [], index.spacing);
  }
  const dynamicNodeOverlap = graph.nodes.some((node, nodeIndex) => graph.nodes.slice(nodeIndex + 1).some(other => {
    const a = geometry.bounds[node.id], b = geometry.bounds[other.id];
    // Geometry is serialized as decimal pixel coordinates. Treat a gap that
    // differs from the required clearance only by floating-point roundoff as
    // exact clearance; otherwise boundary-touching Nodes can become infeasible.
    const clearance = Math.max(0, MIN_NODE_GAP_FOR_ROUTING(index.spacing) - 0.001);
    return a.x < b.x + b.width + clearance && a.x + a.width + clearance > b.x
      && a.y < b.y + b.height + clearance && a.y + a.height + clearance > b.y;
  }));
  if (dynamicNodeOverlap) return infeasibleLayoutScore(geometry, containerGroups, repairInfo, [], [], index.spacing);
  let routes: PortRoute[];
  const failedEdgeIds: string[] = [];
  try {
    routes = routeGraph(graph, index, geometry, refineGlobalCrossings, allowPartialRoutesForSearch ? failedEdgeIds : undefined, refineAestheticRoutes, routeOverrides, routePriorityIds);
  } catch {
    // Preserve a useful failed state for the search instead of collapsing every
    // route failure to the same all-Infinity score.
    return infeasibleLayoutScore(geometry, containerGroups, repairInfo, graph.edges.map(edge => edge.id), [], index.spacing);
  }
  if (failedEdgeIds.length) {
    const failedNodes = failedEdgeIds.flatMap(id => {
      const edge = graph.edges.find(candidate => candidate.id === id);
      return edge ? [edge.sourcePortId, ...freePortEdgeTargets(edge)].map(portId => index.nodeByPort.get(portId)?.id).filter((nodeId): nodeId is string => Boolean(nodeId)) : [];
    });
    return infeasibleLayoutScore(geometry, containerGroups, {
      distance: repairInfo.distance,
      focusNodeIds: [...new Set([...repairInfo.focusNodeIds, ...failedNodes])],
    }, failedEdgeIds, routes, index.spacing);
  }
  const routeMetrics = analyzeOrthogonalRouteSet(routes, index.spacing);
  const crossings = routeMetrics.crossings;
  const laneViolations = routeMetrics.laneViolationRouteIds.length;
  const inputSideHeightPenalty = graph.nodes.reduce((sum, node) => {
    const outputCount = node.groups
      .filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group))
      .reduce((count, group) => count + group.portIds.filter(portId => geometry.sides[portId] === "east" || geometry.sides[portId] === "west").length, 0);
    const outputOnlyHeight = Math.max(node.height, FREE_PORT_NODE_BASE_HEIGHT + Math.max(0, outputCount - 1) * FREE_PORT_VERTICAL_PITCH);
    return sum + Math.max(0, geometry.bounds[node.id].height - outputOnlyHeight);
  }, 0);
  const groupByPort = new Map(graph.nodes.flatMap(node =>
    node.groups.flatMap(group => group.portIds.map(portId => [portId, group] as const))));
  const directionPreferencePenalty = graph.edges.reduce((sum, edge) => {
    const source = index.nodeByPort.get(edge.sourcePortId)!;
    return sum + freePortEdgeTargets(edge).reduce((targetSum, portId) => {
      const target = index.nodeByPort.get(portId)!;
      if (target.id === source.id) return targetSum;
      const forwardPenalty = positions[source.id].x + index.spacing < positions[target.id].x ? 0 : 1;
      const sourceGroup = groupByPort.get(edge.sourcePortId);
      const sourceFacingPenalty = sourceGroup?.direction === "output"
        && geometry.sides[edge.sourcePortId] !== (positions[target.id].x >= positions[source.id].x ? "east" : "west") ? 1 : 0;
      const targetGroup = groupByPort.get(portId);
      const targetFacingPenalty = targetGroup?.direction === "input"
        && geometry.sides[portId] !== facingSide(positions[source.id].x - positions[target.id].x, positions[source.id].y - positions[target.id].y) ? 1 : 0;
      return targetSum + forwardPenalty + sourceFacingPenalty + targetFacingPenalty;
    }, 0);
  }, 0) + groupBoundaryDirectionPenalty(graph, geometry.bounds, containerGroups);
  const spacingPreference = routeMetrics.spacingPreference;
  let sideConflictPenalty = 0;
  for (const node of graph.nodes) {
    const inputs = node.groups.filter(group => group.direction === "input");
    const outputs = node.groups.filter(group => group.direction === "output").flatMap(group => group.portIds);
    for (const input of inputs) for (const outputPortId of outputs) {
      if (geometry.sides[input.id] === geometry.sides[outputPortId]) sideConflictPenalty += 1;
    }
  }
  let nodeOverlaps = 0, compactGapPenalty = 0;
  for (let i = 0; i < graph.nodes.length; i += 1) for (let j = i + 1; j < graph.nodes.length; j += 1) {
    const a = geometry.bounds[graph.nodes[i].id], b = geometry.bounds[graph.nodes[j].id];
    if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) nodeOverlaps += 1;
    const gapX = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
    const gapY = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
    compactGapPenalty += Math.max(0, index.spacing - Math.hypot(gapX, gapY)) ** 2;
  }
  const totalLength = routes.reduce((sum, route) => sum + sectionsOf(route).reduce((part, section) => part + section.points.slice(1).reduce((length, point, i) => length + Math.hypot(point.x - section.points[i].x, point.y - section.points[i].y), 0), 0), 0);
  const bends = routes.reduce((sum, route) => sum + (route.sections
    ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
    : countOrthogonalPathBends(route.points)), 0);
  // Match displayed graphBounds: nodes + groups + route points → 3:2 target.
  const routePts = routes.flatMap(route => (route.sections?.flatMap(section => section.points) ?? route.points));
  const boxes = [...Object.values(geometry.bounds), ...Object.values(containerGroups)];
  const xs = [
    ...boxes.flatMap(b => [b.x, b.x + b.width]),
    ...routePts.map(p => p.x),
  ];
  const ys = [
    ...boxes.flatMap(b => [b.y, b.y + b.height]),
    ...routePts.map(p => p.y),
  ];
  const aspectErr = aspectRatioError(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return {
    geometry,
    containerGroupBounds: containerGroups,
    routes,
    repairStage: laneViolations === 0 ? 2 : 1,
    repairDistance: 0,
    repairMissingRoutes: 0,
    failedEdgeIds: routeMetrics.laneViolationRouteIds,
    repairFocusNodeIds: [] as string[],
    repairCrossings: crossings,
    repairLaneViolations: laneViolations,
    repairRouteCost: totalLength + bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX + inputSideHeightPenalty * INPUT_HEIGHT_LENGTH_EQUIVALENT,
    crossings,
    laneViolations,
    laneViolationRouteIds: routeMetrics.laneViolationRouteIds,
    directionPreferencePenalty,
    inputSideHeightPenalty,
    aspectRatioError: aspectErr,
    sideConflictPenalty,
    spacingPreference,
    nodeOverlaps,
    compactGapPenalty,
    bends,
    totalLength,
  };
}


export function footprintSize(score: ReturnType<typeof layoutScore>): { width: number; height: number; area: number; perimeter: number } {
  const bounds = Object.values(score.geometry.bounds);
  const points = [
    ...bounds.flatMap(box => [
      { x: box.x, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
    ]),
    ...Object.values(score.containerGroupBounds).flatMap(box => [
      { x: box.x, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
    ]),
    ...score.routes.flatMap(route => route.points),
  ];
  const left = Math.min(...points.map(point => point.x));
  const right = Math.max(...points.map(point => point.x));
  const top = Math.min(...points.map(point => point.y));
  const bottom = Math.max(...points.map(point => point.y));
  const width = right - left, height = bottom - top;
  return { width, height, area: width * height, perimeter: 2 * (width + height) };
}


export function containerGroupArea(score: ReturnType<typeof layoutScore>): number {
  return Object.values(score.containerGroupBounds).reduce((area, bounds) => area + bounds.width * bounds.height, 0);
}


export function totalRouteBends(score: ReturnType<typeof layoutScore>): number {
  return score.routes.reduce((sum, route) => sum + (route.sections
    ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
    : countOrthogonalPathBends(route.points)), 0);
}

/** Joint geometric objective: reduce occupied area while approaching 3:2. */
export function layoutShapeCost(score: ReturnType<typeof layoutScore>): number {
  const area = Math.max(1, footprintSize(score).area);
  return Math.log(area) + ASPECT_AREA_SCORE_WEIGHT * score.aspectRatioError;
}


export function isMoreCompactLayout(candidate: ReturnType<typeof layoutScore>, current: ReturnType<typeof layoutScore>): boolean {
  // Compaction shares one geometric objective with landscape selection. Keep
  // routing and clearance constraints monotone, then jointly score area + 3:2.
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.laneViolations !== current.laneViolations) return candidate.laneViolations < current.laneViolations;
  const candidateRouteCost = routedAestheticCost(candidate), currentRouteCost = routedAestheticCost(current);
  if (Math.abs(candidateRouteCost - currentRouteCost) > 0.01) return candidateRouteCost < currentRouteCost;
  const candidateShapeCost = layoutShapeCost(candidate), currentShapeCost = layoutShapeCost(current);
  if (Math.abs(candidateShapeCost - currentShapeCost) > 1e-6) return candidateShapeCost < currentShapeCost;
  const candidateFootprint = footprintSize(candidate), currentFootprint = footprintSize(current);
  if (Math.abs(candidateFootprint.perimeter - currentFootprint.perimeter) > 0.01) return candidateFootprint.perimeter < currentFootprint.perimeter;
  const candidateGroupArea = containerGroupArea(candidate), currentGroupArea = containerGroupArea(current);
  if (Math.abs(candidateGroupArea - currentGroupArea) > 0.01) return candidateGroupArea < currentGroupArea;
  if (Math.abs(candidate.aspectRatioError - current.aspectRatioError) > 1e-6) return candidate.aspectRatioError < current.aspectRatioError;
  if (candidate.sideConflictPenalty !== current.sideConflictPenalty) return candidate.sideConflictPenalty < current.sideConflictPenalty;
  if (candidate.directionPreferencePenalty !== current.directionPreferencePenalty) return candidate.directionPreferencePenalty < current.directionPreferencePenalty;
  if (Math.abs(candidate.spacingPreference - current.spacingPreference) > 0.01) return candidate.spacingPreference < current.spacingPreference;
  return candidate.compactGapPenalty < current.compactGapPenalty - 0.01;
}


/** How far nodes + groups + routes stick out past the canvas inset box (0 = fully inside). */
export function footprintOverflowAmount(
  score: ReturnType<typeof layoutScore>,
  width: number,
  height: number,
  inset: number,
): number {
  const left = inset, top = inset, right = width - inset, bottom = height - inset;
  let overflow = 0;
  const addBox = (box: FreePortBounds) => {
    overflow += Math.max(0, left - box.x);
    overflow += Math.max(0, top - box.y);
    overflow += Math.max(0, box.x + box.width - right);
    overflow += Math.max(0, box.y + box.height - bottom);
  };
  const addPoint = (point: PortPoint) => {
    overflow += Math.max(0, left - point.x);
    overflow += Math.max(0, top - point.y);
    overflow += Math.max(0, point.x - right);
    overflow += Math.max(0, point.y - bottom);
  };
  for (const box of Object.values(score.geometry.bounds)) addBox(box);
  for (const box of Object.values(score.containerGroupBounds)) addBox(box);
  for (const route of score.routes) {
    for (const point of (route.sections?.flatMap(section => section.points) ?? route.points)) addPoint(point);
  }
  return overflow;
}


/** Crossing count is the primary objective; aesthetic costs only break ties. */
export function isBetterLayoutScore(candidate: ReturnType<typeof layoutScore>, current: ReturnType<typeof layoutScore>): boolean {
  const candidateStage = candidate.repairStage ?? (Number.isFinite(candidate.crossings) ? 2 : 0);
  const currentStage = current.repairStage ?? (Number.isFinite(current.crossings) ? 2 : 0);
  if (candidateStage !== currentStage) return candidateStage > currentStage;
  if (candidateStage === 0 && Math.abs(candidate.repairDistance - current.repairDistance) > 0.01) {
    return candidate.repairDistance < current.repairDistance;
  }
  if (candidateStage === 1) {
    // A partial/in-progress state is still ranked by the same primary layout
    // goal: remove crossings first. Route completeness and lane clearance are
    // hard acceptance checks, but must not hide a zero-crossing basin from the
    // next joint-search layer while it is being repaired.
    if (candidate.repairMissingRoutes !== current.repairMissingRoutes) return candidate.repairMissingRoutes < current.repairMissingRoutes;
    if (candidate.repairCrossings !== current.repairCrossings) return candidate.repairCrossings < current.repairCrossings;
    if (candidate.failedEdgeIds.length !== current.failedEdgeIds.length) return candidate.failedEdgeIds.length < current.failedEdgeIds.length;
    if (candidate.repairLaneViolations !== current.repairLaneViolations) return candidate.repairLaneViolations < current.repairLaneViolations;
    if (Math.abs(candidate.repairRouteCost - current.repairRouteCost) > 0.01) return candidate.repairRouteCost < current.repairRouteCost;
    return false;
  }
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.laneViolations !== current.laneViolations) return candidate.laneViolations < current.laneViolations;
  // Compare turns, length, and input-caused height in one common route cost.
  const candidateRouteCost = routedAestheticCost(candidate), currentRouteCost = routedAestheticCost(current);
  if (Math.abs(candidateRouteCost - currentRouteCost) > 0.01) return candidateRouteCost < currentRouteCost;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (Math.abs(candidate.totalLength - current.totalLength) > 0.01) return candidate.totalLength < current.totalLength;
  if (candidate.sideConflictPenalty !== current.sideConflictPenalty) return candidate.sideConflictPenalty < current.sideConflictPenalty;
  if (candidate.directionPreferencePenalty !== current.directionPreferencePenalty) return candidate.directionPreferencePenalty < current.directionPreferencePenalty;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  // After crossings, lane clearance, turn/length cost, and the 3:2 direction
  // preference are tied, let joint search descend toward a smaller actual
  // drawing footprint. Previously only the later compactor saw this measure,
  // so a compacting move could not serve as the first step of a better joint
  // Port/Node decision.
  const candidateShapeCost = layoutShapeCost(candidate), currentShapeCost = layoutShapeCost(current);
  if (Math.abs(candidateShapeCost - currentShapeCost) > 1e-6) return candidateShapeCost < currentShapeCost;
  if (Math.abs(candidate.spacingPreference - current.spacingPreference) > 0.01) return candidate.spacingPreference < current.spacingPreference;
  return candidate.compactGapPenalty < current.compactGapPenalty - 0.01;
}


export function countImprovingPortReorders(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide>): number {
  // The returned optimized layout is scored with the full-route rip-up/reroute
  // pass. Use that same objective here; comparing it with greedy route scores
  // can report improvements that do not exist in the emitted layout.
  const current = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  let improvements = 0;
  for (const node of graph.nodes.filter(candidate => candidate.groups.length > 1 && candidate.groups.every(group => group.order === "variable"))) {
    const key = nodePortOrderKey(node.id), order = portOrders[key] ?? visibleNodePortIds(node);
    for (const candidateOrder of portReorderCandidates(order)) {
      if (candidateOrder.every((portId, portIndex) => portId === order[portIndex])) continue;
      if (isBetterLayoutScore(layoutScore(graph, index, positions, { ...portOrders, [key]: candidateOrder }, sideChoices, true), current)) improvements += 1;
    }
  }
  for (const node of graph.nodes) for (const group of node.groups) {
    if (node.groups.length > 1 && node.groups.every(candidate => candidate.order === "variable")) continue;
    if (group.order !== "variable" || group.portIds.length <= 1) continue;
    const order = portOrders[group.id] ?? group.portIds;
    for (const candidateOrder of portReorderCandidates(order)) {
      if (candidateOrder.every((portId, portIndex) => portId === order[portIndex])) continue;
      if (isBetterLayoutScore(layoutScore(graph, index, positions, { ...portOrders, [group.id]: candidateOrder }, sideChoices, true), current)) improvements += 1;
    }
  }
  return improvements;
}


export function countImprovingNodeSwaps(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  positions: Record<string, PortPoint>,
  portOrders: Record<string, string[]>,
  sideChoices: Record<string, FreePortSide>,
  width: number,
  height: number,
): number {
  const current = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  let improvements = 0;
  for (let left = 0; left < graph.nodes.length; left += 1) for (let right = left + 1; right < graph.nodes.length; right += 1) {
    const candidate = structuredClone(positions), first = graph.nodes[left], second = graph.nodes[right];
    [candidate[first.id], candidate[second.id]] = [candidate[second.id], candidate[first.id]];
    const candidateBounds = geometryFor(graph, index, candidate, portOrders, sideChoices).bounds;
    if (!positionsAreValidAt(graph, candidate, width, height, index.spacing, candidateBounds)) continue;
    if (isBetterLayoutScore(layoutScore(graph, index, candidate, portOrders, sideChoices, true), current)) improvements += 1;
  }
  return improvements;
}
