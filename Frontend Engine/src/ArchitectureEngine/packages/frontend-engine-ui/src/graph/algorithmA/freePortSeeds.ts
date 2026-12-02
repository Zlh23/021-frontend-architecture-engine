import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_VERTICAL_PITCH, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, MIN_NODE_GAP_FOR_ROUTING } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortGraph, FreePortNode, FreePortRoutedGraph } from "./freePortTypes.ts";
import type { PortPoint } from "./portOrdering.ts";

// Keep seed distribution at its established landscape geometry. The target
// canvas is a separate soft preference; changing this value also changes the
// search's row/column assignments and can remove routable starting states.
const SEED_LAYOUT_ASPECT = 2;
const SEARCH_CANVAS_ASPECT = 2;
const GROUP_HEADER_HEIGHT = 26;



/** Assign longest-path left-to-right ranks on the graph's SCC condensation DAG. */
export function flowRanks(graph: FreePortRoutedGraph, nodes = graph.nodes): Map<string, number> {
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


export function layoutNodeHeight(node: FreePortNode): number {
  const visiblePortCount = node.groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group)).reduce((sum, group) => sum + group.portIds.length, 0);
  return Math.max(node.height, visiblePortCount ? FREE_PORT_NODE_BASE_HEIGHT + Math.max(0, visiblePortCount - 1) * FREE_PORT_VERTICAL_PITCH : 0);
}


/**
 * Keep the established 2:1 search canvas. The 3:2 target is a soft scoring
 * preference for the resulting occupied layout, not a search-space boundary.
 * 720×360 is the smallest working canvas; dense or wide graphs grow as needed.
 */
