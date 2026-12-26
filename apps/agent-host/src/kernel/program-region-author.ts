import {createHash} from "node:crypto";
import {z} from "zod";
import {PROGRAM_UI_LIMITS,PROGRAM_UI_REGION_REDUCER_UNDEFINED,ProgramUiModelDraftSchema,ProgramUiStateSchema,ProgramUiTreeCompiledDraftSchema,type ProgramUiModelDraft} from "@better-me/agent-contracts";
import {compileProgramRegionFunction,programRegionFactorySource} from "./program-jsx-author.js";

// This experimental dialect never exposes artifact identities, executable
// runtime options or region digests on model wire. The Host owns all three.
const regionKey=z.string().regex(/^[A-Za-z0-9:_-]{1,64}$/).refine(k=>!k.startsWith("auto:")&&!["__proto__","constructor","prototype"].includes(k));
const body=z.string().min(1).max(PROGRAM_UI_LIMITS.sourceBytes).refine(s=>!!s.trim()&&Buffer.byteLength(s,"utf8")<=PROGRAM_UI_LIMITS.sourceBytes);
const common={key:regionKey,view:body};
export const ProgramRegionRootSchema=z.object({...common,kind:z.literal("programRegionRoot"),title:ProgramUiModelDraftSchema.shape.title,
 runtime:z.literal("quickjs-ui-v1"),initialStateJson:ProgramUiModelDraftSchema.shape.initialStateJson,dataJson:ProgramUiModelDraftSchema.shape.initialStateJson.optional(),reducer:body}).strict();
