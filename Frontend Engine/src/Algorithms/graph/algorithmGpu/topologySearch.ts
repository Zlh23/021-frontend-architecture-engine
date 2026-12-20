import { componentLayers, componentPlacements } from "./componentPlacement.ts";
import { freePortEdgeTargets, MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import { geometryFor, indexGraph, initialPortOrders, nodePortOrderKey } from "../freePortCore/freePortGeometry.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import type { FreePortNode, FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";
import { inferFreePortSides } from "./gpuFinalRouter.ts";

type Positions = Record<string, PortPoint>;
type Node = FreePortNode;

// Keep whole layers and folded chains in the search. Random perturbations almost
// never produce coincident rows, or move a whole column around a container.
export function* topologyPlacements(graph: FreePortRoutedGraph, spacing: number) {
  const index = indexGraph(graph, spacing);
  const owner = (port: string) => index.nodeByPort.get(port)!;
  const incoming = new Map(graph.nodes.map(n => [n, new Set<Node>()]));
  const outgoing = new Map(graph.nodes.map(n => [n, new Set<Node>()]));
  const ports = new Map<string, Node[]>();
  for (const edge of graph.edges) {
    const a = owner(edge.sourcePortId);
    const targets = freePortEdgeTargets(edge);
    ports.set(edge.sourcePortId, targets.map(owner));
    for (const target of targets) {
      const b = owner(target);
      ports.set(target, [a]);
      if (a === b) continue;
      incoming.get(b)!.add(a);
      outgoing.get(a)!.add(b);
    }
  }

  // Break a cycle at a node with few remaining predecessors. Each pass
  // removes one vertex, so back edges cannot inflate all subsequent ranks.
  const remaining = new Set(graph.nodes);
  const depth = new Map<Node, number>();
  const ordered: Node[] = [];
  while (remaining.size) {
    const counts = (n: Node) => [...incoming.get(n)!].filter(p => remaining.has(p)).length;
    const next = [...remaining].sort((a, b) => counts(a) - counts(b) ||
      outgoing.get(b)!.size - outgoing.get(a)!.size || a.id.localeCompare(b.id))[0];
    depth.set(next, 1 + Math.max(-1, ...[...incoming.get(next)!].map(p => depth.get(p) ?? -1)));
    ordered.push(next);
    remaining.delete(next);
  }
  const inner = ordered.filter(n => !graph.containerGroups?.length || n.containerGroupId);
  const outer = ordered.filter(n => !inner.includes(n));
  const layers = [...new Set(inner.map(n => depth.get(n)))].map(d => inner.filter(n => depth.get(n) === d));
  const patterns = [layers];
  for (const width of new Set([Math.ceil(inner.length / 2), inner.length, Math.ceil(Math.sqrt(inner.length)), 1])) {
    const columns: Node[][] = Array.from({ length: width }, () => []);
    inner.forEach((node, i) => columns[Math.floor(i / width) % 2 ? width - 1 - i % width : i % width].push(node));
    patterns.push(columns);
  }
  // Pack an intermediate layer between the sources it joins. This frees
  // vertical approach lanes above and below the receiving column.
  if (layers.length >= 3) {
    const [first, middle, ...tail] = layers;
    patterns.push([[first[0], ...middle, ...first.slice(1)], ...tail]);
  }
  const left = outer.filter(n => outgoing.get(n)!.size > incoming.get(n)!.size ||
    (outgoing.get(n)!.size === incoming.get(n)!.size && depth.get(n)! <= depth.get(inner[0])!));
  const right = outer.filter(n => !left.includes(n));
  const components = componentLayers(inner, outgoing);
  if (components.cyclic) yield* componentPlacements(graph, spacing, components.layers, left, right);
  const splits = [[left, right]];
  for (const node of outer) {
    const source = left.includes(node) ? left : right;
    const rest = source.filter(n => n !== node);
    splits.push(source === left ? [rest, [...right, node]] : [[...left, node], rest]);
  }
  const seen = new Set<string>();
  const gap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  // Interleave families so that a limited routing budget still sees each shape.
  for (let pass = 0; pass < 16; pass++) for (const pattern of patterns) {
    const [before, after] = splits[pass < 4 ? 0 : (pass - 3) % splits.length];
    const columns = [before, ...pattern, after].filter(c => c.length).map(c => [...c]);
    const positions: Positions = {};
    const gutter = gap + spacing * [2, 1, 4, 3][pass % 4];
    let x = 0;
    for (const column of columns) {
      const width = Math.max(...column.map(n => n.width));
      const height = column.reduce((h, n) => h + layoutNodeHeight(n) + gap, -gap);
      let y = -height / 2;
      for (const node of column) {
        positions[node.id] = { x: x + width / 2, y: y + layoutNodeHeight(node) / 2 };
        y += layoutNodeHeight(node) + gap;
      }
      x += width + gutter;
    }
    // Barycentric sweeps use links on both sides, including external peers.
    const neighbors = (n: Node) => [...incoming.get(n)!, ...outgoing.get(n)!];
    const meanY = (ns: Node[]) => ns.reduce((sum, n) => sum + positions[n.id].y, 0) / Math.max(1, ns.length);
    for (const column of [...columns, ...columns.slice().reverse()]) {
      const scores = new Map(column.map(n => [n, meanY(neighbors(n))]));
      column.sort((a, b) => scores.get(a)! - scores.get(b)!);
      let y = -column.reduce((h, n) => h + layoutNodeHeight(n) + gap, -gap) / 2;
      for (const n of column) {
        positions[n.id].y = y + layoutNodeHeight(n) / 2;
        y += layoutNodeHeight(n) + gap;
      }
    }
    if (pass % 4 === 3) {
      for (const column of columns) if (column.length > 1) {
        for (const n of column) positions[n.id].y *= -1;
        break;
      }
    }
    const key = JSON.stringify(graph.nodes.map(n => positions[n.id]));
    if (seen.has(key)) continue;
    seen.add(key);
    const orders = initialPortOrders(graph);
    const sides: Record<string, FreePortSide> = inferFreePortSides(graph, positions);
    for (const node of graph.nodes) {
      const sorted = (ids: string[]) => [...ids].sort((a, b) => meanY(ports.get(a) ?? []) - meanY(ports.get(b) ?? []));
      for (const group of node.groups) if (group.order === "variable") orders[group.id] = sorted(group.portIds);
      const shared = nodePortOrderKey(node.id);
      if (orders[shared]) orders[shared] = sorted(orders[shared]);
    }
    if (layers.length >= 3 && pattern === patterns.at(-1) && pass < 4) {
      const [head, ...tail] = pattern;
      const row = tail.flat();
      const start = Math.max(...head.map(n => positions[n.id].x + n.width / 2));
      for (const order of [row, [...row].reverse()]) {
        const line = { ...positions };
        let cursor = start + gutter;
        for (const n of order) {
          line[n.id] = { x: cursor + n.width / 2, y: 0 };
          cursor += n.width + gutter;
        }
        for (const n of after) line[n.id] = { x: cursor + n.width / 2, y: positions[n.id].y };
        const pointing = inferFreePortSides(graph, line);
        for (const n of [...head.slice(1, -1), ...order.slice(1), ...after]) {
          for (const g of n.groups) for (const port of g.portIds) {
            if (g.direction !== "input") continue;
            const peer = ports.get(port)?.[0];
            if (!peer) continue;
            const dy = line[peer.id].y - line[n.id].y;
            if (Math.abs(dy) > n.height / 2) pointing[port] = dy < 0 ? "north" : "south";
          }
        }
        yield { positions: line, orders, sides: pointing };
      }
    }
    // Start bundles on a shared row before routing. A parallel bundle can
    // otherwise require more lanes than the gap has room for.
    const geometry = geometryFor(graph, index, positions, orders, sides);
    const aligned = { ...positions };
    const moves = new Map<Node, Map<number, number>>();
    for (const edge of graph.edges) for (const target of freePortEdgeTargets(edge)) {
      const source = edge.sourcePortId;
      if (!["east", "west"].includes(sides[source]) || !["east", "west"].includes(sides[target])) continue;
      const a = owner(source), b = owner(target);
      const moving = a.containerGroupId ? b : a;
      if (moving.containerGroupId || a === b) continue;
      const delta = (geometry.ports[target].y - geometry.ports[source].y) * (moving === a ? 1 : -1);
      const votes = moves.get(moving) ?? new Map<number, number>();
      votes.set(delta, (votes.get(delta) ?? 0) + 1);
      moves.set(moving, votes);
    }
    for (const [node, votes] of moves) {
      const [delta] = [...votes].sort(([a, x], [b, y]) => y - x || Math.abs(a) - Math.abs(b))[0];
      const point = positions[node.id];
      aligned[node.id] = { ...point, y: point.y + delta };
    }
    if (Object.keys(aligned).some(id => aligned[id].y !== positions[id].y)) yield { positions: aligned, orders, sides };
    yield { positions, orders, sides };
  }
  // For a sparse path or cycle, follow the links around a two-row rectangle.
  // Rotate the seam so peers can fall outside either end of the group.
  if (ordered.length >= 4 && graph.edges.length <= ordered.length + 1) {
    const width = Math.ceil(ordered.length / 2);
    const pitch = Math.max(...ordered.map(n => n.width)) + gap + spacing;
    const height = Math.max(...ordered.map(layoutNodeHeight)) + gap + spacing * 2;
    const paths = new Set<string>();
    const singleTarget = graph.edges.every(edge => freePortEdgeTargets(edge).length === 1);
    let emitted = 0;
    for (const first of ordered.slice(0, 12)) {
      const chain = [first];
      const rest = new Set(ordered);
      rest.delete(first);
      while (rest.size) {
        const prev = chain.at(-1)!;
        const next = [...outgoing.get(prev)!, ...incoming.get(prev)!, ...rest].find(n => rest.has(n))!;
        rest.delete(next);
        chain.push(next);
      }
      for (let shift = 0; shift < Math.min(ordered.length, 12); shift++) {
        const order = chain.slice(shift).concat(chain.slice(0, shift));
        const key = JSON.stringify(order.map(n => n.id));
        if (paths.has(key)) continue;
        paths.add(key);
        const positions: Positions = {};
        order.forEach((n, i) => {
          positions[n.id] = { x: (i < width ? i : width * 2 - i - 1) * pitch, y: i < width ? 0 : height };
        });
        const xs = inner.map(n => positions[n.id].x);
        const ys = inner.map(n => positions[n.id].y);
        // A peer between two members must leave the frame. Keep its
        // horizontal slot so both adjacent links still follow the cycle.
        for (const node of outer) {
          const pt = positions[node.id];
          if (Math.min(...xs) <= pt.x && pt.x <= Math.max(...xs) &&
              Math.min(...ys) <= pt.y && pt.y <= Math.max(...ys)) pt.y += pt.y ? height : -height;
        }
        const sides = inferFreePortSides(graph, positions);
        yield { positions, orders: initialPortOrders(graph), sides };
        // At a fold the two horizontal stubs can share a turning column.
        // For reciprocal links, use opposite columns for the two directions.
        if (++emitted >= 24) return;
        if (!singleTarget) continue;
        const turns = { ...sides };
        for (const edge of graph.edges) {
          const a = owner(edge.sourcePortId);
          const pa = positions[a.id];
          for (const target of freePortEdgeTargets(edge)) {
            const b = owner(target), pb = positions[b.id];
            if (pa.x === pb.x && pa.y !== pb.y) {
              const outside = pa.x < pitch * (width - 1) / 2 ? "west" : "east";
              const side = outgoing.get(b)!.has(a) && pa.y > pb.y
                ? (outside === "west" ? "east" : "west") : outside;
              turns[edge.sourcePortId] = turns[target] = side;
            } else if (outgoing.get(b)!.has(a) && pa.x > pb.x) {
              turns[target] = "north";
            }
          }
        }
        yield { positions, orders: initialPortOrders(graph), sides: turns };
      }
    }
  }
}
