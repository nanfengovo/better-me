import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inventoryDigest } from "@better-me/agent-contracts";
import { projectResume, projectedResumeToMarkdown } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import { createReplayFeedback, type ReplayFeedbackContext } from "../../agent-host/src/career-studio/replay-feedback.js";
import { StudioArtifactStore } from "../../agent-host/src/career-studio/storage.js";
import { createAgentServer } from "../../agent-host/src/server";
import { MemorySaver } from "../../agent-host/tests/fixtures/checkpointer";
import { registerTestIdentity } from "../../agent-host/tests/fixtures/identity";
import { activatePrincipal } from "../src/lib/identity";
import { createCareerStudioClient } from "../src/services/career-studio-client";
import { analyzeInterviewNote, linkedQuestions, resolveInterviewSource } from "../src/lib/interview-review-source";
import { analyzeInterviewAnswer } from "../src/lib/interview-answer";
import type { InterviewNote } from "../src/lib/interview-notes";
import { openJobDraft } from "../src/lib/resume-views";
import { addOpportunity, emptyOpportunityLibrary, recordInterviewInvitation, recordOpportunityMaterial, recordSubmission } from "../src/lib/opportunities";

async function fixture() {
  const { job, library } = addOpportunity(emptyOpportunityLibrary(), { company: "Synthetic", title: "Payments", description: "Test APIs." });
  const a = openJobDraft(createInitialDocument(), job);
  const b = openJobDraft(a, { id: "logistics", title: "Logistics", company: "Synthetic" });
  const view = a.resumeViews.at(-1)!;
  const recorded = recordOpportunityMaterial(library, job.id, {
    resumeViewId: view.id, resumeName: view.name, locale: view.locale, resumeUpdatedAt: view.updatedAt,
    markdown: projectedResumeToMarkdown(projectResume(a.factBase, view)),
  });
  const now = new Date().toISOString();
  const submitted = recordSubmission(recorded, job.id, {
    id: "app-one", materialId: recorded.jobs[0]!.materials[0]!.id, channel: "Test", occurredAt: now, confirmed: true,
  });
  const invited = recordInterviewInvitation(submitted, job.id, {
    id: "one", applicationId: "app-one", round: "Screen", channel: "Email", summary: "Screen",
    occurredAt: now, timeZone: "Asia/Shanghai", closePrevious: true, confirmed: true,
  }).jobs[0]!;
  const round = invited.application.interviews![0]!;
  const source = await resolveInterviewSource(b, invited, round, async () => []);
  const note: InterviewNote = {
    workspace: a.documentId!, jobId: job.id, interviewId: round.id, revision: 1, status: "committed",
    occurredAt: now, recordedAt: now, updatedAt: now,
    questions: source.claims.slice(0, 2).map((claim, index) => ({
      id: "q-" + index, question: index ? "如何验证并发请求？" : "你的职责范围是什么？", answer: "LOCAL-ANSWER", improve: "LOCAL-IMPROVE",
      claimId: claim.id, claimHash: inventoryDigest(claim.text),
    })),
  };
  return { a, b, invited, round, source, note };
}

test("J10 follows the submitted A snapshot even when B is active, detects edits and can recover an exact checkpoint", async () => {
  const { a, b, invited, round, source, note } = await fixture();
  assert.equal(source.resumeId, a.activeResumeId);
  assert.notEqual(source.resumeId, b.activeResumeId);
  assert.equal(linkedQuestions(note, source).length, 2);
  const changed = structuredClone(b);
  changed.resumeViews.find(row => row.id === a.activeResumeId)!.isolatedFactBase!.profile.headline!.zh = "new text";
  assert.equal((await resolveInterviewSource(changed, invited, round, async () => [])).claims.length, 0);
  const history = [{ id: "old", document: a, kind: "checkpoint" as const, label: "Draft", createdAt: note.occurredAt }];
  assert.equal((await resolveInterviewSource(changed, invited, round, async () => history)).fingerprint, source.fingerprint);
  note.questions[0]!.claimHash = "c".repeat(64);
  assert.deepEqual(linkedQuestions(note, source).map(row => row.question.id), ["q-1"]);
});

