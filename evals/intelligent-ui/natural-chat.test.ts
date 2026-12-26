import test from "node:test";
import assert from "node:assert/strict";
import {assessNaturalChat,naturalChatCases,type SurfaceEvidence} from "./natural-chat.js";
const positive:SurfaceEvidence={lane:"fresh_provider",terminal:"complete",dispatchedAttempts:1,tools:0,actualForm:"interactive",contract:"pass",scope:"pass",content:"pass",formFit:"pass",visual:"pass",interaction:"pass",accessibility:"pass",preterminalAction:"not_observed"};
const exercise=naturalChatCases.find(c=>c.id==="reading-handoff")!;
const greeting=naturalChatCases.find(c=>c.id==="greeting")!;
test("short natural case set has distinct requests and no runtime author instructions",()=>{
  assert.equal(new Set(naturalChatCases.map(c=>c.id)).size,naturalChatCases.length);
  assert.ok(naturalChatCases.every(c=>c.request.length<100&&!/JSON|schema|沙箱|不读取简历|不联网/.test(c.request)));
  assert.ok(naturalChatCases.some(c=>c.surface==="optional"));
});
test("functional success with poor visual fails product and unobserved accessibility cannot pass",()=>{
  assert.equal(assessNaturalChat(exercise,{...positive,visual:"fail"}).product,"fail");
  assert.equal(assessNaturalChat(exercise,{...positive,accessibility:"not_observed"}).product,"not_observed");
  const r=assessNaturalChat(exercise,positive);
  assert.equal(r.product,"pass");
  assert.equal(r.progressive,"not_observed");
});
test("ordinary greetings must not manufacture UI and need no visual evidence",()=>{
  assert.equal(assessNaturalChat(greeting,positive).product,"fail");
  const e={...positive,actualForm:"text" as const,visual:"not_observed" as const,accessibility:"not_observed" as const,interaction:"not_observed" as const};
  assert.equal(assessNaturalChat(greeting,e).product,"pass");
});
test("partial delivery, unverified interactions, and synthetic lane remain distinct",()=>{
  assert.equal(assessNaturalChat(exercise,{...positive,terminal:"partial"}).product,"fail");
  assert.equal(assessNaturalChat(exercise,{...positive,interaction:"not_observed"}).product,"not_observed");
  assert.equal(assessNaturalChat(exercise,{...positive,lane:"synthetic"}).freshProviderPass,false);
});
