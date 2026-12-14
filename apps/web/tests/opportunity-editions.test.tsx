import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import mammoth from "mammoth";
import React, { act } from "react";
import { careerTaskSourceFingerprint, createCareerTaskResume } from "@better-me/core";
import { createInitialDocument, type DocumentVersion } from "@better-me/storage";
import { activatePrincipal } from "../src/lib/identity";
import { addOpportunity, emptyOpportunityLibrary, freezeOpportunityJd, recordOpportunityMaterial, saveOpportunityLibrary } from "../src/lib/opportunities";
import { matchingEditionMaterial, resolveOpportunityEdition, type EditionMaterial } from "../src/lib/opportunity-edition";
import { openJobDraft, removeResumeView } from "../src/lib/resume-views";
import type { EditionActionRequest } from "../src/components/OpportunityEditions";

const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context);
} });
after(() => hooks.deregister());

async function fixture() {
  const role = { company: "Synthetic A", title: "Payments", description: "Test APIs" };
  const b = addOpportunity(emptyOpportunityLibrary(), { ...role, company: "Synthetic B" });
  const a = addOpportunity(b.library, role);
  const frozen = freezeOpportunityJd(a.library, a.job.id);
  const job = frozen.library.jobs[0]!;
  const base = createInitialDocument();
  const draft = openJobDraft(base, job);
  draft.resumeViews.at(-1)!.isolatedFactBase!.profile.headline!.zh = "A-MANUAL";
  const saved = await createCareerTaskResume(draft, {
    taskId: "approval-1", sourceResumeId: draft.activeResumeId, name: "Synthetic A approved",
    sourceFingerprint: await careerTaskSourceFingerprint(draft, draft.activeResumeId),
    job: { id: job.id, title: job.title, company: job.company, version: frozen.jdSnapshotId },
    patches: [{ targetRef: { kind: "profile_headline", locale: "zh" }, originalText: "A-MANUAL",
      proposedText: "A-APPROVED", evidenceIds: ["test"] }],
  });
  const checkpoint: DocumentVersion = {
    id: "approved-version", createdAt: saved.receipt.savedAt, label: "Approved", kind: "checkpoint", document: saved.document,
  };
  const current = openJobDraft(structuredClone(saved.document), b.job);
  current.resumeViews.at(-1)!.isolatedFactBase!.profile.headline!.zh = "B-LIVE";
  const approved = current.resumeViews.find(view => view.id === saved.receipt.resumeId)!;
  approved.isolatedFactBase!.profile.headline!.zh = "A-EDITED";
  const selection = {
    document: current, jobId: job.id, jobs: frozen.library.jobs, resumeId: approved.id, versions: [checkpoint],
    confirmedLink: () => null,
  };
  return { job, library: frozen.library, checkpoint, current, selection, draftId: draft.activeResumeId };
}

test("a new manual draft copies the approved edition without modifying the original receipt or previous work", async () => {
  const { checkpoint, job, draftId } = await fixture();
  const previous = checkpoint.document;
  const next = openJobDraft(previous, job);
  const copy = next.resumeViews.at(-1)!;
  assert.notEqual(copy.id, draftId);
  assert.equal(copy.careerTaskReceipt, undefined);
  assert.equal(copy.isolatedFactBase!.profile.headline!.zh, "A-APPROVED");
  copy.isolatedFactBase!.profile.headline!.zh = "new work";
  assert.equal(previous.resumeViews.at(-1)!.isolatedFactBase!.profile.headline!.zh, "A-APPROVED");
  assert.ok(previous.resumeViews.at(-1)!.careerTaskReceipt);
  assert.equal(openJobDraft(next, job).activeResumeId, copy.id);
});

test("a pinned approval is recovered only with its matching receipt, content, workspace and job", async () => {
  const { current, selection, draftId, checkpoint, job, library } = await fixture();
  for (const [document, origin] of [
    [current, "edited"], [removeResumeView(current, selection.resumeId), "removed"], [checkpoint.document, "approved"],
  ] as const) {
    const pinned = await resolveOpportunityEdition({ ...selection, document });
    assert.equal(pinned.origin, origin);
    assert.equal(pinned.material.officialVersion?.versionId, checkpoint.id);
    assert.equal(pinned.material.preparedJdSnapshotId, checkpoint.document.resumeViews.at(-1)!.careerTaskReceipt!.job.version);
    assert.match(pinned.material.markdown, /A-APPROVED/);
    assert.doesNotMatch(pinned.material.markdown, /B-LIVE|A-EDITED|A-MANUAL/);
    const recorded = recordOpportunityMaterial(library, job.id, pinned.material).jobs[0]!;
    assert.equal(matchingEditionMaterial(recorded, pinned.material)?.id, recorded.materials[0]!.id);
    assert.equal(matchingEditionMaterial(recorded, { ...pinned.material, markdown: "different" }), undefined);
  }
  const manual = await resolveOpportunityEdition({ ...selection, resumeId: draftId });
  const missingJd = await resolveOpportunityEdition({ ...selection, jobs: selection.jobs.map(row => ({ ...row, jdSnapshots: undefined })) });
  assert.equal(missingJd.material.preparedJdSnapshotId, null);
  assert.equal(recordOpportunityMaterial(library, job.id, missingJd.material).jobs[0]!.materials[0]!.preparedJdSnapshotId, null);
  assert.equal(manual.origin, "manual");
  assert.match(manual.material.markdown, /A-MANUAL/);
  assert.equal(manual.material.officialVersion, undefined);
  await assert.rejects(resolveOpportunityEdition({ ...selection, resumeId: current.activeResumeId }), /关联/);
  const foreign = structuredClone(checkpoint);
  foreign.document.documentId = crypto.randomUUID();
  const forged = structuredClone(checkpoint);
  forged.document.resumeViews.at(-1)!.careerTaskReceipt!.contentHash = "0".repeat(64);
  for (const versions of [[], [foreign], [forged], [{ ...checkpoint, document: current }]]) {
    await assert.rejects(resolveOpportunityEdition({ ...selection, versions }), /原批准稿/);
  }
});

