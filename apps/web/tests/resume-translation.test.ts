import assert from "node:assert/strict";
import test from "node:test";
import { createDemoFactBase, FactBaseSchema, projectResume, type ResumeView } from "@better-me/core";
import { applyResumeTranslations, needsResumeTranslation, parseTranslationReply, resumeTranslationFields, translationCandidateAnchors, translationFieldToPreviewAnchor, translationPrompt, updateResumeTraitSource, validTranslation } from "../src/lib/resume-translation";

const now = "2026-01-01T00:00:00.000Z";
function fixture() {
  const base = createDemoFactBase(now);
  const exp = base.experiences[0]!;
  exp.claims = [{ id: "visible", kind: "action", text: { zh: "优化流程，耗时减少30%" }, tags: [] },
    { id: "private", kind: "interview", text: { zh: "私人面试记录" }, tags: [] },
    { id: "unconfirmed", kind: "metric", text: { zh: "尚未确认" }, tags: [], metric: { value: 10, unit: "%", confirmed: false } }];
  exp.org = { zh: "某示例公司" };
  base.profile.headline = { zh: "软件工程师" };
  base.profile.traits = [];
  const view: ResumeView = { id: "example", name: "Example", locale: "zh", templateId: "zh-classic", updatedAt: now,
    experienceSelection: "selected", includedExperienceIds: [exp.id], includedClaimIds: [], sectionOrder: ["experience", "summary"] };
  return { base, view, exp };
}
test("translate visible Chinese competencies by source text, including repeated traits", () => {
  const { base, view } = fixture();
  base.profile.traits = ["系统架构", "Leadership", "快速落地", "系统架构", "constructor"];
  base.profile.traitTranslations = { 快速落地: "  Rapid delivery  " };
  const fields = resumeTranslationFields(base, view).filter(field => field.labelEn === "Key competency");
  assert.deepEqual(fields.map(({ id, zh, en }) => [id, zh, en]), [
    ['["trait","0"]', "系统架构", undefined],
    ['["trait","2"]', "快速落地", "  Rapid delivery  "],
    ['["trait","3"]', "系统架构", undefined],
  ]);
  assert.ok(!resumeTranslationFields(base, { ...view, profileVisibility: { traits: false } })
    .some(field => field.labelEn === "Key competency"));

  const next = applyResumeTranslations(base, view, fields, [
    { id: fields[0]!.id, en: "Systems design" },
    { id: fields[2]!.id, en: "System architecture" },
  ]);
  assert.deepEqual(next.profile.traits, base.profile.traits);
  assert.deepEqual(base.profile.traitTranslations, { 快速落地: "  Rapid delivery  " });
  assert.deepEqual(next.profile.traitTranslations, { 快速落地: "  Rapid delivery  ", 系统架构: "System architecture" });
  const saved = FactBaseSchema.parse(next);
  assert.deepEqual(projectResume(saved, view).profile.traits, base.profile.traits);
  const englishView = { ...view, locale: "en" } as const;
  assert.deepEqual(projectResume(saved, englishView).profile.traits,
    ["System architecture", "Leadership", "Rapid delivery", "System architecture", "constructor"]);
  saved.profile.traits = ["快速落地", "系统设计", "系统架构"];
  assert.deepEqual(projectResume(saved, englishView).profile.traits, ["Rapid delivery", "系统设计", "System architecture"]);
});
test("only visible missing bilingual fields are shared; precise identifiers and contact data remain local", () => {
  const { base, view } = fixture();
  const fields = resumeTranslationFields(base, view);
  const missing = fields.filter(field => !field.en?.trim());
  assert.equal(missing.length, 3);
  const prompt = translationPrompt(missing);
  for (const privateText of ["私人面试记录", "尚未确认", base.profile.email!, base.profile.phone!, base.experiences[0]!.id]) assert.ok(!prompt.includes(privateText));
  assert.ok(prompt.includes("优化流程，耗时减少30%"));
  assert.ok(!resumeTranslationFields(base, { ...view, profileVisibility: { headline: false } }).some(field => field.labelEn === "Headline"));
});
test("validate exact coverage and parse out-of-order response IDs", () => {
  const { base, view } = fixture();
  const fields = resumeTranslationFields(base, view).filter(field => !field.en);
  const output = fields.map((_, index) => ({ id: String(index + 1), en: "English " + index })).reverse();
  assert.equal(parseTranslationReply(JSON.stringify(output), fields)[0]!.en, "English 0");
  assert.throws(() => parseTranslationReply(JSON.stringify(output.slice(1)), fields));
  assert.throws(() => parseTranslationReply(JSON.stringify([output[0], output[0], output[2]]), fields));
  assert.throws(() => parseTranslationReply(JSON.stringify([{ ...output[0], id: "unknown" }, ...output.slice(1)]), fields));
  assert.throws(() => parseTranslationReply(JSON.stringify([{ ...output[0], extra: "extra" }, ...output.slice(1)]), fields));
});
test("adopt selected candidate without changing source, dates, hidden claims, or previously entered English", () => {
  const { base, view } = fixture();
  const before = structuredClone(base);
  const fields = resumeTranslationFields(base, view).filter(field => !field.en);
  const target = fields.find(field => field.labelEn === "Experience bullet")!;
  const candidate = { id: target.id, en: "Optimized the workflow, reducing processing time by 30%" };
  const next = applyResumeTranslations(base, view, fields, [candidate]);
  assert.equal(next.experiences[0]!.claims[0]!.text.en, candidate.en);
  delete next.experiences[0]!.claims[0]!.text.en;
  assert.deepEqual(next, before);
  assert.deepEqual(base, before);
  const name = resumeTranslationFields(base, view).find(field => field.labelEn === "Name")!;
  assert.throws(() => applyResumeTranslations(base, view, [name], [{ id: name.id, en: "Another name" }]));
});
test("stale source, new manual translation, hidden field and invented numeric claims fail atomically", () => {
  const { base, view } = fixture();
  const fields = resumeTranslationFields(base, view).filter(field => !field.en);
  const target = fields.find(field => field.labelEn === "Experience bullet")!;
  const candidate = { id: target.id, en: "Reduced time by 30%" };
  for (const en of ["Reduced time by 50%", "Reduced time", "减少30%"]) assert.equal(validTranslation(target.zh, en), false);
  assert.equal(validTranslation(target.zh, candidate.en), true);
  assert.throws(() => applyResumeTranslations(base, view, fields, [{ ...candidate, en: "Reduced time by 50%" }]));
  assert.throws(() => applyResumeTranslations(base, { ...view, includedExperienceIds: [] }, fields, [candidate]));
  const changed = structuredClone(base);
  changed.experiences[0]!.claims[0]!.text.en = "Manual English";
  assert.throws(() => applyResumeTranslations(changed, view, fields, [candidate]));
  changed.experiences[0]!.claims[0]!.text = { zh: "新内容" };
  assert.throws(() => applyResumeTranslations(changed, view, fields, [candidate]));
});

