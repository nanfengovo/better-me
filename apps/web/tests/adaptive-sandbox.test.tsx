/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import { getQuickJS } from "quickjs-emscripten";
import { TEXT_REVIEW_MARKER, TEXT_REVIEW_PREFIX } from "@better-me/agent-contracts";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";
import type { ComponentProps } from "react";

registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
} });
const win = new Window({ url: "https://adaptive-ui.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "SVGElement", "Element", "Node", "Event",
  "CustomEvent", "localStorage", "matchMedia"] as const) {
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true, writable: true });
}
const React = await import("react");
Object.defineProperty(globalThis, "React", { value: React, configurable: true });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { setInteractiveUiEvaluatorFactoryForTest } = await import("../src/services/interactive-ui-session");
const { AdaptiveSandbox } = await import("../src/components/AdaptiveSandbox");
const { activatePrincipal, identityGenerationSnapshot } = await import("../src/lib/identity");
type Block = ComponentProps<typeof AdaptiveSandbox>["block"];

async function mount(t: TestContext) {
  const engine = await getQuickJS();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const drafts: string[] = [];
  let calls = 0;
  const sources: string[] = [];
  let accept = true;
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    async evaluate(request) { calls++; sources.push(...request.blocks.map(block => block.source)); return evaluateInteractiveUiInQuickJs(engine, request); },
    dispose() {},
  }));
  t.after(async () => {
    await act(async () => root.unmount());
    setInteractiveUiEvaluatorFactoryForTest(null);
    host.remove();
    activatePrincipal(undefined);
    win.localStorage.clear();
  });
  const render = (block: Block, committed = true, attemptKey = "attempt", canStage = true) => act(async () => {
    root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <AdaptiveSandbox block={block} committed={committed} isDark={false} attemptKey={attemptKey}
        onStageDraft={canStage ? text => { drafts.push(text); return accept; } : undefined}/>
    </UiPreferencesProvider>);
  });
  const click = async (target?: HTMLElement | null) => {
    assert.ok(target, host.textContent ?? "");
    await act(async () => target.click());
  };
  const input = async (value: string, index = 0) => {
    const element = host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")[index];
    assert.ok(element, host.textContent ?? "");
    const proto = element.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
  const hide = () => act(async () => root.render(null));
  return { host, click, input, button, drafts, render, hide, sources, calls: () => calls, allowStage: (ok: boolean) => { accept = ok; } };
}

test("draft preview persists into the accepted reply, guards the exact original and leaves a failed handoff editable", async t => {
  const s = await mount(t);
  const block = { type: "draft", label: "Your draft", hint: 'Untrusted "); return `$' + '{draft}`; //\n说明' } as const;
  await s.render(block, false);
  const text = "My first draft";
  const editor = () => s.host.querySelector("textarea")!;
  assert.equal(editor().value, "");
  assert.ok(s.host.textContent?.includes(block.hint));
  await s.input(text);
  assert.match(s.host.textContent!, /3 词/);
  assert.match(s.host.textContent!, /14 字符/);
  assert.ok(s.button("起草点评请求")?.disabled);
  await s.click(s.button("起草点评请求"));
  assert.deepEqual(s.drafts, []);
  await s.render({ ...block });
  assert.equal(editor().value, text);
  s.allowStage(false);
  await s.click(s.button("起草点评请求"));
  assert.equal(editor().value, text);
  assert.match(s.host.textContent!, /保留/);
  await s.input("Second draft\n" + TEXT_REVIEW_MARKER);
  await s.click(s.button("起草点评请求"));
  await s.input("a".repeat(4001));
  assert.ok(s.button("起草点评请求")?.disabled);
  assert.equal(editor().value.length, 4001);
  s.allowStage(true);
  const edited = "  Rewrite.\n保持原样 ";
  await s.input(edited);
  await s.click(s.button("起草点评请求"));
  assert.deepEqual(s.drafts, [text, edited].map(value => TEXT_REVIEW_PREFIX + TEXT_REVIEW_MARKER + value));
  assert.equal(editor().value, edited);
  await s.render(block, true, "other attempt");
  assert.equal(editor().value, "");
  assert.equal(win.localStorage.getItem("betterme.iui.state.v2"), null);
});

test("choice shows no answer before submission, explains the exact selection and resets", async t => {
  const s = await mount(t);
  const explanation = 'The second option includes "because".';
  await s.render({ type: "choice", question: "Choose one", options: ["A", "B"], answer: "B", explanation });
  const options = () => s.host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  assert.equal(options().length, 2);
  assert.ok(s.button("提交答案")?.disabled);
  await s.click(options()[0]);
  assert.ok(!s.host.textContent?.includes(explanation));
  await s.click(s.button("提交答案"));
  assert.ok(s.host.textContent?.includes(explanation));
  assert.match(s.host.textContent!, /参考答案.*B/);
  await s.click(s.button("重试"));
  assert.ok(!s.host.textContent?.includes(explanation));
  assert.equal(s.host.querySelector('[aria-checked="true"]'), null);
  await s.click(options()[1]);
  await s.click(s.button("提交答案"));
  assert.match(s.host.textContent!, /答对了/);
  assert.deepEqual(s.drafts, []);
});

test("checklist derives progress solely from the current local checks", async t => {
  const s = await mount(t);
  await s.render({ type: "checklist", title: "Paperwork", items: ["Check the date", "Keep a copy"] }, false);
  const progress = () => s.host.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow");
  const check = (index: number) => s.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index];
  assert.equal(progress(), "0");
  await s.click(check(1)); assert.equal(progress(), "1");
  await s.click(check(0)); assert.equal(progress(), "2");
  await s.click(check(1)); assert.equal(progress(), "1");
  assert.deepEqual(s.drafts, []);
});

