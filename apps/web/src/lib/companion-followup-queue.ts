import { z } from "zod";
import { privateKey } from "./private-storage";
import type { ChatMessage } from "../services/agent-client";

const queueSchema=z.object({id:z.string().regex(/^companion-queued-[\da-f-]{36}$/),text:z.string().min(1).max(32000).refine(text=>Boolean(text.trim())),state:z.enum(["queued","dispatching","unconfirmed"]),taskId:z.string().regex(/^ct_[\da-f]{32}$/),parentMessageId:z.string().min(1).max(300),runtimeId:z.string().min(1).max(1024)}).strict();
export type CompanionFollowup = z.infer<typeof queueSchema>;
export function companionFollowupKey(scope:string){return privateKey(`betterme.companion.followup.v1:${JSON.stringify(scope)}`);}
export function readCompanionFollowup(raw:string|null):CompanionFollowup|undefined{
  try{return raw===null?undefined:queueSchema.parse(JSON.parse(raw));}catch{return undefined;}
}
export function createCompanionFollowup(input:Omit<CompanionFollowup,"state">):CompanionFollowup{
  return queueSchema.parse({...input,state:"queued"});
}
export function canSendCompanionFollowup(entry:CompanionFollowup|undefined,messages:readonly ChatMessage[],runtimeId:string,progress:{taskId:string;status:string}|undefined):boolean {
  const reply=messages.at(-1), parent=messages.at(-2);
  return Boolean(entry?.state==="queued"&&entry.runtimeId===runtimeId&&progress?.taskId===entry.taskId&&progress.status==="awaiting_answer"&&
    reply?.role==="assistant"&&reply.meta?.taskId===entry.taskId&&parent?.role==="user"&&parent.id===entry.parentMessageId&&parent.hostTaskId===entry.taskId);
}
/** Only an exact recovered Host-bound user message plus its reply can confirm a previously unknown submission. */
export function hasCompanionFollowupReceipt(entry:CompanionFollowup,messages:readonly ChatMessage[]):boolean{
  if(entry.state==="queued")return false;
  const index=messages.findIndex(m=>m.id===entry.id&&m.role==="user"&&m.content===entry.text&&m.hostTaskId===entry.taskId);
  const reply=messages[index+1];
  return index>=0&&reply?.role==="assistant"&&reply.meta?.taskId===entry.taskId;
}
/** Caller holds an exclusive owner+scope Web Lock. No compare-and-set fallback. */
export function mutateCompanionFollowup(storage:Storage,key:string,change:(entry:CompanionFollowup|undefined)=>CompanionFollowup|undefined|false):boolean{
  const raw=storage.getItem(key), old=readCompanionFollowup(raw);
  if(raw!==null&&!old)return false; // corrupt is not empty
  const next=change(old);
  if(next===false)return false;
  if(storage.getItem(key)!==raw)return false;
  if(next)storage.setItem(key,JSON.stringify(queueSchema.parse(next)));else storage.removeItem(key);
  return true;
}
