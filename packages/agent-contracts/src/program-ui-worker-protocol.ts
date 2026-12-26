import { z } from "zod";
import {
  PROGRAM_UI_LIMITS, ProgramUiVerifiedArtifactSchema, ProgramUiStateSchema, ProgramUiEnvSchema, ProgramUiEventSchema, ProgramUiOutputSchema,
  type ProgramUiOutput,
} from "./program-ui.js";
import { programUiArtifactDigest, programUiGuestWrapper } from "./program-ui-execution.js";
import { lowerProgramUiTree } from "./program-ui-tree.js";
import type { ProgramUiLocalEvaluator } from "./program-ui-local-session.js";

/** Host/worker wire is independent of platform APIs, and never carries tools,
 * credentials, memory access, callbacks, URLs or arbitrary DOM mutations. */
export const ProgramUiWorkerInputSchema=z.object({
  artifact:ProgramUiVerifiedArtifactSchema,state:ProgramUiStateSchema,event:ProgramUiEventSchema,env:ProgramUiEnvSchema,
}).strict();
const invocationSchema=z.object({id:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),input:ProgramUiWorkerInputSchema}).strict();
const responseSchema=z.discriminatedUnion("ok",[
  z.object({id:z.number().int().positive(),ok:z.literal(true),output:ProgramUiOutputSchema}).strict(),
  z.object({id:z.number().int().positive(),ok:z.literal(false),code:z.enum(["program_ui_worker_invalid","program_ui_worker_failed"])}).strict(),
]);
type Invocation=z.infer<typeof invocationSchema>;
type Response=z.infer<typeof responseSchema>;

/** A worker's actual isolated execution adapter accepts source only as a
 * quoted string and must run it in a constrained QuickJS realm. No host eval. */
export async function handleProgramUiWorkerInvocation(raw:unknown,executeIsolated:(wrapper:string,input:unknown)=>Promise<unknown>):Promise<Response|undefined> {
 const invocation=invocationSchema.safeParse(raw);
 if(!invocation.success)return undefined;
 const {id,input:{artifact,state,event,env}}=invocation.data;
 const {artifactId,revision,codeHash,...draft}=artifact;
 try{
   if(programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)throw Error("integrity");
   const serialized=await executeIsolated(programUiGuestWrapper(artifact.source),{state,event,env,resources:[]});
   if(typeof serialized!=="string"||new TextEncoder().encode(serialized).length>PROGRAM_UI_LIMITS.outputBytes)throw Error("output");
   const decoded:unknown=JSON.parse(serialized);
   const output:ProgramUiOutput=artifact.projection==="tree-v1"?lowerProgramUiTree(decoded):ProgramUiOutputSchema.parse(decoded);
   return {id,ok:true,output};
 }catch{return {id,ok:false,code:"program_ui_worker_failed"};}
}
export interface ProgramUiWorkerPort {
  postMessage(message: Invocation):void;
  listen(message:(value:unknown)=>void,failed:()=>void):()=>void;
  terminate():void;
}

/** One worker per artifact session; a deadline, malformed frame, or abort
 * permanently invalidates it. Never auto-restart or replay an interaction. */
export class ProgramUiWorkerEvaluator implements ProgramUiLocalEvaluator {
 private nextId=0;
 private closed=false;
 private pending?: {id:number;complete:(output?:ProgramUiOutput,error?:Error)=>void};
 private unsubscribe:()=>void;
 constructor(private port:ProgramUiWorkerPort,private timeoutMs=4000){
   this.unsubscribe=port.listen(raw=>{
     const frame=responseSchema.safeParse(raw);
     if(!this.pending || !frame.success || frame.data.id!==this.pending.id) {this.close();return;}
     if(frame.data.ok===true)this.pending.complete(frame.data.output);
     else this.pending.complete(undefined,Error(frame.data.code));
   },()=>this.close());
 }
 evaluate(raw:unknown,signal:AbortSignal):Promise<ProgramUiOutput>{
   if(this.closed)return Promise.reject(Error("program_ui_worker_closed"));
   if(this.pending)return Promise.reject(Error("program_ui_worker_busy"));
   if(signal.aborted)return Promise.reject(Error("program_ui_worker_cancelled"));
   const input=ProgramUiWorkerInputSchema.safeParse(raw);
   if(!input.success)return Promise.reject(Error("program_ui_worker_invalid"));
   const id=++this.nextId;
   return new Promise((resolve,reject)=>{
     const finish=(output?:ProgramUiOutput,error?:Error)=>{
       if(this.pending?.id!==id)return;
       this.pending=undefined;
       clearTimeout(timer);signal.removeEventListener("abort",onAbort);
       if(error)reject(error);else resolve(output!);
     };
     const die=(code:string)=>{finish(undefined,Error(code));this.close();};
     const onAbort=()=>die("program_ui_worker_cancelled");
     const timer=setTimeout(()=>die("program_ui_worker_deadline"),Math.min(4000,Math.max(1,this.timeoutMs)));
     this.pending={id,complete:finish};
     signal.addEventListener("abort",onAbort,{once:true});
     if(signal.aborted){onAbort();return;}
     try{this.port.postMessage({id,input:input.data});}catch{die("program_ui_worker_failed");}
   });
 }
 close():void{
  if(this.closed)return;
  this.closed=true;
  this.pending?.complete(undefined,Error("program_ui_worker_closed"));
  try{this.unsubscribe();}finally{this.port.terminate();}
 }
}
