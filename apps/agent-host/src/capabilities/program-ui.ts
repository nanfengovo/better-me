import { executeTransform } from "./sandbox.js";
import {
  lowerProgramUiTree, ProgramUiTreeError, PROGRAM_UI_LIMITS, PROGRAM_UI_RUNTIME, PROGRAM_UI_RETURNED_FUNCTION, PROGRAM_UI_REGION_REDUCER_UNDEFINED, ProgramUiDraftSchema, ProgramUiBlockSchema,
  ProgramUiIdentitySchema, ProgramUiVerifiedArtifactSchema, ProgramUiOutputSchema,
  ProgramUiSnapshotSchema, ProgramUiEnvSchema, programUiPaintedGeometry, programUiDragBox,
  programUiSlotValue, canonicalProgramUiJson, programUiArtifactDigest, programUiGuestWrapper, prepareProgramUiEvent, finalizeProgramUiEvent,
  type ProgramUiVerifiedArtifact, type ProgramUiOutput,
  type ProgramUiSnapshot, type ProgramUiEvent, type ProgramUiEnv, type ProgramUiDrawCommand,
} from "@better-me/agent-contracts";

/** Fixed diagnostics from trusted schema issues only. Never echo model source,
 * strings, values, unrecognized keys or nested Zod messages. */
const programOutputFields=new Set("state tree key view root nodes draw sceneId viewBox commands id kind direction children columns text variant label value disabled tone min max step x y width height cx cy r x1 y1 x2 y2 fill stroke strokeWidth cornerRadius points segments durationMs positionMs drag shapeId bounds checked gap align role layout unit emphasis selected language".split(" "));
const knownOutputRules=new Set(["program raw JSON depth budget","program tree depth budget","program state depth budget","program raw JSON shape","program raw array budget","program raw output byte budget","program raw data budget","duplicate view node","invalid view tree","unreachable view node","invalid scene reference","duplicate draw id","scene or draw budget","output byte budget","path requires initial move and drawable segment","corner radius exceeds half the shorter side","one timeline per program","one drag handle per program","too many toggle controls","feature grid requires two columns","drag must bind painted geometry and a bounded anchor"]);
const semanticOutputRules=new Map([
  ["selected requires a choice group","selected is allowed only on direct button children of a stack with role choice, a stable explicit key and a label; remove selected from ordinary navigation/action buttons or explicitly declare a mutually exclusive choice group"],
  ["invalid choice group","choice stack requires a stable explicit key, 2–12 direct keyed buttons, explicit Boolean selected on every option and at most one selected"],
  ["choice group requires a label","choice stack requires a nonempty label; ordinary stacks must omit label"],
]);
export class ProgramUiOutputValidationError extends Error {
  constructor(readonly safeFeedback:string){super("program_ui_invalid_output");}
}
function outputFailure(issues:readonly {path:readonly PropertyKey[];code:string;message:string}[]):ProgramUiOutputValidationError{
  const safe=issues.slice(0,6).map(issue=>{
    const path=issue.path.map(key=>typeof key==="number"?String(key):typeof key==="string"&&programOutputFields.has(key)?key:"<field>").join(".")||"output";
    const rule=issue.code==="custom"&&semanticOutputRules.has(issue.message)?semanticOutputRules.get(issue.message)!
      :issue.code==="custom"&&knownOutputRules.has(issue.message)?issue.message
      :issue.code==="unrecognized_keys"?"remove undeclared keys from all IR nodes/commands; only fields listed for each kind are permitted"
      :path.endsWith(".selected")?"selected must be Boolean and is valid only on direct buttons of an explicitly declared choice stack"
      :path.endsWith(".value")?"metric value must be a string; slider value must be finite numeric within range"
      :path.endsWith(".fill")||path.endsWith(".stroke")?"all fill/stroke values must be none or #RGB/#RRGGBB hex (no named colors, CSS variables, rgb/rgba)"
      :path.endsWith(".segments")||path.includes(".segments.")?"path segments must be bounded typed absolute M/L/H/V/C/Q/Z tuples with exact numeric arity"
      :path.endsWith(".durationMs")?"timeline durationMs must be integer milliseconds from 100 to 60000; convert domain seconds to milliseconds explicitly"
      :path.endsWith(".positionMs")?"timeline positionMs must be integer milliseconds from 0 to durationMs; explicitly convert domain units and offsets"
      :path.endsWith(".strokeWidth")?"strokeWidth must be finite and between 0.25 and 8"
      :path.endsWith(".cornerRadius")?"cornerRadius must be finite, nonnegative and at most half the shorter rectangle side"
      :path.endsWith(".kind")?"use only a declared IR node or shape kind"
      :path==="state"?"state must be bounded plain JSON"
      :"match required IR field type and constraints";
    return path+": "+rule;
  }).join("; ").slice(0,640);
  return new ProgramUiOutputValidationError(safe);
}

