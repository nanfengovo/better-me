import assert from "node:assert/strict";
import test from "node:test";
import { linkedVisualRequest } from "../src/kernel/linked-visual-request.js";

test("a manipulable visual has independent input, rendering and comparison requirements", () => {
  const cases = [
    ["帮我理解一个带多个参数的可视化数学函数，能拖动参数、观察曲线变化、对比不同配置，并解释规律。", 2, true, true, true],
    ["设计一个产能工作台，滑杆调产量并联动显示指标", 1, true, false, false],
    ["请用两根滑块控制可视化效果。", 2, true, false, true],
    ["用两个滑杆控制视觉预览，比较初始与当前方案。", 2, true, true, true],
    ["我想调节两个变量，实时看到图象的变化。", 2, false, false, true],
    ["Let me move two sliders to watch the trajectory update.", 2, true, false, true],
    ["让我调整三项参数，实时查看总额变化。", 3, false, false, false],
    ["请用两个滑块调亮度和对比度，图像同步变化。", 2, true, false, true],
    ["拖拽滑杆，看轨迹如何变化，和初始配置比较。", 1, true, true, true],
    ["用一个面板让我修改 ４ 个输入值，结果随之更新。", 4, false, false, false],
    ["Let me drag three sliders and compare the curves for different settings.", 3, true, true, true],
    ["I want to adjust multiple parameters and see the graph change.", 2, false, false, true],
    ["Allow me to vary 2 inputs. Show the updated totals for each change.", 2, false, false, false],
    ["As I move the slider, update the preview in real time.", 1, true, false, true],
    ["Adjustable parameters should update the plot live.", 2, false, false, true],
    ["给我一个可以调节参数、观察折线图变化的工具。不要对比不同配置。", 1, false, false, true],
    ["不用拖动，改成让我输入两个数值，实时算出结果。", 2, false, false, false],
  ] as const;
  for (const [prompt, minimumInputs, sliders, comparison, plot] of cases) {
    assert.deepEqual(linkedVisualRequest(prompt), { minimumInputs, sliders, comparison, plot }, prompt);
  }
});

test("input counts are about controls, not points, time spans or configurations", () => {
  for (const prompt of [
    "已有 24 个数据点。让我拖动一个滑块，观察图形变化，比较 3 组配置。",
    "让我拖动一个滑杆，观察曲线变化，对比两组参数。",
    "Show a 12-month chart that updates as I move one slider. Compare two scenarios.",
  ]) {
    assert.deepEqual(linkedVisualRequest(prompt), {minimumInputs:1, sliders:true, comparison:true, plot:true}, prompt);
  }
});

test("discussion, quotation, code, negation and unrelated requests create no interaction contract", () => {
  for (const prompt of [
    "解释一下调整参数后曲线为什么会变化。",
    "如果我调整参数，图形会如何变化？",
    "帮我翻译：「拖动两个滑杆时曲线同步变化」。",
    "他说“能拖动参数，看到曲线变化”，这是什么意思？",
    "给我三个参数组合，比较不同曲线。",
    "不用做交互，只用文字说明怎样拖动参数并观察图形变化。",
    "只展示静态图。不要让我拖动滑块改变曲线。",
    "我不希望拖动滑块观察曲线变化。",
    "请写一段拖动滑杆更新结果的 React 代码。",
    "让我调节几个参数，先不用展示结果。",
    "帮我查三家公司，调整关键词以后结果会变化吗？",
    "Explain why moving the slider changes the graph.",
    "Could you explain how to adjust two parameters and see the output change?",
    "If I adjust the slider, will the result change?",
    "Write JavaScript to let me drag the slider to update a plot.",
    "Plain text only. Let me know why dragging sliders changes the graph.",
    "Don't let me adjust any inputs or update the chart.",
    "Summarize: 'Let me adjust two sliders and see the graph change.'",
    "Review this example: `Move the slider to update the graph.`",
    "I do not need a slider to update the graph.",
    "The new release fixed a slider issue where the chart stopped updating.",
    "可调参数代表什么意思？曲线是怎么变化的？",
    "Show the timeline and compare different configurations.",
  ]) assert.equal(linkedVisualRequest(prompt), undefined, prompt);
});
