/** @jsxRuntime automatic */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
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
const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer");
const { clearPersistedInteractiveUiStateForTest, setInteractiveUiEvaluatorFactoryForTest } = await import("../src/services/interactive-ui-session");

async function waitFor(check: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  throw new Error("Timed out waiting for condition");
}

test("AgentMarkdownRenderer renders multi-block useValue JSX and PR Reading Comprehension with evidence highlighting", async () => {
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => evaluateInteractiveUiInQuickJs(engine, req),
    dispose() {},
  }));

  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const previousFetch = globalThis.fetch;
  const networkCalls: unknown[] = [];
  globalThis.fetch = async (input) => {
    networkCalls.push(input);
    throw new Error("Unexpected network request from local Radio interaction");
  };

  const markdown = [
    "为你整理了 PR 阅读理解与联动测试。",
    "",
    "```bm-ui",
    'const [pick, setPick] = useValue("pick", null);',
    'const [done, setDone] = useValue("done", false);',
    'const quote = "Maya noticed that the cache key did not include the tenant ID.";',
    "return (",
    '  <Stack gap="md">',
    '    <Row justify="between">',
    '      <Heading level={2} text="职场英文 · PR 阅读理解" />',
    '      <Badge label={done ? "已完成" : "第 1 / 1 题"} tone={done ? "good" : "accent"} />',
    "    </Row>",
    '    <Progress label="练习进度" value={done ? 1 : 0} max={1} unit="题" />',
    '    <Callout title="PR 原文" highlightText={done ? quote : ""}>',
    "      During Tuesday's code review, Maya noticed that the cache key did not include the tenant ID.",
    "    </Callout>",
    '    <Radio label="What did Maya notice?" value={pick} options={["Missing tenant ID", "Wrong date"]} onChange={(v) => !done && setPick(v)} />',
    '    <Button label="提交答案" variant="primary" disabled={done || pick === null} onClick={() => setDone(true)} />',
    "  </Stack>",
    ");",
    "```",
    "",
    "```bm-ui",
    'const [done] = useValue("done", false);',
    'return <Grid min={120}><Metric label="Status" value={done ? "Verified" : "Pending"} /><Metric label="Calls" value="0" unit="extra" /></Grid>;',
    "```",
  ].join("\n");

  try {
    await act(async () => {
      root.render(
        <UiPreferencesProvider>
          <AgentMarkdownRenderer content={markdown} replyId="reply-test-1" isDark={false} />
        </UiPreferencesProvider>,
      );
    });

    await waitFor(() => host.querySelectorAll('[data-testid="interactive-ui-block"]').length === 2);
    await waitFor(() => host.querySelectorAll('[role="radio"]').length === 2);

    assert.match(host.textContent ?? "", /Pending/);
    assert.equal(host.querySelector(".bm-iui-evidence-mark"), null);

    assert.equal(host.querySelector('[role="radiogroup"]')?.getAttribute("aria-label"), "What did Maya notice?");
    const radios = host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    assert.equal(radios[0]!.tabIndex, 0);
    assert.equal(radios[1]!.tabIndex, -1, "only one group tab stop");
    assert.equal(radios[0]!.getAttribute("data-slot"), "radio-group-item");
    assert.ok(radios[0]!.querySelector('[data-slot="radio-group-indicator"]'));
    await act(async () => {
      radios[0]!.focus();
      radios[0]!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await waitFor(() => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]?.getAttribute("aria-checked") === "true");
    assert.equal(win.document.activeElement, radios[1], "arrow selection also moves focus");
    assert.equal(radios[1]!.tabIndex, 0);
    await act(async () => {
      radios[1]!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    await waitFor(() => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[0]?.getAttribute("aria-checked") === "true");
    assert.equal(win.document.activeElement, radios[0]);

    // Apply the actual host stylesheet, not a fixture stylesheet, and
    // verify that selection follows theme tokens while retaining the card.
    const style = win.document.createElement("style");
    style.textContent = readFileSync(new URL("../src/components/agent-workspace/interactive-ui-catalog.css", import.meta.url), "utf8");
    win.document.head.append(style);
    try {
      const documentAccent = win.document.documentElement.style.getPropertyValue("--ui-accent");
      const bodyAccent = win.document.body.style.getPropertyValue("--ui-accent");
      host.style.setProperty("--ui-accent", "#b5336d");
      host.style.setProperty("--ui-accent-soft", "#f7e9f0");
      const selectedRadio = host.querySelector('[role="radio"]');
      assert.ok(selectedRadio instanceof win.Element);
      // happy-dom and the renderer declare distinct DOM Element interfaces.
      // The actual queried element is verified against the installed test window.
      const browserElement = selectedRadio as unknown as Parameters<typeof win.getComputedStyle>[0];
      const selectedStyle = win.getComputedStyle(browserElement);
      assert.equal(selectedStyle.display, "flex");
      assert.equal(selectedStyle.minHeight, "40px");
      assert.equal(selectedStyle.width, "100%");
      assert.equal(selectedStyle.borderTopColor, "#b5336d");
      assert.equal(selectedStyle.backgroundColor, "#f7e9f0");
      host.style.setProperty("--ui-accent", "#75cebb");
      assert.equal(win.getComputedStyle(browserElement).borderTopColor, "#75cebb");
      assert.equal(win.document.documentElement.style.getPropertyValue("--ui-accent"), documentAccent);
      assert.equal(win.document.body.style.getPropertyValue("--ui-accent"), bodyAccent);
    } finally {
      style.remove();
    }



    const submitBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("提交答案"),
    );
    assert.ok(submitBtn && !submitBtn.disabled);
    await act(async () => {
      submitBtn!.click();
    });

    await waitFor(() => Boolean(host.querySelector(".bm-iui-evidence-mark")));
    assert.match(host.querySelector(".bm-iui-evidence-mark")?.textContent ?? "", /cache key did not include the tenant ID/);
    assert.match(host.textContent ?? "", /Verified/);
    assert.equal(host.querySelector('[data-metric-band="true"]') !== null, true);

    const infoBtn = host.querySelector<HTMLButtonElement>(".bm-iui-info-trigger")!;
    assert.equal(host.querySelector(".bm-iui-info-popover"), null);
    await act(async () => {
      infoBtn.click();
    });
    assert.ok(host.querySelector(".bm-iui-info-popover"));
    assert.deepEqual(networkCalls, [], "Radio selection and derived UI use only the local QuickJS evaluator");
  } finally {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    setInteractiveUiEvaluatorFactoryForTest(null);
    globalThis.fetch = previousFetch;
  }
});

