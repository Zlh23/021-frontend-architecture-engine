import { countOrthogonalRouteCrossings, type PortPoint, type PortRoute, type PortRouteSection } from "./portOrdering.ts";

export type FreePortSide = "north" | "east" | "south" | "west";
export type FreePortGroup = { id: string; portIds: string[]; portLabels?: Record<string, string>; order: "fixed" | "variable"; direction?: "input" | "output" };
export type FreePortContainerGroup = { id: string; label: string };
export type FreePortNode = { id: string; label?: string; color?: string; width: number; height: number; groups: FreePortGroup[]; containerGroupId?: string };
export type FreePortPortEdge = { id: string; label?: string; bidirectional?: boolean; sourcePortId: string; targetPortId?: string; targetPortIds?: string[] };
export type FreePortNodeEdge = { id: string; label?: string; bidirectional?: boolean; sourceNodeId: string; targetNodeId?: string; targetNodeIds?: string[] };
export type FreePortEdge = FreePortPortEdge | FreePortNodeEdge;
export type FreePortGraph = { nodes: FreePortNode[]; edges: FreePortEdge[]; containerGroups?: FreePortContainerGroup[] };
export type FreePortRoutedGraph = Omit<FreePortGraph, "edges"> & { edges: FreePortPortEdge[] };
export type FreePortPortRole = "input" | "output" | "unconnected";
export type FreePortBounds = { x: number; y: number; width: number; height: number };
export type FreePortLayout = {
  positions: Record<string, PortPoint>;
  portOrders: Record<string, string[]>;
  bounds: Record<string, FreePortBounds>;
  containerGroupBounds: Record<string, FreePortBounds>;
  graphBounds: FreePortBounds;
  ports: Record<string, PortPoint>;
  portSides: Record<string, FreePortSide>;
  routes: PortRoute[];
  crossings: number;
  improvingNodeSwaps: number;
  improvingPortReorders: number;
  totalLength: number;
};
export type FreePortLayoutResult = { initial: FreePortLayout; optimized: FreePortLayout };
export const DEFAULT_FREE_PORT_SPACING = 18;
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
  const nodes = graph.nodes.map(node => {
    const groups = anchorGroups.get(node.id);
    return groups ? { ...node, groups: [...node.groups, ...groups] } : node;
  });
  return { ...graph, nodes, edges: portEdges };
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

/** Measures a component card from its title and visible output Port labels. */
export function measureFreePortNodeSize(title: string, outputPortLabels: string[], inputPortCount = 0, spacing = DEFAULT_FREE_PORT_SPACING): { width: number; height: number } {
  const portTextWidths = outputPortLabels.map(label => measureFreePortTextWidth(label, 9.5));
  const titleWidth = measureFreePortTextWidth(title, 12);
  return {
    // The hexagon sits inside a Node with a 10px margin on each side; reserve
    // another 18px around its measured text so the outline encloses the label.
    width: Math.ceil(Math.max(104, titleWidth + 20, ...portTextWidths.map(width => width + 38), inputPortCount * spacing + 20)),
    // Keep the title and Port rows close to the frame. Side-stacked inputs add
    // height in geometryFor only when their selected side needs vertical slots.
    height: Math.ceil(outputPortLabels.length ? 44 + (outputPortLabels.length - 1) * spacing : 30),
  };
}

type IndexedGraph = { nodeById: Map<string, FreePortNode>; nodeByPort: Map<string, FreePortNode>; portRole: Map<string, "source" | "target">; spacing: number };
const DIRECTIONS: FreePortSide[] = ["north", "east", "south", "west"];

function indexGraph(graph: FreePortRoutedGraph, spacing = DEFAULT_FREE_PORT_SPACING): IndexedGraph {
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error("Free-port layout spacing must be a positive number.");
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  const containerGroups = graph.containerGroups ?? [];
  if (containerGroups.length > 1) throw new Error("Free-port layout currently supports at most one node container Group.");
  if (new Set(containerGroups.map(group => group.id)).size !== containerGroups.length) throw new Error("Container Group IDs must be unique.");
  const containerGroupIds = new Set(containerGroups.map(group => group.id));
  for (const node of graph.nodes) if (node.containerGroupId && !containerGroupIds.has(node.containerGroupId)) {
    throw new Error(`Node "${node.id}" references an unknown container Group.`);
  }
  for (const group of containerGroups) if (!graph.nodes.some(node => node.containerGroupId === group.id)) {
    throw new Error(`Container Group "${group.id}" must contain at least one Node.`);
  }
  const nodeByPort = new Map<string, FreePortNode>();
  const portRole = new Map<string, "source" | "target">();
  for (const node of graph.nodes) for (const group of node.groups) {
    if (!group.portIds.length) throw new Error(`Port group "${group.id}" cannot be empty.`);
    for (const portId of group.portIds) {
      if (nodeByPort.has(portId)) throw new Error(`Port "${portId}" is declared more than once.`);
      nodeByPort.set(portId, node);
    }
  }
  for (const edge of graph.edges) {
    const targets = freePortEdgeTargets(edge);
    if ((edge.targetPortId ? 1 : 0) + (edge.targetPortIds ? 1 : 0) !== 1 || (edge.targetPortIds && edge.targetPortIds.length < 2)) {
      throw new Error(`Edge "${edge.id}" must declare one targetPortId or at least two targetPortIds.`);
    }
    if (new Set(targets).size !== targets.length || targets.includes(edge.sourcePortId)) throw new Error(`Edge "${edge.id}" must have distinct targets different from its source.`);
    if (!nodeByPort.has(edge.sourcePortId) || targets.some(portId => !nodeByPort.has(portId))) throw new Error(`Edge "${edge.id}" references an unknown Port.`);
    if (portRole.has(edge.sourcePortId)) throw new Error(`Edge "${edge.id}" reuses a source Port across logical relations.`);
    if (targets.some(portId => portRole.has(portId))) throw new Error(`Edge "${edge.id}" reuses a target Port; fan-in and multi-source relations are unsupported.`);
    portRole.set(edge.sourcePortId, "source");
    for (const portId of targets) portRole.set(portId, "target");
  }
  return { nodeById, nodeByPort, portRole, spacing };
}

const vectorForSide = (side: FreePortSide): PortPoint => side === "east" ? { x: 1, y: 0 } : side === "west" ? { x: -1, y: 0 } : side === "north" ? { x: 0, y: -1 } : { x: 0, y: 1 };

function facingSide(dx: number, dy: number): FreePortSide {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "east" : "west";
  return dy >= 0 ? "south" : "north";
}

/** Assign longest-path left-to-right ranks on the graph's SCC condensation DAG. */
function flowRanks(graph: FreePortRoutedGraph, nodes = graph.nodes): Map<string, number> {
  const nodeIds = new Set(nodes.map(node => node.id));
  const outgoing = new Map(nodes.map(node => [node.id, new Set<string>()]));
  const nodeByPort = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.id] as const))));
  for (const edge of graph.edges) {
    const source = nodeByPort.get(edge.sourcePortId);
    if (!source || !nodeIds.has(source)) continue;
    for (const targetPortId of freePortEdgeTargets(edge)) {
      const target = nodeByPort.get(targetPortId);
      if (!target || !nodeIds.has(target) || source === target || outgoing.get(source)!.has(target)) continue;
      outgoing.get(source)!.add(target);
    }
  }
  let nextIndex = 0;
  const indexByNode = new Map<string, number>();
  const lowByNode = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (nodeId: string) => {
    indexByNode.set(nodeId, nextIndex);
    lowByNode.set(nodeId, nextIndex++);
    stack.push(nodeId);
    onStack.add(nodeId);
    for (const targetId of outgoing.get(nodeId)!) {
      if (!indexByNode.has(targetId)) {
        visit(targetId);
        lowByNode.set(nodeId, Math.min(lowByNode.get(nodeId)!, lowByNode.get(targetId)!));
      } else if (onStack.has(targetId)) lowByNode.set(nodeId, Math.min(lowByNode.get(nodeId)!, indexByNode.get(targetId)!));
    }
    if (lowByNode.get(nodeId) !== indexByNode.get(nodeId)) return;
    const component: string[] = [];
    while (stack.length) {
      const member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
      if (member === nodeId) break;
    }
    components.push(component);
  };
  for (const node of nodes) if (!indexByNode.has(node.id)) visit(node.id);

  const componentByNode = new Map(components.flatMap((component, componentIndex) => component.map(nodeId => [nodeId, componentIndex] as const)));
  const componentOutgoing = new Map(components.map((_, componentIndex) => [componentIndex, new Set<number>()]));
  const indegree = new Map(components.map((_, componentIndex) => [componentIndex, 0]));
  for (const [source, targets] of outgoing) for (const target of targets) {
    const sourceComponent = componentByNode.get(source)!, targetComponent = componentByNode.get(target)!;
    if (sourceComponent === targetComponent || componentOutgoing.get(sourceComponent)!.has(targetComponent)) continue;
    componentOutgoing.get(sourceComponent)!.add(targetComponent);
    indegree.set(targetComponent, indegree.get(targetComponent)! + 1);
  }
  const rankByComponent = new Map<number, number>();
  let frontier = components.map((_, componentIndex) => componentIndex).filter(componentIndex => indegree.get(componentIndex) === 0);
  while (frontier.length) {
    const next: number[] = [];
    for (const source of frontier) {
      for (const target of componentOutgoing.get(source)!) {
        rankByComponent.set(target, Math.max(rankByComponent.get(target) ?? 0, (rankByComponent.get(source) ?? 0) + 1));
        const degree = indegree.get(target)! - 1;
        indegree.set(target, degree);
        if (degree === 0) next.push(target);
      }
    }
    frontier = next;
  }
  const ranks = new Map<string, number>();
  for (const node of nodes) ranks.set(node.id, rankByComponent.get(componentByNode.get(node.id)!) ?? 0);
  return ranks;
}

function layoutNodeHeight(node: FreePortNode, spacing: number): number {
  const visiblePortCount = node.groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group)).reduce((sum, group) => sum + group.portIds.length, 0);
  return Math.max(node.height, visiblePortCount ? 44 + Math.max(0, visiblePortCount - 1) * spacing : 0);
}

/**
 * Pick the initial 2:1 canvas from the graph's directed layers and node sizes.
 * 720×360 is the smallest working canvas; dense or wide graphs grow as needed.
 */
