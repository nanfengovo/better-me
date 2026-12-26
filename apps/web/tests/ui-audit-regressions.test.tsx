import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { StatusItem, UsageSnapshot } from "../src/services/system-status-client";

const dom = new Window({ url: "http://audit-regression.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, HTMLInputElement: dom.HTMLInputElement, HTMLTextAreaElement: dom.HTMLTextAreaElement, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom) })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
let issue: StatusItem | undefined;
let usage: UsageSnapshot | undefined = { day: "2026-11-14", since: "2026-11-14T00:00:00Z", models: [], active: [] };
let usageState = "ready";
const pricingRefreshes: Array<{ force?: boolean; reason?: string }> = [];
Object.defineProperty(globalThis, "__auditStatus", { configurable: true, value: () => ({
  groups: [{ id: "engines", label: "引擎", items: issue ? [issue] : [{ id: "host", label: "Agent 服务", health: "ok", badge: "在线", detail: "在线" }] }],
  issues: issue ? [{ ...issue }] : [], overall: issue?.health ?? "ok", loading: false, usage, usageState,
  pricing: usage?.pricing, refreshingPricing: false,
  refreshPricing: async (options: { force?: boolean; reason?: string }) => { pricingRefreshes.push(options); },
  costSummary: summarizeUsageCost(usage?.models ?? [], usage?.telemetry, usage?.pricing),
  totals: {
    input: usage?.models.reduce((sum, model) => sum + model.inputTokens, 0) ?? 0,
    output: usage?.models.reduce((sum, model) => sum + model.outputTokens, 0) ?? 0,
    calls: usage?.models.reduce((sum, model) => sum + model.calls, 0) ?? 0,
  }, retry: async () => {}, refreshing: false,
}) });
const hooks = registerHooks({ load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  if (url.endsWith("/src/components/LearningOriginalPage.tsx")) return { format: "module", source: 'export function LearningOriginalPage() { throw new Error("The unauthenticated language test must not render private material"); } export const LearningPdfPreview = LearningOriginalPage;', shortCircuit: true };
  if (url.endsWith("/src/lib/use-system-status.ts")) return { format: "module", source: "export const useSystemStatus = () => globalThis.__auditStatus();", shortCircuit: true };
  return next(url, context);
} });
const { createRoot } = await import("react-dom/client");
const { DynamicIsland } = await import("../src/components/desktop/DynamicIsland");
const { OpportunityCard3D } = await import("../src/components/OpportunityCard3D");
const { ResourceLibrary } = await import("../src/components/ResourceLibrary");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { createOpportunity } = await import("../src/lib/opportunities");
const { worstHealth, modelStatus } = await import("../src/services/system-status-client");
const { createDemoFactBase, createDefaultResumeView, summarizeUsageCost } = await import("@better-me/core");
const { ResumeDesignPanel } = await import("../src/components/ResumeDesignPanel");
const { FactEditor } = await import("../src/components/FactEditor");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
const { resolveResumeTemplate } = await import("../src/components/template-catalog");
const { h, act } = { h: React.createElement, act: React.act };
let root: ReturnType<typeof createRoot> | undefined;
async function flush(fn: () => void = () => {}) { await act(async () => { fn(); await nextTurn(); }); }
async function mount(element: React.ReactNode) {
  const host = dom.document.createElement("main"); dom.document.body.append(host); root = createRoot(host);
  await flush(() => root!.render(element));
  return host;
}
afterEach(async () => { if (root) await flush(() => root!.unmount()); root = undefined; dom.document.body.replaceChildren(); issue = undefined; pricingRefreshes.length = 0; usageState = "ready"; usage = { day: "2026-11-14", since: "2026-11-14T00:00:00Z", models: [], active: [] }; });
after(async () => { hooks.deregister(); await dom.happyDOM.abort(); });

test("F07: focus then activation opens once; Escape closes", async () => {
  const host = await mount(h(DynamicIsland)); const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  await flush(() => pill.focus()); assert.equal(pill.getAttribute("aria-expanded"), "false");
  await flush(() => pill.click()); assert.equal(pill.getAttribute("aria-expanded"), "true");
  await flush(() => pill.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  assert.equal(pill.getAttribute("aria-expanded"), "false");
});

test("F05: anomaly timer survives fresh issues arrays and dismisses exactly once", async () => {
  const host = await mount(h(DynamicIsland));
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const pending = new Map<number, () => void>(); let next = 900000;
  globalThis.setTimeout = ((fn: () => void, ms: number, ...args: unknown[]) => { if (ms === 4000) { const id = next++; pending.set(id, fn); return id; } return originalSet(fn, ms, ...args); }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => { pending.delete(Number(id)); originalClear(id); }) as typeof clearTimeout;
  try {
    issue = { id: "host", label: "Agent 服务", health: "down", detail: "离线", badge: "离线" };
    await flush(() => root!.render(h(DynamicIsland)));
    assert.equal(host.querySelector<HTMLElement>(".os-island")!.dataset.state, "alert"); assert.equal(pending.size, 1);
    await flush(() => root!.render(h(DynamicIsland))); assert.equal(pending.size, 1);
    await flush(() => [...pending.values()][0]!());
    assert.equal(host.querySelector<HTMLElement>(".os-island")!.dataset.state, "idle");
    await flush(() => root!.render(h(DynamicIsland))); assert.equal(pending.size, 0);
  } finally { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
});

test("F06/F14/F21: hidden face is inert, focus follows flip, next step is visible and motion preference applies", async () => {
  const job = createOpportunity({ company: "合成公司", title: "长岗位名称".repeat(12), description: "长正文".repeat(50) }); job.application.nextAction = "核对来源后准备材料";
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light", reduceMotion: true } }, h(OpportunityCard3D, { job, location: "未披露", modeLabel: "未知", statusLabel: "未知", stageLabel: "已收藏", salaryFallback: "未披露", nextActionFallback: "下一步待补", detailsLabel: "详情", frontLabel: "正面", backLabel: "背面", deadlineLabel: "截止", disabled: false, stageOptions: [["saved", "已收藏"]], onOpen() {}, onStageChange() {} })));
  assert.match(host.querySelector(".opportunity-card-front")!.textContent, /核对来源后准备材料/);
  assert.equal(host.querySelector("article")!.getAttribute("data-reduce-motion"), "true");
  const trigger = host.querySelector<HTMLButtonElement>(".opportunity-card-front .opportunity-card-flip")!;
  await flush(() => trigger.click());
  assert.equal(host.querySelector(".opportunity-card-front")!.hasAttribute("inert"), true);
  assert.equal(dom.document.activeElement, host.querySelector(".opportunity-card-detail"));
  await flush(() => host.querySelector<HTMLButtonElement>(".opportunity-card-back .opportunity-card-flip")!.click());
  assert.equal(dom.document.activeElement, trigger); assert.equal(host.querySelector(".opportunity-card-back")!.hasAttribute("inert"), true);
});

test("F08/F22: failed usage is not zero and model bars use the reported total without a minimum", async () => {
  usage = undefined; usageState = "error";
  const host = await mount(h(DynamicIsland));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  assert.equal(host.querySelector(".os-island-meter-total strong")!.textContent, "—");
  assert.match(host.textContent, /读取失败/); assert.doesNotMatch(host.textContent, /今日暂无模型调用记录/);
  usageState = "ready"; usage = { day: "2026-11-14", since: "2026-11-14T00:00:00Z", active: [], models: [{ label: "codex", metered: false, calls: 6, failures: 0, inputTokens: 0, outputTokens: 0, lastAt: "2026-11-14T00:00:00Z" }] };
  await flush(() => root!.render(h(DynamicIsland)));
  assert.equal(host.querySelector(".os-island-meter-total strong")!.textContent, "—");
  assert.match(host.textContent, /未上报 token/);
  usageState = "ready"; usage = { day: "2026-11-14", since: "2026-11-14T00:00:00Z", active: [], models: [99, 1, 0].map((inputTokens, i) => ({ label: `model-${i}`, metered: true, calls: 1, failures: 0, inputTokens, outputTokens: 0, lastAt: "2026-11-14T00:00:00Z" })) };
  await flush(() => root!.render(h(DynamicIsland)));
  assert.deepEqual([...host.querySelectorAll<HTMLElement>(".os-island-model-bar span")].map(node => node.style.width), ["99%", "1%"]);
  assert.equal(worstHealth([{ id: "a", label: "a", detail: "", health: "ok" }, { id: "b", label: "b", detail: "", health: "unknown" }]), "unknown");
  assert.notEqual(modelStatus(undefined)[0]!.detail, modelStatus(null)[0]!.detail);
});

test("F11/F13: fallback ID has one selected card and advanced details retain mounted controls", async () => {
  const facts = createDemoFactBase(); const view = { ...createDefaultResumeView(facts), templateId: "legacy-unknown" };
  const host = await mount(h(ResumeDesignPanel, { view, factBase: facts, onChange: () => assert.fail("opening does not rewrite settings") }));
  assert.equal(host.querySelectorAll('[data-template-choice][aria-pressed="true"]').length, 1);
  assert.equal(host.querySelector('[data-template-choice][aria-pressed="true"]')!.getAttribute("data-template-choice"), resolveResumeTemplate(view.templateId));
  const details = host.querySelector<HTMLDetailsElement>(".design-advanced")!; const control = details.querySelector("input")!;
  assert.equal(details.open, false); await flush(() => { details.open = true; }); assert.equal(details.querySelector("input"), control);
});

test("F12: undo restores the complete claim in place without overwriting other edits", async () => {
  const facts = createDemoFactBase(); let latest = facts;
  function Harness() { const [value, setValue] = React.useState(facts); return h(ConfirmationProvider, null, h(FactEditor, { factBase: value, onChange(next) { latest = next; setValue(next); } })); }
  const host = await mount(h(Harness));
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
  const remove = buttons.find(button => /删除.*要点|删除此条/.test(button.getAttribute("aria-label") ?? button.getAttribute("title") ?? ""));
  assert.ok(remove, "claim delete control must be labelled");
  const before = JSON.stringify(facts.experiences);
  await flush(() => remove.click()); assert.notEqual(JSON.stringify(latest.experiences), before);
  await flush(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "撤销上次删除")!.click());
  assert.equal(JSON.stringify(latest.experiences), before);
});

test("F16: resources filter by purpose and every outbound link names its resource", async () => {
  const host = await mount(h(ResourceLibrary)); const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await flush(() => { Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, "Python"); input.dispatchEvent(new dom.Event("input", { bubbles: true })); });
  assert.equal(host.querySelectorAll(".resource-card").length, 1); assert.match(host.textContent, /JobSpy/);
  assert.match(host.querySelector(".resource-card a")!.getAttribute("aria-label")!, /JobSpy.*新窗口/);
});

test("F01: saved jobs never inherit demo salary, ATS scores or company research", async () => {
  const { SWRConfig } = await import("swr");
  const { AutopilotStudioWorkspace } = await import("../src/components/AutopilotStudioWorkspace");
  const job = createOpportunity({ company: "合成未披露公司", title: "合成待核验岗位" });
  const host = await mount(h(SWRConfig, { value: { provider: () => new Map(), revalidateOnMount: false, isPaused: () => true, fallback: { "studio:opportunity-library": { library: { schemaVersion: 1, revision: 1, updatedAt: job.updatedAt, jobs: [job] } } } } }, h(AutopilotStudioWorkspace)));
  assert.match(host.textContent, /合成待核验岗位/); assert.match(host.querySelector(".studio-live-summary")!.textContent, /事实库要点0/);
  assert.match(host.querySelector("[data-job-id]")!.textContent, /未披露/);
  assert.doesNotMatch(host.textContent, /35k|525k|99\.2|99\.4|100%|ATS 核验通过|S级|09:00|16:30|西门子|具身智能|FB-01|18\.8k/);
  assert.ok(host.querySelector(".studio-workshop"), "renders the orbital studio workshop backed by real saved opportunities");
});

test("F04: dialog tab boundaries wrap and exclude hidden or disabled controls", async () => {
  const { trapDialogTab } = await import("../src/lib/dialog-focus");
  const dialog = dom.document.createElement("dialog");
  dialog.innerHTML = '<button id="first">First</button><button hidden>Hidden</button><button disabled>Disabled</button><button id="last">Last</button>';
  dom.document.body.append(dialog);
  const original = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: () => ({ visibility: "visible" }) });
  for (const button of dialog.querySelectorAll("button")) button.getClientRects = () => [{ width: 40, height: 44 }] as never;
  try {
    const first = dialog.querySelector<HTMLButtonElement>("#first")!, last = dialog.querySelector<HTMLButtonElement>("#last")!;
    let prevented = 0;
    const press = (shiftKey: boolean) => trapDialogTab({ key: "Tab", shiftKey, currentTarget: dialog, preventDefault() { prevented++; } } as never);
    first.focus(); press(true); assert.equal(dom.document.activeElement, last);
    press(false); assert.equal(dom.document.activeElement, first);
    assert.equal(prevented, 2);
  } finally {
    if (original) Object.defineProperty(globalThis, "getComputedStyle", original);
    else Reflect.deleteProperty(globalThis, "getComputedStyle");
  }
});

