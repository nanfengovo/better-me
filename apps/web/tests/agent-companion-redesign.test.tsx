import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { Window } from "happy-dom";
import { ChatMessageSchema } from "@better-me/agent-contracts";
import type { AgentChatRequest, BoundResumeRefactorModuleItem, ChatMessage } from "../src/services/agent-client";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-companion-redesign.invalid" });
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "CustomEvent",
  "Node",
  "localStorage",
  "sessionStorage",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const) {
  Object.defineProperty(globalThis, key, {
    value: (dom as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}
Object.defineProperty(globalThis, "navigator", { value: dom.navigator, configurable: true, writable: true });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });

const React = await import("react");
Object.defineProperty(globalThis, "React", { value: React, configurable: true, writable: true });
const { createRoot } = await import("react-dom/client");
const { projectResume } = await import("@better-me/core");
const { createInitialDocument } = await import("@better-me/storage");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { createMemoryAgentRepository, emptyAgentState } = await import("../src/lib/betterme-agent/storage");
const { bindResumeProposalSources } = await import("../src/services/agent-client");
const { FreeChatTaskError } = await import("../src/services/free-chat-task-client");
const { AgentSidebarProvider } = await import("../src/components/AgentSidebar");
const { AgentCompanion } = await import("../src/components/AgentCompanion");
const { ContextLengthHintBar } = await import("../src/components/agent-workspace/ConversationThreadSwitcher");

const h = React.createElement;
const originalFetch = globalThis.fetch;

async function flush(work?: () => void) {
  await React.act(async () => {
    work?.();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

after(() => {
  globalThis.fetch = originalFetch;
});

test("history switch saves an unsent-only draft and clears memory and project grants before opening a branch", async () => {
  const { useCompanionChatSession } = await import("../src/components/agent-workspace/useCompanionChatSession");
  const { useCompanionStorageAndTasks } = await import("../src/components/agent-workspace/useCompanionStorageAndTasks");
  const { useAgentTaskRuntime } = await import("../src/lib/agent-task-runtime");
  const { useAgentRouting } = await import("../src/lib/agent-routing");
  const target = "replay:ct_" + "a".repeat(32) + ":legacy";
  const draft = "原稿尚未发送";
  const reference = { type: "resume_text" as const, text: "原线程引用", sourceLabel: "合成简历" };
  const attachment = { name: "test.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
  const llmConfig = { provider: "ollama" as const, baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 };
  let session: ReturnType<typeof useCompanionChatSession>;
  type ApplyPatch = NonNullable<Parameters<typeof useCompanionChatSession>[0]["onApplyThreadPatch"]>;
  let patch: Parameters<ApplyPatch>[0] | undefined;
  const noop = () => {};
  function Probe() {
    const routing = useAgentRouting();
    const taskRuntime = useAgentTaskRuntime(llmConfig);
    const common = { workspaceKey: "test", llmConfig, routing, taskRuntime, setChatMessages: noop, setChatDraft: noop,
      t: (zh: string) => zh };
    const storageAndTasks = useCompanionStorageAndTasks({ ...common, open: false, setChatNotice: noop, setChatError: noop });
    session = useCompanionChatSession({
      ...common, storageAndTasks, setOpen: noop, setToolsExpanded: noop, initialPending: false, saveRecoveryField: noop,
      threads: [{ id: target, scopeTag: "companion", title: "分支", updatedAt: new Date().toISOString(),
        messages: [{ id: "m", role: "user", content: "合成" }], inputMessage: "分支已有草稿", pendingReferences: [], pendingAttachments: [] }],
      chatMessages: [], chatDraft: draft, chatReferences: [reference], chatAttachments: [attachment],
      setChatReferences: noop, setChatAttachments: noop, imageCapability: "unknown",
      chatThreadRef: React.useRef(null), chatComposerRef: React.useRef(null), chatAutoScrollRef: React.useRef(true),
      onApplyThreadPatch: next => { patch = next; },
      sendChat: async () => { throw Error("Switching threads must never send a draft"); },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await flush(() => root.render(h(Probe)));
    await flush(() => {
      session.setShareAgentMemory(true);
      session.setShareResumeContext(true);
      session.setMountedProjects([{ id: "p", name: "previous", relativePath: "test", detectedStack: [] }]);
    });
    assert.ok(session!.shareAgentMemory && session!.shareResumeContext && session!.mountedProjects.length);
    await flush(() => session.handleSelectThread(target));
    assert.equal(patch?.draft, "分支已有草稿");
    assert.deepEqual(patch?.references, []);
    assert.deepEqual(patch?.attachments, []);
    assert.equal(patch?.threads?.[0]?.inputMessage, draft);
    assert.deepEqual(patch?.threads?.[0]?.pendingReferences, [reference]);
    assert.deepEqual(patch?.threads?.[0]?.pendingAttachments, [attachment]);
    assert.equal(session!.shareAgentMemory, false);
    assert.equal(session!.shareResumeContext, false);
    assert.deepEqual(session!.mountedProjects, []);
  } finally { await flush(() => root.unmount()); }
});

test("replay opens in a separate companion thread with the original ledger and preserves the unsent draft", async () => {
  const { openReplayConversation } = await import("../src/services/agent-task-replay");
  const { activatePrincipal } = await import("../src/lib/identity");
  const { FreeChatTaskSchema, FREE_CHAT_DEFAULT_BUDGET } = await import("@better-me/agent-contracts");
  const ownerId = "11111111-1111-4111-8111-111111111111";
  activatePrincipal({ id: ownerId, username: "test", displayName: "Test" });
  const taskId = "ct_" + "a".repeat(32);
  const parentId = "ct_" + "b".repeat(32);
  const scope = "synthetic-companion";
  const now = new Date().toISOString();
  const reply = { id: "original-reply", role: "assistant", content: "合成第一轮答复" };
  const task = FreeChatTaskSchema.parse({
    id: taskId, kind: "free_chat", ownerId, workspaceKey: "companion:" + scope + ":th_saved",
    rootScopeKey: scope + ":session:th_saved", rootTaskId: parentId, parentTaskId: parentId,
    objective: "合成历史会话", status: "awaiting_answer", revision: 1, createdAt: now, updatedAt: now,
    sourceFingerprint: "synthetic", turn: 1, events: [], budget: FREE_CHAT_DEFAULT_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, runtimeBinding: { id: "synthetic", label: "fixture", location: "local" },
    conversation: { messages: [{ id: "first", role: "user", content: "合成第一轮提问" }, reply] }, reply,
    replay: { eventSequence: 4, sourceRevision: 7, turn: 1, mode: "restore" },
  });
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  const calls: string[] = [];
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  const composer = () => dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer(), value);
    composer().dispatchEvent(new dom.Event("input", { bubbles: true }));
  };
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: scope, llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 },
        onOpenWorkspace: () => {}, onOpenAiConfig: () => {},
        sendChat: async params => {
          assert.equal(params.rootScopeKey, task.rootScopeKey);
          assert.equal(params.workspaceKey, task.workspaceKey);
          assert.equal(params.messages.at(-2)?.meta?.taskId, task.id);
          calls.push(params.messages.at(-1)!.content);
          return { id: "new-answer", role: "assistant", content: "分支新回复" };
        },
      })))));
    await flush(() => type("请保留这条未发送的草稿"));
    await React.act(async () => {
      assert.equal(await openReplayConversation(task, { fetch: async () => Response.json({ task }) }), true);
    });
    assert.match(dom.document.body.textContent ?? "", /合成第一轮答复/);
    assert.equal(composer().value, "");
    assert.deepEqual(calls, []);
    await flush(() => type("在分支继续"));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.deepEqual(calls, ["在分支继续"]);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]')!.click());
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid^="thread-history-item-"]')!.click());
    assert.equal(composer().value, "请保留这条未发送的草稿");
    assert.deepEqual(calls, ["在分支继续"]);
  } finally {
    await flush(() => root.unmount());
    activatePrincipal(undefined);
  }
});

