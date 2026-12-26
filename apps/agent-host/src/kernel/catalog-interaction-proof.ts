import {linkedPlotType} from "./linked-visual-request.js";
import {requiresChoiceDelivery} from "./response-request.js";
import {distinctChoiceFeedback} from "./choice-feedback.js";
import {choiceProbeValues,requiresChoiceEvidence,isVerifiedChoiceSurface} from "./response-controls.js";
import {hasUnverifiedPlainReplyAuthorityClaim} from "./model-protocol.js";
import {catalogChart,emptyLinkedOutputs,recordLinkedInput,type LinkedOutputProof} from "./linked-output-proof.js";
import {failedMarkdownFenceDelivery} from "./markdown-reply-wire.js";
import {setImmediate as yieldToHost} from "node:timers/promises";
import {Worker} from "node:worker_threads";
import {createRequire} from "node:module";
import {dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {scanInteractiveUiMarkdown,type InteractiveUiEvalRequest,type InteractiveUiBlockSource,type InteractiveUiElementNode,type InteractiveUiEvalResponse,type InteractiveUiPropValue} from "@better-me/agent-contracts";

/** Ephemeral Host-only capability evidence, never a model-supplied receipt or
 * proof of semantic correctness. No source, state, text or sample is exposed. */
export type CatalogIssue={index:number;kind:"undeclared_reference"|"invalid_tree"|"missing_return"|"callback_failed"|"guest_failed"};
export type CatalogInteractionProof=LinkedOutputProof & {
 verifiedChoices?:boolean;
 linkedChartTypes:string[];
 tableLinked:boolean;
 timelineLinked:boolean;
 valid:boolean;answeredChoices?:number;submittedFeedback?:boolean;initialValidIndices?:readonly number[];issues?:readonly CatalogIssue[];sharedStateUsed?:boolean;sampled:number;editors:number;edited:number;selection:boolean;numeric:boolean;localAction:boolean;visibleChange:boolean;linkedInput:boolean;numericLinked:boolean;selectionLinked:boolean;editorFeedback:boolean;geometry:boolean;reset:boolean;insert:boolean;feedback:boolean;stageDraft:boolean;resetEditors:number;insertEditors:number;stageEditors:number;groupReset:boolean;chartTypes:readonly string[];table:boolean;timeline:boolean;scene:boolean};
const MAX_PROBES=10,MAX_WALL_MS=2000,MAX_STARTUP_MS=6500;
// Six selections, a submission and a second selection/submission for each.
// The time limit and per-evaluation quotas still apply to all callbacks.
const MAX_CHOICE_PROBES=6+1+6*2;
// Same trusted-worker/empty-environment boundary as capabilities/sandbox.ts.
// The only Node code is this fixed bootstrap. Model code goes to the existing
// QuickJS guest API as data. An engine abort cannot poison the main Host.
const BOOTSTRAP=`
const {parentPort,workerData:d}=require('node:worker_threads');
(async()=>{
 const {getQuickJS}=await import(d.engine);
 const {evaluateInteractiveUiInQuickJs}=await import(d.guest);
 const engine=await getQuickJS();
 parentPort.postMessage({ready:true});
 parentPort.on('message',({id,request})=>{
  try {parentPort.postMessage({id,result:evaluateInteractiveUiInQuickJs(engine,request)});}
  catch {parentPort.postMessage({id});}
 });
})().catch(()=>parentPort.postMessage({failed:true}));
`;
type PendingGuest={id:number;resolve:(result:InteractiveUiEvalResponse|undefined)=>void};
class IsolatedCatalogGuest {
 private pending?:PendingGuest;private id=0;private closed=false;private timer:ReturnType<typeof setTimeout>;private stopping?:Promise<number>;
 private releaseReady!:(ready:boolean)=>void;
 private readonly ready=new Promise<boolean>(resolve=>{this.releaseReady=resolve;});
 private readonly worker:Worker;
 constructor(private readonly signal:AbortSignal){
  const require=createRequire(import.meta.url);
  const guest=pathToFileURL(join(dirname(require.resolve("@better-me/agent-contracts")),"interactive-ui-guest.js")).href;
  this.worker=new Worker(BOOTSTRAP,{eval:true,env:{},execArgv:[],stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:16,stackSizeMb:2},workerData:{guest,engine:import.meta.resolve("quickjs-emscripten")}});
  this.worker.stdout?.resume();this.worker.stderr?.resume();
  this.worker.on("message",(message:{ready?:boolean;id?:number;result?:InteractiveUiEvalResponse;failed?:boolean})=>{
   if(this.closed)return;
   if(message.ready===true){
    // The worker only receives authored data after the trusted imports and
    // engine startup. A slow cold start never extends the execution watchdog.
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>void this.close(),MAX_WALL_MS+1500);this.timer.unref();
    this.releaseReady(true);return;
   }
   if(message.failed){void this.close();return;}
   if(this.pending&&message.id===this.pending.id){const pending=this.pending;this.pending=undefined;pending.resolve(message.result);}
  });
  this.worker.once("error",()=>{void this.close();});this.worker.once("exit",()=>{void this.close();});
  this.timer=setTimeout(()=>void this.close(),MAX_STARTUP_MS);this.timer.unref();
  this.signal.addEventListener("abort",this.cancel,{once:true});if(this.signal.aborted)this.cancel();
 }
 private cancel=()=>{void this.close();};
 async evaluate(request:InteractiveUiEvalRequest):Promise<InteractiveUiEvalResponse|undefined>{
  this.signal.throwIfAborted();
  if(!await this.ready||this.closed||this.pending)return;
  return new Promise(resolve=>{
   const id=++this.id;this.pending={id,resolve};
   try{this.worker.postMessage({id,request});}catch{void this.close();}
  });
 }
 async close(){
  this.releaseReady(false);
  if(!this.closed){this.closed=true;clearTimeout(this.timer);this.signal.removeEventListener("abort",this.cancel);const pending=this.pending;this.pending=undefined;pending?.resolve(undefined);this.stopping=this.worker.terminate().catch(()=>-1);}
  await this.stopping;
 }
}

