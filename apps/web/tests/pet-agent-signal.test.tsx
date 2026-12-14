import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { careerRuntimeBinding, FreeChatTaskSchema, type AgentExecutionEvent, type FreeChatTask } from "@better-me/agent-contracts";
import { AGENT_CHARACTER_EFFORT_FORMS, AGENT_CHARACTER_PACKS, agentCharacterEffortAssetPath } from "@better-me/agent-contracts/agent-character-art";
import { Window } from "happy-dom";
import React, { act } from "react";
import { BetterMeAgentProvider, useBetterMeAgent } from "../src/lib/betterme-agent/react";
import { createMemoryAgentRepository } from "../src/lib/betterme-agent/storage";
import { activatePrincipal, IdentityBoundaryError } from "../src/lib/identity";
import { DEFAULT_LLM_CONFIG } from "../src/lib/llm-config";
import { AGENT_PET_CHARACTERS, agentArtUrl, getAgentPetCharacter, resolveAgentPetArtwork } from "../src/lib/agent-pet-characters";
import { getSelectedPetEffortForm, identifyBoundPetAgent, identifySelectedPetAgent } from "../src/lib/pet-agent-identity";
import { getPetTaskActivity, recordPetChatProgress, recordPetExecutionProgress } from "../src/lib/pet-task-activity";
import { agentPetTelemetry } from "../src/lib/use-agent-pet-telemetry";
import { PetAgentSignalProvider, usePetAgentSignal } from "../src/lib/pet-agent-signal";
import { createTaskTransport } from "../src/services/agent-task-transport";
import { streamTaskExecutionEvents } from "../src/services/acp-client";
import { understandingModelRuntime, type UnderstandingRuntime } from "../src/services/understanding-client";

const alice = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Synthetic Alice" };
const bob = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Synthetic Bob" };
const scope = "synthetic-pet-workspace";
const dom = new Window({ url: "http://pet-agent-fixture.invalid" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ window: dom, document: dom.document, React, IS_REACT_ACT_ENVIRONMENT: true })) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
const { createRoot } = await import("react-dom/client");
const container = dom.document.createElement("div");
dom.document.body.append(container);
let root: ReturnType<typeof createRoot> | undefined;

const gemini = { ...DEFAULT_LLM_CONFIG, apiKey: "synthetic", model: "gemini-synthetic" };
const deepseek = { ...gemini, provider: "openai-compatible" as const, model: "deepseek-synthetic", baseUrl: "https://api.deepseek.com" };
const codex = { kind: "native", runtimeId: "codex@acct_0123456789ab", model: "gpt-synthetic" } as const;
const claude = { kind: "native", runtimeId: "claude-code", model: "sonnet" } as const;

function Probe() {
  const { agentIdentity } = usePetAgentSignal();
  return <output data-effort={agentIdentity?.effortForm}>{[agentIdentity?.provider, agentIdentity?.family, agentIdentity?.phase].join("|")}</output>;
}

async function mount(config = gemini, workspaceKey = scope) {
  root ??= createRoot(container as unknown as Element);
  await act(async () => root!.render(<PetAgentSignalProvider config={config} workspaceKey={workspaceKey}><Probe /></PetAgentSignalProvider>));
}

function fixture(id: string, runtime: UnderstandingRuntime, at: string): FreeChatTask {
  return {
    id, ownerId: alice.id, kind: "free_chat", workspaceKey: "synthetic-chat", rootScopeKey: `${scope}:session:fixture`,
    objective: "Synthetic request", revision: 1, status: "running", createdAt: at, updatedAt: at,
    runtimeBinding: careerRuntimeBinding(runtime), budget: { maxModelCalls: 2, maxToolCalls: 2, maxActiveMs: 2000 },
    usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 }, events: [{ sequence: 1, at, kind: "started", detail: "Synthetic" }],
    sourceFingerprint: "synthetic", turn: 1, conversation: { messages: [] },
  };
}

async function receive(task: FreeChatTask, suffix = "/start") {
  const transport = createTaskTransport(FreeChatTaskSchema, { fetch: async () => Response.json({ task }) });
  await act(async () => { await transport.read(task.id, undefined, suffix ? {} : undefined, suffix); });
}

