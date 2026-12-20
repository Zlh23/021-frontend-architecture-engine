import type { ElkExtendedEdge, ElkNode } from "elkjs";
import { graphLayoutCacheKey } from "./graphLayoutKey.ts";
import type { GraphLayoutRequest, GraphLayoutResult, GraphViewportSize } from "./graphTypes";
import { fallbackElkLayout } from "./layoutGeometry.ts";
import { solveEnvironmentLayout } from "./environmentLayoutSolver.ts";

function environmentCandidateSignature(graph: ElkNode): string {
  const visit = (node: ElkNode): unknown => ({
    id: node.id,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    portSlots: (node as ElkNode & { graphPortSlots?: unknown }).graphPortSlots,
    portConstraint: (node as ElkNode & { graphPortConstraint?: unknown }).graphPortConstraint,
    boundary: (node as ElkNode & { graphBoundary?: unknown }).graphBoundary,
    children: (node.children || []).map(visit),
    edges: (node.edges || []).map(edge => ({ id: edge.id, sources: edge.sources, targets: edge.targets })),
  });
  return JSON.stringify(visit(graph));
}

function collectLayoutEdges(layout: ElkNode): ElkExtendedEdge[] {
  return [...(layout.edges || []), ...(layout.children || []).flatMap(collectLayoutEdges)];
}

function collectLeafLayoutRects(layout: ElkNode) {
  const result: Array<{ x: number; y: number; width: number; height: number }> = [];
  const visit = (node: ElkNode, origin: { x: number; y: number }) => {
    const x = origin.x + (node.x || 0), y = origin.y + (node.y || 0);
    const children = node.children || [];
    if (node.id && Number.isFinite(node.width) && Number.isFinite(node.height) && !children.length) {
      result.push({ x, y, width: node.width || 0, height: node.height || 0 });
    }
    for (const child of children) visit(child, { x, y });
  };
  visit(layout, { x: 0, y: 0 });
  return result;
}

function countLeafNodeOverlaps(layout: ElkNode): number {
  const nodes = collectLeafLayoutRects(layout);
  let overlaps = 0;
  for (let first = 0; first < nodes.length; first += 1) for (let second = first + 1; second < nodes.length; second += 1) {
    const a = nodes[first], b = nodes[second];
    if (Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5
      && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5) overlaps += 1;
  }
  return overlaps;
}

function candidateQuality(layout: ElkNode, viewport: GraphViewportSize, errors: string[]): number[] {
  const edges = collectLayoutEdges(layout).filter(edge => edge.sources?.length && edge.targets?.length);
  const missingRoutes = edges.filter(edge => !edge.sections?.length).length;
  const width = Math.max(1, layout.width || 1), height = Math.max(1, layout.height || 1);
  const zoomToFit = Math.min(viewport.width / width, viewport.height / height);
  const viewportAspect = Math.max(0.001, viewport.width / Math.max(1, viewport.height));
  const graphAspect = Math.max(0.001, width / height);
  const aspectError = Math.abs(Math.log(graphAspect / viewportAspect));
  const nodeArea = collectLeafLayoutRects(layout).reduce((sum, node) => sum + node.width * node.height, 0);
  const density = nodeArea / Math.max(1, width * height);
  return [errors.length, missingRoutes, countLeafNodeOverlaps(layout), aspectError, -zoomToFit, -density];
}

function compareQuality(a: number[], b: number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (Math.abs(difference) > 0.0001) return difference;
  }
  return 0;
}

async function layoutWithElk(graph: ElkNode): Promise<ElkNode> {
  const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
  const engine = new ELK();
  return engine.layout(graph);
}

function applyMeasuredSizes(graph: ElkNode, sizes: GraphLayoutRequest["measuredNodeSizes"]): ElkNode {
  if (!sizes) return graph;
  const visit = (node: ElkNode) => {
    if (node.id && sizes[node.id]) {
      node.width = sizes[node.id].width;
      node.height = sizes[node.id].height;
    }
    for (const child of node.children || []) visit(child);
  };
  visit(graph);
  return graph;
}