const controls=new Set(["Button","Radio","Tabs","Checkbox","Switch","Slider","Input","Textarea","Select","Timeline"]);
const usefulFields=new Set(["text","title","label","value","description","message","data","series","labels","rows","columns","items","progress","current","max","type","highlightText"]);
const geometryFields=new Set(["x","y","x1","x2","y1","y2","cx","cy","r","rx","ry","width","height","d","points","transform","viewBox"]);
const svg=new Set(["circle","ellipse","rect","path","line","polyline","polygon","g"]);
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
const str=(v:unknown)=>typeof v==="string"?v:typeof v==="number"?String(v):"";
function callback(v:unknown){return v&&typeof v==="object"&&"__bmCb" in v&&typeof v.__bmCb==="string"?v.__bmCb:undefined;}
type Located={blockIndex:number;path:string;node:InteractiveUiElementNode};
function nodes(result:InteractiveUiEvalResponse):Located[]{
 const values:Located[]=[];for(const block of result.blocks)if(block.ok&&block.tree){
  function walk(node:InteractiveUiElementNode,path:string){if(node.props.opacity===0)return;values.push({blockIndex:block.blockIndex,path,node});if(node.tag==="Accordion"&&node.props.defaultOpen!==true)return;node.children.forEach((child,index)=>{if(typeof child!=="string")walk(child,`${path}.${index}`);});}walk(block.tree,"0");
 }return values;
}
function find(result:InteractiveUiEvalResponse,at:Located){return nodes(result).find(n=>n.blockIndex===at.blockIndex&&n.path===at.path&&n.node.tag===at.node.tag);}
function projection(result:InteractiveUiEvalResponse,geometryOnly=false){
 const out:unknown[]=[];
 function walk(node:InteractiveUiElementNode,insideScene=false){
  if(controls.has(node.tag)||node.tag==="Accordion"&&node.props.defaultOpen!==true)return; // thumb/label/selection/style alone is not a derived result
  const scene=insideScene||node.tag==="Scene";
  if(node.props.opacity===0||scene&&svg.has(node.tag)&&node.props.fill==="none"&&node.props.stroke==="none")return;
  if(!geometryOnly||scene&&svg.has(node.tag)){
   const props=Object.fromEntries(Object.entries(node.props).filter(([key])=>geometryOnly?geometryFields.has(key):usefulFields.has(key)||(scene&&geometryFields.has(key))));
   if(Object.keys(props).length)out.push({tag:node.tag,props});
  }
  for(const child of node.children){if(typeof child==="string"){if(!geometryOnly&&child.trim())out.push(child);}else walk(child,scene);}
 }
 for(const block of result.blocks)if(block.ok&&block.tree)walk(block.tree);
 return out.length?JSON.stringify(out):"";
}
// An input echo, a changed heading or a newly enabled button is not a
// calculation. Compare visible result values at the same output location.
function computedNumber(before:InteractiveUiEvalResponse,after:InteractiveUiEvalResponse,old:number,value:number){
 const numbers=(node:InteractiveUiElementNode)=>{
  const text=node.tag==="Metric"?str(node.props.value):[str(node.props.text),...node.children.filter(c=>typeof c==="string")].join(" ");
  return text.match(/[+-]?\d+(?:\.\d+)?/gu)?.map(Number)??[];
 };
 return nodes(before).some(at=>{
  if(!["Metric","Text"].includes(at.node.tag))return false;
  const next=find(after,at);
  if(!next)return false;
  const prior=numbers(at.node);
  return numbers(next.node).some((n,i)=>Number.isFinite(n)&&n!==prior[i]&&(n!==value||prior[i]!==old));
 });
}
function changedVisuals(before:InteractiveUiEvalResponse,after:InteractiveUiEvalResponse,plotType?:string) {
 const charts:string[]=[];
 let comparison=false,table=false;
 for(const at of nodes(before)){
  if(at.node.tag!=="Chart"&&at.node.tag!=="Table")continue;
  const current=find(after,at)?.node;
  if(!current)continue;
  if(at.node.tag==="Table"){
   const rows=current.props.rows;
   table ||=Array.isArray(rows)&&rows.length>0&&JSON.stringify(rows)!==JSON.stringify(at.node.props.rows);
   continue;
  }
  const first=catalogChart(at.node),last=catalogChart(current);
  if(!first||!last||first.type!==last.type||JSON.stringify(first.values)===JSON.stringify(last.values))continue;
  charts.push(last.type);
  if(!plotType||last.type===plotType)comparison ||=new Set(first.values).size>1||new Set(last.values).size>1;
 }
 return {charts,comparison,table};
}
function isEditor(node:InteractiveUiElementNode){return node.tag==="Textarea"||node.tag==="Input"&&node.props.type!=="number";}
function isChoice(node:InteractiveUiElementNode){return ["Radio","Tabs","Select","Checkbox","Switch"].includes(node.tag)||node.tag==="Chart";}
function options(raw:InteractiveUiPropValue|undefined):Array<number|string|boolean>{
 if(!Array.isArray(raw))return [];
 return raw.flatMap((item,index)=>{
  const v=typeof item==="string"||typeof item==="number"?item:item&&typeof item==="object"&&!Array.isArray(item)&&"value" in item?item.value:index;
  return typeof v==="string"||finite(v)||typeof v==="boolean"?[v]:[];
 });
}
function payload(node:InteractiveUiElementNode):unknown{
 const p=node.props;
 if(isEditor(node))return p.value==="BetterMe sample 7f3c"?"BetterMe sample 9f2b":"BetterMe sample 7f3c";
 if(node.tag==="Checkbox"||node.tag==="Switch")return !p.checked;
 if(node.tag==="Chart"&&Array.isArray(p.labels))return p.labels.findIndex((_,i)=>i!==p.activeIndex)>=0?p.labels.findIndex((_,i)=>i!==p.activeIndex):undefined;
 if(["Radio","Tabs","Select"].includes(node.tag))return options(p.options).find(v=>String(v)!==String(p.value));
 if(node.tag==="Timeline"){const limit=p.durationMs;const old=p.positionMs;if(!finite(limit)||limit<100||!finite(old))return;return old<limit?Math.min(limit,old+Math.max(1,Math.floor(limit/2))):0;}
 if(node.tag==="Slider"){
  const min=finite(p.min)?p.min:0,max=finite(p.max)?p.max:100,step=finite(p.step)&&p.step>0?p.step:1,old=finite(p.value)?p.value:min;
  if(max<=min)return undefined;const alt=old+step<=max?old+step:old-step>=min?old-step:undefined;return alt;
 }
 if(node.tag==="Input"&&p.type==="number"){const old=Number(p.value);return Number.isFinite(old)?old+1:1;}
 return undefined;
}
function matchesPayload(node:InteractiveUiElementNode,value:unknown):boolean{
 if(node.tag==="Checkbox"||node.tag==="Switch")return node.props.checked===value;
 if(node.tag==="Timeline")return node.props.positionMs===value;
 if(node.tag==="Chart")return node.props.activeIndex===value;
 if(node.tag==="Slider"||node.tag==="Input"&&node.props.type==="number")return Number(node.props.value)===value;
 return String(node.props.value??"")===String(value);
}
function classifyCatalogError(error:unknown):CatalogIssue["kind"]{
 if(typeof error!=="string")return "guest_failed";
 if(/^["'][^"'\r\n]{1,120}["'] is not defined$/u.test(error))return "undeclared_reference";
 if(error==="invalid_view_ir_tree"||error==="invalid_return_node")return "invalid_tree";
 if(error==="empty_return")return "missing_return";
 if(error.startsWith("callback_failed:"))return "callback_failed";
 return "guest_failed";
}
function stages(result:InteractiveUiEvalResponse,draft?:string){return nodes(result).some(({node})=>node.tag==="Button"&&!node.props.disabled&&typeof node.props.stageDraft==="string"&&node.props.stageDraft.trim().length>0&&node.props.stageDraft.length<=4000&&(!draft||node.props.stageDraft.includes(draft)&&node.props.stageDraft.replace(draft,"").trim().length>0));}
const empty=():CatalogInteractionProof=>({...emptyLinkedOutputs(),linkedChartTypes:[],tableLinked:false,timelineLinked:false,valid:false,sampled:0,editors:0,edited:0,selection:false,numeric:false,localAction:false,visibleChange:false,linkedInput:false,numericLinked:false,selectionLinked:false,editorFeedback:false,geometry:false,reset:false,insert:false,feedback:false,stageDraft:false,resetEditors:0,insertEditors:0,stageEditors:0,groupReset:false,chartTypes:[],table:false,timeline:false,scene:false});
/** Use exactly the production guest interpreter/validated ViewIR, not a
 * regex over JSX, simulation in JS Host, or semantic score. Each invocation
 * gets a fresh sandbox; callbacks are sampled from trusted IR only. */
