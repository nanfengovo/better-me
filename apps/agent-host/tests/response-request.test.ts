import assert from "node:assert/strict";
import test from "node:test";
import {requestedChoiceCount, requestedResponseControl, requiresChoiceDelivery, satisfiesChoiceCount} from "../src/kernel/response-request.js";

test("a question count belongs to the requested exercise, even across topic and interaction modifiers", () => {
  for (const [request, expected] of [
    ["出两道可以直接作答的小题，答完再解释原文依据。", 2],
    ["请给我 ３ 道食品安全单选题，让我先作答再看反馈。", 3],
    ["来四个能在线答题的例子。", 4],
    ["出五道针对文中观点的英文理解题，供我直接作答。", 5],
    ["请设计六个互动式选择题，每题有 3 个选项。", 6],
    ["请生成七道可点选答案的阅读题。", 7],
    ["制作十二道可在线作答的题。", 12],
    ["Make an interactive quiz with FOUR short comprehension questions.", 4],
    ["Show me an interactive quiz with two questions.", 2],
    ["Create a 3-question interactive quiz on budget planning.", 3],
    ["Give me five interactive multiple-choice questions about birds.", 5],
    ["Ask me 14 multiple choice questions with explanations after submission.", 14],
    ["Create an interactive quiz with twenty-one questions.", 21],
  ] as const) {
    assert.equal(requestedResponseControl(request), "choice", request);
    assert.equal(requestedChoiceCount(request), expected, request);
  }
});

test("quoted, historical, ordinal, source and option counts do not change how many questions were requested", () => {
  for (const [request, expected] of [
    ["他说“出五道题”。请按资料出三道可答的小题。", 3],
    ["基于 2 个例子，请出四道单选题。", 4],
    ["第2题是示例。给我三道可以作答的题。", 3],
    ["请出三道单选题，每题四个选项。", 3],
    ["原文有五道题，现在给我两道互动题。", 2],
    ["The report listed six questions. Make an interactive quiz with two questions.", 2],
    ["Create a quiz from `ask four questions` with two multiple choice questions.", 2],
    ["Make an interactive quiz from 4 examples with 3 options per question.", undefined],
    ["读下面两段材料，给我一些可以直接作答的题。", undefined],
    ["给我一个完整的交互式测验，题目由你定。", undefined],
  ] as const) assert.equal(requestedChoiceCount(request), expected, request);
});

test("quantity and quiz vocabulary alone never imply interactive delivery", () => {
  for (const request of [
    "帮我讲解这三道选择题的答案。", "不要出两道单选题，直接解释即可。",
    "请说明如何实现一个交互式选择题。", "用纯文字列出三道可以作答的问题。",
    "请把‘出两道可作答的题’翻译成日语。", "给我两道多选题。",
    "Write code to implement a four-question interactive quiz.",
    "Do not create an interactive quiz. List three examples instead.",
    "Explain the difference between a survey and an interactive quiz.",
    "The teacher gave us an interactive quiz with five questions yesterday.",
    "What is the answer to these two multiple-choice questions?",
  ]) assert.equal(requestedResponseControl(request), undefined, request);
});

test("both data-driven and catalog quizzes need to satisfy the same exact or bounded quantity", () => {
  for (const [request, accepted] of [
    ["出三道单选题。", [3]],
    ["给我至少 3 道可以作答的小题。", [3, 4, 5, 6]],
    ["出2到4道交互题。", [2, 3, 4]],
    ["Give me at least five questions.", [5, 6]],
    ["Make a quiz with two to four questions.", [2, 3, 4]],
    ["Make a quiz with no more than two questions.", [1, 2]],
    ["请出十道交互题。", []],
    ["Make a quiz with twenty-one questions.", []],
    ["请出三道单选题，再出两道单选题。", [5]],
    ["请出三道单选题，总共两题。", []],
    ["Give me two safety questions plus three vocabulary questions.", [5]],
    ["Make a quiz with between two and four questions.", [2, 3, 4]],
    ["Create an interactive quiz from 3 to 5 questions.", [3, 4, 5]],
    ["Let me choose an answer.", [1, 2, 3, 4, 5, 6]],
  ] as const) {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].filter(n => satisfiesChoiceCount(request, n)), accepted, request);
  }
});

test("modifiers describing supporting material or distractors never replace the question quantity", () => {
  for (const [request, expected] of [
    ["请出一套包含四道单选题的练习。", 4],
    ["请出三道包含两个选项的单选题。", 3],
    ["用两篇通知编四道关于材料的可点选小题。", 4],
    ["来一份六题的交互式小测验。", 6],
    ["上次我做了两道单选题。再给我三道单选题。", 3],
    ["给我四个能够直接作答的例子。", 4],
    ["Create an interactive quiz. Include four questions.", 4],
    ["Make an interactive quiz with two examples and three questions.", 3],
    ["Use 2 sample questions as references for my 4-question interactive quiz.", 4],
    ["Could you write two interactive questions?", 2],
    ["Build me a four-question quiz.", 4],
    ["Please give me three questions I can answer directly.", 3],
  ] as const) {
    assert.equal(requestedResponseControl(request), "choice", request);
    assert.equal(requestedChoiceCount(request), expected, request);
    assert.equal(satisfiesChoiceCount(request, expected-1), false, request);
  }
});

