import { programUiModelCandidateDigest, PROGRAM_UI_LIMITS, ProgramUiModelDraftSchema, ProgramUiTreeCompiledDraftSchema, ProgramUiStateSchema, usesLocalChatBudget, type ConversationTask, type ProgramUiModelDraft, type ClosedProgramCandidateObserver, ProgramCandidateTimingSchema, type ProgramCandidateTiming } from "@better-me/agent-contracts";
import { verifyProgramUiDraft, ProgramUiOutputValidationError } from "../capabilities/program-ui.js";
import { rejectedProgramBlock } from "./program-rejection.js";
import { ReplyDocumentValidationError } from "./reply-document-acceptance.js";
import { isExplicitSourceFreeReply, isSourceFreeReplyCandidate, localSurfaceAffordance } from "./presentation-coverage.js";

/** Optional expressiveness tier; never advertise a business-specific template. */
const PROGRAM_UI_ROUTE_GUIDANCE = "For a source-free local interaction that genuinely needs arbitrary state transitions, recursive computation or custom drawing, choose one program block when it satisfies the requirements with materially simpler shared calculations, state and geometry than declarative composition. Do not force declaration just because it is theoretically possible; retain declarative blocks for simple, sufficient interactions.";
const PROGRAM_UI_VIEW_GUIDANCE = "view={root:'id',nodes:[{id,kind:'stack',direction:'row'|'column',children:['id'],gap?:compact|normal|spacious,align?:start|center|end|stretch,role?:section|toolbar|cluster|choice,label?:string}, {id,kind:'grid',columns,children:['id'],gap?,layout?:balanced|feature (feature requires exactly 2 columns; responsive host may stack)}, {id,kind:'text',text,variant:'heading'|'section'|'body'|'caption'|'formula'|'evidence'|'status',tone?,language?}, {id,kind:'metric',label,value:string,unit?:string (separate only when meaningful),emphasis?:normal|strong,tone?}, {id,kind:'button',label,disabled?,tone?,selected?:boolean}, {id,kind:'progress',label,value:number,max:number,unit?}, {id,kind:'toggle',label,checked:boolean,disabled?}, {id,kind:'slider',label,min,max,step,value,disabled?}, {id,kind:'timeline',label,durationMs:100..60000,positionMs:0..durationMs,disabled?}, {id,kind:'scene',label}]}. Each node appears exactly once under root. Use section headings and logical groupings, a visually dominant primary region and concise control cluster as appropriate. Prefer consistent compact spacing within a group, spacious separation between groups, and restrained semantic tones (neutral/accent/success/warning/danger). Formula is plain notation, never evaluated. Design intent is optional and the trusted renderer owns theme tokens, dimensions and responsive wrapping; layout, font or tone alone cannot prove an interaction. Do not invent arbitrary styling properties. draw=[{sceneId,viewBox:[x,y,width,height],drag?:{shapeId,label,x,y,bounds?:[x,y,width,height],disabled?},commands:[{id,kind:'rect',x,y,width,height,cornerRadius?,fill?,stroke?,strokeWidth?}, {id,kind:'circle',cx,cy,r,fill?,stroke?,strokeWidth?}, {id,kind:'line',x1,y1,x2,y2,stroke?,strokeWidth?}, {id,kind:'polygon',points:[[x,y],...],fill?,stroke?,strokeWidth?}, {id,kind:'path',segments:[['M',x,y],['L',x,y],['Q',x1,y1,x,y],['C',x1,y1,x2,y2,x,y],['Z']],fill?,stroke?,strokeWidth?}, {id,kind:'text',x,y,text,fill?}]}]. Paint is none or a hex color only. Optional strokeWidth is 0.25–8; cornerRadius is zero to half the shorter rectangle side. Path segments are absolute typed arrays (M/L/H/V/C/Q/Z, H/V take one coordinate), first M, at least one drawable segment, max 128; never pass raw SVG d or CSS. ";
const PROGRAM_UI_TREE_VIEW_GUIDANCE = "tree is a nested tree rooted at one node; node forms: [{key?,kind:'stack',direction:'row'|'column',children:[nested nodes],gap?:compact|normal|spacious,align?:start|center|end|stretch,role?:section|toolbar|cluster|choice,label?:string}, {key?,kind:'grid',columns,children:[nested nodes],gap?,layout?:balanced|feature (feature requires exactly 2 columns; responsive host may stack)}, {key?,kind:'text',text,variant:'heading'|'section'|'body'|'caption'|'formula'|'evidence'|'status',tone?,language?}, {key?,kind:'metric',label,value:string,unit?:string (separate only when meaningful),emphasis?:normal|strong,tone?}, {key,kind:'button',label,disabled?,tone?,selected?:boolean}, {key?,kind:'progress',label,value:number,max:number,unit?}, {key,kind:'toggle',label,checked:boolean,disabled?}, {key,kind:'slider',label,min,max,step,value,disabled?}, {key,kind:'timeline',label,durationMs:100..60000,positionMs:0..durationMs,disabled?}, {key,kind:'scene',label,draw:{viewBox,commands,drag?}}]. Only stack/grid contain nested children. Keys are required and unique for button, slider, toggle, timeline and scene; optional for other nodes. Keep layout nesting shallow. The compiler assigns IDs to unkeyed static nodes. event.target equals the exact key. Never use auto: keys or provide id/view.root/nodes. Use section headings and logical groupings, a visually dominant primary region and concise control cluster as appropriate. Prefer consistent compact spacing within a group, spacious separation between groups, and restrained semantic tones (neutral/accent/success/warning/danger). Formula is plain notation, never evaluated. Design intent is optional and the trusted renderer owns theme tokens, dimensions and responsive wrapping; layout, font or tone alone cannot prove an interaction. Do not invent arbitrary styling properties. Inside each scene draw={viewBox:[x,y,width,height],drag?:{shapeId,label,x,y,bounds?:[x,y,width,height],disabled?},commands:[{key?,kind:'rect',x,y,width,height,cornerRadius?,fill?,stroke?,strokeWidth?}, {key?,kind:'circle',cx,cy,r,fill?,stroke?,strokeWidth?}, {key?,kind:'line',x1,y1,x2,y2,stroke?,strokeWidth?}, {key?,kind:'polygon',points:[[x,y],...],fill?,stroke?,strokeWidth?}, {key?,kind:'path',segments:[['M',x,y],['L',x,y],['Q',x1,y1,x,y],['C',x1,y1,x2,y2,x,y],['Z']],fill?,stroke?,strokeWidth?}, {key?,kind:'text',x,y,text,fill?}]}. Shape keys are optional and unique within a scene; drag.shapeId names an explicit key. Paint is none or a hex color only. Optional strokeWidth is 0.25–8; cornerRadius is zero to half the shorter rectangle side. Path segments are absolute typed arrays (M/L/H/V/C/Q/Z, H/V take one coordinate), first M, at least one drawable segment, max 128; never pass raw SVG d or CSS. ";
const PROGRAM_UI_SHARED_GUIDANCE = `env has bounded viewport/theme; optional env.presentation is host-owned version 1.0 {theme,chromeLocale,container:compact|medium|wide,density:compact|comfortable,motion:full|reduced} on explicit user events. Initial verification may omit it; keep layouts responsive under native defaults and preserve user state across appearance changes. chromeLocale is host UI chrome only; author content in the language requested, not an automatic translation. Never initiate events to change appearance; use semantic design intent, not arbitrary CSS/HTML. initialStateJson is a JSON string containing the initial state, never an object; use bounded plain JSON. Metric value is always a string (format numbers first); slider value is a finite number within its range. On input return the exact requested value on the same slider; other controls can derive continuous values independently of its discrete input step. Return only fields declared for the specific node/shape kind. Use event.type init/reset/press/input/toggle/pointer/seek/drag, event.target for the node ID, event.value for slider, event.x/y for pointer. A generic Boolean toggle node {id,kind:"toggle",label,checked:boolean,disabled?} (up to four per program) receives event.type toggle and event.checked. Return exactly that checked state on the same ID; use guest state to actually alter visible content, data or draw commands (for example independently show/hide graphical layers), not only its checkbox or label. For mutually exclusive choices use a stable keyed stack with role choice, label and 2–12 direct buttons with explicit selected booleans (at most one selected), never toggles. Press preserves the group and sets exactly its target selected:true; the selected option itself is unavailable to press. selected is NOT a visual active/style flag: even selected:false is allowed only on direct option buttons of an explicit choice stack with stable key and nonempty label, including mode/example switches and segmented selectors. Ordinary navigation/action/submit/reset buttons MUST omit selected entirely; use tone for visual emphasis. Progress is a read-only semantic node with 0<=value<=max<=1000000 and max>0. Use evidence/status variants for meaningful feedback; author chrome and feedback in the requested locale while preserving target-language content. Text may carry a short language tag (e.g. en-US, zh-Hans) for accessibility. A native checkbox sends one explicit action; never simulate toggles with timers/model calls. For direct manipulation, optionally declare one draw drag descriptor {shapeId,label,x,y,bounds?:[x,y,width,height],disabled?} per program, binding a visible geometric shape by ID and absolute anchor coordinates inside its viewBox. drag events carry event.target=sceneId, event.shapeId, absolute event.x/y and origin pointer/manual. If movement is constrained to less than the viewBox, declare bounds as an absolute positive-size rectangle wholly inside it; the anchor must be inside it. Do not silently clamp to an undeclared region. Keep the shape ID/kind, bounds and viewBox fixed during each drag, return the requested x/y exactly in the same drag descriptor, and visibly move the bound geometry, not only its label, anchor or unrelated shapes. Native local controls support pointer and explicit keyboard motion; Host fallback accepts only explicit manual motion. Never drive pointer events with a clock. For a time-based interaction use one timeline node; seek events carry integer event.positionMs and origin manual/playback. Compute the scene and metrics at the requested absolute time deterministically, return exactly that positionMs on the same timeline node; native controls provide scrubbing and, when local execution is available, bounded playback; never simulate a clock with model calls or timers or promise playback in host-only mode. ${PROGRAM_UI_VIEW_GUIDANCE}No DOM, network, files, timers, Promise, Date, Math.random, host/API/tool calls or external resources. Deterministic state and geometry, every click must work; do not embed code in content. Keep source under 12KiB, state under 4KiB and rendered output under 14KiB. Only the Host can seal a program, verify init and sample controls; do not output artifact, receipt, snapshot, permissions or claim verification. If an interaction cannot be represented, explain the limitation honestly.`;
const PROGRAM_UI_PREAMBLE="This is a pure, sandboxed program, NOT an HTML page or a domain tool. ";
export const PROGRAM_UI_RUNTIME_GUIDANCE = PROGRAM_UI_PREAMBLE+"The block format is {kind:'program', title, runtime:'quickjs-ui-v1', source, initialStateJson}. source is one synchronous JS function expression (input)=>({state,view,draw}); input contains state,event,env,resources:[]; "+PROGRAM_UI_SHARED_GUIDANCE;
export const PROGRAM_UI_BODY_GUIDANCE = PROGRAM_UI_PREAMBLE+"The block format is {kind:'program', title, runtime:'quickjs-ui-v1', body, initialStateJson}. body is only the synchronous JavaScript function body: statements, not an outer function expression, code fence or assignment. The Host supplies state,event,env,resources as parameters. Compute once and end with return {state,view,draw}; never return a function. User event handling belongs inside these statements. "+PROGRAM_UI_SHARED_GUIDANCE;
export const PROGRAM_UI_TREE_GUIDANCE = PROGRAM_UI_PREAMBLE+"The block format is {kind:'program', title, runtime:'quickjs-ui-v1', body, initialStateJson}. body is only synchronous JavaScript statements; the Host supplies state,event,env,resources. Calculate shared derived values once in local const variables; update state only in response to events, then use those values for all metrics, controls and drawing geometry. Return exactly {state,tree}; tree is one nested root node, not a function. "+PROGRAM_UI_SHARED_GUIDANCE.replace(PROGRAM_UI_VIEW_GUIDANCE,PROGRAM_UI_TREE_VIEW_GUIDANCE);
export const PROGRAM_UI_JSX_GUIDANCE = PROGRAM_UI_TREE_GUIDANCE+" In this negotiated author profile, express tree nodes with lowercase catalog JSX tags and literal or expression props, e.g. <stack direction=\"column\"><metric label=\"Total\" value={String(total)}/><slider key=\"qty\" label=\"Quantity\" min={0} max={10} step={1} value={qty}/></stack>. Return {state,tree:<stack ...>...</stack>}. Use only catalog JSX tags above; never return React-style type/props/children objects. No imports, React, fragments, HTML, CSS, handlers or external calls. Only stack/grid accept JSX children; formatting whitespace is ignored; text uses the text prop, scene uses draw prop. Prefer semantic gap compact/normal/spacious, emphasis normal/strong and tone neutral/accent/success/warning/danger. JSX maps bounded integer gap 0–32, boolean metric emphasis and muted tone to canonical design tokens. Computation and event state are ordinary bounded reducer statements. Conditional JSX children may be null; stable explicit keys bind every interaction.";
export const PROGRAM_UI_AUTHOR_GUIDANCE = PROGRAM_UI_ROUTE_GUIDANCE+" "+PROGRAM_UI_RUNTIME_GUIDANCE+" Prefer declarative blocks when sufficient.";

