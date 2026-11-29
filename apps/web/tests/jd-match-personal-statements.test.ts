import assert from "node:assert/strict";
import test from "node:test";
import { JdMatchTaskCreateSchema, type JdMatchTask } from "@better-me/agent-contracts";
import type { JdMatchReport, PersonalStatement, ProjectedResume } from "@better-me/core";
import { advisorMatchKey } from "../src/lib/advisor-recovery";
import { activatePrincipal } from "../src/lib/identity";
import { createInterviewSelection, isInterviewSelectionCurrent } from "../src/lib/mock-interview-launch";
import { activePersonalStatements, createJdMatchTaskClient, jdMatchResumeMaterial } from "../src/services/jd-match-task-client";

const approvedAt = "2026-11-25T00:00:00.000Z";
const oldest: PersonalStatement = {
  id: "oldest", text: "Validated all delivery retries.", kind: "user_statement", taskId: "synthetic-task", approvedAt,
  evidence: [{ id: "synthetic-evidence", hash: "synthetic-hash", label: "Earlier answer", kind: "user_statement", excerpt: "Validated all delivery retries." }],
};
const earlier = { ...oldest, id: "earlier", text: "Validated delivery retries.", supersedes: oldest.id };
const current = { ...oldest, id: "current", text: "Validated timeout retries in a test environment.", supersedes: earlier.id };
const independent = { ...oldest, id: "x".repeat(500), text: "Reviewed the input validation cases." };
const statements = [current, oldest, independent, earlier] as const;

const resume: ProjectedResume = {
  locale: "en", templateId: "zh-classic", profile: { displayName: "Synthetic Candidate", links: [], targetRoles: [], traits: [] },
  experiences: [{ id: "exp", type: "work", org: "Fixture Team", title: "Test Engineer", start: "2025-01", end: null, techStack: [],
    claims: [{ id: "editable-claim", kind: "action", text: "Wrote tests for a synthetic import service.", tags: [] }] }],
};
const job = { title: "Test Engineer", company: "Fixture Company", description: "Requirements:\nValidate timeout retries." };
const report: JdMatchReport = { matchScore: 60, scoreSummary: "Synthetic report", matchingStrengths: [], missingGaps: [], tailoredSuggestions: [], unverifiedSuggestionCount: 0, interviewDefenseTips: [] };

test("JD material copies active statements verbatim as evidence and leaves the editable claim IDs intact", () => {
  const original = jdMatchResumeMaterial(resume);
  const material = jdMatchResumeMaterial(resume, statements);
  assert.deepEqual(activePersonalStatements(), []);
  assert.deepEqual(activePersonalStatements(statements), [current, independent]);
  assert.deepEqual(jdMatchResumeMaterial(resume, []), original);
  assert.deepEqual({ ...material.sessionClaims }, {
    ...original.sessionClaims,
    [`statement:${current.id}`]: current.text,
    [`statement:${independent.id}`]: independent.text,
  });
  assert.deepEqual(material.allowedProfileEntryIds, ["editable-claim"]);
  assert.equal(jdMatchResumeMaterial(null, statements).sessionClaims[`statement:${current.id}`], current.text);
});

test("advisor recovery and interview launch recognize the same active statement snapshot", async () => {
  const matching = { rawJd: job.description, ...jdMatchResumeMaterial(resume, statements) };
  const selection = await createInterviewSelection({ matching, focus: { question: "How did you trigger a timeout?", gapItem: "Timeout retries", corePoints: [] } });
  const matchKey = advisorMatchKey(job, resume, "synthetic-doc", statements);
  const updated = [...statements, { ...current, id: "correction", text: "Only reviewed the retry tests.", supersedes: current.id }];
  assert.equal(isInterviewSelectionCurrent(selection, resume, [current, independent]), true);
  assert.equal(advisorMatchKey(job, resume, "synthetic-doc", [current, independent]), matchKey);
  assert.equal(isInterviewSelectionCurrent(selection, resume, updated), false);
  assert.notEqual(advisorMatchKey(job, resume, "synthetic-doc", updated), matchKey);
});

test("full report creation and read-only restore compare the same statement material", async t => {
  const ownerId = "11111111-1111-4111-8111-111111111111";
  activatePrincipal({ id: ownerId, username: "statement-fixture", displayName: "Synthetic Candidate" });
  t.after(() => activatePrincipal(undefined));
  const methods: string[] = [];
  let saved: JdMatchTask | undefined;
  const client = createJdMatchTaskClient({ baseUrl: "http://fixture.invalid", fetch: async (_input, init) => {
    methods.push(init?.method ?? "GET");
    if (init?.method !== "POST") return Response.json({ tasks: saved ? [saved] : [] });
    const input = JdMatchTaskCreateSchema.parse(JSON.parse(String(init.body)));
    saved = { ...input, id: "ct_" + "1".repeat(32), ownerId, sourceFingerprint: "synthetic-source", revision: 2, status: "awaiting_review",
      createdAt: approvedAt, updatedAt: approvedAt, usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 }, events: [], evidence: [],
      structuredJd: { title: job.title, company: job.company, location: "", requirements: [], responsibilities: [], qualifications: [], preferences: [], compensationRaw: null, techStack: [] },
      result: { proposals: [], report } };
    return Response.json({ task: saved });
  } });
  const params = { workspaceKey: "synthetic-reports", rawJd: job.description, resume, personalStatements: statements,
    runtime: { kind: "native" as const, runtimeId: "codex" } };
  const created = await client.report({ ...params, consent: true });
  assert.deepEqual(created.report, report);
  assert.deepEqual(created.task.matching.sessionClaims, { ...jdMatchResumeMaterial(resume, statements).sessionClaims });
  assert.equal((await client.findReport(params))?.task.id, created.task.id);
  assert.equal(await client.findReport({ ...params, personalStatements: [independent] }), undefined);
  assert.deepEqual(methods, ["GET", "POST", "GET", "GET"]);
});
