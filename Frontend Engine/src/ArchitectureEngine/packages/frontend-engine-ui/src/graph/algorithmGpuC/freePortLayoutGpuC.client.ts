import type { FreePortGraph } from "../algorithmA/freePortTypes.ts";
import type { AlgorithmCOptions, AlgorithmCProgress, AlgorithmCResult } from "./freePortLayoutGpuC.ts";

type Response={progress?:AlgorithmCProgress;result?:AlgorithmCResult;error?:string};

export function calculateFreePortLayoutCInWorker(graph:FreePortGraph,options:Omit<AlgorithmCOptions,"onProgress">={},signal?:AbortSignal,onProgress?:(progress:AlgorithmCProgress)=>void):Promise<AlgorithmCResult>{
 if(typeof Worker==="undefined")return Promise.reject(new Error("Algorithm C 需要浏览器 Worker。"));
 if(signal?.aborted)return Promise.reject(new DOMException("Algorithm C 请求已取消。","AbortError"));
 const worker=new Worker(new URL("./freePortLayoutGpuC.worker.ts",import.meta.url),{type:"module",name:"021-freeport-algorithm-c"});
 return new Promise((resolve,reject)=>{
   let settled=false;const cleanup=()=>{signal?.removeEventListener("abort",abort);worker.removeEventListener("message",message);worker.removeEventListener("error",error);worker.terminate();};
   const finish=(action:()=>void)=>{if(settled)return;settled=true;cleanup();action();};
   const abort=()=>finish(()=>reject(new DOMException("Algorithm C 请求已取消。","AbortError")));
   const message=(event:MessageEvent<Response>)=>{if(event.data.progress){onProgress?.(event.data.progress);return;}if(event.data.error||!event.data.result){finish(()=>reject(new Error(event.data.error||"Algorithm C Worker 未返回布局。")));return;}finish(()=>resolve(event.data.result!));};
   const error=(event:ErrorEvent)=>finish(()=>reject(new Error(event.message||"Algorithm C Worker 出错。")));
   signal?.addEventListener("abort",abort,{once:true});worker.addEventListener("message",message);worker.addEventListener("error",error);
   try{worker.postMessage({graph,options});}catch(reason){finish(()=>reject(reason instanceof Error?reason:new Error(String(reason))));}
 });
}
