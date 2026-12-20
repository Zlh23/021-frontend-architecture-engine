import { indexGraph, nodePortOrderKey } from "../freePortCore/freePortGeometry.ts";
import {
  FREE_PORT_VERTICAL_PITCH,
  freePortEdgeTargets,
  MIN_NODE_GAP_FOR_ROUTING,
} from "../freePortCore/freePortGraph.ts";
import type { FreePortRoutedGraph } from "../freePortCore/freePortTypes.ts";
import {
  inferFreePortSides,
  routeGpuCandidateWithPortSides,
  type CandidateGeometry as Layout,
} from "./gpuFinalRouter.ts";

type Axis = "x" | "y";
type Metrics = { width: number; height: number; area: number };
type Entry = { layout: Layout; costs: number[]; score: number };

export function viewportCost(width: number, height: number) {
  return Math.max(1, width / 720, height / 360) - 1;
}

// Preserve extremes as well as the best compromise. Only fully routed states
// enter the archive, including states which were never published to the UI.
export function layoutArchive(measure: (layout: Layout) => Metrics, score: (layout: Layout) => number) {
  let entries: Entry[] = [];
  // Keep one representative per pair of axis orders even when its current
  // routing is dominated. These are independent restart points for ALNS.
  const distinct=new Map<string,Entry>();
  const dominates = (a: Entry, b: Entry) => a.costs.every((v, i) => v <= b.costs[i]);
  function add(layout: Layout | null) {
    if (!layout?.hard.ok || !layout.nodesOutsideGroups || !layout.routesClearOfNodes) return;
    const f = measure(layout);
    const item = {
      layout,
      score: score(layout),
      costs: [layout.crossings, viewportCost(f.width, f.height), f.area, layout.length + 52 * layout.bends],
    };
    const signature=JSON.stringify((["x","y"] as const).map(axis=>
       Object.keys(layout.positions).sort((a,b)=>layout.positions[a][axis]-layout.positions[b][axis])));
    if((distinct.get(signature)?.score??Infinity)>item.score)distinct.set(signature,item);
    // Keep a broad structural beam, including temporarily worse crossing
    // layouts. A compact, low-crossing arrangement may require several
    // coordinated moves, so pruning every state dominated on today's score
    // recreates the same local optimum the beam is meant to escape.
    if(distinct.size>128)distinct.delete(distinct.keys().next().value!);
    if (entries.some((e) => dominates(e, item))) return;
    entries = [...entries.filter((e) => !dominates(item, e)), item].sort((a, b) => a.score - b.score);
    if (entries.length > 8) {
      const keep = new Set([entries[0]]);
      for (const i of item.costs.keys())
        keep.add(entries.reduce((a, b) => (a.costs[i] <= b.costs[i] ? a : b)));
      entries = [...new Set([...keep, ...entries])].slice(0, 8);
    }
  }
  return { add, states: () => entries.map((e) => e.layout), diverse:()=>[...distinct.values()].map(e=>e.layout) };
}

// Fix a relative separation axis for each pair, then solve the resulting two
// acyclic systems by longest paths. Unrelated projections can share space.
function compact(
  graph: FreePortRoutedGraph,
  base: Layout,
  slots: Layout["positions"],
  spacing: number,
  reserve: boolean,
  reverse: boolean,
) {
  const ids = graph.nodes.map((n) => n.id);
  const groups = new Map(graph.nodes.map((n) => [n.id, n.containerGroupId]));
  const boxes = base.geometry.bounds;
  const gap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  const size = (i: string, a: Axis) => (a === "x" ? boxes[i].width : boxes[i].height);
  const slack = (i: string, j: string, a: Axis) =>
    Math.abs(slots[i][a] - slots[j][a]) - (size(i, a) + size(j, a)) / 2;
  const constraints: Record<Axis, Map<string, [string, number][]>> = { x: new Map(), y: new Map() };
  const tracks = { x: new Set<number>(), y: new Set<number>() };
  if (reserve)
    for (const route of base.routes)
      for (const section of route.sections ?? [route]) {
        section.points.slice(1).forEach((p, k) => {
          const q = section.points[k];
          if (p.x === q.x) tracks.x.add(p.x);
          if (p.y === q.y) tracks.y.add(p.y);
        });
      }
  const sign = reverse ? -1 : 1;
  for (const [k, i] of ids.entries())
    for (const j of ids.slice(k + 1)) {
      const external = groups.get(i) !== groups.get(j);
      const axis = external || slack(i, j, "x") > slack(i, j, "y") ? "x" : "y";
      const [a, b] = sign * (slots[i][axis] - slots[j][axis]) <= 0 ? [i, j] : [j, i];
      const lo = Math.min(slots[i][axis], slots[j][axis]);
      const hi = Math.max(slots[i][axis], slots[j][axis]);
      const lanes = [...tracks[axis]].filter(
        (v) =>
          v > lo + size(slots[i][axis] === lo ? i : j, axis) / 2 &&
          v < hi - size(slots[i][axis] === hi ? i : j, axis) / 2,
      ).length;
      const distance =
        (size(i, axis) + size(j, axis)) / 2 + gap + spacing * (Number(external) + Math.max(0, lanes - 1));
      const edges = constraints[axis].get(b) ?? [];
      edges.push([a, distance]);
      constraints[axis].set(b, edges);
    }
  const result = structuredClone(slots);
  for (const axis of ["x", "y"] as const) {
    const sorted = [...ids].sort((i, j) => sign * (slots[i][axis] - slots[j][axis]));
    const origin = Math.min(...ids.map((i) => sign * slots[i][axis] - size(i, axis) / 2));
    for (const id of sorted) {
      const pred = constraints[axis].get(id) ?? [];
      result[id][axis] =
        sign * Math.max(origin + size(id, axis) / 2, ...pred.map(([p, d]) => sign * result[p][axis] + d));
    }
  }
  return result;
}

