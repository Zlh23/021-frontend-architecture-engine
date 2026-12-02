import { containerGroupBounds, facingSide, GROUP_HEADER_HEIGHT, geometryFor, type IndexedGraph } from "./freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, deriveFreePortJunctions, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, measureFreePortNodeSize, measureFreePortTextWidth, resolveFreePortPortRole } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortContainerGroup, FreePortEdge, FreePortGraph, FreePortGroup, FreePortLayout, FreePortLayoutResult, FreePortNode, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { layoutNodeHeight } from "./freePortSeeds.ts";
import { analyzeOrthogonalRouteSet, type PortPoint, type PortRoute, type PortRouteSection } from "./portOrdering.ts";

import { rectBlocked, hasImmediateBacktrack, routeCandidates, routeCrossesNode, routeStaysInsideContainerGroup, routeSectionsAvoidUnlinkedContainerGroups, routeAvoidsUnlinkedContainerGroups, routingBoundsForEdge, crossingRoutePairs, obstacleFreeRoute, obstacleFreeRouteAroundRoutes, FANOUT_SEARCH_LIMIT, FANOUT_POINT_LIMIT, FANOUT_PATH_LIMIT, uniquePoints, countFreePortTreeBends, countFreePortTreeBendsWithBranchTurns, isBetterFreePortFanoutScore, freePortFanoutSingletonPartitions, uniqueRoutePaths, fanoutJunctionCandidates, vectorForSide } from "./freePortRouting.ts";
import { isBetterRouteScore, layoutSatisfiesHardGeometry, nodesPairwiseClearAt, portRouteLength, repairParallelTrunkSpacing, scoreRouteSet } from "./freePortRouteQuality.ts";

