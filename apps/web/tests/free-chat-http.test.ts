import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentTaskSchema } from "@better-me/agent-contracts";
import {MemorySaver} from "../../agent-host/tests/fixtures/checkpointer";
import {createAgentServer} from "../../agent-host/src/server";
import {registerTestIdentity} from "../../agent-host/tests/fixtures/identity";
import {createFreeChatTaskClient, FreeChatTaskError} from "../src/services/free-chat-task-client";
import {createTaskTransport} from "../src/services/agent-task-transport";
import {activatePrincipal} from "../src/lib/identity";

test("production Web client and real authenticated HTTP kernel complete two image turns on the same task",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-web-chat-http-"));let server:http.Server|undefined,calls=0,adapterBuilds=0;const wire:{path:string;method?:string}[]=[];
  const image={name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"};
  try{
    server=createAgentServer({host:"127.0.0.1",port:0,authToken:"synthetic-web-chat-token",allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),checkpointer:new MemorySaver() as never,
      careerTaskReasoner:async()=>{adapterBuilds++;return async(prompt,signal,phase,images)=>{signal.throwIfAborted();calls++;assert.equal(phase,"free_chat");assert.equal(images?.[0]?.dataUrl,image.dataUrl);assert.ok(prompt.includes("EARLY-END"));return {text:JSON.stringify({kind:"reply",content:`完整回答 ${calls}。`}),finishReason:"stop"};};}});
    await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");const base=`http://127.0.0.1:${address.port}`;
    const identity=await registerTestIdentity(base,"synthetic-web-chat-token","web-chat-owner");activatePrincipal(identity.principal);
    const client=createFreeChatTaskClient({baseUrl:base,pollMs:5,fetch:async(url,init)=>{wire.push({path:new URL(String(url)).pathname,method:init?.method});const headers=new Headers(init?.headers);for(const [key,value] of Object.entries(identity.headers))headers.set(key,value);headers.set("Authorization","Bearer synthetic-web-chat-token");return fetch(url,{...init,headers});}});
    const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic",baseUrl:"http://127.0.0.1:1/v1"}},user={id:"web-u1",role:"user" as const,content:"本人边界。".repeat(3000)+"EARLY-END",attachments:[image]};
    const first=await client.send({workspaceKey:"advisor:isolated-http",messages:[user],runtime});
    const second=await client.send({workspaceKey:"advisor:isolated-http",messages:[user,{...first,meta:undefined},{id:"web-u2",role:"user",content:"继续，不编造。"}],runtime});
    assert.equal(first.meta?.taskId,second.meta?.taskId);const task=await client.get(second.meta!.taskId!);assert.equal(task.usage.modelCalls,2);assert.equal(task.turn,2);assert.equal(task.conversation.messages.length,4);assert.equal(calls,2);assert.equal(adapterBuilds,1,"both authenticated turns use the same owner runtime adapter");
    assert.ok(wire.every(row=>row.path.startsWith("/api/v1/agent/tasks")));assert.equal(wire.filter(row=>row.path==="/api/v1/agent/tasks"&&row.method==="POST").length,1);
    await client.send({workspaceKey:"advisor:isolated-http",messages:[user,first as Parameters<typeof client.send>[0]["messages"][number],{id:"web-u2",role:"user",content:"继续，不编造。"}],runtime});assert.equal(calls,2,"same message reconnect is read-only");
  }finally{activatePrincipal(undefined);if(server){const current=server;await new Promise<void>(resolve=>current.close(()=>resolve()));}await rm(directory,{recursive:true,force:true});}
});