test("legacy Chinese location and education values can be translated while manual English is protected", () => {
  const { base, view } = fixture();
  base.profile.location = { zh: "北京", en: "北" };
  base.profile.education = { zh: "计算机专业本科", en: "计算机专业本科" };
  view.sectionOrder = ["summary", "education", "experience"];
  const fields = resumeTranslationFields(base, view).filter(field => ["Location", "Education"].includes(field.labelEn));
  assert.equal(fields.length, 2);
  assert.ok(fields.every(needsResumeTranslation));
  const candidates = fields.map(field => ({ id: field.id, en: field.labelEn === "Location" ? "Beijing" : "Bachelor's degree in computer science" }));
  const next = applyResumeTranslations(base, view, fields, candidates);
  const english = projectResume(next, { ...view, locale: "en" });
  assert.equal(english.profile.location, "Beijing");
  assert.equal(english.educationSummary, "Bachelor's degree in computer science");
  assert.deepEqual(base.profile.location, { zh: "北京", en: "北" });
  base.profile.location.en = "Beijing (北京)";
  const manual = resumeTranslationFields(base, view).find(field => field.labelEn === "Location")!;
  assert.equal(needsResumeTranslation(manual), false);
  assert.throws(() => applyResumeTranslations(base, view, fields, candidates), /已变化/);
});

