import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from "react";
import {captureIdentityLease,currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange} from "../../lib/identity";
import {appendAccountConversationPage,readAccountConversationPage,type ConversationDirectory} from "../../services/account-conversations";

/** Read-only, paged and owner-scoped. Never rehydrates the chat journal,
 * dispatches work or persists this catalog into continuity. */
export function useAccountConversationDirectory(workspaceKey:string,baseScopeKey:string,enabled:boolean){
  const generation=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const scope=JSON.stringify([workspaceKey,baseScopeKey,generation]);
  const [result,setResult]=useState<{scope:string;directory?:ConversationDirectory;busy:boolean;error?:string}>({scope,busy:false});
  const active=useRef<AbortController|null>(null);
  const latestScope=useRef(scope);latestScope.current=scope;
  const refresh=useCallback(async()=>{
    if(!enabled||!currentPrincipal()||active.current)return;
    const controller=new AbortController();active.current=controller;
    const lease=captureIdentityLease();
    setResult(previous=>({scope,directory:previous.scope===scope?previous.directory:undefined,busy:true}));
    try{
      let directory:ConversationDirectory|undefined,offset=0;
      // Summary-only rows avoid transferring every message or every artifact.
      // Page revisions must match; never combine mismatched snapshots.
      for(;;){
        const page=await readAccountConversationPage({workspaceKey,baseScopeKey,offset,signal:controller.signal,summary:true});
        lease.assert();controller.signal.throwIfAborted();
        directory=appendAccountConversationPage(directory,page,lease.ownerId??"",offset);
        if(directory.nextOffset===null)break;
        offset=directory.nextOffset;
      }
      if(latestScope.current===scope&&!controller.signal.aborted)setResult({scope,directory,busy:false});
    }catch(error){
      if(latestScope.current===scope&&!controller.signal.aborted)setResult(previous=>({scope,directory:previous.scope===scope?previous.directory:undefined,busy:false,error:error instanceof Error?error.message:"账号会话未同步，本机记录保持不变。"}));
    }finally{if(active.current===controller)active.current=null;}
  },[workspaceKey,baseScopeKey,scope,enabled]);
  useEffect(()=>{if(enabled&&currentPrincipal())void refresh();return()=>{active.current?.abort();active.current=null;};},[enabled,scope,refresh]);
  const current=result.scope===scope?result:{scope,busy:false};
  return {...current,refresh};
}
