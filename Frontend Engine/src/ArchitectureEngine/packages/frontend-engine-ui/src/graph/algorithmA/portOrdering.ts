export type PortPoint = { x: number; y: number };
export type PortRouteSection = { id: string; role: "trunk" | "branch"; targetPortId?: string; points: PortPoint[] };
export type PortRoute = { id: string; points: PortPoint[]; sections?: PortRouteSection[]; junctions?: PortPoint[] };

function routeSections(route: PortRoute): PortRouteSection[] {
  return route.sections ?? [{ id: route.id, role: "trunk", points: route.points }];
}

export type LayeredPortGroup = {
  id: string;
  portIds: string[];
  order: "fixed" | "variable";
};
export type LayeredPortNode = {
  id: string;
  layer: number;
  width: number;
  height: number;
  groups: LayeredPortGroup[];
};
export type LayeredPortEdge = { id: string; sourcePortId: string; targetPortId: string };
export type LayeredPortGraph = { layers: string[][]; nodes: LayeredPortNode[]; edges: LayeredPortEdge[] };
export type LayeredPortOrder = {
  layers: string[][];
  groups: Record<string, string[]>;
  crossings: number;
  sweepScores: number[];
};

type GraphIndex = {
  nodeById: Map<string, LayeredPortNode>;
  groupByPort: Map<string, LayeredPortGroup>;
  nodeByPort: Map<string, LayeredPortNode>;
};

function indexGraph(graph: LayeredPortGraph): GraphIndex {
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  const groupByPort = new Map<string, LayeredPortGroup>();
  const nodeByPort = new Map<string, LayeredPortNode>();
  if (graph.layers.length < 2) throw new Error("A layered port graph needs at least two layers.");
  graph.layers.forEach((layer, layerIndex) => layer.forEach(id => {
    const node = nodeById.get(id);
    if (!node || node.layer !== layerIndex) throw new Error(`Node "${id}" is missing or assigned to the wrong layer.`);
  }));
  for (const node of graph.nodes) {
    if (!Number.isFinite(node.width) || !Number.isFinite(node.height) || node.width <= 0 || node.height <= 0) {
      throw new Error(`Node "${node.id}" must have fixed positive dimensions.`);
    }
    for (const group of node.groups) {
      if (!group.portIds.length) throw new Error(`Port group "${group.id}" cannot be empty.`);
      for (const id of group.portIds) {
        if (groupByPort.has(id)) throw new Error(`Port "${id}" is declared more than once.`);
        groupByPort.set(id, group);
        nodeByPort.set(id, node);
      }
    }
  }
  for (const edge of graph.edges) {
    const source = nodeByPort.get(edge.sourcePortId), target = nodeByPort.get(edge.targetPortId);
    if (!source || !target) throw new Error(`Edge "${edge.id}" references an unknown boundary Port.`);
    if (target.layer !== source.layer + 1) throw new Error(`Edge "${edge.id}" must connect adjacent layers in this prototype.`);
  }
  return { nodeById, groupByPort, nodeByPort };
}

function initialOrder(graph: LayeredPortGraph): LayeredPortOrder {
  const groups = Object.fromEntries(graph.nodes.flatMap(node => node.groups.map(group => [group.id, [...group.portIds]])));
  return { layers: graph.layers.map(layer => [...layer]), groups, crossings: 0, sweepScores: [] };
}

function portRanks(graph: LayeredPortGraph, state: LayeredPortOrder, layerIndex: number, index: GraphIndex, included?: Set<string>) {
  const ranks = new Map<string, number>();
  let cursor = 0;
  for (const nodeId of state.layers[layerIndex]) {
    const node = index.nodeById.get(nodeId)!;
    for (const group of node.groups) for (const portId of state.groups[group.id]) if (!included || included.has(portId)) ranks.set(portId, cursor++);
  }
  return ranks;
}

function edgePairsBetween(graph: LayeredPortGraph, index: GraphIndex, leftLayer: number) {
  return graph.edges.filter(edge => index.nodeByPort.get(edge.sourcePortId)!.layer === leftLayer);
}

