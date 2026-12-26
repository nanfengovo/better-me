/** @jsxRuntime automatic */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { TEXT_REVIEW_MARKER, TEXT_REVIEW_PREFIX, type AdaptiveBlock } from "@better-me/agent-contracts";
import { getQuickJS } from "quickjs-emscripten";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const win = new Window({ url: "http://127.0.0.1:5173/" });
for (const [key, value] of Object.entries({
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  SVGElement: win.SVGElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  CustomEvent: win.CustomEvent,
  localStorage: win.localStorage,
  matchMedia: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }),
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

const React = await import("react");
const { act } = React;
Object.defineProperty(globalThis, "React", { value: React, configurable: true, writable: true });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { setInteractiveUiEvaluatorFactoryForTest } = await import("../src/services/interactive-ui-session");
const { AdaptivePart } = await import("../src/components/AdaptiveSurface");
const { activatePrincipal } = await import("../src/lib/identity");
const { defaultAgentPlanClient } = await import("../src/services/agent-plan-client");

async function mount(t: TestContext) {
  const engine = await getQuickJS();
  let evaluations = 0;
  let gate: Promise<void> | undefined;
  function pause() {
    let release!: () => void;
    gate = new Promise<void>(resolve => { release = resolve; });
    return () => act(async () => { gate = undefined; release(); });
  }
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    async evaluate(req) { evaluations++; if (gate) await gate; return evaluateInteractiveUiInQuickJs(engine, req); },
    dispose() {},
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const clean: string[] = [];
  let acceptClean = false;
  let acceptStage = false;
  let send: ((text: string) => Promise<boolean>) | undefined;
  const render = (block: AdaptiveBlock | undefined, committed = false, type: AdaptiveBlock["type"] = block?.type ?? "text", canStage = true) =>
    act(async () => root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <AdaptivePart type={type} block={block} committed={committed} isDark={false} attemptKey="test"
        onStageDraft={canStage ? s => { staged.push(s); return acceptStage; } : undefined}
        onSendFeedback={send} onCleanDraft={send ? undefined : s => { clean.push(s); return acceptClean; }}/>
    </UiPreferencesProvider>));
  const click = (label: string) => act(async () => {
    const button = Array.from(host.querySelectorAll("button")).find(item => item.textContent?.includes(label));
    assert.ok(button && !button.disabled, label + " in " + host.textContent);
    button.click();
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
    setInteractiveUiEvaluatorFactoryForTest(null);
    activatePrincipal(undefined);
    win.localStorage.clear();
  });
  return { host, staged, clean, render, click, pause, canSend: (cb: NonNullable<typeof send>) => { send = cb; }, acceptStage: () => { acceptStage = true; }, evaluations: () => evaluations, accept: () => { acceptClean = true; } };
}

test("layout slots are inert, plain text never runs markup and an uncommitted app does not start a worker", async t => {
  const s = await mount(t);
  for (const type of ["speech", "draft", "goal", "calculator", "choice", "checklist", "app", "text"] as const) {
    await s.render(undefined, false, type);
    const slot = s.host.querySelector('[data-adaptive-type="' + type + '"]');
    assert.equal(slot?.getAttribute("data-adaptive-status"), "layout");
    assert.ok(slot?.textContent?.trim());
    assert.equal(slot?.querySelector("button,textarea,select"), null);
  }
  const text = '<em>visible</em>\n```bm-ui\n<Text text="no execution"/>\n```';
  await s.render({ type: "text", text });
  assert.equal(s.host.querySelector('[data-adaptive-status="preview"]')?.textContent, text);
  assert.equal(s.host.querySelector("em"), null);
  const app = { type: "app" as const, title: "Local", source: 'return <Text text="App ready"/>;' };
  await s.render(app, true, "draft");
  assert.doesNotMatch(s.host.textContent!, /App ready/);
  await s.render(app);
  assert.equal(s.evaluations(), 0);
  assert.doesNotMatch(s.host.textContent!, /App ready/);
  await s.render(app, true);
  assert.match(s.host.querySelector('[data-adaptive-status="committed"]')!.textContent!, /App ready/);
  assert.equal(s.evaluations(), 1);
});

