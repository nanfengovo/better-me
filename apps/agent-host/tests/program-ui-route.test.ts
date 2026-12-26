import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { freeChatAgUiProjection, matchesCommittedReplyManifest, programUiModelCandidateDigest, careerRuntimeBinding, FreeChatTaskSchema, ProgramUiBlockSchema, ProgramUiModelDraftSchema, ProgramUiSnapshotSchema, type FreeChatTask } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { createCareerTaskHandler } from "../src/tasks/http.js";
import type { CareerTaskService } from "../src/tasks/service.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { sealProgramReplyBlocks } from "../src/kernel/program-reply.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";

const input="请做一个可交互的画布，用按钮改变虚构标记的位置。无需读取简历或调用外部工具。";
const program=ProgramUiModelDraftSchema.parse({kind:"program",runtime:"quickjs-ui-v1",title:"Synthetic motion",initialStateJson:"{\"n\":0}",source:`({state,event})=>{const n=event.type==='press'?Math.min(5,state.n+1):event.type==='reset'?0:state.n;return {state:{n},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['scene','step']},{id:'scene',kind:'scene',label:'Position'},{id:'step',kind:'button',label:'Advance'}]},draw:[{sceneId:'scene',viewBox:[0,0,10,10],commands:[{id:'p',kind:'circle',cx:2+n,cy:5,r:1,fill:'#369'}]}]}}`});
const wire={kind:"reply",content:"Click to move the marker.",blocks:[program]};
const access={session:"synthetic-program",valid:async()=>true};
const env={logicalTimeMs:1,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"};

test("provider advertises author draft, never committed artifact; real task seals and executes a program without additional model or domain tools",async()=>{
 const protocol=careerTaskProtocol("free_chat");
 assert.ok(protocol.schema.safeParse(wire).success);
 assert.doesNotThrow(()=>z.toJSONSchema(protocol.schema,{target:"draft-7"}));
 const dir=await mkdtemp(join(tmpdir(),"bm-program-reply-"));
 const store=new AgentTaskKernel({directory:dir,ownerId:"synthetic-program"});
 try{
 const task=FreeChatTaskSchema.parse(await store.createTask({kind:"free_chat",workspaceKey:"program-test",objective:"Synthetic program",idempotencyKey:"program-seal",consent:true,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
 // The provisional stream classifies a closed program draft, not a sealed
 // executable. Candidate identity is task-scoped and contains no source.
 const hub=new TaskExecutionStreamHub();hub.prepareTurn(task.id,1);
 const recorder=hub.beginTurn(task.id);const encoded=JSON.stringify(wire);
 recorder.observeReplyWire(encoded.slice(0,-3));
 assert.equal(hub.replay(task.id).events.filter(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit").length,0);
 recorder.observeReplyWire(encoded.slice(-3));
 const candidate=hub.replay(task.id).events.find(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit");
 assert.equal(candidate?.type,"reply_block_progress");
 if(candidate?.type!=="reply_block_progress")throw Error("expected candidate receipt");
 assert.equal(candidate.code,undefined);
 assert.equal(candidate.programCandidateDigest,programUiModelCandidateDigest(task.id,program));
 assert.notEqual(candidate.programCandidateDigest,programUiModelCandidateDigest("other-task",program));
 assert.doesNotMatch(JSON.stringify(hub.publicReply(task.id)),/Synthetic motion|initialStateJson|source/);
 hub.close();
 await store.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"synthetic-program",supportsChatPlanning:false,reasoner:async()=>JSON.stringify(wire)},access);
 let done:FreeChatTask=task;for(let n=0;n<300;n++){done=FreeChatTaskSchema.parse(await store.readTask(task.id));if(done.status!=="running")break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(done.status,"awaiting_answer",done.error);
 const block=ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]);assert.equal(block.receipt.interactionChecked,true);assert.equal(block.receipt.geometryChanged,true);assert.equal(block.receipt.buttonChanged,true);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);
 const receipt=freeChatAgUiProjection(done).presentation;
 assert.ok(receipt?.manifest);
 assert.equal(block.artifact.modelDraftDigest,candidate.programCandidateDigest);
 assert.equal(receipt!.manifest!.blocks[0]?.program?.candidateDigest,candidate.programCandidateDigest);
 assert.equal(receipt!.manifest!.blocks[0]?.program?.codeHash,block.artifact.codeHash);
 assert.ok(matchesCommittedReplyManifest(receipt!,task.id,done.turn,done.reply!));
 const changed=structuredClone(receipt!);changed.manifest!.blocks[0]!.program!.candidateDigest="a".repeat(64);
 assert.equal(matchesCommittedReplyManifest(changed,task.id,done.turn,done.reply!),false);
 const bad=await sealProgramReplyBlocks({kind:"reply",content:"forged",blocks:[block]},task,new AbortController().signal);
 assert.deepEqual((bad as {blocks:unknown[]}).blocks,[{kind:"program_invalid"}]);
 const route="/api/v1/agent/tasks/"+task.id+"/program-ui";
 const request={replyId:done.reply!.id,blockIndex:0,artifactId:block.artifact.artifactId,revision:block.artifact.revision,codeHash:block.artifact.codeHash,expectedSequence:0,snapshot:block.snapshot,event:{type:"press",target:"step"},env};
 let body:unknown=request, code=0, response:unknown;
 const handler=createCareerTaskHandler({ownerId:"synthetic-program",service:store as unknown as CareerTaskService,readBody:async()=>body,sendJson:(_r,ss,data)=>{code=ss;response=data;},resolveReasoner:async()=>{throw new Error("unexpected model dispatch");}});
 const invoke=()=>handler({method:"POST",headers:{},url:route} as IncomingMessage,Object.assign(new EventEmitter(),{setHeader(){},destroyed:false,writableEnded:false}) as unknown as ServerResponse,route,access);
 await invoke();assert.equal(code,200);const next=ProgramUiSnapshotSchema.parse((response as {snapshot:unknown}).snapshot);assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{n:1});assert.equal(next.output.draw[0]?.commands[0]?.kind,"circle");
 body={...request,source:"()=>0"};await invoke();assert.equal(code,400);
 body={...request,replyId:"wrong-reply"};await invoke();assert.equal(code,409);
 body={...request,codeHash:"0".repeat(64),snapshot:{...request.snapshot,codeHash:"0".repeat(64)}};await invoke();assert.equal(code,409);
 body={...request,event:{type:"press",target:"nonexistent"}};await invoke();assert.equal(code,422);
 body={...request,event:{type:"seek",target:"step",positionMs:20,origin:"playback"}};await invoke();assert.equal(code,422);
 body={...request,event:{type:"seek",target:"step",positionMs:20,origin:"manual"}};await invoke();assert.equal(code,422);
 body={...request,event:{type:"drag",target:"scene",shapeId:"p",x:3,y:4,origin:"pointer"}};await invoke();assert.equal(code,422);
 body={...request,event:{type:"drag",target:"scene",shapeId:"p",x:3,y:4,origin:"manual"}};await invoke();assert.equal(code,422);
 body={...request,event:{type:"toggle",target:"step",checked:true}};await invoke();assert.equal(code,422);
 const unchanged=FreeChatTaskSchema.parse(await store.readTask(task.id));assert.equal(unchanged.revision,done.revision);assert.equal(unchanged.usage.modelCalls,1);assert.equal(unchanged.usage.toolCalls,0);assert.deepEqual(unchanged.reply,done.reply);
 }finally{await store.close();await rm(dir,{recursive:true,force:true});}
});

test("generic drag and generic toggle Host route rejects continuous pointer frames and allows only exact explicit verified targets",async()=>{
 const motion={...program,initialStateJson:'{"x":2,"y":5,"show":true,"dummy":false}',source:`({state,event})=>{const x=event.type==='drag'?event.x:state.x,y=event.type==='drag'?event.y:state.y,show=event.type==='toggle'&&event.target==='show'?event.checked:state.show,dummy=event.type==='toggle'&&event.target==='dummy'?event.checked:state.dummy;return {state:{x,y,show,dummy},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['show','dummy','scene']},{id:'show',kind:'toggle',label:'Show reference',checked:show},{id:'dummy',kind:'toggle',label:dummy?'Dummy on':'Dummy off',checked:dummy},{id:'scene',kind:'scene',label:'Grid'}]},draw:[{sceneId:'scene',viewBox:[0,0,10,10],drag:{shapeId:'p',label:'Marker',x,y},commands:[{id:'p',kind:'circle',cx:x,cy:y,r:1,fill:'#369'},...(show?[{id:'line',kind:'line',x1:0,y1:5,x2:10,y2:5,stroke:'#abc'}]:[])]}]}}`};
 const dir=await mkdtemp(join(tmpdir(),"bm-program-drag-"));
 const store=new AgentTaskKernel({directory:dir,ownerId:"synthetic-program"});
 try{
  const task=FreeChatTaskSchema.parse(await store.createTask({kind:"free_chat",workspaceKey:"drag-test",objective:"Synthetic drag",idempotencyKey:"drag-seal",consent:true,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  await store.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"synthetic-program",supportsChatPlanning:false,reasoner:async()=>JSON.stringify({...wire,blocks:[motion]})},access);
  let done=task;for(let n=0;n<300;n++){done=FreeChatTaskSchema.parse(await store.readTask(task.id));if(done.status!=="running")break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(done.status,"awaiting_answer",done.error);
  const block=ProgramUiBlockSchema.parse(done.reply!.blocks![0]);assert.equal(block.receipt.dragChecked,true);assert.deepEqual(block.receipt.toggleIds,["show"]);
  const route="/api/v1/agent/tasks/"+task.id+"/program-ui";
  const request={replyId:done.reply!.id,blockIndex:0,artifactId:block.artifact.artifactId,revision:block.artifact.revision,codeHash:block.artifact.codeHash,expectedSequence:0,snapshot:block.snapshot,event:{type:"drag",target:"scene",shapeId:"p",x:3,y:4,origin:"pointer"},env};
  let body:unknown=request,code=0,response:unknown;
  const handler=createCareerTaskHandler({ownerId:"synthetic-program",service:store as unknown as CareerTaskService,readBody:async()=>body,sendJson:(_r,ss,data)=>{code=ss;response=data;},resolveReasoner:async()=>{throw Error("unexpected model dispatch");}});
  const invoke=()=>handler({method:"POST",headers:{},url:route} as IncomingMessage,Object.assign(new EventEmitter(),{setHeader(){},destroyed:false,writableEnded:false}) as unknown as ServerResponse,route,access);
  await invoke();assert.equal(code,422);
  body={...request,event:{...request.event,shapeId:"other",origin:"manual"}};await invoke();assert.equal(code,422);
  body={...request,event:{...request.event,origin:"manual"}};await invoke();assert.equal(code,200);
  const next=ProgramUiSnapshotSchema.parse((response as {snapshot:unknown}).snapshot);assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{x:3,y:4,show:true,dummy:false});assert.equal(next.output.draw[0]!.drag!.y,4);
  body={...request,snapshot:next,expectedSequence:1,event:{type:"toggle",target:"dummy",checked:true}};await invoke();assert.equal(code,422);
  body={...request,snapshot:next,expectedSequence:1,event:{type:"toggle",target:"show",checked:true}};await invoke();assert.equal(code,422);
  body={...request,snapshot:next,expectedSequence:1,event:{type:"toggle",target:"show",checked:false}};await invoke();assert.equal(code,200);
  const hidden=ProgramUiSnapshotSchema.parse((response as {snapshot:unknown}).snapshot);assert.equal(hidden.sequence,2);assert.equal(hidden.output.draw[0]!.commands.length,1);assert.equal(hidden.output.draw[0]!.drag!.y,4);
  const unchanged=FreeChatTaskSchema.parse(await store.readTask(task.id));assert.equal(unchanged.revision,done.revision);assert.deepEqual(unchanged.reply,done.reply);assert.equal(unchanged.usage.modelCalls,1);assert.equal(unchanged.usage.toolCalls,0);
 }finally{await store.close();await rm(dir,{recursive:true,force:true});}
});

test("explicit local interaction is recognized by affordance, not the lesson domain",async()=>{
 const {explicitPresentationKind}=await import("../src/kernel/reply-document-acceptance.js");
 const {acceptsSelfContainedPresentation}=await import("../src/kernel/presentation-coverage.js");
 for(const brief of [
  "用可操作的交互图形解释一个虚构几何结构。允许选择0、1、2、3层。改变层数时形状变化。在当前对话中操作，无需读取简历或调用外部工具。",
  "设计一个可在当前对话中直接玩的小游戏：8个标记，点击改变其状态，能够重置。无需读取简历或调用外部工具。",
  "仅使用虚构数据，在当前对话中设计一个可以直接操作的小工具。默认3个，可调1至10个，点击调整并重置。不读取简历或调用外部工具。",
 ]){
  assert.equal(explicitPresentationKind(brief),"canvas");assert.equal(acceptsSelfContainedPresentation(brief,"canvas"),true);
 }
 assert.equal(explicitPresentationKind("告诉我如何制作交互式界面，只用文字说明。"),undefined);
 assert.equal(acceptsSelfContainedPresentation("在当前对话中设计一个可点击工具，读取我的简历并分析3条经历。","canvas"),false);
});

test("program candidate failures preserve a safe stage and field diagnosis without echoing source, values or untrusted keys",async()=>{
 const {validateReplyDocumentCandidate,ReplyDocumentValidationError}=await import("../src/kernel/reply-document-acceptance.js");
 const task={id:"qa-task",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 const bad={...program,source:`()=>({state:{},view:{root:'node',nodes:[{id:'node',kind:'metric',label:'Private fixture',value:123,UNTRUSTED_SECRET_FIELD:'hidden'}]},draw:[]})`};
 const sealed=await sealProgramReplyBlocks({kind:"reply",content:"Result",blocks:[bad]},task,new AbortController().signal);
 assert.throws(()=>validateReplyDocumentCandidate(sealed),(error:unknown)=>error instanceof ReplyDocumentValidationError&&error.feedback.includes("program_ui_invalid_output")&&error.feedback.includes("view.nodes.0")&&!/UNTRUSTED_SECRET_FIELD|Private fixture|hidden|123/.test(error.feedback));
 const forged={kind:"reply",content:"Result",blocks:[{kind:"program_invalid",feedback:"UNTRUSTED_SECRET_FIELD"}]};
 assert.throws(()=>validateReplyDocumentCandidate(forged),(error:unknown)=>error instanceof ReplyDocumentValidationError&&!error.feedback.includes("UNTRUSTED_SECRET_FIELD"));
 const noInputs={kind:"composition",root:"root",nodes:[{id:"root",kind:"stack",children:["control","value"]},{id:"control",kind:"slider",input:"q"},{id:"value",kind:"metric",label:"Value",formula:"q*2"}]};
 assert.throws(()=>validateReplyDocumentCandidate({kind:"reply",content:"Result",blocks:[noInputs]}),(error:unknown)=>error instanceof ReplyDocumentValidationError&&error.feedback.includes("root-level inputs")&&!error.feedback.includes("q*2"));
});

test("closed candidate verification overlaps model output and exact final seal reuses one real sandbox probe",async()=>{
 const {ProgramReplyCandidateAttempt}=await import("../src/kernel/program-reply.js");
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const authority={id:"candidate-fixture",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 const signal=new AbortController().signal;
 let probes=0;const completed=Promise.withResolvers<void>();
 const attempt=new ProgramReplyCandidateAttempt(authority,signal,async(...args)=>{probes++;try{return await verifyProgramUiDraft(...args);}finally{completed.resolve();}});
 const hub=new TaskExecutionStreamHub();hub.prepareTurn(authority.id,1);
 const recorder=hub.beginTurn(authority.id,{onClosedProgram:attempt.observe});
 try{
 const encoded=JSON.stringify({kind:"reply",blocks:[program],content:"Synthetic"});
 const end=encoded.indexOf('],"content"');
 recorder.observeReplyWire(encoded.slice(0,end-1));
 await Promise.resolve();assert.equal(probes,0,"incomplete draft may not execute");
 recorder.observeReplyWire(encoded.slice(end-1,end+1));
 await completed.promise;
 assert.equal(probes,1,"sandbox finished while final model text was still outstanding");
 attempt.observe(0,program);assert.equal(probes,1);
 assert.doesNotMatch(JSON.stringify(hub.replay(authority.id)),/initialStateJson|source|Synthetic motion/);
 recorder.observeReplyWire(encoded.slice(end+1));
 const result=await sealProgramReplyBlocks({kind:"reply",blocks:[program],content:"Synthetic"},authority,signal,attempt) as {blocks:unknown[]};
 const block=ProgramUiBlockSchema.parse(result.blocks[0]);
 assert.equal(block.artifact.modelDraftDigest,programUiModelCandidateDigest(authority.id,program));
 assert.equal(probes,1);
 assert.equal(block.receipt.geometryChanged,true);
 }finally{await attempt.dispose();hub.close();}
});

test("candidate authority, stale recorder, mismatch and abort never grant or reuse speculative execution",async()=>{
 const {ProgramReplyCandidateAttempt}=await import("../src/kernel/program-reply.js");
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const authority={id:"candidate-negative",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 const controller=new AbortController();
 let probes=0;
 const verify:typeof verifyProgramUiDraft=async(...args)=>{probes++;return verifyProgramUiDraft(...args);};
 const hub=new TaskExecutionStreamHub();hub.prepareTurn(authority.id,1);
 const first=new ProgramReplyCandidateAttempt(authority,controller.signal,verify);
 const stale=hub.beginTurn(authority.id,{onClosedProgram:first.observe});
 hub.beginTurn(authority.id);
 stale.observeReplyWire(JSON.stringify(wire));await Promise.resolve();
 assert.equal(probes,0);
 const unauthorized=new ProgramReplyCandidateAttempt({...authority,conversation:{messages:[{id:"u",role:"user",content:"只用文字，不需要交互。"}]}},controller.signal,verify);
 unauthorized.observe(0,program);await Promise.resolve();assert.equal(probes,0);
 const changed=new ProgramReplyCandidateAttempt(authority,controller.signal,verify);
 changed.observe(0,program);await Promise.resolve();
 assert.equal(await changed.take(authority,0,{...program,title:"changed content"}),undefined);
 const cancelled=new ProgramReplyCandidateAttempt(authority,controller.signal,verify);
 cancelled.observe(0,program);await Promise.resolve();controller.abort();
 await assert.rejects(cancelled.take(authority,0,program),{name:"AbortError"});
 const other=new ProgramReplyCandidateAttempt(authority,new AbortController().signal,verify);
 other.observe(0,program);await Promise.resolve();
 assert.equal(await other.take({...authority},0,program),undefined,"different admission object cannot reuse");
 await Promise.all([first.dispose(),unauthorized.dispose(),changed.dispose(),cancelled.dispose(),other.dispose()]);hub.close();
});

test("actual native runtime adapter forwards a closed program before the synthetic terminal result", {timeout:10_000}, async(t)=>{
 const {createCareerTaskRuntimeResolver}=await import("../src/tasks/runtime.js");
 const dir=await mkdtemp(join(tmpdir(),"bm-program-overlap-"));
 const kernel=new AgentTaskKernel({directory:dir,ownerId:"synthetic-overlap"});
 const hub=new TaskExecutionStreamHub();
 const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
 const prev=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 let requests=0, callbacks=0;
 const encoded=JSON.stringify({kind:"reply",blocks:[program],content:"Synthetic"});
 const end=encoded.indexOf('],"content"')+1;
 const nativeTools={
   authorizationFingerprint:async()=>"synthetic-pin",watchTurn:()=>()=>{},
   reasoner:async()=>async(_prompt:string,_signal:AbortSignal,_usage:unknown,_receipt:unknown,_effort:unknown,onDelta?:(s:string)=>void)=>{
     requests++;onDelta?.(encoded.slice(0,end));entered.resolve();
     await release.promise;onDelta?.(encoded.slice(end));return encoded;
   }
 } as never;
 try{
  const cfg={kind:"native" as const,runtimeId:"opencode",model:"synthetic"};
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"program-overlap",objective:"Synthetic program",idempotencyKey:"program-overlap",consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  hub.prepareTurn(task.id,1);
  const resolve=createCareerTaskRuntimeResolver({nativeTools,routing:{} as never,scan:async()=>{},executionStreams:hub});
  const runtime=await resolve(cfg,access,task,async()=>{});
  const original=runtime.reasoner;
  runtime.reasoner=(...args)=>{
    const callback=args[11];
    if(callback)args[11]=(index,draft,onVerified)=>{callbacks++;callback(index,draft,onVerified);};
    return original(...args);
  };
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  await entered.promise;
  for(let i=0;i<150&&!callbacks;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(callbacks,1,"actual adapter must deliver candidate before terminal result");
  assert.equal(FreeChatTaskSchema.parse(await kernel.readTask(task.id)).status,"running");
  assert.ok(hub.replay(task.id).events.some(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit"));
  // Read the live preview through the actual authenticated handler while
  // the synthetic provider is deliberately waiting before its final return.
  const event=hub.replay(task.id).events.find(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit");
  if(event?.type!=="reply_block_progress")throw Error("missing preview");
  const running=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  const key={taskId:task.id,turn:running.turn,attemptId:event.attemptId,blockIndex:event.blockIndex,candidateDigest:event.programCandidateDigest!};
  let ready:ReturnType<typeof hub.readProgramPreview>;
  for(let n=0;n<200;n++){ready=hub.readProgramPreview(key,access.session);if(ready)break;await new Promise(r=>setTimeout(r,10));}
  assert.ok(ready,"actual runtime must publish a verified volatile candidate");
  const route="/api/v1/agent/tasks/"+task.id+"/program-ui-preview";
  const params=new URLSearchParams({turn:String(key.turn),attemptId:key.attemptId,blockIndex:String(key.blockIndex),candidateDigest:key.candidateDigest});
  let code=0,response:unknown;let cache="";
  const handler=createCareerTaskHandler({ownerId:"synthetic-native",service:kernel as unknown as CareerTaskService,executionStreams:hub,
    readBody:async()=>{throw Error("unexpected body");},sendJson:(_r,s,data)=>{code=s;response=data;},resolveReasoner:async()=>{throw Error("unexpected dispatch");}});
  const invoke=async(lease=access)=>handler({method:"GET",headers:{},url:route+"?"+params} as IncomingMessage,
    Object.assign(new EventEmitter(),{setHeader(name:string,value:string){if(name==="Cache-Control")cache=value;},destroyed:false,writableEnded:false}) as unknown as ServerResponse,route,lease);
  await invoke();assert.equal(code,200);assert.equal(cache,"no-store");
  assert.deepEqual(response,{identity:ready.identity});
  params.set("codeHash",ready.identity.codeHash);
  await invoke();assert.equal(code,200);assert.deepEqual(response,ready);
  await invoke({...access,session:"other-session"});assert.equal(code,404);
  await invoke({...access,valid:async()=>false});assert.equal(code,403);
  params.set("codeHash","0".repeat(64));await invoke();assert.equal(code,404);
  params.set("codeHash",ready.identity.codeHash);
  let checks=0;await invoke({...access,valid:async()=>++checks<3});assert.equal(code,403);

  release.resolve();
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(requests,1);
  assert.equal(hub.readProgramPreview(key,access.session),undefined);
  await invoke();assert.equal(code,404);

  assert.equal(ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]).artifact.modelDraftDigest,programUiModelCandidateDigest(task.id,program));
  const spans=done.events.filter(e=>e.trace?.programCandidateTiming);
  assert.equal(spans.length,1);
  const span=spans[0]!.trace!.programCandidateTiming!;
  assert.equal(span.disposition,"reused");
  assert.ok(span.probeStartedMs<=span.reasonerReturnedMs && span.probeStartedMs<=span.probeFinishedMs);
  assert.ok(span.finalTakeWaitMs!==undefined);
  const probe=spans[0]!.trace!.validationStages?.filter(stage=>stage.stage==="program_probe");
  assert.equal(probe?.length,1);
  const overlap=Math.max(0,Math.min(span.probeFinishedMs,span.reasonerReturnedMs)-span.probeStartedMs);
  t.diagnostic(JSON.stringify({fixture:"synthetic",reasonerMs:span.reasonerReturnedMs,probeWallMs:span.probeFinishedMs-span.probeStartedMs,overlapMs:overlap,finalAwaitMs:span.finalTakeWaitMs,finalSealMs:probe?.[0]?.elapsedMs}));
 }finally{
  release.resolve();hub.close();await kernel.close();
  if(prev===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=prev;
  await rm(dir,{recursive:true,force:true});
 }
});

for(const authorProfile of [undefined,"program-body-experiment","program-tree-experiment","program-jsx-experiment"] as const)test("cloud-designated synthetic model streams a program through the actual HTTP adapter: "+(authorProfile??"canonical"), {timeout:10_000}, async(t)=>{
 const {createServer}=await import("node:http");
 const {createCareerTaskRuntimeResolver}=await import("../src/tasks/runtime.js");
 const dir=await mkdtemp(join(tmpdir(),"bm-program-http-"));
 const kernel=new AgentTaskKernel({directory:dir,ownerId:"synthetic-http"});
 const hub=new TaskExecutionStreamHub();
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const prev=process.env.BETTERME_DIRECT_FREE_CHAT,prevAuthor=process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 if(authorProfile)process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE=authorProfile;else delete process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;
 const {compileProgramUiBodyDraft,compileProgramUiTreeDraft}=await import("@better-me/agent-contracts");
 const {source,...fields}=program;
 const {compileProgramUiJsxDraft}=await import("../src/kernel/program-jsx-author.js");
 const authored=authorProfile==="program-jsx-experiment"?{...fields,body:`const n=event.type==='press'?Math.min(5,state.n+1):event.type==='reset'?0:state.n;return {state:{n},tree:<stack direction="column"><scene key="scene" label="Position" draw={{viewBox:[0,0,10,10],commands:[{kind:"circle",cx:2+n,cy:5,r:1,fill:"#369"}]}}/><button key="step" label="Advance"/></stack>};`}:authorProfile==="program-tree-experiment"?{...fields,body:"const n=event.type==='press'?Math.min(5,state.n+1):event.type==='reset'?0:state.n;return {state:{n},tree:{kind:'stack',direction:'column',children:[{kind:'scene',key:'scene',label:'Position',draw:{viewBox:[0,0,10,10],commands:[{kind:'circle',cx:2+n,cy:5,r:1,fill:'#369'}]}},{kind:'button',key:'step',label:'Advance'}]}};"}:authorProfile?{...fields,body:source.slice(source.indexOf("=>{")+3,-1)}:program;
 const expected=authorProfile==="program-jsx-experiment"?compileProgramUiJsxDraft(authored)!:authorProfile==="program-tree-experiment"?compileProgramUiTreeDraft(authored)!:authorProfile?compileProgramUiBodyDraft(authored)!:program;
 const encoded=JSON.stringify({kind:"reply",blocks:[authored],content:"Synthetic"}),end=encoded.indexOf('],"content"')+1;
 let requests=0,callbacks=0;
 const server=createServer(async(req,res)=>{
  let body="";for await(const part of req)body+=part;
  requests++;const request=JSON.parse(body);assert.equal(request.stream,true);
  if(authorProfile==="program-jsx-experiment")assert.match(JSON.stringify(request.messages),/lowercase catalog JSX/);else if(authorProfile==="program-tree-experiment")assert.match(JSON.stringify(request.messages),/tree is a nested tree/);else if(authorProfile)assert.match(JSON.stringify(request.messages),/body is only the synchronous JavaScript function body/);
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  const chunk=(content:string,finish_reason:string|null)=>"data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",model:"synthetic-cloud",choices:[{index:0,delta:{content},finish_reason}]})+"\n\n";
  res.write(chunk(encoded.slice(0,end),null));entered.resolve();await release.promise;
  res.end(chunk(encoded.slice(end),null)+chunk("","stop")+"data: [DONE]\n\n");
 });
 try{
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",()=>{server.removeListener("error",reject);resolve();});});const address=server.address();assert.ok(address&&typeof address==="object");
  // Loopback transport; the fixture name exercises actual cloud-designated routing, not a real provider.
  const cfg={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"synthetic-cloud",apiKey:"synthetic",baseUrl:`http://127.0.0.1:${address.port}/v1`}};
  const binding=careerRuntimeBinding(cfg);assert.equal(binding.location,"cloud");
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"program-http",objective:"Synthetic program",idempotencyKey:"program-http",consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:authorProfile?"请设计一个能在回答中直接操作的交互式可视化，点击按钮改变虚构标记的位置。不读取简历、不读取个人记忆、不联网、不调用工具。":input}]}},access));
  hub.prepareTurn(task.id,1);
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as never,routing:{} as never,scan:async()=>{},executionStreams:hub});
  const runtime=await resolve(cfg,access,task,async()=>{});
  const original=runtime.reasoner;
  runtime.reasoner=(...args)=>{const observer=args[11];if(observer)args[11]=(index,draft,onVerified)=>{callbacks++;observer(index,draft,onVerified);};return original(...args);};
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  await entered.promise;
  for(let i=0;i<150&&!callbacks;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(callbacks,1);assert.equal(FreeChatTaskSchema.parse(await kernel.readTask(task.id)).status,"running");
  assert.ok(hub.replay(task.id).events.some(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit"));
  release.resolve();
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(requests,1);
  assert.equal(ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]).artifact.modelDraftDigest,programUiModelCandidateDigest(task.id,expected));
  if(authorProfile==="program-tree-experiment"||authorProfile==="program-jsx-experiment")assert.equal(ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]).artifact.projection,"tree-v1");
  const spans=done.events.filter(e=>e.trace?.programCandidateTiming);
  assert.equal(spans.length,1);
  const span=spans[0]!.trace!.programCandidateTiming!;
  assert.equal(span.disposition,"reused");
  assert.ok(span.probeStartedMs<=span.reasonerReturnedMs && span.probeStartedMs<=span.probeFinishedMs);
  assert.ok(span.finalTakeWaitMs!==undefined);
  const probe=spans[0]!.trace!.validationStages?.filter(stage=>stage.stage==="program_probe");
  assert.equal(probe?.length,1);
  const overlap=Math.max(0,Math.min(span.probeFinishedMs,span.reasonerReturnedMs)-span.probeStartedMs);
  t.diagnostic(JSON.stringify({fixture:"synthetic",reasonerMs:span.reasonerReturnedMs,probeWallMs:span.probeFinishedMs-span.probeStartedMs,overlapMs:overlap,finalAwaitMs:span.finalTakeWaitMs,finalSealMs:probe?.[0]?.elapsedMs}));
 }finally{
  release.resolve();hub.close();await kernel.close();await new Promise<void>(resolve=>server.close(()=>resolve()));
  if(prev===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=prev;
  if(prevAuthor===undefined)delete process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;else process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE=prevAuthor;
  await rm(dir,{recursive:true,force:true});
 }
});