export function freePortLayoutCanvasSize(graph: FreePortRoutedGraph, spacing = DEFAULT_FREE_PORT_SPACING): { width: number; height: number } {
  if (!graph.nodes.length) return { width: 720, height: 360 };
  const layersFor = (nodes: FreePortNode[]) => {
    const ranks = flowRanks(graph, nodes);
    return [...new Set(nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
      .map(rank => nodes.filter(node => ranks.get(node.id) === rank));
  };
  const stackHeight = (nodes: FreePortNode[]) => nodes.reduce((sum, node) => sum + layoutNodeHeight(node, spacing), 0) + Math.max(0, nodes.length - 1) * spacing * 2;
  let contentWidth: number;
  let contentHeight: number;
  const container = graph.containerGroups?.[0];
  if (container) {
    const members = graph.nodes.filter(node => node.containerGroupId === container.id);
    const external = graph.nodes.filter(node => node.containerGroupId !== container.id);
    const nodeByPort = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node] as const))));
    const sources = new Set(graph.edges.filter(edge => freePortEdgeTargets(edge).some(portId => nodeByPort.get(portId)?.containerGroupId === container.id)
      && nodeByPort.get(edge.sourcePortId)?.containerGroupId !== container.id).map(edge => nodeByPort.get(edge.sourcePortId)!.id));
    const targets = new Set(graph.edges.flatMap(edge => freePortEdgeTargets(edge).filter(portId => nodeByPort.get(edge.sourcePortId)?.containerGroupId === container.id
      && nodeByPort.get(portId)?.containerGroupId !== container.id).map(portId => nodeByPort.get(portId)!.id)));
    const splitSides = sources.size > 0 && targets.size > 0;
    const left = splitSides ? external.filter(node => sources.has(node.id) && !targets.has(node.id)) : sources.size ? external : [];
    const right = splitSides ? external.filter(node => targets.has(node.id) || (!sources.has(node.id) && !targets.has(node.id))) : sources.size ? [] : external;
    const memberLayers = layersFor(members);
    const memberWidths = memberLayers.map(layer => Math.max(...layer.map(node => node.width)));
    const groupWidth = memberWidths.reduce((sum, width) => sum + width, 0) + Math.max(0, memberWidths.length - 1) * spacing * 2;
    const groupHeight = Math.max(...memberLayers.map(layer => layer.length * (Math.max(...layer.map(node => layoutNodeHeight(node, spacing))) + spacing * 2)), 0) + spacing * 4 + GROUP_HEADER_HEIGHT;
    const leftWidth = Math.max(...left.map(node => node.width), 0);
    const rightWidth = Math.max(...right.map(node => node.width), 0);
    contentWidth = leftWidth + (left.length ? spacing * 2 : 0) + groupWidth + spacing * 4 + rightWidth;
    contentHeight = Math.max(groupHeight, stackHeight(left), stackHeight(right));
  } else {
    const layers = layersFor(graph.nodes);
    contentWidth = layers.reduce((sum, layer) => sum + Math.max(...layer.map(node => node.width)), 0) + Math.max(0, layers.length - 1) * spacing * 2;
    contentHeight = Math.max(...layers.map(stackHeight));
  }
  const width = Math.ceil(Math.max(720, contentWidth + spacing * 2, contentHeight * 2));
  return { width, height: Math.ceil(width / 2) };
}

function seedPositions(graph: FreePortRoutedGraph, width: number, height: number, spacing: number): Record<string, PortPoint> {
  const positions: Record<string, PortPoint> = {};
  const containerGroup = graph.containerGroups?.[0];
  if (containerGroup) {
    const members = graph.nodes.filter(node => node.containerGroupId === containerGroup.id);
    const external = graph.nodes.filter(node => node.containerGroupId !== containerGroup.id);
    const nodeByPort = new Map<string, FreePortNode>();
    for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) nodeByPort.set(portId, node);
    const externalSources = new Set(graph.edges.filter(edge => freePortEdgeTargets(edge).some(portId => nodeByPort.get(portId)!.containerGroupId === containerGroup.id)
      && nodeByPort.get(edge.sourcePortId)!.containerGroupId !== containerGroup.id).map(edge => nodeByPort.get(edge.sourcePortId)!.id));
    const externalTargets = new Set(graph.edges.flatMap(edge => freePortEdgeTargets(edge).filter(portId => nodeByPort.get(edge.sourcePortId)!.containerGroupId === containerGroup.id
      && nodeByPort.get(portId)!.containerGroupId !== containerGroup.id).map(portId => nodeByPort.get(portId)!.id)));
    const splitExternalSides = externalSources.size > 0 && externalTargets.size > 0;
    const memberRanks = flowRanks(graph, members);
    const memberLayers = [...new Set(members.map(node => memberRanks.get(node.id) ?? 0))].sort((a, b) => a - b)
      .map(rank => members.filter(node => memberRanks.get(node.id) === rank));
    const memberLayerWidths = memberLayers.map(layer => Math.max(...layer.map(node => node.width)));
    const groupWidth = memberLayerWidths.reduce((sum, layerWidth) => sum + layerWidth, 0) + Math.max(0, memberLayerWidths.length - 1) * spacing * 2;
    const frameHalfWidth = groupWidth / 2 + spacing * 2;
    const leftPeers = splitExternalSides ? external.filter(node => externalSources.has(node.id) && !externalTargets.has(node.id)) : externalSources.size ? external : [];
    const rightPeers = splitExternalSides ? external.filter(node => externalTargets.has(node.id) || (!externalSources.has(node.id) && !externalTargets.has(node.id))) : externalSources.size ? [] : external;
    const leftPeerWidth = Math.max(...leftPeers.map(node => node.width), 0);
    const rightPeerWidth = Math.max(...rightPeers.map(node => node.width), 0);
    const occupiedWidth = leftPeerWidth + (leftPeers.length ? spacing * 2 : 0) + frameHalfWidth * 2 + spacing * 2 + rightPeerWidth;
    const leftEdge = Math.max(spacing, (width - occupiedWidth) / 2);
    const boundedGroupCenterX = leftEdge + leftPeerWidth + (leftPeers.length ? spacing * 2 : 0) + frameHalfWidth;
    let layerX = boundedGroupCenterX - groupWidth / 2;
    memberLayers.forEach((layer, layerIndex) => {
      const layerWidth = memberLayerWidths[layerIndex];
      const cellHeight = Math.max(...layer.map(node => layoutNodeHeight(node, spacing))) + spacing * 2;
      const blockHeight = (layer.length - 1) * cellHeight;
      layer.forEach((node, nodeIndex) => {
        positions[node.id] = { x: layerX + layerWidth / 2, y: height / 2 - blockHeight / 2 + nodeIndex * cellHeight };
      });
      layerX += layerWidth + spacing * 2;
    });
    const placeExternalColumn = (nodes: FreePortNode[], x: number) => {
      if (!nodes.length) return;
      const rows = nodes.length;
      const cellHeight = Math.max(...nodes.map(node => layoutNodeHeight(node, spacing))) + spacing * 2;
      const blockHeight = (rows - 1) * cellHeight;
      nodes.forEach((node, nodeIndex) => {
        positions[node.id] = { x, y: height / 2 - blockHeight / 2 + nodeIndex * cellHeight };
      });
    };
    if (splitExternalSides) {
      if (leftPeers.length) placeExternalColumn(leftPeers, leftEdge + leftPeerWidth / 2);
      if (rightPeers.length) placeExternalColumn(rightPeers, leftEdge + leftPeerWidth + (leftPeers.length ? spacing * 2 : 0) + frameHalfWidth * 2 + spacing * 2 + rightPeerWidth / 2);
    } else if (leftPeers.length) {
      placeExternalColumn(leftPeers, leftEdge + leftPeerWidth / 2);
    } else if (rightPeers.length) {
      placeExternalColumn(rightPeers, leftEdge + frameHalfWidth * 2 + spacing * 2 + rightPeerWidth / 2);
    }
    return positions;
  }
  const ranks = flowRanks(graph);
  const layers = [...new Set(graph.nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
    .map(rank => graph.nodes.filter(node => ranks.get(node.id) === rank));
  const layerWidth = (layer: FreePortNode[]) => Math.max(...layer.map(node => node.width));
  const totalLayerWidth = layers.reduce((sum, layer) => sum + layerWidth(layer), 0);
  const gap = spacing * 2;
  let left = Math.max(spacing, (width - (totalLayerWidth + gap * Math.max(0, layers.length - 1))) / 2);
  layers.forEach(layer => {
    const columnWidth = layerWidth(layer), cellHeight = Math.max(...layer.map(node => layoutNodeHeight(node, spacing))) + spacing * 2;
    const blockHeight = layer.length * cellHeight;
    let top = height / 2 - blockHeight / 2;
    layer.forEach(node => {
      positions[node.id] = {
        x: left + columnWidth / 2,
        y: top + layoutNodeHeight(node, spacing) / 2,
      };
      top += cellHeight;
    });
    left += columnWidth + gap;
  });
  return positions;
}

const GROUP_HEADER_HEIGHT = 24;

function containerGroupBounds(graph: FreePortRoutedGraph, nodeBounds: Record<string, FreePortBounds>, spacing: number): Record<string, FreePortBounds> {
  const result: Record<string, FreePortBounds> = {};
  // Reserve one spacing lane inside the Group for routes, in addition to the
  // route clearance already reserved between each member Node and the frame.
  const framePadding = spacing * 2;
  for (const group of graph.containerGroups ?? []) {
    const members = graph.nodes.filter(node => node.containerGroupId === group.id).map(node => nodeBounds[node.id]);
    if (!members.length) continue;
    const left = Math.min(...members.map(bounds => bounds.x));
    const top = Math.min(...members.map(bounds => bounds.y));
    const right = Math.max(...members.map(bounds => bounds.x + bounds.width));
    const bottom = Math.max(...members.map(bounds => bounds.y + bounds.height));
    result[group.id] = {
      x: left - framePadding,
      y: top - framePadding - GROUP_HEADER_HEIGHT,
      width: right - left + framePadding * 2,
      height: bottom - top + framePadding * 2 + GROUP_HEADER_HEIGHT,
    };
  }
  return result;
}

function externalNodesAvoidGroups(graph: FreePortRoutedGraph, nodeBounds: Record<string, FreePortBounds>, groupBounds: Record<string, FreePortBounds>, spacing: number): boolean {
  for (const node of graph.nodes) {
    if (node.containerGroupId) continue;
    const bounds = nodeBounds[node.id];
    for (const [groupId, group] of Object.entries(groupBounds)) {
      if (node.containerGroupId === groupId) continue;
      if (bounds.x < group.x + group.width + spacing && bounds.x + bounds.width > group.x - spacing
        && bounds.y < group.y + group.height + spacing && bounds.y + bounds.height > group.y - spacing) return false;
    }
  }
  return true;
}

function geometryFor(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide> = {}) {
  const sides: Record<string, FreePortSide> = {};
  for (const node of graph.nodes) for (const group of node.groups) {
    const peers = graph.edges.flatMap(edge => freePortEdgeTargets(edge).map(targetPortId => ({ edge, targetPortId })))
      .filter(({ edge, targetPortId }) => group.portIds.includes(edge.sourcePortId) || group.portIds.includes(targetPortId)).map(({ edge, targetPortId }) => {
      const ownPort = group.portIds.includes(edge.sourcePortId) ? edge.sourcePortId : targetPortId;
      const peerPort = ownPort === edge.sourcePortId ? targetPortId : edge.sourcePortId;
      const own = positions[node.id], peer = positions[index.nodeByPort.get(peerPort)!.id];
      return { dx: peer.x - own.x, dy: peer.y - own.y };
    });
    const dx = peers.reduce((sum, peer) => sum + peer.dx, 0), dy = peers.reduce((sum, peer) => sum + peer.dy, 0);
    sides[group.id] = sideChoices[group.id] ?? (group.direction === "output"
      ? (dx >= 0 ? "east" : "west")
      : facingSide(dx, dy));
  }
  const bounds: Record<string, FreePortBounds> = {};
  for (const node of graph.nodes) {
    let requiredHeight = node.height;
    for (const side of ["east", "west"] as const) {
      const sideGroups = node.groups.filter(group => sides[group.id] === side && !isFreePortNodeEdgeAnchorGroup(group));
      const portCount = sideGroups.reduce((sum, group) => sum + group.portIds.length, 0);
      const pitch = index.spacing;
      requiredHeight = Math.max(requiredHeight, 44 + Math.max(0, portCount - 1) * pitch);
    }
    bounds[node.id] = { x: positions[node.id].x - node.width / 2, y: positions[node.id].y - requiredHeight / 2, width: node.width, height: requiredHeight };
  }
  const ports: Record<string, PortPoint> = {};
  for (const node of graph.nodes) {
    const groupsBySide = new Map<FreePortSide, FreePortGroup[]>();
    for (const group of node.groups) groupsBySide.set(sides[group.id], [...(groupsBySide.get(sides[group.id]) ?? []), group]);
    for (const [side, groups] of groupsBySide) {
      const visiblePorts = groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group)).flatMap(group => portOrders[group.id] ?? group.portIds);
      const anchorPorts = groups.filter(isFreePortNodeEdgeAnchorGroup).flatMap(group => portOrders[group.id] ?? group.portIds);
      const verticalPitch = index.spacing;
      const verticalSpan = Math.max(0, visiblePorts.length - 1) * verticalPitch;
      const box = bounds[node.id];
      const verticalStart = box.y + 32 + (Math.max(0, box.height - 44) - verticalSpan) / 2;
      visiblePorts.forEach((portId, order) => {
        const t = (order + 1) / (visiblePorts.length + 1), box = bounds[node.id];
        ports[portId] = side === "east" ? { x: box.x + box.width, y: verticalStart + order * verticalPitch }
          : side === "west" ? { x: box.x, y: verticalStart + order * verticalPitch }
            : side === "south" ? { x: box.x + t * box.width, y: box.y + box.height }
              : { x: box.x + t * box.width, y: box.y };
      });
      const peerCoordinate = (portId: string) => {
        const edge = graph.edges.find(candidate => candidate.sourcePortId === portId || freePortEdgeTargets(candidate).includes(portId));
        if (!edge) return side === "east" || side === "west" ? positions[node.id].y : positions[node.id].x;
        const peerPortId = edge.sourcePortId === portId ? freePortEdgeTargets(edge)[0] : edge.sourcePortId;
        const peer = peerPortId ? index.nodeByPort.get(peerPortId) : undefined;
        return side === "east" || side === "west" ? positions[peer?.id || node.id].y : positions[peer?.id || node.id].x;
      };
      anchorPorts.sort((a, b) => peerCoordinate(a) - peerCoordinate(b) || a.localeCompare(b)).forEach((portId, order) => {
        const t = (order + 1) / (anchorPorts.length + 1);
        ports[portId] = side === "east" ? { x: box.x + box.width, y: box.y + t * box.height }
          : side === "west" ? { x: box.x, y: box.y + t * box.height }
            : side === "south" ? { x: box.x + t * box.width, y: box.y + box.height }
              : { x: box.x + t * box.width, y: box.y };
      });
    }
  }
  return { bounds, ports, sides };
}