test("InteractiveUiCatalogRenderer renders Tabs, Checkbox, Switch, Slider, Input, Textarea, Select, Chart, Table, Accordion, Scene, and Timeline", async () => {
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => evaluateInteractiveUiInQuickJs(engine, req),
    dispose() {},
  }));

  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);

  const markdown = [
    "```bm-ui",
    'const [tab, setTab] = useState("read");',
    'const [checked, setChecked] = useState(false);',
    'const [showHint, setShowHint] = useState(true);',
    'const [dau, setDau] = useState(600);',
    'const [kw, setKw] = useState("regression");',
    'const [draft, setDraft] = useState("We postponed the release.");',
    'const [lang, setLang] = useState("zh");',
    'const [pos, setPos] = useState(500);',
    "return (",
    '  <Stack gap="md">',
    '    <Tabs value={tab} options={[{value:"read",label:"阅读"},{value:"write",label:"写作"}]} onChange={setTab} />',
    '    <Checkbox label="补充回归测试" checked={checked} onChange={setChecked} />',
    '    <Switch label="显示提示" checked={showHint} onChange={setShowHint} />',
    '    <Slider label="DAU" min={100} max={2000} step={100} value={dau} unit="人" onChange={setDau} />',
    '    <Input label="关键词" value={kw} onChange={setKw} />',
    '    <Textarea label="改写" value={draft} onChange={setDraft} />',
    '    <Select label="语言" value={lang} options={[{value:"zh",label:"中文"},{value:"en",label:"English"}]} onChange={setLang} />',
    '    <Chart kind="bar" labels={["API","Host"]} data={[330,160]} unit="CNY" />',
    '    <Table columns={["Model","Latency"]} rows={[["Sol","14.8s"],["DS","11.2s"]]} />',
    '    <Accordion title="详细解析"><Text text="Passive voice requires past participle." /></Accordion>',
    '    <Scene viewBox="0 0 200 100" label="Diagram"><circle cx={100} cy={50} r={20} fill="#0ea5e9" /></Scene>',
    '    <Timeline label="Motion" durationMs={3000} positionMs={pos} onSeek={setPos} />',
    "  </Stack>",
    ");",
    "```",
  ].join("\n");

  try {
    await act(async () => {
      root.render(
        <UiPreferencesProvider>
          <AgentMarkdownRenderer content={markdown} replyId="reply-test-all24" isDark={true} />
        </UiPreferencesProvider>,
      );
    });

    await waitFor(() => Boolean(host.querySelector(".bm-iui-timeline")));
    assert.equal(host.querySelectorAll('[role="tab"]').length, 2);
    assert.ok(host.querySelector(".bm-iui-checkbox input"));
    assert.ok(host.querySelector('[role="switch"]'));
    assert.ok(host.querySelector(".bm-iui-slider input"));
    assert.ok(host.querySelector(".bm-iui-input"));
    assert.ok(host.querySelector(".bm-iui-textarea"));
    assert.ok(host.querySelector(".bm-iui-select"));
    assert.ok(host.querySelector(".bm-iui-chart svg"));
    assert.ok(host.querySelector(".bm-iui-table"));
    assert.ok(host.querySelector(".bm-iui-accordion"));
    assert.ok(host.querySelector(".bm-iui-scene svg circle"));
    assert.ok(host.querySelector(".bm-iui-timeline"));
  } finally {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});

