import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectedResume } from "@better-me/core";
import { assessBoutiqueOutreach } from "../src/lib/boutique-outreach-advisor.ts";

const zhResume: ProjectedResume = {
  locale: "zh",
  templateId: "clean-modern",
  profile: {
    displayName: "林知行",
    targetRoles: ["全栈开发工程师"],
    location: "上海",
    links: [{ label: "GitHub", url: "https://github.com/example/sample-portfolio" }],
    traits: ["C#", ".NET", "Vue", "TypeScript"],
  },
  skills: ["C#", ".NET", "Vue", "TypeScript", "SQLite"],
  experiences: [
    {
      id: "exp-1",
      type: "work",
      org: "某工业自动化公司",
      title: "软件开发工程师",
      start: "2022-03",
      end: null,
      techStack: ["C#", ".NET", "Vue", "TypeScript"],
      claims: [
        {
          id: "c1",
          kind: "result",
          text: "面向全球一线半导体跨国客户独立负责上位机与产线调度 Web 平台 C#/.NET + Vue 全栈交付",
          tags: ["C#", ".NET", "Vue"],
        },
      ],
    },
  ],
};

test("assessBoutiqueOutreach flags high passability on boutique English JD with equivalent-experience clause and warns on locale mismatch", () => {
  const jd = [
    "We are a European hidden champion engineering software company with a flat hierarchy and a small engineering team in Shanghai.",
    "Responsibilities: Build full-stack industrial platforms with C#, .NET, TypeScript, and Vue.",
    "Requirements: BS in Computer Science or equivalent practical experience. Hands-on production delivery.",
  ].join("\n");

  const result = assessBoutiqueOutreach({
    title: "Full-Stack .NET Engineer",
    company: "Beckhoff Automation",
    description: jd,
  }, zhResume);

  assert.ok(result);
  assert.equal(result.passabilityTier, "high");
  assert.equal(result.educationGate, "friendly");
  assert.equal(result.companyScale, "boutique");
  assert.equal(result.jdLanguage, "en");
  assert.equal(result.recommendedResumeLocale, "en");
  assert.equal(result.localeMismatch, true);
  assert.deepEqual(result.matchedSkills, ["C#", ".NET", "Vue", "TypeScript"]);
  assert.equal(result.portfolioUrl, "https://github.com/example/sample-portfolio");
  assert.match(result.outreachEn, /Beckhoff Automation/);
  assert.match(result.outreachEn, /https:\/\/github\.com\/example\/sample-portfolio/);
  assert.match(result.outreachZh, /林知行/);
});

test("assessBoutiqueOutreach marks strict全日制本科 or Fortune-500 enterprise JDs as cautious", () => {
  const strictJd = [
    "岗位职责：负责企业级后端系统研发与维护，熟练使用 C# 与 .NET。",
    "任职要求：全日制统招本科及以上学历，985/211 院校优先，5 年以上大型系统经验。",
  ].join("\n");

  const result = assessBoutiqueOutreach({
    title: ".NET 高级工程师",
    company: "Microsoft",
    description: strictJd,
  }, zhResume);

  assert.ok(result);
  assert.equal(result.passabilityTier, "cautious");
  assert.equal(result.educationGate, "strict");
  assert.equal(result.companyScale, "enterprise");
  assert.equal(result.localeMismatch, false);
});
