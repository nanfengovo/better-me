import assert from "node:assert/strict";
import test from "node:test";
import { careerTaskSourceFingerprint, createCareerTaskResume } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import {
  addOpportunity, emptyOpportunityLibrary, freezeOpportunityJd, exportOpportunityJson, importOpportunityJson,
  recordOpportunityMaterial, recordSubmission, recordInterviewInvitation, updateOpportunity,
} from "../src/lib/opportunities";
import { preparationJob, resolveEditionLink } from "../src/lib/job-journey";

const position = { title: "Payments engineer", company: "Northwind", description: "Design APIs. Validate Redis." };

test("J02: preparation keeps exact source range and rejects old snapshots and fabricated slices", () => {
  const { job, library } = addOpportunity(emptyOpportunityLibrary(), { ...position, description: "x".repeat(64_001) });
  const frozen = freezeOpportunityJd(library, job.id);
  const saved = frozen.library.jobs[0]!;
  const target = preparationJob(saved, saved.description.slice(1), frozen.jdSnapshotId);
  assert.equal(target.id, job.id);
  assert.equal(target.version, frozen.jdSnapshotId);
  assert.equal(target.description.length, 64_000);
  assert.equal(saved.jdSnapshots![0]!.description.length, 64_001);
  assert.throws(() => preparationJob(saved, saved.description, target.version));
  assert.throws(() => preparationJob(saved, "made up", target.version));
  assert.throws(() => preparationJob({ ...saved, description: "new" }, "new", target.version));
});

test("manual and upstream saves link the approved version to the same local job after reopening", async () => {
  for (const sourceJobId of [undefined, "EXT-42"]) {
    const { job, library } = addOpportunity(emptyOpportunityLibrary(), { ...position, sourceJobId });
    const frozen = freezeOpportunityJd(library, job.id);
    const target = preparationJob(frozen.library.jobs[0]!, job.description, frozen.jdSnapshotId);
    const doc = createInitialDocument();
    const saved = await createCareerTaskResume(doc, {
      taskId: "test-journey", name: "Synthetic approved", sourceResumeId: doc.activeResumeId,
      job: { id: target.id, title: target.title, company: target.company, version: target.version },
      sourceFingerprint: await careerTaskSourceFingerprint(doc, doc.activeResumeId),
      patches: [{ targetRef: { kind: "profile_headline", locale: "zh" }, originalText: doc.factBase.profile.headline!.zh,
        proposedText: "合成支付项目", evidenceIds: ["test"] }],
    });
    const view = saved.document.resumeViews.at(-1)!;
    assert.equal(resolveEditionLink(view, frozen.library.jobs).linked, job.id);
    assert.equal(view.careerTaskReceipt?.job.version, target.version);
    const legacy = structuredClone(view);
    legacy.targetJdId = sourceJobId;
    legacy.careerTaskReceipt!.job.id = sourceJobId;
    delete legacy.careerTaskReceipt!.job.version;
    const duplicate = { ...job, id: "another-local-id" };
    const choices = [job, duplicate];
    assert.equal(resolveEditionLink(legacy, choices).linked, undefined);
    assert.deepEqual(resolveEditionLink(legacy, choices).candidates, [job.id, duplicate.id]);
    assert.equal(resolveEditionLink(legacy, choices, duplicate.id).linked, duplicate.id);
    assert.equal(resolveEditionLink(legacy, [job], duplicate.id).linked, undefined);
  }
});

test("J08 backfilled application, changed JD, second submission and first interview survive export and import together", () => {
  const { job, library } = addOpportunity(emptyOpportunityLibrary(), position, "2026-01-01T04:30:00Z");
  const withResume = recordOpportunityMaterial(library, job.id, {
    resumeViewId: "edition-A", resumeName: "Payments v2", markdown: "# Submitted edition",
    resumeUpdatedAt: "2026-01-01T06:00:00Z", locale: "en",
  }, "2026-01-01T07:00:00Z");
  const materialId = withResume.jobs[0]!.materials[0]!.id;
  const first = recordSubmission(withResume, job.id, {
    id: "attempt-one", materialId, occurredAt: "2026-01-02T03:00:00Z", channel: "Careers", confirmed: true,
  }, "2026-01-03T04:00:00Z");
  const newer = updateOpportunity(first, job.id, { description: "New job description" }, "2026-01-04T04:00:00Z");
  const invited = recordInterviewInvitation(newer, job.id, {
    id: "round-1", applicationId: "attempt-one", occurredAt: "2026-01-05T05:10:00Z", round: "Screen",
    timeZone: "Asia/Shanghai", channel: "Email", summary: "First round", confirmed: true, closePrevious: false,
  }, "2026-01-05T05:12:00Z");
  const second = recordSubmission(invited, job.id, {
    id: "attempt-two", occurredAt: "2026-01-04T06:00:00Z", channel: "Referral", confirmed: true,
  }, "2026-01-06T03:00:00Z");
  const reopened = importOpportunityJson(exportOpportunityJson(second)).jobs[0]!;
  const attempts = reopened.application.applications!;
  assert.equal(attempts.length, 2);
  const earlier = attempts.find(row => row.id === "attempt-one")!;
  const later = attempts.find(row => row.id === "attempt-two")!;
  assert.equal(reopened.application.stage, "interview");
  assert.equal(reopened.application.interviews?.[0]?.jdSnapshotId, earlier.jdSnapshotId);
  assert.notEqual(earlier.jdSnapshotId, later.jdSnapshotId);
  assert.equal(earlier.materialId, materialId);
  assert.equal(later.materialId, undefined);
  assert.notEqual(earlier.occurredAt, earlier.recordedAt);
});
