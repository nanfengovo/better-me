import assert from "node:assert/strict";
import test from "node:test";
import { createDemoFactBase } from "../src/seed/demo-fact-base.js";
import { createDefaultResumeView } from "../src/project/resume-projection.js";
import {
  factBaseToJsonResume,
  isJsonResumePayload,
  jsonResumeToFactBase,
  jsonResumeToFactBaseWithDiagnostics,
} from "../src/project/jsonresume-io.js";

test("factBaseToJsonResume exports standard JSON Resume v1 and excludes unconfirmed metric numbers", () => {
  const demo = createDemoFactBase();
  // Inject unconfirmed metric (both standalone and embedded in text), private notes, and English traitTranslations
  demo.experiences[0]!.claims[0]!.metric = {
    value: 999,
    unit: "%",
    confirmed: false,
  };
  demo.experiences[0]!.claims.push(
    { id: "private-pitfall", kind: "pitfall", text: { zh: "内部复盘私密踩坑笔记", en: "Private pitfall note" }, tags: [] },
    { id: "private-interview", kind: "interview", text: { zh: "面试私密背调话术", en: "Private interview note" }, tags: [] },
    {
      id: "embedded-unconfirmed",
      kind: "metric",
      text: { zh: "吞吐提升 777% 待核实", en: "Throughput up 777% unconfirmed" },
      metric: { value: 777, unit: "%", confirmed: false },
      tags: [],
    },
  );
  demo.profile.traits = ["系统架构", "快速落地"];
  demo.profile.traitTranslations = { 系统架构: "  System Architecture  ", 快速落地: "   " };

  const exported = factBaseToJsonResume(demo, "zh");
  assert.equal(isJsonResumePayload(exported), true);
  assert.ok(exported.basics.name.length > 0);
  assert.ok(Array.isArray(exported.work) && exported.work.length > 0);
  const serializedZh = JSON.stringify(exported);
  assert.equal(serializedZh.includes("999%"), false);
  assert.equal(serializedZh.includes("30%"), false, "demo unconfirmed claim-sample-3 must not leak embedded 30%");
  assert.equal(serializedZh.includes("777%"), false, "embedded unconfirmed metric claim must be excluded");
  assert.equal(serializedZh.includes("私密"), false, "pitfall and interview private claims must never leak");
  assert.equal(serializedZh.includes("60%"), true, "confirmed metric claim must remain exported");

  const exportedEn = factBaseToJsonResume(demo, "en");
  const serializedEn = JSON.stringify(exportedEn);
  assert.equal(serializedEn.includes("Private pitfall"), false);
  assert.equal(serializedEn.includes("Private interview"), false);
  assert.equal(serializedEn.includes("777%"), false);
  const strengths = exportedEn.skills?.find((group) => group.name === "Core Strengths");
  assert.deepEqual(strengths?.keywords, ["System Architecture", "快速落地"]);
});

test("jsonResumeToFactBase imports standard jsonresume.org documents into a schema-valid FactBase", () => {
  const sample = {
    basics: {
      name: "Alex Chen",
      label: "Senior Full-Stack Engineer",
      email: "alex@example.com",
      phone: "+1-555-0100",
      url: "https://alex.example.com",
      summary: "Local-first distributed systems engineer.",
      location: { city: "Remote", countryCode: "US" },
      profiles: [{ network: "GitHub", url: "https://github.com/alex-demo" }],
    },
    work: [
      {
        name: "Northstar Systems",
        position: "Senior Engineer",
        startDate: "2023-04-01",
        endDate: "Present",
        highlights: ["Cut dispatch latency from 420ms to 95ms across 120 devices."],
        keywords: ["TypeScript", "React", "PostgreSQL"],
      },
    ],
    projects: [
      {
        name: "OpenFleet",
        roles: ["Maintainer"],
        startDate: "2022",
        endDate: "2023-03",
        highlights: ["Built deterministic ATS & workflow engine."],
        keywords: ["Node.js", "Docker"],
      },
    ],
    education: [
      {
        institution: "Example Tech",
        studyType: "B.S.",
        area: "Software Engineering",
        startDate: "2017-09",
        endDate: "2021-06",
      },
    ],
    skills: [{ name: "Backend", keywords: ["PostgreSQL", "Redis"] }],
  };

  assert.equal(isJsonResumePayload(sample), true);
  assert.equal(isJsonResumePayload({ factBase: {}, resumeViews: [] }), false);

  const factBase = jsonResumeToFactBase(sample, "2026-11-21T00:00:00.000Z");
  assert.equal(factBase.profile.displayName.zh, "Alex Chen");
  assert.equal(factBase.profile.email, "alex@example.com");
  assert.equal(factBase.experiences.length, 3);
  assert.equal(factBase.experiences[0]!.start, "2023-04");
  assert.equal(factBase.experiences[0]!.end, null);
  assert.equal(factBase.experiences[0]!.claims[0]!.text.zh, "Cut dispatch latency from 420ms to 95ms across 120 devices.");
  assert.equal(factBase.experiences[1]!.type, "opensource");
  assert.equal(factBase.experiences[2]!.type, "education");
  // D-9: imported highlight containing metric must be extracted with confirmed: false
  assert.equal(factBase.experiences[0]!.claims[0]!.kind, "metric");
  assert.equal(factBase.experiences[0]!.claims[0]!.metric?.confirmed, false);
});

