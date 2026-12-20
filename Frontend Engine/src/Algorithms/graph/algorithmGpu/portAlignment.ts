import { freePortEdgeTargets } from "../freePortCore/freePortGraph.ts";
import { geometryFor, indexGraph } from "../freePortCore/freePortGeometry.ts";
import type { FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";
import { routeGpuCandidateWithPortSides, type CandidateGeometry } from "./gpuFinalRouter.ts";

type Axis = "x" | "y";
const transverse = (side: FreePortSide): Axis =>
  side === "east" || side === "west" ? "y" : "x";

// A fractional displacement can introduce two bends. Search exact port coordinates
// that a shrinking step size is unlikely to hit, including each leaf of a fanout.
function* alignmentMoves(graph: FreePortRoutedGraph, candidate: CandidateGeometry, spacing: number) {
  const index = indexGraph(graph, spacing);
  const { nodeByPort } = index;
  const { ports, sides } = candidate.geometry;
  const moves = new Map<string, { id: string; axis: Axis; delta: number; votes: number }>();
  function propose(id: string, axis: Axis, delta: number) {
    if (Math.abs(delta) < 0.01) return;
    const key = JSON.stringify([id, axis, delta.toFixed(3)]);
    const move = moves.get(key);
    if (move) move.votes++;
    else moves.set(key, { id, axis, delta, votes: 1 });
  }
  for (const edge of graph.edges) {
    const source = edge.sourcePortId;
    const a = nodeByPort.get(source)!;
    for (const target of freePortEdgeTargets(edge)) {
      const b = nodeByPort.get(target)!;
      if (a === b) continue;
      const axis = transverse(sides[source]);
      if (axis === transverse(sides[target])) {
        const delta = ports[target][axis] - ports[source][axis];
        propose(a.id, axis, delta);
        propose(b.id, axis, -delta);
      }
      // Also straighten near-aligned rows and columns of connected nodes.
      for (const coord of ["x", "y"] as const) {
        const delta = candidate.positions[b.id][coord] - candidate.positions[a.id][coord];
        if (Math.abs(delta) <= spacing * 2) {
          propose(a.id, coord, delta);
          propose(b.id, coord, -delta);
        }
      }
    }
  }
  // A branch can turn at a lane far away from its source. Snap the terminal
  // to the actual approach lane, not only to the original source port.
  const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
  for (const route of candidate.routes) {
    const edge = edgeById.get(route.id)!;
    const branches = route.sections?.filter(section => section.role === "branch")
      ?? [{ targetPortId: edge.targetPortId, points: route.points }];
    for (const { targetPortId, points } of branches) {
      if (!targetPortId) continue;
      const id = nodeByPort.get(targetPortId)!.id;
      const axis = transverse(sides[targetPortId]);
      const end = points.at(-1)!;
      const previous = points.slice(0, -1).reverse().find(p => Math.abs(p[axis] - end[axis]) >= .01);
      if (previous && Math.abs(previous[axis] - end[axis]) <= spacing * 2) {
        propose(id, axis, previous[axis] - end[axis]);
      }
    }
  }
  for (const move of [...moves.values()].sort((a, b) => b.votes - a.votes || Math.abs(a.delta) - Math.abs(b.delta))) {
    yield { ...move, sides: candidate.sides };
  }

  // When the source and target are diagonally offset, approach the target
  // from above/below instead of wrapping around it to reach the opposite face.
  for (const edge of graph.edges) {
    const a = nodeByPort.get(edge.sourcePortId)!;
    for (const target of freePortEdgeTargets(edge)) {
      const b = nodeByPort.get(target)!;
      if (a === b) continue;
      const dy = ports[edge.sourcePortId].y - candidate.positions[b.id].y;
      const next: FreePortSide = dy < 0 ? "north" : "south";
      if (next !== sides[target] && Math.abs(dy) > candidate.geometry.bounds[b.id].height / 2) {
        yield { id: b.id, axis: "y" as const, delta: 0, sides: { ...candidate.sides, [target]: next } };
      }
    }
  }
  // Moving a port to the facing side changes the order offsets on both nodes.
  // Measure again before proposing a straight run. Route the entire tree even
  // when only one of its leaves suggested the new trunk direction.
  for (const edge of graph.edges) {
    const source = edge.sourcePortId;
    const a = nodeByPort.get(source)!;
    for (const target of freePortEdgeTargets(edge)) {
      const b = nodeByPort.get(target)!;
      if (a === b) continue;
      const left = candidate.geometry.bounds[a.id], right = candidate.geometry.bounds[b.id];
      const forward = left.x + left.width <= right.x;
      if (!forward && right.x + right.width > left.x) continue;
      const sourceSide = forward ? "east" : "west";
      const targetSide = forward ? "west" : "east";
      if (sides[source] === sourceSide && sides[target] === targetSide) continue;
      const facing: Record<string, FreePortSide> = { ...candidate.sides, [source]: sourceSide, [target]: targetSide };
      const measured = geometryFor(graph, index, candidate.positions, candidate.portOrders, facing);
      const delta = measured.ports[target].y - measured.ports[source].y;
      yield { id: a.id, axis: "y" as const, delta: 0, sides: facing };
      if (Math.abs(delta) >= 0.01) {
        yield { id: a.id, axis: "y" as const, delta, sides: facing };
        yield { id: b.id, axis: "y" as const, delta: -delta, sides: facing };
      }
    }
  }
}

export function refinePortAlignment(
  graph: FreePortRoutedGraph, seed: CandidateGeometry, spacing: number,
  score: (candidate: CandidateGeometry) => number, limit: number, shouldStop: () => boolean,
) {
  let current = seed, evaluated = 0;
  // Recompute all proposals after a move. Offsets can change when a node
  // changes sides, and combining independently valid moves can break clearance.
  for (let round = 0; round < 4 && evaluated < limit && !shouldStop(); round++) {
    let best = current;
    for (const { id, axis, delta, sides } of alignmentMoves(graph, current, spacing)) {
      if (evaluated >= limit || shouldStop()) break;
      const point = current.positions[id];
      const moved: PortPoint = { ...point, [axis]: point[axis] + delta };
      const positions = { ...current.positions, [id]: moved };
      evaluated++;
      const trial = routeGpuCandidateWithPortSides(graph, positions, spacing, current.portOrders, sides);
      if (!trial?.hard.ok || !trial.routesClearOfNodes || !trial.nodesOutsideGroups) continue;
      if (trial.crossings > current.crossings || trial.bends > current.bends) continue;
      if (score(trial) < score(best)) best = trial;
    }
    if (best === current) break;
    current = best;
  }
  return { candidate: current, evaluated };
}
