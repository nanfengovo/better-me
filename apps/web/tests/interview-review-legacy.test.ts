import assert from "node:assert/strict";
import test from "node:test";
import { careerTaskSourceFingerprint, createCareerTaskResume } from "@better-me/core";
import { createInitialDocument, type DocumentVersion } from "@better-me/storage";
import { resolveInterviewSource } from "../src/lib/interview-review-source";
import { resolveOpportunityEdition } from "../src/lib/opportunity-edition";
import {
  addOpportunity, emptyOpportunityLibrary, freezeOpportunityJd,
  recordInterviewInvitation, recordOpportunityMaterial, recordSubmission,
} from "../src/lib/opportunities";

async function legacyApplication() {
  const sourceJobId = "EXT-42";
  const added = addOpportunity(emptyOpportunityLibrary(), {
    company: "Synthetic", title: "Payments", description: "Test APIs", sourcePlatform: "A", sourceJobId,
  });
  const frozen = freezeOpportunityJd(added.library, added.job.id);
  const job = frozen.library.jobs[0]!;
  const base = createInitialDocument();
  const saved = await createCareerTaskResume(base, {
    taskId: "legacy", sourceResumeId: base.activeResumeId, name: "Approved",
    sourceFingerprint: await careerTaskSourceFingerprint(base, base.activeResumeId),
    job: { id: sourceJobId, title: job.title, company: job.company, version: frozen.jdSnapshotId },
    patches: [{ targetRef: { kind: "profile_headline", locale: "zh" }, originalText: base.factBase.profile.headline!.zh,
      proposedText: "Approved headline", evidenceIds: ["test"] }],
  });
  const document = saved.document;
  const checkpoint: DocumentVersion = {
    id: "approved-version", createdAt: saved.receipt.savedAt, label: "Approved", kind: "checkpoint", document,
  };
  const edition = await resolveOpportunityEdition({
    document, jobId: job.id, jobs: [job], resumeId: saved.receipt.resumeId, versions: [checkpoint], confirmedLink: () => null,
  });
  assert.equal(edition.origin, "approved");
  assert.equal(edition.material.officialVersion?.versionId, checkpoint.id);
  const recorded = recordOpportunityMaterial(frozen.library, job.id, edition.material);
  const occurredAt = new Date().toISOString();
  const submitted = recordSubmission(recorded, job.id, {
    id: "application", materialId: recorded.jobs[0]!.materials[0]!.id, channel: "Test", occurredAt, confirmed: true,
  });
  const invited = recordInterviewInvitation(submitted, job.id, {
    id: "interview", applicationId: "application", round: "Screen", channel: "Email", summary: "Screen",
    occurredAt, timeZone: "Asia/Shanghai", closePrevious: true, confirmed: true,
  }).jobs[0]!;
  return { document, checkpoint, invited, round: invited.application.interviews![0]!, edition };
}

test("J10 resolves a legacy source ID against the frozen JD for both live and historical approvals", async () => {
  const { document, checkpoint, invited, round, edition } = await legacyApplication();
  const expected = edition.resume.experiences.flatMap(exp => exp.claims.map(claim => claim.text));
  assert.ok(expected.length > 0);
  const live = await resolveInterviewSource(document, invited, round, async () => []);
  assert.deepEqual(live.claims.map(claim => claim.text), expected);
  assert.equal(live.fingerprint, edition.material.officialVersion!.contentHash);

  const edited = structuredClone(document);
  edited.resumeViews.at(-1)!.isolatedFactBase!.profile.headline!.zh = "Changed after the interview";
  const restored = await resolveInterviewSource(edited, invited, round, async () => [checkpoint]);
  assert.deepEqual(restored, live);
  for (const wrong of [
    { ...checkpoint, id: "different-version" },
    { ...checkpoint, document: { ...document, documentId: crypto.randomUUID() } },
    { ...checkpoint, document: edited },
  ]) {
    assert.equal((await resolveInterviewSource(edited, invited, round, async () => [wrong])).claims.length, 0);
  }
});

test("J10 legacy approvals require unambiguous job evidence or explicit confirmation in this workspace", async () => {
  const { document, checkpoint, invited, round } = await legacyApplication();
  const other = { ...invited, id: "another-local-id", sourcePlatform: "B" };
  const jobs = [invited, other];
  const history = async () => [checkpoint];
  assert.equal((await resolveInterviewSource(document, invited, round, history, { jobs })).claims.length, 0);
  assert.equal((await resolveInterviewSource(document, invited, round, history,
    { jobs, confirmedLink: () => other.id })).claims.length, 0);
  assert.ok((await resolveInterviewSource(document, invited, round, history,
    { jobs, confirmedLink: () => invited.id })).claims.length > 0);
  for (const wrong of [
    { ...invited, sourceJobId: "EXT-43" },
    { ...invited, jdSnapshots: [] },
    { ...invited, jdSnapshots: invited.jdSnapshots!.map(row => ({ ...row, sourceJobId: "EXT-43" })) },
  ]) {
    assert.equal((await resolveInterviewSource(document, wrong, round, history)).claims.length, 0);
  }
  const badReceipt = structuredClone(document);
  badReceipt.resumeViews.at(-1)!.careerTaskReceipt!.job.id = "EXT-43";
  assert.equal((await resolveInterviewSource(badReceipt, invited, round, async () => [])).claims.length, 0);
  const badHash = structuredClone(invited);
  badHash.materials[0]!.officialVersion!.contentHash = "0".repeat(64);
  assert.equal((await resolveInterviewSource(document, badHash, round, history)).claims.length, 0);
});
