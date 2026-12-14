import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import type { OpportunityActionTarget } from "../src/lib/continuity-inbox";

const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
} });
// Use the static application path so the home workspace has no Host telemetry.
const win = new Window({ url: "https://betterme-synthetic.github.io/" });
const React = await import("react");
const { act } = React;
const original = new Map<string, PropertyDescriptor | undefined>();
let network = 0;
for (const [key, value] of Object.entries({
  React, window: win, document: win.document, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
  navigator: win.navigator, HTMLElement: win.HTMLElement, HTMLInputElement: win.HTMLInputElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement, HTMLButtonElement: win.HTMLButtonElement, Element: win.Element,
  Event: win.Event, CustomEvent: win.CustomEvent, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => { network++; throw Error("Offline exercise"); },
})) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { createInitialDocument } = await import("@better-me/storage");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
const { InterviewNotes } = await import("../src/components/InterviewNotes");
const { ApplicationFollowups } = await import("../src/components/ApplicationFollowups");
const { ContinuityHomeWorkspace } = await import("../src/components/ContinuityHomeWorkspace");
const { InterviewNoteFocus } = await import("../src/components/OpportunityActivity");
const { activatePrincipal } = await import("../src/lib/identity");
const { answerReviewBasis, openInterviewNotes } = await import("../src/lib/interview-notes");
const { addOpportunity, emptyOpportunityLibrary, recordDirectInterview, recordInterviewInvitation, saveOpportunityLibrary, opportunityDateTimeInput } =
  await import("../src/lib/opportunities");
