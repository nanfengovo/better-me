import { investigationFolders, type ProjectUnderstandingTask } from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { AgentChatRequest, sendAgentChat } from "../../src/services/agent-client";

export const owner = { id: "11111111-1111-4111-8111-111111111111", username: "fixture", displayName: "测试用户" };
export const workspaceKey = "demo-local-sources";
export const local: LlmConfig = { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", temperature: 0 };
const createdAt = "2026-12-12T08:00:00Z";
const id = "ct_" + "a".repeat(32);
const grant = (label: string) => ({ id: "grant_" + label, path: "/demo/" + label, label, createdAt });
const task: ProjectUnderstandingTask = {
  kind: "project_understanding", workspaceKey, rootScopeKey: workspaceKey, id, ownerId: owner.id, revision: 4,
  createdAt, updatedAt: createdAt, status: "ready", objective: "测试资料", sourceFingerprint: "demo",
  events: [], runtimeBinding: { id: "fixture", label: "合成模型", location: "local" },
  budget: { maxModelCalls: 4, maxActiveMs: 60000, maxToolCalls: 4 }, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
  project: {
    version: 1, id, workspaceKey, projectKey: "fixture", revision: 4, turnCount: 0, phase: "idle",
    sourceText: "合成示例", label: "项目理解", createdAt, updatedAt: createdAt,
    messages: [], events: [], evidence: [],
    grants: [grant("RCS"), grant("Dispatch"), { ...grant("revoked"), revokedAt: createdAt },
      { ...grant("purged"), purgedAt: createdAt }, { ...grant("remote"), readMode: "cloud_api" },
      { ...grant("single"), id: "file_grant_demo" }],
  },
};

export function investigationFixture() {
  const requests: AgentChatRequest[] = [];
  let lists = 0;
  const fetch: typeof globalThis.fetch = async input => {
    if (String(input).includes("?view=investigation-folders")) {
      lists++;
      return Response.json({ ownerId: owner.id, folders: investigationFolders(task.project) });
    }
    return Response.json({ runtimes: [], tasks: [] });
  };
  const sendChat: typeof sendAgentChat = async request => {
    requests.push(request);
    const attached = Boolean(request.context?.investigation);
    return { id: "reply-" + requests.length, role: "assistant",
      content: attached ? "合成回复。已收到本轮目录选择。" : "合成回复。本轮没有附加目录。",
      meta: { provider: "ollama", providerLabel: "Ollama", model: "fixture", source: "agent-host",
        status: "ready", observedAt: createdAt, ...(attached ? { localInvestigation: true } : {}) } };
  };
  return { fetch, sendChat, requests, countLists: () => lists };
}
