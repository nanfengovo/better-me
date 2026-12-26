import assert from "node:assert/strict";
import test from "node:test";
import {MarkdownReplyPreview,type MarkdownPreviewBlock} from "../src/tasks/markdown-reply-preview.js";
import {parseSourceFreeMarkdownReply} from "../src/kernel/markdown-reply-wire.js";
import {TaskExecutionStreamHub} from "../src/tasks/execution-stream.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import {careerRuntimeBinding,type CareerTask} from "@better-me/agent-contracts";
import type {NativeAccountTools} from "../src/native-tools/service.js";
import type {AgentRouting} from "../src/routing/service.js";
const raw="# A useful exercise\n\nChoose a value.\n\n```bm-ui\nconst [value,setValue]=useState(1); return <Stack><Text text={value}/></Stack>;\n```\n\nContinue practicing.\n";
function preview(){const prose:string[]=[],blocks:MarkdownPreviewBlock[]=[],legacy:string[]=[];return {p:new MarkdownReplyPreview({prose:t=>prose.push(t),block:b=>blocks.push(b),legacy:d=>legacy.push(d),legacyProse:true}),prose,blocks,legacy};}
test("one-code-unit chunks publish only complete safe prose and inert closed block metadata",()=>{
 const f=preview();for(const char of raw)f.p.push(char);
 assert.equal(f.prose.join(""),"# A useful exercise\n\nChoose a value.\n\n\nContinue practicing.\n");
 assert.deepEqual(f.blocks,[{blockIndex:0,status:"declared"},{blockIndex:0,status:"awaiting_commit"}]);
 assert.equal(f.legacy.length,0);assert.equal(f.p.reconcile(raw),true);
 assert.equal(f.p.reconcile(raw+"changed"),false);assert.doesNotMatch(JSON.stringify([f.prose,f.blocks]),/useState|<Stack|```/);
});
test("invalid/truncated fence, raw script, private claim and ambiguous partial JSON never publish source",()=>{
 for(const wire of ["Intro\n```bm-ui\nreturn <Stack>;\n```\n","Intro\n```bm-html\n<script>fetch('https://example.invalid')</script>\n```\n","Intro\n```bm-ui\nconst value=1;", "Intro\nconst [v,setV] = useState(0);\n","Intro\nI accessed your private files.\n"]){
  const f=preview();for(const c of wire)f.p.push(c);assert.doesNotMatch(f.prose.join(""),/useState|<Stack|fetch|private files|```/);assert.equal(f.p.reconcile(wire),false);assert.ok(!f.blocks.some(b=>b.status==="awaiting_commit"));
 }
 const f=preview();const json=JSON.stringify({kind:"reply",content:"Safe words\n"});for(const c of json)f.p.push(c);assert.equal(f.legacy.join(""),json);assert.equal(f.prose.join(""),"Safe words\n");assert.equal(f.p.reconcile(json),true);
 const partial=preview();partial.p.push('```json\n{"kind":');assert.equal(partial.prose.length,0);assert.equal(partial.blocks.length,0);
});
test("actual stream hub only emits metadata and safe prose; terminal mismatch retires preview",()=>{
 const hub=new TaskExecutionStreamHub(),id="ct_"+"a".repeat(32);hub.prepareTurn(id,1);const recorder=hub.beginTurn(id);
 try{for(const char of raw)recorder.observeMarkdownReplyWire(char,true);
  assert.equal(recorder.reconcileMarkdownReplyWire(raw),true);assert.equal(recorder.reconcileMarkdownReplyWire(raw+"mismatch"),false);
  recorder.fail("markdown_preview_withheld","Preview withdrawn.");const events=hub.replay(id).events;
  assert.equal(events.findLast(e=>e.type==="model_finished")?.ok,false);
  assert.ok(events.some(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit"&&e.code===undefined));
  assert.doesNotMatch(JSON.stringify(events),/useState|<Stack|```/);
 }finally{hub.close();}
});
test("production configured model streaming runtime routes raw chunks only through scope-approved preview",async t=>{
 const hub=new TaskExecutionStreamHub();const config={kind:"model" as const,modelSettings:{provider:"openai-compatible" as const,model:"fixture",baseUrl:"https://example.invalid/v1",apiKey:"fixture"}};
 const runtime= createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{},executionStreams:hub});
 const lease={session:"fixture",valid:async()=>true};const id="ct_"+"b".repeat(32);const task={id,runtimeBinding:careerRuntimeBinding(config)} as CareerTask;
 let requests=0; t.mock.method(globalThis,"fetch",async(_url:unknown,init?:RequestInit)=>{
  requests++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format,undefined);assert.equal(body.stream,true);
  const frame=(v:unknown)=>"data: "+JSON.stringify(v)+"\n\n";
  return new Response([...raw].map(c=>frame({model:"fixture",choices:[{index:0,delta:{content:c},finish_reason:null}]})).join("")+frame({model:"fixture",choices:[{index:0,delta:{},finish_reason:"stop"}]})+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
 });
 try{hub.prepareTurn(id,1);const resolved=await runtime(config,lease,task,async()=>{});
  const result=await resolved.reasoner("Fictional fixture",new AbortController().signal,"free_chat",undefined,undefined,{mode:"cloud_presentation",program:false,uiMode:"auto"},undefined,undefined,undefined,true);
  assert.equal(typeof result==="string"?result:result.text,raw);assert.equal(requests,1);
  const events=hub.replay(id).events;assert.ok(events.some(e=>e.type==="text_delta"&&e.provisionalProse===true));assert.ok(events.some(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit"));assert.doesNotMatch(JSON.stringify(events),/useState|<Stack|```/);
 }finally{runtime.close();hub.close();}
});

test("a paused text-only stream may expose checked prose, never blocks or form fields",async t=>{
 const config={kind:"model" as const,modelSettings:{provider:"openai-compatible" as const,model:"fixture",baseUrl:"https://example.invalid/v1",apiKey:"fixture"}};
 const hub=new TaskExecutionStreamHub();
 const runtime=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{},executionStreams:hub});
 const id="ct_"+"c".repeat(32);
 const task={id,runtimeBinding:careerRuntimeBinding(config)} as CareerTask;
 const content="Checked prose.\n\n\x60\x60\x60bm-form\n{\"label\":\"HIDDEN_FIELD\"}\n\x60\x60\x60\n";
 const wire=JSON.stringify({kind:"reply",content,blocks:[{kind:"calculator",inputs:[{id:"x",label:"HIDDEN_BLOCK",min:0,max:5,defaultValue:2}],outputs:[{label:"Double",formula:"x*2"}]}]});
 const frame=(text:string,stop=false)=>"data: "+JSON.stringify({model:"fixture",choices:[{index:0,delta:{content:text},finish_reason:stop?"stop":null}]})+"\n\n";
 const sent=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 t.mock.method(globalThis,"fetch",async(_url:unknown,init?:RequestInit)=>{
   assert.equal(JSON.parse(String(init?.body)).stream,true);
   const encoder=new TextEncoder();
   return new Response(new ReadableStream({
     async start(controller){
       controller.enqueue(encoder.encode(frame(wire.slice(0,35))+frame(wire.slice(35))));
       sent.resolve();
       await resume.promise;
       controller.enqueue(encoder.encode(frame("",true)+"data: [DONE]\n\n"));
       controller.close();
     }
   }),{headers:{"Content-Type":"text/event-stream"}});
 });
 try{
   hub.prepareTurn(id,1);
   const resolved=await runtime(config,{session:"fixture",valid:async()=>true},task,async()=>{});
   const result=resolved.reasoner("Reply in plain text. Explain a calculator.",new AbortController().signal,"free_chat",undefined,undefined,{mode:"cloud_presentation",program:false,uiMode:"text"},undefined,undefined,undefined,true);
   await Promise.race([sent.promise,result]);
   await new Promise<void>(resolve=>setImmediate(resolve));
   const paused=hub.replay(id).events.slice();
   resume.resolve();
   const output=await result;
   assert.equal(typeof output==="string"?output:output.text,wire);
   assert.ok(!paused.some(e=>e.type==="model_finished"));
   assert.ok(paused.map(e=>e.type==="text_delta"&&e.provisionalProse?e.text:"").join("").includes("Checked prose."));
   for(const events of [paused,hub.replay(id).events]){
     assert.ok(!events.some(e=>e.type==="reply_block_progress"));
     assert.doesNotMatch(JSON.stringify(events),/HIDDEN_|bm-form|calculator|\x60\x60\x60/);
   }
 }finally{resume.resolve();runtime.close();hub.close();}
});

test("a stripped private reasoning prefix never appears as Markdown, legacy JSON or replay text",()=>{
 for(const first of ["<think>PRIVATE_ABC</think>Public words.","PRIVATE_ABC<channel|>Public words.","<think>PRIVATE_ABC</think>\nPublic words."]){
  for(const wire of [first+"\n",JSON.stringify({kind:"reply",content:first+"\n"})]){
   const f=preview();
   for(const char of wire)f.p.push(char);
   assert.doesNotMatch(f.prose.join(""),/PRIVATE_ABC|think|channel/);
  }
 }
});
test("data-only fields and answers stay out of provisional text and replay",()=>{
 const rawForm='A fictional note.\n\n```bm-form\n{"items":[{"answer":"HIDDEN_KEY"}]}\n```\n';
 const f=preview();for(const c of rawForm)f.p.push(c);
 assert.ok(f.prose.join("").includes("fictional note"));
 assert.doesNotMatch(JSON.stringify([f.prose,f.blocks]),/HIDDEN_KEY|bm-form/);
 assert.equal(f.blocks[0]?.status,"declared");
 assert.equal(f.blocks.at(-1)?.status,"awaiting_commit");
 assert.equal(f.p.reconcile(rawForm),true);
});

test("escaped protocol markers cannot expose data fields while the CLI is streaming",()=>{
 const tick="\x60", escaped="\\"+tick;
 for (const marker of [escaped.repeat(3),escaped+tick+tick,tick+escaped+tick,tick+tick+escaped,
   ("\\\\"+tick).repeat(3),"\\~"+"~~"]) for (const lang of ["bm-form","bm-ui","bm-html","reply-ui","betterme-ui"]){
  const f=preview();
  const raw="Public text.\n"+marker+lang+"\n"+'{"answer":"NOT_PUBLIC"}\n'+marker+"\n";
  for(const c of raw)f.p.push(c);
  assert.equal(f.prose.join(""),"Public text.\n",marker+lang);
  assert.deepEqual(f.blocks,[]);
  assert.throws(()=>parseSourceFreeMarkdownReply(raw),/invalid_plain_chat_reply/);
 }
});

test("an unnegotiated data form cannot be replayed as an ordinary Markdown example",()=>{
 for (const lang of ["bm-form","BM-FORM","bm\\-form"]) {
  const raw="Public text.\n\x60\x60\x60"+lang+"\n"+'{"answer":"NOT_PUBLIC"}\n\x60\x60\x60';
  assert.throws(()=>parseSourceFreeMarkdownReply(raw),/invalid_plain_chat_reply/);
 }
 assert.doesNotThrow(()=>parseSourceFreeMarkdownReply("Example\n\x60\x60\x60js\nconst path = 'a\\\\b';\n\x60\x60\x60"));
});
