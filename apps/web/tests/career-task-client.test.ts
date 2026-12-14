import assert from "node:assert/strict";
import test,{afterEach} from "node:test";
import type { CareerTask, FreeChatTask } from "@better-me/agent-contracts";
import { projectTaskProgress } from "@better-me/agent-contracts";
import { observeTaskAgUi } from "../src/services/task-ag-ui-events";
import { activatePrincipal, IdentityBoundaryError } from "../src/lib/identity";
import { CareerTaskError, createCareerTaskClient } from "../src/services/career-task-client";
const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
const sign=(id:string)=>activatePrincipal({id,username:"synthetic",displayName:"Synthetic"});
const task:CareerTask={id:"ct_fixture",ownerId:a,workspaceKey:"ws",objective:"Synthetic",revision:1,status:"ready",createdAt:"now",updatedAt:"now",
  job:{title:"Synthetic job",company:"fixture",description:"Synthetic JD"},resume:{id:"src",name:"resume",sourceFingerprint:"fp",fields:[{id:"f",originalText:"sample",targetRef:{kind:"profile_headline",locale:"en"}}]},
  materials:[],directories:[],runtimeBinding:{id:"model:ollama:demo",label:"demo",location:"local"},budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600000},
  usage:{modelCalls:0,toolCalls:0,activeMs:0},events:[],evidence:[],facts:[]};
afterEach(()=>activatePrincipal(undefined));