test("AgentCompanion holds a personal skills chart request until permission", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const request = "你会画图吗，给我画一个个人技能图";
  const calls: Array<{ content: string; hasResumeSummary: boolean }> = [];
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: "model-visual-artifact-fixture",
        llmConfig: { provider: "gemini", baseUrl: "https://example.invalid/v1", apiKey: "fixture-key", model: "fixture", temperature: 0 },
        resume, factBase: doc.factBase, resumeView: view,
        onOpenWorkspace: () => {}, onOpenAiConfig: () => {},
        sendChat: async (params) => {
          calls.push({
            content: params.messages.at(-1)?.content ?? "",
            hasResumeSummary: Boolean(params.context?.resumeSummary),
          });
          return { id: "authorized-model-reply", role: "assistant", content: "模型回复", createdAt: "2026-12-06T07:01:00Z" };
        },
      })))));
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    const send = () => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click();
    const input = (value: string) => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, value);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    };
    await flush(() => input(request));
    await flush(send);
    assert.deepEqual(calls, [], "the request is held locally before authorizing the resume");
    assert.equal(composer.value, request);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 读取简历字段"]')!.click());
    assert.equal(composer.value, request);
    await flush(send);
    assert.deepEqual(calls, [{ content: request, hasResumeSummary: true }], "dispatches once authorized with resumeSummary");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-new-chat"]')!.click());
    const grantSelector = '[aria-label="允许 Agent 读取简历字段"]';
    assert.ok(dom.document.querySelector(grantSelector), "a new conversation starts without the old permission");
    await flush(() => dom.document.querySelector<HTMLButtonElement>(grantSelector)!.click());
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]')!.click());
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid^="thread-history-item-"]')!.click());
    assert.ok(dom.document.querySelector(grantSelector), "opening archived history also requires a grant for this conversation");
    assert.equal(calls.length, 1, "neither authorization nor navigation sends chat");
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentCompanion shows unbound refactor advice inline and opens only real revisions on request", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const advisory = {
    id: "supplement",
    sectionLabel: "技术栈匹配",
    proposedZh: "请补充你实际负责的缓存迁移工作。",
    rationale: "先确认项目职责。",
  };
  const docExperience = doc.factBase.experiences[0]!;
  const firstClaim = docExperience.claims[0]!;
  const secondClaim = docExperience.claims[1]!;
  const edit = {
    id: "verified-edit",
    sectionLabel: "缓存迁移",
    originalText: firstClaim.text.zh,
    targetRef: { kind: "claim_text", experienceId: docExperience.id, claimId: firstClaim.id, locale: "zh" } as const,
    proposedZh: "主导缓存迁移与监控方案。",
    rationale: "明确交付范围。",
  };
  let replies = 0;
  let saves = 0;
  let openedEditor = 0;
  let savedHeadline: string | undefined;
  let savedClaim: string | undefined;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: "refactor-advice-fixture",
        llmConfig: { provider: "gemini", baseUrl: "https://example.invalid/v1", apiKey: "fixture-key", model: "fixture", temperature: 0 },
        resume, factBase: doc.factBase, resumeView: view, document: doc,
        onApplyRefactorDocument: (candidate) => {
          saves += 1;
          savedHeadline = candidate.factBase.profile.headline?.zh;
          savedClaim = candidate.factBase.experiences[0]?.claims.find((claim) => claim.id === firstClaim.id)?.text.zh;
          return true;
        },
        onNavigateToResume: () => { openedEditor += 1; },
        onOpenWorkspace: () => {}, onOpenAiConfig: () => {},
        sendChat: async (params) => {
          params.messages.forEach((message) => ChatMessageSchema.parse(message));
          replies += 1;
          params.onExecutionEvent?.({
            type: "text_delta", seq: 1, taskId: `refactor-task-${replies}`,
            timestamp: "2026-12-06T07:01:00Z", text: "已整理建议。",
          });
          const modules: BoundResumeRefactorModuleItem[] = replies === 1 ? [advisory] : [edit, advisory];
          if (replies === 3) modules.push({
            ...edit, id: "bilingual-edit", sectionLabel: "发布流程", originalText: secondClaim.text.zh,
            targetRef: { ...edit.targetRef, claimId: secondClaim.id }, proposedZh: "梳理发布流程。",
            proposedEn: "Documented the release workflow.",
          });
          return bindResumeProposalSources({
            id: `refactor-reply-${replies}`,
            role: "assistant",
            content: "已整理建议。",
            createdAt: "2026-12-06T07:01:00Z",
            actions: [{
              type: "resume_refactor_plan", title: "简历优化计划", targetPageBudget: 1, modules,
              headlineProposal: { zh: "未经核对的抬头建议", rationale: "供参考。" },
            }],
          }, params.context?.resumeEditContext);
        },
      })))));
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    const latestCard = () => Array.from(dom.document.querySelectorAll('[data-testid="resume-refactor-plan-card"]')).at(-1)!;
    const canvas = () => dom.document.querySelector('[data-testid="resume-refactor-canvas"]');
    const submit = async (prompt: string) => {
      await flush(() => {
        Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, prompt);
        composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
      });
      await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    };
    await submit("补充求职方向");
    assert.ok(!canvas(), "advice must not automatically open a diff");
    assert.equal(replies, 1, dom.document.querySelector(".agent-companion-chat")?.textContent?.slice(-1400));
    assert.ok(latestCard(), dom.document.querySelector('[data-testid="agent-companion-chat-thread"]')?.textContent ?? "missing chat thread");
    assert.ok(latestCard().textContent?.includes(advisory.proposedZh), "the actual advice is visible in the reply");
    assert.ok(!latestCard().querySelector('[data-testid="open-refactor-canvas-btn"]'));
    await flush(() => latestCard().querySelector<HTMLButtonElement>("button")!.click());
    assert.equal(openedEditor, 1);
    assert.equal(replies, 1, "opening the editor does not send another message");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-workflow-toggle"]')!.click());
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-stage="refactor"]')!.click());
    assert.ok(!canvas(), "the workflow must not reopen advice as a diff");
    assert.equal(saves, 0);

    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 读取简历字段"]')!.click());
    await submit("改写缓存迁移经历");
    assert.ok(!canvas(), "verified edits still wait for explicit review");
    assert.ok(latestCard().textContent?.includes(edit.originalText));
    assert.ok(latestCard().textContent?.includes(edit.proposedZh));
    await flush(() => latestCard().querySelector<HTMLButtonElement>('[data-testid="open-refactor-canvas-btn"]')!.click());
    assert.ok(canvas()?.textContent?.includes(edit.proposedZh));
    assert.ok(!canvas()?.textContent?.includes(advisory.proposedZh));
    assert.ok(!Array.from(canvas()!.querySelectorAll("button")).some((button) => button.textContent === "EN ATS"));
    assert.equal(saves, 0);
    await flush(() => canvas()?.querySelector<HTMLButtonElement>('[data-testid="apply-bilingual-refactor-btn"]')!.click());
    assert.equal(saves, 1);
    assert.equal(savedClaim, edit.proposedZh);
    assert.equal(savedHeadline, doc.factBase.profile.headline?.zh, "an unbound headline is never applied with the verified edits");
    await flush(() => canvas()?.querySelector<HTMLButtonElement>('[aria-label="关闭改写审阅"]')!.click());

    await submit("生成发布流程的改写");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-stage="refactor"]')!.click());
    const english = Array.from(canvas()!.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "EN ATS");
    assert.ok(english);
    await flush(() => english.click());
    assert.ok(canvas()?.textContent?.includes("Documented the release workflow."));
    assert.ok(canvas()?.textContent?.includes("此项暂无英文稿"));
    assert.equal(saves, 1);

  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentCompanion slims chrome, keeps composer 2-row, fixes Step 2 state, and enforces explicit consent on Step 3", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    return Response.json({ data: [{ id: "gemini-4-hydrogen" }] });
  }) as typeof fetch;

  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const sentCalls: ChatMessage[] = [];
  let openedWorkspace = 0;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(
            AgentSidebarProvider,
            null,
            h(AgentCompanion, {
              workspaceKey: "companion-redesign-test",
              llmConfig: {
                provider: "gemini",
                baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
                apiKey: "fixture-key",
                model: "gemini-4-hydrogen",
                temperature: 0.3,
              },
              resume,
              factBase: doc.factBase,
              resumeView: view,
              document: doc,
              onOpenJobSearch: () => {},
              onOpenWorkspace: () => { openedWorkspace += 1; },
              onOpenAiConfig: () => {},
              sendChat: async (params) => {
                sentCalls.push(params.messages.at(-1)!);
                return {
                  id: `reply-${sentCalls.length}`,
                  role: "assistant",
                  content: "收到，已基于授权字段整理方案。",
                  createdAt: "2026-12-06T07:01:00.000Z",
                };
              },
            }),
          ),
        ),
      );
    });

    // 1. Healthy initial state hides redundant recovery notice, permanent image privacy line, and bottom footer button
    assert.equal(dom.document.querySelector(".coach-note"), null, "healthy state must not stack a persistent auto-save banner");
    assert.equal(dom.document.querySelector(".agent-companion-chat-privacy-note"), null, "image privacy note stays hidden until an image is staged");
    assert.equal(dom.document.querySelector(".agent-companion-open-btn"), null, "docked sidebar replaces bulky bottom workbench bar");
    const inlineWorkbench = dom.document.querySelector<HTMLButtonElement>(".agent-companion-open-inline");
    assert.ok(inlineWorkbench, "docked sidebar exposes compact inline workbench action in top toolbar");
    await flush(() => inlineWorkbench.click());
    assert.equal(openedWorkspace, 1);

    // Compact icon-only auto-speech toggle in docked sidebar
    const speechBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-auto-speech-toggle"]');
    assert.ok(speechBtn?.classList.contains("is-compact"), "auto-speech toggle uses compact icon style in docked sidebar");

    // 2. Two-row composer card separates full-width textarea from action bar
    assert.ok(dom.document.querySelector(".agent-companion-chat-compose > textarea"), "textarea occupies dedicated top row");
    const composeBar = dom.document.querySelector(".agent-companion-chat-compose-bar");
    assert.ok(composeBar?.querySelector(".agent-companion-chat-attach"), "attach button lives in composer bottom action bar");
    assert.ok(composeBar?.querySelector(".chatgpt-composer-menu"), "model selector lives in composer bottom action bar");
    assert.ok(composeBar?.querySelector(".agent-companion-chat-send"), "send button lives in composer bottom action bar");

    // 3. Free dialogue hides resume workflow by default; explicit opt-in retains its affordances.
    assert.equal(dom.document.querySelector('[data-stage="audit"]'), null);
    const workflowToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-workflow-toggle"]')!;
    assert.equal(workflowToggle.getAttribute('aria-expanded'), 'false');
    assert.match(dom.document.querySelector(".agent-companion-chat-empty small")?.textContent ?? "", /直接说你想学什么/);
    await flush(() => workflowToggle.click());
    assert.equal(workflowToggle.getAttribute('aria-expanded'), 'true');
    const auditBtn = dom.document.querySelector<HTMLButtonElement>('[data-stage="audit"]');
    assert.ok(auditBtn, "workflow stepper renders Step 2");
    assert.match(auditBtn.textContent ?? "", /待初诊扫描/);
    assert.doesNotMatch(auditBtn.textContent ?? "", /指标已清/);

    const collapseBtn = dom.document.querySelector<HTMLButtonElement>(".agent-workflow-collapse-btn");
    assert.ok(collapseBtn, "workflow stepper exposes collapse control");
    await flush(() => collapseBtn.click());
    assert.equal(dom.document.querySelector(".agent-workflow-grid"), null, "collapsing hides the 2x2 grid");
    assert.match(dom.document.querySelector(".agent-workflow-header-summary")?.textContent ?? "", /1\. 初诊定调/);
    await flush(() => dom.document.querySelector<HTMLButtonElement>(".agent-workflow-collapse-btn")!.click());
    assert.ok(dom.document.querySelector(".agent-workflow-grid"), "expanding restores the 2x2 grid");

    // 4. Empty state deduplicates proactive intake button, shows Antigravity greeting, and contains 4 guides + wide job search
    assert.equal(dom.document.querySelector('[data-testid="agent-guide-proactive-intake"]'), null, "duplicate proactive intake pill is removed");
    assert.match(dom.document.querySelector('[data-testid="agent-companion-greeting"]')?.textContent ?? "", /接下来做什么/);
    assert.ok(dom.document.querySelector('.agent-companion-chat-empty [data-testid="agent-guide-plan"]'));
    assert.ok(dom.document.querySelector('.agent-companion-chat-empty .agent-companion-chat-guide-wide'));

    // 5. Clicking Step 3 while resume is private MUST NOT silently authorize or send a cloud request
    const refactorBtn = dom.document.querySelector<HTMLButtonElement>('[data-stage="refactor"]')!;
    await flush(() => refactorBtn.click());
    assert.equal(sentCalls.length, 0, "Step 3 must not send cloud request while resume is private");
    const consentBtn = dom.document.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 读取简历字段"]');
    assert.equal(consentBtn?.getAttribute("aria-pressed"), "false", "Step 3 must not silently enable resume sharing");
    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    assert.match(textarea.value, /resume_refactor_plan/);
    assert.match(dom.document.querySelector(".agent-companion-chat-notice")?.textContent ?? "", /简历未共享/);

    // 6. After explicit user consent, Step 3 sends normally and empty state disappears
    await flush(() => consentBtn!.click());
    assert.equal(
      dom.document.querySelector<HTMLButtonElement>('[aria-label="已授权 Agent 读取简历字段"]')?.getAttribute("aria-pressed"),
      "true",
    );
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-stage="refactor"]')!.click());
    assert.equal(sentCalls.length, 1, "after explicit consent, Step 3 dispatches chat request");
    assert.equal(sentCalls[0]?.requestedAction, "resume_refactor_plan");
    assert.equal(textarea.value, "", "sending the unchanged workflow draft consumes that draft");
    assert.equal(dom.document.querySelector(".agent-companion-chat-empty"), null, "active conversation hides empty state and starter cards");
  } finally {
    await flush(() => root.unmount());
  }
});

