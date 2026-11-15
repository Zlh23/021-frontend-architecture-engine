import type { ElkExtendedEdge, ElkNode } from "elkjs";
import { graphLayoutCacheKey } from "./graphLayoutKey";
import type { GraphLayoutRequest, GraphLayoutResult, GraphViewportSize } from "./graphTypes";
import { fallbackElkLayout } from "./layoutGeometry";
import { compactEnvironmentDomainInterfaceGroups, edgeCrossingCount, edgeNodeIntersectionCount, optimizeEnvironmentGraphLayout, refineEnvironmentGraphLayout, type EnvironmentGraphLayoutOptions } from "./environmentRouting";
import { DEFAULT_DOMAIN_INTERFACE_GAP } from "./environmentRouting";

function measuredNodeSizes(graph: ElkNode): NonNullable<EnvironmentGraphLayoutOptions["minimumNodeSizes"]> {
  const sizes: NonNullable<EnvironmentGraphLayoutOptions["minimumNodeSizes"]> = {};
  const visit = (node: ElkNode) => {
    if (node.id && Number.isFinite(node.width) && Number.isFinite(node.height)) {
      sizes[node.id] = { width: node.width || 0, height: node.height || 0 };
    }
    for (const child of node.children || []) visit(child);
  };
  visit(graph);
  return sizes;
}

function environmentInterfaceGap(request: GraphLayoutRequest): number {
  const value = request.options?.environmentInterfaceGap;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : DEFAULT_DOMAIN_INTERFACE_GAP;
}

function applyEnvironmentInterfaceGap(graph: ElkNode, gap: number): void {
  const visit = (node: ElkNode) => {
    if (node.id?.startsWith("domain:") && node.children?.length) {
      node.layoutOptions = { ...node.layoutOptions, "elk.spacing.nodeNode": String(gap) };
    }
    for (const child of node.children || []) visit(child);
  };
  visit(graph);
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

function candidateQuality(layout: ElkNode, viewport: GraphViewportSize, errors: string[], environmentLayout: boolean): number[] {
  const edges = collectLayoutEdges(layout).filter(edge => edge.sources?.length && edge.targets?.length);
  const missingRoutes = edges.filter(edge => !edge.sections?.length).length;
  const width = Math.max(1, layout.width || 1), height = Math.max(1, layout.height || 1);
  const zoomToFit = Math.min(viewport.width / width, viewport.height / height);
  const viewportAspect = Math.max(0.001, viewport.width / Math.max(1, viewport.height));
  const graphAspect = Math.max(0.001, width / height);
  const aspectError = Math.abs(Math.log(graphAspect / viewportAspect));
  const nodeArea = collectLeafLayoutRects(layout).reduce((sum, node) => sum + node.width * node.height, 0);
  const density = nodeArea / Math.max(1, width * height);
  return [errors.length, missingRoutes, edgeCrossingCount(layout), environmentLayout ? edgeNodeIntersectionCount(layout) : 0,
    countLeafNodeOverlaps(layout), aspectError, -zoomToFit, -density];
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

export async function calculateGraphLayout(request: GraphLayoutRequest, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  const candidates = request.candidates.map(candidate => applyMeasuredSizes(structuredClone(candidate), request.measuredNodeSizes));
  const gap = environmentInterfaceGap(request);
  if (request.mode === "environment") candidates.forEach(candidate => applyEnvironmentInterfaceGap(candidate, gap));
  type LayoutCandidate = { graph: ElkNode; errors: string[]; minimumNodeSizes: NonNullable<EnvironmentGraphLayoutOptions["minimumNodeSizes"]> };
  const rawCandidates: Array<LayoutCandidate | undefined> = [];
  for (let offset = 0; offset < candidates.length; offset += 2) {
    const batch = await Promise.all(candidates.slice(offset, offset + 2).map(async input => {
      try {
        const minimumNodeSizes = measuredNodeSizes(input);
        const graph = await layoutWithElk(structuredClone(input));
        if (request.mode === "environment") compactEnvironmentDomainInterfaceGroups(graph, gap, minimumNodeSizes);
        return { graph, errors: [] as string[], minimumNodeSizes };
      } catch {
        return undefined;
      }
    }));
    rawCandidates.push(...batch);
  }
  const ranked = rawCandidates.filter((item): item is LayoutCandidate => item !== undefined)
    .sort((a, b) => compareQuality(candidateQuality(a.graph, request.viewport, a.errors, request.mode === "environment"),
      candidateQuality(b.graph, request.viewport, b.errors, request.mode === "environment")));
  if (!ranked.length) throw new Error("No graph layout candidate could be computed.");
  if (request.mode === "project") return { graph: ranked[0].graph, errors: ranked[0].errors, cacheKey };

  const routed: Array<{ graph: ElkNode; errors: string[] }> = [];
  for (const seed of ranked.slice(0, 2)) {
    const errors: string[] = [];
    routed.push({ graph: optimizeEnvironmentGraphLayout(structuredClone(seed.graph), errors, {
      interfaceGap: gap,
      minimumNodeSizes: seed.minimumNodeSizes,
    }), errors });
  }
  routed.sort((a, b) => compareQuality(candidateQuality(a.graph, request.viewport, a.errors, true),
    candidateQuality(b.graph, request.viewport, b.errors, true)));
  return { ...routed[0], cacheKey };
}

export async function calculateFallbackLayout(request: GraphLayoutRequest, error: unknown, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  const errors = [`ELK layout failed: ${error instanceof Error ? error.message : String(error)}`];
  const input = applyMeasuredSizes(structuredClone(request.candidates[0]), request.measuredNodeSizes);
  const minimumNodeSizes = measuredNodeSizes(input);
  const gap = environmentInterfaceGap(request);
  if (request.mode === "environment") applyEnvironmentInterfaceGap(input, gap);
  let graph = fallbackElkLayout(input, request.viewport.width);
  if (request.mode === "environment") {
    try { graph = refineEnvironmentGraphLayout(graph, errors, false, { interfaceGap: gap, minimumNodeSizes }); }
    catch (refineError) {
      errors.push(`Fallback routing failed: ${refineError instanceof Error ? refineError.message : String(refineError)}`);
      const clearRoutes = (node: ElkNode) => {
        for (const edge of node.edges || []) if (edge.sources?.length && edge.targets?.length) edge.sections = [];
        for (const child of node.children || []) clearRoutes(child);
      };
      clearRoutes(graph);
    }
  }
  return { graph, errors, cacheKey };
}
