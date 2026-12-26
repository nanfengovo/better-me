import {SaxesParser} from "saxes";
import {createHash} from "node:crypto";
import {
 OFFLINE_HTML_APP_VERSION, OFFLINE_HTML_LIMITS, OfflineHtmlAppBlockSchema, OfflineHtmlAppDraftSchema,
 OfflineHtmlAppPreviewBlockSchema, offlineHtmlAppPreviewDigest,
 OfflineHtmlAppScopeSchema, OfflineHtmlStaticPreviewSchema, offlineHtmlAppDigest, offlineHtmlStaticStyleAllowed,
 type OfflineHtmlAppBlock, type OfflineHtmlAppScope, type OfflineHtmlStaticNode, type OfflineHtmlAppPreviewBlock,
 type OfflineHtmlStaticPreview, type OfflineHtmlStaticTag, type ConversationTask,
} from "@better-me/agent-contracts";
import {isExplicitSourceFreeReply} from "../kernel/presentation-coverage.js";

export class OfflineHtmlAdmissionError extends Error{
 constructor(readonly code:string){super(code);this.name="OfflineHtmlAdmissionError";}
}
function fail(code:string):never{throw new OfflineHtmlAdmissionError(code);}
/** Supplied by the trusted Host control plane, never copied from model JSON
 * or an HTTP request. No route currently exposes this candidate admission. */
export interface OfflineHtmlAdmissionAuthority extends OfflineHtmlAppScope{
 localDevOptIn:boolean;
 sourceFree:boolean;
 assertCurrent:()=>void;
}
type Style=Record<string,string>;
function declarations(raw:string):Style{
 if(raw.length>2000)fail("offline_html_style_budget");
 const entries=Object.create(null) as Style;
 for(const item of raw.split(";")){
   const trimmed=item.trim();if(!trimmed)continue;
   const colon=trimmed.indexOf(":");if(colon<=0)fail("offline_html_style_rejected");
   const key=trimmed.slice(0,colon).trim(),value=trimmed.slice(colon+1).trim().replace(/\s+/gu," ");
   if(!offlineHtmlStaticStyleAllowed(key,value))fail("offline_html_style_rejected");
   entries[key]=value;
 }
 return entries;
}
interface Rule{selector:string;style:Style;specificity:number;order:number}
/** A deliberately small CSS profile, NOT a general CSS sanitizer. Only exact
 * simple selectors and independently schema-validated declarations are kept.
 * Unsupported grammar (imports, escapes, comments, media, pseudo selectors,
 * URL functions, nested rules) is rejected, not silently passed through.
 * Nothing from a raw stylesheet is assigned to a browser document. */
