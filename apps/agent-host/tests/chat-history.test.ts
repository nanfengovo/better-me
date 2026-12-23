import assert from "node:assert/strict";
import test from "node:test";
import {
  careerRuntimeBinding, compileLocalChatContext, FREE_CHAT_DEFAULT_BUDGET,
  type ChatMessage, type FreeChatTask,
} from "@better-me/agent-contracts";
import { chatHistoryProjection, scopedLocalChatMessages, sharedChatHistory } from "../src/kernel/chat-history.js";

function user(id: string, content: string): ChatMessage {
  return { id, role: "user", content };
}
function conversation(messages: ChatMessage[]): FreeChatTask {
  return {
    id: "history-test", kind: "free_chat", workspaceKey: "synthetic", ownerId: "owner",
    turn: 1, revision: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01", status: "running",
    objective: messages[0]!.content, sourceFingerprint: "isolated-history", events: [],
    runtimeBinding: careerRuntimeBinding({ kind: "model", modelSettings: {
      provider: "ollama", model: "fixture-local", baseUrl: "http://127.0.0.1:11434/v1",
    } }),
    conversation: { messages }, budget: FREE_CHAT_DEFAULT_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
  };
}

test("a constrained window keeps verbatim user goals, corrections, evidence and query matches in chronological order", () => {
  const cited: ChatMessage = {
    ...user("annotation", "这句写法有歧义。"),
    references: [{ type: "resume_text", sourceLabel: "经历", text: "根据返回码记录失败原因。" }],
  };
  const last = user("now", "订单幂等键是怎样记录并校验的？");
  const task = conversation([
    user("goal", "请协助整理经历，并准备面试。"),
    user("technical", "订单幂等键来自商户交易号，校验靠唯一索引。"),
    { id: "generated", role: "assistant", content: "模型臆测曾重新设计了订单幂等键。" },
    user("ownership", "I only tested the API in staging. Do not describe a release."),
    user("changed", "更正，平台组接手了后续维护。"),
    cited,
    ...Array.from({ length: 30 }, (_, i) => user("other-" + i, "讨论面试准备和版式的第" + i + "轮。")),
    { id: "reply", role: "assistant", content: "要从哪项经历开始？" },
    last,
  ]);
  const before = structuredClone(task);
  // 4K leaves room for six prior turns at 128 units each.
  const projected = chatHistoryProjection(task, 4096, () => 128);
  assert.deepEqual(projected.messages.map(m => m.id), [
    "goal", "technical", "ownership", "changed", "annotation", "other-29", "reply", "now",
  ]);
  assert.equal(projected.foldedTurns, 29);
  const textBytes = (messages: ChatMessage[]) => messages.slice(0, -1)
    .reduce((total, message) => total + Buffer.byteLength(message.content), 0);
  assert.deepEqual(projected.historySelection, {
    candidateTextBytes: textBytes(task.conversation.messages),
    selectedTextBytes: textBytes(projected.messages),
  });
  assert.equal(projected.messages.at(-1), last);
  assert.equal(projected.messages[4], cited);
  assert.deepEqual(task, before);
  assert.ok(chatHistoryProjection(task, 16384, () => 128).foldedTurns < projected.foldedTurns);
});

test("old repeated user prompts collapse without merging distinct quotations or replacing the current request", () => {
  const repeated = "继续帮我梳理这一小段经历。";
  const messages = Array.from({ length: 40 }, (_, i) => user("question-" + i, repeated));
  messages[3]!.references = [{ type: "resume_text", text: "原句甲", sourceLabel: "简历" }];
  messages[5]!.references = [{ type: "resume_text", text: "原句乙", sourceLabel: "简历" }];
  const task = conversation([user("goal", "准备后端面试。"), ...messages, user("last", repeated)]);
  const result = chatHistoryProjection(task);
  assert.equal(result.foldedTurns, 37);
  assert.deepEqual(result.messages.map(m => m.id), ["goal", "question-3", "question-5", "question-39", "last"]);
  assert.deepEqual(scopedLocalChatMessages(task), result.messages);
});

