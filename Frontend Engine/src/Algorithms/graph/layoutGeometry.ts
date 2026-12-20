import type { ElkExtendedEdge, ElkNode } from "elkjs";
/** Keep graph nodes visible in a compact fallback layout if ELK fails. */
export function fallbackElkLayout(input: ElkNode, availableWidth = 900): ElkNode {
  const graph = structuredClone(input);
  const gaps = (node: ElkNode) => Number(node.layoutOptions?.["elk.spacing.nodeNode"] || 24);
  const maxWidth = Math.max(360, availableWidth - 56);
  const layout = (node: ElkNode): void => {
    const children = node.children || [];
    children.forEach(layout);
    const gap = gaps(node);
    if (node.id?.startsWith("domain:")) {
      let y = 26;
      let width = node.width || 112;
      for (const child of children) {
        child.x = 8;
        child.y = y;
        width = Math.max(width, (child.width || 0) + 16);
        y += (child.height || 0) + 5;
      }
      node.width = width;
      node.height = Math.max(node.height || 0, y + 4);
      return;
    }
    if (node.id === "environment-frame") {
      let x = 16, y = 42, rowHeight = 0, usedWidth = 0;
      const rowLimit = Math.max(320, Math.min(760, maxWidth - 100));
      for (const child of children) {
        const width = child.width || 140, height = child.height || 60;
        if (usedWidth && usedWidth + gap + width > rowLimit) {
          x = 16; y += rowHeight + gap; rowHeight = 0; usedWidth = 0;
        }
        child.x = x; child.y = y;
        x += width + gap;
        usedWidth += (usedWidth ? gap : 0) + width;
        rowHeight = Math.max(rowHeight, height);
      }
      node.width = Math.max(320, Math.min(rowLimit, usedWidth + 32));
      node.height = Math.max(96, y + rowHeight + 18);
      return;
    }
    if (node.id === "environment-graph") {
      const peers = children.filter(child => child.id?.startsWith("peer-environment:") || child.id?.startsWith("peer-external-environment:"));
      const frame = children.find(child => child.id === "environment-frame");
      let y = 12;
      for (const child of peers) { child.x = 12; child.y = y; y += (child.height || 52) + gap; }
      const peersWidth = peers.length ? Math.max(...peers.map(child => child.width || 0)) : 0;
      if (frame) { frame.x = peers.length ? peersWidth + 36 : 12; frame.y = 12; }
      const frameHeight = frame ? (frame.y || 0) + (frame.height || 0) : 0;
      node.width = Math.max(1, (frame?.x || 0) + (frame?.width || 0) + 12);
      node.height = Math.max(frameHeight, peers.length ? y + 4 : 1) + 12;
      return;
    }
    let x = 12, y = 12, rowHeight = 0, rowWidth = 0, bottom = 0;
    for (const child of children) {
      const width = child.width || 126, height = child.height || 62;
      if (rowWidth && rowWidth + gap + width > maxWidth) { x = 12; y += rowHeight + gap; rowWidth = 0; rowHeight = 0; }
      child.x = x; child.y = y;
      x += width + gap;
      rowWidth += (rowWidth ? gap : 0) + width;
      rowHeight = Math.max(rowHeight, height);
      bottom = Math.max(bottom, y + height);
    }
    node.width = Math.max(node.width || 0, Math.min(maxWidth, rowWidth + 24));
    node.height = Math.max(node.height || 0, bottom + 12);
  };
  layout(graph);

  const positions = new Map<string, { x: number; y: number; width: number; height: number }>();
  const origins = new Map<ElkNode, { x: number; y: number }>();
  const index = (node: ElkNode, x = 0, y = 0) => {
    origins.set(node, { x, y });
    if (node.id && node.width !== undefined && node.height !== undefined) positions.set(node.id, { x, y, width: node.width, height: node.height });
    for (const child of node.children || []) index(child, x + (child.x || 0), y + (child.y || 0));
  };
  index(graph);
  const routeEdges = (node: ElkNode) => {
    const origin = origins.get(node) || { x: 0, y: 0 };
    for (const edge of node.edges || []) {
      const source = positions.get(edge.sources?.[0] || ""), target = positions.get(edge.targets?.[0] || "");
      if (!source || !target) continue;
      const sx = source.x + source.width / 2, sy = source.y + source.height / 2;
      const tx = target.x + target.width / 2, ty = target.y + target.height / 2;
      const horizontal = Math.abs(tx - sx) >= Math.abs(ty - sy);
      const signX = Math.sign(tx - sx || 1), signY = Math.sign(ty - sy || 1);
      const start = horizontal ? { x: sx + signX * source.width / 2, y: sy } : { x: sx, y: sy + signY * source.height / 2 };
      const end = horizontal ? { x: tx - signX * target.width / 2, y: ty } : { x: tx, y: ty - signY * target.height / 2 };
      const bends = horizontal ? [{ x: (start.x + end.x) / 2, y: start.y }, { x: (start.x + end.x) / 2, y: end.y }]
        : [{ x: start.x, y: (start.y + end.y) / 2 }, { x: end.x, y: (start.y + end.y) / 2 }];
      edge.sections = [{ id: (edge.id || "edge") + ":fallback", startPoint: { x: start.x - origin.x, y: start.y - origin.y }, bendPoints: bends.map(point => ({ x: point.x - origin.x, y: point.y - origin.y })), endPoint: { x: end.x - origin.x, y: end.y - origin.y } }];
      for (const label of edge.labels || []) {
        label.x = (start.x + end.x) / 2 - origin.x - (label.width || 0) / 2;
        label.y = (start.y + end.y) / 2 - origin.y - (label.height || 0) / 2;
      }
    }
    for (const child of node.children || []) routeEdges(child);
  };
  routeEdges(graph);
  return graph;
}

