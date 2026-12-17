import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultResumeView, createDemoFactBase, projectResume, type ProjectedResume } from "@better-me/core";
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

test("equivalent experience is a clause to verify, and a Chinese resume supplies no English work claims", () => {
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
  assert.equal(result.educationGate, "friendly");
  assert.match(result.educationEvidence ?? "", /equivalent practical experience/);
  assert.match(result.strategyTipZh, /同等经验/);
  assert.match(result.strategyTipEn, /equivalent experience/i);
  assert.equal(result.companyScale, "boutique");
  assert.equal(result.jdLanguage, "en");
  assert.equal(result.recommendedResumeLocale, "en");
  assert.equal(result.localeMismatch, true);
  assert.deepEqual(result.matchedSkills, ["C#", ".NET", "Vue", "TypeScript"]);
  assert.equal(result.portfolioUrl, "https://github.com/example/sample-portfolio");
  assert.match(result.outreachEn, /Beckhoff Automation/);
  assert.match(result.outreachEn, /https:\/\/github\.com\/example\/sample-portfolio/);
  assert.match(result.outreachZh, /林知行/);
  assert.ok(result.outreachZh.includes(zhResume.experiences[0]!.claims[0]!.text));
  assert.doesNotMatch(result.outreachEn, /跨国客户|independently|semiconductor|production|attached|high-reliability/i);
  assert.match(result.outreachEn, /experience.*\?/i);
});

test("a stated degree requirement produces a question about alternatives and preserves the original evidence", () => {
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
  assert.equal(result.educationGate, "strict");
  assert.match(result.educationEvidence ?? "", /全日制统招本科/);
  assert.match(result.outreachZh, /是否.*同等经验/);
  assert.match(result.outreachEn, /equivalent experience/i);
  assert.doesNotMatch(result.strategyTipZh + result.strategyTipEn, /ATS|秒筛|通过率|referral/i);
  assert.equal(result.companyScale, "enterprise");
  assert.equal(result.localeMismatch, false);
});

test("neither a small team nor a big company turns missing education text into a screening prediction", () => {
  const description = "Build applications for research teams. Work with a small engineering team to maintain data models, review incoming requests, and support instrument integration for lab users.";
  const assess = (company: string) => assessBoutiqueOutreach({ title: "Software engineer", company, description }, null)!;
  const small = assess("Example Labs");
  const large = assess("Microsoft");
  assert.equal(small.educationGate, "not-mentioned");
  assert.equal(large.educationGate, "not-mentioned");
  assert.equal(small.strategyTipZh, large.strategyTipZh);
  assert.equal(small.strategyTipEn, large.strategyTipEn);
  assert.match(small.strategyTipZh, /未识别|未找到/);
  assert.doesNotMatch(small.strategyTipZh + large.strategyTipEn, /不设|不限|秒筛|ATS|passab|flat team/i);
  assert.equal("passabilityTier" in small, false);
  assert.deepEqual(small.highlightClaims, []);
  assert.match(small.outreachZh, /学历.*经验/);
  assert.match(small.outreachEn, /degree.*experience/i);
  assert.doesNotMatch(small.outreachZh + small.outreachEn, /生产|工程交付|简历|候选人|attached|shipping|production|my background|global industrial/i);
});

test("an incomplete JD stays unresolved, a preference is distinguished from a requirement and a diploma threshold is retained", () => {
  const assess = (description: string) => assessBoutiqueOutreach({ title: "", company: "", description }, null)!;
  const unknown = assess("Develop applications and maintain user interfaces.");
  assert.equal(unknown.educationGate, "unknown");
  assert.match(unknown.strategyTipZh, /完整/);
  assert.doesNotMatch(unknown.outreachZh + unknown.outreachEn, /研发工程师|Software Engineer/);
  const preference = assess("Bachelor's degree preferred. Develop C# applications.");
  assert.equal(preference.educationGate, "flexible");
  assert.match(preference.strategyTipZh, /优先|偏好/);
  assert.match(preference.outreachEn, /preferred|preference/i);
  const diploma = assess("学历要求大专及以上，需要有客户端开发经验，能参与设计。");
  assert.equal(diploma.educationGate, "friendly");
  assert.match(diploma.strategyTipZh, /专科|大专/);
  assert.doesNotMatch(diploma.strategyTipZh, /学历不限|同等经验/);
  const waived = assess("No degree required. Develop C# tools with a product team.");
  assert.match(waived.strategyTipEn, /degree/i);
  assert.doesNotMatch(waived.outreachEn, /degree.*required/i);
});