test("a new sharing boundary filters old attachments, assistant text and annotations before any relevance ranking", () => {
  const boundary = user("boundary", "查看本次授权的项目。");
  boundary.references = [{ type: "resume_text", text: "本次授权的资料", sourceLabel: "新简历" }];
  const past = user("old", "始终保留本人职责。");
  past.references = [{ type: "resume_text", text: "REVOKED_CACHE_FACT", sourceLabel: "旧简历" }];
  past.attachments = [{ name: "REVOKED_SCAN", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
  const task = conversation([
    past,
    { id: "reply", role: "assistant", content: "REVOKED_REPLY" },
    boundary,
    ...Array.from({ length: 30 }, (_, i) => user("mid-" + i, "接着核对下一段经历。")),
    user("last", "cache 的核对有什么新发现？"),
  ]);
  task.contextStartId = boundary.id;
  const result = chatHistoryProjection(task);
  assert.ok(result.foldedTurns > 0);
  assert.doesNotMatch(JSON.stringify(result.messages), /REVOKED/);
  assert.equal(result.messages[0]?.content, past.content);
  assert.ok(result.messages.includes(boundary));
  const compiled = compileLocalChatContext({
    messages: result.messages, scopeStartId: boundary.id, referenceDate: "2026-12-11",
  });
  assert.match(compiled.prompt, /本次授权的资料/);
  assert.doesNotMatch(compiled.prompt, /REVOKED/);
});

test("the latest oversized request reaches the final budget gate uncut even after folding", () => {
  const last = user("large", "我的原始材料包含完整数据。".repeat(420) + "末尾标记");
  const task = conversation([
    user("goal", "准备简历"), ...Array.from({ length: 28 }, (_, i) => user("prior-" + i, "今天先看基础部分。")), last,
  ]);
  const projected = chatHistoryProjection(task);
  assert.ok(projected.foldedTurns > 0);
  assert.equal(projected.messages.at(-1), last);
  const compiled = compileLocalChatContext({ messages: projected.messages, referenceDate: "2026-12-11" });
  assert.equal(compiled.budget.fits, false);
  assert.ok(compiled.prompt.includes(last.content));
});

test("short, image, explicit response contracts and other runtimes keep their usual history behavior", () => {
  const short = [user("goal", "改进英文表达"), user("now", "继续")];
  const unchanged = chatHistoryProjection(conversation(short));
  assert.equal(unchanged.messages, short);
  assert.equal(unchanged.foldedTurns, 0);
  const long = Array.from({ length: 20 }, (_, i) => user("q" + i, "很长的一段话".repeat(50)));
  const task = conversation(long);
  const other = { ...task, runtimeBinding: careerRuntimeBinding({ kind: "native", runtimeId: "codex" }) };
  assert.equal(scopedLocalChatMessages(other), long);
  assert.equal(scopedLocalChatMessages({ ...task, responseContract: "resume_candidate_v1" }), long);
  long[1]!.attachments = [{ name: "image", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
  assert.equal(scopedLocalChatMessages(task), long);
});


test("legacy cloud investigation reply without a marker remains display-only while its binding is active", () => {
  const task = conversation([
    user("prior", "正常提问"), { id: "normal", role: "assistant", content: "普通答案" },
    user("investigation", "核对目录"), { id: "private", role: "assistant", content: "LEGACY_PRIVATE_EXCERPT" },
  ]);
  task.runtimeBinding = careerRuntimeBinding({ kind: "chatgpt", model: "synthetic", profileId: "offline" });
  task.conversation.context = { investigation: { messageId: "investigation", projects: [{
    sessionId: "ct_" + "a".repeat(32), revision: 1, grantIds: ["grant_synthetic"],
  }], allowExternalModel: true } };
  const wire = JSON.stringify(sharedChatHistory(task));
  assert.doesNotMatch(wire, /LEGACY_PRIVATE_EXCERPT/);
  assert.match(wire, /普通答案/);
  assert.equal(task.conversation.messages.at(-1)?.content, "LEGACY_PRIVATE_EXCERPT", "visible journal must remain intact");
});


test("legacy retired cloud investigations cannot reintroduce a reply through an assistant quotation", () => {
  const task = conversation([
    user("investigation", "核对目录"), { id: "private", role: "assistant", content: "RETIRED_PRIVATE_EXCERPT" },
    { ...user("now", "普通追问"), references: [{ type: "assistant_text", messageId: "private", sourceLabel: "old reply", text: "RETIRED_PRIVATE_EXCERPT" }] },
  ]);
  task.turn = 2;
  task.runtimeBinding = careerRuntimeBinding({ kind: "chatgpt", model: "synthetic", profileId: "offline" });
  task.contextStartId = "now";
  task.events = [
    { sequence: 1, at: "2026-01-01", kind: "decision", detail: "已完成本轮只读核对，未写入档案或简历。" },
    { sequence: 2, at: "2026-01-01", kind: "answer", detail: "User explicitly granted or updated shared context in this same conversation; prior turns and root usage retained." },
  ];
  const wire = JSON.stringify(sharedChatHistory(task));
  assert.doesNotMatch(wire, /RETIRED_PRIVATE_EXCERPT/);
  assert.match(wire, /普通追问/);
});
