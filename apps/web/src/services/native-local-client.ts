import { z } from "zod";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { agentOrigin, ownedFetch, IdentityBoundaryError } from "../lib/identity";

// Local model identities are supplied by the current Host; no cloud endpoint,
// provider credential, or account slot is accepted by these routes.
const Model = z.string().min(1).max(300).refine(s=>s===s.trim());
const ModelDescriptor = z.object({model:Model,digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const Lease = z.object({id:z.string().uuid(),model:Model,expiresAt:z.number().int().positive()}).strict();
const State = z.object({available:z.boolean(),models:z.array(ModelDescriptor).max(1000),lease:Lease.optional()}).strict();
const Start = z.object({model:Model,expectedDigest:ModelDescriptor.shape.digest,consent:z.literal(true)}).strict();
export type NativeLocalState=z.infer<typeof State>;
export type NativeLocalLease=z.infer<typeof Lease>;
export type NativeLocalDescriptor=z.infer<typeof ModelDescriptor>;
export type NativeLocalStart=z.infer<typeof Start>;

export function createNativeLocalClient(options:{baseUrl?:string;fetch?:typeof fetch}={}) {
 async function request<S extends z.ZodType>(method:"GET"|"POST"|"DELETE",route:string,schema:S,signal?:AbortSignal,body?:unknown):Promise<z.output<S>> {
   const timeout=AbortSignal.timeout(20_000);
   const response=await ownedFetch(`${options.baseUrl??agentOrigin()}/api/v1/agent/understanding/native-local${route}`,{
     method,credentials:"include",
     signal:signal?AbortSignal.any([signal,timeout]):timeout,
     headers:{Authorization:`Bearer ${readRuntimeConnection()?.agentToken??"better-me-agent-token"}`,"Content-Type":"application/json"},
     ...(body===undefined?{}:{body:JSON.stringify(body)}),
   },options.fetch??fetch);
   const payload:unknown=await response.json().catch(error=>{if(error instanceof IdentityBoundaryError)throw error;return undefined;});
   if(!response.ok)throw new Error("本地模型会话请求未获确认。请核对本机 Host 和 Ollama 状态；没有改用云端模型。");
   const parsed=schema.safeParse(payload);
   if(!parsed.success)throw new Error("本地模型会话回执格式无效，未采用结果。");
   return parsed.data;
 }
 return {
   state:(signal?:AbortSignal)=>request("GET","",State,signal),
   async start(value:NativeLocalStart,signal?:AbortSignal){
     const body=Start.parse(value);
     const {lease}=await request("POST","/start",z.object({lease:Lease}).strict(),signal,body);
     if(lease.model!==body.model||lease.expiresAt<=Date.now())throw new Error("本地会话模型或有效期不符，未采用结果。");
     return lease;
   },
   async stop(signal?:AbortSignal){return request("DELETE","",z.object({closed:z.literal(true)}).strict(),signal);},
 };
}
