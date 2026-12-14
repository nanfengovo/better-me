import assert from "node:assert/strict";
import test from "node:test";
import { careerRuntimeBinding, type CareerTask, type CareerTaskEvent, type FreeChatTask } from "@better-me/agent-contracts";
import { projectTrace } from "../src/components/agent-inspector/trace-model";
import {
  buildWorkflowGraph,
  fitView,
  footerHeight,
  initialView,
  inPoint,
  layoutWorkflow,
  loopRail,
  outPoint,
  workflowTurns,
} from "../src/components/agent-inspector/workflow-graph";

const t = (zh: string) => zh;
const runtime = careerRuntimeBinding({ kind: "model", modelSettings: { provider: "openai-compatible", model: "deepseek-chat" } });
const at = (sec: number) => new Date(1_797_000_000_000 + sec * 1000).toISOString();

function ev(
  sequence: number,
  sec: number,
  kind: CareerTaskEvent["kind"],
  detail = "",
  trace?: CareerTaskEvent["trace"],
  chatActivity?: CareerTaskEvent["chatActivity"],
): CareerTaskEvent {
  return {
    sequence,
    at: at(sec),
    kind,
    detail,
    ...(trace ? { trace } : {}),
    ...(chatActivity ? { chatActivity } : {}),
  };
}

test("free_chat turn folds lifecycle noise and synthesizes DSH entry/agent/condition/lead pipeline without trace.digest", () => {
  const events: CareerTaskEvent[] = [
    ev(10, 0, "answer", "User message recorded.", { generation: 2, turn: 2, parentSequence: 1 }),
    ev(11, 0, "started", "Bounded execution started.", { generation: 2, turn: 2, parentSequence: 10 }),
    ev(12, 0, "model", "Text free_chat.", { generation: 2, turn: 2, phase: "free_chat", parentSequence: 11 }, {
      stage: "generating",
      delivery: "plan",
      skillCatalog: "offered",
    }),
    ev(13, 14, "receipt", "Model response received.", {
      generation: 2,
      turn: 2,
      resultOf: 12,
      parentSequence: 12,
      elapsedMs: 13_800,
      outcome: "ok",
      inputTokens: 840,
      outputTokens: 190,
    }),
    ev(14, 14, "decision", "Recorded delivery criteria for this turn: 3", { generation: 2, turn: 2, parentSequence: 12 }),
    ev(15, 14, "decision", "Loaded conversation guidance: grill-me", { generation: 2, turn: 2, parentSequence: 12 }, {
      stage: "skills",
      skills: ["grill-me"],
    }),
    ev(16, 15, "model", "Text free_chat.", { generation: 2, turn: 2, phase: "free_chat", parentSequence: 11 }, {
      stage: "generating",
      delivery: "draft",
      skillCatalog: "using_loaded",
    }),
    ev(17, 51, "receipt", "Model response received.", {
      generation: 2,
      turn: 2,
      resultOf: 16,
      parentSequence: 16,
      elapsedMs: 36_300,
      outcome: "ok",
      inputTokens: 1420,
      outputTokens: 610,
    }),
    ev(18, 51, "decision", "Delivery criteria validated.", { generation: 2, turn: 2, parentSequence: 16, outcome: "ok" }, {
      stage: "validating",
      criteriaCount: 3,
    }),
    ev(19, 51, "decision", "Conversation reply ready; no tool, resume write or fact adoption executed. Next turn requires explicit user input.", {
      generation: 2,
      turn: 2,
      parentSequence: 16,
    }),
  ];

  const chatTask: Pick<FreeChatTask, "kind" | "status" | "runtimeBinding" | "objective" | "conversation" | "turn"> = {
    kind: "free_chat",
    status: "awaiting_answer",
    runtimeBinding: runtime,
    objective: "优化后端简历",
    turn: 2,
    conversation: {
      messages: [
        { id: "u1", role: "user", content: "第一轮问题", createdAt: at(-60) },
        { id: "a1", role: "assistant", content: "第一轮回复", createdAt: at(-40) },
        { id: "u2", role: "user", content: "帮我检查订单系统这段经历有没有夸大表述", createdAt: at(0) },
        { id: "a2", role: "assistant", content: "这段经历有两处需要收束口径：一是“主导高并发重构”建议改为真实分工…", createdAt: at(51) },
      ],
    },
  };

  const trace = projectTrace(events);
  assert.deepEqual(workflowTurns(trace), [2]);
  const graph = layoutWorkflow(buildWorkflowGraph(trace, chatTask, t), "horizontal");

  // Lifecycle events (#11 started, #13/#17 receipts, #14 criteria) are folded into real cards.
  assert.deepEqual(
    graph.nodes.map(n => [n.sequence, n.kind]),
    [
      [10, "entry"],
      [12, "agent"],
      [15, "agent"],
      [16, "agent"],
      [18, "condition"],
      [19, "lead"],
    ],
  );
  // Sequential flow left-to-right (strictly increasing x in horizontal layout, no false fan-out from #11 started).
  for (let i = 1; i < graph.nodes.length; i++) {
    assert.ok(graph.nodes[i]!.x > graph.nodes[i - 1]!.x, `expected node ${i} x (${graph.nodes[i]!.x}) > prev (${graph.nodes[i - 1]!.x})`);
  }
  // Plan card has folded criteria field and structured channel connection.
  const planNode = graph.nodes[1]!;
  assert.ok(planNode.sequences.includes(13) && planNode.sequences.includes(14));
  assert.ok(planNode.fields.some(f => f.label === "验收" && f.value.includes("3 条")));
  assert.ok(planNode.connectedOut.includes("structured"));

  // Entry & Draft cards display concrete user prompt and assistant reply excerpts.
  assert.ok(graph.nodes[0]!.fields.some(f => f.value.includes("订单系统这段经历")));
  assert.ok(graph.nodes[3]!.fields.some(f => f.value.includes("收束口径")));
  // Condition card highlights Pass branch and outputs green pass wire to Lead delivery.
  const condEdge = graph.edges.find(e => e.from === "n18" && e.to === "n19");
  assert.equal(condEdge?.channel, "pass");
  // Free-chat awaiting_answer marks turn entry and delivery as done, not waiting.
  assert.equal(graph.nodes[0]!.state, "done");
  assert.equal(graph.nodes[5]!.state, "done");
});

