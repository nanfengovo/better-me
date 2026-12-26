import {isInteractiveUiFenceLang,isInteractiveHtmlFenceLang} from "@better-me/agent-contracts";
import {parseSourceFreeMarkdownReply,validateMarkdownPreview} from "../kernel/markdown-reply-wire.js";
import {replyDraftObserver} from "./task-reply-stream.js";

export type MarkdownPreviewBlock={blockIndex:number;status:"declared"|"awaiting_commit"|"degraded"};
const MAX_WIRE=126_000,MAX_PREVIEW=32_000,MAX_LINES=512;
/** A deliberately non-executing, bounded preview. Never sends a fence opener,
 * source, or partially completed line to the browser. A closed fence only
 * receives an inert status; the final reply is the actual UI commitment. */
class SafeMarkdownLines {
 private pending="";private prose="";private lines=0;private blockIndex=0;private stopped=false;
 private fence?:{marker:string;source:string;index?:number};
 constructor(private readonly emit:(text:string)=>void,private readonly block:(metadata:MarkdownPreviewBlock)=>void){}
 push(delta:string){
  if(this.stopped)return;
  this.pending+=delta;if(this.pending.length>MAX_WIRE){this.stopped=true;return;}
  let end:number;
  while(!this.stopped&&(end=this.pending.indexOf("\n"))>=0){
   const line=this.pending.slice(0,end).replace(/\r$/u,"");this.pending=this.pending.slice(end+1);this.line(line);
  }
 }
 private line(line:string){
  if(++this.lines>MAX_LINES){this.stopped=true;return;}
  const marker=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/u.exec(line);
  const open=this.fence;
  if(open){
   open.source+=line+"\n";
   if(open.source.length>MAX_PREVIEW){if(open.index!==undefined)this.block({blockIndex:open.index,status:"degraded"});this.stopped=true;return;}
   if(marker&&marker[1]![0]===open.marker[0]&&marker[1]!.length>=open.marker.length&&!marker[2]!.trim()){
    this.fence=undefined;if(open.index!==undefined){
     try{validateMarkdownPreview(open.source);this.block({blockIndex:open.index,status:"awaiting_commit"});}
     catch{this.block({blockIndex:open.index,status:"degraded"});this.stopped=true;}
    }
   }
   return;
  }
  if(marker){
   const info=marker[2]!,interactive=marker[1]!.length===3&&(isInteractiveUiFenceLang(info)||isInteractiveHtmlFenceLang(info)||info.trim()==="bm-form");
   if(interactive&&this.blockIndex>=6){this.stopped=true;return;}
   const index=interactive?this.blockIndex++:undefined;
   this.fence={marker:marker[1]!,source:line+"\n",index};
   if(index!==undefined)this.block({blockIndex:index,status:"declared"});
   return;
  }
  // Any ambiguous inline or indented fence marker is withheld too.
  if(line.includes("```")||line.includes("~~~")){this.stopped=true;return;}
  if(!line.trim()&&!this.prose.trim())return;
  const piece=line+"\n",combined=this.prose+piece;
  if(combined.length>MAX_PREVIEW){this.stopped=true;return;}
  // Terminal parsing may legitimately strip a provider's reasoning
  // envelope. Preview cannot send the unstripped bytes in that case.
  try{
   if(parseSourceFreeMarkdownReply(combined).content!==combined.trim()){
    this.stopped=true;return;
   }
  }
  catch{this.stopped=true;return;}
  this.prose=combined;this.emit(piece);
 }
}

/** Disambiguate the legacy JSON envelope before publication; store bounded
 * accepted transport bytes to compare with the provider's final reply. No
 * authority is granted by a model-selected format. The Host alone creates it. */
export class MarkdownReplyPreview {
 private wire="";private mode?:"markdown"|"legacy";private overflow=false;private emitted=false;
 private readonly lines:SafeMarkdownLines;
 private readonly legacyProse:(delta:string)=>void;
 constructor(private readonly callbacks:{prose:(text:string)=>void;block:(value:MarkdownPreviewBlock)=>void;legacy:(delta:string)=>void;legacyProse:boolean}){
  this.lines=new SafeMarkdownLines(text=>{this.emitted=true;callbacks.prose(text);},value=>{this.emitted=true;callbacks.block(value);});
  this.legacyProse=replyDraftObserver(delta=>this.lines.push(delta));
 }
 push(delta:string){
  if(!delta||this.overflow)return;
  if(this.wire.length+delta.length>MAX_WIRE){this.overflow=true;return;}
  this.wire+=delta;
  if(!this.mode){
   const prefix=this.wire.trimStart();if(!prefix)return;
   // Delay a fence opener until its language/complete line is known. A JSON
   // prefix is never treated as raw Markdown, including split code fences.
   if(prefix[0]==="`"||prefix[0]==="~"){
    if(!prefix.includes("\n"))return;
    const first=prefix.slice(0,prefix.indexOf("\n")).trim();
    this.mode=/^```(?:json)?$/iu.test(first)?"legacy":"markdown";
   }else this.mode=/^[{["']/u.test(prefix)?"legacy":"markdown";
   delta=this.wire;
  }
  if(this.mode==="legacy"){this.callbacks.legacy(delta);if(this.callbacks.legacyProse)this.legacyProse(delta);}
  else this.lines.push(delta);
 }
 /** If no provisional output was exposed, absence of streaming does not
  * invalidate a final provider result. On mismatch the caller retracts only
  * the preview; Kernel acceptance still sees the original final bytes. */
 reconcile(finalWire:string):boolean{
  if(!this.emitted&&this.mode!=="legacy")return true;
  if(this.overflow||this.wire!==finalWire)return false;
  if(this.mode==="markdown")try{validateMarkdownPreview(finalWire);}catch{return false;}
  return true;
 }
}
