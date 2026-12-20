import type { PortPoint, PortRouteSection } from "./routeGeometry.ts";
import type { FreePortContainerGroup, FreePortEdge, FreePortGraph, FreePortGroup, FreePortLayout, FreePortNode, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { measureFreePortNodeSize } from "./freePortNodeSize.mjs";
export { freePortNodeBadgeDiameter, measureFreePortNodeSize, measureFreePortTextWidth } from "./freePortNodeSize.mjs";

// Preserve 021's pre-A spacing contract; Port row pitch remains independently fixed.
export const DEFAULT_FREE_PORT_SPACING = 18;
/** Fixed vertical center-to-center distance between stacked visible Ports on a Node. */
export const FREE_PORT_VERTICAL_PITCH = 22;
export const FREE_PORT_NODE_LABEL_FONT_SIZE = 14;
export const FREE_PORT_NODE_BADGE_FONT_SIZE = 9;
/** Layout reservation is intentionally independent from the tighter visual badge gap. */
export const FREE_PORT_NODE_BADGE_LAYOUT_GAP = 5;
export const FREE_PORT_NODE_BADGE_GAP = 3;
export const FREE_PORT_NODE_BADGE_MIN_DIAMETER = 16;
export const FREE_PORT_OUTPUT_LABEL_FONT_SIZE = 11.5;
export const FREE_PORT_OUTPUT_LABEL_HEIGHT = 17;
export const FREE_PORT_NODE_BASE_HEIGHT = 48;
export const FREE_PORT_NODE_PORT_START = 36;
export const FREE_PORT_GROUP_LABEL_FONT_SIZE = 12;
/** Treat one avoidable orthogonal turn as a small, explicit route-length cost. */
export const FREE_PORT_BEND_LENGTH_EQUIVALENT_PX = 22;
/** Node-to-Node separation is two grid units; each unit is also one route lane. */
export const MIN_NODE_GAP_FOR_ROUTING = (spacing: number) => spacing * 2;
const NODE_EDGE_ANCHOR_PREFIX = "__node-edge-anchor__:";

export function isFreePortNodeEdge(edge: FreePortEdge): edge is FreePortNodeEdge {
  return "sourceNodeId" in edge;
}

export function isFreePortNodeEdgeAnchorGroup(group: FreePortGroup): boolean {
  return group.id.startsWith(NODE_EDGE_ANCHOR_PREFIX);
}

/** Materialize invisible boundary anchors so Node Edges use the same router as Port Edges. */
export function resolveFreePortGraph(graph: FreePortGraph, spacing = DEFAULT_FREE_PORT_SPACING): FreePortRoutedGraph {
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  if (nodeIds.size !== graph.nodes.length) throw new Error("Free-port Node IDs must be unique.");
  const groupIds = new Set<string>();
  for (const node of graph.nodes) for (const group of node.groups) {
    if (group.id.startsWith(NODE_EDGE_ANCHOR_PREFIX)) throw new Error(`Port group ID "${group.id}" uses a reserved Node Edge anchor prefix.`);
    if (groupIds.has(group.id)) throw new Error(`Free-port Port group ID "${group.id}" is duplicated.`);
    groupIds.add(group.id);
  }
  const edgeIds = new Set<string>();
  const anchorGroups = new Map<string, FreePortGroup[]>();
  const portEdges: FreePortPortEdge[] = [];
  const makeAnchor = (nodeId: string, edgeId: string, role: string) => {
    const portId = `${NODE_EDGE_ANCHOR_PREFIX}${encodeURIComponent(edgeId)}:${role}`;
    const group = { id: `${NODE_EDGE_ANCHOR_PREFIX}${encodeURIComponent(edgeId)}:${role}:group`, portIds: [portId], order: "fixed" as const, direction: role === "source" ? "output" as const : "input" as const };
    anchorGroups.set(nodeId, [...(anchorGroups.get(nodeId) ?? []), group]);
    return portId;
  };
  for (const edge of graph.edges) {
    if (!edge.id || edgeIds.has(edge.id)) throw new Error(`Free-port Edge ID "${edge.id}" is empty or duplicated.`);
    edgeIds.add(edge.id);
    if (!isFreePortNodeEdge(edge)) {
      if ("sourceNodeId" in edge || "targetNodeId" in edge || "targetNodeIds" in edge) throw new Error(`Port Edge "${edge.id}" cannot mix Node and Port endpoints.`);
      portEdges.push(edge);
      continue;
    }
    if ("sourcePortId" in edge || "targetPortId" in edge || "targetPortIds" in edge) throw new Error(`Node Edge "${edge.id}" cannot mix Node and Port endpoints.`);
    const targetNodeIds = edge.targetNodeIds ?? (edge.targetNodeId ? [edge.targetNodeId] : []);
    if ((edge.targetNodeId ? 1 : 0) + (edge.targetNodeIds ? 1 : 0) !== 1 || (edge.targetNodeIds && edge.targetNodeIds.length < 2)) {
      throw new Error(`Node Edge "${edge.id}" must declare one targetNodeId or at least two targetNodeIds.`);
    }
    if (!nodeIds.has(edge.sourceNodeId) || targetNodeIds.some(nodeId => !nodeIds.has(nodeId))) throw new Error(`Node Edge "${edge.id}" references an unknown Node.`);
    if (new Set(targetNodeIds).size !== targetNodeIds.length || targetNodeIds.includes(edge.sourceNodeId)) throw new Error(`Node Edge "${edge.id}" must have distinct target Nodes different from its source.`);
    const sourcePortId = makeAnchor(edge.sourceNodeId, edge.id, "source");
    const targetPortIds = targetNodeIds.map(nodeId => makeAnchor(nodeId, edge.id, `target:${encodeURIComponent(nodeId)}`));
    portEdges.push({ id: edge.id, ...(edge.label ? { label: edge.label } : {}), ...(edge.bidirectional ? { bidirectional: true } : {}), sourcePortId, ...(targetPortIds.length > 1 ? { targetPortIds } : { targetPortId: targetPortIds[0] }) });
  }
  const routedNodes = graph.nodes.map(node => {
    const groups = anchorGroups.get(node.id);
    return groups ? { ...node, groups: [...node.groups, ...groups] } : node;
  });
  const routedGraph: FreePortRoutedGraph = { ...graph, nodes: routedNodes, edges: portEdges };
  const nodes = routedNodes.map(node => {
    const outputPortLabels: string[] = [];
    let inputPortCount = 0;
    for (const group of node.groups) {
      if (isFreePortNodeEdgeAnchorGroup(group)) continue;
      for (const portId of group.portIds) {
        const role = resolveFreePortPortRole(routedGraph, portId);
        if (role === "output") outputPortLabels.push(group.portLabels?.[portId] || portId);
        else if (role === "input") inputPortCount += 1;
      }
    }
    const measured = measureFreePortNodeSize(node.label || node.id, outputPortLabels, inputPortCount, spacing);
    const anchorCount = node.groups.filter(isFreePortNodeEdgeAnchorGroup).reduce((sum, group) => sum + group.portIds.length, 0);
    // Node Edges use invisible boundary anchors, but each anchor still starts
    // an independent route that must leave enough clearance for its neighbors.
    // Space for the worst case (all anchors assigned to one side) before the
    // position search so GPU feasibility and exact routing use the same box.
    const anchorLaneExtent = anchorCount ? spacing * (anchorCount + 1) : 0;
    const width = Math.max(node.width, measured.width, anchorLaneExtent);
    const height = Math.max(node.height, anchorLaneExtent);
    return width !== node.width || height !== node.height ? { ...node, width, height } : node;
  });
  return { ...routedGraph, nodes };
}

export function freePortEdgeTargets(edge: FreePortPortEdge): string[] {
  return edge.targetPortIds ?? (edge.targetPortId ? [edge.targetPortId] : []);
}

/** Returns markers where a shared fan-out trunk actually separates into branches. */
export function deriveFreePortJunctions(sections: PortRouteSection[]): PortPoint[] {
  const key = (point: PortPoint) => `${Math.round(point.x * 1000) / 1000},${Math.round(point.y * 1000) / 1000}`;
  const targetIds = new Set(sections.filter(section => section.role === "branch").map(section => section.targetPortId || section.id));
  const vertices = [...new Map(sections.flatMap(section => section.points).map(point => [key(point), point])).values()];
  const outgoing = new Map<string, { point: PortPoint; edges: Map<string, Set<string>> }>();
  const incoming = new Map<string, Map<string, Set<string>>>();

  const interiorPoints = (start: PortPoint, end: PortPoint) => vertices.filter(point => {
    if (Math.abs(start.y - end.y) < 0.01) return Math.abs(point.y - start.y) < 0.01
      && point.x > Math.min(start.x, end.x) + 0.01 && point.x < Math.max(start.x, end.x) - 0.01;
    if (Math.abs(start.x - end.x) < 0.01) return Math.abs(point.x - start.x) < 0.01
      && point.y > Math.min(start.y, end.y) + 0.01 && point.y < Math.max(start.y, end.y) - 0.01;
    return false;
  });

  for (const section of sections) {
    const users = section.role === "trunk"
      ? new Set(section.targetPortId ? [section.targetPortId] : targetIds)
      : new Set([section.targetPortId || section.id]);
    for (let index = 1; index < section.points.length; index += 1) {
      const start = section.points[index - 1], end = section.points[index];
      const splitPoints = interiorPoints(start, end).sort((a, b) => Math.abs(start.x - end.x) >= Math.abs(start.y - end.y)
        ? (start.x <= end.x ? a.x - b.x : b.x - a.x)
        : (start.y <= end.y ? a.y - b.y : b.y - a.y));
      const points = [start, ...splitPoints, end];
      for (let piece = 1; piece < points.length; piece += 1) {
        const from = points[piece - 1], to = points[piece], fromKey = key(from), toKey = key(to), edgeKey = `${fromKey}>${toKey}`;
        let vertex = outgoing.get(fromKey);
        if (!vertex) { vertex = { point: from, edges: new Map() }; outgoing.set(fromKey, vertex); }
        const edgeUsers = vertex.edges.get(edgeKey) ?? new Set<string>();
        users.forEach(target => edgeUsers.add(target));
        vertex.edges.set(edgeKey, edgeUsers);
        const incomingEdges = incoming.get(toKey) ?? new Map<string, Set<string>>();
        const incomingUsers = incomingEdges.get(edgeKey) ?? new Set<string>();
        users.forEach(target => incomingUsers.add(target));
        incomingEdges.set(edgeKey, incomingUsers);
        incoming.set(toKey, incomingEdges);
      }
    }
  }

  return [...outgoing.entries()].flatMap(([vertexKey, vertex]) => {
    const sharedInputs = [...(incoming.get(vertexKey)?.values() ?? [])].filter(users => users.size > 1);
    if (!sharedInputs.length) return [];
    const directions = new Set<string>();
    const outgoingTargetSets: Set<string>[] = [];
    for (const [edgeKey, users] of vertex.edges) {
      const [, toKey] = edgeKey.split(">");
      const [fromX, fromY] = vertexKey.split(",").map(Number), [toX, toY] = toKey.split(",").map(Number);
      // Route geometry accepts a 0.01 px orthogonality tolerance. Use the
      // same tolerance here: solver/grid rounding can leave a near-vertical
      // segment with a tiny X delta (for example 0.005 px), which must still
      // count as vertical when identifying a real fan-out split.
      directions.add(Math.abs(toX - fromX) < 0.01 ? (toY < fromY ? "north" : "south") : (toX < fromX ? "west" : "east"));
      outgoingTargetSets.push(users);
    }
    // A real fork partitions the targets that arrived on a shared trunk into
    // disjoint outgoing branches. A branch that turns back while the shared
    // trunk continues carries overlapping target sets; that is a route loop,
    // not another junction marker.
    const partitionsSharedFlow = sharedInputs.some(input => {
      const branches = outgoingTargetSets
        .map(users => new Set([...users].filter(target => input.has(target))))
        .filter(users => users.size > 0);
      if (branches.length < 2) return false;
      const emitted = new Set<string>();
      for (const branch of branches) {
        for (const target of branch) {
          if (emitted.has(target)) return false;
          emitted.add(target);
        }
      }
      return emitted.size === input.size && [...input].every(target => emitted.has(target));
    });
    return directions.size >= 2 && partitionsSharedFlow ? [vertex.point] : [];
  });
}

/** Resolves a Port's UI role from real edge endpoints, then its declared group direction. */
export function resolveFreePortPortRole(graph: FreePortRoutedGraph, portId: string): FreePortPortRole {
  for (const edge of graph.edges) {
    if (edge.sourcePortId === portId) return "output";
    if (freePortEdgeTargets(edge).includes(portId)) return "input";
  }
  for (const node of graph.nodes) for (const group of node.groups) {
    if (group.portIds.includes(portId) && group.direction) return group.direction;
  }
  return "unconnected";
}

/** Estimate the rendered width of mixed-script labels at the canvas font size. */
