import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { Window } from "happy-dom";
import { inventoryDigest } from "@better-me/agent-contracts";
import { activatePrincipal, invalidateIdentity } from "../src/lib/identity";
import {
  answerReviewBasis, currentAnswerReview, hasInterviewNotesForJob, InterviewNoteConflictError, listInterviewNotes,
  observeInterviewActions, openInterviewNotes, practiceQuestions, subscribeInterviewNotes,
  type InterviewAttemptInput, type InterviewQuestion,
} from "../src/lib/interview-notes";
import {
  addOpportunity, deleteOpportunity, emptyOpportunityLibrary, exportOpportunityJson, importOpportunityJson, recordDirectInterview, recordSubmission,
} from "../src/lib/opportunities";

const dom = new Window({ url: "http://localhost:5173/?preview=static" });
const owner = { id: crypto.randomUUID(), username: "test-1", displayName: "Test One" };
const other = { ...owner, id: crypto.randomUUID(), username: "test-2" };
const scope = { workspace: "workspace-A", jobId: "job-A", interviewId: "round-A" };
const globals = { window: dom, localStorage: dom.localStorage };
const original = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
beforeEach(() => {
  dom.localStorage.clear();
  activatePrincipal(owner);
});
afterEach(() => activatePrincipal(undefined));
after(async () => {
  await dom.happyDOM.close();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});
const occurredAt = "2024-06-07T01:00:00Z";
const dueAt = "2024-06-08T01:00:00Z";
function article() {
  const questions: InterviewQuestion[] = [
    { id: "q1", question: "How do you deduplicate messages?", answer: "By key", improve: "Explain failover",
      claimId: "claim-a", claimHash: inventoryDigest("Implemented deduplication") },
    { id: "q2", question: "How did your team validate the change?", answer: "In staging", improve: "Give an example",
      claimId: "claim-b", claimHash: inventoryDigest("Staging tests") },
  ];
  return { occurredAt, questions };
}

test("J10 offline: separate drafts and approved notes survive switching, editing two answers, reload, discard and deletion", t => {
  const network = t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  const store = openInterviewNotes(scope);
  const draft = store.save({ occurredAt, questions: [{ id: "q1", question: "", answer: "", improve: "" }] }, 0);
  assert.throws(() => store.save(draft, draft.revision, "committed"), /补全/);
  const second = openInterviewNotes({ ...scope, interviewId: "round-B" });
  second.save({ occurredAt, questions: [{ id: "q1", question: "another round", answer: "", improve: "" }] }, 0);
  const committed = store.save(article(), draft.revision, "committed");
  assert.equal(committed.occurredAt, occurredAt);
  assert.equal(committed.recordedAt, draft.recordedAt);
  const edited = article();
  edited.questions[0]!.answer = "new first answer";
  edited.questions[1]!.answer = "new second answer";
  const updated = store.save(edited, committed.revision, "draft");
  const reopened = openInterviewNotes(scope);
  assert.deepEqual(reopened.read()?.questions, edited.questions);
  assert.deepEqual(reopened.readCommitted(), committed);
  assert.equal(second.read()!.questions[0]!.question, "another round");
  const restored = reopened.discardDraft(updated.revision)!;
  assert.equal(restored.status, "committed");
  assert.deepEqual(restored.questions, article().questions);
  const later = reopened.save(edited, restored.revision, "committed");
  assert.deepEqual(reopened.readHistory()[0]!.questions, article().questions);
  assert.equal(listInterviewNotes(scope.workspace).length, 2);
  assert.equal(listInterviewNotes("workspace-B").length, 0);
  assert.equal(openInterviewNotes({ ...scope, jobId: "job-B" }).read(), undefined);
  reopened.delete(later.revision);
  assert.equal(reopened.read(), undefined);
  assert.equal(reopened.readCommitted(), undefined);
  assert.deepEqual(reopened.readHistory(), []);
  assert.equal(listInterviewNotes(scope.workspace).length, 1);
  assert.doesNotMatch(JSON.stringify(dom.localStorage), /new first answer|By key/);
  const recreated = reopened.save(article(), 0, "committed");
  assert.ok(recreated.revision > later.revision);
  assert.throws(() => store.save(article(), committed.revision), InterviewNoteConflictError);
  assert.equal(network.mock.callCount(), 0);
});