/** Counts topological edge crossings from actual boundary-Port order on every adjacent layer pair. */
export function countLayeredGraphPortCrossings(graph: LayeredPortGraph, state: Pick<LayeredPortOrder, "layers" | "groups">): number {
  const index = indexGraph(graph);
  let crossings = 0;
  for (let layer = 0; layer < graph.layers.length - 1; layer += 1) {
    const edges = edgePairsBetween(graph, index, layer);
    const leftRanks = portRanks(graph, state as LayeredPortOrder, layer, index, new Set(edges.map(edge => edge.sourcePortId)));
    const rightRanks = portRanks(graph, state as LayeredPortOrder, layer + 1, index, new Set(edges.map(edge => edge.targetPortId)));
    for (let a = 0; a < edges.length; a += 1) for (let b = a + 1; b < edges.length; b += 1) {
      const e1 = edges[a], e2 = edges[b];
      const s1 = leftRanks.get(e1.sourcePortId)!, s2 = leftRanks.get(e2.sourcePortId)!;
      const t1 = rightRanks.get(e1.targetPortId)!, t2 = rightRanks.get(e2.targetPortId)!;
      if (s1 !== s2 && t1 !== t2 && (s1 - s2) * (t1 - t2) < 0) crossings += 1;
    }
  }
  return crossings;
}

function neighboringEdges(graph: LayeredPortGraph, index: GraphIndex, movingLayer: number, fixedLayer: number) {
  return graph.edges.filter(edge => {
    const sourceLayer = index.nodeByPort.get(edge.sourcePortId)!.layer;
    const targetLayer = index.nodeByPort.get(edge.targetPortId)!.layer;
    return (sourceLayer === movingLayer && targetLayer === fixedLayer) || (sourceLayer === fixedLayer && targetLayer === movingLayer);
  });
}

function targetPort(edge: LayeredPortEdge, index: GraphIndex, movingLayer: number): string {
  return index.nodeByPort.get(edge.sourcePortId)!.layer === movingLayer ? edge.sourcePortId : edge.targetPortId;
}
function oppositePort(edge: LayeredPortEdge, index: GraphIndex, movingLayer: number): string {
  return index.nodeByPort.get(edge.sourcePortId)!.layer === movingLayer ? edge.targetPortId : edge.sourcePortId;
}