test("pause a running chat and send the next message on the same saved task", { timeout: 15_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-web-chat-pause-"));
  const started = Promise.withResolvers<void>();
  const requests: URL[] = [];
  let calls = 0;
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken: "fixture-chat-pause-token", allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async (_prompt, signal) => {
      if (++calls === 2) {
        started.resolve();
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return JSON.stringify({ kind: "reply", content: `模拟回答 ${calls}` });
    },
  });
  t.after(async () => {
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const identity = await registerTestIdentity(baseUrl, "fixture-chat-pause-token", "pause-test-owner");
  activatePrincipal(identity.principal);
  const authenticatedFetch: typeof fetch = async (input, init) => {
    requests.push(new URL(String(input)));
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer fixture-chat-pause-token");
    return fetch(input, { ...init, headers });
  };
  const client = createFreeChatTaskClient({ baseUrl, pollMs: 5, fetch: authenticatedFetch });
  const transport = createTaskTransport(AgentTaskSchema, { baseUrl, fetch: authenticatedFetch });
  const runtime = { kind: "model" as const, modelSettings: {
    provider: "ollama" as const, model: "fixture", baseUrl: "http://127.0.0.1:1/v1",
  } };
  const workspaceKey = "companion:isolated-pause";
  const initial = { id: "first", role: "user" as const, content: "先讨论测试方案。" };
  const first = await client.send({ workspaceKey, messages: [initial], runtime });
  assert.ok(first.meta?.taskId && first.meta.providerLabel && first.meta.observedAt);
  const taskId = first.meta.taskId;
  const history = [initial, { ...first, meta: {
    ...first.meta, providerLabel: first.meta.providerLabel, observedAt: first.meta.observedAt,
  } }];
  const stalled = { id: "stalled", role: "user" as const, content: "请展开第一项。" };
  const waiting = client.send({ workspaceKey, messages: [...history, stalled], runtime }).then(
    () => assert.fail("the paused message must not publish a reply"),
    (error: unknown) => error,
  );
  await Promise.race([started.promise, waiting.then(error => { throw error; })]);

  const later = { id: "later", role: "user" as const, content: "改为只给两条测试建议。" };
  await assert.rejects(client.send({ workspaceKey, messages: [...history, later], runtime }),
    (error: unknown) => error instanceof FreeChatTaskError && error.code === "chat_turn_running");
  const running = await client.get(taskId);
  const paused = await transport.read(taskId, undefined, { expectedRevision: running.revision }, "/pause");
  assert.equal(paused.status, "paused");
  const pauseResult = await waiting;
  assert.ok(pauseResult instanceof FreeChatTaskError);
  assert.equal(pauseResult.code, "chat_turn_paused");

  const reply = await client.send({ workspaceKey, messages: [...history, later], runtime });
  assert.equal(reply.meta?.taskId, taskId);
  const continued = await client.get(taskId);
  assert.deepEqual(continued.conversation.messages.filter(row => row.role === "user").map(row => row.id), ["first", "stalled", "later"]);
  assert.equal(continued.usage.modelCalls, 3);
  assert.equal(calls, 3);
  assert.ok(requests.some(url => url.searchParams.get("workspaceKey") === workspaceKey && url.searchParams.get("kind") === "free_chat"));
});

test("live AG-UI observers share a turn, avoid repeated detail polling and fall back after a dropped stream", { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-web-agui-"));
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken: "synthetic-observer-token", allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async () => {
      calls++;
      await release.promise;
      return JSON.stringify({ kind: "reply", content: "合成回复。" });
    },
  });
  t.after(async () => {
    release.resolve();
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const identity = await registerTestIdentity(baseUrl, "synthetic-observer-token", "isolated-observer");
  activatePrincipal(identity.principal);
  const observe = (disconnect: boolean) => {
    const started = Promise.withResolvers<void>();
    let details = 0;
    const client = createFreeChatTaskClient({ baseUrl, fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
      headers.set("Authorization", "Bearer synthetic-observer-token");
      const route = new URL(String(url)).pathname;
      if (/\/ct_[0-9a-f]+$/.test(route) && (init?.method ?? "GET") === "GET") details++;
      const response = await fetch(url, { ...init, headers });
      if (!disconnect || !route.endsWith("/ag-ui")) return response;
      const reader = response.body!.getReader();
      return new Response(new ReadableStream({
        async start(controller) {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            controller.enqueue(value);
            if (new TextDecoder().decode(value).includes("STATE_SNAPSHOT")) break;
          }
          controller.close();
          await reader.cancel();
        },
      }), { headers: response.headers });
    } });
    const done = client.send({
      workspaceKey: "advisor:isolated-observers", messages: [{ id: "observer-1", role: "user", content: "帮我分析合成岗位。" }],
      runtime: { kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } },
      onAgUiState: state => { if (state.status === "running") started.resolve(); },
    });
    return { started: started.promise, done, count: () => details };
  };
  const live = observe(false);
  await live.started;
  const dropped = observe(true);
  await dropped.started;
  const before = [live.count(), dropped.count()];
  await new Promise(resolve => setTimeout(resolve, 1450));
  const reads = [live.count() - before[0]!, dropped.count() - before[1]!];
  release.resolve();
  const [first, second] = await Promise.all([live.done, dropped.done]);
  assert.equal(first.meta?.taskId, second.meta?.taskId);
  assert.equal(calls, 1);
  assert.ok(reads[0] === 0 && reads[1]! >= 2, JSON.stringify(reads));
});

