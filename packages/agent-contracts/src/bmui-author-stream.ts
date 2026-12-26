import hash from "hash.js";
import { PROGRAM_UI_LIMITS, ProgramUiOutputSchema, type ProgramUiNode, type ProgramUiOutput } from "./program-ui.js";

/** Static author-flow foundation, not MDX, an authority receipt, or a JS compiler. */
export const BMUI_GRAMMAR_VERSION="bm-iu/0.1" as const;
export const BMUI_CATALOG_VERSION="bm-native-static/0.1" as const;
/** Exact serialised static projection digest used by execution SSE only. */
export const bmuiStaticProjectionDigest=(projection:ProgramUiOutput):string=>hash.sha256().update(JSON.stringify(projection)).digest("hex");
const limits={streamChars:256_000,unitChars:32_768,units:16,tokenChars:16_384,markdownLine:4096} as const;
export type BmuiAuthorScope={
 source:"model-presentation";
 grammarVersion:typeof BMUI_GRAMMAR_VERSION;
 catalogVersion:typeof BMUI_CATALOG_VERSION;
 responseId:string;
 surfaceId:string;
};
type Reason="syntax"|"unknown_tag"|"invalid_prop"|"duplicate_key"|"tree_budget"|"invalid_projection"|"truncated"|"logic_not_supported"|"stream_budget";
type UpdateBase={
 kind:"unit"|"stream_error";
 unitId:string;
 revision:number;
 responseId:string;
 surfaceId:string;
 grammarVersion:typeof BMUI_GRAMMAR_VERSION;
 catalogVersion:typeof BMUI_CATALOG_VERSION;
};
type UpdatePayload=(
 {status:"declared";projection?:undefined;reason?:undefined}|
 {status:"preview"|"sealed";projection:ProgramUiOutput;reason?:undefined}|
 {status:"degraded";projection?:undefined;reason:Reason}
);
export type BmuiAuthorUpdate=UpdateBase&UpdatePayload;

type Tag="Stack"|"Grid"|"Heading"|"Text"|"Metric";
type ContainerTag="Stack"|"Grid";
type Token={tag:Tag;closing:boolean;selfClosing:boolean;props:Map<string,string|number>};
const isTag=(tag:string):tag is Tag=>["Stack","Grid","Heading","Text","Metric"].includes(tag);
const safeKey=/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const id=/^[A-Za-z0-9:_-]{1,96}$/u;
const unsafeKey=(key:string)=>["__proto__","constructor","prototype"].includes(key);
const badString=(value:string):boolean=>{
 for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);if(c<32||c===127)return true;}
 return false;
};
const whitespace=/\s/u;
const isContainer=(tag:Tag):tag is ContainerTag=>tag==="Stack"||tag==="Grid";

type ParsedTag={token:Token}|{reason:Reason};

/** Deliberately narrow literal grammar. No expressions, spreads, event props,
 * entities, comments, raw HTML, dynamic component names, or implicit JS. */
function parseTag(raw:string):ParsedTag {
 const match=/^<(\/?)([A-Za-z][A-Za-z0-9]*)/u.exec(raw);
 if(!match)return {reason:"syntax"};
 const name=match[2]!;
 if(!isTag(name))return {reason:"unknown_tag"};
 const closing=match[1]==="/";
 const props=new Map<string,string|number>();
 let cursor=match[0].length;
 while(cursor<raw.length){
  const beforeWhitespace=cursor;
  while(cursor<raw.length&&whitespace.test(raw[cursor]!))cursor++;
  const remaining=raw.slice(cursor);
  if(remaining===">"||remaining==="/>"){
   if(closing&&(props.size||remaining!==">"))return {reason:"syntax"};
   return {token:{tag:name,closing,selfClosing:remaining==="/>",props}};
  }
  if(closing||cursor===beforeWhitespace)return {reason:"syntax"};
  const property=/^[A-Za-z][A-Za-z0-9]*/u.exec(remaining)?.[0];
  if(!property||props.has(property))return {reason:"invalid_prop"};
  cursor+=property.length;
  while(cursor<raw.length&&whitespace.test(raw[cursor]!))cursor++;
  if(raw[cursor++]!=="=")return {reason:"invalid_prop"};
  while(cursor<raw.length&&whitespace.test(raw[cursor]!))cursor++;
  // Quoted values use JSON string syntax, which is unambiguous across chunks.
  if(raw[cursor]==='"'){
   const start=cursor++;
   let escaped=false;
   while(cursor<raw.length){
    const char=raw[cursor++]!;
    if(escaped){escaped=false;continue;}
    if(char==="\\"){escaped=true;continue;}
    if(char==='"')break;
   }
   try{
    const value:unknown=JSON.parse(raw.slice(start,cursor));
    if(typeof value!=="string"||value.length>4096||badString(value))return {reason:"invalid_prop"};
    props.set(property,value);
   }catch{return {reason:"invalid_prop"};}
  }else{
   const number=/^\{(-?(?:0|[1-9]\d*)(?:\.\d+)?)\}/u.exec(raw.slice(cursor));
   if(!number)return {reason:"invalid_prop"};
   const value=Number(number[1]);
   if(!Number.isFinite(value))return {reason:"invalid_prop"};
   props.set(property,value);
   cursor+=number[0].length;
  }
 }
 return {reason:"syntax"};
}

