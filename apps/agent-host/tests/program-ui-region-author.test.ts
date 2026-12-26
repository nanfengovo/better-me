import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FreeChatTaskSchema,ProgramUiBlockSchema,ProgramUiEnvSchema,ProgramUiModelDraftSchema,ProgressiveReplyScanner,
 careerRuntimeBinding,programUiModelCandidateDigest,isProgramUiRegionAppend,PROGRAM_UI_REGION_REDUCER_UNDEFINED,type ProgramUiModelDraft} from "@better-me/agent-contracts";
import {compileProgramUiRegionPrefix,compileProgramUiRegionPrefixResult} from "../src/kernel/program-region-author.js";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";
import {selectCloudUiAuthorProfile,authorProtocolVersion} from "../src/kernel/cloud-ui-author-profile.js";
import {verifyProgramUiDraft,runProgramUiEvent} from "../src/capabilities/program-ui.js";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {TaskExecutionStreamHub} from "../src/tasks/execution-stream.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";

const root={kind:"programRegionRoot",key:"primary",runtime:"quickjs-ui-v1",initialStateJson:'{"n":0}',reducer:'return {n:event.type==="init"?999:event.type==="press"?Math.min(5,state.n+1):state.n};',
 view:'return <stack direction="column"><scene key="scene" label="Position" draw={{viewBox:[0,0,10,10],commands:[{kind:"circle",cx:2+state.n,cy:5,r:1,fill:"#369"}]}}/><button key="step" label="Next"/></stack>;'};
const extra={kind:"programRegion",key:"secondary",view:'return <metric label="Count" value={String(state.n)}/>;'};
const invalid={kind:"programRegion",key:"broken",view:'return <unknown/>;'};
const reply=(blocks:unknown[])=>({kind:"reply",blocks,content:"Synthetic marker demonstration."});
const input="请设计一个能在回答中直接操作的交互式可视化，点击按钮改变虚构标记的位置。不读取简历、不读取个人记忆、不联网、不调用工具。";
const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});

test("only region dialect can mint trusted manifest, and closed-frame scanner never executes or previews a partial frame",()=>{
 const first=compileProgramUiRegionPrefix([root])!,second=compileProgramUiRegionPrefix([root,extra])!;
 assert.ok(first);assert.ok(second);
 assert.ok(isProgramUiRegionAppend(first.regionManifest!,second.regionManifest!));
 assert.equal(ProgramUiModelDraftSchema.safeParse(second).success,false);
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-region-experiment"});
 assert.ok(protocol.schema.safeParse(reply([root,extra])).success);
 assert.equal(protocol.schema.safeParse(reply([{...root,regionManifest:first.regionManifest}])).success,false);
 assert.match(protocol.instructions,/append read-only/);assert.match(protocol.instructions,/exact event.value/);assert.match(protocol.instructions,/raw guest output and canonical output each/);assert.match(protocol.instructions,/headroom/);
 assert.notEqual(authorProtocolVersion("program-region-experiment"),authorProtocolVersion("program-jsx-experiment"));
 for(const bad of [[extra],[root,{...extra,key:"primary"}],[root,root],[root,{...extra,event:"press"}],[root,extra,extra,extra,extra],[{...root,view:"x".repeat(20_000)}]])assert.equal(compileProgramUiRegionPrefix(bad),undefined);
 const seen:ProgramUiModelDraft[]=[];const scanner=new ProgressiveReplyScanner("fixture",(_i,d)=>seen.push(d),"region-v1",compileProgramUiRegionPrefix);
 const a=JSON.stringify(root),b=JSON.stringify(extra);
 scanner.push('{"kind":"reply","blocks":['+a.slice(0,-1));
 assert.equal(seen.length,0);
 const one=scanner.push(a.slice(-1)+","+b.slice(0,9));
 assert.deepEqual(seen,[first]);assert.ok(one.every(update=>update.status!=="awaiting_commit"));
 scanner.push(b.slice(9));
 assert.deepEqual(seen,[first,second]);
 const stopped:ProgramUiModelDraft[]=[];const bad=new ProgressiveReplyScanner("fixture",(_i,d)=>stopped.push(d),"region-v1",compileProgramUiRegionPrefix);
 bad.push('{"kind":"reply","blocks":['+a+','+JSON.stringify({...extra,key:"primary"})+','+b+'],"content":"x"}');
 assert.deepEqual(stopped,[first]);
});