test("F17: one task navigation exposes advisor, learning, evidence and tailoring without starting work", async () => {
  const { AgentTaskNavigation } = await import("../src/components/AgentTaskNavigation");
  const selections: string[] = [];
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(AgentTaskNavigation, { active: "growth", onSelect: view => selections.push(view), onOpenArea: area => selections.push(area), onTailor: () => selections.push("tailoring"), onBack() {} })));
  assert.equal(host.querySelectorAll("nav").length, 1);
  assert.equal(host.querySelectorAll('[aria-current="page"]').length, 1);
  assert.match(host.querySelector('[aria-current="page"]')!.textContent, /Materials & exercises/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
  assert.deepEqual(selections, []);
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === label)!;
  await flush(() => button("Practice & evidence").click());
  await flush(() => button("Resume tailoring task").click());
  await flush(() => button("Job analysis").click());
  assert.deepEqual(selections, ["studio", "tailoring", "job"]);
});

test("F17: shared task summary preserves material and changes only reported task state", async () => {
  const { WorkspaceTaskSummary } = await import("../src/components/WorkspaceTaskSummary");
  const view = (status: string) => h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(WorkspaceTaskSummary, { goal: "Original goal", material: "Resume not shared", status, next: "Review before resuming" }));
  const host = await mount(view("Restoring records"));
  assert.equal(host.querySelectorAll("dt").length, 4);
  await flush(() => root!.render(view("Original task paused")));
  assert.equal(host.querySelector('[role="status"]')!.textContent, "Original task paused");
  assert.match(host.textContent, /Resume not shared/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
});

