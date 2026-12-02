import { FREE_PORT_BEND_LENGTH_EQUIVALENT_PX, freePortEdgeTargets } from "./freePortGraph.ts";
import { layoutNodeHeight } from "./freePortSeeds.ts";
import { footprintSize, isBetterLayoutScore, isMoreCompactLayout, layoutScore, portReorderCandidates } from "./freePortScoring.ts";
import {
  countFreePortTreeBendsWithBranchTurns, crossingRoutePairs, hasImmediateBacktrack,
  obstacleFreeRoute, obstacleFreeRouteAroundRoutes, routeCandidates, routeCrossesNode, routeSectionsAvoidUnlinkedContainerGroups,
  routeStaysInsideContainerGroup, routingBoundsForEdge,
} from "./freePortRouting.ts";
import { countOrthogonalPathBends, portRouteLength } from "./freePortRouteQuality.ts";
import { containerGroupBounds, geometryFor, GROUP_HEADER_HEIGHT, nodePortOrderKey, visibleNodePortIds, type IndexedGraph } from "./freePortGeometry.ts";
import { measureAtomicLayoutStep } from "./freePortTiming.ts";
import { analyzeOrthogonalRouteSet, type PortPoint, type PortRoute } from "./portOrdering.ts";
import type { FreePortGroup, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";

type LayoutScore = ReturnType<typeof layoutScore>;
type JointState = {
  positions: Record<string, PortPoint>;
  orders: Record<string, string[]>;
  sides: Record<string, FreePortSide>;
  routeOverrides: Record<string, PortRoute>;
  routePriorityIds: string[];
  score: LayoutScore;
  mask: number;
  lastKind: "swap" | "move" | "order" | "side" | "route";
  lastTarget: string;
  focus: number;
  firstAction: string;
};

type JointAction = {
  kind: JointState["lastKind"];
  key: string;
  target: string;
  focus: number;
  priority?: number;
  positions?: Record<string, PortPoint>;
  orders?: Record<string, string[]>;
  sides?: Record<string, FreePortSide>;
  routeOverrides?: Record<string, PortRoute>;
  routePriorityIds?: string[];
};
type JointSearchOptions = {
  maxDepth?: number;
  maxEvaluations?: number;
  moveSteps?: readonly number[];
  initialRouteOverrides?: Record<string, PortRoute>;
};

const BEAM_WIDTH = 32;
const MAX_DEPTH = 4;
const MAX_EVALUATIONS = 4096;
const MAX_ACTIONS_PER_STATE = 128;
const MAX_SIDE_ASSIGNMENTS_PER_NODE = 32;
const MAX_JOINT_ORDER_ACTIONS_PER_GROUP = 64;
const MAX_ROUTE_ALTERNATIVES_PER_EDGE = 24;
const MOVE_DIRECTIONS = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
] as const;

function sideCandidates(group: FreePortGroup): FreePortSide[] {
  return group.direction === "output" ? ["west", "east"] : ["north", "east", "south", "west"];
}

function sideEntries(groups: FreePortGroup[]) {
  return groups.flatMap(group => group.portIds.map(key => ({ key, group })));
}

function enumerateNodeSides(
  groups: FreePortGroup[],
  locked: ReadonlySet<string>,
  visit: (assignment: Record<string, FreePortSide>) => void,
): void {
  const entries = sideEntries(groups).filter(entry => !locked.has(entry.key));
  let emitted = 0;
  const walk = (at: number, assignment: Record<string, FreePortSide>) => {
    if (emitted >= MAX_SIDE_ASSIGNMENTS_PER_NODE) return;
    if (at === entries.length) { emitted += 1; visit(assignment); return; }
    const entry = entries[at];
    for (const side of sideCandidates(entry.group)) walk(at + 1, { ...assignment, [entry.key]: side });
  };
  walk(0, {});
}

function jointOrderCandidates(order: string[]): string[][] {
  if (order.length <= 5) return portReorderCandidates(order);
  const candidates = new Map<string, string[]>();
  const add = (candidate: string[]) => {
    const key = candidate.join("\u0000");
    if (key !== order.join("\u0000") && !candidates.has(key) && candidates.size < MAX_JOINT_ORDER_ACTIONS_PER_GROUP) candidates.set(key, candidate);
  };
  // Bounded insertion neighborhood: every Port can move to any slot in one
  // decision. Repeated beam steps can compose these into longer permutations.
  for (let from = 0; from < order.length; from += 1) for (let to = 0; to < order.length; to += 1) {
    if (from === to) continue;
    const candidate = [...order], [portId] = candidate.splice(from, 1);
    candidate.splice(to, 0, portId);
    add(candidate);
  }
  add([...order].reverse());
  for (let offset = 1; offset < order.length; offset += 1) add([...order.slice(offset), ...order.slice(0, offset)]);
  return [...candidates.values()];
}

function sameRecord<T>(a: Record<string, T>, b: Record<string, T>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(key => a[key] === b[key]);
}

function nodeBoundsStayOnCanvas(bounds: Record<string, { x: number; y: number; width: number; height: number }>, width: number, height: number, spacing: number): boolean {
  return Object.values(bounds).every(box => box.x >= spacing - 0.001 && box.y >= spacing - 0.001
    && box.x + box.width <= width - spacing + 0.001
    && box.y + box.height <= height - spacing + 0.001);
}

function stateSignature(state: Pick<JointState, "positions" | "orders" | "sides" | "routeOverrides" | "routePriorityIds">): string {
  return JSON.stringify([
    Object.entries(state.positions).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(state.orders).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(state.sides).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(state.routeOverrides).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, route]) => [id, route.points.map(point => [point.x, point.y])]),
    [...state.routePriorityIds].sort(),
  ]);
}

