import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VisualArtifactCard } from "@better-me/agent-contracts";
import { RecoveryMessageSchema } from "../src/lib/advisor-recovery";
import { isResumeSkillRadarRequest } from "../src/lib/resume-skill-radar";

test("only a request to create a personal skills chart is held for resume authorization", () => {
  assert.equal(isResumeSkillRadarRequest("你能根据我简历的情况帮我生成一个高级的3D 技能雷达图吗"), true);
  assert.equal(isResumeSkillRadarRequest("Please create a 3D skills radar chart from my CV."), true);
  assert.equal(isResumeSkillRadarRequest("你会画图吗，给我画一个个人技能图"), true);
  assert.equal(isResumeSkillRadarRequest("Draw a personal skills chart for me."), true);
  assert.equal(isResumeSkillRadarRequest("你会画图吗？"), false);
  assert.equal(isResumeSkillRadarRequest("怎么用软件画我的个人技能图？"), false);
  assert.equal(isResumeSkillRadarRequest("技能雷达图的原理是什么？我想自己写一个"), false);
  assert.equal(isResumeSkillRadarRequest("先不要根据简历生成技能雷达图"), false);
  assert.equal(isResumeSkillRadarRequest("给团队的模拟数据生成技能雷达图"), false);
});

test("saved visualization replies retain model-authored groupings and authoritative evidence", () => {
  const assistantMessage = {
    id: "model-chart-1",
    role: "assistant",
    content: "已按经历分组",
    actions: [{
      type: "resume_share_request",
      title: "授权并继续",
      reason: "读取证据",
      fieldsSummary: "当前简历字段",
      continuePrompt: "请继续本次任务",
    }, {
      type: "visual_artifact",
      title: "近两年工程能力",
      chart: { kind: "bar", metric: "resume_evidence_count", axes: [{ label: "系统设计", evidenceIds: ["r1"] }] },
      evidence: [{ id: "r1", label: "合成项目", text: "整理接口文档与设计方案" }],
    }],
  };
  assert.deepEqual(RecoveryMessageSchema.parse(JSON.parse(JSON.stringify(assistantMessage))), assistantMessage);
});

test("the snapshot renders the chosen presentation and keeps evidence labels as text", async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
    },
  });
  const { AgentVisualArtifact } = await import("../src/components/agent-workspace/AgentVisualArtifact").finally(() => hooks.deregister());
  const axes = [
    { label: "系统设计", evidenceIds: ["r1"] },
    { label: "数据工程", evidenceIds: ["r2"] },
    { label: "质量保障", evidenceIds: ["r3"] },
  ];
  const render = (kind: VisualArtifactCard["chart"]["kind"]) => renderToStaticMarkup(createElement(AgentVisualArtifact, {
    activity: {
      type: "ACTIVITY_SNAPSHOT",
      messageId: "reply-1:visual:0",
      activityType: "visual_artifact",
      content: {
        type: "visual_artifact",
        title: "近两年工程能力",
        chart: { kind, metric: "resume_evidence_count", axes: kind === "bar" ? axes.slice(0, 1) : axes },
        evidence: [{ id: "r1", label: "合成项目", text: "<特殊符号>也按证据原文显示" }],
      },
    },
  }));
  const radar = render("radar");
  const bar = render("bar");
  assert.match(radar, /<svg/);
  assert.match(radar, /数据工程/);
  assert.match(radar, /data-activity-id="reply-1:visual:0"/);
  assert.match(bar, /agent-visual-artifact-bar-track/);
  assert.doesNotMatch(bar, /<svg|数据工程/);
  assert.match(bar, /&lt;特殊符号&gt;也按证据原文显示/);
});