function restoreFixedGeometry(graph: ElkNode, input: ElkNode): ElkNode {
  const rawFrame = (() => {
    const find = (node: ElkNode): ElkNode | undefined => node.id === "environment-frame"
      ? node : (node.children || []).map(find).find(Boolean);
    return find(graph);
  })();
  const rawFrameRect = rawFrame ? { x: rawFrame.x || 0, y: rawFrame.y || 0, width: rawFrame.width || 0, height: rawFrame.height || 0 } : undefined;
  const originals = new Map<string, ElkNode>();
  const index = (node: ElkNode) => { if (node.id) originals.set(node.id, node); for (const child of node.children || []) index(child); };
  index(input);
  const restore = (node: ElkNode, parentId?: string) => {
    const original = node.id ? originals.get(node.id) : undefined;
    if (!original) return;
    if (original.width !== undefined) node.width = original.width;
    if (original.height !== undefined) node.height = original.height;
    const port = original as ElkNode & { graphPortConstraint?: { slotId?: string } };
    if (port.graphPortConstraint) {
      const parent = parentId ? originals.get(parentId) as (ElkNode & { graphPortSlots?: Array<{ id: string; x: number; y: number }> }) | undefined : undefined;
      const slot = parent?.graphPortSlots?.find(item => item.id === port.graphPortConstraint?.slotId);
      if (slot) { node.x = slot.x; node.y = slot.y; }
      else { node.x = original.x; node.y = original.y; }
    }
    for (const child of node.children || []) restore(child, node.id);
  };
  restore(graph);
  if (rawFrameRect) positionBoundaryPeersOutsideFrame(graph, rawFrameRect);
  return graph;
}

/** ELK may place root-level peers beside a compact temporary frame. Restoring
 * the host's fixed frame dimensions can then make those same peers overlap the
 * Environment rectangle. Preserve the chosen side and move only peers that
 * overlap the restored frame, keeping the fixed frame and peer sizes intact. */
function positionBoundaryPeersOutsideFrame(graph: ElkNode, rawFrame: { x: number; y: number; width: number; height: number }): void {
  const frame = graph.children?.find(node => node.id === "environment-frame");
  if (!frame) return;
  const frameRect = { x: frame.x || 0, y: frame.y || 0, width: frame.width || 0, height: frame.height || 0 };
  const peers = (graph.children || []).filter(node => node.id?.startsWith("peer-environment:")
    || node.id?.startsWith("peer-external-environment:"));
  const positioned = new Map<string, { node: ElkNode; x: number; y: number; parent?: ElkNode }>();
  const index = (node: ElkNode, x: number, y: number, parent?: ElkNode) => {
    if (node.id) positioned.set(node.id, { node, x, y, parent });
    for (const child of node.children || []) index(child, x + (child.x || 0), y + (child.y || 0), node);
  };
  index(graph, 0, 0);
  const ancestorPeerId = (id: string): string | undefined => {
    let current = positioned.get(id);
    while (current) {
      if (current.node.id?.startsWith("peer-environment:") || current.node.id?.startsWith("peer-external-environment:")) return current.node.id;
      current = current.parent?.id ? positioned.get(current.parent.id) : undefined;
    }
    return undefined;
  };
  const insideFrame = (id: string) => {
    let current = positioned.get(id);
    while (current) {
      if (current.node.id === "environment-frame") return true;
      current = current.parent?.id ? positioned.get(current.parent.id) : undefined;
    }
    return false;
  };
  const peerAnchors = new Map<string, number[]>();
  for (const edge of graph.edges || []) {
    const sourceId = edge.sources?.[0], targetId = edge.targets?.[0];
    if (!sourceId || !targetId) continue;
    const sourcePeer = ancestorPeerId(sourceId), targetPeer = ancestorPeerId(targetId);
    const peerId = sourcePeer || targetPeer;
    const insideId = sourcePeer ? targetId : targetPeer ? sourceId : undefined;
    const inside = insideId ? positioned.get(insideId) : undefined;
    if (peerId && inside && insideFrame(insideId!)) {
      peerAnchors.set(peerId, [...(peerAnchors.get(peerId) || []), inside.y + (inside.node.height || 0) / 2]);
    }
  }
  const overlaps = (node: ElkNode) => (node.x || 0) < frameRect.x + frameRect.width
    && (node.x || 0) + (node.width || 0) > frameRect.x
    && (node.y || 0) < frameRect.y + frameRect.height
    && (node.y || 0) + (node.height || 0) > frameRect.y;
  const sideOf = (node: ElkNode): "left" | "right" | "top" | "bottom" => {
    const centerX = (node.x || 0) + (node.width || 0) / 2;
    const centerY = (node.y || 0) + (node.height || 0) / 2;
    if ((node.x || 0) + (node.width || 0) <= rawFrame.x) return "left";
    if ((node.x || 0) >= rawFrame.x + rawFrame.width) return "right";
    if ((node.y || 0) + (node.height || 0) <= rawFrame.y) return "top";
    if ((node.y || 0) >= rawFrame.y + rawFrame.height) return "bottom";
    return [
      { side: "left" as const, distance: Math.abs(centerX - rawFrame.x) },
      { side: "right" as const, distance: Math.abs(centerX - rawFrame.x - rawFrame.width) },
      { side: "top" as const, distance: Math.abs(centerY - rawFrame.y) },
      { side: "bottom" as const, distance: Math.abs(centerY - rawFrame.y - rawFrame.height) },
    ].sort((a, b) => a.distance - b.distance)[0].side;
  };
  const groups = new Map<string, ElkNode[]>();
  for (const peer of peers) if (overlaps(peer)) groups.set(sideOf(peer), [...(groups.get(sideOf(peer)) || []), peer]);
  // Expanded route obstacles need a little more than the sum of both edge
  // clearances between neighboring peer containers. Keep their approach
  // corridors open after the fixed frame grows around its original ELK bounds.
  const gap = 32;
  for (const [side, group] of groups) {
    const vertical = side === "left" || side === "right";
    const anchor = (node: ElkNode) => {
      const anchors = peerAnchors.get(node.id || "") || [];
      if (!anchors.length) return vertical ? (node.y || 0) + (node.height || 0) / 2 : (node.x || 0) + (node.width || 0) / 2;
      const ordered = [...anchors].sort((a, b) => a - b);
      const middle = Math.floor(ordered.length / 2);
      return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
    };
    group.sort((a, b) => anchor(a) - anchor(b));
    let cursor = vertical ? frameRect.y : frameRect.x;
    for (const peer of group) {
      if (side === "left") {
        peer.x = frameRect.x - (peer.width || 0) - gap;
        peer.y = Math.max(cursor, Math.min(frameRect.y + frameRect.height - (peer.height || 0), anchor(peer) - (peer.height || 0) / 2));
        cursor = peer.y + (peer.height || 0) + gap;
      } else if (side === "right") {
        peer.x = frameRect.x + frameRect.width + gap;
        peer.y = Math.max(cursor, Math.min(frameRect.y + frameRect.height - (peer.height || 0), anchor(peer) - (peer.height || 0) / 2));
        cursor = peer.y + (peer.height || 0) + gap;
      } else if (side === "top") {
        peer.y = frameRect.y - (peer.height || 0) - gap;
        peer.x = Math.max(cursor, Math.min(frameRect.x + frameRect.width - (peer.width || 0), anchor(peer) - (peer.width || 0) / 2));
        cursor = peer.x + (peer.width || 0) + gap;
      } else {
        peer.y = frameRect.y + frameRect.height + gap;
        peer.x = Math.max(cursor, Math.min(frameRect.x + frameRect.width - (peer.width || 0), anchor(peer) - (peer.width || 0) / 2));
        cursor = peer.x + (peer.width || 0) + gap;
      }
    }
  }
  graph.width = Math.max(graph.width || 0, ...(graph.children || []).map(node => (node.x || 0) + (node.width || 0) + gap));
  graph.height = Math.max(graph.height || 0, ...(graph.children || []).map(node => (node.y || 0) + (node.height || 0) + gap));
  reanchorRootRoutes(graph, positioned);
}

