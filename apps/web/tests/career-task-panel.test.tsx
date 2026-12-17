import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as next } from "node:timers/promises";
import { Window } from "happy-dom";
import { projectResume } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import type { CareerTask, CareerTaskInput, CorrectionMemoryCommand, CorrectionMemoryItem, ProjectMemoryItem, ResumeEditContext } from "@better-me/agent-contracts";
import { careerRuntimeBinding, projectMemoryFieldKey } from "@better-me/agent-contracts";
import type { CareerTaskClient } from "../src/services/career-task-client";
import { CareerTaskError } from "../src/services/career-task-client";
import type { CareerTaskPanelProps } from "../src/components/CareerTaskPanel";
import { activatePrincipal, capturePrivateStorage } from "../src/lib/identity";
import { addOpportunity, emptyOpportunityLibrary, readOpportunityLibrary, saveOpportunityLibrary } from "../src/lib/opportunities";
import { setTimeout as delay } from "node:timers/promises";

registerHooks({
  resolve(specifier, context, nextResolve) {
    // The global sidebar checks for a running phone session even with no
    // collector UI. Keep the watcher mounted, with an idle synthetic phone.
    if (context.parentURL?.endsWith("/phone-collection-notice.tsx") && specifier.endsWith("/phone-use-client")) {
      return { url: "data:text/javascript,export async function getPhoneCollectionStatus(){return null}", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, step) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : step(url, context); },
});
const win = new Window({ url: "https://career-fixture.invalid" });
// happy-dom has no lock manager. Exercise the same cross-window API using Node's Web Locks.
Object.defineProperty(win.navigator, "locks", { value: globalThis.navigator.locks });
const React = await import("react");
const original = new Map<string, PropertyDescriptor | undefined>();
let attemptedNetwork = 0;
for (const [key, value] of Object.entries({ window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, HTMLTextAreaElement: win.HTMLTextAreaElement, HTMLInputElement: win.HTMLInputElement, Element: win.Element,
  Node: win.Node, React, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => { attemptedNetwork++; throw Error("No network in this synthetic fixture"); } })) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { default: Panel } = await import("../src/components/CareerTaskPanel");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { AgentSidebarProvider, AgentSurface, useAgentSidebar } = await import("../src/components/AgentSidebar");
const { CareerReviewField, ReviewResumeId } = await import("../src/components/CareerReviewSurface");
const { careerWordDiff } = await import("../src/lib/career-word-diff");
const owner = "11111111-1111-4111-8111-111111111111";
const context: ResumeEditContext = { locale: "zh", profile: { headline: { targetRef: { kind: "profile_headline", locale: "zh" }, text: "合成标题" }, skills: [] },
  experiences: [{id:"test-project",organization:"演示机构",title:"演示工程",type:"work",
    claims:[{targetRef:{kind:"claim_text",locale:"zh",experienceId:"test-project",claimId:"s1"},text:"不勾选的保密合成文本",kind:"responsibility",tags:[]}]}] };
const props: CareerTaskPanelProps = { workspaceKey:"fixture-workspace", job:{id:"demo-job",title:"演示岗位",company:"测试公司",description:"合成岗位原句"},
  resumeFields:context,sourceResumeId:"cv-one",sourceResumeName:"合成简历",sourceFingerprint:"fixture-source-fp",
  llmConfig:{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",model:"demo-model",temperature:0,apiKey:""},onSave:async()=>({versionId:"new-v1"}) };
let root: ReturnType<typeof createRoot> | undefined;
async function settle(action = () => {}) { await React.act(async () => { action(); await next(); await next(); await next(); }); }
async function mount(client: Partial<CareerTaskClient>, changes: Partial<CareerTaskPanelProps> = {}, locale: "zh"|"en" = "zh") {
  if (!root) { const container = win.document.createElement("div"); win.document.body.append(container); root = createRoot(container as unknown as HTMLElement); }
  await settle(() => root!.render(React.createElement(UiPreferencesProvider,{initialPreferences:{locale,theme:"light"}},React.createElement(Panel,{ ...props, ...changes, client: client as CareerTaskClient }))));
}
async function unmount() { await settle(() => { root?.unmount(); root = undefined; }); win.document.body.replaceChildren(); }
beforeEach(() => {
  attemptedNetwork = 0;
  activatePrincipal({ id:owner,username:"fixture",displayName:"Fixture" });
});
afterEach(async () => { await unmount(); activatePrincipal(undefined); win.localStorage.clear(); assert.equal(attemptedNetwork,0); });
after(() => { win.happyDOM.abort(); for(const [key,desc] of original){if(desc) Object.defineProperty(globalThis,key,desc); else Reflect.deleteProperty(globalThis,key);} });
function button(pattern:RegExp) { const item = [...win.document.querySelectorAll("button")].find(node => pattern.test(node.textContent??"")); assert.ok(item,`missing button ${pattern}`); return item; }
async function click(pattern:RegExp) { await settle(()=>button(pattern).click()); }
async function check(pattern:RegExp) { const label = [...win.document.querySelectorAll("label")].find(node=>pattern.test(node.textContent??"") && node.querySelector('input[type=checkbox]')); assert.ok(label,`missing choice ${pattern}`); await settle(()=>label.querySelector("input")!.click()); }
async function chooseMode(pattern: RegExp) {
  const label = [...win.document.querySelectorAll(".ct-mode-options label")].find(node => pattern.test(node.textContent ?? ""));
  assert.ok(label, `missing mode ${pattern}`);
  await settle(() => label.querySelector("input")!.click());
}
async function fill(label:RegExp,value:string){
  const wrapper=[...win.document.querySelectorAll("label")].find(e=>label.test(e.textContent??"")&&e.querySelector("textarea,input"));
  const el=wrapper?.querySelector("textarea,input");assert.ok(el,`missing field ${label}`);
  await settle(()=>{const proto=el.tagName==="TEXTAREA"?win.HTMLTextAreaElement.prototype:win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(el,value);el.dispatchEvent(new win.Event("input",{bubbles:true}));});
}

function resumeFixtureInput({ investigation, ...input }: CareerTaskInput) {
  assert.equal(investigation, undefined);
  return input;
}

test("project memory requires a matching selected field and fresh consent to hand off its reference", async () => {
  const record: ProjectMemoryItem = { reference: { id: "a".repeat(64), revision: 1 }, label: "前次项目",
    scope: { workspaceKey: "fixture-workspace:cv-one:older-job",
      projectKey: projectMemoryFieldKey(context.experiences[0]!.claims[0]!.targetRef, "cv-one") },
    sourceTaskId: `ct_${"c".repeat(32)}`, status: "active", updatedAt: "2026-12-10T12:00:00Z" };
  const source = { path: "local-only.txt", startLine: 5, endLine: 5, hash: "b".repeat(64), excerpt: "另一个项目任务里确认过的合成证据。" };
  let created: CareerTaskInput | undefined;
  let ready: CareerTask;
  await mount({
    list: async () => [],
    projectMemory: async command => {
      if (!command) return [record, { ...record, label: "隔离简历的项目", scope: { ...record.scope, workspaceKey: "fixture-workspace:other-resume:older-job" } }];
      assert.deepEqual(command, { action: "search", scope: record.scope, query: "" });
      return [{ ...record, source }];
    },
    create: async input => {
      created = input as CareerTaskInput;
      ready = reviewFixture({ resume: created.resume, runtimeBinding: created.runtimeBinding, workflow: "text_v1",
        status: "ready", draft: undefined, evidence: [] });
      return ready;
    },
    run: async () => ({ ...ready, status: "paused", revision: ready.revision + 1 }),
  });
  await check(/不勾选的保密合成文本/);
  await click(/查找所选经历的项目记忆/);
  const project = [...win.document.querySelectorAll("select")].find(select => select.textContent?.includes("前次项目"));
  assert.ok(project);
  assert.doesNotMatch(project.textContent!, /隔离简历的项目/);
  await settle(() => { project.selectedIndex = 1; project.dispatchEvent(new win.Event("change", { bubbles: true })); });
  await click(/核对并读取原文/);
  await check(/允许本任务/);
  await check(/本次用来核对本人贡献/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.deepEqual(created?.memoryReference, record.reference);
  assert.equal(created?.resume.fields.length, 1);
  assert.ok(!JSON.stringify(created).includes(source.excerpt));
});

test("English locale covers the career task setup and service states", async () => {
  await mount({ list: async () => [] }, {}, "en");
  assert.match(win.document.body.textContent!, /Career task/);
  assert.match(win.document.body.textContent!, /Target job/);
  await check(/合成标题/);
  assert.match(win.document.body.textContent!, /Execution and budget/);
  assert.match(win.document.body.textContent!, /Authorize and begin drafting/);
  assert.doesNotMatch(win.document.body.textContent!, /职业任务|任务约定|执行与预算|授权并启动任务/);
});

test("opening a task never starts a model: only the individually selected fields are sent after consent", async () => {
  let input: CareerTaskInput | undefined, ran = 0; let task: CareerTask;
  const client: Partial<CareerTaskClient> = { list:async()=>[],create:async body=>{
    input=body as CareerTaskInput;
    task={...resumeFixtureInput(input),revision:1,status:"ready",id:"fixture-task",ownerId:owner,createdAt:"2026-01-01T00:00:00Z",updatedAt:"2026-01-01T00:00:00Z",
      directories:[],usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],evidence:[],facts:[]};return task;
  },run:async()=>{ran++;return {...task,status:"paused",revision:2};} };
  await mount(client); assert.equal(input,undefined); assert.equal(ran,0); assert.equal(button(/^选择简历材料$/).disabled,false);
  await check(/合成标题/); assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true);
  await check(/允许本任务/); await click(/授权并开始(?:草拟|取证)/);
  assert.equal(ran,1); assert.equal(input!.resume.fields.length,1); assert.equal(input!.resume.fields[0]!.originalText,"合成标题");
  assert.equal(input!.workflow,"text_v1");
  assert.deepEqual(input!.toolPolicy,{allowBuild:false,installedVersionIds:[]},"building and installed versions are not implicitly granted");
  assert.equal(JSON.stringify(input).includes("不勾选的保密合成文本"),false); assert.equal(JSON.stringify(input).includes("apiKey"),false);
});

test("text workflow reviews the full inventory and sends only confirmed field-specific supplements", async()=>{
  let input:CareerTaskInput|undefined,server:CareerTask,submitted:unknown;
  const client:Partial<CareerTaskClient>={list:async()=>[],create:async body=>{
    input=body as CareerTaskInput;
    server={...resumeFixtureInput(input),id:"ct_grounded_review",ownerId:owner,revision:1,status:"ready",createdAt:"now",updatedAt:"now",directories:[],
      usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],evidence:[],facts:[]};return server;
  },run:async(_id,action,body)=>{
    if(action==="start"){
      server={...server,revision:2,status:"awaiting_answer",question:"核对选材",writingPlan:{kind:"material_plan",hash:"plan-v2",
        selections:input!.resume.fields.map((f,i)=>({fieldId:f.id,include:i===0,reason:"核对本字段",evidenceIds:[`ev-${i}`]})),
        questions:input!.resume.fields.map((f,i)=>({id:`q${i}`,fieldId:f.id,question:i===0?"本人实际测试动作？":"另一项目补充？",evidenceIds:[`ev-${i}`]}))}};
      return server;
    }
    assert.equal(action,"answer");submitted=JSON.parse(body.answer!);return {...server,revision:3,status:"awaiting_review"};
  }};
  await mount(client);
  await check(/合成标题/);
  await check(/不勾选的保密合成文本/);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(input?.workflow,"text_v1");
  assert.ok(win.document.querySelector(".ct-writing-plan"));
  assert.equal(win.document.querySelector("[data-writing-answer='q1']"),null);
  assert.equal(button(/确认回答并继续/).disabled,true);
  await fill(/本人实际测试动作/,"我在本机执行了合成回放，未上线。");
  await click(/核对本次选材与补充/);
  assert.equal(button(/确认回答并继续/).disabled,true);
  await check(/我确认本次选材与回答/);
  await check(/允许本任务/);
  await click(/确认回答并继续/);
  assert.deepEqual(submitted,{planHash:"plan-v2",selectedFieldIds:[input!.resume.fields[0]!.id],confirmed:true,
    answers:[{questionId:"q0",text:"我在本机执行了合成回放，未上线。"},{questionId:"q1",text:"保留原文"}]});
});

test("writing handoff prepares exactly one anchored field and attributed statement, never carrying old grants",async()=>{
  let input:CareerTaskInput|undefined,runs=0;let server:CareerTask;
  const client:Partial<CareerTaskClient>={list:async()=>[],create:async body=>{input=body as CareerTaskInput;server={...resumeFixtureInput(input),id:"ct_writing",ownerId:owner,revision:1,status:"ready",createdAt:"now",updatedAt:"now",directories:[],usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],evidence:[],facts:[]};return server;},run:async()=>{runs++;return {...server,status:"paused",revision:2};}};
  await mount(client,{initialFocus:{id:"synthetic-focus",sourceResumeId:props.sourceResumeId!,sourceFingerprint:props.sourceFingerprint!,targetRef:context.profile.headline!.targetRef,originalText:"合成标题",label:"合成标题",userStatement:"我只负责接口测试，未负责上线。"}});
  assert.equal(input,undefined);assert.equal(runs,0);assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true);
  assert.equal([...win.document.querySelectorAll('input[type=checkbox]')].filter(i=>(i as unknown as {checked:boolean}).checked).length,1,"only the requested field is selected, not the authorization");
  await check(/允许本任务将以上资料/);await click(/授权并开始(?:草拟|取证)/);
  assert.equal(runs,1);assert.equal(input!.resume.fields.length,1);assert.equal(input!.materials.length,1);
  assert.equal(input!.materials[0]!.kind,"user_statement");assert.equal(input!.materials[0]!.text,"我只负责接口测试，未负责上线。");
  assert.ok(!JSON.stringify(input).includes("不勾选的保密合成文本"));assert.deepEqual(input!.toolPolicy,{allowBuild:false,installedVersionIds:[]});
});

