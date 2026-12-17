import assert from "node:assert/strict";
import test from "node:test";
import type { MockInterviewTask } from "@better-me/agent-contracts";
import { interviewDecision } from "../src/kernel/mock-interview.js";
import { evidence } from "../src/tasks/evidence.js";

function exercise(answer: string, pageLength = answer.length, offset = 0, resume = false) {
  const mine = evidence(resume ? "resume" : "user_statement", resume ? "claim:b" : "answer:a", "本人回答", answer, 1, undefined, offset, pageLength);
  const extra = evidence("resume", "claim:c", "原文", "我部署了 Kafka，吞吐量提升 80%。");
  const exposed = [mine.id, extra.id];
  const task = {
    evidence: [mine, extra], interview: {phase:"evaluation"},
    matching:{allowedProfileEntryIds:["b"],sessionClaims:{b:answer}},
    conversation:{ messages:[
      { id:"q", role:"assistant", content:"你具体负责哪部分？" },
      { id:"a", role:"user", content:answer },
    ] },
  } as unknown as MockInterviewTask;
  const question = (content:string) => interviewDecision({...task, interview:{...task.interview,phase:"interview"}},
    JSON.stringify({kind:"question",content,evidenceIds:[mine.id]}), exposed);
  const evaluate = (improvedExpression:string, quote=answer, summary="只评估回答。") => interviewDecision(task,
    JSON.stringify({kind:"receipt",receipt:{summary,answers:[{answerId:"a",quote,assessment:"partial",
      gap:"还需说明验证方式。",improvedExpression,evidenceIds:exposed}],nextSteps:["如有实际上线经历，请说明具体贡献。"]}}), exposed);
  return {question,evaluate};
}

for (const [label, answer, draft] of [
  ["a project mechanism borrowed across sentences", "项目实现了金额校验。本人只参与了测试。", "我实现了金额校验。"],
  ["a subsequent correction", "我编写了金额校验。更正一下，我没有编写金额校验，我只是阅读了代码。", "编写金额校验。"],
  ["a number borrowed from the resume", "我完成了回归测试。", "我通过回归测试使吞吐量提升 80%。"],
  ["an unsupported technology", "我实现了重试逻辑。", "我实现了 Kafka 重试逻辑。"],
  ["a negated technology", "我没有使用 Kafka，使用的是本地队列。", "我使用 Kafka 实现消息投递。"],
  ["a teammate's implementation", "同事实现了库存扣减，我只编写测试。", "我实现了库存扣减。"],
  ["a teammate's implementation in English", "The team built the dispatcher. I only wrote tests.", "I built the dispatcher."],
  ["an assisted action", "我协助开发订单校验。", "我开发了订单校验。"],
  ["a planned change", "我计划实现缓存刷新，目前只评审了方案。", "我实现了缓存刷新。"],
  ["discarded measurement conditions", "预发布压测中延迟下降了 30%。", "延迟下降了 30%。"],
  ["a direction reversal", "延迟从 500 ms 降至 200 ms。", "延迟从 200 ms 降至 500 ms。"],
  ["a transfer from staging to production", "我仅在预生产环境部署。", "我在生产环境部署。"],
] as const) test("interview receipts reject "+label,()=>{
  assert.throws(()=>exercise(answer).evaluate(draft),/interview_unsupported_rewrite/);
});

test("a page from the correct answer cannot substantiate a quote outside it",()=>{
  const answer="我负责测试。团队负责开发。";
  const {evaluate}=exercise(answer,"我负责测试。".length);
  assert.throws(()=>evaluate("我负责测试。","团队负责开发。"),/interview_answer_evidence_required/);
  assert.equal(evaluate("我负责测试。","我负责测试。").kind,"receipt");
  assert.throws(()=>exercise("我编写 C# 测试。").evaluate("我编写测试。"," "),/interview_answer_quote_changed/);
});

test("interview follow-ups avoid repeats and unsupported presuppositions but allow genuine questions",()=>{
  const {question}=exercise("我只编写了测试。");
  assert.throws(()=>question(" 你具体负责 哪部分? "),/interview_question_repeated/);
  assert.throws(()=>question("既然你主导了生产上线，当时如何评估风险？"),/interview_unsupported_question/);
  assert.equal(question("你是否参与过生产上线？").kind,"question");
  assert.equal(question("如果要上线，你会如何评估风险？").kind,"question");
});

test("the receipt summary cannot contradict the user's stated scope",()=>{
  const answer="我只做接口测试。";
  assert.throws(()=>exercise(answer).evaluate(answer,answer,"候选人主导了生产上线。"),/interview_unsupported_rewrite/);
});