test("two tabs, account changes, revoked handles and corrupt records fail without overwriting local edits", () => {
  const a = openInterviewNotes(scope);
  const b = openInterviewNotes(scope);
  const initial = a.save(article(), 0, "committed");
  const old = b.read()!;
  const changed = article();
  changed.questions[0]!.answer = "first tab revision";
  const next = a.save(changed, initial.revision);
  assert.throws(() => b.save(old, old.revision), InterviewNoteConflictError);
  assert.throws(() => b.delete(old.revision), InterviewNoteConflictError);
  assert.deepEqual(b.read(), next);
  b.revoke();
  assert.throws(() => b.read(), /关闭/);
  const key = dom.localStorage.key(0)!;
  const raw = dom.localStorage.getItem(key)!;
  activatePrincipal(other);
  assert.equal(openInterviewNotes(scope).read(), undefined);
  assert.deepEqual(listInterviewNotes(scope.workspace), []);
  assert.throws(() => a.read(), /身份/);
  assert.throws(() => a.save(article(), next.revision), /身份/);
  const foreign = key.replace(owner.id, other.id);
  dom.localStorage.setItem(foreign, raw);
  assert.throws(() => openInterviewNotes(scope).read(), /无法核对/);
  assert.throws(() => openInterviewNotes(scope).save(article(), 0), /无法核对/);
  assert.equal(dom.localStorage.getItem(foreign), raw);
  activatePrincipal(owner);
  const reopened = openInterviewNotes(scope);
  assert.equal(reopened.read()!.questions[0]!.answer, "first tab revision");
  invalidateIdentity();
  assert.throws(() => reopened.delete(next.revision), /身份/);
  activatePrincipal(undefined);
  assert.throws(() => openInterviewNotes(scope).save(article(), 0), /账号/);
});

test("J11 only evidence-backed independent success on a new question resolves the correct plan, then restore keeps all attempts", () => {
  const store = openInterviewNotes(scope);
  const committed = store.save(article(), 0, "committed");
  const criterion = "Describe one failure mode and the fallback";
  const planned = store.plan("q1", { criterion, dueAt }, committed.revision);
  const retry: InterviewAttemptInput = { id: "test", kind: "retest", prompt: "What happens during leader failover?",
    answer: "Replay messages under the same key.", evidence: "I explained the retry behavior.", independent: true, met: true };
  assert.throws(() => store.attempt("q1", retry, planned.revision), /完成一次练习/);
  const practice = store.attempt("q1", { ...retry, id: "first", kind: "practice", prompt: undefined, independent: false }, planned.revision);
  assert.equal(practice.questions[0]!.plan?.resolvedAt, undefined);
  assert.throws(() => store.attempt("q1", { ...retry, prompt: " HOW do you deDUPLICATE MESSAGES! " }, practice.revision), /新题/);
  assert.throws(() => store.attempt("q1", { ...retry, evidence: " " }, practice.revision), /依据/);
  const assisted = store.attempt("q1", { ...retry, id: "help", prompt: "How to replay after a timeout?", independent: false }, practice.revision);
  assert.equal(assisted.questions[0]!.plan?.resolvedAt, undefined);
  const missed = store.attempt("q1", { ...retry, id: "miss", prompt: "How to recover after a crash?", met: false }, assisted.revision);
  assert.equal(missed.questions[0]!.plan?.resolvedAt, undefined);
  const passed = store.attempt("q1", retry, missed.revision);
  assert.ok(passed.questions[0]!.plan!.resolvedAt);
  assert.equal(passed.questions[1]!.plan, undefined);
  assert.equal(store.attempt("q1", retry, passed.revision).revision, passed.revision);
  const reopened = store.restore("q1", passed.revision);
  assert.equal(reopened.questions[0]!.plan!.resolvedAt, undefined);
  assert.equal(reopened.questions[0]!.plan!.attempts.length, 4);
  const edited = article();
  edited.questions[0]!.plan = { dueAt, criterion, attempts: [], resolvedAt: dueAt };
  const clean = store.save(edited, reopened.revision, "committed");
  assert.equal(clean.questions[0]!.plan!.resolvedAt, undefined);
  assert.equal(clean.questions[0]!.plan!.attempts.length, 4);
  const newPlan = store.plan("q1", { criterion: "Compare two solutions", dueAt }, clean.revision);
  assert.throws(() => store.attempt("q1", { ...retry, id: "fresh", prompt: "Why two options?" }, newPlan.revision), /当前标准/);
});

