import { containerGroupBounds, facingSide, GROUP_HEADER_HEIGHT, geometryFor, indexGraph, type IndexedGraph } from "./freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_BEND_LENGTH_EQUIVALENT_PX, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_HEIGHT, deriveFreePortJunctions, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, measureFreePortNodeSize, measureFreePortTextWidth, resolveFreePortPortRole, MIN_NODE_GAP_FOR_ROUTING } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortContainerGroup, FreePortEdge, FreePortGraph, FreePortGroup, FreePortLayout, FreePortLayoutResult, FreePortNode, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { layoutNodeHeight } from "./freePortNodeMetrics.ts";
import { analyzeOrthogonalRouteSet, type PortPoint, type PortRoute, type PortRouteSection } from "./routeGeometry.ts";
import { countFreePortTreeBendsWithBranchTurns, routeAvoidsUnlinkedContainerGroups } from "./freePortRouting.ts";

export function layoutSatisfiesHardGeometry(
  graph: FreePortRoutedGraph,
  positions: Record<string, PortPoint>,
  routes: PortRoute[],
  spacing: number,
  routedNodeBounds: Record<string, FreePortBounds> | undefined,
  portOrders: Record<string, string[]>,
  sideChoices: Record<string, FreePortSide>,
): { ok: boolean; pairwiseClear: boolean; laneClean: boolean; portLabelsClean: boolean; portLabelCollisions: string[]; orthogonal: boolean; groupBoundaryClean: boolean; groupBoundaryViolations: string[] } {
  const pairwiseClear = nodesPairwiseClearAt(graph, positions, spacing, routedNodeBounds);
  const laneClean = routeIdsWithSubSpacingClearance(routes, spacing).length === 0;
  const orthogonal = routes.every(route => sectionsOf(route).every(section => section.points.slice(1).every((point, index) => {
    const previous = section.points[index];
    return Math.abs(point.x - previous.x) < 0.01 || Math.abs(point.y - previous.y) < 0.01;
  })));
  const index = indexGraph(graph, spacing);
  const geometry = geometryFor(graph, index, positions, portOrders, sideChoices);
  const portLabelBoxes = graph.nodes.flatMap(node => {
    const bounds = geometry.bounds[node.id];
    const centerX = bounds.x + bounds.width / 2;
    return node.groups.filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group))
      .flatMap(group => group.portIds.map(portId => {
        const label = group.portLabels?.[portId] || portId;
        const width = Math.min(bounds.width - 20, Math.max(40, measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18));
        const point = geometry.ports[portId];
        return { portId, x: centerX - width / 2, y: point.y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2, width, height: FREE_PORT_OUTPUT_LABEL_HEIGHT };
      }));
  });
  const portLabelCollisions: string[] = [];
  for (let first = 0; first < portLabelBoxes.length; first += 1) for (let second = first + 1; second < portLabelBoxes.length; second += 1) {
    const a = portLabelBoxes[first], b = portLabelBoxes[second];
    if (Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 0.01
      && Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 0.01) {
      portLabelCollisions.push(`${a.portId}:${b.portId}`);
    }
  }
  const portLabelsClean = portLabelCollisions.length === 0;
  const groups = containerGroupBounds(graph, geometry.bounds, spacing);
  const edges = new Map(graph.edges.map(edge => [edge.id, edge]));
  const groupBoundaryViolations = routes.flatMap(route => {
    const edge = edges.get(route.id);
    return edge !== undefined && routeAvoidsUnlinkedContainerGroups(route, edge, index, groups) ? [] : [route.id];
  });
  const groupBoundaryClean = groupBoundaryViolations.length === 0;
  return { ok: pairwiseClear && laneClean && portLabelsClean && orthogonal && groupBoundaryClean, pairwiseClear, laneClean, portLabelsClean, portLabelCollisions, orthogonal, groupBoundaryClean, groupBoundaryViolations };
}


/** Every distinct routed line pair must keep the full clearance, including near corners. */
export function routeIdsWithSubSpacingClearance(routes: PortRoute[], minimumSpacing: number): string[] {
  return analyzeOrthogonalRouteSet(routes, minimumSpacing, { crossings: false, spacingPreference: false }).laneViolationRouteIds;
}


export function portRouteLength(route: PortRoute): number {
  const sections = route.sections ?? [{ id: route.id, role: "trunk" as const, points: route.points }];
  return sections.reduce((sum, section) => sum + section.points.slice(1).reduce((part, point, index) =>
    part + Math.abs(point.x - section.points[index].x) + Math.abs(point.y - section.points[index].y), 0), 0);
}


