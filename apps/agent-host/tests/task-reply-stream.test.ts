import assert from "node:assert/strict";
import test from "node:test";
import {CareerTaskError} from "../src/tasks/evidence.js";

import { readOpenAiTaskStream, replyDraftObserver } from "../src/tasks/task-reply-stream.js";

test("prose preview requires a top-level reply, never displays tool/intent JSON or inline thought", () => {
  const shown: string[] = [];
  const feed = replyDraftObserver(delta => shown.push(delta));
  feed('{"kind":"reply","content":"早');
  assert.equal(shown.join(""), "早");
  feed('上\\u597'); feed('d\\n好<thi'); feed('nk>private</think>","actions":[]}');
  assert.equal(shown.join(""), "早上好\n好");
  for (const wire of ['{"kind":"plan_delivery","content":"secret"}','{"tool":{"content":"secret"}}','plain protocol error']) {
    const reject = replyDraftObserver(() => assert.fail("not a prose reply"));
    reject(wire);
  }
});

test("reads compatible SSE before finish, strips reasoning fields, and accepts a JSON-only response once", async () => {
  const encoder = new TextEncoder();
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: controller => { writer = controller; } });
  const response = new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  const early = Promise.withResolvers<string>();
  const read = readOpenAiTaskStream(response, new AbortController().signal, early.resolve);
  const write = (value: unknown) => writer.enqueue(encoder.encode("data: " + JSON.stringify(value) + "\r\n\r\n"));
  write({ choices: [{ index: 0, delta: { content: "你", reasoning_content: "do not show" } }] });
  assert.equal(await early.promise, "你");
  write({ choices: [{ index: 0, delta: { content: "好" }, finish_reason: "stop" }] });
  write({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } });
  writer.enqueue(encoder.encode("data: [DONE]\n\n"));
  writer.close();
  assert.deepEqual(await read, { text: "你好", finishReason: "stop", inputTokens: 4, outputTokens: 2 });
  const json = Response.json({ choices: [{ message: { content: "same single response" }, finish_reason: "stop" }] });
  assert.deepEqual(await readOpenAiTaskStream(json, new AbortController().signal, () => assert.fail("not streamed")),
    { text: "same single response", finishReason: "stop" });
});

test("SSE missing a terminal completion cannot become a successful reply", async () => {
  const response = new Response('data: {"choices":[{"index":0,"delta":{"content":"unfinished"}}]}\n\n',
    { headers: { "Content-Type": "text/event-stream" } });
  assert.deepEqual(await readOpenAiTaskStream(response, new AbortController().signal, () => {}),
    { text: "unfinished", finishReason: "incomplete" });
});

test("abort cancels a provider stream waiting for another chunk", async () => {
  const cancelled = Promise.withResolvers<void>();
  const controller = new AbortController();
  const response = new Response(new ReadableStream({ cancel: () => { cancelled.resolve(); } }),
    { headers: { "Content-Type": "text/event-stream" } });
  const read = readOpenAiTaskStream(response, controller.signal, () => assert.fail("no preview expected"));
  controller.abort();
  await assert.rejects(read, { name: "AbortError" });
  await cancelled.promise;
});

test("non-SSE fallback reports typed malformed, empty and byte-budget responses without echoing body",async()=>{
 const privateBody="PRIVATE_JSON_FIXTURE";
 for(const fixture of [
   {response:new Response("<html>"+privateBody+"</html>",{headers:{"Content-Type":"text/html"}}),code:"invalid_model_stream"},
   {response:new Response(null,{status:204}),code:"empty_model_stream"},
   {response:new Response("{}",{headers:{"Content-Type":"application/json","Content-Length":"1000001"}}),code:"model_stream_output_budget"},
   {response:new Response(privateBody,{status:503}),code:"model_provider_503"},
 ]){
   await assert.rejects(readOpenAiTaskStream(fixture.response,new AbortController().signal,()=>assert.fail("no prose")),
     (e:unknown)=>e instanceof CareerTaskError&&e.code===fixture.code&&!String(e).includes(privateBody));
 }
});
