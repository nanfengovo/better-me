import { PROGRAM_UI_LIMITS, PROGRAM_UI_GUEST_JSON_DEPTH, ProgramUiOutputSchema, type ProgramUiOutput } from "./program-ui.js";
import type { ZodIssue } from "zod";

/** A versioned author projection; this is a bounded data compiler, never an
 * evaluator. Both Host and worker call it only after the existing isolated
 * guest serializer; its output must still pass the original canonical schema. */
export class ProgramUiTreeError extends Error {
 constructor(readonly code:"program_ui_tree_shape"|"program_ui_tree_key"|"program_ui_tree_budget"|"program_ui_tree_canonical",
   readonly issues?:readonly ZodIssue[]) {super(code);}
}
const encoder=new TextEncoder();
const autoPrefix="auto:";
const controlKinds=new Set(["button","slider","toggle","timeline","scene"]);
const fail=(code:ProgramUiTreeError["code"]):never=>{throw new ProgramUiTreeError(code);};
const record=(x:unknown):Record<string,unknown>=>{
 if(!x||typeof x!=="object"||Array.isArray(x))return fail("program_ui_tree_shape");
 return x as Record<string,unknown>;
};
const declaredKey=(value:unknown,required:boolean,automatic:string):string=>{
 if(value===undefined&&!required)return automatic;
 if(typeof value!=="string"||!/^[a-zA-Z0-9:_-]{1,96}$/.test(value)||value.startsWith(autoPrefix)||["__proto__","constructor","prototype"].includes(value))return fail("program_ui_tree_key");
 return value;
};
const checkFields=(row:Record<string,unknown>,allowed:readonly string[])=>{
 if(Object.keys(row).some(key=>!allowed.includes(key)))fail("program_ui_tree_shape");
};
type RawRole="root"|"state"|"node"|"children"|"draw"|"commands"|"shape"|"rows"|"tuple"|"drag"|"leaf";
type RawEntry={value:unknown;role:RawRole;rawDepth:number;depth:number;path:(string|number)[]};
const rawKnownFields=new Set("state tree kind key id direction children columns text variant label value disabled tone min max step x y width height cx cy r x1 y1 x2 y2 fill stroke strokeWidth cornerRadius draw viewBox commands points segments durationMs positionMs drag shapeId bounds checked gap align role layout unit emphasis selected language".split(" "));
const rawArrays=new Set<RawRole>(["children","commands","rows","tuple"]);
const rawObjects=new Set<RawRole>(["root","node","draw","shape","drag"]);
const rawError=(code:"program_ui_tree_shape"|"program_ui_tree_budget",message:string,path:(string|number)[]):never=>{
 throw new ProgramUiTreeError(code,[{code:"custom",message,path}]);
};
function rawChild(entry:RawEntry,key:string,value:unknown,kind:unknown):RawEntry{
 const {role,rawDepth,depth,path}=entry;
 const next=(r:RawRole,d=depth):RawEntry=>({value,role:r,rawDepth:rawDepth+1,depth:d,
  path:r==="state"?["state"]:[...path,rawArrays.has(role)?Number(key):rawKnownFields.has(key)?key:"<field>"]});
 if(role==="state")return next("state",depth+1);
 if(role==="root"){
  if(key==="state")return next("state",0);
  if(key==="tree")return next("node",0);
  return next("leaf");
 }
 if(role==="node"){
  if(key==="children"&&(kind==="stack"||kind==="grid"))return next("children");
  if(key==="draw"&&kind==="scene")return next("draw");
 }
 if(role==="children")return next("node",depth+1);
 if(role==="draw"){
  if(key==="commands")return next("commands");
  if(key==="viewBox")return next("tuple");
  if(key==="drag")return next("drag");
 }
 if(role==="commands")return next("shape");
 if(role==="shape"&&(key==="points"&&kind==="polygon"||key==="segments"&&kind==="path"))return next("rows");
 if(role==="rows")return next("tuple");
 if(role==="drag"&&key==="bounds")return next("tuple");
 return next("leaf");
}