function toNode(token:Token,nodeId:string):ProgramUiNode|undefined {
 const props=token.props;
 const get=(key:string)=>props.get(key);
 const string=(key:string):string|undefined=>typeof get(key)==="string"?get(key) as string:undefined;
 const allowed=(...keys:string[])=>[...props.keys()].every(key=>key==="key"||keys.includes(key));
 switch(token.tag){
  case "Stack":{
   const direction=hasProp(props,"direction")?string("direction"):"column";
   if(!allowed("direction")||(direction!=="row"&&direction!=="column"))return;
   return {id:nodeId,kind:"stack",direction,children:[]};
  }
  case "Grid":{
   const columns=hasProp(props,"columns")?get("columns"):2;
   if(!allowed("columns")||typeof columns!=="number"||!Number.isInteger(columns)||columns<1||columns>6)return;
   return {id:nodeId,kind:"grid",columns,children:[]};
  }
  case "Heading":
  case "Text":{
   const text=string("text");
   const variant=token.tag==="Heading"?"heading":hasProp(props,"variant")?string("variant"):"body";
   if(!allowed(...(token.tag==="Heading"?["text"]:["text","variant"]))||text===undefined||
    (variant!=="heading"&&variant!=="body"&&variant!=="caption"))return;
   return {id:nodeId,kind:"text",text,variant};
  }
  case "Metric":{
   const label=string("label"),value=get("value");
   if(!allowed("label","value")||label===undefined||!label.length||label.length>250||
    (typeof value!=="string"&&typeof value!=="number"))return;
   return {id:nodeId,kind:"metric",label,value:String(value)};
  }
 }
}
const hasProp=(props:Map<string,unknown>,key:string)=>props.has(key);

/** One pass token scanner. Only complete, literal, schema-checked start tags
 * reach a preview. The implicit closure belongs to the projection, not source. */
class StaticView {
 reason:Reason|undefined;
 root:string|undefined;
 private offset=0;
 private token="";
 private tokenOffset=0;
 private quoted=false;
 private escaped=false;
 private nodes:ProgramUiNode[]=[];
 private stack:Array<{tag:ContainerTag;node:Extract<ProgramUiNode,{kind:"grid"|"stack"}>}>=[];
 private keys=new Set<string>();
 private dirty=false;

 push(char:string):void {
  if(this.reason)return;
  const position=this.offset++;
  if(this.offset>limits.unitChars){this.fail("tree_budget");return;}
  if(!this.token){
   if(whitespace.test(char))return;
   if(char!=="<"){this.fail("syntax");return;}
   this.token=char;this.tokenOffset=position;return;
  }
  this.token+=char;
  if(this.token.length>limits.tokenChars){this.fail("tree_budget");return;}
  if(this.quoted){
   if(this.escaped){this.escaped=false;return;}
   if(char==="\\"){this.escaped=true;return;}
   if(char==='"')this.quoted=false;
   return;
  }
  if(char==='"'){this.quoted=true;return;}
  if(char==="<"){this.fail("syntax");return;}
  if(char!==">")return;
  const parsed=parseTag(this.token);
  this.token="";
  if("reason" in parsed){this.fail(parsed.reason);return;}
  this.accept(parsed.token);
 }