test("AG-UI progress hides source identifiers, tolerates split frames and only delivers contiguous events once", async () => {
  const receipt = projectTaskProgress(task.id, {
    kind: "model", detail: "private prompt", sequence: 2, at: "2026-12-11T00:00:00Z",
    trace: { generation: 1, sourceIds: ["private_id"], context: { beforeBytes: 120, afterBytes: 60,
      parts: [{ kind: "resume", beforeBytes: 120, afterBytes: 60, sourceIds: ["private_source"] }] } },
  });
  const frame = (value: unknown) => `data: ${JSON.stringify({ type: "CUSTOM", name: "betterme.task.progress", value })}\r\n\r\n`;
  assert.doesNotMatch(frame(receipt), /private/);
  const seen: (number | undefined)[] = [];
  const read = (data: string) => observeTaskAgUi(new ReadableStream({
    start(controller) {
      for (const part of [data.slice(0, 7), data.slice(7, -1), data.slice(-1)]) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  }), task.id, () => {}, async () => {}, { after: 1, onProgress: item => seen.push(item?.sequence) });
  await read(frame(receipt).repeat(540));
  assert.deepEqual(seen, [2]);
  await assert.rejects(read(frame({ ...receipt, sequence: 4 })), /history_gap/);
  assert.deepEqual(seen, [2, undefined]);
  await assert.rejects(read(frame({ ...receipt, taskId: "another" })), /wrong_task/);
  await assert.rejects(read('data: {"type":"CUSTOM","name":"betterme.task.history_reset","value":{"cursor":20}}\n\n'), /history_reset/);
});
test("client requires an owner, includes the owned transport guard, and checks owner and task ID on receipt",async()=>{
  let calls=0,reply=task;
  const client=createCareerTaskClient(async (url,init)=>{calls++;assert.match(String(url),/\/api\/v1\/agent\/tasks\/ct_fixture$/);
    assert.equal(init?.credentials,"include");assert.equal(new Headers(init?.headers).get("x-betterme-owner"),a);return Response.json({task:reply});});
  activatePrincipal(undefined);await assert.rejects(client.get(task.id),e=>e instanceof CareerTaskError&&e.status===401);assert.equal(calls,0);
  sign(a);assert.equal((await client.get(task.id)).ownerId,a);reply={...task,ownerId:b};await assert.rejects(client.get(task.id),IdentityBoundaryError);
  reply={...task,id:"wrong"};await assert.rejects(client.get(task.id),e=>e instanceof CareerTaskError&&e.code==="wrong_task");
});
test("unsuccessful or malformed replies never turn into a saved result or a second model dispatch",async()=>{
  sign(a);let calls=0;
  const client=createCareerTaskClient(async()=>{calls++;return calls===1?Response.json({task:{id:task.id,ownerId:a,status:"completed"}}):Response.json({error:"runtime_binding_changed"},{status:409});});
  await assert.rejects(client.get(task.id),e=>e instanceof CareerTaskError&&e.code==="invalid_response");
  await assert.rejects(client.run(task.id,"resume",{expectedRevision:2,sourceFingerprint:"fp",runtimeBinding:task.runtimeBinding,consent:true,runtime:{kind:"native",runtimeId:"fixture"}}),
    e=>e instanceof CareerTaskError&&e.status===409&&e.code==="runtime_binding_changed");
  assert.equal(calls,2);
});
test("changing the account invalidates an in-flight task response, even when the previous request returns 200",async()=>{
  sign(a);let resolve!:(r:Response)=>void;const client=createCareerTaskClient(async()=>new Promise<Response>(r=>{resolve=r;}));
  const pending=client.list();sign(b);resolve(Response.json({tasks:[task]}));await assert.rejects(pending,IdentityBoundaryError);
});
test("a completed label without a verifiable task receipt is not accepted as completion",async()=>{
  sign(a);const client=createCareerTaskClient(async()=>Response.json({task:{...task,status:"completed"}}));
  await assert.rejects(client.get(task.id),e=>e instanceof CareerTaskError&&e.code==="invalid_response");
});
test("the career view filters shared task kinds only after checking every returned owner and business receipt",async()=>{
  sign(a);const chat:FreeChatTask={id:"ct_chat_fixture",ownerId:a,workspaceKey:"chat",objective:"Synthetic conversation",kind:"free_chat",revision:1,status:"ready",createdAt:"now",updatedAt:"now",
    sourceFingerprint:"chat-fp",conversation:{messages:[{id:"m1",role:"user",content:"hello"}]},turn:1,runtimeBinding:task.runtimeBinding,budget:task.budget,usage:task.usage,events:[]};
  let tasks:(CareerTask|FreeChatTask)[]=[task,chat];const client=createCareerTaskClient(async()=>Response.json({tasks}));
  assert.deepEqual((await client.list()).map(item=>item.id),[task.id]);
  tasks=[task,{...chat,ownerId:b}];await assert.rejects(client.list(),IdentityBoundaryError);
  tasks=[{...task,status:"completed"},chat];await assert.rejects(client.list(),error=>error instanceof CareerTaskError&&error.code==="invalid_response");
});

test("AG-UI observes a task interrupt and submits one revision-bound answer without replay", async () => {
  sign(a);
  const waiting = { ...task, revision: 2, status: "awaiting_answer" as const, question: "What changed?" };
  const projection = { taskId: task.id, revision: waiting.revision, status: waiting.status,
    usage: task.usage, cursor: 0, action: "answer" as const };
  const requests: string[] = [];
  const interruptId = `${task.id}:2:awaiting_answer`;
  const client = createCareerTaskClient(async (url, init) => {
    const path = String(url);
    requests.push(`${init?.method} ${path.split("/").at(-1)}`);
    if (!path.endsWith("/ag-ui")) return Response.json({ task: { ...waiting, revision: 3, status: "running" } });
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.threadId, task.id);
      assert.equal(body.forwardedProps.expectedRevision, waiting.revision);
      assert.deepEqual(body.resume, [{ interruptId, status: "resolved", payload: "Confirmed" }]);
    }
    return new Response(`data: ${JSON.stringify({ type: "STATE_SNAPSHOT", snapshot: projection })}\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  const seen: unknown[] = [];
  await client.observe!(task.id, new AbortController().signal, async state => { seen.push(state); });
  assert.deepEqual(seen, [projection]);
  const result = await client.run(task.id, "answer", { expectedRevision: 2, sourceFingerprint: "fp",
    runtimeBinding: task.runtimeBinding, runtime: { kind: "native", runtimeId: "fixture" }, consent: true, answer: "Confirmed", interruptId });
  assert.equal(result.revision, 3);
  assert.deepEqual(requests, ["GET ag-ui", "POST ag-ui", "GET ct_fixture"]);
});