test("stale writing anchors do not select a replacement field or authorize a request",async()=>{
  let calls=0;await mount({list:async()=>[],create:async()=>{calls++;throw Error("must not send");}},{initialFocus:{id:"stale-focus",sourceResumeId:props.sourceResumeId!,sourceFingerprint:"old-fingerprint",targetRef:context.profile.headline!.targetRef,originalText:"旧标题",label:"旧原句"}});
  assert.match(win.document.body.textContent!,/旁写原稿已变化/);await check(/合成标题/);await check(/允许本任务将以上资料/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true);assert.equal(calls,0);
});

test("opting into task-local tool building invalidates prior consent without dispatching anything",async()=>{
  let runs=0;
  await mount({list:async()=>[],run:async()=>{runs++;throw Error("must not run");}});
  await chooseMode(/Agent 取证/);
  await check(/合成标题/);await check(/允许本任务将以上资料/);assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,false);
  await check(/允许在本任务内构建纯 JSON 工具/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true,"tool policy is part of the immutable consent snapshot");assert.equal(runs,0);
});

for (const startAgent of [false, true]) {
  test(`explicit mode switch grants only the selected path (startAgent=${startAgent})`, async () => {
    let input: CareerTaskInput | undefined;
    let hosted: CareerTask;
    let runs = 0;
    await mount({
      list: async () => [],
      create: async body => {
        input = body as CareerTaskInput;
        hosted = reviewFixture({ ...resumeFixtureInput(input), status: "ready", revision: 1, directories: [], draft: undefined });
        return hosted;
      },
      run: async () => {
        runs++;
        return { ...hosted, status: "paused", revision: 2 };
      },
    });
    await check(/合成标题/);
    await check(/允许本任务/);
    await chooseMode(/Agent 取证/);
    assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
    await fill(/授权的项目目录/, "/synthetic-project");
    await check(/允许在本任务内构建纯 JSON 工具/);
    await check(/允许本任务/);
    if (!startAgent) {
      await chooseMode(/定制工作流/);
      assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
      assert.doesNotMatch(win.document.body.textContent!, /授权的项目目录|允许在本任务内构建纯 JSON 工具/);
      await check(/允许本任务/);
    }
    assert.equal(runs, 0);
    await click(/授权并开始(?:草拟|取证)/);
    assert.equal(runs, 1);
    assert.equal(input?.workflow, startAgent ? undefined : "text_v1");
    assert.deepEqual(input?.directories.map(item => item.path), startAgent ? ["/synthetic-project"] : []);
    assert.deepEqual(input?.toolPolicy, { allowBuild: startAgent, installedVersionIds: [] });
    assert.match(win.document.querySelector(".ct-status")!.textContent!, startAgent ? /Agent 取证/ : /定制工作流/);
  });
}

function reviewFixture(overrides:Partial<CareerTask>={}):CareerTask{
  const at="2026-01-01T00:01:02Z";
  const targetRef=context.profile.headline!.targetRef, other=context.experiences[0]!.claims[0]!.targetRef;
  return {id:"ct_demo",ownerId:owner,workspaceKey:props.workspaceKey,rootScopeKey:props.workspaceKey,objective:"合成任务",status:"awaiting_review",revision:4,createdAt:at,updatedAt:at,
    job:{id:"demo-job",title:"演示岗位",company:"测试公司",description:"合成岗位原句"},
    resume:{id:"cv-one",name:"合成简历",sourceFingerprint:"fixture-source-fp",fields:[{id:"f1",targetRef,originalText:"合成标题"},{id:"f2",targetRef:other,originalText:"原句2"}]},
    runtimeBinding:careerRuntimeBinding({kind:"model",modelSettings:props.llmConfig!}),materials:[],directories:[],budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600000},
    usage:{modelCalls:3,toolCalls:2,activeMs:5100},events:[{sequence:1,at,kind:"tool_result",detail:"合成读取成功，返回两条。"}],
    evidence:[{id:"ev",kind:"user_statement",sourceId:"answer:synthetic",label:"本人本轮补充",excerpt:"我负责设计。",hash:"fp"}],
    facts:[{id:"fx",text:"我负责设计。",evidenceIds:["ev"],status:"proposed"}],draft:{hash:"draft-one",unknowns:["是否上线仍未知"],patches:[
      {id:"p1",fieldId:"f1",targetRef,originalText:"合成标题",proposedText:"设计服务接口",evidenceIds:["ev"],rationale:"澄清工作范围"},
      {id:"p2",fieldId:"f2",targetRef:other,originalText:"原句2",proposedText:"第二条改写",evidenceIds:["ev"],rationale:"澄清表达"}]},
    ...overrides};
}
async function openHistory(client:Partial<CareerTaskClient>,changes:Partial<CareerTaskPanelProps>={}){await mount(client,changes);await click(/演示岗位 ·/);}