test("execution SSE reconnects from the last frame without redispatching a running task", { timeout: 12_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-web-execution-reconnect-"));
  const release = Promise.withResolvers<void>();
  const attached = Promise.withResolvers<void>();
  let modelCalls = 0;
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken: "synthetic-stream-token", allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async () => {
      modelCalls++;
      await release.promise;
      return JSON.stringify({ kind: "reply", content: "合成回复。" });
    },
  });
  t.after(async () => {
    release.resolve();
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const identity = await registerTestIdentity(baseUrl, "synthetic-stream-token", "isolated-stream");
  activatePrincipal(identity.principal);
  const cursors: string[] = [];
  const sequences: number[] = [];
  let dispatches = 0;
  let reopening = false;
  const workspaceKey = "advisor:isolated-stream";
  const rootScopeKey = "fixture-stream-scope";
  const runtime = { kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } } as const;
  const client = createFreeChatTaskClient({ baseUrl, fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer synthetic-stream-token");
    const route = new URL(String(url));
    if (route.pathname.endsWith("/start")) dispatches++;
    const response = await fetch(url, { ...init, headers });
    if (!route.pathname.endsWith("/stream") || reopening) return response;
    assert.equal(response.status, 200);
    cursors.push(route.searchParams.get("after") ?? "");
    const taskId = route.pathname.split("/").at(-2);
    const frame = (seq: number) => `event: execution\nid: ${seq}\ndata: ${JSON.stringify({
      taskId, seq, timestamp: new Date().toISOString(), type: "phase", phase: "reading",
    })}\n\n`;
    // Simulate a transport interruption at an SSE frame boundary; the next
    // response maliciously duplicates the old frame, which must be ignored.
    void response.body?.cancel().catch(() => undefined);
    return new Response(cursors.length === 1 ? frame(1) : frame(1) + frame(2), { headers: response.headers });
  } });
  const task = client.send({
    workspaceKey, rootScopeKey, messages: [{ id: "observer-1", role: "user", content: "帮我分析合成岗位。" }],
    runtime,
    onExecutionEvent: event => { sequences.push(event.seq); if (event.seq === 2) attached.resolve(); },
  });
  const waiting = Promise.race([attached.promise, task.then(() => { throw Error("task ended before reconnect"); })]);
  await waiting;
  release.resolve();
  const answer = await task;
  assert.deepEqual(cursors.slice(0, 2), ["0", "1"]);
  assert.deepEqual(sequences, [1, 2]);

  // Reopen with an empty execution reducer after the task already completed.
  // The actual (not injected) Host stream supplies the committed turn recap.
  reopening = true;
  assert.ok(answer.meta?.taskId);
  const saved = await client.get(answer.meta.taskId);
  assert.equal(saved.rootScopeKey, rootScopeKey);
  const replayed: string[] = [];
  const reopened = await client.reattach({
    workspaceKey, rootScopeKey, messageId: "observer-1", runtime,
    onExecutionEvent: event => replayed.push(event.type),
  });
  assert.equal(reopened?.status, saved.status);
  assert.equal(replayed.at(-1), "completed");
  assert.equal(dispatches, 1);
  assert.equal(modelCalls, 1);
});

