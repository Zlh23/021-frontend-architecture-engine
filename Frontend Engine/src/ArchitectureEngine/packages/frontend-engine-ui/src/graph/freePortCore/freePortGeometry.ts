import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_NODE_PORT_START, FREE_PORT_VERTICAL_PITCH, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, MIN_NODE_GAP_FOR_ROUTING } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortEdge, FreePortGroup, FreePortNode, FreePortPortEdge, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { layoutNodeHeight } from "./freePortNodeMetrics.ts";
import type { PortPoint } from "./routeGeometry.ts";




export type IndexedGraph = { nodeById: Map<string, FreePortNode>; nodeByPort: Map<string, FreePortNode>; portRole: Map<string, "source" | "target">; spacing: number };


export const DIRECTIONS: FreePortSide[] = ["north", "east", "south", "west"];

/** Stable key for the shared visual order of a Node's visible Ports. */
export const nodePortOrderKey = (nodeId: string): string => `$node:${nodeId}:ports`;

export function visibleNodePortIds(node: FreePortNode): string[] {
  return node.groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group)).flatMap(group => group.portIds);
}

/** Seed each group's internal order and one shared order when all visible Ports are reorderable. */
export function initialPortOrders(graph: FreePortRoutedGraph): Record<string, string[]> {
  return Object.fromEntries(graph.nodes.flatMap(node => [
    ...node.groups.map(group => [group.id, [...group.portIds]] as [string, string[]]),
    ...(node.groups.length > 1 && node.groups.every(group => group.order === "variable")
      ? [[nodePortOrderKey(node.id), visibleNodePortIds(node)] as [string, string[]]]
      : []),
  ]));
}