test("region V3 shares one trusted factory, leaves reducer pure JS, and reports exact compiled UTF-8 budget",async()=>{
 const largeRoot={...root,view:'const text="'+ "x".repeat(5000)+'";return <stack direction="column"><text variant="body" text={String(text.length)}/><button key="step" label="Next"/></stack>;'};
 const largeAppend={...extra,view:'const text="'+ "y".repeat(2500)+'";return <metric label="Count" value={String(state.n+text.length)}/>;'};
 const result=compileProgramUiRegionPrefix([largeRoot,largeAppend]);
 assert.ok(result,"factory duplication must not consume the model's useful source budget");
 assert.equal(result.source.match(/program_ui_jsx_children/g)?.length,2);
 assert.ok(Buffer.byteLength(result.source)<12288);
 const {initialStateJson,...draft}=result;
 const verified=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"budget-real",revision:1});
 const next=await runProgramUiEvent(verified.artifact,verified.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 assert.ok(next.output.view.nodes.some(n=>n.kind==="metric"&&n.value==="2501"));
 const over=compileProgramUiRegionPrefixResult([largeRoot,{...largeAppend,view:largeAppend.view.replace("y".repeat(2500),"界".repeat(2500))}]);
 assert.equal(over.ok,false);
 if(over.ok)throw Error("over budget accepted");
 assert.equal(over.code,"region_compiled_source_too_large");
 assert.ok(over.actualBytes!>12288);
 assert.equal(over.maxBytes,12288);
 const invalidReducer=compileProgramUiRegionPrefixResult([{...root,reducer:'return <text text="no"/>;'}]);
 assert.equal(invalidReducer.ok,false);
 assert.equal(authorProtocolVersion("program-region-experiment"),"program-region-author-experiment-v3.5");
});

test("a closed region view may be a standalone catalog JSX expression without a return statement",async()=>{
 const standalone={...extra,view:'<metric label="Count" value={String(state.n)}/>;'};
 const compiled=compileProgramUiRegionPrefix([root,standalone])!;assert.ok(compiled);
 const {initialStateJson,...draft}=compiled;
 const block=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"jsx-expression",revision:1});
 assert.ok(block.snapshot.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Count"&&n.value==="0"));
 const next=await runProgramUiEvent(block.artifact,block.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 assert.ok(next.output.view.nodes.some(n=>n.kind==="metric"&&n.value==="1"));
 assert.equal(compileProgramUiRegionPrefix([root,{...extra,view:'<metric label="Count" value="0"/>; return <text text="other"/>'}]),undefined);
});

test("root region adapts exact nested element wrappers to the same canonical tree, without relaxing semantics",async()=>{
 const view='return {type:"stack",props:{direction:"column"},children:[{type:"metric",props:{label:"Count",value:String(state.n)}},{type:"button",props:{key:"step",label:"Next"}}]};';
 const verify=async(view:string,append?:string)=>{const compiled=compileProgramUiRegionPrefix([{...root,view},...(append?[{...extra,view:append}]:[])])!;assert.ok(compiled);const {initialStateJson,...draft}=compiled;return verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"element-compat",revision:1});};
 const adapted=await verify(view);
 const canonical=await verify('return <stack direction="column"><metric label="Count" value={String(state.n)}/><button key="step" label="Next"/></stack>;');
 assert.deepEqual(adapted.snapshot.output,canonical.snapshot.output);
 const stepped=await runProgramUiEvent(adapted.artifact,adapted.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 const steppedState=stepped.output.state;
 assert.ok(steppedState!==null&&typeof steppedState==="object"&&!Array.isArray(steppedState));
 assert.equal(steppedState.n,1);
 for(const bad of [
   view.replace('label:"Next"','label:"Next",id:"forged"'),
   view.replace('label:"Next"','label:"Next",children:[]'),
   view.replace('key:"step"','key:"auto:forged"'),
   view.replace('type:"button"','type:"div"'),
   view.replace('label:"Next"','label:"Next",style:"arbitrary"'),
   view.replace('label:"Next"','get label(){return "Next"}'),
   view.replace('type:"button",props','type:"button",kind:"button",props'),
   'return {type:"stack",props:{direction:"column"},children:Array.from({length:5},(_,i)=>({type:"toggle",props:{key:"t"+i,label:"Toggle",checked:false}}))};',
 ]) await assert.rejects(verify(bad));
 await assert.rejects(verify(view,'return {type:"button",props:{key:"forbidden",label:"No"}};'));
});

