import test from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { projectResume } from "@better-me/core";
import { createInitialDocument, DocumentSchema } from "@better-me/storage";
import type { JdMatchTask } from "@better-me/agent-contracts";
import { buildReviewedMatchPacket } from "../src/lib/reviewed-match";
import { inspectMatchEdition, makeMatchEdition } from "../src/lib/match-edition";
import { defaultJdMatchTaskClient, jdMatchResumeMaterial } from "../src/services/jd-match-task-client";
import { activatePrincipal } from "../src/lib/identity";
import { addOpportunity, emptyOpportunityLibrary, saveOpportunityLibrary } from "../src/lib/opportunities";

function fixture() {
  const doc = createInitialDocument();
  const resume = projectResume(doc.factBase, doc.resumeViews[0]!);
  const job = { id: "local-job", company: "Synthetic company", title: "Payments", description: "Ship APIs. Test caches. Document results." };
  const claims = resume.experiences.flatMap(exp => exp.claims);
  const proposals = claims.slice(0, 3).map((claim, i) => ({
    id: "p" + i, profileEntryId: claim.id, jdItem: job.description.split(". ")[i]!,
    evidenceType: "claimed" as const, evidenceIds: ["e" + i], suggestion: claim.text + "。", rationale: "clarity",
  }));
  const decisions = {
    p0: { status: "accepted" as const },
    p1: { status: "edited" as const, editedSuggestion: "项目工作 · " + claims[1]!.text },
    p2: { status: "rejected" as const },
  };
  const threadId = "ct_" + "1".repeat(32);
  const packet = buildReviewedMatchPacket({ job, resume, threadId, proposals, decisions, sourceResumeId: doc.activeResumeId });
  const task = {
    id: threadId, ownerId: "owner", status: "completed", review: decisions,
    matching: { rawJd: job.description, ...jdMatchResumeMaterial(resume) },
    result: { proposals },
    evidence: claims.map((claim, i) => ({ kind: "resume", id: "e" + i, sourceId: "claim:" + claim.id, excerpt: claim.text })),
  } as unknown as JdMatchTask;
  return { doc, packet, job, task, claims };
}

test("J05 reviewed choices survive independent save, re-open and the same approval replay", async () => {
  const { doc, packet, job, task, claims } = fixture();
  const target = { title: job.title, company: job.company, id: job.id };
  const result = await makeMatchEdition(doc, packet, task, "owner", ["p0", "p1"], target);
  const loaded = DocumentSchema.parse(JSON.parse(JSON.stringify(result.document)));
  const written = projectResume(loaded.factBase, loaded.resumeViews.at(-1)!).experiences.flatMap(exp => exp.claims);
  assert.equal(written[0]!.text, packet.reviews[0]!.chosenText);
  assert.equal(written[1]!.text, packet.reviews[1]!.chosenText);
  assert.equal(written[2]!.text, claims[2]!.text);
  assert.deepEqual(result.receipt.approvedPatchIds, ["p0", "p1"]);
  const retried = await makeMatchEdition({ ...loaded, activeResumeId: doc.activeResumeId }, packet, task, "owner", ["p0", "p1"], target);
  assert.equal(retried.reused, true);
  assert.equal(retried.document.resumeViews.length, 2);
});

test("withdrawn evidence, changed decision, wrong owner and unsupported numbers cannot enter the edition", () => {
  const { doc, packet, task } = fixture();
  task.evidence.shift();
  const report = inspectMatchEdition(doc, packet, task, "owner");
  assert.deepEqual([...report.patches.keys()], ["p1"]);
  assert.equal(report.issues.size, 1);
  assert.throws(() => inspectMatchEdition(doc, packet, task, "somebody-else"));
  packet.reviews[1]!.chosenText += " 达到 89000 QPS";
  assert.equal(inspectMatchEdition(doc, packet, task, "owner").patches.size, 0);
  task.review!.p1 = { status: "edited", editedSuggestion: packet.reviews[1]!.chosenText };
  assert.equal(inspectMatchEdition(doc, packet, task, "owner").patches.size, 0);
});

test("J05 reviewed match dialog checks the Host twice and submits exactly the accepted and edited rows", async t => {
  const hooks = registerHooks({ load: (url, context, next) => url.endsWith(".css")
    ? { format: "module", source: "", shortCircuit: true } : next(url, context) });
  const win = new Window({ url: "http://localhost:5173" });
  const globals = { window: win, document: win.document, localStorage: win.localStorage, HTMLElement: win.HTMLElement,
    Node: win.Node, Element: win.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
  const old = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import("react-dom/client");
  const { default: Dialog } = await import("../src/components/MatchEditionReview");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const root = createRoot(win.document.body as unknown as HTMLElement);
  t.after(async () => {
    await act(() => root.unmount());
    activatePrincipal(undefined);
    win.happyDOM.abort();
    hooks.deregister();
    for (const key of Object.keys(globals)) {
      if (old[key]) Object.defineProperty(globalThis, key, old[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const { doc, packet, job, task } = fixture();
  task.ownerId = crypto.randomUUID();
  activatePrincipal({ id: task.ownerId, username: "test", displayName: "Tester" });
  const personal = addOpportunity(emptyOpportunityLibrary(), { company: job.company, title: job.title, description: job.description });
  saveOpportunityLibrary(personal.library);
  packet.job.opportunityId = personal.job.id;
  const reads = t.mock.method(defaultJdMatchTaskClient, "get", async () => task);
  let savedId = "";
  let commits = 0;
  await act(async () => root.render(React.createElement(UiPreferencesProvider, { children: React.createElement(Dialog, {
    packet, docRef: { current: doc }, onClose: () => {}, onSaved: id => { savedId = id; },
    save: async (next, expected, _label, verify) => {
      await verify?.();
      assert.equal(expected, doc);
      const view = next.resumeViews.at(-1)!;
      assert.equal(view.targetJdId, personal.job.id);
      assert.deepEqual(view.careerTaskReceipt?.approvedPatchIds, ["p0", "p1"]);
      commits++;
      return true;
    },
  }) })));
  const submit = win.document.querySelector<HTMLButtonElement>("dialog footer button")!;
  assert.ok(submit && !submit.disabled, win.document.body.innerText);
  await act(async () => {
    submit.click();
    for (let i = 0; i < 80 && !savedId; i++) await new Promise(resolve => setTimeout(resolve, 10));
  });
  assert.match(savedId, /^career-jd-review-/, win.document.body.innerText);
  assert.equal(commits, 1);
  assert.equal(reads.mock.callCount(), 2);
});

test("a passage is insufficient to replace the entire experience bullet",()=>{
  const {doc,packet,task}=fixture();
  task.evidence[0]!.excerpt=task.evidence[0]!.excerpt.slice(0,3);
  assert.equal(inspectMatchEdition(doc,packet,task,"owner").patches.has("p0"),false);
});
test("staging deployment is not production and a distinct owned clause can stand alone",async()=>{
  const {unsupportedResumeWording:reject}=await import("@better-me/core/writing-grounding");
  assert.equal(reject("在生产环境部署 Redis。",["仅在预生产环境部署 Redis。"]),true);
  assert.equal(reject("负责订单模块。",["协助开发库存模块，负责订单模块。"]),false);
  assert.equal(reject("负责将 Redis P95 降到 100 ms。",["预发布压测中，负责将 Redis P95 降到 100 ms。"]),true);
});
