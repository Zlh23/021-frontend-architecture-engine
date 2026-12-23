import { diagnostics, negotiate, optimizeJoint, sequenceSeeds } from "./adaptiveLayout.ts";
import { fanoutBanks, layoutArchive, searchNeighborhoods, viewportCost } from "./structuralSearch.ts";
import { tighten } from "./constraintPacking.ts";
import { topologyPlacements } from "./topologySearch.ts";
import { refinePortAlignment } from "./portAlignment.ts";
import { DEFAULT_FREE_PORT_SPACING, MIN_NODE_GAP_FOR_ROUTING, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, resolveFreePortGraph } from "../freePortCore/freePortGraph.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import { initialPortOrders, nodePortOrderKey } from "../freePortCore/freePortGeometry.ts";
import { routeGpuCandidate, routeGpuCandidateWithPortSides, type CandidateGeometry, type GpuRouteDiagnostics } from "./gpuFinalRouter.ts";
import { analyzeOrthogonalRouteSet, type PortPoint } from "../freePortCore/routeGeometry.ts";
import type { FreePortGraph, FreePortLayout, FreePortLayoutResult, FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";

export type GpuLayoutProgress = { stage?:string; generation:number; generations:number; evaluated:number; checked:number; proxyScore:number; exactCrossings:number|null; elapsedMs?:number; bestScore?:number };
export type AlgorithmGpuResult = { diagnostics: ReturnType<typeof diagnostics>; result:FreePortLayoutResult; elapsedMs:number; gpuElapsedMs:number; gpuDevice:string; gpuCandidates:number; exactCandidates:number; generations:number; hardValid:boolean; optimizationStopped:boolean };
export type CandidateScorerInput = { nodeData:Float32Array; groupMembers:Float32Array; edgePairs:Uint32Array; nodeCount:number; seed:number; sigma:number; spacing:number; population:number; center:PortPoint };
export type CandidateScorerOutput = { scores:Float32Array; valid:Uint8Array; renderer:string; elapsedMs:number };
export type Options = { spacing?:number; seed?:number; population?:number; generations?:number; finalists?:number; maxCompactionEvaluations?:number; maxPortOrderEvaluations?:number; maxRuntimeMs?:number; onProgress?:(p:GpuLayoutProgress)=>void; onIncumbent?:(p:{result:FreePortLayoutResult;score:number;stage:string;elapsedMs:number;gpuCandidates:number;exactCandidates:number;generation:number;generations:number})=>void; candidateScorer?:(input:CandidateScorerInput)=>CandidateScorerOutput };
type Candidate = CandidateGeometry;

/** External Nodes should begin on the side implied by the directed boundary
 * flow: a peer receiving calls from the Group belongs to its right; a peer
 * providing calls into the Group belongs to its left. */
export function externalNodeFlowSidePreference(graph:FreePortGraph,nodeId:string):"left"|"right"|null{
 const owner=new Map<string,string>();for(const node of graph.nodes)for(const group of node.groups)for(const portId of group.portIds)owner.set(portId,node.id);
 let incoming=0,outgoing=0;
 for(const edge of graph.edges){if(isFreePortNodeEdge(edge))continue;const source=owner.get(edge.sourcePortId);for(const targetPort of freePortEdgeTargets(edge)){const target=owner.get(targetPort);if(target===nodeId&&source!==nodeId)incoming++;if(source===nodeId&&target!==nodeId)outgoing++;}}
 return incoming===outgoing?null:incoming>outgoing?"right":"left";
}

const GLSL_VERTEX = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
const GLSL_FRAGMENT = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D nodesTex; uniform sampler2D edgesTex; uniform sampler2D groupMembersTex;
uniform int nodeCount; uniform int edgeCount; uniform int seed; uniform float sigma; uniform float spacing; uniform vec2 layoutCenter;
out vec4 result;
uint hash0(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;return x^(x>>16u);}
float rand01(uint c,uint n,uint k){uint v=uint(seed)+c*747796405u+n*2891336453u+k*277803737u;return float(hash0(v))/4294967295.0;}
vec2 pointAt(int c,int n){vec4 d=texelFetch(nodesTex,ivec2(n,0),0);if(c==0)return d.xy;vec2 scale=vec2(.45+rand01(uint(c),64u,3u)*1.10,.45+rand01(uint(c),64u,4u)*1.10);vec2 transformed=layoutCenter+(d.xy-layoutCenter)*scale;return transformed+(vec2(rand01(uint(c),uint(n),1u),rand01(uint(c),uint(n),2u))*2.0-1.0)*sigma;}
float orient(vec2 a,vec2 b,vec2 c){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);}
bool segmentsCross(vec2 a,vec2 b,vec2 c,vec2 d){float x=orient(a,b,c),y=orient(a,b,d),z=orient(c,d,a),w=orient(c,d,b);return x*y<-.01&&z*w<-.01;}
void main(){int ci=int(gl_FragCoord.x);float l=1e20,r=-1e20,t=1e20,b=-1e20,len=0.0,overlap=0.0,crossing=0.0;bool feasible=true;
for(int i=0;i<64;i++){if(i>=nodeCount)break;vec4 a=texelFetch(nodesTex,ivec2(i,0),0);vec2 p=pointAt(ci,i),h=a.zw*.5;l=min(l,p.x-h.x);r=max(r,p.x+h.x);t=min(t,p.y-h.y);b=max(b,p.y+h.y);}
for(int i=0;i<64;i++){if(i>=nodeCount)break;vec4 ai=texelFetch(nodesTex,ivec2(i,0),0);vec2 a=pointAt(ci,i),ah=ai.zw*.5;for(int j=i+1;j<64;j++){if(j>=nodeCount)break;vec4 aj=texelFetch(nodesTex,ivec2(j,0),0);vec2 z=pointAt(ci,j),zh=aj.zw*.5;float x=ah.x+zh.x+2.0*spacing-abs(a.x-z.x),y=ah.y+zh.y+2.0*spacing-abs(a.y-z.y);if(x>0.0&&y>0.0){overlap+=min(x,y);feasible=false;}}}
float groupLeft=1e20,groupRight=-1e20,groupTop=1e20,groupBottom=-1e20;bool hasGroup=false;
for(int i=0;i<64;i++){if(i>=nodeCount)break;if(texelFetch(groupMembersTex,ivec2(i,0),0).x<.5)continue;vec4 n=texelFetch(nodesTex,ivec2(i,0),0);vec2 p=pointAt(ci,i),h=n.zw*.5;groupLeft=min(groupLeft,p.x-h.x);groupRight=max(groupRight,p.x+h.x);groupTop=min(groupTop,p.y-h.y);groupBottom=max(groupBottom,p.y+h.y);hasGroup=true;}
if(hasGroup){float clearLeft=groupLeft-3.0*spacing,clearRight=groupRight+3.0*spacing,clearTop=groupTop-3.0*spacing-26.0,clearBottom=groupBottom+3.0*spacing;for(int i=0;i<64;i++){if(i>=nodeCount)break;if(texelFetch(groupMembersTex,ivec2(i,0),0).x>.5)continue;vec4 n=texelFetch(nodesTex,ivec2(i,0),0);vec2 p=pointAt(ci,i),h=n.zw*.5;if(p.x+h.x>clearLeft&&p.x-h.x<clearRight&&p.y+h.y>clearTop&&p.y-h.y<clearBottom)feasible=false;}}
for(int i=0;i<256;i++){if(i>=edgeCount)break;vec2 e=texelFetch(edgesTex,ivec2(i,0),0).xy;int s=int(e.x),d=int(e.y);vec2 a=pointAt(ci,s),z=pointAt(ci,d);len+=abs(a.x-z.x)+abs(a.y-z.y);for(int j=i+1;j<256;j++){if(j>=edgeCount)break;vec2 f=texelFetch(edgesTex,ivec2(j,0),0).xy;if(s!=int(f.x)&&s!=int(f.y)&&d!=int(f.x)&&d!=int(f.y)&&segmentsCross(a,z,pointAt(ci,int(f.x)),pointAt(ci,int(f.y))))crossing+=1.0;}}
float w=max(1.0,r-l+2.0*spacing),h=max(1.0,b-t+2.0*spacing);/* This shader only ranks positions that already satisfy Node separation and external-Node/Group clearance. Exact route construction then enforces path constraints. */float score=feasible?len/100000.0+.12*w*h/259200.0+max(1.0,max(w/720.0,h/360.0))-1.0+overlap*1200.0+crossing*.03:1000.0;uint q=uint(clamp(score,0.0,1000.0)*10000.0);result=vec4(float((q>>16u)&255u),float((q>>8u)&255u),float(q&255u),feasible?1.0:0.0);}`;

function gpuHash(value:number):number{let x=value>>>0;x^=x>>>16;x=Math.imul(x,0x7feb352d);x^=x>>>15;x=Math.imul(x,0x846ca68b);return (x^(x>>>16))>>>0;}
function gpuRandom(seed:number,candidate:number,node:number,channel:number):number{const value=(seed+Math.imul(candidate,747796405)+Math.imul(node,2891336453)+Math.imul(channel,277803737))>>>0;return gpuHash(value)/4294967295;}
function candidatePositions(base:Float32Array,nodeCount:number,candidate:number,seed:number,sigma:number,ids:string[],center:PortPoint):Record<string,PortPoint>{if(candidate===0)return Object.fromEntries(ids.map((id,i)=>[id,{x:base[i*2],y:base[i*2+1]}]));const scaleX=.45+gpuRandom(seed,candidate,64,3)*1.10,scaleY=.45+gpuRandom(seed,candidate,64,4)*1.10;return Object.fromEntries(ids.map((id,i)=>[id,{x:center.x+(base[i*2]-center.x)*scaleX+(gpuRandom(seed,candidate,i,1)*2-1)*sigma,y:center.y+(base[i*2+1]-center.y)*scaleY+(gpuRandom(seed,candidate,i,2)*2-1)*sigma}]));}
function compileShader(gl:WebGL2RenderingContext,type:number,source:string):WebGLShader{const shader=gl.createShader(type);if(!shader)throw new Error("WebGL 无法创建 shader。");gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader)||"WebGL shader 编译失败。");return shader;}
function scoreCandidatesOnGpu(nodeData:Float32Array,groupMembers:Float32Array,edgePairs:Uint32Array,nodeCount:number,seed:number,sigma:number,spacing:number,population:number,center:PortPoint):{scores:Float32Array;valid:Uint8Array;renderer:string;elapsedMs:number}{
 if(typeof OffscreenCanvas==="undefined")throw new Error("当前 Worker 不支持 OffscreenCanvas，无法执行 GPU 搜索。");const canvas=new OffscreenCanvas(population,1);const gl=canvas.getContext("webgl2",{alpha:false,antialias:false,preserveDrawingBuffer:false,powerPreference:"high-performance"}) as WebGL2RenderingContext|null;if(!gl)throw new Error("浏览器没有可用的 WebGL2 GPU 上下文。");const ext=gl.getExtension("WEBGL_debug_renderer_info");const renderer=ext?String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)):String(gl.getParameter(gl.RENDERER));if(/swiftshader|llvmpipe|softpipe|software raster/i.test(renderer))throw new Error("WebGL 当前使用软件渲染器（"+renderer+"），已停止以免冒充 GPU 计算。");
 const started=performance.now();const checkGl=(stage:string)=>{const err=gl.getError();if(err!==gl.NO_ERROR)throw new Error("GPU "+stage+" WebGL 错误码 "+err+"。");};const program=gl.createProgram();if(!program)throw new Error("WebGL 无法创建计算程序。");gl.attachShader(program,compileShader(gl,gl.VERTEX_SHADER,GLSL_VERTEX));gl.attachShader(program,compileShader(gl,gl.FRAGMENT_SHADER,GLSL_FRAGMENT));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program)||"WebGL program link failed.");gl.useProgram(program);const vao=gl.createVertexArray();gl.bindVertexArray(vao);
 const texture=(unit:number,data:Float32Array,width:number)=>{const tex=gl.createTexture();if(!tex)throw new Error("WebGL 无法创建输入纹理。");gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,tex);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,width,1,0,gl.RGBA,gl.FLOAT,data);return tex;};
 const packedEdges=new Float32Array(Math.max(1,edgePairs.length/2)*4);for(let i=0;i<edgePairs.length/2;i++){packedEdges[i*4]=edgePairs[i*2];packedEdges[i*4+1]=edgePairs[i*2+1];}const packedGroups=new Float32Array(nodeCount*4);for(let i=0;i<nodeCount;i++)packedGroups[i*4]=groupMembers[i];const nodes=texture(0,nodeData,nodeCount),edges=texture(1,packedEdges,Math.max(1,edgePairs.length/2)),groups=texture(2,packedGroups,nodeCount);checkGl("输入纹理");gl.uniform1i(gl.getUniformLocation(program,"nodesTex"),0);gl.uniform1i(gl.getUniformLocation(program,"edgesTex"),1);gl.uniform1i(gl.getUniformLocation(program,"groupMembersTex"),2);gl.uniform1i(gl.getUniformLocation(program,"nodeCount"),nodeCount);gl.uniform1i(gl.getUniformLocation(program,"edgeCount"),edgePairs.length/2);gl.uniform1i(gl.getUniformLocation(program,"seed"),seed|0);gl.uniform1f(gl.getUniformLocation(program,"sigma"),sigma);gl.uniform1f(gl.getUniformLocation(program,"spacing"),spacing);gl.uniform2f(gl.getUniformLocation(program,"layoutCenter"),center.x,center.y);
 const out=gl.createTexture();gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,out);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,population,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);const fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,out,0);if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error("GPU 候选评分的评分帧缓冲不完整。");gl.viewport(0,0,population,1);checkGl("帧缓冲绑定");gl.drawArrays(gl.TRIANGLES,0,3);checkGl("着色器运行");const pixels=new Uint8Array(population*4);gl.readPixels(0,0,population,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);const glError=gl.getError();if(glError!==gl.NO_ERROR)throw new Error("GPU readback 返回 WebGL 错误码 "+glError+"。");const scores=new Float32Array(population),valid=new Uint8Array(population);for(let i=0;i<population;i++){scores[i]=((pixels[i*4]<<16)|(pixels[i*4+1]<<8)|pixels[i*4+2])/10000;valid[i]=pixels[i*4+3]>0?1:0;}gl.deleteTexture(nodes);gl.deleteTexture(edges);gl.deleteTexture(groups);gl.deleteTexture(out);gl.deleteFramebuffer(fb);gl.deleteProgram(program);gl.deleteVertexArray(vao);return{scores,valid,renderer,elapsedMs:performance.now()-started};
}

function seedPositions(graph:FreePortRoutedGraph,spacing:number):Record<string,PortPoint>{
  const owner=new Map<string,number>();graph.nodes.forEach((n,i)=>n.groups.forEach(g=>g.portIds.forEach(p=>owner.set(p,i))));
  const rank=graph.nodes.map(()=>0);for(let k=0;k<graph.nodes.length;k++){let changed=false;for(const edge of graph.edges)for(const target of freePortEdgeTargets(edge)){const a=owner.get(edge.sourcePortId)!,b=owner.get(target)!;if(a!==b&&rank[b]<rank[a]+1&&k<graph.nodes.length-1){rank[b]=rank[a]+1;changed=true;}}if(!changed)break;}
  const layers=new Map<number,number[]>();rank.forEach((v,i)=>layers.set(v,[...(layers.get(v)??[]),i]));const layerX=new Map<number,number>();let x=spacing*2;for(const key of [...layers.keys()].sort((a,b)=>a-b)){layerX.set(key,x+Math.max(...graph.nodes.map(n=>n.width))/2);x+=Math.max(...graph.nodes.map(n=>n.width))+spacing*5;}
  const result:Record<string,PortPoint>={};for(const [r,indices] of layers)indices.forEach((i,j)=>{const n=graph.nodes[i];result[n.id]={x:layerX.get(r)!,y:(j-(indices.length-1)/2)*(Math.max(72,layoutNodeHeight(n))+spacing*3)};});
  // Start B from a positionally feasible arrangement. The generic layer seed
  // can put peer-environment Nodes inside the Group clearance band; random
  // jitter around that invalid seed is not a reliable way out.
  const members=graph.nodes.filter(node=>node.containerGroupId),outside=graph.nodes.filter(node=>!node.containerGroupId);
  if(members.length&&outside.length){
    const left=Math.min(...members.map(node=>result[node.id].x-node.width/2)),right=Math.max(...members.map(node=>result[node.id].x+node.width/2)),top=Math.min(...members.map(node=>result[node.id].y-layoutNodeHeight(node)/2)),bottom=Math.max(...members.map(node=>result[node.id].y+layoutNodeHeight(node)/2));
    const neighbors=new Map(graph.nodes.map(node=>[node.id,new Set<string>()]));for(const edge of graph.edges){const source=graph.nodes[owner.get(edge.sourcePortId)!]?.id;for(const targetPort of freePortEdgeTargets(edge)){const target=graph.nodes[owner.get(targetPort)!]?.id;if(source&&target&&source!==target){neighbors.get(source)?.add(target);neighbors.get(target)?.add(source);}}}
    const sideGroups:{left:typeof outside;right:typeof outside}={left:[],right:[]};
    for(const node of outside){const leftX=left-3*spacing-node.width/2,rightX=right+3*spacing+node.width/2,preference=externalNodeFlowSidePreference(graph,node.id);const distanceCost=(x:number)=>[...(neighbors.get(node.id)??[])].reduce((sum,id)=>sum+Math.abs(x-result[id].x),0);const sideCost=(side:"left"|"right",x:number)=>distanceCost(x)+(preference&&preference!==side?spacing*100:0);sideGroups[sideCost("left",leftX)<=sideCost("right",rightX)?"left":"right"].push(node);}
    for(const side of ["left","right"] as const){const stack=sideGroups[side].sort((a,b)=>result[a.id].y-result[b.id].y||a.id.localeCompare(b.id)),heights=stack.map(layoutNodeHeight),total=heights.reduce((sum,height)=>sum+height,0)+spacing*2*Math.max(0,stack.length-1);let y=(top+bottom)/2-total/2;
      stack.forEach((node,index)=>{const height=heights[index];result[node.id]={x:side==="left"?left-3*spacing-node.width/2:right+3*spacing+node.width/2,y:y+height/2};y+=height+spacing*2;});
    }
  }
  return result;
}
function footprint(c:Candidate,spacing:number):{width:number;height:number;area:number;ratioError:number}{
 const points=[...Object.values(c.geometry.bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(c.groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...c.routes.flatMap(r=>r.sections?.flatMap(s=>s.points)??r.points)];
 const width=Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))+2*spacing,height=Math.max(...points.map(p=>p.y))-Math.min(...points.map(p=>p.y))+2*spacing;
 return{width,height,area:width*height,ratioError:Math.abs(width/Math.max(1,height)-2)};
}
export function compactnessCost(width:number,height:number,area=width*height):number{
 // Keep viewport overflow and total footprint in balance. A raw pixel-height
 // penalty made a very wide single row win even when a two-row arrangement
 // used less canvas area and fit the viewport substantially better.
 return viewportCost(width,height)+0.8*area/(720*360)+0.08*height/360;
}
function objective(c:Candidate,spacing:number):number{
 const f=footprint(c,spacing);
 // One crossing trades against 15% of a viewport dimension at full scale.
 // Crossing count is a hard ordering objective for feasible layouts: no amount
 // of footprint savings should make the solver keep a known avoidable
 // intersection. Footprint and viewport fit decide between feasible shapes;
 // height only acts as a light tie-breaker so a flat row cannot dominate.
 return c.crossings*1_000_000+compactnessCost(f.width,f.height,f.area)
   +(c.length+52*c.bends)/100000;
}
function rank(c:Candidate,spacing:number):number{return !(c.hard.ok&&c.routesClearOfNodes)?1e12+c.crossings*1e9+(c.hard.pairwiseClear?0:1e8)+(c.routesClearOfNodes?0:1e7)+(c.hard.laneClean?0:1e6):objective(c,spacing);}
function orderKey(orders:Record<string,string[]>):string{return JSON.stringify(Object.keys(orders).sort().map(key=>[key,orders[key]]));}
/** Build legal one-Port relocations; only groups explicitly marked variable may move. */
function portOrderNeighbors(graph:FreePortRoutedGraph,orders:Record<string,string[]>):Record<string,string[]>[]{
 const result:Record<string,string[]>[]=[],seen=new Set<string>(),
   add=(candidate:Record<string,string[]>)=>{const key=orderKey(candidate);if(key!==orderKey(orders)&&!seen.has(key)){seen.add(key);result.push(candidate);}};
 for(const node of graph.nodes){
   const sharedKey=nodePortOrderKey(node.id),shared=orders[sharedKey];
   for(const group of node.groups){if(group.order!=="variable"||group.portIds.length<2)continue;const current=orders[group.id]??group.portIds;
     for(let from=0;from<current.length;from++)for(let to=0;to<current.length;to++){
       if(from===to)continue;const moved=[...current], [port]=moved.splice(from,1);moved.splice(to,0,port);
       const candidate={...orders,[group.id]:moved};
       if(shared){const groupPorts=new Set(group.portIds),indices:number[]=[];shared.forEach((id,index)=>{if(groupPorts.has(id))indices.push(index);});if(indices.length===moved.length){const nextShared=[...shared];indices.forEach((index,i)=>nextShared[index]=moved[i]);candidate[sharedKey]=nextShared;}}
       add(candidate);
     }
   }
 }
 return result;
}
/** Exact local search lets movable Interface order compete with routes at the same Node positions. */
function improvePortOrders(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=Number.POSITIVE_INFINITY):{candidate:Candidate;evaluated:number}{
 let current=seed,evaluated=0;const visited=new Set([orderKey(seed.portOrders)]);
 for(;;){let next=current;for(const orders of portOrderNeighbors(graph,current.portOrders)){if(evaluated>=maxEvaluations)break;const key=orderKey(orders);if(visited.has(key))continue;visited.add(key);const candidate=routeGpuCandidateWithPortSides(graph,current.positions,spacing,orders,current.sides,undefined,2);evaluated++;if(candidate&&rank(candidate,spacing)<rank(next,spacing))next=candidate;}
   if(next===current)break;current=next;
 }
 return{candidate:current,evaluated};
}
type CrossingPair={edgeA:string;edgeB:string;portsA:string[];portsB:string[];pathKeysA:string[];pathKeysB:string[]};
function crossingPathKeys(routeA:Candidate["routes"][number],routeB:Candidate["routes"][number],edgeA:string,edgeB:string):string[]{
 const sectionsA=routeA.sections??[{id:routeA.id,role:"trunk" as const,points:routeA.points}],sectionsB=routeB.sections??[{id:routeB.id,role:"trunk" as const,points:routeB.points}],keys=new Set<string>();
 const isEndpoint=(route:Candidate["routes"][number],p:PortPoint)=>[route.points[0],route.points.at(-1)!].some(q=>Math.abs(q.x-p.x)<.01&&Math.abs(q.y-p.y)<.01);
 for(const a of sectionsA)for(const b of sectionsB)for(let ai=1;ai<a.points.length;ai++)for(let bi=1;bi<b.points.length;bi++){
   const a1=a.points[ai-1],a2=a.points[ai],b1=b.points[bi-1],b2=b.points[bi],aHorizontal=Math.abs(a1.y-a2.y)<.01,bHorizontal=Math.abs(b1.y-b2.y)<.01;if(aHorizontal===bHorizontal)continue;
   const horizontal=aHorizontal?[a1,a2]:[b1,b2],vertical=aHorizontal?[b1,b2]:[a1,a2],point={x:vertical[0].x,y:horizontal[0].y};
   if(point.x<Math.min(horizontal[0].x,horizontal[1].x)-.01||point.x>Math.max(horizontal[0].x,horizontal[1].x)+.01||point.y<Math.min(vertical[0].y,vertical[1].y)-.01||point.y>Math.max(vertical[0].y,vertical[1].y)+.01)continue;
   if(isEndpoint(routeA,point)&&isEndpoint(routeB,point))continue;
   keys.add(a.targetPortId?`${edgeA}::target:${a.targetPortId}`:edgeA);keys.add(b.targetPortId?`${edgeB}::target:${b.targetPortId}`:edgeB);
 }
 return [...keys];
}
/** Find every logical route pair participating in one or more actual intersections. */
export function crossingPortPairs(graph:FreePortRoutedGraph,candidate:Candidate):CrossingPair[]{
 const edgeById=new Map(graph.edges.map(edge=>[edge.id,edge])),pairs:CrossingPair[]=[];
 for(let i=0;i<candidate.routes.length;i++)for(let j=i+1;j<candidate.routes.length;j++){
   const a=candidate.routes[i],b=candidate.routes[j];
   if(!analyzeOrthogonalRouteSet([a,b],0,{laneClearance:false,spacingPreference:false}).crossings)continue;
   const edgeA=edgeById.get(a.id),edgeB=edgeById.get(b.id);if(!edgeA||!edgeB)continue;
   pairs.push({edgeA:edgeA.id,edgeB:edgeB.id,portsA:[edgeA.sourcePortId,...freePortEdgeTargets(edgeA)],portsB:[edgeB.sourcePortId,...freePortEdgeTargets(edgeB)],pathKeysA:crossingPathKeys(a,b,edgeA.id,edgeB.id).filter(key=>key.startsWith(`${edgeA.id}::`)||key===edgeA.id),pathKeysB:crossingPathKeys(a,b,edgeA.id,edgeB.id).filter(key=>key.startsWith(`${edgeB.id}::`)||key===edgeB.id)});
 }
 return pairs;
}
/** Enumerate input-port swaps at a shared receiver identified by real route crossings. */
export function crossingInputPortSwaps(graph:FreePortRoutedGraph,candidate:Candidate):Array<[string,string,string]>{
 const edgeById=new Map(graph.edges.map(edge=>[edge.id,edge])),owner=new Map<string,FreePortRoutedGraph["nodes"][number]>(),groupByPort=new Map<string,FreePortRoutedGraph["nodes"][number]["groups"][number]>();
 for(const node of graph.nodes)for(const group of node.groups)for(const portId of group.portIds){owner.set(portId,node);groupByPort.set(portId,group);}
 const result:Array<[string,string,string]>=[],seen=new Set<string>();
 for(const pair of crossingPortPairs(graph,candidate)){
   const edgeA=edgeById.get(pair.edgeA),edgeB=edgeById.get(pair.edgeB);if(!edgeA||!edgeB)continue;
   for(const portA of freePortEdgeTargets(edgeA))for(const portB of freePortEdgeTargets(edgeB)){
     const nodeA=owner.get(portA),nodeB=owner.get(portB),groupA=groupByPort.get(portA),groupB=groupByPort.get(portB);
     if(!nodeA||nodeA!==nodeB||!groupA||groupA!==groupB||groupA.direction!=="input"||groupA.order!=="variable")continue;
     const key=`${nodeA.id}\u0000${groupA.id}\u0000${[portA,portB].sort().join("\u0000")}`;
     if(seen.has(key))continue;seen.add(key);result.push([nodeA.id,portA,portB]);
   }
 }
 return result;
}
export function swapInputPortOrder(graph:FreePortRoutedGraph,orders:Record<string,string[]>,nodeId:string,portA:string,portB:string):Record<string,string[]>|null{
 const node=graph.nodes.find(item=>item.id===nodeId),group=node?.groups.find(item=>item.portIds.includes(portA)&&item.portIds.includes(portB));
 if(!node||!group||group.direction!=="input"||group.order!=="variable")return null;
 const current=orders[group.id]??group.portIds,from=current.indexOf(portA),to=current.indexOf(portB);if(from<0||to<0||from===to)return null;
 const moved=[...current];[moved[from],moved[to]]=[moved[to],moved[from]];
 const candidate={...orders,[group.id]:moved},sharedKey=nodePortOrderKey(node.id),shared=orders[sharedKey];
 if(shared){const groupPorts=new Set(group.portIds),indices:number[]=[];shared.forEach((id,index)=>{if(groupPorts.has(id))indices.push(index);});if(indices.length===moved.length){const nextShared=[...shared];indices.forEach((index,i)=>nextShared[index]=moved[i]);candidate[sharedKey]=nextShared;}}
 return candidate;
}
/** Jointly enumerate the variable input orders involved in active crossings.
 * A crossing can require two receiver groups to change together; a greedy
 * one-swap walk rejects the neutral intermediate and gets trapped forever. */
function improveCrossingInputPortOrders(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=128):{candidate:Candidate;evaluated:number}{
 const owner=new Map<string,{node:FreePortRoutedGraph["nodes"][number];group:FreePortRoutedGraph["nodes"][number]["groups"][number]}>();
 for(const node of graph.nodes)for(const group of node.groups)for(const portId of group.portIds)owner.set(portId,{node,group});
 const involved=new Map<string,{node:FreePortRoutedGraph["nodes"][number];group:FreePortRoutedGraph["nodes"][number]["groups"][number]}>();
 const edges=new Map(graph.edges.map(edge=>[edge.id,edge]));
 for(const pair of crossingPortPairs(graph,seed))for(const edgeId of [pair.edgeA,pair.edgeB]){
   const edge=edges.get(edgeId);if(!edge)continue;
   for(const portId of freePortEdgeTargets(edge)){
     const item=owner.get(portId);if(item?.group.direction==="input"&&item.group.order==="variable"&&item.group.portIds.length>1)involved.set(item.group.id,item);
   }
 }
 const groups=[...involved.values()];if(!groups.length)return{candidate:seed,evaluated:0};
 const permutations=(values:string[]):string[][]=>{
   const result:string[][]=[],visit=(prefix:string[],rest:string[])=>{if(!rest.length){result.push(prefix);return;}for(let i=0;i<rest.length;i++)visit([...prefix,rest[i]],[...rest.slice(0,i),...rest.slice(i+1)]);};visit([],values);return result;
 };
 const alternatives=groups.map(({node,group})=>({node,group,orders:permutations(seed.portOrders[group.id]??group.portIds)}));
 let best=seed,evaluated=0;const selected=new Map<string,string[]>(),visited=new Set<string>([orderKey(seed.portOrders)]);
 const evaluate=(index:number)=>{
   if(evaluated>=maxEvaluations)return;
   if(index<alternatives.length){const alternative=alternatives[index];for(const order of alternative.orders){selected.set(alternative.group.id,order);evaluate(index+1);if(evaluated>=maxEvaluations)break;}selected.delete(alternative.group.id);return;}
   const orders={...seed.portOrders};
   for(const alternative of alternatives){
     const order=selected.get(alternative.group.id)!;orders[alternative.group.id]=order;
     const sharedKey="$node:"+alternative.node.id+":ports",shared=orders[sharedKey];
     if(shared){const members=new Set(alternative.group.portIds),indices:number[]=[];shared.forEach((id,index)=>{if(members.has(id))indices.push(index);});if(indices.length===order.length){const next=[...shared];indices.forEach((index,i)=>next[index]=order[i]);orders[sharedKey]=next;}}
   }
   const key=orderKey(orders);if(visited.has(key))return;visited.add(key);
   const candidate=routeGpuCandidateWithPortSides(graph,seed.positions,spacing,orders,seed.sides,undefined,1,{},undefined,true);evaluated++;
   if(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups&&rank(candidate,spacing)<rank(best,spacing))best=candidate;
 };
 evaluate(0);
 return{candidate:best,evaluated};
}
/**
 * Positions and endpoint sides are separate search variables. Route crossings
 * directly identify the small set of Ports whose side choices can resolve the
 * conflict, so search their joint assignments instead of silently re-inferring
 * every side from Node centers after each positional move.
 */
function improveCrossingPortSides(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=128):{candidate:Candidate;evaluated:number}{
 let evaluated=0,best=seed,beam=[seed];
 const sideSignature=(candidate:Candidate)=>JSON.stringify(Object.keys(candidate.sides).sort().map(key=>[key,candidate.sides[key]]));
 // A single conflict can need a neutral side change before another conflict
 // becomes routable. Keep a small beam of equally crossing-clean assignments
 // and apply the next observed conflict to each one instead of greedily
 // discarding every non-improving intermediate.
 for(let round=0;round<3&&evaluated<maxEvaluations;round++){
   const next:Candidate[]=[],visited=new Set<string>();
   const work=beam.reduce((sum,state)=>sum+Math.max(1,crossingPortPairs(graph,state).length),0);
   let remainingWork=work;
   for(const current of beam){
     const pairs=crossingPortPairs(graph,current);
     for(const pair of pairs){
       const pairBudget=Math.ceil((maxEvaluations-evaluated)/Math.max(1,remainingWork--)),pairStart=evaluated;
       const crossedTargets=(edgeId:string,keys:string[],fallback:string[])=>{const prefix=edgeId+"::target:",targets=keys.filter(key=>key.startsWith(prefix)).map(key=>key.slice(prefix.length));return [...new Set(targets.length?targets:fallback)];};
       const portsA=crossedTargets(pair.edgeA,pair.pathKeysA,pair.portsA),portsB=crossedTargets(pair.edgeB,pair.pathKeysB,pair.portsB);
       const edgeA=graph.edges.find(edge=>edge.id===pair.edgeA),edgeB=graph.edges.find(edge=>edge.id===pair.edgeB);if(!edgeA||!edgeB)continue;
       const groupFor=(portId:string)=>graph.nodes.flatMap(node=>node.groups).find(group=>group.portIds.includes(portId));
       const choices=(portId:string):FreePortSide[]=>{const group=groupFor(portId);return group&&isFreePortNodeEdgeAnchorGroup(group)?[current.sides[portId]]:["north","east","south","west"];};
       for(const portA of portsA)for(const portB of portsB){
         const sourceA=edgeA.sourcePortId,sourceB=edgeB.sourcePortId,variantsA=[choices(sourceA),choices(portA)],variantsB=[choices(sourceB),choices(portB)];
         for(const sourceSideA of variantsA[0])for(const targetSideA of variantsA[1])for(const sourceSideB of variantsB[0])for(const targetSideB of variantsB[1]){
           if(evaluated-pairStart>=pairBudget||evaluated>=maxEvaluations)break;
           const overrides={...current.sides,[sourceA]:sourceSideA,[portA]:targetSideA,[sourceB]:sourceSideB,[portB]:targetSideB};
           const key=JSON.stringify([current.positions,current.portOrders,overrides]);if(visited.has(key))continue;visited.add(key);
           const candidate=routeGpuCandidateWithPortSides(graph,current.positions,spacing,current.portOrders,overrides,undefined,4,{},undefined,true);evaluated++;
           if(!candidate?.hard.ok||!candidate.routesClearOfNodes||!candidate.nodesOutsideGroups||candidate.crossings>seed.crossings)continue;
           if(rank(candidate,spacing)<rank(best,spacing))best=candidate;
           next.push(candidate);
         }
       }
     }
   }
   const unique=new Map<string,Candidate>();
   for(const candidate of next.sort((a,b)=>a.crossings-b.crossings||rank(a,spacing)-rank(b,spacing)))if(!unique.has(sideSignature(candidate)))unique.set(sideSignature(candidate),candidate);
   beam=[...unique.values()].slice(0,4);
   if(!beam.length||best.crossings===0)break;
 }
 return{candidate:best,evaluated};
}
/** Reorder exact routing around the currently observed conflict edges. The
 * conflict pair is placed at the end in both orders so each route is searched
 * with the rest of the graph already reserved; this gives the router a chance
 * to detour around several other lines instead of accepting its first greedy
 * route. */
function improveCrossingRouteOrders(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=128):{candidate:Candidate;evaluated:number}{
 let current=seed,evaluated=0;
 for(let round=0;round<2&&evaluated<maxEvaluations;round++){
   let best=current;const pairs=crossingPortPairs(graph,current),visited=new Set<string>();
   for(const pair of pairs){
     const rest=graph.edges.map(edge=>edge.id).filter(id=>id!==pair.edgeA&&id!==pair.edgeB);
     const orders:string[][]=[
       [...rest,pair.edgeA,pair.edgeB],[...rest,pair.edgeB,pair.edgeA],
       [pair.edgeA,pair.edgeB,...rest],[pair.edgeB,pair.edgeA,...rest],
       [pair.edgeA,...rest,pair.edgeB],[pair.edgeB,...rest,pair.edgeA],
     ];
     // A route-order permutation alone often reproduces the same shortest path.
     // Vary the path-search tie/turn policy for the actual conflicting pair too;
     // each completed graph is still judged by the exact whole-layout scorer.
     const combinations:Array<[string,string,number,number]>=[];
     const keysA=pair.pathKeysA.length?pair.pathKeysA:[pair.edgeA],keysB=pair.pathKeysB.length?pair.pathKeysB:[pair.edgeB];
     for(const keyA of keysA)for(const keyB of keysB)for(let a=0;a<4;a++)for(let b=0;b<4;b++)combinations.push([keyA,keyB,a,b]);
     const pairBudget=Math.max(1,Math.floor((maxEvaluations-evaluated)/Math.max(1,pairs.length)));
     let tried=0;
     for(const [keyA,keyB,variantA,variantB] of combinations){
       if(evaluated>=maxEvaluations||tried>=pairBudget)break;
       const overrides={ [keyA]:variantA, [keyB]:variantB };
       const key=`${keyA}:${variantA}|${keyB}:${variantB}`;if(visited.has(key))continue;visited.add(key);
       const candidate=routeGpuCandidateWithPortSides(graph,current.positions,spacing,current.portOrders,current.sides,undefined,4,overrides,orders[tried%orders.length],true);evaluated++;tried++;
       if(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups&&rank(candidate,spacing)<rank(best,spacing))best=candidate;
     }
     if(evaluated>=maxEvaluations)break;
   }
   if(best===current)break;current=best;
 }
 return{candidate:current,evaluated};
}
// Close a whole strip of white space at once. Moving all nodes beyond the
// cut together keeps their aligned ports and relative positions intact.
function compactBands(graph: FreePortRoutedGraph, seed: Candidate, spacing: number,
  limit: number, stop: () => boolean) {
  let current = seed, evaluated = 0;
  for (let pass = 0; pass < 4 && evaluated < limit && !stop(); pass++) {
    let best = current;
    for (const axis of ["x", "y"] as const) {
      const size = axis === "x" ? "width" : "height";
      const bounds = current.geometry.bounds;
      const nodes = [...graph.nodes].sort((a, b) => bounds[a.id][axis] - bounds[b.id][axis]);
      let end = -Infinity;
      for (let i = 1; i < nodes.length; i++) {
        const previous = bounds[nodes[i - 1].id];
        end = Math.max(end, previous[axis] + previous[size]);
        const gap = bounds[nodes[i].id][axis] - end;
        for (const margin of [MIN_NODE_GAP_FOR_ROUTING(spacing), spacing * 3, spacing * 4]) {
          if (gap <= margin + 0.01 || evaluated >= limit || stop()) break;
          const positions = { ...current.positions };
          for (const n of nodes.slice(i)) {
            const p = positions[n.id];
            positions[n.id] = { ...p, [axis]: p[axis] - gap + margin };
          }
          evaluated++;
          const c = routeGpuCandidateWithPortSides(graph, positions, spacing, current.portOrders, current.sides);
          if (c?.hard.ok && c.routesClearOfNodes && c.nodesOutsideGroups && rank(c, spacing) < rank(best, spacing)) best = c;
        }
      }
    }
    if (best === current) break;
    current = best;
  }
  return { candidate: current, evaluated };
}

function serialize(_graph:FreePortRoutedGraph,orders:Record<string,string[]>,c:Candidate,spacing:number):FreePortLayout{
 const round=(v:number)=>Math.round(v*1000)/1000,bounds=Object.fromEntries(Object.entries(c.geometry.bounds).map(([id,b])=>[id,{x:round(b.x),y:round(b.y),width:round(b.width),height:round(b.height)}])),groupBounds=Object.fromEntries(Object.entries(c.groupBounds).map(([id,b])=>[id,{x:round(b.x),y:round(b.y),width:round(b.width),height:round(b.height)}]));
 const routes=c.routes.map(r=>({id:r.id,points:r.points.map(p=>({x:round(p.x),y:round(p.y)})),sections:r.sections?.map(s=>({...s,points:s.points.map(p=>({x:round(p.x),y:round(p.y)}))})),junctions:r.junctions?.map(p=>({x:round(p.x),y:round(p.y)}))}));
 const pts=[...Object.values(bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...routes.flatMap(r=>r.sections?.flatMap(s=>s.points)??r.points)];const left=Math.min(...pts.map(p=>p.x))-spacing,top=Math.min(...pts.map(p=>p.y))-spacing,right=Math.max(...pts.map(p=>p.x))+spacing,bottom=Math.max(...pts.map(p=>p.y))+spacing,f=footprint(c,spacing);
 const shapeCost=f.area*0.008+Math.pow((f.width-720)/720,2)*180+Math.pow((f.height-360)/360,2)*180;
 return{positions:c.positions,portOrders:structuredClone(orders),bounds,containerGroupBounds:groupBounds,graphBounds:{x:round(left),y:round(top),width:round(right-left),height:round(bottom-top)},ports:Object.fromEntries(Object.entries(c.geometry.ports).map(([id,p])=>[id,{x:round(p.x),y:round(p.y)}])),portSides:c.geometry.sides,routes,crossings:c.crossings,improvingNodeSwaps:0,improvingPortReorders:0,quality:{crossings:c.crossings,laneViolations:c.hard.laneClean?0:1,bends:c.bends,nodeOverlaps:c.nodeOverlaps,totalLength:Math.round(c.length),routeCost:Math.round(c.length+c.bends*52),shapeCost:round(shapeCost),aspectRatioError:f.ratioError,sideConflictPenalty:0,directionPreferencePenalty:0,spacingPreference:0,compactGapPenalty:0},geometryChecks:{ok:c.hard.ok&&c.routesClearOfNodes&&c.nodesOutsideGroups,pairwiseClear:c.hard.pairwiseClear,laneClean:c.hard.laneClean,portLabelsClean:c.hard.portLabelsClean,portLabelCollisions:c.hard.portLabelCollisions,orthogonal:c.hard.orthogonal,groupBoundaryClean:c.hard.groupBoundaryClean,groupBoundaryViolations:c.hard.groupBoundaryViolations,routesClearOfNodes:c.routesClearOfNodes,nodesOutsideGroups:c.nodesOutsideGroups},geometryFailureIds:{lane:c.laneViolationRoutes,orthogonal:c.nonOrthogonalRoutes,node:c.nodeViolationRoutes},totalLength:Math.round(c.length)};
}

/** Compare structured placements and population finalists with the same exact router. */
export async function layoutFreePortGraphGpu(inputGraph:FreePortGraph,options:Options={}):Promise<AlgorithmGpuResult>{
 const started=performance.now(),spacing=options.spacing??DEFAULT_FREE_PORT_SPACING,population=Math.max(64,Math.min(2048,options.population??512)),generations=Math.max(1,Math.min(12,options.generations??6)),finalists=Math.max(1,Math.min(24,options.finalists??8)),maxRuntimeMs=Math.max(1000,options.maxRuntimeMs??600000),searchBudgetMs=maxRuntimeMs*0.65;
 const graph=resolveFreePortGraph(inputGraph,spacing);if(!graph.edges.length)throw new Error("布局至少需要一条连线。");if(graph.nodes.length>64||graph.edges.length>256)throw new Error("Algorithm B 容量为 64 Nodes / 256 Edges。");
 // Cover the complete one-group port-order neighborhood at least once. A
 // fixed budget of eight inspected only whichever output groups happened to
 // appear first in the graph, leaving later receiving-side port orders unseen.
 const portOrderNeighborhoodSize=graph.nodes.reduce((sum,node)=>sum+node.groups.reduce((groupSum,group)=>groupSum+(group.order==="variable"?group.portIds.length*(group.portIds.length-1):0),0),0);
 const maxPortOrderEvaluations=Math.max(0,options.maxPortOrderEvaluations??Math.min(128,Math.max(8,portOrderNeighborhoodSize)));
 const owner=new Map<string,number>();graph.nodes.forEach((n,i)=>n.groups.forEach(g=>g.portIds.forEach(p=>owner.set(p,i))));const pairs:number[]=[];for(const edge of graph.edges)for(const target of freePortEdgeTargets(edge)){const a=owner.get(edge.sourcePortId),b=owner.get(target);if(a!==undefined&&b!==undefined&&a!==b)pairs.push(a,b);}
 const edgePairs=new Uint32Array(pairs),base0=seedPositions(graph,spacing),nodeIds=graph.nodes.map(n=>n.id),basePos=new Float32Array(graph.nodes.flatMap(n=>[base0[n.id].x,base0[n.id].y]));
 const nodeData=new Float32Array(graph.nodes.flatMap((node,i)=>[basePos[i*2],basePos[i*2+1],node.width,layoutNodeHeight(node)]));
 const groupMembers=new Float32Array(graph.nodes.map(node=>node.containerGroupId?1:0));
 let base=basePos,baseOrders=initialPortOrders(graph),best:Candidate|null=null,initial:Candidate|null=null,checked=0,evaluated=0,gpuFeasibleCandidates=0,exactRoutedCandidates=0,gpuElapsedMs=0,gpuDevice="",optimizationStopped=false,lastPublishedScore=Number.POSITIVE_INFINITY,currentGeneration=0;const routeDiagnostics:GpuRouteDiagnostics={rejections:{},examples:{}};
 const valid=(candidate:Candidate|null):candidate is Candidate=>Boolean(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups);
 const archive=layoutArchive(c=>footprint(c,spacing),c=>rank(c,spacing));
 const publish=(candidate:Candidate,stage:string)=>{
   if(!valid(candidate))return;
   archive.add(candidate);
   if(!initial)initial=candidate;
   const score=rank(candidate,spacing);
   if(score>=lastPublishedScore)return;
   best=candidate;lastPublishedScore=score;
   options.onIncumbent?.({result:{initial:serialize(graph,initial.portOrders,initial,spacing),optimized:serialize(graph,best.portOrders,best,spacing)},score,stage,elapsedMs:performance.now()-started,gpuCandidates:evaluated,exactCandidates:checked,generation:currentGeneration,generations});
 };
 // First establish feasibility with complete, structured proposals.
 // Population scoring only starts after this independent routing pass.
 const deadlineReached=()=>performance.now()-started>=maxRuntimeMs;
 const searchBudgetReached=()=>performance.now()-started>=searchBudgetMs;
 const report=diagnostics();
 let repairBudget = 6;
 // Structural seeds encode global axis choices directly. Run them before the
 // much slower topology neighborhood; otherwise a dense graph can exhaust the
 // shared search budget before the DAG layering proposals are ever evaluated.
 let seedIndex=0;
 for(const positions of sequenceSeeds(graph,spacing)){
   if(searchBudgetReached()||report.structures>=12)break;
   report.structures++;checked++;
   let trial=routeGpuCandidateWithPortSides(graph,positions,spacing,baseOrders,{},routeDiagnostics,4,{},undefined,true);
   if(trial&&(!trial.hard.ok||!trial.nodesOutsideGroups||!trial.routesClearOfNodes)&&trial.laneViolationRoutes.length>0&&repairBudget>0){
     repairBudget--;checked++;
     const repaired=routeGpuCandidate(graph,positions,spacing,baseOrders,routeDiagnostics,trial.sides);
     if(valid(repaired))trial=repaired;
     else{const before=report.rounds,negotiated=negotiate(graph,trial,spacing,report,searchBudgetReached);checked+=report.rounds-before;if(valid(negotiated))trial=negotiated;}
   }
   if(trial){const f=footprint(trial,spacing);report.seedCandidates.push({index:seedIndex,valid:valid(trial),width:f.width,height:f.height,crossings:trial.crossings});}
   else report.seedCandidates.push({index:seedIndex,valid:false,width:0,height:0,crossings:-1});
   seedIndex++;
   if(valid(trial))archive.add(trial);
   if(valid(trial)&&(!best||rank(trial,spacing)<rank(best,spacing)))publish(trial,"序列对结构压缩");
 }
 for (const placement of topologyPlacements(graph, spacing)) {
   if (searchBudgetReached()) break;
   checked++;
   const candidate = routeGpuCandidateWithPortSides(graph, placement.positions, spacing, placement.orders, placement.sides, routeDiagnostics);
   if (candidate?.hard.ok && candidate.nodesOutsideGroups && candidate.routesClearOfNodes) publish(candidate, "拓扑分层与折返排列");
   else if (candidate !== null && candidate.laneViolationRoutes.length <= 3 && repairBudget > 0) {
     repairBudget--;
     checked++;
     const repaired = routeGpuCandidate(graph, placement.positions, spacing, placement.orders, routeDiagnostics, placement.sides);
     if (valid(repaired)) publish(repaired, "通道冲突修复");
     else {
       const before=report.rounds;
       const negotiated=negotiate(graph,candidate,spacing,report,searchBudgetReached);
       checked+=report.rounds-before;
       if(valid(negotiated))publish(negotiated,"拥塞通道协商");
     }
   }
 }
 if (!searchBudgetReached() || !best) {
   checked++;
   const seedCandidate = routeGpuCandidate(graph, base0, spacing, baseOrders, routeDiagnostics);
   if (valid(seedCandidate)) publish(seedCandidate, "依赖分层");
 }
 for (const {positions,sides,orders} of fanoutBanks(graph,spacing)) {
   if (searchBudgetReached() || (best && (best as Candidate).crossings === 0)) break;
   checked++;
   const trial = routeGpuCandidateWithPortSides(graph,positions,spacing,orders,sides,routeDiagnostics,1,{},undefined,true);
   if (valid(trial)) publish(trial,"依赖折叠与通道分配");
 }

 const structuredBest = best as Candidate | null;
 if (structuredBest) {
   base = new Float32Array(graph.nodes.flatMap(n => [structuredBest.positions[n.id].x, structuredBest.positions[n.id].y]));
   baseOrders = structuredBest.portOrders;
 }
 for(let generation=0;generation<generations;generation++){
   if(searchBudgetReached()){optimizationStopped=true;break;}
   currentGeneration=generation+1;
   const sigma=generation===0?240:Math.max(10,240*Math.pow(0.64,generation)),seed=((options.seed??90210)+generation*997)>>>0;
   const center={x:graph.nodes.reduce((sum,_node,i)=>sum+base[i*2],0)/graph.nodes.length,y:graph.nodes.reduce((sum,_node,i)=>sum+base[i*2+1],0)/graph.nodes.length};
   const scorerInput:CandidateScorerInput={nodeData:new Float32Array(graph.nodes.flatMap((node,i)=>[base[i*2],base[i*2+1],node.width,nodeData[i*4+3]])),groupMembers,edgePairs,nodeCount:graph.nodes.length,seed,sigma,spacing,population,center};
   const batch=options.candidateScorer?options.candidateScorer(scorerInput):scoreCandidatesOnGpu(scorerInput.nodeData,scorerInput.groupMembers,scorerInput.edgePairs,scorerInput.nodeCount,scorerInput.seed,scorerInput.sigma,scorerInput.spacing,scorerInput.population,scorerInput.center);gpuElapsedMs+=batch.elapsedMs;gpuDevice=batch.renderer;evaluated+=population;
   // Hard position constraints are enforced inside the GPU scorer. Only
   // feasible candidates consume the expensive exact-route budget.
   const feasibleIndices=Array.from({length:population},(_,i)=>i).filter(i=>batch.valid[i]===1).sort((a,b)=>batch.scores[a]-batch.scores[b]);gpuFeasibleCandidates+=feasibleIndices.length;const top=feasibleIndices.slice(0,finalists);if(batch.valid[0]===1&&!top.includes(0)){if(top.length>=finalists)top[top.length-1]=0;else top.push(0);}top.sort((a,b)=>batch.scores[a]-batch.scores[b]);let generationBest:Candidate|null=null;
   for(const ci of top){if(searchBudgetReached()){optimizationStopped=true;break;}const positions=candidatePositions(base,graph.nodes.length,ci,seed,sigma,nodeIds,center);checked++;const candidate:Candidate|null=best ? routeGpuCandidateWithPortSides(graph,positions,spacing,baseOrders,{},routeDiagnostics) : routeGpuCandidate(graph,positions,spacing,baseOrders,routeDiagnostics);if(!candidate)continue;exactRoutedCandidates++;archive.add(candidate);if(!generationBest||rank(candidate,spacing)<rank(generationBest,spacing))generationBest=candidate;}
   // Search movable ports once on the best routed arrangement, instead of
   // repeating the same neighborhood for every retained generation.
   if(valid(generationBest)&&(!best||rank(generationBest,spacing)<rank(best,spacing))){best=generationBest;publish(generationBest,"位置搜索");}
   options.onProgress?.({stage:"位置搜索",generation:generation+1,generations,evaluated,checked,proxyScore:top.length?batch.scores[top[0]]:Number.POSITIVE_INFINITY,exactCrossings:best?.crossings??null,elapsedMs:performance.now()-started,bestScore:best?rank(best,spacing):undefined});if(best?.hard.ok&&best.routesClearOfNodes&&best.nodesOutsideGroups){base=new Float32Array(graph.nodes.flatMap(node=>[best!.positions[node.id].x,best!.positions[node.id].y]));baseOrders=best.portOrders;}
   if(optimizationStopped)break;
 }
 if(!best||!best.hard.ok||!best.routesClearOfNodes||!best.nodesOutsideGroups){const rejects=Object.entries(routeDiagnostics.rejections).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([reason,count])=>`${reason} ${count}${routeDiagnostics.examples[reason]?.length?`（${routeDiagnostics.examples[reason].join("、")}）`:""}`).join("；")||"精确路由未返回候选";throw new Error(`布局搜索预算内没有生成通过全部硬约束的候选；这不是图无解的证明。位置可行候选 ${gpuFeasibleCandidates}，送入精确路由 ${checked}，获得完整路由 ${exactRoutedCandidates}。主要拒绝原因：${rejects}。`);}
 const explore = (limit:number) => best && best.crossings===0 && footprint(best,spacing).width<=720 && footprint(best,spacing).height<=360 ? 0 : searchNeighborhoods(graph,spacing,archive,
   c=>crossingPortPairs(graph,c),c=>publish(c,"通道与排列联合搜索"),deadlineReached,limit);
 checked += explore(32);
 const ordered = improvePortOrders(graph, best, spacing, deadlineReached() ? 0 : maxPortOrderEvaluations);
 checked += ordered.evaluated;
 if (valid(ordered.candidate)) publish(ordered.candidate, "端口次序");
 const sideRepaired=improveCrossingPortSides(graph,best,spacing,deadlineReached() ? 0 : Math.max(256,maxPortOrderEvaluations));checked+=sideRepaired.evaluated;
 if(valid(sideRepaired.candidate)&&rank(sideRepaired.candidate,spacing)<rank(best,spacing)){best=sideRepaired.candidate;publish(best,"交叉端口联合搜索");}
 const routeRepaired=improveCrossingRouteOrders(graph,best,spacing,deadlineReached() ? 0 : Math.max(32,Math.min(128,maxPortOrderEvaluations)));checked+=routeRepaired.evaluated;
 if(valid(routeRepaired.candidate)&&rank(routeRepaired.candidate,spacing)<rank(best,spacing)){best=routeRepaired.candidate;publish(best,"冲突连线重排");}
 const compacted = compactBands(graph, best, spacing, options.maxCompactionEvaluations ?? 64, deadlineReached);
 checked += compacted.evaluated;
 if (valid(compacted.candidate)) publish(compacted.candidate, "整列压缩");
 // Compaction may change which alternate route is cheapest. Revisit crossing
 // pairs at the final positions; a route that intersects two distinct lines is
 // evaluated against both conflicts, rather than treated as one binary event.
 if(!deadlineReached()&&best.crossings>0){const finalSides=improveCrossingPortSides(graph,best,spacing,Math.max(512,Math.min(1024,maxPortOrderEvaluations*8)));checked+=finalSides.evaluated;if(valid(finalSides.candidate)&&rank(finalSides.candidate,spacing)<rank(best,spacing))best=finalSides.candidate;
   const finalRoutes=improveCrossingRouteOrders(graph,best,spacing,Math.max(32,Math.min(128,maxPortOrderEvaluations)));checked+=finalRoutes.evaluated;if(valid(finalRoutes.candidate)&&rank(finalRoutes.candidate,spacing)<rank(best,spacing))best=finalRoutes.candidate;
   if(rank(best,spacing)<lastPublishedScore)publish(best,"最终交叉冲突复查");
 }
 // Give exact compaction its own search room after the initial band sweeps.
 // Previously the 192-evaluation shared cap was routinely consumed by early
 // proposals, leaving no budget for multi-step contraction of the remaining
 // whitespace.
 const packed = tighten(graph, best, spacing, rank, Math.max(0, (options.maxCompactionEvaluations ?? 512) - compacted.evaluated), deadlineReached);
 checked += packed.evaluated;
 publish(packed.candidate, "约束收缩");
 // A compact beam state can temporarily have more crossings than the
 // incumbent. Reconsider its conflicting endpoint sides before discarding it;
 // the final publication still passes the unchanged strict whole-layout rank.
 if(!deadlineReached()&&packed.candidate.crossings>0){
   const packedSides=improveCrossingPortSides(graph,packed.candidate,spacing,Math.max(512,Math.min(1024,maxPortOrderEvaluations*8)));
   checked+=packedSides.evaluated;
   if(valid(packedSides.candidate)&&rank(packedSides.candidate,spacing)<rank(best,spacing)){best=packedSides.candidate;publish(best,"收缩后交叉修复");}
   const packedRoutes=improveCrossingRouteOrders(graph,best,spacing,Math.max(32,Math.min(128,maxPortOrderEvaluations)));
   checked+=packedRoutes.evaluated;
   if(valid(packedRoutes.candidate)&&rank(packedRoutes.candidate,spacing)<rank(best,spacing)){best=packedRoutes.candidate;publish(best,"收缩后连线重排");}
 }
 checked += explore(80);
 const crossingPortOrders=improveCrossingInputPortOrders(graph,best,spacing,Math.max(16,Math.min(128,maxPortOrderEvaluations)));checked+=crossingPortOrders.evaluated;
 if(valid(crossingPortOrders.candidate)&&rank(crossingPortOrders.candidate,spacing)<rank(best,spacing)){best=crossingPortOrders.candidate;publish(best,"交叉目标端口交换");}
 const remaining = Math.max(0, (options.maxCompactionEvaluations ?? Infinity) - compacted.evaluated - packed.evaluated);
 const aligned = refinePortAlignment(graph, best, spacing, c => rank(c, spacing), Math.min(96, remaining), deadlineReached);
 checked += aligned.evaluated;
 if (aligned.candidate !== best) publish(aligned.candidate, "端口对齐");
 for(const state of archive.states())publish(state,"多结构候选复核");
 checked+=optimizeJoint(graph,spacing,archive,()=>best!,c=>crossingPortPairs(graph,c),c=>rank(c,spacing),publish,deadlineReached,report);
 // Repair crossings from structurally different beam states too. Repairs on
 // the incumbent alone cannot recover a short, wider layout that needs a
 // different route-order basin before it can beat the incumbent.
 if(!deadlineReached()&&best.crossings>0){
   const diverse=archive.diverse(),byHeight=[...diverse].sort((a,b)=>footprint(a,spacing).height-footprint(b,spacing).height),byCross=[...diverse].sort((a,b)=>a.crossings-b.crossings||rank(a,spacing)-rank(b,spacing)),selected=[...new Set([...byCross.slice(0,3),...byHeight.slice(0,5)])].filter(state=>state!==best).slice(0,8);
   let beamChanged=false;
   for(const source of selected){
     let state=source,evaluations=0;
     for(let pass=0;pass<3&&state.crossings>0;pass++){
       const before=state;
       const side=improveCrossingPortSides(graph,state,spacing,128);evaluations+=side.evaluated;if(valid(side.candidate)&&rank(side.candidate,spacing)<rank(state,spacing))state=side.candidate;
       const routes=improveCrossingRouteOrders(graph,state,spacing,128);evaluations+=routes.evaluated;if(valid(routes.candidate)&&rank(routes.candidate,spacing)<rank(state,spacing))state=routes.candidate;
       const orders=improveCrossingInputPortOrders(graph,state,spacing,128);evaluations+=orders.evaluated;if(valid(orders.candidate)&&rank(orders.candidate,spacing)<rank(state,spacing))state=orders.candidate;
       if(state===before)break;
     }
     report.beamRepairs.push({sourceCrossings:source.crossings,sourceHeight:footprint(source,spacing).height,bestCrossings:state.crossings,bestHeight:footprint(state,spacing).height,evaluations});
     checked+=evaluations;
     if(state!==source){archive.add(state);if(state.crossings<source.crossings)beamChanged=true;}
     if(rank(state,spacing)<rank(best,spacing))publish(state,"结构候选交叉修复");
   }
   // Feed any repaired intermediate back through structural moves. A route
   // repair that drops 13 crossings to 4 is not the end state: positional
   // moves around that repaired routing may remove the remaining crossings.
   if(beamChanged&&!deadlineReached())checked+=optimizeJoint(graph,spacing,archive,()=>best!,c=>crossingPortPairs(graph,c),c=>rank(c,spacing),publish,deadlineReached,report);
 }
 if (deadlineReached()) optimizationStopped = true;
 report.routerRejects = { ...routeDiagnostics.rejections };
 if(!best||!initial){const rejects=Object.entries(routeDiagnostics.rejections).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([reason,count])=>`${reason} ${count}${routeDiagnostics.examples[reason]?.length?`（${routeDiagnostics.examples[reason].join("、")}）`:""}`).join("；")||"精确路由未返回候选";throw new Error(`在 ${Math.round(performance.now()-started)} ms 内没有生成通过全部硬约束的布局；这不是图无解的证明。主要拒绝原因：${rejects}。`);}
 return{diagnostics:report,result:{initial:serialize(graph,initial.portOrders,initial,spacing),optimized:serialize(graph,best.portOrders,best,spacing)},elapsedMs:performance.now()-started,gpuElapsedMs,gpuDevice,gpuCandidates:evaluated,exactCandidates:checked,generations,hardValid:best.hard.ok&&best.routesClearOfNodes&&best.nodesOutsideGroups,optimizationStopped};
}