async function reduce(artifact:ProgramUiVerifiedArtifact,state:unknown,event:ProgramUiEvent,env:ProgramUiEnv,signal?:AbortSignal):Promise<ProgramUiOutput>{
  const raw=await executeTransform(programUiGuestWrapper(artifact.source),{state,event,env,resources:[]},signal);
  if(typeof raw!=="string")throw new Error("program_ui_output_limit");
  const rawBytes=Buffer.byteLength(raw);
  if(rawBytes>PROGRAM_UI_LIMITS.outputBytes)throw new ProgramUiOutputValidationError(`raw guest output: ${rawBytes} UTF-8 bytes / ${PROGRAM_UI_LIMITS.outputBytes} maximum`);
  if(raw===PROGRAM_UI_RETURNED_FUNCTION)throw new ProgramUiOutputValidationError(artifact.projection==="tree-v1"?"return a single plain state/tree object, not a function; put the return in the current reducer body, never return another reducer":"return a single plain state/view/draw object, not a function; put the return in the current reducer body, never return another reducer");
  const decoded:unknown=JSON.parse(raw);
  // This marker originates from the compiled region wrapper's explicit
  // undefined return check. It can only reject a trusted region candidate;
  // arbitrary guest strings and exceptions never become diagnostic text.
  if(artifact.regionManifest&&artifact.projection==="tree-v1"&&decoded===PROGRAM_UI_REGION_REDUCER_UNDEFINED)
    throw new ProgramUiOutputValidationError("region_reducer_return_undefined: explicitly return nextState from the reducer body on every event path; if using a helper, return handle(state,event,env). Return state for unhandled events.");
  if(artifact.projection==="tree-v1"){
    try{return lowerProgramUiTree(decoded);}
    catch(error){
      if(!(error instanceof ProgramUiTreeError))throw error;
      if(error.issues)throw outputFailure(error.issues);
      throw new ProgramUiOutputValidationError(error.code==="program_ui_tree_key"
        ?"nested tree: use unique stable keys for each control and scene; optional shape keys must be unique per drawing; drag must name an explicit shape key; never use the reserved auto: prefix"
        :error.code==="program_ui_tree_budget"?"nested tree: keep node, depth, command and byte budgets bounded"
        :"nested tree: return exactly {state,tree}; nest children only in stack/grid, nest draw only in a scene, no id, sceneId, extra fields or canonical view/draw envelope");
    }
  }
  const checked=ProgramUiOutputSchema.safeParse(decoded);
  if(!checked.success)throw outputFailure(checked.error.issues);
  return checked.data;
}
const defaultEnv=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});