test("D-9: factBaseToJsonResume respects ResumeView visibility & URL hygiene, and import never fabricates missing dates/orgs", () => {
  const demo = createDemoFactBase();
  demo.profile.email = "hidden.pii@example.invalid";
  demo.profile.phone = "+86 139-9999-9999";
  demo.profile.links = [
    { label: "BadLink", url: "javascript:alert(1)" },
    { label: "GoodLink", url: "https://github.com/valid-user" },
  ];
  const view = createDefaultResumeView(demo);
  view.profileVisibility = { ...view.profileVisibility, email: false, phone: false, location: false };
  view.experienceSelection = "selected";
  view.includedExperienceIds = [demo.experiences[0]!.id];

  const exported = factBaseToJsonResume(demo, "zh", view);
  assert.equal(exported.basics.email, undefined, "hidden email must not leak");
  assert.equal(exported.basics.phone, undefined, "hidden phone must not leak");
  assert.equal(exported.basics.location, undefined, "hidden location must not leak");
  assert.equal(exported.basics.url, "https://github.com/valid-user");
  assert.equal(exported.basics.profiles?.some((p) => p.url.startsWith("javascript:")), false);
  assert.equal(exported.projects, undefined, "unselected project experience must not leak");

  // Import incomplete entries: must NOT fabricate startDate, org, or role
  const incomplete = {
    basics: { name: "Test User" },
    work: [
      { name: "NoDate Corp", position: "Engineer", highlights: ["Reduced latency by 45%"] },
      { position: "NoOrg Role", startDate: "2023-01", highlights: ["Built pipeline"] },
      { name: "Valid Corp", position: "Backend Engineer", startDate: "2023-05", highlights: ["Improved throughput by 3x and saved $50k"] },
    ],
  };
  const diag = jsonResumeToFactBaseWithDiagnostics(incomplete, "2026-11-27T00:00:00.000Z");
  assert.equal(diag.factBase.experiences.length, 1);
  assert.equal(diag.factBase.experiences[0]!.org.zh, "Valid Corp");
  assert.equal(diag.factBase.experiences[0]!.claims[0]!.metric?.confirmed, false);
  assert.equal(diag.unparsedLines.length, 2);
});

test("B9: jsonResumeToFactBase keeps global skills out of work[0].techStack and warns on year-only dates", () => {
  const payload = {
    basics: { name: "Li Hua" },
    work: [
      {
        name: "Acme Tech",
        position: "Engineer",
        startDate: "2020",
        endDate: "2022",
        highlights: ["Built APIs"],
      },
    ],
    projects: [
      {
        name: "SideProject",
        roles: ["Author"],
        startDate: "2021-03",
        endDate: "2022",
        highlights: ["Shipped tool"],
      },
    ],
    education: [
      {
        institution: "Example University",
        studyType: "B.S.",
        area: "CS",
        startDate: "2016",
        endDate: "2020",
      },
    ],
    skills: [{ name: "Languages", keywords: ["TypeScript", "Go", "Rust"] }],
  };
  const diag = jsonResumeToFactBaseWithDiagnostics(payload, "2026-11-27T00:00:00.000Z");
  assert.deepEqual(diag.factBase.experiences[0]!.techStack, [], "work[0] without keywords must not inherit global skills");
  assert.deepEqual(diag.factBase.skills, ["TypeScript", "Go", "Rust"], "global skills stay in FactBase.skills");
  assert.ok(diag.warnings.some((w) => w.includes("work[0]") && w.includes("2020")));
  assert.ok(diag.warnings.some((w) => w.includes("work[0]") && w.includes("2022")));
  assert.ok(diag.warnings.some((w) => w.includes("projects[0]") && w.includes("2022")));
  assert.ok(diag.warnings.some((w) => w.includes("education[0]") && w.includes("2016")));
  assert.ok(diag.warnings.some((w) => w.includes("education[0]") && w.includes("2020")));

  const exported = factBaseToJsonResume(diag.factBase, "en");
  assert.deepEqual(exported.skills?.find((s) => s.name === "Technical Skills")?.keywords, ["TypeScript", "Go", "Rust"]);
});
