import assert from "node:assert/strict";
import test,{after} from "node:test";
import {registerHooks} from "node:module";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import {Window} from "happy-dom";
import type {PersonalStatement,ProjectedResume} from "@better-me/core";
import {AgentTaskSchema,JdMatchMaterialSchema,MockInterviewFocusSchema,careerRuntimeBinding,type MockInterviewTask,type JdMatchTask} from "@better-me/agent-contracts";
import {createAgentServer} from "../../agent-host/src/server";
import {MemorySaver} from "../../agent-host/tests/fixtures/checkpointer";
import {registerTestIdentity} from "../../agent-host/tests/fixtures/identity";
import {activatePrincipal} from "../src/lib/identity";
import {createFreeChatTaskClient} from "../src/services/free-chat-task-client";
import {createMockInterviewTaskClient} from "../src/services/mock-interview-task-client";
import {understandingModelRuntime} from "../src/services/understanding-client";
import {createInterviewSelection,InterviewSelectionSchema,mockInterviewPracticeSeed,requestMockInterview} from "../src/lib/mock-interview-launch";
import {createHash} from "node:crypto";
import {jdMatchResumeMaterial} from "../src/services/jd-match-task-client";
import {AgentTaskClientError} from "../src/services/agent-task-transport";

const css=registerHooks({load(url,context,next){return url.endsWith(".css")?{source:"export {};",format:"module",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"http://127.0.0.1:5198"}),globals={window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,
  HTMLTextAreaElement:dom.HTMLTextAreaElement,CustomEvent:dom.CustomEvent,requestAnimationFrame:dom.requestAnimationFrame.bind(dom),cancelAnimationFrame:dom.cancelAnimationFrame.bind(dom),IS_REACT_ACT_ENVIRONMENT:true};
const descriptors=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
for(const [key,value]of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const React=await import("react");descriptors.set("React",Object.getOwnPropertyDescriptor(globalThis,"React"));Object.defineProperty(globalThis,"React",{configurable:true,writable:true,value:React});
const {createElement,act}=React,{createRoot}=await import("react-dom/client"),{AgentWorkspace}=await import("../src/components/AgentWorkspace"),{JdMatchDrawer}=await import("../src/components/JdMatchDrawer");
const originalFetch=globalThis.fetch;
after(()=>{css.deregister();dom.happyDOM.abort();for(const [key,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);});
const resume:ProjectedResume={locale:"zh",templateId:"zh-classic",profile:{displayName:"合成验收",links:[],traits:[],targetRoles:[]},experiences:[{id:"e1",type:"work",org:"合成设备部",title:"软件工程师",start:"2025-01",end:null,techStack:["C#"],claims:[{id:"c1",kind:"action",text:"只参与测试环境的接口校验，不负责生产上线。延迟从 200 ms 降至 500 ms。",tags:[]}]}]};
const personalStatements: readonly PersonalStatement[] = [{
  id: "retry-tests", kind: "user_statement", text: "我在测试环境复查过异常重试。", taskId: "synthetic-fact-task", approvedAt: "2026-11-25T00:00:00.000Z",
  evidence: [{ id: "synthetic-answer", hash: "synthetic-hash", label: "本人确认", kind: "user_statement", excerpt: "我在测试环境复查过异常重试。" }],
}];
const job={title:"接口测试工程师",company:"合成企业",description:"岗位要求\n熟悉 C# 与 .NET 接口测试。\n了解异常重试。"};
const config={provider:"ollama" as const,baseUrl:"http://127.0.0.1:1/v1",model:"synthetic-interview-ui",apiKey:"",temperature:0.3},runtime=understandingModelRuntime(config);

test("actual Workspace defense button -> production task client -> authenticated kernel -> answer/follow-up/manual receipt; reload only reads and retains independent drafts",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-interview-web-"));let server:http.Server|undefined,root:ReturnType<typeof createRoot>|undefined,drawerRoot:ReturnType<typeof createRoot>|undefined,calls=0,builds=0;
  const wire:{path:string;method:string}[]=[];const token="synthetic-interview-web";let activeHeaders:Record<string,string>={},dropNextAnswer=false,lastPrompt="";
  try{
    server=createAgentServer({host:"127.0.0.1",port:0,authToken:token,allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),checkpointer:new MemorySaver() as never,
      careerTaskReasoner:async()=>{builds++;return async(prompt,_signal,phase)=>{
        calls++;if(phase==="free_chat")return JSON.stringify({kind:"reply",content:"合成顾问根。"});
        assert.equal(phase,"mock_interview","JD parent preparation cannot run an analysis");lastPrompt=prompt;
        const state=JSON.parse(prompt.split("\n\n").at(-1)!);
        if(state.phase==="interview")return JSON.stringify({kind:"question",content:state.conversation.messages.length>=4?"生产环境尚未核实，测试环境中的重复请求返回了什么？":state.conversation.messages.length?"你如何验证异常重试，哪些范围未覆盖？":"请说明接口测试中的本人职责？",evidenceIds:state.evidence.filter((e:{sourceId:string})=>e.sourceId.startsWith("claim:")).map((e:{id:string})=>e.id)});
        const citation=(sourceId:string)=>state.evidence.find((e:{sourceId:string})=>e.sourceId===sourceId).id;
        return JSON.stringify({kind:"receipt",receipt:{summary:"面试攻防评估回执：仅对合成作答提供反馈。",answers:state.conversation.messages.filter((m:{role:string})=>m.role==="user").map((m:{id:string;content:string},index:number)=>{
          const quote=m.content.split("\n")[0];
          return {answerId:m.id,quote,assessment:"partial",gap:"缺少失败样本和未覆盖范围。",improvedExpression:quote,evidenceIds:[citation("answer:"+m.id),...(index===0?[citation("claim:c1")]:[])]};
        }),nextSteps:["补充实际观察，不补造生产规模。"]}});
      };}});
    await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");const baseUrl=`http://127.0.0.1:${address.port}`;
    const alice=await registerTestIdentity(baseUrl,token,"interview-web-alice"),bob=await registerTestIdentity(baseUrl,token,"interview-web-bob");activeHeaders=alice.headers;activatePrincipal(alice.principal);
    const fetcher:typeof fetch=async(url,init)=>{
      const pathname=new URL(String(url),baseUrl).pathname;
      if(!pathname.startsWith("/api/v1/agent/tasks"))return Response.json({status:"unavailable"});
      wire.push({path:pathname,method:init?.method??"GET"});const headers=new Headers(init?.headers);
      if(dropNextAnswer&&pathname.endsWith("/answer")&&init?.method==="POST"){dropNextAnswer=false;throw new Error("synthetic transport outcome unknown");}
      for(const [key,value]of Object.entries(activeHeaders))headers.set(key,value);headers.set("Authorization",`Bearer ${token}`);
      return originalFetch(baseUrl+pathname,{...init,headers});
    };
    t.mock.method(globalThis,"fetch",fetcher);
    const created=await fetcher(baseUrl+"/api/v1/agent/tasks",{method:"POST",body:JSON.stringify({kind:"free_chat",workspaceKey:"advisor-root",rootScopeKey:"interview-web-scope",objective:"合成顾问根",conversation:{messages:[{id:"root-user",role:"user",content:"核对本人边界。"}]},runtimeBinding:careerRuntimeBinding(runtime),budget:{maxModelCalls:6,maxToolCalls:8,maxActiveMs:60000},consent:true,idempotencyKey:"synthetic-interview-web-root"})});
    const chatRoot=AgentTaskSchema.parse((await created.json()).task);
    await createFreeChatTaskClient({baseUrl,pollMs:5}).send({workspaceKey:"advisor-root",rootScopeKey:"interview-web-scope",runtime,messages:[{id:"root-user",role:"user",content:"核对本人边界。"}]});assert.equal(calls,1);
    const host=document.createElement("div");document.body.append(host);let activations=0;
    const mount=async()=>{root=createRoot(host);await act(async()=>{root!.render(createElement(AgentWorkspace,{workspaceKey:"interview-web-scope",resume,personalStatements,llmConfig:config,job,onOpenConfig(){},onActivate(){activations++;},onNavigateToResume(){},onApplyToResume(){}}));await delay(20);});};
    const until=async(predicate:()=>boolean)=>{for(let i=0;i<150;i++){if(predicate())return;await act(async()=>{await delay(20);});}assert.fail(host.textContent??"Missing UI");};
    const button=(text:string)=>{const found=[...host.querySelectorAll("button")].find(b=>b.textContent?.trim()===text);assert.ok(found,`button ${text}`);return found;};
    const click=async(text:string)=>{await act(async()=>{button(text).click();await delay(5);});};
    const fill=async(input:HTMLTextAreaElement,value:string)=>{await act(async()=>{Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(input,value);input.dispatchEvent(new dom.Event("input",{bubbles:true}));});};
    const authorize=async()=>{const checkbox=host.querySelector<HTMLInputElement>(".mock-interview-consent input")!;assert.ok(checkbox);await act(async()=>checkbox.click());};
    await mount();const originalComposer=[...host.querySelectorAll("textarea")].find(e=>e.placeholder.includes("聊聊"))??[...host.querySelectorAll("textarea")].at(-1)!;
    const ordinaryDraft="普通顾问草稿，切换对练不能清空。";await fill(originalComposer,ordinaryDraft);
    const beforeLaunchPosts=wire.filter(row=>row.method==="POST").length;
    await click("与 AI 顾问对练这道题");await until(()=>Boolean(host.textContent?.includes("尚未开始。"))&&!host.textContent?.includes("正在只读恢复会话"));
    assert.equal(calls,1);assert.equal(wire.filter(row=>row.method==="POST").length,beforeLaunchPosts,"selecting a question only navigates/reads");assert.equal(button("授权并开始对练").disabled,true);
    await authorize();await click("授权并开始对练");await until(()=>host.textContent?.includes("会话状态：awaiting_answer")===true&&Boolean(host.textContent?.includes("请说明接口测试中的本人职责？")));
    assert.equal(calls,2);assert.equal(builds,1);
    const client=createMockInterviewTaskClient({baseUrl,pollMs:5});
    const records=AgentTaskSchema.array().parse((await (await fetcher(baseUrl+"/api/v1/agent/tasks")).json()).tasks);
    const interview=records.find(task=>task.kind==="mock_interview") as MockInterviewTask,parent=records.find(task=>task.kind==="jd_match") as JdMatchTask;
    assert.ok(interview&&parent);assert.equal(parent.status,"ready");assert.equal(parent.usage.modelCalls,0);assert.deepEqual(parent.matching,JSON.parse(JSON.stringify({rawJd:job.description,...jdMatchResumeMaterial(resume,personalStatements)})));assert.equal(interview.parentTaskId,parent.id);assert.equal(interview.rootTaskId,chatRoot.id);
    assert.equal(interview.matching.sessionClaims["statement:retry-tests"],personalStatements[0]!.text);
    assert.deepEqual(interview.matching.allowedProfileEntryIds,["c1"]);
    const answer1="我只参与测试环境的接口校验。\n"+"保留完整作答 😀\r\n".repeat(15)+"ANSWER_ONE_TAIL";
    await fill(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!,answer1);assert.equal(button("结束演练并生成回执").disabled,true,"finish never discards an unsent draft");
    await click("返回顾问");assert.equal(originalComposer.value,ordinaryDraft);assert.ok(originalComposer.isConnected,"normal chat DOM is not replaced");
    await click("回到对练会话");await until(()=>Boolean(host.querySelector(".mock-interview textarea")));
    assert.equal(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!.value,answer1);assert.equal(calls,2);
    await act(async()=>root!.unmount());root=undefined;await mount();await until(()=>Boolean(host.querySelector(".mock-interview textarea")));
    assert.equal(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!.value,answer1);assert.equal(host.querySelector<HTMLInputElement>(".mock-interview-consent input")!.checked,false);assert.equal(calls,2,"reload restores no grant and replays no inference");
    dropNextAnswer=true;await authorize();await click("提交回答并追问");await until(()=>host.textContent?.includes("未收到任务服务回执")===true);
    assert.equal(calls,2);assert.equal(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!.value,answer1);
    await fill(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!,answer1+"REVISED_DRAFT_TAIL");assert.equal(button("提交回答并追问").disabled,true);
    await click("读取现有会话");await until(()=>host.textContent?.includes("会话状态：awaiting_answer")===true);
    await click("已核对当前问题，重新编辑草稿");assert.equal(host.querySelector<HTMLInputElement>(".mock-interview-consent input")!.checked,false);assert.ok(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!.value.endsWith("REVISED_DRAFT_TAIL"));
    await fill(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!,answer1);await authorize();await click("提交回答并追问");await until(()=>host.textContent?.includes("会话状态：awaiting_answer")===true&&host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")?.value==="");
    assert.equal(calls,3);assert.match(host.textContent!,/你如何验证异常重试/);assert.ok(host.textContent!.includes("ANSWER_ONE_TAIL"));
    const stalePosts=wire.filter(row=>row.method==="POST").length;
    const params={workspaceKey:"interview-web-scope",rootScopeKey:"interview-web-scope",matching:interview.matching,focus:interview.interview.focus,runtime};
    await assert.rejects(client.answer(interview,params,"这是旧问题的回答。"),/状态已变化/);assert.equal(wire.filter(row=>row.method==="POST").length,stalePosts);
    const answer2="同事负责接口校验，我验证过测试环境的重复请求，延迟从 500 ms 降至 200 ms，生产环境的效果尚未核实。";
    await fill(host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")!,answer2);await click("提交回答并追问");await until(()=>host.textContent?.includes("会话状态：awaiting_answer")===true&&host.querySelector<HTMLTextAreaElement>(".mock-interview textarea")?.value==="");
    assert.equal(calls,4);await click("结束演练并生成回执");await until(()=>Boolean(host.querySelector('[aria-label="面试攻防评估回执"]')));
    assert.equal(calls,5);assert.equal(builds,1);const complete=await client.get(interview.id);assert.equal(complete.status,"completed");assert.equal(complete.interview.receipt!.answers.length,2);assert.equal(complete.rootLedger!.usage.modelCalls,5);assert.equal(complete.rootLedger!.memberCount,3);
    assert.equal(complete.conversation.messages.find(m=>m.role==="user")!.content,answer1);assert.equal(complete.interview.receipt!.answers[1]!.quote,answer2);
    const reviewCards=host.querySelectorAll(".mock-interview-diagnosis-card");
    assert.equal(reviewCards.length,2);
    const [first,second]=Array.from(reviewCards);
    assert.ok(first!.textContent!.includes("请说明接口测试中的本人职责？"));
    assert.ok(first!.textContent!.includes(resume.experiences[0]!.claims[0]!.text));
    assert.ok(first!.textContent!.includes("ANSWER_ONE_TAIL"),"a short quote must not hide the end of the actual answer");
    assert.ok(second!.textContent!.includes("你如何验证异常重试，哪些范围未覆盖？"));
    assert.ok(!second!.textContent!.includes("生产环境尚未核实，测试环境中的重复请求返回了什么？"));
    const picker=second!.querySelector("select");
    assert.ok(picker,"an answer without a cited claim needs an explicit selection");
    assert.equal(picker.value,"");
    assert.equal(picker.options.length,2,"neither personal statements nor skill labels are resume bullets");
    assert.equal(second!.querySelector(".mock-interview-claim"),null);
    const reviewWrites=wire.filter(row=>row.method==="POST").length;
    await act(async()=>{picker.value="c1";picker.dispatchEvent(new dom.Event("change",{bubbles:true}));});
    assert.ok(second!.querySelector(".mock-interview-claim")!.textContent!.includes(resume.experiences[0]!.claims[0]!.text));
    assert.ok(second!.textContent!.includes("手动选择"));
    assert.match(second!.textContent!,/区分本人工作与团队成果/);
    assert.match(second!.textContent!,/变化方向/);
    assert.doesNotMatch(second!.textContent!,/未说明原句中的全部数字/);
    const copied:string[]=[];
    t.mock.method(dom.navigator.clipboard,"writeText",async(value:string)=>{copied.push(value);});
    await click("复制我的完整原答");
    assert.deepEqual(copied,[answer1],"copy must preserve the entire original, not just the quote or model paraphrase");
    assert.equal(wire.filter(row=>row.method==="POST").length,reviewWrites,"comparing and copying stay local");
    const readStart=wire.length;assert.equal((await client.find(params))!.id,complete.id);await client.get(complete.id);assert.ok(wire.slice(readStart).every(row=>row.method==="GET"));assert.equal(calls,5);
    await assert.rejects(client.answer(complete,{...params,matching:{...params.matching,sessionClaims:{c1:"changed"}}},"不得发旧资料"),/资料或攻防点已变化/);
    await assert.rejects(client.finish(complete,{...params,runtime:{kind:"native",runtimeId:"codex"}}),error=>error instanceof AgentTaskClientError&&error.code==="runtime_binding_changed");assert.equal(calls,5);
    await click("返回顾问");const selection=await createInterviewSelection({matching:complete.matching,focus:complete.interview.focus});
    await act(async()=>{assert.equal(requestMockInterview("other-workspace",selection),false);});
    const drawerHost=document.createElement("div");document.body.append(drawerHost);let closed=0;drawerRoot=createRoot(drawerHost);
    await act(async()=>drawerRoot!.render(createElement(JdMatchDrawer,{workspaceKey:"interview-web-scope",isOpen:true,job,resume,personalStatements,llmConfig:config,onClose(){closed++;},onOpenConfig(){},onApplyToResume(){}})));
    const defenses=[...drawerHost.querySelectorAll("button")].find(b=>b.textContent?.includes("面试攻防防御"));assert.ok(defenses);
    await act(async()=>defenses.click());
    const practice=[...drawerHost.querySelectorAll("button")].find(b=>b.textContent?.trim()==="与 Copilot 模拟对练这道题 →");assert.ok(practice);
    await act(async()=>{practice.click();await delay(20);});
    await until(()=>Boolean(host.querySelector('[aria-label="面试攻防评估回执"]')));assert.equal(activations,1);assert.equal(calls,5);
    assert.equal(closed,1);await act(async()=>drawerRoot!.unmount());drawerRoot=undefined;
    // English behavioral mode from the same defense point is a distinct session, never the Chinese receipt.
    drawerRoot=createRoot(drawerHost);
    await act(async()=>drawerRoot!.render(createElement(JdMatchDrawer,{workspaceKey:"interview-web-scope",isOpen:true,job,resume,personalStatements,llmConfig:config,onClose(){closed++;},onOpenConfig(){},onApplyToResume(){}})));
    await act(async()=>[...drawerHost.querySelectorAll("button")].find(b=>b.textContent?.includes("面试攻防防御"))!.click());
    const modeButton=(text:string)=>{const found=[...drawerHost.querySelectorAll('[data-testid="mock-interview-mode"] button')].find(b=>b.textContent?.trim()===text) as HTMLButtonElement|undefined;assert.ok(found,`mode ${text}`);return found;};
    assert.equal(modeButton("中文").getAttribute("aria-pressed"),"true");assert.equal(modeButton("技术深挖").getAttribute("aria-pressed"),"true");
    await act(async()=>modeButton("English").click());await act(async()=>modeButton("行为面 STAR").click());
    assert.equal(modeButton("English").getAttribute("aria-pressed"),"true");assert.equal(modeButton("行为面 STAR").getAttribute("aria-pressed"),"true");
    const postsBeforeEnglish=wire.filter(row=>row.method==="POST").length;
    await act(async()=>{[...drawerHost.querySelectorAll("button")].find(b=>b.textContent?.trim()==="与 Copilot 模拟对练这道题 →")!.click();await delay(20);});
    await until(()=>host.querySelector('[data-testid="mock-interview-mode-tag"]')?.textContent==="English · 行为面 STAR"&&Boolean(host.textContent?.includes("尚未开始。")));
    assert.ok(!host.querySelector('[aria-label="面试攻防评估回执"]'));assert.match(host.querySelector(".mock-interview h2")!.textContent!,/行为面试对练/);
    assert.equal(calls,5);assert.equal(wire.filter(row=>row.method==="POST").length,postsBeforeEnglish,"selecting a mode only navigates/reads");
    await act(async()=>drawerRoot!.unmount());drawerRoot=undefined;
    await authorize();await click("授权并开始对练");await until(()=>host.textContent?.includes("会话状态：awaiting_answer")===true);
    assert.equal(calls,6);assert.match(lastPrompt,/entire interview in natural professional English/);assert.match(lastPrompt,/STAR/);
    const english=AgentTaskSchema.array().parse((await (await fetcher(baseUrl+"/api/v1/agent/tasks")).json()).tasks).filter(task=>task.kind==="mock_interview").find(task=>task.id!==complete.id) as MockInterviewTask;
    assert.ok(english);assert.equal(english.interview.interviewLanguage,"en");assert.equal(english.interview.interviewTrack,"behavioral");
    assert.notEqual(english.workspaceKey,complete.workspaceKey);assert.notEqual(english.sourceFingerprint,complete.sourceFingerprint);assert.equal(english.parentTaskId,complete.parentTaskId);
    assert.equal((await client.find({...params,mode:{interviewLanguage:"en",interviewTrack:"behavioral"}}))!.id,english.id);assert.equal((await client.find(params))!.id,complete.id);
    await assert.rejects(client.answer(english,params,"mode mismatch"),/资料或攻防点已变化/);
    assert.ok(wire.every(row=>row.path.startsWith("/api/v1/agent/tasks")));
    await act(async()=>root!.unmount());root=undefined;activeHeaders=bob.headers;activatePrincipal(bob.principal);await assert.rejects(client.get(complete.id),/HTTP 404/);assert.equal(calls,6);
  }finally{
    if(root)await act(async()=>root!.unmount());if(drawerRoot)await act(async()=>drawerRoot!.unmount());activatePrincipal(undefined);dom.localStorage.clear();
    if(server){server.closeIdleConnections();const current=server;await new Promise<void>(resolve=>current.close(()=>resolve()));}await rm(directory,{recursive:true,force:true});
  }
});

test("selection identity only extends for non-default interview modes; English practice seeds stay English",async()=>{
  {
    const matching={rawJd:job.description,...jdMatchResumeMaterial(resume,personalStatements)},focus={question:"请说明接口异常重试？",gapItem:"异常重试",corePoints:["本人职责"]};
    const legacy=await createInterviewSelection({matching,focus});
    assert.equal(legacy.id,createHash("sha256").update(JSON.stringify({matching:JdMatchMaterialSchema.parse(matching),focus:MockInterviewFocusSchema.parse(focus)})).digest("hex"),"legacy selection hash is unchanged");
    assert.deepEqual(Object.keys(legacy).sort(),["focus","id","matching"]);
    assert.equal((await createInterviewSelection({matching,focus,interviewLanguage:"zh",interviewTrack:"technical"})).id,legacy.id);
    const english=await createInterviewSelection({matching,focus,interviewLanguage:"en",interviewTrack:"behavioral"});
    const mixed=await createInterviewSelection({matching,focus,interviewTrack:"mixed"});
    assert.equal(new Set([legacy.id,english.id,mixed.id]).size,3);assert.equal(english.interviewLanguage,"en");assert.ok(!("interviewLanguage" in mixed));
    assert.equal(InterviewSelectionSchema.safeParse({id:legacy.id,matching,focus}).success,true);
    assert.equal(InterviewSelectionSchema.safeParse({...english,interviewTrack:"case"}).success,false);
    const source={taskId:`ct_${"c".repeat(32)}`,answerId:"a1",quote:"I fixed it with the other team.",assessment:"partial" as const,gap:"Result is missing.",focusQuestion:"Tell me about a conflict.",gapItem:"Stakeholder management"};
    assert.deepEqual(mockInterviewPracticeSeed({...source,interviewLanguage:"en"}),{goal:'Close the gap on "Stakeholder management": Result is missing.',evidence:'Interview question: Tell me about a conflict.\nMy original answer: "I fixed it with the other team."\nGap exposed: Result is missing.'});
    assert.match(mockInterviewPracticeSeed(source).goal,/^针对「Stakeholder management」补齐：/);assert.deepEqual(mockInterviewPracticeSeed(undefined),{goal:"",evidence:""});
  }
});