export async function probeCatalogInteraction(content:string,request:string,signal:AbortSignal):Promise<CatalogInteractionProof|undefined>{
 const surfaces=scanInteractiveUiMarkdown(content).filter(segment=>segment.kind==="interactive-ui");if(!surfaces.length)return;
 const proof=empty();if(surfaces.some(s=>!s.closed)||surfaces.length>6)return proof;
 signal.throwIfAborted();let guest:IsolatedCatalogGuest;try{guest=new IsolatedCatalogGuest(signal);}catch{return proof;}
 try{
 const blocks:InteractiveUiBlockSource[]=surfaces.map((s,index)=>({blockIndex:index,source:s.code}));
 const env={locale:/\p{Script=Han}/u.test(request)?"zh" as const:"en" as const,theme:"light" as const,reducedMotion:true};
 const choiceRequest=requiresChoiceDelivery(request);
 const plotType=linkedPlotType(request);
 const probeLimit=choiceRequest?MAX_CHOICE_PROBES:MAX_PROBES;
 const initial=await guest.evaluate({blocks,env});signal.throwIfAborted();
 const started=performance.now();
 const complete=(result:InteractiveUiEvalResponse)=>result.ok&&result.blocks.length===blocks.length&&result.blocks.every(b=>b.ok&&b.tree);
 if(initial){
  proof.initialValidIndices=initial.blocks.filter(b=>b.ok&&b.tree).map(b=>b.blockIndex);
  proof.issues=initial.blocks.filter(b=>!b.ok||!b.tree).map(b=>({index:b.blockIndex,kind:classifyCatalogError(b.error)}));
  proof.sharedStateUsed=Object.keys(initial.state.shared??{}).length>0;
 }
 if(!initial||!complete(initial))return proof;
 proof.valid=true;const initialNodes=nodes(initial);proof.editors=initialNodes.filter(n=>isEditor(n.node)&&!n.node.props.disabled&&callback(n.node.props.onChange)).length;
 proof.chartTypes=initialNodes.flatMap(({node})=>catalogChart(node)?.type??[]);
 if(choiceRequest){
  proof.verifiedChoices=isVerifiedChoiceSurface(content,request,hasUnverifiedPlainReplyAuthorityClaim);
 }
 proof.table=initialNodes.some(({node:n})=>n.tag==="Table"&&Array.isArray(n.props.columns)&&n.props.columns.length>0&&Array.isArray(n.props.rows)&&n.props.rows.length>0);
 proof.timeline=initialNodes.some(({node:n})=>n.tag==="Timeline"&&finite(n.props.durationMs)&&n.props.durationMs>=100);proof.scene=Boolean(projection(initial,true));
 const numericFields=initialNodes.filter(({node})=>node.tag==="Slider"||node.tag==="Input"&&node.props.type==="number");
 let numericContext=initial;
 const run=async(result:InteractiveUiEvalResponse,at:Located,id:string,p?:unknown)=>{
  // A fresh bounded guest may take up to its watchdog. Yield between samples
  // so Host lease/cancellation and unrelated work can make progress.
  await yieldToHost();signal.throwIfAborted();if(proof.sampled>=probeLimit||performance.now()-started>MAX_WALL_MS)return;
  proof.sampled++;const next=await guest.evaluate({blocks,env,state:result.state,action:{blockIndex:at.blockIndex,callbackId:id,payload:p}});signal.throwIfAborted();
  if(next){proof.sharedStateUsed ||=Object.keys(next.state.shared??{}).length>0;}
  if(!next||!complete(next)){proof.valid=false;proof.issues=[{index:at.blockIndex,kind:"callback_failed"}];return;}
  const before=projection(result),after=projection(next);if(before!==after&&Boolean(after))proof.visibleChange=true;
  const g0=projection(result,true),g1=projection(next,true);if(g0!==g1&&Boolean(g1))proof.geometry=true;
  // A change elsewhere (caption, timestamp, selection) does not establish
  // that the chart or table the user requested was affected by this event.
  const effects=changedVisuals(result,next,plotType);
  for(const type of effects.charts)if(!proof.linkedChartTypes.includes(type))proof.linkedChartTypes.push(type);
  proof.tableLinked ||= effects.table;
  proof.comparison ||= effects.comparison;
  if(at.node.tag==="Timeline"&&find(next,at)?.node.props.positionMs===p)proof.timelineLinked=true;
  if((at.node.tag==="Slider"||at.node.tag==="Input"&&at.node.props.type==="number")&&before!==after&&after){
   const updated=find(next,at);
   const independent=updated&&matchesPayload(updated.node,p)&&numericFields.every(other=>
    other.path===at.path&&other.blockIndex===at.blockIndex||
    find(next,other)?.node.props.value===find(result,other)?.node.props.value);
   if(independent){
    const plotted=plotType?effects.charts.includes(plotType):effects.charts.length>0||Boolean(g1&&g0!==g1);
    recordLinkedInput(proof,at.node.tag==="Slider",plotted);
    numericContext=next;
    proof.numericLinked ||= computedNumber(result,next,Number(at.node.props.value),Number(p));
   }
  }
  return next;
 };
 // A multi-field author may keep the submit button disabled until all
 // selections are present. Exercise that path in order, retaining every prior
 // value and re-resolving callbacks in the latest view. A reset and a changed
 // progress meter are not evidence of feedback.
 if(choiceRequest){
  const expected=surfaces.length===1?choiceProbeValues(surfaces[0]!.code):undefined;
  proof.submittedFeedback=false;
  let filled=initial;

  const selected:Array<{at:Located;value:unknown}>=[];
  const answersPresent=(result:InteractiveUiEvalResponse,changed?:Located,alternative?:unknown)=>selected.every(({at,value})=>{
   const field=find(result,at);
   return !!field&&matchesPayload(field.node,at===changed?alternative:value);
  });
  const fields=initialNodes.filter(({node})=>["Radio","Tabs","Select"].includes(node.tag)&&!node.props.disabled);
  if(fields.length>6)return proof;
  for(const field of fields){
   const at=find(filled,field);
   if(!at||at.node.props.disabled)continue;
   const id=callback(at.node.props.onChange),value=expected?.[selected.length]??payload(at.node);
   if(!id||value===undefined)continue;
   const next=await run(filled,at,id,value);
   if(!next){if(!proof.valid)return proof;break;}
   selected.push({at,value});
   if(!answersPresent(next)){selected.pop();break;}
   filled=next;proof.selection=true;proof.answeredChoices=selected.length;
  }
  if(selected.length&&selected.length===fields.length){
   const feedbackText=(result:InteractiveUiEvalResponse)=>nodes(result)
    .filter(({node})=>["Text","Callout","Heading"].includes(node.tag)&&node.props.opacity!==0)
    .map(({node})=>[str(node.props.text),str(node.props.title),...node.children.filter(v=>typeof v==="string")].join(" ").trim())
    .filter(Boolean);
   const feedback=(before:InteractiveUiEvalResponse,after:InteractiveUiEvalResponse)=>{
    const prior=new Set(feedbackText(before));
    return feedbackText(after).filter(line=>!prior.has(line));
   };
   for(const target of nodes(filled).filter(({node})=>node.tag==="Button"&&!node.props.disabled&&!node.props.stageDraft)){
    const id=callback(target.node.props.onClick??target.node.props.onPress);if(!id)continue;
    const next=await run(filled,target,id);
    if(!next){if(!proof.valid)return proof;break;}
    const received=feedback(filled,next);
    if(!answersPresent(next)||!received.length)continue;
    // The canonical renderer already binds each checked item to its own
    // grader. A free-form UI must demonstrate that every counted selector
    // affects submitted feedback, within the existing guest/time budget.
    const dependsOn=async(field:Located)=>{
    const at=find(filled,field),change=callback(at?.node.props.onChange);
    if(!at||!change||at.node.props.disabled)return false;
    for(const other of options(at.node.props.options).filter(v=>String(v)!==String(at.node.props.value)).slice(0,5)){
     const alternate=await run(filled,at,change,other);
     if(!alternate)return false;
     if(!answersPresent(alternate,field,other))continue;
     const button=find(alternate,target);
     if(!button||button.node.props.disabled||button.node.props.stageDraft||button.node.props.label!==target.node.props.label)continue;
     const submit=callback(button.node.props.onClick??button.node.props.onPress);
     if(!submit)continue;
     const again=await run(alternate,button,submit);
     if(!again)return false;
     if(answersPresent(again,field,other)&&distinctChoiceFeedback(
       received,feedback(alternate,again),at.node.props.options,at.node.props.value,other))return true;
    }
    return false;
    };
    let responsive=true;
    for(const {at} of proof.verifiedChoices?selected.slice(-1):selected){
     if(!await dependsOn(at)){responsive=false;break;}
    }
    if(!proof.valid)return proof;
    if(responsive){proof.submittedFeedback=true;proof.feedback=true;proof.localAction=true;break;}
   }
  }
 }
 const edits:Array<{result:InteractiveUiEvalResponse;at:Located;sample:string;original:string}>=[];
 let selectedContext:InteractiveUiEvalResponse|undefined;
 // Prioritize actual text controls. Independent draft count requires another
 // editor not to change when a synthetic sample is typed into this one.
 const candidates=initialNodes.filter(n=>!n.node.props.disabled&&callback(n.node.tag==="Timeline"?n.node.props.onSeek:n.node.tag==="Chart"?n.node.props.onSelect??n.node.props.onChange:n.node.props.onChange)).sort((a,b)=>Number(isEditor(b.node))-Number(isEditor(a.node)));
 // Keep every successful numeric adjustment in the next sample. A later
 // control which resets earlier inputs cannot demonstrate independence.
 for(const original of candidates){
  const current=numericFields.includes(original)?numericContext:initial;
  const candidate=current===initial?original:find(current,original);
  if(!candidate||candidate.node.props.disabled)continue;
  const p=payload(candidate.node),id=callback(candidate.node.tag==="Timeline"?candidate.node.props.onSeek:candidate.node.tag==="Chart"?candidate.node.props.onSelect??candidate.node.props.onChange:candidate.node.props.onChange);if(p===undefined||!id)continue;
  const next=await run(current,candidate,id,p);if(!next){if(!proof.valid)break;continue;}
  const changed=find(next,candidate);if(!changed||!matchesPayload(changed.node,p))continue;
  const linked=projection(current)!==projection(next)&&Boolean(projection(next));
  proof.linkedInput ||=linked;
  if(isEditor(candidate.node)&&typeof p==="string"){
   const otherEditors=initialNodes.filter(n=>isEditor(n.node)&&(n.path!==candidate.path||n.blockIndex!==candidate.blockIndex));
   if(otherEditors.every(other=>find(next,other)?.node.props.value===other.node.props.value)){
    proof.edited++;edits.push({result:next,at:candidate,sample:p,original:str(candidate.node.props.value)});
    proof.editorFeedback ||=linked;
    if(stages(next,p)){proof.stageDraft=true;proof.stageEditors++;}
   }
  }else if(isChoice(candidate.node)){proof.selection=true;proof.selectionLinked ||=linked;selectedContext??=next;}
  else {proof.numeric=true;selectedContext??=next;}
 }
 if(!proof.valid)return proof;
 // If needed, probe existing local actions from the actual post-input view.
 // Never dispatch stageDraft (host/user action). Only the bounded payload is
 // checked as a prerequisite for explicit user Send.
 for(const current of [...edits.map(edit=>edit.result),selectedContext,initial]){
  if(!current)continue;
  const editedContext=edits.find(edit=>edit.result===current);let reset=false,insert=false;
  for(const target of nodes(current).filter(n=>n.node.tag==="Button"&&!n.node.props.disabled&&!n.node.props.stageDraft)){
   const id=callback(target.node.props.onClick??target.node.props.onPress);if(!id)continue;
   const next=await run(current,target,id);if(!next){if(!proof.valid)return proof;break;}
   const before=projection(current),after=projection(next);
   if(before!==after&&Boolean(after)){proof.localAction=true;if(current!==initial||!selectedContext)proof.feedback=true;if(editedContext)proof.editorFeedback=true;}
   if(editedContext&&current===editedContext.result){
    const value=find(next,editedContext.at)?.node.props.value;
    if(value===editedContext.original||value===""){reset=true;proof.reset=true;proof.localAction=true;}
    if(typeof value==="string"&&value!==editedContext.sample&&value.includes(editedContext.sample)){insert=true;proof.insert=true;proof.localAction=true;}
   }
  }
  if(reset)proof.resetEditors++;if(insert)proof.insertEditors++;
 }
 // A group reset cannot be inferred from independent single-editor tests.
 if(edits.length>1&&/(?:全部|整体|所有)[^。！？]{0,10}(?:重置|清空)|\breset (?:all|every) (?:drafts?|editors?|exercises?)\b/iu.test(request)){
  let current=initial;let prepared=true;
  for(const edit of edits){const at=find(current,edit.at),id=callback(at?.node.props.onChange);if(!at||!id){prepared=false;break;}const next=await run(current,at,id,edit.sample);if(!next||find(next,at)?.node.props.value!==edit.sample){prepared=false;break;}current=next;}
  if(prepared&&edits.every(edit=>find(current,edit.at)?.node.props.value===edit.sample))for(const target of nodes(current).filter(n=>n.node.tag==="Button"&&!n.node.props.disabled&&!n.node.props.stageDraft)){
   const id=callback(target.node.props.onClick??target.node.props.onPress);if(!id)continue;const next=await run(current,target,id);if(!next)break;
   if(edits.every(edit=>{const value=find(next,edit.at)?.node.props.value;return value===edit.original||value==="";})){proof.groupReset=true;break;}
  }
 }
 return proof;
 }finally{await guest.close();}
}