test("the workflow request survives restore, retry and explicit consent but never attaches to edited or pasted text", async () => {
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  const doc = createInitialDocument("2026-12-11T00:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const requests: AgentChatRequest[] = [];
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  const render = (key: string) => flush(() => root.render(h(UiPreferencesProvider,
    { initialPreferences: { locale: "zh", theme: "light" } },
    h(AgentSidebarProvider, null, h(AgentCompanion, {
      key, workspaceKey: "workflow-action-draft", resume: projectResume(doc.factBase, view),
      factBase: doc.factBase, resumeView: view,
      llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 },
      onOpenWorkspace() {}, onOpenAiConfig() {},
      sendChat: async request => {
        requests.push(request);
        const latest = request.messages.at(-1)!;
        if (requests.length === 1) throw new FreeChatTaskError("输入保留", "antigravity_acp_error");
        if (requests.length === 2) return {
          id: "share-latest", role: "assistant", content: "需要授权。",
          actions: [{ type: "resume_share_request", title: "共享字段", reason: "核对原文", continuePrompt: latest.content }],
        };
        return { id: "done-" + requests.length, role: "assistant", content: "已收到。" };
      },
    })))));
  const composer = () => dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  const click = (selector: string) => flush(() => dom.document.querySelector<HTMLButtonElement>(selector)!.click());
  const type = (text: string) => flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer(), text);
    composer().dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  try {
    await render("create");
    await click('[data-testid="agent-companion-workflow-toggle"]');
    await click('[data-stage="refactor"]');    const prompt = composer().value;
    await render("restored");
    assert.equal(composer().value, prompt);
    await click('[aria-label="发送消息"]');
    assert.equal(requests[0]?.messages.at(-1)?.requestedAction, "resume_refactor_plan");
    assert.equal(requests[0]?.context, undefined);
    assert.equal(composer().value, prompt);
    await click('[aria-label="发送消息"]');
    assert.equal(requests[1]?.messages.at(-1)?.requestedAction, "resume_refactor_plan");
    await flush(() => dom.document.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
    await render("confirm");
    await click('[data-testid="approve-resume-share-request"]');
    const continuation = requests[2]!;
    assert.ok(continuation.context?.resumeEditContext);
    assert.equal(continuation.messages.at(-1)?.requestedAction, "resume_refactor_plan");
    assert.equal(continuation.messages.at(-1)?.content, prompt);
    await click('[data-testid="agent-companion-new-chat"]');
    if (!dom.document.querySelector('[data-stage="refactor"]')) await click('[data-testid="agent-companion-workflow-toggle"]');
    await click('[data-stage="refactor"]');    await click('[data-testid="agent-companion-thread-history"]');
    await click('[data-testid^="thread-history-item-"]');
    assert.equal(composer().value, "", "a pending action stays with its own conversation");
    await click('[data-testid="agent-companion-thread-history"]');
    await click('[data-testid^="thread-history-item-"]');
    assert.equal(composer().value, prompt);
    await type("改为只讨论写作方向。");
    await type(prompt);
    await click('[aria-label="发送消息"]');
    assert.equal(requests[3]?.messages.at(-1)?.requestedAction, undefined);
    assert.equal(requests[3]?.context, undefined);
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentCompanion surfaces inline recovery actions on multi-window storage conflict without polluting chat", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    return Response.json({ data: [{ id: "gemini-4-hydrogen" }] });
  }) as typeof fetch;

  const repo = createMemoryAgentRepository();
  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  let sentCount = 0;
  let exportedCount = 0;

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origConfirm = dom.window.confirm;
  URL.createObjectURL = () => {
    exportedCount += 1;
    return "blob:fixture";
  };
  URL.revokeObjectURL = () => {};
  dom.window.confirm = () => true;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(
            BetterMeAgentProvider,
            { workspaceKey: "conflict-ux-test", repository: repo },
            h(
              AgentSidebarProvider,
              null,
              h(AgentCompanion, {
                workspaceKey: "conflict-ux-test",
                llmConfig: {
                  provider: "gemini",
                  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
                  apiKey: "fixture-key",
                  model: "gemini-4-hydrogen",
                  temperature: 0.3,
                },
                resume,
                factBase: doc.factBase,
                resumeView: view,
                document: doc,
                onOpenWorkspace: () => {},
                onOpenAiConfig: () => {},
                sendChat: async () => {
                  sentCount += 1;
                  return {
                    id: `reply-after-reload-${sentCount}`,
                    role: "assistant",
                    content: "已重新同步并生成回复。",
                    createdAt: "2026-12-06T07:10:00.000Z",
                  };
                },
              }),
            ),
          ),
        ),
      );
    });

    // Simulate another window updating the shared Agent record ahead of this tab.
    await repo.save(
      {
        ...emptyAgentState("conflict-ux-test"),
        revision: 1,
        messages: [
          {
            id: "other-window-msg",
            origin: "companion",
            role: "assistant",
            text: "另一窗口已保存的历史回复",
            at: "2026-12-06T07:05:00.000Z",
            memoryIds: [],
          },
        ],
      },
      0,
    );

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "请帮我输出双语重构方案");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });

    const sendBtn = dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!;
    await flush(() => sendBtn.click());

    // 1. Storage conflict MUST NOT pollute chat thread with user bubble or ⚠️ error bubble, nor duplicate footer error
    assert.equal(sentCount, 0, "model request must not fire on storage conflict");
    assert.equal(dom.document.querySelectorAll(".agent-companion-chat-message").length, 0, "failed conflict send must not leave orphan bubbles");
    assert.equal(dom.document.querySelector(".agent-companion-chat-error"), null, "must not duplicate conflict copy in footer when inline card is shown");
    assert.equal(textarea.value, "请帮我输出双语重构方案", "composer draft stays intact for retry after reload");

    // 2. Inline recovery banner offers direct 1-click backup & reload controls and disables send
    const banner = dom.document.querySelector<HTMLElement>('.agent-companion-storage-banner[data-storage-issue="conflict"]');
    assert.ok(banner, "inline storage conflict recovery card is rendered right inside Agent console");
    assert.equal(sendBtn.disabled, true, "send button is disabled while storage conflict is unresolved");

    const exportBtn = [...banner.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("下载本页记录"))!;
    const reloadBtn = [...banner.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("重新读取已保存记录"))!;
    assert.ok(exportBtn && reloadBtn, "both backup and reload actions are immediately accessible");

    // 3. Download backup marks step 1 done, then reload resolves conflict, merges saved history, and enables sending
    await flush(() => exportBtn.click());
    assert.equal(exportedCount, 1);
    assert.match(exportBtn.textContent ?? "", /已下载本页记录/);

    await flush(() => reloadBtn.click());
    assert.equal(dom.document.querySelector(".agent-companion-storage-banner"), null, "conflict banner clears after reload");
    assert.match(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /另一窗口已保存的历史回复/);
    assert.equal(textarea.value, "请帮我输出双语重构方案", "user draft survives reload");
    assert.equal(dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.disabled, false, "send button unlocks after reload");

    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(sentCount, 1, "sending succeeds cleanly after reloading saved records");
    assert.match(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /已重新同步并生成回复/);
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    dom.window.confirm = origConfirm;
    await flush(() => root.unmount());
  }
});

