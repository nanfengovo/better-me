import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { z } from "zod";
import { activateStorageOwner } from "../src/lib/private-storage";

const dom = new Window({ url: "http://workspace-recovery.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator,
  localStorage: dom.localStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { useWorkspaceRecovery } = await import("../src/lib/use-workspace-recovery");
const { useWorkspaceNavigation } = await import("../src/lib/workspace-navigation");
const schema = z.object({ text: z.string(), turns: z.array(z.string()) }).strict();
const fresh = () => ({ text: "", turns: [] as string[] });
let root: ReturnType<typeof createRoot> | undefined;
let recovery: ReturnType<typeof useWorkspaceRecovery<z.infer<typeof schema>>>;
function Probe({ scope }: { scope: string }) { recovery = useWorkspaceRecovery(scope, schema, fresh); return React.createElement("output", null, recovery.error || recovery.value.text); }
async function mount(scope = "workspace-a") {
  await React.act(async () => {
    root?.unmount();
    dom.document.body.replaceChildren();
    const container = dom.document.createElement("main"); dom.document.body.append(container);
    root = createRoot(container as unknown as Element); root.render(React.createElement(Probe, { scope }));
  });
}
test.afterEach(async () => { await React.act(async () => { root?.unmount(); root = undefined; }); dom.localStorage.clear(); activateStorageOwner(undefined); });
test.after(() => dom.happyDOM.abort());

test("accepted input is saved synchronously before an immediate unmount and restores with a fresh mount", async () => {
  await mount();
  await React.act(async () => {
    recovery.field("text", "来不及等自动保存的草稿");
    recovery.field("turns", turns => [...turns, "第一轮", "第二轮"]);
    assert.match(dom.localStorage.getItem("betterme.recovery.v1:workspace-a")!, /来不及等自动保存/);
    root!.unmount(); root = undefined;
  });
  await mount(); assert.equal(recovery.restored, true);
  assert.deepEqual(recovery.value, { text: "来不及等自动保存的草稿", turns: ["第一轮", "第二轮"] });
});

test("recovery isolates owners and workspaces without claiming legacy data", async () => {
  await mount(); await React.act(async () => recovery.field("text", "旧无主数据"));
  activateStorageOwner("synthetic-owner-a"); await mount(); assert.equal(recovery.value.text, "");
  await React.act(async () => recovery.field("text", "甲的私人草稿"));
  await mount("workspace-b"); assert.equal(recovery.value.text, "");
  activateStorageOwner("synthetic-owner-b"); await mount(); assert.equal(recovery.value.text, "");
  activateStorageOwner("synthetic-owner-a"); await mount(); assert.equal(recovery.value.text, "甲的私人草稿");
});

test("an old controller keeps its captured owner after account switching", async () => {
  activateStorageOwner("synthetic-owner-a"); await mount(); const old = recovery;
  activateStorageOwner("synthetic-owner-b");
  await React.act(async () => old.field("text", "迟到的甲保存"));
  await mount(); assert.equal(recovery.value.text, "");
  activateStorageOwner("synthetic-owner-a"); await mount(); assert.equal(recovery.value.text, "迟到的甲保存");
});

test("corrupt records are preserved and an unsaved-page warning protects the fallback draft", async () => {
  const scope = "corrupt-workspace";
  const key = `betterme.recovery.v1:${scope}`, raw = '{"version":99,"precious":"旧原始内容"}';
  dom.localStorage.setItem(key, raw); await mount(scope);
  await React.act(async () => recovery.field("text", "本页新草稿"));
  assert.match(recovery.error, /无法读取/); assert.equal(dom.localStorage.getItem(key), raw);
  const event = new dom.Event("beforeunload", { cancelable: true }); dom.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true); assert.equal(recovery.value.text, "本页新草稿");
  await mount(scope);
  assert.equal(recovery.value.text, "本页新草稿", "in-app navigation must retain the fallback draft too");
  assert.equal(dom.localStorage.getItem(key), raw);
});

test("a changed record cannot be overwritten by a stale window", async () => {
  await mount("conflict-workspace"); await React.act(async () => recovery.field("text", "本窗原内容"));
  const key = "betterme.recovery.v1:conflict-workspace", other = JSON.stringify({ version: 1, value: { text: "另一窗口新内容", turns: [] } });
  dom.localStorage.setItem(key, other);
  await React.act(async () => recovery.field("text", "本窗未保存内容"));
  assert.match(recovery.error, /另一窗口/); assert.equal(recovery.value.text, "本窗未保存内容"); assert.equal(dom.localStorage.getItem(key), other);
  await mount("conflict-workspace");
  assert.equal(recovery.value.text, "本窗未保存内容"); assert.match(recovery.error, /另一窗口/);
});

test("quota failure retains the whole draft, warns on unload, and does not truncate saved history", async () => {
  await mount("quota-workspace"); await React.act(async () => recovery.field("turns", ["已保存的历史"]));
  const previous = dom.localStorage.getItem("betterme.recovery.v1:quota-workspace");
  const limited = new Proxy(dom.localStorage, { get(target, property) {
    if (property === "setItem") return () => { throw new Error("synthetic quota"); };
    const value = Reflect.get(target, property, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: limited });
  try {
    await React.act(async () => recovery.field("text", "空间不足时仍可下载的完整草稿"));
    assert.match(recovery.error, /空间不足/); assert.equal(recovery.value.text, "空间不足时仍可下载的完整草稿");
    assert.deepEqual(recovery.value.turns, ["已保存的历史"]);
    assert.equal(dom.localStorage.getItem("betterme.recovery.v1:quota-workspace"), previous);
    const event = new dom.Event("beforeunload", { cancelable: true }); dom.dispatchEvent(event); assert.equal(event.defaultPrevented, true);
    await mount("workspace-b");
    const leaving = new dom.Event("beforeunload", { cancelable: true }); dom.dispatchEvent(leaving);
    assert.equal(leaving.defaultPrevented, true, "leaving another page must still protect an unsaved draft");
    activateStorageOwner("separate-synthetic-owner"); await mount("quota-workspace");
    assert.equal(recovery.value.text, "", "another owner must never receive the retained unsaved draft");
    const otherOwnerLeaving = new dom.Event("beforeunload", { cancelable: true }); dom.dispatchEvent(otherOwnerLeaving);
    assert.equal(otherOwnerLeaving.defaultPrevented, false, "another owner's private draft cannot block this account");
    activateStorageOwner(undefined);
    await mount("quota-workspace"); assert.equal(recovery.value.text, "空间不足时仍可下载的完整草稿");
  } finally { Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: dom.localStorage }); }
  await React.act(async () => recovery.field("text", "空间恢复后重试保存"));
  assert.equal(recovery.error, "");
});

test("workspace navigation restores subtabs and browser back/forward selects the URL workspace", async () => {
  let navigation!: ReturnType<typeof useWorkspaceNavigation>;
  function NavigationProbe() { navigation = useWorkspaceNavigation(); return React.createElement("output", null, navigation.page); }
  dom.history.replaceState(null, "", "/");
  await mount();
  await React.act(async () => root!.render(React.createElement(NavigationProbe)));
  await React.act(async () => { navigation.setPage("agent"); navigation.setWorkspaceTab("design"); navigation.setAgentMode("growth"); });
  assert.equal(new URLSearchParams(dom.location.search).get("workspace"), "agent");
  await React.act(async () => {
    dom.history.replaceState(null, "", "/?workspace=resume"); dom.dispatchEvent(new dom.PopStateEvent("popstate"));
  });
  assert.equal(navigation.page, "resume");
  await React.act(async () => {
    dom.history.replaceState(null, "", "/?workspace=agent"); dom.dispatchEvent(new dom.PopStateEvent("popstate"));
  });
  assert.equal(navigation.page, "agent");
  await mount();
  await React.act(async () => root!.render(React.createElement(NavigationProbe)));
  assert.equal(navigation.page, "agent"); assert.equal(navigation.workspaceTab, "design"); assert.equal(navigation.agentMode, "growth");
});

test("explicit new-thread reconciliation preserves both windows and never overwrites divergent thread history", async () => {
  const { CompanionRecoverySchema, reconcileCompanionNewThread } = await import("../src/lib/advisor-recovery");
  const scope = "companion:synthetic-rebase";
  const key = "betterme.owner.v1:synthetic-rebase-owner:betterme.recovery.v1:" + scope;
  const freshCompanion = () => CompanionRecoverySchema.parse({ messages: [], draft: "", references: [], attachments: [], prompt: "", pending: false, threads: [] });
  let companion!: ReturnType<typeof useWorkspaceRecovery<ReturnType<typeof freshCompanion>>>;
  const makeState = (id: string, draft: string) => CompanionRecoverySchema.parse({ ...freshCompanion(), activeThreadId: id,
    messages: [{ id: id + "-message", role: "user", content: "合成问题 " + id }], draft });
  const local = makeState("th_local", "当前页旧草稿仅保留不发送");
  const other = makeState("th_other", "其他窗口草稿不覆盖");
  const envelope = (value: ReturnType<typeof freshCompanion>) => JSON.stringify({ version: 1, value });
  activateStorageOwner("synthetic-rebase-owner");
  dom.localStorage.setItem(key, envelope(local));
  function CompanionProbe() { companion = useWorkspaceRecovery(scope, CompanionRecoverySchema, freshCompanion); return React.createElement("output", null, companion.error || companion.value.draft); }
  await React.act(async () => {
    const container = dom.document.createElement("main"); dom.document.body.append(container);
    root = createRoot(container as unknown as Element); root.render(React.createElement(CompanionProbe));
  });
  dom.localStorage.setItem(key, envelope(other));
  await React.act(async () => companion.field("draft", "本窗口尚未保存的 staged 草稿"));
  assert.match(companion.error, /另一窗口/);
  assert.equal(dom.localStorage.getItem(key), envelope(other));
  await React.act(async () => {
    assert.deepEqual(companion.reconcile((page, saved) => reconcileCompanionNewThread(page, saved, { preserveDraft: true })), { ok: true });
  });
  assert.equal(companion.error, "");
  assert.equal(companion.value.messages.length, 0);
  assert.notEqual(companion.value.activeThreadId, "th_local");
  assert.notEqual(companion.value.activeThreadId, "th_other");
  assert.equal(companion.value.draft, "本窗口尚未保存的 staged 草稿");
  assert.equal(companion.value.threads.find(t => t.id === "th_local")?.inputMessage, "本窗口尚未保存的 staged 草稿");
  assert.equal(companion.value.threads.find(t => t.id === "th_other")?.inputMessage, other.draft);
  // Another tab may edit the same active thread. Plain drafts can both be
  // preserved: its draft stays with the old thread, ours goes to new.
  const sameActive = reconcileCompanionNewThread({ ...local, draft: "当前页的新草稿" }, { ...local, draft: "他窗同一会话草稿" }, { preserveDraft: true });
  assert.equal(sameActive.draft, "当前页的新草稿");
  assert.equal(sameActive.threads.find(t => t.id === "th_local")?.inputMessage, "他窗同一会话草稿");
  const before = companion.value;
  const conflicting = { ...before, threads: before.threads.map(thread => thread.id === "th_other" ? { ...thread,
    messages: [{ id: "th_other-message", role: "user" as const, content: "不兼容的另一个窗口历史" }] } : thread) };
  dom.localStorage.setItem(key, envelope(conflicting));
  await React.act(async () => {
    const result = companion.reconcile((page, saved) => reconcileCompanionNewThread(page, saved, { preserveDraft: true }));
    assert.equal(result.ok, false);
  });
  assert.match(companion.error, /同一会话存在不同记录/);
  assert.equal(companion.value.activeThreadId, before.activeThreadId);
  assert.equal(companion.value.draft, before.draft);
  assert.equal(dom.localStorage.getItem(key), envelope(conflicting));
  activateStorageOwner("another-owner");
  await React.act(async () => {
    assert.equal(companion.reconcile((page, saved) => reconcileCompanionNewThread(page, saved, { preserveDraft: true })).ok, false);
  });
  assert.equal(dom.localStorage.getItem(key), envelope(conflicting));
});

test("clean tab silently fast-forwards cross-window StorageEvent while dirty draft stays protected", async () => {
  const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const scope = "companion:synthetic-fastforward";
  const key = "betterme.owner.v1:ff-owner:betterme.recovery.v1:" + scope;
  const freshCompanion = () => CompanionRecoverySchema.parse({ messages: [], draft: "", references: [], attachments: [], prompt: "", pending: false, threads: [] });
  let companion!: ReturnType<typeof useWorkspaceRecovery<ReturnType<typeof freshCompanion>>>;
  const envelope = (value: ReturnType<typeof freshCompanion>) => JSON.stringify({ version: 1, value });
  activateStorageOwner("ff-owner");
  const initial = freshCompanion();
  dom.localStorage.setItem(key, envelope(initial));
  function CompanionProbe() { companion = useWorkspaceRecovery(scope, CompanionRecoverySchema, freshCompanion); return React.createElement("output", null, companion.error || companion.value.draft); }
  await React.act(async () => {
    root?.unmount();
    dom.document.body.replaceChildren();
    const container = dom.document.createElement("main"); dom.document.body.append(container);
    root = createRoot(container as unknown as Element); root.render(React.createElement(CompanionProbe));
  });

  // Clean tab receives updated thread messages from another tab -> silent fast-forward
  const remote1 = CompanionRecoverySchema.parse({
    ...initial,
    activeThreadId: "th_remote",
    messages: [{ id: "m1", role: "user", content: "来自另一窗口的已完成消息" }],
  });
  const remoteRaw1 = envelope(remote1);
  dom.localStorage.setItem(key, remoteRaw1);
  await React.act(async () => {
    dom.dispatchEvent(new dom.StorageEvent("storage", { key, newValue: remoteRaw1 }));
  });
  assert.equal(companion.error, "");
  assert.equal(companion.value.activeThreadId, "th_remote");
  assert.equal(companion.value.messages[0]?.content, "来自另一窗口的已完成消息");

  // Subsequent edit on the fast-forwarded clean tab succeeds without false CAS conflict
  await React.act(async () => companion.field("draft", "本窗正在输入的草稿"));
  assert.equal(companion.error, "");

  // Now dirty tab receives another window's update -> protects unsent draft
  const remote2 = CompanionRecoverySchema.parse({
    ...remote1,
    messages: [...remote1.messages, { id: "m2", role: "assistant", content: "远端回复" }],
  });
  const remoteRaw2 = envelope(remote2);
  dom.localStorage.setItem(key, remoteRaw2);
  await React.act(async () => {
    dom.dispatchEvent(new dom.StorageEvent("storage", { key, newValue: remoteRaw2 }));
  });
  assert.match(companion.error, /另一窗口/);
  assert.equal(companion.value.draft, "本窗正在输入的草稿");
  assert.equal(dom.localStorage.getItem(key), remoteRaw2);
});
