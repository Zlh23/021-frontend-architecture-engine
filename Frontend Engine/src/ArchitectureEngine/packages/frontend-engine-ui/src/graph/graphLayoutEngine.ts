import type { ElkExtendedEdge, ElkNode } from "elkjs";
import { graphLayoutCacheKey } from "./graphLayoutKey.ts";
import type { GraphLayoutDiagnostic, GraphLayoutRequest, GraphLayoutResult, GraphViewportSize } from "./graphTypes";
import { fallbackElkLayout } from "./layoutGeometry.ts";
import { compactEnvironmentDomainInterfaceGroups, edgeCrossingCount, edgeNodeIntersectionCount, environmentRouteMetrics, optimizeEnvironmentGraphLayout, refineEnvironmentGraphLayout, type EnvironmentGraphLayoutOptions } from "./environmentRouting.ts";
import { environmentLayoutConflicts, validateEnvironmentLayout } from "./environmentLayoutValidator.ts";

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
  const route = environmentLayout ? environmentRouteMetrics(layout) : undefined;
  return [errors.length, missingRoutes, edgeCrossingCount(layout), environmentLayout ? edgeNodeIntersectionCount(layout) : 0,
    countLeafNodeOverlaps(layout), ...(route ? [route.totalRouteLength, route.routeBends, -density, -zoomToFit] : [aspectError, -zoomToFit, -density])];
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
  return graph;
}

function routeDiagnostics(messages: string[]): GraphLayoutDiagnostic[] {
  return messages.map(message => {
    const match = message.match(/Edge "([^"]+)"/);
    return { code: "route-search", message, edgeIds: match ? [match[1]] : [], nodeIds: [] };
  });
}

function infeasibleResult(request: GraphLayoutRequest, cacheKey: string, diagnostics: GraphLayoutDiagnostic[]): GraphLayoutResult {
  const details = diagnostics.length ? diagnostics : [{
    code: "search-exhausted", message: "The bounded candidate search found no independently verified feasible Environment layout.", edgeIds: [], nodeIds: [],
  }];
  const conflicts = environmentLayoutConflicts(details);
  if (!conflicts.length) for (const candidate of request.candidates) {
    const collect = (node: ElkNode) => {
      for (const edge of node.edges || []) if (edge.id) conflicts.push(edge.id);
      for (const child of node.children || []) collect(child);
    };
    collect(candidate);
  }
  return { status: "infeasible", cacheKey, diagnostics: details, conflicts: [...new Set(conflicts)], searchComplete: false };
}

export async function calculateGraphLayout(request: GraphLayoutRequest, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  const candidates = request.candidates.map(candidate => applyMeasuredSizes(structuredClone(candidate), request.measuredNodeSizes));
  type LayoutCandidate = { graph: ElkNode; errors: string[]; minimumNodeSizes: NonNullable<EnvironmentGraphLayoutOptions["minimumNodeSizes"]> };
  const rawCandidates: Array<LayoutCandidate | undefined> = [];
  for (let offset = 0; offset < candidates.length; offset += 2) {
    const batch = await Promise.all(candidates.slice(offset, offset + 2).map(async input => {
      try {
        const minimumNodeSizes = measuredNodeSizes(input);
        const graph = restoreFixedGeometry(await layoutWithElk(structuredClone(input)), input);
        if (request.mode === "environment") compactEnvironmentDomainInterfaceGroups(graph, undefined, minimumNodeSizes);
        return { graph, errors: [] as string[], minimumNodeSizes };
      } catch {
        return undefined;
      }
    }));
    rawCandidates.push(...batch);
  }
  const computed = rawCandidates.filter((item): item is LayoutCandidate => item !== undefined);
  if (request.mode === "project") {
    const ranked = computed
      .sort((a, b) => compareQuality(candidateQuality(a.graph, request.viewport, a.errors, false),
        candidateQuality(b.graph, request.viewport, b.errors, false)));
    if (!ranked.length) throw new Error("No graph layout candidate could be computed.");
    return { status: "success", graph: ranked[0].graph, errors: [], diagnostics: [], cacheKey };
  }

  const feasible: Array<{ graph: ElkNode; score: number[] }> = [];
  const failures: GraphLayoutDiagnostic[] = [];
  for (const seed of computed) {
    const errors: string[] = [];
    const graph = optimizeEnvironmentGraphLayout(structuredClone(seed.graph), errors, {
      minimumNodeSizes: seed.minimumNodeSizes,
    });
    const validation = validateEnvironmentLayout(request, graph);
    if (validation.length || errors.length) failures.push(...validation, ...routeDiagnostics(errors));
    else feasible.push({ graph, score: candidateQuality(graph, request.viewport, [], true) });
  }
  feasible.sort((a, b) => compareQuality(a.score, b.score));
  if (!feasible.length) return infeasibleResult(request, cacheKey, failures);
  return { status: "success", graph: feasible[0].graph, errors: [], diagnostics: [], cacheKey };
}

export async function calculateFallbackLayout(request: GraphLayoutRequest, error: unknown, cacheKey = graphLayoutCacheKey(request)): Promise<GraphLayoutResult> {
  const errors = [`ELK layout failed: ${error instanceof Error ? error.message : String(error)}`];
  const input = applyMeasuredSizes(structuredClone(request.candidates[0]), request.measuredNodeSizes);
  const minimumNodeSizes = measuredNodeSizes(input);
  let graph = fallbackElkLayout(input, request.viewport.width);
  if (request.mode === "environment") {
    try { graph = refineEnvironmentGraphLayout(graph, errors, false, { minimumNodeSizes }); }
    catch (refineError) {
      errors.push(`Fallback routing failed: ${refineError instanceof Error ? refineError.message : String(refineError)}`);
    }
  }
  if (request.mode === "project") return { status: "success", graph, errors: [], diagnostics: [], cacheKey };
  return infeasibleResult(request, cacheKey, [...validateEnvironmentLayout(request, graph), ...routeDiagnostics(errors)]);
}
