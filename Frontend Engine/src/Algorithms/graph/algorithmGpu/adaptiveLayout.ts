import { freePortEdgeTargets, MIN_NODE_GAP_FOR_ROUTING } from "../freePortCore/freePortGraph.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import { indexGraph } from "../freePortCore/freePortGeometry.ts";
import type { FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";
import {
  inferFreePortSides,
  routeGpuCandidateWithSides,
  routeGpuCandidateWithPortSides,
  type RoutingContext,
  type CandidateGeometry as Layout,
} from "./gpuFinalRouter.ts";
import { compactTracks } from "./jointCompaction.ts";
import type { layoutArchive } from "./structuralSearch.ts";

type Pair = { edgeA: string; edgeB: string };
type Op = "swap" | "insert" | "reverse" | "negotiate" | "compress" | "portOrder" | "portSide" | "height" | "routeConflict";
export function diagnostics() {
  return {
    tight: { x: 0, y: 0 },
    reused: 0,
    structures: 0,
    rounds: 0,
    stop: "",
    remaining: [] as string[],
    routerRejects: {} as Record<string, number>,
    seedCandidates: [] as Array<{ index:number; valid:boolean; width:number; height:number; crossings:number }>,
    beamRepairs: [] as Array<{ sourceCrossings:number; sourceHeight:number; bestCrossings:number; bestHeight:number; evaluations:number }>,
    height: { current: 0, chain: [] as string[] },
    blocked: {} as Record<string, number>,
    operators: Object.fromEntries(
      ["swap", "insert", "reverse", "negotiate", "compress", "portOrder", "portSide", "height", "routeConflict"].map((k) => [k, { attempts: 0, wins: 0 }]),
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

export function* sequenceSeeds(graph: FreePortRoutedGraph, spacing: number, base?: Layout) {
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
  const nodeById=new Map(graph.nodes.map((node)=>[node.id,node])),rank=new Map(graph.nodes.map((node)=>[node.id,0]));
  for(let pass=0;pass<graph.nodes.length;pass++)for(const edge of graph.edges){
    const source=index.nodeByPort.get(edge.sourcePortId),sourceNode=source&&nodeById.get(source.id);
    if(!sourceNode)continue;
    for(const targetId of freePortEdgeTargets(edge).map((port)=>index.nodeByPort.get(port)?.id).filter((id):id is string=>Boolean(id))){
      const targetNode=nodeById.get(targetId);
      if(!targetNode||sourceNode.containerGroupId!==targetNode.containerGroupId||!sourceNode.containerGroupId)continue;
      rank.set(targetId,Math.max(rank.get(targetId)!,rank.get(sourceNode.id)!+1));
    }
  }
  const lastInternal=Math.max(0,...graph.nodes.filter((node)=>Boolean(node.containerGroupId)).map((node)=>rank.get(node.id)!));
  for(const node of graph.nodes)if(!node.containerGroupId)rank.set(node.id,degree.get(node.id)!>=0?0:lastInternal+1);
  const levels=[...new Set(rank.values())].sort((a,b)=>a-b);
  const first=graph.nodes.slice().sort((a,b)=>rank.get(a.id)!-rank.get(b.id)!||degree.get(b.id)!-degree.get(a.id)!).map((node)=>node.id);
  // Keep dependency ranks in the same order in both sequence-pair axes.  The
  // decoder interprets equal pair order as horizontal precedence and reversed
  // pair order as vertical precedence.  Reversing the ranks here therefore
  // turns a DAG's longest path into a vertical stack (the exact failure mode
  // seen in the ModuCut fixtures).  Reverse only peers within each rank so the
  // layer stays compact while preserving a useful secondary ordering.
  const second=levels.flatMap((level)=>first.filter((id)=>rank.get(id)===level).reverse());
  seen.add(JSON.stringify(second));
  yield decode(graph,first,second,spacing,base);
  const sources=order.filter(id=>degree.get(id)!>=0), sinks=order.filter(id=>degree.get(id)!<0);
  const degreeFirst=[...sources,...sinks],degreeSecond=[...sinks,...sources];
  if(!seen.has(JSON.stringify(degreeSecond))){seen.add(JSON.stringify(degreeSecond));yield decode(graph,degreeFirst,degreeSecond,spacing,base);}
  // Visit the aspect-ratio-matched band counts first. The old ascending order
  // spent the bounded structural search on one-column stacks before it ever
  // reached the broad layouts near the target 2:1 canvas shape.
  const meanWidth = order.reduce((sum, id) => sum + nodeById.get(id)!.width, 0) / Math.max(1, order.length);
  const meanHeight = order.reduce((sum, id) => sum + layoutNodeHeight(nodeById.get(id)!), 0) / Math.max(1, order.length);
  const targetWidth = Math.sqrt(order.length * 2 * meanHeight / Math.max(1, meanWidth));
  const widths = Array.from({ length: order.length }, (_, index) => index + 1)
    .sort((a, b) => Math.abs(a / Math.ceil(order.length / a) - targetWidth / Math.ceil(order.length / targetWidth))
      - Math.abs(b / Math.ceil(order.length / b) - targetWidth / Math.ceil(order.length / targetWidth)) || a - b);
  for (const width of widths) {
    const second: string[] = [];
    for (let i = 0; i < order.length; i += width) second.unshift(...order.slice(i, i + width));
    const key = JSON.stringify(second);
    if (seen.has(key)) continue;
    seen.add(key);
    yield decode(graph, order, second, spacing, base);
  }
  // Explicitly encode two horizontal bands: within each band nodes share a
  // row; reversing the band order in the second sequence makes the bands
  // vertically ordered in the sequence-pair decoder.
  for (let split = 1; split < order.length; split++) {
    const second = [...order.slice(split), ...order.slice(0, split)];
    const key = JSON.stringify(second);
    if (seen.has(key)) continue;
    seen.add(key);
    yield decode(graph, order, second, spacing, base);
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
  const a = Object.keys(pos).sort((x, y) => pos[x].x - pos[y].x || pos[x].y - pos[y].y),
    b = Object.keys(pos).sort((x, y) => pos[x].y - pos[y].y || pos[x].x - pos[y].x),
    order = op === "height" ? b : step % 2 ? a : b;
  const i = op === "height" ? step % order.length : focus ? order.indexOf(focus) : step % order.length;
  const j = op === "height"
    ? (Math.floor(step / order.length) % Math.max(1, order.length - 1) + (Math.floor(step / order.length) % Math.max(1, order.length - 1) >= i ? 1 : 0))
    : (i + 1 + (Math.floor(step / 2) % Math.max(1, order.length - 1))) % order.length;
  if (op === "swap") [order[i], order[j]] = [order[j], order[i]];
  if (op === "insert" || op === "height") order.splice(j, 0, ...order.splice(i, 1));
  if (op === "reverse") {
    const lo = Math.min(i, j),
      n = Math.abs(i - j) + 1;
    order.splice(lo, n, ...order.slice(lo, lo + n).reverse());
  }
  return decode(graph, a, b, spacing, c);
}

function compressCriticalPair(graph: FreePortRoutedGraph, c: Layout, spacing: number, step: number) {
  const boxes=graph.nodes.map((node)=>({id:node.id,...c.geometry.bounds[node.id]})).sort((a,b)=>a.y-b.y);
  const height=boxes.map((node)=>node.height),paths=boxes.map((node)=>[node.id]);
  for(let i=0;i<boxes.length;i++)for(let j=0;j<i;j++){
    const a=boxes[j],b=boxes[i],overlap=a.x<b.x+b.width&&a.x+a.width>b.x;
    if(!overlap||a.y+a.height>b.y)continue;
    const value=height[j]+(b.y-a.y-a.height)+b.height;
    if(value>=height[i]){height[i]=value;paths[i]=[...paths[j],b.id];}
  }
  const critical=paths[height.indexOf(Math.max(...height))],links=critical.slice(1).map((id,i)=>{
    const a=boxes.find((node)=>node.id===critical[i])!,b=boxes.find((node)=>node.id===id)!;
    return{a:a.id,b:b.id,overlap:Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)};
  }).filter((link)=>link.overlap>0).sort((a,b)=>a.overlap-b.overlap);
  const positions=structuredClone(c.positions);
  if(links.length){
    const link=links[step%links.length],variant=Math.floor(step/links.length)%2,target=variant?link.a:link.b,peer=variant?link.b:link.a;
    const away=positions[target].x>=positions[peer].x?1:-1;
    positions[target].x+=away*(link.overlap+MIN_NODE_GAP_FOR_ROUTING(spacing));
  }
  return positions;
}

/** Break the whole vertical critical chain in one move. Moving one adjacent
 * pair at a time does not lower the height bound while any other pair still
 * overlaps in x, so the old scalar hill climb rejected every useful first
 * step. This macro proposal makes the entire chain horizontal and gives the
 * router/beam a legal intermediate state to refine. */
function layCriticalChainAsRow(graph:FreePortRoutedGraph,c:Layout,spacing:number,step:number){
 const boxes=graph.nodes.map(node=>({id:node.id,...c.geometry.bounds[node.id]})).sort((a,b)=>a.y-b.y),height=boxes.map(node=>node.height),paths=boxes.map(node=>[node.id]);
 for(let i=0;i<boxes.length;i++)for(let j=0;j<i;j++){const a=boxes[j],b=boxes[i],overlap=a.x<b.x+b.width&&a.x+a.width>b.x;if(!overlap||a.y+a.height>b.y)continue;const value=height[j]+(b.y-a.y-a.height)+b.height;if(value>=height[i]){height[i]=value;paths[i]=[...paths[j],b.id];}}
 const chain=paths[height.indexOf(Math.max(...height))];if(chain.length<3)return structuredClone(c.positions);
 const positions=structuredClone(c.positions),chainNodes=chain.map(id=>graph.nodes.find(node=>node.id===id)!).filter(Boolean),chainBounds=chainNodes.map(node=>c.geometry.bounds[node.id]),currentLeft=Math.min(...chainBounds.map(box=>box.x)),currentRight=Math.max(...chainBounds.map(box=>box.x+box.width)),center=(currentLeft+currentRight)/2,rowY=chainBounds.reduce((sum,box)=>sum+box.y+box.height/2,0)/chainBounds.length,gap=MIN_NODE_GAP_FOR_ROUTING(spacing)+spacing*(1+step%4),total=chainNodes.reduce((sum,node)=>sum+node.width,0)+gap*(chainNodes.length-1);
 let x=center-total/2;
 for(const node of chainNodes){positions[node.id]={x:x+node.width/2,y:rowY+(Math.floor(step/4)%3-1)*spacing*2};x+=node.width+gap;}
 const internal=graph.nodes.filter(node=>node.containerGroupId),outer=graph.nodes.filter(node=>!node.containerGroupId);
 if(!internal.length||!outer.length)return positions;
 const internalRects=internal.map(node=>({node,box:c.geometry.bounds[node.id],point:positions[node.id]})),left=Math.min(...internalRects.map(({node,point})=>point.x-node.width/2)),right=Math.max(...internalRects.map(({node,point})=>point.x+node.width/2)),middleY=internalRects.reduce((sum,{point})=>sum+point.y,0)/internalRects.length,index=indexGraph(graph,spacing),owner=(portId:string)=>index.nodeByPort.get(portId);
 const sides:{left:Array<{node:typeof outer[number];peers:string[]}>;right:Array<{node:typeof outer[number];peers:string[]}>}={left:[],right:[]};
 for(const node of outer){let incoming=0,outgoing=0;const peers:string[]=[];for(const edge of graph.edges){const source=owner(edge.sourcePortId);for(const targetPort of freePortEdgeTargets(edge)){const target=owner(targetPort);if(target===node&&source?.containerGroupId){incoming++;peers.push(source.id);}if(source===node&&target?.containerGroupId){outgoing++;peers.push(target.id);}}}const side=incoming>outgoing?"right":outgoing>incoming?"left":positions[node.id].x<center?"left":"right";sides[side].push({node,peers});}
 for(const side of ["left","right"] as const){const items=sides[side].sort((a,b)=>positions[a.node.id].y-positions[b.node.id].y),width=Math.max(...items.map(item=>item.node.width)),totalHeight=items.reduce((sum,item)=>sum+layoutNodeHeight(item.node)+spacing*2,0)-spacing*2;let y=middleY-totalHeight/2;for(const {node,peers} of items){const h=layoutNodeHeight(node),peerY=peers.length?peers.reduce((sum,id)=>sum+positions[id].y,0)/peers.length:middleY;positions[node.id]={x:side==="left"?left-3*spacing-width/2:right+3*spacing+width/2,y:Math.max(y,peerY)};y=positions[node.id].y+h+spacing*2;}}
 return positions;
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
  // Search long enough to traverse neutral or temporarily worse structural
  // states. The previous 224-iteration ceiling paired with a 112-stale stop
  // often ended before the archive restart points had been explored twice.
  // The wall-clock budget remains the hard cap for expensive route checks.
  for (let t = 0; t < 1024 && !stop(); t++) {
    const champion = getBest(),
      states = archive.diverse();
    const merit = (op: Op) => {
      const { attempts, wins } = stats.operators[op];
      if (!attempts) return Infinity;
      const prior = op === "compress" ? 1.6 : op === "negotiate" && champion.crossings ? 1.4 : op === "portOrder" ? 8 : op === "portSide" ? 8 : op === "height" ? 12 : op === "routeConflict" ? 10 : 1;
      return prior * (wins / attempts + Math.sqrt((2 * Math.log(t + 1)) / attempts));
    };
    // A high prior on height and route repair used to starve sequence
    // operators: in the ModuCut run, `swap`/`insert`/`reverse` together got
    // only 15 trials while `height` got 634. Those sequence moves are the
    // only way out when a different node order is required to lower height
    // and remove crossings together. Guarantee each eligible operator a
    // small evidence set before letting UCB allocate the remaining budget.
    const eligibleOperators=operators.filter((k)=>k!=="negotiate"||champion.crossings);
    const underExplored=eligibleOperators.filter((k)=>stats.operators[k].attempts<24)
      .sort((a,b)=>stats.operators[a].attempts-stats.operators[b].attempts);
    const op = underExplored[0] ?? eligibleOperators.sort((a, b) => merit(b) - merit(a))[0];
    const record = stats.operators[op],
      step = record.attempts++;
    // Sample every operator from the structural beam as well as the incumbent.
    // Route-side and critical-height moves from the incumbent alone cannot
    // cross a neutral/worse intermediate layout to reach a better basin.
    const base=step%3!==2||!states.length?champion:states[Math.floor(step/3)%states.length];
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
      if (op === "routeConflict") {
        const pathVariants = Object.fromEntries(conflict.map((id,index) => [id, (step + index * 3) % 12]));
        const edgeIds=graph.edges.map((edge)=>edge.id),rest=edgeIds.filter((id)=>!conflict.includes(id));
        const routeOrders=[...conflict,...rest],reverseRouteOrders=[...rest,...conflict];
        const selectedOrder=step%2?routeOrders:reverseRouteOrders;
        trial = routeGpuCandidateWithSides(graph, base.positions, spacing, base.sides, base.portOrders, selectedOrder, step % 4, undefined, pathVariants, true);
      } else if (op === "portOrder") {
        const owners = new Map<string, { node: FreePortRoutedGraph["nodes"][number]; group: FreePortRoutedGraph["nodes"][number]["groups"][number] }>();
        for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) owners.set(portId, { node, group });
        const edges = conflict.map((id) => graph.edges.find((edge) => edge.id === id)).filter((edge) => Boolean(edge));
        const targets = edges.flatMap((edge) => freePortEdgeTargets(edge!));
        const eligible: Array<[string, string, string]> = [];
        for (let i = 0; i < targets.length; i++) for (let j = i + 1; j < targets.length; j++) {
          const a = owners.get(targets[i]), b = owners.get(targets[j]);
          if (!a || !b || a.node !== b.node || a.group !== b.group || a.group.direction !== "input" || a.group.order !== "variable") continue;
          if (!eligible.some((item) => item[0] === a.node.id && item[1] === targets[i] && item[2] === targets[j])) eligible.push([a.node.id, targets[i], targets[j]]);
        }
        if (eligible.length) {
          const portOrders = { ...base.portOrders };
          for (const selected of eligible) {
          const a = owners.get(selected[1])!, order = [...(portOrders[a.group.id] ?? a.group.portIds)], ai = order.indexOf(selected[1]), bi = order.indexOf(selected[2]);
          if (ai < 0 || bi < 0 || ai === bi) continue;
          [order[ai], order[bi]] = [order[bi], order[ai]];
          portOrders[a.group.id] = order;
          const sharedKey = `$node:${a.node.id}:ports`, shared = portOrders[sharedKey];
          if (shared) {
            const memberIds = new Set(a.group.portIds), memberIndices = shared.flatMap((id, index) => memberIds.has(id) ? [index] : []);
            if (memberIndices.length === order.length) {
              const nextShared = [...shared]; memberIndices.forEach((index, memberIndex) => nextShared[index] = order[memberIndex]); portOrders[sharedKey] = nextShared;
            }
          }
          }
          trial = routeGpuCandidateWithPortSides(graph, base.positions, spacing, portOrders, base.sides, undefined, 4, {}, undefined, true);
          const conflictFirst = routeGpuCandidateWithPortSides(graph, base.positions, spacing, portOrders, base.sides, undefined, 4, {}, conflict, true);
          if (conflictFirst && (!trial || score(conflictFirst) < score(trial))) trial = conflictFirst;
        } else count("无可交换的冲突输入端口");
      } else if (op === "portSide") {
        const edges = conflict.map((id) => graph.edges.find((edge) => edge.id === id)).filter((edge) => Boolean(edge));
        const ports = edges.flatMap((edge) => [edge!.sourcePortId, ...freePortEdgeTargets(edge!)]);
        const port = ports[step % Math.max(1, ports.length)];
        const group = graph.nodes.flatMap((node) => node.groups).find((item) => item.portIds.includes(port));
        const choices: FreePortSide[] = group?.direction === "output" ? ["east", "west"] : ["north", "east", "south", "west"];
        if (port && group) {
          const sidesToTry = { ...base.sides, [port]: choices[Math.floor(step / Math.max(1, ports.length)) % choices.length] };
          trial = routeGpuCandidateWithSides(graph, base.positions, spacing, sidesToTry, base.portOrders, [port], step % 4);
        } else count("无可调整的冲突端口方向");
      } else if (op === "negotiate") {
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
        positions = op === "height"
          ? step % 3 === 1 ? layCriticalChainAsRow(graph,base,spacing,Math.floor(step/3)) : compressCriticalPair(graph,base,spacing,step)
          : perturb(graph, base, spacing, op, step, focus);
        const key = JSON.stringify(positions);
        if (seen.has(key)) continue;
        seen.add(key);
        stats.structures++;
        sides = inferFreePortSides(graph, positions);
      }
      const ctx = { base, release, history: op === "negotiate" ? prices : [], reused: 0 };
      trial = (op === "height" || op === "swap" || op === "insert" || op === "reverse")
        ? routeGpuCandidateWithPortSides(graph, positions, spacing, base.portOrders, sides, undefined, 4, {}, undefined, true)
        : routeGpuCandidateWithSides(graph, positions, spacing, sides, base.portOrders, [...release], step % 4, undefined, {}, true, ctx);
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
    if (++stale >= 448) {
      stats.stop = "连续 448 次结构复核未改善";
      break;
    }
  }
  stats.stop = stop() ? "达到时间预算" : stats.stop || "达到邻域搜索轮次";
  for (const axis of ["x", "y"] as const) compactTracks(graph, getBest(), spacing, axis, 1, stats.tight);
  const winner = getBest();
  stats.remaining = pairs(winner).map((p) => p.edgeA + " × " + p.edgeB);
  const vertical = graph.nodes.map((node) => ({ id: node.id, ...winner.geometry.bounds[node.id] })).sort((a,b) => a.y-b.y);
  const distance = vertical.map((node) => node.height), path = vertical.map((node) => [node.id]);
  for (let i=0;i<vertical.length;i++) for (let j=0;j<i;j++) {
    const a=vertical[j],b=vertical[i],horizontalOverlap=a.x < b.x+b.width && a.x+a.width > b.x;
    if (!horizontalOverlap || a.y+a.height>b.y) continue;
    const gap=b.y-a.y-a.height, candidate=distance[j]+gap+b.height;
    if (candidate>=distance[i]) { distance[i]=candidate; path[i]=[...path[j],b.id]; }
  }
  const critical=distance.indexOf(Math.max(...distance));
  stats.height.current=distance[critical];
  for (let i=1;i<path[critical].length;i++) {
    const a=vertical.find((node)=>node.id===path[critical][i-1])!,b=vertical.find((node)=>node.id===path[critical][i])!;
    stats.height.chain.push(`${a.id} → ${b.id}: 垂直间隙 ${Math.round((b.y-a.y-a.height)*10)/10}px；横向范围重叠 ${Math.round((Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*10)/10}px`);
  }
  return checked;
}