test("only the identical committed reply restores state, no inline, provisional or task-wide transfer", async () => {
  clearPersistedInteractiveUiStateForTest();
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => evaluateInteractiveUiInQuickJs(engine, req),
    dispose() {},
  }));

  const stagedCalls: string[] = [];
  const markdown = [
    "```bm-ui",
    'const [count, setCount] = useState(0);',
    "return (",
    '  <Stack gap="sm">',
    '    <Metric label="Clicks" value={String(count)} />',
    '    <Button label="Increment" variant="primary" onClick={() => setCount(count + 1)} />',
    '    <Button label="Continue" variant="secondary" stageDraft={`Summary: ${count} clicks`} />',
    "  </Stack>",
    ");",
    "```",
  ].join("\n");

  const {activatePrincipal}=await import("../src/lib/identity");
  const owner={id:"99999999-8888-4777-8666-000000000011",username:"test",displayName:"Test"};
  activatePrincipal(owner);
  const mountOnce = async (replyId?: string, programTaskId?: string,source=markdown,scopeKey="persist-scope") => {
    const host = win.document.createElement("div");
    win.document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <UiPreferencesProvider>
          <AgentMarkdownRenderer
            content={source}
            replyId={replyId}
            scopeKey={scopeKey}
            programTaskId={programTaskId}
            onStageDraft={(text) => { stagedCalls.push(text); return true; }}
            isDark={false}
          />
        </UiPreferencesProvider>,
      );
    });
    await waitFor(() => Boolean(host.querySelector(".bm-iui-btn")));
    return { host, root };
  };

  try {
    const drop=async (view:Awaited<ReturnType<typeof mountOnce>>)=>{
      await act(async()=>{view.root.unmount();});view.host.remove();
    };
    const increment=async (view:Awaited<ReturnType<typeof mountOnce>>)=>{
      const button=Array.from(view.host.querySelectorAll<HTMLButtonElement>("button")).find(el=>el.textContent?.includes("Increment"))!;
      await act(async()=>{button.click();});
      await waitFor(()=>(view.host.textContent??"").includes("1"));
    };
    const assertNew=async (view:Awaited<ReturnType<typeof mountOnce>>)=>{
      assert.ok((view.host.textContent??"").includes("0"),view.host.textContent??"");
      await drop(view);
    };
    const stream = await mountOnce("stream:task-42");
    await increment(stream);await drop(stream);
    const committed=await mountOnce("msg-committed-42","task-42");
    assert.ok((committed.host.textContent??"").includes("0"),"legacy stream keys must not hydrate committed replies");
    await increment(committed);
    const stageBtn = Array.from(committed.host.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Continue"),
    )!;
    await act(async () => { stageBtn.click(); });
    assert.deepEqual(stagedCalls, ["Summary: 1 clicks"]);
    assert.equal(stageBtn.getAttribute("data-staged"), "true");

    await act(async () => { committed.root.unmount(); });
    committed.host.remove();

    const remounted = await mountOnce("msg-committed-42");
    await waitFor(() => (remounted.host.textContent ?? "").includes("1"));
    await drop(remounted);
    await assertNew(await mountOnce("msg-other","task-42"));
    await assertNew(await mountOnce("msg-committed-42","task-42",markdown.replace("Clicks","New tally")));
    await assertNew(await mountOnce("msg-committed-42","task-42",markdown,"different-scope"));
    const inline=await mountOnce();await increment(inline);await drop(inline);
    await assertNew(await mountOnce());
    activatePrincipal({...owner,id:"99999999-8888-4777-8666-000000000012"});
    await assertNew(await mountOnce("msg-committed-42","task-42"));
    activatePrincipal(owner);
    const restored=await mountOnce("msg-committed-42");
    assert.ok((restored.host.textContent??"").includes("1"));
    await drop(restored);
  } finally {
    clearPersistedInteractiveUiStateForTest();
    activatePrincipal(undefined);
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});