test("preserve personal work alongside separate team actions and allow faithful translations",()=>{
  for(const [answer,draft] of [
    ["同事实现了库存扣减，我负责接口测试。", "我负责接口测试。"],
    ["我们团队进行了部署，我只记录数据。","我只负责记录数据。"],
    ["我没有使用 Kafka。", "我未使用 Kafka。"],
    ["团队开发告警服务。我编写测试。","I wrote tests."],
    ["我仅在预发布压测中观察到 P95 为 120 ms。","In staging load tests, I observed P95 of 120 ms."],
    ["同事部署服务，我实现了校验逻辑。","I implemented validation."],
    ["I wrote the parser.","I implemented the parser."],
  ] as const) assert.equal(exercise(answer).evaluate(draft).kind,"receipt",draft);
});

test("a sparse resume is not evidence that the candidate owned an import or designed deduplication",()=>{
  const {question}=exercise("参与对账平台开发。");
  const assumed="您提到负责对账导入环节，特别是需要处理对账文件中的重复导入和异常数据。请详细描述您在实际项目中，为解决这些重复导入问题所采取的具体技术方案或逻辑是什么？您是如何设计这个去重或校验机制的？";
  assert.throws(()=>question(assumed),/interview_unsupported_question/);
  assert.throws(()=>question("您提到负责对账导入环节，如何处理重复记录？"),/interview_unsupported_question/);
  assert.throws(()=>question("您是如何设计这个去重或校验机制的？"),/interview_unsupported_question/);
  assert.equal(question("您是否参与过导入校验或文件去重？").kind,"question");
  assert.equal(question("您负责的具体工作是什么？").kind,"question");
  assert.equal(question("如果由您负责导入环节，您会怎样验证去重效果？").kind,"question");
  assert.equal(exercise("我负责对账导入环节。").question("您提到负责对账导入环节，如何处理重复记录？").kind,"question");
});

test("responsibility must belong to the candidate, not an omitted qualifier or another person",()=>{
  for(const [answer,draft] of [
    ["同事负责库存扣减，我只做联调。","我负责库存扣减。"],
    ["我没有负责导入校验。","我负责导入校验。"],
    ["我参与了平台开发。","我负责平台开发。"],
    ["我只参与了平台开发。","我实现了完整的导入模块。"],
    ["我参与开发对账平台，未参与部署。","我开发了对账平台。"],
    ["The team owned the import. I tested it.","I owned the import."],
  ] as const)assert.throws(()=>exercise(answer).evaluate(draft),/interview_unsupported_rewrite/,answer);
  for (const [answer,draft] of [
    ["我参与开发对账平台。","我参与了对账平台的开发。"],
    ["我参与了代码评审，负责开发报表。","我开发了报表。"],
    ["我负责开发导入模块。","我实现了导入模块。"],
    ["我增加唯一索引，验证重复导入。","我负责增加唯一索引，验证重复导入。"],
    ["我只在测试环境验证了异常，没有验证生产环境。","我在测试环境验证异常，生产环境尚未验证。"],
  ] as const)assert.equal(exercise(answer).evaluate(draft).kind,"receipt",draft);
  assert.equal(exercise("参与对账平台开发。").question("您负责的是哪部分？").kind,"question");
});

test("a generic answer or a retry test cannot turn into ownership of a concrete mechanism",()=>{
  for(const [answer,draft] of [
    ["参与对账平台开发。","我设计了导入去重机制。"],
    ["我做了消息投递重试测试。","我做了消息幂等防重。"],
    ["我只做了基础测试。","我实现了导入逻辑。"],
    ["我只核对了报表。","我设计了交易服务。"],
    ["我只参与代码评审。","我开发了校验模块。"],
    ["我实现了请求记录。","我实现了接口限流。"],
    ["我修改了报表列名。","我设计了报表系统。"],
  ] as const)assert.throws(()=>exercise(answer).evaluate(draft),/interview_unsupported_rewrite/,draft);
  assert.equal(exercise("我增加了文件唯一索引。").evaluate("我通过文件唯一索引实现了去重。").kind,"receipt");
});

test("asking about actual duties cannot presume ownership of a specific component",()=>{
  const {question}=exercise("参与对账平台开发。");
  const presumed="请从您实际负责的对账导入环节开始，详细说明您具体做了哪些工作？请使用STAR原则进行描述。";
  for(const content of [
    presumed,
    "请介绍你具体负责的文件校验模块。",
    "您实际负责的导入模块运行稳定吗？",
    "从您主要承担的重复文件筛查开始讲起。",
    "请说明由您直接负责的异常处理模块如何工作。",
  ]) assert.throws(()=>question(content),/interview_unsupported_question/,content);
  for(const content of [
    "你是否参与过对账导入环节？",
    "你实际做过哪一步？",
    "你实际负责的是哪一部分？",
    "请从你实际负责的部分开始，说说你具体做了哪些工作？",
    "请介绍您实际负责的工作。",
    "请介绍你实际负责的工作内容。",
    "您具体负责的工作包括哪些？",
    "你实际负责哪块工作？",
    "您实际负责过对账导入环节吗？",
    "如果由您实际负责对账导入环节，您会怎么做？",
  ]) assert.equal(question(content).kind,"question",content);
  assert.equal(exercise("我负责对账导入环节。").question(presumed).kind,"question");
});

