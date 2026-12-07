import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { Window } from "happy-dom";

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
const { FreeChatTaskError } = await import("../src/services/free-chat-task-client");
const { AgentSidebarProvider } = await import("../src/components/AgentSidebar");
const { AgentCompanion } = await import("../src/components/AgentCompanion");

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

test("AgentCompanion slims chrome, keeps composer 2-row, fixes Step 2 state, and enforces explicit consent on Step 3", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    return Response.json({ data: [{ id: "gemini-4-hydrogen" }] });
  }) as typeof fetch;

  const doc = createInitialDocument("2026-12-06T07:00:00.000Z");
  const view = doc.resumeViews[0]!;
  const resume = projectResume(doc.factBase, view);
  const sentCalls: Array<{ message: string; authorizeResumeShare?: boolean }> = [];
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
                sentCalls.push({ message: params.messages.at(-1)?.content ?? "" });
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

    // 3. Stepper shows honest Step 2 label before scan & supports collapsing cleanly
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
    assert.equal(dom.document.querySelector(".agent-companion-chat-empty"), null, "active conversation hides empty state and starter cards");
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
