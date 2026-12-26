import { z } from "zod";

export const PROGRAM_UI_RUNTIME = "quickjs-ui-v1" as const;
/** Hard JSON transport depth used by the existing isolated guest serializer.
 * State and semantic view depths keep their own tighter constraints. */
export const PROGRAM_UI_GUEST_JSON_DEPTH=20;
export const PROGRAM_UI_LIMITS = Object.freeze({ sourceBytes: 12 * 1024, stateBytes: 4 * 1024, outputBytes: 14 * 1024, blockBytes: 32 * 1024, nodes: 256, depth: 16, commands: 4096, points: 16384, pathSegments:128, coordinate: 1_000_000 });
export type ProgramUiJson = null | boolean | string | number | ProgramUiJson[] | { [key:string]: ProgramUiJson };
const unsafeKey=(key:string)=>key==="__proto__"||key==="constructor"||key==="prototype";
const encoder = new TextEncoder();

/** This is checked before serialization; arrays must be dense and objects plain data, without getters. */
export function boundedProgramUiJson(value:unknown,maxBytes=PROGRAM_UI_LIMITS.stateBytes):value is ProgramUiJson {
  const pending: Array<{value:unknown,depth:number}>=[{value,depth:0}];
  const seen=new Set<object>();let estimated=0;let count=0;
  while(pending.length){
    const entry=pending.pop()!;const v=entry.value;
    if(++count>32768||entry.depth>PROGRAM_UI_LIMITS.depth)return false;
    if(v===null||typeof v==="boolean"){estimated+=5;continue;}
    if(typeof v==="number"){if(!Number.isFinite(v))return false;estimated+=24;continue;}
    if(typeof v==="string"){if(v.length>8192)return false;estimated+=encoder.encode(v).length+2;if(estimated>maxBytes)return false;continue;}
    if(typeof v!=="object"||seen.has(v))return false;
    seen.add(v);
    if(!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null)return false;
    if(Array.isArray(v)&&v.length>4096)return false;
    const keys=Reflect.ownKeys(v);
    if(keys.length>4097)return false;
    if(Array.isArray(v)&&keys.length!==v.length+1)return false;
    for(const key of keys){
      if(typeof key!=="string"||unsafeKey(key)||key.length>128)return false;
      if(Array.isArray(v)&&key==="length")continue;
      if(Array.isArray(v)&&(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=v.length))return false;
      const desc=Object.getOwnPropertyDescriptor(v,key);
      if(!desc?.enumerable||!("value" in desc))return false;
      estimated+=encoder.encode(key).length+3;if(estimated>maxBytes)return false;
      pending.push({value:desc.value,depth:entry.depth+1});
    }
  }
  const json=JSON.stringify(value);return typeof json==="string"&&encoder.encode(json).length<=maxBytes;
}
export const ProgramUiStateSchema=z.custom<ProgramUiJson>(value=>boundedProgramUiJson(value));
const id=z.string().regex(/^[a-zA-Z0-9:_-]{1,96}$/).refine(key=>!unsafeKey(key));
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const coord=z.number().finite().min(-PROGRAM_UI_LIMITS.coordinate).max(PROGRAM_UI_LIMITS.coordinate);
const size=z.number().finite().positive().max(PROGRAM_UI_LIMITS.coordinate);
const color=z.string().regex(/^(?:none|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/);
const plain=z.string().max(4096);
const label=z.string().min(1).max(250);
// Short language-script-region subset of BCP47; authored content language is explicit, not inferred.
const contentLanguage=z.string().max(35).regex(/^[A-Za-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$/).optional();
const tone=z.enum(["neutral","accent","success","warning","danger"]);
const nodeBase={id};
/** Semantic native styling only. These values select host-owned design
 * tokens; they must never be interpreted as CSS, a URL, HTML or a DOM role. */
const designGap=z.enum(["compact","normal","spacious"]).optional();
const designAlign=z.enum(["start","center","end","stretch"]).optional();
const designRole=z.enum(["section","toolbar","cluster","choice"]).optional();
export const PROGRAM_UI_MAX_TIMELINE_MS=60_000;
export const PROGRAM_UI_MAX_TOGGLES=4;
export const PROGRAM_UI_MAX_PROBE_EVENTS=8+PROGRAM_UI_MAX_TOGGLES;
const timelinePosition=z.number().int().min(0).max(PROGRAM_UI_MAX_TIMELINE_MS);
export const ProgramUiNodeSchema=z.discriminatedUnion("kind",[
  z.object({...nodeBase,kind:z.literal("stack"),direction:z.enum(["row","column"]),children:z.array(id).max(64),gap:designGap,align:designAlign,role:designRole,label:label.optional()}).strict().refine(n=>n.role==="choice"?Boolean(n.label?.trim()):n.label===undefined,"choice group requires a label"),
  z.object({...nodeBase,kind:z.literal("grid"),columns:z.number().int().min(1).max(6),children:z.array(id).max(64),gap:designGap,layout:z.enum(["balanced","feature"]).optional()}).strict().refine(n=>n.layout!=="feature"||n.columns===2,"feature grid requires two columns"),
  z.object({...nodeBase,kind:z.literal("text"),text:plain,variant:z.enum(["heading","section","body","caption","formula","evidence","status"]),tone:tone.optional(),language:contentLanguage}).strict(),
  z.object({...nodeBase,kind:z.literal("metric"),label,value:plain,unit:z.string().trim().min(1).max(24).optional(),emphasis:z.enum(["normal","strong"]).optional(),tone:tone.optional()}).strict(),
  z.object({...nodeBase,kind:z.literal("button"),label,disabled:z.boolean().optional(),tone:tone.optional(),selected:z.boolean().optional()}).strict(),
  z.object({...nodeBase,kind:z.literal("progress"),label,value:z.number().finite().min(0),max:z.number().finite().positive().max(PROGRAM_UI_LIMITS.coordinate),unit:z.string().trim().min(1).max(24).optional()}).strict().refine(n=>n.value<=n.max,"progress value exceeds max"),
  z.object({...nodeBase,kind:z.literal("toggle"),label,checked:z.boolean(),disabled:z.boolean().optional()}).strict(),
  z.object({...nodeBase,kind:z.literal("slider"),label,min:coord,max:coord,step:size,value:coord,disabled:z.boolean().optional()}).strict().refine(n=>n.min<=n.value&&n.value<=n.max&&n.min<n.max&&n.step<=n.max-n.min),
  z.object({...nodeBase,kind:z.literal("timeline"),label,durationMs:z.number().int().min(100).max(PROGRAM_UI_MAX_TIMELINE_MS),positionMs:timelinePosition,disabled:z.boolean().optional()}).strict().refine(n=>n.positionMs<=n.durationMs),
  z.object({...nodeBase,kind:z.literal("scene"),label}).strict(),
]);
export type ProgramUiNode=z.infer<typeof ProgramUiNodeSchema>;
// Draw curves using typed absolute SVG commands, never user-defined d strings,
// CSS, SVG markup, or relative positions that accumulate outside the budget.
const strokeWidth=z.number().finite().min(0.25).max(8).optional();
const cornerRadius=z.number().finite().min(0).max(PROGRAM_UI_LIMITS.coordinate).optional();
export const ProgramUiPathSegmentSchema=z.union([
  z.tuple([z.literal("M"),coord,coord]),
  z.tuple([z.literal("L"),coord,coord]),
  z.tuple([z.literal("H"),coord]),
  z.tuple([z.literal("V"),coord]),
  z.tuple([z.literal("C"),coord,coord,coord,coord,coord,coord]),
  z.tuple([z.literal("Q"),coord,coord,coord,coord]),
  z.tuple([z.literal("Z")]),
]);
export type ProgramUiPathSegment=z.infer<typeof ProgramUiPathSegmentSchema>;
const PathSegmentsSchema=z.array(ProgramUiPathSegmentSchema).min(2).max(PROGRAM_UI_LIMITS.pathSegments)
  .refine(path=>path[0]?.[0]==="M"&&path.some(segment=>segment[0]!=="M"&&segment[0]!=="Z"),"path requires initial move and drawable segment");
/** Only invoke with an already schema-accepted draw projection. */
export function programUiPathData(segments:readonly ProgramUiPathSegment[]):string {
  return segments.map(segment=>segment.join(" ")).join(" ");
}
const geometry={id,fill:color.optional(),stroke:color.optional(),strokeWidth};
export const ProgramUiDrawCommandSchema=z.discriminatedUnion("kind",[
  z.object({...geometry,kind:z.literal("rect"),x:coord,y:coord,width:size,height:size,cornerRadius}).strict()
    .refine(rect=>rect.cornerRadius===undefined||rect.cornerRadius<=Math.min(rect.width,rect.height)/2,"corner radius exceeds half the shorter side"),
  z.object({...geometry,kind:z.literal("circle"),cx:coord,cy:coord,r:size}).strict(),
  z.object({id,kind:z.literal("line"),x1:coord,y1:coord,x2:coord,y2:coord,stroke:color.optional(),strokeWidth}).strict(),
  z.object({...geometry,kind:z.literal("polygon"),points:z.array(z.tuple([coord,coord])).min(3).max(256)}).strict(),
  z.object({...geometry,kind:z.literal("path"),segments:PathSegmentsSchema}).strict(),
  z.object({id,kind:z.literal("text"),x:coord,y:coord,text:plain,fill:color.optional()}).strict()
]);
export type ProgramUiDrawCommand=z.infer<typeof ProgramUiDrawCommandSchema>;
/** Trusted hosts render an optional absolute-coordinate drag handle. The
 * binding is data, never a script or a guest-supplied DOM event listener. */
export const ProgramUiDragSchema=z.object({shapeId:id,label,x:coord,y:coord,bounds:z.tuple([coord,coord,size,size]).optional(),disabled:z.boolean().optional()}).strict();
export function programUiPointInBox(box:readonly [number,number,number,number],x:number,y:number):boolean{
  return Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x)<=PROGRAM_UI_LIMITS.coordinate&&Math.abs(y)<=PROGRAM_UI_LIMITS.coordinate&&x>=box[0]&&y>=box[1]&&x<=box[0]+box[2]&&y<=box[1]+box[3];
}
/** Geometric paint eligibility mirrors the native renderer defaults. This is
 * an IR property, not a claim about pixel coverage or unobstructed visibility. */
export function programUiPaintedGeometry(shape:ProgramUiDrawCommand):boolean {
  if(shape.kind==="text")return false;
  if(shape.kind==="line")return shape.stroke!=="none"&&(shape.x1!==shape.x2||shape.y1!==shape.y2);
  return !((shape.fill??"none")==="none"&&shape.stroke==="none");
}
/** A declared drag region is a subset of the scene, not a new coordinate system. */
export function programUiDragBox(draw:{viewBox:[number,number,number,number];drag?:{bounds?:[number,number,number,number]}}):[number,number,number,number]{
  return draw.drag?.bounds??draw.viewBox;
}
export const ProgramUiDrawSchema=z.object({sceneId:id,viewBox:z.tuple([coord,coord,size,size]),commands:z.array(ProgramUiDrawCommandSchema).max(PROGRAM_UI_LIMITS.commands),drag:ProgramUiDragSchema.optional()}).strict()
 .refine(d=>!d.drag||(programUiPointInBox(d.viewBox,d.drag.x,d.drag.y)&&(!d.drag.bounds||(programUiPointInBox(d.viewBox,d.drag.bounds[0],d.drag.bounds[1])&&programUiPointInBox(d.viewBox,d.drag.bounds[0]+d.drag.bounds[2],d.drag.bounds[1]+d.drag.bounds[3])&&programUiPointInBox(d.drag.bounds,d.drag.x,d.drag.y)))&&d.commands.some(shape=>shape.id===d.drag!.shapeId&&programUiPaintedGeometry(shape))),"drag must bind painted geometry and a bounded anchor");
export type ProgramUiDraw=z.infer<typeof ProgramUiDrawSchema>;
export const ProgramUiOutputSchema=z.object({
  state:ProgramUiStateSchema,
  view:z.object({root:id,nodes:z.array(ProgramUiNodeSchema).min(1).max(PROGRAM_UI_LIMITS.nodes)}).strict(),
  draw:z.array(ProgramUiDrawSchema).max(16),
}).strict().superRefine((out,ctx)=>{
  const issue=(message:string)=>ctx.addIssue({code:"custom",message});
  if(out.view.nodes.filter(n=>n.kind==="timeline").length>1){issue("one timeline per program");return;}
  if(out.view.nodes.filter(n=>n.kind==="toggle").length>PROGRAM_UI_MAX_TOGGLES){issue("too many toggle controls");return;}
  if(out.draw.filter(d=>d.drag).length>1){issue("one drag handle per program");return;}
  const nodeMap=new Map(out.view.nodes.map(n=>[n.id,n]));
  if(nodeMap.size!==out.view.nodes.length){issue("duplicate view node");return;}
  const pending=[{id:out.view.root,depth:0}];const seen=new Set<string>();
  while(pending.length){
    const current=pending.pop()!;const node=nodeMap.get(current.id);
    if(!node||seen.has(current.id)||current.depth>PROGRAM_UI_LIMITS.depth){issue("invalid view tree");return;}
    seen.add(current.id);
    if(node.kind==="stack"||node.kind==="grid")for(const child of node.children)pending.push({id:child,depth:current.depth+1});
  }
  if(seen.size!==nodeMap.size){issue("unreachable view node");return;}
  // Choice semantics are explicit, never inferred from a button label. As
  // with ordinary press targets, all option IDs remain stable and unique.
  const choiceOptions=new Set<string>();
  for(const node of out.view.nodes){
    if(node.kind!=="stack"||node.role!=="choice")continue;
    const options=node.children.map(child=>nodeMap.get(child));
    if(node.id.startsWith("auto:")||options.length<2||options.length>12||
      options.some(option=>option?.kind!=="button"||option.selected===undefined||option.id.startsWith("auto:"))||
      options.filter(option=>option?.kind==="button"&&option.selected).length>1){
      issue("invalid choice group");return;
    }
    node.children.forEach(child=>choiceOptions.add(child));
  }
  if(out.view.nodes.some(node=>node.kind==="button"&&node.selected!==undefined&&!choiceOptions.has(node.id))){
    issue("selected requires a choice group");return;
  }
  const scenes=new Set(out.view.nodes.filter(n=>n.kind==="scene").map(n=>n.id));let commands=0,points=0;
  for(const draw of out.draw){
    if(!scenes.delete(draw.sceneId)){issue("invalid scene reference");return;}
    commands+=draw.commands.length;const shapes=new Set<string>();
    for(const shape of draw.commands){
      if(shapes.has(shape.id)){issue("duplicate draw id");return;}shapes.add(shape.id);
      if(shape.kind==="polygon")points+=shape.points.length;
      // Every segment carries at least one unit of work (including close),
      // while cubic/quadratic curves account for all their control points.
      if(shape.kind==="path")for(const segment of shape.segments)points+=segment[0]==="C"?3:segment[0]==="Q"?2:1;
    }
  }
  if(scenes.size||commands>PROGRAM_UI_LIMITS.commands||points>PROGRAM_UI_LIMITS.points){issue("scene or draw budget");return;}
  if(encoder.encode(JSON.stringify(out)).length>PROGRAM_UI_LIMITS.outputBytes)issue("output byte budget");
});
export type ProgramUiOutput=z.infer<typeof ProgramUiOutputSchema>;
export const ProgramUiEventSchema=z.discriminatedUnion("type",[
  z.object({type:z.literal("init")}).strict(),
  z.object({type:z.literal("reset")}).strict(),
  z.object({type:z.literal("tick")}).strict(),
  z.object({type:z.literal("press"),target:id}).strict(),
  z.object({type:z.literal("input"),target:id,value:coord}).strict(),
  z.object({type:z.literal("toggle"),target:id,checked:z.boolean()}).strict(),
  z.object({type:z.literal("seek"),target:id,positionMs:timelinePosition,origin:z.enum(["manual","playback"])}).strict(),
  z.object({type:z.literal("pointer"),target:id,x:coord,y:coord}).strict(),
  z.object({type:z.literal("drag"),target:id,shapeId:id,x:coord,y:coord,origin:z.enum(["pointer","manual"])}).strict()
]);
export type ProgramUiEvent=z.infer<typeof ProgramUiEventSchema>;
// The presentation environment is a versioned, privacy-minimized design
// runtime contract shared by native and future isolated renderer adapters.
// Chrome locale is not the language of the authored content. Appearance
// never grants permissions, injects personal memory, or authorizes execution.
const presentationWidth=z.number().int().min(1).max(4096);
export const PresentationEnvironmentSchema=z.object({
 version:z.literal("1.0"),theme:z.enum(["light","dark"]),chromeLocale:z.enum(["zh","en"]),
 container:z.enum(["compact","medium","wide"]),density:z.enum(["compact","comfortable"]),motion:z.enum(["full","reduced"]),
}).strict();
export type PresentationEnvironment=z.infer<typeof PresentationEnvironmentSchema>;
export function presentationContainerClass(width:number):PresentationEnvironment["container"]{
 const valid=presentationWidth.parse(width);
 return valid<=480?"compact":valid<=640?"medium":"wide";
}
export function createPresentationEnvironment(input:Pick<PresentationEnvironment,"theme"|"chromeLocale"|"motion">&{width:number;density?:PresentationEnvironment["density"]}):PresentationEnvironment {
 const container=presentationContainerClass(input.width);
 return PresentationEnvironmentSchema.parse({version:"1.0",theme:input.theme,chromeLocale:input.chromeLocale,container,density:input.density??(container==="compact"?"compact":"comfortable"),motion:input.motion});
}
export const ProgramUiEnvSchema=z.object({logicalTimeMs:z.number().int().min(0).max(86_400_000),deltaMs:z.number().finite().min(0).max(1000),seed:z.number().int().min(0).max(0xffffffff),viewport:z.object({width:presentationWidth,height:z.number().int().min(1).max(4096),pixelRatio:z.number().finite().min(0.5).max(4)}).strict(),theme:z.enum(["light","dark"]),presentation:PresentationEnvironmentSchema.optional()}).strict()
 .refine(env=>!env.presentation||(env.presentation.theme===env.theme&&env.presentation.container===presentationContainerClass(env.viewport.width)),"presentation must match measured viewport and theme");
export type ProgramUiEnv=z.infer<typeof ProgramUiEnvSchema>;
/** Host compiler may seal bounded semantic control identities. Model drafts
 * never include these trusted migration contracts. Existing artifacts omit it. */
export const ProgramUiStateSlotSchema=z.object({
 id,semanticKey:id,unit:z.string().min(1).max(32),nodeId:id,stateKey:id,
}).strict();
export const ProgramUiStateSlotsSchema=z.array(ProgramUiStateSlotSchema).max(8).refine(slots=>
 ["id","nodeId","stateKey"].every(key=>new Set(slots.map(s=>s[key as "id"|"nodeId"|"stateKey"])).size===slots.length));
export type ProgramUiStateSlot=z.infer<typeof ProgramUiStateSlotSchema>;
/** Trusted compiler lineage: per-region content hashes bind an append-only
 * source generation to one immutable core. These metadata are not authority;
 * ordinary author wire never accepts them. */
export const ProgramUiRegionManifestSchema=z.object({
 coreHash:hash,regions:z.array(z.object({key:id,hash}).strict()).min(1).max(4),
}).strict().refine(m=>new Set(m.regions.map(region=>region.key)).size===m.regions.length,"duplicate region key");
export type ProgramUiRegionManifest=z.infer<typeof ProgramUiRegionManifestSchema>;
export const ProgramUiDraftSchema=z.object({kind:z.literal("program"),title:z.string().trim().min(1).max(120).optional(),subtitle:z.string().trim().max(240).optional(),runtime:z.literal(PROGRAM_UI_RUNTIME),source:z.string().min(1).max(PROGRAM_UI_LIMITS.sourceBytes).refine(s=>encoder.encode(s).length<=PROGRAM_UI_LIMITS.sourceBytes),initialState:ProgramUiStateSchema,resources:z.tuple([]),capabilities:z.tuple([]),stateSlots:ProgramUiStateSlotsSchema.optional(),modelDraftDigest:hash.optional(),projection:z.literal("tree-v1").optional(),regionManifest:ProgramUiRegionManifestSchema.optional()}).strict();
export type ProgramUiDraft=z.infer<typeof ProgramUiDraftSchema>;
/** Compact model wire. The Host parses and validates initialStateJson, fixes
 * resources/capabilities at [], and assigns identity; the model cannot seal a block. */
export const ProgramUiModelDraftSchema=z.object({
  kind:z.literal("program"),title:z.string().trim().min(1).max(120).optional(),subtitle:z.string().trim().max(240).optional(),
  runtime:z.literal(PROGRAM_UI_RUNTIME),source:ProgramUiDraftSchema.shape.source,
  initialStateJson:z.string().min(1).max(PROGRAM_UI_LIMITS.stateBytes).refine(s=>encoder.encode(s).length<=PROGRAM_UI_LIMITS.stateBytes),
}).strict();
/** projection is minted by the negotiated Host compiler, never valid on
 * ordinary model wire. The marker is included in all canonical digests. */
export const ProgramUiTreeCompiledDraftSchema=ProgramUiModelDraftSchema.extend({projection:z.literal("tree-v1"),regionManifest:ProgramUiRegionManifestSchema.optional()}).strict();
export type ProgramUiTreeCompiledDraft=z.infer<typeof ProgramUiTreeCompiledDraftSchema>;
export type ProgramUiModelDraft=z.infer<typeof ProgramUiModelDraftSchema>&{projection?:"tree-v1";regionManifest?:ProgramUiRegionManifest};

/** Alternate author syntax only. The canonical runtime, artifact and size limits
 * do not change. The model supplies statements, not a function factory.
 * Lowering is deterministic string construction, NOT host code evaluation. */
const bodyPrefix="({state,event,env,resources})=>{\n";
const bodySuffix="\n}";
export const ProgramUiBodyDraftSchema=ProgramUiModelDraftSchema.omit({source:true}).extend({
  body:z.string().min(1).max(PROGRAM_UI_LIMITS.sourceBytes)
    .refine(body=>body.trim().length>0&&encoder.encode(bodyPrefix+body+bodySuffix).length<=PROGRAM_UI_LIMITS.sourceBytes),
}).strict();
export type ProgramUiAuthorFormat="body-v1"|"tree-v1"|"jsx-v1"|"region-v1";
export function compileProgramUiBodyDraft(raw:unknown):ProgramUiModelDraft|undefined {
  const checked=ProgramUiBodyDraftSchema.safeParse(raw);
  if(!checked.success)return;
  const {body,...draft}=checked.data;
  const canonical=ProgramUiModelDraftSchema.safeParse({...draft,source:bodyPrefix+body+bodySuffix});
  return canonical.success?canonical.data:undefined;
}

export function compileProgramUiTreeDraft(raw:unknown):ProgramUiModelDraft|undefined {
  const canonical=compileProgramUiBodyDraft(raw);
  if(!canonical)return;
  return {...canonical,projection:"tree-v1"};
}
export const ProgramUiIdentitySchema=z.object({artifactId:id,revision:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict();
export const ProgramUiVerifiedArtifactSchema=ProgramUiDraftSchema.extend({...ProgramUiIdentitySchema.shape,codeHash:hash}).strict();
export type ProgramUiVerifiedArtifact=z.infer<typeof ProgramUiVerifiedArtifactSchema>;
export const ProgramUiSnapshotSchema=ProgramUiIdentitySchema.extend({codeHash:hash,sequence:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),output:ProgramUiOutputSchema}).strict();
export type ProgramUiSnapshot=z.infer<typeof ProgramUiSnapshotSchema>;
/** A receipt asserts only that the initial projection passed the current sandbox and IR checks. */
export const ProgramUiReceiptSchema=ProgramUiIdentitySchema.extend({codeHash:hash,status:z.literal("init_checked"),runtime:z.literal(PROGRAM_UI_RUNTIME),interactionChecked:z.literal(true).optional(),buttonChanged:z.literal(true).optional(),sliderChanged:z.literal(true).optional(),timelineChecked:z.literal(true).optional(),timelineId:id.optional(),dragChecked:z.literal(true).optional(),dragSceneId:id.optional(),dragShapeId:id.optional(),toggleIds:z.array(id).min(1).max(PROGRAM_UI_MAX_TOGGLES).refine(ids=>new Set(ids).size===ids.length).optional(),geometryChanged:z.literal(true).optional(),scenePresent:z.literal(true).optional(),testedEvents:z.number().int().min(0).max(PROGRAM_UI_MAX_PROBE_EVENTS).optional(),changedEvents:z.number().int().min(0).max(PROGRAM_UI_MAX_PROBE_EVENTS).optional(),failedEvents:z.number().int().min(0).max(PROGRAM_UI_MAX_PROBE_EVENTS).optional()}).strict().refine(r=>(r.changedEvents??0)+(r.failedEvents??0)<=(r.testedEvents??0)&&(!r.interactionChecked||(r.changedEvents??0)>0)&&(!(r.sliderChanged||r.buttonChanged||r.timelineChecked||r.dragChecked||r.toggleIds)||Boolean(r.interactionChecked))&&(!r.geometryChanged||Boolean(r.interactionChecked&&r.scenePresent)),"program probe receipt inconsistent").refine(r=>Boolean(r.timelineChecked)===Boolean(r.timelineId),"timeline proof must bind a node").refine(r=>Boolean(r.dragChecked)===Boolean(r.dragSceneId)&&Boolean(r.dragChecked)===Boolean(r.dragShapeId)&&(!r.dragChecked||Boolean(r.geometryChanged&&r.scenePresent)),"drag proof must bind verified geometry").refine(r=>!r.toggleIds||r.toggleIds.length+Number(Boolean(r.sliderChanged))+Number(Boolean(r.buttonChanged))+Number(Boolean(r.timelineChecked))+Number(Boolean(r.dragChecked))<=(r.changedEvents??0),"toggle proof must bind independently observed changes");
export const ProgramUiBlockSchema=z.object({kind:z.literal("program"),blockId:id.optional(),version:z.literal("1.0").optional(),title:z.string().trim().min(1).max(120).optional(),subtitle:z.string().trim().max(240).optional(),artifact:ProgramUiVerifiedArtifactSchema,snapshot:ProgramUiSnapshotSchema,receipt:ProgramUiReceiptSchema}).strict().refine(b=>b.artifact.artifactId===b.snapshot.artifactId&&b.artifact.artifactId===b.receipt.artifactId&&b.artifact.revision===b.snapshot.revision&&b.artifact.revision===b.receipt.revision&&b.artifact.codeHash===b.snapshot.codeHash&&b.artifact.codeHash===b.receipt.codeHash&&b.snapshot.sequence===0,"program identity mismatch").refine(b=>!b.receipt.timelineId||b.snapshot.output.view.nodes.some(n=>n.kind==="timeline"&&n.id===b.receipt.timelineId&&!n.disabled),"timeline proof does not bind the initial projection").refine(b=>!b.receipt.dragChecked||b.snapshot.output.draw.some(d=>d.sceneId===b.receipt.dragSceneId&&d.drag?.shapeId===b.receipt.dragShapeId&&!d.drag?.disabled),"drag proof does not bind the initial projection").refine(b=>!b.receipt.toggleIds||b.receipt.toggleIds.every(id=>b.snapshot.output.view.nodes.some(n=>n.kind==="toggle"&&n.id===id&&!n.disabled)),"toggle proof does not bind the initial projection").refine(b=>encoder.encode(JSON.stringify(b)).length<=PROGRAM_UI_LIMITS.blockBytes,"program block byte budget");
export type ProgramUiBlock=z.infer<typeof ProgramUiBlockSchema>;

/** Public event request never includes source. The authenticated Host chooses
 * the committed artifact; the claimed identity and expectedSequence are checked. */
export const ProgramUiEventRequestSchema=z.object({
  ...ProgramUiIdentitySchema.shape,codeHash:hash,expectedSequence:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  snapshot:ProgramUiSnapshotSchema,event:ProgramUiEventSchema,env:ProgramUiEnvSchema,
}).strict().refine(req=>req.artifactId===req.snapshot.artifactId&&req.revision===req.snapshot.revision&&req.codeHash===req.snapshot.codeHash&&req.expectedSequence===req.snapshot.sequence,"program event identity mismatch");
export type ProgramUiEventRequest=z.infer<typeof ProgramUiEventRequestSchema>;
