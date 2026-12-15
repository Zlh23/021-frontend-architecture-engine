import { containerGroupBounds, facingSide, geometryFor, indexGraph, initialPortOrders } from "../freePortCore/freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup } from "../freePortCore/freePortGraph.ts";
import { layoutSatisfiesHardGeometry, nodesPairwiseClearAt, routeIdsWithSubSpacingClearance } from "../freePortCore/freePortRouteQuality.ts";
import { routeCrossesNode, routingBoundsForEdge } from "../freePortCore/freePortRouting.ts";
import { countOrthogonalRouteCrossings } from "../freePortCore/routeGeometry.ts";
import type { PortPoint, PortRoute } from "../freePortCore/routeGeometry.ts";
import type { FreePortBounds, FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";

type Rect=FreePortBounds;
type RouteOrder="longest-first"|"shortest-first"|"input-order"|"reverse-input-order"|string[];
type CrossingSegment={routeId:string;a:PortPoint;b:PortPoint};
export type GpuRouteDiagnostics={rejections:Record<string,number>;examples:Record<string,string[]>};
type HeapItem={state:number;cost:number;priority:number};
export type CandidateGeometry = {
  positions: Record<string, PortPoint>;
  portOrders: Record<string, string[]>;
  sides: Record<string, FreePortSide>;
  geometry: ReturnType<typeof geometryFor>;
  groupBounds: Record<string, Rect>;
  routes: PortRoute[];
  crossings: number;
  length: number;
  bends: number;
  nodeOverlaps: number;
  laneViolationRoutes: string[];
  nonOrthogonalRoutes: string[];
  nodeViolationRoutes: string[];
  nodesOutsideGroups: boolean;
  routesClearOfNodes: boolean;
  hard: ReturnType<typeof layoutSatisfiesHardGeometry>;
};
const sideVector:Record<FreePortSide,PortPoint>={north:{x:0,y:-1},east:{x:1,y:0},south:{x:0,y:1},west:{x:-1,y:0}};

class MinHeap{items:HeapItem[]=[];push(item:HeapItem){let i=this.items.push(item)-1;while(i){const p=(i-1)>>1;if(this.items[p].priority<=item.priority)break;this.items[i]=this.items[p];i=p;}this.items[i]=item;}pop():HeapItem|undefined{if(!this.items.length)return;const root=this.items[0],last=this.items.pop()!;if(this.items.length){let i=0;while(true){let child=i*2+1;if(child>=this.items.length)break;if(child+1<this.items.length&&this.items[child+1].priority<this.items[child].priority)child++;if(this.items[child].priority>=last.priority)break;this.items[i]=this.items[child];i=child;}this.items[i]=last;}return root;}}
function expanded(box:Rect,pad:number):Rect{return{x:box.x-pad,y:box.y-pad,width:box.width+pad*2,height:box.height+pad*2};}
function nodesOutsideGroupFrames(graph:FreePortRoutedGraph,bounds:Record<string,Rect>,groups:Record<string,Rect>,spacing:number):boolean{
 for(const node of graph.nodes){const box=bounds[node.id];if(!box)return false;for(const [groupId,frame] of Object.entries(groups)){
   if(node.containerGroupId===groupId)continue;
   const clearance=expanded(frame,spacing);
   if(box.x<clearance.x+clearance.width-0.01&&box.x+box.width>clearance.x+0.01&&box.y<clearance.y+clearance.height-0.01&&box.y+box.height>clearance.y+0.01)return false;
 }}
 return true;
}
function segmentBlocked(a:PortPoint,b:PortPoint,obstacles:Rect[]):boolean{return obstacles.some(r=>Math.abs(a.y-b.y)<0.01?Math.max(Math.min(a.x,b.x),r.x+0.01)<Math.min(Math.max(a.x,b.x),r.x+r.width-0.01)&&a.y>r.y+0.01&&a.y<r.y+r.height-0.01:Math.max(Math.min(a.y,b.y),r.y+0.01)<Math.min(Math.max(a.y,b.y),r.y+r.height-0.01)&&a.x>r.x+0.01&&a.x<r.x+r.width-0.01);}
// Keep exact endpoint coordinates in the visibility grid. Rounding here made
// float-valued GPU candidates lose their start/goal indices, so every route
// silently became impossible even when a clear path existed.
function uniq(values:number[]):number[]{return [...new Set(values)].sort((a,b)=>a-b);}
function routeGrid(start:PortPoint,goal:PortPoint,obstacles:Rect[],spacing:number,blocked:(a:PortPoint,b:PortPoint)=>boolean=()=>false,variant=0,crossingSegments:CrossingSegment[]=[]):PortPoint[]|null{
 const xs=[start.x,goal.x],ys=[start.y,goal.y];for(const r of obstacles){xs.push(r.x,r.x+r.width);ys.push(r.y,r.y+r.height);}for(const segment of crossingSegments){xs.push(segment.a.x,segment.b.x,Math.min(segment.a.x,segment.b.x)-spacing,Math.max(segment.a.x,segment.b.x)+spacing);ys.push(segment.a.y,segment.b.y,Math.min(segment.a.y,segment.b.y)-spacing,Math.max(segment.a.y,segment.b.y)+spacing);}const margin=spacing*3;xs.push(Math.min(start.x,goal.x,...obstacles.map(r=>r.x),...crossingSegments.map(s=>Math.min(s.a.x,s.b.x)))-margin,Math.max(start.x,goal.x,...obstacles.map(r=>r.x+r.width),...crossingSegments.map(s=>Math.max(s.a.x,s.b.x)))+margin);ys.push(Math.min(start.y,goal.y,...obstacles.map(r=>r.y),...crossingSegments.map(s=>Math.min(s.a.y,s.b.y)))-margin,Math.max(start.y,goal.y,...obstacles.map(r=>r.y+r.height),...crossingSegments.map(s=>Math.max(s.a.y,s.b.y)))+margin);
 const xx=uniq(xs),yy=uniq(ys),nx=xx.length,ny=yy.length,startX=xx.indexOf(start.x),startY=yy.indexOf(start.y),goalX=xx.indexOf(goal.x),goalY=yy.indexOf(goal.y);if(startX<0||startY<0||goalX<0||goalY<0)return null;
 const dirs=3,count=nx*ny*dirs,dist=new Float64Array(count);dist.fill(Infinity);const prev=new Int32Array(count);prev.fill(-1);const state=(x:number,y:number,d:number)=>(y*nx+x)*dirs+d;const origin=state(startX,startY,0);dist[origin]=0;const heap=new MinHeap();heap.push({state:origin,cost:0,priority:Math.abs(goal.x-start.x)+Math.abs(goal.y-start.y)});let final=-1;
 while(heap.items.length){const current=heap.pop()!;if(current.cost>dist[current.state]+1e-6)continue;const cell=Math.floor(current.state/dirs),dir=current.state%dirs,x=cell%nx,y=Math.floor(cell/nx),point={x:xx[x],y:yy[y]};if(x===goalX&&y===goalY){final=current.state;break;}
   const moves=variant%4===0?[[x-1,y,1],[x+1,y,1],[x,y-1,2],[x,y+1,2]] as const:variant%4===1?[[x,y-1,2],[x,y+1,2],[x-1,y,1],[x+1,y,1]] as const:variant%4===2?[[x+1,y,1],[x-1,y,1],[x,y+1,2],[x,y-1,2]] as const:[[x,y+1,2],[x,y-1,2],[x+1,y,1],[x-1,y,1]] as const;
   for(const [nx2,ny2,nextDir] of moves){if(nx2<0||nx2>=nx||ny2<0||ny2>=ny)continue;const nextPoint={x:xx[nx2],y:yy[ny2]};if(segmentBlocked(point,nextPoint,obstacles)||blocked(point,nextPoint))continue;const next=state(nx2,ny2,nextDir),length=Math.abs(point.x-nextPoint.x)+Math.abs(point.y-nextPoint.y),turnPenalty=[.16,.45,.9,1.8][variant%4],turn=dir!==0&&dir!==nextDir?spacing*turnPenalty:0,crossing=softCrossingCount(point,nextPoint,crossingSegments)*spacing*1000,cost=current.cost+length+turn+crossing;if(cost+1e-6>=dist[next])continue;dist[next]=cost;prev[next]=current.state;const heuristic=Math.abs(goal.x-nextPoint.x)+Math.abs(goal.y-nextPoint.y);heap.push({state:next,cost,priority:cost+heuristic});}
 }
 if(final<0)return null;const points:PortPoint[]=[];for(let s=final;s>=0;s=prev[s]){const cell=Math.floor(s/dirs);points.push({x:xx[cell%nx],y:yy[Math.floor(cell/nx)]});if(s===origin)break;}return points.reverse();
}
function simplify(points:PortPoint[]):PortPoint[]{const out:PortPoint[]=[];for(const p of points){const last=out.at(-1);if(last&&Math.hypot(last.x-p.x,last.y-p.y)<0.01)continue;if(out.length>=2){const a=out[out.length-2],b=out[out.length-1];if((Math.abs(a.x-b.x)<0.01&&Math.abs(b.x-p.x)<0.01)||(Math.abs(a.y-b.y)<0.01&&Math.abs(b.y-p.y)<0.01))out.pop();}out.push(p);}return out;}
function escapeNode(point:PortPoint,bounds:Rect,side:FreePortSide,spacing:number):PortPoint{switch(side){case"east":return{x:bounds.x+bounds.width+spacing,y:point.y};case"west":return{x:bounds.x-spacing,y:point.y};case"north":return{x:point.x,y:bounds.y-spacing};case"south":return{x:point.x,y:bounds.y+bounds.height+spacing};}}
function pathFor(source:PortPoint,target:PortPoint,sourceBounds:Rect,targetBounds:Rect,sourceSide:FreePortSide,targetSide:FreePortSide,obstacles:Rect[],spacing:number,blocked:(a:PortPoint,b:PortPoint)=>boolean,variant=0,crossingSegments:CrossingSegment[]=[]):PortPoint[]|null{const start=escapeNode(source,sourceBounds,sourceSide,spacing),end=escapeNode(target,targetBounds,targetSide,spacing);const mid=routeGrid(start,end,obstacles,spacing,blocked,variant,crossingSegments);if(!mid)return null;const compact=simplify(mid);/* Route search starts beyond each endpoint's clearance envelope. The only segments allowed to cross their own Node are the first and last port stubs. */return[source,start,...compact.slice(1,-1),end,target];}
function routeCrossingSegments(routes:PortRoute[]):CrossingSegment[]{return routes.flatMap(route=>(route.sections??[{id:route.id,role:"trunk" as const,points:route.points}]).flatMap(section=>section.points.slice(1).map((point,index)=>({routeId:route.id,a:section.points[index],b:point}))));}
function softCrossingCount(a:PortPoint,b:PortPoint,segments:CrossingSegment[]):number{
 const horizontal=Math.abs(a.y-b.y)<0.01;
 if(!segments.length)return 0;const tokens=new Set<string>();
 for(const segment of segments){const otherHorizontal=Math.abs(segment.a.y-segment.b.y)<0.01;if(horizontal===otherHorizontal)continue;const h=horizontal?[a,b]:[segment.a,segment.b],v=horizontal?[segment.a,segment.b]:[a,b],x=v[0].x,y=h[0].y;
   const t=horizontal?(x-a.x)/(b.x-a.x):(y-a.y)/(b.y-a.y);if(t<=0.001||t>1.001)continue;
   if(x<Math.min(h[0].x,h[1].x)-0.01||x>Math.max(h[0].x,h[1].x)+0.01||y<Math.min(v[0].y,v[1].y)-0.01||y>Math.max(v[0].y,v[1].y)+0.01)continue;
   tokens.add(`${segment.routeId}:${Math.round(x*100)}:${Math.round(y*100)}`);
 }
 return tokens.size;
}
function violatesLinkedGroupFrame(a:PortPoint,b:PortPoint,groups:Rect[],spacing:number):boolean{for(const bounds of groups){const horizontal=Math.abs(a.y-b.y)<0.01,vertical=Math.abs(a.x-b.x)<0.01;const overlapsX=Math.max(Math.min(a.x,b.x),bounds.x-spacing)<Math.min(Math.max(a.x,b.x),bounds.x+bounds.width+spacing)-0.01;const overlapsY=Math.max(Math.min(a.y,b.y),bounds.y-spacing)<Math.min(Math.max(a.y,b.y),bounds.y+bounds.height+spacing)-0.01;if(horizontal&&overlapsX&&(Math.abs(a.y-bounds.y)<spacing-1e-6||Math.abs(a.y-(bounds.y+bounds.height))<spacing-1e-6))return true;if(vertical&&overlapsY&&(Math.abs(a.x-bounds.x)<spacing-1e-6||Math.abs(a.x-(bounds.x+bounds.width))<spacing-1e-6))return true;}return false;}
function routeCrossings(routes:PortRoute[]):number{return countOrthogonalRouteCrossings(routes);}
function routesCrossNodes(graph:FreePortRoutedGraph,routes:PortRoute[],bounds:Record<string,Rect>,spacing:number):string[]{
 const nodeByPort=new Map<string,string>();for(const node of graph.nodes)for(const group of node.groups)for(const port of group.portIds)nodeByPort.set(port,node.id);
 const edgeById=new Map(graph.edges.map(edge=>[edge.id,edge]));const violations:string[]=[];
 for(const route of routes){const edge=edgeById.get(route.id),sourceNode=edge&&nodeByPort.get(edge.sourcePortId);if(!edge||!sourceNode){violations.push(route.id);continue;}
   const targets=freePortEdgeTargets(edge),sections=route.sections??[{id:route.id,role:"trunk" as const,targetPortId:targets[0],points:route.points}];
   const crosses=sections.some(section=>{
     const targetNode=section.targetPortId?nodeByPort.get(section.targetPortId):undefined;
     // The source and target may be touched only by their terminal stubs. A
     // fanout branch starts at its junction, so it has no source-node exemption.
     const sectionSource=section.role==="trunk"&&Math.hypot(section.points[0]?.x-(route.points[0]?.x??Infinity),section.points[0]?.y-(route.points[0]?.y??Infinity))<0.01?sourceNode:"";
     return routeCrossesNode(section.points,bounds,sectionSource,targetNode??"",spacing);
   });
   if(crosses)violations.push(route.id);
 }
 return [...new Set(violations)];
}
export function inferFreePortSides(graph:FreePortRoutedGraph,positions:Record<string,PortPoint>):Record<string,FreePortSide>{const owner=new Map<string,string>();graph.nodes.forEach(n=>n.groups.forEach(g=>g.portIds.forEach(p=>owner.set(p,n.id))));const deltas=new Map<string,PortPoint[]>();for(const e of graph.edges)for(const t of freePortEdgeTargets(e)){const a=positions[owner.get(e.sourcePortId)!],b=positions[owner.get(t)!];deltas.set(e.sourcePortId,[...(deltas.get(e.sourcePortId)??[]),{x:b.x-a.x,y:b.y-a.y}]);deltas.set(t,[...(deltas.get(t)??[]),{x:a.x-b.x,y:a.y-b.y}]);}const result:Record<string,FreePortSide>={};for(const node of graph.nodes)for(const group of node.groups)for(const port of group.portIds){const peers=deltas.get(port)??[],dx=peers.reduce((s,p)=>s+p.x,0),dy=peers.reduce((s,p)=>s+p.y,0);result[port]=isFreePortNodeEdgeAnchorGroup(group)?facingSide(dx,dy):group.direction==="output"?(dx>=0?"east":"west"):facingSide(dx,dy);}return result;}

function routeGpuCandidateWithSides(graph:FreePortRoutedGraph,positions:Record<string,PortPoint>,spacing:number,sideOverrides:Record<string,FreePortSide>,portOrderOverrides:Record<string,string[]> = {},routeOrder:RouteOrder="longest-first",pathVariant=0,diagnostics?:GpuRouteDiagnostics,pathVariantOverrides:Record<string,number> = {},minimizeCrossings=false):CandidateGeometry|null{
 const reject=(reason:string,example?:string)=>{if(diagnostics){diagnostics.rejections[reason]=(diagnostics.rejections[reason]??0)+1;if(example){const values=diagnostics.examples[reason]??(diagnostics.examples[reason]=[]);if(values.length<4&&!values.includes(example))values.push(example);}}};
 const orders={...initialPortOrders(graph),...portOrderOverrides},sides={...inferFreePortSides(graph,positions),...sideOverrides},index=indexGraph(graph,spacing),geometry=geometryFor(graph,index,positions,orders,sides),groupBounds=containerGroupBounds(graph,geometry.bounds,spacing);const byPort=new Map<string,string>();graph.nodes.forEach(n=>n.groups.forEach(g=>g.portIds.forEach(p=>byPort.set(p,n.id))));const routes:PortRoute[]=[];const reserved:Rect[]=[];
 // Reject impossible placements before routing. Node clearance and external
 // Node/Group isolation define the positional candidate space, not a penalty
 // that the route search may trade away.
 const positionalGroupClear=nodesOutsideGroupFrames(graph,geometry.bounds,groupBounds,spacing);
 if(!nodesPairwiseClearAt(graph,positions,spacing,geometry.bounds)){reject("Node 间距");return null;}if(!positionalGroupClear){reject("Group 外部 Node 留白");return null;}
 const routeItems=graph.edges.map((edge,edgeIndex)=>({edge,edgeIndex}));if(Array.isArray(routeOrder)){const rank=new Map(routeOrder.map((id,index)=>[id,index]));routeItems.sort((a,b)=>(rank.get(a.edge.id)??Number.MAX_SAFE_INTEGER)-(rank.get(b.edge.id)??Number.MAX_SAFE_INTEGER)||a.edgeIndex-b.edgeIndex);}else if(routeOrder==="longest-first"||routeOrder==="shortest-first")routeItems.sort((a,b)=>{const edgeWeight=(edge:typeof a.edge)=>Math.max(...freePortEdgeTargets(edge).map(t=>Math.abs(positions[byPort.get(t)!].x-positions[byPort.get(edge.sourcePortId)!].x)+Math.abs(positions[byPort.get(t)!].y-positions[byPort.get(edge.sourcePortId)!].y)));return(routeOrder==="longest-first"?-1:1)*(edgeWeight(a.edge)-edgeWeight(b.edge))||a.edgeIndex-b.edgeIndex;});else if(routeOrder==="reverse-input-order")routeItems.reverse();
 for(const {edge} of routeItems){const sourceNode=byPort.get(edge.sourcePortId);if(!sourceNode){reject("Source Port 未归属 Node");return null;}const targetIds=freePortEdgeTargets(edge),paths:PortPoint[][]=[],edgePathVariant=pathVariantOverrides[edge.id]??pathVariant;const linkedIds=new Set([graph.nodes.find(n=>n.id===sourceNode)?.containerGroupId,...targetIds.map(id=>graph.nodes.find(n=>n.id===byPort.get(id))?.containerGroupId)].filter((id):id is string=>Boolean(id)));const linkedBounds=[...linkedIds].map(id=>groupBounds[id]).filter((box):box is Rect=>Boolean(box));const blocked=(a:PortPoint,b:PortPoint)=>violatesLinkedGroupFrame(a,b,linkedBounds,spacing);for(const targetId of targetIds){const targetNode=byPort.get(targetId);if(!targetNode){reject("Target Port 未归属 Node");return null;}const targetPathVariant=pathVariantOverrides[`${edge.id}::target:${targetId}`]??edgePathVariant;const routedBounds=routingBoundsForEdge(edge,index,geometry.bounds,groupBounds),sourceBounds=geometry.bounds[sourceNode],targetBounds=geometry.bounds[targetNode];if(!sourceBounds||!targetBounds){reject("Node 几何缺失");return null;}/* Node and unrelated Group bounds are hard obstacles. Previously routed lanes are tried first, then handled by the exact whole-layout spacing check so one greedy lane choice cannot make the remaining graph unrouteable. */const nodeObstacles:Rect[]=Object.values(routedBounds).map(bounds=>expanded(bounds,spacing)),obstacles:Rect[]=[...nodeObstacles,...reserved];const source=geometry.ports[edge.sourcePortId],target=geometry.ports[targetId],sourceSide=geometry.sides[edge.sourcePortId],targetSide=geometry.sides[targetId];let path=pathFor(source,target,sourceBounds,targetBounds,sourceSide,targetSide,obstacles,spacing,blocked,targetPathVariant);if(!path&&reserved.length)path=pathFor(source,target,sourceBounds,targetBounds,sourceSide,targetSide,nodeObstacles,spacing,blocked,targetPathVariant,minimizeCrossings?routeCrossingSegments(routes):[]);/* The exact post-route checker remains authoritative for Group-boundary clearance. If the pruning rule makes the visibility grid disconnected, retry without that single pruning predicate; a route that skims the frame will still be rejected below. */if(!path&&linkedBounds.length)path=pathFor(source,target,sourceBounds,targetBounds,sourceSide,targetSide,[...nodeObstacles,...reserved],spacing,()=>false,targetPathVariant);if(!path){reject("正交路由无可用路径",`${edge.id} → ${targetId}（已布 ${routes.length}/${graph.edges.length} 条）`);return null;}paths.push(path);}
   let shared=paths[0].length;for(let pi=1;pi<paths.length;pi++){let i=0;while(i<shared&&i<paths[pi].length&&Math.abs(paths[0][i].x-paths[pi][i].x)<.01&&Math.abs(paths[0][i].y-paths[pi][i].y)<.01)i++;shared=i;}
   if(paths.length>1){
     // The common prefix must end before every target terminal. Otherwise a
     // target that lies on another route's prefix becomes the junction itself
     // and its branch has no segment, so the renderer silently omits it.
     const maxInteriorPrefix=Math.min(...paths.map(path=>path.length-1));
     shared=Math.min(shared,maxInteriorPrefix);
     // The source itself is a valid junction when the two target paths leave
     // in different directions immediately. A one-point trunk is intentional;
     // each target branch must still contain its own complete path.
     if(shared<1){reject("Fanout 无可用分叉点",edge.id);return null;}
   }
   const junction=paths[0][shared-1];
   const sections=paths.length>1?[{id:edge.id+":trunk",role:"trunk" as const,points:paths[0].slice(0,shared)},...paths.map((path,i)=>({id:edge.id+":branch:"+i,role:"branch" as const,targetPortId:targetIds[i],points:[junction,...path.slice(shared)]}))]:[{id:edge.id,role:"trunk" as const,targetPortId:targetIds[0],points:paths[0]}];
   if(paths.length>1){
     for(let i=0;i<targetIds.length;i++){
       const branch=sections[i+1],terminal=branch.points.at(-1),target=geometry.ports[targetIds[i]];
       if(branch.points.length<2||!terminal||!target||Math.abs(terminal.x-target.x)>=.01||Math.abs(terminal.y-target.y)>=.01){reject("Fanout branch 未到达目标 Port",`${edge.id} → ${targetIds[i]}`);return null;}
     }
   }
   const route:PortRoute={id:edge.id,points:paths[0],sections:paths.length>1?sections:undefined,junctions:paths.length>1?[junction]:undefined};routes.push(route);for(const path of paths)for(let i=1;i<path.length;i++){const a=path[i-1],b=path[i];/* Clearance is measured between route centerlines. Reserve a full spacing radius around each routed segment, matching the exact lane-clearance checker. */reserved.push({x:Math.min(a.x,b.x)-spacing,y:Math.min(a.y,b.y)-spacing,width:Math.max(1,Math.abs(a.x-b.x))+spacing*2,height:Math.max(1,Math.abs(a.y-b.y))+spacing*2});}}
 const geometryHard=layoutSatisfiesHardGeometry(graph,positions,routes,spacing,geometry.bounds,orders,sides),nodesOutsideGroups=nodesOutsideGroupFrames(graph,geometry.bounds,groupBounds,spacing),hard={...geometryHard,ok:geometryHard.ok&&nodesOutsideGroups};const crossings=routeCrossings(routes),length=routes.reduce((s,r)=>s+(r.sections??[{points:r.points}]).reduce((ss,section)=>ss+section.points.slice(1).reduce((v,p,i)=>v+Math.abs(p.x-section.points[i].x)+Math.abs(p.y-section.points[i].y),0),0),0);const bends=routes.reduce((s,r)=>s+(r.sections??[{points:r.points}]).reduce((ss,section)=>ss+section.points.slice(1,-1).filter((point,i)=>{const before=section.points[i],after=section.points[i+2];return(Math.abs(point.x-before.x)<.01)!==(Math.abs(after.x-point.x)<.01);}).length,0),0);let nodeOverlaps=0;for(let i=0;i<graph.nodes.length;i++)for(let j=i+1;j<graph.nodes.length;j++){const a=geometry.bounds[graph.nodes[i].id],b=geometry.bounds[graph.nodes[j].id];if(a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y)nodeOverlaps++;}const laneViolationRoutes=routeIdsWithSubSpacingClearance(routes,spacing);const nonOrthogonalRoutes=routes.filter(route=>(route.sections??[{points:route.points}]).some(section=>section.points.slice(1).some((point,i)=>Math.abs(point.x-section.points[i].x)>=0.01&&Math.abs(point.y-section.points[i].y)>=0.01))).map(route=>route.id);const nodeViolationRoutes=routesCrossNodes(graph,routes,geometry.bounds,spacing);
 if(!hard.ok||nodeViolationRoutes.length){if(!hard.pairwiseClear)reject("Node 间距验收");if(!hard.laneClean)reject("连线间距验收");if(!hard.portLabelsClean)reject("端口文字验收");if(!hard.orthogonal)reject("正交性验收");if(!hard.groupBoundaryClean)reject("Group 边界验收");if(!nodesOutsideGroups)reject("Group 外部 Node 留白验收");if(nodeViolationRoutes.length)reject("连线穿 Node 验收");}
 return{positions,portOrders:orders,sides,geometry,groupBounds,routes,crossings,length,bends,nodeOverlaps,laneViolationRoutes,nonOrthogonalRoutes,nodeViolationRoutes,nodesOutsideGroups,routesClearOfNodes:nodeViolationRoutes.length===0,hard};
}


function exactCandidateRank(candidate:CandidateGeometry):number{
 const pairwise=Number(!candidate.hard.pairwiseClear),node=candidate.nodeViolationRoutes.length,lane=candidate.laneViolationRoutes.length,label=candidate.hard.portLabelCollisions.length,orthogonal=candidate.nonOrthogonalRoutes.length,group=candidate.hard.groupBoundaryViolations.length,externalGroup=Number(!candidate.nodesOutsideGroups);
 return pairwise*1e15+node*1e14+lane*1e12+label*1e10+orthogonal*1e8+group*1e6+externalGroup*1e13+candidate.crossings*1e5+candidate.length+candidate.bends*18;
}
/** B's local port-side repair: only ports touching failed routes are reconsidered. */
export function routeGpuCandidateWithPortSides(graph:FreePortRoutedGraph,positions:Record<string,PortPoint>,spacing=DEFAULT_FREE_PORT_SPACING,portOrderOverrides:Record<string,string[]> = {},sideOverrides:Record<string,FreePortSide> = {},diagnostics?:GpuRouteDiagnostics,maxAcceptedOrders=2,pathVariantOverrides:Record<string,number> = {},customRouteOrder?:string[],minimizeCrossings=false):CandidateGeometry|null{
 const isAccepted=(candidate:CandidateGeometry|null):candidate is CandidateGeometry=>Boolean(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups);
 const routeOrders:RouteOrder[]=customRouteOrder?[customRouteOrder]:["longest-first","shortest-first","input-order","reverse-input-order"];
 const candidates:CandidateGeometry[]=[];
 let bestAccepted:CandidateGeometry|undefined;
 let acceptedOrders=0;
 for(let variant=0;variant<routeOrders.length;variant++){
   const candidate=routeGpuCandidateWithSides(graph,positions,spacing,sideOverrides,portOrderOverrides,routeOrders[variant],variant,diagnostics,pathVariantOverrides,minimizeCrossings);
   if(!candidate)continue;
   candidates.push(candidate);
   if(!isAccepted(candidate))continue;
   if(!bestAccepted||exactCandidateRank(candidate)<exactCandidateRank(bestAccepted))bestAccepted=candidate;
   acceptedOrders++;
   // A clean route set cannot be improved by changing only the insertion order.
   // If crossings remain, compare one genuinely different insertion order before
   // settling; this catches order-sensitive crossings without quadrupling every
   // exact routing pass. If that order is infeasible, continue trying the others.
   if(bestAccepted.crossings===0)return bestAccepted;
   if(acceptedOrders>=Math.max(1,Math.min(routeOrders.length,maxAcceptedOrders)))return bestAccepted;
 }
 return bestAccepted??candidates.sort((a,b)=>exactCandidateRank(a)-exactCandidateRank(b))[0]??null;
}
export function routeGpuCandidate(graph:FreePortRoutedGraph,positions:Record<string,PortPoint>,spacing=DEFAULT_FREE_PORT_SPACING,portOrderOverrides:Record<string,string[]> = {},diagnostics?:GpuRouteDiagnostics,initialSideOverrides:Record<string,FreePortSide> = {}):CandidateGeometry|null{
 const isAccepted=(candidate:CandidateGeometry|null):candidate is CandidateGeometry=>Boolean(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups);
 const routeAtSides=(sideOverrides:Record<string,FreePortSide>,orders:Record<string,string[]>)=>routeGpuCandidateWithPortSides(graph,positions,spacing,orders,sideOverrides,diagnostics);
 const initial=routeAtSides(initialSideOverrides,portOrderOverrides);if(isAccepted(initial))return initial;if(!initial)return null;let current:CandidateGeometry=initial;
 const nodeByPort=new Map<string,FreePortRoutedGraph["nodes"][number]>();for(const node of graph.nodes)for(const group of node.groups)for(const port of group.portIds)nodeByPort.set(port,node);
 for(let pass=0;pass<3;pass++){
   const failedIds=new Set([...current.laneViolationRoutes,...current.nonOrthogonalRoutes,...current.nodeViolationRoutes,...current.hard.groupBoundaryViolations]);
   const failedEdges=graph.edges.filter(edge=>failedIds.has(edge.id));
   const ports=new Set(failedEdges.flatMap(edge=>[edge.sourcePortId,...freePortEdgeTargets(edge)]));
   let best:CandidateGeometry=current;
   for(const portId of ports){const node=nodeByPort.get(portId),group=node?.groups.find(item=>item.portIds.includes(portId));if(!group)continue;const choices:FreePortSide[]=group.direction==="output"&&!isFreePortNodeEdgeAnchorGroup(group)?["east","west"]:["north","east","south","west"];
     for(const side of choices){if(side===current.sides[portId])continue;const trial=routeAtSides({...current.sides,[portId]:side},current.portOrders);if(isAccepted(trial))return trial;if(trial&&exactCandidateRank(trial)<exactCandidateRank(best))best=trial;}
   }
   if(best===current)break;current=best;
 }
 return isAccepted(current)?current:null;
}
