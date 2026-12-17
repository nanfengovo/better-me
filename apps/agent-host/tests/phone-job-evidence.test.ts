import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcilePhoneJobEvidence } from "../src/phone-use/job-evidence.js";
import { assessPhoneJobTarget } from "../src/phone-use/job-target.js";
import { buildPhoneCollectedJobId, parsePhoneJobCards } from "../src/phone-use/platform-parsers.js";
import type { PhoneCollectedJob, PhoneSegmentedCard } from "../src/phone-use/types.js";

function posting(fields: Partial<PhoneCollectedJob> = {}): PhoneCollectedJob {
  const job = {
    platform: "boss" as const, platformName: "BOSS直聘" as const,
    title: "C# 软件开发工程师", company: "示例科技", salaryText: "25-30K",
    experienceText: "3-5年", educationText: "本科", tags: ["C#", "SQL Server", "后端"],
    screenshotHash: "a".repeat(64), capturedAt: "2026-12-10T00:00:00Z", cardText: "C# 软件开发工程师\n示例科技",
    ...fields,
  };
  return { ...job, id: fields.id ?? buildPhoneCollectedJobId(job.platform, job.title, job.company, job.locationText) };
}
const full = posting({
  locationText: "上海·闵行区", recruiterText: "张女士 · 招聘经理",
  tags: ["C#", "SQL Server", "自动化"], cardText: "示例科技\n张女士 · 招聘经理\n上海·闵行区",
  screenshotHash: "b".repeat(64), capturedAt: "2026-12-10T00:01:00Z",
});
const reviewed = (...jobs: PhoneCollectedJob[]) => new Map(jobs.map(job => [job.id, job]));

test("a cropped card can gain city evidence after a scroll or another search while retaining its ID", () => {
  const first = posting();
  assert.notEqual(first.id, full.id);
  assert.equal(assessPhoneJobTarget(first, "C#", "上海", 25_000).status, "pending");
  const result = reconcilePhoneJobEvidence(reviewed(first), full);
  assert.equal(result.kind, "updated");
  assert.equal(result.job.id, first.id);
  assert.equal(result.job.locationText, "上海·闵行区");
  assert.equal(result.job.recruiterText, full.recruiterText);
  assert.equal(result.job.screenshotHash, full.screenshotHash);
  assert.equal(result.job.listScreenshotHash, first.screenshotHash);
  assert.deepEqual(result.job.tags, ["C#", "SQL Server", "后端", "自动化"]);
  assert.equal(assessPhoneJobTarget(result.job, "C#", "上海", 25_000).status, "matched");
  assert.equal(first.locationText, undefined);
  for (const observed of [first, full]) {
    const repeat = reconcilePhoneJobEvidence(reviewed(result.job), observed);
    assert.equal(repeat.kind, "unchanged");
    assert.equal(repeat.job, result.job);
  }
});

test("repeated low-salary cards merge in either order and preserve manual and detail evidence", () => {
  for (const salaryText of ["15-18K", "15-30K·14薪"]) {
    const first = posting({
      salaryText, jdText: "负责接口开发", listScreenshotHash: "d".repeat(64),
      review: { status: "excluded", userExcluded: true, criteria: [] },
    });
    const second = { ...full, salaryText: salaryText.replace("-", "–").replace("·", "•") };
    const richer = reconcilePhoneJobEvidence(reviewed(first), second);
    assert.equal(richer.kind, "updated");
    assert.equal(richer.job.review?.userExcluded, true);
    assert.equal(richer.job.jdText, first.jdText);
    assert.equal(richer.job.screenshotHash, first.screenshotHash);
    assert.equal(richer.job.listScreenshotHash, second.screenshotHash);
    const reverse = reconcilePhoneJobEvidence(reviewed(second), first);
    assert.equal(reverse.job.id, second.id);
    assert.equal(reverse.job.locationText, second.locationText);
    assert.equal(reverse.job.jdText, first.jdText);
  }
});

test("similar names, common badges and contradictory observations are not sufficient to join two jobs", () => {
  for (const incoming of [
    posting({ company: "另一家公司" }), posting({ title: "C++ 软件开发工程师" }),
    posting({ platform: "liepin" }), posting({ locationText: "上海·徐汇区" }),
    posting({ educationText: "硕士" }), posting({ experienceText: "1-3年" }),
    posting({ recruiterText: "李女士 · 招聘经理" }), posting({ salaryText: "20-30K" }),
    posting({ tags: ["C#"] }), posting({ tags: ["C#", "C#"] }), posting({ educationText: undefined }),
  ]) {
    assert.equal(reconcilePhoneJobEvidence(reviewed(full), incoming).kind, "new", JSON.stringify(incoming));
  }
  const generic = posting({ tags: ["已上市", "100-499人"] });
  assert.equal(reconcilePhoneJobEvidence(reviewed({ ...full, tags: generic.tags }), generic).kind, "new");
  const otherBranch = posting({ locationText: "上海·徐汇区" });
  assert.equal(reconcilePhoneJobEvidence(reviewed(full, otherBranch), posting()).kind, "new");
});

test("conflicting salaries under a parser-generated ID remain separately addressable across pages", () => {
  const low = posting({ salaryText: "15-30K" });
  const high = posting({ salaryText: "25-40K" });
  assert.equal(low.id, high.id);
  const variant = reconcilePhoneJobEvidence(reviewed(low), high);
  assert.equal(variant.kind, "new");
  assert.notEqual(variant.job.id, low.id);
  const repeated = reconcilePhoneJobEvidence(reviewed(low, variant.job), { ...high, screenshotHash: "e".repeat(64) });
  assert.equal(repeated.kind, "unchanged");
  assert.equal(repeated.job.id, variant.job.id);
  assert.equal(low.salaryText, "15-30K");
});