 private accept(token:Token):void {
  if(token.closing){
   if(this.stack.at(-1)?.tag!==token.tag){this.fail("syntax");return;}
   this.stack.pop();return;
  }
  if(!isContainer(token.tag)&&!token.selfClosing){this.fail("syntax");return;}
  if(this.root&&!this.stack.length){this.fail("syntax");return;}
  if(this.nodes.length>=PROGRAM_UI_LIMITS.nodes||this.stack.length>PROGRAM_UI_LIMITS.depth){this.fail("tree_budget");return;}
  const key=token.props.get("key");
  // Only explicitly keyed nodes may claim identity across reordering. Unkeyed
  // IDs are lexical offsets: stable across append-only chunks of this unit.
  if(token.props.has("key")&&(typeof key!=="string"||key.length>48||!safeKey.test(key)||unsafeKey(key))){this.fail("invalid_prop");return;}
  const nodeId=typeof key==="string"?"k:"+key.replaceAll(".",":"):"n:"+this.tokenOffset;
  if(this.keys.has(nodeId)){this.fail("duplicate_key");return;}
  const node=toNode(token,nodeId);
  if(!node){this.fail("invalid_prop");return;}
  const parent=this.stack.at(-1)?.node;
  if(parent&&parent.children.length>=64){this.fail("tree_budget");return;}
  this.keys.add(nodeId);
  this.nodes.push(node);
  if(parent)parent.children.push(nodeId);
  else this.root=nodeId;
  if(isContainer(token.tag)&&(node.kind==="grid"||node.kind==="stack")&&!token.selfClosing)this.stack.push({tag:token.tag,node});
  this.dirty=true;
 }

 private fail(reason:Reason):void{this.reason=reason;this.token="";this.nodes=[];this.stack=[];this.keys.clear();this.root=undefined;this.dirty=false;}
 projection(seal=false):ProgramUiOutput|undefined {
  if(this.reason||(!seal&&!this.dirty))return;
  if(seal&&(this.token||this.stack.length||!this.root)){this.fail("truncated");return;}
  if(!this.root)return;
  // Schema parse creates an independent snapshot. Prior previews cannot see
  // child array mutations made by later chunks. A renderer must use text-only
  // native components, never HTML interpretation of these string values.
  const result=ProgramUiOutputSchema.safeParse({state:null,view:{root:this.root,nodes:this.nodes},draw:[]});
  if(!result.success){this.fail("invalid_projection");return;}
  this.dirty=false;
  return result.data;
 }
}