test("selected effort yields to the active task's confirmed effort and returns after the task", async () => {
  activatePrincipal(alice);
  await mount({ ...deepseek, reasoningEffort: "low" });
  const selectedEffort = () => container.querySelector("output")?.dataset.effort;
  assert.equal(selectedEffort(), "low");
  assert.equal(container.textContent, "DeepSeek API|deepseek|selected");
  const first = fixture("first", { ...codex, effort: "xhigh" }, "2026-12-08T03:00:00Z");
  await receive(first);
  assert.equal(selectedEffort(), "default");

  async function sendEffort(taskId: string, seq: number, effort: Extract<AgentExecutionEvent, { type: "effort_applied" }>["effort"]) {
    const event = { type: "effort_applied", taskId, seq, timestamp: first.createdAt, effort };
    await act(async () => {
      await streamTaskExecutionEvents(first.id, () => {}, {
        baseUrl: "http://pet-agent-fixture.invalid",
        fetch: async () => new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "Content-Type": "text/event-stream" } }),
      });
    });
  }

  await sendEffort("other-task", 1, "xhigh");
  assert.equal(selectedEffort(), "default");
  await sendEffort(first.id, 2, "high");
  assert.equal(selectedEffort(), "high");
  assert.equal(container.textContent, "Codex|codex|running");
  await mount({ ...deepseek, reasoningEffort: "max" });
  assert.equal(selectedEffort(), "high");
  await sendEffort(first.id, 1, "xhigh");
  assert.equal(selectedEffort(), "high");
  await receive({ ...first, revision: 2 }, "");
  assert.equal(selectedEffort(), "high");
  await sendEffort(first.id, 3, "max");
  assert.equal(selectedEffort(), "xhigh");
  await sendEffort(first.id, 4, null);
  assert.equal(selectedEffort(), "default");
  await receive({ ...first, revision: 3, status: "awaiting_answer" }, "");
  await sendEffort(first.id, 5, "low");
  assert.equal(container.textContent, "DeepSeek API|deepseek|selected");
  assert.equal(selectedEffort(), "xhigh");
});

