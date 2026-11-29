import assert from "node:assert/strict";
import test from "node:test";
import { buildEnglishAtsChecklist, DEMO_ATS_SAMPLE, diagnoseAtsResume } from "../src/lib/ats-diagnostics.ts";

test("diagnoseAtsResume returns empty state cleanly when input is blank", () => {
  const report = diagnoseAtsResume({ resumeText: "   " });
  assert.equal(report.overallScore, 0);
  assert.equal(report.dimensions.length, 0);
  assert.equal(report.findings.length, 0);
});

test("diagnoseAtsResume evaluates bilingual demo resume against JD with matched and missing keywords", () => {
  const report = diagnoseAtsResume(DEMO_ATS_SAMPLE.zh);
  assert.ok(report.overallScore >= 70 && report.overallScore <= 100);
  assert.equal(report.dimensions.length, 6);
  assert.ok(report.matchedKeywords.includes("TypeScript"));
  assert.ok(report.matchedKeywords.includes("PostgreSQL"));
  assert.ok(report.missingKeywords.includes("Kubernetes"));
  assert.ok(report.quantifiedBulletCount >= 4);
  // Demo intentionally contains one weak Chinese opener ("负责日常...") to demonstrate writing feedback
  assert.ok(report.findings.some((f) => f.id === "writing-weak-openers"));
});

test("diagnoseAtsResume catches mixed date formats, AI clichés, first-person pronouns, and embedded base64 images", () => {
  const messy = `
Alex Demo | alex@example.com
![avatar](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB)

Experience
Company A (2023-05 - Present)
- Responsible for leveraging cutting-edge synergy on my backend service.
Company B (Jan 2021 - 2023.04)
- Worked on building I pipelines with no numbers at all.
`;
  const report = diagnoseAtsResume({ resumeText: messy });
  assert.ok(report.findings.some((f) => f.id === "parse-image" && f.severity === "critical"));
  assert.ok(report.findings.some((f) => f.id === "dates-mixed"));
  assert.ok(report.findings.some((f) => f.id === "writing-weak-openers"));
  assert.ok(report.findings.some((f) => f.id === "writing-buzzwords"));
  assert.ok(report.findings.some((f) => f.id === "writing-first-person"));
  assert.ok(report.dateFormatsFound.length >= 2);
});

test("buildEnglishAtsChecklist passes clean en-ats resume and hides JD item without jdText", () => {
  const cleanText = `Alex Chen
Senior Engineer | alex@example.com | https://github.com/alex

Experience
Northstar (2023-04 - Present)
- Built event-driven scheduler handling 120+ devices, cutting latency by 45%.
- Designed PostgreSQL indexing strategy reducing P99 latency by 62%.

Skills
TypeScript, React, Node.js, PostgreSQL

Education
Example University · B.S. Computer Science (2017-09 - 2021-06)`;

  const checklist = buildEnglishAtsChecklist({
    resumeText: cleanText,
    templateId: "en-ats",
    hasPhoto: false,
    photoVisibility: false,
    locale: "en",
    translationStats: { total: 6, missing: 0 },
  });

  assert.equal(checklist.items.some(item => item.id === "jd-keywords"), false);
  assert.equal(checklist.totalCount, 7);
  assert.equal(checklist.passCount, 7);
});

test("buildEnglishAtsChecklist flags multi-column, photo, tables, weak openers, pronouns, missing EN, and low JD match", () => {
  const messyText = `Alex Chen
alex@example.com

Experience
| Role | Period |
| --- | --- |
- Responsible for maintaining my service without numbers.
- Worked on I feature delivery.`;

  const checklist = buildEnglishAtsChecklist({
    resumeText: messyText,
    templateId: "sidebar",
    hasPhoto: true,
    photoVisibility: true,
    locale: "zh",
    translationStats: { total: 5, missing: 2 },
    jdText: "Requirements: TypeScript, React, Kubernetes, Docker, PostgreSQL, Redis",
  });

  const byId = new Map(checklist.items.map(item => [item.id, item]));
  assert.equal(byId.get("single-column")?.status, "warn");
  assert.equal(byId.get("no-photo")?.status, "warn");
  assert.equal(byId.get("no-table")?.status, "warn");
  assert.equal(byId.get("english-coverage")?.status, "warn");
  assert.equal(byId.get("quantified-bullets")?.status, "warn");
  assert.equal(byId.get("action-openers")?.status, "warn");
  assert.equal(byId.get("no-first-person")?.status, "warn");
  assert.equal(byId.get("jd-keywords")?.status, "warn");
  assert.equal(checklist.totalCount, 8);
  assert.equal(checklist.passCount, 0);
});