for (const local of [false, true]) {
  test(`real HTTP task previews ${local ? "Ollama NDJSON" : "compatible SSE"} before the provider returns a final answer`, { timeout: 20_000 }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-live-model-reply-"));
    const release = Promise.withResolvers<void>();
    const preview = Promise.withResolvers<string>();
    let dispatches = 0, streamingDispatches = 0;
    const first = '{"kind":"reply","content":"收到';
    const last = '，继续。"}';
    const intent = JSON.stringify({ operation: "对话交互", action: "text", skills: [], count: 0,
      languages: [], criteria: [], topics: [], layout: "without_headings", question: "" });
    const provider = http.createServer(async (req, res) => {
      if (req.method === "GET") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(req.url === "/api/ps" ? { models: [{ name: "fixture", context_length: 4096 }] } : { data: [{ id: "fixture" }] }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      dispatches++;
      const native = req.url === "/api/chat";
      if (input.stream !== true) {
        res.setHeader("Content-Type", "application/json");
        const planning = input.messages?.[0]?.content?.includes("只判断用户本轮需要做什么");
        const content = planning ? intent : '{"kind":"reply","content":"材料仅在校验后呈现。"}';
        res.end(JSON.stringify(native ? { done: true, done_reason: "stop", message: { content } }
          : { id: "fixture", model: "fixture", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] }));
        return;
      }
      streamingDispatches++;
      res.setHeader("Content-Type", native ? "application/x-ndjson" : "text/event-stream");
      const send = (value: unknown) => res.write(`${native ? "" : "data: "}${JSON.stringify(value)}${native ? "\n" : "\n\n"}`);
      send(native ? { done: false, message: { content: first, thinking: "PRIVATE_THOUGHT" } }
        : { choices: [{ index: 0, delta: { content: first, reasoning_content: "PRIVATE_THOUGHT" } }] });
      await release.promise;
      if (res.destroyed) return;
      send(native ? { done: true, done_reason: "stop", message: { content: last }, prompt_eval_count: 6, eval_count: 8 }
        : { choices: [{ index: 0, delta: { content: last }, finish_reason: "stop" }], usage: { prompt_tokens: 6, completion_tokens: 8 } });
      res.end(native ? undefined : "data: [DONE]\n\n");
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const providerAddress = provider.address();
    assert.ok(providerAddress && typeof providerAddress !== "string");
    const token = "synthetic-live-model-token";
    const host = createAgentServer({
      host: "127.0.0.1", port: 0, authToken: token, allowedOrigins: [], runtimeDefinitions: [],
      identityDirectory: path.join(dir, "identity"), runsDirectory: path.join(dir, "runs"),
      understandingDirectory: path.join(dir, "understanding"), checkpointer: new MemorySaver() as never,
    });
    t.after(async () => {
      release.resolve();
      activatePrincipal(undefined);
      host.closeAllConnections(); provider.closeAllConnections();
      await Promise.all([host, provider].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
      await rm(dir, { recursive: true, force: true });
    });
    await once(host, "listening");
    const address = host.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const identity = await registerTestIdentity(baseUrl, token, "stream-owner");
    activatePrincipal(identity.principal);
    const client = createFreeChatTaskClient({ baseUrl, pollMs: 8, fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
      headers.set("Authorization", `Bearer ${token}`);
      return fetch(input, { ...init, headers });
    } });
    let visible = "";
    const user = { id: "live-chat", role: "user" as const, content: "你好。" };
    const workspaceKey = "advisor:stream-proof";
    const result = client.send({
      workspaceKey, messages: [user],
      runtime: { kind: "model", modelSettings: {
        provider: local ? "ollama" : "custom", model: "fixture", baseUrl: `http://127.0.0.1:${providerAddress.port}/v1`,
      } },
      onExecutionEvent: event => {
        if (event.type === "text_delta") {
          assert.equal(event.provisionalProse, true);
          visible += event.text;
          preview.resolve(visible);
        }
      },
    });
    assert.equal(await Promise.race([preview.promise, result.then(() => assert.fail("must render before final reply"))]), "收到");
    release.resolve();
    const reply = await result;
    assert.equal(reply.content, "收到，继续。");
    assert.equal(visible, reply.content);
    assert.doesNotMatch(visible, /PRIVATE_THOUGHT|\{"kind"/);
    assert.equal(dispatches, local ? 1 : 2, local
      ? "source-free local greeting takes the one-call direct path; observation does not redispatch"
      : "one intent call and one reply; observation does not redispatch");
    if (!local) {
      const privateReply = await client.send({
        workspaceKey: "advisor:stream-proof-private", messages: [{ id: "private-context", role: "user", content: "收到。" }],
        runtime: { kind: "model", modelSettings: { provider: "custom", model: "fixture", baseUrl: `http://127.0.0.1:${providerAddress.port}/v1` } },
        context: { resumeSummary: { headline: "合成私有资料" } },
        onExecutionEvent: event => { if (event.type === "text_delta") assert.fail("The updated turn contains private résumé context"); },
      });
      assert.equal(privateReply.content, "材料仅在校验后呈现。");
      assert.notEqual(privateReply.meta?.taskId, reply.meta?.taskId);
      assert.equal(streamingDispatches, 1);
    }
  });
}

test("accepted Host chat survives lost observation, reattaches by exact saved ID and never resends", {timeout:15_000}, async t => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-chat-observation-boundary-"));
  const begun=Promise.withResolvers<void>(), finish=Promise.withResolvers<void>();
  let calls=0,posts=0, taskId="", lostReads=0;
  let offline=false;
  const server=createAgentServer({host:"127.0.0.1",port:0,authToken:"observation-fixture",allowedOrigins:[],runtimeDefinitions:[],
    identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),
    checkpointer:new MemorySaver() as never,careerTaskReasoner:async()=>async(_prompt,signal)=>{
      calls++;begun.resolve();await finish.promise;signal.throwIfAborted();return JSON.stringify({kind:"reply",content:"真实隔离Host最终回执"});
    }});
  t.after(async()=>{finish.resolve();activatePrincipal(undefined);await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(directory,{recursive:true,force:true});});
  await once(server,"listening"); const address=server.address();assert.ok(address&&typeof address!=="string");
  const baseUrl="http://127.0.0.1:"+address.port,identity=await registerTestIdentity(baseUrl,"observation-fixture","observation-owner");activatePrincipal(identity.principal);
  const client=createFreeChatTaskClient({baseUrl,pollMs:5,fetch:async(input,init)=>{
    const url=new URL(String(input));
    if(init?.method==="POST")posts++;
    if(offline&&init?.method==="GET"&&url.pathname.endsWith("/"+taskId)){lostReads++;throw new TypeError("synthetic observation disconnect");}
    const headers=new Headers(init?.headers);for(const [key,value] of Object.entries(identity.headers))headers.set(key,value);
    headers.set("Authorization","Bearer observation-fixture");return fetch(input,{...init,headers});
  }});
  const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"fixture",baseUrl:"http://127.0.0.1:1/v1"}};
  const workspaceKey="companion:observation-boundary",rootScopeKey="fixture-observation-root";
  const user={id:"stable-request-id",role:"user" as const,content:"隔离测试任务"};
  const pending=client.send({workspaceKey,rootScopeKey,messages:[user],runtime,onTask:task=>{taskId=task.id;if(task.status==="running")offline=true;}});
  const observedFailure=pending.then(()=>assert.fail("lost observer must not claim completion"),error=>error);
  await begun.promise;
  const failure=await observedFailure;
  assert.ok(failure instanceof FreeChatTaskError);
  assert.equal(failure.code,"task_observation_lost");
  assert.equal(failure.taskId,taskId);
  assert.equal(lostReads,3);
  assert.equal(calls,1);assert.equal(posts,2,"one create + one start");
  offline=false;
  assert.equal((await client.get(taskId)).status,"running");
  const wrong=await client.reattach({workspaceKey,rootScopeKey,messageId:"different-message",taskId,runtime});
  assert.equal(wrong,undefined,"receipt ID must also match exact saved user message");
  const reconnect=client.reattach({workspaceKey,rootScopeKey,messageId:user.id,taskId,runtime});
  finish.resolve();
  const result=await reconnect;
  assert.equal(result?.id,taskId);
  assert.equal(result?.reply?.content,"真实隔离Host最终回执");
  assert.equal(calls,1);assert.equal(posts,2,"reconnect must be GET only");
});

