import { layoutFreePortGraphGpuC, type AlgorithmCOptions, type AlgorithmCProgress, type AlgorithmCResult } from "./freePortLayoutGpuC.ts";
import type { FreePortGraph } from "../algorithmA/freePortTypes.ts";

type Request={graph:FreePortGraph;options?:Omit<AlgorithmCOptions,"onProgress">};
type Response={progress?:AlgorithmCProgress;result?:AlgorithmCResult;error?:string};

self.onmessage=async(event:MessageEvent<Request>)=>{
 try{
   const result=await layoutFreePortGraphGpuC(event.data.graph,{...event.data.options,onProgress:progress=>self.postMessage({progress} satisfies Response)});
   self.postMessage({result} satisfies Response);
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)} satisfies Response);}
};
