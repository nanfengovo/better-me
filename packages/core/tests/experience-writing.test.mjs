import assert from "node:assert/strict";
import test from "node:test";
import { claimsWritingImplementation, isDesignOnlyContribution, verifyGroundedRewrite } from "../dist/ai/grounding.js";
import { hasConflictingContribution, parseWritingReply, writingMessages } from "../dist/ai/experience-writing.js";

const source = { text: "参与账单导入。", targetRef: { kind: "claim_text", locale: "zh" } };
const confirmed = "我用 JavaScript 校验金额，在单次导入内按客户编号和单号去重。部署和监控由平台团队负责，我没有参与。我在本地执行三条自动化测试，未验证跨进程并发，也没有线上指标。";
function parse(proposedText, answer = confirmed, quotes = [answer], questions = [], field = source) {
  return parseWritingReply(JSON.stringify({ proposedText, questions, evidenceQuotes: quotes, rationale: "合成材料" }), field, answer);
}

test("an empty or sparse initial turn asks just one question about the actual work", () => {
  const [system] = writingMessages(source, "");
  assert.match(system.content, /只问一个/);
  assert.match(system.content, /不重复/);
  for (const questions of [[], ["你负责哪一步？", "性能提高多少？"]]) {
    const reply = parse(undefined, "", [], questions);
    assert.equal(reply.questions.length, 1);
    assert.match(reply.questions[0], /亲手|负责/);
    assert.equal(reply.proposedText, undefined);
  }
});

test("another owner's work cannot be claimed by cropping quotes or changing the subject", () => {
  for (const text of ["负责部署和监控。", "实现生产监控。", "完成平台部署。"]) {
    assert.equal(parse(text, confirmed, ["部署和监控"]).proposedText, undefined, text);
  }
  assert.equal(parse("实现支付接口。", "团队实现支付接口，我编写联调脚本。").proposedText, undefined);
  const personal = "团队负责部署，我实现了内部监控。";
  assert.equal(parse("实现内部监控。", personal).proposedText, "实现内部监控。");
  const exact = "部署和监控由平台团队负责，我用 JavaScript 校验金额。";
  assert.equal(parse(exact).proposedText, exact);
});

test("denied results and technologies from outside personal scope cannot become claims", () => {
  for (const text of ["支持跨进程并发。", "取得线上指标。", "用 Kafka 处理账单。"]) {
    assert.equal(parse(text).proposedText, undefined, text);
  }
  assert.equal(parse("使用 Redis 校验订单。", "团队用 Redis 缓存订单，我负责金额校验。").proposedText, undefined);
  const safe = "用 JavaScript 校验金额，未验证跨进程并发。";
  assert.equal(parse(safe).proposedText, safe);
});

test("boundaries stay attached to the claim they qualify, even when they contain no numbers", () => {
  for (const text of ["按客户编号和单号去重。", "三条自动化测试全部通过。", "执行自动化测试。"]) {
    assert.equal(parse(text).proposedText, undefined, text);
  }
  const safe = "用 JavaScript 校验金额，按客户编号和单号在单次导入内去重。在本地执行三条自动化测试。";
  assert.equal(parse(safe).proposedText, safe);
  assert.equal(parse("用 JavaScript 校验金额。").proposedText, "用 JavaScript 校验金额。");
  const equivalent = "按客户编号和单号在同一批次内去重。";
  assert.equal(parse(equivalent).proposedText, equivalent);
});

test("limited verification cannot be promoted to a production result across locales", () => {
  const answer = "I tested the parser locally. The platform team deployed the system.";
  const en = { text: "Worked on imports.", targetRef: { kind: "claim_text", locale: "en" } };
  const write = text => parse(text, answer, [answer], [], en).proposedText;
  assert.equal(write("Deployed the system."), undefined);
  assert.equal(write("Tested the parser."), undefined);
  assert.equal(write("Tested the parser locally."), "Tested the parser locally.");
});

test("a valid candidate closes the current question instead of asking again", () => {
  const reply = parse("用 JavaScript 校验金额。", confirmed, ["我用 JavaScript 校验金额"], ["你用了什么技术？", "性能提高多少？"]);
  assert.deepEqual(reply.questions, []);
  assert.equal(reply.proposedText, "用 JavaScript 校验金额。");
});

test("running tests is different from observing a pass", () => {
  const candidate = "三条自动化测试在本地全部通过。";
  assert.equal(parse(candidate).proposedText, undefined);
  assert.equal(parse(candidate, "三条自动化测试均在本地通过。").proposedText, candidate);
  assert.equal(parse("单次导入过程中按单号去重并支持跨进程并发。").proposedText, undefined);
});

test("the team as recipient must not hide a personal action", () => {
  const answer = "我为团队开发了 Python 检查脚本，团队负责生产部署。";
  assert.equal(parse("用 Python 编写检查脚本。", answer).proposedText, "用 Python 编写检查脚本。");
});