export function canAuthorProgramUi(task:ConversationTask):boolean {
  if(task.kind!=="free_chat" || usesLocalChatBudget(task.runtimeBinding) ||
    !(task.runtimeBinding.location==="cloud"?isSourceFreeReplyCandidate(task):isExplicitSourceFreeReply(task))) return false;
  const request=task.conversation.messages.at(-1)?.content??"";
  // This capability is optional. A genuine source-free interaction can use
  // arbitrary bounded state, but an explanation ABOUT interactivity or an
  // explicit text-only request must not promote the answer to executable UI.
  if(/(?:只用|仅用|只要)\s*(?:纯)?(?:文字|文本)|(?:不要|无需|不需要|不必)\s*(?:在(?:当前|本次|本轮|这次|这个|该|此)?回答(?:中|里|内|上)\s*)?(?:生成|做|使用)?\s*(?:交互|互动|页面|界面|程序)|\b(?:text only|no (?:ui|interaction)|how (?:do|would|can) (?:you|one) (?:build|design|create))\b|(?:如何|怎么)[^。！？]{0,18}(?:制作|设计|构建)(?:交互|界面|页面)/iu.test(request))return false;
  // Interaction is a capability hint, not a topic or routing decision. A
  // named UI type or exact location in the request is not mandatory.
  return localSurfaceAffordance.test(request) || /(?:练习|训练|测验|自测|(?:帮我|让我|陪我|我想|我要|一起)\s*练|\b(?:practi[cs]e|quiz|exercise|drill)\b)/iu.test(request);
}