/** Initial projection only. Caller supplies trusted Host-assigned artifact identity. */
export async function verifyProgramUiDraft(raw:unknown,rawIdentity:unknown,signal?:AbortSignal,onProbeFailure?:(diagnostic:string)=>void):Promise<ReturnType<typeof ProgramUiBlockSchema.parse>>{
  const draft=ProgramUiDraftSchema.safeParse(raw);
  const identity=ProgramUiIdentitySchema.safeParse(rawIdentity);
  if(!draft.success||!identity.success)throw new Error("program_ui_invalid_draft");
  const codeHash=programUiArtifactDigest(draft.data,identity.data);
  const artifact=ProgramUiVerifiedArtifactSchema.parse({...draft.data,...identity.data,codeHash});
  const output=await reduce(artifact,artifact.initialState,{type:"init"},defaultEnv,signal);
  const snapshot=ProgramUiSnapshotSchema.parse({...identity.data,codeHash,sequence:0,output});
  if(artifact.stateSlots?.some(slot=>!programUiSlotValue(snapshot,slot)))throw Error("program_ui_slot_invalid");
  const probes=await probeInteractions(artifact,snapshot,signal,onProbeFailure);
  const receipt={...identity.data,codeHash,runtime:PROGRAM_UI_RUNTIME,status:"init_checked" as const,...probes};
  const block=ProgramUiBlockSchema.safeParse({kind:"program",title:draft.data.title,subtitle:draft.data.subtitle,artifact,snapshot,receipt});
  if(!block.success)throw new Error("program_ui_block_limit");
  return block.data;
}
/** No server-side state mutation. Artifact MUST come from an authorized committed
 * reply, never the request. Browser state is untrusted and checked each event.
 * expectedSequence is local optimistic concurrency, not cross-device CAS. */
export async function runProgramUiEvent(rawArtifact:ProgramUiVerifiedArtifact,rawSnapshot:unknown,rawEvent:unknown,rawEnv:unknown,options:{expectedSequence:number;signal?:AbortSignal}):Promise<ProgramUiSnapshot>{
  const prepared=prepareProgramUiEvent(rawArtifact,rawSnapshot,rawEvent,rawEnv,options.expectedSequence);
  const output=await reduce(prepared.artifact,prepared.state,prepared.event,prepared.env,options.signal);
  return finalizeProgramUiEvent(prepared,output);
}

/** The geometry fingerprint intentionally excludes color, IDs and handle
 * metadata. A drag proof requires changed geometry on the bound shape itself,
 * not a different shape, a moved anchor, arbitrary state or color. */
function geometryProjection(shape:ProgramUiDrawCommand):unknown {
  switch(shape.kind){
    case "rect":return {kind:shape.kind,x:shape.x,y:shape.y,width:shape.width,height:shape.height,cornerRadius:shape.cornerRadius??0};
    case "circle":return {kind:shape.kind,cx:shape.cx,cy:shape.cy,r:shape.r};
    case "line":return {kind:shape.kind,x1:shape.x1,y1:shape.y1,x2:shape.x2,y2:shape.y2};
    case "polygon":return {kind:shape.kind,points:shape.points};
    case "path":return {kind:shape.kind,segments:shape.segments};
    case "text":return null;
  }
}
function dragGeometry(output:ProgramUiOutput,sceneId:string,shapeId:string):string|undefined{
  const shape=output.draw.find(d=>d.sceneId===sceneId)?.commands.find(s=>s.id===shapeId);
  return shape&&programUiPaintedGeometry(shape)?canonicalProgramUiJson(geometryProjection(shape)):undefined;
}

/** Fingerprint meaningful visible content in traversal order, not purely
 * visual layout/style, raw state, IDs or
 * an input thumb alone. The receipt records sampled visible changes, never
 * claims semantic correctness or that all future interactions work. */
