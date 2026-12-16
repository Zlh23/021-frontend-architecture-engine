import { geometryFor, containerGroupBounds, indexGraph } from "../freePortCore/freePortGeometry.ts";
import { nodesPairwiseClearAt } from "../freePortCore/freePortRouteQuality.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";
import { MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import type { FreePortRoutedGraph } from "../freePortCore/freePortTypes.ts";
import { evaluateRoutes, routeGpuCandidateWithPortSides, type CandidateGeometry } from "./gpuFinalRouter.ts";

type Axis = "x" | "y";

// In sweep order the separation constraints form a DAG. Each block can go
// straight to the tightest lower bound imposed by its predecessors.
function pack(c: CandidateGeometry, axis: Axis, sign: number, gap: number, spacing: number) {
  const cross = axis === "x" ? "y" : "x";
  const size = axis === "x" ? "width" : "height";
  const depth = axis === "x" ? "height" : "width";
  const boxes = c.geometry.bounds;
  const start = (id: string) => sign * boxes[id][axis] - (sign < 0 ? boxes[id][size] : 0);
  const ids = Object.keys(boxes).sort((a,b) => start(a) - start(b));
  const positions = { ...c.positions };
  const ends = new Map<string, number>();
  for (const id of ids) {
    const box = boxes[id];
    let limit = start(ids[0]);
    for (const [other, end] of ends) {
      const b = boxes[other];
      if (box[cross] >= b[cross] + b[depth] + 2*spacing - 0.001 ||
          b[cross] >= box[cross] + box[depth] + 2*spacing - 0.001) continue;
      limit = Math.max(limit, end + gap);
    }
    const next = Math.min(start(id), limit);
    ends.set(id, next + box[size]);
    positions[id] = { ...positions[id], [axis]: positions[id][axis] + sign*(next - start(id)) };
  }
  return positions;
}

export function tighten(graph: FreePortRoutedGraph, seed: CandidateGeometry, spacing: number,
  rank: (c: CandidateGeometry, spacing: number) => number, limit: number, stop: () => boolean) {
  let current = seed, evaluated = 0;
  for (const clearance of [spacing, 2*spacing]) for (const axis of ["y","x"] as const) {
    if (evaluated >= limit || stop()) break;
    evaluated++;
    const trial = squeeze(graph,current,spacing,axis,clearance);
    if (trial?.hard.ok && trial.routesClearOfNodes && rank(trial,spacing) < rank(current,spacing)) current = trial;
  }
  const seen = new Set<string>();
  while (evaluated < limit && !stop()) {
    let best = current;
    for (const extra of [0, 1, 2, 4]) for (const axis of ["y","x"] as const) for (const sign of [1,-1]) {
      const target = pack(current, axis, sign, MIN_NODE_GAP_FOR_ROUTING(spacing) + extra*spacing, spacing);
      for (const fraction of [1, 0.75, 0.5]) {
        if (evaluated >= limit || stop()) return {candidate: best, evaluated};
        const points = { ...current.positions };
        let movement = 0;
        for (const [id,p] of Object.entries(target)) {
          const delta = (p[axis] - points[id][axis])*fraction;
          movement = Math.max(movement, Math.abs(delta));
          points[id] = {...points[id], [axis]: points[id][axis] + delta};
        }
        const key = JSON.stringify(points);
        if (movement < 0.01 || seen.has(key)) continue;
        seen.add(key);
        evaluated++;
        const trial = routeGpuCandidateWithPortSides(graph, points, spacing, current.portOrders, current.sides);
        if (trial?.hard.ok && trial.nodesOutsideGroups && trial.routesClearOfNodes && rank(trial,spacing) < rank(best,spacing)) best = trial;
      }
    }
    if (best === current) break;
    current = best;
  }
  return {candidate: current, evaluated};
}

// Remove slack from every empty coordinate interval simultaneously. Translating
// each rigid node and all route vertices with the same monotone map preserves
// endpoint incidence, including shared fanout segments and their junctions.
function squeeze(graph: FreePortRoutedGraph, c: CandidateGeometry, spacing: number, axis: Axis, clearance: number) {
  const size = axis === "x" ? "width" : "height";
  const boxes = Object.values(c.geometry.bounds);
  const coords = new Set<number>();
  for (const b of [...boxes,...Object.values(c.groupBounds)]) {
    coords.add(b[axis]);
    coords.add(b[axis]+b[size]);
  }
  for (const route of c.routes) {
    for (const p of route.junctions ?? []) coords.add(p[axis]);
    for (const section of [route, ...(route.sections ?? [])]) for (const p of section.points) coords.add(p[axis]);
  }
  const sorted = [...coords].sort((a,b) => a-b);
  const offsets = new Map<number,number>();
  let saved = 0;
  for (const [i,v] of sorted.entries()) {
    const prev = sorted[i-1];
    if (i && !boxes.some(b => b[axis] < v && b[axis]+b[size] > prev)) {
      saved += Math.max(0, v-prev-clearance);
    }
    offsets.set(v,saved);
  }
  if (saved < 0.01) return null;
  const positions = {...c.positions};
  for (const [id,p] of Object.entries(positions)) {
    positions[id] = {...p,[axis]:p[axis]-offsets.get(c.geometry.bounds[id][axis])!};
  }
  const geometry = geometryFor(graph,indexGraph(graph,spacing),positions,c.portOrders,c.sides);
  if (!nodesPairwiseClearAt(graph,positions,spacing,geometry.bounds)) return null;
  const groups = containerGroupBounds(graph,geometry.bounds,spacing);
  const shift = (p: PortPoint) => ({...p,[axis]:p[axis]-offsets.get(p[axis])!});
  const routes = c.routes.map(r => ({...r,points:r.points.map(shift),junctions:r.junctions?.map(shift),
    sections:r.sections?.map(s => ({...s,points:s.points.map(shift)}))}));
  return evaluateRoutes(graph,positions,spacing,c.portOrders,c.sides,geometry,groups,routes);
}
