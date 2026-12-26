import { currentPrincipal, identityGenerationSnapshot } from "./identity";

export interface CompositionEditorBinding {
  owner:string;
  generation:string;
  scopeKey:string;
  taskId:string;
  replyId:string;
  blockId:string;
  revision:string;
}
const PREFIX="betterme.composition-editor-draft.v1:";
const MAX_OWNER_DRAFTS=32;
const MAX_LENGTH=4000;
export function compositionEditorCurrent(binding:CompositionEditorBinding):boolean{
  return currentPrincipal()?.id===binding.owner&&identityGenerationSnapshot()===binding.generation;
}
function key(binding:CompositionEditorBinding,id:string){
  return PREFIX+JSON.stringify([binding.owner,binding.scopeKey,binding.taskId,binding.replyId,binding.blockId,binding.revision,id]);
}
function ownedKey(candidate:string,owner:string){
  if(!candidate.startsWith(PREFIX))return false;
  try{return JSON.parse(candidate.slice(PREFIX.length))[0]===owner;}catch{return false;}
}
export function readCompositionEditorDraft(binding:CompositionEditorBinding,id:string,limit:number):string|undefined{
  if(!compositionEditorCurrent(binding))return undefined;
  try{
    const raw=window.localStorage.getItem(key(binding,id));
    if(raw===null||raw.length>MAX_LENGTH*6+64)return undefined;
    const parsed:unknown=JSON.parse(raw);
    return typeof parsed==="string"&&parsed.length<=Math.min(MAX_LENGTH,limit)?parsed:undefined;
  }catch{return undefined;}
}
/** Device-local plaintext preference, never a task or response record. Only
 * persist this account's admitted editor. Existing drafts are never evicted to
 * make room at the cost of another account. */
export function saveCompositionEditorDraft(binding:CompositionEditorBinding,id:string,value:string|undefined,limit:number):boolean{
  if(!compositionEditorCurrent(binding)||value!==undefined&&value.length>Math.min(MAX_LENGTH,limit))return false;
  try{
    const store=window.localStorage,name=key(binding,id);
    if(value===undefined){store.removeItem(name);return true;}
    if(store.getItem(name)===null){
      const owned=Object.keys(store).filter(candidate=>ownedKey(candidate,binding.owner));
      // At capacity keep the user's prior drafts instead of silently deleting
      // them. The current editor still works in memory and advertises this.
      if(owned.length>=MAX_OWNER_DRAFTS)return false;
    }
    store.setItem(name,JSON.stringify(value));return true;
  }catch{return false;}
}