function resolveDynamicOverlaps(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, width: number, height: number): void {
  for (let pass = 0; pass < 16; pass += 1) {
    let moved = false;
    const bounds = geometryFor(graph, index, positions, portOrders).bounds;
    for (let left = 0; left < graph.nodes.length; left += 1) for (let right = left + 1; right < graph.nodes.length; right += 1) {
      const a = graph.nodes[left], b = graph.nodes[right], ba = bounds[a.id], bb = bounds[b.id];
      const overlapX = Math.min(ba.x + ba.width, bb.x + bb.width) - Math.max(ba.x, bb.x) + index.spacing;
      const overlapY = Math.min(ba.y + ba.height, bb.y + bb.height) - Math.max(ba.y, bb.y) + index.spacing;
      if (overlapX <= 0 || overlapY <= 0) continue;
      const pa = positions[a.id], pb = positions[b.id];
      if (overlapX < overlapY) {
        const shift = overlapX / 2, sign = pb.x >= pa.x ? 1 : -1;
        pa.x -= shift * sign; pb.x += shift * sign;
      } else {
        const shift = overlapY / 2, sign = pb.y >= pa.y ? 1 : -1;
        pa.y -= shift * sign; pb.y += shift * sign;
      }
      for (const [node, point] of [[a, pa], [b, pb]] as const) {
        point.x = Math.min(width - node.width / 2 - index.spacing, Math.max(node.width / 2 + index.spacing, point.x));
        const effectiveHeight = layoutNodeHeight(node, index.spacing);
        point.y = Math.min(height - effectiveHeight / 2 - index.spacing, Math.max(effectiveHeight / 2 + index.spacing, point.y));
      }
      moved = true;
    }
    if (!moved) break;
  }
}

function rectBlocked(a: PortPoint, b: PortPoint, box: FreePortBounds, clearance = 0): boolean {
  const left = box.x - clearance, right = box.x + box.width + clearance, top = box.y - clearance, bottom = box.y + box.height + clearance;
  if (Math.abs(a.y - b.y) < 0.01) return a.y > top && a.y < bottom && Math.max(Math.min(a.x, b.x), left) < Math.min(Math.max(a.x, b.x), right) - 0.01;
  return a.x > left && a.x < right && Math.max(Math.min(a.y, b.y), top) < Math.min(Math.max(a.y, b.y), bottom) - 0.01;
}

function hasImmediateBacktrack(points: PortPoint[]): boolean {
  const compact = points.filter((point, index) => index === 0 || Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) > 0.01);
  for (let index = 1; index < compact.length - 1; index += 1) {
    const previous = compact[index - 1], current = compact[index], next = compact[index + 1];
    if ((Math.abs(previous.y - current.y) < 0.01 && Math.abs(next.y - current.y) < 0.01 && (current.x - previous.x) * (next.x - current.x) < -0.01)
      || (Math.abs(previous.x - current.x) < 0.01 && Math.abs(next.x - current.x) < 0.01 && (current.y - previous.y) * (next.y - current.y) < -0.01)) return true;
  }
  return false;
}

function routeCandidates(source: PortPoint, target: PortPoint, boxes: FreePortBounds[], startSide: FreePortSide, endSide: FreePortSide, spacing: number, existingRoutes: PortRoute[] = []): PortPoint[][] {
  const startNormal = vectorForSide(startSide), endNormal = vectorForSide(endSide);
  const start = { x: source.x + startNormal.x * spacing, y: source.y + startNormal.y * spacing };
  const end = { x: target.x + endNormal.x * spacing, y: target.y + endNormal.y * spacing };
  const xs = new Set([start.x, end.x]);
  const ys = new Set([start.y, end.y]);
  const minX = Math.min(...boxes.map(box => box.x)) - spacing, maxX = Math.max(...boxes.map(box => box.x + box.width)) + spacing;
  const minY = Math.min(...boxes.map(box => box.y)) - spacing, maxY = Math.max(...boxes.map(box => box.y + box.height)) + spacing;
  xs.add(minX); xs.add(maxX); ys.add(minY); ys.add(maxY);
  for (const box of boxes) { xs.add(box.x - spacing); xs.add(box.x + box.width + spacing); ys.add(box.y - spacing); ys.add(box.y + box.height + spacing); }
  const horizontalLanes: Array<{ y: number; distance: number }> = [], verticalLanes: Array<{ x: number; distance: number }> = [];
  const cornerLanesX: Array<{ x: number; distance: number }> = [], cornerLanesY: Array<{ y: number; distance: number }> = [];
  const routeCorners: Array<{ point: PortPoint; distance: number }> = [];
  const routeMinX = Math.min(source.x, target.x), routeMaxX = Math.max(source.x, target.x);
  const routeMinY = Math.min(source.y, target.y), routeMaxY = Math.max(source.y, target.y);
  for (const route of existingRoutes) {
    for (const point of route.points) {
      if (point.x >= routeMinX - spacing && point.x <= routeMaxX + spacing
        && point.y >= routeMinY - spacing && point.y <= routeMaxY + spacing) {
        routeCorners.push({ point, distance: Math.hypot(point.x - (source.x + target.x) / 2, point.y - (source.y + target.y) / 2) });
      }
      if (point.x >= routeMinX - spacing && point.x <= routeMaxX + spacing) {
        cornerLanesX.push({ x: point.x - spacing, distance: Math.abs(point.x - (source.x + target.x) / 2) });
        cornerLanesX.push({ x: point.x + spacing, distance: Math.abs(point.x - (source.x + target.x) / 2) });
      }
      if (point.y >= routeMinY - spacing && point.y <= routeMaxY + spacing) {
        cornerLanesY.push({ y: point.y - spacing, distance: Math.abs(point.y - (source.y + target.y) / 2) });
        cornerLanesY.push({ y: point.y + spacing, distance: Math.abs(point.y - (source.y + target.y) / 2) });
      }
    }
    for (let index = 1; index < route.points.length; index += 1) {
      const a = route.points[index - 1], b = route.points[index];
    if (Math.abs(a.y - b.y) < 0.01 && Math.max(Math.min(a.x, b.x), routeMinX) < Math.min(Math.max(a.x, b.x), routeMaxX)) {
      horizontalLanes.push({ y: a.y, distance: Math.abs(a.y - (source.y + target.y) / 2) });
    } else if (Math.abs(a.x - b.x) < 0.01 && Math.max(Math.min(a.y, b.y), routeMinY) < Math.min(Math.max(a.y, b.y), routeMaxY)) {
      verticalLanes.push({ x: a.x, distance: Math.abs(a.x - (source.x + target.x) / 2) });
    }
  }
  }
  for (const lane of cornerLanesX.sort((a, b) => a.distance - b.distance).slice(0, 4)) xs.add(lane.x);
  for (const lane of cornerLanesY.sort((a, b) => a.distance - b.distance).slice(0, 4)) ys.add(lane.y);
  for (const lane of horizontalLanes.sort((a, b) => a.distance - b.distance).slice(0, 4)) { ys.add(lane.y - spacing); ys.add(lane.y + spacing); }
  for (const lane of verticalLanes.sort((a, b) => a.distance - b.distance).slice(0, 4)) { xs.add(lane.x - spacing); xs.add(lane.x + spacing); }
  const candidates: PortPoint[][] = [];
  // Keep a direct segment only when both Ports face each other along its axis.
  // Same-side Ports can share an x or y coordinate, but joining them directly
  // would make the route run along the boundary of both terminal cards.
  const directHorizontal = Math.abs(source.y - target.y) < 0.01
    && (source.x < target.x ? startSide === "east" && endSide === "west" : startSide === "west" && endSide === "east");
  const directVertical = Math.abs(source.x - target.x) < 0.01
    && (source.y < target.y ? startSide === "south" && endSide === "north" : startSide === "north" && endSide === "south");
  if (directHorizontal || directVertical) candidates.push([source, target]);
  for (const x of xs) candidates.push([source, start, { x, y: start.y }, { x, y: end.y }, end, target]);
  for (const y of ys) candidates.push([source, start, { x: start.x, y }, { x: end.x, y }, end, target]);
  candidates.push([source, start, { x: end.x, y: start.y }, end, target], [source, start, { x: start.x, y: end.y }, end, target]);
  for (const { point } of routeCorners.sort((a, b) => a.distance - b.distance).slice(0, 2)) {
    for (const xDirection of [-1, 1]) for (const yDirection of [-1, 1]) {
      const x = point.x + xDirection * spacing, y = point.y + yDirection * spacing;
      candidates.push([source, start, { x, y: start.y }, { x, y }, { x: end.x, y }, end, target]);
    }
  }
  return candidates.map(points => {
    const compact = points.filter((point, i) => i === 0 || Math.hypot(point.x - points[i - 1].x, point.y - points[i - 1].y) > 0.01);
    for (let i = compact.length - 2; i > 0; i -= 1) {
      const a = compact[i - 1], b = compact[i], c = compact[i + 1];
      const sameHorizontal = Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01;
      const sameVertical = Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01;
      const continuesForward = sameHorizontal ? (b.x - a.x) * (c.x - b.x) > 0
        : sameVertical ? (b.y - a.y) * (c.y - b.y) > 0 : false;
      if (continuesForward) compact.splice(i, 1);
    }
    return compact;
  }).filter(points => !hasImmediateBacktrack(points));
}