function sweepLayer(graph: LayeredPortGraph, state: LayeredPortOrder, movingLayer: number, fixedLayer: number, index: GraphIndex) {
  const edges = neighboringEdges(graph, index, movingLayer, fixedLayer);
  const fixedPortIds = new Set(edges.map(edge => oppositePort(edge, index, movingLayer)));
  const oppositeRanks = portRanks(graph, state, fixedLayer, index, fixedPortIds);
  const currentNodeRank = new Map(state.layers[movingLayer].map((id, rank) => [id, rank]));
  const nodeBarycenters = new Map<string, number[]>();
  const portBarycenters = new Map<string, number[]>();
  for (const edge of edges) {
    const movingPort = targetPort(edge, index, movingLayer);
    const otherPort = oppositePort(edge, index, movingLayer);
    const nodeId = index.nodeByPort.get(movingPort)!.id;
    const rank = oppositeRanks.get(otherPort)!;
    nodeBarycenters.set(nodeId, [...(nodeBarycenters.get(nodeId) ?? []), rank]);
    portBarycenters.set(movingPort, [...(portBarycenters.get(movingPort) ?? []), rank]);
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  state.layers[movingLayer].sort((a, b) => {
    const av = nodeBarycenters.get(a), bv = nodeBarycenters.get(b);
    if (!av) return bv ? 1 : currentNodeRank.get(a)! - currentNodeRank.get(b)!;
    if (!bv) return -1;
    return mean(av) - mean(bv) || currentNodeRank.get(a)! - currentNodeRank.get(b)!;
  });

  for (const nodeId of state.layers[movingLayer]) {
    const node = index.nodeById.get(nodeId)!;
    for (const group of node.groups) {
      if (group.order === "fixed") continue;
      const previous = state.groups[group.id];
      const previousRank = new Map(previous.map((portId, rank) => [portId, rank]));
      previous.sort((a, b) => {
        const av = portBarycenters.get(a), bv = portBarycenters.get(b);
        if (!av) return bv ? 1 : previousRank.get(a)! - previousRank.get(b)!;
        if (!bv) return -1;
        return mean(av) - mean(bv) || previousRank.get(a)! - previousRank.get(b)!;
      });
    }
  }
}

/** Deterministic port-wide forward/backward barycenter sweeps; only the best crossing score is retained. */
export function optimizeLayeredPortOrder(graph: LayeredPortGraph, maxSweeps = 6): LayeredPortOrder {
  const index = indexGraph(graph);
  const current = initialOrder(graph);
  current.crossings = countLayeredGraphPortCrossings(graph, current);
  let best: LayeredPortOrder = structuredClone(current);
  const sweepScores: number[] = [];
  for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
    for (let layer = 1; layer < graph.layers.length; layer += 1) sweepLayer(graph, current, layer, layer - 1, index);
    const forwardScore = countLayeredGraphPortCrossings(graph, current);
    sweepScores.push(forwardScore);
    if (forwardScore < best.crossings) best = structuredClone({ ...current, crossings: forwardScore });
    for (let layer = graph.layers.length - 2; layer >= 0; layer -= 1) sweepLayer(graph, current, layer, layer + 1, index);
    const backwardScore = countLayeredGraphPortCrossings(graph, current);
    sweepScores.push(backwardScore);
    if (backwardScore < best.crossings) best = structuredClone({ ...current, crossings: backwardScore });
  }
  best.sweepScores = sweepScores;
  return best;
}

export type LayeredPortGeometry = {
  nodeBounds: Record<string, { x: number; y: number; width: number; height: number }>;
  ports: Record<string, PortPoint>;
};

/** Places equal-sized cards by layer/order and boundary Ports by their constrained group order. */
export function placeLayeredPortGraph(
  graph: LayeredPortGraph,
  state: Pick<LayeredPortOrder, "layers" | "groups">,
  options: { width: number; height: number; nodeGap?: number; layerGap?: number; portGap?: number; inset?: number },
): LayeredPortGeometry {
  const index = indexGraph(graph);
  const nodeGap = options.nodeGap ?? 34, layerGap = options.layerGap ?? 150, portGap = options.portGap ?? 20, inset = options.inset ?? 18;
  const maxWidth = Math.max(...graph.nodes.map(node => node.width));
  const maxHeight = Math.max(...graph.nodes.map(node => node.height));
  const nodeBounds: LayeredPortGeometry["nodeBounds"] = {};
  const ports: LayeredPortGeometry["ports"] = {};
  const originX = Math.max(inset, (options.width - (graph.layers.length * maxWidth + (graph.layers.length - 1) * layerGap)) / 2);
  for (let layer = 0; layer < state.layers.length; layer += 1) {
    const ids = state.layers[layer];
    const layerHeight = ids.length * maxHeight + Math.max(0, ids.length - 1) * nodeGap;
    const layerTop = Math.max(inset, (options.height - layerHeight) / 2);
    ids.forEach((nodeId, orderIndex) => {
      const node = index.nodeById.get(nodeId)!;
      const x = originX + layer * (maxWidth + layerGap), y = layerTop + orderIndex * (maxHeight + nodeGap);
      nodeBounds[nodeId] = { x, y, width: node.width, height: node.height };
      for (const group of node.groups) {
        const idsInGroup = state.groups[group.id];
        idsInGroup.forEach((portId, portIndex) => {
          const count = idsInGroup.length;
          const yPort = y + node.height / 2 + (portIndex - (count - 1) / 2) * portGap;
          const side = index.nodeByPort.get(portId)!.layer === layer && graph.edges.some(edge => edge.sourcePortId === portId) ? "right" : "left";
          ports[portId] = { x: side === "right" ? x + node.width : x, y: yPort };
        });
      }
    });
  }
  return { nodeBounds, ports };
}

