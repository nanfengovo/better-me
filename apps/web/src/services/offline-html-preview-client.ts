import {
  OfflineHtmlPreviewDiscoverySchema,OfflineHtmlPreviewReadKeySchema,OfflineHtmlPreviewReadResponseSchema,
  canonicalProgramUiJson,type OfflineHtmlPreviewReadResponse,type OfflineHtmlPreviewReadIdentity,
} from "@better-me/agent-contracts";
import {agentOrigin,captureIdentityLease,ownedFetch} from "../lib/identity";
import {readRuntimeConnection,SESSION_AUTH_TOKEN} from "../lib/runtime-connection";

export type OfflineHtmlPreviewBinding={taskId:string;turn:number;revision:number;scopeKey:string};

/** Only authenticated ready metadata authorizes one discovery followed by
 * one exact read. Any missing or changed grant is terminal; no polling. */
export async function readOwnedOfflineHtmlPreview(binding:OfflineHtmlPreviewBinding,options:{
  assertCurrent:()=>void;expectedIdentity:OfflineHtmlPreviewReadIdentity;signal?:AbortSignal;fetcher?:typeof fetch;baseUrl?:string;
}):Promise<OfflineHtmlPreviewReadResponse|undefined>{
  const key=OfflineHtmlPreviewReadKeySchema.parse({taskId:binding.taskId,turn:binding.turn,revision:binding.revision});
  if(!binding.scopeKey||binding.scopeKey.trim()!==binding.scopeKey||binding.scopeKey.length>300)throw Error("offline_html_preview_scope_invalid");
  const lease=captureIdentityLease(),owner=lease.ownerId;
  const signal=AbortSignal.any([lease.signal,AbortSignal.timeout(5000),...(options.signal?[options.signal]:[])]);
  const check=()=>{lease.assert();signal.throwIfAborted();options.assertCurrent();};
  check();if(!owner)throw Error("offline_html_preview_owner_required");
  const runtime=readRuntimeConnection();
  const token=runtime?.sessionAuth?SESSION_AUTH_TOKEN:runtime?.agentToken??"better-me-agent-token";
  const route=`${options.baseUrl??agentOrigin()}/api/v1/agent/tasks/${encodeURIComponent(key.taskId)}/offline-html-preview`;
  const params=new URLSearchParams({turn:String(key.turn),revision:String(key.revision)});
  async function get(){
    check();
    const response=await ownedFetch(route+"?"+params,{method:"GET",cache:"no-store",headers:{Authorization:`Bearer ${token}`},signal},options.fetcher??fetch);
    check();
    const discard=()=>{void response.body?.cancel().catch(()=>undefined);};
    if(response.status===404){discard();return undefined;}
    if(!response.ok){discard();throw Error("offline_html_preview_unavailable");}
    if(response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"){
      discard();throw Error("offline_html_preview_invalid_content_type");
    }
    const announced=Number(response.headers.get("content-length")??0);
    if(announced>64*1024){discard();throw Error("offline_html_preview_response_budget");}
    const reader=response.body?.getReader();
    if(!reader)throw Error("offline_html_preview_empty_response");
    const decoder=new TextDecoder("utf-8",{fatal:true});let bytes=0,text="",done=false;
    try{
      while(!done){
        check();const chunk=await reader.read();check();done=chunk.done;
        if(chunk.value){bytes+=chunk.value.byteLength;if(bytes>64*1024)throw Error("offline_html_preview_response_budget");text+=decoder.decode(chunk.value,{stream:true});}
      }
      text+=decoder.decode();return JSON.parse(text) as unknown;
    }finally{
      if(!done)void reader.cancel().catch(()=>undefined);
      reader.releaseLock();
    }
  }
  const discovered=await get();
  if(discovered===undefined)return undefined;
  const {identity}=OfflineHtmlPreviewDiscoverySchema.parse(discovered);
  if(identity.ownerId!==owner||identity.taskId!==key.taskId||identity.turn!==key.turn||identity.revision!==key.revision||
     identity.scopeKey!==binding.scopeKey||identity.expiresAt<=Date.now()||
     canonicalProgramUiJson(identity)!==canonicalProgramUiJson(options.expectedIdentity))throw Error("offline_html_preview_discovery_mismatch");
  for(const field of ["attemptId","artifactId","codeHash","previewHash"] as const)params.set(field,identity[field]);
  const raw=await get();
  if(raw===undefined)throw Error("offline_html_preview_revoked");
  const verified=OfflineHtmlPreviewReadResponseSchema.parse(raw);
  if(canonicalProgramUiJson(verified.authority)!==canonicalProgramUiJson(identity)||verified.authority.expiresAt<=Date.now())
    throw Error("offline_html_preview_authority_mismatch");
  check();
  return verified;
}