/** ELK routes against a compact temporary Environment frame. After fixed
 * geometry is restored, keep those valid interior paths and reconnect their
 * exact Port endpoints to the relocated peer containers. */
function reanchorRootRoutes(graph: ElkNode, oldPositions: Map<string, { node: ElkNode; x: number; y: number; parent?: ElkNode }>): void {
  const current = new Map<string, { node: ElkNode; x: number; y: number; parent?: ElkNode }>();
  const index = (node: ElkNode, x: number, y: number, parent?: ElkNode) => {
    if (node.id) current.set(node.id, { node, x: x + (node.x || 0), y: y + (node.y || 0), parent });
    for (const child of node.children || []) index(child, x + (node.x || 0), y + (node.y || 0), node);
  };
  index(graph, 0, 0);
  const targetEdges = new Map<string, Array<{ edge: NonNullable<ElkNode["edges"]>[number]; sourceY: number }>>();
  for (const edge of graph.edges || []) {
    const targetId = edge.targets?.[0] || "";
    if (!targetId.startsWith("peer-environment:") && !targetId.startsWith("peer-external-environment:")) continue;
    const source = current.get(edge.sources?.[0] || "");
    targetEdges.set(targetId, [...(targetEdges.get(targetId) || []), { edge, sourceY: source?.y || 0 }]);
  }
  const endpoint = (node: { node: ElkNode; x: number; y: number }, side: "left" | "right" | "top" | "bottom", lane = 0) => {
    const width = node.node.width || 0, height = node.node.height || 0;
    return side === "left" ? { x: node.x, y: node.y + height / 2 + lane }
      : side === "right" ? { x: node.x + width, y: node.y + height / 2 + lane }
        : side === "top" ? { x: node.x + width / 2 + lane, y: node.y }
          : { x: node.x + width / 2 + lane, y: node.y + height };
  };
  const compress = (points: Array<{ x: number; y: number }>) => {
    const result: Array<{ x: number; y: number }> = [];
    for (const point of points) {
      if (result.length && Math.hypot(point.x - result.at(-1)!.x, point.y - result.at(-1)!.y) < 0.01) continue;
      result.push(point);
      while (result.length >= 3) {
        const [a, b, c] = result.slice(-3);
        if ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01)
          || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01)) result.splice(result.length - 2, 1);
        else break;
      }
    }
    return result;
  };
  for (const [targetId, items] of targetEdges) {
    const target = current.get(targetId);
    const oldTarget = oldPositions.get(targetId);
    if (!target || !oldTarget) continue;
    const side = target.x + (target.node.width || 0) / 2 >= (findPosition(current, "environment-frame")?.x || 0)
      ? "left" : "right";
    items.sort((a, b) => a.sourceY - b.sourceY || (a.edge.id || "").localeCompare(b.edge.id || ""));
    items.forEach(({ edge }, laneIndex) => {
      const count = items.length;
      const lane = (side === "left" || side === "right")
        ? (target.node.height || 0) * ((laneIndex + 1) / (count + 1) - 0.5)
        : (target.node.width || 0) * ((laneIndex + 1) / (count + 1) - 0.5);
      const targetPoint = endpoint(target, side, lane);
      for (const section of edge.sections || []) {
        const oldPoints = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
        if (oldPoints.length < 2) continue;
        const sourceId = edge.sources?.[0] || "";
        const source = current.get(sourceId);
        const constraint = (source?.node as (ElkNode & { graphPortConstraint?: { side?: "left" | "right" | "top" | "bottom" } }) | undefined)?.graphPortConstraint;
        let points = oldPoints.map(point => ({ x: point.x, y: point.y }));
        if (source && constraint?.side) {
          const start = endpoint(source, constraint.side);
          const next = points[1];
          const elbow = constraint.side === "left" || constraint.side === "right"
            ? { x: next.x, y: start.y } : { x: start.x, y: next.y };
          points = [start, elbow, ...points.slice(1)];
        }
        const previous = points.at(-2)!;
        const elbow = side === "left" || side === "right"
          ? { x: previous.x, y: targetPoint.y } : { x: targetPoint.x, y: previous.y };
        points = compress([...points.slice(0, -1), elbow, targetPoint]);
        section.startPoint = points[0];
        section.endPoint = points.at(-1)!;
        section.bendPoints = points.slice(1, -1);
      }
    });
  }
}

