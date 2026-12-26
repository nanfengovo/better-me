import { parseReplyUiBlock, replyDocumentSemanticIssues } from "./reply-document.js";
import { ProgramUiModelDraftSchema, compileProgramUiBodyDraft, compileProgramUiTreeDraft, type ProgramUiAuthorFormat, type ProgramUiModelDraft, type ProgramUiBlock } from "./program-ui.js";
import { programUiModelCandidateDigest } from "./program-ui-execution.js";

export function nativeBlockPreviews(raw: string): Array<{ code: string; closed: boolean }> {
  const envelope = raw.trimStart().replace(/^```(?:json)?\s*/i, "");
  if (!envelope.startsWith("{") || !envelope.includes('"blocks"')) return [];
  let depth = 0;
  let startArray = -1;
  for (let index = 0; index < envelope.length; index++) {
    const char = envelope[index];
    if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    else if (char === '"') {
      const start = index++;
      for (; index < envelope.length && envelope[index] !== '"'; index++) {
        if (envelope[index] === "\\") index++;
      }
      if (depth !== 1 || envelope.slice(start, index + 1) !== '"blocks"') continue;
      const match = /^\s*:\s*\[/.exec(envelope.slice(index + 1));
      if (match) { startArray = index + 1 + match[0].length; break; }
    }
  }
  if (startArray < 0) return [];
  const previews: Array<{ code: string; closed: boolean }> = [];
  let start = -1, nested = 0, quoted = false;
  for (let i = startArray; i < envelope.length && previews.length < 6; i++) {
    const char = envelope[i];
    if (start < 0) {
      if (char === "]") return previews;
      if (char === "{") { start = i; nested = 1; }
      else if (!/[\s,]/.test(char ?? "")) return previews;
      continue;
    }
    if (quoted) {
      if (char === "\\") i++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") nested++;
    else if (char === "}" || char === "]") {
      nested--;
      if (nested === 0) { previews.push({ code: envelope.slice(start, i + 1).slice(0, 32768), closed: true }); start = -1; }
    }
  }
  if (start >= 0 && previews.length < 6) previews.push({ code: envelope.slice(start, start + 32768), closed: false });
  if (!previews.length && !envelope.slice(startArray).trimStart().startsWith("]")) previews.push({ code: "", closed: false });
  return previews;
}

/** Only explicit reply envelopes are eligible. The surrounding content may still
 * fail verification. Local readiness never confers permission or factual validity. */
export type ProgressiveBlockProjection={ blockIndex:number;status:"declared"|"ready"|"degraded"|"awaiting_commit";code?:string;programCandidateDigest?:string;programRegionCount?:number };
/** Trusted Host-only candidate observer; never part of the public projection. */
/** Private Host callback only; the public projection never receives blocks. */
export type VerifiedProgramCandidateObserver=(block:ProgramUiBlock,signal:AbortSignal)=>void;
export type ClosedProgramCandidateObserver=(index:number,draft:ProgramUiModelDraft,onVerified?:VerifiedProgramCandidateObserver)=>void;
function projectFragment(fragment:{code:string;closed:boolean},blockIndex:number,taskId?:string,onProgram?:ClosedProgramCandidateObserver,authorFormat?:ProgramUiAuthorFormat,compileJsx?:(raw:unknown)=>ProgramUiModelDraft|undefined):ProgressiveBlockProjection {
    if(!fragment.closed) return {blockIndex,status:"declared"};
    // A complete, well-formed author draft is not an invalid sealed block.
    // Do not execute or expose any source during observation. The Host's
    // final eligibility, sandbox and commit gates still have to pass.
    let candidate:unknown;
    try{candidate=JSON.parse(fragment.code);}catch{return {blockIndex,status:"degraded"};}
    if(candidate && typeof candidate==="object" && "kind" in candidate && candidate.kind==="program"){
      const draft=authorFormat==="jsx-v1"?compileJsx?.(candidate):authorFormat==="tree-v1"?compileProgramUiTreeDraft(candidate):authorFormat==="body-v1"?compileProgramUiBodyDraft(candidate):ProgramUiModelDraftSchema.safeParse(candidate).data;
      if(!draft)return {blockIndex,status:"degraded"};
      onProgram?.(blockIndex,draft);
      return {blockIndex,status:"awaiting_commit",...(taskId?{programCandidateDigest:programUiModelCandidateDigest(taskId,draft)}:{})};
    }
    // A negotiated program-only dialect must not preview a block that its final author contract would reject.
    if(authorFormat)return {blockIndex,status:"degraded"};
    const parsed=parseReplyUiBlock(fragment.code,true,"preview");
    if(parsed.status!=="ready" || replyDocumentSemanticIssues([parsed.data]).length) return {blockIndex,status:"degraded"};
    if(parsed.riskTier!=="local_only" || !["calculator","simulation"].includes(parsed.data.kind)) return {blockIndex,status:"awaiting_commit"};
    // Ignore model-provided identities, just as the final Host acceptance does.
    if(parsed.data.kind==="textReview")return {blockIndex,status:"awaiting_commit"};
    const {blockId:_ignored,...data}=parsed.data;
    return {blockIndex,status:"ready",code:JSON.stringify(data)};

}
export function progressiveReplyBlocks(raw: string,taskId?:string): ProgressiveBlockProjection[] {
  const input=raw.trimStart().replace(/^```(?:json)?\s*/iu,"");
  if (!/^\{\s*"kind"\s*:\s*"reply"\s*,/u.test(input)) return [];
  return nativeBlockPreviews(input).map((fragment,index)=>projectFragment(fragment,index,taskId));
}
/** Incremental Host compiler front-end. Each code unit is scanned once after
 * the bounded prefix check. No incomplete expression is parsed or executed,
 * and no raw draft/source is emitted for program candidates. */
export class ProgressiveReplyScanner {
  private raw="";
  private cursor=0;
  private prefixChecked=false;
  private finished=false;
  private findDepth=0;
  private quoteStart=-1;
  private quoted=false;
  private escaped=false;
  private keyStage:0|1|2=0;
  private inBlocks=false;
  private blockStart=-1;
  private blockDepth=0;
  private blockIndex=0;
  private declaredIndex=-1;
  private regionFrames:unknown[]=[];
  constructor(private readonly taskId:string,private readonly onProgram?:ClosedProgramCandidateObserver,private readonly authorFormat?:ProgramUiAuthorFormat,private readonly compileJsx?:(raw:unknown)=>ProgramUiModelDraft|undefined){}
  push(delta:string):ProgressiveBlockProjection[]{
    if(this.finished||!delta)return [];
    if(this.raw.length+delta.length>256_000){this.stop();return [];}
    this.raw+=delta;
    if(!this.prefixChecked){
      const normalized=this.raw.trimStart().replace(/^```(?:json)?\s*/iu,"");
      if(!/^\{\s*"kind"\s*:\s*"reply"\s*,/u.test(normalized)){
        if(this.raw.length>1024)this.stop();
        return [];
      }
      this.raw=normalized;this.prefixChecked=true;
    }
    const updates:ProgressiveBlockProjection[]=[];
    while(!this.finished&&this.cursor<this.raw.length){
      const index=this.cursor++,char=this.raw[index]!;
      if(!this.inBlocks){
        if(this.quoted){
          if(this.escaped){this.escaped=false;continue;}
          if(char==="\\"){this.escaped=true;continue;}
          if(char==='"'){
            this.quoted=false;
            if(this.findDepth===1&&this.raw.slice(this.quoteStart,index+1)==='"blocks"')this.keyStage=1;
          }
          continue;
        }
        if(this.keyStage){
          if(/\s/u.test(char))continue;
          if(this.keyStage===1&&char===":"){this.keyStage=2;continue;}
          if(this.keyStage===2&&char==="["){this.inBlocks=true;this.keyStage=0;continue;}
          this.keyStage=0;
        }
        if(char==='"'){this.quoted=true;this.quoteStart=index;continue;}
        if(char==="{"||char==="[")this.findDepth++;
        if(char==="}"||char==="]"){this.findDepth--;if(this.findDepth<=0)this.stop();}
        continue;
      }
      if(this.blockStart<0){
        if(char==="]"){this.stop();continue;}
        if(char==="{"){this.blockStart=index;this.blockDepth=1;continue;}
        if(!/[\s,]/u.test(char))this.stop();
        continue;
      }
      if(this.quoted){
        if(this.escaped){this.escaped=false;continue;}
        if(char==="\\"){this.escaped=true;continue;}
        if(char==='"')this.quoted=false;
        continue;
      }
      if(char==='"'){this.quoted=true;continue;}
      if(char==="{"||char==="[")this.blockDepth++;
      else if(char==="}"||char==="]"){
        this.blockDepth--;
        if(this.blockDepth===0){
          const size=index+1-this.blockStart;
          if(this.authorFormat==="region-v1"){
            // Only complete JSON frames are compiled, and a malformed append
            // stops authoring rather than skipping a gap. Candidate metadata
            // for regions is published by Host ONLY after actual verification.
            if(size>32768){this.stop();continue;}
            try{this.regionFrames.push(JSON.parse(this.raw.slice(this.blockStart,index+1)));}
            catch{this.stop();continue;}
            const draft=this.compileJsx?.(this.regionFrames);
            if(!draft?.regionManifest||draft.regionManifest.regions.length!==this.regionFrames.length){this.stop();continue;}
            this.onProgram?.(0,draft);
          }else updates.push(size>32768?{blockIndex:this.blockIndex,status:"degraded"}:
            projectFragment({code:this.raw.slice(this.blockStart,index+1),closed:true},this.blockIndex,this.taskId,this.onProgram,this.authorFormat,this.compileJsx));
          this.blockStart=-1;this.blockIndex++;
          if(this.blockIndex>=(this.authorFormat==="region-v1"?4:6))this.stop();
        }
      }
    }
    if(!this.finished&&this.inBlocks&&(this.blockStart>=0||this.blockIndex===0)&&this.declaredIndex!==this.blockIndex&&(this.authorFormat!=="region-v1"||this.blockIndex===0)){
      this.declaredIndex=this.blockIndex;updates.push({blockIndex:this.blockIndex,status:"declared"});
    }
    return updates;
  }
  private stop(){this.finished=true;this.raw="";}
}
export function progressiveLocalBlocks(raw:string) {
  return progressiveReplyBlocks(raw).filter(block=>block.status==="ready"&&block.code);
}