test("shared JSON is visible in reducer and all views, immutable and included in the progressive core identity",async()=>{
 const dataJson=JSON.stringify({items:[{label:"First",increment:2},{label:"Second",increment:4}],literal:'"); throw Error("never execute JSON"); //'});
 const dataRoot={...root,dataJson,reducer:'try{data.items[0].increment=999}catch{};try{data.items.push({label:"Injected",increment:900})}catch{};Object.freeze=()=>{};return {n:state.n+data.items[0].increment};',view:'try{data.items[0].label="Injected"}catch{};return <stack direction="column"><text variant="body" text={data.items[0].label}/><button key="step" label="Next"/></stack>;'};
 const dataAppend={...extra,view:'return <stack direction="column"><metric label="Shared count" value={String(state.n+data.items.length)}/><text variant="body" text={data.literal}/><text variant="body" text={data.items[0].label}/></stack>;'};
 const first=compileProgramUiRegionPrefix([dataRoot])!,both=compileProgramUiRegionPrefix([dataRoot,dataAppend])!;
 assert.ok(first&&both);
 assert.ok(isProgramUiRegionAppend(first.regionManifest!,both.regionManifest!));
 const changed=compileProgramUiRegionPrefix([{...dataRoot,dataJson:dataJson.replace("First","Changed")},dataAppend])!;
 assert.notEqual(changed.regionManifest!.coreHash,first.regionManifest!.coreHash);
 assert.equal(isProgramUiRegionAppend(first.regionManifest!,changed.regionManifest!),false);
 const {initialStateJson,...draft}=both;
 const result=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"shared-data",revision:1});
 assert.equal(result.receipt.failedEvents,0);
 assert.equal(result.snapshot.output.view.nodes.filter(n=>n.kind==="text"&&n.text==="First").length,2);
 assert.ok(result.snapshot.output.view.nodes.some(n=>n.kind==="text"&&n.text===JSON.parse(dataJson).literal));
 const stepped=await runProgramUiEvent(result.artifact,result.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 assert.deepEqual(stepped.output.state,{n:2});
 assert.equal(stepped.output.view.nodes.filter(n=>n.kind==="text"&&n.text==="First").length,2);
 assert.ok(stepped.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Shared count"&&n.value==="4"));
 for(const bad of ['not json','{"__proto__":{}}','{"constructor":1}','{"nested":{"prototype":1}}','1e400',JSON.stringify({value:"界".repeat(1400)}),'['.repeat(18)+'0'+']'.repeat(18)]){
  const failed=compileProgramUiRegionPrefixResult([{...dataRoot,dataJson:bad}]);
  assert.equal(failed.ok,false,bad.slice(0,40));
 }
 assert.equal(compileProgramUiRegionPrefix([dataRoot,{...dataAppend,dataJson}]),undefined);
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-region-experiment"});
 assert.ok(protocol.schema.safeParse(reply([dataRoot,dataAppend])).success);
 assert.match(protocol.instructions,/SEPARATE function/);assert.match(protocol.instructions,/read-only data/);
});