function findPosition(positions: Map<string, { node: ElkNode; x: number; y: number }>, id: string) {
  return positions.get(id);
}

export async function calculateGraphLayout(request: GraphLayoutRequest, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  if (request.mode === "environment") return solveEnvironmentLayout(request, cacheKey);

  const inputs = request.candidates.map(candidate => applyMeasuredSizes(structuredClone(candidate), request.measuredNodeSizes));
  const computed: Array<{ graph: ElkNode; errors: string[] }> = [];
  for (let offset = 0; offset < inputs.length; offset += 2) {
    const batch = await Promise.all(inputs.slice(offset, offset + 2).map(async input => {
      try {
        return { graph: restoreFixedGeometry(await layoutWithElk(structuredClone(input)), input), errors: [] as string[] };
      } catch (error) {
        return { graph: undefined, errors: [error instanceof Error ? error.message : String(error)] };
      }
    }));
    computed.push(...batch.filter((item): item is { graph: ElkNode; errors: string[] } => Boolean(item.graph)));
  }
  const byGeometry = new Map<string, { graph: ElkNode; errors: string[] }>();
  for (const candidate of computed) {
    const signature = environmentCandidateSignature(candidate.graph);
    const previous = byGeometry.get(signature);
    if (!previous || compareQuality(candidateQuality(candidate.graph, request.viewport, candidate.errors),
      candidateQuality(previous.graph, request.viewport, previous.errors)) < 0) byGeometry.set(signature, candidate);
  }
  const ranked = [...byGeometry.values()].sort((a, b) => compareQuality(
    candidateQuality(a.graph, request.viewport, a.errors), candidateQuality(b.graph, request.viewport, b.errors)));
  if (!ranked.length) throw new Error("No graph layout candidate could be computed.");
  return { status: "success", graph: ranked[0].graph, errors: [], diagnostics: [], cacheKey };
}

export async function calculateFallbackLayout(request: GraphLayoutRequest, error: unknown, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  if (request.mode === "environment") return solveEnvironmentLayout(request, cacheKey);
  const input = applyMeasuredSizes(structuredClone(request.candidates[0]), request.measuredNodeSizes);
  const graph = fallbackElkLayout(input, request.viewport.width);
  return { status: "success", graph, errors: [], diagnostics: [], cacheKey };
}
