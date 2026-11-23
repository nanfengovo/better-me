import type { AgentTask } from "@better-me/agent-contracts";
import { event, fail, type Store } from "./kernel-helpers.js";
import type { CareerTaskModelOutput, CareerTaskModelPhase, CareerTaskReasoner, TaskImage } from "./model-protocol.js";

type Change<T extends AgentTask> = (store: Store<T>) => void | Promise<void>;
export type Checkpoint<T extends AgentTask> = (change: Change<T>) => Promise<Store<T>>;

/** A model send belongs to exactly one successfully committed admission. The
 * runner can supply its domain prompt, not a new task, runtime or phase. */
export type AdmittedModel<T extends AgentTask> = {
  readonly state: Store<T>;
  send(prompt:string,options?:{signal?:AbortSignal;schema?:Record<string,unknown>;images?:TaskImage[]}):Promise<CareerTaskModelOutput>;
};

export type TaskExecutionContext<T extends AgentTask> = {
  readonly signal:AbortSignal;
  checkpoint:Checkpoint<T>;
  admitModel(before:Change<T>,after:Change<T>):Promise<AdmittedModel<T>>;
  admitTool(before:Change<T>,detail:string):Promise<Store<T>>;
};

/** Only the Kernel constructs a run-bound context. Every checkpoint uses its
 * existing writer / lease / root check; runners never receive the raw writer
 * or an unmetered model callback. */
export function bindTaskExecution<T extends AgentTask>(host:{
  signal:AbortSignal;
  checkpoint:Checkpoint<T>;
  reserve:(store:Store<T>,kind:"model"|"tool")=>Promise<void>;
  reasoner:CareerTaskReasoner;
  phase:CareerTaskModelPhase;
}):TaskExecutionContext<T>{
  return {
    signal:host.signal,
    checkpoint:host.checkpoint,
    async admitModel(before,after){
      const state=await host.checkpoint(async s=>{await before(s);await host.reserve(s,"model");await after(s);});
      let sent=false;
      return {state,async send(prompt,options){
        if(sent)fail("model_admission_already_used");sent=true;
        if(host.signal.aborted||options?.signal?.aborted)fail("stale_task_turn");
        return host.reasoner(prompt,options?.signal??host.signal,host.phase,options?.images,undefined,options?.schema);
      }};
    },
    admitTool(before,detail){return host.checkpoint(async s=>{await before(s);await host.reserve(s,"tool");event(s.task,"tool_call",detail);});},
  };
}