/** Reparse with only one original ordinal at a time. Empty/legacy fences
 * count for receipts but have no JSX index. A syntax error can prevent the
 * initial guest from ever starting. In either case no rejected source,
 * shared state, or previously observed callback failure is carried forward.
 * One extra time budget covers all six candidate fences, without model I/O. */
export async function independentlyValidCatalogSiblings(content:string,request:string,proof:CatalogInteractionProof|undefined,signal:AbortSignal):Promise<Set<number>>{
 const kept=new Set<number>();
 const failure=failedMarkdownFenceDelivery(content);
 if(!failure?.catalogOrdinals?.length||failure.rejected.length<2)return kept;
 // A sibling with arbitrary grading code must never be restored after
 // validation of the complete, evidence-bound answer sheet failed.
 if(requiresChoiceDelivery(request)&&requiresChoiceEvidence(request))return kept;
 if(proof&&(proof.valid||!proof.initialValidIndices?.length||!proof.issues?.length))return kept;
 const deadline=AbortSignal.timeout(MAX_WALL_MS+1500);
 const bounded=AbortSignal.any([signal,deadline]);
 for(const [index,ordinal] of failure.catalogOrdinals.entries()){
  signal.throwIfAborted();
  if(deadline.aborted)break;
  if(proof&&(!proof.initialValidIndices?.includes(index)||proof.issues?.some(issue=>issue.index===index)))continue;
  const isolated=failedMarkdownFenceDelivery(content,new Set([ordinal]))?.prose;
  if(!isolated||scanInteractiveUiMarkdown(isolated).filter(s=>s.kind==="interactive-ui").length!==1)continue;
  try{
   const fresh=await probeCatalogInteraction(isolated,request,bounded);
   if(fresh?.valid&&!fresh.sharedStateUsed)kept.add(ordinal);
  }catch(error){
   signal.throwIfAborted();
   if(!deadline.aborted)throw error;
   break;
  }
 }
 // This path only handles a definite partial failure, never an implicit
 // upgrade to a complete reply after a validation or protocol error.
 return kept.size<failure.rejected.length?kept:new Set();
}