export function isBetterRouteScore(
  candidate: { crossings: number; laneViolations: number; bends: number; totalLength: number; spacingPreference: number },
  current: { crossings: number; laneViolations: number; bends: number; totalLength: number; spacingPreference: number },
): boolean {
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.laneViolations !== current.laneViolations) return candidate.laneViolations < current.laneViolations;
  const candidateCost = candidate.totalLength + candidate.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
  const currentCost = current.totalLength + current.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
  if (Math.abs(candidateCost - currentCost) > 0.01) return candidateCost < currentCost;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (Math.abs(candidate.totalLength - current.totalLength) > 0.01) return candidate.totalLength < current.totalLength;
  return candidate.spacingPreference < current.spacingPreference - 0.01;
}

export function countOrthogonalPathBends(points: PortPoint[]): number {
  let bends = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const before = points[i - 1], at = points[i], after = points[i + 1];
    if (Math.hypot(at.x - before.x, at.y - before.y) < 0.01
      || Math.hypot(after.x - at.x, after.y - at.y) < 0.01) continue;
    if ((Math.abs(before.y - at.y) < 0.01) !== (Math.abs(at.y - after.y) < 0.01)) bends += 1;
  }
  return bends;
}


export function scoreRouteSet(routes: PortRoute[], spacing: number) {
  const routeMetrics = analyzeOrthogonalRouteSet(routes, spacing);
  return {
    crossings: routeMetrics.crossings,
    laneViolations: routeMetrics.laneViolationRouteIds.length,
    laneViolationRouteIds: routeMetrics.laneViolationRouteIds,
    spacingPreference: routeMetrics.spacingPreference,
    totalLength: routes.reduce((sum, route) => sum + portRouteLength(route), 0),
    bends: routes.reduce((sum, route) => sum + (route.sections
      ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
      : countOrthogonalPathBends(route.points)), 0),
  };
}


export function routeSegmentClearancePenalty(a1: PortPoint, a2: PortPoint, b1: PortPoint, b2: PortPoint, minimumSpacing: number): number {
  const aHorizontal = Math.abs(a1.y - a2.y) < 0.01, bHorizontal = Math.abs(b1.y - b2.y) < 0.01;
  const aMinX = Math.min(a1.x, a2.x), aMaxX = Math.max(a1.x, a2.x);
  const aMinY = Math.min(a1.y, a2.y), aMaxY = Math.max(a1.y, a2.y);
  const bMinX = Math.min(b1.x, b2.x), bMaxX = Math.max(b1.x, b2.x);
  const bMinY = Math.min(b1.y, b2.y), bMaxY = Math.max(b1.y, b2.y);
  const horizontalGap = Math.max(0, aMinX - bMaxX, bMinX - aMaxX);
  const verticalGap = Math.max(0, aMinY - bMaxY, bMinY - aMaxY);
  if (horizontalGap >= minimumSpacing || verticalGap >= minimumSpacing) return 0;
  const parallel = aHorizontal === bHorizontal;
  if (!parallel) {
    const horizontal = aHorizontal ? [a1, a2] : [b1, b2];
    const vertical = aHorizontal ? [b1, b2] : [a1, a2];
    const x = vertical[0].x, y = horizontal[0].y;
    const intersects = x >= Math.min(horizontal[0].x, horizontal[1].x) - 0.01 && x <= Math.max(horizontal[0].x, horizontal[1].x) + 0.01
      && y >= Math.min(vertical[0].y, vertical[1].y) - 0.01 && y <= Math.max(vertical[0].y, vertical[1].y) + 0.01;
    if (intersects) return 0;
  }
  const aLength = Math.hypot(a2.x - a1.x, a2.y - a1.y);
  const bLength = Math.hypot(b2.x - b1.x, b2.y - b1.y);
  const distance = Math.hypot(horizontalGap, verticalGap);
  const overlap = parallel
    ? aHorizontal
      ? Math.max(0, Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX))
      : Math.max(0, Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY))
    : 0;
  const interactionLength = overlap > 0 ? overlap : Math.min(minimumSpacing, aLength, bLength);
  return Math.max(0, minimumSpacing - distance) * interactionLength;
}


export function sectionsOf(route: PortRoute): PortRouteSection[] { return route.sections ?? [{ id: route.id, role: "trunk", points: route.points }]; }


export function routeClearanceBetween(a: PortRoute, b: PortRoute, minimumSpacing: number): number {
  let penalty = 0;
  for (const aSection of sectionsOf(a)) for (const bSection of sectionsOf(b)) for (let ai = 1; ai < aSection.points.length; ai += 1) for (let bi = 1; bi < bSection.points.length; bi += 1) {
    penalty += routeSegmentClearancePenalty(aSection.points[ai - 1], aSection.points[ai], bSection.points[bi - 1], bSection.points[bi], minimumSpacing);
  }
  return penalty;
}