test("P2: bm-html renders sandboxed allow-scripts iframe without allow-same-origin and blocks external URLs", async () => {
  const safeMd = [
    "```bm-html",
    "<title>Bill Ledger</title>",
    "<div>Total: $107.78</div>",
    "```",
  ].join("\n");
  const evilMd = [
    "```bm-html",
    '<script src="https://evil.example/steal.js"></script>',
    "```",
  ].join("\n");

  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <UiPreferencesProvider>
          <AgentMarkdownRenderer content={safeMd} replyId="html-safe" isDark={false} />
        </UiPreferencesProvider>,
      );
    });
    const iframe = host.querySelector<HTMLIFrameElement>("iframe");
    assert.ok(iframe, "Expected sandboxed iframe for valid bm-html");
    assert.equal(iframe!.getAttribute("sandbox"), "allow-scripts");
    assert.equal(iframe!.getAttribute("referrerpolicy"), "no-referrer");
    assert.match(iframe!.getAttribute("srcdoc") ?? "", /Content-Security-Policy/);
    assert.match(iframe!.getAttribute("srcdoc") ?? "", /connect-src &#39;none&#39;|connect-src 'none'/);

    await act(async () => {
      root.render(
        <UiPreferencesProvider>
          <AgentMarkdownRenderer content={evilMd} replyId="html-evil" isDark={false} />
        </UiPreferencesProvider>,
      );
    });
    assert.equal(host.querySelector("iframe"), null);
    assert.equal(host.querySelector('[data-testid="interactive-html-block"]')?.getAttribute("data-status"), "rejected");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("composed editable review stages the exact current multiline draft without fabricating a grade", async () => {
  clearPersistedInteractiveUiStateForTest();
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => evaluateInteractiveUiInQuickJs(engine, req),
    dispose() {},
  }));
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const submission = 'Could we validate the input first?\nThis would clarify the failure mode. 中文';
  const markdown = [
    "Proposed design review",
    "```bm-ui",
    'const [draft, setDraft] = useState("");',
    'return <Stack gap="md"><Callout title="Review context"><Text text="A function saves data before validating input." /></Callout><Textarea label="Your review" value={draft} onChange={setDraft} rows={4} /><Button label="Prepare feedback request" disabled={!draft.trim()} stageDraft={`Review this draft:\\n${draft}`} /></Stack>;',
    "```",
  ].join("\n");
  try {
    await act(async () => {
      root.render(<UiPreferencesProvider><AgentMarkdownRenderer content={markdown} replyId="review-current-draft" scopeKey="review-test" onStageDraft={(value) => { staged.push(value); return true; }} isDark={false} /></UiPreferencesProvider>);
    });
    await waitFor(() => Boolean(host.querySelector(".bm-iui-textarea")));
    const textarea = host.querySelector<HTMLTextAreaElement>(".bm-iui-textarea")!;
    const getButton = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.includes("Prepare feedback request"))!;
    assert.equal(getButton().disabled, true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "First draft");
      textarea.dispatchEvent(new win.Event("input", {bubbles: true}));
    });
    await waitFor(() => !getButton().disabled);
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, submission);
      textarea.dispatchEvent(new win.Event("input", {bubbles: true}));
    });
    await waitFor(() => host.querySelector<HTMLTextAreaElement>(".bm-iui-textarea")?.value === submission);
    await act(async () => { getButton().click(); });
    assert.deepEqual(staged, ["Review this draft:\n" + submission]);
    assert.doesNotMatch(host.textContent ?? "", /score|correct answer/i);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    clearPersistedInteractiveUiStateForTest();
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});