function stateMask(state: JointState, origin: JointState): number {
  const moved = Object.keys(origin.positions).some(id => {
    const a = state.positions[id], b = origin.positions[id];
    return Math.abs(a.x - b.x) > 0.001 || Math.abs(a.y - b.y) > 0.001;
  });
  const reordered = Object.keys(origin.orders).some(id => (state.orders[id] ?? []).some((portId, index) => portId !== origin.orders[id][index]));
  const resided = !sameRecord(state.sides, origin.sides);
  const routesChanged = stateSignature({ positions: origin.positions, orders: origin.orders, sides: origin.sides, routeOverrides: state.routeOverrides, routePriorityIds: state.routePriorityIds })
    !== stateSignature({ positions: origin.positions, orders: origin.orders, sides: origin.sides, routeOverrides: origin.routeOverrides, routePriorityIds: origin.routePriorityIds });
  return (moved ? 1 : 0) | (reordered ? 2 : 0) | (resided ? 4 : 0) | (routesChanged ? 8 : 0);
}

function compareScores(a: LayoutScore, b: LayoutScore): number {
  const aStage = a.repairStage ?? (Number.isFinite(a.crossings) ? 2 : 0);
  const bStage = b.repairStage ?? (Number.isFinite(b.crossings) ? 2 : 0);
  // Search-only lexicographic repair order. A complete feasible state always
  // wins; among intermediates, repair geometry before routes, then reduce the
  // number of missing routes before judging the partial routes that do exist.
  if (aStage !== bStage) return bStage - aStage;
  if (aStage === 0 && Math.abs(a.repairDistance - b.repairDistance) > 0.01) return a.repairDistance - b.repairDistance;
  if (aStage === 1) {
    if (a.repairMissingRoutes !== b.repairMissingRoutes) return a.repairMissingRoutes - b.repairMissingRoutes;
    if (a.repairCrossings !== b.repairCrossings) return a.repairCrossings - b.repairCrossings;
    if (a.failedEdgeIds.length !== b.failedEdgeIds.length) return a.failedEdgeIds.length - b.failedEdgeIds.length;
    if (a.repairLaneViolations !== b.repairLaneViolations) return a.repairLaneViolations - b.repairLaneViolations;
    if (Math.abs(a.repairRouteCost - b.repairRouteCost) > 0.01) return a.repairRouteCost - b.repairRouteCost;
  }
  if (isBetterLayoutScore(a, b)) return -1;
  if (isBetterLayoutScore(b, a)) return 1;
  return 0;
}

function crossingFocus(graph: FreePortRoutedGraph, index: IndexedGraph, score: LayoutScore) {
  const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
  const nodeByPort = index.nodeByPort;
  const ports = new Set<string>(), nodes = new Set<string>(), groups = new Set<string>(), swapPairs = new Set<string>();
  const crossingPairs = crossingRoutePairs(score.routes);
  const nodeIdForEdge = (edgeId: string, target: boolean) => {
    const edge = edgeById.get(edgeId);
    if (!edge) return [];
    const portIds = target ? freePortEdgeTargets(edge) : [edge.sourcePortId];
    return portIds.map(portId => nodeByPort.get(portId)?.id).filter((id): id is string => Boolean(id));
  };
  for (const [firstId, secondId] of crossingPairs) for (const edgeId of [firstId, secondId]) {
    const edge = edgeById.get(edgeId);
    if (!edge) continue;
    const endpoints = [edge.sourcePortId, ...freePortEdgeTargets(edge)];
    for (const portId of endpoints) {
      ports.add(portId);
      const node = nodeByPort.get(portId);
      if (!node) continue;
      nodes.add(node.id);
      const group = node.groups.find(candidate => candidate.portIds.includes(portId));
      if (group) groups.add(group.id);
    }
  }
  for (const nodeId of score.repairFocusNodeIds ?? []) {
    const node = graph.nodes.find(candidate => candidate.id === nodeId);
    if (!node) continue;
    nodes.add(node.id);
    for (const group of node.groups) {
      groups.add(group.id);
      for (const portId of group.portIds) ports.add(portId);
    }
  }
  for (const edgeId of score.failedEdgeIds ?? []) {
    const edge = edgeById.get(edgeId);
    if (!edge) continue;
    for (const portId of [edge.sourcePortId, ...freePortEdgeTargets(edge)]) {
      ports.add(portId);
      const node = nodeByPort.get(portId);
      if (!node) continue;
      nodes.add(node.id);
      const group = node.groups.find(candidate => candidate.portIds.includes(portId));
      if (group) groups.add(group.id);
    }
  }
  for (const [firstId, secondId] of crossingPairs) {
    const firstSources = nodeIdForEdge(firstId, false), firstTargets = nodeIdForEdge(firstId, true);
    const secondSources = nodeIdForEdge(secondId, false), secondTargets = nodeIdForEdge(secondId, true);
    for (const source of firstSources) for (const target of secondTargets) swapPairs.add([source, target].sort().join(":"));
    for (const source of secondSources) for (const target of firstTargets) swapPairs.add([source, target].sort().join(":"));
  }

  // A zero-crossing state still has meaningful joint decisions: swaps and
  // side/order changes can reduce bends and distance. Focus that bounded search
  // on the routes with the greatest current routing cost instead of returning
  // early or treating every unrelated Node equally.
  if (ports.size === 0) {
    const routeCost = score.routes.map(route => ({
      route,
      bends: route.sections
        ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
        : countOrthogonalPathBends(route.points),
      length: portRouteLength(route),
    })).sort((a, b) => {
      const aCost = a.length + a.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
      const bCost = b.length + b.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
      return bCost - aCost || b.bends - a.bends || a.route.id.localeCompare(b.route.id);
    });
    const focusCount = Math.max(1, Math.ceil(routeCost.length * 0.35));
    for (const { route } of routeCost.slice(0, focusCount)) {
      const edge = edgeById.get(route.id);
      if (!edge) continue;
      for (const portId of [edge.sourcePortId, ...freePortEdgeTargets(edge)]) {
        ports.add(portId);
        const node = nodeByPort.get(portId);
        if (!node) continue;
        nodes.add(node.id);
        const group = node.groups.find(candidate => candidate.portIds.includes(portId));
        if (group) groups.add(group.id);
      }
    }
    // Direction and input/output side preferences are global terms. Include
    // their endpoints so the beam can make a temporarily neutral swap before
    // a later order or side decision improves the complete layout.
    for (const edge of graph.edges) {
      const source = nodeByPort.get(edge.sourcePortId)!;
      for (const targetPortId of freePortEdgeTargets(edge)) {
        const target = nodeByPort.get(targetPortId)!;
        if (source.id !== target.id && score.geometry.bounds[source.id].x + source.width / 2 + index.spacing < score.geometry.bounds[target.id].x + target.width / 2) continue;
        ports.add(edge.sourcePortId); ports.add(targetPortId);
        nodes.add(source.id); nodes.add(target.id);
      }
    }
    for (const node of graph.nodes) {
      const inputs = node.groups.filter(group => group.direction === "input");
      const outputs = node.groups.filter(group => group.direction === "output");
      for (const input of inputs) for (const output of outputs) {
        if (score.geometry.sides[input.id] !== score.geometry.sides[output.id]) continue;
        groups.add(input.id); groups.add(output.id); nodes.add(node.id);
        input.portIds.forEach(portId => ports.add(portId));
        output.portIds.forEach(portId => ports.add(portId));
      }
    }
  }
  return { ports, nodes, groups, swapPairs };
}

