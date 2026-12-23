/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyDocumentBlocksSchema } from "@better-me/agent-contracts";
registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context) });
const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer");
const { RecoveryMessageSchema } = await import("../src/lib/advisor-recovery");
const { chatMessagesForRequest } = await import("../src/services/agent-client");
const blocks = ReplyDocumentBlocksSchema.parse([{ kind: "calculator", title: "Salary planning", inputs: [{ id: "x", label: "Monthly amount", min: 0, max: 10, defaultValue: 5 }], outputs: [{ label: "Annual amount", formula: "x*12" }] }]);

test("typed reply blocks survive recovery, render with stable distinct identity, and do not travel to model history", () => {
  const msg = RecoveryMessageSchema.parse({ id: "msg-fixture", role: "assistant", content: "Core conclusion", blocks });
  assert.deepEqual(msg.blocks, blocks);
  assert.equal(chatMessagesForRequest([msg])[0]?.blocks, undefined);
  const legacy = `\`\`\`bm-ui\n${JSON.stringify(blocks[0])}\n\`\`\``;
  const html = renderToStaticMarkup(<AgentMarkdownRenderer content={legacy} replyBlocks={msg.blocks} replyId={msg.id} isDark />);
  assert.match(html, /msg-fixture:ui:0/);
  assert.match(html, /msg-fixture:structured:0/);
  assert.equal((html.match(/data-block-status="ready"/g) ?? []).length, 2);
  const provisional = renderToStaticMarkup(<AgentMarkdownRenderer content="Working" replyBlocks={msg.blocks} replyId={msg.id} verificationState="provisional" />);
  assert.match(provisional, /data-block-status="provisional"/);
  assert.doesNotMatch(provisional, /<input|<button/);
});
