import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {mkdtemp,rm} from "node:fs/promises";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {AgentTaskSchema,careerRuntimeBinding,type AgentTask} from "@better-me/agent-contracts";
import {MemorySaver} from "../../agent-host/tests/fixtures/checkpointer";
import {createAgentServer} from "../../agent-host/src/server";
import {registerTestIdentity} from "../../agent-host/tests/fixtures/identity";
import {createFreeChatTaskClient} from "../src/services/free-chat-task-client";
import {createExperienceRefineTaskClient} from "../src/services/experience-refine-task-client";
import {createUnderstandingClient} from "../src/services/understanding-client";
import {activatePrincipal} from "../src/lib/identity";
import {createTaskLedgerClient,assertTaskScope} from "../src/services/agent-task-scope";
import { importWithStyles } from "./fixtures/import-with-styles";

const { mapFreeChatTaskMessages } = await importWithStyles(() => import("../src/components/agent-workspace/companion-helpers"));

test("free chat consults selected guidance and resolves the exact AG-UI question once", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-interrupt-"));
  const prompts: string[] = [];
  const authToken = "synthetic-clarification-token";
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken, allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async prompt => {
      prompts.push(prompt);
      if (prompts.length === 1) return JSON.stringify({ kind: "load_skills", skills: ["ag-ui", "grill-me"] });
      if (prompts.length === 2) return JSON.stringify({ kind: "reply", content: "请选择。", actions: [{
        type: "clarification_bundle", title: "项目取舍", questions: [{
          id: "priority", prompt: "PRIVATE_QUESTION", recommendedOptionId: "b",
          options: [{ id: "a", label: "方案甲" }, { id: "b", label: "方案乙" }],
        }],
      }] });
      return JSON.stringify({ kind: "reply", content: "完成。" });
    },
  });
  t.after(async () => {
    activatePrincipal(undefined);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const identity = await registerTestIdentity(baseUrl, authToken, "synthetic-skills-owner");
  activatePrincipal(identity.principal);
  let lostRead=false, dispatches=0;
  let submission: Request | undefined;
  const fetcher: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer " + authToken);
    const request = new Request(url, { ...init, headers });
    if (request.method === "POST" && request.url.endsWith("/ag-ui")) {
      dispatches++;
      submission = request.clone();
      const body = await request.clone().json() as { resume:[{payload:{message:Record<string,unknown>}}] };
      assert.equal(body.resume[0].payload.message.uiMode,"interactive");
      assert.equal(Object.hasOwn(body.resume[0].payload.message, "adaptiveUi"), false);
      assert.deepEqual(Object.keys(body.resume[0].payload.message).sort(), ["content", "id", "role", "uiMode"]);
      // Real server strict allowlist and canonical runtime both apply.
      for(const invalid of [{uiMode:"unknown"},{adaptiveUi:false},{adaptive:[]},{attachments:[]},{meta:{}},{requestedAction:"clarification_bundle"}]){
        const rejected=structuredClone(body);Object.assign(rejected.resume[0].payload.message,invalid);
        const result=await fetch(request.url,{method:"POST",headers:request.headers,body:JSON.stringify(rejected)});
        assert.equal(result.status,400);
        assert.deepEqual(await result.json(),{error:"invalid_task_request"});
      }
      assert.equal(prompts.length,2);
    }
    if (submission && request.method==="GET" && !lostRead && request.url===submission.url.slice(0,-6)) {
      lostRead=true;
      return new Response("", {status:503});
    }
    return fetch(request);
  };
  const client = createFreeChatTaskClient({ baseUrl, fetch: fetcher, pollMs: 10 });
  const scope = { workspaceKey: "companion:skills", rootScopeKey: "skill-scope",
    runtime: { kind: "model" as const, modelSettings: { provider: "ollama" as const, baseUrl: "http://127.0.0.1:1/v1", model: "fixture" } } };
  const first = { id: "first", role: "user" as const, content: "一起梳理需求" };
  const response = await client.send({ ...scope, messages: [first] });
  assert.match(prompts[0]!, /load_skills/);
  assert.match(prompts[1]!, /Guidance selected for this turn/);
  const id = response.meta!.taskId!;
  const stream = await fetcher(baseUrl + "/api/v1/agent/tasks/" + id + "/ag-ui");
  const frames = await stream.text();
  assert.match(frames, /"questionCount":1/);
  assert.match(frames, /"outcome":\{"type":"interrupt"/);
  assert.match(frames, /"skills":\["ag-ui","grill-me"\]/);
  assert.doesNotMatch(frames, /PRIVATE_QUESTION|方案乙/);
  const second = { id: "answer", role: "user" as const, content: "选择方案乙", uiMode: "interactive" as const, adaptiveUi: true as const };
  const messages = [...mapFreeChatTaskMessages(await client.get(id)), second];
  await assert.rejects(client.send({ ...scope, messages, clarificationReplyTo: "wrong" }), { code: "task_revision_conflict" });
  await assert.rejects(client.send({ ...scope, messages:[...messages.slice(0,-1),{...second,attachments:[]}], clarificationReplyTo: response.id }),{code:"invalid_task_request",message:/交互选项保留/});
  await assert.rejects(client.send({ ...scope, messages:[...messages.slice(0,-1),{...second,adaptive:[{type:"text",text:"client block"}]}], clarificationReplyTo: response.id }),{code:"invalid_task_request"});
  assert.equal(submission,undefined);
  const result = await client.send({ ...scope, messages, clarificationReplyTo: response.id });
  assert.ok(submission);
  assert.equal(lostRead,true);
  assert.equal(dispatches,1);
  assert.equal(result.meta?.taskId, id);
  assert.match(prompts[2]!, /选择方案乙/);
  assert.doesNotMatch(prompts[2]!, /Guidance selected for this turn/);
  assert.equal((await fetch(submission)).status, 409);
  const saved = await client.get(id);
  const completed = await fetcher(baseUrl + "/api/v1/agent/tasks/" + id + "/ag-ui");
  assert.match(await completed.text(), /"outcome":\{"type":"success"/);
  assert.equal(saved.turn, 2);
  assert.equal(saved.conversation.messages.find(message=>message.id===second.id)?.uiMode,"interactive");
  assert.equal(saved.conversation.messages.find(message=>message.id===second.id)?.adaptiveUi,undefined);
  assert.equal(saved.usage.modelCalls, 3);
  assert.equal(prompts.length, 3);
});

test("a confirmed model switch continues completed chat text in the same ledger and excludes previously shared material", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-model-handoff-"));
  const calls: Array<{ model: string; prompt: string }> = [];
  const releaseFirst = Promise.withResolvers<void>();
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken: "synthetic-handoff-token", allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async runtime => async prompt => {
      assert.equal(runtime.kind, "model");
      calls.push({ model: runtime.modelSettings.model, prompt });
      if (calls.length === 1) await releaseFirst.promise;
      return { text: JSON.stringify({ kind: "reply", content: "合成回复 " + calls.length }), finishReason: "stop" };
    },
  });
  t.after(async () => {
    releaseFirst.resolve();
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const identity = await registerTestIdentity(baseUrl, "synthetic-handoff-token", "handoff-test-owner");
  activatePrincipal(identity.principal);
  const fetcher: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer synthetic-handoff-token");
    return fetch(url, { ...init, headers });
  };
  const client = createFreeChatTaskClient({ baseUrl, fetch: fetcher, pollMs: 5 });
  const scope = { workspaceKey: "companion:synthetic-handoff", rootScopeKey: "synthetic-handoff-scope" };
  const runtime = (model: string) => ({
    kind: "model" as const, modelSettings: { provider: "ollama" as const, baseUrl: "http://127.0.0.1:1/v1", model },
  });
  const first = { id: "first-user", role: "user" as const, content: "历史用户原文", references: [
    { type: "resume_text" as const, sourceLabel: "合成履历", text: "PRIVATE_REFERENCE_ONLY" },
  ] };
  const stages: string[] = [];
  const original = await client.send({ ...scope, runtime: runtime("first-model"), messages: [first], context: { sharedMemory: "PRIVATE_CONTEXT_ONLY" },
    signal: AbortSignal.timeout(12_000),
    onAgUiState: state => {
      if (state.chatStage) stages.push(state.chatStage);
      if (state.chatStage === "generating") releaseFirst.resolve();
    },
  });
  assert.ok(stages.includes("generating"));
  assert.equal(original.meta?.runTrace?.modelCalls, 1);
  assert.ok(original.meta?.runTrace?.modelAt);
  const oldId = original.meta!.taskId!;
  const draft = { id: "next-user", role: "user" as const, content: "换模型后的当前草稿" };
  const messages = [...mapFreeChatTaskMessages(await client.get(oldId)), draft];
  await assert.rejects(client.send({ ...scope, runtime: runtime("second-model"), messages }), { code: "runtime_binding_changed" });
  assert.equal(calls.length, 1);
  const continued = await client.send({ ...scope, runtime: runtime("second-model"), messages, handoffTaskId: oldId, context: { sharedMemory: "DO_NOT_COPY_CONTEXT" } });
  const newId = continued.meta!.taskId!;
  const nextTask = await client.get(newId);
  assert.equal(nextTask.parentTaskId, oldId);
  assert.equal(nextTask.rootTaskId, oldId);
  assert.equal(nextTask.rootLedger?.usage.modelCalls, 2);
  assert.match(calls[1]!.prompt, /历史用户原文.*合成回复 1.*换模型后的当前草稿/s);
  assert.doesNotMatch(calls[1]!.prompt, /PRIVATE_REFERENCE_ONLY|PRIVATE_CONTEXT_ONLY|DO_NOT_COPY_CONTEXT/);
  assert.equal((await client.get(oldId)).conversation.messages.length, 2);
  await client.send({ ...scope, runtime: runtime("second-model"), messages: [...mapFreeChatTaskMessages(nextTask), { id: "subsequent-user", role: "user", content: "同一个对话继续追问" }] });
  assert.deepEqual(calls.map(call => call.model), ["first-model", "second-model", "second-model"]);
  assert.equal((await client.get(newId)).rootLedger?.usage.modelCalls, 3);
});