for (const answer of [
  "同事负责导入校验，我负责编写联调脚本。",
  "我负责编写联调脚本，没有负责导入校验。",
  "同事负责导入校验，我负责导出校验。",
  "同事负责导入校验，我负责联调脚本，我只查看了导入校验的结果。",
  "导入校验由同事负责，我负责导入文件的联调测试。",
]) test("the cited action and its object must have the same owner in "+answer,()=>{
  const {question,evaluate}=exercise(answer);
  assert.throws(()=>question("您提到负责导入校验，怎样处理错误行？"),/interview_unsupported_question/);
  assert.throws(()=>evaluate("我负责导入校验。"),/interview_unsupported_rewrite/);
  assert.equal(question("您是否负责过导入校验？").kind,"question");
});

test("writing tests cannot establish that the candidate developed the interface",()=>{
  assert.throws(()=>exercise("我只编写了测试。").evaluate("我负责开发接口。"),/interview_unsupported_rewrite/);
  assert.throws(()=>exercise("我只编写了接口测试。").evaluate("我负责开发接口。"),/interview_unsupported_rewrite/);
  assert.throws(()=>exercise("我负责开发联调脚本。").evaluate("我负责开发接口。"),/interview_unsupported_rewrite/);
  assert.equal(exercise("我编写了接口测试。").evaluate("我负责开发接口测试。").kind,"receipt");
});

test("separate ownership supports a precise follow-up and a personal rewrite",()=>{
  const {question,evaluate}=exercise("同事负责导入校验，我负责编写联调脚本。");
  assert.equal(question("您提到负责编写联调脚本，脚本覆盖了什么场景？").kind,"question");
  assert.equal(evaluate("我负责联调脚本的编写。").kind,"receipt");
  assert.equal(evaluate("我负责编写联调脚本，导入校验由同事负责。").kind,"receipt");
  assert.equal(exercise("同事负责导入校验，我编写联调脚本。").question("您提到同事负责导入校验，您做了什么？").kind,"question");
});

test("an evidence page cannot strip the subject or negation of its frozen source",()=>{
  const prompt="您提到负责导入校验，怎样处理错误行？";
  for(const resume of [true,false]) {
    for(const source of ["同事负责导入校验。","没有负责导入校验。","同事负责导入校验。我负责联调脚本。"]) {
      assert.throws(()=>exercise(source,6,2,resume).question(prompt),/interview_unsupported_question/,source);
    }
    assert.equal(exercise("本人负责导入校验。",6,2,resume).question(prompt).kind,"question");
    assert.throws(()=>exercise("我负责导入校验。我负责联调脚本。",6,9,resume).question(prompt),/interview_unsupported_question/);
  }
});

test("questions checking for experience are distinct from assuming it",()=>{
  const {question}=exercise("参与对账平台开发。");
  for (const content of [
    "您设计过导入校验吗？",
    "您实现过导入校验吗？",
    "你部署过程序吗？",
    "你负责过导入模块吗？",
    "你有没有设计过这类方案？",
    "请问您实际设计过类似的导入校验吗？",
  ]) assert.equal(question(content).kind,"question",content);
  for (const content of [
    "既然您设计过导入校验，什么情况下会失效？",
    "您提到负责过导入模块吗？",
    "您提到设计过导入校验，如何处理错误行？",
    "为什么您设计过导入校验却不验证结果？",
    "可以解释一下为什么您负责导入模块吗？",
    "您设计过的导入校验还在用吗？",
    "您实现的导入校验测试过吗？",
  ]) assert.throws(()=>question(content),/interview_unsupported_question/,content);
});

test("writing for a team is a personal contribution, a team's work is not",()=>{
  assert.equal(exercise("我给团队编写了对账脚本。").evaluate("我编写了对账脚本。").kind,"receipt");
  assert.equal(exercise("我为团队编写了对账脚本。").evaluate("我编写了对账脚本。").kind,"receipt");
  assert.throws(()=>exercise("团队编写了对账脚本。").evaluate("我编写了对账脚本。"),/interview_unsupported_rewrite/);
});

test("running tests is different from passing them",()=>{
  const {evaluate}=exercise("我在本地运行了测试，未验证生产环境。");
  for (const content of ["我在本地的测试全部通过。","本地测试通过了。","All local tests passed."])
    assert.throws(()=>evaluate(content),/interview_unsupported_rewrite/,content);
  assert.equal(evaluate("我运行了本地测试。").kind,"receipt");
  assert.equal(exercise("本地测试均已通过。").evaluate("我在本地的测试全部通过。").kind,"receipt");
  assert.throws(()=>exercise("本地测试部分通过。").evaluate("我在本地的测试全部通过。"),/interview_unsupported_rewrite/);
  assert.throws(()=>exercise("本地测试没有通过。").evaluate("本地测试通过了。"),/interview_unsupported_rewrite/);
});