for (const [answer, promoted, faithful] of [
  ["我只设计了导入流程。", "开发导入流程。", "负责设计导入流程。"],
  ["我仅协助开发对账平台。", "开发对账平台。", "协助开发对账平台。"],
  ["我没有参与导入校验，我只做联调。", "我负责导入校验。", "负责联调。"],
  ["我只编写了测试。", "我负责开发接口。", "负责编写测试。"],
  ["我只负责接口联调。", "实现接口。", "负责接口联调。"],
  ["我仅协助开发对账平台，我负责开发下载模块。", "负责开发对账平台。", "开发下载模块。"],
  ["我只设计了导入流程，另外开发了导出模块。", "开发导入流程。", "开发导出模块。"],
]) {
  test(`preserves the stated role and its object for ${answer}`, () => {
    assert.equal(parse(promoted, answer).proposedText, undefined, promoted);
    assert.equal(parse(faithful, answer).proposedText, faithful);
  });
}

test("coordinate actions cannot hide a promotion or erase confirmed development", () => {
  assert.equal(parse("开发上传接口并编写测试。", "我只编写了自动化测试。").proposedText, undefined);
  const confirmed = "我只负责上传接口的开发和测试。";
  assert.equal(parse("开发上传接口。", confirmed).proposedText, "开发上传接口。");
  const mixed = "我协助开发导入模块并负责开发导出模块。";
  assert.equal(parse("开发导出模块。", mixed).proposedText, "开发导出模块。");
  assert.equal(parse("开发导入模块。", mixed).proposedText, undefined);
});

for (const [original, answer, promoted, faithful] of [
  ["参与平台开发。", "我只编写了测试。", "开发了支付接口。", "编写测试。"],
  ["负责部署监控。", "部署由同事负责，我只做了接口测试。", "负责部署。", "负责接口测试。"],
  ["参与账单导入。", "我只写了测试脚本。", "设计并实现账单导入。", "编写账单导入测试脚本。"],
  ["负责导入校验。", "我没参与导入校验，我只负责接口联调。", "负责导入校验。", "负责接口联调。"],
  ["开发支付服务。", "我协助开发支付服务，另外负责实现交易聚合。", "开发支付服务。", "实现交易聚合。"],
]) {
  test(`newer role limits override a quoted older claim for ${answer}`, () => {
    const write = text => parse(text, answer, [original, answer], [], { ...source, text: original }).proposedText;
    assert.equal(write(promoted), undefined, promoted);
    assert.equal(write(faithful), faithful);
  });
}

for (const prefix of ["设计方案", "仅参与设计方案"]) {
  test(`preview and adoption both respect the design prefix ${prefix}`, () => {
    const original = "参与项目开发。";
    const answer = `个人贡献口径：${prefix}，未声明已实现或上线。\n本人确认的动作：我设计了导入流程。`;
    const write = text => parse(text, answer, [answer], [], { ...source, text: original }).proposedText;
    assert.equal(isDesignOnlyContribution([original, answer]), true);
    for (const claim of ["开发导入流程。", "我开发了导入流程。", "设计并开发导入流程。"]) {
      assert.equal(verifyGroundedRewrite(claim, [original, answer]).unbackedImplementation, true, claim);
      assert.equal(write(claim), undefined, claim);
    }
    assert.equal(write("设计导入流程。"), "设计导入流程。");
    assert.equal(verifyGroundedRewrite("设计导入流程。", [original, answer]).ok, true);
  });
}

test("an undecided launch does not negate explicitly confirmed development in old notes", () => {
  const answer = "个人贡献口径：仅限本人确认的实际工作，是否上线另行说明。\n本人确认的动作：我开发了导入校验模块。";
  const claim = "实现导入校验模块。";
  assert.equal(isDesignOnlyContribution([answer]), false);
  assert.equal(parse(claim, answer).proposedText, claim);
  assert.equal(verifyGroundedRewrite(claim, [source.text, answer]).ok, true);
  assert.equal(verifyGroundedRewrite("已上线导入校验模块。", [answer]).ok, false);
});

test("participation, development as a noun and the team's work cannot prove implementation", () => {
  const design = "仅设计了导入流程。";
  for (const context of ["参与平台开发。", "参与开发平台。", "设计开发流程。", "开发环境待定。", "团队开发了导入模块。"]) {
    assert.equal(isDesignOnlyContribution([context, design]), true, context);
  }
  assert.equal(claimsWritingImplementation("参与开发平台。"), false);
  assert.equal(claimsWritingImplementation("设计开发流程。"), false);
  assert.equal(claimsWritingImplementation("没有开发导入模块。"), false);
});

for (const [answer, invalid, valid] of [
  ["项目实现了金额校验。本人只参与了测试。", "实现导入金额校验。", "参与金额校验测试。"],
  ["我编写了金额校验。更正一下，我没有编写金额校验，我只是阅读了代码。", "编写金额校验。", "阅读金额校验代码。"],
  ["我编写了金额校验，后来确认我没有编写金额校验。我开发了导出模块。", "实现金额校验。", "开发导出模块。"],
]) {
  test(`a quote cannot omit a role restriction or retraction in ${answer}`, () => {
    const field = { ...source, text: "参与文件导入功能开发。" };
    assert.equal(hasConflictingContribution(invalid, answer), true);
    assert.equal(hasConflictingContribution(valid, answer), false);
    for (const evidence of [[answer.split("。")[0]], [answer]]) {
      assert.equal(parse(invalid, answer, evidence, [], field).proposedText, undefined);
      assert.equal(parse(valid, answer, evidence, [], field).proposedText, valid);
    }
  });
}