test("speech uses the declared language for a selected sentence or the whole passage only after an explicit click", async t => {
  const s = await mount(t);
  const speech = { type: "speech" as const, lang: "fr-FR", text: "Bonjour. Comment allez-vous ?" };
  const spoken: SpeechSynthesisUtterance[] = [];
  const voices = [{ lang: speech.lang, localService: true }];
  Object.defineProperties(win, {
    speechSynthesis: { configurable: true, value: {
      getVoices: () => voices, cancel() {},
      speak(u: SpeechSynthesisUtterance) { spoken.push(u); u.onstart?.call(u, {} as SpeechSynthesisEvent); },
    } },
    SpeechSynthesisUtterance: { configurable: true, value: class { constructor(readonly text: string) {} } },
  });
  await s.render(speech);
  assert.ok(s.host.textContent?.includes(speech.text));
  assert.equal(s.host.querySelector("button,select"), null);
  await s.render(speech, true);
  assert.ok(s.host.textContent?.includes("开始录音"));
  const selection = s.host.querySelector<HTMLSelectElement>('select[aria-label="跟读范围"]')!;
  assert.equal(selection.options.length, 3);
  assert.equal(s.host.querySelector('p[lang="fr-FR"]')?.textContent, speech.text);
  await act(async () => { selection.value = "2"; selection.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.equal(s.host.querySelector('p[lang="fr-FR"]')?.textContent, "Comment allez-vous ?");
  assert.equal(spoken.length, 0);
  await s.click("听示范");
  assert.equal(spoken[0]?.lang, speech.lang);
  assert.equal(spoken[0]?.text, "Comment allez-vous ?");
  await act(async () => { selection.value = "0"; selection.dispatchEvent(new Event("change", { bubbles: true })); });
  await s.click("听示范");
  assert.equal(spoken[1]?.text, "Bonjour.");
  assert.equal(s.staged.length + s.clean.length, 0);
});

test("only a committed goal reads the owner directory and joining requires another click", async t => {
  const s = await mount(t);
  activatePrincipal({ id: "00000000-0000-4000-8000-000000000001", username: "test", displayName: "Test" });
  const list = t.mock.method(defaultAgentPlanClient, "list", async () => []);
  const create = t.mock.method(defaultAgentPlanClient, "create", async () => { throw new Error("Unexpected write"); });
  const block = { type: "goal" as const, title: "Plan", objective: "Improve accuracy", next: "Compare results", target: 7 };
  await s.render(block);
  assert.ok(s.host.textContent?.includes(block.objective));
  assert.equal(list.mock.callCount(), 0);
  assert.equal(s.host.querySelector("button"), null);
  await s.render(block, true);
  assert.equal(list.mock.callCount(), 1);
  assert.match(s.host.textContent!, /加入成长计划/);
  assert.equal(create.mock.callCount(), 0);
});

test("a provisional draft survives commit, and only the exact reviewed text can transfer to a clean chat", async t => {
  const s = await mount(t);
  const block = { type: "draft" as const, label: "Your text", hint: "Material that must not be included in the review." };
  await s.render(block);
  const editor = s.host.querySelector("textarea")!;
  const enter = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(editor, value);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await enter("First version.");
  await s.render({ ...block }, true);
  assert.equal(s.host.querySelector("textarea"), editor);
  assert.equal(editor.value, "First version.");
  assert.deepEqual(s.staged, []);
  await s.click("起草点评请求");
  const transfer = () => s.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="将带入的草稿"]');
  const prompt = (v: string) => TEXT_REVIEW_PREFIX + TEXT_REVIEW_MARKER + v;
  assert.equal(transfer()?.value, prompt(editor.value));
  assert.ok(transfer()?.readOnly);
  assert.deepEqual(s.clean, []);
  await enter("Second version.");
  assert.equal(transfer(), null, "an edit invalidates the earlier handoff");
  await s.click("起草点评请求");
  assert.deepEqual(s.staged, [prompt("First version."), prompt("Second version.")]);
  await s.click("在不共享简历的新对话中起草");
  assert.equal(editor.value, "Second version.");
  assert.equal(transfer()?.value, prompt(editor.value));
  assert.match(s.host.textContent!, /未切换/);
  s.accept();
  await s.click("在不共享简历的新对话中起草");
  assert.equal(transfer(), null);
  assert.deepEqual(s.clean, [prompt("Second version."), prompt("Second version.")]);
});

test("a refused growth continuation can be reviewed and handed to a clean chat only after explicit confirmation", async t => {
  const s = await mount(t);
  const ownerId = "00000000-0000-4000-8000-000000000001";
  activatePrincipal({ id: ownerId, username: "test", displayName: "Test" });
  const block = { type: "goal" as const, title: "Plan", objective: "Improve accuracy", next: "Compare results", target: 7 };
  const summary = { id: "plan", ownerId, domain: "growth-goal-v1", title: block.title, northStar: block.objective };
  const gate = { metricKey: "self_reported_completions", metricKind: "count", currentValue: 3, targetValue: 7, evidenceRefs: [] };
  t.mock.method(defaultAgentPlanClient, "list", async () => [summary]);
  t.mock.method(defaultAgentPlanClient, "get", async () => ({
    plan: { ...summary, revision: 1, constraints: { weeklyHours: 4 }, replanLog: [],
      milestones: [{ description: block.next, exitGates: [gate] }] },
    sprint: { actions: [], capacityMinutes: 240, plannedMinutes: 0 }, drift: { status: "on_track" },
  }));
  await s.render(block, true);
  for (let i = 0; i < 30 && !s.host.textContent?.includes("起草继续请求"); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  await s.click("起草继续请求");
  assert.equal(s.staged.length, 1);
  assert.match(s.staged[0]!, /Compare results/);
  assert.match(s.staged[0]!, /3\/7/);
  assert.equal(s.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="将带入的草稿"]')?.value, s.staged[0]);
  assert.deepEqual(s.clean, []);
  s.accept();
  await s.click("在不共享简历的新对话中起草");
  assert.deepEqual(s.clean, s.staged);
  assert.equal(s.host.querySelector("textarea"), null);
});

test("sentence selection keeps dot-prefixed words intact without changing original punctuation", async t => {
  const s = await mount(t);
  const text = "I work with .NET. Check the .ENV file. Ready?";
  await s.render({ type: "speech", lang: "en-US", text }, true);
  const select = s.host.querySelector<HTMLSelectElement>('select[aria-label="跟读范围"]')!;
  assert.equal(select.options.length, 4);
  await act(async () => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.equal(s.host.querySelector("p[lang]")?.textContent, "I work with .NET.");
});

const feedbackMarker = "\n\n[UI feedback]\n";
const preview = (host: HTMLElement) => host.querySelector('[aria-label="将分享的操作数据"]')?.textContent ?? "";
async function edit(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  await act(async () => {
    const proto = element.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("only committed interactive slots can ask for iteration; the reviewed snapshot goes to a draft, never the guest", async t => {
  const s = await mount(t);
  const app = { type: "app" as const, title: "Counter", source: [
    'const [n,set] = useState(2);',
    'return <Stack><Text text={"Rounds: "+n}/><Metric label="Score" value={String(n*4)} unit="points"/>',
    '<Accordion title="More"><Text text="Hidden: 883"/></Accordion>',
    '<Button label="Increment" onClick={()=>set(n+1)}/><Button label="Fake" stageDraft="secret-internal"/></Stack>;',
  ].join("\n") };
  const opener = () => s.host.querySelector<HTMLButtonElement>("button[data-adaptive-feedback]");
  await s.render(app);
  assert.equal(opener(), null);
  await s.render(app, true, "app", false);
  assert.equal(opener(), null);
  await s.render(app, true);
  assert.ok(opener());
  await s.click("Increment");
  assert.ok(opener()?.textContent?.includes("1"));
  assert.deepEqual(s.staged, []);
  await s.click("让 Agent 调整");
  const data = preview(s.host);
  assert.ok(data && data.length <= 1800);
  assert.deepEqual(JSON.parse(data), {
    type: "app", title: "Counter", changes: 1, button: "Increment",
    metrics: [{ label: "Rounds", value: 3 }, { label: "Score", value: 12, unit: "points" }],
  });
  assert.doesNotMatch(data, /883|secret-internal|useState|Hidden/);
  assert.deepEqual(s.staged, []);
  const before = s.evaluations();
  await s.click("放入对话草稿");
  assert.equal(s.evaluations(), before);
  assert.deepEqual(s.staged, ["请根据本轮操作主动改进这个界面，沿用当前数值和仍有用的功能。" + feedbackMarker + data]);
  assert.deepEqual(s.clean, []);
  s.accept();
  await s.click("在不共享简历的新对话中起草");
  assert.deepEqual(s.clean, s.staged);
});

test("editable calculator feedback stays local through more adjustments and previews exactly the latest numbers", async t => {
  const s = await mount(t);
  s.acceptStage();
  const block = { type: "calculator" as const, title: "Cost", inputs: [
    { name: "a", label: "Hours", value: 2 }, { name: "b", label: "Rate", value: 10 },
  ], expression: "a * b", unit: "USD" };
  await s.render(block);
  assert.equal(s.host.querySelector("[data-adaptive-feedback]"), null);
  await s.render(block, true);
  await edit(s.host.querySelector("input")!, "4");
  await s.click("让 Agent 调整");
  const note = s.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="调整要求"]')!;
  assert.ok(note);
  await edit(note, "Add a weekly total.");
  await edit(s.host.querySelector("input")!, "6");
  assert.equal(note.value, "Add a weekly total.");
  assert.deepEqual(s.staged, []);
  const data = preview(s.host);
  const result = JSON.parse(data);
  assert.deepEqual(result.controls, [{ label: "Hours", value: 6 }, { label: "Rate", value: 10 }]);
  assert.equal(result.metrics[0].value, 60);
  assert.equal(result.changes, 2);
  await s.click("放入对话草稿");
  assert.deepEqual(s.staged, ["Add a weekly total." + feedbackMarker + data]);
  assert.deepEqual(s.clean, []);
});

test("custom free inputs and derived fields, including after the editor disappears, cannot enter the feedback summary", async t => {
  const s = await mount(t);
  await s.render({ type: "app", title: "Local form", source: [
    'const [v,edit]=useState(""); const [shown,set]=useState(true);',
    'return <Stack>{shown && <Textarea label="Private" value={v} onChange={edit}/>}',
    '<Text text={"Secret: "+v}/><Metric label="Entry" value={v}/>',
    '<Button label={v || "Hide"} onClick={()=>set(false)}/></Stack>;',
  ].join("\n") }, true);
  await edit(s.host.querySelector("textarea")!, "483");
  await s.click("483");
  assert.equal(s.host.querySelector("textarea"), null);
  await s.click("让 Agent 调整");
  assert.deepEqual(JSON.parse(preview(s.host)), { type: "app", title: "Local form", changes: 1 });
  await s.click("放入对话草稿");
  assert.doesNotMatch(s.staged[0]!, /483|Secret|Entry|Private/);
  await s.render({ type: "draft", label: "Your text", hint: "Before review" }, true);
  assert.equal(s.host.querySelector("[data-adaptive-feedback]"), null);
});

test("visible selections and checkboxes are shared without hidden values, unselected answers or explanation text", async t => {
  const s = await mount(t);
  await s.render({ type: "choice", question: "Pick one", options: ["First", "Second"], answer: "Second", explanation: "Confidential reason" }, true);
  await s.click("First");
  await s.click("让 Agent 调整");
  assert.deepEqual(JSON.parse(preview(s.host)).controls, [{ label: "Pick one", value: "First" }]);
  assert.doesNotMatch(preview(s.host), /Second|Confidential/);
  await s.render({ type: "checklist", title: "Launch", items: ["Plan", "Test"] }, true);
  await act(async () => s.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await s.click("让 Agent 调整");
  assert.deepEqual(JSON.parse(preview(s.host)).controls, [{ label: "Plan", value: true }, { label: "Test", value: false }]);
  await s.render({ type: "app", title: "Choice", source: [
    'const [v,set]=useState("secret-id");',
    'return <Select label="View" value={v} options={[{label:"Blue",value:"secret-id"},{label:"Red",value:"hidden-id"}]} onChange={set}/>;',
  ].join("\n") }, true);
  await s.click("让 Agent 调整");
  assert.deepEqual(JSON.parse(preview(s.host)).controls, [{ label: "View", value: "Blue" }]);
  assert.doesNotMatch(preview(s.host), /secret-id|hidden-id|Red/);
});

test("direct generation is host-only, requires an explicit preview and click, prevents repeats and leaves a draft fallback", async t => {
  const s = await mount(t);
  const sent: string[] = [];
  let finish!: (accepted: boolean) => void;
  const next = new Promise<boolean>(resolve => { finish = resolve; });
  const app = { type: "app" as const, title: "Choice", source: [
    'const [n,set]=useState(0); return <Stack><Text text={"Count: "+n}/>',
    '<Button label="Increase" onClick={()=>set(n+1)}/><Button label="Send" stageDraft="hidden"/></Stack>;',
  ].join("\n") };
  const direct = () => s.host.querySelector<HTMLButtonElement>("[data-send-feedback]");
  await s.render(app, true);
  await s.click("让 Agent 调整");
  assert.equal(direct(), null, "without send permission the draft path is the only one available");
  await s.click("让 Agent 调整");
  s.canSend(async text => { sent.push(text); return next; });
  await s.render(app, true);
  await s.click("Increase");
  assert.deepEqual(sent, []);
  assert.equal(direct(), null);
  await s.click("让 Agent 调整");
  assert.deepEqual(sent, []);
  assert.ok(direct()?.textContent?.includes("发送并生成下一版"));
  const data = preview(s.host);
  await act(async () => { direct()!.click(); direct()!.click(); });
  assert.equal(sent.length, 1);
  assert.equal(sent[0], "请根据本轮操作主动改进这个界面，沿用当前数值和仍有用的功能。" + feedbackMarker + data);
  assert.equal(direct()?.disabled, true);
  assert.deepEqual(s.staged, []);
  await act(async () => { finish(false); await next; });
  assert.match(s.host.textContent!, /未发送/);
  s.acceptStage();
  await s.click("放入对话草稿");
  assert.deepEqual(s.staged, sent);
});

test("feedback is bounded and filters private labels and long identifiers from large custom displays", async t => {
  const s = await mount(t);
  const source = 'return <Stack><Text text="PIN: 7812"/><Text text="ID 125511721"/>' +
    Array.from({ length: 16 }, (_, i) => '<Checkbox label="' + ("Item" + i + " sample ".repeat(8)) + '" checked={true}/>').join("") +
    Array.from({ length: 8 }, (_, i) => '<Metric label="' + ("Value" + i + " sample ".repeat(8)) + '" value="45"/>').join("") +
    '</Stack>;';
  await s.render({ type: "app", title: "Metrics", source }, true);
  await s.click("让 Agent 调整");
  const data = preview(s.host);
  assert.ok(data.length <= 1800 && !data.includes("\n"));
  assert.doesNotMatch(data, /PIN|7812|125511721/);
  assert.ok(JSON.parse(data).controls.length > 0);
});

test("multiple counters in a single visible line retain their separate labels and values", async t => {
  const s = await mount(t);
  await s.render({ type: "app", title: "Usage", source: 'return <Text text="可用 4 · 已用 2"/>;' }, true);
  await s.click("让 Agent 调整");
  assert.deepEqual(JSON.parse(preview(s.host)).metrics, [{ label: "可用", value: 4 }, { label: "已用", value: 2 }]);
});

test("a loading Catalog has no iteration action and unaccepted changes cannot send the previous frame", async t => {
  const s = await mount(t);
  const sent: string[] = [];
  s.canSend(async text => { sent.push(text); return true; });
  const load = s.pause();
  await s.render({ type: "app", title: "Count", source:
    'const [n,set]=useState(1);return <Stack><Text text={"Count: "+n}/><Button label="More" onClick={()=>set(n+1)}/></Stack>;' }, true);
  assert.equal(s.host.querySelector("[data-adaptive-feedback]"), null);
  await load();
  await s.click("让 Agent 调整");
  const pending = s.pause();
  await s.click("More");
  const send = s.host.querySelector<HTMLButtonElement>("[data-send-feedback]")!;
  assert.ok(send.disabled);
  await act(async () => send.click());
  assert.deepEqual(sent, []);
  await pending();
  assert.equal(JSON.parse(preview(s.host)).metrics[0].value, 2);
  await s.click("发送并生成下一版");
  assert.equal(sent.length, 1);
  assert.match(s.host.textContent!, /已发送/);
});
