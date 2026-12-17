import { containerGroupBounds, geometryFor, indexGraph } from "../freePortCore/freePortGeometry.ts";
import { freePortEdgeTargets, MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import type { FreePortRoutedGraph } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";
import { evaluateRoutes, type CandidateGeometry as Layout } from "./gpuFinalRouter.ts";

// Variables are translations. Joining an endpoint to its node preserves the
// port offset; joining the ends of a track keeps the segment orthogonal.
export function compactTracks(
  graph: FreePortRoutedGraph,
  c: Layout,
  spacing: number,
  axis: "x" | "y",
  sign: number,
  tight?: { x: number; y: number },
) {
  const normal = axis === "x" ? "y" : "x",
    size = axis === "x" ? "width" : "height",
    depth = axis === "x" ? "height" : "width";
  const index = indexGraph(graph, spacing),
    parent = new Map<string, string>();
  function find(k: string): string {
    const p = parent.get(k);
    if (!p || p === k) return k;
    const root = find(p);
    parent.set(k, root);
    return root;
  }
  function join(a: string, b: string) {
    parent.set(find(a), find(b));
  }
  const objects: { key: string; start: number; end: number; lo: number; hi: number; node: boolean }[] = [];
  const boxes = c.geometry.bounds;
  for (const [id, b] of Object.entries(boxes)) {
    const start = sign * b[axis] - (sign < 0 ? b[size] : 0);
    objects.push({
      key: "n" + id,
      start,
      end: start + b[size],
      lo: b[normal],
      hi: b[normal] + b[depth],
      node: true,
    });
  }
  const vertices = new Map<string, number>();
  const links: { a: string; b: string; min: number }[] = [];
  const key = (id: string, p: PortPoint) => JSON.stringify([id, p.x, p.y]);
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  for (const r of c.routes) {
    const edge = edges.get(r.id)!;
    for (const port of [edge.sourcePortId, ...freePortEdgeTargets(edge)]) {
      const endpoint =
        port === edge.sourcePortId
          ? r.points[0]
          : (r.sections?.find((s) => s.targetPortId === port)?.points.at(-1) ?? r.points.at(-1)!);
      join(key(r.id, endpoint), "n" + index.nodeByPort.get(port)!.id);
    }
    for (const s of r.sections ?? [r]) {
      for (const [i, b] of s.points.entries()) {
        vertices.set(key(r.id, b), sign * b[axis]);
        const a = s.points[i - 1];
        if (!a) continue;
        const ka = key(r.id, a),
          kb = key(r.id, b);
        const delta = sign * (b[axis] - a[axis]);
        if (Math.abs(delta) < 1e-6) {
          join(ka, kb);
          objects.push({
            key: ka,
            start: sign * a[axis],
            end: sign * a[axis],
            lo: Math.min(a[normal], b[normal]),
            hi: Math.max(a[normal], b[normal]),
            node: false,
          });
        } else {
          links.push({
            a: delta > 0 ? ka : kb,
            b: delta > 0 ? kb : ka,
            min: Math.min(spacing, Math.abs(delta)) - Math.abs(delta),
          });
        }
      }
    }
  }
  // Only overlapping projections compete for a lane. Preserve pre-existing
  // short clearances at stubs and junctions, never introduce a smaller one.
  objects.sort((a, b) => a.start - b.start);
  for (const [i, b] of objects.entries())
    for (let j = 0; j < i; j++) {
      const a = objects[j];
      if (a.hi + spacing <= b.lo || b.hi + spacing <= a.lo || a.end > b.start) continue;
      const gap = a.node && b.node ? MIN_NODE_GAP_FOR_ROUTING(spacing) : spacing;
      links.push({ a: a.key, b: b.key, min: Math.min(0, gap - (b.start - a.end)) });
    }
  // A parallel track outside a container needs one clearance beyond the
  // frame, even if it does not overlap the node that supports that frame.
  for (const [id, frame] of Object.entries(c.groupBounds)) {
    const low = sign * frame[axis] - (sign < 0 ? frame[size] : 0),
      high = low + frame[size];
    const members = objects.filter(
      (o) => o.node && index.nodeById.get(o.key.slice(1))?.containerGroupId === id,
    );
    for (const o of objects) {
      if (o.end > low && o.start < high) continue;
      for (const m of members) {
        const [a, b] = o.end <= low ? [o, m] : [m, o];
        const header = axis === "y" && (sign > 0 ? b : a) === m ? 26 : 0;
        links.push({ a: a.key, b: b.key, min: Math.min(0, 2 * spacing + header - (b.start - a.end)) });
      }
    }
  }
  const shift = new Map<string, number>();
  const origin = objects[0].start;
  // Collinear escape points are not separate tracks, but still need a
  // translation variable or they pin a whole straight connection in place.
  for (const [id, v] of vertices) {
    const k = find(id);
    shift.set(k, Math.max(shift.get(k) ?? -Infinity, Math.min(0, origin - v)));
  }
  for (const o of objects) {
    const k = find(o.key);
    shift.set(k, Math.max(shift.get(k) ?? -Infinity, origin - o.start));
  }
  const constraints = links.map((l) => ({ ...l, a: find(l.a), b: find(l.b) })).filter((l) => l.a !== l.b);
  if (tight) {
    tight[axis] = new Set(
      constraints.filter((l) => l.min >= -0.001).map((l) => JSON.stringify([l.a, l.b])),
    ).size;
    return null;
  }
  // Edges have nonpositive weights, so cycles cannot amplify a translation.
  for (let pass = 0; pass <= constraints.length; pass++) {
    let changed = false;
    for (const { a, b, min } of constraints) {
      const value = (shift.get(a) ?? 0) + min;
      if (value > (shift.get(b) ?? 0) + 1e-6) {
        shift.set(b, value);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const move = (k: string, p: PortPoint) => ({ ...p, [axis]: p[axis] + sign * (shift.get(find(k)) ?? 0) });
  const positions = Object.fromEntries(
    Object.entries(c.positions).map(([id, p]) => [id, move("n" + id, p)]),
  );
  const geometry = geometryFor(graph, index, positions, c.portOrders, c.sides);
  const groups = containerGroupBounds(graph, geometry.bounds, spacing);
  const routes = c.routes.map((r) => {
    const translate = (p: PortPoint) => move(key(r.id, p), p);
    return {
      ...r,
      points: r.points.map(translate),
      sections: r.sections?.map((s) => ({ ...s, points: s.points.map(translate) })),
      junctions: r.junctions?.map(translate),
    };
  });
  for (const r of routes) {
    const e = edges.get(r.id)!;
    const aligned = (p: PortPoint, id: string) =>
      Math.hypot(p.x - geometry.ports[id].x, p.y - geometry.ports[id].y) < 0.001;
    if (!aligned(r.points[0], e.sourcePortId)) return null;
    for (const id of freePortEdgeTargets(e)) {
      const terminal = r.sections?.find((s) => s.targetPortId === id)?.points.at(-1) ?? r.points.at(-1)!;
      if (!aligned(terminal, id)) return null;
    }
  }
  return evaluateRoutes(graph, positions, spacing, c.portOrders, c.sides, geometry, groups, routes);
}