test("F21: synthetic learning gate is translated without reading private records", async () => {
  const { GrowthJourneyWorkspace } = await import("../src/components/GrowthJourneyWorkspace");
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(GrowthJourneyWorkspace)));
  assert.match(host.textContent, /Not proof of mastery/);
  assert.match(host.textContent, /Sign in/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
});

test("F21: material learning gate explains account isolation in English", async () => {
  const { LearningPathWorkspace } = await import("../src/components/LearningPathWorkspace");
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(LearningPathWorkspace)));
  assert.match(host.textContent, /Sign in to BetterMe/);
  assert.match(host.textContent, /career records are not read/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
});

test("F21: historical host notices and archived output controls switch fully to English", async () => {
  const { WorkspaceRecoveryNotice } = await import("../src/components/WorkspaceRecoveryNotice");
  const { TaskOutputArtifacts } = await import("../src/components/TaskOutputArtifacts");
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } },
    h(React.Fragment, null,
      h(WorkspaceRecoveryNotice, { error: "", restored: true, download() {} }),
      h(TaskOutputArtifacts, { task: { id: `ct_${"a".repeat(32)}`, ownerId: "11111111-1111-4111-8111-111111111111", outputArtifacts: [{ id: `out_${"b".repeat(32)}`, bytes: 128, hash: "c".repeat(64), createdAt: "2026-11-14T00:00:00Z" }] } })
    )));
  assert.match(host.textContent, /Local records restored/);
  assert.match(host.textContent, /Full raw output/);
  assert.match(host.textContent, /Read full text/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
});

