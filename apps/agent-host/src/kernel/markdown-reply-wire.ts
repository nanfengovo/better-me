import {expandResponseControl,hasInvalidProseControl,type ResponseControlContext} from "./response-controls.js";
import {scanInteractiveUiMarkdown,transpileInteractiveJsx,validateInteractiveHtmlApp,isInteractiveUiFenceLang,isInteractiveHtmlFenceLang} from "@better-me/agent-contracts";
import {hasUnverifiedPlainReplyAuthorityClaim,PlainChatReplySchema} from "./model-protocol.js";
import {ReplyDocumentValidationError} from "./reply-document-acceptance.js";

/** Strip leading closed `<think>...</think>` blocks and Gemma 4 `<channel|>`
 * thought-channel drafts before the first code fence. Never strips unclosed
 * `<think>` tags or arbitrary HTML tags such as `<script>`. */
export function stripLeadingMarkdownReasoning(raw:string):string{
 let s=raw.trimStart();
 while(/^<think>[\s\S]*?<\/think>/iu.test(s)){
  s=s.replace(/^<think>[\s\S]*?<\/think>\s*/iu,"");
 }
 const firstFence=s.search(/(?:\x60{3}|~{3})/u);
 const head=firstFence>=0?s.slice(0,firstFence):s;
 let lastChannelEnd=-1;
 for(const match of head.matchAll(/<channel\|>/giu)){
  lastChannelEnd=(match.index??0)+match[0].length;
 }
 if(lastChannelEnd>=0){
  const tail=s.slice(lastChannelEnd).trimStart();
  if(tail.length>0)return tail;
 }
 return s;
}

/** Escaped CLI openers are ordinary Markdown as far as a renderer is
 * concerned. Never display their transport data as provisional or final prose. */
export function containsEscapedControl(text:string):boolean{
 if(!text.includes("\\"))return false;
 // Classification only. Never unescape model code or pass it to a guest.
 return /(?:\x60{3}|~{3})[ \t]*(?:(?:bm|betterme)-(?:form|ui|html)|reply-ui)\b/iu.test(text.replace(/\\/gu,""));
}

/** Source-free, Host-selected Markdown wire only. Canonical reply validation
 * still happens in the caller. No code is executed here; author fences must
 * pass the same shared grammar/HTML validation as the real renderer. */
export function parseSourceFreeMarkdownReply(raw:string,control?:ResponseControlContext){
 return parseMarkdownWire(raw,control,false);
}

/** A preview can acknowledge an opaque data fence without publishing it.
 * Only the final, negotiated parser above may produce a reply. */
