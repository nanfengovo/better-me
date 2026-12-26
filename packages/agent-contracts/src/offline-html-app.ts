import { z } from "zod";
import hash from "hash.js";
import { canonicalProgramUiJson } from "./program-ui-execution.js";

/** An admitted static projection is not an executable app. The original
 * source is sealed for later isolated execution, never used as a srcDoc. */
export const OFFLINE_HTML_APP_VERSION = "offline-html-app-v1" as const;
export const OFFLINE_HTML_LIMITS = Object.freeze({ sourceBytes: 48*1024, nodes: 300, depth: 16, textBytes: 24*1024, projectionBytes: 48*1024 });
const utf8 = new TextEncoder();
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const OfflineHtmlAppScopeSchema = z.object({
  artifactId:id,ownerId:id,taskId:id,turn:z.number().int().nonnegative().safe(),
  attemptId:id,revision:z.number().int().positive().safe(),
}).strict();
export type OfflineHtmlAppScope=z.infer<typeof OfflineHtmlAppScopeSchema>;
export const OfflineHtmlAppDraftSchema=z.object({
  kind:z.literal("offline_html_app"),version:z.literal(OFFLINE_HTML_APP_VERSION),
  title:z.string().trim().min(1).max(120),
  html:z.string().min(1).max(OFFLINE_HTML_LIMITS.sourceBytes).refine(s=>utf8.encode(s).length<=OFFLINE_HTML_LIMITS.sourceBytes),
}).strict();
export type OfflineHtmlAppDraft=z.infer<typeof OfflineHtmlAppDraftSchema>;