test("F21: help and external handoff use English without sending or adopting content", async () => {
  const { AgentHelpHome } = await import("../src/components/AgentHelpHome");
  const { AgentExternalHandoff } = await import("../src/components/AgentExternalHandoff");
  const selections: string[] = [];
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } },
    h(React.Fragment, null,
      h(AgentHelpHome, { context: "conversation", onLesson: lesson => selections.push(lesson), onClose() {} }),
      h(AgentExternalHandoff, { job: null, workspaceKey: "synthetic-audit" })
    )));
  assert.match(dom.document.querySelector("dialog.agent-help-home")!.textContent, /What do you need help with/);
  assert.match(host.textContent, /Use an external model and bring back verifiable results/);
  assert.match(host.querySelector<HTMLTextAreaElement>("textarea")!.value, /Review the job requirements/);
  assert.doesNotMatch(`${dom.document.querySelector("dialog.agent-help-home")!.textContent}${host.textContent}`, /[\u3400-\u9fff]/);
  assert.deepEqual(selections, []);
});

test("F21: shared ledger and legacy association explain their inactive state in English", async () => {
  const { AgentTaskLedger } = await import("../src/components/AgentTaskLedger");
  const client = {
    read: async () => undefined,
    budget: async () => { throw new Error("must not run"); },
    pause: async () => { throw new Error("must not run"); },
    legacy: async () => { throw new Error("must not run"); },
    associate: async () => { throw new Error("must not run"); },
  };
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(AgentTaskLedger, { rootScopeKey: "synthetic-audit", client })));
  assert.match(host.textContent, /Shared workspace budget/);
  assert.match(host.textContent, /No shared root ledger exists yet/);
  assert.match(host.textContent, /Associate legacy task records/);
  assert.doesNotMatch(host.textContent, /[\u3400-\u9fff]/);
});

