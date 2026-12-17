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

test("direct board and official discovery share only the same original board, URL and requisition", () => {
  for (const [platform, id, page] of [
    ["Greenhouse", "42", "https://job-boards.greenhouse.io/example/jobs/42"],
    ["Lever", "1c89ce8f-6c5c-4cc5-b68c-648bd859eacd", "https://jobs.lever.co/example/1c89ce8f-6c5c-4cc5-b68c-648bd859eacd"],
  ] as const) {
    const direct = { ...role, sourcePlatform: platform, sourceUrl: page, sourceJobId: id };
    const indexed = { ...role, sourcePlatform: "企业官网", sourceUrl: page, sourceJobId: "job-canonical", officialPostingId: id };
    for (const [a, b] of [[direct, indexed], [indexed, direct]] as const) {
      const { library, job } = addOpportunity(emptyOpportunityLibrary(), a, first);
      const before = updateApplication(library, job.id, { stage: "saved", notes: "Keep my follow-up" });
      const parsed = importOpportunityJson(exportOpportunityJson(before));
      const next = addOpportunity(parsed, b, later);
      assert.equal(next.duplicate, true);
      assert.deepEqual(next.library.jobs, parsed.jobs);
      assert.equal(next.job.id, job.id);
      assert.equal(next.job.application.notes, "Keep my follow-up");
      assert.equal(findMatchingOpportunity(parsed.jobs, { sourceUrl: page, officialPostingId: id })?.id, job.id);
      assert.equal(findMatchingOpportunity(parsed.jobs, { sourceUrl: page, officialPostingId: "other" }), undefined);
      assert.equal(findMatchingOpportunity(parsed.jobs, { ...b, sourceUrl: page.replace("example", "other") }), undefined);
    }
    const record = addOpportunity(emptyOpportunityLibrary(), indexed, first);
    const changed = updateOpportunity(record.library, record.job.id, { sourceUrl: page.replace("example", "other") }, later);
    assert.equal(changed.jobs[0]!.officialPostingId, undefined);
  }
});

test("Greenhouse aliases preserve the exact saved record without joining different tenants or IDs", () => {
  const original = "https://boards.greenhouse.io/example/jobs/42/";
  const moved = "https://job-boards.greenhouse.io/example/jobs/42";
  const direct = { ...role, sourcePlatform: "Greenhouse", sourceJobId: "42", sourceUrl: original };
  const official = { ...role, sourcePlatform: "企业官网", sourceJobId: "canonical", officialPostingId: "42", sourceUrl: moved };
  for (const [a, b] of [[direct, official], [official, direct]] as const) {
    const saved = addOpportunity(emptyOpportunityLibrary(), a, first);
    const current = updateApplication(saved.library, saved.job.id, { stage: "interview", notes: "Keep this record" });
    const next = addOpportunity(current, b, later);
    assert.equal(next.library, current);
    assert.equal(next.job.id, saved.job.id);
    assert.equal(next.job.application.notes, "Keep this record");
    assert.equal(next.job.sourceUrl, a.sourceUrl);
    assert.equal(findMatchingOpportunity(current.jobs, { ...b, sourceUrl: b.sourceUrl.replace("example", "another") }), undefined);
  }
  const initial = addOpportunity(emptyOpportunityLibrary(), direct, first);
  assert.equal(findMatchingOpportunity(initial.library.jobs, { ...direct, sourceUrl: moved.replace("example", "other") }), undefined);
  assert.equal(findMatchingOpportunity(initial.library.jobs, { ...official, officialPostingId: "43" }), undefined);
  assert.equal(findMatchingOpportunity(initial.library.jobs, { ...official, sourceUrl: moved + "?job_id=43" }), undefined);
  assert.equal(findMatchingOpportunity(initial.library.jobs, { ...official, sourceUrl: moved.replace("greenhouse.io", "greenhouse.io.example.org") }), undefined);
});

test("a public Greenhouse save protects ambiguous legacy IDs without merging tenants or overriding a known board", () => {
  const input = { ...role, sourcePlatform: "Greenhouse", sourceJobId: "42", sourceUrl: "https://job-boards.greenhouse.io/example/jobs/42" };
  const saved = (sourceUrl: string) => addOpportunity(emptyOpportunityLibrary(), { ...input, sourceUrl }, first).job;
  const legacy = saved("https://careers.example.invalid/jobs/old");
  const other = saved("https://boards.greenhouse.io/other/jobs/42");
  const one = { ...emptyOpportunityLibrary(), jobs: [legacy, other] };
  assert.equal(addOpportunity(one, input, later).duplicate, false);
  const ambiguous = { ...one, jobs: [...one.jobs, saved("https://careers.example.invalid/jobs/previous")] };
  assert.throws(() => addOpportunity(ambiguous, input, later), /核对岗位编号/);
  assert.throws(() => addOpportunity(ambiguous, { ...input, sourcePlatform: "greenhouse" }, later), /核对岗位编号/);
  const exact = saved("https://boards.greenhouse.io/example/jobs/42");
  const withExact = { ...ambiguous, jobs: [...ambiguous.jobs, exact] };
  assert.equal(addOpportunity(withExact, input, later).job.id, exact.id);
  assert.equal(addOpportunity(ambiguous, { ...input, sourceJobId: "43", sourceUrl: input.sourceUrl.replace("/42", "/43") }, later).duplicate, false);
});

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