test("the selected execution node forks once, dispatches against the child and reopens its parent", async () => {
  const at = "2026-12-11T00:01:02Z";
  const parent = reviewFixture({
    workflow: "text_v1", checkpoints: [{ sequence: 1, kind: "created", status: "ready", at }],
    events: [
      { sequence: 1, kind: "created", at, detail: "Created" },
      { sequence: 2, kind: "model", at, detail: "Private", trace: { generation: 1, phase: "resume_text_plan", restartFrom: 1, restartMode: "plan" } },
    ],
  });
  const child = reviewFixture({ id: "ct_child", parentTaskId: parent.id, status: "ready", revision: 1,
    draft: undefined, workflow: parent.workflow, branch: { eventSequence: 2, checkpointSequence: 1, note: "" } });
  const calls: string[] = [];
  await openHistory({
    list: async () => [parent],
    get: async id => { assert.equal(id, parent.id); return parent; },
    fork: async (id, command) => {
      calls.push("fork:" + id);
      assert.equal(command.expectedRevision, parent.revision);
      assert.equal(command.eventSequence, 2);
      assert.equal(command.checkpointSequence, 1);
      return child;
    },
    run: async (id, action, input) => {
      calls.push(action + ":" + id);
      assert.equal(input.expectedRevision, child.revision);
      assert.equal(input.consent, true);
      return { ...child, revision: 2, status: "paused" };
    },
  });
  await click(/分析岗位与选材/);
  assert.match(win.document.querySelector(".ai-detail")?.textContent ?? "", /#2/);
  await click(/回滚或重跑/);
  assert.deepEqual(calls, []);
  await click(/新建分支并重跑/);
  assert.deepEqual(calls, ["fork:ct_demo", "start:ct_child"]);
  await click(/父任务 #2/);
  assert.match(win.document.querySelector(".cra-branches")?.textContent ?? "", /#2/);
  assert.equal(checkedChoice(/批准第 1 条/), false);
});

function checkedChoice(pattern: RegExp) {
  const label = [...win.document.querySelectorAll("label")].find(node => pattern.test(node.textContent ?? "") && node.querySelector('input[type="checkbox"]'));
  assert.ok(label, `missing checkbox ${pattern}`);
  return label.querySelector("input")!.checked;
}

function textValue(pattern: RegExp) {
  const label = [...win.document.querySelectorAll("label")].find(node => pattern.test(node.textContent ?? "") && node.querySelector("textarea"));
  assert.ok(label, `missing text field ${pattern}`);
  return label.querySelector("textarea")!.value;
}

const anotherJob = { ...props.job!, company: "测试公司", id: "job-b", title: "物流工程师", description: "虚构的物流岗位" };

async function selectSavedJob(jobId: string) {
  if (!win.document.querySelector(".ct-job-select-label select")) await click(/选择已收藏岗位/);
  const select = win.document.querySelector('select[aria-label="从机会库选择岗位"]');
  assert.ok(select);
  await settle(() => { select.value = jobId; select.dispatchEvent(new win.Event("change", { bubbles: true })); });
}

function reviewCard(id: string) {
  const card = win.document.querySelector<import("happy-dom").HTMLElement>(`[data-review-card="${id}"]`);
  assert.ok(card, `missing review card ${id}`);
  return card;
}

async function clickReview(id: string, label: RegExp) {
  const button = [...reviewCard(id).querySelectorAll("button")].find(node => label.test(node.textContent ?? ""));
  assert.ok(button, `missing review action ${label}`);
  await settle(() => button.click());
}

function independentReviews(): CareerTask {
  const task = reviewFixture({ workflow: "text_v1" });
  task.evidence.push({ ...task.evidence[0]!, id: "ev-other", sourceId: "answer:other", excerpt: "仅参与压测。", hash: "other-hash" });
  task.draft!.patches[1]!.evidenceIds = ["ev-other"];
  task.draft!.semanticReview = { version: "semantic-review-v1", draftHash: task.draft!.hash, status: "checked",
    flaggedPatchIds: ["p1"], findings: [{ patchId: "p1", sentenceIndex: 0, claim: "设计服务接口", verdict: "not_supported", issues: [] }] };
  return task;
}

test("review decisions and an unsent edit survive reload, and changing one patch preserves only its unchanged peer", async () => {
  let server = independentReviews(), calls = 0;
  const client: Partial<CareerTaskClient> = {
    list: async () => [server],
    draftFeedback: async input => {
      calls++;
      assert.equal(input.patchId, "p2");
      assert.equal(input.text, "只在压测环境验证。");
      const { patches, semanticReview } = server.draft!;
      server = { ...server, revision: 5, draft: { ...server.draft!, hash: "revised",
        patches: [patches[0]!, { ...patches[1]!, proposedText: input.text }],
        semanticReview: { ...semanticReview!, status: "partial", draftHash: "revised", flaggedPatchIds: ["p1", "p2"] } } };
      return server;
    },
  };
  await openHistory(client);
  await check(/我已核对第 1 条/);
  await check(/批准第 1 条/);
  await check(/批准第 2 条/);
  await clickReview("p2", /^修改建议$/);
  await fill(/本人修改后的表述/, "只在压测环境验证。");
  assert.equal(button(/保存已批准/).disabled, true);
  await unmount();
  await mount(client);
  assert.equal(calls, 0);
  assert.equal(checkedChoice(/我已核对第 1 条/), true);
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.equal(checkedChoice(/批准第 2 条/), false);
  assert.equal(textValue(/本人修改后的表述/), "只在压测环境验证。");
  await clickReview("p2", /更新待审稿/);
  assert.equal(calls, 1);
  assert.equal(checkedChoice(/我已核对第 1 条/), true);
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.equal(checkedChoice(/我已核对第 2 条/), false);
  assert.equal(checkedChoice(/批准第 2 条/), false);
  assert.equal(button(/保存已批准的 1 条/).disabled, false);
  assert.equal(reviewCard("p2").querySelector("textarea"), null);
});

test("a verified early card can be reviewed during writing, but can only be saved after the final draft", async () => {
  const task = independentReviews();
  const partial: CareerTask = { ...task, revision: task.revision - 1, status: "running",
    draft: { ...task.draft!, hash: "early", patches: task.draft!.patches.slice(0, 1) } };
  let latest = partial;
  await openHistory({ list: async () => [partial], get: async () => latest,
    observe: async (_id, signal) => new Promise(resolve => signal.addEventListener("abort", () => resolve())) });
  await check(/我已核对第 1 条/);
  await check(/批准第 1 条/);
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.doesNotMatch(reviewCard("p1").textContent!, /修改建议/);
  assert.equal([...win.document.querySelectorAll("button")].some(node => node.textContent?.includes("保存已批准")), false);
  latest = task;
  await click(/刷新状态/);
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.equal(checkedChoice(/批准第 2 条/), false);
  assert.equal(button(/保存已批准的 1 条/).disabled, false);
});

test("known review errors are recoverable in the card, but a lost response still needs a readback", async () => {
  const task = independentReviews();
  let submissions = 0;
  await openHistory({
    list: async () => [task],
    draftFeedback: async () => {
      if (++submissions === 1) throw new CareerTaskError("generic", 422, "metric_subject_mismatch");
      throw new CareerTaskError("lost response", 503);
    },
  });
  await clickReview("p2", /^修改建议$/);
  const revised = "我协助验证缓存。只在压测环境测量。";
  await fill(/本人修改后的表述/, revised);
  assert.equal(button(/更新待审稿/).disabled, true);
  await check(/^我协助验证缓存/);
  await check(/^只在压测环境测量/);
  await clickReview("p2", /更新待审稿/);
  assert.match(reviewCard("p2").querySelector('[role="alert"]')!.textContent!, /数值对应的业务/);
  assert.equal(textValue(/本人修改后的表述/), revised);
  assert.equal(reviewCard("p2").querySelector("fieldset")!.disabled, false);
  await clickReview("p2", /^取消$/);
  await clickReview("p2", /^修改建议$/);
  await fill(/本人修改后的表述/, "只在压测环境测量。");
  await clickReview("p2", /更新待审稿/);
  assert.equal(submissions, 2);
  assert.equal(reviewCard("p2").querySelector("fieldset")!.disabled, true);
});

test("evidence changes invalidate only the linked item, and even a same-revision revocation blocks stale save", async () => {
  let server = independentReviews(), writes = 0;
  const client: Partial<CareerTaskClient> = { list: async () => [server], get: async () => server };
  await openHistory(client, { onSave: async () => { writes++; return { versionId: "must-not-save" }; } });
  await check(/我已核对第 1 条/);
  await check(/批准第 1 条/);
  await check(/批准第 2 条/);
  server = { ...server, revision: 5, evidence: server.evidence.map(item => item.id === "ev-other" ? { ...item, excerpt: "新的证据范围" } : item) };
  await click(/刷新状态/);
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.equal(checkedChoice(/批准第 2 条/), false);
  server = { ...server, evidence: server.evidence.map(item => item.id === "ev" ? { ...item, revokedSource: true } : item) };
  await click(/保存已批准/);
  assert.equal(writes, 0);
  assert.equal(checkedChoice(/批准第 1 条/), false);
  assert.equal(checkedChoice(/我已核对第 1 条/), false);
  assert.match(reviewCard("p1").textContent, /依据已撤回/);
});

test("an older window cannot erase a newer revision's review decisions", async () => {
  const task = independentReviews();
  let revision = 6;
  const client = { list: async () => [{ ...task, revision }] };
  await openHistory(client);
  await check(/批准第 2 条/);
  await unmount();
  revision = 5;
  await mount(client);
  assert.equal(checkedChoice(/批准第 2 条/), false);
  assert.match(win.document.body.textContent!, /另一窗口已有更新的审阅进度/);
  await unmount();
  revision = 6;
  await mount(client);
  assert.equal(checkedChoice(/批准第 2 条/), true);
});

test("J and K move focus between review cards, leave text input untouched, and a local keep decision is reversible", async () => {
  const server = independentReviews();
  const client: Partial<CareerTaskClient> = { list: async () => [server], draftFeedback: async () => { throw Error("local choices must stay local"); } };
  await openHistory(client);
  const first = reviewCard("p1"), second = reviewCard("p2");
  const keyEvent = (key: string) => new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await settle(() => { first.focus(); first.dispatchEvent(keyEvent("j")); });
  assert.equal(win.document.activeElement, second);
  await settle(() => { second.dispatchEvent(keyEvent("k")); });
  assert.equal(win.document.activeElement, first);
  await clickReview("p1", /^保留原文$/);
  await clickReview("p2", /^驳回$/);
  await fill(/驳回理由/, "不属于本人分工");
  const input = second.querySelector("textarea")!;
  await settle(() => { input.focus(); input.dispatchEvent(keyEvent("k")); });
  assert.equal(win.document.activeElement, input);
  await unmount();
  await mount(client);
  assert.equal(textValue(/驳回理由/), "不属于本人分工");
  assert.match(reviewCard("p1").textContent, /已保留原文/);
  await clickReview("p1", /已保留原文/);
  await clickReview("p2", /^取消$/);
  assert.equal(reviewCard("p2").querySelector("textarea"), null);
  assert.doesNotMatch(reviewCard("p1").textContent, /已保留原文/);
});

test("identical proposed selections omit a duplicate step but still require explicit confirmation and a fresh model grant", async () => {
  const server = reviewFixture({ workflow: "text_v1", status: "awaiting_answer", draft: undefined, question: "核对选材" });
  server.writingPlan = { kind: "material_plan", hash: "complete", questions: [],
    selections: server.resume.fields.map(field => ({ fieldId: field.id, include: true, reason: "与岗位匹配", evidenceIds: ["ev"] })) };
  let requests = 0;
  await openHistory({ list: async () => [server], run: async (_id, action, input) => {
    assert.equal(action, "answer");
    assert.deepEqual(JSON.parse(input.answer!).selectedFieldIds, ["f1", "f2"]);
    requests++;
    return { ...server, status: "running", revision: 5 };
  } });
  assert.match(win.document.body.textContent!, /沿用已选的 2 条经历/);
  assert.doesNotMatch(win.document.body.textContent!, /核对本次选材与补充/);
  await check(/我确认本次选材与回答/);
  assert.equal(button(/确认回答并继续/).disabled, true);
  await check(/允许本任务/);
  assert.equal(requests, 0);
  await click(/确认回答并继续/);
  assert.equal(requests, 1);
});

test("the receipt routes preview, export and application to the approved version, independent of the current editor", async () => {
  const saved = reviewFixture({ status: "completed", receipt: { versionId: "approved-version", draftHash: "draft-one", approvedPatchIds: ["p2"], at: "now" } });
  const calls: string[] = [];
  await openHistory({ list: async () => [saved] }, { sourceResumeId: "other-view", onEditionAction: (id, action) => calls.push(`${id}:${action}`) });
  await click(/^预览这版$/);
  await click(/^导出这版$/);
  await click(/^去投递$/);
  assert.deepEqual(calls, ["approved-version:preview", "approved-version:export", "approved-version:apply"]);
});

test("the saved-job picker freezes one JD and the sidebar reopens exactly that local job and version", async () => {
  const synthetic = addOpportunity(emptyOpportunityLibrary(), { title: "支付后端", company: "合成企业", sourceJobId: "upstream-number", description: "维护支付接口" });
  saveOpportunityLibrary(synthetic.library);
  let created: CareerTaskInput | undefined;
  let host: CareerTask | undefined;
  let runs = 0;
  const client: Partial<CareerTaskClient> = {
    list: async () => host ? [host] : [],
    create: async input => {
      created = input as CareerTaskInput;
      host = reviewFixture({ ...resumeFixtureInput(created), status: "ready", draft: undefined, directories: [] });
      return host;
    },
    run: async () => {
      runs++;
      host = { ...host!, status: "paused", revision: 5 };
      return host;
    },
  };
  await mount(client, { job: undefined });
  await selectSavedJob(synthetic.job.id);
  const frozen = readOpportunityLibrary().library;
  const snapshot = frozen.jobs[0]!.jdSnapshots?.[0];
  assert.equal(snapshot?.description, "维护支付接口");
  assert.equal(snapshot?.sourceJobId, "upstream-number");
  await check(/合成标题/);
  await check(/允许本任务将以上资料/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(created?.job.id, synthetic.job.id);
  assert.equal(created?.job.version, snapshot!.id);
  await unmount();
  await mount(client, { job: { ...created!.job, version: "different-version" } });
  assert.equal(win.document.querySelector(".ct-status"), null);
  await mount(client, { job: created!.job });
  assert.match(win.document.querySelector(".ct-status")!.textContent!, /已暂停/);
  assert.equal(checkedChoice(/允许本任务/), false);
  await click(/打开新任务配置/);
  await unmount();
  await mount(client, { job: created!.job });
  assert.equal(win.document.querySelector(".ct-status"), null, "an explicit new setup wins over an older open task");
  assert.equal(readOpportunityLibrary().library.revision, frozen.revision);
  assert.equal(runs, 1);
});

test("a missing model offers configuration and manual editing while keeping the selected fields unsent", async () => {
  const client = { list: async () => [] };
  const edits: string[] = [];
  let settings = "";
  const receive = (event: Event) => { settings = (event as CustomEvent<string>).detail; };
  win.addEventListener("betterme:open-settings", receive);
  try {
    await mount(client, { llmConfig: undefined, onEditJobResume: id => edits.push(id) });
    await check(/合成标题/);
    await click(/^配置模型$/);
    assert.equal(settings, "connections");
    await click(/^手动编辑岗位版$/);
    assert.deepEqual(edits, ["demo-job"]);
    assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
    await mount(client);
    assert.equal(checkedChoice(/合成标题/), true);
    assert.equal(checkedChoice(/允许本任务/), false);
  } finally { win.removeEventListener("betterme:open-settings", receive); }
});

test("empty and oversized saved JDs route to the exact opportunity before a task or snapshot is created", async () => {
  const empty = addOpportunity(emptyOpportunityLibrary(), { title: "合成待补岗位", company: "合成公司" });
  const long = addOpportunity(empty.library, { title: "合成长岗位", company: "合成公司", description: "A".repeat(64001) });
  const saved = saveOpportunityLibrary(long.library);
  const destinations: string[] = [];
  const receive = (event: Event) => { destinations.push((event as CustomEvent<{jobId: string}>).detail.jobId); };
  win.addEventListener("betterme:open-opportunity", receive);
  try {
    await mount({ list: async () => [] }, { job: undefined });
    await selectSavedJob(empty.job.id);
    await click(/回岗位补充 JD/);
    await selectSavedJob(long.job.id);
    await click(/回岗位选择 JD 范围/);
    assert.equal(win.document.querySelector(".ct-consent-check"), null);
    assert.deepEqual(destinations, [empty.job.id, long.job.id]);
    assert.equal(readOpportunityLibrary().library.revision, saved.revision);
  } finally { win.removeEventListener("betterme:open-opportunity", receive); }
});

test("manual job text is never silently cut off and the full 64,000 character limit is available", async () => {
  await mount({ list: async () => [] }, { job: undefined });
  await click(/粘贴 JD 原文/);
  assert.equal(button(/使用此岗位/).disabled, true);
  await fill(/岗位原文 JD/, "A".repeat(64001));
  assert.equal(textValue(/岗位原文 JD/).length, 64001);
  assert.match(win.document.body.textContent!, /最多 64,000 字/);
  assert.equal(button(/使用此岗位/).disabled, true);
  await fill(/岗位原文 JD/, "A".repeat(64000));
  assert.equal(button(/使用此岗位/).disabled, false);
  await click(/使用此岗位/);
  assert.equal(win.document.querySelector(".ct-job-snapshot blockquote")?.textContent?.length, 64000);
});

test("switching to the saved edition while the Host receipt is pending still displays the completed receipt", async () => {
  let server = reviewFixture();
  const receipt = Promise.withResolvers<CareerTask>();
  const client: Partial<CareerTaskClient> = { list: async () => [server], get: async () => server, receipt: async () => receipt.promise };
  await openHistory(client, { onSave: async () => ({ versionId: "edition-1" }) });
  await check(/批准第 1 条/);
  await click(/保存已批准/);
  await mount(client, { sourceResumeId: "edition-1", sourceFingerprint: "new-fp" });
  server = { ...server, status: "completed", revision: 5,
    receipt: { versionId: "edition-1", draftHash: "draft-one", approvedPatchIds: ["p1"], at: server.updatedAt } };
  await settle(() => receipt.resolve(server));
  assert.match(win.document.body.textContent!, /已保存独立版本：edition-1/);
  assert.doesNotMatch(win.document.body.textContent!, /宿主回执待核对/);
});

test("recommended job fields cannot mask an approved edition when the editor switches before the receipt arrives", async () => {
  const document = createInitialDocument();
  const sourceProjection = projectResume(document.factBase, document.resumeViews[0]!);
  const job = { ...reviewFixture().job, version: "frozen-job" };
  let server = reviewFixture({ job });
  const receipt = Promise.withResolvers<CareerTask>();
  const client: Partial<CareerTaskClient> = { list: async () => [server], get: async () => server, receipt: async () => receipt.promise };
  const configuration = { job, sourceProjection, llmConfig: undefined };
  await openHistory(client, { ...configuration, onSave: async () => ({ versionId:"edition-1" }) });
  await check(/批准第 1 条/);
  await click(/保存已批准/);
  await mount(client, { ...configuration, sourceResumeId: "edition-1", sourceFingerprint: "new-fp" });
  server = { ...server, status: "completed", revision: 5,
    receipt: { versionId: "edition-1", draftHash: "draft-one", approvedPatchIds: ["p1"], at: server.updatedAt } };
  await settle(() => receipt.resolve(server));
  assert.match(win.document.body.textContent!, /已保存独立版本：edition-1/);
  assert.equal(attemptedNetwork, 0);
});

test("A → B → A and restart restore selected fields, goal and unsent material without permissions or automatic requests", async () => {
  let dispatches = 0;
  const client: Partial<CareerTaskClient> = { list: async () => [], create: async () => { dispatches++; throw Error("unexpected send"); } };
  await mount(client, { initialObjective: "初始目标" });
  await check(/合成标题/);
  await fill(/交付目标/, "只改支付接口");
  await click(/添加项目材料/);
  await fill(/材料名称/, "个人补充");
  await fill(/材料内容/, "仅参与支付压测");
  await chooseMode(/Agent 取证/);
  await fill(/授权的项目目录/, "/private/synthetic-dir");
  await check(/允许在本任务内构建纯 JSON 工具/);
  await check(/允许本任务将以上资料/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, false);
  await mount(client, { job: anotherJob });
  assert.equal(checkedChoice(/合成标题/), false);
  assert.equal(win.document.querySelector(".ct-consent-check"), null);
  assert.equal(win.document.querySelector(".ct-material-item textarea"), null);
  await check(/不勾选的保密合成文本/);
  await click(/添加项目材料/);
  await fill(/材料内容/, "物流资料尚未写完");
  await mount(client, { initialObjective: "再次打开支付岗位" });
  assert.equal(checkedChoice(/合成标题/), true);
  assert.equal(checkedChoice(/不勾选的保密合成文本/), false);
  assert.equal(textValue(/交付目标/), "只改支付接口");
  assert.equal(textValue(/材料内容/), "仅参与支付压测");
  assert.equal(textValue(/授权的项目目录/), "");
  assert.equal(checkedChoice(/允许在本任务内构建纯 JSON 工具/), false);
  assert.equal(checkedChoice(/允许本任务将以上资料/), false);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  const stored = Array.from({ length: win.localStorage.length }, (_, i) => win.localStorage.getItem(win.localStorage.key(i)!));
  assert.doesNotMatch(JSON.stringify(stored), /private\/synthetic-dir|allowBuild|toolPolicy|apiKey|consent|不勾选的保密合成文本/);
  await unmount();
  await mount(client, { job: anotherJob });
  assert.equal(textValue(/材料内容/), "物流资料尚未写完");
  assert.equal(checkedChoice(/不勾选的保密合成文本/), true);
  assert.equal(checkedChoice(/合成标题/), false);
  assert.equal(dispatches, 0);
});

test("drafts never transfer to a different JD snapshot, resume, language, workspace or account", async () => {
  const client = { list: async () => [] };
  await mount(client);
  await check(/合成标题/);
  await click(/添加项目材料/);
  await fill(/材料内容/, "当前岗位未发送内容");
  for (const change of [
    { job: { ...props.job!, description: "本岗位改版后的新 JD" } },
    { sourceResumeId: "cv-2" },
    { sourceFingerprint: "new-fingerprint" },
    { resumeFields: { ...context, locale: "en" as const } },
    { workspaceKey: "another-workspace" },
  ]) {
    await mount(client, change);
    assert.equal(checkedChoice(/合成标题/), false);
    assert.equal(win.document.querySelector(".ct-material-item textarea"), null);
  }
  await mount(client);
  assert.equal(textValue(/材料内容/), "当前岗位未发送内容");
  await settle(() => activatePrincipal({ id: "22222222-2222-4222-8222-222222222222", username: "fixture-b", displayName: "B" }));
  assert.equal(checkedChoice(/合成标题/), false);
  assert.equal(win.document.querySelector(".ct-material-item textarea"), null);
  await settle(() => activatePrincipal({ id: owner, username: "fixture", displayName: "Fixture" }));
  assert.equal(textValue(/材料内容/), "当前岗位未发送内容");
});

test("the old workspace pointer cannot open A in B, and each pending answer returns only on its own task revision", async () => {
  const a = reviewFixture({ status: "awaiting_answer", question: "支付由谁负责？", draft: undefined });
  let b = reviewFixture({ id: "ct_logistics", job: anotherJob, status: "awaiting_answer", question: "物流由谁负责？", draft: undefined });
  const client = { list: async () => [a, b] };
  capturePrivateStorage().setItem(`career-task.v1:${props.workspaceKey}`, a.id);
  await mount(client);
  await fill(/只用于这项任务的回答/, "支付答复草稿");
  await check(/允许本任务/);
  await mount(client, { job: anotherJob });
  assert.doesNotMatch(win.document.body.textContent!, /支付由谁负责/);
  await click(/物流工程师 ·/);
  await fill(/只用于这项任务的回答/, "物流答复草稿");
  await mount(client);
  assert.equal(textValue(/只用于这项任务的回答/), "支付答复草稿");
  assert.equal(checkedChoice(/允许本任务/), false);
  await unmount();
  await mount(client, { job: anotherJob });
  assert.equal(textValue(/只用于这项任务的回答/), "物流答复草稿");
  await unmount();
  b = { ...b, revision: b.revision + 1, question: "物流二次追问" };
  await mount(client, { job: anotherJob });
  assert.equal(textValue(/只用于这项任务的回答/), "");
});

test("a delayed A task list cannot reset B while switching jobs, even if the request ignores abort", async () => {
  const old = Promise.withResolvers<CareerTask[]>();
  const a = reviewFixture();
  let requests = 0;
  const client = { list: async () => ++requests === 1 ? old.promise : [a] };
  capturePrivateStorage().setItem(`career-task.v1:${props.workspaceKey}`, a.id);
  await mount(client);
  await mount(client, { job: anotherJob });
  await check(/合成标题/);
  await fill(/交付目标/, "只准备物流岗位");
  await settle(() => old.resolve([a]));
  assert.equal(checkedChoice(/合成标题/), true);
  assert.equal(textValue(/交付目标/), "只准备物流岗位");
  assert.doesNotMatch(win.document.body.textContent!, /第二条改写/);
  await mount(client);
  assert.match(win.document.body.textContent!, /第二条改写/);
});

test("a late A creation only restores A’s ready agreement, it cannot spend its grant in B", async () => {
  const pending = Promise.withResolvers<CareerTask>();
  const ready = reviewFixture({ status: "ready", draft: undefined, revision: 1 });
  let created = 0, runs = 0;
  const client: Partial<CareerTaskClient> = {
    list: async () => created ? [ready] : [],
    create: async () => { created++; return pending.promise; },
    run: async () => { runs++; throw Error("unexpected model request"); },
  };
  await mount(client);
  await check(/合成标题/);
  await check(/允许本任务将以上资料/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(created, 1);
  await mount(client, { job: anotherJob });
  await fill(/交付目标/, "物流岗的目标");
  await settle(() => pending.resolve(ready));
  assert.equal(textValue(/交付目标/), "物流岗的目标");
  await mount(client);
  assert.match(win.document.querySelector(".ct-status")!.textContent!, /等待启动/);
  assert.equal(checkedChoice(/允许本任务/), false);
  assert.equal(runs, 0);
});

test("a pasted JD owns its first selection and survives reopening the picker without leaking into a second role", async () => {
  const client = { list: async () => [] };
  await mount(client, { job: undefined });
  await click(/粘贴 JD 原文/);
  await fill(/岗位名称/, "支付岗");
  await fill(/岗位原文 JD/, "支付业务的合成 JD");
  await click(/使用此岗位/);
  await check(/合成标题/);
  await click(/添加项目材料/);
  await fill(/材料内容/, "仅给支付岗");
  assert.equal(checkedChoice(/合成标题/), true);
  assert.equal(textValue(/材料内容/), "仅给支付岗");
  await unmount();
  await mount(client, { job: undefined });
  assert.equal(textValue(/材料内容/), "仅给支付岗");
  await click(/^更换$/);
  await click(/粘贴 JD 原文/);
  await fill(/岗位名称/, "物流岗");
  await fill(/岗位原文 JD/, "物流业务的合成 JD");
  await click(/使用此岗位/);
  assert.equal(checkedChoice(/合成标题/), false);
  assert.equal(win.document.querySelector(".ct-material-item textarea"), null);
});

test("selecting a job with the wrong base hides its source material and offers a matching resume", async () => {
  let reads = 0;
  const client = { list: async () => { reads++; return []; } };
  const switches: string[] = [];
  const linked = { sourceOpportunityId: "demo-job", onSelectJobBase: (id: string) => switches.push(id) };
  await mount(client, { ...linked, job: anotherJob });
  assert.doesNotMatch(win.document.body.textContent!, /不勾选的保密合成文本|授权并启动/);
  assert.equal(reads, 0);
  await click(/切换到适用底稿/);
  await mount(client, { ...linked, job: { title: "独立粘贴", description: "没有本地编号" } });
  await click(/切换到适用底稿/);
  assert.deepEqual(switches, ["job-b", ""]);
  await mount(client, { job: anotherJob, sourceOpportunityId: "job-b" });
  assert.equal(win.document.querySelector(".ct-consent-check"), null);
  assert.equal(reads, 1);
});
test("correction memory is prepared, approved, recalled, and revoked as separate actions", async () => {
  const workflow = reviewFixture({ workflow: "text_v1" });
  const commands: CorrectionMemoryCommand[] = [];
  let record: CorrectionMemoryItem | undefined;
  const client: Partial<CareerTaskClient> = {
    list: async () => [workflow],
    listCorrections: async scope => {
      assert.ok(scope);
      assert.equal(scope.sourceFingerprint, workflow.resume.sourceFingerprint);
      return record && record.status !== "revoked" ? [record] : [];
    },
    changeCorrection: async command => {
      commands.push(command);
      record = {
        reference: { id: "a".repeat(64), revision: commands.length },
        sourceTaskId: workflow.id, evidenceId: "ev", focus: "environment",
        status: command.action === "prepare" ? "pending" : command.action === "approve" ? "active" : "revoked",
        source: { field: "合成标题", quote: "我负责设计。" },
      };
      return record;
    },
  };
  await openHistory(client);
  const panel = [...win.document.querySelectorAll("details")].find(node => node.querySelector("summary")?.textContent === "更正记忆");
  assert.ok(panel);
  const select = panel.querySelector("select")!;
  await settle(() => { select.value = "ev"; select.dispatchEvent(new win.Event("change", { bubbles: true })); });
  await click(/准备更正记忆/);
  assert.deepEqual(commands, [{ action: "prepare", sourceTaskId: workflow.id, expectedRevision: workflow.revision,
    evidenceId: "ev", focus: "environment" }]);
  assert.match(panel.textContent!, /待审阅/);
  await click(/启用为后续核对提示/);
  assert.equal(commands[1]?.action, "approve");
  await click(/打开新任务配置/);
  await click(/读取当前简历的更正记忆/);
  await check(/本任务使用这个核对提示/);
  assert.equal(commands.length, 2, "recall is a local selection, with no new mutation");
  await click(/^撤回$/);
  assert.equal(commands[2]?.action, "revoke");
  assert.match(win.document.body.textContent!, /当前原稿暂无更正记忆/);
});
test("editing a proposal clears previous approval and presents a reversible implicit suggestion", async () => {
  let current = reviewFixture({ workflow: "text_v1" });
  let record: CorrectionMemoryItem | undefined;
  await openHistory({
    list: async () => [current],
    listCorrections: async () => record ? [record] : [],
    draftFeedback: async input => {
      assert.equal(input.action, "edit");
      assert.equal(input.patchId, "p1");
      assert.equal(input.draftHash, current.draft!.hash);
      assert.equal(input.expectedRevision, current.revision);
      record = { sourceTaskId: current.id, evidenceId: "review-1", origin: "edit", focus: "environment", status: "pending",
        reference: { id: "d".repeat(64), revision: 1 }, source: { field: "合成标题", quote: input.text } };
      current = { ...current, revision: current.revision + 1, draft: { ...current.draft!, hash: "draft-2",
        patches: [{ ...current.draft!.patches[0]!, id: "p3", proposedText: input.text }] } };
      return current;
    },
    changeCorrection: async change => {
      assert.ok(record && change.action !== "prepare");
      record = { ...record, status: change.action === "approve" ? "active" : "revoked",
        reference: { ...record.reference, revision: record.reference.revision + 1 } };
      return record;
    },
  });
  await check(/批准第 1 条/);
  await click(/^修改建议$/);
  await fill(/本人修改后的表述/, "只在测试环境验证服务。");
  await click(/更新待审稿/);
  assert.match(win.document.body.textContent!, /发现可复用的更正/);
  assert.equal(button(/保存已批准的 0 条/).disabled, true);
  await click(/^记住$/);
  assert.match(win.document.body.textContent!, /已记住/);
  await click(/^撤回$/);
  assert.equal(record?.status, "revoked");
});

test("a direct review edit shows one undo receipt for its checks, without approving a new fact", async () => {
  const workflow = reviewFixture({ workflow: "text_v1", autoMemory: true });
  const records: CorrectionMemoryItem[] = (["metric", "environment"] as const).map((focus, index) => ({
    sourceTaskId: workflow.id, evidenceId: "edit-1", origin: "edit", focus, status: "active", activation: "direct",
    reference: { id: String(index).repeat(64), revision: 1 },
    source: { field: "合成原句", quote: "压测吞吐量 12000 QPS", previousProposal: "生产吞吐量 12000 QPS" },
  }));
  const commands: CorrectionMemoryCommand[] = [];
  await openHistory({
    list: async () => [workflow],
    listCorrections: async () => [...records, { ...records[0]!, sourceTaskId: "unrelated", evidenceId: "unrelated" }],
    changeCorrection: async command => {
      commands.push(command);
      assert.equal(command.action, "revoke");
      const row = records.find(item => item.reference.id === command.reference.id)!;
      return { ...row, status: "revoked", reference: { ...row.reference, revision: 2 } };
    },
  });
  assert.equal(commands.length, 0);
  assert.match(win.document.body.textContent!, /已记住 · 指标口径 · 执行环境/);
  assert.equal([...win.document.querySelectorAll("button")].filter(node => node.textContent === "撤回").length, 1);
  assert.equal([...win.document.querySelectorAll("button")].some(node => node.textContent === "记住"), false);
  await click(/^撤回$/);
  assert.deepEqual(commands, records.map(row => ({ action: "revoke", reference: row.reference, consent: true })));
  assert.doesNotMatch(win.document.body.textContent!, /已记住 · 指标口径/);
});

test("opening a saved workflow uses its persisted mode, regardless of the new-task mode", async () => {
  const workflow = reviewFixture({ workflow: "text_v1" });
  await mount({ list: async () => [workflow] });
  await chooseMode(/Agent 取证/);
  await click(/演示岗位 ·/);
  assert.match(win.document.querySelector(".ct-status")!.textContent!, /定制工作流/);
  assert.equal(win.document.querySelector(".ct-mode-options"), null);
});

test("workflow handoff binds selected unverified items and can reopen the exact original draft", async () => {
  const workflow = reviewFixture({
    workflow: "text_v1",
    materials: [{ id: "old", label: "旧任务材料", kind: "source", text: "前一项任务的合成材料" }],
  });
  workflow.draft!.unknowns.push("本人投入范围未知");
  let created: CareerTaskInput | undefined, active: CareerTask;
  await openHistory({
    list: async () => [workflow],
    get: async id => { assert.equal(id, workflow.id); return workflow; },
    create: async body => {
      created = body as CareerTaskInput;
      active = reviewFixture({id:"ct_follow_up",status:"ready",revision:1,draft:undefined,materials:created.materials,
        investigation:{workflowTaskId:workflow.id,draftHash:workflow.draft!.hash,questions:[workflow.draft!.unknowns[1]!]}})
      return active;
    },
    run: async () => ({...active,status:"paused",revision:2}),
  });
  await click(/为待核实项新建 Agent 取证/);
  const agent = [...win.document.querySelectorAll(".ct-mode-options label")].find(node => /Agent 取证/.test(node.textContent ?? ""));
  assert.equal(agent?.querySelector("input")?.checked, true);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  assert.equal(win.document.querySelectorAll(".ct-field-row[data-selected=true]").length, 1);
  assert.doesNotMatch(win.document.body.textContent!, /前一项任务的合成材料/);
  await check(/允许本任务/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  await check(/本人投入范围未知/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  assert.equal(created,undefined);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.deepEqual((created as CareerTaskInput|undefined)?.investigation, {workflowTaskId:workflow.id,draftHash:workflow.draft!.hash,unverifiedIndexes:[1]});
  assert.deepEqual((created as CareerTaskInput|undefined)?.materials,[]);
  assert.doesNotMatch(win.document.body.textContent!,/是否上线仍未知/);
  await click(/查看原待审稿/);
  assert.match(win.document.querySelector(".ct-status")!.textContent!, /定制工作流/);
  assert.match(win.document.body.textContent!, /是否上线仍未知/);
});
test("returning from writing retains the original task, ledger and checked review; reload with a focus cannot hide its saved pointer",async()=>{
  const server=reviewFixture();let mutations=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,create:async()=>{mutations++;throw Error("must not create");},run:async()=>{mutations++;return server;}};
  await openHistory(client);await check(/批准第 1 条/);
  const focus={id:"return-focus",sourceResumeId:server.resume.id,sourceFingerprint:server.resume.sourceFingerprint,targetRef:context.profile.headline!.targetRef,originalText:"合成标题",label:"个人简介",userStatement:"新的本人补充，尚未发送。"};
  await mount(client,{initialObjective:"从旁写回到原任务",initialFocus:focus});
  assert.match(win.document.body.textContent!,/仍是同一任务 ct_demo/);assert.match(win.document.body.textContent!,/模型 3\/12/);
  assert.ok([...win.document.querySelectorAll("label")].find(l=>/批准第 1 条/.test(l.textContent??""))!.querySelector("input")!.checked);
  assert.equal(mutations,0);assert.equal(server.materials.length,0);assert.equal(server.facts.length,1);
  await unmount();await mount(client,{initialObjective:"从旁写恢复",initialFocus:focus});
  assert.match(win.document.body.textContent!,/仍是同一任务 ct_demo/);assert.equal(mutations,0);
});

test("after approval switches to the new edition, its completed task retains the historical source without a false stale-input alert",async()=>{
  const server=reviewFixture({status:"completed",receipt:{versionId:"new-edition",draftHash:"draft-one",approvedPatchIds:["p1"],at:"now"}});
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server};
  const initialFocus={id:"saved-focus",sourceResumeId:server.resume.id,sourceFingerprint:server.resume.sourceFingerprint,targetRef:context.profile.headline!.targetRef,originalText:"合成标题",label:"个人简介"};
  await openHistory(client,{initialFocus});await mount(client,{initialFocus,sourceResumeId:"new-edition",sourceFingerprint:"new-fingerprint"});
  assert.match(win.document.body.textContent!,/任务原句（历史）/);assert.ok(!win.document.body.textContent!.includes("旁写原稿已变化"));
  assert.match(win.document.body.textContent!,/已收到版本回执/);
});

test("a writing supplement can prepare the current question's answer, but only an explicit task grant sends it",async()=>{
  const server=reviewFixture({status:"awaiting_answer",question:"你负责哪部分？",draft:undefined,facts:[]});let runs=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,run:async(id,op,body)=>{runs++;assert.equal(id,server.id);assert.equal(op,"answer");assert.equal(body.answer,"只参与接口测试，不负责上线。");return {...server,status:"awaiting_review",revision:5};}};
  await openHistory(client);await mount(client,{initialFocus:{id:"answer-focus",sourceResumeId:server.resume.id,sourceFingerprint:server.resume.sourceFingerprint,targetRef:context.profile.headline!.targetRef,originalText:"合成标题",label:"个人简介",userStatement:"只参与接口测试，不负责上线。"}});
  await click(/将这段补充放入本任务回答框/);assert.equal(runs,0);
  await check(/允许本任务将以上资料/);await click(/确认回答并继续/);assert.equal(runs,1);assert.deepEqual(server.facts,[]);
});
test("saving just the checked proposal requires a business receipt; independent fact rejection is not a resume update",async()=>{
  let server=reviewFixture(),versions=0, factWrites=0,hostReceipts=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,
    fact:async(_id,id,choice)=>{assert.equal(choice,"reject");server={...server,revision:5,facts:server.facts.map(f=>({...f,status:f.id===id?"rejected":f.status}))};return server;},
    receipt:async(_id,body)=>{assert.equal(body.versionId,"new-v2");assert.equal(body.receiptId,"business-r2");assert.deepEqual(body.approvedPatchIds,["p2"]);hostReceipts++;
      server={...server,status:"completed",revision:6,receipt:{...body,at:"2026-01-01T00:01:02Z"}};return server;}};
  await openHistory(client,{onSave:async (_task,ids)=>{versions++;assert.deepEqual(ids,["p2"]);return {versionId:"new-v2",receiptId:"business-r2"};},onCommitFact:async()=>{factWrites++;}});
  assert.equal(button(/保存已批准/).disabled,true);assert.match(win.document.body.textContent!,/是否上线仍未知/);
  await click(/不记入长期事实/);assert.equal(versions,0);assert.equal(factWrites,0);
  await check(/批准第 2 条/);await click(/保存已批准/);assert.equal(versions,1);assert.equal(hostReceipts,1);assert.equal(factWrites,0);assert.match(win.document.body.textContent!,/new-v2/);assert.match(win.document.body.textContent!,/business-r2/);
});

test("a new instruction changes the form, and changing the model clears its earlier grant",async()=>{
  const client={list:async()=>[]};await mount(client,{initialObjective:"合成新的交付目标"});assert.equal(win.document.querySelector("textarea")!.value,"合成新的交付目标");
  await check(/合成标题/);await check(/允许本任务/);assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,false);
  await mount(client,{llmConfig:{...props.llmConfig!,model:"second-model"}});
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true);assert.match(win.document.body.textContent!,/second-model/);
  await mount(client,{llmConfig:undefined});assert.equal(button(/授权并开始(?:草拟|取证)/).disabled,true);assert.match(win.document.body.textContent!,/没有明确选择/);
});
test("word review preserves punctuation and isolates edits in mixed-language and long fields", () => {
  for (const [before, after] of [
    ["负责接口开发。", "负责 .NET Web API 接口开发与联调。"],
    ["Built queue workers.\nReviewed logs.", "Built resilient workers.\nReviewed logs."],
    ["项目 " + "甲 ".repeat(1000), "项目 " + "乙 ".repeat(1000)],
  ] as const) {
    const changes = careerWordDiff(before, after);
    assert.equal(changes.filter(item => item.kind !== "insert").map(item => item.text).join(""), before);
    assert.equal(changes.filter(item => item.kind !== "remove").map(item => item.text).join(""), after);
    assert.ok(changes.some(item => item.kind === "same"));
  }
});

test("paper review shares the active card, evidence and save path, and detaches on preview mismatch", async () => {
  let server = independentReviews();
  const [first, second] = server.draft!.patches;
  const client: Partial<CareerTaskClient> = {
    list: async () => [server], get: async () => server,
    receipt: async (_id, body) => {
      assert.deepEqual(body.approvedPatchIds, ["p1"]);
      assert.deepEqual(body.acknowledgedSemanticPatchIds, ["p1"]);
      server = { ...server, status: "completed", revision: 5, receipt: { ...body, at: "2026-01-01T00:01:02Z" } };
      return server;
    },
  };
  function Surface() {
    const sidebar = useAgentSidebar()!;
    const [current, setCurrent] = React.useState(true);
    const setTask = sidebar.setTaskState;
    const observe = React.useCallback((task: CareerTask | undefined) => {
      setTask(task ? { id: task.id, status: task.status } : undefined);
    }, [setTask]);
    return <>
      <button onClick={() => sidebar.show("conversation", "task")}>打开纸面审阅</button>
      <button onClick={() => setCurrent(value => !value)}>切换预览</button>
      <ReviewResumeId.Provider value={current ? server.resume.id : "another-resume"}>
        <CareerReviewField target={first!.targetRef} original={first!.originalText}>{first!.originalText}</CareerReviewField>
        <CareerReviewField target={second!.targetRef} original="已变更">已变更</CareerReviewField>
      </ReviewResumeId.Provider>
      <AgentSurface name="task"><Panel {...props} client={client as CareerTaskClient} onTaskChange={observe} /></AgentSurface>
    </>;
  }
  const container = win.document.createElement("div");
  win.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await settle(() => root!.render(<AgentSidebarProvider><Surface /></AgentSidebarProvider>));
  await click(/打开纸面审阅/);
  await click(/演示岗位 ·/);
  assert.equal(win.document.querySelectorAll(".career-paper-review").length, 1);
  assert.equal(win.document.querySelector(".career-paper-original")?.textContent, first!.originalText);
  assert.equal(win.document.querySelector(".career-paper-slot.no-print ins")?.textContent, first!.proposedText);
  assert.ok(win.document.querySelector(".career-paper-review input:disabled"));
  await settle(() => win.document.querySelector<import("happy-dom").HTMLButtonElement>(".career-paper-source")!.click());
  assert.ok(win.document.querySelector('[data-review-card="p1"] [data-review-evidence][open]'));
  await check(/我已核对第 1 条/);
  await click(/定位到简历/);
  assert.equal(win.document.activeElement?.getAttribute("data-paper-patch"), "p1");
  await settle(() => win.document.querySelector<import("happy-dom").HTMLInputElement>(".career-paper-review input")!.click());
  assert.equal(checkedChoice(/批准第 1 条/), true);
  await click(/切换预览/);
  assert.equal(win.document.querySelector(".career-paper-review"), null);
  await click(/切换预览/);
  assert.equal(win.document.querySelector(".career-paper-review")?.getAttribute("data-checked"), "true");
  await click(/保存已批准/);
  assert.equal(server.status, "completed");
  assert.equal(win.document.querySelector(".career-paper-review"), null);
});

test("advisor and sidecar share a mounted task, preserving review choices when hidden or given another instruction",async()=>{
  const server=reviewFixture();let mutations=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,run:async()=>{mutations++;return server;}};
  function SharedView(){
    const sidebar=useAgentSidebar()!,[instruction,setInstruction]=React.useState("第一个目标");
    return <><button onClick={()=>sidebar.show("conversation","task")}>从顾问打开任务</button><button onClick={()=>{setInstruction("第二个目标");sidebar.show("conversation","task");}}>再次进入同一任务</button>
      <AgentSurface name="task"><Panel {...props} initialObjective={instruction} client={client as CareerTaskClient}/></AgentSurface></>;
  }
  const container=win.document.createElement("div");win.document.body.append(container);root=createRoot(container as unknown as HTMLElement);
  await settle(()=>root!.render(<AgentSidebarProvider><SharedView/></AgentSidebarProvider>));
  await click(/从顾问打开任务/);await click(/演示岗位 ·/);await check(/批准第 2 条/);
  const panel=win.document.querySelector(".career-task-panel");
  await settle(()=>win.document.querySelector<import("happy-dom").HTMLButtonElement>('button[aria-label="收起 BetterMe Agent"]')!.click());await click(/再次进入同一任务/);
  assert.equal(win.document.querySelector(".career-task-panel"),panel,"navigation does not remount the task controller");
  assert.ok([...win.document.querySelectorAll("label")].find(label=>/批准第 2 条/.test(label.textContent??""))!.querySelector("input")!.checked);
  assert.equal(win.document.querySelectorAll(".career-task-panel").length,1);assert.equal(mutations,0);
});
test("closing and reopening a running task does not cancel or resume it; pause and revoke require separate user actions",async()=>{
  const ops:string[]=[],signals:AbortSignal[]=[];let server=reviewFixture({status:"running",draft:undefined,facts:[]});
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async(_id,signal)=>{if(signal)signals.push(signal);return server;},
    control:async(_id,op)=>{ops.push(op);server={...server,revision:server.revision+1,status:op==="pause"?"paused":"revoked"};return server;},
    run:async(_id,op,input)=>{ops.push(op);assert.equal(input.consent,true);server={...server,revision:server.revision+1,status:"running"};return server;}};
  await openHistory(client,{pollIntervalMs:3});
  await React.act(async()=>{await delay(12);});assert.ok(signals.length);await unmount();
  assert.equal(signals[0]!.aborted,true);assert.deepEqual(ops,[]);
  await mount(client);assert.match(win.document.body.textContent!,/正在执行/);assert.deepEqual(ops,[]);
  await click(/暂停任务/);assert.equal(button(/确认资料与底座并继续/).disabled,true);
  await check(/允许本任务/);await click(/确认资料与底座并继续/);await click(/撤销本任务授权/);assert.deepEqual(ops,["pause","resume","revoke"]);
  assert.match(win.document.body.textContent!,/授权已撤销/);
});
test("budget is cumulative; raising a ceiling requires its own consent and does not resume the model", async()=>{
  let server=reviewFixture({status:"budget_exhausted",error:"career_closing_budget",usage:{modelCalls:12,toolCalls:5,activeMs:5000},draft:undefined,facts:[]}),edits=0,runs=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,budget:async(_id,input)=>{edits++;server={...server,revision:5,budget:input.budget};return server;},
    run:async()=>{runs++;return {...server,status:"running",revision:6};}};
  await openHistory(client);assert.match(win.document.body.textContent!,/已保存 .* 段证据.*确认继续原任务/);await check(/允许本任务/);assert.equal(button(/确认资料与底座并继续/).disabled,true);
  await fill(/模型调用（次）/,"15");assert.equal(button(/确认增加预算/).disabled,true);
  await check(/我确认增加此任务额度/);await click(/确认增加预算/);assert.equal(edits,1);assert.equal(runs,0);
  assert.match(win.document.body.textContent!,/模型 12\/15 次/);assert.equal(button(/确认资料与底座并继续/).disabled,true);
  await check(/允许本任务/);await click(/确认资料与底座并继续/);assert.equal(runs,1);
});
test("new information is only an answer; it cannot implicitly create or approve a long-term fact",async()=>{
  const server=reviewFixture({status:"awaiting_answer",question:"你设计了什么？",questionEvidenceIds:["ev"],draft:undefined,facts:[]});
  let ran=0,facts=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],run:async(_id,op,input)=>{assert.equal(op,"answer");assert.equal(input.answer,"只负责设计。");ran++;return {...server,status:"running",revision:5};},
    fact:async()=>{facts++;return server;},proposeFact:async()=>{facts++;return server;}};
  await openHistory(client);await fill(/只用于这项任务的回答/,"只负责设计。");await check(/允许本任务/);await click(/确认回答并继续/);assert.equal(ran,1);assert.equal(facts,0);
});
test("an unassociated legacy task stays readable but cannot dispatch through a newly scoped entry",async()=>{
  const server=reviewFixture({rootScopeKey:undefined,status:"awaiting_answer",question:"旧记录追问",draft:undefined});let runs=0;
  await openHistory({list:async()=>[server],run:async()=>{runs++;return server;}});
  assert.match(win.document.body.textContent!,/旧记录追问/);await fill(/只用于这项任务的回答/,"原草稿保留");await check(/允许本任务/);await click(/确认回答并继续/);
  assert.equal(runs,0);assert.match(win.document.body.textContent!,/旧记录尚未关联/);
});
test("a changed draft blocks the stale approval, even when the old buttons were still visible",async()=>{
  const server=reviewFixture(),changed=reviewFixture({revision:5,draft:{...server.draft!,hash:"changed"}});let saves=0,receipts=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>changed,receipt:async()=>{receipts++;return changed;}};
  await openHistory(client,{onSave:async()=>{saves++;return{versionId:"unexpected"};}});await check(/批准第 1 条/);
  await click(/保存已批准/);assert.equal(saves,0);assert.equal(receipts,0);assert.match(win.document.querySelector('[role="alert"]')!.textContent!,/草稿已变化/);
  assert.equal(button(/保存已批准/).disabled,true);
});
test("lost host receipt after successful local save can be recovered after reload without writing a second version",async()=>{
  let server=reviewFixture(),saves=0,receipts=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,receipt:async(_id,input)=>{
    if(++receipts===1)throw Error("回执超时");server={...server,status:"completed",revision:5,receipt:{...input,at:"2026-01-01T03:00:00Z"}};return server;}};
  const onSave=async()=>{saves++;return{versionId:"persisted-one"};};
  await openHistory(client,{onSave});await check(/批准第 1 条/);await click(/保存已批准/);assert.match(win.document.body.textContent!,/宿主回执待核对/);
  await unmount();await mount(client,{onSave,onReconcile:async()=>({state:"current",receipt:{versionId:"persisted-one",draftHash:"draft-one",approvedPatchIds:["p1"]}})});await click(/仅核对并补写回执/);assert.equal(saves,1);assert.equal(receipts,2);assert.match(win.document.body.textContent!,/已保存独立版本：persisted-one/);
});
test("default budgets and the task pointer stay with the current account; materials and credentials are not browser preferences",async()=>{
  const client={list:async()=>[]};await mount(client,{llmConfig:{...props.llmConfig!,apiKey:"fixture-never-persist"}});
  await fill(/模型调用（次）/,"18");await click(/设为本账号默认预算/);await unmount();
  await mount(client);assert.equal(win.document.querySelector('input[type="number"]')!.getAttribute("value"),"18");await unmount();
  activatePrincipal({id:"22222222-2222-4222-8222-222222222222",username:"fixture-b",displayName:"B"});
  await mount(client);assert.equal(win.document.querySelector('input[type="number"]')!.getAttribute("value"),"12");
  const saved=Array.from({length:win.localStorage.length},(_,i)=>{const k=win.localStorage.key(i)!;return [k,win.localStorage.getItem(k)];});
  assert.equal(saved.length,1);assert.match(saved[0]![0]!,/betterme.owner.v1:11111111-/);assert.doesNotMatch(JSON.stringify(saved),/fixture-never-persist|合成标题|不勾选的保密合成文本/);
});
test("after a real fact write with a lost host acknowledgment, refresh cannot reject it or write it twice",async()=>{
  let server=reviewFixture(),writes=0,reports=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,fact:async(_id,_fid,decision)=>{
    assert.equal(decision,"approve");if(++reports===1)throw Error("合成断线");server={...server,revision:5,facts:server.facts.map(f=>({...f,status:"approved"}))};return server;}};
  const onCommitFact=async()=>{writes++;};await openHistory(client,{onCommitFact});await click(/单独确认长期本人陈述/);assert.equal(writes,1);
  await unmount();await mount(client,{onCommitFact,onReconcile:async()=>({state:"current"})});assert.equal(win.document.body.textContent!.includes("不记入长期事实"),false);
  await click(/仅补写事实回执/);assert.equal(writes,1);assert.equal(reports,2);assert.match(win.document.body.textContent!,/本人已单独确认/);
});
test("lost browser pointer with changed active source can recover only existing Workspace evidence; a removed edition cannot complete the Host task",async()=>{
  let server=reviewFixture(),receipts=0,saves=0,exists=false;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,receipt:async(_id,input)=>{receipts++;server={...server,status:"completed",receipt:{...input,at:server.updatedAt}};return server;}};
  await openHistory(client,{sourceResumeId:"other-active-version",onSave:async()=>{saves++;throw Error("must never write");},
    onReconcile:async()=>exists?{state:"current",receipt:{versionId:"exact-version",receiptId:"exact-receipt",draftHash:"draft-one",approvedPatchIds:["p2"]}}:{state:"missing"}});
  await click(/查找已保存版本并补写回执/);assert.equal(receipts,0);assert.match(win.document.body.textContent!,/未找到|已移除/);
  exists=true;await click(/查找已保存版本并补写回执/);assert.equal(receipts,1);assert.equal(saves,0);
});
test("delivery pointers survive history restore, but removed or edited business data cannot be acknowledged",async()=>{
  const server=reviewFixture();let receiptPosts=0,factPosts=0,versions=0,statements=0;
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,
    receipt:async()=>{receiptPosts++;throw Error("synthetic lost receipt");},fact:async()=>{factPosts++;throw Error("synthetic lost fact acknowledgment");}};
  const writes={onSave:async()=>{versions++;return {versionId:"dropped-version"};},onCommitFact:async()=>{statements++;}};
  await openHistory(client,writes);await check(/批准第 1 条/);await click(/保存已批准/);
  await click(/刷新状态/);await click(/单独确认长期本人陈述/);
  assert.deepEqual([receiptPosts,factPosts,versions,statements],[1,1,1,1]);
  await unmount();await mount(client,{...writes,onReconcile:async(_,q)=>({state:q.kind==="resume"?"edited":"missing"})});
  await click(/仅核对并补写回执/);assert.match(win.document.body.textContent!,/后来已编辑/);
  await click(/仅补写事实回执/);assert.match(win.document.body.textContent!,/未找到本人陈述/);
  assert.deepEqual([receiptPosts,factPosts,versions,statements],[1,1,1,1]);
});
test("without the fact-delivery pointer a durable fact is never falsely rejected and is recovered without another write",async()=>{
  let server=reviewFixture(),writes=0;
  const decisions:string[]=[];
  const client:Partial<CareerTaskClient>={list:async()=>[server],get:async()=>server,fact:async(_id,_factId,decision)=>{
    decisions.push(decision);server={...server,revision:5,facts:server.facts.map(f=>({...f,status:"approved"}))};return server;}};
  await openHistory(client,{onCommitFact:async()=>{writes++;},onReconcile:async()=>({state:"current"})});
  await click(/不记入长期事实/);assert.deepEqual(decisions,[]);
  await click(/查找已有陈述并补写事实回执/);
  assert.deepEqual(decisions,["approve"]);assert.equal(writes,0);
});