test("AgentCompanion renders plain-language guidance and one-click Start New Chat recovery on history/scope mismatch", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    return Response.json({ data: [{ id: "gemini-4-hydrogen" }] });
  }) as typeof fetch;

  const repo = createMemoryAgentRepository();
  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const receivedLengths: number[] = [];
  let attempt = 0;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(
            BetterMeAgentProvider,
            { workspaceKey: "guidance-ux-test", repository: repo },
            h(
              AgentSidebarProvider,
              null,
              h(AgentCompanion, {
                workspaceKey: "guidance-ux-test",
                llmConfig: {
                  provider: "gemini",
                  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
                  apiKey: "fixture-key",
                  model: "gemini-4-hydrogen",
                  temperature: 0.3,
                },
                resume,
                factBase: doc.factBase,
                resumeView: view,
                document: doc,
                onOpenWorkspace: () => {},
                onOpenAiConfig: () => {},
                sendChat: async (params) => {
                  attempt += 1;
                  receivedLengths.push(params.messages.length);
                  if (attempt === 1) {
                    return {
                      id: "reply-turn-1",
                      role: "assistant",
                      content: "第一轮回复",
                      createdAt: "2026-12-06T07:01:00.000Z",
                    };
                  }
                  if (attempt === 2) {
                    throw new FreeChatTaskError("共享范围或项目共识已变化", "conversation_scope_changed", "task-stale-1");
                  }
                  return {
                    id: "reply-fresh-chat",
                    role: "assistant",
                    content: "已在新对话中顺利生成双语重构方案。",
                    createdAt: "2026-12-06T07:05:00.000Z",
                  };
                },
              }),
            ),
          ),
        ),
      );
    });

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    const setDraft = async (text: string) => {
      await flush(() => {
        Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
        textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
      });
    };

    // Turn 1 succeeds and reveals the header "新对话" button.
    await setDraft("第一轮问题");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.ok(dom.document.querySelector('[data-testid="agent-companion-new-chat"]'), "active conversation exposes New Chat button");

    // Turn 2 hits conversation_scope_changed: no duplicate error bubble or red footer; inline guidance card offers Start New Chat.
    await setDraft("输出双语重构方案");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(dom.document.querySelectorAll(".agent-companion-chat-message").length, 2, "failed turn is rolled back instead of stacking error bubbles");
    assert.equal(dom.document.querySelector(".agent-companion-chat-error"), null, "no duplicate footer error text");
    assert.equal(textarea.value, "输出双语重构方案", "draft stays intact in composer");

    const guidanceBanner = dom.document.querySelector<HTMLElement>('.agent-companion-issue-banner[data-task-guidance="conversation_scope_changed"]');
    assert.ok(guidanceBanner, "plain-language guidance card renders for scope change");
    assert.match(guidanceBanner.textContent ?? "", /简历授权或内容已变动，请开启新对话/);

    // Clicking "开启新对话（保留草稿）" archives old history, preserves draft, and lets the next send start fresh with 1 message.
    const startNewBtn = [...guidanceBanner.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("开启新对话"))!;
    await flush(() => startNewBtn.click());
    assert.equal(dom.document.querySelector(".agent-companion-issue-banner"), null);
    assert.equal(dom.document.querySelectorAll(".agent-companion-chat-message").length, 0);
    assert.equal(textarea.value, "输出双语重构方案", "draft survives Start New Chat");

    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(receivedLengths.at(-1), 1, "new chat sends a clean fresh message list without stale prior turns");
    assert.match(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /已在新对话中顺利生成双语重构方案/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentCompanion translates HTTP 503 into plain-language busy guidance with one-click retry and switch-model actions", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const repo = createMemoryAgentRepository();
  const doc = createInitialDocument("2026-12-06T09:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  let attempt = 0;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(
            BetterMeAgentProvider,
            { workspaceKey: "provider-503-ux-test", repository: repo },
            h(
              AgentSidebarProvider,
              null,
              h(AgentCompanion, {
                workspaceKey: "provider-503-ux-test",
                llmConfig: {
                  provider: "gemini",
                  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
                  apiKey: "fixture-key",
                  model: "gemini-4-hydrogen",
                  temperature: 0.3,
                },
                resume,
                factBase: doc.factBase,
                resumeView: view,
                document: doc,
                onOpenWorkspace: () => {},
                onOpenAiConfig: () => {},
                sendChat: async () => {
                  attempt += 1;
                  if (attempt === 1) {
                    throw new FreeChatTaskError("模型服务商当前过载或暂时不可用（HTTP 503）", "model_provider_503");
                  }
                  return {
                    id: "reply-after-503-retry",
                    role: "assistant",
                    content: "重试成功，已拿到完整回复。",
                    createdAt: "2026-12-06T09:01:00.000Z",
                  };
                },
              }),
            ),
          ),
        ),
      );
    });

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "请帮我优化经历要点");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());

    const banner = dom.document.querySelector<HTMLElement>('.agent-companion-issue-banner[data-task-guidance="model_provider_503"]');
    assert.ok(banner, "503 error renders friendly inline guidance card");
    assert.ok(banner.className.includes("is-warning"), "transient 503 uses calm warning tone rather than harsh danger");
    assert.match(banner.textContent ?? "", /模型服务商暂时繁忙，稍等几秒再试/);
    assert.match(banner.textContent ?? "", /服务波动 · 503/);
    assert.match(banner.textContent ?? "", /切换模型/);
    assert.equal(textarea.value, "请帮我优化经历要点", "draft stays preserved after 503");

    const retryBtn = [...banner.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("再试一次"))!;
    assert.ok(retryBtn, "503 guidance offers one-click retry");
    await flush(() => retryBtn.click());

    assert.equal(attempt, 2, "clicking 再试一次 resends the preserved draft");
    assert.equal(dom.document.querySelector(".agent-companion-issue-banner"), null, "banner clears after successful retry");
    assert.match(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /重试成功，已拿到完整回复/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentCompanion renders resume_share_request card (and synthesized fallback), approves in-place, and auto-continues without losing prior turns", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const repo = createMemoryAgentRepository();
  const doc = createInitialDocument("2026-12-06T09:15:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const requests: Array<{ messages: Array<{ role: string; content: string }>; context?: unknown; allowContextUpdate?: boolean }> = [];

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(
            BetterMeAgentProvider,
            { workspaceKey: "resume-share-request-card-test", repository: repo },
            h(
              AgentSidebarProvider,
              null,
              h(AgentCompanion, {
                workspaceKey: "resume-share-request-card-test",
                llmConfig: {
                  provider: "gemini",
                  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
                  apiKey: "fixture-key",
                  model: "gemini-4-hydrogen",
                  temperature: 0.3,
                },
                resume,
                factBase: doc.factBase,
                resumeView: view,
                document: doc,
                onOpenWorkspace: () => {},
                onOpenAiConfig: () => {},
                sendChat: async (params) => {
                  requests.push({
                    messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
                    context: params.context,
                    allowContextUpdate: params.allowContextUpdate,
                  });
                  if (requests.length === 1) {
                    return {
                      id: "reply-ask-resume",
                      role: "assistant",
                      content: "目前对话中还没有你的简历内容和技术栈清单，请先把简历发给我。",
                      createdAt: "2026-12-06T09:16:00.000Z",
                    };
                  }
                  return {
                    id: "reply-with-resume",
                    role: "assistant",
                    content: "已读取你刚刚授权的脱敏简历，现在基于全栈工程师目标为你生成结果。",
                    createdAt: "2026-12-06T09:17:00.000Z",
                  };
                },
              }),
            ),
          ),
        ),
      );
    });

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "请帮我基于简历和全栈目标设计 3D 徽章");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());

    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.context, undefined);
    const skipTypingBtn = dom.document.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing");
    if (skipTypingBtn) await flush(() => skipTypingBtn.click());
    const shareCard = dom.document.querySelector<HTMLElement>('[data-testid="resume-share-request-card"]');
    assert.ok(shareCard, "missing-resume reply synthesizes a 1-click resume_share_request card");
    const approveBtn = shareCard.querySelector<HTMLButtonElement>('[data-testid="approve-resume-share-request"]')!;
    assert.ok(approveBtn);

    await flush(() => approveBtn.click());

    assert.equal(requests.length, 2, "clicking approve automatically dispatches the follow-up turn");
    assert.equal(requests[1]?.allowContextUpdate, true);
    assert.ok((requests[1]?.context as { resumeSummary?: unknown })?.resumeSummary, "follow-up turn includes redacted resumeSummary");
    assert.equal(requests[1]?.messages.length, 3, "all prior turns remain preserved in the same conversation");
    assert.equal(
      dom.document.querySelector<HTMLButtonElement>('[aria-label="已授权 Agent 读取简历字段"]')?.getAttribute("aria-pressed"),
      "true",
    );
    assert.match(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /已读取你刚刚授权的脱敏简历/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("Companion replaces a legacy local chart caption with an explicit recovery control", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const doc = createInitialDocument("2026-12-08T00:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const calls: string[] = [];
  const ask = "根据我的简历生成技能雷达图";
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: "synthetic-local-visual-recovery",
        resume, factBase: doc.factBase, resumeView: view,
        llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "fixture", model: "synthetic-local", temperature: 0 },
        onOpenWorkspace: () => {},
        onOpenAiConfig: () => {},
        sendChat: async request => {
          calls.push(request.messages.at(-1)?.content ?? "");
          return {
            id: `legacy-local-reply-${calls.length}`,
            role: "assistant",
            content: calls.length === 1 ? JSON.stringify({
              type: "visual_artifact", title: "合成图表",
              chart: { kind: "radar", metric: "resume_evidence_count", axes: [{ label: "合成技能", evidenceIds: ["unissued-1"] }] },
            }) : "已收到重新生成请求",
            meta: { source: "agent-host", provider: "ollama", providerLabel: "Ollama", model: "synthetic-local", status: "ready", observedAt: "2026-12-08T00:00:00.000Z" },
          };
        },
      })))));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 读取简历字段"]')!.click());
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, ask);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    const legacy = dom.document.querySelector('[data-testid="agent-unverified-visual-reply"]');
    assert.ok(legacy);
    assert.match(legacy.textContent ?? "", /证据未通过宿主核对/);
    assert.equal(legacy.querySelector("svg"), null);
    assert.equal(legacy.querySelector("details")?.hasAttribute("open"), false);
    assert.deepEqual(calls, [ask]);
    await flush(() => legacy.querySelector("button")!.click());
    assert.equal(calls.length, 2);
    assert.match(calls[1]!, /只使用当前已授权简历的证据编号/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("Sidebar Agent chat groups heading actions, renders compact context hint and 4-segment stepper progress, and keeps CSS contracts", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const doc = createInitialDocument("2026-12-09T00:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: "sidebar-polish-contract",
        resume, factBase: doc.factBase, resumeView: view,
        llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "fixture", model: "synthetic-local", temperature: 0 },
        onOpenWorkspace: () => {},
        onOpenAiConfig: () => {},
      })))));

    assert.ok(dom.document.querySelector(".agent-companion-chat-heading-threads"), "threads control group must exist");
    assert.ok(dom.document.querySelector(".agent-companion-chat-heading-utils"), "utils control group must exist");
    assert.ok(dom.document.querySelector(".agent-companion-open-inline"), "inline workbench button must remain inside utils group");
    assert.equal(dom.document.querySelectorAll(".agent-workflow-progress i").length, 0, "free dialogue does not render resume workflow by default");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-workflow-toggle"]')!.click());
    assert.equal(dom.document.querySelectorAll(".agent-workflow-progress i").length, 4, "explicit workflow opt-in renders 4 progress segments");

    await flush(() => root.render(h(ContextLengthHintBar, {
      messagesCount: 18,
      threadKey: "t-hint",
      isDark: false,
      onStartNewThread: () => {},
      t: (zh) => zh,
    })));
    const hint = dom.document.querySelector('[data-testid="context-length-hint-bar"]');
    assert.ok(hint?.classList.contains("agent-context-hint"), "context hint uses semantic card class");
    assert.ok(hint?.querySelector(".agent-context-hint-cta"));
    assert.ok(hint?.querySelector(".agent-context-hint-dismiss"));

    const compDir = resolve(import.meta.dirname, "../src/components");
    const companionCss = readFileSync(resolve(compDir, "agent-companion.css"), "utf8");
    const stepperCss = readFileSync(resolve(compDir, "agent-workspace/proactive-intake.css"), "utf8");
    assert.match(companionCss, /@container companion-chat \(max-width: 390px\)/);
    assert.match(companionCss, /@container companion-chat \(max-width: 380px\)/);
    assert.match(companionCss, /max-width:\s*calc\(100% - 92px\)/);
    assert.match(stepperCss, /\.agent-workflow-progress\s*\{/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentSidebar hides floating pet dock when open and empty welcome state renders icons on all guided cards", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  const doc = createInitialDocument("2026-12-09T01:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  dom.document.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light", agentPetDisplay: "follow-agent" } },
      h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: "sidebar-mascot-overlap-guard",
        resume, factBase: doc.factBase, resumeView: view,
        llmConfig: { provider: "gemini", baseUrl: "https://example.invalid/v1", apiKey: "fixture", model: "gemini-3.1-flash-lite-preview", temperature: 0 },
        onOpenWorkspace: () => {},
        onOpenAiConfig: () => {},
        onOpenJobSearch: () => {},
      })))));

    const openBtn = dom.document.querySelector<HTMLButtonElement>(".agent-sidebar-launcher");
    assert.ok(openBtn, "floating pet launcher renders while sidebar is closed");
    assert.equal(dom.document.querySelector(".agent-pet-dock")?.hasAttribute("hidden"), false);

    await flush(() => openBtn.click());
    assert.equal(dom.document.querySelector(".agent-pet-dock")?.hasAttribute("hidden"), true, "floating mascot must hide when Agent sidebar opens so Send button stays unobstructed");

    const guideButtons = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-companion-chat-guides button")];
    assert.equal(guideButtons.length, 5, "renders 4 guided cards + 1 wide job search card");
    for (const btn of guideButtons) {
      assert.ok(btn.querySelector("svg"), `guide card "${btn.textContent}" should include an icon`);
    }
  } finally {
    await flush(() => root.unmount());
  }
});