function visibleProjection(output:ProgramUiOutput,geometryOnly=false):string{
  const nodes=new Map(output.view.nodes.map(n=>[n.id,n]));
  const draws=new Map(output.draw.map(d=>[d.sceneId,d]));
  function project(id:string):unknown{
    const node=nodes.get(id)!;
    const {id:_id,...props}=node;
    if(node.kind==="stack"||node.kind==="grid")return null; // content walk flattens purely visual containers
    if(node.kind==="scene"){
      const draw=draws.get(id);
      return {kind:"scene",...(geometryOnly?{}:{label:node.label}),viewBox:draw?.viewBox,
        commands:draw?.commands.flatMap(shape=>{
          const {id:_shapeId,...shapeProps}=shape;
          // Match the renderer's actual paint defaults: non-text geometry
          // defaults to no fill and a currentColor outline, whereas text
          // defaults to currentColor fill. Hidden geometry cannot pass a probe.
          if(shape.kind==="text"&&shape.fill==="none")return [];
          if(shape.kind==="line"&&shape.stroke==="none")return [];
          if(shape.kind!=="text"&&shape.kind!=="line"&&(shape.fill??"none")==="none"&&shape.stroke==="none")return [];
          if(!geometryOnly)return [shapeProps];
          return shape.kind==="text"?[]:[geometryProjection(shape)];
        })};
    }
    if(geometryOnly)return null;
    // A toggle label/disabled state or checkbox alone is not meaningful
    // output. Proof requires another visible IR change.
    if(node.kind==="toggle")return {kind:"toggle"};
    if(node.kind==="timeline"){const {positionMs:_position,...rest}=node;return rest;}
    if(node.kind==="slider"){const {value:_value,...rest}=node;return {kind:rest.kind,label:rest.label,min:rest.min,max:rest.max,step:rest.step,disabled:rest.disabled};}
    // Typography, semantic tones and emphasis are host presentation hints,
    // not evidence of a changed computation. The unit, however, is data.
    if(node.kind==="text")return {kind:"text",text:node.text};
    if(node.kind==="metric")return {kind:"metric",label:node.label,value:node.value,unit:node.unit};
    if(node.kind==="button")return {kind:"button",label:node.label,disabled:node.disabled,...(node.selected!==undefined?{selected:node.selected}:{})};
    return props;
  }
  function flattenContent(id:string):unknown[]{
    const node=nodes.get(id)!;
    return node.kind==="stack"||node.kind==="grid"?node.children.flatMap(flattenContent):[project(id)];
  }
  if(!geometryOnly)return canonicalProgramUiJson(flattenContent(output.view.root));
  // Ignore non-scene layout changes when attributing a geometry delta.
  const sceneIds=output.view.nodes.filter(n=>n.kind==="scene").map(n=>n.id);
  return canonicalProgramUiJson(sceneIds.map(project));
}