function rulesFrom(raw:string):Rule[]{
 if(raw.length>8000)fail("offline_html_style_budget");
 const out:Rule[]=[];
 let cursor=0;
 while(raw.slice(cursor).trim()){
   const begin=raw.indexOf("{",cursor),end=raw.indexOf("}",begin+1);
   if(begin<cursor||end<begin)fail("offline_html_style_rejected");
   const selectors=raw.slice(cursor,begin).trim().split(",").map(v=>v.trim());
   if(!selectors.length||selectors.length>8||selectors.some(v=>! /^(?:[a-z][a-z0-9-]{0,30}|[.#][A-Za-z_][A-Za-z0-9_-]{0,63})$/u.test(v)))fail("offline_html_style_rejected");
   const style=declarations(raw.slice(begin+1,end));
   for(const selector of selectors){
     if(out.length>=100)fail("offline_html_style_budget");
     out.push({selector,style,specificity:selector[0]==="#"?2:selector[0]==="."?1:0,order:out.length});
   }
   cursor=end+1;
 }
 return out;
}
type Frame={name:string;role:"html"|"head"|"body"|"element"|"style"|"script"|"title"|"meta";node?:Extract<OfflineHtmlStaticNode,{kind:"element"}>;text?:string};
function parseStaticProjection(source:string):OfflineHtmlStaticPreview{
 const nodes:OfflineHtmlStaticNode[]=[],roots:string[]=[],stack:Frame[]=[],styleRules:Rule[]=[];
 let sawHtml=false,sawHead=false,sawBody=false,sawDoctype=false,count=0;
 const parent=()=>stack.at(-1);
 const emptyAttrs=(attrs:Record<string,string>)=>{if(Object.keys(attrs).length)fail("offline_html_attribute_rejected");};
 function append(node:OfflineHtmlStaticNode){
   if(nodes.length>=OFFLINE_HTML_LIMITS.nodes)fail("offline_html_projection_budget");
   const owner=parent()?.node;
   if(owner)owner.children.push(node.id);else roots.push(node.id);
   nodes.push(node);
 }
 const parser=new SaxesParser();
 parser.on("error",()=>fail("offline_html_not_well_formed"));
 parser.on("doctype",value=>{
   if(sawDoctype||sawHtml||value.trim().toLowerCase()!=="html")fail("offline_html_doctype_rejected");
   sawDoctype=true;
 });
 parser.on("processinginstruction",()=>fail("offline_html_processing_instruction_rejected"));
 parser.on("xmldecl",()=>fail("offline_html_xml_declaration_rejected"));
 parser.on("opentag",tag=>{
   if(++count>OFFLINE_HTML_LIMITS.nodes+16||stack.length>OFFLINE_HTML_LIMITS.depth+3)fail("offline_html_projection_budget");
   const attrs=Object.assign(Object.create(null),tag.attributes) as Record<string,string>,name=tag.name;
   if(!/^[a-z][a-zA-Z0-9]*$/u.test(name))fail("offline_html_tag_rejected");
   const p=parent();
   if(!p){
     if(sawHtml||name!=="html")fail("offline_html_document_required");
     if(Object.keys(attrs).some(k=>k!=="lang"&&k!=="xmlns")||attrs.lang&&!/^[a-zA-Z]{2,8}(?:-[a-zA-Z]{2,8})?$/u.test(attrs.lang)||attrs.xmlns&&attrs.xmlns!=="http://www.w3.org/1999/xhtml")fail("offline_html_attribute_rejected");
     sawHtml=true;stack.push({name,role:"html"});return;
   }
   if(p.role==="html"){
     if(name==="head"&&!sawHead&&!sawBody){emptyAttrs(attrs);sawHead=true;stack.push({name,role:"head"});return;}
     if(name==="body"&&!sawBody){
       sawBody=true;
       const style=declarations(attrs.style??"");delete attrs.style;
       const node={id:"node_"+nodes.length,kind:"element" as const,tag:"div" as const,attrs,style,children:[]};
       append(node);stack.push({name,role:"body",node});return;
     }
     fail("offline_html_document_structure");
   }
   if(["style","script","title","meta"].includes(p.role))fail("offline_html_document_structure");
   if(name==="script"){
     if(Object.keys(attrs).some(k=>k!=="type")||attrs.type&&attrs.type!=="text/javascript")fail("offline_html_script_attribute_rejected");
     // Source is sealed in the artifact, never compiled, evaluated or copied
     // into the static projection. Dynamic source is NOT deemed network-safe.
     stack.push({name,role:"script",text:""});return;
   }
   if(name==="style"){emptyAttrs(attrs);stack.push({name,role:"style",text:""});return;}
   if(p.role==="head"){
     if(name==="title"){emptyAttrs(attrs);stack.push({name,role:"title",text:""});return;}
     if(name==="meta"&&Object.keys(attrs).length===1&&attrs.charset?.toLowerCase()==="utf-8"){stack.push({name,role:"meta"});return;}
     fail("offline_html_head_tag_rejected");
   }
   if(name==="svg"&&attrs.xmlns==="http://www.w3.org/2000/svg")delete attrs.xmlns;
   const style=declarations(attrs.style??"");delete attrs.style;
   // The shared preview schema checks every tag, attribute, style, tree edge,
   // SVG context, depth and byte budget. Never pass through unknown HTML.
   const node={id:"node_"+nodes.length,kind:"element" as const,tag:name as OfflineHtmlStaticTag,attrs,style,children:[]};
   append(node);stack.push({name,role:"element",node});
 });
 function text(value:string){
   const frame=parent();
   if(!frame||frame.role==="html"||frame.role==="head"||frame.role==="meta"){
     if(value.trim())fail("offline_html_document_structure");return;
   }
   if(frame.role==="script"||frame.role==="style"||frame.role==="title"){
     frame.text=(frame.text??"")+value;
     if(frame.text.length>OFFLINE_HTML_LIMITS.sourceBytes)fail("offline_html_source_budget");
     return;
   }
   if(!value.trim()&&frame.name!=="pre"&&frame.name!=="code"&&frame.name!=="textarea"){
     if(!value||/[\r\n\t]/u.test(value))return; // discard indentation, preserve actual word separation
     value=" ";
   }
   append({id:"node_"+nodes.length,kind:"text",text:value});
 }
 parser.on("text",text);
 parser.on("cdata",text);
 parser.on("closetag",tag=>{
   const frame=stack.pop();
   if(!frame||frame.name!==tag.name)fail("offline_html_document_structure");
   if(frame.role==="style"){
     for(const rule of rulesFrom(frame.text??""))styleRules.push({...rule,order:styleRules.length});
     if(styleRules.length>100)fail("offline_html_style_budget");
   }
 });
 // XML requires uppercase DOCTYPE. Normalize only the exact plain HTML
 // declaration at the start; never normalize or accept external/internal DTDs.
 const normalized=source.replace(/^(\s*)<!doctype html>/iu,"$1<!DOCTYPE html>");
 try{parser.write(normalized).close();}
 catch(error){if(error instanceof OfflineHtmlAdmissionError)throw error;fail("offline_html_not_well_formed");}
 if(!sawHtml||!sawBody||stack.length||!roots.length)fail("offline_html_document_required");
 // Resolve a tiny selector subset against the trusted flat projection; no
 // authored rule text survives. Inline values take precedence.
 const ordered=styleRules.sort((a,b)=>a.specificity-b.specificity||a.order-b.order);
 const bodyId=roots[0];
 for(const node of nodes){
   if(node.kind!=="element")continue;
   const style=Object.create(null) as Style;
   for(const rule of ordered){
     const k=rule.selector;
     if(k[0]==="#"?node.attrs.id===k.slice(1):k[0]==="."?node.attrs.class?.split(" ").includes(k.slice(1)):node.tag===k||node.id===bodyId&&k==="body")
       Object.assign(style,rule.style);
   }
   Object.assign(style,node.style);node.style=style;
 }
 const parsed=OfflineHtmlStaticPreviewSchema.safeParse({nodes,roots});
 if(!parsed.success)fail("offline_html_static_projection_rejected");
 return parsed.data;
}
/** This seals a bounded candidate only after static projection admission.
 * No untrusted JS can execute here, and there is no execution grant. An opaque
 * iframe + CSP cannot prove self-navigation/WebRTC/CPU or memory containment
 * for arbitrary JS; those must be independently verified before activation. */
export function admitOfflineHtmlApp(raw:unknown,authority?:OfflineHtmlAdmissionAuthority):OfflineHtmlAppBlock{
 if(!authority||authority.localDevOptIn!==true||authority.sourceFree!==true||typeof authority.assertCurrent!=="function")fail("offline_html_admission_disabled");
 authority.assertCurrent();
 const {artifactId,ownerId,taskId,turn,attemptId,revision}=authority;
 const scope=OfflineHtmlAppScopeSchema.safeParse({artifactId,ownerId,taskId,turn,attemptId,revision});
 if(!scope.success)fail("offline_html_scope_invalid");
 const parsed=OfflineHtmlAppDraftSchema.safeParse(raw);
 if(!parsed.success)fail("offline_html_draft_invalid");
 const {title,html}=parsed.data;
 const staticPreview=parseStaticProjection(html);
 authority.assertCurrent();
 const unsigned={...scope.data,version:OFFLINE_HTML_APP_VERSION,title,html,staticPreview,requiredIsolation:"network-and-resource-isolated-browser" as const,resources:[] as [],capabilities:[] as []};
 const codeHash=offlineHtmlAppDigest(unsigned);
 return OfflineHtmlAppBlockSchema.parse({kind:"offline_html_app",artifact:{...unsigned,codeHash},receipt:{
   ...scope.data,version:OFFLINE_HTML_APP_VERSION,codeHash,status:"static_checked",preview:"static_admitted",execution:"blocked_pending_isolation",
 }});
}

/** Task-aware entry for a future trusted presentation acceptance path. It
 * checks ORIGINAL task metadata, not a model-supplied flag or a projected
 * copy with private context removed. The caller still owns live attempt/lease
 * validation and must not use this helper for ordinary chat text. */
export function admitOfflineHtmlAppForTask(raw:unknown,task:ConversationTask,options:{
 localDevOptIn:boolean;attemptId:string;blockIndex:number;assertCurrent:()=>void;
}):OfflineHtmlAppBlock{
 if(options.localDevOptIn!==true||task.kind!=="free_chat"||task.status!=="running"||!isExplicitSourceFreeReply(task)
   ||!Number.isSafeInteger(options.blockIndex)||options.blockIndex<0||options.blockIndex>=6)fail("offline_html_admission_disabled");
 return admitOfflineHtmlApp(raw,{
   artifactId:"offline-app:"+task.id+":"+task.turn+":"+options.blockIndex,ownerId:task.ownerId,taskId:task.id,
   turn:task.turn,attemptId:options.attemptId,revision:task.revision,localDevOptIn:true,sourceFree:true,
   assertCurrent:options.assertCurrent,
 });
}

/** The only distributable representation. Do not serialize the private block
 * into ReplyDocument, AG-UI, a tool receipt or a browser HTTP response. An
 * exact authenticated task lease must be established by the caller first. */
export function createOfflineHtmlAppPreview(privateBlock:unknown,authority?:{
 expectedScope:OfflineHtmlAppScope;assertCurrent:()=>void;
}):OfflineHtmlAppPreviewBlock{
 if(!authority||typeof authority.assertCurrent!=="function")fail("offline_html_projection_authorization_required");
 authority.assertCurrent();
 const scope=OfflineHtmlAppScopeSchema.parse(authority.expectedScope);
 const block=OfflineHtmlAppBlockSchema.parse(privateBlock);
 if(!(["artifactId","ownerId","taskId","turn","attemptId","revision"] as const).every(key=>scope[key]===block.artifact[key]))
   fail("offline_html_projection_scope_changed");
 const {html,...safe}=block.artifact;
 const unsigned={...safe,sourceHash:createHash("sha256").update(html,"utf8").digest("hex")};
 const previewHash=offlineHtmlAppPreviewDigest(unsigned);
 authority.assertCurrent();
 return OfflineHtmlAppPreviewBlockSchema.parse({kind:block.kind,artifact:{...unsigned,previewHash},receipt:{...block.receipt,previewHash}});
}