test("F23: recovery archive uses shared surface tokens without inline legacy colors", async () => {
  const component = await readFile(new URL("../src/components/RecoveryArchives.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/components/workspace-chrome.css", import.meta.url), "utf8");
  assert.doesNotMatch(component, /style=\{\{/);
  assert.match(styles, /\.recovery-session\{[^}]*var\(--ui-surface/);
  assert.match(styles, /var\(--workspace-control-height/);
});

test("F23: autopilot light/dark colour pairs live in theme tokens defined for both themes", async () => {
  const component = await readFile(new URL("../src/components/AutopilotStudioWorkspace.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/components/autopilot-studio.css", import.meta.url), "utf8");
  assert.doesNotMatch(component, /(?<![!\w])(?:isLight|theme === "light")\s*\?\s*"(?:#[0-9A-Fa-f]{3,8}|rgba?\()[^"]*"\s*:\s*"(?:#[0-9A-Fa-f]{3,8}|rgba?\()/);
  const used = new Set([...component.matchAll(/var\(--ap-tone-(\d+)\)/g)].map(match => match[1]));
  assert.ok(used.size > 0);
  const dark = styles.match(/\.studio-workshop \{([^}]*)\}/g)?.join("") ?? "";
  const light = styles.match(/\.studio-workshop\[data-theme="light"\] \{([^}]*)\}/g)?.join("") ?? "";
  for (const id of used) { assert.match(dark, new RegExp(`--ap-tone-${id}:`), `dark tone ${id}`); assert.match(light, new RegExp(`--ap-tone-${id}:`), `light tone ${id}`); }
});
test("F21: autopilot workspace labels, toasts and stage names are translated while stage values stay stable", async () => {
  const component = await readFile(new URL("../src/components/AutopilotStudioWorkspace.tsx", import.meta.url), "utf8");
  const mappers = await readFile(new URL("../src/components/autopilot/autopilot-pipeline-mappers.ts", import.meta.url), "utf8");
  for (const text of ["End-to-end job-search automation studio", "Artifact inspector", "Configure models and tools in System settings", "Waiting for the built-in preset build receipt", "STAR prompter HUD", "Conveyor rotation: "]) assert.ok(component.includes(`"${text}"`), text);
  assert.match(mappers, /"ATS 核验通过": \["ATS check passed", "ATS ok"\]/, "stage translation table retains stored Chinese identifiers");
  assert.match(component, /stageLabel\((?:job|activeJob)\.stage3D, t\)/);
  assert.doesNotMatch(component, /\{st\.slice\(0, 4\)\}/);
  for (const bare of [/>\s*深度工件舱/, />\s*系统设置</, />\s*重新构建\s*</, /title="上一步"/, /title="下一步"/]) assert.doesNotMatch(component, bare);
});
test("Autopilot Dock mirrors the top bar surface treatment and keeps responsive groups", async () => {
  const component = await readFile(new URL("../src/components/AutopilotStudioWorkspace.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/components/autopilot-studio.css", import.meta.url), "utf8");
  assert.match(component, /className="studio-dock [^"]*"/);
  for (const group of ["status", "modes", "controls"]) assert.match(component, new RegExp(`studio-dock__panel studio-dock__${group}`));
  assert.match(styles, /\.studio-dock__panel \{[^}]*var\(--ap-tone-32\)[^}]*var\(--ap-tone-31\)[^}]*backdrop-filter: blur\(18px\)/s);
  assert.match(styles, /\.studio-workshop\[data-theme="light"\] \.studio-dock__panel/);
  assert.match(styles, /@media \(max-width: 650px\)[^{]*\{[^}]*\.studio-dock__status \{ display: none; \}/s);
});
test("F23: learning surfaces consume shared action and alert tokens, without touching paper", async () => {
  for (const name of ["growth-journey-workspace.css", "learning-path-workspace.css", "CareerStudioWorkspace.css"]) {
    const source = await readFile(new URL(`../src/components/${name}`, import.meta.url), "utf8");
    assert.match(source, /var\(--workspace-control-height\)/);
    assert.match(source, /var\(--ui-danger-border\)/);
    assert.match(source, /var\(--ui-info-soft\)/);
    assert.doesNotMatch(source, /\.a4-sheet|\.resume-document|@media\s*print/);
  }
});

test("F03: every submit keyboard handler rejects both native composition and Safari 229", async () => {
  for (const name of ["AgentWorkspace", "AgentCompanion"]) {
    const source = await readFile(new URL(`../src/components/${name}.tsx`, import.meta.url), "utf8");
    const handlers = [...source.matchAll(/onKeyDown=\{\((e|event)\) => \{([\s\S]*?)\}\}/g)].filter(match => match[2]!.includes('key === "Enter"'));
    assert.equal(handlers.length, name === "AgentWorkspace" ? 3 : 1);
    for (const [, parameter, body] of handlers) {
      assert.match(body!, /nativeEvent\.isComposing/); assert.match(body!, /nativeEvent\.keyCode === 229/);
      assert.ok(body!.indexOf("isComposing") < body!.indexOf('key === "Enter"'));
      const invoke = new Function(parameter!, "isExtractingLink", "handleExtractLink", "handleSubmitJobSetup", "handleSendMessage", "sendComposer",
        "chat", "chatLoading", "taskRecoveryBusy", "recoveringReply", body!);
      const handler = (...args: unknown[]) => invoke(...args, { chatLoading: false }, false, false, false);
      let sends = 0; const send = () => { sends++; };
      for (const nativeEvent of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) handler({ key: "Enter", ctrlKey: true, shiftKey: false, nativeEvent, preventDefault() {} }, false, send, send, send, send);
      assert.equal(sends, 0);
      handler({ key: "Enter", ctrlKey: true, shiftKey: false, nativeEvent: { isComposing: false, keyCode: 13 }, preventDefault() {} }, false, send, send, send, send);
      assert.equal(sends, 1);
      if (body!.includes("chatLoading")) {
        const enter = { key: "Enter", shiftKey: false, nativeEvent: { isComposing: false, keyCode: 13 },
          preventDefault() { assert.fail("Enter must remain a newline while the reply is pending"); } };
        invoke(enter, false, send, send, send, send, { chatLoading: true }, true, false, false);
        if (body!.includes("taskRecoveryBusy")) {
          invoke(enter, false, send, send, send, send, { chatLoading: false }, false, true, false);
          invoke(enter, false, send, send, send, send, { chatLoading: false }, false, false, true);
        }
        assert.equal(sends, 1);
      }
      if (!body!.includes("metaKey")) {
        handler({ key: "Enter", shiftKey: true, nativeEvent: { isComposing: false, keyCode: 13 }, preventDefault() { assert.fail("Shift+Enter must remain a newline"); } }, false, send, send, send, send);
        assert.equal(sends, 1);
      }
    }
  }
});

test("OpportunityCard3D keeps bookmark actions separate from the application stage in both layouts", async () => {
  const job = createOpportunity({ company: "核验公司", title: "全栈工程师" });
  let removes = 0;
  const baseProps = {
    job,
    location: "上海",
    modeLabel: "混合办公",
    statusLabel: "社招",
    stageLabel: "已收藏",
    salaryFallback: "未披露",
    nextActionFallback: "下一步待补",
    detailsLabel: "详情",
    frontLabel: "正面",
    backLabel: "背面",
    deadlineLabel: "截止",
    bookmarkLabel: "取消收藏",
    disabled: false,
    stageOptions: [["saved", "已收藏"], ["evaluating", "待评估"]] as [typeof job.application.stage, string][],
    onOpen() {},
    onStageChange() {},
    onToggleBookmark() { removes++; },
  };
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(OpportunityCard3D, baseProps)));
  const frontRemove = host.querySelector<HTMLButtonElement>(".opportunity-card-front .opportunity-card-remove-front");
  assert.ok(frontRemove, "front face renders direct unsave control");
  await flush(() => frontRemove!.click());
  assert.equal(removes, 1);

  const select = host.querySelector<HTMLSelectElement>(".opportunity-card-front select")!;
  assert.deepEqual([...select.options].map(option => option.value), ["saved", "evaluating"]);
  assert.equal(select.value, "saved");

  await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(OpportunityCard3D, { ...baseProps, compact: true }))));
  const compactRemove = host.querySelector<HTMLButtonElement>(".opportunity-card-remove-front");
  assert.ok(compactRemove, "compact card also exposes unsave button");
  await flush(() => compactRemove!.click());
  assert.equal(removes, 2);
});