/** Orthogonal routes through the inter-layer channel, anchored to actual component boundary Ports. */
export function routeLayeredPortGraph(graph: LayeredPortGraph, geometry: LayeredPortGeometry, laneInset = 22): PortRoute[] {
  const indexed = indexGraph(graph);
  const edgesByLayer = graph.layers.slice(0, -1).map((_, layer) => edgePairsBetween(graph, indexed, layer));
  return edgesByLayer.flatMap((edges, layer) => {
    const leftX = Math.max(...graph.layers[layer].map(id => geometry.nodeBounds[id].x + geometry.nodeBounds[id].width));
    const rightX = Math.min(...graph.layers[layer + 1].map(id => geometry.nodeBounds[id].x));
    const span = rightX - leftX;
    return edges.map((edge, index) => {
      const source = geometry.ports[edge.sourcePortId], target = geometry.ports[edge.targetPortId];
      if (!source || !target || span <= laneInset * 2) throw new Error(`Edge "${edge.id}" has no valid boundary Port route.`);
      const trackX = leftX + laneInset + (span - laneInset * 2) * (index + 1) / (edges.length + 1);
      const points = Math.abs(source.y - target.y) < 0.01
        ? [source, target]
        : [source, { x: trackX, y: source.y }, { x: trackX, y: target.y }, target];
      return { id: edge.id, points };
    });
  });
}

export type OrthogonalRouteSetMetrics = {
  crossings: number;
  laneViolationRouteIds: string[];
  spacingPreference: number;
};

/**
 * Analyze every pair of routed sections in one pass. Crossings, hard lane
 * clearance, and the soft clearance penalty all use the same segment geometry.
 */