export const ProgramRegionAppendSchema=z.object({...common,kind:z.literal("programRegion")}).strict();
export const ProgramRegionAuthorBlockSchema=z.discriminatedUnion("kind",[ProgramRegionRootSchema,ProgramRegionAppendSchema]);
export const PROGRAM_REGION_LIMIT=4;
export const PROGRAM_REGION_AUTHOR_GUIDANCE=`Return ONLY one raw JSON reply; no Markdown fences or surrounding prose. Field order is kind FIRST, blocks SECOND, content LAST so verified closed frames can appear before completion. No documentOrder, tools, action cards, source or artifact. blocks may contain 1–4 independent closed frames forming ONE local interactive program. Frame 0: {kind:"programRegionRoot",key,title?,runtime:"quickjs-ui-v1",initialStateJson,dataJson?,reducer,view}. Each reducer/view is a SEPARATE function, including root and append views. Variables, constants and helper functions declared in one are NOT visible in another; init runs only views, not reducer. For shared immutable content/configuration, put JSON in optional dataJson (a string, under 4KiB); every role receives it as read-only data when the field is present. Keep mutable interaction values in initialStateJson/state only; data cannot contain code or be changed by reducer/views. Example: dataJson='{"options":["A","B"]}', initialStateJson='{"index":0}', reducer='return event.type==="press"?{index:(state.index+1)%data.options.length}:state;', view='return <stack direction="column"><text variant="body" text={data.options[state.index]}/><button key="next" label="Next"/></stack>;'. Declare helpers independently in each role if needed. If dataJson is omitted, do not reference data. reducer is ONLY synchronous JS body: parameters state,event,env, optional data; every event path must explicitly return the next state object (not {state,tree}); e.g. return nextState. If you declare a helper function, call it and return its result in the outer body, e.g. return handle(state,event,env); a helper declaration or a returned function alone cannot handle events. Return state for unhandled events. init bypasses this reducer. view is ONLY synchronous JSX body (return one catalog JSX node) or one standalone catalog JSX expression; receives a clone of state and env and optional read-only data, no event. Example: return <stack direction="column"><metric label="Count" value={String(state.n)}/><button key="next" label="下一步"/></stack>; reducer: return event.type==="press"&&event.target==="next"?{n:state.n+1}:state; initialStateJson is the string '{"n":0}'. Use JSX, not React-style {type,props,children}, not flat object literals, not HTML. Make frame 0 useful by itself, containing primary visualization and controls. Later frames {kind:"programRegion",key,view} append read-only explanations, metrics or scenes without rewriting root, reducer or state. ALL interactive controls and drag targets belong in frame 0; appendices may not contain buttons, sliders, toggles, timelines or scene drag, even conditionally. All frame keys unique and interactive node keys globally stable; reducer handles root input/press/toggle/seek/drag targets. Catalog lowercase JSX props (no id): stack {key?,label?,direction:"row"|"column",gap?,align?,role?}, grid {columns:1..6,gap?,layout?}, text {text,variant:"heading"|"section"|"body"|"caption"|"formula"|"evidence"|"status",tone?,language?}, metric {label,value:string,unit?,tone?,emphasis?}, progress {label,value:number,max:number,unit?}, button {key,label,disabled?,tone?,selected?}, slider {key,label,min,max,step,value,disabled?}, toggle {key,label,checked:boolean,disabled?}, timeline {key,label,durationMs:100..60000,positionMs:0..durationMs,disabled?}, scene {key,label,draw}. Only stack/grid have JSX children. Formatting whitespace is ignored; meaningful literal text must use a text node. Prefer semantic gap compact/normal/spacious, metric emphasis normal/strong and tone neutral/accent/success/warning/danger; the JSX adapter also maps bounded integer gap 0–32, boolean metric emphasis and muted tone to design tokens. All controls/scenes require explicit unique keys. Use at most four independent Boolean toggles per entire program; never represent mutually exclusive choices as toggles. IMPORTANT: button.selected is NOT a general visual active/style flag. Any button with selected (even false) MUST be a direct child of a stack with explicit role="choice", stable key and nonempty label; this applies to EVERY choice group, including mode/example switches and segmented selectors, not just answer options. Do not put selected buttons in ordinary rows, grids, toolbars or nested wrappers. For plain navigation, submit, reset or other action buttons omit selected entirely (not selected={false}); use tone only for visual emphasis. If mode selection should have real mutually exclusive semantics, declare its own choice stack with unique stable key and label. For single-select use <stack key="question" role="choice" label="请选择" direction="column"><button key="a" label="A" selected={state.answer==="a"}/><button key="b" label="B" selected={state.answer==="b"}/></stack>. A choice group has 2–12 direct buttons with stable distinct keys and explicit selected booleans; at most one is selected; event.type is press and target is the option key. Preserve group and keys on press; set exactly that target selected:true (already-selected press is unavailable); use a separate ordinary button without selected to submit or navigate. For progress use <progress label="进度" value={state.done} max={3} unit="题"/> (0<=value<=max<=1000000, max>0). Evidence/status text variants turn feedback into meaningful display without inventing a score. Prefer one focused interactive task at a time; reveal feedback and evidence after the learner acts, and use the requested interface language for instructions, controls and feedback while preserving target-language learning material; optionally tag text language (e.g. en, en-US, zh-Hans, zh-Hans-CN) to support reading and accessibility. scene draw={viewBox:[x,y,width,height],commands:[{kind:"rect",key?,x,y,width,height,cornerRadius?,fill?,stroke?,strokeWidth?},{kind:"circle",key?,cx,cy,r,fill?,stroke?,strokeWidth?},{kind:"line",key?,x1,y1,x2,y2,stroke?,strokeWidth?},{kind:"polygon",key?,points:[[x,y],...],fill?,stroke?,strokeWidth?},{kind:"path",key?,segments:[["M",x,y],["L",x,y],["Q",cx,cy,x,y],["C",x1,y1,x2,y2,x,y],["Z"]],fill?,stroke?,strokeWidth?},{kind:"text",key?,x,y,text,fill?}],drag?:{shapeId,label,x,y,bounds?:[x,y,width,height],disabled?}}. Paint none or hex only; no raw SVG d. Drag shapeId is an explicit shape key; bounds positive and inside viewBox. Timeline durationMs, positionMs and event.positionMs ALWAYS use integer elapsed milliseconds, not the domain unit; for domain seconds multiply by 1000 when projecting and divide by 1000 when deriving seconds from a seek. For negative domain times or discrete/abstract steps, prefer a slider in the domain unit (or use an explicit nonnegative elapsed offset); preserve initial and before-first-observation states. Never silently reinterpret the units. Reducer event.type press/input/toggle/seek/drag/pointer/reset/tick, target equals control/scene key. For input retain exact event.value on that slider; toggle exact event.checked; seek exact event.positionMs; drag exact absolute event.x/y and visibly move bound shape, keep IDs, bounds and viewBox unchanged, no undeclared clamp. Use local deterministic calculations based on state and optional data, no timers. Total compiled source must fit 12KiB (includes trusted runtime wrapper); keep authored reducer and all views concise, use shared calculations instead of repeating constants and markup, initialStateJson and optional dataJson each under 4KiB; dataJson also counts toward the 12KiB source budget. The raw guest output and canonical output each must fit 14KiB including all regions and state. Keep geometry compact: few meaningful commands, no dense sampling or duplicate labels; leave headroom for the longest valid event-driven output, not only init. No imports, React, HTML/CSS, arbitrary callbacks, files, network, timers or external access. Use bounded computations/state, shared coordinate mapping, honest assumptions. Return prose content without code. Never invent personal facts or declare saved/sent work. If unsupported, state limitation rather than fake interaction.`;

