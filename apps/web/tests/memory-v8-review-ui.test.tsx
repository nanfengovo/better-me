import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import type { MemoryReviewCommand, MemorySkillCommand, MemorySkillView } from "@better-me/agent-contracts";

test("knowledge review displays verified source pairs, activates explicitly and rebuilds only the chosen project", async () => {
  const dom = new Window({ url: "https://memory-fixture.invalid" });
  const React = await import("react");
  const globals = { React, window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    localStorage: dom.localStorage, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => { throw Error("No external requests allowed in memory review"); } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { createRoot } = await import("react-dom/client");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { MemoryMaintenancePanel } = await import("../src/components/MemoryMaintenancePanel");
  const { defaultCareerTaskClient } = await import("../src/services/career-task-client");
  const root = createRoot(dom.document.body as unknown as HTMLElement);
  const target = { workspaceKey: "work", resumeId: "cv", projectId: "orders", sourceDigest: "f".repeat(64) };
  const skill: MemorySkillView = {
    status: "candidate", group: "d".repeat(64), groupRevision: 4, reference: { id: "e".repeat(64), revision: 1 },
    tests: [{ name: "valid_source", passed: true }],
    sourceReferences: ["a", "b", "c"].map(letter => ({ id: letter.repeat(64), revision: 1 })),
    document: { name: "synthetic", trigger: "resume_tailor", locale: "en", projectId: "orders",
      description: "职责核对", instructions: "Preserve attribution.", examples: ["Assisted A", "Helped B", "Supported C"],
      counterexamples: ["Led A", "Led B", "Led C"] },
  };
  const reviews: MemoryReviewCommand[] = [];
  const actions: MemorySkillCommand[] = [];
  const client = { ...defaultCareerTaskClient,
    async memoryReview(input: MemoryReviewCommand) {
      reviews.push(input);
      const rebuild = input.action === "review" && input.recompile;
      return { status: "reviewed" as const, revision: 1, suggestions: [],
        practice: [{ id: "f".repeat(64), gap: "Retry after a timeout", assessment: "partial", revision: 1,
          state: input.action === "practice_state" ? input.state : "open" as const }],
        pages: [{ ...target, mode: "model" as const, markdown: "Redis retry", compiledByModel: rebuild ? "fixture-new" : "fixture-old",
          updatedAt: rebuild ? "2026-12-11T00:01:00Z" : "2026-12-11T00:00:00Z" }] };
    },
    async memorySkill(input?: MemorySkillCommand) {
      if (input) actions.push(input);
      return [{ ...skill, status: actions.length ? "active" as const : "candidate" as const }];
    },
  };
  async function click(label: string) {
    const node = [...dom.document.querySelectorAll("button")].find(el => el.textContent === label);
    assert.ok(node, label);
    await React.act(async () => { node.click(); });
  }
  try {
    await React.act(async () => { root.render(<UiPreferencesProvider><MemoryMaintenancePanel client={client} /></UiPreferencesProvider>); });
    await click("查看整理状态");
    const text = dom.document.body.textContent;
    assert.match(text, /fixture-old/);
    assert.match(text, /Led B/);
    assert.match(text, /Helped B/);
    assert.equal(actions.length, 0);
    await click("启用此技能");
    assert.deepEqual(actions, [{ action: "activate", reference: skill.reference, expectedGroupRevision: 4, consent: true }]);
    assert.doesNotMatch(dom.document.body.textContent, /Led B/);
    await click("从原话重新整理此项目");
    assert.deepEqual(reviews.at(-1), { action: "review", recompile: target, consent: true });
    assert.match(dom.document.body.textContent, /fixture-new/);
    await click("已解决");
    assert.deepEqual(reviews.at(-1), { action: "practice_state", id: "f".repeat(64),
      state: "resolved", expectedRevision: 1, consent: true });
    await click("恢复练习");
    await click("七天后再练");
    assert.equal(reviews.at(-1)?.action, "practice_state");
    await click("恢复练习");
    await click("忘记此项");
    assert.equal(reviews.at(-1)?.action, "forget_practice");
  } finally {
    await React.act(async () => { root.unmount(); });
    await dom.happyDOM.abort();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