test("a lost start response is reconciled by GET without replaying the accepted POST", {timeout:15_000}, async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-chat-lost-start-"));
  let calls=0,created=0,starts=0,gets=0;
  const server=createAgentServer({host:"127.0.0.1",port:0,authToken:"lost-start-fixture",allowedOrigins:[],runtimeDefinitions:[],
    identityDirectory:path.join(directory,"identity"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),
    checkpointer:new MemorySaver() as never,careerTaskReasoner:async()=>async()=>{calls++;return JSON.stringify({kind:"reply",content:"原启动回执成功"});}});
  t.after(async()=>{activatePrincipal(undefined);await new Promise<void>(done=>server.close(()=>done()));await rm(directory,{recursive:true,force:true});});
  await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");
  const baseUrl="http://127.0.0.1:"+address.port,identity=await registerTestIdentity(baseUrl,"lost-start-fixture","lost-start-owner");activatePrincipal(identity.principal);
  const client=createFreeChatTaskClient({baseUrl,pollMs:5,fetch:async(input,init)=>{
    const url=new URL(String(input));const headers=new Headers(init?.headers);
    for(const [key,value] of Object.entries(identity.headers))headers.set(key,value);
    headers.set("Authorization","Bearer lost-start-fixture");
    if(init?.method==="POST"&&url.pathname==="/api/v1/agent/tasks")created++;
    if(init?.method==="GET"&&starts)gets++;
    const response=await fetch(input,{...init,headers});
    if(init?.method==="POST"&&url.pathname.endsWith("/start")){
      starts++;await response.arrayBuffer();throw new TypeError("accepted response lost");
    }
    return response;
  }});
  const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"fixture",baseUrl:"http://127.0.0.1:1/v1"}};
  const reply=await client.send({workspaceKey:"companion:lost-start",rootScopeKey:"fixture-lost-start-root",runtime,messages:[{id:"saved-u1",role:"user",content:"隔离原启动"}]});
  assert.equal(reply.content,"原启动回执成功");
  assert.equal(created,1);assert.equal(starts,1);assert.ok(gets>=1);assert.equal(calls,1);
});