/** Fixed model-wire feedback. Classify only declared fields; no issue message,
 * rejected value, unknown key, or raw source is copied into model feedback. */
function safeValueKind(value:unknown):string{
  return value===null?"null":Array.isArray(value)?"array":typeof value;
}

function requiredDraftStringRule(raw:Record<string,unknown>,field:"source"|"initialStateJson"):string{
  const value=raw[field];
  const maxBytes=field==="source"?PROGRAM_UI_LIMITS.sourceBytes:PROGRAM_UI_LIMITS.stateBytes;
  const rule=field==="source"?"provide one nonempty synchronous JavaScript function expression":"provide a JSON string, not an object";
  let failure:string;
  if(!Object.hasOwn(raw,field)||value===undefined)failure=field+".missing";
  else if(typeof value!=="string")failure=field+".wrong_type observed="+safeValueKind(value);
  else if(value.trim().length===0)failure=field+".empty";
  else {
    // Buffer.byteLength does not allocate an encoded copy of an oversized draft.
    const bytes=Buffer.byteLength(value,"utf8");
    failure=bytes>maxBytes?field+".utf8_too_large bytes="+bytes+" limit="+maxBytes:field+".invalid";
  }
  return field+": "+rule+"; "+failure+"; max "+maxBytes+" UTF-8 bytes"+(field==="source"?"; rewrite compact source, preserve required interaction":"; keep only minimal state");
}

