import assert from "node:assert/strict";
import test from "node:test";
import { createInitialDocument, DocumentSchema } from "@better-me/storage";
import {
  buildAtsSafePrintableResumeHtml,
  buildLocalEvidenceIndexMarkdown,
  verifyHtmlDigitalTextLayer,
} from "../src/lib/forensic-deliverables";

function fixture() {
  const doc = createInitialDocument();
  doc.factBase.profile = {
    displayName: { zh: "甲", en: "A" },
    headline: { zh: "隐私标题", en: "Private headline" },
    location: { zh: "保密地址", en: "Private location" },
    email: "private@example.invalid",
    phone: "13900000001",
    links: [{ label: "Private URL", url: "https://example.invalid/hidden" }],
    targetRoles: [], traits: [], constraints: [],
  };
  doc.factBase.experiences = [];
  doc.factBase.skills = [];
  return doc;
}

test("both HTML locales respect profile visibility in text and link targets", () => {
  const doc = fixture();
  const view = doc.resumeViews[0]!;
  view.profileVisibility = { headline: false, location: false, phone: false, links: false, email: false };
  for (const locale of ["zh", "en"] as const) {
    const html = buildAtsSafePrintableResumeHtml(doc, locale);
    assert.doesNotMatch(html, /隐私标题|保密地址|Private |example\.invalid|13900000001|mailto:|tel:/);
    assert.equal(verifyHtmlDigitalTextLayer(html).clickableLinkCount, 0);
  }
  view.profileVisibility.email = true;
  const html = buildAtsSafePrintableResumeHtml(doc, "en");
  assert.ok(html.includes('href="mailto:private@example.invalid"'));
  assert.equal(verifyHtmlDigitalTextLayer(html).clickableLinkCount, 1);
});

test("both exports project the selected isolated edition even when earlier views match the language or job", () => {
  const doc = fixture();
  const base = doc.resumeViews[0]!;
  const saved = structuredClone(doc.factBase);
  saved.profile.displayName = { zh: "选中的岗位稿", en: "Selected edition" };
  const sibling = structuredClone(doc.factBase);
  sibling.profile.displayName = { zh: "旧稿", en: "Stale edition" };
  doc.resumeViews.push(
    { ...base, id: "saved-en", locale: "en", targetJdId: "job", isolatedFactBase: sibling },
    { ...base, id: "selected", targetJdId: "job", isolatedFactBase: saved, profileVisibility: { email: false } },
  );
  doc.activeResumeId = "selected";
  assert.ok(DocumentSchema.safeParse(doc).success);
  const original = structuredClone(doc);
  for (const locale of ["zh", "en"] as const) {
    const html = buildAtsSafePrintableResumeHtml(doc, locale);
    assert.ok(html.includes(saved.profile.displayName[locale]!));
    assert.doesNotMatch(html, /Stale edition|private@example.invalid/);
  }
  assert.deepEqual(doc, original);
});

test("a missing or ambiguous active view cannot silently export another resume", () => {
  const doc = fixture();
  const current = doc.resumeViews[0]!;
  doc.activeResumeId = "missing";
  assert.throws(() => buildAtsSafePrintableResumeHtml(doc, "zh"));
  doc.activeResumeId = current.id;
  doc.resumeViews.push({ ...current, name: "Other" });
  assert.throws(() => buildAtsSafePrintableResumeHtml(doc, "en"));
});

test("the private interview index uses the active snapshot and excludes unverified repositories", () => {
  const doc = createInitialDocument();
  const source = doc.factBase.experiences[0]!;
  source.claims = [{ id: "note", kind: "interview", text: { zh: "其他稿件的备忘" }, tags: [] }];
  const saved = structuredClone(doc.factBase);
  saved.experiences[0]!.claims[0]!.text.zh = "选中稿件的备忘";
  doc.resumeViews[0]!.isolatedFactBase = saved;
  const md = buildLocalEvidenceIndexMarkdown({
    doc, plan: { title: "review", modules: [], targetPageBudget: 1 },
    mountedProjects: [
      { id: "1", name: "Verified repo", relativePath: "first", detectedStack: [], sourceVerified: true },
      { id: "2", name: "Unverified repo", relativePath: "second", detectedStack: [], sourceVerified: false },
      { id: "3", name: "Unknown repo", relativePath: "third", detectedStack: [] },
    ],
  });
  assert.match(md, /选中稿件的备忘/);
  assert.match(md, /Verified repo/);
  assert.doesNotMatch(md, /其他稿件的备忘|Unverified repo|Unknown repo/);
});

test("the toolbar and the external check use only the resume body at the 80-character boundary", () => {
  const doc = fixture();
  for (const length of [1, 79, 80]) {
    doc.factBase.profile = {
      displayName: { zh: "甲".repeat(length), en: "A".repeat(length) },
      links: [], targetRoles: [], traits: [], constraints: [],
    };
    for (const locale of ["zh", "en"] as const) {
      const html = buildAtsSafePrintableResumeHtml(doc, locale);
      const markup = html.match(/<main\b[\s\S]*?<\/main>/)![0];
      const body = verifyHtmlDigitalTextLayer(markup);
      assert.equal(body.extractableCharCount, length);
      assert.equal(body.passesAtsTextLayer, length >= 80);
      assert.equal(html.includes(locale === "zh" ? "ATS 文字层自检通过" : "ATS text layer passed"), body.passesAtsTextLayer);
      if (!body.passesAtsTextLayer) assert.match(html, locale === "zh" ? /未通过.*80/ : /failed.*80/);
      assert.deepEqual(verifyHtmlDigitalTextLayer(html), body);
    }
  }
});

test("printable edition keeps imported summary skills, fallback education and the chosen order without bypassing visibility", () => {
  const doc = fixture();
  const view = doc.resumeViews[0]!;
  doc.factBase.profile.traits = ["C#、ASP.NET Core、PostgreSQL <x>"];
  doc.factBase.profile.education = { zh: "合成学院", en: "Example College" };
  doc.factBase.skills = ["xUnit"];
  view.sectionOrder = ["education", "summary", "skills", "experience", "projects"];
  const html = buildAtsSafePrintableResumeHtml(doc, "zh");
  assert.match(html, /PostgreSQL &lt;x&gt;/);
  assert.ok(html.includes("合成学院") && html.indexOf("合成学院") < html.indexOf("PostgreSQL"));
  assert.ok(html.indexOf("PostgreSQL") < html.indexOf("xUnit"));
  assert.equal((html.match(/合成学院/g) ?? []).length,1);
  view.profileVisibility = { traits:false, education:false };
  view.sectionVisibility = { education:false };
  assert.doesNotMatch(buildAtsSafePrintableResumeHtml(doc, "en"), /PostgreSQL|Example College/);
});