test("preserve existing bilingual text and recognize a numeric seed only inside a longer leading number", () => {
  const { base, view } = fixture();
  base.profile.location = { zh: "北京 Beijing", en: "北京 Beijing" };
  base.profile.education = { zh: "985 院校", en: "9" };
  view.sectionOrder = ["summary", "education", "experience"];
  const fields = resumeTranslationFields(base, view);
  const location = fields.find(field => field.labelEn === "Location")!;
  const education = fields.find(field => field.labelEn === "Education")!;
  assert.equal(needsResumeTranslation(location), false);
  assert.equal(needsResumeTranslation({ ...location, en: "bei" }), false);
  assert.equal(needsResumeTranslation(education), true);
  assert.equal(needsResumeTranslation({ ...education, en: "985" }), false);
  assert.equal(needsResumeTranslation({ ...education, zh: "9 届", en: "9" }), false);
  assert.throws(() => applyResumeTranslations(base, view, fields, [{ id: location.id, en: "Beijing" }]), /已变化/);
  const next = applyResumeTranslations(base, view, fields, [{ id: education.id, en: "Project 985 university" }]);
  assert.equal(next.profile.location?.en, "北京 Beijing");
  assert.equal(next.profile.education?.en, "Project 985 university");
});

test("rename traits without moving English into a different competency or dropping a duplicate's translation", () => {
  const { base, view } = fixture();
  const profile = { ...base.profile, traits: ["系统架构", "高并发", "技术写作", "系统架构"],
    traitTranslations: { 系统架构: "Systems architecture", 技术写作: "Technical writing" } };
  const duplicated = updateResumeTraitSource(profile, 0, "高并发");
  assert.deepEqual(duplicated.traits, ["高并发", "高并发", "技术写作", "系统架构"]);
  assert.deepEqual(duplicated.traitTranslations, profile.traitTranslations);
  assert.equal(resumeTranslationFields({ ...base, profile: duplicated }, view)
    .filter(field => field.zh === "高并发" && needsResumeTranslation(field)).length, 2);
  const renamed = updateResumeTraitSource(duplicated, 3, "技术写作");
  assert.deepEqual(renamed.traitTranslations, { 技术写作: "Technical writing" });
  assert.deepEqual(updateResumeTraitSource(renamed, 2).traitTranslations, renamed.traitTranslations);
  assert.deepEqual(updateResumeTraitSource(profile, 2, "设计评审").traitTranslations, { 系统架构: "Systems architecture" });
});

test("maps exact translation field tuples to preview anchors", () => {
  const cases: [string[], string][] = [
    [["name"], "profile:displayName"],
    [["headline"], "profile:headline"],
    [["education"], "profile:education"],
    [["location"], "profile:location"],
    [["role", "0"], "profile:targetRoles"],
    [["trait", "12"], "profile:traits"],
    [["experience", "exp:1", "org"], "experience:exp:1"],
    [["experience", "exp:1", "title"], "experience:exp:1"],
    [["experience", "exp:1", "project"], "experience:exp:1"],
    [["experience", "exp:1", "claim", 'bullet"1'], 'claim:bullet"1'],
  ];
  for (const [tuple, expected] of cases) {
    assert.equal(translationFieldToPreviewAnchor(JSON.stringify(tuple)), expected);
  }
});

test("rejects invalid translation field IDs", () => {
  for (const id of [
    "{", "null", "{}", '"name"', "[]", '["unknown"]', '["name","extra"]',
    '["role"]', '["role",0]', '["trait","-1"]', '["trait","0","extra"]',
    '["experience","","org"]', '["experience","exp","unknown"]',
    '["experience","exp","claim"]', '["experience","exp","claim",null]',
    '["experience","exp","claim","bullet","extra"]',
  ]) {
    assert.equal(translationFieldToPreviewAnchor(id), undefined, id);
  }
});

test("deduplicates candidate anchors in first-adopted order and skips invalid IDs", () => {
  const ids = [
    '["trait","2"]', '["experience","exp","title"]', '["trait","0"]',
    "invalid", '["experience","exp","claim","bullet"]', '["experience","exp","org"]',
    '["role","1"]', '["role","0"]',
  ];
  assert.deepEqual(translationCandidateAnchors(ids.map(id => ({ id, en: "" }))),
    ["profile:traits", "experience:exp", "claim:bullet", "profile:targetRoles"]);
  assert.deepEqual(translationCandidateAnchors([]), []);
});