test("J11 an unfinished change preserves the last confirmed question and its due practice", () => {
  const store = openInterviewNotes(scope);
  const committed = store.save(article(), 0, "committed");
  const planned = store.plan("q1", { criterion: "Describe retry behavior", dueAt }, committed.revision);
  const changed = article();
  changed.questions[0]!.question = "Unfinished edit";
  store.save(changed, planned.revision);
  const [draft] = listInterviewNotes(scope.workspace);
  assert.equal(draft!.questions[0]!.question, "Unfinished edit");
  const [due] = practiceQuestions(draft!);
  assert.equal(due!.question, planned.questions[0]!.question);
  assert.equal(due!.plan?.dueAt, dueAt);
});

test("same-page and owner-scoped cross-window updates notify once per change and unsubscribe", () => {
  let changes = 0;
  const stop = subscribeInterviewNotes(() => { changes++; });
  const store = openInterviewNotes(scope);
  const note = store.save(article(), 0);
  assert.equal(changes, 1);
  const key = dom.localStorage.key(0)!;
  dom.dispatchEvent(new dom.StorageEvent("storage", { key: key.replace(owner.id, other.id) }));
  assert.equal(changes, 1);
  dom.dispatchEvent(new dom.StorageEvent("storage", { key }));
  assert.equal(changes, 2);
  stop();
  store.delete(note.revision);
  assert.equal(changes, 2);
});

test("J12 answer reviews bind only the original answer and submitted version, not schedules or sibling edits", () => {
  const store = openInterviewNotes(scope);
  const note = store.save(article(), 0, "committed");
  const version = "a".repeat(64);
  const advice = (row: InterviewQuestion) => ({
    runtime: { model: "synthetic-local", modelDigest: "b".repeat(64) },
    basis: answerReviewBasis(scope, row, version), quote: row.answer, addressed: "Naming a test",
    gap: "Compare before and after the change", followUp: "How will you verify a new environment?", criterion: "Give a baseline",
  });
  const [first, second] = note.questions;
  assert.throws(() => store.saveAnswerReview("q1", advice(second!), note.revision, version), /首答/);
  assert.throws(() => store.saveAnswerReview("q1", { ...advice(first!), quote: first!.question }, note.revision, version), /首答/);
  const one = store.saveAnswerReview("q1", advice(first!), note.revision, version);
  const both = store.saveAnswerReview("q2", advice(second!), one.revision, version);
  const planned = store.plan("q1", { criterion: "Check an edge case", dueAt }, both.revision);
  const moved = store.plan("q1", { criterion: "Check an edge case", dueAt: "2025-01-01T12:00:00Z" }, planned.revision);
  const reopened = openInterviewNotes(scope).read()!;
  assert.equal(currentAnswerReview(scope, reopened.questions[0]!, version)?.quote, first!.answer);
  assert.equal(currentAnswerReview(scope, reopened.questions[0]!, "f".repeat(64)), undefined);
  assert.equal(currentAnswerReview({ ...scope, interviewId: "other" }, reopened.questions[0]!, version), undefined);
  assert.equal(reopened.questions[1]!.plan, undefined);
  const changed = article();
  changed.questions[0]!.answer = "Changed.";
  changed.questions[1]!.improve = "My own next step";
  const draft = store.save(changed, moved.revision);
  assert.equal(draft.questions[0]!.review, undefined);
  assert.deepEqual(store.readCommitted()!.questions[0]!.review, reopened.questions[0]!.review);
  assert.throws(() => store.saveAnswerReview("q1", advice(first!), moved.revision, version), InterviewNoteConflictError);
  const saved = store.save(changed, draft.revision, "committed");
  assert.equal(saved.questions[0]!.review, undefined);
  assert.deepEqual(saved.questions[1]!.review, reopened.questions[1]!.review);
  const key = dom.localStorage.key(0)!;
  const damaged = JSON.parse(dom.localStorage.getItem(key)!);
  damaged.current.questions[1].review.quote = null;
  dom.localStorage.setItem(key, JSON.stringify(damaged));
  const recovered = openInterviewNotes(scope).read()!;
  assert.equal(recovered.questions[1]!.review, undefined);
  assert.equal(recovered.questions[1]!.answer, second!.answer);
  assert.equal(recovered.questions[0]!.plan?.criterion, "Check an edge case");
});