type Conflict = { portsA: string[]; portsB: string[] };
export function searchNeighborhoods(
  graph: FreePortRoutedGraph,
  spacing: number,
  archive: ReturnType<typeof layoutArchive>,
  conflicts: (layout: Layout) => Conflict[],
  accept: (layout: Layout) => void,
  stop: () => boolean,
  limit: number,
) {
  const index = indexGraph(graph, spacing);
  const owner = (p: string) => index.nodeByPort.get(p)!.id;
  const peers = new Map<string, string[]>();
  for (const e of graph.edges) {
    peers.set(e.sourcePortId, freePortEdgeTargets(e).map(owner));
    for (const p of freePortEdgeTargets(e)) peers.set(p, [owner(e.sourcePortId)]);
  }
  const seen = new Set<string>();
  let checked = 0;
  for (let round = 0; round < 6 && !stop(); round++) {
    const states = archive.states();
    const conflictsByState = new Map(states.map((s) => [s, conflicts(s)]));
    for (let step = 0; step < 16; step++)
      for (const base of states) {
        if (stop() || checked >= limit) return checked;
        const pairs = conflictsByState.get(base)!;
        const pair = pairs.length ? pairs[(round + Math.floor(step / 4)) % pairs.length] : null;
        const affected = new Set(
          pair ? [...pair.portsA, ...pair.portsB].map(owner) : Object.keys(base.positions),
        );
        const movable = graph.nodes.filter((n) => affected.has(n.id));
        if (!movable.length) continue;
        const slots = structuredClone(base.positions);
        const pivot = movable[(round + Math.floor(step / 2)) % movable.length];
        const others = graph.nodes.filter(
          (n) => n !== pivot && n.containerGroupId === pivot.containerGroupId,
        );
        const peer = others[(round + step) % others.length];
        if (peer && step >= 4) {
          const a = slots[pivot.id],
            b = slots[peer.id];
          if (step < 8) [slots[pivot.id], slots[peer.id]] = [b, a];
          else {
            // Reinsert a conflicting node beside its neighbor, allowing other
            // nodes to move as a block when their old separation becomes invalid.
            const axis = step < 12 ? "x" : "y";
            const box = base.geometry.bounds[peer.id];
            const span = axis === "x" ? box.width : box.height;
            slots[pivot.id] = { ...b, [axis]: b[axis] + (step % 2 ? -1 : 1) * (span + 2 * spacing) };
          }
        }
        const positions = compact(graph, base, slots, spacing, step % 2 === 0, (step + round) % 4 >= 2);
        const sides = { ...base.sides };
        const inferred = inferFreePortSides(graph, positions);
        const orders = structuredClone(base.portOrders);
        for (const n of movable) {
          for (const g of n.groups) {
            if (round % 2 || step >= 4) for (const id of g.portIds) sides[id] = inferred[id];
            if (g.order !== "variable") continue;
            const sorted = [...g.portIds].sort((a, b) => {
              const axis = sides[a] === "north" || sides[a] === "south" ? "x" : "y";
              const mean = (p: string) => {
                const ids = peers.get(p) ?? [];
                return ids.reduce((sum, id) => sum + positions[id][axis], 0) / Math.max(1, ids.length);
              };
              return sides[a].localeCompare(sides[b]) || mean(a) - mean(b);
            });
            orders[g.id] = sorted;
            const key = nodePortOrderKey(n.id);
            let k = 0;
            if (orders[key])
              orders[key] = orders[key].map((id) => (g.portIds.includes(id) ? sorted[k++] : id));
          }
        }
        const key = JSON.stringify([positions, sides, orders]);
        if (seen.has(key)) continue;
        seen.add(key);
        checked++;
        const trial = routeGpuCandidateWithPortSides(
          graph,
          positions,
          spacing,
          orders,
          sides,
          undefined,
          1,
          {},
          undefined,
          true,
        );
        if (!trial?.hard.ok || !trial.nodesOutsideGroups || !trial.routesClearOfNodes) continue;
        archive.add(trial);
        accept(trial);
      }
  }
  return checked;
}

