import { freePortEdgeTargets, MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import { geometryFor, indexGraph, initialPortOrders, nodePortOrderKey } from "../freePortCore/freePortGeometry.ts";
import type { FreePortNode as Node, FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";

// Collapse cycles before assigning depth. Only the condensation graph has a
// meaningful longest-path rank. Peers outside the frame cannot split a component.
export function componentLayers(nodes: Node[], outgoing: Map<Node, Set<Node>>) {
  const members = new Set(nodes);
  const discovery = new Map<Node, number>(), low = new Map<Node, number>();
  const stack: Node[] = [], active = new Set<Node>();
  const component = new Map<Node, number>(), groups: Node[][] = [];
  function visit(n: Node) {
    const order = discovery.size;
    discovery.set(n, order);
    low.set(n, order);
    active.add(n);
    stack.push(n);
    for (const next of outgoing.get(n)!) {
      if (!members.has(next)) continue;
      if (!discovery.has(next)) {
        visit(next);
        low.set(n, Math.min(low.get(n)!, low.get(next)!));
      } else if (active.has(next)) low.set(n, Math.min(low.get(n)!, discovery.get(next)!));
    }
    if (low.get(n) !== order) return;
    const group: Node[] = [];
    while (stack.length) {
      const item = stack.pop()!;
      active.delete(item);
      component.set(item, groups.length);
      group.push(item);
      if (item === n) break;
    }
    groups.push(group);
  }
  for (const n of nodes) if (!discovery.has(n)) visit(n);
  const depth = groups.map(() => 0);
  for (let i = groups.length - 1; i >= 0; i--) {
    for (const n of groups[i]) for (const next of outgoing.get(n)!) {
      const j = component.get(next);
      if (j !== undefined && j !== i) depth[j] = Math.max(depth[j], depth[i] + 1);
    }
  }
  const layers: Node[][] = [];
  for (const [i, group] of groups.entries()) (layers[depth[i]] ??= []).push(...group);
  return { layers, cyclic: groups.some(g => g.length > 1) };
}

export function* componentPlacements(graph: FreePortRoutedGraph, spacing: number, layers: Node[][], left: Node[], right: Node[]) {
  const index = indexGraph(graph, spacing);
  const owner = (p: string) => index.nodeByPort.get(p)!;
  const pairs = graph.edges.flatMap(e => freePortEdgeTargets(e).map(target => ({ source: e.sourcePortId, target, a: owner(e.sourcePortId), b: owner(target) })));
  const peers = new Map<string, Node[]>();
  for (const { source, target, a, b } of pairs) {
    peers.set(source, [...peers.get(source) ?? [], b]);
    peers.set(target, [a]);
  }
  const gap = MIN_NODE_GAP_FOR_ROUTING(spacing);
  for (const reverse of [false, true]) for (const margin of [3, 5, 7]) for (const orientation of [1, -1]) {
    const cols = [left, ...layers, right].map(col => [...col]);
    if (reverse) for (const col of cols.slice(1, -1)) col.reverse();
    const colOf = new Map(cols.flatMap((col, i) => col.map(n => [n, i] as const)));
    const positions: Record<string, PortPoint> = {};
    const sides: Record<string, FreePortSide> = {};
    const orders = initialPortOrders(graph);
    function stack(column: Node[], x: number, height: (n: Node) => number) {
      let y = -column.reduce((v, n) => v + height(n) + gap, -gap) / 2;
      for (const n of column) {
        positions[n.id] = { x, y: y + height(n) / 2 };
        y += height(n) + gap;
      }
    }
    let x = 0;
    for (const col of cols) {
      const width = Math.max(0, ...col.map(n => n.width));
      stack(col, x + width / 2, n => n.height);
      x += width + spacing * margin;
    }
    const y = (n: Node) => positions[n.id].y;
    const mean = (ns: Node[]) => ns.reduce((v, n) => v + y(n), 0) / Math.max(1, ns.length);
    for (const { source, target, a, b } of pairs) {
      const dx = colOf.get(b)! - colOf.get(a)!;
      const down = y(b) > y(a);
      sides[source] = (dx || (down ? orientation : -orientation)) > 0 ? "east" : "west";
      sides[target] = dx ? (dx > 0 ? "west" : "east") : down ? "north" : "south";
    }
    // Measure after allocating faces. Counting every input and output as a
    // separate row can more than double the space consumed by a hub.
    const boxes = geometryFor(graph, index, positions, orders, sides).bounds;
    for (const col of cols.slice(1, -1)) stack(col, positions[col[0].id].x, n => boxes[n.id].height);
    for (const col of [cols[0], cols.at(-1)!]) {
      if (!col.length) continue;
      const anchors = new Map(col.map(n => [n, mean(n.groups.flatMap(g => g.portIds.flatMap(p => peers.get(p) ?? [])))]));
      col.sort((a, b) => anchors.get(a)! - anchors.get(b)!);
      stack(col, positions[col[0].id].x, n => boxes[n.id].height);
    }
    for (const n of graph.nodes) {
      const keys = n.groups.filter(g => g.order === "variable").map(g => g.id);
      const shared = nodePortOrderKey(n.id);
      if (orders[shared]) keys.push(shared);
      for (const key of keys) orders[key].sort((a, b) => mean(peers.get(a) ?? []) - mean(peers.get(b) ?? []));
    }
    yield { positions, orders, sides };
  }
}