function actionsForState(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  state: JointState,
  options: { width: number; height: number },
  spacing: number,
  lockedSideKeys: ReadonlySet<string>,
  moveSteps: readonly number[],
): JointAction[] {
  const focus = crossingFocus(graph, index, state.score);
  const actions: JointAction[] = [];
  const addPosition = (kind: "swap" | "move", target: string, candidate: Record<string, PortPoint>, focusCount: number) => {
    if (stateSignature({ positions: candidate, orders: state.orders, sides: state.sides, routeOverrides: {}, routePriorityIds: [] }) === stateSignature(state)) return;
    // Use the same side/order-aware Node bounds as route scoring. Keep
    // in-canvas overlaps as search intermediates: a sequence of Node moves can
    // pass through a temporarily crowded state before clearing the obstacle.
    // The geometric repair distance ranks these states; only fully feasible
    // layouts can become the search result.
    const bounds = geometryFor(graph, index, candidate, state.orders, state.sides).bounds;
    if (!nodeBoundsStayOnCanvas(bounds, options.width, options.height, spacing)) return;
    actions.push({ kind, key: `${kind}:${target}`, target, focus: focusCount, positions: candidate, routeOverrides: {} });
  };

  // Position decisions are candidates in the same search as Port decisions.
  // Swaps are particularly important: an initially worse swap may expose a
  // later Port order that removes more crossings than any current-state edit.
  for (let left = 0; left < graph.nodes.length; left += 1) for (let right = left + 1; right < graph.nodes.length; right += 1) {
    const first = graph.nodes[left], second = graph.nodes[right];
    const candidate = structuredClone(state.positions);
    [candidate[first.id], candidate[second.id]] = [candidate[second.id], candidate[first.id]];
    const endpointFocus = Number(focus.nodes.has(first.id)) + Number(focus.nodes.has(second.id));
    const focusCount = endpointFocus + (focus.swapPairs.has([first.id, second.id].sort().join(":")) ? 10 : 0);
    addPosition("swap", `${first.id}:${second.id}`, candidate, focusCount);
  }
  for (const node of graph.nodes) for (const step of moveSteps) for (const [dx, dy] of MOVE_DIRECTIONS) {
    const candidate = structuredClone(state.positions), point = candidate[node.id];
    const bounds = state.score.geometry.bounds[node.id];
    const width = bounds?.width ?? node.width;
    const height = bounds?.height ?? layoutNodeHeight(node);
    point.x = Math.min(options.width - width / 2 - spacing, Math.max(width / 2 + spacing, point.x + dx * step));
    point.y = Math.min(options.height - height / 2 - spacing, Math.max(height / 2 + spacing, point.y + dy * step));
    const moved = Math.abs(point.x - state.positions[node.id].x) > 0.001 || Math.abs(point.y - state.positions[node.id].y) > 0.001;
    if (moved) addPosition("move", `${node.id}:${step}:${dx}:${dy}`, candidate, Number(focus.nodes.has(node.id)));
  }

  for (const node of graph.nodes) for (const group of node.groups) {
    if (group.order !== "variable" || group.portIds.length < 2) continue;
    if (node.groups.length > 1 && node.groups.every(candidate => candidate.order === "variable")) continue;
    const current = state.orders[group.id] ?? group.portIds;
    for (const order of jointOrderCandidates(current)) {
      if (order.every((portId, at) => portId === current[at])) continue;
      actions.push({
        kind: "order", key: `order:${group.id}:${order.join(",")}`, target: group.id,
        focus: order.some(portId => focus.ports.has(portId)) || focus.groups.has(group.id) ? 1 : 0,
        orders: { ...state.orders, [group.id]: order }, routeOverrides: {},
      });
    }
  }

  // On a Node with mixed input/output groups, optimize one shared visual order.
  // This lets a target Port take a slot between output Ports instead of being
  // appended after the whole input group by group declaration order.
  for (const node of graph.nodes.filter(candidate => candidate.groups.length > 1 && candidate.groups.every(group => group.order === "variable"))) {
    const key = nodePortOrderKey(node.id), current = state.orders[key] ?? visibleNodePortIds(node);
    for (const order of jointOrderCandidates(current)) {
      if (order.every((portId, at) => portId === current[at])) continue;
      actions.push({
        kind: "order", key: `order:${key}:${order.join(",")}`, target: key,
        focus: order.some(portId => focus.ports.has(portId)) || node.groups.some(group => focus.groups.has(group.id)) ? 1 : 0,
        orders: { ...state.orders, [key]: order }, routeOverrides: {},
      });
    }
  }

  for (const node of graph.nodes) {
    if (!node.groups.length) continue;
    enumerateNodeSides(node.groups, lockedSideKeys, assignment => {
      const changedSides = Object.entries(assignment).filter(([key, side]) => state.sides[key] !== side);
      if (!changedSides.length) return;
      const focusedSideChanges = changedSides.filter(([key]) => focus.ports.has(key) || focus.groups.has(key)).length;
      // Atomic side flips must compete by Port, not by whole Node. Grouping
      // every side assignment under `node.id` let selectActions' target-fair
      // quota take only a few arbitrary assignments from a Node, which could
      // discard the exact output-side flip needed by a later Node/Port move.
      // Give one-entry flips their own target slot and rank small changes first;
      // keep compound assignments available as separate macro choices.
      const atomicFlip = changedSides.length === 1;
      actions.push({
        kind: "side", key: `side:${node.id}:${Object.entries(assignment).sort().map(([key, side]) => `${key}=${side}`).join(",")}`,
        target: atomicFlip ? `${node.id}:${changedSides[0][0]}` : node.id,
        focus: node.groups.some(group => focus.groups.has(group.id) || group.portIds.some(portId => focus.ports.has(portId))) ? 1 : 0,
        priority: focusedSideChanges * 100 - changedSides.length,
        sides: { ...state.sides, ...assignment }, routeOverrides: {},
      });
    });
  }

  // Treat an edge's endpoint orientation as one decision. A source-side flip
  // and a target-side flip can be beneficial only together (for example, when
  // the destination input moves to the vertical boundary and reduces its Node
  // height). The node-local side sweep alone cannot reliably reach that basin.
  const nodeByPort = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node] as const))));
  const groupByPort = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, group] as const))));
  for (const edge of graph.edges) {
    const sourceGroup = groupByPort.get(edge.sourcePortId);
    const targets = freePortEdgeTargets(edge);
    if (sourceGroup?.direction !== "output" || targets.length !== 1) continue;
    const targetPortId = targets[0], targetGroup = groupByPort.get(targetPortId);
    if (targetGroup?.direction !== "input") continue;
    const sourceId = nodeByPort.get(edge.sourcePortId)?.id;
    const targetId = nodeByPort.get(targetPortId)?.id;
    const edgeFocused = focus.ports.has(edge.sourcePortId) || focus.ports.has(targetPortId)
      || (sourceId ? focus.nodes.has(sourceId) : false) || (targetId ? focus.nodes.has(targetId) : false);
    for (const sourceSide of ["west", "east"] as const) for (const targetSide of ["north", "east", "south", "west"] as const) {
      if (lockedSideKeys.has(edge.sourcePortId) && state.sides[edge.sourcePortId] !== sourceSide) continue;
      if (lockedSideKeys.has(targetPortId) && state.sides[targetPortId] !== targetSide) continue;
      if (state.sides[edge.sourcePortId] === sourceSide && state.sides[targetPortId] === targetSide) continue;
      const nextSides = { ...state.sides, [edge.sourcePortId]: sourceSide, [targetPortId]: targetSide };
      actions.push({ kind: "side", key: `edge-sides:${edge.id}:${sourceSide}:${targetSide}`, target: edge.id,
        focus: edgeFocused ? 20 : 0, priority: edgeFocused ? 50 : 0, sides: nextSides, routeOverrides: {} });
    }
  }

  // Route geometry is part of the state, not an invisible deterministic
  // side-effect of scoring. Branch on every current crossing participant and
  // keep its alternatives in the global beam so another edge's route can be
  // changed before selecting the final pair.
  const routeFocusCounts = new Map<string, number>();
  const crossingPartners = new Map<string, Set<string>>();
  for (const [first, second] of crossingRoutePairs(state.score.routes)) {
    routeFocusCounts.set(first, (routeFocusCounts.get(first) ?? 0) + 1);
    routeFocusCounts.set(second, (routeFocusCounts.get(second) ?? 0) + 1);
    if (!crossingPartners.has(first)) crossingPartners.set(first, new Set());
    if (!crossingPartners.has(second)) crossingPartners.set(second, new Set());
    crossingPartners.get(first)!.add(second);
    crossingPartners.get(second)!.add(first);
  }
  // Lane-clearance violations are hard geometry failures too. If the route
  // action set only follows crossings, a state with a crossing-free but glued
  // pair of lanes can never reach repairStage 2 and will be rejected forever.
  for (const edgeId of state.score.laneViolationRouteIds ?? []) {
    routeFocusCounts.set(edgeId, (routeFocusCounts.get(edgeId) ?? 0) + 1);
  }
  const routeFocus = [...routeFocusCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (routeFocus.length) {
    const geometry = geometryFor(graph, index, state.positions, state.orders, state.sides);
    const groupBounds = containerGroupBounds(graph, geometry.bounds, spacing);
    const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
    for (const [edgeId, conflictCount] of routeFocus) {
      const edge = edgeById.get(edgeId);
      if (!edge || freePortEdgeTargets(edge).length !== 1) continue;
      const targetPortId = freePortEdgeTargets(edge)[0];
      const sourceNode = index.nodeByPort.get(edge.sourcePortId)!;
      const targetNode = index.nodeByPort.get(targetPortId)!;
      const sharedContainerGroupId = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
        ? sourceNode.containerGroupId : undefined;
      const bounds = routingBoundsForEdge(edge, index, geometry.bounds, groupBounds);
      const linkedGroupIds = new Set([edge.sourcePortId, targetPortId]
        .map(portId => index.nodeByPort.get(portId)?.containerGroupId).filter((id): id is string => Boolean(id)));
      const guides = Object.entries(groupBounds).filter(([id]) => linkedGroupIds.has(id)).reduce((value, [, box]) => ({
        xs: [...value.xs, box.x + spacing, box.x + box.width - spacing],
        ys: [...value.ys, box.y + GROUP_HEADER_HEIGHT + spacing, box.y + box.height - spacing],
      }), { xs: [] as number[], ys: [] as number[] });
      const source = geometry.ports[edge.sourcePortId], target = geometry.ports[targetPortId];
      const sourceSide = geometry.sides[edge.sourcePortId], targetSide = geometry.sides[targetPortId];
      const otherRoutes = state.score.routes.filter(route => route.id !== edgeId);
      const candidates = routeCandidates(source, target, Object.values(bounds), sourceSide, targetSide, spacing, otherRoutes, guides);
      const visibility = obstacleFreeRoute(source, target, bounds, sourceSide, targetSide, spacing);
      if (visibility) candidates.push(visibility);
      // A branch edits one conflict edge at a time. First route around the
      // edge(s) that currently cross it; scoring then fixes this route and
      // recomputes every other route around it before comparing full layouts.
      const conflictRoutes = otherRoutes.filter(route => crossingPartners.get(edgeId)?.has(route.id));
      const crossingFreeVisibility = obstacleFreeRouteAroundRoutes(source, target, bounds, sourceNode.id, targetNode.id,
        sourceSide, targetSide, spacing, conflictRoutes.length ? conflictRoutes : otherRoutes);
      if (crossingFreeVisibility) candidates.push(crossingFreeVisibility);
      const seen = new Set<string>();
      const routeChoices: Array<{ points: PortPoint[]; key: string; crossings: number; laneViolations: number; bends: number; length: number; spacing: number }> = [];
      for (const points of candidates) {
        const pathKey = points.map(point => `${point.x},${point.y}`).join(";");
        if (seen.has(pathKey)) continue;
        seen.add(pathKey);
        if (points.length < 2 || hasImmediateBacktrack(points)
          || !routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds, spacing)
          || !routeSectionsAvoidUnlinkedContainerGroups([{ id: edge.id, role: "trunk", points }], edge, index, groupBounds)
          || routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, spacing)) continue;
        const existing = state.score.routes.find(route => route.id === edgeId);
        if (existing?.points.length === points.length && existing.points.every((point, at) => Math.abs(point.x - points[at].x) < 0.01 && Math.abs(point.y - points[at].y) < 0.01)) continue;
        const route = { id: edgeId, points };
        const metrics = analyzeOrthogonalRouteSet([...otherRoutes, route], spacing);
        routeChoices.push({
          points,
          key: pathKey,
          crossings: metrics.crossings,
          laneViolations: metrics.laneViolationRouteIds.length,
          bends: countOrthogonalPathBends(points),
          length: portRouteLength(route),
          spacing: metrics.spacingPreference,
        });
      }
      // routeCandidates emits geometric paths in generation order, not global
      // usefulness. Rank each path against the other live routes before the
      // beam quota is applied; otherwise a useful outer detour can be silently
      // discarded behind short local alternatives for the same edge.
      routeChoices.sort((a, b) => a.crossings - b.crossings
        || a.laneViolations - b.laneViolations
        || a.bends - b.bends
        || a.length - b.length
        || a.spacing - b.spacing
        || a.key.localeCompare(b.key));
      // Preserve far-corridor representatives as well as the locally best
      // paths. A longer route can be the only member of a pair that clears a
      // crossing after the other edge is rerouted; length-only truncation here
      // would make that joint solution unreachable.
      const diverseChoices: typeof routeChoices = [];
      const addChoice = (choice: typeof routeChoices[number] | undefined) => {
        if (choice && !diverseChoices.some(existing => existing.key === choice.key)
          && diverseChoices.length < MAX_ROUTE_ALTERNATIVES_PER_EDGE) diverseChoices.push(choice);
      };
      for (const choice of routeChoices.slice(0, Math.min(8, MAX_ROUTE_ALTERNATIVES_PER_EDGE))) addChoice(choice);
      const conflictFreeKey = crossingFreeVisibility?.map(point => `${point.x},${point.y}`).join(";");
      if (conflictFreeKey) addChoice(routeChoices.find(choice => choice.key === conflictFreeKey));
      const extremes: Array<(choice: typeof routeChoices[number]) => number> = [
        choice => Math.min(...choice.points.map(point => point.x)),
        choice => -Math.max(...choice.points.map(point => point.x)),
        choice => Math.min(...choice.points.map(point => point.y)),
        choice => -Math.max(...choice.points.map(point => point.y)),
      ];
      for (const extreme of extremes) addChoice([...routeChoices].sort((a, b) => extreme(a) - extreme(b) || a.key.localeCompare(b.key))[0]);
      for (const choice of routeChoices) addChoice(choice);
      for (const choice of diverseChoices) {
        const routeOverrides = { ...state.routeOverrides, [edgeId]: { id: edgeId, points: choice.points } };
        const routeQualityPriority = -choice.crossings * 1_000_000_000
          - choice.laneViolations * 10_000_000
          - choice.bends * 10_000
          - Math.round(choice.length * 10)
          - Math.round(choice.spacing);
        actions.push({ kind: "route", key: `route:${edgeId}:${choice.key}`, target: edgeId,
          focus: conflictCount * 20, priority: conflictCount * 100 + routeQualityPriority, routeOverrides,
          routePriorityIds: [...(crossingPartners.get(edgeId) ?? [])] });
      }
    }

  }

  // Once a swap has opened a new basin, explore its Port choices before
  // spending the next bounded layer on another swap. At the root, swaps stay
  // first so temporarily worse positional alternatives are represented.
  const positionNeedsPortFollowup = Boolean(state.mask & 1);
  const kindPriority = positionNeedsPortFollowup
    ? { order: 0, side: 1, route: 2, swap: 3, move: 4 }
    : { swap: 0, order: 1, side: 2, route: 3, move: 4 };
  return actions.sort((a, b) => (positionNeedsPortFollowup
    ? kindPriority[a.kind] - kindPriority[b.kind] || b.focus - a.focus
    : b.focus - a.focus || kindPriority[a.kind] - kindPriority[b.kind])
    || (b.priority ?? 0) - (a.priority ?? 0)
    || a.target.localeCompare(b.target) || a.key.localeCompare(b.key));
}

