import type { PortPoint, PortRouteSection } from "./portOrdering.ts";
import type { FreePortEdge, FreePortGraph, FreePortGroup, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph } from "./freePortTypes.ts";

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
export function resolveFreePortGraph(graph: FreePortGraph): FreePortRoutedGraph {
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
    let nodeEdgeAnchorCount = 0;
    for (const group of node.groups) {
      if (isFreePortNodeEdgeAnchorGroup(group)) {
        nodeEdgeAnchorCount += group.portIds.length;
        continue;
      }
      for (const portId of group.portIds) {
        const role = resolveFreePortPortRole(routedGraph, portId);
        if (role === "output") outputPortLabels.push(group.portLabels?.[portId] || portId);
        else if (role === "input") inputPortCount += 1;
      }
    }
    const measured = measureFreePortNodeSize(node.label || node.id, outputPortLabels, inputPortCount, DEFAULT_FREE_PORT_SPACING);
    const anchorExtent = nodeEdgeAnchorCount > 0 ? (nodeEdgeAnchorCount + 1) * DEFAULT_FREE_PORT_SPACING : 0;
    const width = Math.max(node.width, measured.width, anchorExtent);
    const height = Math.max(node.height, anchorExtent);
    return width !== node.width || height !== node.height ? { ...node, width, height } : node;
  });
  return { ...routedGraph, nodes };
}

export function freePortEdgeTargets(edge: FreePortPortEdge): string[] {
  return edge.targetPortIds ?? (edge.targetPortId ? [edge.targetPortId] : []);
}

/** Returns one marker per geometric vertex with at least two distinct outgoing route segments. */
export function deriveFreePortJunctions(sections: PortRouteSection[]): PortPoint[] {
  const outgoing = new Map<string, { point: PortPoint; next: Set<string> }>();
  const key = (point: PortPoint) => `${Math.round(point.x * 1000) / 1000},${Math.round(point.y * 1000) / 1000}`;
  for (const section of sections) {
    for (let index = 1; index < section.points.length; index += 1) {
      const point = section.points[index - 1], next = section.points[index], pointKey = key(point);
      let vertex = outgoing.get(pointKey);
      if (!vertex) { vertex = { point, next: new Set() }; outgoing.set(pointKey, vertex); }
      vertex.next.add(key(next));
    }
  }
  return [...outgoing.values()].filter(vertex => vertex.next.size >= 2).map(vertex => vertex.point);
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
export function measureFreePortTextWidth(text: string, fontSize: number): number {
  return Array.from(text).reduce((width, character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    if (/[\p{Mark}\u200d\uFE0E\uFE0F]/u.test(character)) return width;
    const isWide = (codePoint >= 0x1100 && codePoint <= 0x11ff)
      || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
      || (codePoint >= 0xac00 && codePoint <= 0xd7af)
      || (codePoint >= 0xf900 && codePoint <= 0xfaff)
      || (codePoint >= 0xfe10 && codePoint <= 0xfe6f)
      || (codePoint >= 0xff01 && codePoint <= 0xff60)
      || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
      || (codePoint >= 0x1f300 && codePoint <= 0x1faff)
      || (codePoint >= 0x20000 && codePoint <= 0x3ffff);
    if (isWide) return width + fontSize;
    if (/\s/u.test(character)) return width + fontSize * 0.36;
    if (/[ilI.,:;'`!|]/u.test(character)) return width + fontSize * 0.36;
    if (/[MW@#%&]/u.test(character)) return width + fontSize * 0.82;
    return width + fontSize * 0.68;
  }, 0);
}

export function freePortNodeBadgeDiameter(outputPortCount: number): number {
  const labelWidth = measureFreePortTextWidth(String(outputPortCount), FREE_PORT_NODE_BADGE_FONT_SIZE);
  return Math.max(FREE_PORT_NODE_BADGE_MIN_DIAMETER, Math.ceil(labelWidth + 8));
}

/** Measures a component card from its title and visible output Port labels. */
export function measureFreePortNodeSize(title: string, outputPortLabels: string[], inputPortCount = 0, spacing = DEFAULT_FREE_PORT_SPACING): { width: number; height: number } {
  const portTextWidths = outputPortLabels.map(label => measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE));
  const titleWidth = measureFreePortTextWidth(title, FREE_PORT_NODE_LABEL_FONT_SIZE);
  const titleAndBadgeWidth = titleWidth + FREE_PORT_NODE_BADGE_LAYOUT_GAP + freePortNodeBadgeDiameter(outputPortLabels.length);
  return {
    // The hexagon sits inside a Node with a 10px margin on each side; reserve
    // another 18px around its measured text so the outline encloses the label.
    width: Math.ceil(Math.max(104, titleAndBadgeWidth + 20, ...portTextWidths.map(width => width + 38), inputPortCount * spacing + 20)),
    // Keep the title and Port rows close to the frame. Side-stacked inputs add
    // height in geometryFor only when their selected side needs vertical slots.
    height: Math.ceil(outputPortLabels.length ? FREE_PORT_NODE_BASE_HEIGHT + (outputPortLabels.length - 1) * FREE_PORT_VERTICAL_PITCH : 34),
  };
}