test("selected is explicit choice semantics, never an ordinary navigation style; diagnostics are actionable and sanitized",async()=>{
 const first='<button key="private_fixture_a" label="PRIVATE_LABEL" selected={false}/>';
 const second='<button key="private_fixture_b" label="PRIVATE_OTHER_LABEL" selected={true}/>';
 const view=(props:string,children=first+second)=>'return <stack direction="row" '+props+'>'+children+'</stack>;';
 const verify=async(view:string)=>{const compiled=compileProgramUiRegionPrefix([{...root,view}])!;assert.ok(compiled);const {initialStateJson,...draft}=compiled;return verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"choice-diagnostic",revision:1});};
 const expectRule=async(source:string,pattern:RegExp)=>assert.rejects(verify(source),error=>{
  const e=error as Error&{safeFeedback?:string};
  return e.message==="program_ui_invalid_output"&&pattern.test(e.safeFeedback??"")&&!/PRIVATE_LABEL|PRIVATE_OTHER_LABEL|private_fixture_a|private_fixture_b/.test(e.safeFeedback??"");
 });
 await expectRule(view('gap="compact"'),/selected is allowed only on direct button children.*role choice/);
 await expectRule(view('key="selector" role="choice"'),/choice stack requires a nonempty label/);
 await expectRule(view('key="selector" role="choice" label="PRIVATE_LABEL"',first+second.replace('{true}','{false}').replace('selected={false}','')),/explicit Boolean selected on every option/);
 await expectRule(view('key="selector" role="choice" label="PRIVATE_LABEL"',first.replace('{false}','{true}')+second),/at most one selected/);
 const plain=await verify(view('role="toolbar"',first.replace(' selected={false}','')+second.replace(' selected={true}','')));
 assert.ok(plain.snapshot.output.view.nodes.some(n=>n.kind==="button"&&n.selected===undefined));
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-region-experiment"});
 assert.match(protocol.instructions,/selected is NOT a general visual active\/style flag/);
 assert.match(protocol.instructions,/Field order is kind FIRST, blocks SECOND, content LAST/);
});

test("timeline author uses elapsed milliseconds and explicit domain conversion, not implicit unit inference",async()=>{
 const timeRoot={...root,initialStateJson:'{"elapsedMs":0}',reducer:'return {elapsedMs:event.type==="seek"?event.positionMs:state.elapsedMs};',view:'return <stack direction="column"><timeline key="clock" label="Elapsed" durationMs={9} positionMs={state.elapsedMs}/><metric label="Elapsed seconds" value={String(state.elapsedMs/1000)}/></stack>;'};
 const verify=async(view:string)=>{const compiled=compileProgramUiRegionPrefix([{...timeRoot,view}])!;assert.ok(compiled);const {initialStateJson,...draft}=compiled;return verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"unit-test",revision:1});};
 await assert.rejects(verify(timeRoot.view),(error:unknown)=>error instanceof Error && "safeFeedback" in error && /durationMs.*integer milliseconds.*100.*60000/.test(String(error.safeFeedback)));
 const valid=await verify(timeRoot.view.replace("durationMs={9}","durationMs={9000}"));
 const after=await runProgramUiEvent(valid.artifact,valid.snapshot,{type:"seek",target:"clock",positionMs:4000,origin:"manual"},env,{expectedSequence:0});
 assert.ok(after.output.view.nodes.some(n=>n.kind==="metric"&&n.value==="4"));
 assert.equal(valid.receipt.failedEvents,0);
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-region-experiment"});
 assert.match(protocol.instructions,/seconds.*1000/);assert.match(protocol.instructions,/negative.*slider/);
});

test("region output bytes reject over-budget guest projection without leaking content",async()=>{
 const over={...root,view:'return <stack direction="column">{Array.from({length:30},()=> <text variant="body" text={"界".repeat(200)+"PRIVATE_FIXTURE"}/>)}</stack>;'};
 const {initialStateJson,...draft}=compileProgramUiRegionPrefix([over])!;
 await assert.rejects(verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"output-budget",revision:1}),error=>{
  const e=error as Error&{safeFeedback?:string};
  return e.message==="program_ui_invalid_output"&&/raw guest output: [0-9]+ UTF-8 bytes \/ 14336 maximum/.test(e.safeFeedback??"")&&!e.safeFeedback?.includes("PRIVATE_FIXTURE");
 });
});

test("independent probe reports event type and bounded output feedback without authored keys or values",async()=>{
 const expanded={...root,view:'return <stack direction="column"><button key="private_event_marker" label="Next"/>{state.n>0&&Array.from({length:30},()=> <text variant="body" text={"界".repeat(200)+"PRIVATE_FIXTURE"}/>)}</stack>;'};
 const {initialStateJson,...draft}=compileProgramUiRegionPrefix([expanded])!;
 const seen:string[]=[];
 const block=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"probe-budget",revision:1},undefined,diagnostic=>seen.push(diagnostic));
 assert.equal(block.receipt.failedEvents,1);
 assert.equal(seen.length,1);
 assert.match(seen[0]!,/^press: raw guest output: [0-9]+ UTF-8 bytes \/ 14336 maximum$/);
 assert.doesNotMatch(seen[0]!,/PRIVATE_FIXTURE|private_event_marker/);
});

