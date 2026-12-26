import assert from "node:assert/strict";
import test from "node:test";
import { AgentTaskClientError, describeTaskIssue } from "../src/services/agent-task-transport";
import { buildCompanionTaskGuidance } from "../src/lib/agent-guidance";

const code = "antigravity_acp_timeout";
const taskId = "ct_synthetic_timeout";
const zh = (z: string, _e: string) => z;
const en = (_z: string, e: string) => e;

test("ACP timeout retains exact error code and offers reconciliation, not replay, in both languages", () => {
  for (const [translate, unknown, cancel] of [[zh, /远端.*未确认/u, /尽力取消/u], [en, /remote.*unconfirmed/i, /best-effort cancellation/i]] as const) {
    const issue = describeTaskIssue(code, translate)!;
    const err = new AgentTaskClientError(issue, code, taskId);
    const guide = buildCompanionTaskGuidance(new Error("wrapped", { cause: err }), translate)!;
    assert.equal(guide.code, code);
    assert.deepEqual(guide.actions, ["sync_task", "open_sidebar_models", "open_settings"]);
    assert.equal(guide.primaryAction, "sync_task");
    for (const text of [guide.detail, issue]) {
      assert.match(text, unknown);
      assert.match(text, cancel);
      assert.doesNotMatch(text, /可直接点「再试一次」|click try again|retry or switch/i);
    }
    const noTask = buildCompanionTaskGuidance(new AgentTaskClientError(issue, code), translate)!;
    assert.equal(noTask.primaryAction, "open_settings");
    assert.deepEqual(noTask.actions, ["open_settings", "open_sidebar_models"]);
    const inferred = buildCompanionTaskGuidance(new Error(issue), translate)!;
    assert.equal(inferred.code, code);
    assert.ok(!inferred.actions.includes("retry_send"));
  }
});

test("old localized ACP timeout records remain distinguishable from unrelated provider timeout", () => {
  for (const message of ["Antigravity ACP 响应超时（timeout）", "Antigravity ACP request timed out."]) {
    assert.equal(buildCompanionTaskGuidance(new Error(message), zh)?.code, code);
  }
  assert.equal(buildCompanionTaskGuidance(new Error("Model provider request timed out"), en)?.code, "model_provider_timeout");
  assert.ok(buildCompanionTaskGuidance(new AgentTaskClientError("ACP error", "antigravity_acp_error", taskId), en)?.actions.includes("retry_send"));
});

test("native local timeout and proxy stop never recommend blind replay or blame provider",()=>{
 for(const code of ["native_cli_no_progress_timeout","native_cli_hard_timeout","native_cli_timeout_unconfirmed","native_cli_proxy_blocked"]){
  for(const [t,re] of [[zh,/远端结果未确认/],[en,/remote outcome unconfirmed/]] as const){
   const detail=describeTaskIssue(code,t)!;assert.match(detail,re);
   const guide=buildCompanionTaskGuidance(new AgentTaskClientError(detail,code,taskId),t)!;assert.equal(guide.primaryAction,"sync_task");assert.ok(!guide.actions.includes("retry_send"));
   const inferred=buildCompanionTaskGuidance(new Error(detail),t)!;assert.equal(inferred.code,code);
  }
 }
});

test("generic Codex CLI HTTP 400 reports unknown incompatible field and no hidden fallback",()=>{
 for(const [t,re] of [[zh,/具体不兼容字段未确认/],[en,/incompatible field is unconfirmed/]] as const){
  const code="native_cli_codex_request_400";const detail=describeTaskIssue(code,t)!;assert.match(detail,re);
  const guide=buildCompanionTaskGuidance(new AgentTaskClientError(detail,code,taskId),t)!;assert.ok(!guide.actions.includes("retry_send"));assert.equal(guide.primaryAction,"open_sidebar_models");assert.equal(buildCompanionTaskGuidance(new Error(detail),t)?.code,code);
 }
});

test("provider request categories remain finite and do not invent a rejected field or retry",()=>{
 for(const category of ["unsupported_parameter","unknown_parameter","unsupported_value","missing_required_parameter","invalid_value","invalid_request_error"]){
  const code="model_provider_400_"+category;
  for(const t of [zh,en]){
   const detail=describeTaskIssue(code,t)!;
   assert.ok(detail.includes(category));
   assert.match(detail,/具体不兼容字段未确认|incompatible field is unconfirmed/);
   const guide=buildCompanionTaskGuidance(new AgentTaskClientError(detail,code,taskId),t)!;
   assert.equal(guide.primaryAction,"open_sidebar_models");
   assert.ok(!guide.actions.includes("retry_send"));
   assert.equal(buildCompanionTaskGuidance(new Error(detail),t)?.code,code);
  }
 }
});

test("Native public API relays cannot mark unverified completion or invite blind replay",()=>{
 for(const code of ["native_cli_codex_relay_unverified","native_cli_claude_relay_unverified"])for(const t of [zh,en]){
  const detail=describeTaskIssue(code,t)!;
  assert.match(detail,/未自动重发|not automatically resent/);
  const guide=buildCompanionTaskGuidance(new AgentTaskClientError(detail,code,taskId),t)!;
  assert.equal(guide.primaryAction,"sync_task");
  assert.ok(!guide.actions.includes("retry_send"));
  assert.equal(buildCompanionTaskGuidance(new Error(detail),t)?.code,code);
 }
});


test("Claude stream validation failure is distinct from provider unavailability and never invites blind retry",()=>{
 const code="native_cli_claude_protocol_violation_stream_event";
 for(const t of [zh,en]){
  const detail=describeTaskIssue(code,t)!;assert.match(detail,/stream_event/);assert.match(detail,/没有自动重发|not automatically resent/);
  const guide=buildCompanionTaskGuidance(new AgentTaskClientError(detail,code,taskId),t)!;assert.equal(guide.primaryAction,"sync_task");assert.ok(!guide.actions.includes("retry_send"));
 }
});