async function probeInteractions(artifact:ProgramUiVerifiedArtifact,snapshot:ProgramUiSnapshot,signal?:AbortSignal,onProbeFailure?:(diagnostic:string)=>void){
  const events:ProgramUiEvent[]=[];
  // A single seek is probed before other controls. Only visible changes beyond
  // the timeline thumb count; the local runtime must not start unproven playback.
  const timeline=snapshot.output.view.nodes.find(n=>n.kind==="timeline"&&!n.disabled);
  if(timeline?.kind==="timeline")events.push({type:"seek",target:timeline.id,positionMs:timeline.positionMs===0?Math.floor(timeline.durationMs/2):0,origin:"manual"});
  // Sample one deterministic target distinct from its current anchor, inside
  // the intersection of its viewBox and the global coordinate budget.
  const dragDraw=snapshot.output.draw.find(d=>d.drag&&!d.drag.disabled);
  if(dragDraw?.drag){
    const {drag}=dragDraw,box=programUiDragBox(dragDraw),limit=PROGRAM_UI_LIMITS.coordinate;
    const maxX=Math.min(limit,box[0]+box[2]),maxY=Math.min(limit,box[1]+box[3]);
    const pick=(start:number,end:number,current:number)=>{const a=start+(end-start)*0.75;return a===current?start+(end-start)*0.25:a;};
    const x=pick(box[0],maxX,drag.x),y=pick(box[1],maxY,drag.y);
    if(x!==drag.x||y!==drag.y)events.push({type:"drag",target:dragDraw.sceneId,shapeId:drag.shapeId,x,y,origin:"pointer"});
  }
  // Explicit constraints get four independent corner probes, additional to
  // the interior probe. Legacy artifacts retain their historical receipt.
  if(dragDraw?.drag?.bounds){
    const {drag}=dragDraw,[x,y,w,h]=drag.bounds!;
    for(const [px,py] of [[x,y],[x+w,y],[x,y+h],[x+w,y+h]]){
      if(px!==drag.x||py!==drag.y)events.push({type:"drag",target:dragDraw.sceneId,shapeId:drag.shapeId,x:px!,y:py!,origin:"pointer"});
    }
  }
  const dragProbeCount=events.filter(e=>e.type==="drag").length;
  // Each admitted boolean control must be separately sampled. They get an
  // additional probe budget so timeline/drag plus the old control allowance
  // remain unchanged in programs without or with toggles.
  const toggles=snapshot.output.view.nodes.filter(node=>node.kind==="toggle"&&!node.disabled);
  for(const node of toggles)if(node.kind==="toggle")events.push({type:"toggle",target:node.id,checked:!node.checked});
  const probeLimit=4+toggles.length+Math.max(0,dragProbeCount-1);
  for(const node of snapshot.output.view.nodes){
    if(events.length>=probeLimit)break;
    if(node.kind==="button"&&!node.disabled&&node.selected!==true)events.push({type:"press",target:node.id});
    if(node.kind==="slider"&&!node.disabled){
      const max=node.min+Math.floor((node.max-node.min)/node.step+1e-8)*node.step;
      const value=Math.abs(node.value-node.min)<1e-8?Math.min(node.max,max):node.min;
      if(value!==node.value)events.push({type:"input",target:node.id,value});
    }
  }
  const scenePresent=snapshot.output.draw.some(d=>d.commands.length>0);
  const budget=AbortSignal.timeout(4000),probeSignal=signal?AbortSignal.any([signal,budget]):budget;
  const toggleIds:string[]=[];
  let dragPassed=0,testedEvents=0,changedEvents=0,failedEvents=0,geometryChanged=false,buttonChanged=false,sliderChanged=false,timelineChecked=false;
  const baseline=visibleProjection(snapshot.output),geometry=visibleProjection(snapshot.output,true);
  for(const event of events){
    signal?.throwIfAborted();if(budget.aborted)break;
    testedEvents++;
    try {
      const next=await runProgramUiEvent(artifact,snapshot,event,defaultEnv,{expectedSequence:snapshot.sequence,signal:probeSignal});
      if(visibleProjection(next.output)!==baseline){
        if(event.type==="drag"){
          const before=dragGeometry(snapshot.output,event.target,event.shapeId),after=dragGeometry(next.output,event.target,event.shapeId);
          if(before===undefined||after===undefined||before===after)continue;
          dragPassed++;
        }
        changedEvents++;
        if(event.type==="press")buttonChanged=true;
        if(event.type==="input")sliderChanged=true;
        if(event.type==="seek")timelineChecked=true;
        if(event.type==="toggle")toggleIds.push(event.target);
        if(scenePresent&&visibleProjection(next.output,true)!==geometry)geometryChanged=true;
      }
    } catch(error) {
      signal?.throwIfAborted();failedEvents++;
      // Probe observations are internal, bounded and never include authored
      // target identifiers, input values or arbitrary exception text.
      if(onProbeFailure&&failedEvents<=6){
        const feedback=error instanceof ProgramUiOutputValidationError?error.safeFeedback:
          error instanceof Error&&["sandbox_deadline","sandbox_execution_failed","sandbox_memory_limit","sandbox_output_limit","program_ui_output_limit","program_ui_drag_mismatch","program_ui_slider_mismatch","program_ui_toggle_mismatch","program_ui_choice_mismatch","program_ui_timeline_mismatch"].includes(error.message)?error.message:"interaction probe rejected";
        onProbeFailure(event.type+": "+feedback);
      }

    }
  }
  signal?.throwIfAborted();
  const dragChecked=dragProbeCount>0&&dragPassed===dragProbeCount;
  return {testedEvents,changedEvents,failedEvents,...(scenePresent?{scenePresent:true as const}:{}),...(changedEvents?{interactionChecked:true as const}:{}),...(geometryChanged?{geometryChanged:true as const}:{}),...(buttonChanged?{buttonChanged:true as const}:{}),...(sliderChanged?{sliderChanged:true as const}:{}),...(timelineChecked&&timeline?.kind==="timeline"?{timelineChecked:true as const,timelineId:timeline.id}:{}),...(dragChecked&&dragDraw?.drag?{dragChecked:true as const,dragSceneId:dragDraw.sceneId,dragShapeId:dragDraw.drag.shapeId}:{}),...(toggleIds.length?{toggleIds}:{})};
}