export function freePortLayoutCanvasSize(graph: FreePortRoutedGraph, spacing = DEFAULT_FREE_PORT_SPACING): { width: number; height: number } {
  if (!graph.nodes.length) return { width: 720, height: 360 };
  const layersFor = (nodes: FreePortNode[]) => {
    const ranks = flowRanks(graph, nodes);
    return [...new Set(nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
      .map(rank => nodes.filter(node => ranks.get(node.id) === rank));
  };
  const stackHeight = (nodes: FreePortNode[]) => nodes.reduce((sum, node) => sum + layoutNodeHeight(node), 0) + Math.max(0, nodes.length - 1) * spacing * 2;
  let contentWidth: number;
  let contentHeight: number;
  const container = graph.containerGroups?.[0];
  if (container) {
    // Reserve a full routing corridor between external Nodes and the Group
    // frame. One spacing unit is needed to leave the linked Node and another
    // to clear the Group boundary before entering the peer Node.
    const groupGap = spacing * 2;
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
    // Canvas sizing uses the one-unit Group frame margin and its title band.
    const memberStackHeight = (layer: FreePortNode[]) => layer.reduce((sum, node) => sum + layoutNodeHeight(node), 0) + Math.max(0, layer.length - 1) * spacing * 2;
    const groupHeight = Math.max(...memberLayers.map(memberStackHeight), 0) + spacing * 2 + GROUP_HEADER_HEIGHT;
    const leftWidth = Math.max(...left.map(node => node.width), 0);
    const rightWidth = Math.max(...right.map(node => node.width), 0);
    contentWidth = leftWidth + (left.length ? groupGap : 0) + groupWidth + spacing * 2 + (right.length ? groupGap : 0) + rightWidth;
    contentHeight = Math.max(groupHeight, stackHeight(left), stackHeight(right));
  } else {
    const layers = layersFor(graph.nodes);
    const classicWidth = layers.reduce((sum, layer) => sum + Math.max(...layer.map(node => node.width)), 0)
      + Math.max(0, layers.length - 1) * spacing * 2;
    // Fat same-rank / SCC layers also get a multi-column seed; reserve that span
    // without shrinking below the classic stack height (keeps search-canvas room).
    const disperseWidth = layers.reduce((sum, layer, layerIndex) => {
      const colWidth = Math.max(...layer.map(node => node.width));
      const cols = layer.length <= 1 ? 1 : Math.max(1, Math.ceil(Math.sqrt(layer.length * 2)));
      const layerSpan = cols * colWidth + Math.max(0, cols - 1) * spacing * 2;
      return sum + layerSpan + (layerIndex > 0 ? spacing * 2 : 0);
    }, 0);
    contentWidth = Math.max(classicWidth, disperseWidth);
    contentHeight = Math.max(...layers.map(stackHeight), 0);
  }
  const width = Math.ceil(Math.max(720, contentWidth + spacing * 2, contentHeight * 2));
  return { width, height: Math.ceil(width / SEARCH_CANVAS_ASPECT) };
}


function seedPositions(graph: FreePortRoutedGraph, width: number, height: number, spacing: number): Record<string, PortPoint> {
  const positions: Record<string, PortPoint> = {};
  const containerGroup = graph.containerGroups?.[0];
  if (containerGroup) {
    const groupGap = spacing * 2;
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
    const frameHalfWidth = groupWidth / 2 + spacing;
    const leftPeers = splitExternalSides ? external.filter(node => externalSources.has(node.id) && !externalTargets.has(node.id)) : externalSources.size ? external : [];
    const rightPeers = splitExternalSides ? external.filter(node => externalTargets.has(node.id) || (!externalSources.has(node.id) && !externalTargets.has(node.id))) : externalSources.size ? [] : external;
    const externalRanks = flowRanks(graph);
    const rightColumns = [...new Set(rightPeers.map(node => externalRanks.get(node.id) ?? 0))].sort((a, b) => a - b)
      .map(rank => rightPeers.filter(node => (externalRanks.get(node.id) ?? 0) === rank));
    const leftPeerWidth = Math.max(...leftPeers.map(node => node.width), 0);
    const rightPeerWidth = rightColumns.reduce((sum, column, index) => sum
      + Math.max(...column.map(node => node.width)) + (index ? spacing * 2 : 0), 0);
    const occupiedWidth = leftPeerWidth + (leftPeers.length ? groupGap : 0) + frameHalfWidth * 2 + (rightPeers.length ? groupGap : 0) + rightPeerWidth;
    const leftEdge = Math.max(spacing, (width - occupiedWidth) / 2);
    const boundedGroupCenterX = leftEdge + leftPeerWidth + (leftPeers.length ? groupGap : 0) + frameHalfWidth;
    let layerX = boundedGroupCenterX - groupWidth / 2;
    memberLayers.forEach((layer, layerIndex) => {
      const layerWidth = memberLayerWidths[layerIndex];
      const cellHeight = Math.max(...layer.map(node => layoutNodeHeight(node))) + spacing * 2;
      const blockHeight = (layer.length - 1) * cellHeight;
      layer.forEach((node, nodeIndex) => {
        positions[node.id] = { x: layerX + layerWidth / 2, y: height / 2 - blockHeight / 2 + nodeIndex * cellHeight };
      });
      layerX += layerWidth + spacing * 2;
    });
    const placeExternalColumn = (nodes: FreePortNode[], x: number) => {
      if (!nodes.length) return;
      const rows = nodes.length;
      const cellHeight = Math.max(...nodes.map(node => layoutNodeHeight(node))) + spacing * 2;
      const blockHeight = (rows - 1) * cellHeight;
      nodes.forEach((node, nodeIndex) => {
        positions[node.id] = { x, y: height / 2 - blockHeight / 2 + nodeIndex * cellHeight };
      });
    };
    if (splitExternalSides) {
      if (leftPeers.length) placeExternalColumn(leftPeers, leftEdge + leftPeerWidth / 2);
      if (rightPeers.length) placeExternalColumn(rightPeers, leftEdge + leftPeerWidth + (leftPeers.length ? groupGap : 0) + frameHalfWidth * 2 + groupGap + rightPeerWidth / 2);
    } else if (leftPeers.length) {
      placeExternalColumn(leftPeers, leftEdge + leftPeerWidth / 2);
    } else if (rightColumns.length) {
      let columnLeft = leftEdge + frameHalfWidth * 2 + groupGap;
      for (const column of rightColumns) {
        const columnWidth = Math.max(...column.map(node => node.width));
        placeExternalColumn(deterministicBfsNodeOrder(graph, column), columnLeft + columnWidth / 2);
        columnLeft += columnWidth + spacing * 2;
      }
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
    const columnWidth = layerWidth(layer), cellHeight = Math.max(...layer.map(node => layoutNodeHeight(node))) + spacing * 2;
    const blockHeight = layer.length * cellHeight;
    let top = height / 2 - blockHeight / 2;
    layer.forEach(node => {
      positions[node.id] = {
        x: left + columnWidth / 2,
        y: top + layoutNodeHeight(node) / 2,
      };
      top += cellHeight;
    });
    left += columnWidth + gap;
  });
  return positions;
}


/** Order an induced graph by stable BFS, prioritizing degree or indegree. */
function deterministicBfsNodeOrder(graph: FreePortRoutedGraph, nodes: FreePortNode[], directed = false): FreePortNode[] {
  if (nodes.length <= 1) return [...nodes];
  const idSet = new Set(nodes.map(node => node.id));
  const nodeByPort = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.id] as const))));
  const neighbors = new Map(nodes.map(node => [node.id, new Set<string>()]));
  const indegree = new Map(nodes.map(node => [node.id, 0]));
  for (const edge of graph.edges) {
    const source = nodeByPort.get(edge.sourcePortId);
    if (!source || !idSet.has(source)) continue;
    for (const targetPortId of freePortEdgeTargets(edge)) {
      const target = nodeByPort.get(targetPortId);
      if (!target || !idSet.has(target) || source === target || neighbors.get(source)!.has(target)) continue;
      neighbors.get(source)!.add(target);
      if (directed) indegree.set(target, indegree.get(target)! + 1);
      else neighbors.get(target)!.add(source);
    }
  }
  const neighborsOf = (id: string) => [...neighbors.get(id)!].sort((a, b) => a.localeCompare(b));
  const starts = [...idSet].sort((a, b) => (directed ? indegree.get(a)! - indegree.get(b)! : neighbors.get(a)!.size - neighbors.get(b)!.size) || a.localeCompare(b));
  const order: string[] = [];
  const seen = new Set<string>();
  for (const start of starts) {
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const current = queue.shift()!;
      order.push(current);
      for (const next of neighborsOf(current)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  return order.map(id => byId.get(id)!);
}

/** Directed start priority is indegree; neighbors retain edge direction. */
export const deterministicDirectedBfsNodeOrder = (graph: FreePortRoutedGraph, nodes: FreePortNode[]) => deterministicBfsNodeOrder(graph, nodes, true);


export function positionsAreValid(graph: FreePortRoutedGraph, positions: Record<string, PortPoint>, width: number, height: number, spacing: number): boolean {
  const nodeGap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  // Position swaps preserve decimal seed coordinates. Avoid rejecting a
  // clearance-equality move solely because values such as 115.99999999999989
  // round just below a 116px threshold.
  const numericTolerance = 0.001;
  if (graph.nodes.some(node => positions[node.id].x < node.width / 2 + spacing || positions[node.id].x > width - node.width / 2 - spacing
    || positions[node.id].y < layoutNodeHeight(node) / 2 + spacing || positions[node.id].y > height - layoutNodeHeight(node) / 2 - spacing)) return false;
  return !graph.nodes.some((node, index) => graph.nodes.slice(index + 1).some(other =>
    Math.abs(positions[node.id].x - positions[other.id].x) + numericTolerance < (node.width + other.width) / 2 + nodeGap
    && Math.abs(positions[node.id].y - positions[other.id].y) + numericTolerance < (layoutNodeHeight(node) + layoutNodeHeight(other)) / 2 + nodeGap));
}


/**
 * Rigid-translate, then uniform scale about canvas center if needed, so every
 * node fits the inset. Avoids per-node clamp (which collapsed tall stacks into
 * overlaps and marked every landscape candidate invalid).
 */
export function fitPositionsIntoCanvas(
  graph: FreePortRoutedGraph,
  positions: Record<string, PortPoint>,
  width: number,
  height: number,
  spacing: number,
): Record<string, PortPoint> {
  const next = structuredClone(positions);
  if (!graph.nodes.length) return next;
  const measure = () => {
    let minLeft = Number.POSITIVE_INFINITY, maxRight = Number.NEGATIVE_INFINITY;
    let minTop = Number.POSITIVE_INFINITY, maxBottom = Number.NEGATIVE_INFINITY;
    for (const node of graph.nodes) {
      const h = layoutNodeHeight(node);
      const point = next[node.id];
      minLeft = Math.min(minLeft, point.x - node.width / 2);
      maxRight = Math.max(maxRight, point.x + node.width / 2);
      minTop = Math.min(minTop, point.y - h / 2);
      maxBottom = Math.max(maxBottom, point.y + h / 2);
    }
    return { minLeft, maxRight, minTop, maxBottom };
  };
  let box = measure();
  const availW = Math.max(1, width - spacing * 2);
  const availH = Math.max(1, height - spacing * 2);
  const contentW = Math.max(1, box.maxRight - box.minLeft);
  const contentH = Math.max(1, box.maxBottom - box.minTop);
  const dx = spacing + Math.max(0, (availW - contentW) / 2) - box.minLeft;
  const dy = spacing + Math.max(0, (availH - contentH) / 2) - box.minTop;
  for (const node of graph.nodes) {
    next[node.id].x += dx;
    next[node.id].y += dy;
  }
  box = measure();
  const overflowX = Math.max(0, (box.maxRight - box.minLeft) - availW);
  const overflowY = Math.max(0, (box.maxBottom - box.minTop) - availH);
  if (overflowX > 0 || overflowY > 0) {
    const scale = Math.min(
      availW / Math.max(1, box.maxRight - box.minLeft),
      availH / Math.max(1, box.maxBottom - box.minTop),
      1,
    );
    const cx = width / 2, cy = height / 2;
    for (const node of graph.nodes) {
      next[node.id].x = cx + (next[node.id].x - cx) * scale;
      next[node.id].y = cy + (next[node.id].y - cy) * scale;
    }
    box = measure();
    const dx2 = spacing + Math.max(0, (availW - (box.maxRight - box.minLeft)) / 2) - box.minLeft;
    const dy2 = spacing + Math.max(0, (availH - (box.maxBottom - box.minTop)) / 2) - box.minTop;
    for (const node of graph.nodes) {
      next[node.id].x += dx2;
      next[node.id].y += dy2;
    }
  }
  return next;
}



/** Wrap tall ranks into subcolumns so seeds cover a landscape band. */
function seedPositionsLandscapeWrap(graph: FreePortRoutedGraph, width: number, height: number, spacing: number): Record<string, PortPoint> {
  const positions: Record<string, PortPoint> = {};
  const ranks = flowRanks(graph);
  const layers = [...new Set(graph.nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
    .map(rank => graph.nodes.filter(node => ranks.get(node.id) === rank));
  const gap = spacing * 2;
  type SubCol = { nodes: FreePortNode[]; width: number; cellHeight: number; rows: number };
  const packed: SubCol[][] = layers.map(layer => {
    const ordered = deterministicBfsNodeOrder(graph, layer);
    const cellHeight = Math.max(...ordered.map(node => layoutNodeHeight(node))) + gap;
    const maxRows = Math.max(1, Math.min(ordered.length, Math.floor((height - gap * 2) / cellHeight)));
    const targetRows = Math.max(1, Math.min(maxRows, Math.ceil(Math.sqrt(Math.max(1, ordered.length) / SEED_LAYOUT_ASPECT))));
    const colCount = Math.max(1, Math.ceil(ordered.length / targetRows));
    const subcols: SubCol[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const nodes = ordered.slice(c * targetRows, (c + 1) * targetRows);
      if (!nodes.length) continue;
      subcols.push({ nodes, width: Math.max(...nodes.map(node => node.width)), cellHeight, rows: nodes.length });
    }
    return subcols;
  });
  let left = spacing;
  const colGap = gap;
  for (const subcols of packed) {
    for (const col of subcols) {
      const blockHeight = col.rows * col.cellHeight;
      let top = height / 2 - blockHeight / 2;
      for (const node of col.nodes) {
        positions[node.id] = { x: left + col.width / 2, y: top + layoutNodeHeight(node) / 2 };
        top += col.cellHeight;
      }
      left += col.width + colGap;
    }
    left += colGap;
  }
  const xs = graph.nodes.map(n => positions[n.id].x);
  const ys = graph.nodes.map(n => positions[n.id].y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const spanX = Math.max(1, maxX - minX), spanY = Math.max(1, maxY - minY);
    const target = Math.min(width - spacing * 4, Math.max(spanX, spanY * SEED_LAYOUT_ASPECT));
  if (target > spanX * 1.02) {
    const center = (minX + maxX) / 2;
    const s = target / spanX;
    for (const node of graph.nodes) {
      const x = center + (positions[node.id].x - center) * s;
      positions[node.id].x = Math.min(width - node.width / 2 - spacing, Math.max(node.width / 2 + spacing, x));
    }
  }
  return positions;
}


/**
 * Horizontally disperse same-rank / SCC nodes (classic seed keeps one x-column).
 * mode "stagger-row": undirected BFS left→right, alternating y.
 * mode "flat-row": directed BFS left→right on a shared midline (cycle-friendly).
 * mode "landscape-grid": undirected BFS into a wide multi-column grid.
 */
function seedPositionsRankDisperse(
  graph: FreePortRoutedGraph,
  width: number,
  height: number,
  spacing: number,
  mode: "stagger-row" | "flat-row" | "landscape-grid",
): Record<string, PortPoint> {
  const positions: Record<string, PortPoint> = {};
  const ranks = flowRanks(graph);
  const layers = [...new Set(graph.nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
    .map(rank => graph.nodes.filter(node => ranks.get(node.id) === rank));
  const gap = spacing * 2;
  type LayerPlan = { nodes: FreePortNode[]; cols: number; rows: number; colWidth: number; rowPitch: number };
  const plans: LayerPlan[] = layers.map(layer => {
    const ordered = mode === "flat-row"
      ? deterministicDirectedBfsNodeOrder(graph, layer)
      : deterministicBfsNodeOrder(graph, layer);
    const colWidth = Math.max(...ordered.map(node => node.width));
  const rowPitch = Math.max(...ordered.map(node => layoutNodeHeight(node))) + gap;
    if (ordered.length <= 1) {
      return { nodes: ordered, cols: 1, rows: 1, colWidth, rowPitch };
    }
    if (mode === "stagger-row" || mode === "flat-row") {
      return { nodes: ordered, cols: ordered.length, rows: 1, colWidth, rowPitch };
    }
    const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length * SEED_LAYOUT_ASPECT)));
    const rows = Math.max(1, Math.ceil(ordered.length / cols));
    return { nodes: ordered, cols, rows, colWidth, rowPitch };
  });
  const naturalWidth = plans.reduce((sum, plan, index) => {
    const span = plan.cols * plan.colWidth + Math.max(0, plan.cols - 1) * gap;
    return sum + span + (index > 0 ? gap : 0);
  }, 0);
  const usable = Math.min(width - spacing * 2, Math.max(naturalWidth, height * SEED_LAYOUT_ASPECT * 0.9));
  const gapSlots = plans.reduce((sum, plan) => sum + Math.max(0, plan.cols - 1), 0) + Math.max(0, plans.length - 1);
  const extraEach = gapSlots > 0 ? Math.max(0, usable - naturalWidth) / gapSlots : 0;
  let left = Math.max(spacing, (width - usable) / 2);
  const midY = height / 2;
  plans.forEach((plan, planIndex) => {
    const stagger = plan.rowPitch * 0.4;
    plan.nodes.forEach((node, index) => {
      const col = mode === "stagger-row" || mode === "flat-row" || plan.rows === 1 ? index : index % plan.cols;
      const row = mode === "stagger-row" || mode === "flat-row" || plan.rows === 1 ? 0 : Math.floor(index / plan.cols);
      const x = left + col * (plan.colWidth + gap + extraEach) + plan.colWidth / 2;
      const effectiveHeight = layoutNodeHeight(node);
      let y: number;
      if (mode === "flat-row") {
        y = midY;
      } else if (mode === "stagger-row" && plan.nodes.length > 1) {
        y = midY + (index % 2 === 0 ? -stagger : stagger);
      } else {
        const blockHeight = plan.rows * plan.rowPitch;
        y = midY - blockHeight / 2 + row * plan.rowPitch + effectiveHeight / 2;
      }
      positions[node.id] = {
        x: Math.min(width - node.width / 2 - spacing, Math.max(node.width / 2 + spacing, x)),
        y: Math.min(height - effectiveHeight / 2 - spacing, Math.max(effectiveHeight / 2 + spacing, y)),
      };
    });
    left += plan.cols * plan.colWidth + Math.max(0, plan.cols - 1) * (gap + extraEach) + (planIndex < plans.length - 1 ? gap + extraEach : 0);
  });
  return positions;
}


export function collectSeedPositionCandidates(
  graph: FreePortRoutedGraph,
  width: number,
  height: number,
  spacing: number,
  seedCount = 1,
): Record<string, PortPoint>[] {
  if (!Number.isInteger(seedCount) || seedCount < 1 || seedCount > 4) {
    throw new Error("seedCount must be an integer from 1 to 4.");
  }
  // Deterministic start strategies are ordered with the group-aware flow-rank
  // seed first; callers choose how many independently optimized starts to run.
  const raw = [
    seedPositions(graph, width, height, spacing),
    fitPositionsIntoCanvas(graph, seedPositionsRankDisperse(graph, width, height, spacing, "flat-row"), width, height, spacing),
    fitPositionsIntoCanvas(graph, seedPositionsRankDisperse(graph, width, height, spacing, "stagger-row"), width, height, spacing),
    fitPositionsIntoCanvas(graph, seedPositionsLandscapeWrap(graph, width, height, spacing), width, height, spacing),
  ];
  const seen = new Set<string>();
  const out: Record<string, PortPoint>[] = [];
  for (const seed of raw) {
    if (!graph.nodes.every(n => seed[n.id] && Number.isFinite(seed[n.id].x) && Number.isFinite(seed[n.id].y))) continue;
    const key = graph.nodes.map(n => `${n.id}:${Math.round(seed[n.id].x)}:${Math.round(seed[n.id].y)}`).join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(seed);
  }
  return (out.length ? out : [seedPositions(graph, width, height, spacing)]).slice(0, seedCount);
}