/**
 * Keep the bounded beam budget from being consumed by whichever action family
 * happens to sort first. In particular, a large set of Port permutations must
 * not starve side flips (or vice versa) before any candidate is scored.
 */
function selectActions(actions: JointAction[], limit: number): JointAction[] {
  if (actions.length <= limit) return actions;
  const kinds: JointAction["kind"][] = ["swap", "order", "side", "route", "move"];
  const buckets = new Map(kinds.map(kind => [kind, actions.filter(action => action.kind === kind)]));
  const selected: JointAction[] = [];
  const selectedKeys = new Set<string>();
  const add = (action: JointAction) => {
    if (selected.length >= limit || selectedKeys.has(action.key)) return;
    selected.push(action);
    selectedKeys.add(action.key);
  };
  const diversePrefix = (bucket: JointAction[], count: number) => {
    const byTarget = new Map<string, JointAction[]>();
    for (const action of bucket) {
      const targetActions = byTarget.get(action.target) ?? [];
      targetActions.push(action);
      byTarget.set(action.target, targetActions);
    }
    const targets = [...byTarget.keys()];
    const result: JointAction[] = [];
    while (result.length < count && targets.length) {
      for (let i = targets.length - 1; i >= 0; i -= 1) {
        const target = targets[i];
        const action = byTarget.get(target)!.shift();
        if (action) result.push(action);
        if (!byTarget.get(target)!.length) targets.splice(i, 1);
      }
    }
    return result;
  };

  const quota = Math.max(1, Math.floor(limit / kinds.length));
  // A focused Port group can have a larger local permutation neighborhood
  // than the other groups combined. Reserve enough of the bounded action
  // budget to compare that whole small neighborhood (for example, all six
  // orders of a 3-Port receiver) instead of sampling one order per unrelated
  // Node and silently omitting the only crossing-free order.
  const focusedOrderTargets = new Map<string, JointAction[]>();
  for (const action of buckets.get("order")!) {
    if (action.focus <= 0) continue;
    const targetActions = focusedOrderTargets.get(action.target) ?? [];
    targetActions.push(action);
    focusedOrderTargets.set(action.target, targetActions);
  }
  const focusedOrderNeighborhood = [...focusedOrderTargets.values()]
    .sort((a, b) => Math.max(...b.map(action => action.focus)) - Math.max(...a.map(action => action.focus))
      || b.length - a.length || a[0].target.localeCompare(b[0].target))[0] ?? [];
  for (const action of focusedOrderNeighborhood.slice(0, Math.min(limit, Math.max(quota, Math.min(12, focusedOrderNeighborhood.length))))) add(action);
  for (const kind of kinds) for (const action of diversePrefix(buckets.get(kind)!, quota)) add(action);
  // Refill unused quota and spend the remaining budget by the original global
  // rank, preserving focus and decision-family priority within the candidates.
  for (const action of actions) add(action);
  return selected;
}