export function analyzeOrthogonalRouteSet(
  routes: PortRoute[],
  minimumSpacing = 0,
  options: { crossings?: boolean; laneClearance?: boolean; spacingPreference?: boolean; comparePairsContaining?: ReadonlySet<string> } = {},
): OrthogonalRouteSetMetrics {
  const checkCrossings = options.crossings ?? true;
  const checkLaneClearance = options.laneClearance ?? minimumSpacing > 0;
  const checkSpacingPreference = options.spacingPreference ?? minimumSpacing > 0;
  const sections = routes.map(route => routeSections(route));
  const intersections = new Map<string, PortPoint[]>();
  const crowded = new Set<string>();
  let spacingPreference = 0;
  for (let first = 0; first < routes.length; first += 1) for (let second = first + 1; second < routes.length; second += 1) {
    const a = routes[first], b = routes[second];
    if (options.comparePairsContaining
      && !options.comparePairsContaining.has(a.id)
      && !options.comparePairsContaining.has(b.id)) continue;
    const key = checkCrossings ? `${a.id}|${b.id}` : "";
    let laneViolation = false;
    for (const aSection of sections[first]) for (const bSection of sections[second]) for (let ai = 1; ai < aSection.points.length; ai += 1) for (let bi = 1; bi < bSection.points.length; bi += 1) {
      const a1 = aSection.points[ai - 1], a2 = aSection.points[ai], b1 = bSection.points[bi - 1], b2 = bSection.points[bi];
      const ah = Math.abs(a1.y - a2.y) < 0.01, bh = Math.abs(b1.y - b2.y) < 0.01;
      const aMinX = Math.min(a1.x, a2.x), aMaxX = Math.max(a1.x, a2.x);
      const aMinY = Math.min(a1.y, a2.y), aMaxY = Math.max(a1.y, a2.y);
      const bMinX = Math.min(b1.x, b2.x), bMaxX = Math.max(b1.x, b2.x);
      const bMinY = Math.min(b1.y, b2.y), bMaxY = Math.max(b1.y, b2.y);
      const needsClearance = minimumSpacing > 0 && (checkLaneClearance || checkSpacingPreference);
      const gapX = needsClearance ? Math.max(0, aMinX - bMaxX, bMinX - aMaxX) : 0;
      const gapY = needsClearance ? Math.max(0, aMinY - bMaxY, bMinY - aMaxY) : 0;
      const aLength = needsClearance ? Math.hypot(a2.x - a1.x, a2.y - a1.y) : 0;
      const bLength = needsClearance ? Math.hypot(b2.x - b1.x, b2.y - b1.y) : 0;

      if (minimumSpacing > 0) {
        if (checkLaneClearance && aLength >= 0.01 && bLength >= 0.01
          && Math.hypot(gapX, gapY) + 0.001 < minimumSpacing) laneViolation = true;
        if (checkSpacingPreference && gapX < minimumSpacing && gapY < minimumSpacing) {
          const parallel = ah === bh;
          let intersects = false;
          if (!parallel) {
            const horizontal = ah ? [a1, a2] : [b1, b2];
            const vertical = ah ? [b1, b2] : [a1, a2];
            const x = vertical[0].x, y = horizontal[0].y;
            intersects = x >= Math.min(horizontal[0].x, horizontal[1].x) - 0.01
              && x <= Math.max(horizontal[0].x, horizontal[1].x) + 0.01
              && y >= Math.min(vertical[0].y, vertical[1].y) - 0.01
              && y <= Math.max(vertical[0].y, vertical[1].y) + 0.01;
          }
          if (!intersects) {
            const overlap = parallel
              ? ah
                ? Math.max(0, Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX))
                : Math.max(0, Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY))
              : 0;
            const interactionLength = overlap > 0 ? overlap : Math.min(minimumSpacing, aLength, bLength);
            spacingPreference += Math.max(0, minimumSpacing - Math.hypot(gapX, gapY)) * interactionLength;
          }
        }
      }

      if (!checkCrossings || ah === bh) continue;
      const h1 = ah ? a1 : b1, h2 = ah ? a2 : b2, v1 = ah ? b1 : a1, v2 = ah ? b2 : a2;
      const x = v1.x, y = h1.y;
      if (x < Math.min(h1.x, h2.x) - 0.01 || x > Math.max(h1.x, h2.x) + 0.01
        || y < Math.min(v1.y, v2.y) - 0.01 || y > Math.max(v1.y, v2.y) + 0.01) continue;
      const isEndpoint = (route: PortRoute) => [route.points[0], route.points.at(-1)!]
        .some(endpoint => Math.abs(endpoint.x - x) < 0.01 && Math.abs(endpoint.y - y) < 0.01);
      // Shared graph endpoints are joins, not crossings. A bend or endpoint of one
      // route meeting the interior of another remains a visible intersection.
      if (isEndpoint(a) && isEndpoint(b)) continue;
      intersections.set(key, [...(intersections.get(key) ?? []), { x, y }]);
    }
    if (laneViolation) { crowded.add(a.id); crowded.add(b.id); }
  }
  let count = 0;
  for (const points of intersections.values()) {
    const remaining = [...points];
    while (remaining.length) {
      const cluster = [remaining.pop()!];
      for (let index = 0; index < cluster.length; index += 1) {
        for (let candidate = remaining.length - 1; candidate >= 0; candidate -= 1) {
          if (Math.hypot(cluster[index].x - remaining[candidate].x, cluster[index].y - remaining[candidate].y) <= 8) cluster.push(remaining.splice(candidate, 1)[0]);
        }
      }
      count += 1;
    }
  }
  return { crossings: count, laneViolationRouteIds: [...crowded], spacingPreference };
}

/** Counts distinct visual intersections, including a route bend touching another route. */
export function countOrthogonalRouteCrossings(routes: PortRoute[]): number {
  return analyzeOrthogonalRouteSet(routes, 0, { laneClearance: false, spacingPreference: false }).crossings;
}
