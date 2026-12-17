import assert from "node:assert/strict";
import test from "node:test";
import type { SourceAdapterContext, SourceTransport } from "../src/contracts.js";
import { assessJobWatchMatch } from "../src/job-watch-match.js";
import { matchedOfficialSkills, matchesOfficialSkillScope, relatedOfficialSkills } from "../src/official-discovery-coverage.js";
import type { DiscoverOfficialJobsInput, OfficialJobDiscoveryCandidate } from "../src/official-job-discovery-contracts.js";

test("react as a verb cannot create a framework match or alert, and a separate skill still counts", () => {
  const criteria = { role: "", skills: ["React"] };
  const line = "Requirements\nYou must react quickly to changes and react to feedback.";
  const nonTechnical = posting("Business Development Manager", line, criteria);
  assert.deepEqual(nonTechnical.matchedSkills, []);
  assert.equal(assessJobWatchMatch(nonTechnical, criteria), undefined);
  for (const framework of ["React", "React.js", "React Native", "React to build business applications"]) {
    const technical = posting("Software Engineer", line + "\nExperience with " + framework + ".", criteria);
    assert.deepEqual(technical.matchedSkills, ["React"]);
    assert.equal(assessJobWatchMatch(technical, criteria)?.skillEvidence[0]?.skill, "React");
  }
});

const input: DiscoverOfficialJobsInput = {
  role: "Software Engineer", region: "上海", skills: ["C#", ".NET"],
  secondarySkills: ["TypeScript", "Python", "SQL", "Office", "LangChain", "PostgreSQL"],
};
function posting(title = "Software Engineer", description = "Develop TypeScript dashboards and Python services.", criteria = input): OfficialJobDiscoveryCandidate {
  return {
    title, description, company: "Example", location: "Shanghai, CN", url: "https://example.org/jobs/100",
    availability: "open", verification: "official-detail", travel: "unknown",
    matchedSkills: matchedOfficialSkills(title + "\n" + description, criteria),
  };
}

test("transferable development evidence remains secondary in search and watches", () => {
  for (const candidate of [
    posting(), posting("全栈开发工程师", "使用 TypeScript 实现数据看板，使用 PostgreSQL 管理数据。"),
    posting("AI Agent Engineer", "Build agent workflows using LangChain and Python."),
    posting("Back-end Developer", "Requirements\nPython\nSQL"),
  ]) {
    assert.ok(matchesOfficialSkillScope(candidate, input), candidate.title);
    assert.ok(matchesOfficialSkillScope(candidate, { ...input, role: "" }));
    assert.ok(!candidate.matchedSkills.some(s => input.skills.includes(s)));
    const match = assessJobWatchMatch(candidate, input);
    assert.equal(match?.tier, "related");
    assert.deepEqual(match.skillEvidence, []);
    assert.deepEqual(match.secondaryMatches, candidate.matchedSkills);
  }
  const direct = posting("Software Engineer", "Requirements\nPython, SQL and C#.");
  assert.ok(matchesOfficialSkillScope(direct, input));
  assert.equal(assessJobWatchMatch(direct, input)?.tier, "priority");
});

test("supplementary recall requires a compatible role, location and distinct implementation evidence", () => {
  for (const candidate of [
    ...["Software Engineer in Test", "Embedded Software Engineer", "Hardware Engineer", "QA Engineer",
      "Technical Support Engineer", "软件测试工程师", "项目经理", "Business Analyst"].map(title => posting(title)),
    posting("Software Engineer", "Build reports with SQL and Office."),
    posting("Software Engineer", "Requirements\nPython. TypeScript is not required."),
    posting("TypeScript Software Engineer", "Build services with Python."),
    { ...posting(), location: "Suzhou, CN" },
    { ...posting(), location: "" },
    { ...posting(), locations: [{ raw: "Shanghai, US", countryCode: "US", city: "Shanghai" }] },
  ]) {
    assert.equal(matchesOfficialSkillScope(candidate, input), false, candidate.title);
    assert.equal(assessJobWatchMatch(candidate, input), undefined, candidate.title);
  }
  assert.equal(matchesOfficialSkillScope(posting("Front-End Engineer"), { ...input, role: "后端工程师" }), false);
  assert.equal(matchesOfficialSkillScope(posting("后端工程师"), { ...input, role: "Frontend Developer" }), false);
  const framework = { ...input, secondarySkills: ["Node.js", "SQL"] };
  assert.ok(matchesOfficialSkillScope(posting(undefined, "Develop Node.js tools with SQL.", framework), framework));
  const aliases = { ...input, secondarySkills: ["TypeScript", "TS"] };
  assert.equal(matchesOfficialSkillScope(posting(undefined, "Develop in TypeScript.", aliases), aliases), false);
  assert.equal(matchesOfficialSkillScope(posting(), { ...input, skills: [] }), false);
  assert.equal(matchesOfficialSkillScope(posting(), { ...input, role: "Marketing Specialist" }), false);
  assert.equal(matchesOfficialSkillScope(posting(), { ...input, role: "", skills: ["Office"] }), false);
});

