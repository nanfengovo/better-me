import { z } from "zod";
import { ProgramUiPreviewIdentitySchema, ProgramUiBlockSchema, exactProgramUiPreview, type ProgramUiPreviewIdentity, ProgramUiEventRequestSchema, ProgramUiSnapshotSchema, type ProgramUiEventRequest, type ProgramUiSnapshot } from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, ownedFetch, IdentityBoundaryError } from "../lib/identity";
import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../lib/runtime-connection";

export interface ProgramUiBinding { taskId:string; replyId:string; blockIndex:number }
export class ProgramUiInteractionError extends Error {
  constructor(message:string, readonly code:"unavailable"|"unconfirmed"|"invalid-receipt"){super(message);this.name="ProgramUiInteractionError";}
}

const replyRouteSchema=z.object({taskId:z.string().min(1).max(128),replyId:z.string().min(1).max(128),blockIndex:z.number().int().min(0).max(5)}).strict();
const responseSchema=z.object({snapshot:ProgramUiSnapshotSchema}).strict();

/** No automatic replay or direct-model fallback. The Host must acknowledge an
 * exact task/reply/block and next sequence before the browser publishes state. */
export async function runOwnedProgramUiEvent(binding:ProgramUiBinding, request:ProgramUiEventRequest, options:{fetcher?:typeof fetch;signal?:AbortSignal;baseUrl?:string}={}):Promise<ProgramUiSnapshot>{
  const lease=captureIdentityLease();lease.assert();
  if(!lease.ownerId)throw new ProgramUiInteractionError("请先登录 BetterMe 账号。","unavailable");
  const route=replyRouteSchema.safeParse(binding),parsed=ProgramUiEventRequestSchema.safeParse(request);
  if(!route.success||!parsed.success||parsed.data.event.type==="init")throw new ProgramUiInteractionError("交互参数或界面版本未通过校验，未发送请求。","invalid-receipt");
  const {taskId,replyId,blockIndex}=route.data;
  const runtime=readRuntimeConnection();
  const token=runtime?.sessionAuth?SESSION_AUTH_TOKEN:runtime?.agentToken??"better-me-agent-token";
  let response:Response;
  try{
    response=await ownedFetch(`${options.baseUrl??agentOrigin()}/api/v1/agent/tasks/${encodeURIComponent(taskId)}/program-ui`,{
      method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},
      body:JSON.stringify({replyId,blockIndex,...parsed.data}),
      signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
    },options.fetcher??fetch);
  }catch(error){
    if(error instanceof IdentityBoundaryError||options.signal?.aborted)throw error;
    throw new ProgramUiInteractionError("未收到交互回执，已保留原状态；没有自动重发。","unconfirmed");
  }
  lease.assert();
  if(!response.ok)throw new ProgramUiInteractionError(response.status===404||response.status===409
    ?"该回复已不是当前可交互版本，请核对原回复；未自动重发。"
    :"Host 未接受这次交互，已保留原状态；没有自动重发。","unavailable");
  let raw:unknown;
  try{
    const text=await response.text();
    if(new TextEncoder().encode(text).length>1024*1024)throw Error("oversize");
    raw=JSON.parse(text);
  }catch{lease.assert();throw new ProgramUiInteractionError("交互回执无法校验，已保留原状态。","invalid-receipt");}
  lease.assert();
  const receipt=responseSchema.safeParse(raw);
  const original=parsed.data;
  if(!receipt.success||receipt.data.snapshot.artifactId!==original.artifactId||receipt.data.snapshot.revision!==original.revision
    ||receipt.data.snapshot.codeHash!==original.codeHash||receipt.data.snapshot.sequence!==original.expectedSequence+1){
    throw new ProgramUiInteractionError("交互回执与原界面或序列不一致，已保留原状态。","invalid-receipt");
  }
  return receipt.data.snapshot;
}

const candidateSchema=ProgramUiPreviewIdentitySchema.omit({codeHash:true});
const previewMetadataSchema=z.strictObject({identity:ProgramUiPreviewIdentitySchema});
const previewBlockSchema=previewMetadataSchema.extend({block:ProgramUiBlockSchema}).strict();
export type ProgramUiPreviewKey=z.infer<typeof candidateSchema>;

/** Active candidate reads are non-persistent and never execute or retry. The
 * caller owns the exact decoder attempt/turn, and must invalidate it when a
 * generation, task, or identity changes. A 404 is only "not available now". */
export async function readOwnedProgramUiPreview(rawKey:ProgramUiPreviewKey,options:{
  assertCurrent:()=>void;fetcher?:typeof fetch;signal?:AbortSignal;baseUrl?:string;
}){
  const key=candidateSchema.parse(rawKey);
  const lease=captureIdentityLease();
  const signal=AbortSignal.any([lease.signal,AbortSignal.timeout(5000),...(options.signal?[options.signal]:[])]);
  const check=()=>{lease.assert();signal.throwIfAborted();options.assertCurrent();};
  check();
  if(!lease.ownerId)throw new ProgramUiInteractionError("请先登录 BetterMe 账号。","unavailable");
  const runtime=readRuntimeConnection();
  const token=runtime?.sessionAuth?SESSION_AUTH_TOKEN:runtime?.agentToken??"better-me-agent-token";
  const route=`${options.baseUrl??agentOrigin()}/api/v1/agent/tasks/${key.taskId}/program-ui-preview`;
  const params=new URLSearchParams({turn:String(key.turn),attemptId:key.attemptId,blockIndex:String(key.blockIndex),candidateDigest:key.candidateDigest});
  const matches=(identity:ProgramUiPreviewIdentity)=>identity.taskId===key.taskId&&identity.turn===key.turn&&
    identity.attemptId===key.attemptId&&identity.blockIndex===key.blockIndex&&identity.candidateDigest===key.candidateDigest;
  const read=async()=>{
    check();
    const response=await ownedFetch(route+"?"+params,{method:"GET",cache:"no-store",headers:{Authorization:`Bearer ${token}`},signal},options.fetcher??fetch);
    check();
    if(response.status===404)return undefined;
    if(!response.ok)throw new ProgramUiInteractionError("临时界面不可用。","unavailable");
    const text=await response.text();check();
    if(new TextEncoder().encode(text).length>64*1024)throw new ProgramUiInteractionError("临时界面回执超限。","invalid-receipt");
    return JSON.parse(text) as unknown;
  };
  const metadata=await read();
  if(metadata===undefined)return undefined;
  const {identity}=previewMetadataSchema.parse(metadata);
  if(!matches(identity))throw new ProgramUiInteractionError("临时界面身份不一致。","invalid-receipt");
  params.set("codeHash",identity.codeHash);
  const raw=await read();
  if(raw===undefined)return undefined;
  const verified=previewBlockSchema.parse(raw);
  if(!matches(verified.identity)||verified.identity.codeHash!==identity.codeHash)
    throw new ProgramUiInteractionError("临时界面版本不一致。","invalid-receipt");
  const block=exactProgramUiPreview(identity,verified.block);
  check();
  return {identity,block};
}