export function validateMarkdownPreview(raw:string):void{
 parseMarkdownWire(raw,undefined,true);
}
function parseMarkdownWire(raw:string,control:ResponseControlContext|undefined,preview:boolean){
 const original=stripLeadingMarkdownReasoning(raw).trim();
 const text=control&&original.length<=126000?expandResponseControl(original,control,hasUnverifiedPlainReplyAuthorityClaim):original;
 const invalid=()=>{throw new ReplyDocumentValidationError("invalid_plain_chat_reply","Return complete Markdown and closed, valid advertised UI fences; no partial JSON, action or tool wire.");};
 if(!text||text.length>126000||hasInvalidProseControl(text)||/^\s*(?:\{|\[\s*(?:\{|\[|"|[-+]?\d|true\b|false\b|null\b)|["'])/u.test(text))return invalid();
 const segments=scanInteractiveUiMarkdown(text);
 let surfaceCount=0;
 for(const segment of segments){
  if(segment.kind==="interactive-ui"||segment.kind==="interactive-html"){
   surfaceCount++;
   if(surfaceCount>6||!segment.closed||!segment.code.trim()||!(segment.kind==="interactive-ui"?transpileInteractiveJsx(segment.code).ok:validateInteractiveHtmlApp(segment.code).ok))return invalid();
   continue;
  }
  // Ordinary fenced examples remain inert prose. Do not reinterpret an old
  // JSON component fence or malformed UI tag as a new executable artifact.
  let marker:string|undefined,plain="";
  for(const line of segment.text.split(/\r?\n/)){
   const fence=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/u.exec(line);
   if(marker){if(fence&&fence[1]![0]===marker[0]&&fence[1]!.length>=marker.length&&!fence[2]!.trim())marker=undefined;continue;}
   if(fence){
    const tag=fence[2]!.trim().toLowerCase().split(/\s+/u)[0];
    if(containsEscapedControl(line))return invalid();
    if(tag==="bm-form"&&!(preview&&fence[1]!.length===3&&fence[2]!.trim()==="bm-form"))return invalid();
    if(fence[1]!.length===3&&["bm-ui","betterme-ui","bm-ui-jsx","reply-ui","bm-html","betterme-html"].includes(tag??""))return invalid();
    // An entire fenced JSON object is an ambiguous transport, not Markdown.
    if(!plain.trim()&&segment.text.trim()===text&&tag==="json")return invalid();
    marker=fence[1];continue;
   }
   plain+=line+"\n";
  }
  if(marker||containsEscapedControl(plain)||/<\/?[a-z][\w:-]*(?:\s|[/>]|$)|(?:javascript|vbscript):|data:(?:text|application|image|audio|video)\//iu.test(plain)
    ||/(?:^|\n)\s*(?:kind|content|blocks|documentOrder|actions?|tool(?:_calls?)?|function_call|plan_delivery|load_skills)\s*[:=]|(?:["'](?:kind|blocks|documentOrder|actions?|tool_calls?|function_call)["'])\s*:/iu.test(plain)
    ||/(?:^|\n)\s*(?:(?:const|let|var)\s+(?:[A-Za-z_$][\w$]*\s*=|\[|\{)|function\s+[A-Za-z_$][\w$]*\s*\(|(?:import|export)\s+(?:\{|default\s|\*\s|[A-Za-z_$][\w$]*\s+from\b)|return\s*(?:<|\{|\())/u.test(plain)
    ||hasUnverifiedPlainReplyAuthorityClaim(plain))return invalid();
 }
 const reply=PlainChatReplySchema.safeParse({kind:"reply",content:text});
 if(!reply.success)return invalid();
 return reply.data;
}

/** Recover only balanced top-level surface failures. Ordinary closed
 * Markdown code examples remain inert and must pass the same full prose
 * validation. No failed UI source survives. Optional retained indices must
 * be supplied by the caller after independent fresh guest verification. */
export function failedMarkdownFenceDelivery(raw:string,keep:ReadonlySet<number>=new Set()):{rejected:number[];prose?:string;catalogOrdinals?:number[]}|undefined{
 const text=stripLeadingMarkdownReasoning(raw).trim();if(!text||text.length>126000)return;
 let open:{marker:string;interactive:boolean;keep:boolean}|undefined,count=0;const prose:string[]=[],retained:string[]=[];
 const rejected:number[]=[],catalogOrdinals:number[]=[];
 for(const line of text.split(/\r?\n/u)){
  const marker=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/u.exec(line);
  if(open){
   if(!open.interactive)prose.push(line);
   if(!open.interactive||open.keep)retained.push(line);
   if(marker&&marker[1]![0]===open.marker[0]&&marker[1]!.length>=open.marker.length&&!marker[2]!.trim())open=undefined;
   continue;
  }
  if(marker){
   const interactive=marker[1]!.length===3&&(isInteractiveUiFenceLang(marker[2]!)||isInteractiveHtmlFenceLang(marker[2]!)||/^bm-form(?:\s|$)/iu.test(marker[2]!.trim()));
   if(interactive&&isInteractiveUiFenceLang(marker[2]!))catalogOrdinals.push(count);
   const accepted=interactive&&keep.has(count);
   if(interactive){if(!accepted)rejected.push(count);count++;}else prose.push(line);
   if(!interactive||accepted)retained.push(line);
   open={marker:marker[1]!,interactive,keep:accepted};continue;
  }
  prose.push(line);retained.push(line);
 }
 if(!count)return;
 if(open||count>6)return {rejected:Array.from({length:Math.min(count,6)},(_,index)=>index)};
 try{
  // First independently check the prose alone; retained UI never hides unsafe text.
  const textOnly=prose.join("\n").trim();
  const plain=textOnly?parseSourceFreeMarkdownReply(textOnly):undefined;
  const candidate=keep.size?parseSourceFreeMarkdownReply(retained.join("\n")):plain;
  // An all-surface reply can still have a safe sibling. Only expose ordinal
  // candidates after checking all prose and the complete fence boundaries.
  return {rejected,prose:candidate?.content,catalogOrdinals};
 }catch{return {rejected:Array.from({length:Math.min(count,6)},(_,index)=>index)};}
}