function programModelDraftFeedback(raw:Record<string,unknown>,issues:readonly {path:readonly PropertyKey[];code:string}[]):string{
  // Keep core source/state diagnostics first even for a multiply-invalid envelope.
  const ordered=[...issues].sort((a,b)=>Number(b.path[0]==="source"||b.path[0]==="initialStateJson")-Number(a.path[0]==="source"||a.path[0]==="initialStateJson"));
  const rules=ordered.slice(0,6).map(issue=>{
    if(issue.code==="unrecognized_keys")return "draft: remove all undeclared keys; only kind, title, subtitle, runtime, source and initialStateJson are allowed (no artifact or receipt)";
    switch(issue.path[0]){
      case "runtime":return "runtime: use exactly quickjs-ui-v1";
      case "source":return requiredDraftStringRule(raw,"source");
      case "initialStateJson":return requiredDraftStringRule(raw,"initialStateJson");
      case "title":return "title: omit or provide a nonempty string of at most 120 characters";
      case "subtitle":return "subtitle: omit or provide a string of at most 240 characters";
      case "kind":return "kind: use exactly program";
      default:return "draft: match the declared model program wire schema";
    }
  });
  return "program_ui_invalid_draft: "+[...new Set(rules)].join("; ");
}

/** Called only on JSON.parse output already subject to the wire byte limit.
 * This finite walk identifies the most actionable known state violation
 * without reproducing property names, values or the parser error. The
 * authoritative acceptance check remains ProgramUiStateSchema. */
