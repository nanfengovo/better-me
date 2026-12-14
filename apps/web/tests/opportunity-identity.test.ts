import assert from "node:assert/strict";
import test from "node:test";
import {
  addOpportunity, emptyOpportunityLibrary, exportOpportunityJson, findMatchingOpportunity, freezeOpportunityJd,
  importOpportunityJson, mergeOpportunityLibraries, updateApplication, updateOpportunity,
} from "../src/lib/opportunities";

const first = "2026-12-11T00:00:00Z";
const later = "2026-12-12T00:00:00Z";
const role = { company: "合成技术公司", title: "Engineer", description: "Original JD" };
const source = { sourcePlatform: "Example", sourceJobId: "job-01", sourceUrl: "https://example.com/jobs/demo" };

test("the full JD is frozen once per source revision without changing the application", () => {
  const description = "  Original\n" + "X".repeat(90_000) + "\n结尾  ";
  const sourceUrl = source.sourceUrl + "?utm_source=first#section";
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { ...role, ...source, sourceUrl, description }, first);
  const frozen = freezeOpportunityJd(library, job.id, later);
  assert.equal(library.jobs[0]!.jdSnapshots, undefined);
  const firstVersion = frozen.library.jobs[0]!.jdSnapshots![0]!;
  assert.equal(firstVersion.description, description);
  assert.equal(firstVersion.careerSourceUrl, sourceUrl);
  assert.equal(firstVersion.sourceJobId, source.sourceJobId);
  assert.deepEqual(frozen.library.jobs[0]!.application, job.application);
  const reloaded = importOpportunityJson(exportOpportunityJson(frozen.library));
  const repeated = freezeOpportunityJd(reloaded, job.id, later);
  assert.equal(repeated.jdSnapshotId, firstVersion.id);
  assert.equal(repeated.library, reloaded);
  const edited = updateOpportunity(reloaded, job.id, { description: "New JD" }, later);
  const second = freezeOpportunityJd(edited, job.id, later);
  assert.notEqual(second.jdSnapshotId, firstVersion.id);
  assert.deepEqual(second.library.jobs[0]!.jdSnapshots!.map(row => row.description), [description, "New JD"]);
  const stage = updateApplication(second.library, job.id, { stage: "preparing" }, { now: later });
  assert.equal(stage.jobs[0]!.application.history.at(-1)?.jdSnapshotId, second.jdSnapshotId);
  assert.throws(() => freezeOpportunityJd(updateOpportunity(stage, job.id, { description: "  " }), job.id), /补充岗位原文/);
  assert.throws(() => freezeOpportunityJd(stage, "missing"), /岗位不存在/);
});

test("a publisher ID survives a changed URL and never merges competing IDs at the same detail URL", () => {
  const saved = addOpportunity(emptyOpportunityLibrary(), { ...role, ...source }, first);
  const current = updateApplication(saved.library, saved.job.id, { stage: "interview", notes: "keep me" }, { now: later });
  const same = addOpportunity(current, { ...role, ...source, sourcePlatform: "example", sourceUrl: "https://example.com/jobs/moved" });
  assert.equal(same.library, current);
  assert.equal(same.job.id, saved.job.id);
  const separate = addOpportunity(current, { ...role, ...source, sourceJobId: "job-02" });
  assert.equal(separate.duplicate, false);
  assert.equal(findMatchingOpportunity(separate.library.jobs, { sourceUrl: source.sourceUrl }), undefined);
  assert.throws(() => addOpportunity(separate.library, { ...role, sourceUrl: source.sourceUrl }), /核对岗位编号/);
  assert.equal(findMatchingOpportunity(separate.library.jobs, source)?.id, saved.job.id);
  const restored = importOpportunityJson(exportOpportunityJson(separate.library));
  assert.equal(restored.jobs.length, 2);
  assert.equal(restored.jobs.find(row => row.id === saved.job.id)!.application.notes, "keep me");
  assert.equal(mergeOpportunityLibraries(current, restored).added, 1);
  const otherPlatform = addOpportunity(restored, { ...role, ...source, sourcePlatform: "Another" });
  assert.equal(otherPlatform.library.jobs.length, 3);
});

test("shared homepages and search lists stay separate while normalized detail URLs and SPA routes remain addressable", () => {
  for (const suffix of ["/", "/careers/", "/en/jobs", "/jobs/search?location=Shanghai", "/careers?team=engineering"]) {
    const input = { ...role, sourceUrl: "https://example.com" + suffix };
    const added = addOpportunity(emptyOpportunityLibrary(), input);
    assert.equal(addOpportunity(added.library, input).library.jobs.length, 2, suffix);
  }
  const firstRoute = { ...role, sourceUrl: "https://example.com/#/jobs/one" };
  const one = addOpportunity(emptyOpportunityLibrary(), firstRoute);
  const two = addOpportunity(one.library, { ...role, sourceUrl: "https://example.com/#/jobs/two" });
  assert.equal(two.library.jobs.length, 2);
  assert.equal(addOpportunity(two.library, firstRoute).job.id, one.job.id);
  const detail = addOpportunity(two.library, { ...role, sourceUrl: "https://example.com/jobs/42?utm_medium=mobile" });
  assert.equal(addOpportunity(detail.library, { ...role, sourceUrl: "https://example.com/jobs/42" }).job.id, detail.job.id);
});

test("legacy records sharing a publisher ID load without dropping either timeline or guessing the wrong match", () => {
  const a = addOpportunity(emptyOpportunityLibrary(), { ...role, ...source });
  const b = addOpportunity(emptyOpportunityLibrary(), { ...role, ...source, sourceUrl: "https://example.com/jobs/another" });
  const legacy = importOpportunityJson(JSON.stringify({ ...a.library, jobs: [a.job, b.job] }));
  assert.equal(legacy.jobs.length, 2);
  assert.equal(findMatchingOpportunity(legacy.jobs, source)?.id, a.job.id);
  assert.equal(findMatchingOpportunity(legacy.jobs, { ...source, sourceUrl: "" }), undefined);
  assert.equal(mergeOpportunityLibraries(emptyOpportunityLibrary(), legacy).added, 2);
});
