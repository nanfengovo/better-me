import { useCallback,useEffect,useRef,useState,useSyncExternalStore } from "react";
import { captureIdentityLease,currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange } from "./identity";
import { companionFollowupKey,mutateCompanionFollowup,readCompanionFollowup,type CompanionFollowup } from "./companion-followup-queue";

/** Browser-local, owner-scoped queue. No automatic dispatch and no network from this hook. */
export function useCompanionFollowupQueue(scope:string){
  const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const key=currentPrincipal()?.id?companionFollowupKey(scope):undefined;
  const current=useRef({epoch,key});current.current={epoch,key};
  const [value,setValue]=useState<{key?:string;entry?:CompanionFollowup}>({});
  const [operation,setOperation]=useState(false);
  const busy=useRef(false);
  const read=useCallback(()=>{
    if(!key||companionFollowupKey(scope)!==key)return setValue({});
    try{setValue({key,entry:readCompanionFollowup(localStorage.getItem(key))});}catch{setValue({key});}
  },[key,scope]);
  useEffect(()=>{read();function changed(event:StorageEvent){if(event.key===key||event.key===null)read();}window.addEventListener("storage",changed);return()=>window.removeEventListener("storage",changed);},[read,key,epoch]);
  const mutate=useCallback(async(change:(entry:CompanionFollowup|undefined)=>CompanionFollowup|undefined|false)=>{
    if(!key||busy.current||!navigator.locks||identityGenerationSnapshot()!==epoch||companionFollowupKey(scope)!==key)return false;
    const lease=captureIdentityLease();if(!lease.ownerId)return false;
    busy.current=true;setOperation(true);
    try{return await navigator.locks.request(`companion-followup:${key}`,{mode:"exclusive",ifAvailable:true},lock=>{
      if(!lock||current.current.key!==key||current.current.epoch!==epoch||identityGenerationSnapshot()!==epoch||companionFollowupKey(scope)!==key)return false;
      lease.assert();const ok=mutateCompanionFollowup(localStorage,key,change);read();return ok;
    });}catch{return false;}finally{busy.current=false;setOperation(false);}
  },[key,epoch,scope,read]);
  return {entry:value.key===key?value.entry:undefined,busy:operation,available:Boolean(key&&typeof navigator!=="undefined"&&navigator.locks),mutate};
}