function selectBeam(candidates: JointState[], width: number, origin: JointState): JointState[] {
  const ordered = [...candidates].sort((a, b) => compareScores(a.score, b.score)
    || b.focus - a.focus || a.firstAction.localeCompare(b.firstAction));
  const selected: JointState[] = [];
  const add = (candidate: JointState | undefined) => {
    if (candidate && !selected.some(item => stateSignature(item) === stateSignature(candidate))) selected.push(candidate);
  };
  const best = (predicate: (candidate: JointState) => boolean) => ordered.find(predicate);
  // A side-flip basin is only useful if at least one state from its root
  // survives. Reserve one slot per root before filling the remaining beam by
  // score; roots share the same bounded evaluation budget below.
  const bestUnrepresentedFirstAction = (predicate: (candidate: JointState) => boolean) => {
    const represented = new Set(selected.map(candidate => candidate.firstAction));
    return ordered.find(candidate => predicate(candidate) && !represented.has(candidate.firstAction))
      ?? best(predicate);
  };
  const bestFocused = (predicate: (candidate: JointState) => boolean) => ordered.filter(predicate)
    .sort((a, b) => b.focus - a.focus || compareScores(a.score, b.score))[0];
  const bestFocusedUnrepresentedFirstAction = (predicate: (candidate: JointState) => boolean) => {
    const represented = new Set(selected.map(candidate => candidate.firstAction));
    return ordered.filter(candidate => predicate(candidate) && !represented.has(candidate.firstAction))
      .sort((a, b) => b.focus - a.focus || compareScores(a.score, b.score))[0]
      ?? bestFocused(predicate);
  };

  // Preserve small, distinct decision families even when one-step score is
  // temporarily worse. This is the bounded lookahead multiplier: the beam is
  // deliberately small, while complete candidates still use the normal
  // crossing-first objective.
  // The preset representatives used to be chosen independently. Several could
  // share the same first action, consuming most of this small beam before the
  // first-action diversity pass ran. That silently discarded alternative
  // Node/Port basins (including temporarily worse side flips) needed by later
  // joint decisions. Prefer a new first action for each preset; fall back to
  // the best matching state only when the candidate pool has no alternative.
  add(bestFocusedUnrepresentedFirstAction(candidate => Boolean(candidate.mask & 1) && candidate.focus > 0
    && (candidate.lastKind === "swap" || candidate.lastKind === "move")));
  add(bestUnrepresentedFirstAction(candidate => candidate.mask === 3 && candidate.lastKind === "order" && candidate.focus > 0));
  add(bestUnrepresentedFirstAction(candidate => candidate.mask === 5 && candidate.lastKind === "side" && candidate.focus > 0));
  add(bestUnrepresentedFirstAction(candidate => candidate.mask === 7 && candidate.focus > 0));
  add(bestFocusedUnrepresentedFirstAction(candidate => Boolean(candidate.mask & 8) && candidate.lastKind === "route" && candidate.focus > 0));
  // Keep distinct first-step branches alive across later depths. A single best
  // state for a mask can erase a temporarily worse Node swap that is required
  // to combine with a later Port-side flip or reorder into a zero-crossing path.
  const firstActions = new Set(selected.map(candidate => candidate.firstAction));
  const diversityTarget = Math.max(selected.length, Math.ceil(width * 0.75));
  // Keep a small repair frontier even when some feasible neighbors exist. A
  // temporary overlap or a partial route can be the first step of a better
  // multi-action solution; allowing its same firstAction's merely-feasible
  // neighbor to consume the diversity slot would erase that path too early.
  const repairQuota = Math.max(1, Math.floor(width / 3));
  let repairStates = 0;
  for (const candidate of ordered) {
    if (repairStates >= repairQuota || selected.length >= width) break;
    if ((candidate.score.repairStage ?? 2) >= 2 || candidate.mask === 0 || firstActions.has(candidate.firstAction)) continue;
    add(candidate);
    firstActions.add(candidate.firstAction);
    repairStates += 1;
  }
  // The scalar route-cost rank can hide useful trade-offs: a state with fewer
  // turns but a slightly longer wire may rank below a shorter, bendier state.
  // Keep representatives of the hard-feasible frontier for turn count and
  // occupied area so later beam layers can combine those alternatives with
  // Node swaps, Port-side flips, and order changes. The final decision still
  // uses the exact full-route score and its configured turn/length priority.
  const feasible = ordered.filter(candidate => (candidate.score.repairStage ?? 2) === 2);
  if (feasible.length && selected.length < width) {
    const minCrossings = Math.min(...feasible.map(candidate => candidate.score.crossings));
    const minLanes = Math.min(...feasible.filter(candidate => candidate.score.crossings === minCrossings)
      .map(candidate => candidate.score.laneViolations));
    const hardBest = feasible.filter(candidate => candidate.score.crossings === minCrossings
      && candidate.score.laneViolations === minLanes);
    const bestBy = (metric: (candidate: JointState) => number) => [...hardBest].sort((a, b) =>
      metric(a) - metric(b) || compareScores(a.score, b.score) || b.focus - a.focus)[0];
    add(bestBy(candidate => candidate.score.bends));
    if (selected.length < width) add(bestBy(candidate => footprintSize(candidate.score).area));
  }
  for (const candidate of ordered) {
    if (selected.length >= diversityTarget) break;
    if (candidate.mask === 0 || firstActions.has(candidate.firstAction)) continue;
    add(candidate);
    firstActions.add(candidate.firstAction);
  }
  const focusedOrderGroups = new Set<string>();
  for (const candidate of ordered) {
    if (selected.length >= width || candidate.mask === 0 || candidate.lastKind !== "order" || candidate.focus === 0) continue;
    if (focusedOrderGroups.has(candidate.lastTarget)) continue;
    focusedOrderGroups.add(candidate.lastTarget);
    add(candidate);
  }
  add(best(candidate => Boolean(candidate.mask & 4) && candidate.focus > 0 && candidate.lastKind === "side"));
  add(bestFocused(candidate => Boolean(candidate.mask & 8) && candidate.focus > 0 && candidate.lastKind === "route"));
  for (let mask = 1; mask < 8 && selected.length < width; mask += 1) add(best(candidate => candidate.mask === mask));
  for (const candidate of ordered) { if (selected.length >= width) break; add(candidate); }
  return selected.slice(0, width);
}