test("real QuickJS init bypasses reducer, views cannot access event and mutate only detached state; immutable prefix remains",async()=>{
 const mutating={kind:"programRegion",key:"mutator",view:'state.n=99;__bmNode.marker=99;Number.isInteger=()=>false;Object.hasOwn=()=>true;Array.prototype.flat=()=>[];return <metric label="Event" value={String(typeof event)}/>;'};
 const nextView={...extra,view:'return <stack direction="column" gap={8}><metric label="Count" value={String(state.n)}/><metric label="Factory" value={String(__bmNode.marker)}/></stack>;'};
 const compiled=compileProgramUiRegionPrefix([root,mutating,nextView])!;
 assert.ok(compiled);
 const {initialStateJson,...draft}=compiled;
 const block=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"region-real",revision:1});
 assert.deepEqual(block.snapshot.output.state,{n:0});
 assert.ok(block.snapshot.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Factory"&&n.value==="undefined"));
 assert.ok(block.snapshot.output.view.nodes.some(n=>n.kind==="stack"&&n.gap==="compact"));
 assert.ok(block.snapshot.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Event"&&n.value==="undefined"));
 assert.ok(block.snapshot.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Count"&&n.value==="0"));
 const next=await runProgramUiEvent(block.artifact,block.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 assert.deepEqual(next.output.state,{n:1});
 assert.ok(next.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Count"&&n.value==="1"));
});

for(const mode of ["complete","malformed","conditional-control","source-budget","probe-output-budget"] as const)test("actual loopback HTTP/SSE author: verified staged regions, exact durable prefix, no retry "+mode,{timeout:15000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-region-http-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"region-fixture"}),hub=new TaskExecutionStreamHub();
 const access={session:"region-fixture-session",valid:async()=>true};
 const startAppend=Promise.withResolvers<void>(),appendHalf=Promise.withResolvers<void>(),finishAppend=Promise.withResolvers<void>(),end=Promise.withResolvers<void>();
 const old=process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE,oldDirect=process.env.BETTERME_DIRECT_FREE_CHAT;
 process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE="program-region-experiment";delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const broken=mode!=="complete";
 const appendix=mode==="probe-output-budget"?{...extra,view:'return <stack direction="column">{state.n>0?Array.from({length:30},()=> <text variant="body" text={"界".repeat(200)+"PRIVATE_FIXTURE"}/>):<metric label="Count" value={String(state.n)}/>}</stack>;'}:mode==="source-budget"?{...extra,view:'const salt="'+ "界".repeat(3300)+'";return <metric label="Count" value={String(salt.length)}/>;'}:mode==="malformed"?invalid:mode==="conditional-control"?{kind:"programRegion",key:"conditional",view:'return state.n>0?<button key="forbidden" label="No"/>:<metric label="Count" value={String(state.n)}/>;'}:extra;
 const chunk=(content:string,finish_reason:string|null)=>"data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",model:"synthetic-cloud",choices:[{index:0,delta:{content},finish_reason}]})+"\n\n";
 let requests=0;
 const server=createServer(async(req,res)=>{
  let body="";for await(const part of req)body+=part;
  requests++;const request=JSON.parse(body);assert.equal(request.stream,true);assert.match(JSON.stringify(request.messages),/programRegionRoot/);
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  res.write(chunk('{"kind":"reply","blocks":['+JSON.stringify(root)+',',null));
  await startAppend.promise;
  const json=JSON.stringify(appendix),mid=Math.floor(json.length/2);
  res.write(chunk(json.slice(0,mid),null));appendHalf.resolve();await finishAppend.promise;
  res.write(chunk(json.slice(mid)+'],"content":"Synthetic marker demonstration."}',null));await end.promise;
  res.end(chunk("", "stop")+"data: [DONE]\n\n");
 });
 let resolveRuntime:ReturnType<typeof createCareerTaskRuntimeResolver>|undefined;
 try{
  await new Promise<void>((ok,no)=>{server.once("error",no);server.listen(0,"127.0.0.1",()=>ok());});
  const address=server.address();assert.ok(address&&typeof address==="object");
  const cfg={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"synthetic-cloud",apiKey:"synthetic",baseUrl:`http://127.0.0.1:${address.port}/v1`}};
  const binding=careerRuntimeBinding(cfg);assert.equal(binding.location,"cloud");
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"region-test",objective:"Synthetic marker",idempotencyKey:"region-test",consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  assert.equal(selectCloudUiAuthorProfile(task,true,"program-region-experiment"),"program-region-experiment");
  assert.equal(selectCloudUiAuthorProfile(task,false,"program-region-experiment"),undefined);
  hub.prepareTurn(task.id,1);
  resolveRuntime=createCareerTaskRuntimeResolver({nativeTools:{} as never,routing:{} as never,scan:async()=>{},executionStreams:hub});
  const runtime=await resolveRuntime(cfg,access,task,async()=>{});
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  const frames=()=>hub.replay(task.id).events.filter(e=>e.type==="reply_block_progress"&&e.programRegionCount!==undefined);
  const wait=async(fn:()=>boolean)=>{for(let i=0;i<300&&!fn();i++)await new Promise(r=>setTimeout(r,10));assert.ok(fn());};
  await wait(()=>frames().length===1);
  const f1=frames()[0]!;if(f1.type!=="reply_block_progress")throw Error("missing frame");
  assert.equal(f1.programRegionCount,1);assert.equal(f1.blockIndex,0);
  assert.equal(FreeChatTaskSchema.parse(await kernel.readTask(task.id)).status,"running");
  const k1={taskId:task.id,turn:task.turn,attemptId:f1.attemptId,blockIndex:0,candidateDigest:f1.programCandidateDigest!};
  const p1=hub.readProgramPreview(k1,access.session);assert.ok(p1);assert.equal(p1.block.artifact.regionManifest?.regions.length,1);
  assert.equal(hub.readProgramPreview(k1,"another-session"),undefined);
  startAppend.resolve();await appendHalf.promise;
  await new Promise(r=>setTimeout(r,50));assert.equal(frames().length,1);assert.ok(hub.readProgramPreview(k1,access.session));
  finishAppend.resolve();
  if(!broken){
   await wait(()=>frames().length===2);
   const f2=frames()[1]!;if(f2.type!=="reply_block_progress")throw Error("missing append");
   assert.equal(f2.programRegionCount,2);assert.equal(f2.blockIndex,0);assert.equal(f2.attemptId,f1.attemptId);
   const p2=hub.readProgramPreview({...k1,candidateDigest:f2.programCandidateDigest!},access.session);assert.ok(p2);
   assert.equal(p2.block.artifact.artifactId,p1.block.artifact.artifactId);assert.equal(p2.block.artifact.revision,p1.block.artifact.revision);
   assert.equal(hub.readProgramPreview(k1,access.session),undefined);
  }else{await new Promise(r=>setTimeout(r,200));assert.equal(frames().length,1);assert.ok(hub.readProgramPreview(k1,access.session));}
  end.resolve();
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(requests,1);
  const block=ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]);
  assert.equal(block.artifact.modelDraftDigest,programUiModelCandidateDigest(task.id,compileProgramUiRegionPrefix(broken?[root]:[root,extra])!));
  assert.equal(block.artifact.regionManifest?.regions.length,broken?1:2);
  assert.equal(done.reply?.meta?.completeness,broken?"partial":"complete");
  if(broken){assert.deepEqual(done.reply?.documentFailure?.rejected,[1]);assert.match(done.reply?.content??"",/前 1 个区域/);
    assert.ok(done.events.some(e=>e.kind==="decision"&&e.detail.includes("Region author stopped:")));
    if(mode==="source-budget")assert.ok(done.events.some(e=>e.kind==="decision"&&/region_compiled_source_too_large: \d+ UTF-8 compiled bytes \/ 12288 maximum/.test(e.detail)));
    if(mode==="probe-output-budget"){
      assert.ok(done.events.some(e=>e.kind==="decision"&&/region_probe_insufficient: press: raw guest output: \d+ UTF-8 bytes \/ 14336 maximum/.test(e.detail)));
      assert.ok(done.events.every(e=>!e.detail.includes("PRIVATE_FIXTURE")));
    }
  }
 }finally{
  startAppend.resolve();finishAppend.resolve();end.resolve();hub.close();await kernel.close();await resolveRuntime?.close();await new Promise<void>(r=>server.close(()=>r()));
  if(old===undefined)delete process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;else process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE=old;
  if(oldDirect===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=oldDirect;
  await rm(directory,{recursive:true,force:true});
 }
});

