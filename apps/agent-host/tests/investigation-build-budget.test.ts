import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_CHAT_REPLY_RESERVE } from "@better-me/agent-contracts";
import { careerTaskProtocol, LocalChatAnalysisSchema } from "../src/kernel/model-protocol.js";

const chat = { mode: "local_free_chat_budget", retry: false, nativeWindow: 8192 };

test("the investigation builder can use its full reply budget on local model windows", () => {
  for (const nativeWindow of [2048, 2307, 4096, 8192, 16384]) {
    const contract = {
      ...chat, nativeWindow, investigationBuild: true,
      replyTokens: Math.min(1536, Math.floor(nativeWindow / 3)),
    };
    const protocol = careerTaskProtocol("free_chat", undefined, contract);
    assert.equal(protocol.name, "investigation_transform");
    assert.ok(protocol.schema.safeParse({ source: "function(passages){return passages.length;}" }).success);
    assert.equal(LocalChatAnalysisSchema.parse(contract).replyTokens, contract.replyTokens);
  }
});

test("the builder cannot borrow the larger investigation budget or raise the regular chat limit", () => {
  const accepts = (contract: Record<string, unknown>) => LocalChatAnalysisSchema.safeParse({ ...chat, ...contract }).success;
  assert.equal(accepts({ investigationBuild: true, replyTokens: 1537 }), false);
  assert.equal(accepts({ investigationBuild: true, investigation: "follow", replyTokens: 1537 }), false);
  assert.equal(accepts({ investigationBuild: true, assess: true, replyTokens: 1536 }), false);
  assert.equal(accepts({ investigation: "follow", replyTokens: 3072 }), true);
  assert.equal(accepts({ investigation: "follow", replyTokens: 3073 }), false);
  assert.equal(accepts({ replyTokens: LOCAL_CHAT_REPLY_RESERVE }), true);
  assert.equal(accepts({ replyTokens: LOCAL_CHAT_REPLY_RESERVE + 1 }), false);
});