test("semantically flagged rewrites require per-item acknowledgement before approval and carry acknowledgements through save and receipt recovery", async () => {
  const flaggedTask = reviewFixture({
    draft: {
      ...reviewFixture().draft!,
      semanticReview: {
        version: "semantic-review-v1",
        draftHash: "draft-one",
        status: "checked",
        verifier: { adapter: "instruct-json", model: "gemma4:e2b-it-qat", modelDigest: "a".repeat(64), promptVersion: "semantic-entailment-v1" },
        findings: [
          {
            patchId: "p1",
            sentenceIndex: 0,
            claim: "设计服务接口",
            verdict: "not_supported",
            issues: [{ claimText: "服务接口", category: "responsibility" }],
          },
          {
            patchId: "p2",
            sentenceIndex: 0,
            claim: "第二条改写",
            verdict: "supported",
            issues: [],
          },
        ],
        flaggedPatchIds: ["p1"],
      },
    },
  });
  let server = flaggedTask;
  let savedArgs: { ids: string[]; acks: string[] } | undefined;
  const receiptBodies: unknown[] = [];
  let receiptAttempts = 0;
  const client: Partial<CareerTaskClient> = {
    list: async () => [server],
    get: async () => server,
    receipt: async (_id, body) => {
      receiptBodies.push(body);
      if (++receiptAttempts === 1) throw Error("回执超时");
      server = { ...server, status: "completed", revision: 5, receipt: { ...body, at: "2026-01-01T03:00:00Z" } };
      return server;
    },
  };
  const onSave = async (_task: CareerTask, ids: string[], acks: string[]) => {
    savedArgs = { ids, acks };
    return { versionId: "v-sem-1", receiptId: "r-sem-1" };
  };

  await openHistory(client, { onSave });
  assert.match(win.document.body.textContent!, /本地语义核查：原始事实推不出以下表述/);
  assert.match(win.document.body.textContent!, /职责 · “服务接口”/);

  // Flagged item 1 cannot be approved until acknowledged; unflagged item 2 can be approved directly.
  const approve1 = () => [...win.document.querySelectorAll("label")].find(l => /批准第 1 条/.test(l.textContent ?? ""))!.querySelector("input")!;
  const approve2 = () => [...win.document.querySelectorAll("label")].find(l => /批准第 2 条/.test(l.textContent ?? ""))!.querySelector("input")!;
  assert.equal(approve1().disabled, true);
  assert.equal(approve2().disabled, false);

  // Acknowledge item 1, approve it, then unchecking acknowledgement must also clear its approval.
  await check(/我已核对第 1 条/);
  assert.equal(approve1().disabled, false);
  await check(/批准第 1 条/);
  assert.equal(approve1().checked, true);
  await check(/我已核对第 1 条/);
  assert.equal(approve1().checked, false);
  assert.equal(approve1().disabled, true);

  // Re-acknowledge item 1, approve both items, save -> first receipt fails -> recover receipt preserving acks.
  await check(/我已核对第 1 条/);
  await check(/批准第 1 条/);
  await check(/批准第 2 条/);
  await click(/保存已批准/);
  assert.deepEqual(savedArgs, { ids: ["p1", "p2"], acks: ["p1"] });
  assert.equal(receiptAttempts, 1);
  assert.deepEqual((receiptBodies[0] as { acknowledgedSemanticPatchIds?: string[] }).acknowledgedSemanticPatchIds, ["p1"]);

  await unmount();
  await mount(client, {
    onSave,
    onReconcile: async () => ({ state: "current", receipt: { versionId: "v-sem-1", receiptId: "r-sem-1", draftHash: "draft-one", approvedPatchIds: ["p1", "p2"] } }),
  });
  await click(/仅核对并补写回执/);
  assert.equal(receiptAttempts, 2);
  assert.deepEqual((receiptBodies[1] as { acknowledgedSemanticPatchIds?: string[] }).acknowledgedSemanticPatchIds, ["p1"]);
  assert.match(win.document.body.textContent!, /v-sem-1/);
});