test("DynamicIsland expands inline service inspector on row click, switches 3 telemetry views, and treats standby models as healthy", async () => {
  const standbyModels = modelStatus({ day: "2026-11-22", since: "2026-11-22T00:00:00Z", models: [], active: [] });
  assert.equal(standbyModels[0]?.standby, true);
  assert.equal(
    worstHealth([{ id: "host", label: "Agent 服务", detail: "在线", health: "ok" }, ...standbyModels]),
    "ok",
    "standby model channel does not degrade overall health to unknown when services are ok",
  );

  usage = {
    day: "2026-11-22",
    since: "2026-11-22T00:00:00Z",
    models: [{ label: "codex", kind: "native", calls: 3, failures: 0, metered: true, inputTokens: 1200, outputTokens: 300, lastAt: "2026-11-22T03:00:00Z" }],
    active: [],
    telemetry: { codex: { totalDurationMs: 4500, lastDurationMs: 1500, cachedInputTokens: 400 } },
    recentCalls: [{ at: "2026-11-22T03:00:00Z", label: "codex", kind: "native", ok: true, durationMs: 1500, inputTokens: 400, outputTokens: 100 }],
    history: [{ day: "2026-11-22", calls: 3, failures: 0, inputTokens: 1200, outputTokens: 300 }],
  };

  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland)));
  const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  await flush(() => pill.click());

  const firstRowBtn = host.querySelector<HTMLButtonElement>(".os-island-row-btn")!;
  assert.equal(firstRowBtn.getAttribute("aria-expanded"), "false");
  await flush(() => firstRowBtn.click());
  assert.equal(firstRowBtn.getAttribute("aria-expanded"), "true");
  assert.ok(host.querySelector(".os-island-inspector"), "clicking a service row opens inline inspector drawer");

  const tabs = [...host.querySelectorAll<HTMLButtonElement>(".os-island-view-tab")];
  assert.equal(tabs.length, 3);
  await flush(() => tabs[1]!.click());
  assert.ok(host.querySelector(".os-island-recent-list"), "Recent view renders recent call trace list");
  await flush(() => tabs[2]!.click());
  assert.ok(host.querySelector(".os-island-history-list"), "7-Day view renders rolling history sparkbars");
});

test("DynamicIsland shows the job service's degraded health separately", async () => {
  issue = { id: "jobs", label: "岗位服务", detail: "部分读线程未就绪", health: "warn" };
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  const row = host.querySelector<HTMLButtonElement>(".os-island-row-btn")!;
  assert.match(row.textContent ?? "", /岗位服务/);
  assert.equal(row.querySelector(".os-island-badge")?.getAttribute("data-health"), "warn");
  await flush(() => row.click());
  assert.match(host.querySelector(".os-island-inspector")?.textContent ?? "", /部分读线程未就绪/);
});

