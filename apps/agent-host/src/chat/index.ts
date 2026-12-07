import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { ChatMessage, ChatRequestBody } from "./types.js";

export * from "./types.js";
export * from "./instructions.js";

/**
 * Tombstone stub preserved for barrel export compatibility.
 * Production chat execution moved to `AgentTaskKernel` (`kind: "free_chat"`).
 */
export async function processAgentChat(
  _model: BaseChatModel,
  _body: ChatRequestBody,
  _signal?: AbortSignal,
): Promise<ChatMessage> {
  throw Object.assign(new Error("free_chat_moved_to_tasks"), {
    code: "free_chat_moved_to_tasks",
    status: 410,
  });
}