test("semantic review unavailable and partial states render clear warnings in Chinese and English", async () => {
  const unavailable = reviewFixture({
    draft: {
      ...reviewFixture().draft!,
      semanticReview: {
        version: "semantic-review-v1",
        draftHash: "draft-one",
        status: "unavailable",
        reason: "verifier_model_missing",
        findings: [{ patchId: "p1", sentenceIndex: 0, claim: "设计服务接口", verdict: "unchecked", issues: [], reason: "verifier_model_missing" }],
        flaggedPatchIds: [],
      },
    },
  });
  await openHistory({ list: async () => [unavailable], get: async () => unavailable });
  assert.match(win.document.body.textContent!, /未做本地语义核查（本机未安装指定模型）/);

  await unmount();
  const partial = reviewFixture({
    draft: {
      ...reviewFixture().draft!,
      semanticReview: {
        version: "semantic-review-v1",
        draftHash: "draft-one",
        status: "partial",
        findings: [{ patchId: "p1", sentenceIndex: 0, claim: "设计服务接口", verdict: "unchecked", issues: [], reason: "budget_limited" }],
        flaggedPatchIds: [],
      },
    },
  });
  await mount({ list: async () => [partial], get: async () => partial }, {}, "en");
  await click(/演示岗位 ·/);
  assert.match(win.document.body.textContent!, /did not cover 1 sentence\(s\) \(the task tool quota ran out\)/);
});