const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Independent root reducer and append-only views. Each view is compiled by
 * the existing JSX grammar and invoked in the same bounded QuickJS isolate,
 * with a detached data clone, no event, and no lexical access to live input.
 * Indirect eval here is exclusively trusted guest code; Host never evaluates
 * the strings. The existing guest verifier still authenticates the outer
 * function expression, limits execution, and checks all canonical output. */
export type ProgramRegionCompileResult={ok:true;draft:ProgramUiModelDraft}|{ok:false;code:"region_invalid_append"|"region_invalid_data"|"region_invalid_reducer"|"region_invalid_view"|"region_compiled_source_too_large";actualBytes?:number;maxBytes?:number};
const invalidAppend={ok:false,code:"region_invalid_append"} as const;
export function compileProgramUiRegionPrefix(raw:unknown):ProgramUiModelDraft|undefined{
 const result=compileProgramUiRegionPrefixResult(raw);return result.ok?result.draft:undefined;
}
export function compileProgramUiRegionPrefixResult(raw:unknown):ProgramRegionCompileResult{
 if(!Array.isArray(raw)||raw.length<1||raw.length>PROGRAM_REGION_LIMIT)return invalidAppend;
 const root=ProgramRegionRootSchema.safeParse(raw[0]);
 if(!root.success)return invalidAppend;
 let initial:unknown;
 try{initial=JSON.parse(root.data.initialStateJson);}catch{return invalidAppend;}
 if(!ProgramUiStateSchema.safeParse(initial).success)return invalidAppend;
 const dataJson=root.data.dataJson,hasData=dataJson!==undefined;
 if(hasData){
   try{if(!ProgramUiStateSchema.safeParse(JSON.parse(dataJson)).success)return {ok:false,code:"region_invalid_data"};}
   catch{return {ok:false,code:"region_invalid_data"};}
 }
 const regions=[{key:root.data.key,view:root.data.view}];
 for(const next of raw.slice(1)){
   const parsed=ProgramRegionAppendSchema.safeParse(next);
   if(!parsed.success||regions.some(r=>r.key===parsed.data.key))return invalidAppend;
   regions.push({key:parsed.data.key,view:parsed.data.view});
 }
 const reducer=compileProgramRegionFunction(root.data.reducer,"reducer",hasData);
 if(!reducer)return {ok:false,code:"region_invalid_reducer"};
 const views=regions.map(r=>compileProgramRegionFunction(r.view,"view",hasData));
 if(views.some(v=>!v))return {ok:false,code:"region_invalid_view"};
 // Plain JS views may return the exact familiar element record shape. Add
 // the compatibility projection only when the compiled root contains no JSX
 // factory calls: JSX authors retain the full existing source budget.
 // This is an optimization, not a security boundary: the normalizer always
 // runs after the guest clone and before original canonical validation.
 const compatibilitySource=/\b__bmNode\s*\(/.test(views[0]!)?"":`  function normalize(node){
   if(!node||typeof node!=="object"||arr(node))throw Error("region_view_shape");
   if(ap(has,node,["type"])||ap(has,node,["props"])){
    const t=node.type,p=node.props;
    if(typeof t!=="string"||!p||typeof p!=="object"||arr(p)||!ap(has,node,["type"])||!ap(has,node,["props"]))throw Error("region_view_shape");
    const nk=keys(node);for(let i=0;i<nk.length;i++)if(nk[i]!=="type"&&nk[i]!=="props"&&nk[i]!=="children")throw Error("region_view_shape");
    if(t!=="stack"&&t!=="grid"&&t!=="text"&&t!=="metric"&&t!=="button"&&t!=="slider"&&t!=="toggle"&&t!=="timeline"&&t!=="scene"&&t!=="progress")throw Error("region_view_shape");
    const out=make(null);out.kind=t;
    const pk=keys(p);for(let i=0;i<pk.length;i++){const k=pk[i];if(k==="kind"||k==="type"||k==="props"||k==="children"||k==="id")throw Error("region_view_shape");out[k]=p[k];}
    if(ap(has,node,["children"]))out.children=node.children;
    node=out;
   }
   if((node.kind==="stack"||node.kind==="grid")&&arr(node.children))for(let i=0;i<node.children.length;i++)node.children[i]=normalize(node.children[i]);
   return node;
  }
`;
 // Data cloning captures built-in methods before model code runs. No
 // getters, nonfinite values, toJSON hooks, prototype keys, or aliases from
 // one region may mutate live state or change a previously rendered region.
 // The authored JSON is embedded only as a quoted string, parsed in the
 // bounded guest before any model code runs. Every role gets a fresh deep
 // frozen clone; it can never write shared content or other region state.
 const dataSupport=hasData?` const shared=JSON.parse(${JSON.stringify(dataJson)}),freeze=Object.freeze;
 function readData(v=clone(shared)){
  if(v!==null&&typeof v==="object"){
   const ks=keys(v);for(let i=0;i<ks.length;i++)if(ks[i]!=="length"||!arr(v))readData(v[ks[i]]);
   freeze(v);
  }return v;
 }
`:"";
 const dataArgument=hasData?",data:readData()":"";
 const source=`function __bmRegions({state,event,env}) {
 const ap=Reflect.apply,load=(0,eval),keys=Reflect.ownKeys,desc=Object.getOwnPropertyDescriptor,proto=Object.getPrototypeOf,arr=Array.isArray,finite=Number.isFinite,make=Object.create,def=Object.defineProperty,op=Object.prototype,aprot=Array.prototype,has=Object.prototype.hasOwnProperty;
 let count=0;
 function clone(v,depth=0){
  if(++count>32768||depth>16)throw Error("region_data_budget");
  if(v===null||typeof v==="string"||typeof v==="boolean")return v;
  if(typeof v==="number"){if(!finite(v))throw Error("region_data_number");return v;}
  if(typeof v!=="object")throw Error("region_data_type");
  const a=arr(v),ks=keys(v),p=proto(v);
  if(a?p!==aprot||ks.length!==v.length+1||v.length>4096:p!==op&&p!==null||ks.length>4096)throw Error("region_data_shape");
  const out=a?[]:make(null);
  for(let i=0,j=0;i<ks.length;i++){
    const k=ks[i];if(typeof k!=="string"||k==="__proto__"||k==="constructor"||k==="prototype"||k.length>128)throw Error("region_data_key");
    if(a&&k==="length")continue;if(a&&k!==""+(j++))throw Error("region_data_index");
    const d=desc(v,k);if(!d||!d.enumerable||!ap(has,d,["value"]))throw Error("region_data_descriptor");
    def(out,k,{value:clone(d.value,depth+1),enumerable:true,writable:true,configurable:true});
  }
  return out;
 }
${dataSupport} function checkedView(v,readonly){
  const tree=clone(v);
${compatibilitySource}  function inspect(node){
   if(!node||typeof node!=="object"||arr(node))throw Error("region_view_shape");
   if(node.kind==="button"||node.kind==="slider"||node.kind==="toggle"||node.kind==="timeline"||
      node.kind==="scene"&&node.draw&&ap(has,node.draw,["drag"]))throw Error("region_append_readonly");
   if(arr(node.children))for(let i=0;i<node.children.length;i++)inspect(node.children[i]);
  }
  ${compatibilitySource?"if(readonly){inspect(tree);return tree;}return normalize(tree);":"if(readonly)inspect(tree);return tree;"}
 }
 const makeNode=load('"use strict";('+ ${JSON.stringify(programRegionFactorySource)} +')')();
 const reduce=load('"use strict";('+${JSON.stringify(reducer)}+')');
 const reduced=event.type==="init"?state:ap(reduce,undefined,[{state:clone(state),event:clone(event),env:clone(env)${dataArgument}}]);
 if(reduced===void 0)return ${JSON.stringify(PROGRAM_UI_REGION_REDUCER_UNDEFINED)};
 const next=clone(reduced);
 const children=[];
 ${views.map((v,i)=>`def(children,${i},{value:{kind:"stack",direction:"column",key:${JSON.stringify("region:"+regions[i]!.key)},children:[checkedView(ap(load('"use strict";('+${JSON.stringify(v)}+')'),undefined,[{state:clone(next),env:clone(env)${dataArgument}},makeNode()]),${i>0})]},enumerable:true,writable:true,configurable:true});`).join("\n")}
 return {state:next,tree:{kind:"stack",direction:"column",key:"bm:regions",children}};
}`;
 const manifest={coreHash:sha([root.data.runtime,root.data.initialStateJson,root.data.reducer,root.data.title??null,...(hasData?[dataJson]:[])]),regions:regions.map(r=>({key:r.key,hash:sha([r.key,r.view])}))};
 const actualBytes=Buffer.byteLength(source,"utf8");
 if(actualBytes>PROGRAM_UI_LIMITS.sourceBytes)return {ok:false,code:"region_compiled_source_too_large",actualBytes,maxBytes:PROGRAM_UI_LIMITS.sourceBytes};
 const compiled=ProgramUiTreeCompiledDraftSchema.safeParse({kind:"program",title:root.data.title,runtime:root.data.runtime,
   initialStateJson:root.data.initialStateJson,source,projection:"tree-v1",regionManifest:manifest});
 return compiled.success?{ok:true,draft:compiled.data}:invalidAppend;
}