test("a negated primary skill is not a requirement even under a requirements heading", () => {
  for (const line of ["C# is not required.", "No C# experience is necessary.", "不要求具备 C# 经验。"]) {
    const job = posting("C# Software Engineer", "Requirements\n" + line);
    const match = assessJobWatchMatch(job, input);
    assert.equal(match?.tier, "related", line);
    assert.deepEqual(match.skillEvidence, []);
  }
});

test("product responsibility can soften the employer-size preference only up to review", () => {
  const enterprise = { ...posting("Developer", "Requirements\nC# experience."), companyScale: "enterprise" as const };
  const boutique = { ...input, preferBoutiqueEmployer: true };
  const both = { ...boutique, preferProductOwnership: true };
  assert.equal(assessJobWatchMatch(enterprise, boutique)?.tier, "related");
  assert.equal(assessJobWatchMatch(enterprise, both)?.tier, "confirm");
  assert.equal(assessJobWatchMatch({ ...enterprise, educationGate: "strict" }, { ...both, avoidStrictDegree: true })?.tier, "related");
  assert.equal(assessJobWatchMatch({ ...enterprise, travel: "required" }, { ...both, preferLowTravel: true })?.tier, "related");
  assert.equal(assessJobWatchMatch({ ...posting(), companyScale: "enterprise" }, both)?.tier, "related");
});

test("Workday reads secondary-only development matches from the current detail with location checks intact", async () => {
  const { inspectDiscoveredWorkdayJob, workdayBoard } = await import("../src/workday-job-search.js");
  const board = workdayBoard("https://example.wd3.myworkdayjobs.com/External")!;
  const path = "/job/Shanghai/Software-Engineer_123", externalUrl = board.home + path;
  const context: SourceAdapterContext = {
    requestId: "example", actorScope: "local", observedAt: "2026-12-01T03:00:00Z",
    signal: new AbortController().signal, budget: { requests: 10, bytes: 2_000_000, timeoutMs: 20_000 },
    throwIfCancelled() {}, consumeRequests() {}, consumeBytes() {},
  };
  const details = {
    jobReqId: "123", jobPostingSiteId: board.site, externalUrl, title: "Software Engineer",
    jobDescription: "<p>Build software using TypeScript and Python.</p>", location: "Shanghai",
    country: { descriptor: "China" }, canApply: true, posted: true,
  };
  const transport: SourceTransport = { async request({ url }) {
    assert.equal(url, board.cxs + path);
    const text = JSON.stringify({ jobPostingInfo: details, hiringOrganization: { name: "Example" } });
    return { url, status: 200, text, headers: { "content-type": "application/json" } };
  } };
  const read = async () => (await inspectDiscoveredWorkdayJob(externalUrl, input, { context, transport }, false))?.candidate;
  const candidate = await read();
  assert.deepEqual(candidate?.matchedSkills, ["TypeScript", "Python"]);
  assert.equal(assessJobWatchMatch(candidate!, input)?.tier, "related");
  details.title = "Software QA Engineer";
  assert.equal(await read(), undefined);
  details.title = "Software Engineer";
  details.location = "Suzhou";
  assert.equal(await read(), undefined);
});