export function indexGraph(graph: FreePortRoutedGraph, spacing = DEFAULT_FREE_PORT_SPACING): IndexedGraph {
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error("Free-port layout spacing must be a positive number.");
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  const containerGroups = graph.containerGroups ?? [];
  // A training sample uses exactly one Group, while a host graph such as the
  // project overview is legitimately ungrouped. The shared engine accepts
  // either shape, but does not permit multiple competing container frames.
  if (containerGroups.length > 1) {
    throw new Error(`Free-port layout supports at most one node container Group (got ${containerGroups.length}).`);
  }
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



export function facingSide(dx: number, dy: number): FreePortSide {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "east" : "west";
  return dy >= 0 ? "south" : "north";
}



export const GROUP_HEADER_HEIGHT = 26;

/** Group frames keep exactly one spacing unit around their member Nodes. */
// Reserve one spacing unit for the Node clearance stub and another for the
// route lane between that stub and the frame.
export const GROUP_FRAME_HORIZONTAL_PADDING = (spacing: number) => spacing * 2;
export const GROUP_FRAME_VERTICAL_PADDING = (spacing: number) => spacing * 2;



export function containerGroupBounds(graph: FreePortRoutedGraph, nodeBounds: Record<string, FreePortBounds>, spacing: number): Record<string, FreePortBounds> {
  const result: Record<string, FreePortBounds> = {};
  // Apply the same one-unit frame padding on each side; reserve the title band
  // separately above the member Nodes.
  const horizontalPadding = GROUP_FRAME_HORIZONTAL_PADDING(spacing);
  const verticalPadding = GROUP_FRAME_VERTICAL_PADDING(spacing);
  for (const group of graph.containerGroups ?? []) {
    const members = graph.nodes.filter(node => node.containerGroupId === group.id).map(node => nodeBounds[node.id]);
    if (!members.length) continue;
    const left = Math.min(...members.map(bounds => bounds.x));
    const top = Math.min(...members.map(bounds => bounds.y));
    const right = Math.max(...members.map(bounds => bounds.x + bounds.width));
    const bottom = Math.max(...members.map(bounds => bounds.y + bounds.height));
    result[group.id] = {
      x: left - horizontalPadding,
      y: top - verticalPadding - GROUP_HEADER_HEIGHT,
      width: right - left + horizontalPadding * 2,
      height: bottom - top + verticalPadding * 2 + GROUP_HEADER_HEIGHT,
    };
  }
  return result;
}



export function externalNodesAvoidGroups(graph: FreePortRoutedGraph, nodeBounds: Record<string, FreePortBounds>, groupBounds: Record<string, FreePortBounds>, spacing: number): boolean {
  const groupGap = spacing;
  for (const node of graph.nodes) {
    if (node.containerGroupId) continue;
    const bounds = nodeBounds[node.id];
    for (const [groupId, group] of Object.entries(groupBounds)) {
      if (node.containerGroupId === groupId) continue;
      if (bounds.x < group.x + group.width + groupGap && bounds.x + bounds.width > group.x - groupGap
        && bounds.y < group.y + group.height + groupGap && bounds.y + bounds.height > group.y - groupGap) return false;
    }
  }
  return true;
}



export function geometryFor(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, sideChoices: Record<string, FreePortSide> = {}, portPositionOverrides: Record<string, PortPoint> = {}, gridUnitPx?: number) {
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
    const inferredSide = sideChoices[group.id] ?? (group.direction === "output"
      ? (dx >= 0 ? "east" : "west")
      : facingSide(dx, dy));
    sides[group.id] = inferredSide;
    // Side search chooses every visible Port independently. Prefer that
    // per-Port candidate over a group-level inferred/seed side.
    for (const portId of group.portIds) sides[portId] = sideChoices[portId] ?? sideChoices[group.id] ?? inferredSide;
  }
  const bounds: Record<string, FreePortBounds> = {};
  for (const node of graph.nodes) {
    const visibleGroups = node.groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group));
    const outputCount = visibleGroups.filter(group => group.direction === "output")
      .flatMap(group => group.portIds).filter(portId => sides[portId] === "east" || sides[portId] === "west").length;
    const inputSideCounts = (['east', 'west'] as const).map(side => visibleGroups
      .filter(group => group.direction === "input")
      .flatMap(group => group.portIds)
      .filter(portId => sides[portId] === side).length);
    // Output Port labels are rendered across the center of the Node regardless
    // of which side their route leaves. They therefore need globally unique
    // rows; only unlabeled input arrows can reuse rows from the opposite side.
    const verticalPortCount = Math.max(outputCount, ...inputSideCounts);
    const portPitch = gridUnitPx ?? FREE_PORT_VERTICAL_PITCH;
    const desiredHeight = Math.max(node.height, FREE_PORT_NODE_BASE_HEIGHT + Math.max(0, verticalPortCount - 1) * portPitch);
    if (gridUnitPx) {
      const width = Math.ceil(node.width / gridUnitPx) * gridUnitPx;
      const minimumCells = outputCount ? outputCount + 2 : Math.max(2, verticalPortCount + 1);
      const height = Math.max(Math.ceil(desiredHeight / gridUnitPx), minimumCells) * gridUnitPx;
      const left = Math.floor((positions[node.id].x - width / 2) / gridUnitPx) * gridUnitPx;
      const right = Math.ceil((positions[node.id].x + width / 2) / gridUnitPx) * gridUnitPx;
      const top = Math.floor((positions[node.id].y - height / 2) / gridUnitPx) * gridUnitPx;
      const bottom = Math.ceil((positions[node.id].y + height / 2) / gridUnitPx) * gridUnitPx;
      bounds[node.id] = { x: left, y: top, width: right - left, height: bottom - top };
    } else {
      bounds[node.id] = { x: positions[node.id].x - node.width / 2, y: positions[node.id].y - desiredHeight / 2, width: node.width, height: desiredHeight };
    }
  }
  const ports: Record<string, PortPoint> = {};
  for (const node of graph.nodes) {
    const sidePorts = new Map<FreePortSide, { visible: string[]; anchors: string[] }>();
    for (const side of DIRECTIONS) sidePorts.set(side, { visible: [], anchors: [] });
    const groupByPort = new Map(node.groups.flatMap(group => group.portIds.map(portId => [portId, group] as const)));
    const sharedOrder = portOrders[nodePortOrderKey(node.id)];
    const fallbackOrder = node.groups.flatMap(group => (portOrders[group.id] ?? group.portIds)
      .map(portId => ({ portId, group })));
    const orderedVisible = sharedOrder
      ? sharedOrder.map(portId => ({ portId, group: groupByPort.get(portId) })).filter((entry): entry is { portId: string; group: FreePortGroup } => Boolean(entry.group))
      : fallbackOrder;
    const verticalSlotByPort = new Map<string, number>();
    const outputPorts = orderedVisible.filter(({ group, portId }) =>
      !isFreePortNodeEdgeAnchorGroup(group) && group.direction === "output"
      && (sides[portId] === "east" || sides[portId] === "west"));
    outputPorts.forEach(({ portId }, slot) => verticalSlotByPort.set(portId, slot));
    let verticalPortCount = outputPorts.length;
    for (const side of ['east', 'west'] as const) {
      const inputPorts = orderedVisible.filter(({ portId, group }) =>
        !isFreePortNodeEdgeAnchorGroup(group) && group.direction === "input" && sides[portId] === side);
      verticalPortCount = Math.max(verticalPortCount, inputPorts.length);
      inputPorts.forEach(({ portId }, slot) => verticalSlotByPort.set(portId, slot));
    }
    const verticalPitch = gridUnitPx ?? FREE_PORT_VERTICAL_PITCH;
    const verticalSpan = Math.max(0, verticalPortCount - 1) * verticalPitch;
    const box = bounds[node.id];
    const verticalStart = gridUnitPx
      ? box.y + (outputPorts.length ? 2 * gridUnitPx + Math.floor((box.height / gridUnitPx - outputPorts.length - 2) / 2) * gridUnitPx : Math.ceil((box.height / gridUnitPx - verticalPortCount) / 2) * gridUnitPx)
      : box.y + FREE_PORT_NODE_PORT_START + (Math.max(0, box.height - FREE_PORT_NODE_BASE_HEIGHT) - verticalSpan) / 2;
    const included = new Set<string>();
    for (const { portId, group } of orderedVisible) {
      if (isFreePortNodeEdgeAnchorGroup(group)) continue;
      sidePorts.get(sides[portId])!.visible.push(portId);
      included.add(portId);
    }
    for (const group of node.groups.filter(isFreePortNodeEdgeAnchorGroup)) {
      for (const portId of group.portIds) {
        sidePorts.get(sides[portId])!.anchors.push(portId);
        included.add(portId);
      }
    }
    // Preserve every declared visible Port if a caller supplied a partial order.
    for (const { portId, group } of fallbackOrder) {
      if (included.has(portId)) continue;
      sidePorts.get(sides[portId])![isFreePortNodeEdgeAnchorGroup(group) ? "anchors" : "visible"].push(portId);
    }
    for (const [side, { visible: visiblePorts, anchors: anchorPorts }] of sidePorts) {
      if (!visiblePorts.length && !anchorPorts.length) continue;
      visiblePorts.forEach((portId, order) => {
        const t = (order + 1) / (visiblePorts.length + 1);
        const verticalY = verticalStart + (verticalSlotByPort.get(portId) ?? order) * verticalPitch;
        const horizontalCell = gridUnitPx ? Math.max(1, Math.min(Math.round(box.width / gridUnitPx) - 1, Math.round((order + 1) * box.width / gridUnitPx / (visiblePorts.length + 1)))) : 0;
        ports[portId] = side === "east" ? { x: box.x + box.width, y: verticalY }
          : side === "west" ? { x: box.x, y: verticalY }
            : side === "south" ? { x: box.x + (gridUnitPx ? horizontalCell * gridUnitPx : t * box.width), y: box.y + box.height }
              : { x: box.x + (gridUnitPx ? horizontalCell * gridUnitPx : t * box.width), y: box.y };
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
        const horizontalCell = gridUnitPx ? Math.max(1, Math.min(Math.round(box.width / gridUnitPx) - 1, Math.round((order + 1) * box.width / gridUnitPx / (anchorPorts.length + 1)))) : 0;
        const verticalCell = gridUnitPx ? Math.max(1, Math.min(Math.round(box.height / gridUnitPx) - 1, Math.round((order + 1) * box.height / gridUnitPx / (anchorPorts.length + 1)))) : 0;
        ports[portId] = side === "east" ? { x: box.x + box.width, y: box.y + (gridUnitPx ? verticalCell * gridUnitPx : t * box.height) }
          : side === "west" ? { x: box.x, y: box.y + (gridUnitPx ? verticalCell * gridUnitPx : t * box.height) }
            : side === "south" ? { x: box.x + (gridUnitPx ? horizontalCell * gridUnitPx : t * box.width), y: box.y + box.height }
              : { x: box.x + (gridUnitPx ? horizontalCell * gridUnitPx : t * box.width), y: box.y };
      });
    }
  }
  for (const [portId, point] of Object.entries(portPositionOverrides)) {
    if (ports[portId]) ports[portId] = point;
  }
  return { bounds, ports, sides };
}



