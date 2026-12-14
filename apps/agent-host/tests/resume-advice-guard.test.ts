import assert from "node:assert/strict";
import test from "node:test";
import { groundedAdvice } from "../src/kernel/resume-advice-guard.js";

const source = "协助核对缓存，仅在预发布环境压测达到 12,000 QPS。生产部署由平台组负责。";

test("résumé advice distinguishes personal work from shared or hypothetical production scope", () => {
  for (const advice of [
    "你主导了生产环境部署，建议补充缓存设计。",
    "将协助改为“负责”，突出影响力。",
    "建议修改为：'负责工单检索原型开发，实现多种查询。' 追问你用过哪些技术？",
    "建议增加系统吞吐提升了 X% 的说明。",
    "将“未确认的信息需要团队补证”改为更主动的表达，例如“我主动跟进并推动了团队补证”。",
    "可以写成独立负责系统上线。",
    "你在生产环境实现了 12,000 QPS。",
    "You led the production rollout. Mention your API design.",
    "You owned the cache migration.",
    "You led the production rollout without incidents.",
    "你主导了上线且没有事故。",
    "You deployed the feature in production.",
    "You independently designed this module.",
    "不要强调协助，而是突出你主导了项目。",
    "Did you test this? You led the release.",
    "你主\u200b导了项目，应该补充时间范围。",
  ]) assert.equal(groundedAdvice(source, advice, "team-slice"), false, advice);
  assert.equal(groundedAdvice("完成了设计方案，尚未部署。", "你已完成部署并交付系统。"), false);
  assert.equal(groundedAdvice("制定原型验证方案。", "You implemented the entire platform.", "ai-assisted-spec"), false);
  assert.equal(groundedAdvice("协助校验结果。", "显著提升了系统吞吐量。"), false);
  assert.equal(groundedAdvice("Staging sustained 900 QPS. Production was deployed by the platform team.",
    "You deployed the production service."), false);
  assert.equal(groundedAdvice("测试环境达到 900 QPS。维护生产环境监控。", "生产环境达到 900 QPS。"), false);
  assert.equal(groundedAdvice("生产环境峰值为 900 QPS。", "建议补充生产环境峰值 900 QPS 的统计时段。"), true);
});

test("questions, cautions and directly supported statements remain useful", () => {
  for (const advice of [
    "建议写清自己参与的部分，并说明压测采用的环境与时间范围。",
    "核实是否曾主导上线？若无证据，请勿改为主导。",
    "不要将预发布压测写成生产环境峰值。",
    "Did you lead the production rollout? If not, keep the test scope.",
    "Avoid saying that you owned the deployment.",
    "Lead with the test conditions and explain your role.",
    "补充压测环境和 12,000 QPS 的测量方法。",
  ]) assert.equal(groundedAdvice(source, advice, "team-slice", true), true, advice);
  assert.equal(groundedAdvice("主导了系统上线。", "说明主导上线过程中遇到的困难。"), true);
  assert.equal(groundedAdvice("I led a production rollout.", "Explain how you led the production rollout."), true);
  assert.equal(groundedAdvice(source, source), false);
});

test("numeric preservation applies across questions, negation, measurements and unconfirmed results", () => {
  assert.equal(groundedAdvice(source, "改写成了 20,000 QPS。"), false);
  assert.equal(groundedAdvice(source, "确认吞吐量是否增长了 80%？"), false);
  assert.equal(groundedAdvice(source, "不要写成 50% 的提升。"), false);
  assert.equal(groundedAdvice(source, "压测达到 12,000 QPS。", undefined, false), false);
  assert.equal(groundedAdvice(source, "请确认压测是否达到 12,000 QPS？", undefined, false), true);
  assert.equal(groundedAdvice("P95 was 20 ms. P99 was 30 ms.", "P95 was 30 ms."), false);
});