test("mixed-language AI and agent development titles qualify but customer-service roles do not", () => {
  for (const [role, title] of [
    ["AI Agent", "AI Agent Engineer"], ["全栈开发工程师", "AI Agent 开发工程师"],
    ["Agent 开发工程师", "Agent Developer"], ["智能体开发", "智能体开发工程师"],
  ] as const) {
    const job = posting(title);
    assert.ok(matchesOfficialSkillScope(job, { ...input, role }), title);
    assert.equal(assessJobWatchMatch(job, { ...input, role })?.tier, "related", title);
  }
  for (const title of ["Customer Service Agent", "Customer Service Agent Engineer", "客服 Agent", "AI 客服智能体开发"]) {
    assert.equal(matchesOfficialSkillScope(posting(title), { ...input, role: "AI Agent" }), false, title);
  }
});

test("AI development searches separate building features from merely using AI tools at work", () => {
  const ai = { role: "AI Engineer", region: "上海", skills: ["Agent", "TypeScript"], secondarySkills: ["C#", "Python"] };
  for (const [title, description] of [
    ["Data Analyst", "Experience in Python. Use agent-based workflows to prepare market research."],
    ["Travel Agent", "Experience using TypeScript reports and an AI assistant."],
    ["Software Engineer", "Build TypeScript dashboards. Use an AI assistant to write code."],
    ["Software Engineer", "Build TypeScript dashboards using AI agents to write the code."],
    ["Software Engineer", "Develop web tools with the help of an AI assistant. TypeScript."],
    ["Software Engineer", "Develop forms with an AI assistant. TypeScript required."],
    ["Software Engineer", "Another team will build AI agents while you maintain reporting dashboards. TypeScript required."],
    ["Software Engineer", "Develop applications while the research team builds AI agents. TypeScript required."],
    ["软件工程师", "使用 AI 智能体开发销售报表，熟练掌握 TypeScript。"],
    ["软件工程师", "由其他团队开发大模型应用，你负责用 TypeScript 编写表单。"],
    ["软件工程师", "负责开发财务软件，借助 AI 助手写 TypeScript。"],
    ["Software Engineer", "TypeScript required. No need to develop AI agents."],
    ["数据分析师", "要求熟悉 Python，使用 Agent 搜集资料。"],
    ["业务全栈工程师", "使用 AI 编程助手开发 TypeScript 表单。"],
  ] as const) {
    const candidate = posting(title, description, ai);
    assert.equal(matchesOfficialSkillScope(candidate, ai), false, title);
    assert.equal(assessJobWatchMatch(candidate, ai), undefined, title);
  }
  for (const [title, description] of [
    ["AI Engineer", "Experience with TypeScript required."],
    ["Software Engineer II", "Build and operate AI agents for order processing. TypeScript required."],
    ["Software Engineer II", "Build AI agents using AI models. TypeScript required."],
    ["Software Engineer II", "Use Copilot to develop AI agents. TypeScript required."],
    ["Software Engineer II", "Another team owns data ingestion while you build AI agents. TypeScript required."],
    ["软件工程师", "由平台团队提供基础设施，你负责开发智能体产品，掌握 TypeScript。"],
    ["软件工程师", "负责开发智能体，使用 AI 编程助手撰写 TypeScript 代码。"],
    ["Full Stack Developer", "Design LLM-powered experiences in TypeScript for customers."],
    ["软件开发工程师", "负责基于大模型的智能体开发，熟练掌握 TypeScript。"],
    ["AI Agent 产品工程师", "熟练掌握 TypeScript。"],
  ] as const) {
    const candidate = posting(title, description, ai);
    assert.ok(matchesOfficialSkillScope(candidate, ai), title);
    if (title === "Software Engineer II") assert.equal(assessJobWatchMatch(candidate, ai)?.tier, "related");
  }
  const analyst = { ...ai, role: "Data Analyst" };
  assert.ok(matchesOfficialSkillScope(posting("Data Analyst", "Experience with Agent workflows.", analyst), analyst));
});