test("production facade clients with distinct view keys share one authenticated scope, runtime and hard model ceiling",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-web-root-scope-"));let calls=0,adapters=0,holdNext=false;const wire:{path:string;body?:Record<string,unknown>}[]=[],entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();
  const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic",baseUrl:"http://127.0.0.1:1/v1"}},runtimeBinding=careerRuntimeBinding(runtime),rootScopeKey="synthetic-resume-document",budget={maxModelCalls:4,maxToolCalls:7,maxActiveMs:60000};
  t.after(async()=>{finish.resolve(JSON.stringify({kind:"reply",content:"迟到的合成输出"}));activatePrincipal(undefined);if(server){const current=server;await new Promise<void>(resolve=>current.close(()=>resolve()));}await rm(directory,{recursive:true,force:true});});
  const server:http.Server=createAgentServer({host:"127.0.0.1",port:0,authToken:"synthetic-scope-token",allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),checkpointer:new MemorySaver() as never,
    careerTaskReasoner:async()=>{adapters++;return async(_prompt,_signal,phase)=>{calls++;if(holdNext){holdNext=false;entered.resolve();return {finishReason:"stop",text:await finish.promise};}return {finishReason:"stop",text:JSON.stringify(phase==="experience_refine"?{questions:["你亲手做了什么？"],rationale:"缺事实先问",evidenceQuotes:[]}:phase==="project_understanding"?{kind:"reply",message:"先确认项目语义。",understanding:{summary:"项目边界待本人确认。",terms:[],boundaries:[],claims:[],unknowns:["本人贡献未知"]},readyForConfirmation:false,question:{id:"scope",text:"回执表示什么？",why:"先确认共同术语",options:[{id:"done",label:"动作完成"}],allowMultiple:false}}:{kind:"reply",content:"只按已授权信息回答。"})};};}});
  await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");const baseUrl=`http://127.0.0.1:${address.port}`,identity=await registerTestIdentity(baseUrl,"synthetic-scope-token","web-scope-owner");activatePrincipal(identity.principal);
  const fetcher:typeof fetch=async(url,init)=>{wire.push({path:new URL(String(url)).pathname,...(init?.body?{body:JSON.parse(String(init.body))}:{})});const headers=new Headers(init?.headers);for(const [key,value]of Object.entries(identity.headers))headers.set(key,value);headers.set("Authorization","Bearer synthetic-scope-token");return fetch(url,{...init,headers});};
  const call=async(suffix:string,body?:unknown)=>{const response=await fetcher(`${baseUrl}/api/v1/agent/tasks${suffix}`,{method:body===undefined?"GET":"POST",...(body===undefined?{}:{body:JSON.stringify(body)})});const raw=await response.json();assert.ok(response.ok,JSON.stringify(raw));return raw;};
  const root=AgentTaskSchema.parse((await call("",{kind:"free_chat",workspaceKey:"explicit-root",rootScopeKey,objective:"已明确核对的工作区总额度",runtimeBinding,budget,conversation:{messages:[{id:"root-user",role:"user",content:"合成总额度"}]},consent:true,idempotencyKey:"synthetic-scope-root"})).task);
  const options={baseUrl,fetch:fetcher,pollMs:5},chat=createFreeChatTaskClient(options),refine=createExperienceRefineTaskClient(options),project=createUnderstandingClient(options);
  await Promise.all(["advisor","companion"].map(view=>chat.send({workspaceKey:`${view}:same-resume`,rootScopeKey,runtime,messages:[{id:`${view}-u1`,role:"user",content:`合成 ${view} 问题`}]})));
  const session=await project.createSession({workspaceKey:"writing-session",rootScopeKey,projectKey:"project-field",label:"合成项目",sourceText:"参与接口测试。",runtimeBinding});
  await project.startTurn(session.id,{expectedRevision:session.revision,idempotencyKey:"synthetic-project-turn",answer:"",selectedOptionIds:[],consentToSend:true,runtime});
  for(let i=0;i<200;i++){if((await project.getSession(session.id)).phase!=="running")break;await delay(5);}
  assert.equal((await project.getSession(session.id)).phase,"awaiting-answer");
  await refine.refine({workspaceKey:"writing:separate-note",rootScopeKey,parentTaskId:session.id,refinement:{source:{targetRef:{kind:"profile_headline",locale:"zh"},label:"合成字段",text:"参与接口测试。"}},supplement:"",supplementConfirmed:true,runtime});
  const tasks=(await call("")).tasks.map((row:unknown)=>AgentTaskSchema.parse(row)) as AgentTask[];
  assert.equal(tasks.length,5);assert.ok(tasks.every(task=>task.rootScopeKey===rootScopeKey&&task.rootTaskId===root.id&&task.rootLedger!.usage.modelCalls===4&&task.budget.maxModelCalls===4));
  assert.equal(tasks.find(task=>task.kind==="experience_refine")!.parentTaskId,session.id);assert.equal(adapters,1);assert.equal(calls,4);
  await assert.rejects(chat.send({workspaceKey:"advisor:new-message",rootScopeKey,runtime,messages:[{id:"over-limit",role:"user",content:"不能另领额度"}]}),/额度已用尽/);assert.equal(calls,4);assert.equal(adapters,1);
  const createBodies=wire.filter(row=>row.path==="/api/v1/agent/tasks"&&row.body).map(row=>row.body!);
  assert.ok(createBodies.slice(1).every(body=>!("budget" in body)),"schema defaults must not request a fresh ceiling");assert.ok(wire.every(row=>row.path.startsWith("/api/v1/agent/tasks")));
  const ledger=createTaskLedgerClient(options),view=await ledger.read(rootScopeKey);assert.ok(view);assert.equal(view.root.rootLedger!.usage.modelCalls,4);
  const adjusted=await ledger.budget(view.root,{...budget,maxModelCalls:5});assert.equal(adjusted.rootLedger!.usage.modelCalls,4);assert.equal(calls,4,"manual metadata adjustment never starts a model");
  await chat.send({workspaceKey:"advisor:new-message",rootScopeKey,runtime,messages:[{id:"over-limit",role:"user",content:"不能另领额度"}]});assert.equal(calls,5);assert.equal(adapters,1);assert.equal((await ledger.read(rootScopeKey))!.root.rootLedger!.usage.modelCalls,5);
  assert.throws(()=>assertTaskScope({...adjusted,rootScopeKey:undefined},rootScopeKey),/旧记录尚未关联/);
  const beforePause=(await ledger.read(rootScopeKey))!;await ledger.budget(beforePause.root,{...budget,maxModelCalls:6});holdNext=true;
  const pending=chat.send({workspaceKey:"companion:pending-group-stop",rootScopeKey,runtime,messages:[{id:"pending-u1",role:"user",content:"合成整组停止"}]}).then(()=>{throw Error("paused task must not return a successful reply");},error=>error);
  await entered.promise;const running=(await ledger.read(rootScopeKey))!;assert.ok(running.members.some(task=>task.status==="running"));
  await ledger.pause(running.root);const stopped=await pending;assert.ok(stopped instanceof Error);assert.equal(calls,6);assert.equal(adapters,1);
  finish.resolve(JSON.stringify({kind:"reply",content:"迟到的合成输出"}));await delay(20);
  const afterPause=(await ledger.read(rootScopeKey))!,child=afterPause.members.find(task=>task.workspaceKey==="companion:pending-group-stop")!;
  assert.equal(child.kind,"free_chat");assert.equal(child.status,"paused");if(child.kind==="free_chat")assert.equal(child.reply,undefined);
  assert.equal(afterPause.root.status,"ready","stopping a running descendant preserves its non-running root");assert.equal(afterPause.root.rootLedger!.usage.modelCalls,6);assert.ok(wire.some(row=>row.path.endsWith("/pause-group")));
});