test("DynamicIsland shows cached-input-adjusted API estimates in all usage views", async () => {
  const label = "gpt-4o-mini";
  const at = "2026-11-22T03:00:00Z";
  const tokens = { inputTokens: 12_000, outputTokens: 6_000 };
  usage = {
    day: "2026-11-22",
    since: "2026-11-22T00:00:00Z",
    models: [{ label, kind: "model", calls: 1, failures: 0, metered: true, ...tokens, lastAt: at }],
    active: [],
    telemetry: { [label]: { totalDurationMs: 100, lastDurationMs: 100, cachedInputTokens: 8_000 } },
    recentCalls: [{ at, label, kind: "model", ok: true, durationMs: 100, ...tokens, cachedInputTokens: 8_000 }],
    history: [{ day: "2026-11-22", calls: 1, failures: 0, ...tokens, estimatedCostUsd: 0.0048 }],
  };
  issue = modelStatus(usage)[0];
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "light" } }, h(DynamicIsland)));
  const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  assert.equal(host.querySelector(".os-island")?.getAttribute("data-has-cost"), "true");
  assert.equal(pill.querySelector(".os-island-cost-val")?.textContent, "·$0.005");
  assert.match(pill.getAttribute("aria-label") ?? "", /18k tokens today, estimated cost \$0\.005/);

  await flush(() => pill.click());
  assert.equal(host.querySelector(".os-island-meter-total strong")?.textContent, "18k");
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "~$0.0048");
  assert.equal(host.querySelector(".os-island-model-cost")?.textContent, "$0.0048");
  assert.match(host.querySelector(".os-island-model-cost")?.getAttribute("title") ?? "", /Cached input \$0\.075 \/ per 1M tokens/);
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-row-btn")!.click());
  assert.match(host.querySelector(".os-island-inspector")?.textContent ?? "", /Est\. cost\$0\.0048/);

  const tabs = [...host.querySelectorAll<HTMLButtonElement>(".os-island-view-tab")];
  await flush(() => tabs[1]!.click());
  assert.equal(host.querySelector(".os-island-recent-cost")?.textContent, "$0.005");
  await flush(() => tabs[2]!.click());
  assert.equal(host.querySelector(".os-island-history-cost")?.textContent, "$0.005");
});

test("DynamicIsland distinguishes active plan use, local inference and partial API estimates", async () => {
  const at = "2026-11-22T03:00:00Z";
  const model = { label: "ChatGPT · gpt-5.4", kind: "chatgpt" as const, inputTokens: 6_000, outputTokens: 1_800, metered: true, calls: 1, failures: 0, lastAt: at };
  usage = { day: "2026-11-22", since: at, models: [model], active: [{ label: model.label, startedAt: at }] };
  const island = () => h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(DynamicIsland));
  const host = await mount(island());
  assert.equal(host.querySelector(".os-island")?.getAttribute("data-state"), "active");
  assert.equal(host.querySelector(".os-island-cost-val")?.textContent, "·≈$0.042");
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "~$0.042 eq.");
  assert.match(host.querySelector(".os-island-meter-cost")?.getAttribute("title") ?? "", /covered by the plan/);

  usage = { ...usage, active: [], models: [{ ...model, label: "local:llama3", kind: "model" }] };
  await flush(() => root!.render(island()));
  assert.equal(host.querySelector(".os-island-cost-val")?.textContent, "·Local");
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "Local $0.00");

  const unlisted = { ...model, label: "unlisted", kind: "model" as const };
  usage = { ...usage, models: [unlisted] };
  await flush(() => root!.render(island()));
  assert.equal(host.querySelector(".os-island-cost-val"), null);
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "Rate N/A");

  usage = { ...usage, models: [unlisted, { ...model, label: "gpt-5.4", kind: "model" }] };
  await flush(() => root!.render(island()));
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "~$0.042+");
  assert.match(host.querySelector(".os-island-meter-cost")?.getAttribute("title") ?? "", /Some metered models/);
});