test("J12 an explicit analysis sends one linked answer and rejects a different question, account or model", async t => {
  const { note, source } = await fixture();
  const first = note.questions[0]!;
  const second = note.questions[1]!;
  first.answer = "We ran the same load in staging.";
  second.answer = "A PRIVATE OTHER ANSWER";
  const claim = source.claims[0]!.text;
  const runtime = { model: "local", modelDigest: "a".repeat(64) };
  const owner = { id: crypto.randomUUID(), username: "review", displayName: "Local review" };
  activatePrincipal(owner);
  t.after(() => activatePrincipal(undefined));
  const input = { note, questionId: first.id, runtime, locale: "en" as const, claim, sourceFingerprint: source.fingerprint,
    signal: new AbortController().signal };
  let modified: Record<string, unknown> = {};
  let switchAccount = false;
  let count = 0;
  const request = async (route: string, raw?: unknown) => {
    count++;
    const body = raw as { question: string; answer: string; basis: string; claim: string; consent: boolean };
    assert.equal(route, "/feedback/review-answer");
    assert.equal(body.consent, true);
    assert.equal(body.answer, first.answer);
    assert.equal(body.claim, claim);
    assert.doesNotMatch(JSON.stringify(body), /A PRIVATE OTHER ANSWER|LOCAL-IMPROVE|q-1/);
    if (switchAccount) activatePrincipal({ ...owner, id: crypto.randomUUID() });
    return { runtime, basis: body.basis, quote: first.answer, addressed: "Environment", gap: "Measurement error",
      followUp: "How do you isolate a change?", criterion: "Include a control group", ...modified };
  };
  const analyze = () => analyzeInterviewAnswer(input, { request });
  await assert.rejects(() => analyzeInterviewAnswer({ ...input, claim: "Wrong claim" }, { request }), /stale_interview_source/);
  await assert.rejects(() => analyzeInterviewAnswer({ ...input, runtime: { ...runtime, model: "x:cloud" } }, { request }), /invalid_interview_input/);
  assert.equal(count, 0);
  assert.equal((await analyze()).quote, first.answer);
  for (const mismatch of [{ quote: second.answer }, { quote: first.question }, { basis: "f".repeat(64) }, { runtime: { ...runtime, model: "other" } }]) {
    modified = mismatch;
    await assert.rejects(analyze, /invalid_interview_answer_review/);
  }
  modified = {};
  switchAccount = true;
  await assert.rejects(analyze, /身份/);
});

test("J10 saves two linked questions to the real SQLite Studio and checks the resulting per-claim feedback", async t => {
  const { note, source, round } = await fixture();
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-job-note-")));
  const store = new StudioArtifactStore("fixture", directory);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  let context: ReplayFeedbackContext;
  const access = { session: "session", valid: async () => true };
  const helper = createReplayFeedback({ store, ownerId: "fixture", getContext: () => context,
    localModel: async () => { throw Error("Unexpected inference"); } });
  const client: Parameters<typeof analyzeInterviewNote>[5] = {
    async context({ consent, ...input }) {
      assert.equal(consent, true);
      context = { ...input, id: "ctx", ownerId: "fixture", session: "session", createdAt: note.updatedAt,
        expiresAt: "2099-01-01T00:00:00.000Z", revoked: false };
      return { context, revision: 1, claimHashes: {}, limitations: [] };
    },
    async request(route, body) {
      assert.doesNotMatch(JSON.stringify(body), /LOCAL-ANSWER|LOCAL-IMPROVE/);
      if (route === "/feedback/identity") return helper.feedbackIdentity(context.id, access);
      if (route === "/feedback/save") return helper.feedbackSave(body, access);
      if (route === "/feedback/analyze") return helper.feedbackAnalyze(body, access);
      throw Error("Unexpected request");
    },
  };
  const analyze = () => analyzeInterviewNote(note, source, round, new AbortController().signal, () => {}, client);
  const results = await analyze();
  assert.equal(results.length, 2);
  assert.deepEqual(new Set(results.map(row => row.original)), new Set(note.questions.map(q => q.question)));
  assert.deepEqual(await analyze(), results);
  const items = await helper.followUps({ contextId: context!.id }, access);
  assert.equal(items.items.length, 2);
  assert.equal(items.items[0]?.applicationId, round.applicationId);
});

test("J10 the paired HTTP client accepts the local Studio receipt without transmitting private answers", async t => {
  const { note, source, round } = await fixture();
  note.questions[0]!.topic = "architecture";
  note.questions[1]!.topic = "metrics";
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-interview-http-")));
  const token = "synthetic-only";
  const host = createAgentServer({
    port: 0, host: "127.0.0.1", allowedOrigins: [], authToken: token, pricingSyncEnabled: false,
    identityDirectory: path.join(directory, "accounts"), runsDirectory: path.join(directory, "runs"),
    checkpointer: new MemorySaver() as never, runtimeDefinitions: [],
  });
  t.after(async () => {
    activatePrincipal(undefined);
    await new Promise<void>(resolve => host.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(host, "listening");
  const address = host.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const account = await registerTestIdentity(origin, token);
  activatePrincipal(account.principal);
  const routes: string[] = [];
  const client = createCareerStudioClient(async (url, init) => {
    const route = new URL(String(url), origin).pathname;
    routes.push(route.replace("/api/v1/agent/career-studio", ""));
    assert.doesNotMatch(String(init?.body), /LOCAL-ANSWER|LOCAL-IMPROVE/);
    const headers = new Headers(init?.headers);
    headers.set("Cookie", account.cookie);
    headers.set("Authorization", "Bearer " + token);
    return fetch(origin + route, { ...init, headers });
  });
  const results = await analyzeInterviewNote(note, source, round, new AbortController().signal, () => {}, client);
  assert.deepEqual(routes, ["/context/create", "/feedback/identity", "/feedback/save", "/feedback/analyze"]);
  assert.deepEqual(results.map(item => item.rule).sort(), ["explain_architecture_constraints", "require_numeric_evidence"]);
});