test("AI agent plurals and related terminology preserve evidence without matching ordinary agents", () => {
  const ai = { role: "AI Engineer", skills: ["Agent"] };
  const description = "Implement stateful AI agents.";
  assert.deepEqual(matchedOfficialSkills(description, ai), ["Agent"]);
  assert.deepEqual(matchedOfficialSkills(description, { ...ai, skills: ["AI Agent"] }), ["AI Agent"]);
  assert.deepEqual(matchedOfficialSkills("Work with insurance agents.", ai), []);
  for (const [text, related] of [["Build agentic applications.", "agentic"], ["负责智能体开发。", "智能体"]] as const) {
    const job = posting("Software Engineer", text, ai);
    assert.deepEqual(job.matchedSkills, []);
    const relatedSkills = relatedOfficialSkills(text, ai);
    assert.deepEqual(relatedSkills, [related]);
    assert.ok(matchesOfficialSkillScope({ ...job, relatedSkills }, ai));
    assert.equal(assessJobWatchMatch({ ...job, relatedSkills }, ai), undefined);
    assert.deepEqual(relatedOfficialSkills(text, { role: "", skills: ["SQL"] }), []);
  }
});

test("a separate travel, education or skill exemption does not remove affirmative technical evidence", () => {
  for (const line of [
    "岗位要求：熟练掌握 C#，无需出差。",
    "Requirements\nC# required, no travel required.",
    "3 years of C# experience, no degree required.",
    "Requirements\nC# required, Python is not needed.",
    "Requirements\nPython is not needed, C# required.",
    "岗位要求：熟练掌握 C#，不要求 Python。",
  ]) {
    const match = assessJobWatchMatch(posting("Software Engineer", line), input);
    assert.equal(match?.tier, "priority", line);
    assert.deepEqual(match.skillEvidence.map(item => item.skill), ["C#"]);
  }
  const secondaryOnly = posting("Software Engineer", "3 years of Python and TypeScript experience, no degree required.");
  assert.ok(matchesOfficialSkillScope(secondaryOnly, input));
  assert.equal(assessJobWatchMatch(secondaryOnly, input)?.tier, "related");
  assert.equal(assessJobWatchMatch(posting("Software Engineer", "Requirements\nC#, Python and SQL are not required."), input)?.tier, "related");
});

test("the public directory can reveal a secondary fit for a skills-only search without querying private extra terms", async () => {
  const { discoverSmartRecruitersJobs } = await import("../src/smartrecruiters-job-search.js");
  const context: SourceAdapterContext = {
    requestId: "example", actorScope: "local", observedAt: "2026-12-01T03:00:00Z",
    signal: new AbortController().signal, budget: { requests: 10, bytes: 2_000_000, timeoutMs: 20_000 },
    throwIfCancelled() {}, consumeRequests() {}, consumeBytes() {},
  };
  const company = { identifier: "Example", name: "Example" };
  const entries = ["Software Engineer", "QA Engineer", "Software Engineer"].map((name, i) => ({
    id: String(100 + i), name, location: { city: i === 2 ? "Suzhou" : "Shanghai", country: "cn" }, company,
  }));
  const reads: string[] = [];
  const transport: SourceTransport = { async request({ url }) {
    const location = new URL(url);
    reads.push(decodeURIComponent(url));
    const body = location.pathname === "/sr-jobs/search" ? { content: entries }
      : location.pathname.endsWith("/postings") ? { content: [] }
        : {
          ...entries[0], active: true, visibility: "PUBLIC", postingUrl: "https://jobs.smartrecruiters.com/Example/100-engineer",
          jobAd: { sections: { jobDescription: { text: "Develop web applications using TypeScript and Python." } } },
        };
    return { url, status: 200, text: JSON.stringify(body), headers: { "content-type": "application/json" } };
  } };
  const result = await discoverSmartRecruitersJobs({ ...input, role: "" }, { context, transport });
  assert.deepEqual(result.candidates.map(candidate => candidate.matchedSkills), [["TypeScript", "Python"]]);
  assert.equal(reads.filter(url => /\/postings\/\d+$/.test(url)).length, 1);
  assert.ok(reads.every(url => !/typescript|python/i.test(url)));
});
