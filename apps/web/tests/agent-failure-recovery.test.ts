import assert from "node:assert/strict";
import test from "node:test";
import { runFailureGuidance, sidebarFailureGuidance, taskFailureReceipt } from "../src/lib/betterme-agent/failure-recovery";
import { AgentTaskClientError } from "../src/services/agent-task-transport";

test("old unclassified writing failure is not misdiagnosed or claimed retryable", () => {
  const legacy = sidebarFailureGuidance({ origin: "writing", status: "failed", detail: "任务处于 failed，没有完整伴写回执；原始输出保留，未自动重试。" });
  assert.match(legacy?.reason ?? "", /没有保存可确认/);
  assert.match(legacy?.next ?? "", /先核对简历原文.*不会自动重发/);
  assert.equal(sidebarFailureGuidance({ origin: "writing", status: "completed" }), undefined);
});

test("a classified, exact Host receipt is safe to persist and can guide recovery", () => {
  const failure = taskFailureReceipt(new AgentTaskClientError("not persisted here", "model_provider_429", "ct_synthetic"));
  assert.deepEqual(failure, { code: "model_provider_429", hostTaskId: "ct_synthetic" });
  assert.equal(taskFailureReceipt(new Error("unknown")), undefined);
  assert.deepEqual(taskFailureReceipt(new AgentTaskClientError("bad ID", "model_provider_429", "../other")), { code: "model_provider_429" });
  assert.match(sidebarFailureGuidance({ origin: "writing", status: "failed", failure })?.reason ?? "", /429/);
});

test("interruption, exceeded budget and unknown history report different next actions", () => {
  assert.match(runFailureGuidance("interrupted") ?? "", /核对最后一个执行节点.*不会自动重发/);
  assert.match(runFailureGuidance("budget_exhausted") ?? "", /额度与已发生用量/);
  assert.match(runFailureGuidance("failed", "toString") ?? "", /没有保存明确的失败原因/);
  assert.equal(runFailureGuidance("running"), undefined);
  assert.match(sidebarFailureGuidance({ origin: "companion", status: "interrupted" })?.reason ?? "", /不代表服务端一定失败/);
});
