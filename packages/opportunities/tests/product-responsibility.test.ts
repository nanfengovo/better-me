import assert from "node:assert/strict";
import test from "node:test";
import { productResponsibilityEvidence, productResponsibilityWeight } from "../src/product-responsibility.js";

test("quote product lifecycle and technical changes verbatim, not a claim about allocated time", () => {
  for (const [lifecycle, engineering] of [
    ["主导平台从需求到上线的全流程，持续迭代支付模块。", "参与架构演进，提升代码质量。"],
    ["Own the end-to-end lifecycle of our billing product.", "Propose architecture improvements and address technical debt."],
    ["Design, develop, test and maintain systems for business users.", "Improve test coverage and observability."],
  ] as const) {
    const evidence = productResponsibilityEvidence(lifecycle + "\n" + engineering);
    assert.deepEqual(evidence, { lifecycle, engineering });
    assert.equal(productResponsibilityWeight(evidence), 3);
  }
});

test("ongoing code-quality practices are engineering evidence only, never product ownership", () => {
  for (const engineering of [
    "Maintain code quality through peer review and automated testing.",
    "We maintain high-quality code through peer reviews and automated tests.",
    "通过代码评审和自动化测试保障代码质量。",
  ]) assert.deepEqual(productResponsibilityEvidence(engineering), { engineering });
  for (const text of [
    "High-quality code, peer reviews and automated tests are desirable.",
    "We maintain high-quality code through regular reporting.",
    "Another team maintains code quality through reviews and automated tests.",
    "We do not maintain code quality through peer review or tests.",
    "通过定期回访保障客户服务质量。",
  ]) assert.deepEqual(productResponsibilityEvidence(text), {}, text);
});

test("service operation and regression suites are independent evidence in applied AI roles", () => {
  for (const [lifecycle, engineering] of [
    ["Handle deployment, monitoring and incident response for the services you own.", "Build evaluation sets and regression suites for model changes."],
    ["Maintain production monitoring for the API that you built.", "Develop automated regression tests for the agent runtime."],
    ["对自己开发的服务承担上线监控和故障响应。", "为模型升级建立自动化回归测试。"],
  ] as const) {
    assert.deepEqual(productResponsibilityEvidence(lifecycle), { lifecycle });
    assert.deepEqual(productResponsibilityEvidence(engineering), { engineering });
    assert.deepEqual(productResponsibilityEvidence(engineering + "\n" + lifecycle), { lifecycle, engineering });
  }
  for (const text of [
    "Track customer satisfaction for the services you own.",
    "Monitor user feedback for the services another team owns.",
    "You are not responsible for deployment or incident response for the services you build.",
    "Another team builds regression suites for the model gateway.",
    "Other teams create regression suites for this application.",
    "另一个团队负责建设自动化回归测试。",
    "Read the results of regression suites and collect customer feedback.",
    "Build evaluation sets for a marketing survey.",
    "无需建设自动化回归测试。", "为其他部门负责的服务提供上线监控。",
  ]) assert.deepEqual(productResponsibilityEvidence(text), {}, text);
});

test("generic ownership, unrelated or explicitly negated scope cannot promote a job", () => {
  for (const text of [
    "Great sense of ownership and a product mindset. Agile. Competitive salary.",
    "负责客户项目全流程的驻场实施交付。", "研发团队负责软件产品全生命周期，本岗位只做售后技术支持。",
    "Own the end-to-end customer onboarding process and improve sales performance.",
    "Own end-to-end testing for the software product and improve test coverage.",
    "Another team owns the full product lifecycle.", "You will not own software from design to launch.",
    "无需承担系统上线后维护，只需配合交付。", "其他团队负责产品全生命周期。",
    "负责软件产品的销售全流程。", "负责业务系统客户签约全流程。",
    "Lead the end-to-end sales process for our software platform.",
    "Another team handles incident response for services you own.",
    "The QA team will build regression suites for you.",
    "为系统负责销售全流程。", "测试团队维护自动化回归测试。",
  ]) assert.deepEqual(productResponsibilityEvidence(text), {}, text);
});

test("a change of subject separates duties that belong to the candidate and other teams", () => {
  const lifecycle = "You handle incident response for the services you own";
  for (const line of [
    lifecycle + " while another team maintains automated regression tests.",
    "The QA team will build regression suites while " + lifecycle + ".",
    "You maintain a relationship with product, but " + lifecycle + " and the QA team builds regression suites.",
  ]) {
    const evidence = productResponsibilityEvidence(line);
    assert.ok(evidence.lifecycle?.includes(lifecycle), line);
    assert.equal(evidence.engineering, undefined);
  }
  const engineering = "负责自动化回归测试";
  assert.equal(productResponsibilityEvidence("由其他团队负责服务运营，我负责建设自动化回归测试。").engineering, "我负责建设自动化回归测试。");
  assert.ok(productResponsibilityEvidence("负责销售系统全流程开发与持续迭代。").lifecycle);
  assert.equal(productResponsibilityEvidence("对自己开发的服务承担上线监控，测试团队" + engineering).engineering, undefined);
});

test("bound long evidence and prefer explicit scope over a generic mention", () => {
  const text = "Develop and maintain software.\n" + "Details ".repeat(170) + "Own the full product lifecycle and drive architecture changes. " + "etc ".repeat(550);
  const { lifecycle, engineering } = productResponsibilityEvidence(text);
  assert.ok(lifecycle && lifecycle.length < 240 && lifecycle.includes("Own the full product"));
  assert.ok(engineering && engineering.length < 240 && engineering.includes("architecture"));
});