const HTML_TAGS = ["main","section","article","aside","header","footer","div","span","p","h1","h2","h3","h4","strong","em","small","code","pre","blockquote","ul","ol","li","table","caption","thead","tbody","tfoot","tr","th","td","figure","figcaption","hr","br","canvas","label","button","input","select","option","textarea"] as const;
const SVG_TAGS=["svg","g","rect","circle","ellipse","line","polyline","polygon","path","text","tspan","title","desc"] as const;
const tag = z.enum([...HTML_TAGS,...SVG_TAGS]);
export type OfflineHtmlStaticTag=z.infer<typeof tag>;
const svgTags=new Set<string>(SVG_TAGS);
const voidTags = new Set<string>(["br","hr","input"]);
const controls=new Set<string>(["button","input","select","textarea","option"]);
const atom=/^-?(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?(?:px|rem|em|%|vw|vh|fr)?$/u;
const identifier=/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;
const color=/^(?:#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|black|white|transparent|gray|grey|red|green|blue|orange|purple|navy|teal|currentColor|none)$/u;
const oneOf=(...values:string[])=>(value:string)=>values.includes(value);
const numberValue=(v:string)=>/^-?(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?$/u.test(v)&&Math.abs(Number(v))<=4096;
const lengthValue=(v:string)=>{
 if(!atom.test(v))return false;
 const cap=v.endsWith("px")?1024:v.endsWith("rem")||v.endsWith("em")?64:v.endsWith("fr")?12:v.endsWith("%")||v.endsWith("vw")||v.endsWith("vh")?100:128;
 return Math.abs(parseFloat(v))<=cap;
};
const lengths=(value:string,min=1,max=4)=>{const v=value.split(/ +/u);return v.length>=min&&v.length<=max&&v.every(lengthValue);};
const styles:Record<string,(value:string)=>boolean>={
  "color":v=>color.test(v),"background-color":v=>color.test(v),"border-color":v=>color.test(v),
  "font-family":oneOf("sans-serif","serif","monospace","system-ui"),
  "font-size":lengthValue,"font-weight":oneOf("normal","bold","400","500","600","700","800"),
  "line-height":lengthValue,"letter-spacing":lengthValue,
  "margin":v=>lengths(v),"margin-top":lengthValue,"margin-bottom":lengthValue,"margin-left":lengthValue,"margin-right":lengthValue,
  "padding":v=>lengths(v),"padding-top":lengthValue,"padding-bottom":lengthValue,"padding-left":lengthValue,"padding-right":lengthValue,
  "border-width":lengthValue,"border-style":oneOf("none","solid","dashed","dotted"),"border-radius":v=>lengths(v),
  "width":v=>v==="auto"||lengthValue(v),"height":v=>v==="auto"||lengthValue(v),
  "min-width":lengthValue,"max-width":lengthValue,"min-height":lengthValue,"max-height":lengthValue,
  "display":oneOf("block","inline","inline-block","flex","grid","inline-flex","table","none"),
  "box-sizing":oneOf("border-box","content-box"),"gap":v=>lengths(v,1,2),
  "grid-template-columns":v=>lengths(v,1,6),"grid-template-rows":v=>lengths(v,1,6),
  "flex-direction":oneOf("row","column","row-reverse","column-reverse"),"flex-wrap":oneOf("wrap","nowrap"),
  "justify-content":oneOf("start","end","center","flex-start","flex-end","space-around","space-between","space-evenly"),
  "align-items":oneOf("start","end","center","flex-start","flex-end","stretch","baseline"),
  "flex":v=>lengths(v,1,3),"text-align":oneOf("left","right","center","start","end","justify"),
  "white-space":oneOf("normal","pre","pre-wrap","nowrap"),"overflow-wrap":oneOf("normal","anywhere","break-word"),
  "overflow":oneOf("hidden","auto","scroll","visible"),"opacity":v=>numberValue(v)&&Number(v)>=0&&Number(v)<=1,
};
/** Restricted property/value grammar; not a claim that arbitrary CSS is safe.
 * No authored CSS is emitted except entries that pass this exact grammar. */
export function offlineHtmlStaticStyleAllowed(key:string,value:string){
 return Object.hasOwn(styles,key)&&value.length<=100&&styles[key]!(value);
}
function boundedSvgNumbers(value:string){
 const parts=value.match(/[+-]?(?:\d+\.?\d*|\.\d+)/gu)??[];
 return parts.length>0&&parts.length<=256&&parts.every(v=>Number.isFinite(Number(v))&&Math.abs(Number(v))<=4096);
}
const svgCoords=new Set(["x","y","x1","y1","x2","y2","cx","cy","r","rx","ry","width","height","stroke-width"]);
function staticAttrAllowed(element:OfflineHtmlStaticTag,key:string,value:string):boolean{
 if(value.length>2048)return false;
 if(key==="id")return identifier.test(value);
 if(key==="class")return value.split(" ").length<=16&&value.split(" ").every(s=>identifier.test(s));
 if(key==="title"||key==="aria-label")return value.length<=200;
 if(element==="input"&&key==="type")return ["number","range","text","checkbox","radio","color"].includes(value);
 if(["input","option"].includes(element)&&key==="value")return value.length<=200;
 if(element==="input"&&["min","max","step"].includes(key))return numberValue(value);
 if(["td","th"].includes(element)&&["colspan","rowspan"].includes(key))return /^([1-9]|1[0-2])$/u.test(value);
 if(element==="canvas"&&["height","width"].includes(key))return /^\d{1,4}$/u.test(value)&&Number(value)>0&&Number(value)<=1024;
 if(svgTags.has(element)){
   if(key==="viewBox"&&element==="svg"){const v=value.split(/ +/u);return v.length===4&&v.every(numberValue)&&Number(v[2])>0&&Number(v[3])>0;}
   if(svgCoords.has(key))return numberValue(value);
   if(["fill","stroke"].includes(key))return color.test(value);
   if(key==="points"&&["polygon","polyline"].includes(element))return /^[\d\s.,-]{1,1000}$/u.test(value)&&boundedSvgNumbers(value);
   if(key==="d"&&element==="path")return /^[MLHVCSQTAZmlhvcsqtaz\d\s.,+-]{1,1500}$/u.test(value)&&boundedSvgNumbers(value);
 }
 return false;
}
const StaticNodeSchema=z.discriminatedUnion("kind",[
 z.object({id,kind:z.literal("text"),text:z.string().max(4096)}).strict(),
 z.object({id,kind:z.literal("element"),tag,attrs:z.record(z.string().max(30),z.string()),style:z.record(z.string().max(40),z.string()),children:z.array(id).max(OFFLINE_HTML_LIMITS.nodes)}).strict(),
]);
export type OfflineHtmlStaticNode=z.infer<typeof StaticNodeSchema>;
export const OfflineHtmlStaticPreviewSchema=z.object({
 roots:z.array(id).min(1).max(OFFLINE_HTML_LIMITS.nodes),nodes:z.array(StaticNodeSchema).min(1).max(OFFLINE_HTML_LIMITS.nodes),
}).strict().superRefine((value,ctx)=>{
 const issue=(message:string)=>ctx.addIssue({code:"custom",message});
 const map=new Map(value.nodes.map(n=>[n.id,n])),seen=new Set<string>();
 if(map.size!==value.nodes.length){issue("duplicate node");return;}
 let textBytes=0;
 const pending=value.roots.map(id=>({id,depth:0,svg:false}));
 while(pending.length){
  const {id,depth,svg}=pending.pop()!,node=map.get(id);
  if(!node||seen.has(id)||depth>OFFLINE_HTML_LIMITS.depth){issue("invalid tree");return;}
  seen.add(id);
  if(node.kind==="text"){textBytes+=utf8.encode(node.text).length;continue;}
  const inSvg=svg||node.tag==="svg";
  if(svg&&!svgTags.has(node.tag)||!svg&&node.tag!=="svg"&&svgTags.has(node.tag)
    ||voidTags.has(node.tag)&&node.children.length){issue("tag context rejected");return;}
  if(Object.keys(node.attrs).length>16||Object.keys(node.style).length>24||
    Object.entries(node.attrs).some(([k,v])=>!staticAttrAllowed(node.tag,k,v))||
    Object.entries(node.style).some(([k,v])=>!offlineHtmlStaticStyleAllowed(k,v))){issue("attribute or style rejected");return;}
  for(const child of node.children)pending.push({id:child,depth:depth+1,svg:inSvg});
 }
 if(seen.size!==map.size||textBytes>OFFLINE_HTML_LIMITS.textBytes||utf8.encode(JSON.stringify(value)).length>OFFLINE_HTML_LIMITS.projectionBytes) issue("projection budget");
});
export type OfflineHtmlStaticPreview=z.infer<typeof OfflineHtmlStaticPreviewSchema>;

const ArtifactUnsignedSchema=OfflineHtmlAppScopeSchema.extend({
 version:z.literal(OFFLINE_HTML_APP_VERSION),title:OfflineHtmlAppDraftSchema.shape.title,html:OfflineHtmlAppDraftSchema.shape.html,
 staticPreview:OfflineHtmlStaticPreviewSchema,requiredIsolation:z.literal("network-and-resource-isolated-browser"),
 resources:z.tuple([]),capabilities:z.tuple([]),
}).strict();
export type OfflineHtmlUnsignedArtifact=z.infer<typeof ArtifactUnsignedSchema>;
export const OfflineHtmlAppArtifactSchema=ArtifactUnsignedSchema.extend({codeHash:digest}).strict();
export const OfflineHtmlAppReceiptSchema=OfflineHtmlAppScopeSchema.extend({
 codeHash:digest,version:z.literal(OFFLINE_HTML_APP_VERSION),status:z.literal("static_checked"),
 preview:z.literal("static_admitted"),execution:z.literal("blocked_pending_isolation"),
}).strict();
export const offlineHtmlAppDigest=(artifactWithoutCodeHash:OfflineHtmlUnsignedArtifact)=>
 hash.sha256().update(canonicalProgramUiJson([OFFLINE_HTML_APP_VERSION,artifactWithoutCodeHash])).digest("hex");
export const OfflineHtmlAppBlockSchema=z.object({
 kind:z.literal("offline_html_app"),artifact:OfflineHtmlAppArtifactSchema,receipt:OfflineHtmlAppReceiptSchema,
}).strict().refine(({artifact,receipt})=>{
 const {codeHash,...unsigned}=artifact;
 return codeHash===offlineHtmlAppDigest(unsigned)&&["artifactId","ownerId","taskId","turn","attemptId","revision","codeHash","version"].every(
   key=>artifact[key as keyof typeof artifact]===receipt[key as keyof typeof receipt]);
},"artifact identity or integrity mismatch");
export type OfflineHtmlAppBlock=z.infer<typeof OfflineHtmlAppBlockSchema>;

/** The browser receives a distinct projection contract: original HTML/CSS/
 * JavaScript source is intentionally absent. codeHash names the exact private
 * sealed artifact, sourceHash names its raw bytes, previewHash covers every
 * public field. These are integrity bindings, not an authentication token. */
const PublicPreviewUnsignedSchema=ArtifactUnsignedSchema.omit({html:true}).extend({sourceHash:digest,codeHash:digest}).strict();
export type OfflineHtmlPublicPreviewUnsigned=z.infer<typeof PublicPreviewUnsignedSchema>;
export const offlineHtmlAppPreviewDigest=(unsigned:OfflineHtmlPublicPreviewUnsigned)=>
 hash.sha256().update(canonicalProgramUiJson(["offline-html-static-preview-v1",unsigned])).digest("hex");
export const OfflineHtmlAppPreviewArtifactSchema=PublicPreviewUnsignedSchema.extend({previewHash:digest}).strict();
export const OfflineHtmlAppPreviewReceiptSchema=OfflineHtmlAppReceiptSchema.extend({previewHash:digest}).strict();
export const OfflineHtmlAppPreviewBlockSchema=z.object({
 kind:z.literal("offline_html_app"),artifact:OfflineHtmlAppPreviewArtifactSchema,receipt:OfflineHtmlAppPreviewReceiptSchema,
}).strict().refine(({artifact,receipt})=>{
 const {previewHash,...unsigned}=artifact;
 return previewHash===offlineHtmlAppPreviewDigest(unsigned)&&["artifactId","ownerId","taskId","turn","attemptId","revision","codeHash","version","previewHash"].every(
   key=>artifact[key as keyof typeof artifact]===receipt[key as keyof typeof receipt]);
},"preview identity or integrity mismatch");
export type OfflineHtmlAppPreviewBlock=z.infer<typeof OfflineHtmlAppPreviewBlockSchema>;

/** Only the typed, independent shared allowlist can enter srcDoc. It contains
 * no script, URL-bearing attribute, authored stylesheet, or external bridge.
 * The actual iframe MUST set sandbox="" (no allow-* permissions). */
export const OFFLINE_HTML_STATIC_CSP="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
const escapeHtml=(value:string)=>value.replace(/[&<>"']/gu,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function serializeOfflineHtmlStaticPreview(value:unknown):string{
 const preview=OfflineHtmlStaticPreviewSchema.parse(value),map=new Map(preview.nodes.map(node=>[node.id,node]));
 function render(id:string):string{
   const node=map.get(id)!;
   if(node.kind==="text")return escapeHtml(node.text);
   const attrs=Object.entries(node.attrs).map(([k,v])=>` ${k}="${escapeHtml(v)}"`).join("");
   const style=Object.entries(node.style).map(([k,v])=>k+":"+v).join(";");
   const base=`<${node.tag}${attrs}${style?' style="'+escapeHtml(style)+'"':""}${controls.has(node.tag)?" disabled":""}${node.tag==="svg"?' xmlns="http://www.w3.org/2000/svg"':""}>`;
   return voidTags.has(node.tag)?base:base+node.children.map(render).join("")+`</${node.tag}>`;
 }
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OFFLINE_HTML_STATIC_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0;padding:16px;font:14px/1.5 system-ui,sans-serif;color:#202124;background:#fff;overflow-wrap:anywhere}img,svg,canvas{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}button,input,select,textarea{max-width:100%}pre{white-space:pre-wrap}</style></head><body>${preview.roots.map(render).join("")}</body></html>`;
}

/** Ephemeral two-step read protocol; no source or execution API exists. A
 * discovery receipt identifies one exact live task/attempt, not a grant to
 * read another task or historical artifact. Host independently rechecks the
 * authenticated original session and running task on both reads. */
export const OfflineHtmlPreviewReadIdentitySchema=OfflineHtmlAppScopeSchema.extend({
 codeHash:digest,previewHash:digest,scopeKey:z.string().trim().min(1).max(300),
 sourceFree:z.literal(true),expiresAt:z.number().int().positive().safe(),
}).strict();
export type OfflineHtmlPreviewReadIdentity=z.infer<typeof OfflineHtmlPreviewReadIdentitySchema>;
export const OfflineHtmlPreviewDiscoverySchema=z.object({identity:OfflineHtmlPreviewReadIdentitySchema}).strict();
export const OfflineHtmlPreviewReadResponseSchema=z.object({
 block:OfflineHtmlAppPreviewBlockSchema,authority:OfflineHtmlPreviewReadIdentitySchema,
}).strict().refine(({block,authority})=>["artifactId","ownerId","taskId","turn","attemptId","revision","codeHash","previewHash"].every(
 key=>authority[key as keyof typeof authority]===block.artifact[key as keyof typeof block.artifact]&&authority[key as keyof typeof authority]===block.receipt[key as keyof typeof block.receipt]
),"preview authority mismatch");
export type OfflineHtmlPreviewReadResponse=z.infer<typeof OfflineHtmlPreviewReadResponseSchema>;
export const OfflineHtmlPreviewReadKeySchema=z.object({
 taskId:id,turn:z.number().int().positive().safe(),revision:z.number().int().positive().safe(),
 attemptId:id.optional(),artifactId:id.optional(),codeHash:digest.optional(),previewHash:digest.optional(),
}).strict().refine(key=>[key.attemptId,key.artifactId,key.codeHash,key.previewHash].every(v=>v!==undefined)||
 [key.attemptId,key.artifactId,key.codeHash,key.previewHash].every(v=>v===undefined),"exact read requires all identity fields");
export type OfflineHtmlPreviewReadKey=z.infer<typeof OfflineHtmlPreviewReadKeySchema>;