test("review blocks unbound or incomplete projects and lets the user fill confirmed facts before saving", async () => {
  const { ResumeRefactorCanvas } = await import("../src/components/agent-workspace/ResumeRefactorCanvas");
  const { bindRefactorDraft } = await import("../src/lib/refactor-plan-source");
  const { getResumeRefactorReviewPlan } = await import("../src/services/agent-client");
  const doc = createInitialDocument("2026-12-15T00:00:00.000Z");
  const projectEvidence = { id: "test", name: "测试项目", relativePath: "demo", detectedStack: [], sourceVerified: true, sourceFileCount: 1 };
  const { createResumeAgentContext } = await import("../src/lib/resume-agent-context");
  const reply = bindRefactorDraft(bindResumeProposalSources({ id: "test", role: "assistant", content: "test", actions: [{
    type: "resume_refactor_plan", title: "审核", modules: [{
      id: "add", sectionLabel: "待确认项目", proposedZh: "合成测试要点", rationale: "测试",
      sourceVerified: true, newAddition: { kind: "new_project", sourceProjectId: "test", projectTitleZh: "测试项目" },
    }],
  }] }, createResumeAgentContext(doc.factBase, doc.resumeViews[0]!), [projectEvidence]), doc);
  const plan = getResumeRefactorReviewPlan(reply.actions![0]!)!;
  const saved: (typeof doc)[] = [];
  dom.document.body.innerHTML = '<div id="review"></div>';
  const root = createRoot(dom.document.getElementById("review")! as unknown as Element);
  const render = (bound: boolean, granted = true) => flush(() => root.render(h(ResumeRefactorCanvas, {
    mountedProjects: granted ? [projectEvidence] : [],
    doc, plan: bound ? plan : { ...plan, refactorBinding: undefined }, isDark: false, t: zh => zh,
    copiedId: null, onClose: () => {}, onCopy: () => {}, onApplyDocument: (candidate, _label, source) => {
      assert.equal(source, doc, "the save callback needs the exact document used for preview");
      saved.push(candidate);
      return true;
    },
  })));
  const apply = () => dom.document.querySelector<HTMLButtonElement>('[data-testid="apply-bilingual-refactor-btn"]')!;
  try {
    await render(false);
    assert.ok(apply().disabled);
    assert.match(dom.document.body.textContent!, /重新生成/);
    await render(true, false);
    assert.ok(apply().disabled);
    assert.match(dom.document.body.textContent!, /来源未经核验/);
    await render(true);
    assert.ok(apply().disabled);
    assert.equal(dom.document.querySelectorAll('[data-testid="forensic-deliverables-bar"] button:disabled').length, 4);
    for (const [key, value] of [["roleTitleZh", "后端开发"], ["periodStart", "2024-03"], ["periodEnd", "2025-01"]]) {
      const input = dom.document.querySelector<HTMLInputElement>('input[name="' + key + '"]')!;
      assert.equal(input.value, "");
      await flush(() => {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new dom.Event("input", { bubbles: true }));
      });
    }
    await flush();
    assert.ok(apply().disabled, "a repository cannot certify personal contribution");
    await flush(() => dom.document.querySelector<HTMLInputElement>('input[name="confirm-contribution"]')!.click());
    assert.equal(apply().disabled, false, dom.document.body.textContent ?? "");
    assert.equal(dom.document.querySelectorAll('[data-testid="ats-text-check"]').length, 2);
    await flush(() => apply().click());
    assert.equal(saved.length, 1);
    const project = saved[0]!.factBase.experiences.find(e => e.projectName?.zh === "测试项目")!;
    assert.deepEqual([project.title.zh, project.start, project.end], ["后端开发", "2024-03", "2025-01"]);
    assert.ok(apply().disabled);
    assert.equal(doc.factBase.experiences.some(e => e.id === project.id), false);
  } finally {
    await flush(() => root.unmount());
  }
});