test("candidate attempt records actual clock boundaries: overlap, final await, and discarded work",async()=>{
 const {ProgramReplyCandidateAttempt}=await import("../src/kernel/program-reply.js");
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const authority={id:"candidate-clock",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 const {initialStateJson,...model}=program;
 const real=await verifyProgramUiDraft({...model,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[],modelDraftDigest:programUiModelCandidateDigest(authority.id,program)},{artifactId:"program:candidate-clock:1:0",revision:1});
 let now=0;const barrier=Promise.withResolvers<typeof real>();let calls=0;
 const attempt=new ProgramReplyCandidateAttempt(authority,new AbortController().signal,async()=>{calls++;return barrier.promise;},()=>now);
 now=600;attempt.observe(0,program);await Promise.resolve();assert.equal(calls,1);
 now=1000;attempt.markReasonerReturned();assert.equal(attempt.timing(),undefined);
 const taking=attempt.take(authority,0,program);
 now=1100;barrier.resolve(real);assert.equal(await taking,real);
 assert.deepEqual(attempt.timing(),{basis:"monotonic_reasoner_interval_v1",disposition:"reused",probeStartedMs:600,probeFinishedMs:1100,reasonerReturnedMs:1000,finalTakeWaitMs:100});
 await attempt.dispose();
 now=0;const discardedBarrier=Promise.withResolvers<typeof real>();
 const discarded=new ProgramReplyCandidateAttempt(authority,new AbortController().signal,async()=>discardedBarrier.promise,()=>now);
 now=600;discarded.observe(0,program);await Promise.resolve();
 now=800;discardedBarrier.resolve(real);await new Promise<void>(resolve=>setImmediate(resolve));
 now=1000;discarded.markReasonerReturned();
 assert.equal(await discarded.take(authority,0,{...program,title:"Different"}),undefined);
 assert.deepEqual(discarded.timing(),{basis:"monotonic_reasoner_interval_v1",disposition:"discarded",probeStartedMs:600,probeFinishedMs:800,reasonerReturnedMs:1000});
});

test("verified preview is volatile, session-bound and exact; public stream has only candidate metadata",async()=>{
 const {ProgramReplyCandidateAttempt}=await import("../src/kernel/program-reply.js");
 const authority={id:"ct_"+"a".repeat(32),kind:"free_chat",turn:1,status:"running",revision:2,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 const abort=new AbortController();
 const attempt=new ProgramReplyCandidateAttempt(authority,abort.signal);
 const hub=new TaskExecutionStreamHub();hub.prepareTurn(authority.id,2);
 const recorder=hub.beginTurn(authority.id,{onClosedProgram:attempt.observe,previewLease:access});
 try{
 recorder.observeReplyWire(JSON.stringify(wire));
 const event=hub.replay(authority.id).events.find(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit");
 if(event?.type!=="reply_block_progress")throw Error("missing candidate");
 const key={taskId:authority.id,turn:1,attemptId:event.attemptId,blockIndex:0,candidateDigest:event.programCandidateDigest!};
 let ready:ReturnType<typeof hub.readProgramPreview>;
 for(let n=0;n<200;n++){ready=hub.readProgramPreview(key,access.session);if(ready)break;await new Promise(r=>setTimeout(r,10));}
 assert.ok(ready);
 assert.equal(ready.identity.candidateDigest,key.candidateDigest);
 assert.equal(hub.readProgramPreview(key,"another-session"),undefined);
 assert.equal(hub.readProgramPreview({...key,turn:2},access.session),undefined);
 assert.equal(hub.readProgramPreview({...key,codeHash:"0".repeat(64)},access.session),undefined);
 assert.doesNotMatch(JSON.stringify(hub.replay(authority.id)),/initialStateJson|source|Synthetic motion/);
 ready.block.artifact.source="tampered";
 assert.notEqual(hub.readProgramPreview(key,access.session)?.block.artifact.source,"tampered");
 hub.invalidateSession(access.session);
 assert.equal(hub.readProgramPreview(key,access.session),undefined);
 }finally{await attempt.dispose();hub.close();}
});

test("late verification cannot register after the originating session or attempt is superseded",async()=>{
 const {ProgramReplyCandidateAttempt}=await import("../src/kernel/program-reply.js");
 const authority={id:"ct_"+"b".repeat(32),kind:"free_chat",turn:1,status:"running",revision:2,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 for(const invalidate of ["session","attempt","terminal","abort"]){
  const abort=new AbortController(),attempt=new ProgramReplyCandidateAttempt(authority,abort.signal);
  const hub=new TaskExecutionStreamHub();hub.prepareTurn(authority.id,2);
  const called=Promise.withResolvers<void>(),release=Promise.withResolvers<boolean>();
  const recorder=hub.beginTurn(authority.id,{onClosedProgram:attempt.observe,previewLease:{session:access.session,valid:()=>{called.resolve();return release.promise;}}});
  try{
   recorder.observeReplyWire(JSON.stringify(wire));
   const event=hub.replay(authority.id).events.find(e=>e.type==="reply_block_progress"&&e.status==="awaiting_commit");
   if(event?.type!=="reply_block_progress")throw Error("missing candidate");
   const key={taskId:authority.id,turn:1,attemptId:event.attemptId,blockIndex:0,candidateDigest:event.programCandidateDigest!};
   await called.promise;
   if(invalidate==="session")hub.invalidateSession(access.session);
   else if(invalidate==="attempt")hub.beginTurn(authority.id);
   else if(invalidate==="terminal")hub.finishTurn({id:authority.id,status:"awaiting_answer",revision:3,error:undefined});
   else abort.abort();
   release.resolve(true);
   await new Promise(r=>setImmediate(r));
   assert.equal(hub.readProgramPreview(key,access.session),undefined,invalidate);
  }finally{release.resolve(false);await attempt.dispose();hub.close();}
 }
});

test("program draft rejection identifies exact allowed fields without leaking authored values or unknown keys",async()=>{
 const {validateReplyDocumentCandidate,ReplyDocumentValidationError}=await import("../src/kernel/reply-document-acceptance.js");
 const task={id:"draft-feedback-fixture",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 for(const [block,hint] of [
   [{...program,runtime:"PRIVATE_DRAFT_RUNTIME"},/runtime: use exactly quickjs-ui-v1/],
   [{...program,source:""},/source: provide one nonempty synchronous JavaScript function expression/],
   [{...program,title:42},/title: omit or provide a nonempty string/],
   [{...program,initialStateJson:{private:"PRIVATE_DRAFT_VALUE"}},/initialStateJson: provide a JSON string/],
   [{...program,initialStateJson:"{PRIVATE_DRAFT_VALUE"},/initialStateJson must contain valid JSON data/],
   [{...program,initialStateJson:'{"constructor":"PRIVATE_DRAFT_VALUE"}'},/initialStateJson: use bounded plain JSON/],
   [{...program,PRIVATE_DRAFT_KEY:"PRIVATE_DRAFT_VALUE",artifact:{}},/draft: remove all undeclared keys/],
 ] as const){
  const candidate=await sealProgramReplyBlocks({...wire,blocks:[block]},task,new AbortController().signal);
  assert.throws(()=>validateReplyDocumentCandidate(candidate),(e:unknown)=>e instanceof ReplyDocumentValidationError&&hint.test(e.feedback)&&!/PRIVATE_DRAFT/.test(e.feedback),String(hint));
 }
 const accepted=await sealProgramReplyBlocks(wire,task,new AbortController().signal);
 assert.doesNotThrow(()=>validateReplyDocumentCandidate(accepted));
});

test("program draft rejection differentiates missing, wrong type, empty and UTF-8 size without revealing author data",async()=>{
 const {validateReplyDocumentCandidate,ReplyDocumentValidationError}=await import("../src/kernel/reply-document-acceptance.js");
 const task={id:"draft-feedback-fixture",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}} as unknown as FreeChatTask;
 for(const [patch,expected] of [
  [{source:undefined},/source\.missing/],
  [{source:{key:"PRIVATE_DRAFT_VALUE"}},/source\.wrong_type.*object/],
  [{source:[]},/source\.wrong_type.*array/],
  [{source:null},/source\.wrong_type.*null/],
  [{source:""},/source\.empty/],
  [{source:"  \n\t "},/source\.empty/],
  [{source:"中".repeat(4097)},/source\.utf8_too_large.*12291.*12288/],
  [{source:"x".repeat(12289)},/source\.utf8_too_large.*12289.*12288/],
  [{initialStateJson:undefined},/initialStateJson\.missing/],
  [{initialStateJson:{key:"PRIVATE_DRAFT_VALUE"}},/initialStateJson\.wrong_type.*object/],
  [{initialStateJson:""},/initialStateJson\.empty/],
  [{initialStateJson:"  \n "},/initialStateJson\.empty/],
  [{initialStateJson:'"'+ "中".repeat(1365)+'"'},/initialStateJson\.utf8_too_large.*4097.*4096/],
  [{initialStateJson:"{PRIVATE_DRAFT_VALUE"},/initialStateJson\.invalid_json/],
  [{initialStateJson:'{"constructor":"PRIVATE_DRAFT_VALUE"}'},/initialStateJson\.unsafe_key/],
  [{initialStateJson:"[".repeat(17)+"0"+"]".repeat(17)},/initialStateJson\.depth_limit/],
  [{initialStateJson:'{"value":1e309}'},/initialStateJson\.nonfinite_number/],
  [{initialStateJson:JSON.stringify(Array(800).fill(""))},/initialStateJson\.bounded_data_limit/],
 ] as const){
  const candidate=await sealProgramReplyBlocks({...wire,blocks:[{...program,...patch}]},task,new AbortController().signal);
  assert.deepEqual((candidate as {blocks:unknown[]}).blocks,[{kind:"program_invalid"}]);
  assert.throws(()=>validateReplyDocumentCandidate(candidate),(e:unknown)=>e instanceof ReplyDocumentValidationError&&expected.test(e.feedback)&&!/PRIVATE_DRAFT|中{2}/u.test(e.feedback)&&e.feedback.length<=660,String(expected));
 }
 const multiplyInvalid=await sealProgramReplyBlocks({...wire,blocks:[{...program,source:undefined,initialStateJson:[],title:42,subtitle:42,runtime:"PRIVATE_DRAFT_RUNTIME",PRIVATE_DRAFT_KEY:true}]},task,new AbortController().signal);
 assert.throws(()=>validateReplyDocumentCandidate(multiplyInvalid),(e:unknown)=>e instanceof ReplyDocumentValidationError&&e.feedback.includes("source.missing")&&e.feedback.includes("initialStateJson.wrong_type")&&!e.feedback.includes("PRIVATE_DRAFT")&&e.feedback.length<=660);
});

test("actual short program repair receives exact failure guidance but not rejected source and seals the repaired reply",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"bm-program-draft-retry-"));
 const store=new AgentTaskKernel({directory:dir,ownerId:"synthetic-program"});
 const prompts:string[]=[];
 try{
  const task=FreeChatTaskSchema.parse(await store.createTask({kind:"free_chat",workspaceKey:"program-test",objective:"Synthetic program repair",idempotencyKey:"program-repair",consent:true,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  await store.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{
   runtimeFingerprint:"synthetic-program",supportsChatPlanning:false,
   reasoner:async(prompt)=>{
    prompts.push(prompt);
    return JSON.stringify(prompts.length===1?{...wire,blocks:[{...program,source:{private:"PRIVATE_FAILED_SOURCE_SENTINEL"}}]}:wire);
   }
  },access);
  let done:FreeChatTask=task;
  for(let n=0;n<300;n++){done=FreeChatTaskSchema.parse(await store.readTask(task.id));if(done.status!=="running")break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(done.status,"awaiting_answer",done.error);
  assert.equal(done.usage.modelCalls,2);
  assert.equal(done.usage.toolCalls,0);
  assert.equal(prompts.length,2);
  assert.match(prompts[1]!,/source\.wrong_type observed=object/);
  assert.match(prompts[1]!,/rewrite compact source, preserve required interaction/);
  assert.doesNotMatch(prompts[1]!,/PRIVATE_FAILED_SOURCE_SENTINEL/);
  const block=ProgramUiBlockSchema.parse(done.reply?.blocks?.[0]);
  assert.equal(block.receipt.interactionChecked,true);
 }finally{await store.close();await rm(dir,{recursive:true,force:true});}
});