type Unit={id:string;view?:StaticView;logic:boolean;rev:number;degraded:boolean};
type OrdinaryFence={marker:"\x60"|"~";length:number};
const openingFence=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/u;
const viewFence="\x60\x60\x60bmui-view";
const logicFence="\x60\x60\x60bmui-js";
const unitEnd=/^`{3}[ \t]*\r?$/u;

/**
 * Incremental mixed-author front end. Caller must provide a dedicated Host-
 * authorized model presentation stream, not generic Markdown/user/tool text.
 * No source is emitted or evaluated. "sealed" means this *static unit* has an
 * explicit closing fence and complete validated tree; it is not task commit,
 * authorization, durable publication or a program execution receipt.
 *
 * Feed ordered, append-only deltas. Consumers must revoke the same unit on
 * degraded, and separately enforce task/attempt/owner authority and final seal.
 * One latest projection per affected unit per push gives caller backpressure
 * and coalescing seams; intermediate tags are scanned exactly once. A stream
 * error makes the entire stream ineligible for final authority promotion.
 */
export class BmuiAuthorStream{
 private readonly scope:BmuiAuthorScope;
 private total=0;
 private unitCount=0;
 private unit:Unit|undefined;
 private ordinary:OrdinaryFence|undefined;
 private ended=false;
 private line="";
 private lineOverflow=false;
 private viewLine:"pending"|"content"="pending";
 private updates=new Map<string,BmuiAuthorUpdate>();

 constructor(scope:BmuiAuthorScope){
  if(scope.source!=="model-presentation"||scope.grammarVersion!==BMUI_GRAMMAR_VERSION||scope.catalogVersion!==BMUI_CATALOG_VERSION||
    !id.test(scope.responseId)||!id.test(scope.surfaceId)||unsafeKey(scope.responseId)||unsafeKey(scope.surfaceId))throw new Error("BMUI_author_scope_invalid");
  this.scope={...scope};
 }
 push(delta:string):BmuiAuthorUpdate[]{
  if(this.ended||!delta)return [];
  this.updates.clear();
  if(this.total+delta.length>limits.streamChars){this.failStream();return this.drain();}
  this.total+=delta.length;
  // Code-unit iteration keeps lexical IDs invariant when chunks split a
  // surrogate pair. Whole JSON strings are parsed only after complete tags.
  for(let i=0;i<delta.length&&!this.ended;i++)this.char(delta[i]!);
  if(!this.ended)this.emitProjection();
  return this.drain();
 }
 /** Drop the unfinished stream and all retained parsing state on revocation. */
 abort():void{
  this.ended=true;this.unit=undefined;this.ordinary=undefined;
  this.line="";this.lineOverflow=false;this.updates.clear();
 }
 finish():BmuiAuthorUpdate[]{
  if(this.ended)return [];
  this.updates.clear();
  if(this.line.length||this.lineOverflow||this.viewLine==="content")this.endLine(false);
  if(this.unit&&!this.unit.degraded)this.degrade(this.unit,"truncated");
  this.unit=undefined;this.ended=true;
  return this.drain();
 }

 private char(c:string):void{
  if(c==="\n"){this.endLine(true);return;}
  if(this.unit){
   // At column zero only backticks can start the closing fence. Everything
   // else can be scanned immediately, even before the line/parent closes.
   if(this.viewLine==="pending"&&!this.line.length&&c!=="`")this.viewLine="content";
   if(this.viewLine==="content"){
    this.unit.view?.push(c);
    this.checkFailure();
   }else this.append(c);
   return;
  }
  this.append(c);
 }
 private append(c:string):void{
  if(this.lineOverflow)return;
  if(this.line.length>=limits.markdownLine){this.lineOverflow=true;return;}
  this.line+=c;
 }
 private endLine(newline:boolean):void{
  const line=this.line;
  const overflow=this.lineOverflow;
  if(this.unit){
   if(this.viewLine==="pending"&&!overflow&&unitEnd.test(line)){
    this.sealUnit();
   }else if(!this.unit.logic&&!this.unit.degraded){
    if(overflow){this.degrade(this.unit,"tree_budget");}
    else{
     if(this.viewLine==="pending")for(let i=0;i<line.length;i++)this.unit.view?.push(line[i]!);
     if(newline)this.unit.view?.push("\n");
     this.checkFailure();
    }
   }
  }else if(!overflow)this.markdownLine(line);
  else if(/^ {0,3}(?:`{3,}|~{3,})/u.test(line))this.failStream(); // bounded fence ambiguity must never reopen nested code
  this.line="";this.lineOverflow=false;this.viewLine="pending";
 }
 private markdownLine(line:string):void{
  const fence=openingFence.exec(line);
  if(!fence)return;
  const marker=fence[1]![0] as OrdinaryFence["marker"];
  const length=fence[1]!.length;
  const info=fence[2]!.trim();
  if(this.ordinary){
   if(marker===this.ordinary.marker&&length>=this.ordinary.length&&!info)this.ordinary=undefined;
   return;
  }
  const normalized=line.replace(/\r$/u,"").trimEnd();
  if(normalized===viewFence||normalized===logicFence){
   if(this.unitCount>=limits.units){this.failStream();return;}
   const logic=normalized===logicFence;
   this.unit={id:"unit-"+(++this.unitCount),logic,view:logic?undefined:new StaticView(),rev:0,degraded:false};
   this.emit(this.unit,{status:"declared"});
   return;
  }
  this.ordinary={marker,length};
 }

 private checkFailure():void{
  if(this.unit?.view?.reason&&!this.unit.degraded)this.degrade(this.unit,this.unit.view.reason);
 }
 private emitProjection():void{
  const unit=this.unit;
  if(!unit||unit.degraded||!unit.view)return;
  const projection=unit.view.projection();
  this.checkFailure();
  if(projection&&!unit.degraded)this.emit(unit,{status:"preview",projection});
 }
 private sealUnit():void{
  const unit=this.unit;
  if(!unit)return;
  if(!unit.degraded){
   if(unit.logic)this.degrade(unit,"logic_not_supported");
   else{
    const projection=unit.view?.projection(true);
    if(projection)this.emit(unit,{status:"sealed",projection});
    else this.degrade(unit,unit.view?.reason??"truncated");
   }
  }
  this.unit=undefined;
 }
 private degrade(unit:Unit,reason:Reason):void{
  unit.degraded=true;
  unit.view=undefined;
  this.emit(unit,{status:"degraded",reason});
 }
 private failStream():void{
  if(this.unit&&!this.unit.degraded)this.degrade(this.unit,"stream_budget");
  this.unit=undefined;this.line="";this.ended=true;
  this.updates.set("$stream",{...this.base("$stream",1),kind:"stream_error",status:"degraded",reason:"stream_budget"});
 }
 private base(unitId:string,revision:number):UpdateBase{
  const {responseId,surfaceId,grammarVersion,catalogVersion}=this.scope;
  return {kind:"unit",unitId,revision,responseId,surfaceId,grammarVersion,catalogVersion};
 }
 private emit(unit:Unit,update:UpdatePayload):void{
  this.updates.set(unit.id,{...this.base(unit.id,++unit.rev),...update});
 }
 private drain():BmuiAuthorUpdate[]{return [...this.updates.values()];}
}
