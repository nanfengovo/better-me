import { MAX_TEXT_REVIEW_LENGTH, projectTextReview, type TextReviewBlock, type TextReviewDecision } from "@better-me/agent-contracts";
import { compositionEditorCurrent, type CompositionEditorBinding } from "./composition-editor-drafts";

const PREFIX="betterme.text-review-draft.v1:";
const MAX_OWNER_REVIEWS=32;
const MAX_DRAFT=MAX_TEXT_REVIEW_LENGTH;
export interface TextReviewLocalState {
  decisions:Record<string,TextReviewDecision>;
  /** Only the user's manual edit. Original text and accepted projection are
   * derived from the sealed Host artifact, never duplicated in this cache. */
  manualText?:string;
}
function cacheKey(binding:CompositionEditorBinding,block:TextReviewBlock){
  return PREFIX+JSON.stringify([binding.owner,binding.scopeKey,binding.taskId,binding.replyId,binding.blockId,binding.revision,block.source.messageId,block.source.sha256]);
}
function owned(candidate:string,owner:string){
  if(!candidate.startsWith(PREFIX))return false;
  try{return JSON.parse(candidate.slice(PREFIX.length))[0]===owner;}catch{return false;}
}
function valid(block:TextReviewBlock,value:unknown):value is TextReviewLocalState{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const state=value as Partial<TextReviewLocalState>;
  if(Object.keys(value).some(key=>key!=="decisions"&&key!=="manualText")||!state.decisions||typeof state.decisions!=="object"||Array.isArray(state.decisions))return false;
  const decisions=Object.entries(state.decisions);
  if(decisions.length>block.suggestions.length||decisions.some(([key,choice])=>!block.suggestions.some(suggestion=>suggestion.id===key)||choice!=="accepted"&&choice!=="rejected"))return false;
  return projectTextReview(block,state.decisions)!==null&&(state.manualText===undefined||typeof state.manualText==="string"&&state.manualText.length<=MAX_DRAFT);
}
export function readTextReviewDraft(binding:CompositionEditorBinding,block:TextReviewBlock):TextReviewLocalState|undefined{
  if(!compositionEditorCurrent(binding))return undefined;
  try{
    const raw=window.localStorage.getItem(cacheKey(binding,block));if(raw===null||raw.length>MAX_DRAFT*6+4096)return undefined;
    const decoded:unknown=JSON.parse(raw);return valid(block,decoded)?decoded:undefined;
  }catch{return undefined;}
}
export function saveTextReviewDraft(binding:CompositionEditorBinding,block:TextReviewBlock,state:TextReviewLocalState|undefined):boolean{
  if(!compositionEditorCurrent(binding)||state!==undefined&&!valid(block,state))return false;
  try{
    const store=window.localStorage,key=cacheKey(binding,block);
    if(state===undefined||Object.keys(state.decisions).length===0&&state.manualText===undefined){store.removeItem(key);return true;}
    if(store.getItem(key)===null&&Object.keys(store).filter(candidate=>owned(candidate,binding.owner)).length>=MAX_OWNER_REVIEWS)return false;
    store.setItem(key,JSON.stringify(state));return true;
  }catch{return false;}
}