export function routeClearancePenalty(routes: PortRoute[], minimumSpacing: number): number {
  return analyzeOrthogonalRouteSet(routes, minimumSpacing, { crossings: false, laneClearance: false }).spacingPreference;
}


export function freePortRouteSpacingPreference(route: PortRoute, existingRoutes: PortRoute[], minimumSpacing: number): number {
  return existingRoutes.reduce((sum, existing) => sum + routeClearanceBetween(route, existing, minimumSpacing), 0);
}





/**
 * Shift interior parallel trunks by ±spacing (and ±2× / exact gap) when two
 * distinct edges share an overlapping orthognal channel closer than spacing.
 * Only moves interior elbows (never route endpoints / port anchors).
 * Crossings/bends must not rise; accept if glued count drops or spacingPreference improves.
 */
export function repairParallelTrunkSpacing(
  routesIn: PortRoute[],
  minimumSpacing: number,
  preservesObstacleClearance?: (routes: PortRoute[]) => boolean,
  lockedRouteIds: ReadonlySet<string> = new Set(),
): PortRoute[] {
  let routes = clonePortRoutes(routesIn);
  const tipExempt = Math.min(12, minimumSpacing);
  for (let pass = 0; pass < 12; pass += 1) {
    const before = scoreRouteSet(routes, minimumSpacing);
    const beforeGlued = before.laneViolations;
    if (beforeGlued === 0) break;
    let improved = false;
    for (let i = 0; i < routes.length; i += 1) {
      for (let j = i + 1; j < routes.length; j += 1) {
        const a = routes[i], b = routes[j];
        if (lockedRouteIds.has(a.id) && lockedRouteIds.has(b.id)) continue;
        for (let ai = 1; ai < a.points.length; ai += 1) {
          for (let bi = 1; bi < b.points.length; bi += 1) {
            const a1 = a.points[ai - 1], a2 = a.points[ai];
            const b1 = b.points[bi - 1], b2 = b.points[bi];
            const aHoriz = Math.abs(a1.y - a2.y) < 0.01, bHoriz = Math.abs(b1.y - b2.y) < 0.01;
            const aVert = Math.abs(a1.x - a2.x) < 0.01, bVert = Math.abs(b1.x - b2.x) < 0.01;
            if (aHoriz !== bHoriz || (!aHoriz && !aVert)) continue;
            const aInterior = ai > 1 && ai < a.points.length - 1;
            const bInterior = bi > 1 && bi < b.points.length - 1;
            if (!aInterior && !bInterior) continue;
            const aLen = Math.hypot(a2.x - a1.x, a2.y - a1.y);
            const bLen = Math.hypot(b2.x - b1.x, b2.y - b1.y);
            const aTipShort = (ai === 1 || ai === a.points.length - 1) && aLen <= tipExempt + 1e-6;
            const bTipShort = (bi === 1 || bi === b.points.length - 1) && bLen <= tipExempt + 1e-6;
            if (aTipShort || bTipShort) continue;
            const overlap = aHoriz
              ? Math.min(Math.max(a1.x, a2.x), Math.max(b1.x, b2.x)) - Math.max(Math.min(a1.x, a2.x), Math.min(b1.x, b2.x))
              : Math.min(Math.max(a1.y, a2.y), Math.max(b1.y, b2.y)) - Math.max(Math.min(a1.y, a2.y), Math.min(b1.y, b2.y));
            if (overlap <= 1) continue;
            const gap = aHoriz ? Math.abs(a1.y - b1.y) : Math.abs(a1.x - b1.x);
            if (gap + 1e-6 >= minimumSpacing) continue;
            const moveB = lockedRouteIds.has(a.id) || (!lockedRouteIds.has(b.id) && (bInterior || !aInterior));
            if ((moveB && lockedRouteIds.has(b.id)) || (!moveB && lockedRouteIds.has(a.id))) continue;
            const seg = moveB ? bi : ai;
            const routeIndex = moveB ? j : i;
            // Interior segment only: both corners are not route endpoints.
            if (seg <= 1 || seg >= routes[routeIndex].points.length - 1) continue;
            const sign = aHoriz
              ? Math.sign((moveB ? b1.y : a1.y) - (moveB ? a1.y : b1.y)) || 1
              : Math.sign((moveB ? b1.x : a1.x) - (moveB ? a1.x : b1.x)) || 1;
            const need = minimumSpacing - gap;
            const offsets = [
              sign * need,
              -sign * need,
              minimumSpacing, -minimumSpacing,
              2 * minimumSpacing, -2 * minimumSpacing,
              sign * (need + 0.5), -sign * (need + 0.5),
            ];
            for (const delta of offsets) {
              if (Math.abs(delta) < 1e-9) continue;
              const trial = clonePortRoutes(routes);
              shiftRouteInteriorSegment(trial[routeIndex], seg, aHoriz, delta);
              // Lane repair only nudges complete orthogonal elbows. Reject any
              // mutation that disconnects an elbow into a diagonal segment.
              if (trial.some(route => !sectionsOf(route).every(section => section.points.slice(1).every((point, index) => {
                const previous = section.points[index];
                return Math.abs(point.x - previous.x) < 0.01 || Math.abs(point.y - previous.y) < 0.01;
              })))) continue;
              // This final spacing pass moves already-routed segments. Do not
              // let a line-separation improvement move a route into a Node or
              // against a Group/Environment frame.
              if (preservesObstacleClearance && !preservesObstacleClearance(trial)) continue;
              const score = scoreRouteSet(trial, minimumSpacing);
              if (score.crossings > before.crossings) continue;
              if (score.bends > before.bends) continue;
              const afterGlued = score.laneViolations;
              const preferenceWin = score.spacingPreference < before.spacingPreference - 0.01;
              if (afterGlued >= beforeGlued && !preferenceWin) continue;
              routes = trial;
              improved = true;
              break;
            }
            if (improved) break;
          }
          if (improved) break;
        }
        if (improved) break;
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return routes;
}
export function nodesPairwiseClearAt(
  graph: FreePortRoutedGraph,
  positions: Record<string, PortPoint>,
  spacing: number,
  routedNodeBounds?: Record<string, FreePortBounds>,
): boolean {
  // Match positionsAreValid: emitted 0.001px rounding must not reject a
  // clearance-equality layout because a stored decimal lands microscopically
  // below the threshold.
  const nodeGap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  if (routedNodeBounds) return !graph.nodes.some((node, nodeIndex) => graph.nodes.slice(nodeIndex + 1).some(other => {
    const a = routedNodeBounds[node.id], b = routedNodeBounds[other.id];
    return a.x < b.x + b.width + nodeGap && a.x + a.width + nodeGap > b.x
      && a.y < b.y + b.height + nodeGap && a.y + a.height + nodeGap > b.y;
  }));
  return !graph.nodes.some((node, nodeIndex) => graph.nodes.slice(nodeIndex + 1).some(other =>
    Math.abs(positions[node.id].x - positions[other.id].x) + 0.001 < (node.width + other.width) / 2 + nodeGap
    && Math.abs(positions[node.id].y - positions[other.id].y) + 0.001
      < (layoutNodeHeight(node) + layoutNodeHeight(other)) / 2 + nodeGap));
}


/** Validate a positioned layout against the same routed Node bounds used by scoring. */
export function positionsAreValidAt(
  graph: FreePortRoutedGraph,
  positions: Record<string, PortPoint>,
  width: number,
  height: number,
  spacing: number,
  routedNodeBounds: Record<string, FreePortBounds>,
): boolean {
  if (graph.nodes.some(node => {
    const bounds = routedNodeBounds[node.id];
    return bounds.x < spacing - 0.001 || bounds.y < spacing - 0.001
      || bounds.x + bounds.width > width - spacing + 0.001
      || bounds.y + bounds.height > height - spacing + 0.001;
  })) return false;
  return nodesPairwiseClearAt(graph, positions, spacing, routedNodeBounds);
}



/** Free 2D placement search with route-scored node moves, node swaps, and variable Port-order sweeps. */



export function clonePortRoutes(routes: PortRoute[]): PortRoute[] {
  return routes.map(route => ({
    ...route,
    points: route.points.map(point => ({ ...point })),
    sections: route.sections?.map(section => ({
      ...section,
      points: section.points.map(point => ({ ...point })),
    })),
    junctions: route.junctions?.map(point => ({ ...point })),
  }));
}




/** Shift an interior elbow pair on points and keep sections/junctions in sync. */
function shiftRouteInteriorSegment(route: PortRoute, seg: number, horizontal: boolean, delta: number): void {
  const p0 = route.points[seg - 1], p1 = route.points[seg];
  const old0 = { x: p0.x, y: p0.y }, old1 = { x: p1.x, y: p1.y };
  if (horizontal) { p0.y += delta; p1.y += delta; }
  else { p0.x += delta; p1.x += delta; }
  const nudgeIndependent = (point: PortPoint) => {
    if (point === p0 || point === p1) return;
    const match0 = Math.hypot(point.x - old0.x, point.y - old0.y) < 0.01;
    const match1 = Math.hypot(point.x - old1.x, point.y - old1.y) < 0.01;
    if (!match0 && !match1) return;
    if (horizontal) point.y += delta;
    else point.x += delta;
  };
  if (route.sections) for (const section of route.sections) for (const point of section.points) nudgeIndependent(point);
  if (route.junctions) for (const point of route.junctions) nudgeIndependent(point);
}