afterEach(async () => {
  await act(async () => { root?.unmount(); root = undefined; activatePrincipal(undefined); });
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("the newest running task follows the accepted runtime even when the picker changes", async () => {
  activatePrincipal(alice);
  await mount();
  assert.equal(container.textContent, "Gemini API|gemini|selected");

  const first = fixture("first", codex, "2026-12-08T03:00:00Z");
  const second = fixture("second", claude, "2026-12-08T03:01:00Z");
  await receive(first);
  assert.equal(container.textContent, "Codex|codex|running");
  await receive({ ...second, id: "other-workspace", rootScopeKey: "other-synthetic-workspace" });
  assert.equal(container.textContent, "Codex|codex|running");
  await mount(deepseek);
  assert.equal(container.textContent, "Codex|codex|running");
  await receive(second);
  assert.equal(container.textContent, "Claude Code|claude|running");
  await receive({ ...second, revision: 2, status: "awaiting_answer" }, "");
  assert.equal(container.textContent, "Codex|codex|running");
  await receive({ ...first, revision: 2, status: "awaiting_answer" }, "");
  assert.equal(container.textContent, "DeepSeek API|deepseek|selected");
});

test("attention follows a current failure, ignores stale revisions and clears when the owner changes", async () => {
  activatePrincipal(alice);
  await mount();
  const running = fixture("attention", understandingModelRuntime(gemini), "2026-12-08T04:00:00Z");
  await assert.rejects(receive({ ...running, ownerId: bob.id }), IdentityBoundaryError);
  assert.equal(container.textContent, "Gemini API|gemini|selected");
  await receive(running);
  await receive({ ...running, status: "failed", revision: 2 }, "");
  assert.equal(container.textContent, "Gemini API|gemini|attention");
  await receive(running, "");
  assert.equal(container.textContent, "Gemini API|gemini|attention");
  await mount(gemini, "other-synthetic-workspace");
  assert.equal(container.textContent, "Gemini API|gemini|selected");
  await mount();
  await act(async () => activatePrincipal(bob));
  assert.equal(container.textContent, "Gemini API|gemini|selected");
});

test("native identities distinguish the engine from its model family", () => {
  const agy = identifySelectedPetAgent({ kind: "antigravity", model: "claude-sonnet-4-6" });
  assert.equal(agy?.provider, "Antigravity");
  assert.equal(agy?.family, "antigravity");
  assert.equal(identifySelectedPetAgent({ kind: "native", runtimeId: "opencode", model: "deepseek-v4" })?.family, "deepseek");
  assert.equal(identifySelectedPetAgent({ kind: "chatgpt", model: "gpt-synthetic", profileId: "synthetic" })?.provider, "ChatGPT");
  assert.equal(identifySelectedPetAgent(understandingModelRuntime(DEFAULT_LLM_CONFIG)), undefined);
});

test("selected effort follows native and Antigravity tiers and the exact DeepSeek endpoint", () => {
  assert.equal(getSelectedPetEffortForm({ ...codex, effort: "medium" }, gemini), "medium");
  assert.equal(getSelectedPetEffortForm({ ...codex }, gemini), undefined);
  assert.equal(getSelectedPetEffortForm({ kind: "antigravity", model: "gemini-4-neon-xhigh" }, gemini), "xhigh");
  assert.equal(getSelectedPetEffortForm({ kind: "antigravity", model: "gemini-4-neon-xhigh", effort: "low" }, gemini), "low");
  assert.equal(getSelectedPetEffortForm({ kind: "antigravity", model: "gemini-4-carbon", effort: "xhigh" }, gemini), "xhigh");
  assert.equal(getSelectedPetEffortForm({ kind: "antigravity", model: "gemini-pro-orchestrator-neon", effort: "low" }, gemini), undefined);
  const disabled = { ...deepseek, thinkingMode: "disabled", reasoningEffort: "max" } as const;
  assert.equal(getSelectedPetEffortForm(understandingModelRuntime(disabled), disabled), "default");
  const legacyReasoner = { ...disabled, model: "deepseek-reasoner" };
  assert.equal(getSelectedPetEffortForm(understandingModelRuntime(legacyReasoner), legacyReasoner), "xhigh");
  const thirdParty = { ...disabled, baseUrl: "https://api.deepseek.com.synthetic.example/v1" };
  assert.equal(getSelectedPetEffortForm(understandingModelRuntime(thirdParty), thirdParty), undefined);
});

test("the idle role updates when the shared BetterMe model selection changes", async () => {
  const repository = createMemoryAgentRepository();
  let agent: ReturnType<typeof useBetterMeAgent>["agent"];
  function SelectionProbe() {
    agent = useBetterMeAgent().agent;
    return <Probe />;
  }
  const currentForm = () => container.querySelector("output")?.dataset.effort;
  root = createRoot(container as unknown as Element);
  await act(async () => root!.render(
    <BetterMeAgentProvider workspaceKey={scope} repository={repository}>
      <PetAgentSignalProvider config={gemini} workspaceKey={scope}><SelectionProbe /></PetAgentSignalProvider>
    </BetterMeAgentProvider>,
  ));
  assert.ok(agent);
  const activeAgent = agent;
  await act(async () => {
    await activeAgent.ready;
    activeAgent.setSelection({ kind: "native", providerId: "codex", profileId: "", model: "gpt-synthetic", effort: "low" });
    await activeAgent.flush();
  });
  assert.equal(container.textContent, "Codex|codex|selected");
  assert.equal(currentForm(), "low");
  await act(async () => {
    activeAgent.setSelection({ kind: "native", providerId: "codex", profileId: "", model: "gpt-synthetic", effort: "xhigh" });
    await activeAgent.flush();
  });
  assert.equal(container.textContent, "Codex|codex|selected");
  assert.equal(currentForm(), "xhigh");
});

test("new desktop roles follow the same model family before and after task dispatch", () => {
  const cases = [
    ["z-ai/glm-4.7", "glm"],
    ["moonshotai/kimi-k2.5", "kimi"],
    ["x-ai/grok-4", "grok"],
    ["MiniMax-M2.7", "minimax"],
    ["meta-llama/llama3.2:3b", "llama"],
    ["codestral-latest", "mistral"],
    ["hunyuan-turbo", "hunyuan"],
    ["doubao-seed-1-6-vision-250815", "seed"],
    ["sonar-pro", "perplexity"],
    ["ernie-5.5-flash-preview", "ernie"],
    ["RWKV-7-World", "rwkv"],
    ["jev", "jev"],
  ] as const;
  for (const [model, family] of cases) {
    const runtime = understandingModelRuntime({ ...deepseek, baseUrl: "https://synthetic.example/v1", model });
    assert.equal(identifySelectedPetAgent(runtime)?.family, family, model);
    assert.equal(identifyBoundPetAgent(careerRuntimeBinding(runtime))?.family, family, model);
    assert.ok(getAgentPetCharacter(family).pack, family);
  }
});

test("provider hosts name the route without overriding an explicitly named model family", () => {
  const cases = [
    { baseUrl: "https://api.moonshot.cn/v1", model: "deployment-42", provider: "Kimi API", family: "kimi" },
    { baseUrl: "https://api.mistral.ai/v1", model: "zai-glm-5-2", provider: "Mistral API", family: "glm" },
    { baseUrl: "https://api.x.ai.synthetic.example/v1", model: "ungrokable-2", provider: "OpenAI-compatible API", family: "betterme" },
  ];
  for (const { baseUrl, model, provider, family } of cases) {
    const runtime = understandingModelRuntime({ ...deepseek, baseUrl, model });
    const selected = identifySelectedPetAgent(runtime);
    const bound = identifyBoundPetAgent(careerRuntimeBinding(runtime));
    assert.equal(selected?.provider, provider);
    assert.equal(selected?.family, family);
    assert.deepEqual(bound, selected);
  }
});


test("the 17 published character packs retain their original identities across runtimes", () => {
  const packs = AGENT_PET_CHARACTERS.flatMap(character => character.pack ?? []);
  assert.equal(new Set(packs).size, 17);
  assert.equal(getAgentPetCharacter("codex").pack, "gpt");
  assert.equal(getAgentPetCharacter("ernie").pack, "wenxin");
  assert.equal(resolveAgentPetArtwork("gemini").pack, "gemini");
  assert.equal(resolveAgentPetArtwork("antigravity").portrait, "antigravity");
  assert.equal(resolveAgentPetArtwork("antigravity").pack, undefined);
  assert.equal(getAgentPetCharacter("betterme").pack, undefined);
  assert.equal(getAgentPetCharacter("local").pack, undefined);
  assert.match(agentArtUrl("gpt", "focus"), /agent-characters\/local\/agent-speed\/gpt\/focus\.webp$/);
});

test("every registered role has four distinct effort paths and uses its original art for Default", () => {
  assert.deepEqual(AGENT_PET_CHARACTERS.map(({ id }) => id), Object.keys(AGENT_CHARACTER_PACKS));
  const paths = new Set<string>();
  for (const { id, pack } of AGENT_PET_CHARACTERS) {
    assert.equal(agentCharacterEffortAssetPath(id, "default"), undefined);
    for (const effort of AGENT_CHARACTER_EFFORT_FORMS.slice(1)) {
      const prefix = pack ? `local/agent-speed/${pack}/effort` : `bundled/effort/${id}`;
      const asset = agentCharacterEffortAssetPath(id, effort);
      assert.equal(asset, `agent-characters/${prefix}/${effort}.webp`);
      assert.equal(agentCharacterEffortAssetPath(id, effort, "thumbnail"), `agent-characters/${prefix}/${effort}-thumb.webp`);
      assert.equal(agentCharacterEffortAssetPath(id, effort, "detail"), `agent-characters/${prefix}/${effort}-detail.webp`);
      assert.ok(asset && !paths.has(asset));
      paths.add(asset);
    }
  }
  assert.equal(paths.size, AGENT_PET_CHARACTERS.length * 4);
  assert.equal(agentCharacterEffortAssetPath("../codex", "high"), undefined);
  assert.equal(agentCharacterEffortAssetPath("constructor", "high"), undefined);
  assert.equal(agentCharacterEffortAssetPath("codex", "../idle"), undefined);
});

test("companion projection follows real tool and retry events and never retains previews", async () => {
  activatePrincipal(alice);
  const startedAt = "2026-12-08T04:00:00.000Z";
  const running = fixture("live-telemetry", understandingModelRuntime(gemini), startedAt);
  await receive(running);
  const current = () => getPetTaskActivity().find(task => task.id === running.id)?.progress;
  const envelope = { taskId: running.id, timestamp: startedAt };
  recordPetExecutionProgress(running.id, { ...envelope, seq: 1, type: "tool_call", toolCall: {
    toolCallId: "lookup", name: "search_jobs", title: "Synthetic tool", kind: "search", status: "in_progress",
    startedAt, inputPreview: "unshared input",
  } });
  assert.equal(current()?.tool, "search_jobs");
  assert.equal(current()?.stage, "executing");
  assert.doesNotMatch(JSON.stringify(current()), /unshared input/);
  recordPetExecutionProgress(running.id, { ...envelope, seq: 2, type: "tool_call_update", toolCallId: "lookup", status: "failed" });
  assert.equal(current()?.toolStatus, "failed");
  recordPetChatProgress({ taskId: running.id, status: "running", revision: 2, cursor: 3, usage: running.usage,
    action: null, chatStage: "retry", chatActivity: [{ stage: "retry", reason: "incomplete", sequence: 3, at: startedAt }] });
  assert.equal(current()?.stage, "retry");
  assert.equal(current()?.retries, 1);
  assert.equal(current()?.reason, "incomplete");
  recordPetExecutionProgress(running.id, { ...envelope, seq: 4, type: "usage_update", usedTokens: 100, contextWindow: 4000, outputTokens: 20 });
  recordPetExecutionProgress(running.id, { ...envelope, timestamp: "2026-12-08T04:00:01.000Z", seq: 5, type: "usage_update", usedTokens: 120, contextWindow: 4000, outputTokens: 40 });
  assert.equal(current()?.tokenRate, 20);
  assert.equal(current()?.rateKind, "live");
  await receive({ ...running, status: "awaiting_answer", revision: 3 }, "");
  assert.equal(current()?.stage, "ready");
  assert.equal(current()?.rateKind, "last");
  activatePrincipal(bob);
  assert.equal(current(), undefined);
});

test("a local pet cannot pick up a same-name cloud model's token rate", () => {
  const model = "gemma4:latest";
  const row = { at: "2026-12-08T04:00:00Z", kind: "model" as const, ok: true, durationMs: 1000 };
  const metrics = agentPetTelemetry({ provider: "Ollama", model, label: model, family: "local", phase: "selected", location: "local" },
    undefined, { day: "2026-12-08", since: row.at, active: [], models: [], recentCalls: [
      { ...row, label: model, source: { provider: "gemini", location: "cloud" }, outputTokens: 999 },
      { ...row, label: model + " · ollama/local", source: { provider: "ollama", location: "local" }, outputTokens: 70 },
    ] }, undefined);
  assert.equal(metrics.tokenRate, 70);
});

test("companion score uses successful measured same-model samples and local costs are zero", () => {
  const model = "gemma4:e2b-it-qat";
  const snapshot = {
    day: "2026-12-08", since: "2026-12-08T00:00:00Z", active: [], models: [],
    recentCalls: [70, 40, 50, 60].map(outputTokens => ({
      at: "2026-12-08T04:00:00Z", kind: "model" as const, label: model, ok: true, durationMs: 1000, outputTokens,
    })),
  };
  const metrics = agentPetTelemetry({ provider: "Ollama", model, label: model, family: "local", phase: "selected", location: "local" },
    undefined, snapshot, { download: 1200, upload: 800 });
  assert.equal(metrics.tokenRate, 70);
  assert.equal(metrics.score, 1400);
  assert.equal(metrics.costKind, "local");
  assert.equal(metrics.todayUsd, 0);
  assert.equal(metrics.download, 1200);
});