export function findLayoutNode(graph: ElkNode, id: string): ElkNode | undefined {
  if (graph.id === id) return graph;
  for (const child of graph.children || []) {
    const match = findLayoutNode(child, id);
    if (match) return match;
  }
  return undefined;
}

export function findLayoutEdge(graph: ElkNode, id: string): ElkExtendedEdge | undefined {
  const edge = graph.edges?.find(item => item.id === id);
  if (edge) return edge;
  for (const child of graph.children || []) {
    const match = findLayoutEdge(child, id);
    if (match) return match;
  }
  return undefined;
}

export function edgePath(edge: ElkExtendedEdge, offset = { x: 0, y: 0 }): string[] {
  return (edge.sections || []).map(section => {
    const raw = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
    const points = raw.reduce<{ x: number; y: number }[]>((result, point) => {
      const next = { x: point.x + offset.x, y: point.y + offset.y };
      const previous = result[result.length - 1];
      if (!previous || Math.hypot(previous.x - next.x, previous.y - next.y) > 0.5) result.push(next);
      return result;
    }, []);
    if (points.length < 2) return "";
    return points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  }).filter(Boolean);
}

export function labelPosition(edge: ElkExtendedEdge, offset = { x: 0, y: 0 }) {
  const label = edge.labels?.[0];
  if (!label || label.x === undefined || label.y === undefined) return null;
  return {
    x: label.x + offset.x + (label.width || 0) / 2,
    y: label.y + offset.y + (label.height || 0) / 2,
    width: label.width || 0,
    height: label.height || 0,
  };
}

export function graphFitScale(layout: Pick<ElkNode, "width" | "height">, viewport: { width: number; height: number }): number {
  const width = Math.max(1, layout.width || 1), height = Math.max(1, layout.height || 1);
  return Math.min(viewport.width / width, viewport.height / height);
}

export type GraphViewTransform = { zoom: number; panX: number; panY: number };
export type GraphPanLimits = { minPanX: number; maxPanX: number; minPanY: number; maxPanY: number };

export function graphPanLimits(
  layout: Pick<ElkNode, "width" | "height">,
  viewport: { width: number; height: number },
  zoom: number,
  minimumVisibleEdge = 48,
): GraphPanLimits {
  const width = Math.max(1, layout.width || 1) * zoom;
  const height = Math.max(1, layout.height || 1) * zoom;
  const frameX = (viewport.width - width) / 2;
  const frameY = (viewport.height - height) / 2;
  return {
    minPanX: minimumVisibleEdge - frameX - width,
    maxPanX: viewport.width - minimumVisibleEdge - frameX,
    minPanY: minimumVisibleEdge - frameY - height,
    maxPanY: viewport.height - minimumVisibleEdge - frameY,
  };
}

export function clampGraphViewTransform(
  transform: GraphViewTransform,
  layout: Pick<ElkNode, "width" | "height">,
  viewport: { width: number; height: number },
  minimumZoom: number,
  maximumZoom: number,
  minimumVisibleEdge = 48,
): GraphViewTransform {
  const zoom = Math.max(minimumZoom, Math.min(maximumZoom, transform.zoom));
  const limits = graphPanLimits(layout, viewport, zoom, minimumVisibleEdge);
  return {
    zoom,
    panX: Math.max(limits.minPanX, Math.min(limits.maxPanX, transform.panX)),
    panY: Math.max(limits.minPanY, Math.min(limits.maxPanY, transform.panY)),
  };
}

/** Keep the graph point under the pointer fixed while changing zoom. */
export function graphZoomAtPoint(
  transform: GraphViewTransform,
  nextZoom: number,
  point: GraphPoint,
  layout: Pick<ElkNode, "width" | "height">,
  viewport: { width: number; height: number },
  minimumZoom: number,
  maximumZoom: number,
  minimumVisibleEdge = 48,
): GraphViewTransform {
  const zoom = Math.max(minimumZoom, Math.min(maximumZoom, nextZoom));
  if (zoom === transform.zoom) return transform;
  const frameX = (viewport.width - Math.max(1, layout.width || 1) * transform.zoom) / 2;
  const frameY = (viewport.height - Math.max(1, layout.height || 1) * transform.zoom) / 2;
  const nextFrameX = (viewport.width - Math.max(1, layout.width || 1) * zoom) / 2;
  const nextFrameY = (viewport.height - Math.max(1, layout.height || 1) * zoom) / 2;
  return clampGraphViewTransform({
    zoom,
    panX: point.x - nextFrameX - ((point.x - frameX - transform.panX) / transform.zoom) * zoom,
    panY: point.y - nextFrameY - ((point.y - frameY - transform.panY) / transform.zoom) * zoom,
  }, layout, viewport, minimumZoom, maximumZoom, minimumVisibleEdge);
}