function stateFailureClass(state:unknown):string{
  const pending=[{value:state,depth:0}];
  while(pending.length){
    const {value,depth}=pending.pop()!;
    if(depth>PROGRAM_UI_LIMITS.depth)return "depth_limit";
    if(typeof value==="number"&&!Number.isFinite(value))return "nonfinite_number";
    if(!value||typeof value!=="object")continue;
    for(const [key,child] of Object.entries(value)){
      if(key==="__proto__"||key==="constructor"||key==="prototype")return "unsafe_key";
      if(key.length>128)return "key_length_limit";
      pending.push({value:child,depth:depth+1});
    }
  }
  return "bounded_data_limit";
}

type VerifiedProgram=Awaited<ReturnType<typeof verifyProgramUiDraft>>;
type CandidateResult={ok:true;value:VerifiedProgram}|{ok:false;error:unknown};
const prepareDraft=(task:ConversationTask,draft:ProgramUiModelDraft)=>{
  const {initialStateJson,...model}=draft;
  return {...model,initialState:JSON.parse(initialStateJson) as unknown,resources:[],capabilities:[],
    modelDraftDigest:programUiModelCandidateDigest(task.id,draft)};
};
const identity=(task:ConversationTask,index:number)=>({artifactId:`program:${task.id}:${task.turn}:${index}`,revision:task.turn});

/** In-memory speculative verification, owned by exactly one kernel model
 * attempt. No source, snapshot, receipt or permission is published early.
 * The final admitted wire remains authoritative; mismatches never adopt
 * a previous candidate. One speculative job, no automatic retry. */
