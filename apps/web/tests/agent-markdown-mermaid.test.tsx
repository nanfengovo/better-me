/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { importWithStyles } from "./fixtures/import-with-styles";
import { buildAgentMermaidFrame, canRenderAgentMermaid } from "../src/lib/agent-mermaid-frame";

const { AgentMarkdownRenderer } = await importWithStyles(() => import("../src/components/AgentMarkdownRenderer"));
const flowchart = "flowchart LR\n  A[目标] --> B[拆分任务]\n  B --> C[验证结果]";

test("the shared Agent chat renders closed Mermaid blocks as a diagram with source controls", () => {
  const html = renderToStaticMarkup(<AgentMarkdownRenderer content={`设计如下\n\n\`\`\`mermaid\n${flowchart}\n\`\`\`\n\n结束`} />);
  assert.match(html, /data-testid="agent-mermaid-diagram"/);
  assert.match(html, /aria-controls/);
  assert.match(html, /设计如下/);
  assert.match(html, /结束/);
  assert.doesNotMatch(html, /<pre.*flowchart/s);
});

test("ordinary code fences and incomplete streaming Mermaid remain readable source", () => {
  const html = renderToStaticMarkup(<AgentMarkdownRenderer content={`\`\`\`ts\nconst diagram = 1;\n\`\`\`\n\n\`\`\`mermaid\n${flowchart}`} />);
  assert.match(html, /<pre.*const diagram = 1;/s);
  assert.match(html, /<pre.*flowchart LR/s);
  assert.doesNotMatch(html, /data-testid="agent-mermaid-diagram"/);
});

test("generated input stays inside frame data and Mermaid cannot override app configuration", () => {
  const nonce = "a".repeat(32);
  const html = buildAgentMermaidFrame({ source: `flowchart LR\nA["</script><script>alert(1)</script>"]`, isDark: false, nonce, runtimeUrl: "https://local.invalid/mermaid.js" });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /\\u003c\/script>/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /securityLevel:"strict"/);
  assert.equal(canRenderAgentMermaid('%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\nA-->B'), false);
  assert.equal(canRenderAgentMermaid('---\nconfig:\n  securityLevel: loose\n---\nflowchart LR\nA-->B'), false);
});


test("a very long paragraph retains selectable text and inline Markdown across layout groups", () => {
  const lines = Array.from({ length: 1200 }, (_, index) => `line ${index} synthetic 😀`).join("\n");
  const content = `**start** ${lines} [end](https://example.com)`;
  const html = renderToStaticMarkup(<AgentMarkdownRenderer content={content} />);
  const window = new Window();
  window.document.body.innerHTML = html;
  const paragraph = window.document.querySelector("p")!;
  assert.equal(paragraph.textContent, `start ${lines} end`);
  assert.equal(paragraph.querySelector("strong")?.textContent, "start");
  assert.equal(paragraph.querySelector("a")?.textContent, "end");
  assert.ok(paragraph.querySelectorAll('span[style*="content-visibility:auto"]').length > 1);
  void window.happyDOM.close();
});