test("an editor cannot stage a stale draft while its local action is still being evaluated", async () => {
  clearPersistedInteractiveUiStateForTest();
  const engine = await getQuickJS();
  let releaseAction: (() => void) | undefined;
  const held = new Promise<void>(resolve => { releaseAction = resolve; });
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => {
      if (req.action) await held;
      return evaluateInteractiveUiInQuickJs(engine, req);
    },
    dispose() {},
  }));
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const markdown = [
    "```bm-ui",
    'const [draft, setDraft] = useState("Old draft");',
    'return <Stack><Textarea label="Draft" value={draft} onChange={setDraft} /><Button label="Stage review" stageDraft={draft} /></Stack>;',
    "```",
  ].join("\n");
  const stageButton = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.includes("Stage review"))!;
  try {
    await act(async () => {
      root.render(<UiPreferencesProvider><AgentMarkdownRenderer content={markdown} replyId="review-pending-draft" scopeKey="review-test" onStageDraft={(value) => { staged.push(value); return true; }} isDark={false} /></UiPreferencesProvider>);
    });
    await waitFor(() => Boolean(host.querySelector(".bm-iui-textarea")));
    const textarea = host.querySelector<HTMLTextAreaElement>(".bm-iui-textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Updated draft");
      textarea.dispatchEvent(new win.Event("input", {bubbles: true}));
      stageButton().click();
    });
    assert.deepEqual(staged, [], "the previous tree must not stage Old draft");
    assert.equal(textarea.value, "Updated draft", "typing must stay visible while the worker is pending");
    await act(async () => {
      const current = textarea.value + "!";
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, current);
      textarea.dispatchEvent(new win.Event("input", {bubbles: true}));
    });
    assert.equal(textarea.value, "Updated draft!", "rapid edits must not lose earlier input");
    releaseAction?.();
    await waitFor(() => !stageButton().disabled && host.querySelector<HTMLTextAreaElement>(".bm-iui-textarea")?.value === "Updated draft!");
    await act(async () => { stageButton().click(); });
    assert.deepEqual(staged, ["Updated draft!"]);
  } finally {
    releaseAction?.();
    await act(async () => { root.unmount(); });
    host.remove();
    clearPersistedInteractiveUiStateForTest();
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});

test("staging preserves exact whitespace and refuses oversized generated drafts instead of silently clipping", async () => {
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({ evaluate: async req => evaluateInteractiveUiInQuickJs(engine, req), dispose() {} }));
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const markdown = [
    "```bm-ui",
    'return <Stack><Button label="Exact" stageDraft={"  review\\n "}/><Button label="Too long" stageDraft={"x".repeat(4001)}/></Stack>;',
    "```",
  ].join("\n");
  try {
    await act(async () => { root.render(<UiPreferencesProvider><AgentMarkdownRenderer content={markdown} replyId="exact-stage-boundary" onStageDraft={draft => { staged.push(draft); return true; }} isDark={false} /></UiPreferencesProvider>); });
    const find = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === name)!;
    await waitFor(() => Boolean(find("Exact")));
    assert.equal(find("Too long").disabled, true);
    await act(async () => { find("Too long").click(); find("Exact").click(); });
    assert.deepEqual(staged, ["  review\n "]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});

test("a rejected local edit stays visible but cannot stage until a new valid edit is accepted", async () => {
  clearPersistedInteractiveUiStateForTest();
  const engine = await getQuickJS();
  let rejectNext = true;
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    evaluate: async (req) => {
      if (req.action && rejectNext) {
        rejectNext = false;
        throw new Error("synthetic local worker rejection");
      }
      return evaluateInteractiveUiInQuickJs(engine, req);
    },
    dispose() {},
  }));
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const markdown = [
    "```bm-ui",
    'const [draft, setDraft] = useState("Initial draft");',
    'return <Stack><Input label="Your response" value={draft} onChange={setDraft}/><Button label="Stage response" stageDraft={draft}/></Stack>;',
    "```",
  ].join("\n");
  const button = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.includes("Stage response"))!;
  try {
    await act(async () => {
      root.render(<UiPreferencesProvider><AgentMarkdownRenderer content={markdown} replyId="review-rejected-draft" scopeKey="review-test" onStageDraft={draft => { staged.push(draft); return true; }} isDark={false} /></UiPreferencesProvider>);
    });
    await waitFor(() => Boolean(host.querySelector(".bm-iui-input")));
    const input = host.querySelector<HTMLInputElement>(".bm-iui-input")!;
    const edit = async (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input,text);
      input.dispatchEvent(new win.Event("input", {bubbles: true}));
      await new Promise(r => setTimeout(r, 20));
    });
    await edit("Unconfirmed");
    assert.equal(input.value, "Unconfirmed");
    assert.equal(button().disabled, true);
    await act(async () => { button().click(); });
    assert.deepEqual(staged, []);
    await edit("Corrected and confirmed");
    await waitFor(() => !button().disabled);
    await act(async () => { button().click(); });
    assert.deepEqual(staged, ["Corrected and confirmed"]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    clearPersistedInteractiveUiStateForTest();
    setInteractiveUiEvaluatorFactoryForTest(null);
  }
});
