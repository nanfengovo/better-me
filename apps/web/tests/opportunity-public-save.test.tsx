import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import {
  addOpportunity, emptyOpportunityLibrary, mergeOpportunityLibraries, readOpportunityLibrary, saveOpportunityLibrary,
  setOpportunityStarred, updateApplication, type OpportunityInput,
} from "../src/lib/opportunities.ts";

const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context);
} });
const dom = new Window({ url: "https://public-opportunity-fixture.invalid" });
const { document } = dom;
const React = await import("react");
const globals = {
  window: dom, document, navigator: dom.navigator, localStorage: dom.localStorage, CustomEvent: dom.CustomEvent,
  HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement, Element: dom.Element, Node: dom.Node,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true, React,
};
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog.tsx");
const { OpportunityWorkspace } = await import("../src/components/OpportunityWorkspace.tsx");
const { act, createElement: h } = React;
const originalFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  dom.localStorage.clear();
  document.body.replaceChildren();
  globalThis.fetch = originalFetch;
});
after(() => {
  hooks.deregister();
  dom.happyDOM.abort();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const published = (id: string): OpportunityInput => ({
  company: "Example", title: "Developer", description: "Published description", sourcePlatform: "Greenhouse",
  sourceJobId: id, sourceUrl: "https://job-boards.greenhouse.io/example/jobs/" + id,
});
const at = "2026-01-01T01:02:03.000Z";
function unstarred(sourceUrl = published("42").sourceUrl) {
  const saved = addOpportunity(emptyOpportunityLibrary(), { ...published("42"), sourceUrl, description: "Previous JD" }, at);
  const interview = updateApplication(saved.library, saved.job.id, {
    stage: "interview", notes: "Keep these notes", nextAction: "Prepare examples", nextActionAt: "2026-02-01T01:02:03Z",
  }, { now: at });
  return setOpportunityStarred(interview, saved.job.id, false, at);
}

async function preview(jobs: OpportunityInput[]) {
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "/api/opportunities/source");
    assert.deepEqual(JSON.parse(String(init?.body)), { provider: "greenhouse", company: "example" });
    return Response.json({ jobs, provider: "greenhouse", company: "example", truncated: false, observedAt: at,
      sourceUrl: "https://boards-api.greenhouse.io/v1/boards/example/jobs?content=true" });
  };
  const noop = () => {};
  const host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => root.render(h(UiPreferencesProvider, {
    initialPreferences: { locale: "zh", theme: "light" },
    children: h(ConfirmationProvider, { children: h(OpportunityWorkspace, {
      onSeedConsumed: noop, onOpenJd: noop, onOpenNetworkSettings: noop, linkedResumeNames: {},
      getCurrentResumeMaterial: () => { throw Error("Unexpected resume access"); },
      onAnalyze: noop, onPrepare: noop, onCreateResume: noop,
    }) }),
  })));
  const panel = host.querySelector<HTMLDetailsElement>(".opportunity-source-panel")!;
  panel.open = true;
  const input = panel.querySelector(".opportunity-source-field input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, "example");
    input.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await act(async () => {
    panel.querySelector("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
    await nextTurn();
  });
  const rows = panel.querySelectorAll<HTMLInputElement>(".opportunity-source-job-select input");
  assert.equal(rows.length, jobs.length);
  const submit = panel.querySelector<HTMLButtonElement>(".opportunity-source-import-btn")!;
  assert.equal(submit.disabled, true);
  return async (...indexes: number[]) => {
    for (const index of indexes) await act(async () => rows[index]!.click());
    assert.equal(submit.disabled, false);
    await act(async () => submit.click());
  };
}

test("only an explicit public save restores the matching bookmark and preserves the original application", async () => {
  const before = saveOpportunityLibrary(unstarred());
  const original = before.jobs[0]!;
  assert.ok(original.unstarredAt);
  const incoming = addOpportunity(emptyOpportunityLibrary(), published("42")).library;
  assert.deepEqual(mergeOpportunityLibraries(before, incoming).library.jobs, before.jobs);
  const save = await preview([published("42"), published("43")]);
  assert.deepEqual(readOpportunityLibrary().library.jobs, before.jobs);
  await save(1);
  const separate = readOpportunityLibrary().library;
  assert.equal(separate.jobs.length, 2);
  assert.deepEqual(separate.jobs.find(job => job.id === original.id), original);
  await save(0, 1);
  const after = readOpportunityLibrary().library;
  assert.equal(after.jobs.length, 2);
  const restored = after.jobs.find(job => job.id === original.id)!;
  assert.equal(restored.unstarredAt, undefined);
  assert.deepEqual({ ...restored, updatedAt: original.updatedAt, unstarredAt: original.unstarredAt }, original);
  assert.deepEqual(after.jobs.find(job => job.sourceJobId === "43"), separate.jobs.find(job => job.sourceJobId === "43"));
  assert.match(document.body.textContent ?? "", /恢复收藏 1/);
  await save(0);
  assert.deepEqual(readOpportunityLibrary().library.jobs, after.jobs);
});

test("ambiguous legacy records abort a public save batch without adding or restoring any job", async () => {
  const left = unstarred("https://careers.example.invalid/jobs/old");
  const right = unstarred("https://careers.example.invalid/jobs/other");
  const before = saveOpportunityLibrary({ ...left, jobs: [...left.jobs, ...right.jobs] });
  const save = await preview([published("43"), published("42")]);
  await save(0, 1);
  assert.deepEqual(readOpportunityLibrary().library, before);
  assert.match(document.body.textContent ?? "", /核对岗位编号/);
});