test("a disclosed bonus month count enriches a clipped pay range without overriding a different count", () => {
  const cropped = posting({ salaryText: "25K-30K" });
  const bonus = reconcilePhoneJobEvidence(reviewed(cropped), { ...full, salaryText: "25-30K·14薪" });
  assert.equal(bonus.kind, "updated");
  assert.equal(bonus.job.salaryText, "25-30K·14薪");
  assert.equal(reconcilePhoneJobEvidence(reviewed(bonus.job), cropped).kind, "unchanged");
  assert.equal(reconcilePhoneJobEvidence(reviewed(bonus.job), { ...full, salaryText: "25-30K·13薪" }).kind, "new");
});

function row(index: number, salaryText: string, location = "上海"): PhoneSegmentedCard {
  const top = 0.2 + 0.25 * index;
  return {
    index, bbox: [0.05, top, 0.95, top + 0.2], tapCenter: [0.4, top + 0.06], blocks: [],
    ocrLines: [`C# 软件开发工程师 ${salaryText}`, "示例科技 已上市", "3-5年 本科 C# SQL", location].filter(Boolean),
  };
}
const parse = (...rows: PhoneSegmentedCard[]) => parsePhoneJobCards("boss", rows, [], full.screenshotHash, full.capturedAt);

test("the parser keeps conflicting same-screen rows but suppresses ambiguous detail taps", () => {
  const [low, high] = parse(row(0, "15-30K"), row(1, "25-40K"));
  assert.ok(low && high);
  assert.notEqual(low.id, high.id);
  assert.equal(low.salaryText, "15-30K");
  assert.equal(high.salaryText, "25-40K");
  assert.equal(low.tapCenter, undefined);
  assert.equal(high.tapCenter, undefined);
  assert.notDeepEqual(low.bbox, high.bbox);
  const previous = reviewed(low, high);
  for (const observed of parse(row(0, "25-40K"), row(1, "15-30K"))) {
    const result = reconcilePhoneJobEvidence(previous, { ...observed, capturedAt: "2026-12-10T00:02:00Z" });
    assert.equal(result.kind, "unchanged");
    assert.equal(result.job.id, observed.salaryText === "15-30K" ? low.id : high.id);
  }
  const repeated = parse(row(0, "15-30K"), row(0, "15-30K"));
  assert.equal(repeated.length, 1);
  assert.deepEqual(repeated[0]?.tapCenter, row(0, "15-30K").tapCenter);
  const distinct = parse(row(0, "15-30K", "上海"), row(1, "15-30K", ""));
  assert.equal(distinct.length, 2);
  assert.ok(distinct.every(job => !job.tapCenter));
});

test("a mainland location never overrides an explicit foreign currency in an OCR salary", () => {
  for (const salaryText of ["25-30K 美金", "美金 25-30K", "美元 25-30K", "25-30K 美元", "25-30K USD", "25-30KUSD", "JPY 25-30K", "USD 25-30K/月"]) {
    const [card] = parse(row(0, salaryText));
    assert.ok(card);
    assert.equal(card.salaryText, salaryText);
    assert.equal(card.title, "C# 软件开发工程师");
    const review = assessPhoneJobTarget(card, "C#", "上海", 25_000);
    assert.equal(review.status, "pending", salaryText);
    assert.equal(review.criteria.at(-1)?.quote, salaryText);
  }
  const [domestic] = parse(row(0, "25-30K"));
  assert.ok(domestic);
  assert.equal(assessPhoneJobTarget(domestic, "C#", "上海", 25_000).status, "matched");
  assert.equal(assessPhoneJobTarget({ ...domestic, cardText: "Neural 全栈工程师 25-30K" }, "C#", "上海", 25_000).status, "matched");
  const cad = { ...domestic, title: "C# CAD 二次开发工程师", cardText: "C# CAD 二次开发工程师 25-30K" };
  assert.equal(assessPhoneJobTarget(cad, "C#", "上海", 25_000).status, "matched");
  // In older saved observations the foreign qualifier was left in the title.
  const old = { ...domestic, title: domestic.title + " 美金", cardText: domestic.title + " 25-30K 美金" };
  assert.equal(assessPhoneJobTarget(old, "C#", "上海", 25_000).status, "pending");
});

test("OCR preserves foreign pay markers and non-mainland places without inferring CNY", () => {
  for (const salaryText of ["HKD 15-30K", "港币 15-30K", "港幣 15-30K", "HK$15-30K", "15-30K 港元", "15-30K HKD"]) {
    const [parsed] = parse(row(0, salaryText, ""));
    assert.ok(parsed);
    assert.equal(parsed.salaryText, salaryText);
    assert.equal(parsed.title, "C# 软件开发工程师");
    assert.equal(assessPhoneJobTarget(parsed, undefined, undefined, 25_000).status, "pending");
  }
  for (const location of ["香港", "新加坡", "澳门", "台北", "Tokyo", "Hong Kong"]) {
    const [parsed] = parse(row(0, "15-30K", location));
    assert.ok(parsed);
    assert.equal(parsed.locationText, location);
    assert.equal(assessPhoneJobTarget(parsed, undefined, undefined, 25_000).status, "pending");
  }
});
