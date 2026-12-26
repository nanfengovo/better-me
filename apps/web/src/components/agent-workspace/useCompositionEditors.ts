import { useLayoutEffect, useRef, useState } from "react";
import { compositionEditorLimit, type CompositionBlock, type CompositionNode } from "@better-me/agent-contracts";
import { compositionEditorCurrent, readCompositionEditorDraft, saveCompositionEditorDraft, type CompositionEditorBinding } from "../../lib/composition-editor-drafts";

type Editor=Extract<CompositionNode,{kind:"editor"}>;
export function useCompositionEditors(data:CompositionBlock,binding:CompositionEditorBinding|undefined){
  const editors=data.nodes.filter((node):node is Editor=>node.kind==="editor");
  const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries(editors.map(node=>[node.id,binding?readCompositionEditorDraft(binding,node.id,compositionEditorLimit(node))??node.initial??"":node.initial??""])));
  const [notSaved,setNotSaved]=useState<Record<string,"write"|"reset"|undefined>>({});
  const refs=useRef(new Map<string,HTMLTextAreaElement>());
  const caret=useRef<{id:string;position:number}|null>(null);
  const valid=Boolean(binding&&compositionEditorCurrent(binding));
  const value=(id:string)=>values[id]??editors.find(editor=>editor.id===id)?.initial??"";
  function setValue(id:string,next:string,position?:number,clear=false){
    const editor=editors.find(node=>node.id===id);
    if(!binding||!valid||!compositionEditorCurrent(binding)||!editor||next.length>compositionEditorLimit(editor))return false;
    if(position!==undefined)caret.current={id,position};
    setValues(previous=>({...previous,[id]:next}));
    const stored=saveCompositionEditorDraft(binding,id,clear?undefined:next,compositionEditorLimit(editor));
    setNotSaved(previous=>{const failure=stored?undefined:clear?"reset":"write";return previous[id]===failure?previous:{...previous,[id]:failure};});
    return true;
  }
  /** One visual state update after validating every requested local editor.
   * Cache writes are best effort and reported per target; never pretend that
   * partially failed storage erasure is an atomic durable transaction. */
  function resetMany(updates:Record<string,string>){
    const entries=Object.entries(updates);
    if(!binding||!valid||!compositionEditorCurrent(binding)||entries.length<1||entries.length>4)return false;
    const resolved=entries.map(([id,next])=>({id,next,editor:editors.find(node=>node.id===id)}));
    if(resolved.some(item=>!item.editor||item.next.length>compositionEditorLimit(item.editor)))return false;
    if(entries.length===1)caret.current={id:entries[0]![0],position:0};
    setValues(previous=>({...previous,...updates}));
    const results=Object.fromEntries(resolved.map(({id,next,editor})=>[
      id,saveCompositionEditorDraft(binding,id,next===(editor!.initial??"")?undefined:next,compositionEditorLimit(editor!))?undefined:"reset" as const
    ]));
    setNotSaved(previous=>({...previous,...results}));
    return true;
  }
  useLayoutEffect(()=>{
    const pending=caret.current;if(!pending)return;caret.current=null;
    const editor=refs.current.get(pending.id);if(!editor||!binding||!compositionEditorCurrent(binding))return;
    editor.focus();editor.setSelectionRange(pending.position,pending.position);
  },[values,binding]);
  function selection(id:string):[number,number]{
    const textarea=refs.current.get(id),end=value(id).length;
    return [textarea?.selectionStart??end,textarea?.selectionEnd??end];
  }
  return {valid,value,setValue,resetMany,selection,refs,notSaved};
}