for (const mode of ["invalid", "rejected", "uncertain", "conflict", "lease", "malformed"] as const) {
  test(`task checkpoint retention when creation is ${mode}`, async () => {
    let retained = 0, released = 0, submitted = 0;
    await mount({
      list: async () => [],
      create: async () => {
        submitted++;
        if (mode === "rejected") throw new CareerTaskError("invalid", 400, "invalid_task_request");
        if (mode === "conflict") throw new CareerTaskError("duplicate", 409, "idempotency_conflict");
        if (mode === "lease") throw new CareerTaskError("expired", 403, "interaction_lease_invalid");
        if (mode === "malformed") throw new CareerTaskError("unreadable", 201, "invalid_response");
        throw new CareerTaskError("offline", undefined, "outcome_unknown");
      },
    }, {
      ...(mode === "invalid" ? { sourceResumeName: "A".repeat(501) } : {}),
      onCaptureSourceVersion: async (_resume, _fingerprint, _ref, onRollback) => {
        retained++;
        onRollback?.(async () => { released++; });
        return "version-fixture";
      },
    });
    await check(/合成标题/);
    await check(/允许本任务/);
    await click(/授权并开始(?:草拟|取证)/);
    assert.equal(submitted, mode === "invalid" ? 0 : 1);
    assert.equal(retained, mode === "invalid" ? 0 : 1);
    assert.equal(released, mode === "rejected" ? 1 : 0);
    assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, mode !== "invalid" && mode !== "rejected");
  });
}