export class ProgramReplyCandidateAttempt {
  private readonly controller=new AbortController();
  private pending?:{index:number;digest:string;result:Promise<CandidateResult>};
  private closed=false;
  private readonly origin:number;
  private probeStartedMs?:number;
  private probeFinishedMs?:number;
  private reasonerReturnedMs?:number;
  private finalTakeWaitMs?:number;
  private disposition:ProgramCandidateTiming["disposition"]="discarded";
  private readonly abort=()=>this.close();
  constructor(private readonly authority:ConversationTask,private readonly signal:AbortSignal,
    private readonly verify:typeof verifyProgramUiDraft=verifyProgramUiDraft,
    private readonly now=()=>performance.now(),private readonly treeProjection=false){
    this.origin=this.now();
    signal.addEventListener("abort",this.abort,{once:true});
    if(signal.aborted||!canAuthorProgramUi(authority))this.close();
  }
  private elapsed(){return this.now()-this.origin;}
  markReasonerReturned(){this.reasonerReturnedMs??=this.elapsed();}
  /** No speculative timings until the actual job has settled. A failed or
   * abandoned candidate is not a ready result or a latency saving. */
  timing():ProgramCandidateTiming|undefined{
    const round=(n:number|undefined)=>n===undefined?undefined:Math.round(n*1000)/1000;
    const parsed=ProgramCandidateTimingSchema.safeParse({
      basis:"monotonic_reasoner_interval_v1",disposition:this.disposition,
      probeStartedMs:round(this.probeStartedMs),probeFinishedMs:round(this.probeFinishedMs),
      reasonerReturnedMs:round(this.reasonerReturnedMs),
      ...(this.finalTakeWaitMs!==undefined?{finalTakeWaitMs:round(this.finalTakeWaitMs)}:{})
    });
    return parsed.success?parsed.data:undefined;
  }
  readonly observe:ClosedProgramCandidateObserver=(index,raw,onVerified)=>{
    if(this.closed||this.signal.aborted||index<0||index>=6||!Number.isInteger(index))return;
    const parsed=(this.treeProjection?ProgramUiTreeCompiledDraftSchema:ProgramUiModelDraftSchema).safeParse(raw);
    if(!parsed.success||parsed.data.source.trim().length===0||parsed.data.initialStateJson.trim().length===0)return;
    const digest=programUiModelCandidateDigest(this.authority.id,parsed.data);
    if(this.pending){
      if(this.pending.index!==index||this.pending.digest!==digest)this.close();
      return;
    }
    let prepared:ReturnType<typeof prepareDraft>;
    try{prepared=prepareDraft(this.authority,parsed.data);}catch{return;}
    const result:Promise<CandidateResult>=Promise.resolve().then(async()=>{
      this.controller.signal.throwIfAborted();
      this.probeStartedMs=this.elapsed();
      try{return await this.verify(prepared,identity(this.authority,index),this.controller.signal);}
      finally{this.probeFinishedMs=this.elapsed();}
    }).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
    this.pending={index,digest,result};
    if(onVerified)void result.then(outcome=>{
      if(outcome.ok&&!this.closed&&!this.signal.aborted&&this.pending?.result===result)
        onVerified(outcome.value,this.controller.signal);
    }).catch(()=>{/* Optional preview cannot affect final validation. */});
  };
  async take(task:ConversationTask,index:number,draft:ProgramUiModelDraft):Promise<VerifiedProgram|undefined>{
    if(this.closed||this.signal.aborted||task!==this.authority||!canAuthorProgramUi(task)||!this.pending||
      this.pending.index!==index||this.pending.digest!==programUiModelCandidateDigest(task.id,draft)){
      await this.dispose();this.signal.throwIfAborted();return undefined;
    }
    const waitStarted=this.elapsed();
    const result=await this.pending.result;
    this.signal.throwIfAborted();
    if(this.closed)return undefined;
    this.finalTakeWaitMs=this.elapsed()-waitStarted;
    this.disposition=result.ok?"reused":"rejected";
    this.close();
    if(!result.ok)throw result.error;
    return result.value;
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    this.signal.removeEventListener("abort",this.abort);
    this.controller.abort();
  }
  async dispose(){this.close();await this.pending?.result;this.pending=undefined;}
}