test("subject matter can describe controls without requesting those controls", () => {
  for (const request of [
    "材料里提到了滑杆。再给我两道可作答的小题，提交后解释原文依据。",
    "说明书包含折线图。请出两道可作答的小题。",
    "The passage describes a slider. Give me two multiple-choice questions.",
    "Create an interactive quiz with two questions about charts.",
  ]) {
    assert.equal(requestedResponseControl(request), "choice", request);
    assert.equal(requiresChoiceDelivery(request), true, request);
    assert.equal(satisfiesChoiceCount(request, 1), false, request);
  }
});

test("a second interaction requirement must not erase the obligation to deliver the requested quiz", () => {
  for (const request of [
    "请绘制折线图，再出三道能作答的题。",
    "给我三道单选题，并加一个滑块。",
    "Build a slider and give me three interactive questions.",
  ]) {
    assert.equal(requestedResponseControl(request), undefined, request);
    assert.equal(requiresChoiceDelivery(request), true, request);
    assert.equal(satisfiesChoiceCount(request, 1), false, request);
  }
  for (const request of [
    "给我可编辑的写作区，提交后显示反馈。",
    "请讲一下如何设计三道交互题。", "不要出单选题，只做一个带滑杆的面板。",
    "Write code for an interactive quiz with a slider.", "Make a chart.",
  ]) assert.equal(requiresChoiceDelivery(request), false, request);
});

test("English option counts qualify each question even when expressed as a hyphenated adjective", () => {
  for (const [request, count] of [
    ["Create an interactive quiz with three 4-option questions.", 3],
    ["Write an interactive quiz with 5 three-choice questions.", 5],
    ["Make two 6-option multiple-choice questions.", 2],
  ] as const) {
    assert.equal(requestedChoiceCount(request), count, request);
    assert.equal(satisfiesChoiceCount(request, 1), false, request);
  }
});

test("Chinese nested option counts do not displace the outer total", () => {
  for (const [request, count] of [
    ["请给我两道带四个备选项的单选题。", 2],
    ["请出三道含 5 个候选答案的单选题。", 3],
    ["给我四道带三个可选项的小题，供我在线作答。", 4],
  ] as const) {
    assert.equal(requestedChoiceCount(request), count, request);
    assert.equal(satisfiesChoiceCount(request, 1), false, request);
  }
});

test("a selection ratio qualifies each question instead of overriding the total", () => {
  for (const [request, count] of [
    ["请给我三道可直接作答的四选一小题。", 3],
    ["请给我三道四选一的题，答完后给出反馈。", 3],
    ["请做五道 3 选 1 的单选题。", 5],
    ["给我四道二选一题。", 4],
    ["Ask me three interactive 5-option questions.", 3],
  ] as const) {
    assert.equal(requestedChoiceCount(request), count, request);
    assert.equal(requestedResponseControl(request), "choice", request);
    assert.equal(requiresChoiceDelivery(request), true, request);
    assert.equal(satisfiesChoiceCount(request, 1), false, request);
  }
});

test("negative requests veto exercises but withholding the key does not", () => {
  for (const request of [
    "Don’t make an interactive quiz.",
    "Please don't prepare any multiple-choice questions.",
    "Do not design an interactive quiz.",
    "Never write an interactive quiz.",
    "Please don’t show me a multiple-choice question.",
    "Don't ask questions I can answer.",
    "Don't make an interactive quiz, answer directly.",
    "Don't ask me questions I can answer.",
    "I don't want you to make an interactive quiz.",
    "I’d prefer not to receive an interactive quiz.",
    "I do not want a multiple choice quiz.",
    "Do not give me a quiz with answers.",
  ]) {
    assert.equal(requestedResponseControl(request), undefined, request);
    assert.equal(requiresChoiceDelivery(request), false, request);
  }
  for (const request of [
    "Make an interactive quiz. Don’t show answers before submission.",
    "Create an interactive quiz but don't give away the answer to each question.",
    "Make an interactive quiz, but don't show me the answer key to any question.",
    "Create an interactive quiz. Don’t provide any hints for each question.",
    "Make an interactive quiz. Don't show the correct options until I submit.",
    "Don't reveal the answers. Create an interactive quiz.",
  ]) assert.equal(requestedResponseControl(request), "choice", request);
});

test("the subject of an exercise is local to the related noun", () => {
  for (const request of [
    "设计两道关于速度的单选题并绘制一个折线图。",
    "Build a chart about business and give me two interactive questions.",
    "Create two interactive questions about charts with a slider.",
  ]) {
    assert.equal(requestedResponseControl(request), undefined, request);
    assert.equal(requiresChoiceDelivery(request), true, request);
  }
});
