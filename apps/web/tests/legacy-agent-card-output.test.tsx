import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMessage } from "../src/services/agent-client";
import { LegacyAgentCardOutput } from "../src/components/agent-workspace/LegacyAgentCardOutput";
import { legacyAgentCardKind } from "../src/lib/legacy-agent-card";

const source = JSON.stringify({ type: "visual_artifact", title: "合成雷达图", chart: {
  kind: "radar", metric: "resume_evidence_count", axes: [{ label: "合成技能", evidenceIds: ["not-issued"] }],
} });
const historicReply: ChatMessage = {
  id: "historical-reply", role: "assistant", content: source,
  meta: { source: "agent-host", provider: "ollama", providerLabel: "Ollama", model: "fixture", status: "ready", observedAt: "2026-12-08T09:00:00Z" },
};

test("legacy local reply recognizes protocol-shaped text without adopting it as a chart", () => {
  assert.equal(legacyAgentCardKind(historicReply), "visual_artifact");
  assert.equal(legacyAgentCardKind({ ...historicReply, content: JSON.stringify({
    type: "resume_share_request", title: "共享简历字段", continuePrompt: "继续此任务",
  }) }), "resume_share_request");
  assert.equal(legacyAgentCardKind({ ...historicReply, content: `示例：\n${source}` }), undefined);
  assert.equal(legacyAgentCardKind({ ...historicReply, content: `\`\`\`json\n${source}\n\`\`\`` }), undefined);
  assert.equal(legacyAgentCardKind({ ...historicReply, role: "user" }), undefined);
  assert.equal(legacyAgentCardKind({ ...historicReply, meta: undefined }), undefined);
});

test("legacy chart display offers regeneration in the authorized chat and never draws raw data", () => {
  const view = (shared: boolean) => renderToStaticMarkup(createElement(LegacyAgentCardOutput, {
    kind: "visual_artifact", source, shared, retry: () => {}, pending: false, t: zh => zh,
  }));
  const privateView = view(false);
  assert.match(privateView, /尚未生成可预览的图表/);
  assert.doesNotMatch(privateView, /重新生成图表|not-issued|<svg/);
  const sharedView = view(true);
  assert.match(sharedView, /重新生成图表/);
  assert.match(sharedView, /<details>/);
  assert.doesNotMatch(sharedView, /<svg/);
});