test("J06 opens A while B is active, exports the real DOCX, pins the same text and consumes each request once", async t => {
  const dom = new Window({ url: "http://localhost:5173/?preview=static" });
  const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true };
  const initial = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const { createRoot } = await import("react-dom/client");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { OpportunityEditions } = await import("../src/components/OpportunityEditions");
  const host = document.createElement("main");
  document.body.appendChild(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    activatePrincipal(undefined);
    await dom.happyDOM.close();
    for (const [key, descriptor] of initial) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  activatePrincipal({ id: crypto.randomUUID(), username: "test", displayName: "Test" });
  const { library, checkpoint, current, selection, draftId } = await fixture();
  const job = saveOpportunityLibrary(library).jobs[0]!;
  const pinned: EditionMaterial[] = [];
  const consumed: string[] = [];
  const action = { resumeId: selection.resumeId, requestId: "preview-once", action: "preview" as const };
  const render = async (request: EditionActionRequest = action, applicationPending = false) => {
    await act(async () => root.render(<React.StrictMode><UiPreferencesProvider>
      <OpportunityEditions document={current} job={job} listHistoryVersions={async () => [checkpoint]} request={request} applicationPending={applicationPending}
        onRequestConsumed={id => consumed.push(id)} onPinMaterial={material => { pinned.push(material); return true; }} />
    </UiPreferencesProvider></React.StrictMode>));
  };
  async function until(done: () => boolean) {
    for (let i = 0; i < 180 && !done(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
    assert.ok(done(), host.textContent?.slice(0, 600));
  }
  async function click(id: string, label: string) {
    const row = [...host.querySelectorAll<HTMLElement>("[data-resume-id]")].find(item => item.dataset.resumeId === id);
    const button = [...row!.querySelectorAll("button")].find(item => item.textContent === label);
    assert.ok(button && !button.disabled, host.textContent?.slice(0, 600));
    await act(async () => button.click());
    await until(() => !host.querySelector('[aria-busy="true"]'));
  }
  await render();
  await until(() => !!host.querySelector(".resume-sheet"));
  assert.match(host.textContent!, /历史中的原批准稿/);
  assert.match(host.querySelector(".resume-sheet")!.textContent!, /A-APPROVED/);
  assert.doesNotMatch(host.textContent!, /B-LIVE|A-EDITED/);
  await render({ ...action });
  assert.deepEqual(consumed, ["preview-once"]);
  const downloads: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (file: Blob) => { downloads.push(file); return "blob:local-export"; });
  const clicks = t.mock.method(dom.HTMLAnchorElement.prototype, "click", () => {});
  await click(selection.resumeId, "导出这版");
  assert.equal(clicks.mock.callCount(), 1);
  const buffer = Buffer.from(await downloads[0]!.arrayBuffer());
  const output = (await mammoth.extractRawText({ buffer })).value;
  assert.match(output, /A-APPROVED/);
  assert.doesNotMatch(output, /B-LIVE|A-EDITED|A-MANUAL/);
  await click(selection.resumeId, "去投递");
  assert.equal(pinned[0]!.officialVersion?.versionId, checkpoint.id);
  assert.match(pinned[0]!.markdown, /A-APPROVED/);
  await click(draftId, "预览这版");
  assert.match(host.querySelector(".resume-sheet")!.textContent!, /A-MANUAL/);
  await click(draftId, "去投递");
  assert.equal(pinned[1]!.resumeViewId, draftId);
  assert.equal(pinned[1]!.officialVersion, undefined);
  await render({ ...action, requestId: "pending-preview" }, true);
  await until(() => !!host.querySelector(".resume-sheet")?.textContent?.includes("A-APPROVED"));
  await render({ ...action, requestId: "pending-export", action: "export" }, true);
  await until(() => downloads.length === 2);
  assert.match((await mammoth.extractRawText({ buffer: Buffer.from(await downloads[1]!.arrayBuffer()) })).value, /A-APPROVED/);
  const blocked: EditionActionRequest = { ...action, requestId: "pending-apply", action: "apply" };
  await render(blocked, true);
  assert.match(host.textContent!, /请先核实上次投递结果/);
  assert.equal(consumed.filter(id => id === blocked.requestId).length, 1);
  assert.equal(pinned.length, 2);
  assert.ok([...host.querySelectorAll("button")].filter(button => button.textContent === "去投递").every(button => button.disabled));
  await render({ ...blocked }, false);
  await until(() => !host.querySelector('[aria-busy="true"]'));
  assert.equal(pinned.length, 2, "resolving a pending outcome cannot replay a stale request");
  await render({ ...blocked, requestId: "new-apply" });
  await until(() => pinned.length === 3);
  assert.equal(pinned[2]!.officialVersion?.versionId, checkpoint.id);
});