/**
 * Bounded joint search over position swaps/moves, Port order, and Port sides.
 * Unlike independent greedy sweeps, a partial state may be worse; only a
 * complete state that beats the starting objective is returned.
 */
export function searchJointLayoutDecisions(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  positions: Record<string, PortPoint>,
  orders: Record<string, string[]>,
  sides: Record<string, FreePortSide>,
  initialScore: LayoutScore,
  options: { width: number; height: number },
  spacing: number,
  lockedSideKeys: ReadonlySet<string>,
  searchOptions: JointSearchOptions = {},
): { positions: Record<string, PortPoint>; orders: Record<string, string[]>; sides: Record<string, FreePortSide>; routeOverrides: Record<string, PortRoute>; score: LayoutScore } {
  const maxDepth = searchOptions.maxDepth ?? MAX_DEPTH;
  const maxEvaluations = searchOptions.maxEvaluations ?? MAX_EVALUATIONS;
  const moveSteps = searchOptions.moveSteps ?? [13];
  const origin: JointState = {
    positions: structuredClone(positions), orders: structuredClone(orders), sides: { ...sides },
    routeOverrides: { ...(searchOptions.initialRouteOverrides ?? {}) },
    routePriorityIds: [],
    score: initialScore, mask: 0, lastKind: "move", lastTarget: "origin", focus: 0, firstAction: "origin",
  };
  let beam = [origin], bestRoute = origin, bestCompact = origin;
  let bestPenalized: JointState | undefined = origin.score.repairStage === 1
    && origin.score.repairMissingRoutes === 0 && origin.score.routes.length === graph.edges.length ? origin : undefined;
  let evaluated = 0;
  let hasRouteImprovement = false, hasCompactImprovement = false;
  const visited = new Set([stateSignature(origin)]);

  for (let depth = 0; depth < maxDepth && evaluated < maxEvaluations; depth += 1) {
    const candidates: JointState[] = [];
    const depthBudget = Math.floor(maxEvaluations / maxDepth);
    const stateBudget = Math.max(1, Math.floor(depthBudget / Math.max(1, beam.length)));
    for (const current of beam) {
      const actions = selectActions(
        actionsForState(graph, index, current, options, spacing, lockedSideKeys, moveSteps),
        Math.min(MAX_ACTIONS_PER_STATE, stateBudget),
      );
      for (const action of actions) {
        if (evaluated >= maxEvaluations) break;
        const next = {
          positions: action.positions ?? current.positions,
          orders: action.orders ?? current.orders,
          sides: action.sides ?? current.sides,
          routeOverrides: action.routeOverrides ?? current.routeOverrides,
          routePriorityIds: action.kind === "route" ? (action.routePriorityIds ?? current.routePriorityIds) : [],
          score: initialScore,
          mask: 0,
          lastKind: action.kind,
          lastTarget: action.target,
          focus: action.focus,
          firstAction: current.firstAction === "origin" ? action.key : current.firstAction,
        } satisfies JointState;
        const signature = stateSignature(next);
        if (visited.has(signature)) continue;
        visited.add(signature);
        measureAtomicLayoutStep(`联合搜索 depth ${depth + 1} · ${action.kind} · ${action.target}`, () => {
          // Keep the full crossing-refined router in the beam objective. A cheap
          // route-only screen can prune a Port/Node combination whose benefit is
          // visible only after global rip-up and reroute.
          next.score = layoutScore(graph, index, next.positions, next.orders, next.sides, true, true, false, next.routeOverrides, next.routePriorityIds);
          evaluated += 1;
          next.mask = stateMask(next, origin);
          candidates.push(next);
          if (next.score.repairStage === 1 && next.score.repairMissingRoutes === 0
            && next.score.routes.length === graph.edges.length
            && (!bestPenalized || compareScores(next.score, bestPenalized.score) < 0)) {
            bestPenalized = next;
          }
          // A Port-side flip may temporarily leave one or more edges unroutable.
          // Keep that partial state in the beam so a later Node move/swap can
          // reopen the route; rejecting it here makes coupled side+position
          // solutions impossible to discover.
          if (next.score.repairStage !== 2) return;
          if (isBetterLayoutScore(next.score, origin.score)
            && (!hasRouteImprovement || compareScores(next.score, bestRoute.score) < 0)) {
            bestRoute = next;
            hasRouteImprovement = true;
          }
          if (isMoreCompactLayout(next.score, origin.score)
            && (!hasCompactImprovement || isMoreCompactLayout(next.score, bestCompact.score))) {
            bestCompact = next;
            hasCompactImprovement = true;
          }
        });
      }
      if (evaluated >= maxEvaluations) break;
    }
    if (!candidates.length) break;
    beam = selectBeam(candidates, BEAM_WIDTH, origin);
  }

  const exactCandidates = [
    ...(hasRouteImprovement ? [bestRoute] : []),
    ...(hasCompactImprovement && (!hasRouteImprovement || stateSignature(bestCompact) !== stateSignature(bestRoute)) ? [bestCompact] : []),
    ...(!hasRouteImprovement && bestPenalized ? [bestPenalized] : []),
  ];
  let exactRouteBest: JointState | undefined;
  let exactCompactBest: JointState | undefined;
  let exactPenalizedBest: JointState | undefined;
  for (const [candidateIndex, candidate] of exactCandidates.entries()) {
    measureAtomicLayoutStep(`联合搜索终选方案 ${candidateIndex + 1} · 精确复评`, () => {
    const exactScore = layoutScore(graph, index, candidate.positions, candidate.orders, candidate.sides, true, false, true, candidate.routeOverrides, candidate.routePriorityIds);
    if (exactScore.repairStage === 1 && exactScore.repairMissingRoutes === 0
      && exactScore.routes.length === graph.edges.length
      && (!exactPenalizedBest || compareScores(exactScore, exactPenalizedBest.score) < 0)) {
      exactPenalizedBest = { ...candidate, score: exactScore };
    }
    if (isBetterLayoutScore(exactScore, origin.score)
      && (!exactRouteBest || compareScores(exactScore, exactRouteBest.score) < 0)) {
      exactRouteBest = { ...candidate, score: exactScore };
    }
    if (isMoreCompactLayout(exactScore, origin.score)
      && (!exactCompactBest || isMoreCompactLayout(exactScore, exactCompactBest.score))) {
      exactCompactBest = { ...candidate, score: exactScore };
    }
    });
  }
  // A strict compact improvement is a valid next basin even when a separate
  // candidate wins the scalar route score. Prefer the compact basin here so
  // the next bounded polish round can search its Port/Node choices; route
  // improvements remain the fallback when no hard-clean compaction exists.
  const best = exactCompactBest ?? exactRouteBest ?? exactPenalizedBest;
  if (!best) return { positions, orders, sides, routeOverrides: {}, score: initialScore };
  return { positions: best.positions, orders: best.orders, sides: best.sides, routeOverrides: best.routeOverrides, score: best.score };
}