test("an English locale with untranslated or unsupported claims cannot invent English experience", () => {
  const job = { title: "C# developer", company: "Example", description: "Use C# to maintain applications and fix customer issues." };
  const exp = zhResume.experiences[0]!;
  const resume: ProjectedResume = { ...zhResume, locale: "en", experiences: [{ ...exp, claims: [
    ...exp.claims,
    { id: "tag", kind: "action", tags: ["C#"], text: "Organized a sports event in my hometown." },
    { id: "metric", kind: "metric", tags: [], text: "Reduced C# compile times by 17%.", metric: { value: 17, unit: "%", confirmed: false } },
    { id: "note", kind: "interview", tags: [], text: "Mention C# interview notes." },
  ] }] };
  const onlyQuestions = assessBoutiqueOutreach(job, resume)!;
  assert.doesNotMatch(onlyQuestions.outreachEn, /跨国客户|sports|compile|interview notes|delivered|production/i);
  const claim = "Used C# to implement the file importer.";
  resume.experiences[0]!.claims.push({ id: "related", kind: "action", tags: [], text: claim });
  const grounded = assessBoutiqueOutreach(job, resume)!;
  assert.ok(grounded.outreachEn.includes(claim));
  assert.ok(!grounded.outreachZh.includes(claim));
  assert.doesNotMatch(grounded.outreachEn, /attached|semiconductor|end-to-end delivery|跨国客户/i);
});

test("drafts distinguish AI-assisted and team contributions, ignoring private links and skill substrings", () => {
  const job = { title: "Target Position", company: "目标企业", description: "Build C# services to support industrial applications." };
  const resume = structuredClone(zhResume);
  resume.skills!.push("C");
  resume.profile.links = [{ label: "GitHub", url: "https://private:secret@github.com/sample" }];
  resume.experiences[0]!.ownership = "team-slice";
  resume.experiences[0]!.claims = [
    { id: "team", kind: "action", text: "使用 C# 编写单元测试。", tags: [] },
    { id: "assisted", ownership: "ai-assisted-spec", kind: "action", text: "设计 C# 服务接口。", tags: [] },
    { id: "unrelated", kind: "action", text: "在 C 项目中编写驱动程序。", tags: [] },
  ];
  const result = assessBoutiqueOutreach(job, resume)!;
  assert.deepEqual(result.matchedSkills, ["C#"]);
  assert.match(result.outreachZh, /团队项目 · 使用 C# 编写单元测试。/);
  assert.match(result.outreachZh, /AI 辅助项目 · 设计 C# 服务接口。/);
  assert.doesNotMatch(result.outreachZh + result.outreachEn, /驱动程序|secret|Target Position|目标企业/);
});

test("demo or mixed resume material cannot supply names, links or experience for a real outreach note", () => {
  const demo = createDemoFactBase("2000-01-01T00:00:00.000Z");
  const example = projectResume(demo, createDefaultResumeView(demo));
  const job = { title: "Software engineer", company: "Example", description: "Develop C# applications with TypeScript." };
  const generic = assessBoutiqueOutreach(job, null)!;
  assert.equal(generic.recommendedResumeLocale, "en");
  for (const resume of [example, { ...zhResume, experiences: [...zhResume.experiences, ...example.experiences] }]) {
    const result = assessBoutiqueOutreach(job, resume)!;
    assert.equal(result.outreachZh, generic.outreachZh);
    assert.equal(result.outreachEn, generic.outreachEn);
    assert.deepEqual(result.highlightClaims, []);
    assert.equal(result.portfolioUrl, undefined);
  }
});
