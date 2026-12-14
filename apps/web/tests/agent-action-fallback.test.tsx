import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentActionCardSchema } from "@better-me/agent-contracts";
import type { AgentActionCard } from "../src/services/agent-client";

registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
} });
Object.assign(globalThis, { React });
const { AgentReplyActionsCard } = await import("../src/components/agent-workspace/AgentReplyActionsCard");
function render(card: AgentActionCard) {
  return renderToStaticMarkup(<AgentReplyActionsCard actions={[card]} t={zh => zh} isDark={false}
    copiedId={null} onCopy={() => {}} resumeProposalStates={{}} onDecideResumeProposal={() => {}} />);
}

test("job_match keeps all visible details and offers no implicit job or resume action", () => {
  const card = AgentActionCardSchema.parse({ type: "job_match", title: "合成岗位", company: "合成公司",
    salary: "25K", location: "杭州", highlight: "匹配亮点" });
  assert.equal(card.type, "job_match");
  const html = render(card);
  for (const value of ["合成岗位", "合成公司", "25K", "杭州", "匹配亮点"]) assert.ok(html.includes(value));
  assert.doesNotMatch(html, /<button|href=/);
});

test("a future action and incomplete job card have a readable fallback", () => {
  for (const type of ["future", "job_match", "next_steps"]) {
    assert.match(render({ type } as AgentActionCard), /role="status".+卡片/);
  }
});
