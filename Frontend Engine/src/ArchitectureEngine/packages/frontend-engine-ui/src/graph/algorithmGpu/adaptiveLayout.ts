import { freePortEdgeTargets, MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import { indexGraph } from "../freePortCore/freePortGeometry.ts";
import type { FreePortRoutedGraph } from "../freePortCore/freePortTypes.ts";
import {
  inferFreePortSides,
  routeGpuCandidateWithSides,
  type RoutingContext,
  type CandidateGeometry as Layout,
} from "./gpuFinalRouter.ts";
import { compactTracks } from "./jointCompaction.ts";
import type { layoutArchive } from "./structuralSearch.ts";

type Pair = { edgeA: string; edgeB: string };
type Op = "swap" | "insert" | "reverse" | "negotiate" | "compress";
export function diagnostics() {
  return {
    tight: { x: 0, y: 0 },
    reused: 0,
    structures: 0,
    rounds: 0,
    stop: "",
    remaining: [] as string[],
    blocked: {} as Record<string, number>,
    operators: Object.fromEntries(
      ["swap", "insert", "reverse", "negotiate", "compress"].map((k) => [k, { attempts: 0, wins: 0 }]),
    ) as Record<Op, { attempts: number; wins: number }>,
  };
}
type Stats = ReturnType<typeof diagnostics>;

// Same order in both permutations means horizontal precedence, opposite
// order means vertical precedence. Both DAGs use the first topological order.
function decode(
  graph: FreePortRoutedGraph,
  first: string[],
  second: string[],
  spacing: number,
  base?: Layout,
) {
  const rank = new Map(second.map((id, i) => [id, i])),
    nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const w = (id: string) => nodes.get(id)!.width / 2;
  const h = (id: string) => (base?.geometry.bounds[id].height ?? layoutNodeHeight(nodes.get(id)!)) / 2;
  const result: Layout["positions"] = {};
  for (const [i, id] of first.entries()) {
    const p = (result[id] = { x: w(id), y: h(id) });
    for (let j = 0; j < i; j++) {
      const other = first[j],
        q = result[other];
      const boundary = nodes.get(other)!.containerGroupId !== nodes.get(id)!.containerGroupId;
      const gap = MIN_NODE_GAP_FOR_ROUTING(spacing) + (boundary ? 2 * spacing : 0);
      if (rank.get(other)! < rank.get(id)!) p.x = Math.max(p.x, q.x + w(other) + gap + w(id));
      else p.y = Math.max(p.y, q.y + h(other) + gap + h(id) + (boundary ? 26 : 0));
    }
  }
  return result;
}

export function* sequenceSeeds(graph: FreePortRoutedGraph, spacing: number) {
  const index = indexGraph(graph, spacing);
  const degree = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) {
    const a = index.nodeByPort.get(e.sourcePortId)!.id;
    for (const t of freePortEdgeTargets(e)) {
      const b = index.nodeByPort.get(t)!.id;
      degree.set(a, degree.get(a)! + 1);
      degree.set(b, degree.get(b)! - 1);
    }
  }
  const order = graph.nodes.map((n) => n.id).sort((a, b) => degree.get(b)! - degree.get(a)!);
  const seen = new Set<string>();
  for (let width = 1; width <= order.length; width++) {
    const second: string[] = [];
    for (let i = 0; i < order.length; i += width) second.unshift(...order.slice(i, i + width));
    const key = JSON.stringify(second);
    if (seen.has(key)) continue;
    seen.add(key);
    yield decode(graph, order, second, spacing);
  }
}

function perturb(
  graph: FreePortRoutedGraph,
  c: Layout,
  spacing: number,
  op: Op,
  step: number,
  focus?: string,
) {
  const pos = c.positions;
  const sorted = (sign: number) =>
    Object.keys(pos).sort((a, b) => pos[a].x - pos[b].x + sign * (pos[a].y - pos[b].y));
  const a = sorted(1),
    b = sorted(-1),
    order = step % 2 ? a : b;
  const i = focus ? order.indexOf(focus) : step % order.length;
  const j = (i + 1 + (Math.floor(step / 2) % Math.max(1, order.length - 1))) % order.length;
  if (op === "swap") [order[i], order[j]] = [order[j], order[i]];
  if (op === "insert") order.splice(j, 0, ...order.splice(i, 1));
  if (op === "reverse") {
    const lo = Math.min(i, j),
      n = Math.abs(i - j) + 1;
    order.splice(lo, n, ...order.slice(lo, lo + n).reverse());
  }
  return decode(graph, a, b, spacing, c);
}

// Intermediate routes may violate spacing. Release the users of the
// congested tracks and keep a cumulative price, including failed iterations.
export function negotiate(
  graph: FreePortRoutedGraph,
  initial: Layout,
  spacing: number,
  stats: Stats,
  stop: () => boolean,
) {
  let base = initial;
  const history: RoutingContext["history"] = [];
  for (let k = 0; k < 3 && !stop() && base.laneViolationRoutes.length; k++) {
    const ids = base.laneViolationRoutes;
    const release = new Set(k === 2 ? ids : [ids[k % ids.length]]);
    for (const r of base.routes)
      if (ids.includes(r.id))
        for (const section of r.sections ?? [r]) {
          for (let i = 1; i < section.points.length; i++)
            history.push({ routeId: r.id, a: section.points[i - 1], b: section.points[i] });
        }
    const ctx = { base, release, history, reused: 0 };
    const next = routeGpuCandidateWithSides(
      graph,
      base.positions,
      spacing,
      base.sides,
      base.portOrders,
      [...release],
      k,
      undefined,
      {},
      true,
      ctx,
    );
    stats.rounds++;
    stats.reused += ctx.reused;
    if (next) base = next;
    if (base.hard.ok && base.nodesOutsideGroups && base.routesClearOfNodes) return base;
  }
  return null;
}