test("production legacy association HTTP/client retains original usage, rejects stale consent and reconciles a lost receipt without replay",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-scope-association-http-"));let calls=0,adapters=0,loseReceipt=false;const writes:string[]=[];
  const server=createAgentServer({host:"127.0.0.1",port:0,authToken:"synthetic-association-token",allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),checkpointer:new MemorySaver() as never,
    careerTaskReasoner:async()=>{adapters++;return async()=>{calls++;return {finishReason:"stop",text:JSON.stringify({kind:"reply",content:"  合成完整答复😀\r\nEND  "})};};}});
  t.after(async()=>{activatePrincipal(undefined);await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(directory,{recursive:true,force:true});});
  await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");const baseUrl=`http://127.0.0.1:${address.port}`,identity=await registerTestIdentity(baseUrl,"synthetic-association-token","legacy-association-owner");activatePrincipal(identity.principal);
  const fetcher:typeof fetch=async(url,init)=>{const route=new URL(String(url)).pathname;if(init?.method==="POST")writes.push(route);const headers=new Headers(init?.headers);for(const [key,value]of Object.entries(identity.headers))headers.set(key,value);headers.set("Authorization","Bearer synthetic-association-token");const response=await fetch(url,{...init,headers});if(loseReceipt&&route.endsWith("/associate-scope")){loseReceipt=false;await response.text();throw new Error("synthetic lost acknowledgment after durable association");}return response;};
  const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-association",baseUrl:"http://127.0.0.1:1/v1"}},options={baseUrl,fetch:fetcher,pollMs:5},chat=createFreeChatTaskClient(options),ledger=createTaskLedgerClient(options),scope="合成旧简历/😀";
  await chat.send({workspaceKey:"old-advisor",runtime,messages:[{id:"old-user",role:"user",content:"  旧原文😀\r\n不截取  "}]});
  assert.equal(await ledger.read(scope),undefined);assert.equal(calls,1);const preview=await ledger.legacy(scope),candidate=preview.candidates[0]!;assert.equal(candidate.ledger.usage.modelCalls,1);assert.ok(candidate.previewToken);
  const malformed=await fetcher(`${baseUrl}/api/v1/agent/tasks/${candidate.rootTaskId}/associate-scope`,{method:"POST",body:JSON.stringify({rootScopeKey:scope,previewToken:candidate.previewToken,consent:true})});assert.equal(malformed.status,400);assert.equal((await malformed.json()).error,"invalid_task_request");assert.equal(await ledger.read(scope),undefined);
  loseReceipt=true;await assert.rejects(ledger.associate(scope,candidate),/尚未确认/);assert.equal(calls,1);assert.equal(adapters,1);
  const recovered=await ledger.read(scope);assert.ok(recovered);assert.equal(recovered.root.id,candidate.rootTaskId);assert.equal(recovered.root.rootLedger!.usage.modelCalls,1);
  const before=writes.length;await ledger.read(scope);await ledger.legacy(scope);assert.equal(writes.length,before,"reconciliation reads do not replay the association or model");
  const acknowledged=await ledger.associate(scope,candidate);assert.equal(acknowledged.association.effect,"records_and_usage_only");assert.equal(calls,1);
  assert.equal((await ledger.legacy(scope)).candidates.length,0);
  await chat.send({workspaceKey:"new-companion",rootScopeKey:scope,runtime,messages:[{id:"new-user",role:"user",content:"新的明确授权原文"}]});
  const next=(await ledger.read(scope))!;assert.equal(next.root.id,candidate.rootTaskId);assert.equal(next.members.length,2);assert.equal(next.root.rootLedger!.usage.modelCalls,2);assert.equal(calls,2);assert.equal(adapters,1);
  assert.ok(writes.every(route=>route.startsWith("/api/v1/agent/tasks")));assert.equal(writes.filter(route=>route.endsWith("/start")).length,2);
});