test("region reducer helper without an outer return fails the actual QuickJS press with a fixed safe diagnostic",async()=>{
 const helper='function privateFixtureHandler(state,event,env){return {n:event.type==="press"?state.n+1:state.n};}';
 const check=async(reducer:string)=>{
  const compiled=compileProgramUiRegionPrefix([{...root,reducer},extra]);assert.ok(compiled);
  const {initialStateJson,...draft}=compiled;
  const failures:string[]=[];
  const block=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"reducer-return-fixture",revision:1},undefined,diagnostic=>failures.push(diagnostic));
  return {block,failures};
 };
 // A syntactically valid helper declaration has no top-level return value.
 // init intentionally bypasses the reducer; actual event verification must reject.
 const invalid=await check(helper);
 assert.deepEqual(invalid.block.snapshot.output.state,{n:0});
 assert.equal(invalid.block.receipt.testedEvents,1);
 assert.equal(invalid.block.receipt.changedEvents,0);
 assert.equal(invalid.block.receipt.failedEvents,1);
 assert.equal(invalid.block.receipt.interactionChecked,undefined);
 assert.equal(invalid.failures.length,1);
 assert.match(invalid.failures[0]!,/^press: region_reducer_return_undefined:.*return nextState.*return handle\(state,event,env\)/);
 assert.doesNotMatch(invalid.failures[0]!,/privateFixtureHandler/);
 await assert.rejects(runProgramUiEvent(invalid.block.artifact,invalid.block.snapshot,{type:"press",target:"step"},env,{expectedSequence:0}),error=>{
  const e=error as Error&{safeFeedback?:string};
  return e.message==="program_ui_invalid_output"&&Boolean(e.safeFeedback?.startsWith("region_reducer_return_undefined:"))&&!e.safeFeedback?.includes("privateFixtureHandler");
 });
 // An explicit helper result is not penalized; retain state, root and read-only append.
 const valid=await check(helper+"return privateFixtureHandler(state,event,env);");
 assert.deepEqual(valid.failures,[]);
 assert.equal(valid.block.receipt.interactionChecked,true);
 assert.equal(valid.block.receipt.failedEvents,0);
 const next=await runProgramUiEvent(valid.block.artifact,valid.block.snapshot,{type:"press",target:"step"},env,{expectedSequence:0});
 assert.deepEqual(next.output.state,{n:1});assert.equal(next.sequence,1);
 assert.ok(next.output.view.nodes.some(n=>n.kind==="metric"&&n.label==="Count"&&n.value==="1"));
 // Arbitrary guest exceptions remain opaque and cannot forge a meaningful diagnosis.
 const thrown=await check('throw Error("privateFixtureHandler");');
 assert.deepEqual(thrown.failures,["press: sandbox_execution_failed"]);
 // Marker text alone on an ordinary tree author is not a region diagnostic.
 await assert.rejects(verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",projection:"tree-v1",source:"()=>"+JSON.stringify(PROGRAM_UI_REGION_REDUCER_UNDEFINED),initialState:{},resources:[],capabilities:[]},{artifactId:"legacy-marker",revision:1}),error=>{
  const e=error as Error&{safeFeedback?:string};
  return e.message==="program_ui_invalid_output"&&!e.safeFeedback?.includes("region_reducer_return_undefined");
 });
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-region-experiment"});
 assert.match(protocol.instructions,/return nextState/);
 assert.match(protocol.instructions,/return handle\(state,event,env\)/);
 assert.equal(authorProtocolVersion("program-region-experiment"),"program-region-author-experiment-v3.5");
});