test("DynamicIsland refreshes the catalog and labels cached family rates", async () => {
  const at = "2026-11-22T10:15:00Z";
  const localTime = new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const model = {
    label: "ChatGPT · gpt-5.6-sol", kind: "chatgpt" as const, calls: 1, failures: 0, metered: true,
    inputTokens: 6_000, outputTokens: 2_000, lastAt: at,
  };
  const source = { provider: "openai", status: "failed" as const, sourceUrl: "https://openai.com/", lastSuccessAt: at, modelsParsed: 1 };
  const pricing: NonNullable<UsageSnapshot["pricing"]> = {
    rates: [{ id: "gpt-5.4", provider: "openai", inputPerMillionUsd: 4, outputPerMillionUsd: 25, sourceTier: "official", fetchedAt: at }],
    sources: { openai: source },
  };
  usage = { day: "2026-11-22", since: at, active: [], pricing, models: [
    model, { ...model, label: "gemma4:e2b-it-qat", kind: "model", inputTokens: 6_000, outputTokens: 1_000 },
  ] };
  issue = modelStatus(usage)[0];
  const island = () => h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland));
  const host = await mount(island());
  const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  assert.match(pill.textContent ?? "", /15k.*≈\$0\.074/);
  assert.match(pill.getAttribute("aria-label") ?? "", /缓存单价/);
  await flush(() => pill.click());
  await flush(() => root!.render(island()));
  assert.deepEqual(pricingRefreshes, [{ reason: "panel_open" }]);

  assert.equal(host.querySelector(".os-island-pricing-badge")?.textContent, "缓存单价");
  assert.equal(host.querySelector(".os-island-model-cost")?.getAttribute("data-match"), "family_fallback");
  assert.doesNotMatch(host.querySelector(".os-island-meter-summary")?.textContent ?? "", /未收录单价/);
  const alert = host.querySelector(".os-island-pricing-alert")!;
  assert.match(alert.textContent ?? "", /OpenAI/);
  assert.ok(alert.textContent?.includes(localTime));
  await flush(() => alert.querySelector<HTMLButtonElement>("button")!.click());
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pricing-refresh")!.click());
  assert.deepEqual(pricingRefreshes, [
    { reason: "panel_open" },
    { force: true, reason: "manual_retry" },
    { force: true, reason: "manual_refresh" },
  ]);
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-row-btn")!.click());
  assert.match(host.querySelector(".os-island-inspector")?.textContent ?? "", /按同系 gpt-5\.4 折算.*缓存单价/);

  usage = { ...usage!, pricing: { ...pricing, sources: { openai: { ...source, status: "ok" } } } };
  await flush(() => root!.render(island()));
  assert.equal(host.querySelector(".os-island-pricing-alert"), null);
  assert.ok(host.querySelector(".os-island-pricing-status")?.textContent?.includes(`官网单价已同步 · ${localTime}`));

  usage = { ...usage!, pricing: { ...pricing, rates: pricing.rates.map(rate => ({ ...rate, sourceTier: "seed" })),
    sources: { openai: { ...source, lastSuccessAt: undefined } } } };
  await flush(() => root!.render(island()));
  assert.match(host.querySelector(".os-island-pricing-alert")?.textContent ?? "", /OpenAI.*当前使用内置缓存单价/);
});

test("DynamicIsland shows local cloud references in the breakdown, recent calls, and inspector", async () => {
  const label = "gemma4:e2b-it-qat";
  const at = "2026-11-22T10:15:00Z";
  const local = { label, kind: "model" as const, metered: true, calls: 1, failures: 0, inputTokens: 60_000, outputTokens: 10_000, lastAt: at };
  const plan = { ...local, label: "ChatGPT · gpt-5.6-sol", kind: "chatgpt" as const, inputTokens: 5_200, outputTokens: 4_000 };
  const sourceUrl = "https://openrouter.ai/api/v1/models";
  usage = {
    day: "2026-11-22", since: at, active: [], models: [local, plan],
    recentCalls: [{ ...local, at, ok: true, durationMs: 100 }],
    pricing: {
      rates: [{ id: "gemma-4-e2b", provider: "open-weights", sourceTier: "registry", sourceUrl, inputPerMillionUsd: 0.02, outputPerMillionUsd: 0.04 }],
      sources: { openrouter: { provider: "openrouter", sourceUrl, status: "ok", modelsParsed: 10 } },
    },
  };
  issue = modelStatus(usage).find(item => item.id === `model:${label}`);
  assert.ok(issue);
  const island = () => h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland));
  const host = await mount(island());
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "折合 $0.073");
  assert.equal(host.querySelector(".os-island-local-savings")?.textContent, "本地省 $0.0016");
  const row = host.querySelector(".os-island-model-cost")!;
  assert.equal(row.textContent, "本地 · 参考 $0.0016");
  assert.match(row.getAttribute("title") ?? "", /实际 \$0\.00.*OpenRouter/);
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-row-btn")!.click());
  assert.match(host.querySelector(".os-island-inspector")?.textContent ?? "", /本地免费 \(\$0\.00\) · 云端参考 \$0\.0016.*OpenRouter/);
  await flush(() => host.querySelectorAll<HTMLButtonElement>(".os-island-view-tab")[1]!.click());
  const recent = host.querySelector('.os-island-recent-cost[data-billing="local-free"]');
  assert.equal(recent?.textContent, "省$0.002");
  assert.match(recent?.getAttribute("title") ?? "", /实际 \$0\.00.*OpenRouter/);

  usage = { ...usage!, models: [local] };
  await flush(() => root!.render(island()));
  assert.equal(host.querySelector(".os-island-meter-cost")?.textContent, "本地 $0.00");
  assert.equal(host.querySelector(".os-island-local-savings")?.textContent, "省约 $0.0016");
  assert.equal(host.querySelector(".os-island-cost-val")?.textContent, "·本地·省$0.002");
});