test("reopening a saved Agent turn shows live execution and does not replace a draft", async t => {
  const { useCompanionStorageAndTasks } = await import("../src/components/agent-workspace/useCompanionStorageAndTasks");
  const { useAgentTaskRuntime } = await import("../src/lib/agent-task-runtime");
  const { useAgentRouting } = await import("../src/lib/agent-routing");
  const { activatePrincipal } = await import("../src/lib/identity");
  const { defaultFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
  const { FREE_CHAT_DEFAULT_BUDGET, FreeChatTaskSchema } = await import("@better-me/agent-contracts");
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const scope = "durable-renderer-fixture";
  const id = "ct_" + "a".repeat(32);
  const now = new Date().toISOString();
  const user = { id: "original-u1", role: "user" as const, content: "原任务" };
  const saved = FreeChatTaskSchema.parse({
    id, ownerId, kind: "free_chat", workspaceKey: "companion:" + scope, rootScopeKey: scope,
    objective: user.content, status: "running", revision: 1, createdAt: now, updatedAt: now,
    sourceFingerprint: "synthetic", turn: 1, events: [], budget: FREE_CHAT_DEFAULT_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, runtimeBinding: { id: "synthetic", label: "fixture", location: "local" },
    conversation: { messages: [user] },
  });
  const reply = { id: "resume-reply", role: "assistant" as const, content: "后台续跑的结果" };
  const end = Promise.withResolvers<void>();
  const attached = t.mock.method(defaultFreeChatTaskClient, "reattach", async (request: Parameters<typeof defaultFreeChatTaskClient.reattach>[0]) => {
    assert.equal(request.messageId, user.id);
    request.onTask?.(saved);
    request.onExecutionEvent?.({ type: "phase", taskId: id, seq: 1, timestamp: now, phase: "thinking" });
    await end.promise;
    return { ...saved, revision: 2, status: "awaiting_answer" as const, reply, conversation: { messages: [user, reply] } };
  });
  const repo = createMemoryAgentRepository();
  const llmConfig = { provider: "ollama" as const, baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "fixture", temperature: 0 };
  const noop = () => {};
  const translated = (zh: string) => zh;
  function Probe() {
    const [messages, setChatMessages] = React.useState<ChatMessage[]>([user]);
    const routing = useAgentRouting();
    const taskRuntime = useAgentTaskRuntime(llmConfig);
    const state = useCompanionStorageAndTasks({
      workspaceKey: scope, latestMessageId: messages.at(-1)?.id, llmConfig, open: true, routing, taskRuntime,
      setChatMessages, setChatDraft: noop, setChatNotice: noop, setChatError: noop, t: translated,
    });
    return h("section", null,
      h("output", { id: "reopen-activity" }, state.recoveringReply ? state.recoveryExecutionState?.phase : "settled"),
      h("span", { id: "reopen-output" }, messages.at(-1)?.content),
      h("output",{id:"reopen-host-history"},state.syncedTaskHistoryRef.current?.messages.map(message=>message.id).join(",")),
      h("input", { defaultValue: "未发送的新草稿" }),
    );
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  activatePrincipal({ id: ownerId, username: "fixture", displayName: "Fixture" });
  dom.document.body.innerHTML = '<div id="reopen-fixture"></div>';
  const root = createRoot(dom.document.querySelector("#reopen-fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, null,
      h(BetterMeAgentProvider, { workspaceKey: scope, repository: repo }, h(Probe)))));
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
    assert.equal(attached.mock.callCount(), 1);
    assert.equal(dom.document.querySelector("#reopen-activity")?.textContent, "thinking");
    await flush(() => end.resolve());
    assert.equal(dom.document.querySelector("#reopen-output")?.textContent, reply.content);
    assert.equal(dom.document.querySelector("#reopen-host-history")?.textContent, user.id+","+reply.id,"reopened next turn reuses authoritative Host history, not interrupted local ledger");
    assert.equal(dom.document.querySelector("input")?.value, "未发送的新草稿");
  } finally {
    end.resolve();
    await flush(() => root.unmount());
    activatePrincipal(undefined);
    globalThis.fetch = previousFetch;
  }
});