function routeCrossesNode(points: PortPoint[], boxes: Record<string, FreePortBounds>, sourceNodeId: string, targetNodeId: string, spacing: number): boolean {
  for (let segment = 1; segment < points.length; segment += 1) for (const [nodeId, box] of Object.entries(boxes)) {
    const isTerminalRoute = points.length >= 2;
    if (isTerminalRoute && segment === 1 && nodeId === sourceNodeId) continue;
    if (isTerminalRoute && segment === points.length - 1 && nodeId === targetNodeId) continue;
    if (rectBlocked(points[segment - 1], points[segment], box, spacing)) return true;
  }
  return false;
}

function routeStaysInsideContainerGroup(points: PortPoint[], groupId: string | undefined, groupBounds: Record<string, FreePortBounds>): boolean {
  if (!groupId) return true;
  const bounds = groupBounds[groupId];
  if (!bounds) return false;
  const inset = 0.5;
  const content = {
    left: bounds.x + inset,
    right: bounds.x + bounds.width - inset,
    top: bounds.y + GROUP_HEADER_HEIGHT + inset,
    bottom: bounds.y + bounds.height - inset,
  };
  return points.every(point => point.x > content.left && point.x < content.right && point.y > content.top && point.y < content.bottom);
}

function crossingRoutePairs(routes: PortRoute[]): Array<[string, string]> {
  const pairs = new Map<string, [string, string]>();
  for (let first = 0; first < routes.length; first += 1) for (let second = first + 1; second < routes.length; second += 1) {
    const a = routes[first], b = routes[second];
    let intersects = false;
    const aSections = a.sections ?? [{ points: a.points }], bSections = b.sections ?? [{ points: b.points }];
    for (const aSection of aSections) for (const bSection of bSections) for (let ai = 1; ai < aSection.points.length && !intersects; ai += 1) for (let bi = 1; bi < bSection.points.length && !intersects; bi += 1) {
      const a1 = aSection.points[ai - 1], a2 = aSection.points[ai], b1 = bSection.points[bi - 1], b2 = bSection.points[bi];
      const aHorizontal = Math.abs(a1.y - a2.y) < 0.01, bHorizontal = Math.abs(b1.y - b2.y) < 0.01;
      if (aHorizontal === bHorizontal) continue;
      const horizontalStart = aHorizontal ? a1 : b1, horizontalEnd = aHorizontal ? a2 : b2;
      const verticalStart = aHorizontal ? b1 : a1, verticalEnd = aHorizontal ? b2 : a2;
      const x = verticalStart.x, y = horizontalStart.y;
      if (x < Math.min(horizontalStart.x, horizontalEnd.x) - 0.01 || x > Math.max(horizontalStart.x, horizontalEnd.x) + 0.01
        || y < Math.min(verticalStart.y, verticalEnd.y) - 0.01 || y > Math.max(verticalStart.y, verticalEnd.y) + 0.01) continue;
      const isEndpoint = (route: PortRoute) => [route.points[0], route.points.at(-1)!]
        .some(endpoint => Math.abs(endpoint.x - x) < 0.01 && Math.abs(endpoint.y - y) < 0.01);
      if (isEndpoint(a) && isEndpoint(b)) continue;
      intersects = true;
    }
    if (intersects) {
      const pair: [string, string] = [a.id, b.id];
      pairs.set(pair.join("\u0000"), pair);
    }
  }
  return [...pairs.values()];
}

function obstacleFreeRoute(source: PortPoint, target: PortPoint, boxes: Record<string, FreePortBounds>, startSide: FreePortSide, endSide: FreePortSide, spacing: number): PortPoint[] | null {
  const startNormal = vectorForSide(startSide), endNormal = vectorForSide(endSide);
  const start = { x: source.x + startNormal.x * spacing, y: source.y + startNormal.y * spacing };
  const end = { x: target.x + endNormal.x * spacing, y: target.y + endNormal.y * spacing };
  const boxList = Object.values(boxes), clearance = spacing;
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const box of boxList) {
    xs.add(box.x - clearance); xs.add(box.x + box.width + clearance);
    ys.add(box.y - clearance); ys.add(box.y + box.height + clearance);
  }
  xs.add(Math.min(...boxList.map(box => box.x)) - clearance - spacing);
  xs.add(Math.max(...boxList.map(box => box.x + box.width)) + clearance + spacing);
  ys.add(Math.min(...boxList.map(box => box.y)) - clearance - spacing);
  ys.add(Math.max(...boxList.map(box => box.y + box.height)) + clearance + spacing);
  const xValues = [...xs].sort((a, b) => a - b), yValues = [...ys].sort((a, b) => a - b);
  const isClearPoint = (point: PortPoint) => boxList.every(box => {
    const left = box.x - clearance, right = box.x + box.width + clearance;
    const top = box.y - clearance, bottom = box.y + box.height + clearance;
    return !(point.x > left + 0.01 && point.x < right - 0.01 && point.y > top + 0.01 && point.y < bottom - 0.01);
  });
  const startX = xValues.findIndex(x => Math.abs(x - start.x) < 0.01), startY = yValues.findIndex(y => Math.abs(y - start.y) < 0.01);
  const endX = xValues.findIndex(x => Math.abs(x - end.x) < 0.01), endY = yValues.findIndex(y => Math.abs(y - end.y) < 0.01);
  if (startX < 0 || startY < 0 || endX < 0 || endY < 0 || !isClearPoint(start) || !isClearPoint(end)) return null;
  const stateKey = (x: number, y: number, direction: number) => `${x}:${y}:${direction}`;
  // Cardinal headings let the search reject a 180° reversal explicitly.
  const startKey = stateKey(startX, startY, 4), distances = new Map([[startKey, { bends: 0 }]]), previous = new Map<string, string>();
  const visited = new Set<string>();
  const queue: Array<{ key: string; bends: number }> = [];
  const push = (item: { key: string; bends: number }) => {
    queue.push(item);
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent].bends <= item.bends) break;
      queue[index] = queue[parent]; index = parent;
    }
    queue[index] = item;
  };
  const pop = () => {
    const first = queue[0], last = queue.pop()!;
    if (queue.length) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1, right = left + 1;
        if (left >= queue.length) break;
        const child = right < queue.length && queue[right].bends < queue[left].bends ? right : left;
        if (queue[child].bends >= last.bends) break;
        queue[index] = queue[child]; index = child;
      }
      queue[index] = last;
    }
    return first;
  };
  push({ key: startKey, bends: 0 });
  let finish = "";
  while (queue.length) {
    const entry = pop(), current = entry.key, currentCost = distances.get(current);
    if (visited.has(current) || !currentCost || entry.bends !== currentCost.bends) continue;
    const [x, y, direction] = current.split(":").map(Number);
    if (x === endX && y === endY) { finish = current; break; }
    visited.add(current);
    const currentPoint = { x: xValues[x], y: yValues[y] };
    const neighbors = [
      { x: x + 1, y, direction: 0 }, { x: x - 1, y, direction: 1 },
      { x, y: y + 1, direction: 2 }, { x, y: y - 1, direction: 3 },
    ];
    for (const next of neighbors) {
      if ((direction === 0 && next.direction === 1) || (direction === 1 && next.direction === 0)
        || (direction === 2 && next.direction === 3) || (direction === 3 && next.direction === 2)) continue;
      if (next.x < 0 || next.x >= xValues.length || next.y < 0 || next.y >= yValues.length) continue;
      const nextPoint = { x: xValues[next.x], y: yValues[next.y] };
      if (!isClearPoint(nextPoint) || boxList.some(box => rectBlocked(currentPoint, nextPoint, box, clearance))) continue;
      const nextKey = stateKey(next.x, next.y, next.direction);
      const sameAxis = direction === 4 || (direction < 2) === (next.direction < 2);
      const nextCost = { bends: currentCost!.bends + (sameAxis ? 0 : 1) };
      const priorCost = distances.get(nextKey);
      if (!priorCost || nextCost.bends < priorCost.bends) {
        distances.set(nextKey, nextCost); previous.set(nextKey, current); push({ key: nextKey, bends: nextCost.bends });
      }
    }
  }
  if (!finish) return null;
  const path: PortPoint[] = [];
  for (let key = finish; key; key = previous.get(key) ?? "") {
    const [x, y] = key.split(":").map(Number);
    path.push({ x: xValues[x], y: yValues[y] });
    if (key === startKey) break;
  }
  path.reverse();
  const result = [source, ...path, target];
  return hasImmediateBacktrack(result) ? null : result;
}

const FANOUT_SEARCH_LIMIT = 128;
const FANOUT_POINT_LIMIT = 24;
const FANOUT_PATH_LIMIT = 4;