/** Raw tree transport contains node objects AND their children arrays as well
 * as nested scene command tuples. Applying the generic state JSON depth to
 * the complete envelope double-counts those structural layers. Validate only
 * declared structural roles here; arbitrary nested properties cannot obtain
 * the extra transport depth. Keep the guest's existing hard raw depth, all
 * plain-data/size limits and the canonical semantic/schema checks. */
function preflightTreeJson(raw:unknown):void{
 const pending:RawEntry[]=[{value:raw,role:"root",rawDepth:0,depth:0,path:[]}];
 const seen=new Set<object>();let count=0,estimated=0;
 const estimateLimit=PROGRAM_UI_LIMITS.outputBytes*4;
 while(pending.length){
  const entry=pending.pop()!;const {value:v,role,rawDepth,depth,path}=entry;
  if(++count>32768)rawError("program_ui_tree_budget","program raw data budget",path);
  if(role==="state"&&depth>PROGRAM_UI_LIMITS.depth)rawError("program_ui_tree_budget","program state depth budget",path);
  if(role==="node"&&depth>PROGRAM_UI_LIMITS.depth)rawError("program_ui_tree_budget","program tree depth budget",path);
  if(rawDepth>PROGRAM_UI_GUEST_JSON_DEPTH)rawError("program_ui_tree_budget","program raw JSON depth budget",path);
  // Structural objects/arrays must have the declared role. Only state is
  // arbitrary bounded JSON; other unlisted properties are scalar at most.
  if(rawObjects.has(role)&&(!v||typeof v!=="object"||Array.isArray(v))||
   rawArrays.has(role)&&!Array.isArray(v)||role==="leaf"&&v!==null&&typeof v==="object")
   rawError("program_ui_tree_shape","program raw JSON shape",path);
  if(v===null||typeof v==="boolean"){estimated+=5;continue;}
  if(typeof v==="number"){
   if(!Number.isFinite(v))rawError("program_ui_tree_shape","program raw JSON shape",path);
   estimated+=24;continue;
  }
  if(typeof v==="string"){
   if(v.length>8192)rawError("program_ui_tree_budget","program raw data budget",path);
   estimated+=encoder.encode(v).length+2;
   if(estimated>estimateLimit)rawError("program_ui_tree_budget","program raw data budget",path);
   continue;
  }
  if(typeof v!=="object"||!v||seen.has(v))rawError("program_ui_tree_shape","program raw JSON shape",path);
  const object=v as object;
  seen.add(object);
  const array=Array.isArray(v),proto=Object.getPrototypeOf(object);
  if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)
   rawError("program_ui_tree_shape","program raw JSON shape",path);
  if(array&&v.length>4096)rawError("program_ui_tree_budget","program raw array budget",path);
  const keys=Reflect.ownKeys(object);
  if(keys.length>4097)rawError("program_ui_tree_budget","program raw data budget",path);
  if(array&&keys.length!==v.length+1)rawError("program_ui_tree_shape","program raw JSON shape",path);
  const kind=Object.getOwnPropertyDescriptor(object,"kind")?.value;
  for(const key of keys){
   if(typeof key!=="string"||key==="__proto__"||key==="constructor"||key==="prototype"||key.length>128)
    rawError("program_ui_tree_shape","program raw JSON shape",path);
   const name=key as string;
   if(array&&name==="length")continue;
   if(array&&(!/^(0|[1-9]\d*)$/.test(name)||Number(name)>=v.length))
    rawError("program_ui_tree_shape","program raw JSON shape",path);
   const desc=Object.getOwnPropertyDescriptor(object,name);
   const child=rawChild(entry,name,desc?.value,kind);
   if(!desc?.enumerable||!("value" in desc))rawError("program_ui_tree_shape","program raw JSON shape",child.path);
   estimated+=encoder.encode(name).length+3;
   if(estimated>estimateLimit)rawError("program_ui_tree_budget","program raw data budget",child.path);
   pending.push(child);
  }
 }
 if(encoder.encode(JSON.stringify(raw)).length>PROGRAM_UI_LIMITS.outputBytes)
  rawError("program_ui_tree_budget","program raw output byte budget",[]);
}