test("active foreground submit owns the turn and suppresses reopen observer until it settles", async t => {
  const { useCompanionStorageAndTasks } = await import("../src/components/agent-workspace/useCompanionStorageAndTasks");
  const { useAgentTaskRuntime } = await import("../src/lib/agent-task-runtime");
  const { useAgentRouting } = await import("../src/lib/agent-routing");
  const { activatePrincipal } = await import("../src/lib/identity");
  const { defaultFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
  const { FREE_CHAT_DEFAULT_BUDGET, FreeChatTaskSchema } = await import("@better-me/agent-contracts");
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const scope = "durable-renderer-fixture";
  const id = "ct_" + "a".repeat(32);
  const now = new Date().toISOString();
  const user = { id: "original-u1", role: "user" as const, content: "原任务" };
  const saved = FreeChatTaskSchema.parse({
    id, ownerId, kind: "free_chat", workspaceKey: "companion:" + scope, rootScopeKey: scope,
    objective: user.content, status: "running", revision: 1, createdAt: now, updatedAt: now,
    sourceFingerprint: "synthetic", turn: 1, events: [], budget: FREE_CHAT_DEFAULT_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, runtimeBinding: { id: "synthetic", label: "fixture", location: "local" },
    conversation: { messages: [user] },
  });
  const reply = { id: "resume-reply", role: "assistant" as const, content: "后台续跑的结果" };
  const end = Promise.withResolvers<void>();
  const attached = t.mock.method(defaultFreeChatTaskClient, "reattach", async (request: Parameters<typeof defaultFreeChatTaskClient.reattach>[0]) => {
    assert.equal(request.messageId, user.id);
    request.onTask?.(saved);
    request.onExecutionEvent?.({ type: "phase", taskId: id, seq: 1, timestamp: now, phase: "thinking" });
    await end.promise;
    return { ...saved, revision: 2, status: "awaiting_answer" as const, reply, conversation: { messages: [user, reply] } };
  });
  const repo = createMemoryAgentRepository();
  const llmConfig = { provider: "ollama" as const, baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "fixture", temperature: 0 };
  const noop = () => {};
  const translated = (zh: string) => zh;
  function Probe() {
    const [messages, setChatMessages] = React.useState<ChatMessage[]>([user]);
    const routing = useAgentRouting();
    const taskRuntime = useAgentTaskRuntime(llmConfig);
    const state = useCompanionStorageAndTasks({
      workspaceKey: scope, latestMessageId: messages.at(-1)?.id, llmConfig, open: true, routing, taskRuntime,
      setChatMessages, setChatDraft: noop, setChatNotice: noop, setChatError: noop, t: translated,
    });
    state.activeSubmissionRef.current = new AbortController();
    return h("section", null,
      h("output", { id: "reopen-activity" }, state.recoveringReply ? state.recoveryExecutionState?.phase : "settled"),
      h("span", { id: "reopen-output" }, messages.at(-1)?.content),
      h("input", { defaultValue: "未发送的新草稿" }),
    );
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  activatePrincipal({ id: ownerId, username: "fixture", displayName: "Fixture" });
  dom.document.body.innerHTML = '<div id="reopen-fixture"></div>';
  const root = createRoot(dom.document.querySelector("#reopen-fixture")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, null,
      h(BetterMeAgentProvider, { workspaceKey: scope, repository: repo }, h(Probe)))));
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
    assert.equal(attached.mock.callCount(), 0, "foreground submit already owns reply delivery");
    assert.equal(dom.document.querySelector("#reopen-activity")?.textContent, "settled");
    assert.equal(dom.document.querySelector("#reopen-output")?.textContent, user.content);
    assert.equal(dom.document.querySelector("input")?.value, "未发送的新草稿");
  } finally {
    end.resolve();
    await flush(() => root.unmount());
    activatePrincipal(undefined);
    globalThis.fetch = previousFetch;
  }
});

test("a lost Host observation preserves the submitted input and exposes only reconnect/pause, not a new send", async () => {
  const {FREE_CHAT_DEFAULT_BUDGET,FreeChatTaskSchema}=await import("@better-me/agent-contracts");
  const {RecoveryMessageSchema}=await import("../src/lib/advisor-recovery");
  const {chatMessagesForRequest}=await import("../src/services/agent-client");
  const id="ct_"+"f".repeat(32);
  globalThis.fetch=async()=>Response.json({runtimes:[]});
  const repo=createMemoryAgentRepository(),doc=createInitialDocument("2026-12-06T09:00:00.000Z"),view=doc.resumeViews[0]!;
  let calls=0;
  dom.document.body.innerHTML='<div id="observation-fixture"></div>';
  const root=createRoot(dom.document.querySelector("#observation-fixture")! as unknown as Element);
  try{
    await flush(()=>root.render(h(UiPreferencesProvider,{initialPreferences:{locale:"zh",theme:"light"}},
      h(BetterMeAgentProvider,{workspaceKey:"observation-lost-ux",repository:repo},
        h(AgentSidebarProvider,null,h(AgentCompanion,{
          workspaceKey:"observation-lost-ux",llmConfig:{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",apiKey:"",model:"fixture",temperature:0.3},
          resume:projectResume(doc.factBase,view),factBase:doc.factBase,resumeView:view,document:doc,onOpenWorkspace:()=>{},onOpenAiConfig:()=>{},
          sendChat:async(params:AgentChatRequest)=>{
            calls++;
            const now=new Date().toISOString();
            params.onTask?.(FreeChatTaskSchema.parse({id,ownerId:"11111111-1111-4111-8111-111111111111",kind:"free_chat",workspaceKey:params.workspaceKey,rootScopeKey:params.rootScopeKey,
              objective:"隔离任务",status:"running",revision:1,createdAt:now,updatedAt:now,sourceFingerprint:"synthetic",turn:1,events:[],budget:FREE_CHAT_DEFAULT_BUDGET,
              usage:{modelCalls:1,toolCalls:0,activeMs:20},runtimeBinding:{id:"synthetic",label:"fixture",location:"local"},conversation:{messages:params.messages}}));
            throw new FreeChatTaskError("连接暂失","task_observation_lost",id);
          },
        }))
      )
    )));
    const textarea=dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(()=>{Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"隔离已提交的原问题");textarea.dispatchEvent(new dom.Event("input",{bubbles:true}));});
    await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    const banner=dom.document.querySelector('[data-task-guidance="task_observation_lost"]');
    assert.ok(banner);assert.match(banner.textContent??"",/重新连接原任务/);assert.match(banner.textContent??"",/暂停原任务/);
    assert.doesNotMatch(banner.textContent??"",/再试一次/);
    assert.equal(textarea.value,"","already submitted text must not become retry draft");
    assert.match(dom.document.body.textContent??"",/隔离已提交的原问题/);
    const persisted=RecoveryMessageSchema.parse({id:"original",role:"user",content:"原问题",hostTaskId:id});
    assert.equal(persisted.hostTaskId,id);
    assert.equal(chatMessagesForRequest([persisted])[0]!.hostTaskId,undefined,"receipt is UI-only, not prompt data");
    await flush(()=>{Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"误发送第二次");textarea.dispatchEvent(new dom.Event("input",{bubbles:true}));});
    assert.equal(dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.disabled,true);
    assert.equal(calls,1);
  }finally{await flush(()=>root.unmount());globalThis.fetch=originalFetch;}
});