const doc = createInitialDocument();
const workspace = "workspace-1";
const owner = { id: crypto.randomUUID(), username: "fixture", displayName: "Fixture" };
let root: ReturnType<typeof createRoot> | undefined;
const noop = () => {};
async function close() {
  await act(async () => root?.unmount());
  root = undefined;
  win.document.body.replaceChildren();
}
afterEach(async () => {
  await close();
  activatePrincipal(undefined);
  win.localStorage.clear();
  assert.equal(network, 0);
});
after(async () => {
  hooks.deregister();
  await win.happyDOM.close();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function fixture(direct = false) {
  activatePrincipal(owner);
  const past = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const added = addOpportunity(emptyOpportunityLibrary(), { company: "合成企业", title: "支付后端", description: "支付幂等" }, past(70));
  const input = { id: "round-a", confirmed: true, round: "技术一面", occurredAt: past(48), timeZone: "Asia/Shanghai" };
  const library = saveOpportunityLibrary(direct ? recordDirectInterview(added.library, added.job.id, input) :
    recordInterviewInvitation(added.library, added.job.id, { ...input, closePrevious: false, scheduledAt: past(36), channel: "视频", summary: "面试邀请" }));
  const job = library.jobs[0]!;
  const round = job.application.interviews![0]!;
  const scope = { workspace, jobId: job.id, interviewId: round.id };
  const store = openInterviewNotes(scope);
  const article = { occurredAt: past(36), questions: [{ id: "question-1", question: "支付怎么防重？", answer: "只说了加锁", improve: "说清去重键和原子性" }] };
  const opened: OpportunityActionTarget[] = [];
  function open(_job: unknown, target?: OpportunityActionTarget) { if (target) opened.push(target); }
  async function mount(workspaceKey = workspace, focus: OpportunityActionTarget | null = null) {
    if (!root) {
      const container = win.document.createElement("div");
      win.document.body.append(container);
      root = createRoot(container as unknown as HTMLElement);
    }
    await act(async () => {
      root!.render(<UiPreferencesProvider><ConfirmationProvider>
        <ContinuityHomeWorkspace workspaceKey={workspaceKey} active factBase={doc.factBase} activeResume={doc.resumeViews[0]!}
          resumeCount={1} issues={[]} onNavigate={noop} onOpenResumeDiscovery={noop} onOpenJobSearch={noop} onOpenInventory={noop}
          onOpenGrowthWorkshop={noop} onAnalyzeOpportunity={noop} onOpenOpportunity={open} />
        <ApplicationFollowups workspaceKey={workspaceKey} jobs={library.jobs} onOpen={open} />
        <InterviewNoteFocus.Provider value={focus}>
          <InterviewNotes workspaceKey={workspaceKey} job={job} claims={[]} round={round} materialLabel="面试版本" renderAnalysis={() => null} />
        </InterviewNoteFocus.Provider>
      </ConfirmationProvider></UiPreferencesProvider>);
    });
  }
  return { store, article, opened, mount };
}
function button(label: string) {
  const node = [...win.document.querySelectorAll<import("happy-dom").HTMLButtonElement>(".interview-notes button")].find(node => node.textContent === label);
  assert.ok(node, `missing ${label}`);
  return node;
}
async function click(label: string) {
  await act(async () => { button(label).click(); });
}
async function fill(label: string, value: string) {
  const field = [...win.document.querySelectorAll("[data-question-practice] label")]
    .find(row => row.textContent?.includes(label))?.querySelector("input,textarea,select");
  assert.ok(field, `missing ${label}`);
  await act(async () => {
    const select = field.tagName === "SELECT";
    const proto = select ? win.HTMLSelectElement.prototype : field.tagName === "INPUT" ? win.HTMLInputElement.prototype : win.HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new win.Event(select ? "change" : "input", { bubbles: true }));
  });
}
function expectAction(action?: string) {
  for (const selector of [".continuity-inbox-item[data-kind='job']", ".application-queue-item"]) {
    const rows = win.document.querySelectorAll(selector);
    assert.equal(rows.length, action ? 1 : 0, selector);
    if (action) assert.equal(rows[0]!.getAttribute("data-action"), action);
  }
}
async function answer(verdict: "met" | "retry", evidence: string) {
  await fill("本次回答", "用请求号作为幂等键，并在同一个事务写入去重记录和结果。");
  await fill("自评结果", verdict);
  await fill("判断依据", evidence);
}
async function attest() {
  await act(async () => { win.document.querySelector<import("happy-dom").HTMLInputElement>("[data-question-practice] input[type=checkbox]")!.click(); });
}

test("J11 · the original question has one linked action through the first practice, independent retest, resolution and reopening", async () => {
  const { store, article, opened, mount } = fixture();
  await mount();
  expectAction("interview");
  await act(async () => { store.save(article, 0); });
  expectAction("review");
  await act(async () => { store.save(article, store.read()!.revision, "committed"); });
  expectAction();
  await click("查看笔记");
  await click("安排练习");
  await fill("下次练习或复测时间", opportunityDateTimeInput(new Date(Date.now() - 3_600_000).toISOString()));
  await click("保存计划");
  expectAction("practice");
  await click("记录练习");
  await answer("met", "首答只说了锁，本次讲清去重键和事务边界。");
  await click("保存练习");
  expectAction("retest");
  await act(async () => {
    win.document.querySelector<import("happy-dom").HTMLButtonElement>('.continuity-inbox-item[data-action="retest"] .continuity-inbox-title-btn')!.click();
    win.document.querySelector<import("happy-dom").HTMLButtonElement>('.application-queue-item[data-action="retest"]')!.click();
  });
  assert.deepEqual(opened, [{ section: "review", itemId: "question-1" }, { section: "review", itemId: "question-1" }]);
  await close();
  await mount(workspace, opened[0]);
  await click("独立换题复测");
  await fill("新题题面", "支付 怎么 防重？");
  await answer("met", "状态和幂等记录在同一事务提交。");
  assert.equal(button("保存复测").disabled, true);
  await attest();
  await click("保存复测");
  assert.match(win.document.body.textContent!, /换一道未练过的新题/);
  expectAction("retest");
  await fill("新题题面", "订单回调多次到达时怎么避免重复扣款？");
  await click("保存复测");
  expectAction();
  await close();
  await mount(workspace, opened[0]);
  assert.match(win.document.body.textContent!, /独立复测已达标/);
  assert.match(win.document.body.textContent!, /状态和幂等记录在同一事务提交/);
  assert.equal(store.read()!.questions[0]!.plan?.attempts.length, 2);
  await click("重新安排复测");
  expectAction("retest");
  await click("独立换题复测");
  await fill("新题题面", "库存消息重复投递如何处理？");
  await answer("retry", "缺少库存扣减失败后的补偿流程。");
  await attest();
  await click("保存复测");
  expectAction("practice");
  assert.match(win.document.body.textContent!, /缺少库存扣减失败后的补偿流程/);
  await click("记录练习");
  await answer("retry", "有事务边界，仍遗漏回放策略。");
  await click("保存练习");
  expectAction("practice");
  await click("调整计划");
  await fill("达标标准", "同时说明重复消息的回放与死信处理");
  await click("保存计划");
  expectAction("practice");
  assert.equal([...win.document.querySelectorAll("[data-question-practice] button")].some(item => item.textContent === "独立换题复测"), false);
});

test("unfinished practice and retest inputs survive collapse, block competing edits and remain available on conflict", async () => {
  const { store, article, mount } = fixture(true);
  const note = store.save(article, 0, "committed");
  store.plan("question-1", { criterion: "说明原子性", dueAt: new Date().toISOString() }, note.revision);
  await mount();
  await click("查看笔记");
  await click("记录练习");
  await answer("met", "首答的依据");
  assert.equal(button("编辑笔记").disabled, true);
  await click("收起笔记");
  assert.equal(win.document.querySelector(".interview-notes")!.getAttribute("data-interview-note-unsaved"), "true");
  await click("查看笔记");
  assert.equal(win.document.querySelectorAll("[data-question-practice] textarea")[1]!.value, "首答的依据");
  await click("保存练习");
  assert.equal(button("编辑笔记").disabled, false);
  assert.equal(win.document.querySelector(".interview-notes")!.getAttribute("data-interview-note-unsaved"), "false");
  await click("独立换题复测");
  await fill("新题题面", "网络重试有哪些风险？");
  await answer("met", "复测时我补充了幂等键。");
  await attest();
  await click("收起笔记");
  await act(async () => {
    const saved = store.read()!;
    store.plan("question-1", { criterion: "另一个窗口修改了标准", dueAt: new Date().toISOString() }, saved.revision);
  });
  await click("查看笔记");
  const inputs = win.document.querySelectorAll("[data-question-practice] textarea");
  assert.equal(inputs[0]!.value, "网络重试有哪些风险？");
  assert.equal(inputs[2]!.value, "复测时我补充了幂等键。");
  assert.match(win.document.querySelector(".interview-note-error")!.textContent!, /另一窗口/);
  assert.ok(button("下载本页草稿"));
  assert.equal(store.read()!.questions[0]!.plan?.criterion, "另一个窗口修改了标准");
});

test("a direct interview opens the correct note and never exposes another workspace's or account's question", async () => {
  const { store, article, mount } = fixture(true);
  const note = store.save(article, 0, "committed");
  store.plan("question-1", { criterion: "说明原子性", dueAt: new Date().toISOString() }, note.revision);
  await mount();
  expectAction("practice");
  await mount("unrelated-workspace");
  expectAction("review");
  assert.doesNotMatch(win.document.body.textContent!, /支付怎么防重/);
  await mount();
  expectAction("practice");
  await act(async () => { activatePrincipal({ id: crypto.randomUUID(), username: "other", displayName: "Other" }); });
  assert.doesNotMatch(win.document.body.textContent!, /支付怎么防重/);
  assert.equal(win.document.querySelector('[data-action="practice"]'), null);
});

test("J12 each local suggestion stays optional, survives a schedule edit and offers a new retest without exposing an answer", async () => {
  const { store, article, mount } = fixture(true);
  const note = store.save(article, 0, "committed");
  const row = note.questions[0]!;
  await mount();
  await click("查看笔记");
  await click("本机分析首答");
  // The static test origin must not receive the answer, even when a review is requested.
  assert.match(win.document.body.textContent!, /请在本机 BetterMe/);
  const advice = {
    runtime: { model: "synthetic", modelDigest: "a".repeat(64) }, basis: answerReviewBasis(note, row),
    quote: row.answer, addressed: "提到了锁", gap: "未说明同时写入的处理方式", criterion: "说明写入冲突和重试",
    followUp: "多个消费者同时收到同一条消息会怎样？",
  };
  await act(async () => { store.saveAnswerReview(row.id, advice, note.revision); });
  assert.match(win.document.body.textContent!, /未说明同时写入的处理方式/);
  assert.doesNotMatch(win.document.body.textContent!, /多个消费者/);
  await click("安排练习");
  const field = () => win.document.querySelector<import("happy-dom").HTMLTextAreaElement>("[data-question-practice] textarea")!;
  assert.equal(field().value, row.improve);
  await click("采用建议标准");
  assert.equal(field().value, advice.criterion);
  assert.equal(store.read()?.questions[0]?.plan, undefined);
  await click("保存计划");
  await click("调整计划");
  await fill("下次练习或复测时间", opportunityDateTimeInput(new Date(Date.now() - 3_600_000).toISOString()));
  await click("保存计划");
  await close();
  await mount();
  await click("查看笔记");
  assert.match(win.document.body.textContent!, /未说明同时写入的处理方式/);
  await click("记录练习");
  await answer("met", "首答补充了冲突处理");
  await click("保存练习");
  await click("独立换题复测");
  assert.equal(field().value, "");
  await click("使用本机生成的新题");
  assert.equal(field().value, advice.followUp);
  assert.equal(button("保存复测").disabled, true);
  await answer("met", "用另一场景解释了幂等控制");
  await attest();
  await click("保存复测");
  assert.equal(store.read()?.questions[0]?.plan?.attempts.at(-1)?.prompt, advice.followUp);
  expectAction();
});