// Stack shared providers above a row of receivers. Alternating trunks on
// opposite sides frees the middle for a provider which also consumes inputs.
export function* fanoutBanks(graph: FreePortRoutedGraph, spacing: number) {
  const index = indexGraph(graph, spacing);
  const owner = (p: string) => index.nodeByPort.get(p)!;
  const inner = graph.nodes.filter((n) => !graph.containerGroups?.length || n.containerGroupId);
  const outer = graph.nodes.filter((n) => !inner.includes(n));
  const outgoing = (n: (typeof inner)[number]) => graph.edges.filter((e) => owner(e.sourcePortId) === n);
  const degree = (n: (typeof inner)[number]) =>
    outgoing(n)
      .flatMap(freePortEdgeTargets)
      .filter((p) => inner.includes(owner(p))).length;
  const providers = inner.filter((n) => degree(n) > 0).sort((a, b) => degree(b) - degree(a));
  const sinks = inner.filter((n) => !degree(n));
  if (
    providers.length < 2 ||
    sinks.length < 2 ||
    !graph.edges.some((e) => freePortEdgeTargets(e).length > 1)
  )
    return;
  const gap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  for (let trial = 0; trial < 64; trial++) {
    const positions: Layout["positions"] = {};
    const row = trial & 1 ? [...sinks].reverse() : sinks;
    let x = 0;
    for (const n of row) {
      positions[n.id] = { x: x + n.width / 2, y: 0 };
      x += n.width + gap + spacing * ((trial & 32 ? 8 : 6) + ((trial >> 1) % 3));
    }
    const last = row.at(-1)!;
    positions[last.id].y = -gap;
    let y = -gap - Math.max(...row.map((n) => n.height)) / 2;
    for (const [k, n] of [...providers].reverse().entries()) {
      const offset = k === 1 ? n.width / 2 + spacing : spacing * (k === 0 ? 3 : 2);
      const left = k === 0;
      if (k === 1 && trial & 16) y += gap;
      y -= gap + (k === 0 ? spacing * (1 + (Math.floor(trial / 4) % 3)) : 0) + n.height / 2;
      positions[n.id] = { x: left ? positions[row[0].id].x + offset : positions[last.id].x - offset, y };
      y -= n.height / 2;
    }
    const min = Math.min(...inner.map((n) => positions[n.id].x - n.width / 2));
    const max = Math.max(...inner.map((n) => positions[n.id].x + n.width / 2));
    const counts = [0, 0];
    for (const n of outer) {
      const left = outgoing(n).length > 0;
      const pad = gap + spacing * (left ? 1 : 2 + ((trial >> 2) % 2)) + n.width / 2;
      positions[n.id] = {
        x: left ? min - pad : max + pad,
        y:
          (left ? positions[providers.at(-1)!.id].y : -gap - FREE_PORT_VERTICAL_PITCH / 2) +
          counts[Number(left)]++ * (n.height + gap),
      };
    }
    const sides = inferFreePortSides(graph, positions);
    const sourceRank = new Map<string, number>();
    const sourceX = new Map<string, number>();
    for (const e of graph.edges) {
      const n = owner(e.sourcePortId),
        targets = freePortEdgeTargets(e);
      if (targets.length > 1 && providers.includes(n)) {
        const i = providers.indexOf(n);
        sides[e.sourcePortId] = i === 0 ? "west" : "east";
      }
      for (const p of targets) {
        const b = owner(p);
        if (inner.includes(n) && inner.includes(b))
          sides[p] = positions[n.id].y < positions[b.id].y ? "north" : "south";
        else if (outer.includes(n)) sides[p] = "west";
        else if (outer.includes(b))
          sides[p] = n === row[0] ? "south" : n === providers[0] ? "north" : "west";
        sourceRank.set(p, providers.indexOf(n));
        sourceX.set(p, n === providers[0] ? Infinity : positions[n.id].x);
      }
    }
    const orders: Layout["portOrders"] = {};
    for (const n of inner)
      for (const g of n.groups)
        if (g.order === "variable" && g.direction === "output") {
          const priority = (p: string) =>
            n !== providers[0] && sides[p] === "west"
              ? -1
              : graph.edges.some((e) => e.sourcePortId === p && freePortEdgeTargets(e).length > 1)
                ? 1
                : 0;
          orders[g.id] = [...g.portIds].sort((a, b) => priority(a) - priority(b));
        }
    for (const n of inner)
      for (const g of n.groups)
        if (g.order === "variable" && g.direction === "input") {
          orders[g.id] = [...g.portIds].sort((a, b) => sourceRank.get(a)! - sourceRank.get(b)!);
          if (n === last) orders[g.id].sort((a, b) => (sourceX.get(a) ?? 0) - (sourceX.get(b) ?? 0));

          if (n.groups.every((g) => g.order === "variable"))
            orders[nodePortOrderKey(n.id)] = n.groups.flatMap((h) => orders[h.id] ?? h.portIds);
        }
    yield { positions, sides, orders };
  }
}