test("parallel tool batch and parallel sentence-polish pipelines fan out into same layer and fan in with inCount", () => {
  const events: CareerTaskEvent[] = [
    ev(1, 0, "created", "Task created."),
    ev(2, 0, "started", "Bounded execution started.", { generation: 1, parentSequence: 1 }),
    ev(3, 1, "model", "Text decision.", { generation: 1, phase: "decision", parentSequence: 2 }),
    ev(4, 3, "receipt", "Model response received.", { generation: 1, resultOf: 3, parentSequence: 3, elapsedMs: 2000, outcome: "ok" }),
    // Three parallel tool calls spawned by model #3
    ev(5, 3, "tool_call", "read_job: job_1", { generation: 1, phase: "tool", parentSequence: 3 }),
    ev(6, 3, "tool_result", "ok", { generation: 1, resultOf: 5, parentSequence: 5, elapsedMs: 200, outcome: "ok", sourceIds: ["ev_1"] }),
    ev(7, 3, "tool_call", "read_resume: res_1", { generation: 1, phase: "tool", parentSequence: 3 }),
    ev(8, 3, "tool_result", "ok", { generation: 1, resultOf: 7, parentSequence: 7, elapsedMs: 240, outcome: "ok", sourceIds: ["ev_2"] }),
    ev(9, 3, "tool_call", "read_material: mat_1", { generation: 1, phase: "tool", parentSequence: 3 }),
    ev(10, 4, "tool_result", "ok", { generation: 1, resultOf: 9, parentSequence: 9, elapsedMs: 310, outcome: "ok", sourceIds: ["ev_3"] }),
    // Downstream question gate converges all 3 tools (`in ×3`) + user answer folds into it
    ev(11, 5, "question", "Selection and omissions ready.", { generation: 1, parentSequence: 3 }),
    ev(12, 12, "answer", "Exact plan confirmed.", { generation: 2, parentSequence: 11 }),
    ev(13, 12, "started", "Resume execution.", { generation: 2, parentSequence: 12 }),
    // Two parallel per-field target -> polish pipelines under started #13
    ev(14, 13, "model", "Text resume_sentence_target.", { generation: 2, phase: "resume_sentence_target", parentSequence: 13 }),
    ev(15, 14, "receipt", "ok", { generation: 2, resultOf: 14, parentSequence: 14, elapsedMs: 900, outcome: "ok" }),
    ev(16, 14, "model", "Text resume_sentence_polish.", { generation: 2, phase: "resume_sentence_polish", parentSequence: 14 }),
    ev(17, 16, "receipt", "ok", { generation: 2, resultOf: 16, parentSequence: 16, elapsedMs: 1800, outcome: "ok" }),
    ev(18, 16, "model", "Text resume_sentence_target.", { generation: 2, phase: "resume_sentence_target", parentSequence: 13 }),
    ev(19, 17, "receipt", "ok", { generation: 2, resultOf: 18, parentSequence: 18, elapsedMs: 850, outcome: "ok" }),
    ev(20, 17, "model", "Text resume_sentence_polish.", { generation: 2, phase: "resume_sentence_polish", parentSequence: 18 }),
    ev(21, 19, "receipt", "ok", { generation: 2, resultOf: 20, parentSequence: 20, elapsedMs: 1700, outcome: "ok" }),
    ev(22, 20, "draft", "Draft ready.", { generation: 2, parentSequence: 20 }),
  ];

  const graph = layoutWorkflow(
    buildWorkflowGraph(projectTrace(events), { status: "awaiting_review", runtimeBinding: runtime }, t),
    "horizontal",
  );
  const byId = new Map(graph.nodes.map(n => [n.id, n]));

  // Three tool cards share identical X coordinate (parallel vertical stack) and fan into Lead question gate `in ×3`.
  assert.equal(byId.get("n5")!.x, byId.get("n7")!.x);
  assert.equal(byId.get("n7")!.x, byId.get("n9")!.x);
  assert.notEqual(byId.get("n5")!.y, byId.get("n7")!.y);
  assert.equal(byId.get("n11")!.inCount, 3);
  assert.ok(byId.get("n11")!.sequences.includes(12), "answer #12 folds into question #11 Lead gate");

  // Two field rewrite pipelines sit in parallel columns and fan into Draft `in ×2`.
  assert.equal(byId.get("n14")!.x, byId.get("n18")!.x);
  assert.equal(byId.get("n16")!.x, byId.get("n20")!.x);
  assert.equal(byId.get("n22")!.inCount, 2);
});