export function resolveDynamicOverlaps(graph: FreePortRoutedGraph, index: IndexedGraph, positions: Record<string, PortPoint>, portOrders: Record<string, string[]>, width: number, height: number): void {
  for (let pass = 0; pass < 16; pass += 1) {
    let moved = false;
    const bounds = geometryFor(graph, index, positions, portOrders).bounds;
    const nodeGap = MIN_NODE_GAP_FOR_ROUTING(index.spacing);
    for (let left = 0; left < graph.nodes.length; left += 1) for (let right = left + 1; right < graph.nodes.length; right += 1) {
      const a = graph.nodes[left], b = graph.nodes[right], ba = bounds[a.id], bb = bounds[b.id];
      const overlapX = Math.min(ba.x + ba.width, bb.x + bb.width) - Math.max(ba.x, bb.x) + nodeGap;
      const overlapY = Math.min(ba.y + ba.height, bb.y + bb.height) - Math.max(ba.y, bb.y) + nodeGap;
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
        const effectiveHeight = layoutNodeHeight(node);
        point.y = Math.min(height - effectiveHeight / 2 - index.spacing, Math.max(effectiveHeight / 2 + index.spacing, point.y));
      }
      moved = true;
    }
    const currentBounds = geometryFor(graph, index, positions, portOrders).bounds;
    const currentGroups = containerGroupBounds(graph, currentBounds, index.spacing);
    for (const node of graph.nodes.filter(candidate => !candidate.containerGroupId)) {
      const bounds = currentBounds[node.id], point = positions[node.id];
      const effectiveHeight = layoutNodeHeight(node);
      for (const group of Object.values(currentGroups)) {
        const groupGap = index.spacing;
        const left = group.x - groupGap, right = group.x + group.width + groupGap;
        const top = group.y - groupGap, bottom = group.y + group.height + groupGap;
        const overlaps = bounds.x < right && bounds.x + bounds.width > left
          && bounds.y < bottom && bounds.y + bounds.height > top;
        if (!overlaps) continue;
        const candidates = [
          { axis: "x" as const, value: left - node.width / 2 - 0.1 },
          { axis: "x" as const, value: right + node.width / 2 + 0.1 },
          { axis: "y" as const, value: top - effectiveHeight / 2 - 0.1 },
          { axis: "y" as const, value: bottom + effectiveHeight / 2 + 0.1 },
        ].map(candidate => ({ ...candidate, distance: Math.abs(candidate.value - point[candidate.axis]) }))
          .sort((a, b) => a.distance - b.distance);
        const move = candidates.find(candidate => candidate.axis === "x"
          ? candidate.value >= node.width / 2 + index.spacing && candidate.value <= width - node.width / 2 - index.spacing
          : candidate.value >= effectiveHeight / 2 + index.spacing && candidate.value <= height - effectiveHeight / 2 - index.spacing);
        if (!move) continue;
        point[move.axis] = move.value;
        moved = true;
      }
    }
    if (!moved) break;
  }
}