export type GraphPoint = { x: number; y: number };
export type GraphForkJunction = { id: string; sourceId: string; point: GraphPoint };

function layoutEdgeRefs(root: ElkNode, origin: GraphPoint = { x: 0, y: 0 }): Array<{ edge: ElkExtendedEdge; origin: GraphPoint }> {
  const nodeOrigin = { x: origin.x + (root.x || 0), y: origin.y + (root.y || 0) };
  return [
    ...(root.edges || []).map(edge => ({ edge, origin: nodeOrigin })),
    ...(root.children || []).flatMap(child => layoutEdgeRefs(child, nodeOrigin)),
  ];
}

function directionAfterPoint(points: GraphPoint[], point: GraphPoint): string | undefined {
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1], end = points[index];
    const horizontal = Math.abs(start.y - end.y) <= 0.01;
    const vertical = Math.abs(start.x - end.x) <= 0.01;
    const contains = horizontal
      ? Math.abs(point.y - start.y) <= 0.01 && point.x >= Math.min(start.x, end.x) - 0.01 && point.x <= Math.max(start.x, end.x) + 0.01
      : vertical && Math.abs(point.x - start.x) <= 0.01 && point.y >= Math.min(start.y, end.y) - 0.01 && point.y <= Math.max(start.y, end.y) + 0.01;
    if (!contains || (Math.abs(end.x - point.x) <= 0.01 && Math.abs(end.y - point.y) <= 0.01)) continue;
    return `${Math.sign(end.x - point.x)},${Math.sign(end.y - point.y)}`;
  }
  return undefined;
}

/** Find visual markers where routes from one Interface share a segment and diverge. */
export function findSharedRouteJunctions(layout: ElkNode): GraphForkJunction[] {
  const groups = new Map<string, GraphPoint[][]>();
  for (const ref of layoutEdgeRefs(layout)) {
    const sourceId = ref.edge.sources?.[0], targetId = ref.edge.targets?.[0];
    if (!sourceId?.startsWith("interface:") || !targetId || ref.edge.id?.startsWith("interface-fanout-trunk:")) continue;
    const routes = (ref.edge.sections || []).map(section => [section.startPoint, ...(section.bendPoints || []), section.endPoint]
      .map(point => ({ x: point.x + ref.origin.x, y: point.y + ref.origin.y })));
    if (routes.length) groups.set(sourceId, [...(groups.get(sourceId) || []), ...routes]);
  }

  const junctions: GraphForkJunction[] = [];
  for (const [sourceId, routes] of groups) {
    if (routes.length < 2) continue;
    for (let firstIndex = 0; firstIndex < routes.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < routes.length; secondIndex += 1) {
        const first = routes[firstIndex], second = routes[secondIndex];
        for (let firstSegment = 1; firstSegment < first.length; firstSegment += 1) {
          const a = first[firstSegment - 1], b = first[firstSegment];
          const horizontal = Math.abs(a.y - b.y) <= 0.01, vertical = Math.abs(a.x - b.x) <= 0.01;
          if (!horizontal && !vertical) continue;
          for (let secondSegment = 1; secondSegment < second.length; secondSegment += 1) {
            const c = second[secondSegment - 1], d = second[secondSegment];
            const sameHorizontal = horizontal && Math.abs(c.y - d.y) <= 0.01 && Math.abs(a.y - c.y) <= 0.01;
            const sameVertical = vertical && Math.abs(c.x - d.x) <= 0.01 && Math.abs(a.x - c.x) <= 0.01;
            if (!sameHorizontal && !sameVertical) continue;
            const low = sameHorizontal
              ? Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
              : Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
            const high = sameHorizontal
              ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
              : Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
            if (high - low < 2) continue;
            for (const value of [low, high]) {
              const point = sameHorizontal ? { x: value, y: a.y } : { x: a.x, y: value };
              const firstDirection = directionAfterPoint(first, point), secondDirection = directionAfterPoint(second, point);
              if (!firstDirection || !secondDirection || firstDirection === secondDirection) continue;
              if (Math.hypot(point.x - first[0].x, point.y - first[0].y) <= 1) continue;
              junctions.push({ id: `${sourceId}:${point.x}:${point.y}`, sourceId, point });
            }
          }
        }
      }
    }
  }
  return junctions.filter((junction, index) => junctions.findIndex(other => other.sourceId === junction.sourceId
    && Math.abs(other.point.x - junction.point.x) <= 0.01 && Math.abs(other.point.y - junction.point.y) <= 0.01) === index);
}