/** The only path accepting program source from a model. It cannot self-certify.
 * At most one program per reply bounds verification independently of token budget. */
export async function sealProgramReplyBlocks(wire:unknown,task:ConversationTask,signal:AbortSignal,candidate?:ProgramReplyCandidateAttempt,treeProjection=false):Promise<unknown> {
  if(!wire||typeof wire!=="object"||!("blocks" in wire)||!Array.isArray(wire.blocks))return wire;
  const programs=wire.blocks.filter(b=>b&&typeof b==="object"&&b.kind==="program");
  if(!programs.length)return wire;
  if(!("kind" in wire)||wire.kind!=="reply"||!canAuthorProgramUi(task)||programs.length!==1)throw new ReplyDocumentValidationError("program_ui_not_available","Program UI is limited to one source-free local interaction in a supported runtime. Use suitable declarative reply blocks or explain unsupported functionality.");
  const blocks:unknown[]=[];
  for(const [index,raw] of wire.blocks.entries()){
    if(!raw||typeof raw!=="object"||raw.kind!=="program"){blocks.push(raw);continue;}
    const draft=(treeProjection?ProgramUiTreeCompiledDraftSchema:ProgramUiModelDraftSchema).safeParse(raw);
    if(!draft.success){blocks.push(rejectedProgramBlock(programModelDraftFeedback(raw as Record<string,unknown>,draft.error.issues)));continue;}
    if(draft.data.source.trim().length===0||draft.data.initialStateJson.trim().length===0){
      const field=draft.data.source.trim().length===0?"source":"initialStateJson";
      blocks.push(rejectedProgramBlock("program_ui_invalid_draft: "+requiredDraftStringRule(draft.data,field)));continue;
    }
    const {initialStateJson,...model}=draft.data;
    let initialState:unknown;
    try{initialState=JSON.parse(initialStateJson);}catch{blocks.push(rejectedProgramBlock("program_ui_initial_state_json: initialStateJson must contain valid JSON data; initialStateJson.invalid_json; encode the initial state as JSON once, not a JavaScript expression."));continue;}
    if(!ProgramUiStateSchema.safeParse(initialState).success){blocks.push(rejectedProgramBlock("program_ui_invalid_draft: initialStateJson: use bounded plain JSON with safe keys, finite numbers and depth at most "+PROGRAM_UI_LIMITS.depth+"; initialStateJson."+stateFailureClass(initialState)+"; max "+PROGRAM_UI_LIMITS.stateBytes+" UTF-8 bytes; keep only minimal state."));continue;}
    try{
      const verified=await candidate?.take(task,index,draft.data)??await verifyProgramUiDraft({...model,initialState,resources:[],capabilities:[],modelDraftDigest:programUiModelCandidateDigest(task.id,draft.data)},identity(task,index),signal);
      blocks.push(verified);
    }catch(error){
      signal.throwIfAborted();
      // Preserve original block position for independently verified sibling
      // blocks. Do not publish raw executable source or a fake receipt.
      const reason=error instanceof Error?error.message:"";
      const feedback=error instanceof ProgramUiOutputValidationError?reason+": "+error.safeFeedback
        :reason==="sandbox_execution_failed"?"sandbox_execution_failed: provide one synchronous function expression; no ambient capabilities, getters, undefined, nonfinite values or unsupported return data."
        :reason==="sandbox_deadline"||reason==="sandbox_memory_limit"?reason+": reduce computation size and ensure bounded loops."
        :reason==="program_ui_output_limit"||reason==="program_ui_block_limit"?reason+": reduce state, source and draw commands to declared size limits."
        :reason==="program_ui_invalid_draft"?reason+": initialState must be bounded JSON; follow the program draft schema."
        :"program_ui_verification_failed: return a valid smaller program or a suitable declarative block.";
      blocks.push(rejectedProgramBlock(feedback));
    }
  }
  return {...wire,blocks};
}