test("controlled retry loop builds feedback return rail, increments loop target inCount, and aligns wire sockets", () => {
  const events: CareerTaskEvent[] = [
    ev(1, 0, "created", "Task created."),
    ev(2, 0, "started", "Started.", { generation: 1, parentSequence: 1 }),
    ev(3, 1, "model", "Text decision.", { generation: 1, phase: "decision", attempt: 1, parentSequence: 2 }),
    ev(4, 3, "receipt", "ok", { generation: 1, resultOf: 3, parentSequence: 3, elapsedMs: 1900, outcome: "ok" }),
    ev(5, 3, "decision", "Rejected decision: invalid_json", { generation: 1, phase: "decision", parentSequence: 3, outcome: "failed" }),
    ev(6, 4, "model", "Text decision.", { generation: 1, phase: "decision", attempt: 2, parentSequence: 3 }),
    ev(7, 6, "receipt", "ok", { generation: 1, resultOf: 6, parentSequence: 6, elapsedMs: 2100, outcome: "ok" }),
    ev(8, 6, "tool_call", "verify_evidence", { generation: 1, phase: "verify", parentSequence: 6 }),
    ev(9, 7, "tool_result", "ok", { generation: 1, resultOf: 8, parentSequence: 8, elapsedMs: 400, outcome: "ok" }),
    ev(10, 8, "draft", "Draft ready.", { generation: 1, parentSequence: 6 } as CareerTask["events"][number]["trace"]),
  ];

  const raw = buildWorkflowGraph(projectTrace(events), { status: "awaiting_review", runtimeBinding: runtime }, t);
  assert.equal(raw.loops.length, 1);
  assert.equal(raw.loops[0]!.rounds, 1);
  assert.equal(raw.loops[0]!.fromId, "n5", "feedback rail originates from the failed Condition judge n5");
  assert.equal(raw.loops[0]!.toId, "n3");

  const horiz = layoutWorkflow(raw, "horizontal");
  const rail = loopRail(horiz, horiz.loops[0]!, "horizontal");
  assert.ok(rail && rail.path.startsWith("M ") && rail.badge.y > 0, "top return rail stays inside positive world bounds");

  // Verify exact footer socket alignment (`inPoint` and `outPoint` match `footerHeight`).
  const firstAgent = horiz.nodes.find(n => n.id === "n3")!;
  const inp = inPoint(firstAgent, "horizontal");
  const outStructured = outPoint(firstAgent, "horizontal", "structured");
  const expectedFooterTop = firstAgent.y + firstAgent.h - footerHeight(firstAgent);
  assert.equal(inp.x, firstAgent.x);
  assert.equal(inp.y, expectedFooterTop + 8 + 10);
  assert.equal(outStructured.x, firstAgent.x + firstAgent.w);
  assert.equal(outStructured.y, expectedFooterTop + 8 + 1 * 20 + 10);

  const vert = layoutWorkflow(buildWorkflowGraph(projectTrace(events), { status: "awaiting_review", runtimeBinding: runtime }, t), "vertical");
  assert.ok(vert.height > vert.width);
  const fitted = fitView(horiz, { width: 540, height: 420 });
  assert.ok(fitted.k >= 0.22 && fitted.k <= 1);
  const readable = initialView(horiz, { width: 540, height: 420 }, 6);
  assert.ok(readable.k >= 0.62 && readable.k <= 0.82);
});