test("a refused first creation permits a manually corrected retry under a new command key", async () => {
  const keys: string[] = [];
  let created: CareerTask | undefined, runs = 0;
  await mount({
    list: async () => [],
    create: async input => {
      keys.push(input.idempotencyKey);
      if (keys.length === 1) throw new CareerTaskError("invalid", 400, "invalid_task_request");
      const agreement = resumeFixtureInput(input as CareerTaskInput);
      created = {
        ...reviewFixture({ status: "ready", draft: undefined, evidence: [], facts: [] }),
        ...agreement,
        directories: [],
      };
      return created;
    },
    run: async () => {
      assert.ok(created);
      runs++;
      return { ...created, status: "paused", revision: created.revision + 1 };
    },
  });
  await check(/合成标题/);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(keys.length, 1);
  assert.equal(runs, 0);
  await fill(/交付目标/, "只改合成标题，保留其他字段");
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(runs, 1);
});

test("a rejected retry of an uncertain creation keeps the same command key and stays locked", async () => {
  const keys: string[] = [];
  await mount({
    list: async () => [],
    create: async input => {
      keys.push(input.idempotencyKey);
      if (keys.length === 1) throw new CareerTaskError("offline", undefined, "outcome_unknown");
      throw new CareerTaskError("invalid", 400, "invalid_task_request");
    },
  });
  await check(/合成标题/);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
  await click(/刷新状态/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(button(/授权并开始(?:草拟|取证)/).disabled, true);
});

test("a rejected start after a confirmed create never unlocks the existing task as a pre-create rejection", async () => {
  let created: CareerTask | undefined, runs = 0;
  await mount({
    list: async () => [],
    create: async input => {
      const agreement = resumeFixtureInput(input as CareerTaskInput);
      created = {
        ...reviewFixture({ status: "ready", draft: undefined, evidence: [], facts: [] }),
        ...agreement,
        directories: [],
      };
      return created;
    },
    run: async () => {
      runs++;
      throw new CareerTaskError("invalid", 400, "invalid_task_request");
    },
  });
  await check(/合成标题/);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(runs, 1);
  await check(/允许本任务/);
  assert.equal(button(/确认资料与底座并继续/).disabled, true);
});

for (const pinnedElsewhere of [false, true]) test(`denied pin reconciles its reference with another client (pinned=${pinnedElsewhere})`, async () => {
  const current = reviewFixture({
    workflow: "text_v1", sourceHistoryId: "version-checked",
    checkpoints: [{ sequence: 1, kind: "created", status: "ready", at: "2026-12-11T00:01:02Z" }],
  });
  const protection: boolean[] = [];
  await openHistory({
    list: async () => [current],
    get: async () => current,
    pinCheckpoint: async () => {
      if (pinnedElsewhere) current.pinnedCheckpoints = [1];
      throw new CareerTaskError("changed", 409, "task_revision_conflict");
    },
  }, {
    onProtectSourceVersion: async (_task, ref, retain) => {
      assert.equal(ref, "pin:ct_demo:1");
      protection.push(retain);
    },
  });
  await click(/#1 建立任务/);
  await click(/保留此断点/);
  assert.deepEqual(protection, pinnedElsewhere ? [true] : [true, false]);
});

test("owner changes during checkpoint capture cancel creation and release only the new reference", async () => {
  let released = 0, submitted = 0;
  await mount({
    list: async () => [],
    create: async () => { submitted++; throw Error("unexpected submission under a different owner"); },
  }, {
    onCaptureSourceVersion: async (_resume, _fingerprint, reference, onRollback) => {
      assert.match(reference, /^career:/);
      onRollback?.(async () => { released++; });
      activatePrincipal({ id: "22222222-2222-4222-8222-222222222222", username: "fixture-b", displayName: "B" });
      return "version-fixture";
    },
  });
  await check(/合成标题/);
  await check(/允许本任务/);
  await click(/授权并开始(?:草拟|取证)/);
  assert.equal(submitted, 0);
  assert.equal(released, 1);
});

for (const rejected of [true, false]) test("branch checkpoint keeps its command reference unless rejected (rejected=" + rejected + ")", async () => {
  const parent = reviewFixture({
    workflow: "text_v1", sourceHistoryId: "version-checked",
    checkpoints: [{ sequence: 1, kind: "created", status: "ready", at: "2026-12-11T00:01:02Z" }],
  });
  const actions: string[] = [];
  let key = "";
  await openHistory({
    list: async () => [parent],
    get: async () => parent,
    fork: async (id, command) => {
      assert.equal(id, parent.id);
      key = command.idempotencyKey;
      actions.push("fork");
      if (rejected) throw new CareerTaskError("changed", 409, "task_revision_conflict");
      throw new CareerTaskError("offline", undefined, "outcome_unknown");
    },
  }, {
    onProtectSourceVersion: async (task, reference, retain) => {
      assert.equal(task.sourceHistoryId, parent.sourceHistoryId);
      actions.push((retain ? "protect " : "release ") + reference);
    },
  });
  await click(/#1 建立任务/);
  await fill(/为新分支添加批注/, "仅核对原稿");
  await click(/按批注创建分支/);
  assert.ok(key);
  assert.deepEqual(actions, ["protect career:" + key, "fork", ...(rejected ? ["release career:" + key] : [])]);
});

test("an old observation cannot overwrite a different history selection or its review", async () => {
  const first = reviewFixture({ id: "ct_observed", status: "running", draft: undefined });
  const second = reviewFixture({ id: "ct_chosen" });
  const late = Promise.withResolvers<CareerTask>();
  let signal: AbortSignal | undefined;
  let reads = 0;
  const calls: string[] = [];
  await mount({
    list: async () => [first, second],
    observe: async (id, current, changed) => {
      assert.equal(id, first.id);
      signal = current;
      await changed({ taskId: first.id, status: first.status, revision: first.revision + 1, cursor: 2, usage: first.usage, action: null });
    },
    get: async () => { reads++; return late.promise; },
  }, { initialTaskId: first.id, onTaskChange: task => { if (task) calls.push(task.id); } });
  assert.equal(reads, 1);
  await click(/演示岗位 · 等待逐条审阅/);
  assert.equal(signal?.aborted, true);
  await check(/批准第 1 条/);
  await settle(() => late.resolve({ ...first, revision: first.revision + 1, status: "paused" }));
  assert.equal(checkedChoice(/批准第 1 条/), true);
  assert.deepEqual(calls, [first.id, second.id]);
});

test("review save and a concurrent fact decision share one command lock", async () => {
  const task = reviewFixture();
  const read = Promise.withResolvers<CareerTask>();
  const operations: string[] = [];
  await openHistory({
    list: async () => [task],
    get: async () => { operations.push("get"); return read.promise; },
    fact: async () => { operations.push("fact"); return task; },
    receipt: async (_id, receipt) => {
      operations.push("receipt");
      return { ...task, revision: 5, status: "completed", receipt: { ...receipt, at: task.updatedAt } };
    },
  }, { onSave: async () => { operations.push("save"); return { versionId: "synthetic-edition" }; } });
  await check(/批准第 1 条/);
  const save = button(/保存已批准/);
  const reject = button(/不记入长期事实/);
  await settle(() => { save.click(); reject.click(); save.click(); });
  assert.deepEqual(operations, ["get"]);
  assert.equal(win.document.querySelector(".career-task-panel")?.getAttribute("aria-busy"), "true");
  await settle(() => read.resolve(task));
  assert.deepEqual(operations, ["get", "save", "receipt"]);
  assert.equal(win.document.querySelector(".career-task-panel")?.getAttribute("aria-busy"), "false");
});

test("opening a history record preserves an unsubmitted manual JD and cannot grant model access", async () => {
  const task = reviewFixture();
  await mount({ list: async () => [task] }, { job: undefined });
  await click(/粘贴 JD/);
  await fill(/岗位原文 JD/, "合成岗位待修改，尚未确认使用。");
  assert.equal(win.document.querySelector(".ct-consent-check"), null);
  await click(/演示岗位 · 等待逐条审阅/);
  await click(/打开新任务配置/);
  assert.equal(textValue(/岗位原文 JD/), "合成岗位待修改，尚未确认使用。");
  assert.equal(win.document.querySelector(".ct-consent-check"), null);
});

test("scope comparisons honor every source identity and exclude revoked shared history", async () => {
  const { taskSourceScope, selectedMemory } = await import("../src/components/career-task/sources");
  const task = reviewFixture();
  const bound = taskSourceScope(task, props, props.job);
  assert.equal(bound.localSourceMatches, true);
  assert.equal(bound.sourceMatches, true);
  for (const change of [{ id: "other" }, { version: "new" }, { title: "其他" }, { company: "甲" }, { description: "改过" }]) {
    const result = taskSourceScope(task, props, { ...task.job, ...change });
    assert.equal(result.sourceMatches, false);
    assert.notEqual(result.sourceSignature, bound.sourceSignature);
  }
  for (const change of [{ sourceResumeId: "other" }, { sourceFingerprint: "other" }]) {
    const source = { ...props, ...change };
    assert.equal(taskSourceScope(task, source, props.job).sourceMatches, false);
    const shared = { ...task, sharedWorkspace: true as const };
    assert.equal(taskSourceScope(shared, source, props.job).sourceMatches, true);
    assert.equal(taskSourceScope({ ...shared, sourceHistoryRevoked: true }, source, props.job).sourceMatches, false);
  }
  const selection = {
    fingerprint: task.resume.sourceFingerprint, resumeId: task.resume.id,
    projectFieldId: "f1", reference: { id: "a".repeat(64), revision: 1 },
  };
  assert.equal(selectedMemory(props, ["f1"], selection), selection);
  assert.equal(selectedMemory(props, ["f2"], selection), undefined);
  assert.equal(selectedMemory({ ...props, sourceFingerprint: "other" }, ["f1"], selection), undefined);
});

test("a failed browser write cannot hide the second unacknowledged fact behind an older pointer", async () => {
  const { createTaskStorage } = await import("../src/components/career-task/taskStorage");
  let failures = 0;
  const storage = createTaskStorage(props.workspaceKey, () => { failures++; });
  storage.writeFacts("ct_test", ["first"]);
  storage.storage.setItem = () => { throw Error("quota"); };
  storage.writeFacts("ct_test", ["first", "second"]);
  assert.equal(failures, 1);
  assert.deepEqual(storage.readFacts("ct_test"), ["first", "second"]);
});

test("pending receipt reads and writes are bound to one login even for the same owner", async () => {
  const { createTaskStorage } = await import("../src/components/career-task/taskStorage");
  const storage = createTaskStorage(props.workspaceKey, () => assert.fail("storage error"));
  const record = { versionId: "synthetic", draftHash: "hash", approvedPatchIds: ["p1"] };
  storage.writePending("ct_test", record);
  activatePrincipal({ id: owner, username: "fixture", displayName: "Fixture" });
  assert.throws(() => storage.readPending("ct_test"));
  assert.throws(() => storage.writePending("ct_test", undefined));
  const current = createTaskStorage(props.workspaceKey, () => assert.fail("storage error"));
  assert.deepEqual(current.readPending("ct_test"), record);
});

test("rendering an evidence history reads each source a bounded number of times", async t => {
  let reads = 0;
  const sample = reviewFixture().evidence[0]!;
  const evidence = Array.from({ length: 120 }, (_, index) => ({
    ...sample, get id() { reads++; return "e" + index; }, kind: "source" as const,
    excerpt: "材料 " + index, revokedSource: index === 0,
  }));
  const task = reviewFixture({ status: "paused", draft: undefined, facts: [], evidence });
  await mount({ list: async () => [task] }, { initialTaskId: task.id });
  assert.equal(win.document.querySelectorAll(".ct-sources li").length, evidence.length);
  assert.match(win.document.querySelector(".ct-sources li")!.textContent!, /已撤回/);
  t.diagnostic("Evidence ID reads for 120 sources: " + reads);
  assert.ok(reads <= 12 * evidence.length, "evidence id reads: " + reads);
});
