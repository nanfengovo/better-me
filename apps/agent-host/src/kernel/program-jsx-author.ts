import {transformSync} from "esbuild";
import {PROGRAM_UI_LIMITS,ProgramUiBodyDraftSchema,ProgramUiTreeCompiledDraftSchema,type ProgramUiModelDraft} from "@better-me/agent-contracts";

/** Author-only JSX lowering. esbuild parses syntax, never runs the guest.
 * The generated factory runs solely inside the existing QuickJS guest and
 * produces ordinary tree data. All tree/geometry/receipt gates remain shared.
 * No import resolution, bundling, plugin, arbitrary host JSX or DOM. */
const factoryExpression=(isolated=false)=>`(kind,props,...children)=>{
 const node={...(props||{}),kind};
 // JSX authors may express these three benign visual intents with familiar
 // literals. Map to bounded design tokens, never forward custom CSS.
 if((kind==="stack"||kind==="grid")&&${isolated?"isInteger":"Number.isInteger"}(node.gap)&&node.gap>=0&&node.gap<=32)node.gap=node.gap<=8?"compact":node.gap<=16?"normal":"spacious";
 if(kind==="metric"&&typeof node.emphasis==="boolean")node.emphasis=node.emphasis?"strong":"normal";
 if((kind==="text"||kind==="metric"||kind==="button")&&node.tone==="muted")node.tone="neutral";
 if(kind==="stack"||kind==="grid"){
  if(${isolated?"hasOwn":"Object.hasOwn"}(node,"children"))throw ${isolated?"fail":"Error"}("program_ui_jsx_children");
  node.children=${isolated?'ap(filter,ap(flat,children,[Infinity]),[x=>x!==null&&x!==false&&x!==undefined&&!(typeof x==="string"&&ap(trim,x,[])==="")])':'children.flat(Infinity).filter(x=>x!==null&&x!==false&&x!==undefined&&!(typeof x==="string"&&x.trim()===""))'};
 }else if(children.length)throw ${isolated?"fail":"Error"}("program_ui_jsx_children");
 return node;
}`;
const factory=`const __bmNode=${factoryExpression()};`;
// Capture the trusted intrinsics before any reducer or view invocation.
// Each view then receives its own fresh closure; no mutable factory object
// or global lookup is shared between authored functions.
const regionFactoryBuilder=`()=>{const ap=Reflect.apply,hasOwn=Object.hasOwn,isInteger=Number.isInteger,flat=Array.prototype.flat,filter=Array.prototype.filter,trim=String.prototype.trim,fail=Error;
return ()=>${factoryExpression(true)};}`;

/** Region code shares factory source, but each invocation receives a fresh
 * guest-local function object; reducer receives no factory. This merely parses
 * source. The final aggregate draft remains subject to the original budget. */
export function compileProgramRegionFunction(body:string,role:"reducer"|"view",hasData=false):string|undefined{
 if(!body.trim()||Buffer.byteLength(body,"utf8")>PROGRAM_UI_LIMITS.sourceBytes)return;
 try{
   const parameters=role==="reducer"?(hasData?"{state,event,env,data}":"{state,event,env}"):(hasData?"{state,env,data},__bmNode":"{state,env},__bmNode");
   // A standalone JSX view is an expression, not an imperative reducer.
   // Parse it in return-expression context (trailing statement sequences
   // fail parsing); never infer domain state/units or execute it in Host.
   const trimmed=body.trim();
   const statements=role==="view"&&trimmed.startsWith("<")?`return (\n${trimmed.replace(/;$/,"")}\n);`:body;
   const source=transformSync(`function __bmProgram(${parameters}){\n${statements}\n}`,{loader:role==="reducer"?"js":"jsx",jsx:"transform",jsxFactory:"__bmNode",jsxFragment:"__bmUnsupportedFragment",target:"es2022",minifyWhitespace:true,legalComments:"none",logLevel:"silent",charset:"utf8"}).code.trim();
   return source.startsWith("function __bmProgram(")&&source.endsWith("}")?source:undefined;
 }catch{return;}
}
export const programRegionFactorySource=transformSync(regionFactoryBuilder,{loader:"js",target:"es2022",minifyWhitespace:true,legalComments:"none",logLevel:"silent",charset:"utf8"}).code.trim().replace(/;$/,"");

export function compileProgramUiJsxDraft(raw:unknown):ProgramUiModelDraft|undefined {
 const checked=ProgramUiBodyDraftSchema.safeParse(raw);
 if(!checked.success)return;
 const {body,...draft}=checked.data;
 try{
   const source=transformSync(`function __bmProgram({state,event,env,resources}){\n${factory}\n${body}\n}`,{
     loader:"jsx",jsx:"transform",jsxFactory:"__bmNode",jsxFragment:"__bmUnsupportedFragment",
     target:"es2022",minifyWhitespace:true,legalComments:"none",logLevel:"silent",charset:"utf8",
   }).code.trim();
   if(!source.startsWith("function __bmProgram(")||!source.endsWith("}"))return;
   return ProgramUiTreeCompiledDraftSchema.safeParse({...draft,source,projection:"tree-v1"}).data;
 }catch{return;}
}
