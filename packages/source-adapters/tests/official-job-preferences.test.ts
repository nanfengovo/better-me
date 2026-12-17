import assert from "node:assert/strict";
import test from "node:test";
import { describeJobPreferences } from "../src/official-job-preferences.js";

const review = (text: string) => describeJobPreferences(text, "Example");
const duties = "Design and maintain reliable systems, work with colleagues in different time zones, automate regression tests, and monitor the quality of production data and services.";

test("business terminology, applications and latency units are not education requirements", () => {
  for (const text of [
    "Experience with security master data is highly desirable.",
    "Scrum Master required. Master the code review process.",
    "A Scrum Master is not required for this team.",
    "We need someone who masters our application frameworks.",
    "MS Office, MS SQL Server and MS Teams preferred.",
    "Keep service latency under 20 ms in production.",
    "英语听说能力优先，熟悉跨团队协作。",
  ]) {
    const result = review(text + "\n" + duties);
    assert.equal(result.educationGate, "not-mentioned", text);
    assert.equal(result.educationEvidence, undefined, text);
  }
  assert.equal(review("Optimize master data.").educationGate, undefined);
  const evidence = review("Maintain master data. MS Office preferred. Master’s degree required.");
  assert.equal(evidence.educationGate, "strict");
  assert.equal(evidence.educationEvidence, "Master’s degree required.");
});

test("a substitute for a certificate or a technical skill does not waive a degree", () => {
  for (const text of [
    "Cloud certification or equivalent work experience.",
    "Three years in a related domain or equivalent experience.",
    "具备开发经验或同等项目经验。",
  ]) {
    assert.equal(review(text + "\n" + duties).educationGate, "not-mentioned", text);
    assert.equal(review("Bachelor's degree required. " + text).educationGate, "strict", text);
  }
  assert.equal(review("A bachelor's degree is required, plus certification or equivalent experience.").educationGate, "strict");
  assert.equal(review("本科及以上学历，具有相关认证或同等工作经验。").educationGate, "strict");
});

test("actual degrees, preferences, waivers and academic alternatives retain their source evidence", () => {
  for (const [text, gate] of [
    ["Master's degree required.", "strict"],
    ["Master of Science in Engineering.", "strict"],
    ["BS/MS in Computer Science.", "strict"],
    ["MS in Engineering.", "strict"],
    ["M.S. required.", "strict"],
    ["Masters degree in engineering.", "strict"],
    ["本科学历，理工科专业。", "strict"],
    ["Master’s degree is a plus.", "flexible"],
    ["硕士优先。", "flexible"],
    ["Bachelor’s degree in engineering, or equivalent professional experience.", "friendly"],
    ["BS or equivalent practical experience.", "friendly"],
    ["University degree or equivalent work experience.", "friendly"],
    ["Degree in engineering or equivalent practical experience.", "friendly"],
    ["No degree required.", "friendly"],
    ["No bachelor’s degree required.", "friendly"],
    ["不要求本科学历。", "friendly"],
    ["本科或具备同等工作经验。", "friendly"],
    ["大专及以上学历。", "friendly"],
    ["学历不限。", "friendly"],
  ] as const) {
    const result = review(text);
    assert.equal(result.educationGate, gate, text);
    assert.equal(result.educationEvidence, text, text);
  }
});

test("accept an explicit combination of education and experience, without waiving the experience requirement", () => {
  for (const text of [
    "Requires a BS degree in engineering and 2-4 years of development, or an equivalent combination of education and relevant experience.",
    "Bachelor's degree or equivalent education and professional experience.",
  ]) {
    const result = review(text);
    assert.equal(result.educationGate, "friendly", text);
    assert.ok(result.educationEvidence?.includes("education and"));
  }
  assert.equal(review("A BS degree is mandatory. Certification or an equivalent combination of education and experience.").educationGate, "strict");
});

test("an explicit alternative applies to the degree, even after 'required', and not to a separate condition", () => {
  for (const text of [
    "Bachelor’s degree required, or equivalent practical experience.",
    "Bachelor's degree in computer science, engineering, or equivalent practical experience.",
    "BS degree in engineering, and 2 years in development, or an equivalent combination of education and relevant experience.",
    "A BS degree is mandatory or an equivalent combination of education and relevant experience.",
    "本科及以上学历，或具备同等工作经验。",
  ]) {
    const result = review(text);
    assert.equal(result.educationGate, "friendly", text);
    assert.equal(result.educationEvidence, text);
  }
  for (const text of [
    "Bachelor’s degree required, plus three years of development or equivalent experience.",
    "Bachelor’s degree required, knowledge of C# or equivalent experience.",
    "Bachelor’s degree and two years in support or equivalent practical experience.",
    "Bachelor’s degree required, or equivalent experience will not be accepted.",
    "本科及以上学历，要求三年开发经验或同等项目经验。",
    "本科为硬性要求，不接受同等工作经验。",
  ]) assert.equal(review(text).educationGate, "strict", text);
});

test("a higher degree waiver cannot erase an independent minimum requirement", () => {
  for (const [required, optional] of [
    ["Bachelor’s degree required.", "A master’s degree is not required."],
    ["Bachelor’s degree required.", "Master's degree or equivalent work experience preferred."],
    ["本科及以上学历。", "不要求硕士学历。"],
  ]) {
    for (const text of [required + " " + optional, optional + " " + required]) {
      const result = review(text);
      assert.equal(result.educationGate, "strict", text);
      assert.equal(result.educationEvidence, required);
    }
  }
  assert.equal(review("Bachelor’s degree required, but a master’s degree is not required.").educationGate, "strict");
  assert.equal(review("Bachelor’s degree required and a master’s degree is not required.").educationGate, "strict");
  assert.equal(review("不要求硕士学历，但必须具有本科学历。").educationGate, "strict");
  assert.equal(review("A master’s degree is not required.").educationGate, "flexible");
  assert.equal(review("An MS degree is not required.").educationGate, "flexible");
  assert.equal(review("A bachelor’s degree is not required.").educationGate, "friendly");
});

test("foreign customers, service relationships and denials are not employer disclosures", () => {
  for (const text of [
    "我司服务于美国公司，提供外包驻场开发。",
    "我们是一家服务于德国企业的技术公司。",
    "我司为美国公司提供技术支持。",
    "Example 是一家美国公司的供应商。",
    "我们是美国公司的长期技术供应商。",
    "客户：Example 是一家美国公司。",
    "我们并非一家外资企业。",
    "Example 不是一家美国公司。",
    "We are working with an American company.",
    "We are a supplier to a German company.",
    "We are an American company's local partner.",
    "Example partners with a German company.",
    "Our supplier Example is an American company.",
    "Our client, Example, is an American company.",
    "We are not part of a German multinational.",
    "Example is not a German company.",
  ]) {
    const result = review(text);
    assert.equal(result.employerNature, "unknown", text);
    assert.equal(result.employerNatureEvidence, undefined, text);
  }
});

test("a direct disclosure by the hiring company retains its source", () => {
  for (const text of [
    "我司是一家外商独资企业。",
    "本公司为一家美国公司，服务本地客户。",
    "Example 是一家德国企业。",
    "We are an American company.",
    "We are part of a German multinational.",
    "Example, a French multinational, serves local customers.",
    "Example is a German hidden champion with a small engineering team.",
  ]) {
    const result = review("Our client is an American company. " + text);
    assert.equal(result.employerNature, "foreign-disclosed", text);
    assert.equal(result.employerNatureEvidence, text);
  }
});
