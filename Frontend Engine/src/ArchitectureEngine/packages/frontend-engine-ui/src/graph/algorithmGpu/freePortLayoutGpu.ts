import { DEFAULT_FREE_PORT_SPACING, MIN_NODE_GAP_FOR_ROUTING, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, resolveFreePortGraph } from "../freePortCore/freePortGraph.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import { indexGraph, initialPortOrders, nodePortOrderKey } from "../freePortCore/freePortGeometry.ts";
import { layoutSatisfiesHardGeometry } from "../freePortCore/freePortRouteQuality.ts";
import { inferFreePortSides, routeGpuCandidate, routeGpuCandidateWithPortSides, type CandidateGeometry, type GpuRouteDiagnostics } from "./gpuFinalRouter.ts";
import { analyzeOrthogonalRouteSet, type PortPoint } from "../freePortCore/routeGeometry.ts";
import type { FreePortGraph, FreePortLayout, FreePortLayoutResult, FreePortRoutedGraph, FreePortSide } from "../freePortCore/freePortTypes.ts";

export type GpuLayoutProgress = { stage?:string; generation:number; generations:number; evaluated:number; checked:number; proxyScore:number; exactCrossings:number|null; elapsedMs?:number; bestScore?:number };
export type AlgorithmGpuResult = { result:FreePortLayoutResult; elapsedMs:number; gpuElapsedMs:number; gpuDevice:string; gpuCandidates:number; exactCandidates:number; generations:number; hardValid:boolean; optimizationStopped:boolean };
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
if(hasGroup){float clearLeft=groupLeft-2.0*spacing,clearRight=groupRight+2.0*spacing,clearTop=groupTop-2.0*spacing-26.0,clearBottom=groupBottom+2.0*spacing;for(int i=0;i<64;i++){if(i>=nodeCount)break;if(texelFetch(groupMembersTex,ivec2(i,0),0).x>.5)continue;vec4 n=texelFetch(nodesTex,ivec2(i,0),0);vec2 p=pointAt(ci,i),h=n.zw*.5;if(p.x+h.x>clearLeft&&p.x-h.x<clearRight&&p.y+h.y>clearTop&&p.y-h.y<clearBottom)feasible=false;}}
for(int i=0;i<256;i++){if(i>=edgeCount)break;vec2 e=texelFetch(edgesTex,ivec2(i,0),0).xy;int s=int(e.x),d=int(e.y);vec2 a=pointAt(ci,s),z=pointAt(ci,d);len+=abs(a.x-z.x)+abs(a.y-z.y);for(int j=i+1;j<256;j++){if(j>=edgeCount)break;vec2 f=texelFetch(edgesTex,ivec2(j,0),0).xy;if(s!=int(f.x)&&s!=int(f.y)&&d!=int(f.x)&&d!=int(f.y)&&segmentsCross(a,z,pointAt(ci,int(f.x)),pointAt(ci,int(f.y))))crossing+=1.0;}}
float w=max(1.0,r-l+2.0*spacing),h=max(1.0,b-t+2.0*spacing);/* This shader only ranks positions that already satisfy Node separation and external-Node/Group clearance. Exact route construction then enforces path constraints. */float score=feasible?len/1000.0+w*h/20000.0+.18*(pow((w-720.0)/720.0,2.0)+pow((h-360.0)/360.0,2.0))+overlap*1200.0+crossing*50000.0:1000.0;uint q=uint(clamp(score,0.0,1000.0)*10000.0);result=vec4(float((q>>16u)&255u),float((q>>8u)&255u),float(q&255u),feasible?1.0:0.0);}`;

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
    for(const node of outside){const leftX=left-2*spacing-node.width/2,rightX=right+2*spacing+node.width/2,preference=externalNodeFlowSidePreference(graph,node.id);const distanceCost=(x:number)=>[...(neighbors.get(node.id)??[])].reduce((sum,id)=>sum+Math.abs(x-result[id].x),0);const sideCost=(side:"left"|"right",x:number)=>distanceCost(x)+(preference&&preference!==side?spacing*100:0);sideGroups[sideCost("left",leftX)<=sideCost("right",rightX)?"left":"right"].push(node);}
    for(const side of ["left","right"] as const){const stack=sideGroups[side].sort((a,b)=>result[a.id].y-result[b.id].y||a.id.localeCompare(b.id)),heights=stack.map(layoutNodeHeight),total=heights.reduce((sum,height)=>sum+height,0)+spacing*2*Math.max(0,stack.length-1);let y=(top+bottom)/2-total/2;
      stack.forEach((node,index)=>{const height=heights[index];result[node.id]={x:side==="left"?left-2*spacing-node.width/2:right+2*spacing+node.width/2,y:y+height/2};y+=height+spacing*2;});
    }
  }
  return result;
}
function footprint(c:Candidate,spacing:number):{width:number;height:number;area:number;ratioError:number}{
 const points=[...Object.values(c.geometry.bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(c.groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...c.routes.flatMap(r=>r.sections?.flatMap(s=>s.points)??r.points)];
 const width=Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))+2*spacing,height=Math.max(...points.map(p=>p.y))-Math.min(...points.map(p=>p.y))+2*spacing;
 return{width,height,area:width*height,ratioError:Math.abs(width/Math.max(1,height)-2)};
}
function objective(c:Candidate,spacing:number):number{const f=footprint(c,spacing);return c.crossings*10_000+f.area*0.05+c.length+Math.pow((f.width-720)/720,2)*180+Math.pow((f.height-360)/360,2)*180+c.bends*18;}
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
function crossingPortPairs(graph:FreePortRoutedGraph,candidate:Candidate):CrossingPair[]{
 const edgeById=new Map(graph.edges.map(edge=>[edge.id,edge])),pairs:CrossingPair[]=[];
 for(let i=0;i<candidate.routes.length;i++)for(let j=i+1;j<candidate.routes.length;j++){
   const a=candidate.routes[i],b=candidate.routes[j];
   if(!analyzeOrthogonalRouteSet([a,b],0,{laneClearance:false,spacingPreference:false}).crossings)continue;
   const edgeA=edgeById.get(a.id),edgeB=edgeById.get(b.id);if(!edgeA||!edgeB)continue;
   pairs.push({edgeA:edgeA.id,edgeB:edgeB.id,portsA:[edgeA.sourcePortId,...freePortEdgeTargets(edgeA)],portsB:[edgeB.sourcePortId,...freePortEdgeTargets(edgeB)],pathKeysA:crossingPathKeys(a,b,edgeA.id,edgeB.id).filter(key=>key.startsWith(`${edgeA.id}::`)||key===edgeA.id),pathKeysB:crossingPathKeys(a,b,edgeA.id,edgeB.id).filter(key=>key.startsWith(`${edgeB.id}::`)||key===edgeB.id)});
 }
 return pairs;
}
/**
 * Positions and endpoint sides are separate search variables. Route crossings
 * directly identify the small set of Ports whose side choices can resolve the
 * conflict, so search their joint assignments instead of silently re-inferring
 * every side from Node centers after each positional move.
 */
function improveCrossingPortSides(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=128):{candidate:Candidate;evaluated:number}{
 let current=seed,evaluated=0;
 for(let round=0;round<3&&evaluated<maxEvaluations;round++){
   let best=current;const visited=new Set<string>(),pairs=crossingPortPairs(graph,current);
   for(let pairIndex=0;pairIndex<pairs.length;pairIndex++){
     const {portsA:edgePortsA,portsB:edgePortsB}=pairs[pairIndex];
     // Share the bounded budget across all conflicting route pairs. Without
     // this, the first pair could consume all 128 checks and later crossings
     // would never get a side-assignment attempt.
     const remainingPairs=pairs.length-pairIndex,pairBudget=Math.ceil((maxEvaluations-evaluated)/remainingPairs),pairStart=evaluated;
     const portsA=[...new Set(edgePortsA)],portsB=[...new Set(edgePortsB)];
     for(const portA of portsA)for(const portB of portsB){
       if(evaluated-pairStart>=pairBudget||evaluated>=maxEvaluations)break;
       const groupA=graph.nodes.flatMap(node=>node.groups.map(group=>({node,group}))).find(({group})=>group.portIds.includes(portA))?.group;
       const groupB=graph.nodes.flatMap(node=>node.groups.map(group=>({node,group}))).find(({group})=>group.portIds.includes(portB))?.group;
       if(!groupA||!groupB)continue;
       const choices=(group:FreePortRoutedGraph["nodes"][number]["groups"][number]):FreePortSide[]=>group.direction==="output"&&!isFreePortNodeEdgeAnchorGroup(group)?["east","west"]:["north","east","south","west"];
       for(const sideA of choices(groupA))for(const sideB of choices(groupB)){
         if(sideA===current.sides[portA]&&sideB===current.sides[portB])continue;
         const key=`${portA}:${sideA}|${portB}:${sideB}`;if(visited.has(key))continue;visited.add(key);
         const overrides={...current.sides,[portA]:sideA,[portB]:sideB};
         const candidate=routeGpuCandidateWithPortSides(graph,current.positions,spacing,current.portOrders,overrides,undefined,4,{},undefined,true);evaluated++;
         if(candidate&&candidate.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups&&rank(candidate,spacing)<rank(best,spacing))best=candidate;
         if(evaluated-pairStart>=pairBudget||evaluated>=maxEvaluations)break;
       }
     }
   }
   if(best===current)break;
   current=best;
 }
 return{candidate:current,evaluated};
}
/** Reorder exact routing around the currently observed conflict edges. The
 * conflict pair is placed at the end in both orders so each route is searched
 * with the rest of the graph already reserved; this gives the router a chance
 * to detour around several other lines instead of accepting its first greedy
 * route. */
function improveCrossingRouteOrders(graph:FreePortRoutedGraph,seed:Candidate,spacing:number,maxEvaluations=32):{candidate:Candidate;evaluated:number}{
 let current=seed,evaluated=0;
 for(let round=0;round<2&&evaluated<maxEvaluations;round++){
   let best=current;const pairs=crossingPortPairs(graph,current),visited=new Set<string>();
   for(const pair of pairs){
     const rest=graph.edges.map(edge=>edge.id).filter(id=>id!==pair.edgeA&&id!==pair.edgeB);
     const orders:string[][]=[[...rest,pair.edgeA,pair.edgeB],[...rest,pair.edgeB,pair.edgeA]];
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
function occupiedCenter(candidate:Candidate,spacing:number):PortPoint{
 const points=[...Object.values(candidate.geometry.bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(candidate.groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}])];
 return{x:(Math.min(...points.map(p=>p.x))+Math.max(...points.map(p=>p.x)))/2,y:(Math.min(...points.map(p=>p.y))+Math.max(...points.map(p=>p.y)))/2};
}
function inwardMoves(graph:FreePortRoutedGraph,candidate:Candidate,nodeId:string,spacing:number):PortPoint[]{
 const node=graph.nodes.find(item=>item.id===nodeId),position=candidate.positions[nodeId];if(!node||!position)return[];
 const localCenter=node.containerGroupId&&candidate.groupBounds[node.containerGroupId]
   ? {x:candidate.groupBounds[node.containerGroupId].x+candidate.groupBounds[node.containerGroupId].width/2,y:candidate.groupBounds[node.containerGroupId].y+candidate.groupBounds[node.containerGroupId].height/2}
   : occupiedCenter(candidate,spacing);
 const vectors:PortPoint[]=[{x:localCenter.x-position.x,y:localCenter.y-position.y}];
 const owner=new Map<string,string>();for(const item of graph.nodes)for(const group of item.groups)for(const port of group.portIds)owner.set(port,item.id);
 const neighbors:PortPoint[]=[];
 for(const edge of graph.edges){const source=owner.get(edge.sourcePortId);for(const targetPort of freePortEdgeTargets(edge)){const target=owner.get(targetPort);if(source===nodeId&&target&&target!==nodeId)neighbors.push(candidate.positions[target]);else if(target===nodeId&&source&&source!==nodeId)neighbors.push(candidate.positions[source]);}}
 if(neighbors.length){vectors.push({x:neighbors.reduce((sum,p)=>sum+p.x,0)/neighbors.length-position.x,y:neighbors.reduce((sum,p)=>sum+p.y,0)/neighbors.length-position.y},...neighbors.map(p=>({x:p.x-position.x,y:p.y-position.y})));}
 const moves:PortPoint[]=[],seen=new Set<string>();
 const addMove=(x:number,y:number)=>{const length=Math.hypot(x,y);if(length<1e-6)return;const move={x:x/length,y:y/length},key=`${move.x.toFixed(3)},${move.y.toFixed(3)}`;if(!seen.has(key)){seen.add(key);moves.push(move);}};
 const add=(x:number,y:number)=>{const dx=Math.sign(x),dy=Math.sign(y);if(!dx&&!dy)return;if(dx)addMove(dx,0);if(dy)addMove(0,dy);if(dx&&dy)addMove(dx,dy);};
 for(const vector of vectors)add(vector.x,vector.y);
 for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]])addMove(x,y);
 return moves;
}
/** Build a small, deterministic side neighborhood for a positional move. Port
 * directions belong to the same layout decision as Node positions: keeping the
 * old sides can make a perfectly useful Node move look unroutable. */
function movedNodeSideVariants(graph:FreePortRoutedGraph,candidate:Candidate,positions:Record<string,PortPoint>,nodeIds:string[],limit=24):Record<string,FreePortSide>[]{
 const ports=nodeIds.flatMap(id=>graph.nodes.find(node=>node.id===id)?.groups.flatMap(group=>group.portIds.map(portId=>({portId,group})))??[]);
 if(!ports.length)return[];
 const inferred=inferFreePortSides(graph,positions),affected=new Set(ports.map(item=>item.portId)),base={...candidate.sides};
 const choices=(group:FreePortRoutedGraph["nodes"][number]["groups"][number]):FreePortSide[]=>group.direction==="output"&&!isFreePortNodeEdgeAnchorGroup(group)?["east","west"]:["north","east","south","west"];
 const result:Record<string,FreePortSide>[]=[],seen=new Set<string>();
 const add=(patch:Record<string,FreePortSide>)=>{if(result.length>=limit)return;const next={...base,...patch},key=[...affected].sort().map(port=>`${port}:${next[port]}`).join("|");if(!seen.has(key)){seen.add(key);result.push(next);}};
 add(Object.fromEntries([...affected].map(port=>[port,inferred[port]??base[port]])));
 for(const {portId,group} of ports){const current=base[portId],preferred=inferred[portId]??current;if(preferred!==current)add({[portId]:preferred});for(const side of choices(group))if(side!==current&&side!==preferred)add({[portId]:side});}
 const changed=ports.filter(({portId})=>(inferred[portId]??base[portId])!==base[portId]);
 for(let i=0;i<changed.length;i++)for(let j=i+1;j<changed.length;j++)add({[changed[i].portId]:inferred[changed[i].portId], [changed[j].portId]:inferred[changed[j].portId]});
 // If the inferred and one-Port neighborhoods did not fill the small bound,
 // enumerate additional combinations in a stable mixed-radix order.
 if(result.length<limit){const domains=ports.map(({portId,group})=>[base[portId],inferred[portId],...choices(group)].filter((side,index,all)=>all.indexOf(side)===index));let combinations=1;for(const domain of domains)combinations=Math.min(limit*4,combinations*domain.length);for(let index=0;index<combinations&&result.length<limit;index++){let value=index;const patch:Record<string,FreePortSide>={};ports.forEach(({portId},portIndex)=>{const domain=domains[portIndex];patch[portId]=domain[value%domain.length];value=Math.floor(value/domain.length);});add(patch);}}
 return result;
}
/** Direct exterior anchors let a Node move around a Group without accepting a
 * sequence of temporarily longer, lower-scoring intermediate positions. */
function exteriorAnchors(graph:FreePortRoutedGraph,candidate:Candidate,nodeId:string,spacing:number):PortPoint[]{
 const node=graph.nodes.find(item=>item.id===nodeId),position=candidate.positions[nodeId],nodeBounds=candidate.geometry.bounds[nodeId];if(!node||!position||node.containerGroupId||!nodeBounds)return[];
 const anchors:PortPoint[]=[],seen=new Set<string>(),add=(x:number,y:number)=>{const key=`${x.toFixed(2)},${y.toFixed(2)}`;if(!seen.has(key)){seen.add(key);anchors.push({x,y});}};
 for(const [groupId,box] of Object.entries(candidate.groupBounds)){
   if(node.containerGroupId===groupId)continue;
   const halfW=nodeBounds.width/2,halfH=nodeBounds.height/2,cx=box.x+box.width/2,cy=box.y+box.height/2;
   const top=box.y-halfH-spacing,bottom=box.y+box.height+halfH+spacing,left=box.x-halfW-spacing,right=box.x+box.width+halfW+spacing;
   const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
   const xSlots=[clamp(position.x,box.x+halfW+spacing,box.x+box.width-halfW-spacing),cx];
   const ySlots=[clamp(position.y,box.y+halfH+spacing,box.y+box.height-halfH-spacing),cy];
   for(const x of xSlots){add(x,top);add(x,bottom);}
   for(const y of ySlots){add(left,y);add(right,y);}
   add(box.x-halfW-spacing,top);add(box.x+box.width+halfW+spacing,top);add(box.x-halfW-spacing,bottom);add(box.x+box.width+halfW+spacing,bottom);
 }
 return anchors;
}
async function compactPositions(
 graph:FreePortRoutedGraph,seed:Candidate,spacing:number,
 onProgress:(evaluated:number,step:number|string,candidate:Candidate)=>void|Promise<void>,
 maxEvaluations=Number.POSITIVE_INFINITY,maxPortOrderEvaluations=Number.POSITIVE_INFINITY,shouldStop:()=>boolean=()=>false,
):Promise<{candidate:Candidate;evaluated:number}>{
 let current=seed,evaluated=0;
 const canContinue=()=>evaluated<maxEvaluations&&!shouldStop();
 const nodeSideEvaluations=new Map<string,number>();let jointSideEvaluations=0;
 const maxJointSideEvaluations=Math.min(384,Math.max(0,Math.floor(maxEvaluations*0.08)));
 const route=(positions:Record<string,PortPoint>,orders:Record<string,string[]>,preserveSides:Record<string,FreePortSide>=current.sides,minimizeCrossings=false)=>{
   if(!canContinue())return null;
   evaluated++;
   return preserveSides
     ? routeGpuCandidateWithPortSides(graph,positions,spacing,orders,preserveSides,undefined,2,{},undefined,minimizeCrossings)
     : routeGpuCandidate(graph,positions,spacing,orders);
 };
 // Node placement and its Port sides are one decision. Give this joint
 // neighborhood a strict global and per-Node budget so one early Node cannot
 // consume all exact-router time, while infeasible fixed-side moves still get
 // a chance to become feasible through a side change.
 const routeMoved=(positions:Record<string,PortPoint>,orders:Record<string,string[]>,changedNodeIds:string[],minimizeCrossings=false)=>{
   let best=route(positions,orders,current.sides,minimizeCrossings);
   if(jointSideEvaluations>=maxJointSideEvaluations||!canContinue())return best;
   const changed=[...new Set(changedNodeIds)];
   if(changed.some(id=>(nodeSideEvaluations.get(id)??0)>=64))return best;
   const variants=movedNodeSideVariants(graph,current,positions,changed,12);
   for(const sides of variants){
     if(!canContinue()||jointSideEvaluations>=maxJointSideEvaluations)break;
     const differs=changed.some(id=>graph.nodes.find(node=>node.id===id)?.groups.some(group=>group.portIds.some(port=>sides[port]!==current.sides[port])));
     if(!differs)continue;
     if(changed.some(id=>(nodeSideEvaluations.get(id)??0)>=64))break;
     const routed=route(positions,orders,sides,minimizeCrossings);jointSideEvaluations++;
     for(const id of changed)nodeSideEvaluations.set(id,(nodeSideEvaluations.get(id)??0)+1);
     if(routed&&(!best||rank(routed,spacing)<rank(best,spacing)))best=routed;
   }
   return best;
 };
 // Use observed crossings to form a small, conflict-directed joint position
 // neighborhood. Generic inward moves optimize empty space but often never
 // perturb the Nodes responsible for an intersection in a useful direction.
 // Test both individual endpoint moves and coordinated translations; every
 // trial is fully routed and ranked by the same soft-crossing objective.
 const nodeByPort=new Map<string,string>();for(const node of graph.nodes)for(const group of node.groups)for(const portId of group.portIds)nodeByPort.set(portId,node.id);
 for(let round=0;round<3&&canContinue()&&current.crossings>0;round++){
   const proposalsByPair:Array<Map<string,{positions:Record<string,PortPoint>;nodeIds:string[]}>>=[];let activeProposals=new Map<string,{positions:Record<string,PortPoint>;nodeIds:string[]}>();
   const addProposal=(nodeIds:string[],delta:PortPoint)=>{
     const ids=[...new Set(nodeIds)].sort();if(!ids.length)return;
     const positions={...current.positions};for(const id of ids){const p=positions[id];positions[id]={x:p.x+delta.x,y:p.y+delta.y};}
     const key=ids.map(id=>`${id}:${positions[id].x.toFixed(2)},${positions[id].y.toFixed(2)}`).join("|");
     if(!activeProposals.has(key))activeProposals.set(key,{positions,nodeIds:ids});
   };
   const crossingPairs=crossingPortPairs(graph,current);
   for(const pair of crossingPairs){
     activeProposals=new Map();
     const nodes=[...new Set([...pair.portsA,...pair.portsB].map(port=>nodeByPort.get(port)).filter((id):id is string=>Boolean(id)))];
     const directions:PortPoint[]=[{x:1,y:0},{x:-1,y:0},{x:0,y:1},{x:0,y:-1},{x:1,y:1},{x:1,y:-1},{x:-1,y:1},{x:-1,y:-1}];
     const edges=new Set([pair.edgeA,pair.edgeB]),partnerMap=new Map(nodes.map(id=>[id,new Set<string>()]));
     for(const edge of graph.edges){if(!edges.has(edge.id))continue;const endpoints=[edge.sourcePortId,...freePortEdgeTargets(edge)].map(port=>nodeByPort.get(port)).filter((id):id is string=>Boolean(id));for(const a of endpoints)for(const b of endpoints)if(a!==b)partnerMap.get(a)?.add(b);}
     for(const id of nodes){
       const p=current.positions[id];
       for(const partner of partnerMap.get(id)??[]){const q=current.positions[partner],dx=Math.sign(q.x-p.x),dy=Math.sign(q.y-p.y);for(const vector of [{x:dx,y:dy},{x:-dx,y:-dy}])if(vector.x||vector.y)for(const distance of [spacing*2,spacing*4,spacing*8])addProposal([id],{x:vector.x*distance,y:vector.y*distance});}
       for(const direction of directions)for(const distance of [spacing*2,spacing*4])addProposal([id],{x:direction.x*distance,y:direction.y*distance});
     }
     // A pair may need to move together to retain its clearances while the
     // crossing moves away. Keep this neighborhood limited to endpoints of
     // the conflicting logical relations.
     const pairs:Array<[string,string]>=[];for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++)pairs.push([nodes[i],nodes[j]]);
     for(const [a,b] of pairs)for(const direction of directions)for(const distance of [spacing*2,spacing*4])addProposal([a,b],{x:direction.x*distance,y:direction.y*distance});
     proposalsByPair.push(activeProposals);
   }
   const proposals:Array<{positions:Record<string,PortPoint>;nodeIds:string[]}>=[];
   const entriesByPair=proposalsByPair.map(pairProposals=>[...pairProposals.values()]);
   for(let index=0;proposals.length<72;index++){
     let added=false;for(const entries of entriesByPair){const proposal=entries[index];if(proposal){proposals.push(proposal);added=true;if(proposals.length>=72)break;}}
     if(!added)break;
   }
   let best=current,tried=0;
   for(const proposal of proposals){
     if(!canContinue()||tried>=72)break;tried++;
     const routed=routeMoved(proposal.positions,current.portOrders,proposal.nodeIds,true);
     if(routed&&routed.hard.ok&&routed.routesClearOfNodes&&routed.nodesOutsideGroups&&rank(routed,spacing)<rank(best,spacing))best=routed;
   }
   if(best===current)break;
   current=best;
   await onProgress(evaluated,"交叉冲突节点联合位移",current);
 }
 // Spend the early compaction budget on rigid local clusters. Independent
 // inward moves and affine contraction miss layouts where two Nodes must
 // translate together to close a large empty band without breaking routes.
 const translations=[spacing*4,spacing*2,spacing],directions:PortPoint[]=[{x:1,y:0},{x:-1,y:0},{x:0,y:1},{x:0,y:-1},{x:1,y:1},{x:1,y:-1},{x:-1,y:1},{x:-1,y:-1}];
 for(let round=0;round<8&&canContinue();round++){
   let best=current;
   for(const distance of translations){
     for(let i=0;i<graph.nodes.length&&canContinue();i++)for(let j=i+1;j<graph.nodes.length&&canContinue();j++)for(const direction of directions){
       if(!canContinue())break;
       const a=graph.nodes[i],b=graph.nodes[j],pa=current.positions[a.id],pb=current.positions[b.id];
       const positions={...current.positions,
         [a.id]:{x:pa.x+direction.x*distance,y:pa.y+direction.y*distance},
         [b.id]:{x:pb.x+direction.x*distance,y:pb.y+direction.y*distance},
       };
       // A rigid translation changes only Node positions. Re-inferring endpoint
       // sides here mutates a second variable and can reject a compact move
       // whose current route topology is already valid. Keep the side assignment
       // fixed for this move; independent position/side neighborhoods below can
       // still change it when that is the actual search action.
       const routed=routeMoved(positions,current.portOrders,[a.id,b.id]);
       if(routed&&routed.hard.ok&&routed.routesClearOfNodes&&routed.nodesOutsideGroups&&rank(routed,spacing)<rank(best,spacing))best=routed;
     }
   }
   if(best===current)break;
   current=best;
   await onProgress(evaluated,"双节点协同平移",current);
 }
 // First contract the whole Node arrangement together. A one-Node-at-a-time
 // inward walk gets trapped when every legal improvement requires a coordinated
 // move (for example, two neighboring Nodes closing the same gap). Try both
 // axes and combined contractions around the Node/Group envelope center, then
 // let the exact router decide whether each contracted arrangement is legal.
 const contractions=[
   {x:.94,y:1},{x:1,y:.94},{x:.94,y:.94},{x:.88,y:1},{x:1,y:.88},{x:.88,y:.88},{x:.78,y:1},{x:1,y:.78},{x:.78,y:.78},
   // The 019 Backend often starts too wide and too short. Pure contraction
   // cannot approach the target canvas ratio; these coupled transforms trade
   // horizontal span for vertical span while exact routing enforces clearance.
   {x:.94,y:1.06},{x:.88,y:1.12},{x:.82,y:1.18},{x:.76,y:1.24},{x:.7,y:1.3},
 ];
 for(;;){if(!canContinue())break;let best=current;const center=occupiedCenter(current,spacing);
   for(const scale of contractions){
     if(!canContinue())break;
     const positions=Object.fromEntries(graph.nodes.map(node=>{const p=current.positions[node.id];return[node.id,{x:center.x+(p.x-center.x)*scale.x,y:center.y+(p.y-center.y)*scale.y}];}));
     const routed=routeMoved(positions,current.portOrders,graph.nodes.map(node=>node.id));
     if(routed&&routed.hard.ok&&routed.routesClearOfNodes){
       if(rank(routed,spacing)<rank(best,spacing))best=routed;
       // Port order can change the exact route cost after a contraction. Spend
       // the larger neighborhood search only on candidates already competitive.
       if(rank(routed,spacing)<=rank(best,spacing)+spacing*8&&canContinue()){const ordered=improvePortOrders(graph,routed,spacing,maxPortOrderEvaluations);evaluated+=ordered.evaluated;if(rank(ordered.candidate,spacing)<rank(best,spacing))best=ordered.candidate;}
     }
     await onProgress(evaluated,spacing,best);
   }
   if(best===current||!canContinue())break;current=best;
 }
 // Escape local minima where an exterior service must first move around a
 // Group boundary. Evaluate direct placements outside each side, then use the
 // exact router and the same score to decide whether the jump is worthwhile.
 for(;;){if(!canContinue())break;let best=current;
   for(const node of graph.nodes){if(!canContinue())break;for(const anchor of exteriorAnchors(graph,current,node.id,spacing)){
     if(!canContinue())break;
     const routed=routeMoved({...current.positions,[node.id]:anchor},current.portOrders,[node.id]);
     if(routed&&routed.hard.ok&&routed.routesClearOfNodes){
       if(rank(routed,spacing)<rank(best,spacing))best=routed;
       if(rank(routed,spacing)<=rank(best,spacing)+spacing*16&&canContinue()){const ordered=improvePortOrders(graph,routed,spacing,maxPortOrderEvaluations);evaluated+=ordered.evaluated;if(rank(ordered.candidate,spacing)<rank(best,spacing))best=ordered.candidate;}
     }
     await onProgress(evaluated,"宏观位移",best);
   }}
   if(best===current||!canContinue())break;current=best;
 }
 // The random GPU perturbations and inward coordinate walk preserve each
 // Node's broad left/right and top/bottom order. That makes structural layouts
 // such as exchanging which peer Node occupies a column unreachable by a small
 // local step. Search exact horizontal and vertical coordinate exchanges as
 // discrete neighbors, keeping every accepted state hard-valid. Crossing count
 // remains a scored preference, not a move veto. This is a bounded joint
 // Node-position/routing move, not a seed
 // restart or a post-render adjustment.
 for(let round=0;round<2&&canContinue();round++){
   let best=current;
   for(let i=0;i<graph.nodes.length&&canContinue();i++)for(let j=i+1;j<graph.nodes.length&&canContinue();j++){
     const a=graph.nodes[i],b=graph.nodes[j],pa=current.positions[a.id],pb=current.positions[b.id];
     for(const axis of ["x","y"] as const){
       if(!canContinue())break;
       const positions={...current.positions,
         [a.id]:axis==="x"?{...pa,x:pb.x}:{...pa,y:pb.y},
         [b.id]:axis==="x"?{...pb,x:pa.x}:{...pb,y:pa.y},
       };
       const routed=routeMoved(positions,current.portOrders,[a.id,b.id]);
       if(routed&&routed.hard.ok&&routed.routesClearOfNodes&&routed.nodesOutsideGroups&&rank(routed,spacing)<rank(best,spacing))best=routed;
     }
   }
   if(best===current)break;
   current=best;
   await onProgress(evaluated,"节点横/纵位置交换",current);
 }
 const steps=[spacing*4,spacing*2,spacing,spacing/2,spacing/4,spacing/8,spacing/16,spacing/32,spacing/64];
 for(const step of steps){
   if(!canContinue())break;
   for(;;){if(!canContinue())break;let best=current;
     const consider=async(positions:Record<string,PortPoint>,changedNodeIds:string[])=>{const routed=routeMoved(positions,current.portOrders,changedNodeIds);
     if(routed&&routed.hard.ok&&routed.routesClearOfNodes){
         if(rank(routed,spacing)<rank(best,spacing))best=routed;
         // Port-order search is much more expensive than a single route. Run it
         // for competitive positional moves, not every legal but clearly worse
         // coordinate proposal.
         if(rank(routed,spacing)<=rank(best,spacing)+spacing*16&&canContinue()){const ordered=improvePortOrders(graph,routed,spacing,maxPortOrderEvaluations);evaluated+=ordered.evaluated;if(rank(ordered.candidate,spacing)<rank(best,spacing))best=ordered.candidate;}
       }
       if(routed)await onProgress(evaluated,step,best);
     };
     for(const node of graph.nodes){if(!canContinue())break;for(const move of inwardMoves(graph,current,node.id,spacing)){
       if(!canContinue())break;
       const point=current.positions[node.id];await consider({...current.positions,[node.id]:{x:point.x+move.x*step,y:point.y+move.y*step}},[node.id]);
     }}
     // Some layouts have no improving one-Node move: two Nodes must close the
     // same gap together. Test coupled inward and edge-shortening moves so the
     // search does not mistake that coordinate-descent local minimum for a stop.
     for(let i=0;i<graph.nodes.length&&canContinue();i++)for(let j=i+1;j<graph.nodes.length&&canContinue();j++){
       const a=graph.nodes[i],b=graph.nodes[j],pa=current.positions[a.id],pb=current.positions[b.id],ma=inwardMoves(graph,current,a.id,spacing)[0],mb=inwardMoves(graph,current,b.id,spacing)[0];
       if(ma&&mb)await consider({...current.positions,[a.id]:{x:pa.x+ma.x*step,y:pa.y+ma.y*step},[b.id]:{x:pb.x+mb.x*step,y:pb.y+mb.y*step}},[a.id,b.id]);
       const dx=Math.sign(pb.x-pa.x),dy=Math.sign(pb.y-pa.y);if(dx||dy)await consider({...current.positions,[a.id]:{x:pa.x+dx*step,y:pa.y+dy*step},[b.id]:{x:pb.x-dx*step,y:pb.y-dy*step}},[a.id,b.id]);
     }
     if(best===current||!canContinue())break;current=best;
   }
 }
 return{candidate:current,evaluated};
}
function serialize(_graph:FreePortRoutedGraph,orders:Record<string,string[]>,c:Candidate,spacing:number):FreePortLayout{
 const round=(v:number)=>Math.round(v*1000)/1000,bounds=Object.fromEntries(Object.entries(c.geometry.bounds).map(([id,b])=>[id,{x:round(b.x),y:round(b.y),width:round(b.width),height:round(b.height)}])),groupBounds=Object.fromEntries(Object.entries(c.groupBounds).map(([id,b])=>[id,{x:round(b.x),y:round(b.y),width:round(b.width),height:round(b.height)}]));
 const routes=c.routes.map(r=>({id:r.id,points:r.points.map(p=>({x:round(p.x),y:round(p.y)})),sections:r.sections?.map(s=>({...s,points:s.points.map(p=>({x:round(p.x),y:round(p.y)}))})),junctions:r.junctions?.map(p=>({x:round(p.x),y:round(p.y)}))}));
 const pts=[...Object.values(bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...routes.flatMap(r=>r.sections?.flatMap(s=>s.points)??r.points)];const left=Math.min(...pts.map(p=>p.x))-spacing,top=Math.min(...pts.map(p=>p.y))-spacing,right=Math.max(...pts.map(p=>p.x))+spacing,bottom=Math.max(...pts.map(p=>p.y))+spacing,f=footprint(c,spacing);
 const shapeCost=f.area*0.05+Math.pow((f.width-720)/720,2)*180+Math.pow((f.height-360)/360,2)*180;
 return{positions:c.positions,portOrders:structuredClone(orders),bounds,containerGroupBounds:groupBounds,graphBounds:{x:round(left),y:round(top),width:round(right-left),height:round(bottom-top)},ports:Object.fromEntries(Object.entries(c.geometry.ports).map(([id,p])=>[id,{x:round(p.x),y:round(p.y)}])),portSides:c.geometry.sides,routes,crossings:c.crossings,improvingNodeSwaps:0,improvingPortReorders:0,quality:{crossings:c.crossings,laneViolations:c.hard.laneClean?0:1,bends:c.bends,nodeOverlaps:c.nodeOverlaps,totalLength:Math.round(c.length),routeCost:Math.round(c.length+c.bends*18),shapeCost:round(shapeCost),aspectRatioError:f.ratioError,sideConflictPenalty:0,directionPreferencePenalty:0,spacingPreference:0,compactGapPenalty:0},geometryChecks:{ok:c.hard.ok&&c.routesClearOfNodes&&c.nodesOutsideGroups,pairwiseClear:c.hard.pairwiseClear,laneClean:c.hard.laneClean,portLabelsClean:c.hard.portLabelsClean,portLabelCollisions:c.hard.portLabelCollisions,orthogonal:c.hard.orthogonal,groupBoundaryClean:c.hard.groupBoundaryClean,groupBoundaryViolations:c.hard.groupBoundaryViolations,routesClearOfNodes:c.routesClearOfNodes,nodesOutsideGroups:c.nodesOutsideGroups},geometryFailureIds:{lane:c.laneViolationRoutes,orthogonal:c.nonOrthogonalRoutes,node:c.nodeViolationRoutes},totalLength:Math.round(c.length)};
}

/** GPU-first search: WebGL2 evaluates entire candidate populations on the detected hardware GPU; CPU exact routing is limited to the best few per generation. */
export async function layoutFreePortGraphGpu(inputGraph:FreePortGraph,options:Options={}):Promise<AlgorithmGpuResult>{
 const started=performance.now(),spacing=options.spacing??DEFAULT_FREE_PORT_SPACING,population=Math.max(64,Math.min(2048,options.population??512)),generations=Math.max(1,Math.min(12,options.generations??6)),finalists=Math.max(1,Math.min(24,options.finalists??8)),maxRuntimeMs=Math.max(1000,options.maxRuntimeMs??600000),searchBudgetMs=maxRuntimeMs*0.65;
 const graph=resolveFreePortGraph(inputGraph);if(!graph.edges.length)throw new Error("GPU 布局至少需要一条连线。");if(graph.nodes.length>64||graph.edges.length>256)throw new Error("GPU B 原型容量为 64 Nodes / 256 Edges。");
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
 const publish=(candidate:Candidate,stage:string)=>{
   if(!valid(candidate))return;
   if(!initial)initial=candidate;
   const score=rank(candidate,spacing);
   if(score>=lastPublishedScore)return;
   best=candidate;lastPublishedScore=score;
   options.onIncumbent?.({result:{initial:serialize(graph,initial.portOrders,initial,spacing),optimized:serialize(graph,best.portOrders,best,spacing)},score,stage,elapsedMs:performance.now()-started,gpuCandidates:evaluated,exactCandidates:checked,generation:currentGeneration,generations});
 };
 // Route the deterministic seed before population search. When it is valid, the
 // Backend can persist and display a complete graph while later generations run.
 checked++;
 const seedCandidate=routeGpuCandidate(graph,base0,spacing,baseOrders,routeDiagnostics);
 if(valid(seedCandidate)){best=seedCandidate;initial=seedCandidate;publish(seedCandidate,"初始可行布局");}
 const deadlineReached=()=>performance.now()-started>=maxRuntimeMs;
 const searchBudgetReached=()=>performance.now()-started>=searchBudgetMs;
 for(let generation=0;generation<generations;generation++){
   if(searchBudgetReached()){optimizationStopped=true;break;}
   currentGeneration=generation+1;
   const sigma=generation===0?240:Math.max(10,240*Math.pow(0.64,generation)),seed=((options.seed??90210)+generation*997)>>>0;
   const center={x:graph.nodes.reduce((sum,_node,i)=>sum+base[i*2],0)/graph.nodes.length,y:graph.nodes.reduce((sum,_node,i)=>sum+base[i*2+1],0)/graph.nodes.length};
   const scorerInput:CandidateScorerInput={nodeData:new Float32Array(graph.nodes.flatMap((node,i)=>[base[i*2],base[i*2+1],node.width,nodeData[i*4+3]])),groupMembers,edgePairs,nodeCount:graph.nodes.length,seed,sigma,spacing,population,center};
   const batch=options.candidateScorer?options.candidateScorer(scorerInput):scoreCandidatesOnGpu(scorerInput.nodeData,scorerInput.groupMembers,scorerInput.edgePairs,scorerInput.nodeCount,scorerInput.seed,scorerInput.sigma,scorerInput.spacing,scorerInput.population,scorerInput.center);gpuElapsedMs+=batch.elapsedMs;gpuDevice=batch.renderer;evaluated+=population;
   // Hard position constraints are enforced inside the GPU scorer. Only
   // feasible candidates consume the expensive exact-route budget.
   const feasibleIndices=Array.from({length:population},(_,i)=>i).filter(i=>batch.valid[i]===1).sort((a,b)=>batch.scores[a]-batch.scores[b]);gpuFeasibleCandidates+=feasibleIndices.length;const top=feasibleIndices.slice(0,finalists);if(batch.valid[0]===1&&!top.includes(0)){if(top.length>=finalists)top[top.length-1]=0;else top.push(0);}top.sort((a,b)=>batch.scores[a]-batch.scores[b]);const positionCandidates:Candidate[]=[];let generationBest:Candidate|null=null;
   for(const ci of top){if(searchBudgetReached()){optimizationStopped=true;break;}const positions=candidatePositions(base,graph.nodes.length,ci,seed,sigma,nodeIds,center);checked++;const candidate=routeGpuCandidate(graph,positions,spacing,baseOrders,routeDiagnostics);if(!candidate)continue;exactRoutedCandidates++;positionCandidates.push(candidate);if(!generationBest||rank(candidate,spacing)<rank(generationBest,spacing))generationBest=candidate;}
   // The GPU proxy sees Node centers, not individual Interface anchors. Exact-route
   // the best positional finalists, then search their variable Port-order moves so
   // a useful order is not discarded by a proxy that cannot score it.
   positionCandidates.sort((a,b)=>rank(a,spacing)-rank(b,spacing));
   for(const positional of positionCandidates.slice(0,Math.min(2,positionCandidates.length))){if(searchBudgetReached()){optimizationStopped=true;break;}const ordered=improvePortOrders(graph,positional,spacing,maxPortOrderEvaluations);checked+=ordered.evaluated;const candidate=ordered.candidate;if(!generationBest||rank(candidate,spacing)<rank(generationBest,spacing))generationBest=candidate;}
   if(valid(generationBest)&&(!best||rank(generationBest,spacing)<rank(best,spacing))){best=generationBest;publish(generationBest,"GPU 位置搜索");}
   options.onProgress?.({stage:"GPU 位置搜索",generation:generation+1,generations,evaluated,checked,proxyScore:top.length?batch.scores[top[0]]:Number.POSITIVE_INFINITY,exactCrossings:best?.crossings??null,elapsedMs:performance.now()-started,bestScore:best?rank(best,spacing):undefined});if(best?.hard.ok&&best.routesClearOfNodes&&best.nodesOutsideGroups){base=new Float32Array(graph.nodes.flatMap(node=>[best!.positions[node.id].x,best!.positions[node.id].y]));baseOrders=best.portOrders;}
   if(optimizationStopped)break;
 }
 if(!best||!best.hard.ok||!best.routesClearOfNodes||!best.nodesOutsideGroups){const rejects=Object.entries(routeDiagnostics.rejections).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([reason,count])=>`${reason} ${count}${routeDiagnostics.examples[reason]?.length?`（${routeDiagnostics.examples[reason].join("、")}）`:""}`).join("；")||"精确路由未返回候选";throw new Error(`GPU 搜索预算内没有生成通过全部硬约束的候选；这不是图无解的证明。GPU 位置可行候选 ${gpuFeasibleCandidates}，送入精确路由 ${checked}，获得完整路由 ${exactRoutedCandidates}。主要拒绝原因：${rejects}。`);}
 const sideRepaired=improveCrossingPortSides(graph,best,spacing,maxPortOrderEvaluations);checked+=sideRepaired.evaluated;
 if(valid(sideRepaired.candidate)&&rank(sideRepaired.candidate,spacing)<rank(best,spacing)){best=sideRepaired.candidate;publish(best,"交叉端口联合搜索");}
 const routeRepaired=improveCrossingRouteOrders(graph,best,spacing,Math.max(8,Math.min(32,maxPortOrderEvaluations)));checked+=routeRepaired.evaluated;
 if(valid(routeRepaired.candidate)&&rank(routeRepaired.candidate,spacing)<rank(best,spacing)){best=routeRepaired.candidate;publish(best,"冲突连线重排");}
 const beforeCompaction=checked;let lastCompactionProgress=0;const compacted=await compactPositions(graph,best,spacing,(localEvaluated,step,candidate)=>{
   if(localEvaluated-lastCompactionProgress<16)return;lastCompactionProgress=localEvaluated;
   if(valid(candidate)&&rank(candidate,spacing)<lastPublishedScore)publish(candidate,typeof step==="number"?`局部压缩 · 步长 ${Number(step.toFixed(2))}`:`局部压缩 · ${step}`);
   options.onProgress?.({stage:typeof step==="number"?`局部压缩 · 步长 ${Number(step.toFixed(2))}`:`局部压缩 · ${step}`,generation:generations,generations,evaluated,checked:beforeCompaction+localEvaluated,proxyScore:rank(candidate,spacing),exactCrossings:candidate.crossings,elapsedMs:performance.now()-started,bestScore:best?rank(best,spacing):undefined});
   return new Promise<void>(resolve=>setTimeout(resolve,0));
 },options.maxCompactionEvaluations,maxPortOrderEvaluations,deadlineReached);if(deadlineReached())optimizationStopped=true;checked+=compacted.evaluated;if(valid(compacted.candidate)&&rank(compacted.candidate,spacing)<lastPublishedScore)publish(compacted.candidate,"局部压缩");if(valid(compacted.candidate))best=compacted.candidate;
 // Compaction may change which alternate route is cheapest. Revisit crossing
 // pairs at the final positions; a route that intersects two distinct lines is
 // evaluated against both conflicts, rather than treated as one binary event.
 if(!deadlineReached()&&best.crossings>0){const finalSides=improveCrossingPortSides(graph,best,spacing,Math.max(8,Math.min(32,maxPortOrderEvaluations)));checked+=finalSides.evaluated;if(valid(finalSides.candidate)&&rank(finalSides.candidate,spacing)<rank(best,spacing))best=finalSides.candidate;
   const finalRoutes=improveCrossingRouteOrders(graph,best,spacing,Math.max(8,Math.min(32,maxPortOrderEvaluations)));checked+=finalRoutes.evaluated;if(valid(finalRoutes.candidate)&&rank(finalRoutes.candidate,spacing)<rank(best,spacing))best=finalRoutes.candidate;
   if(rank(best,spacing)<lastPublishedScore)publish(best,"最终交叉冲突复查");
 }
 if(!best||!initial){const rejects=Object.entries(routeDiagnostics.rejections).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([reason,count])=>`${reason} ${count}${routeDiagnostics.examples[reason]?.length?`（${routeDiagnostics.examples[reason].join("、")}）`:""}`).join("；")||"精确路由未返回候选";throw new Error(`在 ${Math.round(performance.now()-started)} ms 内没有生成通过全部硬约束的布局；这不是图无解的证明。主要拒绝原因：${rejects}。`);}
 return{result:{initial:serialize(graph,initial.portOrders,initial,spacing),optimized:serialize(graph,best.portOrders,best,spacing)},elapsedMs:performance.now()-started,gpuElapsedMs,gpuDevice,gpuCandidates:evaluated,exactCandidates:checked,generations,hardValid:best.hard.ok&&best.routesClearOfNodes&&best.nodesOutsideGroups,optimizationStopped};
}