test("calculator updates for signed decimals, rejects missing inputs and zero division and never evaluates invalid expressions", async t => {
  const s = await mount(t);
  const block = { type: "calculator" as const, title: "Average", inputs: [
    { name: "total", label: "Total", value: 90 }, { name: "days", label: "Days", value: 3 },
  ], expression: "total / days", unit: "km" };
  await s.render(block);
  const result = () => s.host.querySelector(".bm-iui-metric dd")?.textContent;
  assert.match(result()!, /30.*km/);
  await s.input("-12.6"); assert.match(result()!, /-4\.2.*km/);
  await s.input("0", 1); assert.equal(result(), undefined);
  await s.input(""); await s.input("2", 1); assert.equal(result(), undefined);
  await s.input("1.2"); assert.match(result()!, /0\.6.*km/);
  await s.click(s.button("恢复初始值"));
  assert.match(result()!, /30.*km/);
  await s.render({ ...block, expression: "total + days" });
  await s.input("1000000000000");
  assert.match(result()!, /1000000000003.*km/);
  const count = s.calls();
  await s.render({ ...block, expression: "total / days; alert(0)" });
  assert.equal(s.calls(), count);
  assert.equal(result(), undefined);
  assert.deepEqual(s.drafts, []);
});

test("authored app has no evaluator in preview, no draft privileges and shares no state with trusted controls", async t => {
  const s = await mount(t);
  const app = { type: "app" as const, title: "Counter", source: [
    'const [n,set] = useState("seed");',
    'return <Stack><Text text={n}/><Button label="Next" onClick={()=>set("changed")}/>',
    '<Button label="Try to stage" stageDraft="forged"/></Stack>;',
  ].join("\n") };
  await s.render(app, false);
  assert.equal(s.calls(), 0);
  assert.equal(s.button("Next"), undefined);
  await s.render(app);
  assert.ok(s.button("Try to stage")?.disabled);
  await s.click(s.button("Try to stage"));
  await s.click(s.button("Next"));
  assert.match(s.host.textContent!, /changed/);
  await s.render({ type: "draft", label: "Edit", hint: "One sentence" });
  assert.equal(s.host.querySelector("textarea")!.value, "");
  assert.deepEqual(s.drafts, []);
});

test("a history draft with no staging capability keeps its button disabled after typing", async t => {
  const s = await mount(t);
  await s.render({ type: "draft", label: "Note", hint: "Write" }, true, "history", false);
  await s.input("Only in history");
  assert.ok(s.button("起草点评请求")?.disabled);
  assert.deepEqual(s.drafts, []);
});

test("only an accepted first-party draft resumes for its own declaration, slot and account generation", async t => {
  const s = await mount(t);
  const owner = { id: "00000000-0000-4000-8000-000000000001", username: "owner", displayName: "Owner" };
  activatePrincipal(owner);
  const key = (slot = 0, conversation = "thread") =>
    JSON.stringify([identityGenerationSnapshot(), "root", conversation, "task", "user", slot]);
  const originalKey = key();
  const block = { type: "draft" as const, label: "Draft", hint: "Write" };
  const editor = () => s.host.querySelector("textarea")!;
  const resume = async (text: string) => {
    await s.render(block, true, key());
    for (let i = 0; i < 30 && editor()?.value !== text; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    }
    assert.equal(editor()?.value, text);
  };
  const note = '  Private note "one".\n保留空格 ';
  await s.render(block, false, key());
  await s.input(note);
  await s.render(block, true, key());
  await s.hide();
  await resume(note);
  assert.deepEqual(s.drafts, []);
  await s.click(s.button("起草点评请求"));
  assert.deepEqual(s.drafts, [TEXT_REVIEW_PREFIX + TEXT_REVIEW_MARKER + note]);
  const updated = "New private text";
  await s.input(updated);
  await s.render({ ...block, hint: "Changed" }, true, key());
  assert.equal(editor().value, "");
  await s.render(block, true, key(1));
  assert.equal(editor().value, "");
  await s.render(block, true, key(0, "another thread"));
  assert.equal(editor().value, "");
  const app = { type: "app" as const, title: "Unrelated", source: 'const [v,set]=useState("");return <Textarea label="App" value={v} onChange={set}/>;' };
  await s.render(app, true, key());
  assert.equal(editor().value, "");
  await s.input("App input");
  await resume(updated);
  assert.equal(s.drafts.length, 1);
  assert.ok(s.sources.every(code => !code.includes("Private note") && !code.includes(updated) && !code.includes(owner.id)));
  assert.equal(win.localStorage.getItem("betterme.iui.state.v2"), null);

  await act(async () => activatePrincipal({ ...owner, id: "00000000-0000-4000-8000-000000000002" }));
  assert.ok(!editor()?.value);
  await s.hide();
  await s.render(block, true, originalKey);
  assert.equal(editor().value, "");
  await s.hide();
  activatePrincipal(owner);
  await resume("");
});

test("withdrawn previews and emptied drafts leave nothing to restore", async t => {
  const s = await mount(t);
  activatePrincipal({ id: "00000000-0000-4000-8000-000000000003", username: "tester", displayName: "Tester" });
  const key = JSON.stringify([identityGenerationSnapshot(), "root", "chat", "task", "user", 0]);
  const block = { type: "draft" as const, label: "Note", hint: "Write" };
  await s.render(block, false, key);
  await s.input("Withdrawn preview");
  await s.hide();
  await s.render(block, true, key);
  assert.equal(s.host.querySelector("textarea")?.value, "");
  await s.input("Then erased");
  await s.input("");
  await s.hide();
  await s.render(block, true, key);
  assert.equal(s.host.querySelector("textarea")?.value, "");
});
