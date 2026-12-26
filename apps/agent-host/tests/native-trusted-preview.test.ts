import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { ModelProfileVault } from "../src/model-profiles/vault.js";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import { NativeAccountTools } from "../src/native-tools/service.js";
import { NativeReplyObservation } from "../src/native-tools/reply-observation.js";
import { createCodexRelayPlan, inspectCodexFrame } from "../src/native-tools/codex-public-relay.js";
import { ResponsesTextPreview, watchRelayText } from "../src/native-tools/relay-preview.js";
import { FixtureNativeProcess } from "./fixtures/native-process.js";
import type { NativeDispatchReceipt } from "../src/tasks/provider-observation.js";

const model = "deepseek-v4-pro";
const secret = "synthetic-owner-key-0123456789";
const first = "The first line is ready.\n", last = "This line was withheld.";
const row = (v: unknown) => JSON.stringify(v) + "\n";

test("preview holds split credential prefixes, including Unicode escapes, and never races an outstanding lease check", async () => {
  for (const value of [secret, [...secret].map(c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("")]) {
    const outputs: string[] = [];
    const gate = Promise.withResolvers<void>(), controller = new AbortController();
    const observation = new NativeReplyObservation({
      check: () => gate.promise, secrets: [secret], emit: text => outputs.push(text),
      abort: e => controller.abort(e), signal: controller.signal,
    });
    observation.append(first + value.slice(0, 15), true);
    assert.deepEqual(outputs, []);
    observation.append(value.slice(15, -1), true);
    gate.resolve();
    await observation.flush();
    assert.deepEqual(outputs, [first]);
    assert.throws(() => observation.append(value.slice(-1) + "\n", true), /sensitive_output/);
    assert.ok(controller.signal.aborted);
    assert.deepEqual(outputs, [first]);
  }
});

test("Responses preview binds a single exact-model root assistant text part and ignores unsupported variants", () => {
  const item = { type: "message", id: "msg1", status: "in_progress", role: "assistant", content: [] };
  const response = { model, status: "in_progress", id: "resp1", output: [] };
  const created = { type: "response.created", response };
  const start = { type: "response.output_item.added", output_index: 1, item };
  const scope = { output_index: 1, item_id: item.id, content_index: 0 };
  const part = { type: "response.content_part.added", ...scope, part: { type: "output_text", text: "" } };
  const delta = { type: "response.output_text.delta", ...scope, delta: first };
  function inspect(frames: unknown[]) {
    const plan = createCodexRelayPlan(model, undefined, secret), sent: string[] = [];
    const unwatch = watchRelayText(plan, text => sent.push(text));
    const preview = new ResponsesTextPreview(plan);
    for (const frame of frames) inspectCodexFrame("data: " + JSON.stringify(frame), model, preview);
    unwatch();
    assert.equal(plan.reportedModel, undefined, "early text is not evidence of completion");
    assert.doesNotMatch(JSON.stringify(plan), /first line|synthetic-owner-key/);
    return sent;
  }
  const reasoning = { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", summary: [] } };
  assert.deepEqual(inspect([created, reasoning, start, part, delta, { ...delta, delta: last }]), [first,last]);
  assert.throws(() => inspect([{ ...created, response: { ...response, model: "other" } }, start, part, delta]), /model_mismatch/);
  assert.throws(() => inspect([created, { ...start, item: { type: "function_call" } }, part, delta]), /invalid_stream/);
  for (const events of [
    [start,part,delta],
    [created,part,delta],
    [created,start,delta],
    [{ ...created, response: { ...response, model: undefined } },start,part,delta],
    [{ ...created, response_id: "another" },start,part,delta],
    [created,{ ...start, item: { ...item, phase: "commentary" } },part,delta],
    [created,{ ...start, item: { ...item, tool_calls: ["ignored"] } },part,delta],
    [created,start,{ ...part, part: { type: "refusal" } },delta],
    [created,start,{ ...part, part: { type: "output_text", text: "", thought: true } },delta],
    [created,start,part,{ ...delta, response_id: "wrong" }],
    [created,start,part,{ ...delta, model: "other" }],
    [created,start,part,{ ...delta, reasoning: true }],
    [created,start,part,{ ...delta, tool_call: {id: "x"} }],
    [created,start,part,{ ...delta, output_index: 2 }],
    [created,start,part,{ ...delta, content_index: 1 }],
    [created,start,part,{ ...delta, item_id: "wrong" }],
    [created,start,part,{ ...delta, type: "response.output_text.done" },delta],
    [{ ...created, sequence_number: 7 },{ ...start, sequence_number: 7 },part,delta],
  ]) assert.deepEqual(inspect(events), []);
});

function claudeFrames(reported: string, text: string) {
  const session_id = "test-session", id = "message-1";
  let n = 0;
  const frame = (event: unknown) => row({ type: "stream_event", session_id, uuid: "e"+(++n),
    api_message_id: id, parent_tool_use_id: null, event });
  const prefix = row({ type: "system", subtype: "init", session_id, tools: [], mcp_servers: [], plugins: [] })
    + frame({ type: "message_start", message: { id, type: "message", role: "assistant", content: [], model: reported, stop_reason: null, usage: {} } })
    + frame({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "private" } })
    + frame({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "private detail\n" } })
    + frame({ type: "content_block_stop", index: 0 })
    + frame({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
  const part = (value: string) => frame({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: value } });
  const before = prefix + part(text.slice(0,8)) + part(text.slice(8));
  const after = part(last)
    + frame({ type: "content_block_stop", index: 1 })
    + frame({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: {} })
    + frame({ type: "message_stop" })
    + row({ type: "result", subtype: "success", is_error: false, result: text + last });
  return { before, after };
}

test("Claude pinned Messages streams safe lines before terminal, rejects wrong model, split key and rotated authorization", {timeout: 20_000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bm-pinned-preview-"));
  const registry = new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d => ({...d,command:process.execPath,fallbackCommands:[]}))});
  await registry.discoverExecutables();
  const vault = new ModelProfileVault({ownerId:"synthetic",directory:root,encryption:createTestCredentialEncryption()});
  const config = {provider:"openai-compatible" as const,baseUrl:"https://api.deepseek.com",model,apiKey:secret,temperature:0.3};
  const saved = await vault.save(config);
  const lease = { session:"synthetic", valid: async()=>true };
  const runner = new FixtureNativeProcess();
  const service = new NativeAccountTools({directory:path.join(root,"native"),registry,runner,modelProfileVault:vault});
  t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});
  await service.authorizeApi("claude-code",{mode:"saved-model-profile",modelProfileId:saved.id,expectedRevision:saved.revision,consent:true},lease);
  const run = await service.reasoner("claude-code",lease);
  const original = runner.run.bind(runner);
  let calls = 0;
  for (const mode of ["ok","wrong-model","split-secret","changed-output","rotation"] as const) {
    const seen = Promise.withResolvers<void>();
    let delivered = "", released = false, receipt: NativeDispatchReceipt | undefined;
    runner.run = async input => {
      if (!input.args.includes("--print") || input.args.includes("--help")) return original(input);
      calls++;
      const {before,after} = claudeFrames(mode==="wrong-model"?"other":model,mode==="split-secret"?secret+"\n":first);
      if (mode==="rotation") await vault.save({...config,apiKey:"fresh-synthetic-owner-key"});
      input.onOutput?.(before);
      if (mode==="ok" || mode==="changed-output") {
        await seen.promise;
        assert.equal(delivered,first);
      }
      released = true;
      input.onOutput?.(mode==="changed-output"?after.replace("The first line", "A different line"):after);
      return before+after;
    };
    const execution = run("Synthetic prompt",new AbortController().signal,undefined,r=>{receipt=r;},undefined,text=>{
      delivered += text;
      if (!released && delivered===first) seen.resolve();
    });
    if (mode==="ok") {
      assert.equal(await execution,first+last);
      assert.equal(delivered,first+last);
      assert.equal(receipt?.timeline?.deliveryPolicy,"accepted_fragments");
      assert.ok(receipt?.timeline && receipt.timeline.firstHostReplyReleaseMs!==null && receipt.timeline.terminalFrameMs!==null);
      assert.ok(receipt.timeline.firstHostReplyReleaseMs<=receipt.timeline.terminalFrameMs);
    } else {
      await assert.rejects(execution,mode==="rotation"?/authorization_changed/:mode==="split-secret"?/sensitive_output/:/protocol_violation/);
      assert.equal(delivered,mode==="changed-output"?first:"");
      assert.equal(receipt,undefined);
    }
  }
  assert.equal(calls,5,"no implicit retry");
});