/** Static nodes get deterministic structural IDs. Controls and all scenes
 * require explicit stable semantic keys because events target their IDs.
 * Static IDs may move with layout; they never receive user input. A drawing is
 * nested inside its scene, and shape keys are local to that scene. */
export function lowerProgramUiTree(raw:unknown):ProgramUiOutput {
 // Defense in depth for direct callers, before touching any authored fields.
 // Exact byte limit as well as node/draw budgets are still checked after lowering.
 preflightTreeJson(raw);
 const root=record(raw);checkFields(root,["state","tree"]);
 if(!Object.hasOwn(root,"state")||!Object.hasOwn(root,"tree"))return fail("program_ui_tree_shape");
 const seen=new Set<string>();const nodes:unknown[]=[];const draw:unknown[]=[];
 let visits=0,commandCount=0;
 const visit=(rawNode:unknown,path:string,depth:number):string=>{
   if(++visits>PROGRAM_UI_LIMITS.nodes||depth>PROGRAM_UI_LIMITS.depth)return fail("program_ui_tree_budget");
   const node=record(rawNode);
   if(typeof node.kind!=="string"||Object.hasOwn(node,"id"))return fail("program_ui_tree_shape");
   const {key,children,draw:sceneDraw,...props}=node;
   const id=declaredKey(key,controlKinds.has(node.kind)||node.kind==="stack"&&node.role==="choice",autoPrefix+path);
   if(seen.has(id))return fail("program_ui_tree_key");
   seen.add(id);
   if(node.kind==="stack"||node.kind==="grid"){
     if(!Array.isArray(children)||children.length>64||Object.hasOwn(node,"draw"))return fail("program_ui_tree_shape");
     const index=nodes.length;
     // Reserve parent position for deterministic pre-order output.
     nodes.push(undefined);
     const ids=children.map((child,i)=>visit(child,path+"_"+i,depth+1));
     nodes[index]={...props,id,children:ids};return id;
   }
   if(Object.hasOwn(node,"children"))return fail("program_ui_tree_shape");
   nodes.push({...props,id});
   if(node.kind!=="scene"){
     if(Object.hasOwn(node,"draw"))return fail("program_ui_tree_shape");
     return id;
   }
   if(draw.length>=16)return fail("program_ui_tree_budget");
   const d=record(sceneDraw);checkFields(d,["viewBox","commands","drag"]);
   if(!Array.isArray(d.commands)||(commandCount+=d.commands.length)>PROGRAM_UI_LIMITS.commands)return fail("program_ui_tree_budget");
   const keys=new Set<string>();
   const commands=d.commands.map((rawShape,index)=>{
     const shape=record(rawShape);
     if(Object.hasOwn(shape,"id"))return fail("program_ui_tree_shape");
     const {key,...rest}=shape;
     const shapeId=declaredKey(key,false,autoPrefix+index);
     if(keys.has(shapeId))return fail("program_ui_tree_key");
     keys.add(shapeId);
     return {...rest,id:shapeId};
   });
   if(Object.hasOwn(d,"drag")){
     const drag=record(d.drag);
     // A drag target must bind an explicit semantic shape key, never an
     // index-generated identity that could redirect after layout changes.
     declaredKey(drag.shapeId,true,"");
   }
   draw.push({...d,commands,sceneId:id});
   return id;
 };
 const id=visit(root.tree,"0",0);
 const canonical=ProgramUiOutputSchema.safeParse({state:root.state,view:{root:id,nodes},draw});
 if(!canonical.success)throw new ProgramUiTreeError("program_ui_tree_canonical",canonical.error.issues);
 return canonical.data;
}