export function optimizeJoint(
  graph: FreePortRoutedGraph,
  spacing: number,
  archive: ReturnType<typeof layoutArchive>,
  getBest: () => Layout,
  conflicts: (c: Layout) => Pair[],
  score: (c: Layout) => number,
  publish: (c: Layout, stage: string) => void,
  stop: () => boolean,
  stats: Stats,
) {
  const seen = new Set<string>(),
    index = indexGraph(graph, spacing);
  const history = new WeakMap<Layout, RoutingContext["history"]>();
  const operators = Object.keys(stats.operators) as Op[];
  const count = (reason: string) => (stats.blocked[reason] = (stats.blocked[reason] ?? 0) + 1);
  let checked = 0,
    stale = 0;
  const cache = new WeakMap<Layout, Pair[]>();
  const pairs = (c: Layout) => {
    if (!cache.has(c)) cache.set(c, conflicts(c));
    return cache.get(c)!;
  };
  for (let t = 0; t < 64 && !stop(); t++) {
    const champion = getBest(),
      states = archive.diverse();
    const merit = (op: Op) => {
      const { attempts, wins } = stats.operators[op];
      if (!attempts) return Infinity;
      const prior = op === "compress" ? 1.6 : op === "negotiate" && champion.crossings ? 1.4 : 1;
      return prior * (wins / attempts + Math.sqrt((2 * Math.log(t + 1)) / attempts));
    };
    const op = operators
      .filter((k) => k !== "negotiate" || champion.crossings)
      .sort((a, b) => merit(b) - merit(a))[0];
    const record = stats.operators[op],
      step = record.attempts++;
    const base =
      op === "negotiate" || step % 3 !== 2 ? champion : states[Math.floor(step / 3) % states.length];
    const hits = pairs(base),
      pair = hits[Math.floor(step / 2) % hits.length];
    let trial: Layout | null = null;
    if (op === "compress") {
      trial = compactTracks(graph, base, spacing, step % 2 ? "y" : "x", step % 4 < 2 ? 1 : -1);
    } else {
      const release = new Set<string>();
      let positions = base.positions,
        sides = base.sides;
      const prices = history.get(base) ?? [];
      const conflict = pair ? [pair.edgeA, pair.edgeB] : [];
      if (op === "negotiate") {
        stats.rounds++;
        release.add(conflict[step % 2]);
        if (step % 3 === 2) release.add(conflict[1 - (step % 2)]);
        for (const r of base.routes)
          if (release.has(r.id))
            for (const s of r.sections ?? [r]) {
              for (let i = 1; i < s.points.length; i++)
                prices.push({ routeId: r.id, a: s.points[i - 1], b: s.points[i] });
            }
        history.set(base, prices);
      } else {
        const e = graph.edges.find((e) => e.id === conflict[step % 2]);
        const focus = e ? index.nodeByPort.get(e.sourcePortId)?.id : undefined;
        positions = perturb(graph, base, spacing, op, step, focus);
        const key = JSON.stringify(positions);
        if (seen.has(key)) continue;
        seen.add(key);
        stats.structures++;
        sides = inferFreePortSides(graph, positions);
      }
      const ctx = { base, release, history: op === "negotiate" ? prices : [], reused: 0 };
      trial = routeGpuCandidateWithSides(
        graph,
        positions,
        spacing,
        sides,
        base.portOrders,
        [...release],
        step % 4,
        undefined,
        {},
        true,
        ctx,
      );
      stats.reused += ctx.reused;
    }
    checked++;
    if (!trial) count(op === "compress" ? "端口锚定" : "位置或路径不可行");
    else if (!trial.hard.ok || !trial.nodesOutsideGroups || !trial.routesClearOfNodes) {
      if (!trial.hard.laneClean) count("线距");
      if (!trial.hard.groupBoundaryClean || !trial.nodesOutsideGroups) count("分组边界");
      if (!trial.hard.pairwiseClear || !trial.routesClearOfNodes) count("节点避让");
      if (!trial.hard.portLabelsClean) count("端口文字");
    } else {
      archive.add(trial);
      if (score(trial) < score(champion) - 1e-9) {
        record.wins++;
        stale = 0;
        publish(trial, "序列对与通道联合优化");
        continue;
      }
      count("评分未改善");
    }
    if (++stale >= 32) {
      stats.stop = "连续 32 次复核未改善";
      break;
    }
  }
  stats.stop = stop() ? "达到时间预算" : stats.stop || "达到邻域搜索轮次";
  for (const axis of ["x", "y"] as const) compactTracks(graph, getBest(), spacing, axis, 1, stats.tight);
  stats.remaining = pairs(getBest()).map((p) => p.edgeA + " × " + p.edgeB);
  return checked;
}
