import assert from "node:assert/strict";
import test from "node:test";
import {
  DeliveryGap, deliveryCheckpoint, deliveryPrompt, deliveryProtocol, deliveryState,
  deliveryStep, readDeliveryPlan, verifyDelivery,
} from "../src/kernel/chat-delivery.js";

function delivery(criteria: string[], items: string[]) {
  const plan = readDeliveryPlan({ kind: "plan_delivery", count: items.length, criteria })!;
  return { plan, items };
}

function cite(quote: string, ...itemNos: number[]) {
  return { met: true, quote, itemNos };
}

function reviewed(...checks: ReturnType<typeof cite>[]) {
  return { outcome: "delivered", omissions: [], checks };
}

test("review binds each criterion to its own excerpt in the cited body", () => {
  const ready = delivery(["说明日期", "说明地点"], ["### 1. 内部会议\n\n周五在东厅见。"]);
  const review = reviewed(cite("周五", 1), cite("东厅", 1));
  assert.equal(verifyDelivery(ready, review), ready.items[0]);
  const promise = delivery(ready.plan.criteria, ["稍后我会提供具体安排。"]);
  const claim = cite(promise.items[0]!, 1);
  assert.throws(() => verifyDelivery(promise, reviewed(claim, claim)), /unverified_delivery_evidence/);
  assert.throws(() => verifyDelivery(promise, reviewed(claim, cite("稍后我会提供具体安排", 1))), /unverified_delivery_evidence/);
  for (const bad of [cite("内部会议", 1), cite("周六", 1), cite("。", 1), cite("", 1),
    cite("东厅", 2), cite("东厅"), cite("东厅", 1, 1)]) {
    assert.throws(() => verifyDelivery(ready, reviewed(cite("周五", 1), bad)), /unverified_delivery_evidence/);
  }
  const separate = delivery(["说明会议日期"], ["周五在东厅见。", "周六在西厅见。"]);
  assert.throws(() => verifyDelivery(separate, reviewed(cite("周五", 1, 2))), /unverified_delivery_evidence/);
  assert.equal(verifyDelivery(separate, reviewed(cite("周六", 2))), separate.items.join("\n\n"));
});

test("review budgets scale to cover the actual number of required quotations", () => {
  const many = delivery(Array.from({ length: 12 }, (_, i) => "通知 " + i), ["具体安排"]);
  const single = delivery(["通知"], ["具体安排"]);
  const messages = [{ role: "user" as const, content: "写一份活动通知。" }];
  const opts = { local: true, windowTokens: 4096 };
  const review = deliveryPrompt(many, messages, opts).budget;
  assert.equal(review.fits, true);
  assert.ok(review.replyTokens > deliveryPrompt(single, messages, opts).budget.replyTokens);
  assert.ok(review.replyTokens + review.inputLimit <= opts.windowTokens);
});

test("the original request can veto a positive checklist, including when a criterion was omitted", () => {
  const state = delivery(["提醒对方开会"], ["周三开会。"]);
  const request = "提醒对方周三开会，并附上线上参会方式。";
  const review = reviewed(cite("周三", 1));
  const { prompt } = deliveryPrompt(state, [{ role: "user", content: request }], { local: true });
  assert.ok(prompt.includes(request));
  assert.throws(() => verifyDelivery(state, { ...review, omissions: [{ requirement: "附上线上参会方式", gap: "缺少线上参会方式" }] }),
    error => error instanceof DeliveryGap && error.feedback.includes("线上参会方式"));
  for (const outcome of ["promise", "partial"]) {
    assert.throws(() => verifyDelivery(state, { ...review, outcome }), /delivery_requirements_unmet/);
  }
  assert.throws(() => verifyDelivery(state, { ...review, checks: [{ ...review.checks[0], gap: "缺少链接" }] }),
    /delivery_requirements_unmet/);
  assert.throws(() => verifyDelivery(state, {
    outcome: "needs_input", omissions: [], checks: [{ met: false, itemNos: [], quote: "", gap: "缺少原始通知。" }],
  }), error => error instanceof DeliveryGap && error.code === "delivery_input_required" && error.feedback.includes("原始通知"));
});

test("short, exact and translated deliverables retain their own wording", () => {
  const answer = delivery(["用中文回答", "只写结论"], ["是"]);
  assert.equal(verifyDelivery(answer, reviewed(cite("是", 1), cite("是", 1))), "是");
  const translated = delivery(["逐字保留格式", "用将来时"], ["### I will send the draft."]);
  const literal = { ...translated, plan: { ...translated.plan, layout: "literal" as const } };
  const excerpt = cite("I will send the draft.", 1);
  assert.equal(verifyDelivery(literal, reviewed(excerpt, excerpt)), translated.items[0]);
});

test("a resumed draft requires a fresh, complete review before publication", () => {
  const state = delivery(["给安装命令"], ["pnpm install"]);
  const resumed = deliveryState([deliveryCheckpoint(3, state)], 3)!;
  const { schema } = deliveryProtocol(deliveryStep(resumed));
  const old = { checks: [{ met: true, itemNos: [1] }] };
  assert.equal(schema.safeParse(old).success, false);
  assert.throws(() => verifyDelivery(resumed, old), /invalid_delivery_review/);
  const proof = reviewed(cite("pnpm install", 1));
  assert.equal(schema.safeParse(proof).success, true);
  assert.equal(verifyDelivery(resumed, proof), "pnpm install");
});