function uniquePoints(points: PortPoint[]): PortPoint[] {
  const seen = new Set<string>();
  return points.filter(point => {
    const key = `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Finite obstacle/port boundary coordinates; never derived from edge length ratios. */
function fanoutJunctionCandidates(source: PortPoint, targets: PortPoint[], boxes: Record<string, FreePortBounds>, spacing: number): PortPoint[] {
  const xs = new Set<number>([source.x, ...targets.map(point => point.x)]);
  const ys = new Set<number>([source.y, ...targets.map(point => point.y)]);
  for (const box of Object.values(boxes)) {
    xs.add(box.x - spacing); xs.add(box.x + box.width + spacing);
    ys.add(box.y - spacing); ys.add(box.y + box.height + spacing);
  }
  const xValues = [...xs].sort((a, b) => a - b), yValues = [...ys].sort((a, b) => a - b);
  const centerX = targets.reduce((sum, point) => sum + point.x, 0) / targets.length;
  const centerY = targets.reduce((sum, point) => sum + point.y, 0) / targets.length;
  const bendLowerBound = (from: PortPoint, to: PortPoint) => Math.abs(from.x - to.x) < 0.01 || Math.abs(from.y - to.y) < 0.01 ? 0 : 1;
  return uniquePoints(xValues.flatMap(x => yValues.map(y => ({ x, y }))))
    .filter(point => targets.some(target => Math.hypot(point.x - target.x, point.y - target.y) > 0.01))
    // Keep low-turn candidates before applying the bounded search limit. The
    // target-centroid distance is only a tie-breaker; it must not discard a
    // farther junction that yields straighter trunk/branch paths.
    .sort((a, b) => (bendLowerBound(source, a) + targets.reduce((sum, target) => sum + bendLowerBound(a, target), 0))
        - (bendLowerBound(source, b) + targets.reduce((sum, target) => sum + bendLowerBound(b, target), 0))
      || Math.abs(a.x - centerX) + Math.abs(a.y - centerY) - (Math.abs(b.x - centerX) + Math.abs(b.y - centerY))
      || a.x - b.x || a.y - b.y)
    .slice(0, FANOUT_POINT_LIMIT);
}

export function countFreePortTreeBends(sections: PortRouteSection[], junctions: PortPoint[]): number {
  const key = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
  const junctionKeys = new Set(junctions.map(key));
  const vertices = new Map<string, { point: PortPoint; neighbors: Map<string, "h" | "v"> }>();
  for (const section of sections) for (let i = 1; i < section.points.length; i += 1) {
    const a = section.points[i - 1], b = section.points[i], ak = key(a), bk = key(b);
    if (ak === bk) continue;
    const orientation = Math.abs(a.y - b.y) < 0.01 ? "h" : "v";
    for (const [point, own, other] of [[a, ak, bk], [b, bk, ak]] as const) {
      let vertex = vertices.get(own);
      if (!vertex) { vertex = { point, neighbors: new Map() }; vertices.set(own, vertex); }
      vertex.neighbors.set(other, orientation);
    }
  }
  let bends = 0;
  for (const [vertexKey, vertex] of vertices) {
    if (junctionKeys.has(vertexKey) || vertex.neighbors.size !== 2) continue;
    const orientations = [...vertex.neighbors.values()];
    if (orientations[0] !== orientations[1]) bends += 1;
  }
  return bends;
}

/** Count bends on each complete source-to-target path, including at splits. */
function countFreePortTreeBendsWithBranchTurns(sections: PortRouteSection[], junctions: PortPoint[]): number {
  const key = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
  const orientation = (from: PortPoint, to: PortPoint) => Math.abs(from.y - to.y) < 0.01 ? "h" : "v";
  const junctionKeys = new Set(junctions.map(key));
  const incomingTrunks = new Map<string, PortRouteSection>();
  for (const section of sections) {
    if (section.role === "trunk" && section.points.length > 1) incomingTrunks.set(key(section.points.at(-1)!), section);
  }
  const prefixCache = new Map<string, PortRouteSection[]>();
  const prefixToJunction = (junction: PortPoint, visiting = new Set<string>()): PortRouteSection[] => {
    const junctionKey = key(junction), cached = prefixCache.get(junctionKey);
    if (cached) return cached;
    if (visiting.has(junctionKey)) return [];
    const incoming = incomingTrunks.get(junctionKey);
    if (!incoming) return [];
    const nextVisiting = new Set(visiting).add(junctionKey);
    const start = incoming.points[0];
    const prefix = junctionKeys.has(key(start)) ? prefixToJunction(start, nextVisiting) : [];
    const result = [...prefix, incoming];
    prefixCache.set(junctionKey, result);
    return result;
  };
  const countPathTurns = (points: PortPoint[]) => {
    const compact = points.filter((point, index) => index === 0 || key(point) !== key(points[index - 1]));
    let turns = 0;
    for (let index = 1; index < compact.length - 1; index += 1) {
      if (orientation(compact[index - 1], compact[index]) !== orientation(compact[index], compact[index + 1])) turns += 1;
    }
    return turns;
  };
  const branches = sections.filter(section => section.role === "branch" && section.targetPortId && section.points.length > 1);
  if (!branches.length) return countFreePortTreeBends(sections, junctions);
  return branches.reduce((sum, branch) => {
    const prefix = junctionKeys.has(key(branch.points[0])) ? prefixToJunction(branch.points[0]) : [];
    const path = [...prefix, branch].flatMap((section, index) => index === 0 ? section.points : section.points.slice(1));
    return sum + countPathTurns(path);
  }, 0);
}

export function isBetterFreePortFanoutScore(
  candidate: { crossings: number; bends: number; topology: number; spacingPreference: number },
  current: { crossings: number; bends: number; topology: number; spacingPreference: number },
): boolean {
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (candidate.topology !== current.topology) return candidate.topology < current.topology;
  return candidate.spacingPreference < current.spacingPreference - 0.01;
}

export function freePortFanoutSingletonPartitions(targetCount: number): Array<{ singleton: number; pair: number[] }> {
  if (targetCount !== 3) return [];
  return [0, 1, 2].map(singleton => ({ singleton, pair: [0, 1, 2].filter(targetIndex => targetIndex !== singleton) }));
}

function uniqueRoutePaths(paths: PortPoint[][]): PortPoint[][] {
  const seen = new Set<string>();
  return paths.filter(points => {
    const key = points.map(point => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`).join(";");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function routeGraph(graph: FreePortRoutedGraph, index: IndexedGraph, geometry: ReturnType<typeof geometryFor>, refineGlobalCrossings = false): PortRoute[] {
  const groupBounds = containerGroupBounds(graph, geometry.bounds, index.spacing);
  let routes: PortRoute[] = [];
  const edges = [...graph.edges].sort((a, b) => {
    const degree = (portId: string) => graph.edges.filter(edge => edge.sourcePortId === portId || freePortEdgeTargets(edge).includes(portId)).length;
    return degree(b.sourcePortId) - degree(a.sourcePortId) || a.id.localeCompare(b.id);
  });
  for (const edge of edges) {
    const targets = freePortEdgeTargets(edge), sourceNode = index.nodeByPort.get(edge.sourcePortId)!;
    const source = geometry.ports[edge.sourcePortId];
    const sourceSide = geometry.sides[sourceNode.groups.find(group => group.portIds.includes(edge.sourcePortId))!.id];
    const targetNodes = targets.map(portId => index.nodeByPort.get(portId)!);
    const sharedContainerGroupId = sourceNode.containerGroupId && targetNodes.every(node => node.containerGroupId === sourceNode.containerGroupId)
      ? sourceNode.containerGroupId
      : undefined;
    const targetPoints = targets.map(portId => geometry.ports[portId]);
    const targetSides = targets.map((portId, targetIndex) => geometry.sides[targetNodes[targetIndex].groups.find(group => group.portIds.includes(portId))!.id]);
    if (targets.length === 1) {
      const target = targetPoints[0], targetNode = targetNodes[0], targetSide = targetSides[0];
      const candidates = routeCandidates(source, target, Object.values(geometry.bounds), sourceSide, targetSide, index.spacing, routes);
      const visibilityRoute = obstacleFreeRoute(source, target, geometry.bounds, sourceSide, targetSide, index.spacing);
      if (visibilityRoute) candidates.push(visibilityRoute);
      let best: PortPoint[] | undefined;
      let bestScore: { crossings: number; bends: number; spacingPreference: number } | undefined;
      for (const points of candidates) {
        if (!routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds)) continue;
        if (routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
        let bends = 0;
        for (let i = 1; i < points.length - 1; i += 1) if (Math.abs(points[i - 1].x - points[i].x) > 0.01 && Math.abs(points[i].x - points[i + 1].x) > 0.01) bends += 1;
        const route = { id: edge.id, points };
        const routed = [...routes, route];
        const candidateScore = { crossings: countOrthogonalRouteCrossings(routed), bends, spacingPreference: freePortRouteSpacingPreference(route, routes, index.spacing) };
        if (!bestScore || isBetterRouteScore(candidateScore, bestScore)) { best = points; bestScore = candidateScore; }
      }
      if (!best || !bestScore) throw new Error(`No obstacle-free orthogonal route could be found for edge "${edge.id}".`);
      routes.push({ id: edge.id, points: best });
      continue;
    }

    // Jointly compare one-level and every singleton two-level topology for
    // three targets. Junction coordinates come from a bounded boundary grid.
    const junctionCandidates = fanoutJunctionCandidates(source, targetPoints, geometry.bounds, index.spacing);
    let bestFanout: PortRoute | undefined;
    let bestFanoutScore: { crossings: number; bends: number; topology: number; spacingPreference: number } | undefined;
    let evaluated = 0;
    const topologyCounts = [0, 0, 0, 0];
    const candidateCounts = new Map<string, number>();
    const pathCache = new Map<string, PortPoint[][]>();
    const legalPaths = (from: PortPoint, to: PortPoint, startSide: FreePortSide, endSide: FreePortSide, sourceId: string, targetId: string) => {
      const cacheKey = [from.x, from.y, to.x, to.y, startSide, endSide, sourceId, targetId].join("|");
      const cached = pathCache.get(cacheKey);
      if (cached) return cached;
      const candidates = routeCandidates(from, to, Object.values(geometry.bounds), startSide, endSide, index.spacing, routes);
      const visibilityRoute = obstacleFreeRoute(from, to, geometry.bounds, startSide, endSide, index.spacing);
      if (visibilityRoute) candidates.push(visibilityRoute);
      const legal = uniqueRoutePaths(candidates.filter(points => !hasImmediateBacktrack(points)
        && routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds)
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
      const crossings = countOrthogonalRouteCrossings([...routes, route]);
      const bends = countFreePortTreeBendsWithBranchTurns(sections, junctions);
      const spacingPreference = freePortRouteSpacingPreference(route, routes, index.spacing);
      const score = { crossings, bends, topology, spacingPreference };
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
    if (!bestFanout) throw new Error(`No obstacle-free fanout junction could be found for edge "${edge.id}".`);
    routes.push(bestFanout);
  }

  if (refineGlobalCrossings) {
    // The first pass is intentionally fast and greedy. Once every edge exists,
    // rip up routes participating in crossings and compare replacements against
    // the complete route set. This lets a longer outer detour pay for itself by
    // removing crossings created by edges that were routed later.
    for (let pass = 0; pass < 4; pass += 1) {
      const beforePass = scoreRouteSet(routes, index.spacing);
      if (beforePass.crossings === 0) break;
      let changed = false;
      const affectedIds = routes.filter(route => countOrthogonalRouteCrossings(routes.filter(other => other.id !== route.id)) < beforePass.crossings).map(route => route.id);
      for (const edge of edges) {
        if (!affectedIds.includes(edge.id)) continue;
        const targets = freePortEdgeTargets(edge);
        if (targets.length !== 1) continue;
        const targetPortId = targets[0], sourceNode = index.nodeByPort.get(edge.sourcePortId)!, targetNode = index.nodeByPort.get(targetPortId)!;
        const sharedContainerGroupId = sourceNode.containerGroupId && sourceNode.containerGroupId === targetNode.containerGroupId
          ? sourceNode.containerGroupId
          : undefined;
        const source = geometry.ports[edge.sourcePortId], target = geometry.ports[targetPortId];
        const sourceSide = geometry.sides[sourceNode.groups.find(group => group.portIds.includes(edge.sourcePortId))!.id];
        const targetSide = geometry.sides[targetNode.groups.find(group => group.portIds.includes(targetPortId))!.id];
        const otherRoutes = routes.filter(route => route.id !== edge.id);
        const candidates = routeCandidates(source, target, Object.values(geometry.bounds), sourceSide, targetSide, index.spacing, otherRoutes);
        const visibilityRoute = obstacleFreeRoute(source, target, geometry.bounds, sourceSide, targetSide, index.spacing);
        if (visibilityRoute) candidates.push(visibilityRoute);
        let bestRoutes = routes, bestScore = scoreRouteSet(routes, index.spacing);
        const seen = new Set<string>();
        for (const points of candidates) {
          const key = points.map(point => `${point.x},${point.y}`).join(";");
          if (seen.has(key)) continue;
          seen.add(key);
          if (!routeStaysInsideContainerGroup(points, sharedContainerGroupId, groupBounds)) continue;
          if (routeCrossesNode(points, geometry.bounds, sourceNode.id, targetNode.id, index.spacing)) continue;
          const candidateRoutes = [...otherRoutes, { id: edge.id, points }];
          const candidateScore = scoreRouteSet(candidateRoutes, index.spacing);
          if (isBetterRouteScore(candidateScore, bestScore)) { bestRoutes = candidateRoutes; bestScore = candidateScore; }
        }
        if (bestRoutes !== routes) { routes = bestRoutes; changed = true; }
      }
      if (!changed || scoreRouteSet(routes, index.spacing).crossings >= beforePass.crossings) break;
    }
  }
  return graph.edges.map(edge => routes.find(route => route.id === edge.id)!);
}

function isBetterRouteScore(candidate: { crossings: number; bends: number; spacingPreference: number }, current: { crossings: number; bends: number; spacingPreference: number }): boolean {
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  return candidate.spacingPreference < current.spacingPreference - 0.01;
}

function scoreRouteSet(routes: PortRoute[], spacing: number) {
  return {
    crossings: countOrthogonalRouteCrossings(routes),
    spacingPreference: routeClearancePenalty(routes, spacing),
    bends: routes.reduce((sum, route) => sum + sectionsOf(route).reduce((part, section) => part + Math.max(0, section.points.length - 2), 0), 0),
  };
}

function routeSegmentClearancePenalty(a1: PortPoint, a2: PortPoint, b1: PortPoint, b2: PortPoint, minimumSpacing: number): number {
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

function sectionsOf(route: PortRoute): PortRouteSection[] { return route.sections ?? [{ id: route.id, role: "trunk", points: route.points }]; }

function routeClearanceBetween(a: PortRoute, b: PortRoute, minimumSpacing: number): number {
  let penalty = 0;
  for (const aSection of sectionsOf(a)) for (const bSection of sectionsOf(b)) for (let ai = 1; ai < aSection.points.length; ai += 1) for (let bi = 1; bi < bSection.points.length; bi += 1) {
    penalty += routeSegmentClearancePenalty(aSection.points[ai - 1], aSection.points[ai], bSection.points[bi - 1], bSection.points[bi], minimumSpacing);
  }
  return penalty;
}

function routeClearancePenalty(routes: PortRoute[], minimumSpacing: number): number {
  let penalty = 0;
  for (let first = 0; first < routes.length; first += 1) for (let second = first + 1; second < routes.length; second += 1) {
    penalty += routeClearanceBetween(routes[first], routes[second], minimumSpacing);
  }
  return penalty;
}

export function freePortRouteSpacingPreference(route: PortRoute, existingRoutes: PortRoute[], minimumSpacing: number): number {
  return existingRoutes.reduce((sum, existing) => sum + routeClearanceBetween(route, existing, minimumSpacing), 0);
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const results: T[][] = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const suffix of permutations(rest)) results.push([items[index], ...suffix]);
  }
  return results;
}

function portReorderCandidates<T>(order: T[]): T[][] {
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

function layoutScore(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide> = {}, refineGlobalCrossings = false) {
  const geometry = geometryFor(graph, index, positions, portOrders, sideChoices);
  const containerGroups = containerGroupBounds(graph, geometry.bounds, index.spacing);
  if (!externalNodesAvoidGroups(graph, geometry.bounds, containerGroups, index.spacing)) return {
    geometry, containerGroupBounds: containerGroups, routes: [], crossings: Number.POSITIVE_INFINITY,
    directionPreferencePenalty: Number.POSITIVE_INFINITY,
    sideConflictPenalty: Number.POSITIVE_INFINITY, spacingPreference: Number.POSITIVE_INFINITY, nodeOverlaps: Number.POSITIVE_INFINITY,
    compactGapPenalty: Number.POSITIVE_INFINITY,
    bends: Number.POSITIVE_INFINITY, totalLength: Number.POSITIVE_INFINITY,
  };
  const dynamicNodeOverlap = graph.nodes.some((node, nodeIndex) => graph.nodes.slice(nodeIndex + 1).some(other => {
    const a = geometry.bounds[node.id], b = geometry.bounds[other.id];
    const halfSpacing = index.spacing / 2;
    return a.x < b.x + b.width + halfSpacing && a.x + a.width + halfSpacing > b.x
      && a.y < b.y + b.height + halfSpacing && a.y + a.height + halfSpacing > b.y;
  }));
  if (dynamicNodeOverlap) return {
    geometry, containerGroupBounds: containerGroups, routes: [], crossings: Number.POSITIVE_INFINITY,
    directionPreferencePenalty: Number.POSITIVE_INFINITY,
    sideConflictPenalty: Number.POSITIVE_INFINITY, spacingPreference: Number.POSITIVE_INFINITY, nodeOverlaps: Number.POSITIVE_INFINITY,
    compactGapPenalty: Number.POSITIVE_INFINITY,
    bends: Number.POSITIVE_INFINITY, totalLength: Number.POSITIVE_INFINITY,
  };
  let routes: PortRoute[];
  try {
    routes = routeGraph(graph, index, geometry, refineGlobalCrossings);
  } catch {
    // A candidate move can leave no legal route even when the current layout is valid.
    // Treat that candidate as infeasible so the search can keep evaluating alternatives.
    return {
      geometry,
      containerGroupBounds: containerGroups,
      routes: [],
      crossings: Number.POSITIVE_INFINITY,
      directionPreferencePenalty: Number.POSITIVE_INFINITY,
      sideConflictPenalty: Number.POSITIVE_INFINITY,
      spacingPreference: Number.POSITIVE_INFINITY,
      nodeOverlaps: Number.POSITIVE_INFINITY,
      compactGapPenalty: Number.POSITIVE_INFINITY,
      bends: Number.POSITIVE_INFINITY,
      totalLength: Number.POSITIVE_INFINITY,
    };
  }
  const crossings = countOrthogonalRouteCrossings(routes);
  const directionPreferencePenalty = graph.edges.reduce((sum, edge) => {
    const source = index.nodeByPort.get(edge.sourcePortId)!;
    return sum + freePortEdgeTargets(edge).reduce((targetSum, portId) => {
      const target = index.nodeByPort.get(portId)!;
      return target.id === source.id || positions[source.id].x + index.spacing < positions[target.id].x ? targetSum : targetSum + 1;
    }, 0);
  }, 0);
  const spacingPreference = routeClearancePenalty(routes, index.spacing);
  let sideConflictPenalty = 0;
  for (const node of graph.nodes) {
    const inputs = node.groups.filter(group => group.direction === "input");
    const outputs = node.groups.filter(group => group.direction === "output");
    for (const input of inputs) for (const output of outputs) if (geometry.sides[input.id] === geometry.sides[output.id]) sideConflictPenalty += 1;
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
    : Math.max(0, route.points.length - 2)), 0);
  return { geometry, containerGroupBounds: containerGroups, routes, crossings, directionPreferencePenalty, sideConflictPenalty, spacingPreference, nodeOverlaps, compactGapPenalty, bends, totalLength };
}

function footprintSize(score: ReturnType<typeof layoutScore>): { width: number; height: number; area: number; perimeter: number } {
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

function containerGroupArea(score: ReturnType<typeof layoutScore>): number {
  return Object.values(score.containerGroupBounds).reduce((area, bounds) => area + bounds.width * bounds.height, 0);
}

function totalRouteBends(score: ReturnType<typeof layoutScore>): number {
  return score.routes.reduce((sum, route) => sum + (route.sections
    ? countFreePortTreeBendsWithBranchTurns(route.sections, route.junctions ?? [])
    : Math.max(0, route.points.length - 2)), 0);
}

function isMoreCompactLayout(candidate: ReturnType<typeof layoutScore>, current: ReturnType<typeof layoutScore>): boolean {
  const candidateFootprint = footprintSize(candidate), currentFootprint = footprintSize(current);
  if (candidate.directionPreferencePenalty > current.directionPreferencePenalty) return false;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (candidate.sideConflictPenalty !== current.sideConflictPenalty) return candidate.sideConflictPenalty < current.sideConflictPenalty;
  if (Math.abs(candidate.spacingPreference - current.spacingPreference) > 0.01) return candidate.spacingPreference < current.spacingPreference;
  const candidateGroupArea = containerGroupArea(candidate), currentGroupArea = containerGroupArea(current);
  if (Math.abs(candidateGroupArea - currentGroupArea) > 0.01) return candidateGroupArea < currentGroupArea;
  if (Math.abs(candidateFootprint.area - currentFootprint.area) > 0.01) return candidateFootprint.area < currentFootprint.area;
  if (Math.abs(candidateFootprint.perimeter - currentFootprint.perimeter) > 0.01) return candidateFootprint.perimeter < currentFootprint.perimeter;
  return candidate.compactGapPenalty < current.compactGapPenalty - 0.01;
}

function nodeBoundsFitCanvas(score: ReturnType<typeof layoutScore>, width: number, height: number, inset: number): boolean {
  return Object.values(score.geometry.bounds).every(bounds => bounds.x >= inset && bounds.y >= inset
    && bounds.x + bounds.width <= width - inset && bounds.y + bounds.height <= height - inset);
}

/** Crossing count is the primary objective; aesthetic costs only break ties. */
function isBetterLayoutScore(candidate: ReturnType<typeof layoutScore>, current: ReturnType<typeof layoutScore>): boolean {
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.directionPreferencePenalty !== current.directionPreferencePenalty) return candidate.directionPreferencePenalty < current.directionPreferencePenalty;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (candidate.sideConflictPenalty !== current.sideConflictPenalty) return candidate.sideConflictPenalty < current.sideConflictPenalty;
  if (Math.abs(candidate.spacingPreference - current.spacingPreference) > 0.01) return candidate.spacingPreference < current.spacingPreference;
  return candidate.compactGapPenalty < current.compactGapPenalty - 0.01;
}

function countImprovingPortReorders(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide>): number {
  // The returned optimized layout is scored with the full-route rip-up/reroute
  // pass. Use that same objective here; comparing it with greedy route scores
  // can report improvements that do not exist in the emitted layout.
  const current = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  let improvements = 0;
  for (const group of graph.nodes.flatMap(node => node.groups).filter(item => item.order === "variable" && item.portIds.length > 1)) {
    const order = portOrders[group.id] ?? group.portIds;
    for (const candidateOrder of portReorderCandidates(order)) {
      if (candidateOrder.every((portId, portIndex) => portId === order[portIndex])) continue;
      if (isBetterLayoutScore(layoutScore(graph, index, positions, { ...portOrders, [group.id]: candidateOrder }, sideChoices, true), current)) improvements += 1;
    }
  }
  return improvements;
}

function sideCandidates(group: FreePortGroup): FreePortSide[] {
  return group.direction === "output" ? ["west", "east"] : DIRECTIONS;
}

function positionsAreValid(graph: FreePortRoutedGraph, positions: Record<string, PortPoint>, width: number, height: number, spacing: number): boolean {
  if (graph.nodes.some(node => positions[node.id].x < node.width / 2 + spacing || positions[node.id].x > width - node.width / 2 - spacing
    || positions[node.id].y < layoutNodeHeight(node, spacing) / 2 + spacing || positions[node.id].y > height - layoutNodeHeight(node, spacing) / 2 - spacing)) return false;
  return !graph.nodes.some((node, index) => graph.nodes.slice(index + 1).some(other =>
    Math.abs(positions[node.id].x - positions[other.id].x) < (node.width + other.width) / 2 + spacing
    && Math.abs(positions[node.id].y - positions[other.id].y) < (layoutNodeHeight(node, spacing) + layoutNodeHeight(other, spacing)) / 2 + spacing));
}

function countImprovingNodeSwaps(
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
    if (!positionsAreValid(graph, candidate, width, height, index.spacing)) continue;
    if (isBetterLayoutScore(layoutScore(graph, index, candidate, portOrders, sideChoices, true), current)) improvements += 1;
  }
  return improvements;
}

/** Free 2D placement search with route-scored node moves, node swaps, and variable Port-order sweeps. */
export function layoutFreePortGraph(graph: FreePortRoutedGraph, options: { width: number; height: number; spacing?: number }): FreePortLayoutResult {
  const index = indexGraph(graph, options.spacing ?? DEFAULT_FREE_PORT_SPACING);
  const spacing = index.spacing;
  const initialPositions = seedPositions(graph, options.width, options.height, spacing);
  const initialPortOrders = Object.fromEntries(graph.nodes.flatMap(node => node.groups.map(group => [group.id, [...group.portIds]])));
  resolveDynamicOverlaps(graph, index, initialPositions, initialPortOrders, options.width, options.height);
  const initialScore = layoutScore(graph, index, initialPositions, initialPortOrders);
  let positions = structuredClone(initialPositions);
  let portOrders = structuredClone(initialPortOrders);
  let sideChoices = { ...initialScore.geometry.sides };
  let current = layoutScore(graph, index, positions, portOrders, sideChoices);
  const directions = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  for (const step of [54, 27, 13]) {
    let improved = true, round = 0;
    while (improved && round < 2) {
      improved = false; round += 1;
      for (const node of graph.nodes) {
        let bestPositions = positions, bestScore = current;
        for (const [dx, dy] of directions) {
          const candidate = structuredClone(positions), point = candidate[node.id];
          point.x = Math.min(options.width - node.width / 2 - spacing, Math.max(node.width / 2 + spacing, point.x + dx * step));
          const effectiveHeight = layoutNodeHeight(node, spacing);
          point.y = Math.min(options.height - effectiveHeight / 2 - spacing, Math.max(effectiveHeight / 2 + spacing, point.y + dy * step));
          if (graph.nodes.some(other => other.id !== node.id && Math.abs(candidate[other.id].x - point.x) < (node.width + other.width) / 2 + spacing && Math.abs(candidate[other.id].y - point.y) < (effectiveHeight + layoutNodeHeight(other, spacing)) / 2 + spacing)) continue;
          const score = layoutScore(graph, index, candidate, portOrders, sideChoices);
          if (isBetterLayoutScore(score, bestScore)) { bestPositions = candidate; bestScore = score; }
        }
        if (bestPositions !== positions) { positions = bestPositions; current = bestScore; improved = true; }
      }
    }
    const portOrderSweep = () => {
      const variableGroups = graph.nodes.flatMap(node => node.groups).filter(group => group.order === "variable" && group.portIds.length > 1);
      let changed = false, passChanged = true, pass = 0;
      while (passChanged && pass < variableGroups.length) {
        passChanged = false; pass += 1;
        for (const group of variableGroups) {
          const order = portOrders[group.id] ?? [...group.portIds];
          let bestOrder = order, bestScore = current;
          const candidates = portReorderCandidates(order);
          for (const candidateOrder of candidates) {
            if (candidateOrder.every((portId, index) => portId === order[index])) continue;
            const candidateOrders = { ...portOrders, [group.id]: candidateOrder };
            const score = layoutScore(graph, index, positions, candidateOrders, sideChoices);
            if (isBetterLayoutScore(score, bestScore)) { bestOrder = candidateOrder; bestScore = score; }
          }
          if (bestOrder !== order) {
            portOrders[group.id] = [...bestOrder]; current = bestScore; passChanged = true; changed = true;
          }
        }
      }
      return changed;
    };

    const sideSweep = () => {
      let changed = false;
      const outputGroups = graph.nodes.flatMap(node => node.groups).filter(group => group.direction === "output");
      // Alternate a full horizontal output assignment with per-node input
      // assignments. Inputs can change the best output side and vice versa.
      for (let pass = 0; pass < 2; pass += 1) {
        let passChanged = false;
        let bestOutputChoices = sideChoices, bestOutputScore = current;
        if (outputGroups.length <= 8) {
          const assignmentCount = 1 << outputGroups.length;
          for (let mask = 0; mask < assignmentCount; mask += 1) {
            const candidateChoices = { ...sideChoices };
            outputGroups.forEach((group, bit) => { candidateChoices[group.id] = mask & (1 << bit) ? "east" : "west"; });
            if (outputGroups.every(group => candidateChoices[group.id] === sideChoices[group.id])) continue;
            const score = layoutScore(graph, index, positions, portOrders, candidateChoices);
            if (isBetterLayoutScore(score, bestOutputScore)) { bestOutputChoices = candidateChoices; bestOutputScore = score; }
          }
        } else {
          for (const group of outputGroups) {
            let bestChoices = bestOutputChoices, bestScore = bestOutputScore;
            for (const side of sideCandidates(group)) {
              if (bestChoices[group.id] === side) continue;
              const candidateChoices = { ...bestChoices, [group.id]: side };
              const score = layoutScore(graph, index, positions, portOrders, candidateChoices);
              if (isBetterLayoutScore(score, bestScore)) { bestChoices = candidateChoices; bestScore = score; }
            }
            bestOutputChoices = bestChoices; bestOutputScore = bestScore;
          }
        }
        if (bestOutputChoices !== sideChoices) {
          sideChoices = bestOutputChoices; current = bestOutputScore; changed = true; passChanged = true;
        }

        for (const node of graph.nodes) {
          const groups = node.groups.filter(group => group.direction !== "output");
          if (!groups.length) continue;
          const assignments: Array<Record<string, FreePortSide>> = [];
          const enumerate = (groupIndex: number, candidate: Record<string, FreePortSide>) => {
            if (groupIndex === groups.length) { assignments.push(candidate); return; }
            const group = groups[groupIndex];
            for (const side of sideCandidates(group)) enumerate(groupIndex + 1, { ...candidate, [group.id]: side });
          };
          enumerate(0, {});
          let bestChoices = sideChoices, bestScore = current;
          for (const assignment of assignments) {
            const candidateChoices = { ...sideChoices, ...assignment };
            if (groups.every(group => candidateChoices[group.id] === sideChoices[group.id])) continue;
            const score = layoutScore(graph, index, positions, portOrders, candidateChoices);
            if (isBetterLayoutScore(score, bestScore)) { bestChoices = candidateChoices; bestScore = score; }
          }
          if (bestChoices !== sideChoices) {
            sideChoices = bestChoices; current = bestScore; changed = true; passChanged = true;
          }
        }
        if (!passChanged) break;
      }
      return changed;
    };
    portOrderSweep();
    // Alternate complete node-swap, arbitrary Port-reorder, and Port-side
    // neighborhoods until none can lower the crossing-first objective.
    while (true) {
      let swapped = false;
      for (let left = 0; left < graph.nodes.length; left += 1) for (let right = left + 1; right < graph.nodes.length; right += 1) {
        const first = graph.nodes[left], second = graph.nodes[right];
        const candidate = structuredClone(positions);
        [candidate[first.id], candidate[second.id]] = [candidate[second.id], candidate[first.id]];
        if (!positionsAreValid(graph, candidate, options.width, options.height, spacing)) continue;
        const score = layoutScore(graph, index, candidate, portOrders, sideChoices);
        if (isBetterLayoutScore(score, current)) { positions = candidate; current = score; swapped = true; }
      }
      const reordered = portOrderSweep();
      const sidesChanged = step === 13 ? sideSweep() : false;
      if (!swapped && !reordered && !sidesChanged) break;
    }
  }
  if (!Number.isFinite(current.crossings)) throw new Error("No obstacle-free orthogonal routes could be found within the bounded component-layout search.");
  // Re-score the settled geometry with full-route rip-up/reroute. Then compare
  // Port orders and sides against that global route set so a longer detour can
  // win when it removes crossings elsewhere in the graph.
  let optimizedScore = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    const variableGroups = graph.nodes.flatMap(node => node.groups).filter(group => group.order === "variable" && group.portIds.length > 1);
    for (const group of variableGroups) {
      const order = portOrders[group.id] ?? [...group.portIds];
      let bestOrder = order, bestScore = optimizedScore;
      for (const candidateOrder of portReorderCandidates(order)) {
        if (candidateOrder.every((portId, index) => portId === order[index])) continue;
        const score = layoutScore(graph, index, positions, { ...portOrders, [group.id]: candidateOrder }, sideChoices, true);
        if (isBetterLayoutScore(score, bestScore)) { bestOrder = candidateOrder; bestScore = score; }
      }
      if (bestOrder !== order) {
        portOrders[group.id] = [...bestOrder]; optimizedScore = bestScore; changed = true;
      }
    }

    const outputGroups = graph.nodes.flatMap(node => node.groups).filter(group => group.direction === "output");
    let bestOutputChoices = sideChoices, bestOutputScore = optimizedScore;
    if (outputGroups.length <= 8) {
      for (let mask = 0; mask < (1 << outputGroups.length); mask += 1) {
        const candidateChoices = { ...sideChoices };
        outputGroups.forEach((group, bit) => { candidateChoices[group.id] = mask & (1 << bit) ? "east" : "west"; });
        if (outputGroups.every(group => candidateChoices[group.id] === sideChoices[group.id])) continue;
        const score = layoutScore(graph, index, positions, portOrders, candidateChoices, true);
        if (isBetterLayoutScore(score, bestOutputScore)) { bestOutputChoices = candidateChoices; bestOutputScore = score; }
      }
    } else {
      for (const group of outputGroups) for (const side of sideCandidates(group)) {
        if (bestOutputChoices[group.id] === side) continue;
        const candidateChoices = { ...bestOutputChoices, [group.id]: side };
        const score = layoutScore(graph, index, positions, portOrders, candidateChoices, true);
        if (isBetterLayoutScore(score, bestOutputScore)) { bestOutputChoices = candidateChoices; bestOutputScore = score; }
      }
    }
    if (bestOutputChoices !== sideChoices) {
      sideChoices = bestOutputChoices; optimizedScore = bestOutputScore; changed = true;
    }

    for (const node of graph.nodes) {
      const groups = node.groups.filter(group => group.direction !== "output");
      if (!groups.length) continue;
      const assignments: Array<Record<string, FreePortSide>> = [];
      const enumerate = (groupIndex: number, candidate: Record<string, FreePortSide>) => {
        if (groupIndex === groups.length) { assignments.push(candidate); return; }
        const group = groups[groupIndex];
        for (const side of sideCandidates(group)) enumerate(groupIndex + 1, { ...candidate, [group.id]: side });
      };
      enumerate(0, {});
      let bestChoices = sideChoices, bestScore = optimizedScore;
      for (const assignment of assignments) {
        const candidateChoices = { ...sideChoices, ...assignment };
        if (groups.every(group => candidateChoices[group.id] === sideChoices[group.id])) continue;
        const score = layoutScore(graph, index, positions, portOrders, candidateChoices, true);
        if (isBetterLayoutScore(score, bestScore)) { bestChoices = candidateChoices; bestScore = score; }
      }
      if (bestChoices !== sideChoices) {
        sideChoices = bestChoices; optimizedScore = bestScore; changed = true;
      }
    }
    if (!changed) break;
  }
  optimizedScore = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  // Coordinate sweeps above commit a Port order or side only when that single
  // change immediately improves the score. That misses useful chains where an
  // intermediate change preserves crossings and exposes a different conflict
  // for the next decision. Recompute the crossing set after every move, then
  // follow that changing frontier for at most four decisions without pruning
  // intermediate states by score.
  if (optimizedScore.crossings > 0) {
    const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
    let bestOrders = portOrders, bestSides = sideChoices, bestScore = optimizedScore;
    let evaluated = 0;
    const maxEvaluations = 32;
    const signature = (orders: Record<string, string[]>, sides: Record<string, FreePortSide>) => JSON.stringify([
      Object.entries(orders).sort(([a], [b]) => a.localeCompare(b)),
      Object.entries(sides).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    const search = (searchPositions: Record<string, PortPoint>, candidateOrders: Record<string, string[]>, candidateSides: Record<string, FreePortSide>, score: ReturnType<typeof layoutScore>, depth: number, visited: Set<string>): boolean => {
      if (depth >= 4 || evaluated >= maxEvaluations) return false;
      const crossingGroups = new Map<string, { group: FreePortGroup; crossedPortIds: Set<string>; priority: number }>();
      const addCrossingGroup = (portId: string, priority: number) => {
        const group = index.nodeByPort.get(portId)!.groups.find(candidate => candidate.portIds.includes(portId))!;
        const existing = crossingGroups.get(group.id) ?? { group, crossedPortIds: new Set<string>(), priority };
        existing.crossedPortIds.add(portId);
        existing.priority = Math.min(existing.priority, priority);
        crossingGroups.set(group.id, existing);
      };
      for (const [pairIndex, [firstId, secondId]] of crossingRoutePairs(score.routes).entries()) {
        for (const [routeIndex, edgeId] of [firstId, secondId].entries()) {
          const edge = edgeById.get(edgeId);
          if (!edge) continue;
          const priority = pairIndex * 2 + routeIndex;
          addCrossingGroup(edge.sourcePortId, priority);
          const targetPortIds = freePortEdgeTargets(edge);
          for (const portId of targetPortIds) addCrossingGroup(portId, priority);
          // A crossing can migrate when an endpoint Port is reordered. Include
          // sibling sources feeding that same target as the next frontier: a
          // second source-side change may resolve the migrated crossing even
          // when that route was not part of the original intersection pair.
          const targetNodes = new Set(targetPortIds.map(portId => index.nodeByPort.get(portId)!.id));
          for (const sibling of graph.edges) {
            if (sibling.id === edge.id || !freePortEdgeTargets(sibling).some(portId => targetNodes.has(index.nodeByPort.get(portId)!.id))) continue;
            addCrossingGroup(sibling.sourcePortId, priority + 0.25);
          }
        }
      }
      const actions: Array<
        | { groupId: string; kind: "order"; value: string[]; priority: number }
        | { groupId: string; kind: "side"; value: FreePortSide; priority: number }
      > = [];
      for (const [groupId, { group, crossedPortIds, priority }] of crossingGroups) {
        if (group.order === "variable" && group.portIds.length > 1) {
          const currentOrder = candidateOrders[groupId] ?? group.portIds;
          const orders = portReorderCandidates(currentOrder)
            .filter(order => !order.every((portId, position) => portId === currentOrder[position]))
            .sort((a, b) => {
              const extremity = (order: string[]) => [...crossedPortIds].reduce((sum, portId) => sum + order.length - 1 - order.indexOf(portId), 0);
              return extremity(a) - extremity(b);
            });
          for (const value of orders) actions.push({ groupId, kind: "order", value, priority });
        }
        const currentSide = candidateSides[groupId] ?? score.geometry.sides[groupId];
        const sides = sideCandidates(group).filter(side => side !== currentSide)
          .sort((a, b) => Number(b === "west") - Number(a === "west"));
        for (const value of sides) actions.push({ groupId, kind: "side", value, priority: priority + 0.5 });
      }
      actions.sort((a, b) => a.priority - b.priority
        || (a.kind === b.kind ? 0 : a.kind === "order" ? -1 : 1)
        || a.groupId.localeCompare(b.groupId));
      for (const action of actions) {
        if (evaluated >= maxEvaluations) return false;
        const nextOrders = action.kind === "order" ? { ...candidateOrders, [action.groupId]: action.value } : candidateOrders;
        const nextSides = action.kind === "side" ? { ...candidateSides, [action.groupId]: action.value } : candidateSides;
        const nextSignature = signature(nextOrders, nextSides);
        if (visited.has(nextSignature)) continue;
        visited.add(nextSignature);
        const nextScore = layoutScore(graph, index, searchPositions, nextOrders, nextSides, true);
        evaluated += 1;
        if (isBetterLayoutScore(nextScore, bestScore)) {
          bestOrders = nextOrders; bestSides = nextSides; bestScore = nextScore;
        }
        if (nextScore.crossings === 0) return true;
        // The next step follows the conflicts in this new route set, not the
        // original conflict's fixed endpoint list. This exposes cascaded edges.
        if (search(searchPositions, nextOrders, nextSides, nextScore, depth + 1, visited)) return true;
      }
      return false;
    };

    const visited = new Set<string>([signature(portOrders, sideChoices)]);
    search(positions, portOrders, sideChoices, optimizedScore, 0, visited);
    if (bestOrders !== portOrders || bestSides !== sideChoices) {
      portOrders = bestOrders; sideChoices = bestSides; optimizedScore = bestScore;
    }
  }
  optimizedScore = layoutScore(graph, index, positions, portOrders, sideChoices, true);
  // Compact the selected crossing-first layout regardless of its crossing
  // count. Keep the selected crossing count as an upper bound, and preserve
  // its bend baseline, non-overlap, and canvas constraints while moving nodes.
  {
    const crossingBaseline = optimizedScore.crossings;
    const bendBaseline = totalRouteBends(optimizedScore);
    const maxCompactEvaluations = 48;
    let compactEvaluations = 0;
    const evaluateCompactCandidate = (candidate: Record<string, PortPoint>) => {
      if (compactEvaluations >= maxCompactEvaluations) return undefined;
      compactEvaluations += 1;
      return layoutScore(graph, index, candidate, portOrders, sideChoices, true);
    };
    const directions = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
    const connectedPairs = new Map<string, string[]>();
    for (const edge of graph.edges) for (const targetPortId of freePortEdgeTargets(edge)) {
      const source = index.nodeByPort.get(edge.sourcePortId)!.id;
      const target = index.nodeByPort.get(targetPortId)!.id;
      if (source === target) continue;
      const pair = [source, target].sort();
      connectedPairs.set(pair.join("\u0000"), pair);
    }
    const moveGroups = [
      ...connectedPairs.values(),
      ...graph.nodes.map(node => [node.id]),
    ];
    // Evaluate a few coarse leftward rigid translations for connected node
    // pairs. The local hill climb below only accepts its next short move, which
    // can miss a useful joint shift when an intermediate position does not
    // improve the route score even though a farther position shortens the path.
    const leftwardBundle = [...connectedPairs.values()].map(moveGroup => {
      const members = new Set(moveGroup);
      const centerX = moveGroup.reduce((sum, nodeId) => sum + positions[nodeId].x, 0) / moveGroup.length;
      let leftPull = 0, rightPull = 0;
      for (const edge of graph.edges) for (const targetPortId of freePortEdgeTargets(edge)) {
        const source = index.nodeByPort.get(edge.sourcePortId)!.id;
        const target = index.nodeByPort.get(targetPortId)!.id;
        if (members.has(source) === members.has(target)) continue;
        const neighborX = positions[members.has(source) ? target : source].x;
        if (neighborX < centerX) leftPull += centerX - neighborX;
        else rightPull += neighborX - centerX;
      }
      return { moveGroup, pressure: leftPull - rightPull };
    }).filter(candidate => candidate.pressure > 0)
      .sort((left, right) => right.pressure - left.pressure)[0]?.moveGroup;
    for (const moveGroup of leftwardBundle ? [leftwardBundle] : []) {
      const basePositions = structuredClone(positions);
      let bestPositions = positions, bestScore = optimizedScore;
      let minimumDelta = -240;
      for (const nodeId of moveGroup) {
        const node = index.nodeById.get(nodeId)!;
        const point = basePositions[nodeId];
        minimumDelta = Math.max(minimumDelta, spacing + node.width / 2 - point.x);
      }
      for (const deltaX of [-240, -168, -96, -24]) {
        if (compactEvaluations >= maxCompactEvaluations) break;
        if (deltaX < minimumDelta) continue;
        const candidate = structuredClone(basePositions);
        for (const nodeId of moveGroup) candidate[nodeId].x += deltaX;
        if (!positionsAreValid(graph, candidate, options.width, options.height, spacing)) continue;
        let score = evaluateCompactCandidate(candidate);
        if (!score) break;
        // A horizontal move can change an input group's side and expand the
        // node frame. Recenter only nodes whose newly measured frame crosses
        // the canvas inset, then score the resulting complete layout.
        for (let pass = 0; pass < 2; pass += 1) {
          let recentered = false;
          for (const nodeId of moveGroup) {
            const bounds = score.geometry.bounds[nodeId];
            const topCorrection = spacing - bounds.y;
            const bottomCorrection = bounds.y + bounds.height - (options.height - spacing);
            if (topCorrection > 0) { candidate[nodeId].y += topCorrection; recentered = true; }
            else if (bottomCorrection > 0) { candidate[nodeId].y -= bottomCorrection; recentered = true; }
          }
          if (!recentered) break;
          const recenteredScore = evaluateCompactCandidate(candidate);
          if (!recenteredScore) { score = undefined; break; }
          score = recenteredScore;
        }
        if (!score) break;
        if (!positionsAreValid(graph, candidate, options.width, options.height, spacing)) continue;
        const withinCanvas = nodeBoundsFitCanvas(score, options.width, options.height, spacing);
        if (score.crossings > crossingBaseline || totalRouteBends(score) > bendBaseline || !withinCanvas) continue;
        if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
      }
      if (bestPositions !== positions) {
        positions = bestPositions;
        optimizedScore = bestScore;
      }
    }
    compactSearch: for (const step of [24, 12, 6, 3, 1.5]) {
      let improved = true, round = 0;
      while (improved && round < 2) {
        improved = false; round += 1;
        for (const moveGroup of moveGroups) {
          if (compactEvaluations >= maxCompactEvaluations) break compactSearch;
          let bestPositions = positions, bestScore = optimizedScore;
          for (const [dx, dy] of directions) {
            if (compactEvaluations >= maxCompactEvaluations) break;
            const candidate = structuredClone(positions);
            let canMoveGroup = true;
            for (const nodeId of moveGroup) {
              const node = index.nodeById.get(nodeId)!;
              const point = candidate[nodeId], currentBounds = optimizedScore.geometry.bounds[nodeId];
              const nextX = point.x + dx * step, nextY = point.y + dy * step;
              if (nextX < node.width / 2 + spacing || nextX > options.width - node.width / 2 - spacing
                || nextY < currentBounds.height / 2 + spacing || nextY > options.height - currentBounds.height / 2 - spacing) {
                canMoveGroup = false; break;
              }
              point.x = nextX; point.y = nextY;
            }
            if (!canMoveGroup) continue;
            if (!positionsAreValid(graph, candidate, options.width, options.height, spacing)) continue;
            const score = evaluateCompactCandidate(candidate);
            if (!score) break;
            if (score.crossings > crossingBaseline || totalRouteBends(score) > bendBaseline
              || !nodeBoundsFitCanvas(score, options.width, options.height, spacing)) continue;
            if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
          }
          if (bestPositions !== positions) {
            positions = bestPositions; optimizedScore = bestScore; improved = true;
          }
        }
      }
    }
  }
  const toLayout = (positionsToUse: Record<string, PortPoint>, score: ReturnType<typeof layoutScore>, ordersToUse: Record<string, string[]>): FreePortLayout => {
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
      portSides: Object.fromEntries(Object.entries(score.geometry.sides).flatMap(([groupId, side]) => {
        const group = graph.nodes.flatMap(node => node.groups).find(candidate => candidate.id === groupId)!;
        return group.portIds.map(portId => [portId, side]);
      })), routes: finalRoutes, crossings: score.crossings, totalLength: Math.round(score.totalLength),
    };
  };
  return { initial: toLayout(initialPositions, initialScore, initialPortOrders), optimized: toLayout(positions, optimizedScore, portOrders) };
}

export function freePortNodeOverlaps(graph: FreePortGraph, layout: FreePortLayout): number {
  let overlaps = 0;
  for (let i = 0; i < graph.nodes.length; i += 1) for (let j = i + 1; j < graph.nodes.length; j += 1) {
    const a = layout.bounds[graph.nodes[i].id], b = layout.bounds[graph.nodes[j].id];
    if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) overlaps += 1;
  }
  return overlaps;
}