test("reload after a CAS conflict reattaches the acknowledged Host turn without resending or overwriting the other window", async t => {
  const {useCompanionStorageAndTasks}=await import("../src/components/agent-workspace/useCompanionStorageAndTasks");
  const {useBetterMeAgent}=await import("../src/lib/betterme-agent/react");
  const {useAgentTaskRuntime}=await import("../src/lib/agent-task-runtime");
  const {useAgentRouting}=await import("../src/lib/agent-routing");
  const {activatePrincipal}=await import("../src/lib/identity");
  const {defaultFreeChatTaskClient}=await import("../src/services/free-chat-task-client");
  const {FREE_CHAT_DEFAULT_BUDGET,FreeChatTaskSchema,freeChatAgUiProjection}=await import("@better-me/agent-contracts");
  const ownerId="11111111-1111-4111-8111-111111111111",scope="cas-host-recovery-fixture",taskId="ct_"+"d".repeat(32),now=new Date().toISOString();
  const user={id:"accepted-user",role:"user" as const,content:"虚构稀释实验"};
  const reply={id:"authoritative-host-reply",role:"assistant" as const,content:"后台已完成，浓度40g/L"};
  const task=FreeChatTaskSchema.parse({id:taskId,ownerId,kind:"free_chat",workspaceKey:"companion:"+scope,rootScopeKey:scope,objective:user.content,status:"running",revision:1,createdAt:now,updatedAt:now,sourceFingerprint:"synthetic",turn:1,events:[],budget:FREE_CHAT_DEFAULT_BUDGET,usage:{modelCalls:1,toolCalls:0,activeMs:1},runtimeBinding:{id:"synthetic",label:"fixture",location:"local"},conversation:{messages:[user]}});
  const done={...task,revision:2,status:"awaiting_answer" as const,reply,conversation:{messages:[user,reply]}};
  const repo=createMemoryAgentRepository();
  let hostDone=false, oldObserverAborted=false, sends=0;
  const recap=Promise.withResolvers<void>();let terminalObserver: AbortSignal | undefined;
  const attached=t.mock.method(defaultFreeChatTaskClient,"reattach",async(request:Parameters<typeof defaultFreeChatTaskClient.reattach>[0])=>{
    if(request.messageId!==user.id)return;
    assert.equal(request.taskId,taskId);assert.equal(request.workspaceKey,"companion:"+scope);assert.equal(request.rootScopeKey,scope);
    if(hostDone){
      terminalObserver=request.signal;
      request.onAgUiState?.(freeChatAgUiProjection(done));
      // The real client reads a saved terminal execution recap before it
      // returns the authoritative reply. Progress may rerender the UI meanwhile.
      await recap.promise;
      request.signal?.throwIfAborted();
      request.onTask?.(done);return done;
    }
    request.onTask?.(task);
    await new Promise<void>(resolve=>request.signal?.addEventListener("abort",()=>{oldObserverAborted=true;resolve();},{once:true}));
    return;
  });
  const llmConfig={provider:"ollama" as const,baseUrl:"http://127.0.0.1:11434/v1",apiKey:"",model:"fixture",temperature:0};
  const noop=()=>{};const translated=(zh:string)=>zh;
  let conflict:()=>void=()=>{};let reload:()=>Promise<void>=async()=>{};
  function Probe(){
    const {agent}=useBetterMeAgent();
    const [messages,setChatMessages]=React.useState<ChatMessage[]>([{...user,hostTaskId:taskId}]);
    const state=useCompanionStorageAndTasks({workspaceKey:scope,latestMessageId:messages.at(-1)?.id,latestHostTaskId:messages.at(-1)?.hostTaskId,llmConfig,open:true,routing:useAgentRouting(),taskRuntime:useAgentTaskRuntime(llmConfig),setChatMessages,setChatDraft:noop,setChatError:noop,setChatNotice:()=>{},t:translated});
    conflict=()=>agent?.record({id:"local-conflicting-write",origin:"growth",role:"user",text:"本地冲突写入"});
    reload=state.handleReloadAgentRecords;
    return h("section",null,h("output",{id:"cas-status"},state.agentStorageAlert?.kind??"ready"),h("output",{id:"cas-messages"},messages.map(m=>m.id).join(",")),h("output",{id:"cas-history"},state.syncedTaskHistoryRef.current?.messages.map(m=>m.id).join(",")),h("input",{defaultValue:"未发送的新草稿"}));
  }
  const previousFetch=globalThis.fetch;globalThis.fetch=async(input,init)=>{if(init?.method==="POST")sends++;return Response.json({runtimes:[]});};
  const previousConfirm=dom.window.confirm;dom.window.confirm=()=>true;
  activatePrincipal({id:ownerId,username:"fixture",displayName:"Fixture"});
  dom.document.body.innerHTML='<div id="cas-host-fixture"></div>';const root=createRoot(dom.document.querySelector("#cas-host-fixture")! as unknown as Element);
  try{
    await flush(()=>root.render(h(UiPreferencesProvider,null,h(BetterMeAgentProvider,{workspaceKey:scope,repository:repo},h(Probe)))));
    await React.act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
    assert.equal(attached.mock.callCount(),1);
    assert.equal(oldObserverAborted,false,"ordinary progress render must not interrupt the original GET observer");
    const base=await repo.load(scope)??emptyAgentState(scope),revision=base.revision;
    await repo.save({...base,revision:revision+1,messages:[...base.messages,{id:"other-window-winning-record",origin:"companion",role:"user",text:"另一窗口胜出记录",at:now,memoryIds:[]}]},revision);
    await flush(()=>conflict());
    assert.equal(dom.document.querySelector("#cas-status")?.textContent,"conflict");
    assert.equal(oldObserverAborted,true);
    hostDone=true;
    await React.act(async()=>{await reload();await new Promise(resolve=>setTimeout(resolve,350));});
    await React.act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
    assert.ok(terminalObserver,"the terminal snapshot starts a recap read");
    assert.equal(terminalObserver.aborted,false,"rendering terminal progress must not abort a pending authoritative reply");
    await flush(()=>recap.resolve());
    assert.equal(dom.document.querySelector("#cas-status")?.textContent,"ready");
    assert.ok(attached.mock.calls.filter(call=>call.arguments[0].messageId===user.id).length>=2,"reload must explicitly re-read acknowledged original Host task");
    assert.equal(dom.document.querySelector("#cas-messages")?.textContent,user.id+","+reply.id);
    assert.equal(dom.document.querySelector("#cas-history")?.textContent,user.id+","+reply.id);
    assert.equal(dom.document.querySelector("input")?.value,"未发送的新草稿");
    assert.equal(sends,0,"recovery performs no POST/model resubmit");
    assert.ok((await repo.load(scope))?.messages.some(m=>m.id==="other-window-winning-record"));
    const winning=await repo.load(scope);assert.ok(winning);
    await repo.save({...winning,revision:winning.revision+1,messages:[...winning.messages,{id:"second-window-winning-record",origin:"growth",role:"user",text:"第二次窗口冲突",at:now,memoryIds:[]}]},winning.revision);
    await flush(()=>conflict());
    assert.equal(dom.document.querySelector("#cas-status")?.textContent,"conflict");
    await React.act(async()=>{await reload();await new Promise(resolve=>setTimeout(resolve,350));});
    assert.equal(dom.document.querySelector("#cas-status")?.textContent,"ready");
    assert.equal(dom.document.querySelector("#cas-messages")?.textContent?.split(reply.id).length,2,"repeated reload cannot duplicate committed reply");
    assert.equal(sends,0);
    assert.ok((await repo.load(scope))?.messages.some(m=>m.id==="second-window-winning-record"));
  }finally{
    recap.resolve();await flush(()=>root.unmount());activatePrincipal(undefined);globalThis.fetch=previousFetch;dom.window.confirm=previousConfirm;
  }
});

test("Companion +New chat explicitly reconciles a stale window before clearing visible messages", async t => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const { defaultFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
  const ownerId = "33333333-3333-4333-8333-333333333333", scope = "companion-new-thread-cas";
  const key = `betterme.owner.v1:${ownerId}:betterme.recovery.v1:companion:${scope}`;
  const state = (id: string, draft: string) => CompanionRecoverySchema.parse({
    messages: [{ id: id + "-u", role: "user", content: "合成任务" }, { id: id + "-r", role: "assistant", content: `已完成：${id}` }],
    draft, references: [], attachments: [], prompt: "", pending: false, activeThreadId: id, threads: [],
  });
  const local = state("th_local", "原页未发送草稿"), other = state("th_other", "另一窗口未发送草稿");
  const envelope = (value: ReturnType<typeof state>) => JSON.stringify({ version: 1, value });
  activatePrincipal({ id: ownerId, username: "fixture", displayName: "Fixture" });
  dom.localStorage.setItem(key, envelope(local));
  t.mock.method(defaultFreeChatTaskClient, "reattach", async () => undefined);
  const previousFetch = globalThis.fetch; let posts = 0, sends = 0;
  globalThis.fetch = async (_input, init) => { if (init?.method === "POST") posts++; return Response.json({ runtimes: [] }); };
  const repo = createMemoryAgentRepository();
  dom.document.body.innerHTML = '<div id="companion-new-thread-cas"></div>';
  const root = createRoot(dom.document.getElementById("companion-new-thread-cas")! as unknown as Element);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(BetterMeAgentProvider, { workspaceKey: scope, repository: repo }, h(AgentSidebarProvider, null, h(AgentCompanion, {
        workspaceKey: scope, llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 },
        onOpenWorkspace: () => {}, onOpenAiConfig: () => {}, sendChat: async () => { sends++; return { id: "unexpected", role: "assistant", content: "不得发送" }; },
      }))))));
    assert.match(dom.document.body.textContent ?? "", /已完成：th_local/);
    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    dom.localStorage.setItem(key, envelope(other));
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "本窗 staged 草稿");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    assert.equal(dom.localStorage.getItem(key), envelope(other));
    assert.match(dom.document.body.textContent ?? "", /另一窗口/);
    const button = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-new-chat"]')!;
    assert.ok(button && !button.disabled);
    await flush(() => button.click());
    assert.doesNotMatch(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /已完成：th_local/);
    assert.match(dom.document.body.textContent ?? "", /已开启新对话/);
    assert.equal(textarea.value, "本窗 staged 草稿");
    const committed = CompanionRecoverySchema.parse(JSON.parse(dom.localStorage.getItem(key)!).value);
    assert.deepEqual(committed.messages, []);
    assert.equal(committed.threads.find(thread => thread.id === "th_local")?.inputMessage, "本窗 staged 草稿");
    assert.equal(committed.threads.find(thread => thread.id === "th_other")?.inputMessage, other.draft);
    assert.equal(posts, 0); assert.equal(sends, 0);
  } finally { await flush(() => root.unmount()); activatePrincipal(undefined); globalThis.fetch = previousFetch; dom.localStorage.removeItem(key); }
});