export function routeGraph(graph: FreePortRoutedGraph, index: IndexedGraph, geometry: ReturnType<typeof geometryFor>, refineGlobalCrossings = false, partialFailures?: string[], refineGlobalAesthetics = true, fixedRoutes: Record<string, PortRoute> = {}, priorityEdgeIds: readonly string[] = []): PortRoute[] {
  const groupBounds = containerGroupBounds(graph, geometry.bounds, index.spacing);
  const routeGuidesForEdge = (edge: FreePortPortEdge) => {
    const linkedGroupIds = new Set([edge.sourcePortId, ...freePortEdgeTargets(edge)]
      .map(portId => index.nodeByPort.get(portId)?.containerGroupId)
      .filter((groupId): groupId is string => Boolean(groupId)));
    return Object.entries(groupBounds).filter(([groupId]) => linkedGroupIds.has(groupId))
      .reduce((guides, [, bounds]) => ({
        xs: [...guides.xs, bounds.x + index.spacing, bounds.x + bounds.width - index.spacing],
        ys: [...guides.ys, bounds.y + GROUP_HEADER_HEIGHT + index.spacing, bounds.y + bounds.height - index.spacing],
      }), { xs: [] as number[], ys: [] as number[] });
  };
  const fixedRouteIds = new Set(Object.keys(fixedRoutes));
  let routes: PortRoute[] = [];
  const edgeDegree = new Map<string, number>();
  for (const edge of graph.edges) {
    const incidentPorts = new Set([edge.sourcePortId, ...freePortEdgeTargets(edge)]);
    for (const portId of incidentPorts) edgeDegree.set(portId, (edgeDegree.get(portId) ?? 0) + 1);
  }
  const priority = new Set(priorityEdgeIds);
  const edges = [...graph.edges].sort((a, b) => {
    return Number(priority.has(b.id)) - Number(priority.has(a.id))
      || (edgeDegree.get(b.sourcePortId) ?? 0) - (edgeDegree.get(a.sourcePortId) ?? 0)
      || a.id.localeCompare(b.id);
  });
  for (const [edgeId, route] of Object.entries(fixedRoutes)) {
    const edge = graph.edges.find(candidate => candidate.id === edgeId);
    const targets = edge ? freePortEdgeTargets(edge) : [];
    const sourceNode = edge && index.nodeByPort.get(edge.sourcePortId);
    const targetNode = targets.length === 1 ? index.nodeByPort.get(targets[0]) : undefined;
    if (!edge || !sourceNode || !targetNode || route.id !== edgeId || route.points.length < 2
      || Math.hypot(route.points[0].x - geometry.ports[edge.sourcePortId].x, route.points[0].y - geometry.ports[edge.sourcePortId].y) > 0.01
      || Math.hypot(route.points.at(-1)!.x - geometry.ports[targets[0]].x, route.points.at(-1)!.y - geometry.ports[targets[0]].y) > 0.01
      || routeCrossesNode(route.points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)
      || !routeSectionsAvoidUnlinkedContainerGroups([{ id: edgeId, role: "trunk", points: route.points }], edge, index, groupBounds)) {
      throw new Error(`Fixed route "${edgeId}" is not a valid single-target route for the current layout state.`);
    }
    const sharedGroup = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
      ? sourceNode.containerGroupId : undefined;
    if (!routeStaysInsideContainerGroup(route.points, sharedGroup, groupBounds, index.spacing)) {
      throw new Error(`Fixed route "${edgeId}" leaves its shared Container Group.`);
    }
    routes.push(route);
  }
  for (const edge of edges) {
    if (fixedRouteIds.has(edge.id)) continue;
    const routeBounds = routingBoundsForEdge(edge, index, geometry.bounds, groupBounds);
    const targets = freePortEdgeTargets(edge), sourceNode = index.nodeByPort.get(edge.sourcePortId)!;
    const source = geometry.ports[edge.sourcePortId];
    const sourceSide = geometry.sides[edge.sourcePortId];
    const targetNodes = targets.map(portId => index.nodeByPort.get(portId)!);
    const sharedContainerGroupId = sourceNode.containerGroupId && targetNodes.every(node => node.containerGroupId === sourceNode.containerGroupId)
      ? sourceNode.containerGroupId
      : undefined;
    const routeGuides = routeGuidesForEdge(edge);
    const targetPoints = targets.map(portId => geometry.ports[portId]);
    const targetSides = targets.map(portId => geometry.sides[portId]);
    if (targets.length === 1) {
      const target = targetPoints[0], targetNode = targetNodes[0], targetSide = targetSides[0];
      const candidates = routeCandidates(source, target, Object.values(routeBounds), sourceSide, targetSide, index.spacing, routes, routeGuides);
      const candidateRouteIds = new Set([edge.id]);
      const existingMetrics = analyzeOrthogonalRouteSet(routes, index.spacing);
      const visibilityRoute = obstacleFreeRoute(source, target, routeBounds, sourceSide, targetSide, index.spacing);
      if (visibilityRoute) candidates.push(visibilityRoute);
      const spacedRoute = obstacleFreeRouteAroundRoutes(source, target, routeBounds, sourceNode.id, targetNode.id,
        sourceSide, targetSide, index.spacing, routes);
      if (spacedRoute) candidates.push(spacedRoute);
      let best: PortPoint[] | undefined;
      let bestScore: { crossings: number; laneViolations: number; bends: number; totalLength: number; spacingPreference: number } | undefined;
      for (const points of candidates) {
        if (!routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds, index.spacing)) continue;
        if (!routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points }], edge, index, groupBounds)) continue;
        if (routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
        const bends = countFreePortTreeBends([{ id: edge.id, role: "trunk", points }], []);
        const route = { id: edge.id, points };
        const routed = [...routes, route];
        // Existing route pairs are identical for every candidate. Score only
        // pairs that include this edge instead of rescanning the full routed set.
        const routeMetrics = analyzeOrthogonalRouteSet(routed, index.spacing, { comparePairsContaining: candidateRouteIds });
        const candidateScore = {
          crossings: existingMetrics.crossings + routeMetrics.crossings,
          laneViolations: new Set([...existingMetrics.laneViolationRouteIds, ...routeMetrics.laneViolationRouteIds]).size,
          bends,
          totalLength: portRouteLength(route),
          spacingPreference: existingMetrics.spacingPreference + routeMetrics.spacingPreference,
        };
        if (!bestScore || isBetterRouteScore(candidateScore, bestScore)) { best = points; bestScore = candidateScore; }
      }
      if (!best || !bestScore) {
        if (partialFailures) {
          partialFailures.push(edge.id);
          // Joint search only needs to distinguish complete routes, one missing
          // route, and clearly broken candidates. Saturate the failure count at
          // two instead of spending time routing every remaining edge.
          if (partialFailures.length >= 2) return routes;
          continue;
        }
        throw new Error(`No obstacle-free orthogonal route could be found for edge "${edge.id}".`);
      }
      routes.push({ id: edge.id, points: best });
      continue;
    }

    // Jointly compare one-level and every singleton two-level topology for
    // three targets. Junction coordinates come from a bounded boundary grid.
    const junctionCandidates = fanoutJunctionCandidates(source, targetPoints, routeBounds, index.spacing);
    let bestFanout: PortRoute | undefined;
    let bestFanoutScore: { crossings: number; laneViolations: number; bends: number; topology: number; totalLength: number; spacingPreference: number } | undefined;
    let evaluated = 0;
    const topologyCounts = [0, 0, 0, 0];
    const candidateCounts = new Map<string, number>();
    const pathCache = new Map<string, PortPoint[][]>();
    const candidateRouteIds = new Set([edge.id]);
    const existingMetrics = analyzeOrthogonalRouteSet(routes, index.spacing);
    const legalPaths = (from: PortPoint, to: PortPoint, startSide: FreePortSide, endSide: FreePortSide, sourceId: string, targetId: string) => {
      const cacheKey = [from.x, from.y, to.x, to.y, startSide, endSide, sourceId, targetId].join("|");
      const cached = pathCache.get(cacheKey);
      if (cached) return cached;
      const candidates = routeCandidates(from, to, Object.values(routeBounds), startSide, endSide, index.spacing, routes, routeGuides);
      const visibilityRoute = obstacleFreeRoute(from, to, routeBounds, startSide, endSide, index.spacing);
      if (visibilityRoute) candidates.push(visibilityRoute);
      const legal = uniqueRoutePaths(candidates.filter(points => !hasImmediateBacktrack(points)
        && routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds, index.spacing)
        && routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points }], edge, index, groupBounds)
        && !routeCrossesNode(points, geometry.bounds, sourceId, targetId, index.spacing)));
      if (visibilityRoute && legal.slice(0, FANOUT_PATH_LIMIT).every(points => points !== visibilityRoute)) {
        legal.splice(FANOUT_PATH_LIMIT - 1, 1, visibilityRoute);
      }
      const result = legal.slice(0, FANOUT_PATH_LIMIT);
      pathCache.set(cacheKey, result);
      return result;
    };
    const consider = (sections: PortRouteSection[], topology: number) => {
      if (evaluated >= FANOUT_SEARCH_LIMIT || topologyCounts[topology] >= 32) return;
      const junctions = deriveFreePortJunctions(sections);
      // Reject incidental joins/loops where independently selected branch
      // paths rejoin away from the declared one- or two-level topology.
      if (junctions.length !== (topology === 0 ? 1 : 2)) return;
      const pointKey = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
      const junctionKeys = new Set(junctions.map(pointKey));
      const incomingTrunks = new Map<string, PortRouteSection>();
      for (const section of sections) if (section.role === "trunk" && section.points.length > 1) incomingTrunks.set(pointKey(section.points.at(-1)!), section);
      const prefixToJunction = (junction: PortPoint, seen = new Set<string>()): PortRouteSection[] => {
        const key = pointKey(junction), incoming = incomingTrunks.get(key);
        if (!incoming || seen.has(key)) return [];
        const start = incoming.points[0];
        return [...(junctionKeys.has(pointKey(start)) ? prefixToJunction(start, new Set(seen).add(key)) : []), incoming];
      };
      // A branch must continue away from its incoming trunk. Reject a U-turn
      // at any junction before scoring, even if it has fewer obstacle hits.
      if (sections.filter(section => section.role === "branch" && section.points.length > 1).some(branch => {
        const prefix = junctionKeys.has(pointKey(branch.points[0])) ? prefixToJunction(branch.points[0]) : [];
        const points = [...prefix, branch].flatMap((section, index) => index === 0 ? section.points : section.points.slice(1));
        if (hasImmediateBacktrack(points)) return true;
        const incoming = incomingTrunks.get(pointKey(branch.points[0]));
        if (!incoming || incoming.points.length < 2) return false;
        const junction = branch.points[0], beforeJunction = incoming.points.at(-2)!, atJunction = incoming.points.at(-1)!;
        const direction = { x: Math.sign(atJunction.x - beforeJunction.x), y: Math.sign(atJunction.y - beforeJunction.y) };
        // Once a branch leaves a junction, it may turn, but it cannot travel
        // back across the incoming trunk's axis toward the source.
        return branch.points.slice(1).some(point => (point.x - junction.x) * direction.x + (point.y - junction.y) * direction.y < -0.01);
      })) return;
      const candidateKey = `${topology}:${junctions.map(point => `${point.x},${point.y}`).join(";")}`;
      const candidateCount = candidateCounts.get(candidateKey) ?? 0;
      // Interleave the search across junction coordinates. Without this cap,
      // the first junction can consume a topology's entire budget with path
      // combinations before other split locations are even compared.
      if (candidateCount >= FANOUT_PATH_LIMIT) return;
      candidateCounts.set(candidateKey, candidateCount + 1);
      evaluated += 1;
      topologyCounts[topology] += 1;
      const route: PortRoute = { id: edge.id, sections, junctions, points: sections.flatMap(section => section.points) };
      if (!routeAvoidsUnlinkedContainerGroups(route, edge, index, groupBounds)) return;
      const candidateRoutes = [...routes, route];
      const routeMetrics = analyzeOrthogonalRouteSet(candidateRoutes, index.spacing, { comparePairsContaining: candidateRouteIds });
      const bends = countFreePortTreeBendsWithBranchTurns(sections, junctions);
      const score = {
        crossings: existingMetrics.crossings + routeMetrics.crossings,
        laneViolations: new Set([...existingMetrics.laneViolationRouteIds, ...routeMetrics.laneViolationRouteIds]).size,
        bends,
        topology,
        totalLength: portRouteLength(route),
        spacingPreference: existingMetrics.spacingPreference + routeMetrics.spacingPreference,
      };
      if (!bestFanoutScore || isBetterFreePortFanoutScore(score, bestFanoutScore)) {
        bestFanout = route; bestFanoutScore = score;
      }
    };
    const branchPaths = (junction: PortPoint, targetIndex: number) => legalPaths(junction, targetPoints[targetIndex],
      facingSide(targetPoints[targetIndex].x - junction.x, targetPoints[targetIndex].y - junction.y), targetSides[targetIndex], "", targetNodes[targetIndex].id);
    const continuationPaths = (from: PortPoint, to: PortPoint) => legalPaths(from, to,
      facingSide(to.x - from.x, to.y - from.y), facingSide(from.x - to.x, from.y - to.y), "", "");

    for (const junction of junctionCandidates) {
      if (evaluated >= FANOUT_SEARCH_LIMIT) break;
      const trunks = legalPaths(source, junction, sourceSide, facingSide(source.x - junction.x, source.y - junction.y), sourceNode.id, "");
      if (!trunks.length) continue;
      const allBranches = targetPoints.map((_, targetIndex) => branchPaths(junction, targetIndex));
      if (allBranches.every(paths => paths.length)) {
        for (const trunk of trunks) {
          const pick = (targetIndex: number, chosen: PortRouteSection[]) => {
            if (evaluated >= FANOUT_SEARCH_LIMIT) return;
            if (targetIndex === targets.length) { consider([{ id: `${edge.id}:trunk`, role: "trunk", points: trunk }, ...chosen], 0); return; }
            for (const path of allBranches[targetIndex]) {
              pick(targetIndex + 1, [...chosen, { id: `${edge.id}:branch:${targets[targetIndex]}`, role: "branch", targetPortId: targets[targetIndex], points: path }]);
              if (evaluated >= FANOUT_SEARCH_LIMIT) return;
            }
          };
          pick(0, []);
        }
      }
      if (targets.length !== 3) continue;
      // All three singleton partitions compete; each can choose its own
      // secondary junction and all segment path alternatives.
      for (const { singleton, pair } of freePortFanoutSingletonPartitions(targets.length)) {
        if (evaluated >= FANOUT_SEARCH_LIMIT) break;
        for (const secondary of junctionCandidates) {
          if (evaluated >= FANOUT_SEARCH_LIMIT) break;
          if (topologyCounts[singleton + 1] >= 32) break;
          if (Math.hypot(secondary.x - junction.x, secondary.y - junction.y) < 0.01) continue;
          const singletonPaths = branchPaths(junction, singleton);
          const continuations = continuationPaths(junction, secondary);
          const pairBranches = pair.map(targetIndex => branchPaths(secondary, targetIndex));
          if (!singletonPaths.length || !continuations.length || pairBranches.some(paths => !paths.length)) continue;
          for (const trunk of trunks) for (const detached of singletonPaths) for (const continuation of continuations) {
            for (const first of pairBranches[0]) for (const second of pairBranches[1]) {
              consider([
                { id: `${edge.id}:trunk`, role: "trunk", points: trunk },
                { id: `${edge.id}:branch:${targets[singleton]}`, role: "branch", targetPortId: targets[singleton], points: detached },
                { id: `${edge.id}:trunk:continuation`, role: "trunk", points: continuation },
                { id: `${edge.id}:branch:${targets[pair[0]]}`, role: "branch", targetPortId: targets[pair[0]], points: first },
                { id: `${edge.id}:branch:${targets[pair[1]]}`, role: "branch", targetPortId: targets[pair[1]], points: second },
              ], singleton + 1);
              if (evaluated >= FANOUT_SEARCH_LIMIT || topologyCounts[singleton + 1] >= 24) break;
            }
            if (evaluated >= FANOUT_SEARCH_LIMIT || topologyCounts[singleton + 1] >= 24) break;
          }
        }
      }
    }
    if (!bestFanout) {
      if (partialFailures) {
        partialFailures.push(edge.id);
        if (partialFailures.length >= 2) return routes;
        continue;
      }
      throw new Error(`No obstacle-free fanout junction could be found for edge "${edge.id}".`);
    }
    routes.push(bestFanout);
  }

  // Search can compare repairable intermediate states, but production callers
  // still use the strict path below and must receive one valid route per edge.
  if (partialFailures?.length) return routes;

  if (refineGlobalCrossings) {
    // The first pass is intentionally fast and greedy. Once every edge exists,
    // rip up routes participating in crossings and compare replacements against
    // the complete route set. This lets a longer outer detour pay for itself by
    // removing crossings created by edges that were routed later.
    for (let pass = 0; pass < 4; pass += 1) {
      const beforePass = scoreRouteSet(routes, index.spacing);
      if (beforePass.crossings === 0) break;
      let changed = false;
      const affectedIds = new Set(crossingRoutePairs(routes).flat());
      for (const edge of edges) {
        if (fixedRouteIds.has(edge.id) || !affectedIds.has(edge.id)) continue;
        const targets = freePortEdgeTargets(edge);
        if (targets.length !== 1) continue;
        const targetPortId = targets[0], sourceNode = index.nodeByPort.get(edge.sourcePortId)!, targetNode = index.nodeByPort.get(targetPortId)!;
        const routeBounds = routingBoundsForEdge(edge, index, geometry.bounds, groupBounds);
        const sharedContainerGroupId = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
          ? sourceNode.containerGroupId
          : undefined;
        const source = geometry.ports[edge.sourcePortId], target = geometry.ports[targetPortId];
        const sourceSide = geometry.sides[edge.sourcePortId];
        const targetSide = geometry.sides[targetPortId];
        const routeGuides = routeGuidesForEdge(edge);
        const otherRoutes = routes.filter(route => route.id !== edge.id);
        const candidates = routeCandidates(source, target, Object.values(routeBounds), sourceSide, targetSide, index.spacing, otherRoutes, routeGuides);
        const visibilityRoute = obstacleFreeRoute(source, target, routeBounds, sourceSide, targetSide, index.spacing);
        if (visibilityRoute) candidates.push(visibilityRoute);
        const spacedRoute = obstacleFreeRouteAroundRoutes(source, target, routeBounds, sourceNode.id, targetNode.id,
          sourceSide, targetSide, index.spacing, otherRoutes);
        if (spacedRoute) candidates.push(spacedRoute);
        let bestRoutes = routes, bestScore = scoreRouteSet(routes, index.spacing);
        const seen = new Set<string>();
        for (const points of candidates) {
          const key = points.map(point => `${point.x},${point.y}`).join(";");
          if (seen.has(key)) continue;
          seen.add(key);
          if (!routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds, index.spacing)) continue;
          if (!routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points }], edge, index, groupBounds)) continue;
          if (routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
          const candidateRoutes = [...otherRoutes, { id: edge.id, points }];
          const candidateScore = scoreRouteSet(candidateRoutes, index.spacing);
          if (isBetterRouteScore(candidateScore, bestScore)) { bestRoutes = candidateRoutes; bestScore = candidateScore; }
        }
        if (bestRoutes !== routes) { routes = bestRoutes; changed = true; }
      }
      if (!changed || scoreRouteSet(routes, index.spacing).crossings >= beforePass.crossings) break;
    }
    // A crossing-free route set is not a stopping condition. Edges routed late
    // may have forced earlier edges into long detours; rip up each single-target
    // route in the complete incumbent and try to shorten/straighten it while
    // preserving the global crossing, clearance, and obstacle constraints.
    if (refineGlobalAesthetics) for (let pass = 0; pass < 4; pass += 1) {
      let changed = false;
      for (const edge of edges) {
        if (fixedRouteIds.has(edge.id)) continue;
        const targets = freePortEdgeTargets(edge);
        if (targets.length !== 1) continue;
        const targetPortId = targets[0], sourceNode = index.nodeByPort.get(edge.sourcePortId)!, targetNode = index.nodeByPort.get(targetPortId)!;
        const routeBounds = routingBoundsForEdge(edge, index, geometry.bounds, groupBounds);
        const sharedContainerGroupId = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
          ? sourceNode.containerGroupId
          : undefined;
        const source = geometry.ports[edge.sourcePortId], target = geometry.ports[targetPortId];
        const sourceSide = geometry.sides[edge.sourcePortId], targetSide = geometry.sides[targetPortId];
        const routeGuides = routeGuidesForEdge(edge);
        const otherRoutes = routes.filter(route => route.id !== edge.id);
        const candidates = routeCandidates(source, target, Object.values(routeBounds), sourceSide, targetSide, index.spacing, otherRoutes, routeGuides);
        const visibilityRoute = obstacleFreeRoute(source, target, routeBounds, sourceSide, targetSide, index.spacing);
        if (visibilityRoute) candidates.push(visibilityRoute);
        const spacedRoute = obstacleFreeRouteAroundRoutes(source, target, routeBounds, sourceNode.id, targetNode.id,
          sourceSide, targetSide, index.spacing, otherRoutes);
        if (spacedRoute) candidates.push(spacedRoute);
        let bestPoints: PortPoint[] | undefined;
        let bestScore = scoreRouteSet(routes, index.spacing);
        const seen = new Set<string>();
        for (const points of candidates) {
          const key = points.map(point => `${point.x},${point.y}`).join(";");
          if (seen.has(key)) continue;
          seen.add(key);
          if (!routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds, index.spacing)) continue;
          if (!routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points }], edge, index, groupBounds)) continue;
          if (routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
          const candidateRoutes = [...otherRoutes, { id: edge.id, points }];
          const candidateScore = scoreRouteSet(candidateRoutes, index.spacing);
          if (isBetterRouteScore(candidateScore, bestScore)) { bestPoints = points; bestScore = candidateScore; }
        }
        if (bestPoints) {
          routes = [...otherRoutes, { id: edge.id, points: bestPoints }];
          changed = true;
        }
      }
      if (!changed) break;
    }
    // Repair close line pairs at both straight lanes and corners. Keep the
    // incumbent crossing/bend count as a hard ceiling while spacing improves.
    for (let pass = 0; pass < 4; pass += 1) {
      const beforePass = scoreRouteSet(routes, index.spacing);
      const gluedIds = beforePass.laneViolationRouteIds;
      if (!gluedIds.length) break;
      let changed = false;
      for (const edge of edges) {
        if (fixedRouteIds.has(edge.id) || !gluedIds.includes(edge.id)) continue;
        const targets = freePortEdgeTargets(edge);
        if (targets.length !== 1) continue;
        const targetPortId = targets[0], sourceNode = index.nodeByPort.get(edge.sourcePortId)!, targetNode = index.nodeByPort.get(targetPortId)!;
        const routeBounds = routingBoundsForEdge(edge, index, geometry.bounds, groupBounds);
        const sharedContainerGroupId = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
          ? sourceNode.containerGroupId
          : undefined;
        const source = geometry.ports[edge.sourcePortId], target = geometry.ports[targetPortId];
        const sourceSide = geometry.sides[edge.sourcePortId];
        const targetSide = geometry.sides[targetPortId];
        const routeGuides = routeGuidesForEdge(edge);
        const otherRoutes = routes.filter(route => route.id !== edge.id);
        const candidates = routeCandidates(source, target, Object.values(routeBounds), sourceSide, targetSide, index.spacing, otherRoutes, routeGuides);
        const visibilityRoute = obstacleFreeRoute(source, target, routeBounds, sourceSide, targetSide, index.spacing);
        if (visibilityRoute) candidates.push(visibilityRoute);
        const spacedRoute = obstacleFreeRouteAroundRoutes(source, target, routeBounds, sourceNode.id, targetNode.id,
          sourceSide, targetSide, index.spacing, otherRoutes);
        if (spacedRoute) candidates.push(spacedRoute);
        // Explicit ±spacing lane offsets of existing parallel trunks (interior elbows).
        for (const other of otherRoutes) {
          for (let i = 1; i < other.points.length; i += 1) {
            const a = other.points[i - 1], b = other.points[i];
            if (Math.abs(a.x - b.x) < 0.01) {
              candidates.push([source, { x: source.x + vectorForSide(sourceSide).x * index.spacing, y: source.y + vectorForSide(sourceSide).y * index.spacing },
                { x: a.x - index.spacing, y: source.y + vectorForSide(sourceSide).y * index.spacing },
                { x: a.x - index.spacing, y: target.y + vectorForSide(targetSide).y * index.spacing },
                { x: target.x + vectorForSide(targetSide).x * index.spacing, y: target.y + vectorForSide(targetSide).y * index.spacing }, target]);
              candidates.push([source, { x: source.x + vectorForSide(sourceSide).x * index.spacing, y: source.y + vectorForSide(sourceSide).y * index.spacing },
                { x: a.x + index.spacing, y: source.y + vectorForSide(sourceSide).y * index.spacing },
                { x: a.x + index.spacing, y: target.y + vectorForSide(targetSide).y * index.spacing },
                { x: target.x + vectorForSide(targetSide).x * index.spacing, y: target.y + vectorForSide(targetSide).y * index.spacing }, target]);
            }
          }
        }
        let bestRoutes = routes, bestScore = beforePass;
        const seen = new Set<string>();
        for (const points of candidates) {
          const compact = points.filter((point, pointIndex) => pointIndex === 0 || Math.hypot(point.x - points[pointIndex - 1].x, point.y - points[pointIndex - 1].y) > 0.01);
          const key = compact.map(point => `${point.x},${point.y}`).join(";");
          if (seen.has(key)) continue;
          seen.add(key);
          if (!routeStaysInsideContainerGroup(compact, sharedContainerGroupId, groupBounds, index.spacing)) continue;
          if (!routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points: compact }], edge, index, groupBounds)) continue;
          if (routeCrossesNode(compact, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
          const candidateRoutes = [...otherRoutes, { id: edge.id, points: compact }];
          const candidateScore = scoreRouteSet(candidateRoutes, index.spacing);
          if (candidateScore.crossings > beforePass.crossings) continue;
          if (candidateScore.bends > beforePass.bends) continue;
          const clearanceCountImproved = candidateScore.laneViolations < bestScore.laneViolations;
          const clearancePenaltyImproved = candidateScore.spacingPreference < bestScore.spacingPreference - 0.01;
          if (!clearanceCountImproved && !clearancePenaltyImproved) continue;
          bestRoutes = candidateRoutes;
          bestScore = candidateScore;
        }
        if (bestRoutes !== routes) { routes = bestRoutes; changed = true; }
      }
      if (!changed) break;
    }
    // Mechanical trunk shifts as a fallback for simple orthogonal lane nudges.
    const preservesObstacleClearance = (candidateRoutes: PortRoute[]) => {
      for (const route of candidateRoutes) {
        const edge = graph.edges.find(candidate => candidate.id === route.id);
        if (!edge) return false;
        const sourceNode = index.nodeByPort.get(edge.sourcePortId)!;
        const targets = freePortEdgeTargets(edge);
        const targetNodes = targets.map(portId => index.nodeByPort.get(portId)!);
        const sharedGroupId = sourceNode.containerGroupId
          && targetNodes.every(node => node.containerGroupId === sourceNode.containerGroupId)
          ? sourceNode.containerGroupId
          : undefined;
        const sections = route.sections ?? [{ id: route.id, role: "trunk" as const, points: route.points }];
        for (const section of sections) {
          const sourceId = section.role === "trunk" ? sourceNode.id : "__branch_junction__";
          const targetId = section.role === "branch" && section.targetPortId
            ? index.nodeByPort.get(section.targetPortId)!.id
            : route.sections ? "__fanout_junction__" : targetNodes[0].id;
          if (routeCrossesNode(section.points, geometry.bounds, sourceId, targetId, index.spacing)) return false;
          if (sharedGroupId && !routeStaysInsideContainerGroup(section.points, sharedGroupId, groupBounds, index.spacing)) return false;
        }
        if (!routeAvoidsUnlinkedContainerGroups(route, edge, index, groupBounds)) return false;
      }
      return true;
    };
    routes = repairParallelTrunkSpacing(routes, index.spacing, preservesObstacleClearance, fixedRouteIds);
  }
  const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
  if (routes.some(route => {
    const edge = edgeById.get(route.id);
    return !edge || !routeAvoidsUnlinkedContainerGroups(route, edge, index, groupBounds);
  })) {
    throw new Error("A route crosses a Container Group boundary without connecting to that Group.");
  }
  if (routes.some(route => (route.sections ?? [{ points: route.points }]).some(section => section.points.slice(1).some((point, index) => {
    const previous = section.points[index];
    return Math.abs(point.x - previous.x) >= 0.01 && Math.abs(point.y - previous.y) >= 0.01;
  })))) {
    throw new Error("Algorithm A generated a non-orthogonal route segment.");
  }
  return graph.edges.map(edge => routes.find(route => route.id === edge.id)!);
}