test("J12 twenty draft edits read only the current round in both a one-round and a 200-round workspace", t => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  let reads = 0;
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() { return data.size; },
    key(i) { return [...data.keys()][i] ?? null; },
    getItem(key) { reads++; return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, value); },
    removeItem(key) { data.delete(key); },
    clear() { data.clear(); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => { Object.defineProperty(globalThis, "localStorage", originalStorage); });
  const counts = [];
  for (const rounds of [1, 200]) {
    data.clear();
    const active = openInterviewNotes(scope);
    let note = active.save(article(), 0, "committed");
    for (let i = 1; i < rounds; i++) {
      openInterviewNotes({ ...scope, interviewId: "round-" + i }).save(article(), 0, "committed");
    }
    let updates = 0;
    let count = 0;
    const observer = observeInterviewActions(scope.workspace, notes => { updates++; count = notes.length; });
    const inactive = subscribeInterviewNotes(() => assert.fail("unrelated round reloaded"), { ...scope, interviewId: "round-42" });
    observer.refresh();
    assert.equal(count, rounds);
    reads = 0;
    const input = article();
    for (let i = 0; i < 20; i++) {
      input.questions[0]!.answer += "字";
      note = active.save(input, note.revision);
    }
    counts.push(reads);
    assert.equal(updates, 2);
    assert.equal(active.read()?.questions[0]?.answer, input.questions[0]?.answer);
    const committed = active.save(input, note.revision, "committed");
    assert.equal(updates, 3);
    active.delete(committed.revision);
    assert.equal(count, rounds - 1);
    observer.unsubscribe();
    inactive();
  }
  assert.deepEqual(counts, [80, 80]);
});

test("a direct interview retains the real application and time without manufacturing an invitation or communication", () => {
  const entry = addOpportunity(emptyOpportunityLibrary(), { company: "Synthetic", title: "Test role" }, occurredAt);
  const actual = recordSubmission(entry.library, entry.job.id, { id: "submitted", occurredAt, channel: "referral", confirmed: true }, occurredAt);
  const input = { id: "screen", applicationId: "submitted", confirmed: true, round: "Screen", occurredAt: dueAt, timeZone: "UTC" };
  const next = recordDirectInterview(actual, entry.job.id, input, dueAt);
  const result = importOpportunityJson(exportOpportunityJson(next)).jobs[0]!.application;
  assert.equal(result.interviews![0]!.kind, "direct");
  assert.equal(result.interviews![0]!.communicationId, undefined);
  assert.equal(result.interviews![0]!.applicationId, "submitted");
  assert.equal(result.communications.length, 0);
  assert.equal(result.stage, "interview");
  assert.equal(recordDirectInterview(next, entry.job.id, input, dueAt), next);
  assert.throws(() => recordDirectInterview(actual, entry.job.id, { ...input, confirmed: false }, dueAt), /面试已经发生/);
  assert.throws(() => recordDirectInterview(actual, entry.job.id, { ...input, occurredAt: "2099-01-01T00:00:00Z" }, dueAt), /晚于/);
});

test("permanent deletion protects drafts and submitted notes in every document for this account only", () => {
  const entry = addOpportunity(emptyOpportunityLibrary(), { company: "Synthetic", title: "Test role" }, occurredAt);
  const jobId = entry.job.id;
  const a = openInterviewNotes({ ...scope, jobId });
  const b = openInterviewNotes({ ...scope, jobId, workspace: "workspace-B" });
  const draft = a.save(article(), 0);
  const submitted = b.save(article(), 0, "committed");
  assert.throws(() => deleteOpportunity(entry.library, jobId), /还有面试复盘/);
  a.delete(draft.revision);
  assert.equal(hasInterviewNotesForJob(jobId), true);
  assert.equal(hasInterviewNotesForJob("different"), false);
  assert.throws(() => deleteOpportunity(entry.library, jobId), /还有面试复盘/);
  b.delete(submitted.revision);
  assert.equal(deleteOpportunity(entry.library, jobId).jobs.length, 0);
  a.save(article(), 0);
  activatePrincipal(other);
  assert.equal(hasInterviewNotesForJob(jobId), false);
});
