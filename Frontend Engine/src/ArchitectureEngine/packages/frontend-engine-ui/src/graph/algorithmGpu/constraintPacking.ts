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
  // Axes can be mutually blocking: routing a single-axis squeeze may fail a
  // group-boundary check even though squeezing both axes together keeps each
  // escape corridor aligned. Evaluate the joint transformation atomically.
  for (const clearance of [spacing, 2*spacing]) {
    if (evaluated >= limit || stop()) break;
    evaluated++;
    const trial = squeezeBoth(graph,current,spacing,clearance);
    if (trial?.hard.ok && trial.routesClearOfNodes && trial.nodesOutsideGroups && rank(trial,spacing) < rank(current,spacing)) current = trial;
  }
  for (const clearance of [spacing, 2*spacing]) for (const axis of ["y","x"] as const) {
    if (evaluated >= limit || stop()) break;
    evaluated++;
    const trial = squeeze(graph,current,spacing,axis,clearance);
    if (trial?.hard.ok && trial.routesClearOfNodes && rank(trial,spacing) < rank(current,spacing)) current = trial;
  }
  // Elastic contraction gives the whole cluster a direct move toward a smaller
  // footprint. A short overlap-resolution pass then restores the exact node
  // clearances, instead of relying on axis projections to discover a sequence
  // of individually improving placements.
  const elastic = (base: CandidateGeometry, sx: number, sy: number) => {
    const ids=graph.nodes.map(n=>n.id),cx=ids.reduce((s,id)=>s+base.positions[id].x,0)/ids.length,cy=ids.reduce((s,id)=>s+base.positions[id].y,0)/ids.length;
    const positions={...base.positions};
    for(const id of ids) positions[id]={x:cx+(positions[id].x-cx)*sx,y:cy+(positions[id].y-cy)*sy};
    for(let pass=0;pass<48;pass++){
      const geometry=geometryFor(graph,indexGraph(graph,spacing),positions,base.portOrders,base.sides),boxes=geometry.bounds;
      let moved=false;
      for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){
        const a=boxes[ids[i]],b=boxes[ids[j]],dx=Math.abs(a.x+a.width/2-b.x-b.width/2)-(a.width+b.width)/2,dy=Math.abs(a.y+a.height/2-b.y-b.height/2)-(a.height+b.height)/2;
        if(dx>=2*spacing-0.01||dy>=2*spacing-0.01)continue;
        const useX=2*spacing-dx<=2*spacing-dy,axis=useX?"x":"y",ca=useX?a.x+a.width/2:a.y+a.height/2,cb=useX?b.x+b.width/2:b.y+b.height/2;
        let sign=Math.sign(ca-cb);if(!sign)sign=((i+j)%2?1:-1);
        const gap=useX?dx:dy,shift=(2*spacing-gap)/2+0.05;
        positions[ids[i]]={...positions[ids[i]],[axis]:positions[ids[i]][axis]+sign*shift};
        positions[ids[j]]={...positions[ids[j]],[axis]:positions[ids[j]][axis]-sign*shift};moved=true;
      }
      if(!moved)break;
    }
    const groups=containerGroupBounds(graph,geometryFor(graph,indexGraph(graph,spacing),positions,base.portOrders,base.sides).bounds,spacing);
    for(const node of graph.nodes.filter(n=>!n.containerGroupId)){
      const group=Object.values(groups)[0];if(!group)break;
      const box=geometryFor(graph,indexGraph(graph,spacing),positions,base.portOrders,base.sides).bounds[node.id],center=group.x+group.width/2;
      const side=box.x+box.width/2<center?-1:1;
      positions[node.id]={...positions[node.id],x:side<0?group.x-2*spacing-box.width/2:group.x+group.width+2*spacing+box.width/2};
    }
    return positions;
  };
  for(const [sx,sy] of [[0.995,0.995],[0.99,0.99],[0.985,0.985],[0.98,0.98],[0.97,0.97],[0.96,0.96],[0.92,0.92],[0.88,0.88],[0.98,0.92],[0.92,0.98]] as const){
    if(evaluated>=limit||stop())break;evaluated++;
    const trial=routeGpuCandidateWithPortSides(graph,elastic(current,sx,sy),spacing,current.portOrders,current.sides);
    if(trial?.hard.ok&&trial.routesClearOfNodes&&trial.nodesOutsideGroups&&rank(trial,spacing)<rank(current,spacing))current=trial;
  }
  // Greedy tightening cannot cross a temporary score plateau: one packed axis
  // may add a crossing even though the next axis removes it and yields a much
  // smaller complete layout. Explore two exact-routed steps together. During
  // frontier selection crossing count is a soft cost; only the normal strict
  // rank can replace the incumbent, so a worse final crossing count is never
  // accepted.
  const explorationScore = (c: CandidateGeometry) => {
    const boxes = [...Object.values(c.geometry.bounds), ...Object.values(c.groupBounds)];
    const left = Math.min(...boxes.map(b => b.x)), right = Math.max(...boxes.map(b => b.x + b.width));
    const top = Math.min(...boxes.map(b => b.y)), bottom = Math.max(...boxes.map(b => b.y + b.height));
    return (right-left+2*spacing)*(bottom-top+2*spacing)*0.5 + c.length*0.1 + c.bends*5.2 + c.crossings*1200;
  };
  const stateKey = (c: CandidateGeometry) => JSON.stringify(Object.keys(c.positions).sort().map(id => [id,Math.round(c.positions[id].x*10),Math.round(c.positions[id].y*10)]));
  const beamSeen = new Set([stateKey(current)]);
  let compactFrontierBest=current;
  let frontier = [current];
  for (let depth=0; depth<2 && evaluated<limit && !stop(); depth++) {
    const next: CandidateGeometry[] = [];
    for (const base of frontier) {
      const proposals: Record<string,PortPoint>[] = [];
      const baseIds=graph.nodes.map(n=>n.id),meanX=baseIds.reduce((sum,id)=>sum+base.geometry.bounds[id].x+base.geometry.bounds[id].width/2,0)/baseIds.length,meanY=baseIds.reduce((sum,id)=>sum+base.geometry.bounds[id].y+base.geometry.bounds[id].height/2,0)/baseIds.length;
      // Let one blocker vacate a projection before the next beam step packs the
      // newly exposed strip. These moves are intentionally allowed to have a
      // worse crossing score at this depth; only complete end states compete
      // under the strict production rank.
      for(const id of baseIds)for(const axis of ["x","y"] as const){
        const cross=axis==="x"?"y":"x",size=axis==="x"?"width":"height",depth=axis==="x"?"height":"width",box=base.geometry.bounds[id];
        const desired=(axis==="x"?meanX-box.width/2:meanY-box.height/2)-box[axis];if(Math.abs(desired)<0.01)continue;
        const direction=Math.sign(desired);let travel=Math.abs(desired);
        for(const otherId of baseIds){if(otherId===id)continue;const other=base.geometry.bounds[otherId];if(box[cross]>=other[cross]+other[depth]+2*spacing-0.01||other[cross]>=box[cross]+box[depth]+2*spacing-0.01)continue;
          const gap=direction>0?other[axis]-(box[axis]+box[size])-2*spacing:box[axis]-(other[axis]+other[size])-2*spacing;
          if(gap>=-0.01)travel=Math.min(travel,Math.max(0,gap));
        }
        if(travel<0.01)continue;
        for(const fraction of [1,0.5]){const points={...base.positions};points[id]={...points[id],[axis]:points[id][axis]+direction*travel*fraction};proposals.push(points);}
      }
      for (const axis of ["x","y"] as const) for (const sign of [-1,1]) for (const multiplier of [1,2,4])
        proposals.push(pack(base,axis,sign,MIN_NODE_GAP_FOR_ROUTING(spacing)+multiplier*spacing,spacing));
      // Include simultaneous x/y compressions; their exact combined route can
      // be valid even when either one-axis intermediate is rejected.
      for (const sx of [-1,1]) for (const sy of [-1,1]) {
        const px=pack(base,"x",sx,4*spacing,spacing),py=pack(base,"y",sy,4*spacing,spacing);
        proposals.push(Object.fromEntries(Object.keys(base.positions).map(id=>[id,{x:px[id].x,y:py[id].y}])));
      }
      for (const positions of proposals) {
        if (evaluated>=limit || stop()) break;
        const key=JSON.stringify(Object.keys(positions).sort().map(id=>[id,Math.round(positions[id].x*10),Math.round(positions[id].y*10)]));
        if (beamSeen.has(key) || key===stateKey(base)) continue;
        beamSeen.add(key); evaluated++;
        const trial=routeGpuCandidateWithPortSides(graph,positions,spacing,base.portOrders,base.sides);
        if (!trial?.hard.ok || !trial.routesClearOfNodes || !trial.nodesOutsideGroups) continue;
        if (rank(trial,spacing)<rank(current,spacing)) current=trial;
        if(explorationScore(trial)<explorationScore(compactFrontierBest))compactFrontierBest=trial;
        next.push(trial);
      }
    }
    frontier=next.sort((a,b)=>explorationScore(a)-explorationScore(b)).slice(0,4);
    if (!frontier.length) break;
  }
  const seen = new Set<string>();
  while (evaluated < limit && !stop()) {
    let best = current;
    // Move a single blocker to the nearest legal boundary. Suffix sweeps cannot
    // close staggered gaps when a node on the opposite side of the group blocks
    // the projection, even though that node itself can move independently.
    const centers = Object.values(current.geometry.bounds);
    const centerX = centers.reduce((s,b)=>s+b.x+b.width/2,0)/centers.length;
    const centerY = centers.reduce((s,b)=>s+b.y+b.height/2,0)/centers.length;
    for (const node of graph.nodes) for (const axis of ["x","y"] as const) {
      const cross = axis === "x" ? "y" : "x";
      const size = axis === "x" ? "width" : "height";
      const depth = axis === "x" ? "height" : "width";
      const box = current.geometry.bounds[node.id];
      const origin = box[axis];
      const desired = (axis === "x" ? centerX-box.width/2 : centerY-box.height/2)-origin;
      if (Math.abs(desired) < 0.01) continue;
      const direction = Math.sign(desired);
      let travel = Math.abs(desired);
      for (const other of graph.nodes) {
        if (other.id === node.id) continue;
        const obstacle = current.geometry.bounds[other.id];
        if (box[cross] >= obstacle[cross]+obstacle[depth]+2*spacing-0.01 ||
            obstacle[cross] >= box[cross]+box[depth]+2*spacing-0.01) continue;
        const gap = direction > 0
          ? obstacle[axis] - (box[axis]+box[size]) - 2*spacing
          : box[axis] - (obstacle[axis]+obstacle[size]) - 2*spacing;
        if (gap >= -0.01) travel = Math.min(travel,Math.max(0,gap));
      }
      if (travel < 0.01) continue;
      for (const fraction of [1,0.75,0.5]) {
        if (evaluated >= limit || stop()) return {candidate: best,evaluated};
        const points={...current.positions};
        points[node.id]={...points[node.id],[axis]:points[node.id][axis]+direction*travel*fraction};
        const key=JSON.stringify(points); if(seen.has(key))continue; seen.add(key); evaluated++;
        const trial=routeGpuCandidateWithPortSides(graph,points,spacing,current.portOrders,current.sides);
        if(trial?.hard.ok&&trial.nodesOutsideGroups&&trial.routesClearOfNodes&&rank(trial,spacing)<rank(best,spacing)) best=trial;
      }
    }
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
    // A vertical move may temporarily add crossings that a horizontal move
    // removes. Route the combined endpoint once so the intermediate layout is
    // never treated as the final score.
    for (const gapX of [2*spacing,3*spacing,5*spacing]) for (const gapY of [2*spacing,3*spacing,5*spacing])
      for (const sx of [-1,1]) for (const sy of [-1,1]) {
        if (evaluated >= limit || stop()) return {candidate:best,evaluated};
        const horizontal=pack(current,"x",sx,gapX,spacing);
        const vertical=pack(current,"y",sy,gapY,spacing);
        const points={...current.positions};
        let movement=0;
        for(const node of graph.nodes){
          const from=current.positions[node.id],x=horizontal[node.id].x-from.x,y=vertical[node.id].y-from.y;
          movement=Math.max(movement,Math.abs(x),Math.abs(y));
          points[node.id]={x:from.x+x,y:from.y+y};
        }
        const key=JSON.stringify(points);if(movement<0.01||seen.has(key))continue;seen.add(key);evaluated++;
        const trial=routeGpuCandidateWithPortSides(graph,points,spacing,current.portOrders,current.sides);
        if(trial?.hard.ok&&trial.nodesOutsideGroups&&trial.routesClearOfNodes&&rank(trial,spacing)<rank(best,spacing))best=trial;
      }
    if (best === current) break;
    current = best;
  }
  return {candidate: rank(current,spacing)<=rank(compactFrontierBest,spacing)?current:compactFrontierBest, evaluated};
}

function squeezeBoth(graph: FreePortRoutedGraph, c: CandidateGeometry, spacing: number, clearance: number) {
  let candidate = c;
  for (const axis of ["x","y"] as const) {
    const next = squeeze(graph,candidate,spacing,axis,clearance);
    if (!next) return null;
    candidate = next;
  }
  return candidate;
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
